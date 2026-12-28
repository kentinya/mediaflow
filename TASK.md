# NO ACTIVE IMPLEMENTATION TASK

Organizing Auto Metadata now looks up episode-only filenames as TV. It verifies the episode in
the parsed season (including S00) or season 1 if omitted, and uses the verified season for naming.
Metadata correction defaults to the actual lookup type. Explicit policies and matching gates
are unchanged.

T4 validation: 2,292 offline Python tests (7 environment-gated skips), 1,968 Web tests,
four real and 19 mock-API Chromium journeys, static checks, production build, installed-wheel
smoke, and Docker release-security and restart/fault smokes.
