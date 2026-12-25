# Claude Code Instructions

@AGENTS.md

Follow [AGENTS.md](AGENTS.md) and the sole [Development Workflow](docs/development-workflow.md).
Use `TASK.md` for the authorized implementation scope. A planning-only request does not authorize
implementation. Delegate only when explicitly requested.

Proceed through authorized in-scope work, necessary fixes, affected tests and applicable acceptance
gates. Report actual results. Do not ask whether to continue an obvious authorized step.

Ask only for material ambiguity, missing external authority/credentials, destructive effects or
risk of overwriting unrelated work. Before planning/implementation run `scripts/check_governance.py`
and preserve all pre-existing dirty/private files. Ordinary local checkpoints are allowed;
push, destructive Git and history rewriting require explicit authorization.
