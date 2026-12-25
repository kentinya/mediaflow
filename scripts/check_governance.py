#!/usr/bin/env python3
"""Read-only validation of the current Task and Markdown size limit."""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

COMMIT_RE = re.compile(r"^[0-9a-f]{40}$")
NO_ACTIVE_TASK = "# NO ACTIVE IMPLEMENTATION TASK"
MAX_MARKDOWN_BYTES = 60 * 1024


def parse_task_base(text: str) -> str | None:
    heading = next((line.strip() for line in text.splitlines() if line.strip()), "")
    if heading == NO_ACTIVE_TASK:
        return None
    if not re.fullmatch(r"# Task: .+", heading):
        raise ValueError(f"TASK.md must start with '# Task: <title>' or '{NO_ACTIVE_TASK}'")
    bases = re.findall(r"^Task Base:[ \t]*([^\n]*)$", text, flags=re.MULTILINE)
    if len(bases) != 1 or not bases[0].strip():
        raise ValueError("TASK.md must declare exactly one Task Base")
    return bases[0].strip()


def _run_git(repo: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo), *args],
        check=False,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        detail = result.stderr.strip() or result.stdout.strip()
        raise ValueError(f"git {' '.join(args)} failed: {detail}")
    return result.stdout


def _check_markdown_sizes(repo: Path) -> None:
    paths = _run_git(repo, "ls-files", "--cached", "--others", "--exclude-standard", "-z")
    oversized: list[str] = []
    for relative_path in paths.split("\0"):
        if not relative_path.endswith(".md"):
            continue
        path = repo / relative_path
        if path.is_file() and path.stat().st_size > MAX_MARKDOWN_BYTES:
            oversized.append(f"{relative_path} ({path.stat().st_size} bytes)")
    if oversized:
        files = ", ".join(sorted(oversized))
        limit = MAX_MARKDOWN_BYTES
        raise ValueError(
            f"Markdown files must not exceed {limit} bytes; split oversized documents: {files}"
        )


def _require_commit(repo: Path, sha: str, label: str) -> None:
    if not COMMIT_RE.fullmatch(sha):
        raise ValueError(f"{label} is not a full commit SHA: {sha}")
    _run_git(repo, "cat-file", "-e", f"{sha}^{{commit}}")


def _require_ancestor(repo: Path, ancestor: str, descendant: str, label: str) -> None:
    result = subprocess.run(
        ["git", "-C", str(repo), "merge-base", "--is-ancestor", ancestor, descendant],
        check=False,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise ValueError(f"{label} {ancestor} is not an ancestor of {descendant}")


def check_repository(repo: Path) -> None:
    repo = repo.resolve()
    _check_markdown_sizes(repo)
    task_base = parse_task_base((repo / "TASK.md").read_text(encoding="utf-8"))
    if task_base is None:
        return
    head_sha = _run_git(repo, "rev-parse", "HEAD").strip()
    _require_commit(repo, task_base, "Task Base")
    _require_ancestor(repo, task_base, head_sha, "Task Base")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path.cwd(), help="repository root")
    args = parser.parse_args(argv)
    try:
        check_repository(args.repo)
    except (OSError, ValueError) as error:
        print(f"governance check failed: {error}", file=sys.stderr)
        return 1
    print("governance check: PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
