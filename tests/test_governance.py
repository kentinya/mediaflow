from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "check_governance.py"
NO_ACTIVE_TASK = "# NO ACTIVE IMPLEMENTATION TASK\n"


class GovernanceCheckTests(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory(prefix="mediaflow-governance-")
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name)
        self.task = self.repo / "TASK.md"
        self.git("init", "-q")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "user.name", "Governance Test")
        self.task.write_text(NO_ACTIVE_TASK, encoding="utf-8")
        self.git("add", "TASK.md")
        self.git("commit", "-qm", "base")
        self.base = self.git("rev-parse", "HEAD")

    def git(self, *args: str) -> str:
        result = subprocess.run(
            ["git", "-C", str(self.repo), *args],
            check=True,
            capture_output=True,
            text=True,
        )
        return result.stdout.strip()

    def run_check(self, repo: Path | None = None) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(SCRIPT), "--repo", str(repo or self.repo)],
            check=False,
            capture_output=True,
            text=True,
        )

    def test_current_repository_passes(self) -> None:
        result = self.run_check(ROOT)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_no_active_task_passes_without_other_planning_files(self) -> None:
        self.task.write_text(NO_ACTIVE_TASK + "\nPrevious task verified.\n", encoding="utf-8")
        result = self.run_check()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_active_task_passes_with_ancestor_base_and_leaves_workspace_intact(self) -> None:
        self.git("commit", "--allow-empty", "-qm", "intervening checkpoint")
        template = (ROOT / "Task" / "TEMPLATE.md").read_text(encoding="utf-8")
        task = template.replace("[short title]", "Correct a workflow").replace(
            "[full starting commit SHA]", self.base
        )
        self.task.write_text(task, encoding="utf-8")
        before_status = self.git("status", "--porcelain")
        result = self.run_check()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.task.read_text(encoding="utf-8"), task)
        self.assertEqual(self.git("status", "--porcelain"), before_status)

    def test_missing_task_fails(self) -> None:
        self.task.unlink()
        result = self.run_check()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("TASK.md", result.stderr)

    def test_invalid_task_heading_fails(self) -> None:
        for text in ("", "# Task:\n", "# NO ACTIVE IMPLEMENTATION TASK BUT EDITING\n"):
            with self.subTest(text=text):
                self.task.write_text(text, encoding="utf-8")
                result = self.run_check()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("TASK.md must start", result.stderr)

    def test_active_task_requires_one_base(self) -> None:
        for fields in ("", "Task Base: \n", f"Task Base: {self.base}\nTask Base: {self.base}\n"):
            with self.subTest(fields=fields):
                self.task.write_text(f"# Task: Some work\n\n{fields}", encoding="utf-8")
                result = self.run_check()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("exactly one Task Base", result.stderr)

    def test_base_must_be_a_full_existing_ancestor_sha(self) -> None:
        unrelated = self.git(
            "commit-tree", self.git("rev-parse", "HEAD^{tree}"), "-m", "unrelated root"
        )
        for base, error in (
            (self.base[:8], "full commit SHA"),
            ("0" * 40, "cat-file"),
            (unrelated, "not an ancestor"),
        ):
            with self.subTest(base=base):
                self.task.write_text(f"# Task: Some work\n\nTask Base: {base}\n", encoding="utf-8")
                result = self.run_check()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(error, result.stderr)

    def test_markdown_size_limit(self) -> None:
        path = self.repo / "reference.md"
        path.write_bytes(b"x" * (60 * 1024))
        result = self.run_check()
        self.assertEqual(result.returncode, 0, result.stderr)

        path.write_bytes(b"x" * (60 * 1024 + 1))
        result = self.run_check()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("reference.md", result.stderr)
        self.assertIn("split oversized documents", result.stderr)


if __name__ == "__main__":
    unittest.main()
