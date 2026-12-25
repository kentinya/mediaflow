# NO ACTIVE IMPLEMENTATION TASK

Full JSON publication and configuration package import accept request bodies up to 1,500,000
bytes. Other routes using the shared JSON reader retain the 16 KiB default. Oversized publication
requests leave Active unchanged. Implemented from `984d85be2714ce7815ae49b3c26e7b4bee6afb86`.

Validation: Python ran 2,214 tests (7 skipped); 1,959 Web unit tests, 24 Chromium Settings tests
and the installed-wheel smoke test passed. Live nginx and Docker deployment checks were not run:
nginx and the Docker daemon were unavailable.
