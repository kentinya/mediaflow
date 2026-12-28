# NO ACTIVE IMPLEMENTATION TASK

Runtime and managed configuration SQLite connections enable foreign keys and
set a five-second busy timeout. Runtime reopening keeps the selected journal
mode and does not clean up historical rows.

T4 validation: Python offline suite (2,276 tests, 7 fixture-gated skips), Web CI
(1,968 unit tests and production build), four real Python/SQLite Chromium
journeys, installed wheel and recovery, and Docker fresh deployment,
restart/fault and release-security smoke checks.
