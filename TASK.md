# NO ACTIVE IMPLEMENTATION TASK

The API resident periodically prunes operational logs by the published age and count limits,
including when new logging is disabled. Cleanup is fenced to the current Active revision and
does not prune audits or Task evidence. Implemented from `b2470d97a9f2a3a8a7b4103c7f67224ad5db8f2b`.

Validation: Python ran 2,231 tests (7 skipped); four real Chromium Settings journeys, production
API startup/restart retention, static checks, Web build and installed-wheel smoke passed. The
1,959 unchanged Web unit tests were reused. Docker release validation was not run because the
daemon was unavailable.
