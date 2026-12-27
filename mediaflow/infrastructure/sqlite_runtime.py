"""Runtime SQLite connection, schema lifecycle and repository facade."""

from __future__ import annotations

import sqlite3
import threading
from pathlib import Path

from mediaflow.infrastructure.sqlite_applicability import (
    assert_supported_database,
    evaluate_database_applicability,
    read_database_markers_from_connection,
)
from mediaflow.infrastructure.sqlite_configuration_schema import CONFIGURATION_SCHEMA_VERSION
from mediaflow.infrastructure.sqlite_run_queries import run_search_identity
from mediaflow.infrastructure.sqlite_runtime_facade import SQLiteRuntimeFacade
from mediaflow.infrastructure.sqlite_runtime_repositories import SQLiteRuntimeRepositories
from mediaflow.infrastructure.sqlite_runtime_schema import SCHEMA_VERSION as SCHEMA_VERSION
from mediaflow.infrastructure.sqlite_runtime_schema import initialize_runtime_schema


class SQLiteTaskRepository(SQLiteRuntimeFacade):
    """Durable runtime repository sharing one connection and lock across its components."""

    def __init__(self, database_path: str | Path, *, read_only: bool = False) -> None:
        self._path = Path(database_path)
        self._database_markers = assert_supported_database(
            self._path,
            current_runtime_version=SCHEMA_VERSION,
            current_configuration_version=CONFIGURATION_SCHEMA_VERSION,
        )
        if read_only:
            self._connection = sqlite3.connect(
                self._path.resolve().as_uri() + "?mode=ro",
                uri=True,
                check_same_thread=False,
            )
        else:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            self._connection = sqlite3.connect(str(self._path), check_same_thread=False)
        self._connection.row_factory = sqlite3.Row
        # The run-inventory document builds its searchable text through this
        # deterministic scalar function, so every connection that can answer
        # a run query publishes exactly the same searchable evidence rules.
        self._connection.create_function(
            "mf_run_search_text", 1, run_search_identity, deterministic=True
        )
        self._lock = threading.RLock()
        if not read_only:
            try:
                self._initialize()
            except BaseException:
                self._connection.close()
                raise
        self._repositories = SQLiteRuntimeRepositories(self._connection, self._lock)

    @property
    def schema_version(self) -> int:
        with self._lock:
            row = self._connection.execute(
                "SELECT version FROM schema_version WHERE component = 'runtime'"
            ).fetchone()
        if row is None:
            raise ValueError("runtime database schema marker is unavailable")
        return int(row["version"])

    def close(self) -> None:
        with self._lock:
            self._connection.close()

    def __enter__(self) -> SQLiteTaskRepository:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def _initialize(self) -> None:
        """Create or validate the current store in one atomic write transaction.

        The write lock is acquired before the layout is read, so a second
        service starting on the same empty path waits for the first commit and
        then opens it as an existing database.  Table creation and the version
        mark therefore become visible together; a failure rolls the whole
        attempt back and leaves the previous file untouched.
        """

        with self._lock:
            self._connection.execute("BEGIN IMMEDIATE")
            try:
                markers = read_database_markers_from_connection(self._connection)
                evaluate_database_applicability(
                    markers,
                    current_runtime_version=SCHEMA_VERSION,
                    current_configuration_version=CONFIGURATION_SCHEMA_VERSION,
                )
                self._database_markers = markers
                initialize_runtime_schema(self._connection, markers)
                self._connection.commit()
            except BaseException:
                self._connection.rollback()
                raise
