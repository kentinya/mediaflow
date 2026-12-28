# NO ACTIVE IMPLEMENTATION TASK

nginx preserves the original Host and its port. Same-origin writes compare
the effective HTTP scheme, host and port, without a forwarded-Host fallback.
Default ports normalize to 80 and 443; other ports must match exactly.

T4 validation: Python offline suite (2,283 tests, 7 fixture-gated skips),
five real Chromium account/settings journeys, installed wheel and recovery,
and Docker release-security plus a real nginx non-default-port check.
