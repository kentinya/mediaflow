# Task: Fix organizing metadata title evidence

Task Base: 4b5168ede80d8e40d41729ffae516b73c4eec341

## Goal and scope

Fix organizing title evidence for English titles in localized TMDB results and for
disc-release annotations in filenames. Keep the configured provider and detail
locale, thresholds, enrichment limit, and existing review/episode checks. No
production configuration, deployment, live Tasks, or media changes.

## Acceptance and checks

- An offline TMDB organizing regression starts with the right work ranked third.
  A bounded English search recovers title evidence and the configured-locale
  detail and season confirm the requested episode. Ambiguity, missing episodes,
  and insufficient request budget do not produce a plan.
- The reported disc filenames keep their real titles and years. Real bracketed
  and mixed-script titles stay intact; a title-less source does not query the
  provider using its library root.
- REQ-PARSE-001/002/003, REQ-META-001/004/005/008/010, REQ-ORG-003/004/005 and
  V2-TASK-002/003. Run applicable T4 shared and native gates in
  [Development Workflow](docs/development-workflow.md#4-test-levels).

## Validation

- Focused parser, metadata and ResourceLibrary pipeline: 108 tests passed.
- Offline Python regression: 2,368 tests run, 7 skipped, no failures.
- Governance, Ruff, compilation, dependency/sample configuration, wheel build
  and installed-wheel smoke passed.
- Native Chromium: 9 metadata/recovery, 2 OpenList and 3 Automation checks
  passed. Initial parallel trace output collided; the affected suites passed
  with separate output directories. The broader browser command was blocked by
  the focused harness already listening on its port.
- Web install, typecheck, lint, formatting and build passed. Full Vitest:
  1,967 passed, one notification pagination assertion failed
  (`NotificationRouter.test.tsx:5174`); Web source is unchanged.
- Docker release smoke remains pending: the local daemon is unavailable.
  Evidence: `.git/validation-metadata-titles.YL745F/`. No deployment.
