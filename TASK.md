# NO ACTIVE IMPLEMENTATION TASK

Local Storage moves without overwrite use an atomic no-replace rename. A destination collision
preserves both files; the organizer does not claim the competing target for rollback. Explicit
overwrite remains unchanged. Implemented from `bf69173fc793e81bb509bc62a92b01a3eac7ca6d`.

Validation on macOS: Python ran 2,210 tests (7 skipped), including the Local move and rollback
regressions. Three native Chromium organizing checks and the installed-wheel smoke test passed.
Linux/Docker release validation remains pending because the Docker daemon was unavailable.
