# NO ACTIVE IMPLEMENTATION TASK

API refresh reuses the verified runtime binding while the persisted Active row and offline-restore
locator evidence are unchanged. Cache misses validate before adoption; missing or invalid Active
never falls back to the cached binding. Existing Task pins remain unchanged.

T4 validation: 206 focused tests; Python discovery (2,252 tests, 7 fixture-gated skips);
Web quality gates (1,959 Vitest results reused with the same Web tree); 39 real Chromium
journeys; installed-wheel API and recovery checks; Docker release-security and restart/fault.
For 100 unchanged managed status requests, revision decoding, integrity checks and runtime
loading each dropped from 100 calls to one.
