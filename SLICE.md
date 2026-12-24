# Slice 67 — SQLite runtime persistence boundaries

```text
Slice ID: 67
Name: SQLite Runtime Persistence Boundaries
Owner: A — Slice Owner / Architect / Final Reviewer
Status: ACTIVE
Base SHA: 444f1a1e783a1a411caa6120df0d3ecbc06e5c3b
Implementation Head: NOT SET
Working Branch: main
Development Authorization: USER AUTHORIZED SQLITE RUNTIME SPLIT
Risk: High
Target Test Level: T4
Next Action: IMPLEMENT THE RUNTIME PERSISTENCE SPLIT
```

## User outcome and existing surfaces

Keep the existing runtime SQLite behavior while giving independently changing persistence
responsibilities clear code boundaries. Existing Web sign-in and API token management, resident
service status, operational logs and audit, Files organizing, Task Center and Automation use
the same database and durable evidence. This Slice covers the runtime SQLite adapter only.

Required contracts are [Durable Tasks and recovery](docs/architecture.md#durable-tasks-results-and-recovery),
[Manual organize](docs/product-experience.md#manual-organize), [Task Center](docs/product-experience.md#task-center-and-task-results),
[Automation](docs/product-experience.md#automation), `REQ-TASK-005–007`, `REQ-LOG-001–003`,
`V2-AUTH-004/005/007–011`, `V2-TASK-002–004/008/012–014` and `V2-OPS-010/012/016–018`.

## Required outcomes and boundaries

1. Isolate operational logging and security audit persistence, accounts/sessions/tokens and their
   audit, and resident registration/settings evidence. Reuse the runtime connection and lifecycle.
2. Group Task Center/Automation read models with their runtime query SQL. Keep historical
   attribution, query scopes, counts, cursors and order consistent across the existing consumers.
3. Give organizing admission/source ownership, plan and confirmation persistence, and Worker
   scheduling and outcome publication named code boundaries. Each existing cross-table write
   retains its original connection, lock, transaction owner, rollback, fencing and callback order.
   Retain `SQLiteTaskRepository` as the compatibility entry point.

The schema, startup compatibility, existing data, routes, permissions, commands, storage effects
and operating semantics are fixed. Configuration-object restructuring, frontend work, migrations
and deployment are outside this Slice.

## Acceptance and validation

- Baseline and candidate expose the same repository entry points and schema. A database created
  through baseline entry points can reopen under the candidate with its existing evidence.
- Verify real sign-in/setup/reset, token authority, resident registration and readback,
  operational-log pagination/retention and durable audit attribution with isolated fixtures.
- Verify Task Center/Automation authorized queries and pagination, exact request reconciliation,
  atomic source admission, claim loss, safe subset continuation, and file outcome preservation.
  A saved decision awaiting its own analysis survives another subset's settlement. Completed
  siblings and uncertain effects remain protected from replay.
- Developer runs the directly affected suites. B performs the [T4 gates](docs/development-workflow.md#6-test-levels)
  and critical real-journey acceptance on the submitted candidate. A independently reviews Base..Head.

## Prior work checkpoint

Slice 66 remains accepted at `90d3299eb8be56b38766196c363d5f107cb3fa8f`. The previous standalone
Files subset-decision Task is preserved at `49cadcab589f5a01263784a1f976b6c3a5a6089b:TASK.md`,
with original Base `edbe763e3f667319c6fee75621d9a5a24c84068f` and implementation checkpoint
`49cadcab589f5a01263784a1f976b6c3a5a6089b`. Its implementation is in this baseline and its
independent acceptance remains pending.

## Closure packet and A Final Review

Pending.
