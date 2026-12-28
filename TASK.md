# Task: Retire unused system path settings

Task Base: bfd67ff746baad7b6d18439768b8ec4cca1dee51

## Goal and scope

Under V2-CONFIG-002/003/005, remove the unused cache, log and export paths from
General Settings and reject them on new configuration imports. Keep the
database locator and operation history path. No migration, audit retention,
or CI performance changes.

## Acceptance and checks

- General Settings and the published settings projection expose only supported paths.
- Focused edits, whole-document publication and package imports reject retired
  paths without changing Active; corrected input can publish. Existing
  immutable revisions and pins are not rewritten.
- [T4 shared gates](docs/development-workflow.md#4-test-levels), including the
  real Chromium Settings journey against Python and SQLite, and installed
  packaging checks.
