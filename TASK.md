# NO ACTIVE IMPLEMENTATION TASK

Production authentication rate limits distinguish clients of one explicitly trusted reverse proxy.
The documented nginx configuration overwrites the forwarded client address; direct connections
keep their own address. Implemented from `471f0787f4886b6ee1711b1d65e4d2445cb2a4da`.

Validation: Python ran 2,213 tests (7 skipped), including real Waitress loopback coverage.
All 17 Chromium authentication checks and the installed-wheel smoke test passed. A live
nginx/Docker deployment was not tested (nginx and Docker daemon unavailable).
