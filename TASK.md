# NO ACTIVE IMPLEMENTATION TASK

Organizing metadata now compares clearly separated Chinese and English titles alongside the full
query and counts only the best title match. If the full query has no usable candidate, it searches
those alternatives within the existing request budget and deduplicates results before scoring.
Both reported TV titles reach the unchanged 90-point threshold in the Files preview.

T4 validation: 2,303 offline Python tests (7 environment-gated skips), 1,968 Web tests,
five real and 19 mock-API Chromium journeys, static checks, production build, installed-wheel
smoke, and Docker release-security and restart/fault smokes.
