import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  executeOrganizePreview,
  type OrganizeAdmissionOutcomeRead,
} from "../../../shared/api/organize-api";
import { prepareTaskItemRecoverySummary } from "../../../shared/api/task-item-recovery-api";
import type { OrganizeAdmissionOutcomeModel } from "../../../entities/operations/organize";
import {
  useOrganizeAdmissionWatchGroup,
  type OrganizeAdmissionWatchEntry,
} from "../organize/organize-admission-watch";
import {
  organizeConfirmationKey,
  type OrganizeConfirmationSubmission,
  type OrganizeConfirmationWork,
} from "../organize/organize-confirmation-session";
import { organizePreviewQueryOptions } from "../organize/organize-query";
import {
  beginTaskItemRecoveryConfirmationRetention,
  clearTaskItemRecoveryConfirmation,
  readTaskItemRecoveryConfirmation,
  type RetainedTaskItemRecoveryConfirmation,
} from "./task-item-recovery-confirmation-session";
import type { TaskItemRecoveryPanelProps } from "./task-item-recovery-panel-types";
import {
  isUnknownRecoveryOutcome,
  type useTaskItemRecovery,
} from "./use-task-item-recovery";

const AMBIGUOUS_CONFIRMATION_CODES = new Set([
  "admission_changed",
  "authorization_consumed",
  "concurrent_execution",
  "duplicate_execution",
  "intent_stale",
  "item_stale",
  "preparation_stale",
  "scope_changed",
  "source_superseded",
  "stale_checkpoint",
]);

function isAmbiguousConfirmation(status: number, code: string): boolean {
  return (
    !isUnknownRecoveryOutcome(status, code) &&
    AMBIGUOUS_CONFIRMATION_CODES.has(code)
  );
}

export function useTaskItemRecoveryConfirmation(
  recovery: ReturnType<typeof useTaskItemRecovery>,
  {
    decisionMode,
    hostedDiagnostics,
    recoveryExpected,
    evidenceFile,
  }: {
    readonly decisionMode: boolean;
    readonly hostedDiagnostics: boolean;
    readonly recoveryExpected: boolean;
    readonly evidenceFile: TaskItemRecoveryPanelProps["evidenceFile"];
  },
) {
  const {
    token,
    runId,
    taskId,
    itemId,
    model,
    checkpoint,
    decision,
    principalIdentity,
    beginAction,
    finishAction,
    reportUnknown,
    refreshLinkedReads,
    updateRecoverySession,
    state: {
      busy,
      pendingAction,
      repeatLocked,
      submittedConfirmation,
      admittedConfirmation,
      decisionReceipt,
    },
  } = recovery;
  const [preparation, setPreparation] = useState<{
    readonly preparationId: string;
    readonly previewId: string;
    readonly intentVersion: number;
    readonly status: string;
    readonly checkpointVersion: string;
  } | null>(null);
  const [confirmSelection, setConfirmSelection] = useState<
    readonly string[] | null
  >(null);
  const [allowOverwriteConfirm, setAllowOverwriteConfirm] = useState(false);
  const [allowCleanupConfirm, setAllowCleanupConfirm] = useState(false);
  // The durable summary the current authenticated principal may read is the
  // single read authority for this journey.  A locally prepared summary is
  // only a faster path to the same record; a refresh, return, reconnect or
  // restart restores it from the persisted preparation instead of losing it.
  const durablePreparation = model?.manualRecoveryPreparation ?? null;
  // The durable record always wins over a local cache.  Once the persisted
  // summary is confirmed, superseded or stale it can never be covered by an
  // older local ``prepared`` value: the confirm action disappears and the
  // linked execution is shown instead.
  const activePreparation =
    durablePreparation !== null
      ? durablePreparation.status === "prepared"
        ? {
            preparationId: durablePreparation.preparationId,
            previewId: durablePreparation.previewId,
            intentVersion: durablePreparation.intentVersion,
            status: "prepared" as const,
            checkpointVersion: durablePreparation.checkpointVersion,
          }
        : null
      : preparation !== null
        ? {
            preparationId: preparation.preparationId,
            previewId: preparation.previewId,
            intentVersion: preparation.intentVersion,
            status: preparation.status,
            checkpointVersion: preparation.checkpointVersion,
          }
        : null;
  const confirmationPreviewQuery = useQuery(
    organizePreviewQueryOptions(
      token,
      activePreparation?.previewId ??
        submittedConfirmation?.previewId ??
        admittedConfirmation?.previewId ??
        "",
      activePreparation !== null,
    ),
  );
  const confirmationPreview =
    confirmationPreviewQuery.data?.ok === true
      ? confirmationPreviewQuery.data.model
      : null;
  const selectionIncludesEvidenceFile = (
    submission: RetainedTaskItemRecoveryConfirmation,
  ) =>
    confirmationPreview?.previewId === submission.previewId &&
    confirmationPreview.items.some(
      (item) =>
        submission.itemIds.includes(item.itemId) &&
        (item.problemTaskItemId === itemId ||
          (evidenceFile !== undefined &&
            item.sourceStorageId === evidenceFile.sourceStorageId &&
            item.sourcePath === evidenceFile.sourcePath)),
    );
  const confirmedPreparation =
    durablePreparation?.status === "confirmed" &&
    durablePreparation.executionId !== null
      ? durablePreparation
      : null;
  // Task Center RO-4 publishes a purely technical failure read-only.  Every
  // mutating affordance of this panel (a four-type decision form, the shared
  // save/analyse action, the batch/checkpoint next-step guidance and the
  // follow-up summary) is therefore offered only where a
  // durable fact asks for it: a live four-type problem, or an already admitted
  // recovery step of this exact item.  The factual stage, effect certainty,
  // retry safety, reason, results, logs and export stay readable either way.
  const owesRecoveryAction =
    (!hostedDiagnostics || recoveryExpected) &&
    (model?.recoveryKind === "business_problem" ||
      model?.recoveryKind === "recovery_lineage");
  const canPreparePreview =
    owesRecoveryAction &&
    activePreparation === null &&
    model?.manualRecoveryAvailable === true &&
    model.manualRecoveryAnalysisReady &&
    confirmedPreparation === null;
  // The saved-decision fallback keeps the same save/analyse action for a
  // decision whose analysis was not admitted (a full shared queue), a failed
  // analysis, or a summary the backend requires re-analyzing.  When this exact
  // item already offers its durable plan summary (prepared or confirmed), the
  // ready same-page prepare entry or the durable same-Task analysis state wins
  // over an older cache.
  const offersExplicitSummaryStep =
    (activePreparation !== null && activePreparation.status === "prepared") ||
    confirmedPreparation !== null ||
    canPreparePreview;
  // A prepared reference can arrive ahead of the exact preview. Keep the
  // saved-decision view through that read instead of inserting a summary
  // loading screen between analysis and a reviewable plan.
  const readingSummary =
    hostedDiagnostics &&
    activePreparation?.status === "prepared" &&
    confirmationPreviewQuery.isPending;
  const readingAnalyzedSummary = readingSummary && decisionReceipt !== null;
  const admissionOutcomeMessage = (
    model: OrganizeAdmissionOutcomeModel,
  ): string => {
    if (model.executionId === null || model.taskId === null) {
      return "已读取持久状态：本次确认已经受理。 ";
    }
    return (
      "已读取持久状态：本次确认已经受理。 " +
      `原执行 ${model.executionId} 已归属 Task ${model.taskId}` +
      `（${model.status ?? "未知"}，选中 ${model.selectedItemIds.length} 项，` +
      `已完成 ${model.completedItemCount} 项、失败 ${model.failedItemCount} 项）。 ` +
      "没有重发请求；当前文件按自己的持久状态继续处理。 "
    );
  };

  // After a reload or re-auth the in-memory session store is empty, but the
  // exact submitted confirmation stays retained under the same principal,
  // run, Task and item. Restoring it brings back the read-only
  // reconciliation entry instead of a fresh confirmation that could double a
  // possibly admitted execution. One restored unknown per exact item; a
  // live in-flight request or another unresolved outcome is never overwritten.
  const restoredConfirmationRef = useRef<string | null>(null);
  useEffect(() => {
    if (principalIdentity.resolved !== true) return;
    const restoreKey = [
      principalIdentity.principalId,
      runId,
      taskId,
      itemId,
    ].join("|");
    if (restoredConfirmationRef.current === restoreKey) return;
    restoredConfirmationRef.current = restoreKey;
    if (
      busy ||
      pendingAction !== null ||
      submittedConfirmation !== null ||
      repeatLocked
    ) {
      return;
    }
    const retained = readTaskItemRecoveryConfirmation(
      principalIdentity.principalId,
      { runId, taskId, itemId },
    );
    if (retained === null) return;
    updateRecoverySession({
      repeatLocked: true,
      submittedConfirmation: retained,
      message:
        "此前的确认响应未送达；已恢复本次提交的原请求身份，正在自动只读核对原受理结果，不会重发确认。",
    });
  }, [
    principalIdentity,
    runId,
    taskId,
    itemId,
    busy,
    pendingAction,
    submittedConfirmation,
    repeatLocked,
    updateRecoverySession,
  ]);

  const confirmationWork: OrganizeConfirmationWork = {
    kind: "recovery",
    runId,
    taskId,
    itemId,
  };
  const confirmationSubmission: OrganizeConfirmationSubmission | null =
    submittedConfirmation === null
      ? null
      : {
          previewId: submittedConfirmation.previewId,
          itemIds: [...submittedConfirmation.itemIds],
          expectedIntentVersion: submittedConfirmation.expectedIntentVersion,
          allowOverwrite: submittedConfirmation.allowOverwrite,
          allowSourceCleanup: submittedConfirmation.allowSourceCleanup,
        };
  const confirmationWatchEntries: readonly OrganizeAdmissionWatchEntry[] =
    submittedConfirmation === null || confirmationSubmission === null
      ? []
      : [
          {
            key: organizeConfirmationKey(
              confirmationWork,
              confirmationSubmission,
            ),
            submission: confirmationSubmission,
            workId: taskId,
          },
        ];
  const handleConfirmationOutcome = (
    _entry: OrganizeAdmissionWatchEntry,
    outcome: OrganizeAdmissionOutcomeRead,
  ) => {
    if (principalIdentity.resolved !== true) return;
    const confirmed = submittedConfirmation;
    if (confirmed === null || !outcome.ok) return;
    const principal = principalIdentity.principalId;
    const model = outcome.model;
    if (model.outcome === "known") {
      clearTaskItemRecoveryConfirmation(
        principal,
        { runId, taskId, itemId },
        confirmed,
      );
      updateRecoverySession({
        repeatLocked: false,
        submittedConfirmation: null,
        admittedConfirmation: confirmed,
        message: hostedDiagnostics ? null : admissionOutcomeMessage(model),
      });
      refreshLinkedReads();
      return;
    }
    if (model.outcome === "not_admitted") {
      // This read may precede the original POST's durable commit. Keep the
      // exact request and the existing backoff: only a matching admission
      // settles it automatically, while a current summary may offer one
      // explicit confirmation of the same batch after repeated no-record reads.
      updateRecoverySession({
        repeatLocked: true,
        message:
          "本次确认暂未确认；原摘要、版本和选择仍保留，系统会继续只读核对，不会自动重发。 ",
      });
      return;
    }
    if (model.outcome === "not_equivalent") {
      updateRecoverySession({
        repeatLocked: true,
        message:
          "同一预览下存在其他受理记录，但没有证明本次提交；保持提交锁定，请核对原 Task 与当前摘要。 ",
      });
    }
  };
  const confirmationWatch = useOrganizeAdmissionWatchGroup({
    enabled:
      submittedConfirmation !== null &&
      principalIdentity.resolved === true &&
      !(busy && pendingAction === "confirm"),
    token,
    principalId:
      principalIdentity.resolved === true
        ? principalIdentity.principalId
        : null,
    entries: confirmationWatchEntries,
    onOutcome: handleConfirmationOutcome,
  });
  const confirmationWatchState =
    submittedConfirmation === null
      ? null
      : (confirmationWatch.states.get(
          organizeConfirmationKey(
            confirmationWork,
            confirmationSubmission as OrganizeConfirmationSubmission,
          ),
        ) ?? null);
  const retainedSummaryMatches =
    submittedConfirmation !== null &&
    activePreparation !== null &&
    activePreparation.status === "prepared" &&
    activePreparation.preparationId === submittedConfirmation.preparationId &&
    activePreparation.previewId === submittedConfirmation.previewId &&
    activePreparation.intentVersion ===
      submittedConfirmation.expectedIntentVersion &&
    confirmationPreview?.current === true &&
    confirmationPreview.previewId === submittedConfirmation.previewId &&
    confirmationPreview.intentVersion ===
      submittedConfirmation.expectedIntentVersion &&
    confirmationPreview.executeAction.available &&
    submittedConfirmation.itemIds.every((id) =>
      confirmationPreview.executionCandidateItemIds.includes(id),
    );
  const canResubmitRetained =
    submittedConfirmation !== null &&
    confirmationWatchState?.phase === "not_admitted" &&
    confirmationWatchState.attempt >= 2 &&
    retainedSummaryMatches &&
    !busy;
  // The compact decision form owns no final confirmation of its own, so only
  // the Task Center body may offer the retained same-batch action.
  const canOfferRetainedResubmission = !decisionMode && canResubmitRetained;
  // A pending confirmation is owned by the automatic read-only watch. Its one
  // line reports the current evidence and next step; no separate manual
  // reconciliation entry competes with it.
  const confirmationStatusText = (() => {
    if (submittedConfirmation === null) return null;
    if (principalIdentity.resolved !== true) {
      return "正在重新验证账号身份；验证后继续只读核对原确认，不会重发。";
    }
    if (busy && pendingAction === "confirm") {
      return "正在提交本次确认；若响应不确定，系统会继续按原请求只读核对受理结果。";
    }
    const phase = confirmationWatchState?.phase ?? null;
    if (phase === null || phase === "checking") {
      return "正在自动只读核对本次确认是否受理；原摘要、版本和选择保持不变，不会重发。";
    }
    if (phase === "known") {
      return "本次确认已经受理；正在按原 Task 读取文件结果。";
    }
    if (phase === "not_equivalent") {
      return "本次确认的受理证据不一致；保持提交锁定，请核对原 Task 与当前摘要。";
    }
    if (phase === "failed") {
      return confirmationWatchState?.exhausted
        ? "本次确认暂未确认；本次读取失败，恢复连接或重新打开原工作后会继续只读核对。"
        : "本次确认暂未确认；本次读取失败，系统会继续只读核对。";
    }
    if (canOfferRetainedResubmission) {
      return "本次确认暂未确认；原摘要、版本和选择仍有效，系统会继续只读核对，也可明确确认同一批。";
    }
    return confirmationWatchState?.exhausted
      ? "本次确认暂未确认；原摘要、版本和选择仍保留，恢复连接、重新认证或重新打开原工作后会继续只读核对。"
      : "本次确认暂未确认；原摘要、版本和选择仍保留，系统会继续只读核对，不会自动重发。";
  })();

  const prepareSummary = async () => {
    if (checkpoint === null || busy || repeatLocked) return;
    beginAction("prepare");
    try {
      const result = await prepareTaskItemRecoverySummary(
        token,
        taskId,
        itemId,
        checkpoint.checkpointVersion,
      );
      if (result.ok) {
        setPreparation({
          preparationId: result.model.preparationId,
          previewId: result.model.previewId,
          intentVersion: result.model.intentVersion,
          status: result.model.status,
          checkpointVersion: result.model.checkpointVersion,
        });
        setConfirmSelection(null);
        setAllowOverwriteConfirm(false);
        setAllowCleanupConfirm(false);
        updateRecoverySession({
          message: hostedDiagnostics
            ? null
            : "已在当前界面生成新的零变更计划摘要。检查下方来源、目标、附件与影响后，选择就绪子集并明确确认继续。",
          repeatLocked: false,
        });
        refreshLinkedReads();
      } else {
        await reportUnknown(result.code, result.status);
        refreshLinkedReads();
      }
    } finally {
      finishAction();
    }
  };

  const confirmSubmission = async (
    submission: RetainedTaskItemRecoveryConfirmation,
  ) => {
    if (busy) return;
    // Save the exact identity before every Execute. Reconfirming the retained
    // batch reuses that same entry; a different batch cannot replace it.
    if (principalIdentity.resolved !== true) {
      updateRecoverySession({
        repeatLocked: false,
        message:
          "当前账号身份尚未读取完成，本次确认没有提交；也没有修改任何文件。身份读取完成后再确认，响应丢失时才能核对原请求。",
      });
      return;
    }
    const retention = beginTaskItemRecoveryConfirmationRetention(
      principalIdentity.principalId,
      { runId, taskId, itemId },
      submission,
    );
    if (!retention.ok) {
      if (retention.reason === "already-pending") {
        const retained = readTaskItemRecoveryConfirmation(
          principalIdentity.principalId,
          { runId, taskId, itemId },
        );
        if (retained !== null) {
          updateRecoverySession({
            repeatLocked: true,
            submittedConfirmation: retained,
            message:
              "此条目已有一份尚未核对的原确认请求；已恢复其原请求身份，系统会继续只读核对，不会重发确认。",
          });
          return;
        }
      }
      updateRecoverySession({
        repeatLocked: false,
        message:
          "本次确认无法保存可核对的请求身份，已取消提交；没有发出整理请求，也没有修改任何文件。请重新读取条目后再试。",
      });
      return;
    }
    beginAction("confirm");
    updateRecoverySession({
      submittedConfirmation: submission,
      admittedConfirmation: null,
    });
    try {
      const result = await executeOrganizePreview(token, submission);
      if (result.ok) {
        clearTaskItemRecoveryConfirmation(
          principalIdentity.principalId,
          { runId, taskId, itemId },
          submission,
        );
        updateRecoverySession({
          message: hostedDiagnostics
            ? null
            : `已受理 ${result.model.selectedItemIds.length} 项；常驻 Worker 将执行已确认的精确子集。`,
          repeatLocked: false,
          submittedConfirmation: null,
          admittedConfirmation: submission,
        });
        setPreparation(null);
        setConfirmSelection(null);
        refreshLinkedReads();
        // Admission is not file success. Stay in this exact Task detail and
        // read the queue, per-item results and effects from durable state.
      } else {
        if (isAmbiguousConfirmation(result.status, result.code)) {
          // A delayed original request may have won the atomic admission.
          // Duplicate/stale answers therefore return to the same exact read,
          // rather than clearing the only identity that can prove the winner.
          updateRecoverySession({
            repeatLocked: true,
            message: `服务端返回 ${result.code}；原请求是否已受理仍需核对，系统会继续读取同一批的持久受理记录，不会自动重发。`,
          });
          confirmationWatch.retry();
        } else {
          await reportUnknown(result.code, result.status);
          if (!isUnknownRecoveryOutcome(result.status, result.code)) {
            clearTaskItemRecoveryConfirmation(
              principalIdentity.principalId,
              { runId, taskId, itemId },
              submission,
            );
            updateRecoverySession({ submittedConfirmation: null });
          }
        }
        refreshLinkedReads();
      }
    } finally {
      finishAction();
    }
  };

  const confirmPreparation = async () => {
    if (
      activePreparation === null ||
      activePreparation.status !== "prepared" ||
      confirmSelection === null ||
      confirmSelection.length === 0 ||
      busy ||
      repeatLocked ||
      (hostedDiagnostics &&
        admittedConfirmation?.previewId === activePreparation.previewId &&
        selectionIncludesEvidenceFile(admittedConfirmation))
    ) {
      return;
    }
    await confirmSubmission({
      preparationId: activePreparation.preparationId,
      previewId: activePreparation.previewId,
      itemIds: [...confirmSelection],
      expectedIntentVersion: activePreparation.intentVersion,
      allowOverwrite: allowOverwriteConfirm,
      allowSourceCleanup: allowCleanupConfirm,
    });
  };

  const confirmRetainedPreparation = async () => {
    if (!canResubmitRetained || submittedConfirmation === null) return;
    await confirmSubmission(submittedConfirmation);
  };

  const submittingConfirmation = busy && pendingAction === "confirm";
  const matchingConfirmation = submittingConfirmation
    ? submittedConfirmation
    : admittedConfirmation;
  // The plan and the file evidence are separate reads. Keep the exact
  // submitted plan locked while the evidence still shows the previous stage.
  // A sibling-only admission must not cover this file's own recovery.
  const handingOffSelectedFile =
    hostedDiagnostics &&
    decision === null &&
    matchingConfirmation !== null &&
    selectionIncludesEvidenceFile(matchingConfirmation) &&
    (activePreparation?.previewId ?? durablePreparation?.previewId) ===
      matchingConfirmation.previewId;
  const planPreviewId = handingOffSelectedFile
    ? recoveryExpected
      ? matchingConfirmation.previewId
      : null
    : owesRecoveryAction &&
        activePreparation?.status === "prepared" &&
        !readingSummary
      ? activePreparation.previewId
      : null;
  // The regular handoff has no separate acknowledgement screen. Keep the
  // submitted summary unchanged until this exact file's evidence replaces it.
  const holdingSummary =
    hostedDiagnostics &&
    planPreviewId !== null &&
    (submittingConfirmation || handingOffSelectedFile);
  const displayedConfirmation = holdingSummary ? matchingConfirmation : null;

  return {
    owesRecoveryAction,
    canPreparePreview,
    offersExplicitSummaryStep,
    readingSummary,
    readingAnalyzedSummary,
    activePreparation,
    confirmationStatusText,
    planPreviewId,
    submittingConfirmation,
    holdingSummary,
    canResubmitRetained,
    confirmRetainedPreparation,
    prepareSummary,
    confirmPreparation,
    selected: displayedConfirmation?.itemIds ?? confirmSelection,
    onSelected: setConfirmSelection,
    allowOverwrite:
      displayedConfirmation?.allowOverwrite ?? allowOverwriteConfirm,
    onAllowOverwrite: setAllowOverwriteConfirm,
    allowCleanup:
      displayedConfirmation?.allowSourceCleanup ?? allowCleanupConfirm,
    onAllowCleanup: setAllowCleanupConfirm,
  };
}
