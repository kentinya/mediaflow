# NO ACTIVE IMPLEMENTATION TASK

The API keeps a 90-day security audit window and removes expired rows in
background transactions of up to 500. It retries failed batches without blocking
operational-log cleanup. Account and configuration audits, Tasks, and Results
are outside this policy.

T4 validation: Python discovery (2,267 tests, 7 fixture-gated skips), installed
wheel and recovery, and Docker release-security, restart/fault, and fresh
deployment with and without media mounts.
