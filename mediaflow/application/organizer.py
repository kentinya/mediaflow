import fnmatch
import hashlib
import posixpath
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace

from mediaflow.application.attachments import attachment_result_document
from mediaflow.domain.classification import ClassificationResult
from mediaflow.domain.library import MediaLibrary
from mediaflow.domain.logging import Logger, LogLevel
from mediaflow.domain.metadata import MediaIdentity
from mediaflow.domain.naming import NamingResult
from mediaflow.domain.organizer import (
    Conflict,
    ConflictType,
    DirectoryCleanupMode,
    DirectoryCleanupStatus,
    DirectoryCleanupStep,
    DuplicateIdentity,
    ExecutionEffectCertainty,
    ExecutionResult,
    ExecutionStatus,
    OrganizeOperationType,
    OrganizePlan,
    PlanOperation,
    PlanStatus,
    RollbackStatus,
    RollbackStep,
    SourceCleanupProjection,
    StorageLocation,
    compose_destination,
    safe_destination_root,
    unsafe_relative_destination_path,
)
from mediaflow.domain.recognition import RecognitionResult, RecognitionTypePolicy
from mediaflow.domain.storage import (
    Storage,
    StorageEntryType,
    StorageError,
    StorageErrorCode,
    StorageMutationNotApplied,
    StorageMutationRefused,
    storage_mutation_guard,
)


class PlanningError(ValueError):
    pass


class MutationAuthorityRefused(Exception):
    """Internal executor signal that one pending Storage mutation was refused.

    The hook is supplied only by scheduled automatic organization.  This
    exception is never persisted or surfaced as a raw adapter message.
    """

    def __init__(self, boundary: str, error: Exception | None = None) -> None:
        self.boundary = boundary
        self.retry_safe = bool(getattr(error, "retry_safe", False))
        self.verified_effects: tuple[str, ...] = ()
        super().__init__(f"unattended authority refused before {boundary}")


class PartialExecutionError(RuntimeError):
    def __init__(self, message: str, completed: tuple[str, ...]) -> None:
        super().__init__(message)
        self.completed = completed


MutationAuthority = Callable[[OrganizePlan, str], None]


@dataclass(frozen=True)
class _OwnedEffect:
    action: str
    source_storage: Storage
    target_storage: Storage
    source_path: str | None
    target_path: str
    target_size: int | None = None
    target_modified_at: object | None = None
    target_entry_type: object | None = None
    restore_source: bool = False


@dataclass(frozen=True)
class _CleanupOutcome:
    status: DirectoryCleanupStatus
    steps: tuple[DirectoryCleanupStep, ...] = ()
    error: str | None = None
    #: Admitted deletion requests of this one cleanup that ended without a
    #: definitive answer.  Each path may or may not still exist, so the caller
    #: records them as unknown effects and protects them from any later request.
    unverified_paths: tuple[str, ...] = ()


@dataclass(frozen=True)
class OrganizePlanner:
    """Deterministic planning with optional read-only conflict observations."""

    def plan(
        self,
        *,
        source_storage_id: str,
        source: str,
        source_storage_path: str | None = None,
        source_library_root: str = "",
        recognition: RecognitionResult,
        type_policy: RecognitionTypePolicy,
        media_library: MediaLibrary,
        naming: NamingResult,
        classification: ClassificationResult,
        media_identity: MediaIdentity | None = None,
        target_storage: Storage | None = None,
        claimed_destinations: Mapping[str, str] | None = None,
        known_media: Mapping[object, str] | None = None,
    ) -> OrganizePlan:
        if recognition.recognition_type != type_policy.recognition_type:
            raise PlanningError("recognition result and type policy do not match")
        if type_policy.media_library_id != media_library.library_id:
            raise PlanningError("recognition configuration selected a different media library")
        if not source or not naming.filename:
            raise PlanningError("source and target filename must not be empty")
        composition = compose_destination(
            media_library.root_path,
            classification.relative_path,
            naming.directory,
            naming.directory_segments,
            naming.filename,
        )
        if not composition.safe:
            conflict = Conflict(
                ConflictType.INVALID_DESTINATION,
                source,
                "",
                "destination contains an absolute, traversal, or invalid component",
            )
            return self._result(
                source_storage_id,
                source,
                recognition,
                type_policy,
                media_library,
                naming,
                classification,
                media_identity,
                "",
                PlanOperation.SKIP,
                PlanStatus.INVALID,
                (conflict,),
                source_library_root=source_library_root,
            )
        target = composition.target
        storage_source = source_storage_path or source
        if _same_location(source_storage_id, storage_source, media_library.storage_id, target):
            return self._result(
                source_storage_id,
                source,
                recognition,
                type_policy,
                media_library,
                naming,
                classification,
                media_identity,
                target,
                PlanOperation.NOOP,
                PlanStatus.NOOP,
                (),
                source_storage_path,
                source_library_root,
            )
        conflicts: list[Conflict] = []
        if target_storage is not None:
            try:
                destination_exists = target_storage.exists(target)
            except StorageError as error:
                conflicts.append(
                    Conflict(
                        ConflictType.UNKNOWN,
                        source,
                        target,
                        f"destination existence could not be determined: {error.code.value}",
                    )
                )
            else:
                if destination_exists:
                    conflicts.append(
                        Conflict(ConflictType.DESTINATION_EXISTS, source, target, "target exists")
                    )
        claimant = (claimed_destinations or {}).get(target)
        if claimant is not None and _normalize(claimant) != _normalize(source):
            conflicts.append(
                Conflict(
                    ConflictType.TARGET_COLLISION, source, target, f"also claimed by {claimant}"
                )
            )
        if media_identity is not None:
            identities = known_media or {}
            duplicate = identities.get(DuplicateIdentity.from_media_identity(media_identity))
            if duplicate is None:
                duplicate = identities.get(
                    (media_identity.provider.casefold(), media_identity.provider_id)
                )
            if duplicate is not None:
                conflicts.append(
                    Conflict(
                        ConflictType.DUPLICATE_MEDIA,
                        source,
                        target,
                        f"existing media at {duplicate}",
                    )
                )
        operation = _plan_operation(type_policy.organize_policy.operation)
        status = PlanStatus.CONFLICT if conflicts else PlanStatus.READY
        return self._result(
            source_storage_id,
            source,
            recognition,
            type_policy,
            media_library,
            naming,
            classification,
            media_identity,
            target,
            operation,
            status,
            tuple(conflicts),
            source_storage_path,
            source_library_root,
        )

    @staticmethod
    def _result(
        source_storage_id,
        source,
        recognition,
        type_policy,
        media_library,
        naming,
        classification,
        media_identity,
        target,
        operation,
        status,
        conflicts,
        source_storage_path=None,
        source_library_root="",
    ) -> OrganizePlan:
        # operations intentionally remains empty: Phase 11 plans are never executable command lists.
        return OrganizePlan(
            media_library_id=media_library.library_id,
            source_storage_id=source_storage_id,
            target_storage_id=media_library.storage_id,
            source=source,
            # A "." MediaLibrary root contributes no prefix; keep the CLI's
            # no-root plan target exactly the root-relative destination so the
            # local strategy CLI and the formal composition agree byte for
            # byte on the relative target.
            target=(
                target[2:] if target.startswith("./") and media_library.root_path == "." else target
            ),
            recognition_type_id=recognition.recognition_type.type_id,
            naming_policy_id=type_policy.naming_policy_id,
            classification_policy_id=type_policy.classification_policy_id,
            organize_policy_id=type_policy.organize_policy.policy_id,
            operations=(),
            operation=operation,
            media_identity=media_identity,
            naming_result=naming,
            classification_result=classification,
            conflicts=conflicts,
            status=status,
            plan_id=_plan_id(source_storage_id, source, media_library.storage_id, target),
            link_operation=(
                type_policy.organize_policy.operation
                if type_policy.organize_policy.operation
                in {OrganizeOperationType.HARD_LINK, OrganizeOperationType.SOFT_LINK}
                else None
            ),
            media_library_root=media_library.root_path,
            relative_destination=(
                compose_destination(
                    media_library.root_path,
                    classification.relative_path,
                    naming.directory,
                    naming.directory_segments,
                    naming.filename,
                ).relative_destination
                if target
                else ""
            ),
            source_location=(
                StorageLocation(source_storage_id, source_storage_path)
                if source_storage_path and not unsafe_relative_destination_path(source_storage_path)
                else None
            ),
            destination_location=(
                StorageLocation(media_library.storage_id, target)
                if target
                and not target.startswith("/")
                and not unsafe_relative_destination_path(target)
                else None
            ),
            rollback_policy=type_policy.organize_policy.rollback,
            source_library_root=_safe_source_library_root(source_library_root),
            source_directory_cleanup=type_policy.organize_policy.source_directory_cleanup,
        )


def _plan_operation(operation: OrganizeOperationType) -> PlanOperation:
    if operation is OrganizeOperationType.MOVE:
        return PlanOperation.MOVE
    if operation is OrganizeOperationType.COPY:
        return PlanOperation.COPY
    if operation in {OrganizeOperationType.HARD_LINK, OrganizeOperationType.SOFT_LINK}:
        return PlanOperation.LINK
    return PlanOperation.SKIP


def _normalize(path: str) -> str:
    return posixpath.normpath(path.replace("\\", "/"))


def _same_location(source_storage: str, source: str, target_storage: str, target: str) -> bool:
    return source_storage == target_storage and _normalize(source) == _normalize(target)


def _safe_source_library_root(value: str) -> str:
    if not value:
        return ""
    normalized = posixpath.normpath(value.strip("/"))
    if unsafe_relative_destination_path(normalized):
        return ""
    return normalized


def _plan_id(source_storage: str, source: str, target_storage: str, target: str) -> str:
    value = "\x00".join((source_storage, source, target_storage, target)).encode()
    return hashlib.sha256(value).hexdigest()[:20]


class OrganizerExecutor:
    """The sole application boundary authorized to perform planned mutations."""

    def __init__(self, logger: Logger | None = None) -> None:
        self._logger = logger

    def execute(
        self,
        plan: OrganizePlan,
        storages: Mapping[str, Storage],
        *,
        execute: bool = False,
        source_storage_path: str | None = None,
        destination_storage_path: str | None = None,
        resolved_destination: str | None = None,
        mutation_authority: MutationAuthority | None = None,
        cleanup_protected_paths: Sequence[str] = (),
    ) -> ExecutionResult:
        started = time.monotonic()
        display_destination = resolved_destination or plan.target
        resolved_target = _resolved_execution_target(plan)
        if resolved_target is not None and resolved_target != plan.target:
            return self._result(
                plan,
                ExecutionStatus.FAILED,
                started,
                plan.plan_id,
                errors=("plan destination does not match MediaLibrary root and relative path",),
                resolved_destination=display_destination,
            )
        plan_id = plan.plan_id or _plan_id(
            plan.source_storage_id, plan.source, plan.target_storage_id, plan.target
        )
        plan_error = _plan_validation_error(plan)
        if plan_error:
            status = (
                ExecutionStatus.SKIPPED
                if plan.operation in {PlanOperation.NOOP, PlanOperation.SKIP}
                else ExecutionStatus.FAILED
            )
            if status is ExecutionStatus.SKIPPED:
                return self._result(
                    plan,
                    status,
                    started,
                    plan_id,
                    warnings=(plan_error,),
                    resolved_destination=display_destination,
                )
            return self._result(
                plan,
                status,
                started,
                plan_id,
                errors=(plan_error,),
                resolved_destination=display_destination,
            )
        if not execute:
            return self._result(
                plan,
                ExecutionStatus.DRY_RUN,
                started,
                plan_id,
                warnings=("dry-run: no Storage mutation was executed",),
                resolved_destination=display_destination,
            )
        if plan.rollback_policy.enabled and plan.overwrite_authorized:
            return self._result(
                plan,
                ExecutionStatus.FAILED,
                started,
                plan_id,
                errors=("rollback cannot be combined with overwrite authorization",),
                resolved_destination=display_destination,
                rollback_status=RollbackStatus.NOT_NEEDED,
            )
        validation_error = _storage_validation_error(plan, storages)
        if validation_error:
            status = (
                ExecutionStatus.SKIPPED
                if plan.operation in {PlanOperation.NOOP, PlanOperation.SKIP}
                else ExecutionStatus.FAILED
            )
            return self._result(
                plan,
                status,
                started,
                plan_id,
                errors=(validation_error,),
                resolved_destination=display_destination,
            )

        source_storage = storages[plan.source_storage_id]
        target_storage = storages[plan.target_storage_id]
        capability_error = _operation_capability_error(plan, source_storage, target_storage)
        if capability_error:
            return self._result(
                plan,
                ExecutionStatus.FAILED,
                started,
                plan_id,
                errors=(capability_error,),
                resolved_destination=display_destination,
            )
        storage_source = (
            source_storage_path
            or (plan.source_location.path if plan.source_location else None)
            or plan.source
        )
        storage_target = (
            destination_storage_path
            or (plan.destination_location.path if plan.destination_location else None)
            or plan.target
        )
        parent = posixpath.dirname(storage_target)
        created: list[str] = []
        completed: list[str] = []
        effects: list[_OwnedEffect] = []
        mutation_attempted = False
        try:
            if not source_storage.exists(storage_source):
                return self._result(
                    plan,
                    ExecutionStatus.FAILED,
                    started,
                    plan_id,
                    errors=("source does not exist",),
                    resolved_destination=display_destination,
                )
            source_size = source_storage.stat(storage_source).size
            if target_storage.exists(storage_target) and not plan.overwrite_authorized:
                return self._result(
                    plan,
                    ExecutionStatus.FAILED,
                    started,
                    plan_id,
                    errors=("destination already exists",),
                    resolved_destination=display_destination,
                )
            if parent and not target_storage.exists(parent):
                missing_directories = (
                    _missing_directories(target_storage, parent)
                    if plan.rollback_policy.enabled
                    else (parent,)
                )
                self._check_mutation_authority(plan, "CREATE_DIRECTORY", mutation_authority)
                mutation_attempted = True
                target_storage.create_directory(parent)
                created.extend(missing_directories)
                completed.append("CREATE_DIRECTORY")
                if plan.rollback_policy.enabled:
                    for directory in missing_directories:
                        directory_entry = target_storage.stat(directory)
                        effects.append(
                            _OwnedEffect(
                                "DELETE_DIRECTORY",
                                target_storage,
                                target_storage,
                                None,
                                directory,
                                getattr(directory_entry, "size", None),
                                getattr(directory_entry, "modified_at", None),
                                getattr(directory_entry, "entry_type", None),
                            )
                        )
            mutation_attempted = True
            self._mutate_and_record(
                plan,
                source_storage,
                target_storage,
                storage_source,
                storage_target,
                plan.operation.value,
                effects,
                mutation_authority=mutation_authority,
            )
            completed.append(plan.operation.value)
            if not target_storage.exists(storage_target):
                raise RuntimeError("destination verification failed")
            target_entry = target_storage.stat(storage_target)
            if plan.operation is not PlanOperation.LINK and target_entry.size != source_size:
                raise RuntimeError("destination verification failed: size mismatch")
            if plan.operation is PlanOperation.LINK:
                expected_type = (
                    StorageEntryType.SYMLINK
                    if plan.link_operation is OrganizeOperationType.SOFT_LINK
                    else StorageEntryType.FILE
                )
                if target_entry.entry_type is not expected_type:
                    raise RuntimeError("destination verification failed: link type mismatch")
            if plan.operation is PlanOperation.MOVE and source_storage.exists(storage_source):
                raise RuntimeError("move verification failed: source still exists")
        except MutationAuthorityRefused as error:
            return self._authority_failure_result(
                plan,
                started,
                plan_id,
                created,
                completed,
                effects,
                mutation_attempted,
                error,
                display_destination,
            )
        except StorageMutationRefused as error:
            # A live execution-control or authority check refused a native
            # request that had not been sent yet.  An earlier acknowledged Move
            # of the same file stays recorded, but no probe, compensation or
            # verification request follows it.
            completed.extend(error.known_steps)
            return self._failure_result(
                plan,
                started,
                plan_id,
                created,
                completed,
                effects,
                mutation_attempted,
                str(error),
                display_destination,
                mutation_authority,
                unverified_effect=True,
                intermediate_path=error.intermediate_path,
                mutation_stage=error.stage,
            )
        except PartialExecutionError as error:
            completed.extend(error.completed)
            return self._failure_result(
                plan,
                started,
                plan_id,
                created,
                completed,
                effects,
                mutation_attempted,
                str(error),
                display_destination,
                mutation_authority,
            )
        except (StorageError, RuntimeError, OSError) as error:
            # A provider that acknowledged an earlier native request of this
            # same file records that known step beside its unknown final effect.
            completed.extend(getattr(error, "known_steps", ()))
            if isinstance(error, StorageMutationNotApplied) and not completed:
                mutation_attempted = False
            return self._failure_result(
                plan,
                started,
                plan_id,
                created,
                completed,
                effects,
                mutation_attempted,
                str(error),
                display_destination,
                mutation_authority,
                unverified_effect=getattr(error, "unverified_effect", False),
                intermediate_path=getattr(error, "intermediate_path", None),
                mutation_stage=getattr(error, "mutation_stage", None),
            )
        # The provider boundary was already crossed for this attempt.  An
        # unexpected exception from a Storage call is an unknown effect, not a
        # pre-mutation failure: keep the plan, the known steps and the exact
        # paths so the item is settled truthfully instead of losing them.
        except Exception as error:
            if not mutation_attempted:
                raise
            return self._failure_result(
                plan,
                started,
                plan_id,
                created,
                completed,
                effects,
                mutation_attempted,
                str(error),
                display_destination,
                mutation_authority,
                unverified_effect=True,
            )
        # Once verified, the primary is never rolled back or replayed for a sidecar failure.
        attachment_results = self._execute_attachments(
            plan, storages, mutation_authority, completed
        )
        if any(value["status"] != "success" for value in attachment_results):
            uncertain = any(
                value["effect_certainty"] in {"unknown", "attempted_unverified"}
                for value in attachment_results
            )
            return self._result(
                plan,
                ExecutionStatus.PARTIAL,
                started,
                plan_id,
                tuple(created),
                tuple(completed),
                warnings=("primary verified complete; inspect independent attachment results",),
                errors=("unattended authority refused before attachment mutation",)
                if any(value["reason"] == "authority_refused" for value in attachment_results)
                else (),
                rollback_status=RollbackStatus.NOT_NEEDED
                if plan.rollback_policy.enabled
                else RollbackStatus.DISABLED,
                resolved_destination=display_destination,
                effect_certainty=(
                    ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED
                    if uncertain
                    else ExecutionEffectCertainty.VERIFIED_COMPLETE
                ),
                uncertain_effects=("attachment_mutation_outcome",) if uncertain else (),
                primary_completed=True,
                attachment_results=attachment_results,
            )
        cleanup = self._cleanup_source_directories(
            plan,
            source_storage,
            storage_source,
            mutation_authority,
            protected_paths=cleanup_protected_paths,
        )
        completed.extend(step.action for step in cleanup.steps if step.success)
        if cleanup.unverified_paths:
            # One admitted deletion of this cleanup ended without a definitive
            # answer.  The primary Move stays verified and its destination is
            # kept, while the unknown deletions stay recorded as exact paths a
            # later item may neither write to nor clean through.
            return self._result(
                plan,
                ExecutionStatus.PARTIAL,
                started,
                plan_id,
                tuple(created),
                tuple(completed),
                errors=(cleanup.error or "source directory cleanup left an unconfirmed deletion",),
                resolved_destination=display_destination,
                cleanup_status=cleanup.status,
                cleanup_steps=cleanup.steps,
                effect_certainty=ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED,
                uncertain_effects=(
                    "cleanup_mutation_outcome",
                    *(f"unverified_cleanup_path:{path}" for path in cleanup.unverified_paths),
                ),
                primary_completed=True,
                attachment_results=attachment_results,
            )
        if cleanup.status is DirectoryCleanupStatus.REFUSED:
            return self._result(
                plan,
                ExecutionStatus.PARTIAL,
                started,
                plan_id,
                tuple(created),
                tuple(completed),
                errors=(cleanup.error or "unattended authority refused before source cleanup",),
                resolved_destination=display_destination,
                cleanup_status=cleanup.status,
                cleanup_steps=cleanup.steps,
                effect_certainty=ExecutionEffectCertainty.VERIFIED_COMPLETE,
                primary_completed=True,
                attachment_results=attachment_results,
            )
        if cleanup.status is DirectoryCleanupStatus.FAILED:
            return self._result(
                plan,
                ExecutionStatus.PARTIAL,
                started,
                plan_id,
                tuple(created),
                tuple(completed),
                errors=(cleanup.error or "source directory cleanup failed",),
                resolved_destination=display_destination,
                cleanup_status=cleanup.status,
                cleanup_steps=cleanup.steps,
                effect_certainty=ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED,
                uncertain_effects=("mutation_outcome",),
                primary_completed=True,
                attachment_results=attachment_results,
            )
        if cleanup.status is DirectoryCleanupStatus.PARTIAL:
            # Some admitted cleanup effects are known complete and an unknown
            # leftover/blocker stopped the rest: the primary Move stays
            # successful and the partial cleanup is reported with its exact
            # per-entry known effects instead of being collapsed into an
            # all-or-nothing failure.
            return self._result(
                plan,
                ExecutionStatus.PARTIAL,
                started,
                plan_id,
                tuple(created),
                tuple(completed),
                errors=(cleanup.error or "source directory cleanup stopped partially",),
                resolved_destination=display_destination,
                cleanup_status=cleanup.status,
                cleanup_steps=cleanup.steps,
                effect_certainty=ExecutionEffectCertainty.VERIFIED_COMPLETE,
                primary_completed=True,
                attachment_results=attachment_results,
            )
        return self._result(
            plan,
            ExecutionStatus.SUCCESS,
            started,
            plan_id,
            tuple(created),
            tuple(completed),
            warnings=("source directory cleanup stopped safely",)
            if cleanup.status is DirectoryCleanupStatus.STOPPED
            else (),
            resolved_destination=display_destination,
            cleanup_status=cleanup.status,
            cleanup_steps=cleanup.steps,
            effect_certainty=ExecutionEffectCertainty.VERIFIED_COMPLETE,
            primary_completed=True,
            attachment_results=attachment_results,
        )

    def _execute_attachments(self, plan, storages, authority, completed):
        results = []
        stopped = False
        destinations = {(plan.target_storage_id, plan.target.casefold())}
        for attachment in plan.attachment_plans:
            marker = f"ATTACHMENT:{attachment.attachment_type.value}:{attachment.source.path}"
            attempted = False
            steps = ()
            mutation_stage: str | None = None
            intermediate_path: str | None = None
            reason = attachment.blocked_reason
            status, certainty = "not_executed", "none"
            try:
                if stopped:
                    reason = "execution_stopped"
                elif (
                    attachment.destination.storage_id,
                    attachment.destination.path.casefold(),
                ) in destinations:
                    reason = "attachment_collision"
                elif reason is None:
                    source = storages[attachment.source.storage_id]
                    target = storages[attachment.destination.storage_id]
                    if not source.exists(attachment.source.path):
                        reason = "source_missing"
                    elif target.exists(attachment.destination.path):
                        reason = "attachment_collision"
                    else:
                        size = source.stat(attachment.source.path).size
                        attempted = True
                        self._mutate_and_record(
                            replace(plan, overwrite_authorized=False),
                            source,
                            target,
                            attachment.source.path,
                            attachment.destination.path,
                            marker,
                            [],
                            mutation_authority=authority,
                        )
                        steps = (marker,)
                        completed.append(marker)
                        entry = target.stat(attachment.destination.path)
                        expected = (
                            StorageEntryType.SYMLINK
                            if plan.link_operation is OrganizeOperationType.SOFT_LINK
                            else StorageEntryType.FILE
                        )
                        if plan.operation is PlanOperation.LINK:
                            if entry.entry_type is not expected:
                                raise RuntimeError("attachment link verification failed")
                        elif entry.size != size:
                            raise RuntimeError("attachment size verification failed")
                        if plan.operation is PlanOperation.MOVE and source.exists(
                            attachment.source.path
                        ):
                            raise RuntimeError("attachment source removal not verified")
                        status, certainty = "success", "verified_complete"
            except MutationAuthorityRefused as error:
                stopped = True
                reason = "authority_refused"
                steps = tuple(f"{marker}:{step}" for step in error.verified_effects)
                completed.extend(steps)
                status = "failed" if steps else "not_executed"
                certainty = "verified_complete" if steps else "none"
            except StorageMutationRefused as error:
                stopped = True
                reason = "authority_refused"
                steps = tuple(f"{marker}:{step}" for step in error.known_steps)
                completed.extend(steps)
                status = "failed" if attempted else "not_executed"
                certainty = "attempted_unverified" if attempted else "none"
                mutation_stage = error.stage
                intermediate_path = error.intermediate_path
            except StorageMutationNotApplied as error:
                if error.code is StorageErrorCode.ALREADY_EXISTS:
                    reason = "attachment_collision"
                else:
                    status, reason = "failed", "storage_unavailable"
            except (StorageError, RuntimeError, OSError, KeyError) as error:
                reason = "verification_failed" if attempted else "storage_unavailable"
                status = "failed" if attempted else "not_executed"
                certainty = "attempted_unverified" if attempted else "none"
                mutation_stage = getattr(error, "mutation_stage", None)
                intermediate_path = getattr(error, "intermediate_path", None)
                if isinstance(error, PartialExecutionError):
                    steps = tuple(f"{marker}:{step}" for step in error.completed)
                    completed.extend(steps)
                elif isinstance(error, StorageError) and error.known_steps:
                    steps = tuple(f"{marker}:{step}" for step in error.known_steps)
                    completed.extend(steps)
                stopped = attempted
            except Exception:
                # The attachment call crossed its own mutation boundary before
                # raising.  Keep it as an independent unknown effect instead of
                # letting the primary Result lose every attachment identity.
                reason = "verification_failed" if attempted else "storage_unavailable"
                status = "failed" if attempted else "not_executed"
                certainty = "attempted_unverified" if attempted else "none"
                stopped = attempted
            destinations.add(
                (attachment.destination.storage_id, attachment.destination.path.casefold())
            )
            results.append(
                attachment_result_document(
                    plan,
                    attachment,
                    status=status,
                    reason=reason,
                    certainty=certainty,
                    completed=steps,
                    mutation_stage=mutation_stage,
                    intermediate_path=intermediate_path,
                )
            )
        return tuple(results)

    def project_source_cleanup(
        self,
        plan: OrganizePlan,
        storage: Storage,
        storage_source: str,
    ) -> SourceCleanupProjection:
        """Bounded zero-mutation explanation of the pinned cleanup policy.

        Lists the exact confined source parent, matches the currently present
        regular files against the explicitly configured patterns and reports
        every blocking entry.  It performs no mutation and returns no reusable
        Delete token; it is explanatory evidence for the already-pinned
        OrganizePolicy only.
        """

        policy = plan.source_directory_cleanup
        source = posixpath.normpath(storage_source)
        root = posixpath.normpath(plan.source_library_root) if plan.source_library_root else ""
        parent = posixpath.dirname(source)
        matched: list[str] = []
        blocking: list[str] = []
        outcome = "not_applicable"
        confined = (
            bool(parent)
            and parent != root
            and (not root or parent == root or parent.startswith(f"{root}/"))
        )
        if policy.mode is DirectoryCleanupMode.NONE:
            outcome = "disabled"
        elif plan.operation is not PlanOperation.MOVE:
            outcome = "not_applicable"
        elif not confined or parent.startswith("/"):
            outcome = "blocked_boundary"
        else:
            try:
                entries = tuple(storage.list(parent))
            except (StorageError, RuntimeError, OSError):
                entries = ()
                outcome = "unavailable"
            else:
                if len(entries) > policy.max_entries:
                    outcome = "blocked_entry_limit"
                else:
                    for entry in entries:
                        if self._cleanup_entry_matches(parent, entry, policy):
                            matched.append(entry.path)
                        else:
                            blocking.append(entry.path)
                    outcome = (
                        "blocked_unknown_entries"
                        if blocking
                        else "will_delete_matched_files_then_empty_directory"
                        if matched
                        else "directory_would_be_removed"
                    )
        return SourceCleanupProjection(
            parent=parent,
            mode=policy.mode.value,
            ignore_patterns=tuple(policy.ignore_patterns),
            max_parent_directories=policy.max_parent_directories,
            max_entries=policy.max_entries,
            matched_files=tuple(sorted(matched)),
            blocking_entries=tuple(sorted(blocking)),
            expected_directory_outcome=outcome,
        )

    def _cleanup_source_directories(
        self,
        plan: OrganizePlan,
        storage: Storage,
        storage_source: str,
        mutation_authority: MutationAuthority | None,
        *,
        protected_paths: Sequence[str] = (),
    ) -> _CleanupOutcome:
        """Bounded, explicitly-policy-matched source cleanup after a verified Move.

        Every deletion and every directory outcome is recorded independently as
        a :class:`DirectoryCleanupStep` with its known effect.  The cleanup
        starts from a fresh listing of the exact confined source parent,
        re-checks ``maxParentDirectories`` and ``maxEntries``, and requires
        every remaining entry to be a direct regular-file child whose basename
        matches at least one explicitly configured ``ignorePatterns`` rule.
        This is a current-name predicate, not exact-object confirmation: a
        same-name replacement that still matches the declared pattern stays
        inside the policy intent, while any directory, symlink, unknown file,
        changed type, exceeded bound or Storage error stops the not-yet-processed
        scope with a partial known-effect result.  A failure after deleting some
        matched files is a partial cleanup with exact known effects and is never
        automatically replayed.  A ``protected_paths`` entry from an earlier
        item's unverified effect stops the whole candidate directory before
        anything inside it is deleted.
        """

        policy = plan.source_directory_cleanup
        if policy.mode is DirectoryCleanupMode.NONE:
            return _CleanupOutcome(DirectoryCleanupStatus.DISABLED)
        if plan.operation is not PlanOperation.MOVE:
            return _CleanupOutcome(DirectoryCleanupStatus.NOT_APPLICABLE)
        source = posixpath.normpath(storage_source)
        root = posixpath.normpath(plan.source_library_root) if plan.source_library_root else ""
        protected = tuple(
            posixpath.normpath(value) for value in protected_paths if value and value.strip()
        )
        if (
            source.startswith("/")
            or source in {"", ".", ".."}
            or any(part in {"", ".", ".."} for part in source.split("/"))
            or (root and source != root and not source.startswith(f"{root}/"))
        ):
            return _CleanupOutcome(
                DirectoryCleanupStatus.FAILED, error="source cleanup boundary is invalid"
            )
        candidate = posixpath.dirname(source)
        if not candidate or candidate == root:
            return _CleanupOutcome(DirectoryCleanupStatus.NOT_APPLICABLE)
        steps: list[DirectoryCleanupStep] = []
        try:
            for _ in range(policy.max_parent_directories):
                if not candidate or candidate == root:
                    break
                if root and not candidate.startswith(f"{root}/"):
                    return self._cleanup_stop(
                        steps, self._cleanup_failure_status(steps), "source cleanup crossed root"
                    )
                if _cleanup_touches_unproved_path(candidate, protected):
                    steps.append(
                        DirectoryCleanupStep(
                            "STOP_DIRECTORY",
                            candidate,
                            False,
                            "another item's unverified effect covers this directory",
                        )
                    )
                    return self._cleanup_stop(steps, DirectoryCleanupStatus.STOPPED)
                listed = tuple(storage.list(candidate))
                if len(listed) > policy.max_entries:
                    steps.append(
                        DirectoryCleanupStep(
                            "STOP_DIRECTORY", candidate, False, "entry limit exceeded"
                        )
                    )
                    return self._cleanup_stop(steps, DirectoryCleanupStatus.STOPPED)
                if listed:
                    if policy.mode is DirectoryCleanupMode.EMPTY:
                        steps.append(
                            DirectoryCleanupStep(
                                "STOP_DIRECTORY", candidate, False, "directory is not empty"
                            )
                        )
                        return self._cleanup_stop(steps, DirectoryCleanupStatus.STOPPED)
                    if not all(
                        self._cleanup_entry_matches(candidate, entry, policy) for entry in listed
                    ):
                        steps.append(
                            DirectoryCleanupStep(
                                "STOP_DIRECTORY", candidate, False, "unknown entry present"
                            )
                        )
                        return self._cleanup_stop(steps, DirectoryCleanupStatus.STOPPED)
                    # Re-stat every admitted entry immediately before its delete.
                    # A same-name replacement that is still a matching regular
                    # file remains inside the declared policy; a changed entry
                    # type or a vanished entry stops the remaining scope.
                    for entry in listed:
                        observed = storage.stat(entry.path)
                        if observed.entry_type is not StorageEntryType.FILE:
                            steps.append(
                                DirectoryCleanupStep(
                                    "STOP_DIRECTORY",
                                    candidate,
                                    False,
                                    "matched entry type changed",
                                )
                            )
                            return self._cleanup_stop(steps, self._cleanup_failure_status(steps))
                    for entry in listed:
                        self._check_mutation_authority(
                            plan, "CLEANUP_DELETE_IGNORED_FILE", mutation_authority
                        )
                        try:
                            storage.delete(posixpath.join(candidate, entry.name))
                        except MutationAuthorityRefused:
                            raise
                        except Exception as error:  # noqa: BLE001 - settle this one path
                            if not _cleanup_delete_outcome_unknown(error):
                                raise
                            steps.append(
                                DirectoryCleanupStep(
                                    "DELETE_IGNORED_FILE",
                                    entry.path,
                                    False,
                                    "delete reply was not definitive; inspect this path",
                                )
                            )
                            return _CleanupOutcome(
                                self._cleanup_failure_status(steps),
                                tuple(steps),
                                _bounded_error(error),
                                (entry.path,),
                            )
                        steps.append(DirectoryCleanupStep("DELETE_IGNORED_FILE", entry.path, True))
                try:
                    leftover = tuple(storage.list(candidate))
                except StorageError as error:
                    if error.code is not StorageErrorCode.NOT_FOUND:
                        raise
                    # Providers that only enumerate existing prefixes report a
                    # fully emptied virtual prefix as absent rather than empty.
                    leftover = ()
                if leftover:
                    steps.append(
                        DirectoryCleanupStep(
                            "STOP_DIRECTORY", candidate, False, "directory changed before cleanup"
                        )
                    )
                    return self._cleanup_stop(steps, self._cleanup_failure_status(steps))
                self._check_mutation_authority(plan, "CLEANUP_DELETE_DIRECTORY", mutation_authority)
                already_absent = False
                try:
                    still_present = storage.exists(candidate)
                except StorageError as error:
                    if error.code is StorageErrorCode.NOT_FOUND:
                        # Providers that only enumerate existing prefixes report a
                        # fully emptied virtual prefix as absent.
                        still_present = False
                    else:
                        raise
                if not still_present:
                    already_absent = True
                if already_absent:
                    # S3/R2 virtual-prefix semantics: after every admitted
                    # object is removed, a prefix with no remaining objects and
                    # no explicit marker is already absent.  Record the truthful
                    # outcome instead of attempting to delete a fictional
                    # directory object.
                    steps.append(
                        DirectoryCleanupStep(
                            "DIRECTORY_ALREADY_ABSENT", candidate, True, "prefix is already absent"
                        )
                    )
                else:
                    try:
                        storage.delete(candidate)
                    except MutationAuthorityRefused:
                        raise
                    except Exception as error:  # noqa: BLE001 - settle this one path
                        if not _cleanup_delete_outcome_unknown(error):
                            raise
                        steps.append(
                            DirectoryCleanupStep(
                                "DELETE_EMPTY_DIRECTORY",
                                candidate,
                                False,
                                "delete reply was not definitive; inspect this path",
                            )
                        )
                        return _CleanupOutcome(
                            self._cleanup_failure_status(steps),
                            tuple(steps),
                            _bounded_error(error),
                            (candidate,),
                        )
                    steps.append(DirectoryCleanupStep("DELETE_EMPTY_DIRECTORY", candidate, True))
                candidate = posixpath.dirname(candidate)
        except MutationAuthorityRefused as error:
            return _CleanupOutcome(
                DirectoryCleanupStatus.REFUSED,
                tuple(steps),
                _authority_error(error),
            )
        except (StorageError, RuntimeError, OSError) as error:
            # Some admitted cleanup effects may already be known complete: that
            # is a partial cleanup with exact known effects, never a fabricated
            # all-or-nothing result and never an automatic replay.
            status = DirectoryCleanupStatus.PARTIAL if steps else DirectoryCleanupStatus.FAILED
            return _CleanupOutcome(status, tuple(steps), _bounded_error(error))
        except Exception as error:  # noqa: BLE001 - one cleanup scope, still settled
            # A Storage adapter that raised outside its declared error type has
            # still only touched this one cleanup scope: keep the primary Move,
            # its verified destination and every known cleanup step, and record
            # the cleanup as failed instead of losing the whole item outcome.
            return _CleanupOutcome(
                self._cleanup_failure_status(steps),
                tuple(steps),
                _bounded_error(error),
            )
        return _CleanupOutcome(
            DirectoryCleanupStatus.SUCCESS if steps else DirectoryCleanupStatus.NOT_APPLICABLE,
            tuple(steps),
        )

    @staticmethod
    def _cleanup_stop(
        steps: list[DirectoryCleanupStep],
        status: DirectoryCleanupStatus,
        reason: str | None = None,
    ) -> _CleanupOutcome:
        return _CleanupOutcome(status, tuple(steps), reason)

    @staticmethod
    def _cleanup_failure_status(steps: list[DirectoryCleanupStep]) -> DirectoryCleanupStatus:
        """The truthful status of a cleanup that failed or stopped unpredictably.

        A cleanup that already produced at least one known deletion is a PARTIAL
        cleanup with exact known effects; one with no known effect yet is a plain
        FAILED outcome.  This is deliberately distinct from the predictable
        STOPPED cases (an unknown entry, a non-empty EMPTY-mode directory or an
        exceeded bound), which remain STOPPED.
        """

        return (
            DirectoryCleanupStatus.PARTIAL
            if any(
                step.success and step.action in {"DELETE_IGNORED_FILE", "DELETE_EMPTY_DIRECTORY"}
                for step in steps
            )
            else DirectoryCleanupStatus.FAILED
        )

    @staticmethod
    def _cleanup_entry_matches(candidate: str, entry, policy) -> bool:
        """Whether one listed entry is a deletable policy-matched regular file.

        The admission requires a direct regular-file child of the exact source
        parent whose basename matches at least one configured ``ignorePatterns``
        rule.  A directory, symlink, provider-unknown type, nested path or
        pattern mismatch is never admitted.
        """

        if entry.entry_type is not StorageEntryType.FILE:
            return False
        if entry.path != posixpath.join(candidate, entry.name):
            return False
        if posixpath.basename(entry.name) != entry.name or entry.name in {"", ".", ".."}:
            return False
        return any(fnmatch.fnmatchcase(entry.name, pattern) for pattern in policy.ignore_patterns)

    def _mutate(
        self,
        plan: OrganizePlan,
        source: Storage,
        target: Storage,
        storage_source: str,
        storage_target: str,
        marker: str,
        mutation_authority: MutationAuthority | None = None,
    ) -> None:
        prefix = "ATTACHMENT" if marker.startswith("ATTACHMENT:") else "PRIMARY"
        same_storage = source is target

        def guarded(call: Callable[[], None]) -> None:
            """Recheck live authority before every native request of this mutation."""

            with storage_mutation_guard(
                lambda stage: self._check_mutation_authority(
                    plan, f"{prefix}:{stage.upper()}", mutation_authority
                )
            ):
                call()

        if plan.operation is PlanOperation.MOVE:
            if same_storage:
                self._check_mutation_authority(plan, f"{prefix}:MOVE", mutation_authority)
                guarded(
                    lambda: source.move(
                        storage_source, storage_target, overwrite=plan.overwrite_authorized
                    )
                )
            else:
                self._check_mutation_authority(
                    plan, f"{prefix}:CROSS_STORAGE_WRITE", mutation_authority
                )
                with source.read(storage_source) as stream:
                    target.write(storage_target, stream, overwrite=plan.overwrite_authorized)
                try:
                    if not target.exists(storage_target):
                        raise RuntimeError("cross-storage move copy verification failed")
                    if target.stat(storage_target).size != source.stat(storage_source).size:
                        raise RuntimeError(
                            "cross-storage move copy verification failed: size mismatch"
                        )
                    self._check_mutation_authority(
                        plan, f"{prefix}:CROSS_STORAGE_DELETE_SOURCE", mutation_authority
                    )
                    guarded(lambda: source.delete(storage_source))
                except MutationAuthorityRefused as error:
                    error.verified_effects = ("COPY",)
                    raise
                except StorageMutationRefused:
                    raise
                except (StorageError, RuntimeError, OSError) as error:
                    if isinstance(error, StorageError) and error.unverified_effect:
                        # The verified copy may be the only remaining file if the source
                        # delete finishes late. Preserve it and record the uncertain cleanup.
                        raise StorageError(
                            error.code,
                            error.operation,
                            error.path,
                            str(error),
                            unverified_effect=True,
                            known_steps=("COPY", *error.known_steps),
                            mutation_stage=error.mutation_stage or "cross_storage_delete_source",
                            intermediate_path=error.intermediate_path,
                        ) from error
                    raise PartialExecutionError(str(error), ("COPY",)) from error
        elif plan.operation is PlanOperation.COPY:
            if same_storage:
                self._check_mutation_authority(plan, f"{prefix}:COPY", mutation_authority)
                guarded(
                    lambda source=source: source.copy(
                        storage_source, storage_target, overwrite=plan.overwrite_authorized
                    )
                )
            else:
                self._check_mutation_authority(
                    plan, f"{prefix}:CROSS_STORAGE_WRITE", mutation_authority
                )
                with source.read(storage_source) as stream:
                    target.write(storage_target, stream, overwrite=plan.overwrite_authorized)
        elif plan.operation is PlanOperation.LINK:
            if not same_storage:
                raise RuntimeError("cross-storage LINK is not supported")
            operation = (
                plan.link_operation.value.upper() if plan.link_operation is not None else "LINK"
            )
            self._check_mutation_authority(plan, f"{prefix}:{operation}", mutation_authority)
            if plan.link_operation is OrganizeOperationType.SOFT_LINK:
                guarded(lambda: source.soft_link(storage_source, storage_target))
            else:
                guarded(lambda: source.hard_link(storage_source, storage_target))
        else:
            raise RuntimeError(f"operation {plan.operation.value} is not executable")

    def _mutate_and_record(
        self,
        plan: OrganizePlan,
        source: Storage,
        target: Storage,
        storage_source: str,
        storage_target: str,
        marker: str,
        effects: list[_OwnedEffect],
        *,
        mutation_authority: MutationAuthority | None = None,
    ) -> None:
        if not plan.rollback_policy.enabled:
            self._mutate(
                plan,
                source,
                target,
                storage_source,
                storage_target,
                marker,
                mutation_authority,
            )
            return
        try:
            self._mutate(
                plan,
                source,
                target,
                storage_source,
                storage_target,
                marker,
                mutation_authority,
            )
        except (PartialExecutionError, StorageError, RuntimeError, OSError) as error:
            if not isinstance(error, StorageMutationNotApplied) and not getattr(
                error, "unverified_effect", False
            ):
                effect = self._capture_effect(
                    plan, source, target, storage_source, storage_target, marker
                )
                if effect is not None:
                    effects.append(effect)
            raise
        effect = self._capture_effect(plan, source, target, storage_source, storage_target, marker)
        if effect is None:
            raise RuntimeError(f"cannot record owned execution target: {storage_target}")
        effects.append(effect)

    def _check_mutation_authority(
        self,
        plan: OrganizePlan,
        boundary: str,
        mutation_authority: MutationAuthority | None,
    ) -> None:
        if mutation_authority is None:
            return
        try:
            mutation_authority(plan, boundary)
        except Exception as error:
            raise MutationAuthorityRefused(boundary, error) from error

    def _authority_failure_result(
        self,
        plan: OrganizePlan,
        started: float,
        plan_id: str,
        created: list[str],
        completed: list[str],
        effects: list[_OwnedEffect],
        mutation_attempted: bool,
        error: MutationAuthorityRefused,
        display_destination: str,
    ) -> ExecutionResult:
        completed = list(completed)
        completed.extend(error.verified_effects)
        if not completed and not effects:
            return self._result(
                plan,
                ExecutionStatus.FAILED,
                started,
                plan_id,
                tuple(created),
                tuple(completed),
                errors=(_authority_error(error),),
                resolved_destination=display_destination,
                rollback_status=(
                    RollbackStatus.NOT_NEEDED
                    if plan.rollback_policy.enabled
                    else RollbackStatus.DISABLED
                ),
                effect_certainty=ExecutionEffectCertainty.NONE,
            )
        return self._result(
            plan,
            ExecutionStatus.PARTIAL,
            started,
            plan_id,
            tuple(created),
            tuple(completed),
            errors=(_authority_error(error),),
            resolved_destination=display_destination,
            rollback_status=(
                RollbackStatus.REFUSED if plan.rollback_policy.enabled else RollbackStatus.DISABLED
            ),
            effect_certainty=ExecutionEffectCertainty.VERIFIED_COMPLETE,
        )

    @staticmethod
    def _capture_effect(
        plan: OrganizePlan,
        source: Storage,
        target: Storage,
        storage_source: str,
        storage_target: str,
        marker: str,
    ) -> _OwnedEffect | None:
        try:
            if not target.exists(storage_target):
                return None
            entry = target.stat(storage_target)
            source_exists = source.exists(storage_source)
        except (StorageError, RuntimeError, OSError):
            return None
        restore_source = plan.operation is PlanOperation.MOVE and not source_exists
        return _OwnedEffect(
            f"ROLLBACK:{marker}",
            source,
            target,
            storage_source,
            storage_target,
            entry.size,
            entry.modified_at,
            entry.entry_type,
            restore_source,
        )

    def _failure_result(
        self,
        plan: OrganizePlan,
        started: float,
        plan_id: str,
        created: list[str],
        completed: list[str],
        effects: list[_OwnedEffect],
        mutation_attempted: bool,
        error: str,
        display_destination: str,
        mutation_authority: MutationAuthority | None,
        unverified_effect: bool = False,
        intermediate_path: str | None = None,
        mutation_stage: str | None = None,
    ) -> ExecutionResult:
        if unverified_effect:
            # The provider never confirmed this call, so the object may already
            # be at its new location.  Probing it or compensating it would be a
            # second native request on the same unproved object; the unknown
            # effect, the known steps, the exact native failure stage and the
            # acknowledged intermediate location are recorded instead.
            uncertain_effects = ("mutation_outcome",)
            if mutation_stage:
                uncertain_effects += (f"mutation_stage:{mutation_stage}",)
            if intermediate_path:
                uncertain_effects += (f"intermediate_path:{intermediate_path}",)
            return self._result(
                plan,
                ExecutionStatus.PARTIAL if completed else ExecutionStatus.FAILED,
                started,
                plan_id,
                tuple(created),
                tuple(completed),
                errors=(error,),
                resolved_destination=display_destination,
                rollback_status=RollbackStatus.NOT_NEEDED,
                effect_certainty=ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED,
                uncertain_effects=uncertain_effects,
            )
        if not plan.rollback_policy.enabled:
            certainty = (
                ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED
                if mutation_attempted
                else ExecutionEffectCertainty.NONE
            )
            return self._result(
                plan,
                ExecutionStatus.PARTIAL if completed else ExecutionStatus.FAILED,
                started,
                plan_id,
                tuple(created),
                tuple(completed),
                errors=(error,),
                resolved_destination=display_destination,
                rollback_status=RollbackStatus.DISABLED,
                effect_certainty=certainty,
                uncertain_effects=(("mutation_outcome",) if mutation_attempted else ())
                + ((f"mutation_stage:{mutation_stage}",) if mutation_stage else ()),
            )
        if not effects:
            certainty = (
                ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED
                if mutation_attempted
                else ExecutionEffectCertainty.NONE
            )
            return self._result(
                plan,
                ExecutionStatus.FAILED,
                started,
                plan_id,
                tuple(created),
                tuple(completed),
                errors=(error,),
                resolved_destination=display_destination,
                rollback_status=RollbackStatus.NOT_NEEDED,
                effect_certainty=certainty,
                uncertain_effects=(("mutation_outcome",) if mutation_attempted else ())
                + ((f"mutation_stage:{mutation_stage}",) if mutation_stage else ()),
            )
        steps = self._rollback(
            effects,
            plan.rollback_policy.cleanup_created_directories,
            plan,
            mutation_authority,
        )
        rollback_ok = all(step.success for step in steps)
        completed.extend(step.action for step in steps)
        rollback_errors = tuple(
            f"rollback {step.action} failed: {step.error}" for step in steps if not step.success
        )
        return self._result(
            plan,
            ExecutionStatus.FAILED if rollback_ok else ExecutionStatus.PARTIAL,
            started,
            plan_id,
            tuple(created),
            tuple(completed),
            warnings=("execution effects were rolled back",) if rollback_ok else (),
            errors=(error, *rollback_errors),
            resolved_destination=display_destination,
            rollback_status=RollbackStatus.SUCCESS if rollback_ok else RollbackStatus.PARTIAL,
            rollback_steps=tuple(steps),
            effect_certainty=(
                ExecutionEffectCertainty.NONE
                if rollback_ok
                else ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED
            ),
            uncertain_effects=(
                ()
                if rollback_ok
                else ("mutation_outcome",)
                + ((f"mutation_stage:{mutation_stage}",) if mutation_stage else ())
            ),
        )

    def _rollback(
        self,
        effects: list[_OwnedEffect],
        cleanup_created_directories: bool,
        plan: OrganizePlan,
        mutation_authority: MutationAuthority | None,
    ) -> list[RollbackStep]:
        steps: list[RollbackStep] = []
        for effect in reversed(effects):
            if effect.action == "DELETE_DIRECTORY" and not cleanup_created_directories:
                continue
            try:
                if effect.action == "DELETE_DIRECTORY":
                    if effect.target_storage.exists(effect.target_path):
                        entry = effect.target_storage.stat(effect.target_path)
                        if getattr(entry, "entry_type", None) != effect.target_entry_type:
                            raise RuntimeError("owned rollback directory type changed")
                        if effect.target_storage.list(effect.target_path):
                            raise RuntimeError("owned rollback directory is not empty")
                        self._check_mutation_authority(
                            plan, "ROLLBACK:DELETE_DIRECTORY", mutation_authority
                        )
                        effect.target_storage.delete(effect.target_path)
                else:
                    self._verify_owned_target(effect)
                    if effect.restore_source:
                        self._restore_move(effect, plan, mutation_authority)
                    else:
                        self._check_mutation_authority(
                            plan, "ROLLBACK:DELETE_TARGET", mutation_authority
                        )
                        effect.target_storage.delete(effect.target_path)
                steps.append(
                    RollbackStep(
                        effect.action,
                        effect.target_storage.storage_id,
                        effect.source_path,
                        effect.target_path,
                        True,
                    )
                )
            except MutationAuthorityRefused as error:
                for verified in error.verified_effects:
                    steps.append(
                        RollbackStep(
                            f"{effect.action}:{verified}",
                            effect.target_storage.storage_id,
                            effect.source_path,
                            effect.target_path,
                            True,
                        )
                    )
                steps.append(
                    RollbackStep(
                        effect.action,
                        effect.target_storage.storage_id,
                        effect.source_path,
                        effect.target_path,
                        False,
                        _authority_error(error),
                    )
                )
                return steps
            except (StorageError, RuntimeError, OSError) as error:
                steps.append(
                    RollbackStep(
                        effect.action,
                        effect.target_storage.storage_id,
                        effect.source_path,
                        effect.target_path,
                        False,
                        _bounded_error(error),
                    )
                )
        return steps

    @staticmethod
    def _verify_owned_target(effect: _OwnedEffect) -> None:
        if not effect.target_storage.exists(effect.target_path):
            raise RuntimeError("owned rollback target is missing")
        entry = effect.target_storage.stat(effect.target_path)
        if (
            getattr(entry, "size", None) != effect.target_size
            or getattr(entry, "modified_at", None) != effect.target_modified_at
            or getattr(entry, "entry_type", None) != effect.target_entry_type
        ):
            raise RuntimeError("owned rollback target changed after execution")

    def _restore_move(
        self,
        effect: _OwnedEffect,
        plan: OrganizePlan,
        mutation_authority: MutationAuthority | None,
    ) -> None:
        assert effect.source_path is not None
        if effect.source_storage.exists(effect.source_path):
            raise RuntimeError("move source reappeared; rollback refused")
        if effect.source_storage is effect.target_storage:
            self._check_mutation_authority(plan, "ROLLBACK:MOVE", mutation_authority)
            effect.target_storage.move(effect.target_path, effect.source_path, overwrite=False)
        else:
            self._check_mutation_authority(plan, "ROLLBACK:CROSS_STORAGE_WRITE", mutation_authority)
            with effect.target_storage.read(effect.target_path) as stream:
                effect.source_storage.write(effect.source_path, stream, overwrite=False)
            if not effect.source_storage.exists(effect.source_path):
                raise RuntimeError("cross-storage rollback source restore failed")
            if effect.source_storage.stat(effect.source_path).size != effect.target_size:
                raise RuntimeError("cross-storage rollback source size mismatch")
            try:
                self._check_mutation_authority(
                    plan, "ROLLBACK:CROSS_STORAGE_DELETE_TARGET", mutation_authority
                )
                effect.target_storage.delete(effect.target_path)
            except MutationAuthorityRefused as error:
                error.verified_effects = ("RESTORE_WRITE",)
                raise
        if not effect.source_storage.exists(effect.source_path):
            raise RuntimeError("move rollback source verification failed")
        if effect.target_storage.exists(effect.target_path):
            raise RuntimeError("move rollback target cleanup failed")

    def _result(
        self,
        plan: OrganizePlan,
        status: ExecutionStatus,
        started: float,
        plan_id: str,
        created: tuple[str, ...] = (),
        completed: tuple[str, ...] = (),
        *,
        warnings: tuple[str, ...] = (),
        errors: tuple[str, ...] = (),
        resolved_destination: str | None = None,
        rollback_status: RollbackStatus = RollbackStatus.NOT_NEEDED,
        rollback_steps: tuple[RollbackStep, ...] = (),
        cleanup_status: DirectoryCleanupStatus = DirectoryCleanupStatus.DISABLED,
        cleanup_steps: tuple[DirectoryCleanupStep, ...] = (),
        effect_certainty: ExecutionEffectCertainty = ExecutionEffectCertainty.NONE,
        uncertain_effects: tuple[str, ...] = (),
        primary_completed: bool = False,
        attachment_results: tuple[dict[str, object], ...] = (),
    ) -> ExecutionResult:
        result = ExecutionResult(
            status,
            plan.operation,
            plan.source,
            plan.target,
            created,
            completed,
            warnings,
            errors,
            max(0, time.monotonic() - started),
            plan_id=plan_id,
            resolved_destination=resolved_destination or plan.target,
            rollback_status=rollback_status,
            rollback_steps=rollback_steps,
            cleanup_status=cleanup_status,
            cleanup_steps=cleanup_steps,
            effect_certainty=effect_certainty,
            uncertain_effects=uncertain_effects,
            primary_completed=primary_completed,
            attachment_results=attachment_results
            or tuple(
                attachment_result_document(
                    plan, value, status="not_executed", reason="primary_not_completed"
                )
                for value in plan.attachment_plans
            ),
        )
        if self._logger:
            self._logger.log(
                LogLevel.INFO
                if status in {ExecutionStatus.SUCCESS, ExecutionStatus.DRY_RUN}
                else LogLevel.ERROR,
                "organize execution result",
                timestamp=result.timestamp.isoformat(),
                plan_id=plan_id,
                operation=plan.operation.value,
                source=plan.source,
                destination=result.resolved_destination,
                result=status.value,
                completed_operations=result.completed_operations,
                rollback_status=result.rollback_status.value,
                rollback_steps=tuple((step.action, step.success) for step in result.rollback_steps),
                effect_certainty=result.effect_certainty.value,
                uncertain_effects=result.uncertain_effects,
                primary_completed=result.primary_completed,
                attachment_results=result.attachment_results,
                error_category=_execution_log_category(result),
            )
        return result


def _bounded_error(error: Exception) -> str:
    """Return a stable category without persisting paths or provider messages."""
    if isinstance(error, StorageError):
        return f"storage_error:{error.code.value}"
    if isinstance(error, OSError):
        return "os_error"
    return "rollback_safety_error"


def _authority_error(error: MutationAuthorityRefused) -> str:
    """Executor-owned bounded authority refusal text; never raw exception text."""
    return f"unattended authority refused before {error.boundary}"


def _execution_log_category(result: ExecutionResult) -> str | None:
    """Keep executor logs categorical; raw adapter errors stay transient only."""

    if not result.errors:
        return None
    if result.effect_certainty is ExecutionEffectCertainty.ATTEMPTED_UNVERIFIED:
        return "uncertain_effect"
    if result.status is ExecutionStatus.PARTIAL:
        return "partial_effect"
    text = " ".join(result.errors).casefold().replace("_", " ").replace("-", " ")
    if "unattended authority" in text:
        return "unattended_authority"
    if "attachment destination already exists" in text:
        return "attachment_collision"
    if "destination already exists" in text or "target collision" in text:
        return "destination_collision"
    if "invalid destination" in text or "destination does not match" in text:
        return "invalid_destination"
    if "unsupported" in text or "not executable" in text or "cross storage link" in text:
        return "unsupported_capability"
    if "version evidence is required" in text:
        return "entry_identity_unavailable"
    if (
        "capability denied" in text
        or "permission denied" in text
        or "read only" in text
        or "read-only" in text
    ):
        return "denied_capability"
    return "storage_failure"


def _cleanup_delete_outcome_unknown(error: Exception) -> bool:
    """Whether one failed cleanup delete may still have taken effect.

    A definitive provider refusal (a permission, existence or path rejection)
    proves nothing was removed.  A lost reply, a broken connection or any error
    the adapter did not classify as a declared Storage failure leaves the exact
    path unproved, so it is recorded instead of being retried or probed.
    """

    if not isinstance(error, StorageError):
        return True
    if error.unverified_effect:
        return True
    return error.code in {
        StorageErrorCode.TIMEOUT,
        StorageErrorCode.CONNECTION_LOST,
        StorageErrorCode.CONNECTION_FAILED,
        StorageErrorCode.RATE_LIMITED,
        StorageErrorCode.IO_ERROR,
        StorageErrorCode.UNKNOWN,
    }


def _cleanup_touches_unproved_path(candidate: str, protected: tuple[str, ...]) -> bool:
    """Whether one cleanup directory overlaps a path with an unproved effect.

    Cleanup deletes matched files inside ``candidate`` and then the directory
    itself.  A protected file in, under or above that directory may be the very
    object an earlier item's unacknowledged native request still holds, so the
    whole candidate is stopped instead of being reasoned about entry by entry.
    """

    return any(
        value == candidate or value.startswith(f"{candidate}/") or candidate.startswith(f"{value}/")
        for value in protected
    )


def _missing_directories(storage: Storage, parent: str) -> tuple[str, ...]:
    """Return absent ancestors in creation order for invocation ownership evidence."""
    parts = parent.split("/")
    candidates = tuple("/".join(parts[:index]) for index in range(1, len(parts) + 1))
    return tuple(path for path in candidates if not storage.exists(path))


def _plan_validation_error(plan: OrganizePlan) -> str | None:
    if plan.status is PlanStatus.INVALID or not plan.target:
        return "invalid destination"
    if plan.conflicts or plan.status is PlanStatus.CONFLICT:
        return "plan has unresolved conflicts"
    if plan.operation in {PlanOperation.NOOP, PlanOperation.SKIP}:
        return f"plan operation is {plan.operation.value}"
    if (
        "\x00" in plan.target
        or "\\" in plan.target
        or any(part in {"", ".", ".."} for part in plan.target.lstrip("/").split("/"))
    ):
        return "invalid destination"
    for attachment in plan.attachment_plans:
        if attachment.operation is not plan.operation:
            return "attachment operation does not match the primary operation"
        if attachment.source.storage_id != plan.source_storage_id:
            return "attachment references a different source Storage"
        if attachment.destination.storage_id != plan.target_storage_id:
            return "attachment references a different destination Storage"
        primary_source = plan.source_location.path if plan.source_location else plan.source
        primary_target = (
            plan.destination_location.path if plan.destination_location else plan.target
        )
        if posixpath.dirname(attachment.source.path) != posixpath.dirname(primary_source):
            return "attachment source must share the primary source directory"
        if posixpath.dirname(attachment.destination.path) != posixpath.dirname(primary_target):
            return "attachment destination must share the primary destination directory"
    return None


def _resolved_execution_target(plan: OrganizePlan) -> str | None:
    """Rebuild a Phase 12.2 target when the planner supplied split destination semantics."""
    if not plan.media_library_root and not plan.relative_destination:
        return None
    root = safe_destination_root(plan.media_library_root)
    if root is None or unsafe_relative_destination_path(plan.relative_destination):
        return ""
    # A "." root contributes no prefix, matching compose_destination.
    if root == ".":
        return plan.relative_destination
    return posixpath.join(root, plan.relative_destination)


def _storage_validation_error(plan: OrganizePlan, storages: Mapping[str, Storage]) -> str | None:
    if plan.source_storage_id not in storages or plan.target_storage_id not in storages:
        return "plan references an unavailable Storage"
    if any(
        attachment.source.storage_id not in storages
        or attachment.destination.storage_id not in storages
        for attachment in plan.attachment_plans
    ):
        return "attachment plan references an unavailable Storage"
    return None


def _operation_capability_error(
    plan: OrganizePlan, source_storage: Storage, target_storage: Storage
) -> str | None:
    """Refuse unsupported or denied operations before any mutation is attempted."""

    if plan.operation in {PlanOperation.NOOP, PlanOperation.SKIP}:
        return None
    same_storage = source_storage is target_storage
    source_capabilities = getattr(source_storage, "capabilities", None)
    target_capabilities = getattr(target_storage, "capabilities", None)
    if source_capabilities is None or target_capabilities is None:
        # Older in-memory test doubles and third-party adapters may not expose the
        # capability descriptor yet; the executor still reports their operation error
        # through the existing mutation boundary.
        return None

    def denied_or_unsupported(operation: str, storage: Storage, supported: bool) -> str | None:
        if supported:
            return None
        if getattr(storage, "read_only", False):
            return f"capability denied: {operation} requires writable Storage"
        return f"unsupported capability: {operation} is not supported"

    if plan.operation is PlanOperation.MOVE:
        if same_storage:
            return denied_or_unsupported("MOVE", source_storage, source_capabilities.can_move)
        error = denied_or_unsupported(
            "MOVE target COPY", target_storage, target_capabilities.can_copy
        )
        if error:
            return error
        return denied_or_unsupported(
            "MOVE source DELETE", source_storage, source_capabilities.can_delete
        )
    if plan.operation is PlanOperation.COPY:
        return denied_or_unsupported("COPY", target_storage, target_capabilities.can_copy)
    if plan.operation is PlanOperation.LINK:
        if not same_storage:
            return "cross-storage LINK is not supported"
        if plan.link_operation is OrganizeOperationType.SOFT_LINK:
            return denied_or_unsupported(
                "SOFT_LINK", source_storage, source_capabilities.can_soft_link
            )
        if plan.link_operation in {None, OrganizeOperationType.HARD_LINK}:
            return denied_or_unsupported(
                "HARD_LINK", source_storage, source_capabilities.can_hard_link
            )
        return "unsupported capability: LINK type is not configured"
    return f"unsupported capability: {plan.operation.value} is not supported"
