# NO ACTIVE IMPLEMENTATION TASK

Automatic Runs once and due runs no longer spend the primary-file quota on history-gated or
already-owned sources. Refusal evidence and the atomic admission checks remain unchanged.
Implemented from `f352230af60a863d7c674e46daef6facce5a3162`.

Validation: Python ran 2,203 tests (7 skipped); Vitest passed 1,959 tests; 23 native Chromium
checks and the installed-wheel smoke test passed. Docker smoke was not run (daemon unavailable).
