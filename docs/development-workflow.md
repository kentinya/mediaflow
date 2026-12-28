# MediaFlow Development Workflow

[AGENTS.md](../AGENTS.md) defines permanent product, architecture and safety rules.
[Task](../TASK.md) is the only record of current development scope. Past decisions and evidence
remain in Git.

## 1. Define the Task

For authorized work, use the [Task template](../Task/TEMPLATE.md) to record the starting commit,
goal, scope and observable acceptance criteria. Copy the full output of `git rev-parse HEAD`
at the start of the Task into `Task Base`. Start from actual code, configuration and entry points.
Keep each Task coherent; fixes stay in the same Task. A planning-only request ends with
a proposal in the conversation or PR. Do not start another Task or expand scope without authorization.

Small documentation or development workflow fixes may be made directly. So may small product
corrections with no write effects or changes to permissions, data structures, concurrency or Active
configuration. Keep any existing Task intact and run the applicable checks.

## 2. Implement and verify

The preflight in [scope and workspace control](../AGENTS.md#scope-and-workspace-control) checks the
active Task heading and full ancestor Base, or the no-active notice, plus the Markdown size limit.

Implement the smallest complete change. Run the applicable [checks](#4-test-levels) and report
actual results, skips and gaps. Review the exact candidate when requested or required by a gate.
Record all known blockers; do not describe validation as independent review unless someone other
than the implementer performed it. Do not mark work complete with unmet criteria or missing
required checks. Keep intermediate status in the conversation or PR. When work ends, restore
`# NO ACTIVE IMPLEMENTATION TASK` with a compact result.

## 3. Git and private configuration

Commit coherent changes, not handoff or status transitions by themselves. Review the diff, status
and whitespace before committing. Git permissions and workspace protection are defined in
[AGENTS.md](../AGENTS.md#scope-and-workspace-control).

Use example configs and isolated fixtures for routine validation. Do not read or modify user
runtime databases, production media or secrets for routine checks. Keep `config/alist.json` ignored,
untracked and unstaged. Never expose credentials or private endpoints. Markdown files must not
exceed 60 KiB.

## 4. Test levels

| Level | Use | Required coverage |
|---|---|---|
| T0 — DOC | Documentation or development workflow changes without product or safety changes | Affected text, links and doc consumers, plus `git diff --check`; no full regression |
| T1 — TEST ONLY | Automation for unchanged production behavior | Changed and directly affected tests and static checks |
| T2 — LOCAL | Low-risk behavior within one boundary | Focused/module regression and relevant static checks |
| T3 — INTEGRATION | Application/API/Web/Persistence or comparable cross-layer behavior | Affected integration/native journeys and normal applicable quality gates; full suite when shared impact warrants it |
| T4 — FULL / HIGH RISK | Mutation, Storage, destructive effects, permissions, Active config, schema/migrations, concurrency, core pipeline/safety | Focused/integration coverage, full regression and all applicable safety/packaging/native gates |

Run new, modified and directly affected tests and cover previously failing cases. Then run the
acceptance gates for the selected risk and exact candidate. For UI changes verify the complete
affected journey on the real page. Do not lower the level to avoid a gate or weaken assertions,
hide skips or use retries to mask failures. Missing required evidence stays pending, not PASS.

### Shared full regression commands

Use these for applicable T4 and release validation. Reference shared gates in the Task instead
of copying commands; add only risk-specific checks.

| Area | Commands / required behavior |
|---|---|
| Python quality | `.venv/bin/python scripts/check_governance.py`; `.venv/bin/ruff format --check .`; `.venv/bin/ruff check .`; `.venv/bin/python scripts/run_offline_tests.py`; `.venv/bin/python -m compileall -q mediaflow tests scripts`; `.venv/bin/python -m pip check` |
| Example / forbidden dependencies | The shipped sample is judged by the same loader the services use: `.venv/bin/python -c "import json; from mediaflow.infrastructure.runtime_configuration import load_runtime_configuration; load_runtime_configuration(json.load(open('config/strategy.example.json', encoding='utf-8')))"`. The dependency audit `rg -n -i 'ffprobe\|ffmpeg' mediaflow pyproject.toml` must have no match (exit 1). |
| Web CI (cwd `web/`) | `npm ci`; `npm run typecheck`; `npm run lint`; `npm run format:check`; `npm run test -- run`; `npm run build` |
| Web browser acceptance (cwd `web/`) | `npm run test:e2e` for affected browser journeys; isolated Python/SQLite browser harnesses run only with their exact Playwright config and spec |
| Real application / visual | Affected real Python/API/SQLite/Worker browser journeys against production assets; inspect actual desktop/narrow screenshots and interaction where required |
| Packaging / production | `.venv/bin/python -m pip wheel . --no-deps -w dist`; `.venv/bin/python scripts/wheel_smoke_test.py <exact-wheel>`; installed consumers outside source; applicable Docker/restart proofs; `.venv/bin/python scripts/docker_release_security_smoke_test.py --image <candidate-image>` |
| Persistence / safety | Applicable fresh/reopen/migration/failure-atomicity, RBAC, pins/fences, zero-mutation analysis, explicit authority, C→A identity and completed/uncertain non-replay checks; `git diff --check` |

The offline Python runner rejects and reports attempted non-loopback networking from the test
process even when application code handles the network error. Environment-gated live acceptance
is run separately with explicit test roots and credentials when authorized.

### Evidence and reuse

Report the candidate SHA/range when applicable, actual commands/results, skips, failures and missing
checks. Keep raw evidence in CI or stable ignored storage such as `.git/validation-evidence/<sha>/<run>/`,
with no secrets. Reuse results only when exact source, tests, harness, dependencies, configuration
and artifacts match, or a diff proves a documentation-only change cannot affect execution inputs.
Run missing coverage on the final candidate. Do not claim validation or review that did not occur.
