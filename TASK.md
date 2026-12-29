# Task: Verify episodic naming after metadata correction

Task Base: c1980fff63bc6820b82de2a4f342ca440d6ac65c

## Goal and scope

In organizing, resolve a TMDB-tagged series folder directly for numeric episodes,
with or without a season subdirectory. Without a season marker, accept only
episodes verified in season 1 and absent from every other season. Remove numeric
inference after selection alone.
Keep stronger episodic evidence and block unverified naming fields. Preserve
same-Task analysis, original pins, per-item confirmation and successful siblings.
No production changes.

## Acceptance and checks

- Verify direct TMDB references, unique and ambiguous cross-season results,
  a missing episode, Chinese season subdirectories, explicit and NFO evidence,
  unchanged untagged numeric files, and no confirmation for missing fields.
- Old incomplete plans are not executed; use the existing zero-mutation
  reanalysis path without replaying successful work.
- REQ-META-002/006/008, REQ-NAME-003/005, REQ-ORG-003/005, REQ-RECOVERY-006/007,
  V2-TASK-003/012–014, V2-OPS-016/021. Run applicable T4 shared and native gates in
  [Development Workflow](docs/development-workflow.md#4-test-levels).

## Validation

- Offline Python: 2,361 tests, 7 skipped. Chromium Python/SQLite/Worker
  metadata and recovery journeys: 8 passed. Static checks and isolated
  installed-wheel smoke passed.
- Docker release smoke remains pending: the local daemon is unavailable.
  Evidence: `.git/validation-tagged-episodes-o1VCuu/`. No deployment.
