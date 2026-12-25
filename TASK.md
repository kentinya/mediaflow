# NO ACTIVE IMPLEMENTATION TASK

The running Notification Worker adopts Active `notifications.pollSeconds` at loop boundaries.
Shorter intervals advance the next idle poll; configuration-only wakes never poll for work.
Unavailable Active grants no delivery authority. Implemented from
`a120fe61a56419d7051e0b52097f589345910561`.

Validation: Python discovery passed (2,232 tests, 7 skipped). Focused Python (127), Chromium
Settings (5), local HTTPS delivery, static checks, Web build and installed-wheel cadence checks
passed. The 1,959 unchanged Web unit tests were reused. Docker release validation was not run
because no daemon was running.
