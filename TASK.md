# NO ACTIVE IMPLEMENTATION TASK

Password sign-in limits failures by account and trusted source. Unknown names
use a separate bounded source budget; a successful sign-in clears only its own
budget. Setup, reset, proxy trust, and existing sessions are unchanged.

T4 validation: Python offline suite (2,270 tests, 7 fixture-gated skips), Web CI
and 17 real Python account browser tests, installed wheel and recovery, and
Docker release-security, restart/fault, and fresh deployment with and without
media mounts.
