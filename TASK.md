# NO ACTIVE IMPLEMENTATION TASK

OpenList full listings and paged metadata lookups stop after 100 pages and never treat an
incomplete walk as absence. Business errors follow status codes except for the explicit 403
file-conflict response. Modification times require an explicit offset and are normalized to UTC.

T4 validation: 130 focused tests; Python discovery (2,258 tests, 7 fixture-gated skips);
Web quality gates (1,959 Vitest results reused with the same Web tree); Chromium Files → Worker
against loopback OpenList; 47 installed-wheel OpenList tests; Docker release-security and
restart/fault smoke checks.
