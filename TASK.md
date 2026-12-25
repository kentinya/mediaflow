# NO ACTIVE IMPLEMENTATION TASK

Web sessions store the remember choice and enforce 12-hour or 7-day idle limits, with the existing
24-hour and 30-day absolute limits. Existing current stores backfill the original mode atomically.
Implemented from `1f40ac6a398de71acc7f37ac51499deb51f20f58`.

Validation: Python ran 2,222 tests (7 skipped); all 17 Chromium account journeys, Web static checks,
the Web build and the installed-wheel smoke passed. Unchanged Web unit coverage (1,959 tests) was
reused. Docker release validation was not run (daemon unavailable).
