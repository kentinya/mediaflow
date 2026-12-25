# NO ACTIVE IMPLEMENTATION TASK

Settings now applies the Automation statistics timezone without restarting. The unconsumed
`locale` is no longer an editable setting; existing revisions and full configuration package
round trips retain it. Implemented from `2d7736141b221487dba8d421f7d3387d23a270c9`.

Validation: Python discovery passed (2,231 tests, 7 skipped), as did 11 Chromium tests,
static checks, Web build and installed-wheel checks. The Web unit suite's only failure was a
retired-locale assertion, corrected and verified by rerunning 35 Settings tests with the other
1,924 results unchanged. Docker release validation was not run because no daemon was running.
