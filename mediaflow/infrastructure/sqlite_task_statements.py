"""Shared named-column SQL used by runtime Task transactions."""

from mediaflow.infrastructure.sqlite_runtime_schema import TASK_SCHEDULING_COLUMNS

# The canonical named column order of one ``task_items`` row.  Every INSERT
# names these columns explicitly, so a statement never depends on the physical
# SQLite column order: a database upgraded in place (whose additive columns
# were appended in migration order — e.g. the occurrence columns before
# ``progress``) and a freshly created one (whose CREATE TABLE declares its own
# order) store and load identical values either way.
_TASK_ITEM_COLUMNS = (
    "item_id",
    "task_id",
    "storage_id",
    "resource_library_id",
    "source_path",
    "source_display",
    "status",
    "stage",
    "attempts",
    "created_at",
    "updated_at",
    "plan_id",
    "destination_storage_id",
    "destination_path",
    "execution_status",
    "error",
    "progress",
    "source_occurrence_id",
    "source_fingerprint",
    "source_fingerprint_state",
    "source_observed_at",
    # Schema 52: the exact Storage-relative source path used for verified
    # ownership identity.  Appended last so every pre-existing named-column
    # INSERT keeps its exact order.
    "source_storage_path",
)


_TASK_ITEM_INSERT = (
    f"INSERT INTO task_items ({', '.join(_TASK_ITEM_COLUMNS)}) VALUES "
    f"({', '.join('?' for _ in _TASK_ITEM_COLUMNS)})"
)


# The shared upsert tail: the occurrence identity of an existing row is
# preserved unless the incoming item binds a newer occurrence.
_TASK_ITEM_UPSERT = (
    _TASK_ITEM_INSERT
    + """
    ON CONFLICT(item_id) DO UPDATE SET
        status=excluded.status, stage=excluded.stage, attempts=excluded.attempts,
        updated_at=excluded.updated_at, plan_id=excluded.plan_id,
        destination_storage_id=excluded.destination_storage_id,
        destination_path=excluded.destination_path,
        execution_status=excluded.execution_status, error=excluded.error,
        progress=excluded.progress,
        source_occurrence_id=COALESCE(
            excluded.source_occurrence_id, task_items.source_occurrence_id
        ),
        source_fingerprint=COALESCE(
            excluded.source_fingerprint, task_items.source_fingerprint
        ),
        source_fingerprint_state=CASE
            WHEN excluded.source_occurrence_id IS NULL
            THEN task_items.source_fingerprint_state
            ELSE excluded.source_fingerprint_state
        END,
        source_observed_at=COALESCE(
            excluded.source_observed_at, task_items.source_observed_at
        ),
        source_storage_path=COALESCE(
            excluded.source_storage_path, task_items.source_storage_path
        )"""
)


_TASK_SCHEDULING_INSERT = (
    f"INSERT INTO task_scheduling ({', '.join(TASK_SCHEDULING_COLUMNS)}) VALUES "
    f"({', '.join('?' for _ in TASK_SCHEDULING_COLUMNS)})"
)


#: The explicit-column ``tasks`` INSERT used by the scheduling kernel and the
#: exact manual-execution admission.  Every Task admitted here carries the
#: current 16 columns plus its own scheduling row.
_TASK_INSERT = (
    "INSERT INTO tasks (task_id, command, status, execute_authorized, created_at, "
    "updated_at, started_at, completed_at, total_items, completed_items, failed_items, "
    "error, scope_path, item_limit, configuration_snapshot_id, "
    "configuration_snapshot_digest) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
)


#: The columns one claim-fenced aggregate publication may write.  Command,
#: admission time, scope, item limit, the immutable configuration pin and
#: ``execute_authorized`` are deliberately absent: a Worker publishes progress
#: and outcome, never authority.
_TASK_SCHEDULED_PUBLICATION_UPDATE = (
    "UPDATE tasks SET status=?, updated_at=?, started_at=?, completed_at=?, "
    "total_items=?, completed_items=?, failed_items=?, error=? "
    "WHERE task_id=?"
)
