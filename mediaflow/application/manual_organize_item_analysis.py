"""Build the zero-mutation plan and review evidence for one organizing item."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from types import SimpleNamespace

from mediaflow.application.attachments import (
    AttachmentDiscovery,
    AttachmentPlanner,
    attachment_result_document,
)
from mediaflow.application.conflict_resolution import ConflictResolver
from mediaflow.application.duplicates import apply_hash_duplicate_detection
from mediaflow.application.failure_explanation import (
    episode_lookup_failure,
    missing_episode_fields_failure,
)
from mediaflow.application.media_parser import MediaParserService
from mediaflow.application.metadata import MetadataProviderRegistry
from mediaflow.application.organizer import OrganizePlanner, OrganizerExecutor
from mediaflow.application.recognition import RecognitionRuleEngine
from mediaflow.application.strategy_test import (
    StrategyTestRunner,
    file_context_from_path,
    strategy_runner_from_configuration,
)
from mediaflow.domain.classification import ClassificationStatus
from mediaflow.domain.classification_review import ClassificationSelection
from mediaflow.domain.manual_organize_preview import (
    MAX_MANUAL_PREVIEW_PLAN_BYTES,
    ManualPreviewError,
    ManualPreviewItemStatus,
    ManualPreviewUnavailable,
)
from mediaflow.domain.manual_safety import safe_manual_error
from mediaflow.domain.metadata import (
    MediaIdentity,
    MediaQueryType,
    MediaType,
    MetadataErrorCode,
    MetadataIdentificationStatus,
)
from mediaflow.domain.metadata_correction import MetadataCorrectionSelection
from mediaflow.domain.metadata_review import MetadataSelection
from mediaflow.domain.naming import NamingErrorCode
from mediaflow.domain.organizer import (
    ConflictStrategy,
    DirectoryCleanupMode,
    MediaFileSet,
    OrganizePlan,
    PlanOperation,
    PlanStatus,
    StorageLocation,
)
from mediaflow.domain.recognition import RecognitionContext, RecognitionStatus
from mediaflow.infrastructure.metadata_provider_bootstrap import MetadataProviderBootstrapError

_MAX_COLLECTION = 64


_MAX_TEXT = 512


@dataclass(frozen=True)
class _PreviewOutcome:
    status: ManualPreviewItemStatus
    plan: dict[str, object] | None = None
    plan_fingerprint: str | None = None
    error: str | None = None
    next_action: str = "request a fresh Preview for this item"
    truncated: bool = False
    #: The *business* kind of one blocked outcome: ``recognition``,
    #: ``metadata``, ``metadata_correction``, ``classification`` or
    #: ``conflict``.  ``None`` means the item is not one of the four native
    #: organizing problems (a technical failure, an unavailable provider or a
    #: genuinely tracable input).  The Worker uses this to give the admitted
    #: organizing Task its real per-item problem instead of leaving an operator
    #: with a summary they can never resolve.
    problem: str | None = None
    #: The analysis evidence the native review is created from.  It is only
    #: populated together with ``problem`` and is never persisted as such.
    strategy: object | None = None


@dataclass(frozen=True)
class _BoundSourceDecisions:
    """One item's newest resolved continuation decisions for its own source."""

    confirmation: object | None = None
    metadata_review: object | None = None
    metadata_correction: object | None = None
    classification_review: object | None = None
    recognition_review: object | None = None


def _required_capabilities(plan: OrganizePlan) -> list[str]:
    if plan.operation in {PlanOperation.NOOP, PlanOperation.SKIP}:
        return []
    if plan.operation is PlanOperation.MOVE:
        return (
            ["can_move"]
            if plan.source_storage_id == plan.target_storage_id
            else ["can_copy", "can_delete"]
        )
    if plan.operation is PlanOperation.COPY:
        return ["can_copy"]
    if plan.operation is PlanOperation.LINK:
        if plan.source_storage_id != plan.target_storage_id:
            # Link operations are intentionally never emulated across Storage
            # providers.  Keep the unsupported requirement visible so the
            # Preview is blocked instead of appearing executable.
            return ["same_storage_link"]
        return [
            "can_soft_link"
            if plan.link_operation and plan.link_operation.value == "soft_link"
            else "can_hard_link"
        ]
    return []


def _identity_document(identity) -> dict[str, object] | None:
    if identity is None:
        return None
    return {
        "provider": _bounded(identity.provider),
        "providerId": _bounded(identity.provider_id),
        **({"sourceCatalog": identity.source_catalog} if identity.source_catalog else {}),
        "mediaType": identity.media_type.value,
        "title": _bounded(identity.title),
        "originalTitle": _bounded(identity.original_title),
        "year": identity.year,
        "season": identity.season,
        "episode": identity.episode,
        "episodes": list(identity.episodes[:_MAX_COLLECTION]),
        "episodeTitle": _bounded(identity.episode_title),
        "genres": [_bounded(value) for value in identity.genres[:_MAX_COLLECTION]],
        "countries": [_bounded(value) for value in identity.countries[:_MAX_COLLECTION]],
        "languages": [_bounded(value) for value in identity.languages[:_MAX_COLLECTION]],
        "matchedBy": _bounded(identity.matched_by),
        "recognitionTypeId": _bounded(identity.recognition_type_id),
    }


def _safe_document(value: object) -> object:
    method = getattr(value, "document", None)
    if callable(method):
        try:
            return method()
        except Exception:
            return {"type": type(value).__name__}
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    if isinstance(value, Mapping):
        return {
            str(key): _safe_document(item) for key, item in list(value.items())[:_MAX_COLLECTION]
        }
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        return [_safe_document(item) for item in list(value)[:_MAX_COLLECTION]]
    return {"type": type(value).__name__}


def _fit_json(value: dict[str, object]) -> dict[str, object]:
    try:
        encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)
    except (TypeError, ValueError):
        return {
            "bounded": True,
            "deterministic": True,
            "truncated": True,
            "unavailable": "plan evidence was not JSON serializable",
            "zeroMutation": True,
            "executionState": "not_available_in_this_task",
        }
    if len(encoded.encode("utf-8")) <= MAX_MANUAL_PREVIEW_PLAN_BYTES:
        return value
    media_identity = value.get("mediaIdentity")
    compact_identity = _compact_media_identity(media_identity)
    conflicts = value.get("conflicts")
    if not isinstance(conflicts, list):
        conflicts = []
    warnings = value.get("warnings")
    if not isinstance(warnings, list):
        warnings = []
    essential = {
        "source": value.get("source"),
        "mediaIdentity": compact_identity,
        "recognitionType": value.get("recognitionType"),
        "policies": value.get("policies"),
        "destination": value.get("destination"),
        "executionPlan": value.get("executionPlan"),
        "operation": value.get("operation"),
        "capabilities": value.get("capabilities"),
        "conflicts": conflicts[:_MAX_COLLECTION],
        "warnings": warnings[:_MAX_COLLECTION],
        "bounded": True,
        "deterministic": True,
        "truncated": True,
        "zeroMutation": True,
        "executionState": value.get("executionState") or "not_available_in_this_task",
        "unavailable": "plan evidence exceeded the bounded Preview size",
    }
    essential_encoded = json.dumps(essential, ensure_ascii=False, sort_keys=True, allow_nan=False)
    if len(essential_encoded.encode("utf-8")) <= MAX_MANUAL_PREVIEW_PLAN_BYTES:
        return essential
    return {
        "source": value.get("source"),
        "mediaIdentity": compact_identity,
        "recognitionType": value.get("recognitionType"),
        "policies": value.get("policies"),
        "destination": value.get("destination"),
        "executionPlan": value.get("executionPlan"),
        "operation": value.get("operation"),
        "capabilities": value.get("capabilities"),
        "conflicts": [],
        "warnings": [],
        "bounded": True,
        "deterministic": True,
        "truncated": True,
        "zeroMutation": True,
        "executionState": value.get("executionState") or "not_available_in_this_task",
        "unavailable": "plan evidence was compacted to the bounded Preview identity",
    }


def _compact_media_identity(value: object) -> dict[str, object] | None:
    if not isinstance(value, Mapping):
        return None
    result = {
        key: value.get(key)
        for key in (
            "provider",
            "providerId",
            "sourceCatalog",
            "mediaType",
            "title",
            "originalTitle",
            "year",
            "season",
            "episode",
            "recognitionTypeId",
        )
        if value.get(key) is not None
    }
    result["episodes"] = list(value.get("episodes", ()))[:16]
    for key in ("genres", "countries", "languages"):
        result[key] = [str(item)[:128] for item in value.get(key, ())[:16]]
    for key in ("episodeTitle", "matchedBy"):
        if value.get(key) is not None:
            result[key] = str(value[key])[:256]
    return result


def _fingerprint(value: object) -> str:
    encoded = json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    )
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _bounded(value: object, limit: int = _MAX_TEXT) -> str | None:
    if value is None:
        return None
    text = str(getattr(value, "value", value))
    return text[:limit]


def preview_error(value: object) -> str:
    return safe_manual_error(value, "Preview analysis failed")


class ManualOrganizeItemAnalysis:
    """Build the zero-mutation plan and review evidence for one organizing item."""

    def __init__(
        self,
        repository,
        *,
        load_runtime,
        create_storages,
        guarded_storage,
        analysis_checkpoint,
        strategy_runner_factory,
        provider_factory,
        providers,
    ) -> None:
        self._repository = repository
        self._load_runtime = load_runtime
        self._create_storages = create_storages
        self._guarded_storage = guarded_storage
        self._analysis_checkpoint = analysis_checkpoint
        self._strategy_runner_factory = strategy_runner_factory
        self._provider_factory = provider_factory
        self._providers = providers
        self._provider_cache: dict[tuple[str, ...], MetadataProviderRegistry] = {}

    def run(
        self,
        intent,
        item,
        record,
        preview_id: str,
        *,
        review_decisions: object | None = None,
        reuse_analysis_identity: object | None = None,
        require_durable_identity: bool = False,
        analysis_checkpoint: Callable[[str, int, int, int], None] | None = None,
        visited_entries: int = 0,
        analysed_items: int = 0,
        total_items: int = 0,
        problem_task_id: str | None = None,
    ) -> _PreviewOutcome:
        runtime = self._load_runtime(intent.snapshot_id, intent.snapshot_digest)
        source_library = next(
            (
                value
                for value in runtime.resource_libraries
                if value.library_id == item.source.resource_library_id
                and value.storage_id == item.source.storage_id
                and value.enabled
            ),
            None,
        )
        if source_library is None:
            return _PreviewOutcome(
                ManualPreviewItemStatus.UNAVAILABLE,
                error="the pinned ResourceLibrary authority is unavailable",
                next_action=(
                    "repair the pinned ResourceLibrary/Storage configuration, then rerun Preview"
                ),
            )
        if not item.choice.decided:
            # RO-2/AC-16: the pinned RecognitionRule did not determine a type for this
            # source, so the item stays a genuine native Recognition problem.  The
            # analysis runs the ordinary rule engine over this exact source — it does
            # not force, default or invent a type — and publishes the operator's
            # decision as the item's own review.  Nothing is planned, targeted or
            # mutated before that decision, and a rule that resolves later changes the
            # problem type instead of silently rewriting the item.
            return self._recognition_problem_outcome(
                item,
                runtime,
                resource_root=source_library.root_path,
                problem_task_id=problem_task_id,
            )
        type_policy = next(
            (
                value
                for value in runtime.strategy.recognition_type_policies
                if value.recognition_type_id == item.choice.recognition_type_id
            ),
            None,
        )
        if type_policy is None or not type_policy.enabled:
            return _PreviewOutcome(
                ManualPreviewItemStatus.BLOCKED,
                error="the pinned RecognitionType policy is unavailable",
                next_action=(
                    "reload the intent under a valid Active snapshot, then request a fresh Preview"
                ),
            )
        metadata_policy = next(
            (
                value
                for value in runtime.strategy.metadata_policies
                if value.policy_id == type_policy.metadata_policy_id
            ),
            None,
        )
        if metadata_policy is None or not metadata_policy.enabled:
            return _PreviewOutcome(
                ManualPreviewItemStatus.BLOCKED,
                error="the pinned MetadataPolicy is unavailable",
                next_action=(
                    "choose an enabled MetadataPolicy under the pinned snapshot, then rerun Preview"
                ),
            )
        needed_storage_ids = {item.source.storage_id}
        # The target Storage is determined only by the configured Classification result;
        # constructing the source adapter first keeps arbitrary API paths out of scope.
        configured_storages = self._create_storages(runtime, needed_storage_ids)
        source_storage = self._guarded_storage(configured_storages, item.source.storage_id)
        bound = self._bound_source_decisions(review_decisions, item)
        metadata_reference = self._metadata_reference(item.choice, intent, record, metadata_policy)
        metadata_selection = None
        metadata_identity = None
        metadata_correction = None
        durable_identity = None
        if metadata_reference is not None and metadata_policy.query_type is MediaQueryType.NONE:
            # An offline MetadataPolicy performs no lookup by definition, so a bounded
            # identity that the source-linked authority already grounded is pinned
            # directly instead of being re-resolved through a live Provider.  The
            # reference reached this point only through the Choice/intent source
            # authority check above, and `run_path` re-validates that the pinned
            # identity still matches this exact RecognitionType and MetadataPolicy.
            metadata_identity = MediaIdentity(
                provider=metadata_reference.provider,
                provider_id=metadata_reference.provider_id,
                media_type=MediaType(metadata_reference.media_type),
                title=metadata_reference.title or item.source.filename,
                year=metadata_reference.year,
                recognition_type_id=item.choice.recognition_type_id,
            )
        elif metadata_reference is not None:
            metadata_selection = self._metadata_selection(
                item.choice.recognition_type_id,
                type_policy.metadata_policy_id,
                metadata_reference,
            )
        else:
            metadata_selection, metadata_correction = self._bound_metadata_decision(
                bound, item, type_policy, metadata_policy
            )
        # Reuse the exact identity an already completed, source/pin-bound
        # re-analysis resolved under this same MetadataPolicy.  This is a durable
        # reviewed fact, not a fresh lookup: the summary is built without a second
        # Provider search/detail round-trip.  The identity is re-validated against
        # the pinned policy before it is applied, and when the operator also saved
        # an explicit Metadata decision/reference that decision must still agree
        # with the durable identity; otherwise the item is blocked for a fresh
        # analysis instead of silently overriding either fact.
        if (
            metadata_identity is None
            and metadata_policy.query_type is not MediaQueryType.NONE
            and reuse_analysis_identity is not None
            and self._durable_identity_compatible(metadata_policy, item, reuse_analysis_identity)
        ):
            candidate_durable = self._rebind_durable_identity(
                reuse_analysis_identity, item.choice.recognition_type_id
            )
            mismatch = self._metadata_decision_mismatch(
                candidate_durable, metadata_selection, metadata_correction, metadata_reference
            )
            if mismatch is not None:
                return _PreviewOutcome(
                    ManualPreviewItemStatus.BLOCKED,
                    error=mismatch,
                    next_action=(
                        "request a fresh analysis for this exact item so the saved Metadata "
                        "decision and the resolved identity agree before continuing"
                    ),
                )
            durable_identity = candidate_durable
            metadata_selection = None
            metadata_correction = None
        if (
            require_durable_identity
            and durable_identity is None
            and metadata_identity is None
            and metadata_policy.query_type is not MediaQueryType.NONE
        ):
            # The same-page summary never falls back to a live Provider lookup
            # inside the HTTP request: a missing, incomplete or expired durable
            # identity becomes an explicit re-analysis action handled by the
            # existing durable Job/Worker.
            return _PreviewOutcome(
                ManualPreviewItemStatus.BLOCKED,
                error=(
                    "the completed re-analysis has no reusable metadata identity under the "
                    "pinned MetadataPolicy"
                ),
                next_action=(
                    "request a fresh analysis for this exact item, wait for the Worker, then "
                    "generate the plan summary again"
                ),
            )
        live_metadata = metadata_policy.query_type is not MediaQueryType.NONE
        if metadata_identity is not None or durable_identity is not None:
            live_metadata = False
        if (
            metadata_identity is None
            and durable_identity is None
            and (metadata_selection is not None or metadata_correction is not None)
        ):
            live_metadata = True
        providers = (
            self._provider_registry((metadata_policy.provider_id,)) if live_metadata else None
        )
        runner = self._runner(runtime, providers, source_storage, configured_storages)
        classification_selection = self._bound_classification_decision(bound, item, type_policy)
        # The pinned policy objects this analysis is actually running under.  They
        # are passed to the problem publisher so a native review is built from the
        # exact same authority, never from a re-resolved or defaulted policy.
        classification_policy = next(
            (
                value
                for value in runtime.strategy.classification_policies
                if value.policy_id == type_policy.classification_policy_id
            ),
            None,
        )
        self._analysis_checkpoint(
            analysis_checkpoint, "provider", visited_entries, analysed_items, total_items
        )
        strategy = runner.run_path(
            item.source.path,
            live_metadata=live_metadata,
            show_naming=True,
            show_classification=True,
            resource_library_id=source_library.library_id,
            storage_id=source_library.storage_id,
            metadata_selection=metadata_selection,
            metadata_correction=metadata_correction,
            metadata_correction_mismatch_editable=True,
            metadata_identity=metadata_identity,
            durable_identity=durable_identity,
            classification_selection=classification_selection,
            forced_recognition_type_id=item.choice.recognition_type_id,
            storage_path=item.source.path,
            source_storage=source_storage,
            resource_root=source_library.root_path,
        )
        self._analysis_checkpoint(
            analysis_checkpoint, "provider", visited_entries, analysed_items, total_items
        )
        if strategy.recognition.status is not RecognitionStatus.MATCHED:
            outcome = _PreviewOutcome(
                ManualPreviewItemStatus.BLOCKED,
                plan=self._partial_plan(strategy, item, type_policy),
                error="RecognitionType could not be resolved under the pinned choice",
                next_action=(
                    "open the linked Recognition review or choose a valid RecognitionType, "
                    "then rerun Preview"
                ),
                # RO-2/AC-16: a source whose RecognitionType really could not be
                # resolved under its own pinned policy is one of the four native
                # organizing problems, never a silent preparation dead end.  A
                # provider/technical condition keeps its own technical outcome.
                problem="recognition",
            )
            return self._publish_problem(
                problem_task_id,
                outcome,
                strategy=strategy,
                source=item.source,
                type_policy=type_policy,
                metadata_policy=metadata_policy,
                classification_policy=classification_policy,
                recognition_types=tuple(
                    value.recognition_type
                    for value in runtime.strategy.recognition_type_policies
                    if getattr(value, "enabled", False)
                ),
            )
        metadata = strategy.metadata
        status = getattr(metadata, "status", None)
        if status is MetadataIdentificationStatus.PROVIDER_ERROR:
            if metadata.identity is not None:
                failure = episode_lookup_failure(metadata.identity.title)
                return _PreviewOutcome(
                    ManualPreviewItemStatus.UNAVAILABLE,
                    plan=self._partial_plan(strategy, item, type_policy),
                    error=failure.encode(),
                    next_action=failure.next_action,
                )
            return _PreviewOutcome(
                ManualPreviewItemStatus.UNAVAILABLE,
                plan=self._partial_plan(strategy, item, type_policy),
                error=preview_error(metadata.error or "metadata provider unavailable"),
                next_action=(
                    "wait for LibreDMM to finish, then request new analysis for this file"
                    if getattr(metadata.error, "code", None) is MetadataErrorCode.CATALOG_PENDING
                    else "add credit to the Metadata Provider account, then rerun analysis"
                    if getattr(metadata.error, "code", None) is MetadataErrorCode.BILLING_REQUIRED
                    else "inspect the configured Metadata Provider, then rerun Preview"
                ),
            )
        if metadata is None or metadata.identity is None:
            if status in {
                MetadataIdentificationStatus.NEED_CONFIRM,
                MetadataIdentificationStatus.AMBIGUOUS,
            }:
                outcome = _PreviewOutcome(
                    ManualPreviewItemStatus.BLOCKED,
                    plan=self._partial_plan(strategy, item, type_policy),
                    error="metadata identity needs an explicit candidate selection",
                    next_action=(
                        "choose one of this source's grounded metadata candidates on this page, "
                        "then rerun the analysis"
                    ),
                    problem="metadata",
                )
                return self._publish_problem(
                    problem_task_id,
                    outcome,
                    strategy=strategy,
                    source=item.source,
                    type_policy=type_policy,
                    metadata_policy=metadata_policy,
                    classification_policy=classification_policy,
                    recognition_types=tuple(
                        value.recognition_type
                        for value in runtime.strategy.recognition_type_policies
                        if getattr(value, "enabled", False)
                    ),
                )
            if status is not None and status.requires_correction:
                outcome = _PreviewOutcome(
                    ManualPreviewItemStatus.BLOCKED,
                    plan=self._partial_plan(strategy, item, type_policy),
                    error=(
                        "metadata identity was not found under the pinned MetadataPolicy"
                        if status is MetadataIdentificationStatus.NOT_FOUND
                        else metadata.match.reasons[0]
                        if status is MetadataIdentificationStatus.MISSING_WORK_INFORMATION
                        else "Provider metadata did not verify the file season or episodes"
                    ),
                    next_action=(
                        "correct the metadata search title/year or choose a Provider identity "
                        "for this source, then rerun the analysis"
                    ),
                    problem="metadata_correction",
                )
                return self._publish_problem(
                    problem_task_id,
                    outcome,
                    strategy=strategy,
                    source=item.source,
                    type_policy=type_policy,
                    metadata_policy=metadata_policy,
                    classification_policy=classification_policy,
                    recognition_types=tuple(
                        value.recognition_type
                        for value in runtime.strategy.recognition_type_policies
                        if getattr(value, "enabled", False)
                    ),
                )
            return _PreviewOutcome(
                ManualPreviewItemStatus.BLOCKED,
                plan=self._partial_plan(strategy, item, type_policy),
                error="metadata identity needs an explicit candidate selection",
                next_action=(
                    "choose one of this source's grounded metadata candidates on this page, "
                    "then rerun the analysis"
                ),
            )
        if strategy.naming is None:
            if strategy.naming_error_code is NamingErrorCode.MISSING_EPISODE_FIELDS:
                failure = missing_episode_fields_failure(strategy.naming_error)
                return _PreviewOutcome(
                    ManualPreviewItemStatus.BLOCKED,
                    plan=self._partial_plan(strategy, item, type_policy),
                    error=failure.encode(),
                    next_action=failure.next_action,
                )
            return _PreviewOutcome(
                ManualPreviewItemStatus.BLOCKED,
                plan=self._partial_plan(strategy, item, type_policy),
                error=strategy.naming_error or "NamingPolicy did not produce a result",
                next_action="repair the pinned NamingPolicy or metadata choice, then rerun Preview",
            )
        if (
            strategy.classification is None
            or strategy.classification.status is not ClassificationStatus.CLASSIFIED
        ):
            if (
                strategy.classification is not None
                and strategy.classification.status is ClassificationStatus.UNCLASSIFIED
            ):
                outcome = _PreviewOutcome(
                    ManualPreviewItemStatus.BLOCKED,
                    plan=self._partial_plan(strategy, item, type_policy),
                    error=strategy.classification_error
                    or "ClassificationPolicy did not select a relative path",
                    next_action=(
                        "choose a configured classification rule for this source, then rerun "
                        "the analysis"
                    ),
                    problem="classification",
                )
                return self._publish_problem(
                    problem_task_id,
                    outcome,
                    strategy=strategy,
                    source=item.source,
                    type_policy=type_policy,
                    metadata_policy=metadata_policy,
                    classification_policy=classification_policy,
                    recognition_types=tuple(
                        value.recognition_type
                        for value in runtime.strategy.recognition_type_policies
                        if getattr(value, "enabled", False)
                    ),
                )
            return _PreviewOutcome(
                ManualPreviewItemStatus.BLOCKED,
                plan=self._partial_plan(strategy, item, type_policy),
                error=strategy.classification_error
                or "ClassificationPolicy did not select a relative path",
                next_action="open or resolve the linked Classification review, then rerun Preview",
            )
        media_library = next(
            (
                value
                for value in runtime.media_libraries
                if value.library_id == type_policy.media_library_id and value.enabled
            ),
            None,
        )
        if media_library is None:
            return _PreviewOutcome(
                ManualPreviewItemStatus.UNAVAILABLE,
                plan=self._partial_plan(strategy, item, type_policy),
                error="classified MediaLibrary is unavailable under the pinned snapshot",
                next_action=(
                    "repair the pinned MediaLibrary/Storage configuration, then rerun Preview"
                ),
            )
        configured_storages = self._create_storages(
            runtime, {item.source.storage_id, media_library.storage_id}
        )
        source_storage = self._guarded_storage(configured_storages, item.source.storage_id)
        target_storage = self._guarded_storage(configured_storages, media_library.storage_id)
        plan = self._plan(
            strategy,
            type_policy,
            media_library,
            source_storage,
            target_storage,
            item,
            source_library.root_path,
        )
        plan = apply_hash_duplicate_detection(
            plan,
            source_storage,
            target_storage,
            type_policy.organize_policy.duplicate_detection,
        )
        truncated = False
        attachments = AttachmentDiscovery().discover(
            source_storage,
            plan.source_location or StorageLocation(item.source.storage_id, item.source.path),
            type_policy.organize_policy.attachments,
        )
        if len(attachments.attachments) > _MAX_COLLECTION:
            attachments = MediaFileSet(
                attachments.primary, attachments.attachments[:_MAX_COLLECTION]
            )
            truncated = True
        plan = AttachmentPlanner().plan(plan, attachments, target_storage)
        plan = self._resolve_conflicts(
            plan,
            type_policy,
            target_storage,
            decision=bound.confirmation,
            problem_task_id=problem_task_id,
        )
        plan_document = self._plan_document(
            strategy, plan, item, type_policy, source_storage, target_storage
        )
        if truncated:
            plan_document["bounds"] = {
                "truncated": True,
                "reason": "attachment collection exceeded the Preview bound",
            }
        plan_document = _fit_json(plan_document)
        plan_fingerprint = _fingerprint(plan_document)
        capability = plan_document.get("capabilities", {})
        blocked = (
            bool(plan.conflicts)
            or plan.status is PlanStatus.INVALID
            or capability.get("verdict") == "capability_gap"
        )
        if blocked:
            capability_gap = capability.get("verdict") == "capability_gap"
            # Only a genuine destination conflict is one of the four native
            # organizing problems.  A Storage capability gap is a technical
            # condition and keeps its factual, non-business outcome.
            conflict_problem = bool(plan.conflicts) and not capability_gap
            outcome = _PreviewOutcome(
                ManualPreviewItemStatus.BLOCKED,
                plan_document,
                plan_fingerprint,
                error=(
                    "exact plan contains unresolved conflicts or a Storage capability gap"
                    if plan.conflicts or capability_gap
                    else "exact plan is invalid"
                ),
                next_action=(
                    "open the affected conflict/capability explanation, resolve it, "
                    "then request a fresh Preview"
                ),
                truncated=truncated,
                problem="conflict" if conflict_problem else None,
            )
            return self._publish_problem(
                problem_task_id,
                outcome,
                strategy=strategy,
                source=item.source,
                type_policy=type_policy,
                metadata_policy=metadata_policy,
                classification_policy=classification_policy,
                recognition_types=tuple(
                    value.recognition_type
                    for value in runtime.strategy.recognition_type_policies
                    if getattr(value, "enabled", False)
                ),
                plan=plan,
            )
        if truncated:
            return _PreviewOutcome(
                ManualPreviewItemStatus.TRUNCATED,
                plan_document,
                plan_fingerprint,
                error="exact attachment evidence exceeded the Preview bound",
                next_action="reduce the related sidecar set, then request a fresh Preview",
                truncated=True,
            )
        return _PreviewOutcome(
            ManualPreviewItemStatus.PREVIEWED,
            plan_document,
            plan_fingerprint,
            next_action=(
                "inspect this exact zero-mutation plan; authorize selected items for execution"
            ),
        )

    def _provider_registry(self, provider_ids: tuple[str, ...]) -> MetadataProviderRegistry:
        if self._providers is not None:
            return self._providers
        requested = tuple(dict.fromkeys(provider_ids))
        if requested in self._provider_cache:
            return self._provider_cache[requested]
        if self._provider_factory is None:
            raise ManualPreviewUnavailable(
                "the Metadata Provider authority required by this Preview is unavailable",
                details={"providerIds": list(requested)},
            )
        try:
            registry = self._provider_factory(requested)
        except ManualPreviewError:
            raise
        except MetadataProviderBootstrapError as error:
            raise ManualPreviewUnavailable(error.message, next_action=error.next_action) from None
        except Exception as error:
            raise ManualPreviewUnavailable(
                "the Metadata Provider authority required by this Preview is unavailable",
                details={"providerIds": list(requested), "reason": type(error).__name__},
            ) from error
        if not isinstance(registry, MetadataProviderRegistry):
            raise ManualPreviewUnavailable("Metadata Provider registry is invalid")
        self._provider_cache[requested] = registry
        return registry

    def _runner(self, runtime, providers, source_storage, storages) -> StrategyTestRunner:
        if self._strategy_runner_factory is not None:
            try:
                return self._strategy_runner_factory(runtime, providers, source_storage, storages)
            except TypeError:
                try:
                    return self._strategy_runner_factory(
                        runtime.strategy, providers, source_storage
                    )
                except TypeError:
                    return self._strategy_runner_factory(runtime.strategy)
        return strategy_runner_from_configuration(
            runtime.strategy,
            providers,
            storage_guard=source_storage,
            storages=storages,
        )

    def _metadata_reference(self, choice, intent, record, policy):
        metadata = choice.metadata
        if metadata is None:
            return None
        if metadata.provider and metadata.provider_id and metadata.media_type:
            return metadata
        authorities = getattr(self._intent_service, "_metadata_authorities", lambda *_: ())(
            record, intent.options
        )
        for value in authorities:
            if metadata.review_ref is not None and value.get("reviewRef") != metadata.review_ref:
                continue
            if metadata.candidate_ref is not None and metadata.candidate_ref not in value.get(
                "candidateRefs", ()
            ):
                continue
            if value.get("provider") and value.get("providerId") and value.get("mediaType"):
                return type(metadata)(
                    value["provider"],
                    value["providerId"],
                    value["mediaType"],
                    value.get("title"),
                    value.get("year"),
                    metadata.candidate_ref,
                    metadata.review_ref,
                )
        raise ManualPreviewError(
            "manual metadata reference is no longer linked to current source evidence",
            code="metadata_unverified",
            next_action=(
                "choose the normalized identity shown by the current source-linked review, "
                "then rerun Preview"
            ),
            details={
                "resourceLibraryId": getattr(record, "resource_library_id", None),
                "path": getattr(record, "path", None),
            },
        )

    @staticmethod
    def _metadata_selection(recognition_type, policy_id, metadata):
        from mediaflow.domain.metadata_review import MetadataSelection

        return MetadataSelection(
            recognition_type,
            policy_id,
            metadata.provider,
            metadata.provider_id,
            metadata.media_type,
        )

    @staticmethod
    def _bound_source_decisions(review_decisions: object | None, item):
        """Extract the resolved continuation decisions for one item's source."""

        if review_decisions is None:
            return _BoundSourceDecisions()
        key = (item.source.storage_id, item.source.path)

        def lookup(name: str) -> object | None:
            values = getattr(review_decisions, name, None)
            if not isinstance(values, Mapping):
                return None
            return values.get(key)

        return _BoundSourceDecisions(
            confirmation=lookup("confirmations"),
            metadata_review=lookup("metadata_reviews"),
            metadata_correction=lookup("metadata_corrections"),
            classification_review=lookup("classification_reviews"),
            recognition_review=lookup("recognition_reviews"),
        )

    def _durable_identity_compatible(self, metadata_policy, item, identity) -> bool:
        """Whether a completed analysis identity can be pinned to this item.

        The identity must match the pinned MetadataPolicy's provider and its
        query type, so a stale, cross-source or cross-policy identity is never
        replanned.  Its RecognitionType is only the type the analysis happened
        to resolve under; because the same provider+media type is source-
        determined, the identity is rebound to this item's own forced
        RecognitionType by :meth:`_rebind_durable_identity` rather than being
        rejected for a policy-equivalent type difference.
        """

        if not isinstance(identity, MediaIdentity):
            return False
        if not self._identity_compatible(
            metadata_policy, identity.provider, identity.media_type.value
        ):
            return False
        return True

    @staticmethod
    def _rebind_durable_identity(
        identity: MediaIdentity, recognition_type_id: str
    ) -> MediaIdentity:
        if identity.recognition_type_id == recognition_type_id:
            return identity
        return replace(identity, recognition_type_id=recognition_type_id)

    @staticmethod
    def _metadata_decision_mismatch(
        durable: MediaIdentity,
        metadata_selection,
        metadata_correction,
        metadata_reference,
    ) -> str | None:
        """Whether a saved Metadata decision contradicts the durable identity.

        The summary reuses the identity the completed re-analysis actually
        resolved, so any decision the operator also saved must agree with it on
        the provider and media type, and on the concrete Provider ID whenever
        the decision named one.  A contradiction is returned as a bounded reason
        so the caller blocks for a fresh analysis instead of silently preferring
        one fact over the other.
        """

        provider = None
        provider_id = None
        media_type = None
        if metadata_selection is not None:
            provider = getattr(metadata_selection, "provider", None)
            provider_id = getattr(metadata_selection, "provider_id", None)
            media_type = getattr(metadata_selection, "media_type", None)
        elif metadata_correction is not None:
            provider = getattr(metadata_correction, "provider", None)
            provider_id = getattr(metadata_correction, "direct_provider_id", None)
            media_type = getattr(metadata_correction, "media_type", None)
        elif metadata_reference is not None:
            provider = getattr(metadata_reference, "provider", None)
            provider_id = getattr(metadata_reference, "provider_id", None)
            media_type = getattr(metadata_reference, "media_type", None)
        else:
            return None
        if provider and provider != durable.provider:
            return "the saved Metadata decision names a different Provider than the analysis"
        if provider_id and provider_id != durable.provider_id:
            return "the saved Metadata decision names a different identity than the analysis"
        if media_type and str(media_type) != durable.media_type.value:
            return "the saved Metadata decision names a different media type than the analysis"
        return None

    @staticmethod
    def _identity_compatible(policy, provider: str | None, media_type: str | None) -> bool:
        """Whether a resolved identity can be planned under the pinned MetadataPolicy."""

        if not provider or not media_type or not getattr(policy, "enabled", True):
            return False
        if getattr(policy, "provider_id", None) != provider:
            return False
        try:
            resolved_type = MediaType(media_type)
        except ValueError:
            return False
        return policy.allows_media_type(resolved_type)

    def _bound_metadata_decision(self, bound, item, type_policy, metadata_policy):
        """Bind a resolved identity decision to the item's own manual choice context.

        A Metadata review decision or a Metadata Correction decision made under the
        linked re-analysis is an identity fact about the source; it can be planned
        again only when it is compatible with the metadata policy pinned by the
        manual choice.  Incompatible decisions are left unapplied so the normal
        analysis runs and reports its own bounded blocker.
        """

        if bound.metadata_review is not None and bound.metadata_correction is not None:
            review_time = getattr(bound.metadata_review, "updated_at", None)
            correction_time = getattr(bound.metadata_correction, "updated_at", None)
            if review_time is None or (
                correction_time is not None and correction_time >= review_time
            ):
                bound = replace(bound, metadata_review=None)
            else:
                bound = replace(bound, metadata_correction=None)
        if bound.metadata_review is not None:
            review = bound.metadata_review
            provider = getattr(review, "selected_provider", None)
            provider_id = getattr(review, "selected_provider_id", None)
            media_type = getattr(review, "selected_media_type", None)
            if self._identity_compatible(metadata_policy, provider, media_type):
                return (
                    MetadataSelection(
                        item.choice.recognition_type_id,
                        type_policy.metadata_policy_id,
                        provider,
                        provider_id,
                        media_type,
                    ),
                    None,
                )
            return None, None
        if bound.metadata_correction is not None:
            correction = bound.metadata_correction
            provider = getattr(correction, "provider_id", None)
            media_type = getattr(correction, "corrected_media_type", None)
            if self._identity_compatible(metadata_policy, provider, media_type):
                return (
                    None,
                    MetadataCorrectionSelection(
                        item.choice.recognition_type_id,
                        type_policy.metadata_policy_id,
                        provider,
                        getattr(correction, "corrected_query", None),
                        getattr(correction, "corrected_year", None),
                        media_type,
                        getattr(correction, "direct_provider_id", None),
                    ),
                )
        return None, None

    def _bound_classification_decision(self, bound, item, type_policy):
        """Bind a resolved Classification decision to the pinned manual policy."""

        review = bound.classification_review
        if review is None:
            return None
        if (
            getattr(review, "classification_policy_id", None)
            != type_policy.classification_policy_id
        ):
            return None
        rule_id = getattr(review, "selected_rule_id", None)
        library_id = getattr(review, "selected_media_library_id", None)
        relative_path = getattr(review, "selected_relative_path", None)
        if not rule_id or not library_id or not relative_path:
            return None
        return ClassificationSelection(
            item.choice.recognition_type_id,
            type_policy.classification_policy_id,
            rule_id,
            library_id,
            relative_path,
        )

    @staticmethod
    def _plan(
        strategy,
        type_policy,
        media_library,
        source_storage,
        target_storage,
        item,
        source_library_root,
    ) -> OrganizePlan:
        return OrganizePlanner().plan(
            source_storage_id=item.source.storage_id,
            source=item.source.path,
            source_storage_path=item.source.path,
            source_library_root=source_library_root,
            recognition=strategy.recognition,
            type_policy=type_policy,
            media_library=media_library,
            naming=strategy.naming,
            classification=strategy.classification,
            media_identity=strategy.metadata.identity,
            target_storage=target_storage,
        )

    def _partial_plan(self, strategy, item, type_policy) -> dict[str, object]:
        return {
            "source": item.source.document(),
            "recognitionType": item.choice.recognition_type_id,
            "policies": {
                "recognitionTypePolicyId": type_policy.policy_id,
                "metadataPolicyId": type_policy.metadata_policy_id,
                "namingPolicyId": item.choice.naming_policy_id,
                "classificationPolicyId": item.choice.classification_policy_id,
                "organizePolicyId": item.choice.organize_policy_id,
            },
            "analysis": self._analysis_document(strategy),
            "destination": None,
            "operation": None,
            "attachments": [],
            "capabilities": {
                "verdict": "not_determined",
                "required": [],
                "declared": [],
                "missing": [],
            },
            "conflicts": [],
            "warnings": [],
            "zeroMutation": True,
            "executionState": "not_available_in_this_task",
            "bounded": True,
            "deterministic": True,
        }

    def _plan_document(
        self, strategy, plan, item, type_policy, source_storage, target_storage
    ) -> dict[str, object]:
        destination = {
            "storageId": plan.target_storage_id,
            "mediaLibraryRoot": _bounded(plan.media_library_root),
            "relativePath": _bounded(plan.relative_destination),
            "path": _bounded(plan.target),
        }
        attachment_documents = [
            {
                "type": value.attachment_type.value,
                "source": {
                    "storageId": value.source.storage_id,
                    "path": _bounded(value.source.path),
                },
                "destination": {
                    "storageId": value.destination.storage_id,
                    "path": _bounded(value.destination.path),
                },
                "operation": value.operation.value,
                "suffix": _bounded(value.suffix, 128),
                "language": value.language,
                "blockedReason": value.blocked_reason,
                "nextAction": attachment_result_document(
                    plan, value, status="not_executed", reason=value.blocked_reason
                )["next_action"]
                if value.blocked_reason
                else None,
            }
            for value in plan.attachment_plans[:_MAX_COLLECTION]
        ]
        exact_attachment_documents = [
            {
                "type": value.attachment_type.value,
                "source": {
                    "storageId": value.source.storage_id,
                    "path": value.source.path,
                },
                "destination": {
                    "storageId": value.destination.storage_id,
                    "path": value.destination.path,
                },
                "operation": value.operation.value,
                "suffix": value.suffix,
                "language": value.language,
                "blockedReason": value.blocked_reason,
            }
            for value in plan.attachment_plans[:_MAX_COLLECTION]
        ]
        return {
            "source": item.source.document(),
            "mediaIdentity": _identity_document(strategy.metadata.identity),
            "analysis": self._analysis_document(strategy),
            "recognitionType": strategy.recognition.recognition_type_id,
            "policies": {
                "recognitionTypePolicyId": type_policy.policy_id,
                "metadataPolicyId": type_policy.metadata_policy_id,
                "namingPolicyId": plan.naming_policy_id,
                "classificationPolicyId": plan.classification_policy_id,
                "organizePolicyId": plan.organize_policy_id,
            },
            "destination": destination,
            "operation": plan.operation.value,
            "operationPolicy": type_policy.organize_policy.operation.value,
            "attachments": attachment_documents,
            # This is the exact executor input retained alongside the readable
            # explanation.  It contains no current-config object or provider
            # payload, so execution can reload the reviewed target without
            # rebuilding it from a later Active snapshot.
            "executionPlan": self._execution_plan_document(plan, exact_attachment_documents),
            "cleanupProjection": self._cleanup_projection(plan, source_storage),
            "capabilities": self._capabilities(plan, type_policy, source_storage, target_storage),
            "conflicts": [
                {
                    "type": value.type.value,
                    "source": _bounded(value.source),
                    "destination": _bounded(value.destination),
                    "details": _bounded(value.details),
                }
                for value in plan.conflicts[:_MAX_COLLECTION]
            ],
            "warnings": [_bounded(value) for value in plan.warnings[:_MAX_COLLECTION]],
            "planStatus": plan.status.value,
            "planId": plan.plan_id,
            "zeroMutation": True,
            "executionState": "ready_for_explicit_authorization",
            "bounded": True,
            "deterministic": True,
        }

    def _resolve_conflicts(
        self, plan, type_policy, target_storage, *, decision=None, problem_task_id=None
    ):
        """Apply only an existing configured/recorded decision; never mutate Storage."""

        if not plan.conflicts:
            return plan
        resolver = ConflictResolver()
        # A saved continuation decision for this exact source collision wins.  The
        # linked re-analysis plan id differs from the manual Preview plan id, so
        # the decision is matched by source and destination rather than plan id.
        if decision is not None:
            replacement = self._apply_conflict_confirmation(
                plan, type_policy, target_storage, decision
            )
            if replacement is not None:
                return replacement
        configured = resolver.apply_configured(plan, type_policy.organize_policy, target_storage)
        if configured is not None:
            return configured
        method = getattr(self._repository, "list_confirmations", None)
        if not callable(method):
            return plan
        try:
            confirmations = tuple(method(status=None, limit=1000))
        except TypeError:
            confirmations = tuple(method(limit=1000))
        for confirmation in confirmations:
            if getattr(confirmation, "plan_id", None) != plan.plan_id:
                continue
            # ``plan_id`` is deterministic across Tasks (same source/target), so
            # it alone cannot prove a resolved conflict belongs to the current
            # work.  When the analysis runs for one admitted organizing Task,
            # only that Task's own confirmation may be consumed; a delivered
            # decision of a different (for example cancelled) Task never leaks
            # into this one merely because the paths collide.
            if (
                problem_task_id is not None
                and getattr(confirmation, "task_id", None) != problem_task_id
            ):
                continue
            replacement = self._apply_conflict_confirmation(
                plan, type_policy, target_storage, confirmation
            )
            if replacement is not None:
                return replacement
        return plan

    @staticmethod
    def _apply_conflict_confirmation(plan, type_policy, target_storage, confirmation):
        """Apply one resolved conflict confirmation to an exact matching plan."""

        if (
            getattr(confirmation, "source_storage_id", None) != plan.source_storage_id
            or getattr(confirmation, "source_path", None)
            != (plan.source_location.path if plan.source_location else plan.source)
            or getattr(confirmation, "destination_storage_id", None) != plan.target_storage_id
            or getattr(confirmation, "destination_path", None)
            != (plan.destination_location.path if plan.destination_location else plan.target)
            or getattr(getattr(confirmation, "status", None), "value", None) != "resolved"
        ):
            return None
        selected = getattr(confirmation, "selected_strategy", None)
        try:
            strategy = ConflictStrategy(selected)
        except (TypeError, ValueError):
            return None
        resolver = ConflictResolver()
        if strategy is ConflictStrategy.SKIP:
            return replace(plan, operation=PlanOperation.SKIP, status=PlanStatus.NOOP, conflicts=())
        if strategy is ConflictStrategy.OVERWRITE:
            return resolver.overwrite(
                plan,
                type_policy.organize_policy,
                confirmed=bool(getattr(confirmation, "overwrite_authorized", False)),
            )
        if strategy is ConflictStrategy.RENAME:
            return resolver.rename(plan, target_storage)
        return None

    @staticmethod
    def _execution_plan_document(plan, attachments):
        return {
            "planId": plan.plan_id,
            "sourceStorageId": plan.source_storage_id,
            "sourcePath": plan.source_location.path if plan.source_location else plan.source,
            "targetStorageId": plan.target_storage_id,
            "targetPath": plan.destination_location.path
            if plan.destination_location
            else plan.target,
            "operation": plan.operation.value,
            "linkOperation": plan.link_operation.value if plan.link_operation else None,
            "mediaLibraryRoot": plan.media_library_root,
            "relativeDestination": plan.relative_destination,
            "sourceLibraryRoot": plan.source_library_root,
            "overwriteAuthorized": plan.overwrite_authorized,
            "rollback": {
                "enabled": plan.rollback_policy.enabled,
                "cleanupCreatedDirectories": plan.rollback_policy.cleanup_created_directories,
            },
            "sourceDirectoryCleanup": {
                "mode": plan.source_directory_cleanup.mode.value,
                "maxParentDirectories": plan.source_directory_cleanup.max_parent_directories,
                "ignorePatterns": list(
                    plan.source_directory_cleanup.ignore_patterns[:_MAX_COLLECTION]
                ),
                "maxEntries": plan.source_directory_cleanup.max_entries,
            },
            "attachments": attachments,
        }

    @staticmethod
    def _cleanup_projection(plan, source_storage) -> dict[str, object] | None:
        """The bounded read-only explanation of the pinned cleanup policy.

        A pinned plan with no configured cleanup returns ``None`` so the
        Preview does not invent a destructive surface the policy does not have.
        The projection is read-only, confined to the exact source parent and
        names only logical relative paths.
        """

        if plan.source_directory_cleanup.mode is DirectoryCleanupMode.NONE:
            return None
        try:
            projection = OrganizerExecutor().project_source_cleanup(
                plan,
                source_storage,
                plan.source_location.path if plan.source_location else plan.source,
            )
        except Exception:
            return None
        return projection.document()

    def _analysis_document(self, strategy) -> dict[str, object]:
        parsed = strategy.parsed
        recognition = strategy.recognition
        metadata = strategy.metadata
        return {
            "parse": {
                "titleCandidate": _bounded(parsed.title_candidate),
                "year": parsed.year,
                "season": parsed.season,
                "episode": parsed.episode,
                "episodes": list(parsed.episodes[:_MAX_COLLECTION]),
                "resolution": _bounded(parsed.resolution_tag, 64),
                "source": _bounded(parsed.source_tag, 64),
                "videoCodec": _bounded(parsed.video_codec_tag, 64),
                "audio": _bounded(parsed.audio_tag, 64),
                "hdr": _bounded(parsed.hdr_tag, 64),
                "version": _bounded(parsed.version_tag, 64),
                "releaseGroup": _bounded(parsed.release_group, 128),
                "evidence": [
                    {
                        "field": _bounded(value.field, 64),
                        "value": _bounded(value.value, _MAX_TEXT),
                        "source": _bounded(value.source, 64),
                        "confidence": _bounded(value.confidence, 32),
                    }
                    for value in parsed.evidence[:_MAX_COLLECTION]
                ],
                "warnings": [
                    _bounded(value.message) for value in parsed.warnings[:_MAX_COLLECTION]
                ],
            },
            "recognition": {
                "status": recognition.status.value,
                "recognitionTypeId": recognition.recognition_type_id,
                "ruleId": _bounded(recognition.rule_id),
                "score": recognition.score,
                "confidence": _bounded(recognition.confidence, 32),
                "reasons": [
                    {"code": _bounded(value.code, 64), "message": _bounded(value.message)}
                    for value in recognition.reasons[:_MAX_COLLECTION]
                ],
                "warnings": [_bounded(value) for value in recognition.warnings[:_MAX_COLLECTION]],
            },
            "metadata": self._metadata_document(metadata),
            "naming": self._naming_document(strategy.naming, strategy.naming_error),
            "classification": self._classification_document(
                strategy.classification,
                strategy.classification_error,
                strategy.policy.media_library_id if strategy.policy else None,
            ),
        }

    @staticmethod
    def _metadata_document(metadata) -> dict[str, object]:
        if metadata is None:
            return {"available": False, "reason": "metadata stage was not reached"}
        identity = metadata.identity
        match = metadata.match
        return {
            "available": identity is not None,
            "status": metadata.status.value,
            **({"errorCode": metadata.error.code.value} if metadata.error else {}),
            "query": _bounded(metadata.query),
            "identity": _identity_document(identity),
            "match": {
                "status": _bounded(match.status if match else None),
                "score": match.score if match else None,
                "reasons": list(match.reasons[:_MAX_COLLECTION]) if match else [],
                "warnings": list(match.warnings[:_MAX_COLLECTION]) if match else [],
                "candidateCount": len(match.candidate_scores) if match else 0,
                "candidates": [
                    {
                        "provider": _bounded(value.candidate.provider),
                        "providerId": _bounded(value.candidate.provider_id),
                        "mediaType": value.candidate.media_type.value,
                        "title": _bounded(value.candidate.title),
                        "year": value.candidate.year,
                        "score": value.total_score,
                        "exactTitle": value.exact_title,
                        "exactYear": value.exact_year,
                    }
                    for value in (match.candidate_scores[:_MAX_COLLECTION] if match else ())
                ],
            },
        }

    @staticmethod
    def _naming_document(naming, error) -> dict[str, object]:
        if naming is None:
            return {"available": False, "reason": _bounded(error) or "naming stage was not reached"}
        return {
            "available": True,
            "policyId": naming.policy_id,
            "recognitionTypeId": naming.recognition_type_id,
            "directory": _bounded(naming.directory),
            "directorySegments": [
                _bounded(value) for value in naming.directory_segments[:_MAX_COLLECTION]
            ],
            "filename": _bounded(naming.filename),
            "warnings": [_bounded(value) for value in naming.warnings[:_MAX_COLLECTION]],
            "sanitizationChanges": [
                _bounded(value) for value in naming.sanitization_changes[:_MAX_COLLECTION]
            ],
        }

    @staticmethod
    def _classification_document(classification, error, media_library_id) -> dict[str, object]:
        if classification is None:
            return {
                "available": False,
                "reason": _bounded(error) or "classification stage was not reached",
            }
        return {
            "available": classification.status is ClassificationStatus.CLASSIFIED,
            "status": classification.status.value,
            "policyId": classification.policy_id,
            "recognitionTypeId": classification.recognition_type_id,
            "mediaLibraryId": media_library_id,
            "relativePath": _bounded(classification.relative_path),
            "matchedRuleId": _bounded(classification.matched_rule_id),
            "matchedRuleName": _bounded(classification.matched_rule_name),
            "evidence": [_bounded(value) for value in classification.evidence[:_MAX_COLLECTION]],
            "warnings": [_bounded(value) for value in classification.warnings[:_MAX_COLLECTION]],
        }

    @staticmethod
    def _capabilities(plan, type_policy, source_storage, target_storage) -> dict[str, object]:
        required = _required_capabilities(plan)
        declared: list[str] = []
        for capability in required:
            storage = source_storage if capability == "can_delete" else target_storage
            if storage is not None and getattr(storage.capabilities, capability, False):
                declared.append(capability)
        missing = [value for value in required if value not in declared]
        return {
            "required": required,
            "declared": declared,
            "missing": missing,
            "verdict": "capability_gap" if missing else "ok" if required else "not_applicable",
        }

    def _recognition_problem_outcome(
        self,
        item,
        runtime,
        *,
        resource_root: str,
        problem_task_id: str | None,
    ) -> _PreviewOutcome:
        """Publish one undecided source as its own native Recognition problem.

        The rule engine is the production one and reads only the local path/
        filename/directory/extension, so this performs no Provider call, no Storage
        read beyond the already observed identity and no mutation.  The outcome keeps
        whatever the rules really concluded — a miss or an ambiguity — as the
        operator-visible reason, and the review's choices are the pinned enabled
        RecognitionTypes.  No type, identity, target or plan is fabricated, so a
        later confirmation cannot exist before the decision.
        """

        context = file_context_from_path(
            item.source.path,
            resource_library_id=item.source.resource_library_id,
            storage_id=item.source.storage_id,
        )
        parsed = MediaParserService().parse(context, resource_root=resource_root)
        engine = RecognitionRuleEngine(
            tuple(runtime.strategy.recognition_types),
            tuple(runtime.strategy.recognition_rules),
        )
        recognition = engine.recognize(RecognitionContext(context, parsed))
        type_policies = {
            policy.recognition_type_id: policy
            for policy in runtime.strategy.recognition_type_policies
            if policy.enabled and policy.recognition_type.enabled
        }
        # The partial plan carries no destination, operation or policy identity: this
        # item has no decided type, so there is nothing to plan and nothing to confirm.
        plan_document = {
            "source": item.source.document(),
            "recognitionType": None,
            "policies": {
                "recognitionTypePolicyId": None,
                "metadataPolicyId": None,
                "namingPolicyId": None,
                "classificationPolicyId": None,
                "organizePolicyId": None,
            },
            "analysis": {
                "stage": "recognition",
                "status": (
                    "ambiguous"
                    if recognition.status is RecognitionStatus.AMBIGUOUS
                    else "unrecognized"
                ),
                "matchedRules": [value.rule_id for value in recognition.matched_rules],
                "alternatives": [
                    {"recognitionType": value.recognition_type_id, "score": value.score}
                    for value in recognition.alternatives
                ],
            },
            "destination": None,
            "operation": None,
            "attachments": [],
            "executionPlan": None,
            "capabilities": {
                "verdict": "not_determined",
                "required": [],
                "declared": [],
                "missing": [],
            },
            "conflicts": [],
            "warnings": [],
            "planStatus": "invalid",
            "zeroMutation": True,
            "executionState": "not_available_in_this_task",
            "bounded": True,
            "deterministic": True,
        }
        outcome = _PreviewOutcome(
            ManualPreviewItemStatus.BLOCKED,
            plan_document,
            error=(
                "several RecognitionTypes match this source with equal priority and score"
                if recognition.status is RecognitionStatus.AMBIGUOUS
                else "no enabled RecognitionRule matched this source"
            ),
            next_action=(
                "choose one enabled RecognitionType for this exact source on this page, then "
                "rerun the analysis"
            ),
            problem="recognition",
        )
        return self._publish_problem(
            problem_task_id,
            outcome,
            strategy=SimpleNamespace(recognition=recognition, parsed=parsed),
            source=item.source,
            type_policy=next(iter(type_policies.values()), None),
            metadata_policy=None,
            classification_policy=None,
            recognition_types=tuple(policy.recognition_type for policy in type_policies.values()),
        )

    def _publish_problem(
        self,
        problem_task_id: str | None,
        outcome: _PreviewOutcome,
        *,
        strategy,
        source,
        type_policy,
        metadata_policy=None,
        classification_policy=None,
        recognition_types=(),
        plan=None,
    ) -> _PreviewOutcome:
        """Publish one native problem on the owning Task from live analysis objects.

        Called at the exact boundary where the shared pipeline concluded the
        problem, so the review is created from the *live* strategy/plan rather than
        reconstructed from a persisted document.  Nothing is published for an
        ordinary Preview (``problem_task_id`` is ``None``) and nothing is published
        for a technical cause.
        """

        if problem_task_id is None or outcome.problem is None:
            return outcome
        projector = getattr(self._repository, "publish_task_item_problem", None)
        if not callable(projector):
            return outcome
        try:
            item_id = projector(
                task_id=problem_task_id,
                problem=outcome.problem,
                strategy=strategy,
                source=source,
                type_policy=type_policy,
                metadata_policy=metadata_policy,
                classification_policy=classification_policy,
                recognition_types=recognition_types,
                plan=plan,
            )
        except Exception:  # noqa: BLE001 - one bounded projection, never a media fault
            return outcome
        # The linked TaskItem is the durable subject of the operator's decision.
        # Publish its exact identity beside the zero-mutation finding so the
        # current-file decision surface can open that item's existing recovery
        # authority instead of guessing an item by path or recency.
        if (
            isinstance(item_id, str)
            and item_id
            and outcome.plan is not None
            and "problemTaskItemId" not in outcome.plan
        ):
            documented = {**outcome.plan, "problemTaskItemId": _bounded(item_id, 256)}
            return replace(
                outcome,
                plan=documented,
                plan_fingerprint=_fingerprint(documented),
            )
        return outcome
