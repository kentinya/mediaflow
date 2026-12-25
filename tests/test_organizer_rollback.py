import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from mediaflow.application.organizer import OrganizePlanner, OrganizerExecutor
from mediaflow.domain.classification import ClassificationResult
from mediaflow.domain.library import MediaLibrary
from mediaflow.domain.naming import NamingResult
from mediaflow.domain.organizer import (
    AttachmentPlan,
    AttachmentType,
    ExecutionStatus,
    OrganizeOperationType,
    OrganizePolicy,
    RollbackPolicy,
    RollbackStatus,
    StorageLocation,
)
from mediaflow.domain.recognition import RecognitionResult, RecognitionType, RecognitionTypePolicy
from mediaflow.domain.storage import StorageError, StorageErrorCode
from mediaflow.infrastructure.local_storage import LocalStorage, _native_rename_no_replace
from mediaflow.infrastructure.openlist_storage import (
    OpenListClientError,
    OpenListClientErrorKind,
    OpenListStorage,
    OpenListStorageConfig,
)
from tests.test_openlist_storage import FakeOpenListClient


class _Delegate:
    def __init__(self, delegate):
        self._delegate = delegate
        self.storage_id = delegate.storage_id

    def __getattr__(self, name):
        return getattr(self._delegate, name)


class _FailSecondCopy(_Delegate):
    def __init__(self, delegate):
        super().__init__(delegate)
        self.calls = 0

    def copy(self, source, target, *, overwrite=False):
        self.calls += 1
        if self.calls == 2:
            raise RuntimeError("injected copy failure")
        return self._delegate.copy(source, target, overwrite=overwrite)


class _FailSecondLink(_Delegate):
    def __init__(self, delegate):
        super().__init__(delegate)
        self.calls = 0

    def hard_link(self, source, target):
        self.calls += 1
        if self.calls == 2:
            raise RuntimeError("injected link failure")
        return self._delegate.hard_link(source, target)


class _SourceReappearsOnce(_Delegate):
    def __init__(self, delegate, source_path):
        super().__init__(delegate)
        self.source_path = source_path
        self.absent_checks = 0

    def exists(self, path):
        actual = self._delegate.exists(path)
        if path == self.source_path and not actual:
            self.absent_checks += 1
            if self.absent_checks == 2:
                return True
        return actual


class _SourceRemainsReappeared(_SourceReappearsOnce):
    def exists(self, path):
        actual = self._delegate.exists(path)
        if path == self.source_path and not actual:
            self.absent_checks += 1
            return self.absent_checks >= 2
        return actual


class OrganizerRollbackTest(unittest.TestCase):
    @staticmethod
    def _plan(operation=OrganizeOperationType.COPY, *, rollback=True):
        recognition_type = RecognitionType("C", "C")
        policy = RecognitionTypePolicy(
            "type-c",
            recognition_type,
            "C",
            "A",
            "A",
            OrganizePolicy(
                "A",
                operation,
                rollback=RollbackPolicy(enabled=rollback),
            ),
            media_library_id="movies",
        )
        return OrganizePlanner().plan(
            source_storage_id="local",
            source="source.mkv",
            source_storage_path="source.mkv",
            recognition=RecognitionResult(recognition_type, "rule-c"),
            type_policy=policy,
            media_library=MediaLibrary("movies", "Movies", "local", "Movies"),
            naming=NamingResult("Film", "Film.mkv", "A", "C"),
            classification=ClassificationResult("Animation", "A", "C"),
        )

    @staticmethod
    def _with_attachments(plan):
        parent = "Movies/Animation/Film"
        return replace(
            plan,
            attachment_plans=(
                AttachmentPlan(
                    StorageLocation("local", "first.srt"),
                    StorageLocation("local", f"{parent}/Film.srt"),
                    AttachmentType.SUBTITLE,
                    plan.operation,
                ),
                AttachmentPlan(
                    StorageLocation("local", "second.srt"),
                    StorageLocation("local", f"{parent}/Film.zh.srt"),
                    AttachmentType.SUBTITLE,
                    plan.operation,
                ),
            ),
        )

    def test_default_disabled_and_dry_run_are_zero_mutation(self):
        class Exploding:
            def __getattr__(self, name):
                raise AssertionError(f"Storage.{name} was accessed")

        plan = self._plan(rollback=False)
        self.assertFalse(plan.rollback_policy.enabled)
        result = OrganizerExecutor().execute(plan, {"local": Exploding()})
        self.assertEqual(ExecutionStatus.DRY_RUN, result.status)
        self.assertEqual(RollbackStatus.NOT_NEEDED, result.rollback_status)

    def test_move_target_collision_is_not_owned_by_rollback(self):
        with tempfile.TemporaryDirectory() as root:
            storage = LocalStorage("local", root)
            plan = self._plan(OrganizeOperationType.MOVE)
            source, target = Path(root, plan.source), Path(root, plan.target)
            target.parent.mkdir(parents=True)
            source.write_bytes(b"source")
            native = _native_rename_no_replace()
            self.assertIsNotNone(native)

            def rename_with_conflict(source_path: Path, target_path: Path) -> None:
                with target_path.open("xb") as competing_writer:
                    competing_writer.write(b"other file")
                native(source_path, target_path)

            with patch(
                "mediaflow.infrastructure.local_storage._native_rename_no_replace",
                return_value=rename_with_conflict,
            ):
                result = OrganizerExecutor().execute(plan, {"local": storage}, execute=True)

            self.assertEqual(ExecutionStatus.FAILED, result.status)
            self.assertEqual(("destination already exists",), result.errors)
            self.assertEqual("none", result.effect_certainty.value)
            self.assertEqual(RollbackStatus.NOT_NEEDED, result.rollback_status)
            self.assertEqual((), result.rollback_steps)
            self.assertEqual(b"source", source.read_bytes())
            self.assertEqual(b"other file", target.read_bytes())

    def test_attachment_move_collision_preserves_other_file_and_continues(self):
        with tempfile.TemporaryDirectory() as root:
            storage = LocalStorage("local", root)
            plan = self._with_attachments(self._plan(OrganizeOperationType.MOVE))
            for name in ("source.mkv", "first.srt", "second.srt"):
                Path(root, name).write_bytes(name.encode())
            native = _native_rename_no_replace()
            self.assertIsNotNone(native)

            def rename_with_conflict(source_path: Path, target_path: Path) -> None:
                if source_path.name == "first.srt":
                    with target_path.open("xb") as competing_writer:
                        competing_writer.write(b"other subtitle")
                native(source_path, target_path)

            with patch(
                "mediaflow.infrastructure.local_storage._native_rename_no_replace",
                return_value=rename_with_conflict,
            ):
                result = OrganizerExecutor().execute(plan, {"local": storage}, execute=True)

            first, second = result.attachment_results
            self.assertTrue(result.primary_completed)
            self.assertEqual("attachment_collision", first["reason"])
            self.assertEqual("none", first["effect_certainty"])
            self.assertEqual("success", second["status"])
            self.assertEqual(b"first.srt", Path(root, "first.srt").read_bytes())
            self.assertEqual(
                b"other subtitle",
                Path(root, plan.attachment_plans[0].destination.path).read_bytes(),
            )

    def test_copy_attachment_failure_never_compensates_verified_primary(self):
        with tempfile.TemporaryDirectory() as root:
            for name in ("source.mkv", "first.srt", "second.srt"):
                Path(root, name).write_bytes(name.encode())
            storage = _FailSecondCopy(LocalStorage("local", root))
            result = OrganizerExecutor().execute(
                self._with_attachments(self._plan()), {"local": storage}, execute=True
            )
            self.assertEqual(ExecutionStatus.PARTIAL, result.status)
            self.assertEqual(RollbackStatus.NOT_NEEDED, result.rollback_status)
            self.assertEqual((), result.rollback_steps)
            self.assertTrue(result.primary_completed)
            self.assertEqual(Path(root, self._plan().target).read_bytes(), b"source.mkv")
            self.assertEqual(
                result.attachment_results[0]["effect_certainty"], "attempted_unverified"
            )
            self.assertTrue(Path(root, "first.srt").exists())

    def test_lost_native_answer_is_never_probed_or_compensated(self):
        """A Move whose answer was lost keeps one unknown effect, not a rollback.

        The provider reported that the request ended without a definitive
        answer, so the file may have moved.  Probing the target or moving the
        file back would be another native request on the same unproved object;
        the executor records the unknown effect and the known steps instead.
        """

        class _LostNativeAnswer(_Delegate):
            def __init__(self, delegate):
                super().__init__(delegate)
                self.follow_ups = []

            def move(self, source, target, *, overwrite=False):
                return self._delegate.move(source, target, overwrite=overwrite)

            def exists(self, path):
                self.follow_ups.append(("exists", path))
                return self._delegate.exists(path)

            def stat(self, path):
                self.follow_ups.append(("stat", path))
                return self._delegate.stat(path)

        with tempfile.TemporaryDirectory() as root:
            Path(root, "source.mkv").write_bytes(b"media")
            storage = _LostNativeAnswer(LocalStorage("local", root))
            plan = self._plan(OrganizeOperationType.MOVE)

            def lost_native_move(source, target, *, overwrite=False):
                Path(root, target).parent.mkdir(parents=True, exist_ok=True)
                Path(root, source).replace(Path(root, target))
                storage.follow_ups.clear()
                raise StorageError(
                    StorageErrorCode.TIMEOUT,
                    "move",
                    source,
                    "OpenList move failed: timeout",
                    unverified_effect=True,
                )

            storage.move = lost_native_move
            result = OrganizerExecutor().execute(plan, {"local": storage}, execute=True)
            # The already-created parent directory is the only known step.
            self.assertEqual(ExecutionStatus.PARTIAL, result.status)
            self.assertEqual(("CREATE_DIRECTORY",), result.completed_operations)
            self.assertEqual("attempted_unverified", result.effect_certainty.value)
            self.assertEqual(("mutation_outcome",), result.uncertain_effects)
            self.assertEqual(RollbackStatus.NOT_NEEDED, result.rollback_status)
            self.assertEqual((), result.rollback_steps)
            # No verification read, no second Move and no rollback followed the
            # lost answer.
            self.assertEqual([], storage.follow_ups)
            self.assertTrue(Path(root, plan.target).exists())

    def test_openlist_lost_rename_records_the_acknowledged_move_and_intermediate(self):
        """A lost rename answer keeps the Move it acknowledged and its location.

        The provider moved the source under the target directory, then the
        rename request ended without an answer.  The Result keeps the known Move
        step, the rename failure stage and the exact intermediate location; no
        probe, second Move or rollback follows on the same unproved object.
        """

        class _LostRename(FakeOpenListClient):
            def rename(self, path, name, *, overwrite):
                self.calls.append(("rename", path, name, overwrite))
                raise OpenListClientError(OpenListClientErrorKind.TIMEOUT)

        client = _LostRename()
        client.entries["/Downloads/source.mkv"] = client.entry("source.mkv", size=5)
        plan = self._plan(OrganizeOperationType.MOVE)
        for parent in (
            "/Downloads/Movies",
            "/Downloads/Movies/Animation",
            "/Downloads/Movies/Animation/Film",
        ):
            client.entries[parent] = client.entry(parent.rsplit("/", 1)[1], directory=True)
        sleeps: list[float] = []
        storage = OpenListStorage(
            OpenListStorageConfig(
                "local", "OpenList", "https://openlist.invalid", "synthetic", root_path="/Downloads"
            ),
            client,
            sleep=sleeps.append,
        )
        result = OrganizerExecutor().execute(plan, {"local": storage}, execute=True)
        self.assertEqual(ExecutionStatus.PARTIAL, result.status)
        self.assertEqual(("MOVE",), result.completed_operations)
        self.assertEqual("attempted_unverified", result.effect_certainty.value)
        self.assertEqual(
            (
                "mutation_outcome",
                "mutation_stage:rename",
                "intermediate_path:Movies/Animation/Film/source.mkv",
            ),
            result.uncertain_effects,
        )
        self.assertEqual(RollbackStatus.NOT_NEEDED, result.rollback_status)
        self.assertEqual([0.5], sleeps)
        self.assertTrue(
            any(
                "rename failed: timeout" in error and "Movies/Animation/Film/source.mkv" in error
                for error in result.errors
            ),
            result.errors,
        )
        self.assertEqual(
            ["move", "rename"],
            [call[0] for call in client.calls if call[0] in {"move", "rename"}],
        )
        # The lost rename is the final provider request for this item: no probe,
        # compensation or verification read follows it.
        self.assertEqual(
            len(client.calls) - 1,
            max(index for index, call in enumerate(client.calls) if call[0] == "rename"),
        )
        self.assertIn("/Downloads/Movies/Animation/Film/source.mkv", client.entries)

    def test_openlist_lost_rename_only_records_the_rename_stage(self):
        """A same-directory rename uses /api/fs/rename and never claims a Move."""

        class _LostRenameOnly(FakeOpenListClient):
            def move(self, source, target, *, overwrite):
                self.calls.append(("move", source, target, overwrite))
                raise OpenListClientError(OpenListClientErrorKind.TIMEOUT)

        client = _LostRenameOnly()
        client.entries["/Downloads/Movies"] = client.entry("Movies", directory=True)
        client.entries["/Downloads/Movies/One.2001.mkv"] = client.entry("One.2001.mkv", size=5)
        storage = OpenListStorage(
            OpenListStorageConfig(
                "local",
                "OpenList",
                "https://openlist.invalid",
                "synthetic",
                root_path="/Downloads",
            ),
            client,
            sleep=lambda _: self.fail("a timeout must not settle"),
        )
        plan = replace(
            self._plan(OrganizeOperationType.MOVE),
            source="Movies/One.2001.mkv",
            target="Movies/One (2001).mkv",
            source_location=StorageLocation("local", "Movies/One.2001.mkv"),
            destination_location=StorageLocation("local", "Movies/One (2001).mkv"),
            media_library_root="",
            relative_destination="",
        )
        result = OrganizerExecutor().execute(plan, {"local": storage}, execute=True)
        self.assertEqual(ExecutionStatus.FAILED, result.status)
        self.assertEqual((), result.completed_operations)
        self.assertEqual("attempted_unverified", result.effect_certainty.value)
        self.assertEqual(("mutation_outcome", "mutation_stage:rename"), result.uncertain_effects)
        self.assertEqual([], [call for call in client.calls if call[0] == "rename"])

    def test_openlist_lost_attachment_rename_keeps_its_own_known_move(self):
        """A subtitle Move acknowledged before its lost rename stays independent."""

        class _LostAttachmentRename(FakeOpenListClient):
            def rename(self, path, name, *, overwrite):
                self.calls.append(("rename", path, name, overwrite))
                if path.endswith("/first.srt"):
                    raise OpenListClientError(OpenListClientErrorKind.TIMEOUT)
                return super().rename(path, name, overwrite=overwrite)

        client = _LostAttachmentRename()
        for name in ("source.mkv", "first.srt", "second.srt"):
            client.entries[f"/Downloads/{name}"] = client.entry(name, size=5)
        plan = self._with_attachments(self._plan(OrganizeOperationType.MOVE))
        for parent in (
            "/Downloads/Movies",
            "/Downloads/Movies/Animation",
            "/Downloads/Movies/Animation/Film",
        ):
            client.entries[parent] = client.entry(parent.rsplit("/", 1)[1], directory=True)
        storage = OpenListStorage(
            OpenListStorageConfig(
                "local", "OpenList", "https://openlist.invalid", "synthetic", root_path="/Downloads"
            ),
            client,
            sleep=lambda _: None,
        )
        result = OrganizerExecutor().execute(plan, {"local": storage}, execute=True)
        self.assertEqual(ExecutionStatus.PARTIAL, result.status)
        self.assertTrue(result.primary_completed)
        self.assertEqual("attempted_unverified", result.effect_certainty.value)
        first, second = result.attachment_results
        self.assertEqual("failed", first["status"])
        self.assertEqual("attempted_unverified", first["effect_certainty"])
        self.assertEqual(["ATTACHMENT:subtitle:first.srt:MOVE"], first["completed_operations"])
        self.assertEqual("rename", first["mutation_stage"])
        self.assertEqual("Movies/Animation/Film/first.srt", first["intermediate_path"])
        self.assertEqual("not_executed", second["status"])
        self.assertIn("/Downloads/Movies/Animation/Film/first.srt", client.entries)
        attachment_calls = [
            call
            for call in client.calls
            if call[0] in {"move", "rename"} and call[1].endswith(("source.mkv", "first.srt"))
        ]
        self.assertEqual(
            ["move", "rename", "move", "move", "rename"],
            [call[0] for call in attachment_calls],
        )
        # The subtitle's lost rename is the final request of this item.
        self.assertEqual(
            len(client.calls) - 1,
            max(index for index, call in enumerate(client.calls) if call[0] == "rename"),
        )

    def test_same_storage_move_is_restored_after_post_move_failure(self):
        with tempfile.TemporaryDirectory() as root:
            Path(root, "source.mkv").write_bytes(b"media")
            storage = _SourceReappearsOnce(LocalStorage("local", root), "source.mkv")
            plan = self._plan(OrganizeOperationType.MOVE)
            result = OrganizerExecutor().execute(plan, {"local": storage}, execute=True)
            self.assertEqual(ExecutionStatus.FAILED, result.status)
            self.assertEqual(RollbackStatus.SUCCESS, result.rollback_status)
            self.assertEqual(b"media", Path(root, "source.mkv").read_bytes())
            self.assertFalse(Path(root, plan.target).exists())

    def test_hard_link_attachment_failure_keeps_verified_primary_link(self):
        with tempfile.TemporaryDirectory() as root:
            for name in ("source.mkv", "first.srt", "second.srt"):
                Path(root, name).write_bytes(name.encode())
            storage = _FailSecondLink(LocalStorage("local", root))
            plan = replace(
                self._plan(OrganizeOperationType.HARD_LINK),
                link_operation=OrganizeOperationType.HARD_LINK,
            )
            result = OrganizerExecutor().execute(
                self._with_attachments(plan), {"local": storage}, execute=True
            )
            self.assertEqual(ExecutionStatus.PARTIAL, result.status)
            self.assertEqual(RollbackStatus.NOT_NEEDED, result.rollback_status)
            self.assertTrue(result.primary_completed)
            self.assertEqual(
                Path(root, "source.mkv").stat().st_ino, Path(root, plan.target).stat().st_ino
            )
            self.assertTrue(Path(root, "first.srt").exists())

    def test_cross_storage_move_restores_deleted_source(self):
        with (
            tempfile.TemporaryDirectory() as source_root,
            tempfile.TemporaryDirectory() as target_root,
        ):
            Path(source_root, "source.mkv").write_bytes(b"media")
            source = _SourceReappearsOnce(LocalStorage("source", source_root), "source.mkv")
            target = LocalStorage("target", target_root)
            plan = replace(
                self._plan(OrganizeOperationType.MOVE),
                source_storage_id="source",
                target_storage_id="target",
                source_location=StorageLocation("source", "source.mkv"),
                destination_location=StorageLocation("target", self._plan().target),
            )
            result = OrganizerExecutor().execute(
                plan, {"source": source, "target": target}, execute=True
            )
            self.assertEqual(RollbackStatus.SUCCESS, result.rollback_status)
            self.assertEqual(b"media", Path(source_root, "source.mkv").read_bytes())
            self.assertFalse(Path(target_root, plan.target).exists())

    def test_reappeared_move_source_fails_closed_and_retains_target(self):
        with tempfile.TemporaryDirectory() as root:
            Path(root, "source.mkv").write_bytes(b"media")
            storage = _SourceRemainsReappeared(LocalStorage("local", root), "source.mkv")
            plan = self._plan(OrganizeOperationType.MOVE)
            result = OrganizerExecutor().execute(plan, {"local": storage}, execute=True)
            self.assertEqual(ExecutionStatus.PARTIAL, result.status)
            self.assertEqual(RollbackStatus.PARTIAL, result.rollback_status)
            self.assertTrue(Path(root, plan.target).exists())
            self.assertEqual("rollback_safety_error", result.rollback_steps[0].error)

    def test_cross_storage_delete_failure_removes_owned_copy(self):
        class DeleteFails(_Delegate):
            def delete(self, path):
                raise RuntimeError("injected source delete failure")

        with (
            tempfile.TemporaryDirectory() as source_root,
            tempfile.TemporaryDirectory() as target_root,
        ):
            Path(source_root, "source.mkv").write_bytes(b"media")
            source = DeleteFails(LocalStorage("source", source_root))
            target = LocalStorage("target", target_root)
            base = self._plan(OrganizeOperationType.MOVE)
            plan = replace(
                base,
                source_storage_id="source",
                target_storage_id="target",
                source_location=StorageLocation("source", "source.mkv"),
                destination_location=StorageLocation("target", base.target),
            )
            result = OrganizerExecutor().execute(
                plan, {"source": source, "target": target}, execute=True
            )
            self.assertEqual(ExecutionStatus.FAILED, result.status)
            self.assertEqual(RollbackStatus.SUCCESS, result.rollback_status)
            self.assertTrue(Path(source_root, "source.mkv").exists())
            self.assertFalse(Path(target_root, plan.target).exists())

    def test_changed_owned_target_is_never_deleted(self):
        class ChangeBeforeRollback(_Delegate):
            calls = 0

            def stat(self, path):
                if path.endswith("Film.mkv"):
                    self.calls += 1
                    if self.calls == 2:
                        Path(self._delegate._root, path).write_bytes(b"changed")
                return self._delegate.stat(path)

        with tempfile.TemporaryDirectory() as root:
            for name in ("source.mkv", "first.srt", "second.srt"):
                Path(root, name).write_bytes(name.encode())
            storage = ChangeBeforeRollback(LocalStorage("local", root))
            result = OrganizerExecutor().execute(
                self._with_attachments(self._plan()), {"local": storage}, execute=True
            )
            self.assertEqual(ExecutionStatus.PARTIAL, result.status)
            self.assertEqual(RollbackStatus.PARTIAL, result.rollback_status)
            self.assertEqual(Path(root, self._plan().target).read_bytes(), b"changed")
            self.assertFalse(result.primary_completed)
            self.assertEqual("rollback_safety_error", result.rollback_steps[0].error)

    def test_compensation_delete_failure_is_partial(self):
        class RollbackDeleteFails(_Delegate):
            calls = 0

            def stat(self, path):
                entry = self._delegate.stat(path)
                if path.endswith("Film.mkv"):
                    self.calls += 1
                    if self.calls == 2:
                        return replace(entry, size=entry.size + 1)
                return entry

            def delete(self, path):
                if path.endswith("Film.mkv"):
                    raise RuntimeError("injected rollback delete failure")
                return self._delegate.delete(path)

        with tempfile.TemporaryDirectory() as root:
            for name in ("source.mkv", "first.srt", "second.srt"):
                Path(root, name).write_bytes(name.encode())
            storage = RollbackDeleteFails(LocalStorage("local", root))
            result = OrganizerExecutor().execute(
                self._with_attachments(self._plan()), {"local": storage}, execute=True
            )
            self.assertEqual(ExecutionStatus.PARTIAL, result.status)
            self.assertEqual(RollbackStatus.PARTIAL, result.rollback_status)
            self.assertTrue(Path(root, self._plan().target).exists())
            self.assertFalse(result.primary_completed)

    def test_rollback_and_overwrite_is_rejected_before_storage_access(self):
        class Exploding:
            def __getattr__(self, name):
                raise AssertionError(f"Storage.{name} was accessed")

        result = OrganizerExecutor().execute(
            replace(self._plan(), overwrite_authorized=True),
            {"local": Exploding()},
            execute=True,
        )
        self.assertEqual(ExecutionStatus.FAILED, result.status)
        self.assertIn("cannot be combined", result.errors[0])

    def test_failure_before_owned_effect_needs_no_rollback(self):
        with tempfile.TemporaryDirectory() as root:
            result = OrganizerExecutor().execute(
                self._plan(), {"local": LocalStorage("local", root)}, execute=True
            )
            self.assertEqual(ExecutionStatus.FAILED, result.status)
            self.assertEqual(RollbackStatus.NOT_NEEDED, result.rollback_status)
            self.assertEqual((), result.rollback_steps)

    def test_c_identity_and_a_policy_reuse_are_unchanged(self):
        plan = self._plan()
        self.assertEqual("C", plan.recognition_type_id)
        self.assertEqual("A", plan.naming_policy_id)
        self.assertEqual("A", plan.classification_policy_id)
        self.assertEqual("A", plan.organize_policy_id)


if __name__ == "__main__":
    unittest.main()
