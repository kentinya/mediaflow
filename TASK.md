# NO ACTIVE IMPLEMENTATION TASK

Runtime startup rejects stores missing `pipeline_evidence` before configuration publication.
Reopening preserves retired file-operation data without changing the schema version or fresh layout.
SMB bounds in-flight I/O, preserves shared sessions on timeout, and retains the verified copy
when cross-Storage source deletion has an unverified outcome.
Implemented from `be4e0c269d42b177a184ab7281238a50d0e3302a`.

T4 validation passed: 155 focused tests; Python discovery (2,248 tests, 7 fixture-gated skips);
1,959 Web unit tests and 18 Chromium journeys; isolated Samba, installed wheel and recovery,
and Docker malformed-startup, same-version restart and release-security checks.
