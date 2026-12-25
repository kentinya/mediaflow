"""Create and validate the current runtime schema inside the caller's transaction."""

from __future__ import annotations

import sqlite3

from mediaflow.domain.accounts import REMEMBER_ABSOLUTE
from mediaflow.infrastructure.sqlite_applicability import (
    CONFIGURATION_TABLES,
    STORE_ORIGIN_COMPONENT,
    DatabaseMarkers,
)
from mediaflow.infrastructure.sqlite_initialization import execute_script

# Manual intent, Preview, exact execution, and Automation Task Definition
# Preview tables are additive migrations on the runtime schema.  The table
# creation below is idempotent and upgrades older runtime databases without
# rewriting existing rows.
# 34 adds the durable Processing-Worker claim/lease columns on
# ``manual_executions`` so an admitted exact manual Organize execution is
# picked up by the resident Worker instead of running inside the API request.
# 35 adds the bounded in-flight transfer-progress column on ``task_items`` so a
# direct Files Copy/Move item interrupted mid-directory keeps its known-safe
# per-entry progress durable and diagnosable instead of only in memory.
# 36 adds the ``files_transfers`` admission/claim table so a bounded Files
# Copy/Move is durably admitted (Task + per-item transfer authority) before the
# first Storage mutation and executed by the resident Worker under a persisted
# claim/lease fence instead of inside the admitting API request.
# 37 adds the durable in-flight mutation fence columns on ``files_transfers``:
# the claim owner publishes the exact item/entry boundary immediately before
# every OrganizerExecutor mutation, an expired in-flight mutation is never
# selected by the ordinary claim query, and only that owner (or an explicit
# investigation resolution) can return the entry to a continuation-safe state.
# 38 adds the durable owner generation on ``file_locks``: every successful
# acquisition carries a fresh opaque ``owner_token`` so a Worker that lost its
# claim can never release the replacement Worker's lock for the same
# Task/storage/path.  Existing rows receive a conservative legacy identity that
# is still exactly releasable by its owning Task but never by a generation.
# Schema 39 binds notification deliveries to their original target digest;
# legacy deliveries retain unknown authority and cannot be claimed automatically.
# Schema 40 adds the read-supporting indexes of the unified Operations run
# inventory.  It is purely additive — no column, row,
# pin, link or authority value is rewritten — and the inventory itself stays a
# read projection with no new execution authority.
# Schema 41 adds the additive ``operations_run_display`` table: a shared
# producer records one run's bounded, secret-free display evidence (historical
# source/target scope and safe business labels) in the same durable
# transaction that admits the work.  It is display/search evidence only — no
# selection, authorization, claim, execution or authority state changes — and a
# legacy row without it stays explicitly unavailable with no Active fallback
# and no read-time backfill.
# Schema 42 adds the read-supporting item ordering index of the selected-run
# detail journey.  It is indexes only: the read path adds no column, no
# backfill and no second execution authority.
# Schema 44 adds a nullable origin Task to ordinary manual Previews. The exact
# recovery Preview persists that link, and the existing ManualExecution/Task
# rows complete it after explicit execution. This is history and
# scope-accounting evidence only; execution still uses the normal one-shot
# authority, Task kernel and OrganizerExecutor boundaries.
# Schema 45 adds the additive ``media_discoveries`` and
# ``media_discovery_observations`` tables: one durable bounded discovery record
# per ResourceLibrary folder/mixed-selection admission, its persisted counters,
# bounded findings, frozen source list and Worker claim/lease columns, plus the
# bounded per-source observations that prove stability over time.  Both are
# observation and ownership evidence only: discovery performs metadata-only
# reads, creates no execution authority, and a legacy database simply has no
# discovery rows, so nothing is backfilled.
# Schema 51 adds the additive ``media_discovery_admission_outcomes`` table: one
# bounded record per caller admission request that converged on a durable
# organizing work.  The discovery row carries the *shared* admitted work; each
# request keeps *its own* resolved selection outcome there, so a lost-response
# readback of request B can never be answered with request A's evidence and a
# Worker progress publication can never erase another request's answer.  A legacy
# database simply has no outcome rows; the exact request readback then falls back
# to the discovery row's own recorded request identity, so nothing is backfilled
# and no outcome is invented.
# Schema 52 adds ``task_items.source_storage_path``: the exact *Storage*-relative
# path of one TaskItem's source.  Verified source ownership compares this value,
# so two valid ResourceLibrary bindings of the same Storage (a nested root and the
# whole root) agree on one concrete source instead of comparing incomparable
# library-relative strings.  It is additive and nullable: a pre-change row keeps
# NULL and falls back to its library-relative path plus its exact library binding,
# so nothing is backfilled and no legacy row is re-bound.
# B46.3-04 adds no column at all.  The *comparable content version* ownership
# compares is rebuilt from evidence the records already keep — the observed size,
# modification instant and provider-validator names in the persisted fingerprint
# evidence document of a discovery source (``fingerprintEvidence``) and the
# TaskItem's own stored fingerprint inside its binding.  A record without that
# evidence answers "unknown" instead of "replaced", so no migration, backfill or
# re-binding of any historical plan/authorization/Result pin is involved.
# Schema 54 adds the additive ``task_scheduling`` table: one row per Task
# admitted by the unified scheduling kernel, carrying that Task's own queue
# eligibility, claim generation, heartbeat, cooperative control request and
# in-flight mutation boundary.  It is keyed by ``task_id`` and has no
# independent identity or lifecycle, so it is the Task's own truth rather than a
# second managed queue object.  A Task that was never admitted through the
# kernel has no row, and the migration backfills nothing: no existing Task,
# TaskItem, Result, pin, authorization or Job row is rewritten, re-labelled or
# made executable by the upgrade.  The schema marker is advanced only after the
# table and its indexes are verifiably present.
# Schema 55 removes the legacy single-column ``UNIQUE(task_id)`` from
# ``manual_executions``: Slice 47's organizing Task owns the whole manual work
# and the operator confirms independent ready subsets of that one Task over
# time, so the durable scope of an execution is its own authorization, not the
# Task.  The rebuild preserves every row and every child row byte-for-byte and
# rewrites no identity, status, plan or authorization; it is idempotent and
# leaves a database that never had the constraint untouched.  No Job row, pin
# or historical fact is deleted or re-labelled.
# Schema 56 adds the additive ``task_scheduling.continuation_actor`` column:
# after an operator saves a four-type decision, that authenticated actor is the
# one who requested the same Task's zero-mutation re-analysis, so its plan
# summary belongs to that operator rather than to the Scheduler principal that
# originally admitted the Task.  The original ``admission_principal`` and every
# other scheduling fact stay untouched; a legacy row simply has no recorded
# continuation actor and is never backfilled or re-labelled.
# Schema 60 adds the additive ``api_tokens`` table: one durable record per
# issued script/integration token, carrying its stable token ID, issuing
# administrator, name, scope, permission set, issue/expiry/revocation times and
# a SHA-256 digest of the bearer secret.  The plaintext token is never stored.
# Existing validated accounts stay unchanged, and a database that never issued
# a token simply has no rows.
# Schema 57 adds the additive ``task_initial_executions`` table: the bounded,
# write-once evidence of one kernel-admitted automatic Task's FIRST execution
# stage, recorded inside the same claim-fenced transaction that publishes that
# stage's end (handed to human, terminal settlement, failure or cancellation).
# It is keyed by the same ``task_id`` — no independent identity, no queue, no
# claim and no execution control of its own, so it is the Task's own durable
# provenance rather than a second lifecycle.  Later continuation of the same
# Task never rewrites it: the Automation records read keeps expressing the
# original automatic stage's own outcome and real window while the Task Center
# and the Task aggregate keep reporting the current work.  A Task whose first
# stage never reached such a boundary has no row, and the migration backfills
# nothing: no existing Task, TaskItem, Result, pin, authorization or Job row is
# rewritten, re-labelled or made executable by the upgrade.
# Schema 62 marks stores with unified recognition configurations.
SCHEMA_VERSION = 62

# Web accounts, server-side sessions, host-issued one-time codes and scoped API
# tokens are part of the same runtime store as Tasks.  Only password hashes and
# SHA-256 digests of session/code/token secrets are persisted; a raw credential
# never enters a row.
_ACCOUNT_TABLES_CREATE = """
    CREATE TABLE IF NOT EXISTS accounts (
        account_id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        username_key TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        roles_json TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        password_changed_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_sessions (
        session_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        last_used_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        absolute_expires_at TEXT NOT NULL,
        revoked_at TEXT,
        persistent INTEGER NOT NULL DEFAULT 0 CHECK (persistent IN (0, 1)),
        FOREIGN KEY(account_id) REFERENCES accounts(account_id)
    );
    CREATE INDEX IF NOT EXISTS account_sessions_account
        ON account_sessions(account_id, revoked_at, expires_at);
    CREATE TABLE IF NOT EXISTS account_one_time_codes (
        code_id TEXT PRIMARY KEY,
        account_id TEXT,
        purpose TEXT NOT NULL,
        code_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        issued_by TEXT NOT NULL,
        FOREIGN KEY(account_id) REFERENCES accounts(account_id)
    );
    CREATE INDEX IF NOT EXISTS account_one_time_codes_account
        ON account_one_time_codes(account_id, purpose, used_at, expires_at);
    CREATE TABLE IF NOT EXISTS account_auth_audit (
        audit_id TEXT PRIMARY KEY,
        occurred_at TEXT NOT NULL,
        account_id TEXT,
        action TEXT NOT NULL,
        outcome TEXT NOT NULL,
        source_address TEXT,
        detail TEXT
    );
    CREATE INDEX IF NOT EXISTS account_auth_audit_occurred
        ON account_auth_audit(occurred_at, audit_id);
    CREATE TABLE IF NOT EXISTS api_tokens (
        token_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        name TEXT NOT NULL,
        scope TEXT NOT NULL,
        permissions_json TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        last_used_at TEXT,
        FOREIGN KEY(account_id) REFERENCES accounts(account_id)
    );
    CREATE INDEX IF NOT EXISTS api_tokens_account_created
        ON api_tokens(account_id, created_at, token_id);
"""

# The canonical named column order of one ``task_scheduling`` row.  The
# scheduling facts of a Task are additive and live in their own 1:1 table keyed
# by the same ``task_id``: a fresh database and a database upgraded in place
# therefore build the identical physical layout, and no existing positional
# ``tasks``/``task_items`` INSERT changes shape.  A Task without a row was never
# admitted by the kernel ("not admitted" is the absence of a fact, never a
# backfilled eligibility).
TASK_SCHEDULING_COLUMNS = (
    "task_id",
    "queue_state",
    "machine_stage",
    "queue_eligible_at",
    "admission_trigger",
    "admission_principal",
    "admission_request_id",
    "claim_generation",
    "claim_token",
    "claim_worker_id",
    "claimed_at",
    "claim_expires_at",
    "heartbeat_at",
    "control_revision",
    "control_request",
    "control_requested_at",
    "control_acknowledged_at",
    "mutation_state",
    "mutation_item_id",
    "mutation_action",
    "created_at",
    "updated_at",
    "continuation_actor",
)

_TASK_SCHEDULING_CREATE = """
    CREATE TABLE IF NOT EXISTS task_scheduling (
        task_id TEXT PRIMARY KEY,
        queue_state TEXT NOT NULL,
        machine_stage TEXT,
        queue_eligible_at TEXT,
        admission_trigger TEXT NOT NULL,
        admission_principal TEXT NOT NULL,
        admission_request_id TEXT,
        claim_generation INTEGER NOT NULL DEFAULT 0,
        claim_token TEXT,
        claim_worker_id TEXT,
        claimed_at TEXT,
        claim_expires_at TEXT,
        heartbeat_at TEXT,
        control_revision INTEGER NOT NULL DEFAULT 0,
        control_request TEXT,
        control_requested_at TEXT,
        control_acknowledged_at TEXT,
        mutation_state TEXT,
        mutation_item_id TEXT,
        mutation_action TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        continuation_actor TEXT,
        FOREIGN KEY(task_id) REFERENCES tasks(task_id)
    )
"""

#: One request identity may admit exactly one work.  The unique index is the
#: durable dedupe: an exact repeat converges on the existing Task even at full
#: capacity, and the same identity with a different context is a client error
#: rather than a silent merge.
_TASK_SCHEDULING_ADMISSION_INDEX = (
    "CREATE UNIQUE INDEX IF NOT EXISTS task_scheduling_admission_request "
    "ON task_scheduling(admission_principal, admission_request_id) "
    "WHERE admission_request_id IS NOT NULL"
)

#: Schema 57: the bounded, write-once evidence of one kernel-admitted automatic
#: Task's first execution stage.  One 1:1 row keyed by the same ``task_id``; no
#: independent identity, queue, claim or execution control.  The row is written
#: only inside the claim-fenced transaction that publishes that stage's end, so
#: it can never disagree with the aggregate it describes, and a later
#: continuation of the same Task never rewrites it.
_TASK_INITIAL_EXECUTIONS_CREATE = """
    CREATE TABLE IF NOT EXISTS task_initial_executions (
        task_id TEXT PRIMARY KEY, stage_status TEXT NOT NULL,
        started_at TEXT NOT NULL, finished_at TEXT NOT NULL,
        item_count INTEGER NOT NULL, success_count INTEGER NOT NULL,
        uncertain_count INTEGER NOT NULL, partial_effect_count INTEGER NOT NULL,
        skipped_count INTEGER NOT NULL, cancelled_count INTEGER NOT NULL,
        failed_count INTEGER NOT NULL, attachment_failed_count INTEGER NOT NULL,
        unreadable_count INTEGER NOT NULL, waiting_count INTEGER NOT NULL,
        recorded_at TEXT NOT NULL,
        FOREIGN KEY(task_id) REFERENCES tasks(task_id)
    )
"""

#: The shared capacity is a count of distinct Tasks in queued/claimed state, so
#: one index answers admission control and every requeue without scanning.
_TASK_SCHEDULING_CAPACITY_INDEX = (
    "CREATE INDEX IF NOT EXISTS task_scheduling_capacity "
    "ON task_scheduling(queue_state, queue_eligible_at, task_id)"
)


def task_command_family_sql(command_expression: str) -> str:
    """Return the persisted <family>[:<identity>] head of a SQL expression."""

    return (
        f"CASE WHEN instr({command_expression}, ':') > 0 "
        f"THEN substr({command_expression}, 1, instr({command_expression}, ':') - 1) "
        f"ELSE {command_expression} END"
    )


def initialize_runtime_schema(connection: sqlite3.Connection, markers: DatabaseMarkers) -> None:
    if markers.runtime_version is None:
        _initialize_new_runtime(connection, markers)
    else:
        _initialize_existing_runtime(connection)


def _initialize_new_runtime(connection: sqlite3.Connection, markers: DatabaseMarkers) -> None:
    """Create every current runtime structure and the mark in this transaction."""

    unexpected = (
        markers.tables
        - CONFIGURATION_TABLES
        - {
            "schema_version",
            "sqlite_sequence",
        }
    )
    if unexpected:
        raise ValueError(
            "runtime database contains tables without a current runtime marker: "
            + ", ".join(sorted(unexpected))
            + "; the file was not modified"
        )
    connection.execute(
        "CREATE TABLE IF NOT EXISTS schema_version "
        "(component TEXT PRIMARY KEY, version INTEGER NOT NULL)"
    )
    execute_script(
        connection,
        """
                CREATE TABLE IF NOT EXISTS tasks (
                    task_id TEXT PRIMARY KEY, command TEXT NOT NULL, status TEXT NOT NULL,
                    execute_authorized INTEGER NOT NULL, created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL, started_at TEXT, completed_at TEXT,
                    total_items INTEGER NOT NULL, completed_items INTEGER NOT NULL,
                    failed_items INTEGER NOT NULL, error TEXT,
                    scope_path TEXT, item_limit INTEGER,
                    configuration_snapshot_id TEXT, configuration_snapshot_digest TEXT
                );
                CREATE INDEX IF NOT EXISTS tasks_status_created
                    ON tasks(status, created_at, task_id);
                CREATE TABLE IF NOT EXISTS task_items (
                    item_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, storage_id TEXT NOT NULL,
                    resource_library_id TEXT NOT NULL, source_path TEXT NOT NULL,
                    source_display TEXT NOT NULL, status TEXT NOT NULL, stage TEXT NOT NULL,
                    attempts INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    plan_id TEXT, destination_storage_id TEXT, destination_path TEXT,
                    execution_status TEXT, error TEXT, progress TEXT,
                    source_observed_at TEXT, source_storage_path TEXT,
                    source_occurrence_id TEXT, source_fingerprint TEXT,
                    source_fingerprint_state TEXT NOT NULL DEFAULT 'unverified',
                    superseded_by_task_id TEXT,
                    UNIQUE(task_id, storage_id, source_path),
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id)
                );
                CREATE TABLE IF NOT EXISTS operations_run_display (
                    task_id TEXT PRIMARY KEY, source_scope TEXT, target_scope TEXT,
                    search_text TEXT, created_at TEXT NOT NULL,
                    origin_definition_id TEXT, origin_definition_name TEXT,
                    origin_kind TEXT,
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id)
                );
                CREATE TABLE IF NOT EXISTS task_initial_executions (
                    task_id TEXT PRIMARY KEY, stage_status TEXT NOT NULL,
                    started_at TEXT NOT NULL, finished_at TEXT NOT NULL,
                    item_count INTEGER NOT NULL, success_count INTEGER NOT NULL,
                    uncertain_count INTEGER NOT NULL, partial_effect_count INTEGER NOT NULL,
                    skipped_count INTEGER NOT NULL, cancelled_count INTEGER NOT NULL,
                    failed_count INTEGER NOT NULL, attachment_failed_count INTEGER NOT NULL,
                    unreadable_count INTEGER NOT NULL, waiting_count INTEGER NOT NULL,
                    recorded_at TEXT NOT NULL,
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id)
                );
                CREATE TABLE IF NOT EXISTS manual_ignore_audit (
                    decision_id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
                    item_id TEXT NOT NULL UNIQUE, review_kind TEXT NOT NULL,
                    review_id TEXT NOT NULL, decided_at TEXT NOT NULL,
                    actor TEXT NOT NULL, note TEXT,
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id),
                    FOREIGN KEY(item_id) REFERENCES task_items(item_id)
                );
                CREATE INDEX IF NOT EXISTS manual_ignore_task_decided
                    ON manual_ignore_audit(task_id, decided_at, decision_id);
                CREATE TABLE IF NOT EXISTS task_retry_audit (
                    decision_id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
                    item_id TEXT NOT NULL UNIQUE, decided_at TEXT NOT NULL,
                    actor TEXT NOT NULL, note TEXT,
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id),
                    FOREIGN KEY(item_id) REFERENCES task_items(item_id)
                );
                CREATE INDEX IF NOT EXISTS task_retry_task_decided
                    ON task_retry_audit(task_id, decided_at, decision_id);
                CREATE TABLE IF NOT EXISTS recovery_requests (
                    request_id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
                    item_id TEXT NOT NULL, action_id TEXT NOT NULL,
                    checkpoint_version TEXT NOT NULL,
                    source_storage_id TEXT NOT NULL, source_path TEXT NOT NULL,
                    configuration_snapshot_id TEXT,
                    configuration_snapshot_digest TEXT,
                    actor TEXT NOT NULL, requested_at TEXT NOT NULL,
                    status TEXT NOT NULL, note TEXT,
                    authority_statement TEXT NOT NULL,
                    next_action TEXT NOT NULL,
                    review_kind TEXT, review_id TEXT,
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id),
                    FOREIGN KEY(item_id) REFERENCES task_items(item_id)
                );
                CREATE UNIQUE INDEX IF NOT EXISTS one_active_recovery_request
                    ON recovery_requests(item_id) WHERE status = 'pending';
                CREATE INDEX IF NOT EXISTS recovery_requests_item_requested
                    ON recovery_requests(item_id, requested_at, request_id);
                CREATE TABLE IF NOT EXISTS task_results (
                    result_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, item_id TEXT NOT NULL,
                    source_storage_id TEXT NOT NULL, source_path TEXT NOT NULL,
                    destination_storage_id TEXT, destination_path TEXT, recognition_type TEXT,
                    provider TEXT, provider_id TEXT, metadata_policy_id TEXT,
                    naming_policy_id TEXT, classification_policy_id TEXT,
                    organize_policy_id TEXT, operation TEXT, status TEXT NOT NULL,
                    created_at TEXT NOT NULL, title TEXT, error TEXT,
                    completed_operations TEXT NOT NULL DEFAULT '[]',
                    attachment_count INTEGER NOT NULL DEFAULT 0,
                    retry_attempts INTEGER NOT NULL DEFAULT 0,
                    retry_category TEXT,
                    cleanup_status TEXT,
                    cleanup_step_count INTEGER NOT NULL DEFAULT 0,
                    effect_certainty TEXT NOT NULL DEFAULT 'unknown',
                    uncertain_effects TEXT NOT NULL DEFAULT '[]',
                    primary_completed INTEGER NOT NULL DEFAULT 0,
                    attachment_results TEXT NOT NULL DEFAULT '[]',
                    source_observed_at TEXT, source_occurrence_id TEXT,
                    source_fingerprint TEXT,
                    source_fingerprint_state TEXT NOT NULL DEFAULT 'unverified',
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id),
                    FOREIGN KEY(item_id) REFERENCES task_items(item_id)
                );
                CREATE INDEX IF NOT EXISTS task_items_source_occurrence
                    ON task_items(storage_id, source_path, source_occurrence_id);
                CREATE INDEX IF NOT EXISTS task_items_source_storage_path
                    ON task_items(storage_id, source_storage_path);
                CREATE INDEX IF NOT EXISTS task_items_source_status
                    ON task_items(storage_id, source_path, status);
                CREATE INDEX IF NOT EXISTS task_results_source_occurrence
                    ON task_results(source_storage_id, source_path, source_occurrence_id);
                CREATE TABLE IF NOT EXISTS pipeline_evidence (
                    evidence_id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
                    item_id TEXT NOT NULL, attempts INTEGER NOT NULL,
                    source_storage_id TEXT NOT NULL, source_path TEXT NOT NULL,
                    captured_at TEXT NOT NULL,
                    configuration_snapshot_id TEXT,
                    configuration_snapshot_digest TEXT,
                    outcome TEXT NOT NULL,
                    document TEXT NOT NULL,
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id),
                    FOREIGN KEY(item_id) REFERENCES task_items(item_id)
                );
                CREATE INDEX IF NOT EXISTS pipeline_evidence_item_captured
                    ON pipeline_evidence(item_id, captured_at, evidence_id);
                CREATE INDEX IF NOT EXISTS pipeline_evidence_source_captured
                    ON pipeline_evidence(source_storage_id, source_path, captured_at, evidence_id);
                CREATE TABLE IF NOT EXISTS manual_intents (
                    intent_id TEXT PRIMARY KEY, actor TEXT NOT NULL,
                    configuration_snapshot_id TEXT NOT NULL,
                    configuration_snapshot_digest TEXT NOT NULL,
                    status TEXT NOT NULL, version INTEGER NOT NULL,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    next_action TEXT NOT NULL, error TEXT,
                    options_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS manual_intent_items (
                    item_id TEXT PRIMARY KEY, intent_id TEXT NOT NULL,
                    position INTEGER NOT NULL, file_id TEXT NOT NULL,
                    storage_id TEXT NOT NULL, resource_library_id TEXT NOT NULL,
                    source_path TEXT NOT NULL, filename TEXT NOT NULL,
                    extension TEXT NOT NULL, source_size INTEGER NOT NULL,
                    source_modified_at TEXT NOT NULL, source_last_seen_at TEXT NOT NULL,
                    source_updated_at TEXT NOT NULL, source_stable_since TEXT,
                    source_scan_status TEXT NOT NULL, source_last_scan_id TEXT,
                    source_identity_json TEXT,
                    choice_json TEXT NOT NULL, status TEXT NOT NULL,
                    error TEXT, version INTEGER NOT NULL,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    UNIQUE(intent_id, position), UNIQUE(intent_id, file_id),
                    FOREIGN KEY(intent_id) REFERENCES manual_intents(intent_id)
                );
                CREATE INDEX IF NOT EXISTS manual_intent_items_order
                    ON manual_intent_items(intent_id, position, item_id);
                CREATE TABLE IF NOT EXISTS manual_intent_audit (
                    audit_id TEXT PRIMARY KEY, intent_id TEXT NOT NULL,
                    item_id TEXT, actor TEXT NOT NULL, action TEXT NOT NULL,
                    before_json TEXT NOT NULL, after_json TEXT NOT NULL,
                    occurred_at TEXT NOT NULL,
                    FOREIGN KEY(intent_id) REFERENCES manual_intents(intent_id),
                    FOREIGN KEY(item_id) REFERENCES manual_intent_items(item_id)
                );
                CREATE INDEX IF NOT EXISTS manual_intent_audit_order
                    ON manual_intent_audit(intent_id, occurred_at, audit_id);
                CREATE TABLE IF NOT EXISTS media_discoveries (
                    discovery_id TEXT PRIMARY KEY, actor TEXT NOT NULL,
                    resource_library_id TEXT NOT NULL, storage_id TEXT NOT NULL,
                    configuration_snapshot_id TEXT NOT NULL,
                    configuration_snapshot_digest TEXT NOT NULL,
                    status TEXT NOT NULL, version INTEGER NOT NULL,
                    budgets_json TEXT NOT NULL, progress_json TEXT NOT NULL,
                    sources_json TEXT NOT NULL DEFAULT '[]',
                    intent_id TEXT, frozen_at TEXT,
                    claim_worker_id TEXT, claim_token TEXT, claim_expires_at TEXT,
                    attempts INTEGER NOT NULL DEFAULT 0,
                    cancel_requested INTEGER NOT NULL DEFAULT 0,
                    error TEXT,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    next_observation_at TEXT,
                    admission_signature TEXT, admission_request_id TEXT,
                    auto_prepare INTEGER NOT NULL DEFAULT 0, preview_id TEXT,
                    definition_origin_json TEXT,
                    organize_task_id TEXT,
                    storage_scope_json TEXT NOT NULL DEFAULT '[]'
                );
                CREATE INDEX IF NOT EXISTS media_discoveries_status_created
                    ON media_discoveries(status, created_at, discovery_id);
                CREATE INDEX IF NOT EXISTS media_discoveries_actor_created
                    ON media_discoveries(actor, created_at, discovery_id);
                CREATE TABLE IF NOT EXISTS media_discovery_observations (
                    discovery_id TEXT NOT NULL, source_path TEXT NOT NULL,
                    size INTEGER NOT NULL, modified_at TEXT NOT NULL,
                    fingerprint TEXT, observed_at TEXT NOT NULL,
                    stable_since TEXT,
                    PRIMARY KEY (discovery_id, source_path),
                    FOREIGN KEY(discovery_id) REFERENCES media_discoveries(discovery_id)
                );
                CREATE INDEX IF NOT EXISTS media_discovery_observations_discovery
                    ON media_discovery_observations(discovery_id, source_path);
                CREATE TABLE IF NOT EXISTS admission_request_bindings (
                    actor TEXT NOT NULL,
                    admission_request_id TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    target_id TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (actor, admission_request_id)
                );
                CREATE INDEX IF NOT EXISTS admission_request_bindings_target
                    ON admission_request_bindings(kind, target_id, created_at);
                CREATE TABLE IF NOT EXISTS media_discovery_admission_outcomes (
                    discovery_id TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    admission_request_id TEXT NOT NULL,
                    outcome_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (actor, admission_request_id),
                    FOREIGN KEY(discovery_id) REFERENCES media_discoveries(discovery_id)
                );
                CREATE INDEX IF NOT EXISTS media_discovery_admission_outcomes_work
                    ON media_discovery_admission_outcomes(discovery_id, created_at);
                CREATE TABLE IF NOT EXISTS manual_previews (
                    preview_id TEXT PRIMARY KEY, intent_id TEXT NOT NULL,
                    actor TEXT NOT NULL, configuration_snapshot_id TEXT NOT NULL,
                    configuration_snapshot_digest TEXT NOT NULL, status TEXT NOT NULL,
                    intent_version INTEGER NOT NULL, created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL, next_action TEXT NOT NULL, error TEXT,
                    zero_mutation INTEGER NOT NULL, current INTEGER NOT NULL DEFAULT 1,
                    truncated INTEGER NOT NULL DEFAULT 0, previous_preview_id TEXT,
                    unselected_item_ids_json TEXT NOT NULL,
                    source_scope TEXT, source_scope_id TEXT,
                    FOREIGN KEY(intent_id) REFERENCES manual_intents(intent_id)
                );
                CREATE INDEX IF NOT EXISTS manual_previews_intent_created
                    ON manual_previews(intent_id, created_at, preview_id);
                CREATE TABLE IF NOT EXISTS manual_preview_items (
                    preview_item_id TEXT PRIMARY KEY, preview_id TEXT NOT NULL,
                    intent_id TEXT NOT NULL, item_id TEXT NOT NULL, position INTEGER NOT NULL,
                    intent_version INTEGER NOT NULL, item_version INTEGER NOT NULL,
                    source_json TEXT NOT NULL, choice_json TEXT NOT NULL,
                    configuration_snapshot_id TEXT NOT NULL,
                    configuration_snapshot_digest TEXT NOT NULL,
                    source_fingerprint TEXT NOT NULL,
                    source_evidence_versions_json TEXT NOT NULL,
                    review_versions_json TEXT NOT NULL,
                    conflict_versions_json TEXT NOT NULL,
                    input_fingerprint TEXT NOT NULL, plan_fingerprint TEXT,
                    status TEXT NOT NULL, plan_json TEXT, error TEXT,
                    next_action TEXT NOT NULL, zero_mutation INTEGER NOT NULL,
                    execution_state TEXT NOT NULL, truncated INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    current INTEGER NOT NULL DEFAULT 1,
                    UNIQUE(preview_id, item_id),
                    FOREIGN KEY(preview_id) REFERENCES manual_previews(preview_id),
                    FOREIGN KEY(intent_id) REFERENCES manual_intents(intent_id)
                );
                CREATE INDEX IF NOT EXISTS manual_preview_items_intent_current
                    ON manual_preview_items(intent_id, item_id, current);
                CREATE INDEX IF NOT EXISTS manual_preview_items_preview_order
                    ON manual_preview_items(preview_id, position, item_id);
                CREATE TABLE IF NOT EXISTS manual_execution_authorizations (
                    authorization_id TEXT PRIMARY KEY, preview_id TEXT NOT NULL,
                    intent_id TEXT NOT NULL, intent_version INTEGER NOT NULL,
                    configuration_snapshot_id TEXT NOT NULL,
                    configuration_snapshot_digest TEXT NOT NULL, actor TEXT NOT NULL,
                    permission TEXT NOT NULL, confirmation INTEGER NOT NULL,
                    allow_overwrite INTEGER NOT NULL DEFAULT 0,
                    allow_source_cleanup INTEGER NOT NULL DEFAULT 0,
                    scope_json TEXT NOT NULL, created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL, status TEXT NOT NULL,
                    consumed_at TEXT, execution_id TEXT, note TEXT,
                    FOREIGN KEY(preview_id) REFERENCES manual_previews(preview_id),
                    FOREIGN KEY(intent_id) REFERENCES manual_intents(intent_id)
                );
                CREATE INDEX IF NOT EXISTS manual_execution_authorizations_status
                    ON manual_execution_authorizations(status, expires_at, created_at);
                CREATE TABLE IF NOT EXISTS manual_execution_authorization_audit (
                    audit_id TEXT PRIMARY KEY, authorization_id TEXT NOT NULL,
                    action TEXT NOT NULL, occurred_at TEXT NOT NULL, actor TEXT,
                    execution_id TEXT, details_json TEXT NOT NULL,
                    FOREIGN KEY(authorization_id)
                        REFERENCES manual_execution_authorizations(authorization_id)
                );
                CREATE INDEX IF NOT EXISTS manual_execution_authorization_audit_time
                    ON manual_execution_authorization_audit(
                        authorization_id, occurred_at, audit_id
                    );
                CREATE TABLE IF NOT EXISTS manual_executions (
                    execution_id TEXT PRIMARY KEY, preview_id TEXT NOT NULL,
                    intent_id TEXT NOT NULL, authorization_id TEXT NOT NULL UNIQUE,
                    task_id TEXT NOT NULL, actor TEXT NOT NULL,
                    intent_version INTEGER NOT NULL, configuration_snapshot_id TEXT NOT NULL,
                    configuration_snapshot_digest TEXT NOT NULL,
                    selected_item_ids_json TEXT NOT NULL, unselected_item_ids_json TEXT NOT NULL,
                    status TEXT NOT NULL, next_action TEXT NOT NULL, error TEXT,
                    allow_overwrite INTEGER NOT NULL DEFAULT 0,
                    allow_source_cleanup INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT,
                    worker_id TEXT, claim_token TEXT, claimed_at TEXT,
                    claim_expires_at TEXT, attempts INTEGER NOT NULL DEFAULT 0,
                    FOREIGN KEY(preview_id) REFERENCES manual_previews(preview_id),
                    FOREIGN KEY(intent_id) REFERENCES manual_intents(intent_id),
                    FOREIGN KEY(authorization_id)
                        REFERENCES manual_execution_authorizations(authorization_id),
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id)
                );
                CREATE INDEX IF NOT EXISTS manual_executions_preview_created
                    ON manual_executions(preview_id, created_at, execution_id);
                CREATE TABLE IF NOT EXISTS manual_execution_items (
                    execution_item_id TEXT PRIMARY KEY, execution_id TEXT NOT NULL,
                    preview_id TEXT NOT NULL, preview_item_id TEXT NOT NULL,
                    intent_id TEXT NOT NULL, item_id TEXT NOT NULL,
                    task_id TEXT NOT NULL, task_item_id TEXT NOT NULL UNIQUE,
                    item_version INTEGER NOT NULL, source_fingerprint TEXT NOT NULL,
                    plan_fingerprint TEXT NOT NULL, source_json TEXT NOT NULL,
                    choice_json TEXT NOT NULL, plan_json TEXT NOT NULL,
                    status TEXT NOT NULL, stage TEXT NOT NULL, result_id TEXT,
                    effect_certainty TEXT NOT NULL, completed_operations TEXT NOT NULL,
                    uncertain_effects TEXT NOT NULL, error TEXT, next_action TEXT NOT NULL,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    UNIQUE(preview_id, item_id), UNIQUE(execution_id, item_id),
                    FOREIGN KEY(execution_id) REFERENCES manual_executions(execution_id),
                    FOREIGN KEY(preview_id) REFERENCES manual_previews(preview_id),
                    FOREIGN KEY(preview_item_id) REFERENCES manual_preview_items(preview_item_id),
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id),
                    FOREIGN KEY(task_item_id) REFERENCES task_items(item_id),
                    FOREIGN KEY(result_id) REFERENCES task_results(result_id)
                );
                CREATE INDEX IF NOT EXISTS manual_execution_items_execution_order
                    ON manual_execution_items(execution_id, item_id, execution_item_id);
                CREATE TABLE IF NOT EXISTS manual_execution_effects (
                    effect_id TEXT PRIMARY KEY, execution_item_id TEXT NOT NULL,
                    sequence INTEGER NOT NULL, action TEXT NOT NULL,
                    source_storage_id TEXT, source_path TEXT,
                    destination_storage_id TEXT, destination_path TEXT,
                    verified INTEGER NOT NULL, certainty TEXT NOT NULL,
                    details_json TEXT NOT NULL, created_at TEXT NOT NULL,
                    UNIQUE(execution_item_id, sequence),
                    FOREIGN KEY(execution_item_id)
                        REFERENCES manual_execution_items(execution_item_id)
                );
                CREATE INDEX IF NOT EXISTS manual_execution_effects_item_order
                    ON manual_execution_effects(execution_item_id, sequence, effect_id);
                CREATE TABLE IF NOT EXISTS manual_recovery_preparations (
                    preparation_id TEXT PRIMARY KEY, source_task_id TEXT NOT NULL,
                    source_item_id TEXT NOT NULL,
                    analysis_task_id TEXT NOT NULL,
                    intent_id TEXT NOT NULL, preview_id TEXT NOT NULL UNIQUE,
                    intent_version INTEGER NOT NULL,
                    checkpoint_version TEXT NOT NULL,
                    input_fingerprint TEXT NOT NULL,
                    configuration_snapshot_id TEXT NOT NULL,
                    configuration_snapshot_digest TEXT NOT NULL,
                    actor TEXT NOT NULL, status TEXT NOT NULL, current INTEGER NOT NULL,
                    authorization_id TEXT UNIQUE, execution_id TEXT,
                    selected_item_ids_json TEXT NOT NULL DEFAULT '[]',
                    allow_overwrite INTEGER NOT NULL DEFAULT 0,
                    allow_source_cleanup INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    FOREIGN KEY(source_task_id) REFERENCES tasks(task_id),
                    FOREIGN KEY(source_item_id) REFERENCES task_items(item_id),
                    FOREIGN KEY(intent_id) REFERENCES manual_intents(intent_id),
                    FOREIGN KEY(preview_id) REFERENCES manual_previews(preview_id),
                    FOREIGN KEY(authorization_id)
                        REFERENCES manual_execution_authorizations(authorization_id),
                    FOREIGN KEY(execution_id) REFERENCES manual_executions(execution_id)
                );
                CREATE INDEX IF NOT EXISTS manual_recovery_preparations_source
                    ON manual_recovery_preparations(source_task_id, source_item_id,
                                                   current, created_at, preparation_id);
                CREATE TABLE IF NOT EXISTS file_locks (
                    storage_id TEXT NOT NULL, path TEXT NOT NULL, task_id TEXT NOT NULL,
                    acquired_at TEXT NOT NULL,
                    owner_token TEXT NOT NULL DEFAULT 'legacy-owner-generation',
                    PRIMARY KEY(storage_id, path)
                );
                CREATE INDEX IF NOT EXISTS task_items_task_status
                    ON task_items(task_id, status);
                CREATE TABLE IF NOT EXISTS conflict_confirmations (
                    confirmation_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, item_id TEXT NOT NULL,
                    plan_id TEXT NOT NULL, conflict_type TEXT NOT NULL,
                    source_storage_id TEXT NOT NULL, source_path TEXT NOT NULL,
                    destination_storage_id TEXT NOT NULL, destination_path TEXT NOT NULL,
                    configured_strategy TEXT NOT NULL, status TEXT NOT NULL,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    selected_strategy TEXT, proposed_destination_path TEXT,
                    overwrite_authorized INTEGER NOT NULL DEFAULT 0,
                    actor TEXT, note TEXT,
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id),
                    FOREIGN KEY(item_id) REFERENCES task_items(item_id)
                );
                CREATE TABLE IF NOT EXISTS conflict_decision_audit (
                    audit_id TEXT PRIMARY KEY, confirmation_id TEXT NOT NULL,
                    strategy TEXT NOT NULL, decided_at TEXT NOT NULL,
                    overwrite_authorized INTEGER NOT NULL, actor TEXT, note TEXT,
                    FOREIGN KEY(confirmation_id) REFERENCES conflict_confirmations(confirmation_id)
                );
                CREATE INDEX IF NOT EXISTS confirmations_status
                    ON conflict_confirmations(status, created_at);
                CREATE TABLE IF NOT EXISTS metadata_corrections (
                    review_id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
                    item_id TEXT NOT NULL UNIQUE, source_storage_id TEXT NOT NULL,
                    source_path TEXT NOT NULL, recognition_type TEXT NOT NULL,
                    metadata_policy_id TEXT NOT NULL, provider_id TEXT NOT NULL,
                    original_query TEXT NOT NULL, original_year INTEGER,
                    original_media_type TEXT NOT NULL, outcome TEXT NOT NULL,
                    status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    corrected_query TEXT, corrected_year INTEGER, corrected_media_type TEXT,
                    direct_provider_id TEXT, decided_at TEXT, actor TEXT,
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id),
                    FOREIGN KEY(item_id) REFERENCES task_items(item_id)
                );
                CREATE TABLE IF NOT EXISTS metadata_correction_decision_audit (
                    audit_id TEXT PRIMARY KEY, review_id TEXT NOT NULL,
                    corrected_query TEXT, corrected_year INTEGER,
                    corrected_media_type TEXT NOT NULL, direct_provider_id TEXT,
                    decided_at TEXT NOT NULL, actor TEXT, note TEXT,
                    FOREIGN KEY(review_id) REFERENCES metadata_corrections(review_id)
                );
                CREATE INDEX IF NOT EXISTS metadata_corrections_status_created
                    ON metadata_corrections(status, created_at, review_id);
                CREATE TABLE IF NOT EXISTS recognition_reviews (
                    review_id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
                    item_id TEXT NOT NULL UNIQUE, source_storage_id TEXT NOT NULL,
                    source_path TEXT NOT NULL, status TEXT NOT NULL,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    selected_recognition_type TEXT, decided_at TEXT, actor TEXT,
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id),
                    FOREIGN KEY(item_id) REFERENCES task_items(item_id)
                );
                CREATE TABLE IF NOT EXISTS recognition_review_choices (
                    review_id TEXT NOT NULL, recognition_type_id TEXT NOT NULL,
                    name TEXT NOT NULL, description TEXT NOT NULL,
                    PRIMARY KEY(review_id, recognition_type_id),
                    FOREIGN KEY(review_id) REFERENCES recognition_reviews(review_id)
                );
                CREATE TABLE IF NOT EXISTS recognition_review_decision_audit (
                    audit_id TEXT PRIMARY KEY, review_id TEXT NOT NULL,
                    recognition_type_id TEXT NOT NULL, decided_at TEXT NOT NULL,
                    actor TEXT, note TEXT,
                    FOREIGN KEY(review_id) REFERENCES recognition_reviews(review_id)
                );
                CREATE TABLE IF NOT EXISTS recognition_retry_audit (
                    decision_id TEXT PRIMARY KEY, review_id TEXT NOT NULL UNIQUE,
                    task_id TEXT NOT NULL, item_id TEXT NOT NULL UNIQUE,
                    decided_at TEXT NOT NULL, actor TEXT NOT NULL, note TEXT,
                    FOREIGN KEY(review_id) REFERENCES recognition_reviews(review_id),
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id),
                    FOREIGN KEY(item_id) REFERENCES task_items(item_id)
                );
                CREATE INDEX IF NOT EXISTS recognition_reviews_status_created
                    ON recognition_reviews(status, created_at, review_id);
                CREATE TABLE IF NOT EXISTS metadata_reviews (
                    review_id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
                    item_id TEXT NOT NULL UNIQUE, source_storage_id TEXT NOT NULL,
                    source_path TEXT NOT NULL, recognition_type TEXT NOT NULL,
                    metadata_policy_id TEXT NOT NULL, query TEXT NOT NULL,
                    outcome TEXT NOT NULL, status TEXT NOT NULL,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    selected_rank INTEGER, selected_provider TEXT,
                    selected_provider_id TEXT, selected_media_type TEXT,
                    decided_at TEXT, actor TEXT,
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id),
                    FOREIGN KEY(item_id) REFERENCES task_items(item_id)
                );
                CREATE TABLE IF NOT EXISTS metadata_review_candidates (
                    review_id TEXT NOT NULL, rank INTEGER NOT NULL,
                    provider TEXT NOT NULL, provider_id TEXT NOT NULL,
                    media_type TEXT NOT NULL, title TEXT NOT NULL,
                    original_title TEXT, canonical_year INTEGER, regional_year INTEGER,
                    total_score REAL NOT NULL, matched_provider_title TEXT,
                    matched_title_source TEXT, score_components TEXT NOT NULL,
                    PRIMARY KEY(review_id, rank),
                    FOREIGN KEY(review_id) REFERENCES metadata_reviews(review_id)
                );
                CREATE INDEX IF NOT EXISTS metadata_reviews_status_created
                    ON metadata_reviews(status, created_at, review_id);
                CREATE TABLE IF NOT EXISTS metadata_review_decision_audit (
                    audit_id TEXT PRIMARY KEY, review_id TEXT NOT NULL,
                    selected_rank INTEGER NOT NULL, provider TEXT NOT NULL,
                    provider_id TEXT NOT NULL, media_type TEXT NOT NULL,
                    decided_at TEXT NOT NULL, actor TEXT, note TEXT,
                    FOREIGN KEY(review_id) REFERENCES metadata_reviews(review_id)
                );
                CREATE TABLE IF NOT EXISTS classification_reviews (
                    review_id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
                    item_id TEXT NOT NULL UNIQUE, source_storage_id TEXT NOT NULL,
                    source_path TEXT NOT NULL, recognition_type TEXT NOT NULL,
                    classification_policy_id TEXT NOT NULL, provider TEXT NOT NULL,
                    provider_id TEXT NOT NULL, media_type TEXT NOT NULL, title TEXT NOT NULL,
                    canonical_year INTEGER, status TEXT NOT NULL, created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL, selected_rank INTEGER, selected_rule_id TEXT,
                    selected_media_library_id TEXT, selected_relative_path TEXT,
                    decided_at TEXT, actor TEXT,
                    FOREIGN KEY(task_id) REFERENCES tasks(task_id),
                    FOREIGN KEY(item_id) REFERENCES task_items(item_id)
                );
                CREATE TABLE IF NOT EXISTS classification_review_choices (
                    review_id TEXT NOT NULL, rank INTEGER NOT NULL, rule_id TEXT NOT NULL,
                    rule_name TEXT NOT NULL, media_library_id TEXT NOT NULL,
                    relative_path TEXT NOT NULL, priority INTEGER NOT NULL,
                    description TEXT NOT NULL, PRIMARY KEY(review_id, rank),
                    FOREIGN KEY(review_id) REFERENCES classification_reviews(review_id)
                );
                CREATE TABLE IF NOT EXISTS classification_review_decision_audit (
                    audit_id TEXT PRIMARY KEY, review_id TEXT NOT NULL,
                    selected_rank INTEGER NOT NULL, rule_id TEXT NOT NULL,
                    media_library_id TEXT NOT NULL, relative_path TEXT NOT NULL,
                    decided_at TEXT NOT NULL, actor TEXT, note TEXT,
                    FOREIGN KEY(review_id) REFERENCES classification_reviews(review_id)
                );
                CREATE INDEX IF NOT EXISTS classification_reviews_status_created
                    ON classification_reviews(status, created_at, review_id);
                CREATE TABLE IF NOT EXISTS processing_workers (
                    worker_id TEXT PRIMARY KEY,
                    label TEXT NOT NULL,
                    registered_at TEXT NOT NULL,
                    heartbeat_interval_seconds REAL NOT NULL,
                    supported_commands TEXT NOT NULL,
                    configuration_snapshot_id TEXT,
                    configuration_snapshot_digest TEXT,
                    runtime_schema_version INTEGER NOT NULL,
                    last_heartbeat_at TEXT NOT NULL,
                    status TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS processing_workers_status_heartbeat
                    ON processing_workers(status, last_heartbeat_at);
                CREATE TABLE IF NOT EXISTS resident_services (
                    instance_id TEXT PRIMARY KEY,
                    service TEXT NOT NULL,
                    registered_at TEXT NOT NULL,
                    last_heartbeat_at TEXT NOT NULL,
                    heartbeat_interval_seconds REAL NOT NULL,
                    runtime_schema_version INTEGER NOT NULL,
                    configuration_snapshot_id TEXT,
                    status TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS resident_services_service_heartbeat
                    ON resident_services(service, status, last_heartbeat_at);
                CREATE TABLE IF NOT EXISTS resident_service_wait_state (
                    instance_id TEXT PRIMARY KEY,
                    service TEXT NOT NULL,
                    waiting_reason TEXT,
                    waiting_detail TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS resident_settings_adoption (
                    instance_id TEXT PRIMARY KEY,
                    service TEXT NOT NULL,
                    published_revision_id TEXT NOT NULL,
                    published_revision_version INTEGER,
                    published_revision_digest TEXT NOT NULL,
                    applied_fields_json TEXT NOT NULL DEFAULT '[]',
                    effective_values_json TEXT NOT NULL DEFAULT '{}',
                    override_source TEXT,
                    reported_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS resident_settings_adoption_service
                    ON resident_settings_adoption(service, reported_at);
                CREATE TABLE IF NOT EXISTS automation_definition_due_state (
                    definition_id TEXT PRIMARY KEY, next_run_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL, last_occurrence_at TEXT,
                    last_task_id TEXT, last_outcome TEXT, last_reason TEXT,
                    last_next_action TEXT, definition_fingerprint TEXT
                );
                CREATE TABLE IF NOT EXISTS automation_definition_occurrences (
                    occurrence_id TEXT PRIMARY KEY, definition_id TEXT NOT NULL,
                    occurrence_at TEXT NOT NULL, emitted_at TEXT NOT NULL,
                    task_id TEXT NOT NULL UNIQUE, definition_fingerprint TEXT NOT NULL,
                    definition_version INTEGER NOT NULL,
                    configuration_revision_id TEXT NOT NULL,
                    configuration_revision_version INTEGER NOT NULL,
                    configuration_revision_digest TEXT NOT NULL,
                    run_mode TEXT NOT NULL, resource_library_id TEXT NOT NULL,
                    source_scope TEXT, item_limit INTEGER NOT NULL,
                    outcome TEXT NOT NULL, reason TEXT, next_action TEXT,
                    UNIQUE(definition_id, occurrence_at)
                );
                CREATE INDEX IF NOT EXISTS automation_definition_occurrences_definition_time
                    ON automation_definition_occurrences(
                        definition_id, emitted_at, occurrence_id
                    );
                CREATE INDEX IF NOT EXISTS automation_definition_occurrences_time
                    ON automation_definition_occurrences(emitted_at, occurrence_id);
                CREATE TABLE IF NOT EXISTS notification_deliveries (
                    delivery_id TEXT PRIMARY KEY, webhook_id TEXT NOT NULL,
                    event_id TEXT NOT NULL, event_type TEXT NOT NULL, body TEXT NOT NULL,
                    status TEXT NOT NULL, attempts INTEGER NOT NULL,
                    next_attempt_at TEXT NOT NULL, created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL, delivered_at TEXT, failure_category TEXT,
                    response_status INTEGER, target_digest TEXT, UNIQUE(webhook_id, event_id)
                );
                CREATE INDEX IF NOT EXISTS notification_due
                    ON notification_deliveries(status, next_attempt_at, created_at);
                CREATE TABLE IF NOT EXISTS security_audit (
                    audit_id TEXT PRIMARY KEY, occurred_at TEXT NOT NULL, principal_id TEXT,
                    method TEXT NOT NULL, route TEXT NOT NULL, action TEXT NOT NULL,
                    outcome TEXT NOT NULL, http_status INTEGER NOT NULL,
                    request_id TEXT NOT NULL, source_address TEXT
                );
                CREATE INDEX IF NOT EXISTS security_audit_occurred
                    ON security_audit(occurred_at, audit_id);
                CREATE TABLE IF NOT EXISTS operational_logs (
                    log_id TEXT PRIMARY KEY, occurred_at TEXT NOT NULL, level INTEGER NOT NULL,
                    component TEXT NOT NULL, event TEXT NOT NULL, task_id TEXT,
                    plan_id TEXT, status TEXT
                );
                CREATE INDEX IF NOT EXISTS operational_logs_time
                    ON operational_logs(occurred_at, log_id);
                """,
    )
    # The same transaction already created the complete current structure,
    # including the Task scheduling/initial-execution evidence and the
    # source-occurrence columns/indexes.  The version mark is the last step.
    connection.execute(_TASK_SCHEDULING_CREATE)
    connection.execute(_TASK_SCHEDULING_ADMISSION_INDEX)
    connection.execute(_TASK_SCHEDULING_CAPACITY_INDEX)
    connection.execute(_TASK_INITIAL_EXECUTIONS_CREATE)
    execute_script(connection, _ACCOUNT_TABLES_CREATE)
    connection.execute(
        "INSERT OR IGNORE INTO schema_version VALUES (?, ?)",
        (STORE_ORIGIN_COMPONENT, SCHEMA_VERSION),
    )
    _advance_runtime_schema_marker(connection)


def _initialize_existing_runtime(connection: sqlite3.Connection) -> None:
    """Validate and minimally adjust one supported current runtime database.

    Runs inside the caller's write transaction.  Every current structure is
    checked before any change. Retired file-operation Tasks and their
    per-item evidence are removed in the same transaction.
    """

    _assert_current_runtime_structure(connection)
    _migrate_manual_recovery_preparation_legacy_columns(connection)
    execute_script(connection, _ACCOUNT_TABLES_CREATE)
    _migrate_account_session_modes(connection)
    _delete_retired_file_operations(connection)
    marker = connection.execute(
        "SELECT version FROM schema_version WHERE component='runtime'"
    ).fetchone()
    if marker is None or int(marker["version"]) != SCHEMA_VERSION:
        _advance_runtime_schema_marker(connection)


def _migrate_account_session_modes(connection: sqlite3.Connection) -> None:
    columns = connection.execute("PRAGMA table_info(account_sessions)").fetchall()
    if any(column["name"] == "persistent" for column in columns):
        return
    connection.execute(
        "ALTER TABLE account_sessions ADD COLUMN "
        "persistent INTEGER NOT NULL DEFAULT 0 CHECK (persistent IN (0, 1))"
    )
    # Absolute expiry never slides and preserves the mode chosen at issuance.
    connection.execute(
        """
        UPDATE account_sessions SET persistent = 1
        WHERE strftime('%s', absolute_expires_at) - strftime('%s', created_at) = ?
        """,
        (int(REMEMBER_ABSOLUTE.total_seconds()),),
    )


def _delete_retired_file_operations(connection: sqlite3.Connection) -> None:
    """Remove only durable state owned by the six retired file commands."""

    connection.execute("DROP TABLE IF EXISTS files_transfers")
    retired_tasks = f"""
        SELECT task_id FROM tasks WHERE {task_command_family_sql("command")} IN (
            'files_direct_command', 'files_delete', 'files_transfer',
            'media_files_direct_command', 'media_files_delete', 'media_files_transfer'
        )
    """
    if connection.execute(f"{retired_tasks} LIMIT 1").fetchone() is None:
        return

    # Children and claim state go first. File locks and operational logs
    # do not have foreign keys, but are also owned by the recorded Task.
    for table in (
        "file_locks",
        "operational_logs",
        "pipeline_evidence",
        "task_scheduling",
        "task_initial_executions",
        "operations_run_display",
        "task_results",
        "task_items",
        "tasks",
    ):
        connection.execute(f"DELETE FROM {table} WHERE task_id IN ({retired_tasks})")


def _assert_current_runtime_structure(connection: sqlite3.Connection) -> None:
    """Refuse a malformed/partial runtime database before any business write."""

    required_columns = {
        "tasks": (
            "scope_path",
            "item_limit",
            "configuration_snapshot_id",
            "configuration_snapshot_digest",
        ),
        "task_items": (
            "progress",
            "source_observed_at",
            "source_storage_path",
            "source_occurrence_id",
            "source_fingerprint",
            "source_fingerprint_state",
            "superseded_by_task_id",
        ),
        "task_results": (
            "source_observed_at",
            "source_occurrence_id",
            "source_fingerprint",
            "source_fingerprint_state",
        ),
        "media_discoveries": (
            "next_observation_at",
            "admission_signature",
            "admission_request_id",
            "auto_prepare",
            "preview_id",
            "definition_origin_json",
            "organize_task_id",
            "storage_scope_json",
        ),
        "media_discovery_observations": ("stable_since",),
        "manual_intent_items": ("source_identity_json",),
        "manual_previews": ("source_scope", "source_scope_id"),
        "manual_recovery_preparations": (
            "selected_item_ids_json",
            "allow_overwrite",
            "allow_source_cleanup",
        ),
        "notification_deliveries": ("target_digest",),
        "operations_run_display": (
            "origin_definition_id",
            "origin_definition_name",
            "origin_kind",
        ),
        "manual_executions": (
            "worker_id",
            "claim_token",
            "claimed_at",
            "claim_expires_at",
            "attempts",
        ),
        "metadata_reviews": (
            "selected_rank",
            "selected_provider",
            "selected_provider_id",
            "selected_media_type",
            "decided_at",
            "actor",
        ),
        "task_scheduling": tuple(TASK_SCHEDULING_COLUMNS),
    }
    for table, columns in required_columns.items():
        present = {
            row["name"] for row in connection.execute(f"PRAGMA table_info({table})").fetchall()
        }
        if not present:
            raise ValueError(
                f"runtime database is missing the current {table} table; the file was not modified"
            )
        missing = [column for column in columns if column not in present]
        if missing:
            raise ValueError(
                f"runtime database is missing current {table} columns: "
                + ", ".join(missing)
                + "; the file was not modified"
            )
    required_tables = {
        "task_scheduling",
        "task_initial_executions",
        "media_discoveries",
        "media_discovery_observations",
        "manual_intents",
        "manual_intent_items",
        "manual_previews",
        "manual_preview_items",
        "manual_executions",
        "manual_execution_items",
        "manual_recovery_preparations",
        "notification_deliveries",
        "operational_logs",
    }
    present_tables = {
        row["name"]
        for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        ).fetchall()
    }
    missing_tables = sorted(required_tables - present_tables)
    if missing_tables:
        raise ValueError(
            "runtime database is missing current V2 tables: "
            + ", ".join(missing_tables)
            + "; the file was not modified"
        )
    required_indexes = {
        "task_scheduling_admission_request",
        "task_items_source_occurrence",
        "task_items_source_storage_path",
        "task_items_source_status",
        "task_results_source_occurrence",
    }
    present_indexes = {
        row["name"]
        for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type='index'"
        ).fetchall()
    }
    missing_indexes = sorted(required_indexes - present_indexes)
    if missing_indexes:
        raise ValueError(
            "runtime database is missing current V2 indexes: "
            + ", ".join(missing_indexes)
            + "; the file was not modified"
        )


def _migrate_manual_recovery_preparation_legacy_columns(connection: sqlite3.Connection) -> None:
    """Schema 58: the shared summary table keeps no retired old-chain column.

    ``manual_recovery_preparations`` is the current same-Task summary table,
    but databases created by earlier accepted code still carry the two
    retired old-chain columns ``analysis_continuation_id`` and
    ``analysis_result_id`` as ``NOT NULL`` without a default, so the
    current insert that no longer writes them would be refused.  The
    minimal structural adjustment is one idempotent table rebuild to the
    current shape: every row keeps its exact identity, status, pin,
    checkpoint version, preview/intent relation, confirmed selection and
    execution link byte-for-byte, and only the two pure retired values are
    dropped with their columns.  No summary, confirmation or effect record
    is deleted, and the inert ``recovery_continuations`` table of an old
    database is not touched.  Like every initialization migration it runs
    inside the runtime initialization transaction, so a failure before the fresh
    table is renamed leaves the previous schema and every row usable by
    the previous code; a later open safely completes the rebuild.
    """

    if not connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='manual_recovery_preparations'"
    ).fetchone():
        return
    present = {
        row["name"]
        for row in connection.execute("PRAGMA table_info(manual_recovery_preparations)").fetchall()
    }
    if not present & {"analysis_continuation_id", "analysis_result_id"}:
        return
    connection.execute(
        """
        CREATE TABLE manual_recovery_preparations_migrate58 (
            preparation_id TEXT PRIMARY KEY, source_task_id TEXT NOT NULL,
            source_item_id TEXT NOT NULL,
            analysis_task_id TEXT NOT NULL,
            intent_id TEXT NOT NULL, preview_id TEXT NOT NULL UNIQUE,
            intent_version INTEGER NOT NULL,
            checkpoint_version TEXT NOT NULL,
            input_fingerprint TEXT NOT NULL,
            configuration_snapshot_id TEXT NOT NULL,
            configuration_snapshot_digest TEXT NOT NULL,
            actor TEXT NOT NULL, status TEXT NOT NULL, current INTEGER NOT NULL,
            authorization_id TEXT UNIQUE, execution_id TEXT,
            selected_item_ids_json TEXT NOT NULL DEFAULT '[]',
            allow_overwrite INTEGER NOT NULL DEFAULT 0,
            allow_source_cleanup INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            FOREIGN KEY(source_task_id) REFERENCES tasks(task_id),
            FOREIGN KEY(source_item_id) REFERENCES task_items(item_id),
            FOREIGN KEY(intent_id) REFERENCES manual_intents(intent_id),
            FOREIGN KEY(preview_id) REFERENCES manual_previews(preview_id),
            FOREIGN KEY(authorization_id)
                REFERENCES manual_execution_authorizations(authorization_id),
            FOREIGN KEY(execution_id) REFERENCES manual_executions(execution_id)
        )
        """
    )
    connection.execute(
        """
        INSERT INTO manual_recovery_preparations_migrate58 (
            preparation_id, source_task_id, source_item_id,
            analysis_task_id, intent_id, preview_id, intent_version,
            checkpoint_version, input_fingerprint,
            configuration_snapshot_id, configuration_snapshot_digest,
            actor, status, current, authorization_id, execution_id,
            selected_item_ids_json, allow_overwrite, allow_source_cleanup,
            created_at, updated_at
        )
        SELECT
            preparation_id, source_task_id, source_item_id,
            analysis_task_id, intent_id, preview_id, intent_version,
            checkpoint_version, input_fingerprint,
            configuration_snapshot_id, configuration_snapshot_digest,
            actor, status, current, authorization_id, execution_id,
            selected_item_ids_json, allow_overwrite, allow_source_cleanup,
            created_at, updated_at
        FROM manual_recovery_preparations
        """
    )
    connection.execute("DROP TABLE manual_recovery_preparations")
    connection.execute(
        "ALTER TABLE manual_recovery_preparations_migrate58 RENAME TO manual_recovery_preparations"
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS manual_recovery_preparations_source "
        "ON manual_recovery_preparations(source_task_id, source_item_id, "
        "current, created_at, preparation_id)"
    )


def _advance_runtime_schema_marker(connection: sqlite3.Connection) -> None:
    """The single place that declares this database to be at ``SCHEMA_VERSION``.

    It is the last durable step of initialization: every additive migration
    of this version must already be in place, so an interrupted or failed
    upgrade keeps the previous version and remains readable by the previous
    code, and a later open simply completes the remaining work.
    """

    connection.execute(
        "INSERT OR REPLACE INTO schema_version VALUES ('runtime', ?)",
        (SCHEMA_VERSION,),
    )
