"""Connection and schema initialization for the SQLite repositories.

``Connection.executescript`` commits any open transaction before it runs, which
would split table creation from the schema-version marker and expose a
half-initialized store to a concurrently starting service.  Initialization
therefore executes the same DDL statements one by one inside the caller's
explicit ``BEGIN IMMEDIATE`` transaction.
"""

from __future__ import annotations

import sqlite3


def configure_repository_connection(connection: sqlite3.Connection) -> None:
    """Set connection-local policy before opening any transaction."""

    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA busy_timeout = 5000")
    connection.execute("PRAGMA foreign_keys = ON")
    foreign_keys = connection.execute("PRAGMA foreign_keys").fetchone()
    if foreign_keys is None or foreign_keys[0] != 1:
        raise sqlite3.OperationalError("SQLite foreign key enforcement is unavailable")


def execute_script(connection: sqlite3.Connection, script: str) -> None:
    """Execute every complete DDL statement without committing the caller's transaction."""

    pending = ""
    for character in script:
        pending += character
        if character != ";":
            continue
        if not sqlite3.complete_statement(pending):
            continue
        statement = pending.strip()
        pending = ""
        if statement:
            connection.execute(statement)
    if pending.strip():
        raise ValueError("schema script ended with an incomplete statement")
