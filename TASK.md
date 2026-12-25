# NO ACTIVE IMPLEMENTATION TASK

Filename year parsing now masks frame dimensions such as `1920x1080` before selecting year
evidence, while preserving explicit years, titles and `1x02` episode parsing. Implemented from
`aef849a749cb2e47dc4001a48c16986befb31046`.

Validation: Python ran 2,219 tests (7 skipped); four Chromium Rules/organizing tests, Web static
checks and build, and the installed-wheel smoke test passed. Unchanged Web unit coverage
(1,959 tests) was reused from the base. Docker release validation was not run (daemon unavailable).
