# Task — Preserve saved decisions during Files subset execution

```text
Task ID: files-subset-decision-race
Task Type: STANDALONE MINOR BUG
Parent Slice: NONE
Status: IN PROGRESS
Task Base: edbe763e3f667319c6fee75621d9a5a24c84068f
Difficulty: High
Test Level: T4
Planner / Reviewer: B
```

## Goal

A Files organizing Task keeps each saved four-type decision pending until its own analysis
produces a reviewable plan. Recover an item parked prematurely by an earlier subset's settlement
through the original Task's analysis action. Retain V2-TASK-003/012–014 and V2-OPS-010/012/016/018.

## Implementation Scope

1. Reproduce the race through the authenticated decision, analysis and confirmation routes with
   SQLite and synthetic providers. Trace the Worker selection and plan publication separately.
2. Preserve pending decisions when a Files execution or analysis pass releases its slot. Publish
   waiting confirmation from the exact persisted plan. Keep existing cancellation, pins and fences.
3. Verify that an affected existing item can re-enter the same Task's analysis using its own saved
   decision, plan and execution evidence. Keep normal confirmation and non-replay behavior.

## Acceptance Criteria

- A's explicit subset runs while B's decision is saved. A's settlement preserves B's decision and
  pending analysis stage and releases its slot. B has no confirmable summary yet.
- The original analysis action uses the same Task/pin, and only Worker publication proves the plan
  is ready. No Storage mutation occurs before a fresh explicit confirmation. Only B is executed
  afterward. A's completed or uncertain outcome and execution evidence remain intact.
- A previously misclassified item recovers via the same action. A genuine reviewable confirmation
  and items with execution history are not reset. Existing request/version, queue and readback
  semantics apply when a submission is stale, repeated, refused or its response is unavailable.

## Required Tests

Developer runs the directly affected integration, workflow and persistence modules:

```sh
.venv/bin/python -m unittest tests.test_manual_task_engine tests.test_task_item_metadata_search \
  tests.test_task_scheduling tests.test_task_scheduling_fencing tests.test_operations_task_center \
  tests.test_processing_checkpoint tests.test_media_discovery tests.test_task_source_ownership_race \
  tests.test_task_persistence tests.test_manual_organize_execution tests.test_task_flow_status
```

B independently reproduces the Files and Task Center journey, verifies the same-version recovery
and non-replay cases, and runs the applicable shared T4 gates in the workflow.

## Non-goals

Deployment, migrations, changes to the four recovery types, and new execution or replay entrances.
