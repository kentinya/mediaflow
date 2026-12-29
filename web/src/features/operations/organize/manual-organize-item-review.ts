import type {
  OrganizeIntentItemModel,
  OrganizeIntentModel,
} from "../../../entities/operations/organize";
import type { FileDraft } from "./use-manual-organize-correction";
import type { ManualPreviewItemModel } from "../../../entities/operations/preview";
import type { TaskItemRecoveryModel } from "../../../entities/operations/task-item-recovery";
import {
  metadataKey,
  metadataTechnicalFailureSummary,
  previewItemTechnicalStage,
} from "./manual-organize-review-text";
import {
  taskItemSettledStatus,
  type FilesSettledDecision,
} from "./use-manual-organize-file-records";

/**
 * The native four-type problem one current plan item still represents.
 * Mirrors the backend's own `manual_preview_plan_problem` boundary so the
 * overview can tell a real operator decision from a technical condition.
 */
export function previewItemProblemKind(
  item: ManualPreviewItemModel,
  includeStageFallback = true,
): string | null {
  // A current, executable plan item has no remaining operator problem even
  // when its analysis evidence still carries the stage that produced it.
  if (
    item.current &&
    item.status === "previewed" &&
    item.executionState === "ready_for_explicit_authorization"
  ) {
    return null;
  }
  if (
    item.conflicts.length > 0 &&
    item.capabilities?.verdict !== "capability_gap"
  ) {
    return "conflict";
  }
  const analysis = item.analysis;
  if (analysis !== null) {
    const recognition = analysis.recognition;
    if (recognition?.status != null && recognition.status !== "matched") {
      return "recognition";
    }
    const metadataStatus = analysis.metadata?.status ?? null;
    if (metadataStatus === "need_confirm" || metadataStatus === "ambiguous") {
      return "metadata";
    }
    if (
      metadataStatus === "not_found" ||
      metadataStatus === "metadata_mismatch" ||
      metadataStatus === "missing_work_information"
    ) {
      return "metadata_correction";
    }
    if (analysis.classification?.status === "unclassified") {
      return "classification";
    }
  }
  // The item's `stage` names where the pipeline stopped, including technical
  // failures that published no operator problem. The Files host only trusts
  // the four published business findings above, so a stage word can never
  // become a candidate/decision instruction. The Base Task Center in-place
  // continuation keeps its existing stage fallback for its unchanged body.
  if (!includeStageFallback) return null;
  switch (item.stage) {
    case "recognition":
      return "recognition";
    case "metadata":
      return "metadata";
    case "metadata_correction":
      return "metadata_correction";
    case "classification":
      return "classification";
    case "conflict":
      return "conflict";
    default:
      return null;
  }
}

/** Metadata candidate and correction stay one family for "same problem" reads. */
export function problemFamily(value: string | null): string | null {
  return value === "metadata_correction" ? "metadata" : value;
}

export function problemKindLabel(value: string): string {
  switch (value) {
    case "recognition":
      return "识别类型";
    case "metadata":
      return "元数据候选";
    case "metadata_correction":
      return "作品搜索修正";
    case "classification":
      return "分类目标";
    case "conflict":
      return "目标冲突";
    default:
      return "方案问题";
  }
}

export function filesProblemBadge(kind: string): string {
  switch (kind) {
    case "recognition":
      return "识别恢复";
    case "metadata":
    case "metadata_correction":
      return "元数据恢复";
    case "classification":
      return "分类恢复";
    case "conflict":
      return "冲突处理";
    default:
      return "待处理";
  }
}

/**
 * The exact item facts a delayed re-analysis may change. A newer sibling
 * summary without a different signature for this item proves nothing about
 * this file and must not move the operator.
 */
export function previewItemResultSignature(
  item: ManualPreviewItemModel,
): string {
  return JSON.stringify({
    status: item.status,
    current: item.current,
    executionState: item.executionState,
    recognitionType: item.recognitionType,
    operation: item.operation,
    target: item.targetPath ?? item.destination?.storageRelativePath ?? null,
    title: item.title,
    providerId: item.providerId,
    failure:
      item.failure === null
        ? null
        : [item.failure.category, item.failure.message],
    problemTaskItemId: item.problemTaskItemId,
    conflicts: item.conflicts.map((value) => value.type),
    recognition: item.analysis?.recognition?.status ?? null,
    metadata: item.analysis?.metadata?.status ?? null,
    classification: item.analysis?.classification?.status ?? null,
    attachments: item.attachments.length,
    warnings: item.warnings.length,
  });
}

/** The proven Storage identity shared by one plan row and its TaskItem. */
/** Only a live four-type review still owes this item an operator action. */
function taskItemLiveProblemKind(
  fact: TaskItemRecoveryModel | undefined,
): string | null {
  if (fact === undefined) return null;
  if (
    fact.recoveryKind !== "business_problem" &&
    fact.recoveryKind !== "recovery_lineage"
  ) {
    return null;
  }
  return fact.decision?.kind ?? null;
}

export function settledDecisionReason(
  status: FilesSettledDecision["status"],
): string {
  return status === "skipped"
    ? "该文件已按当前决定跳过，未纳入本次整理；来源与现有目标保持原状，原任务保留该结果。"
    : "该文件已忽略，未纳入本次整理；来源与现有目标保持原状，审核记录保留该结果。";
}

/** One operator-facing next step for an item that is not ready to confirm. */
export function overviewPendingReason(
  item: ManualPreviewItemModel,
  organizeTaskId: string | null,
  taskFact: TaskItemRecoveryModel | undefined,
  organizeFlowEnded: boolean,
): string {
  const settled = taskItemSettledStatus(taskFact);
  if (settled !== null) return settledDecisionReason(settled);
  if (item.capabilities?.verdict === "capability_gap") {
    return "存储不支持计划操作。该文件未进入执行，原文件未变更。";
  }
  if (previewItemTechnicalStage(item) === "metadata") {
    return metadataTechnicalFailureSummary(item, organizeTaskId, false);
  }
  // The durable TaskItem is the exact problem this row can still open. The
  // plan's own analysis is the fallback only while that read is unavailable;
  // a stale plan field must never hide a live decision the file still offers.
  const problem =
    taskFact === undefined
      ? previewItemProblemKind(item, false)
      : taskItemLiveProblemKind(taskFact);
  if (!organizeFlowEnded && organizeTaskId !== null && problem !== null) {
    return `需要处理${problemKindLabel(problem)}；打开该文件保存决定并重新分析后可回到概览核对。`;
  }
  if (!item.current) {
    return "该文件已不在当前方案中；需要重新分析后才能再次核对或纳入。";
  }
  if (item.failure !== null) return item.failure.message;
  return item.nextAction ?? "该文件当前未就绪；核对当前事实后重新分析。";
}

/** The editable fields and validation for the current file's saved choice. */
export function getManualOrganizeReviewDraft(
  item: OrganizeIntentItemModel | undefined,
  draft: FileDraft | undefined,
  recognitionTypes:
    OrganizeIntentModel["options"]["recognitionTypes"] | undefined,
) {
  const recognitionOptions = (recognitionTypes ?? []).filter(
    (value) => value.enabled,
  );
  const savedRecognitionId = item?.choice.recognitionTypeId ?? "";
  const savedMetadataKey =
    item?.choice.metadata == null ? "" : metadataKey(item.choice.metadata);
  const recognitionTypeId = draft?.recognitionTypeId ?? savedRecognitionId;
  const metadata = draft?.metadataKey ?? savedMetadataKey;
  const dirty =
    recognitionTypeId !== savedRecognitionId || metadata !== savedMetadataKey;
  const selected = recognitionOptions.find(
    (value) => value.id === recognitionTypeId,
  );

  return {
    saved: {
      recognitionTypeId: savedRecognitionId,
      metadataKey: savedMetadataKey,
    },
    values: { recognitionTypeId, metadataKey: metadata },
    dirty,
    recognitionOptions,
    mappingComplete:
      selected !== undefined &&
      selected.namingPolicyId !== null &&
      selected.classificationPolicyId !== null &&
      selected.organizePolicyId !== null,
    invalidMetadata:
      dirty &&
      metadata !== "" &&
      item !== undefined &&
      item.allowedMetadataIdentities.every(
        (value) => metadataKey(value) !== metadata,
      ),
  };
}
