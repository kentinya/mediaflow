# NO ACTIVE IMPLEMENTATION TASK

Reopening an initialized configuration store no longer requests a write lock. Schema creation and
missing cursor-key repair still recheck and write atomically. Journal mode is unchanged.
Implemented from `13cf0fd3578ea16bdef23f302e378f47d0d026b7`.

Validation: the new publication regression reproduced the old five-second lock failure and passes
with the fix. Python discovery passed (2,235 tests, 7 skipped), as did static checks, 1,959 Web unit
tests, the Web build, 12 Chromium journeys and installed-wheel checks. Docker release validation
was not run because no daemon was running.
