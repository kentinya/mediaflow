import { useLayoutEffect, useState } from "react";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { useReadReveal } from "../../../shared/ui/read-reveal";
import {
  RecoveryCheckpointFacts,
  RecoveryFileHeader,
} from "./RecoveryCheckpointFacts";
import { RecoveryDecisionForm } from "./RecoveryDecisionForm";
import { renderRecoveryAnalysisStatus } from "./RecoveryAnalysisStatus";
import { RecoveryDecisionView } from "./RecoveryDecisionView";
import {
  RecoveryPlanSummary,
  RecoveryPreparePlan,
} from "./RecoveryPlanSummary";
import {
  PENDING_ACTION_LABELS,
  RecoveryReadbackButton,
} from "./RecoveryRequestStatus";
import { TaskRefreshControl as RefreshControl } from "./TaskRefreshControl";
import type { TaskItemRecoveryPanelProps } from "./task-item-recovery-panel-types";
import { useTaskItemRecovery } from "./use-task-item-recovery";
import { useTaskItemRecoveryAnalysis } from "./use-task-item-recovery-analysis";
import { useTaskItemRecoveryConfirmation } from "./use-task-item-recovery-confirmation";
import { useTaskItemRecoveryDecision } from "./use-task-item-recovery-decision";

export type {
  TaskItemDecisionDraft,
  TaskItemDecisionSettled,
  TaskItemRecoveryDecisionStatus,
  TaskItemRecoveryPanelProps,
} from "./task-item-recovery-panel-types";

/** Native per-item decisions and analysis-only recovery in the selected run. */
export function TaskItemRecoveryPanel({
  taskId,
  itemId,
  runId,
  active,
  mode = "full",
  actionBarTargetId,
  onAnalysisStarted,
  onAnalysisRequested,
  onAnalysisFailed,
  onDecisionStarted,
  onDecisionSettled,
  decisionDraft,
  onDecisionDraftChange,
  onDecisionStatusChange,
  hostedDiagnostics = false,
  recoveryExpected = true,
  evidenceFile,
}: TaskItemRecoveryPanelProps) {
  const decisionMode = mode === "decision";
  const filesDecision = decisionMode && actionBarTargetId !== undefined;
  const [actionBarTarget, setActionBarTarget] = useState<HTMLElement | null>(
    null,
  );
  useLayoutEffect(() => {
    const target =
      actionBarTargetId === undefined
        ? null
        : document.getElementById(actionBarTargetId);
    if (target === actionBarTarget) return;
    // The Files footer is a sibling of this body; its DOM node exists only
    // after the parent commit. Resolving it in the layout boundary keeps the
    // one legal save action out of the scrolling body even on the first paint.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setActionBarTarget(target);
  }, [actionBarTargetId, actionBarTarget]);
  const recovery = useTaskItemRecovery({ taskId, itemId, runId, active });
  const {
    query,
    checkpoint,
    decision,
    permitted,
    refreshReads,
    state: {
      busy,
      pendingAction,
      message,
      repeatLocked,
      submittedConfirmation,
      decisionReceipt,
    },
  } = recovery;
  const confirmation = useTaskItemRecoveryConfirmation(recovery, {
    decisionMode,
    hostedDiagnostics,
    recoveryExpected,
    evidenceFile,
  });
  const {
    owesRecoveryAction,
    canPreparePreview,
    readingSummary,
    readingAnalyzedSummary,
    activePreparation,
    confirmationStatusText,
    planPreviewId,
    submittingConfirmation,
    holdingSummary,
  } = confirmation;
  const analysis = useTaskItemRecoveryAnalysis(recovery, confirmation, {
    hostedDiagnostics,
    onAnalysisStarted,
    onAnalysisRequested,
    onAnalysisFailed,
    onDecisionStatusChange,
  });
  const { reconcile, savedDecisionAnalysisVisible, analysisUnknown } = analysis;
  const { formProps, conflictStrategy } = useTaskItemRecoveryDecision(
    recovery,
    analysis,
    {
      decisionDraft,
      onDecisionDraftChange,
      onDecisionStarted,
      onDecisionSettled,
      hostedDiagnostics,
      decisionMode,
      filesDecision,
      actionBarTarget,
    },
  );
  const showReadStatus = useReadReveal(
    hostedDiagnostics && (query.data === undefined || readingSummary),
  );
  const hasSessionFeedback =
    busy ||
    pendingAction !== null ||
    message !== null ||
    repeatLocked ||
    submittedConfirmation !== null;
  // Technical history has nothing to reveal while its auxiliary read is
  // pending. Keep the panel mounted so a recovery acknowledged just before
  // the terminal checkpoint still reconciles and shows its own feedback.
  if (
    hostedDiagnostics &&
    !recoveryExpected &&
    !hasSessionFeedback &&
    query.data?.ok !== true
  ) {
    return null;
  }
  if (query.data === undefined) {
    if (hostedDiagnostics) {
      return showReadStatus ? (
        <p className="mf-recovery-progress" role="status">
          正在读取条目…
        </p>
      ) : null;
    }
    return (
      <section className="mf-count-section" aria-label="条目审核与恢复">
        {recoveryExpected && evidenceFile ? (
          <RecoveryFileHeader
            file={evidenceFile}
            kind={evidenceFile.blockerKind}
          />
        ) : (
          <h5>审核与恢复</h5>
        )}
        <StatusBanner variant="info" title="正在读取条目恢复状态">
          <p>
            这里只读取已保存的决策与检查点，不会触发 Metadata Provider 搜索。
          </p>
        </StatusBanner>
      </section>
    );
  }
  if (!query.data.ok) {
    return (
      <section className="mf-count-section" aria-label="条目审核与恢复">
        {recoveryExpected && evidenceFile ? (
          <RecoveryFileHeader
            file={evidenceFile}
            kind={evidenceFile.blockerKind}
          />
        ) : (
          <h5>审核与恢复</h5>
        )}
        <StatusBanner variant="warning" title={query.data.failure.title}>
          <p>{query.data.failure.nextAction}</p>
          <RefreshControl onRefresh={refreshReads} />
        </StatusBanner>
      </section>
    );
  }

  const savedDecisionPanel = renderRecoveryAnalysisStatus({
    recovery,
    analysis,
    readingAnalyzedSummary,
    actionBarTarget,
    hostedDiagnostics,
    filesDecision,
  });

  // The two organizer hosts keep the current editor and its actions in
  // place while a request is pending. Announce the actual command without a
  // growing button label or an inserted banner that pushes the form down.
  const decisionRequestMessage =
    (decisionMode || hostedDiagnostics) && busy
      ? pendingAction === "search"
        ? "正在搜索元数据…"
        : pendingAction === "ignore"
          ? "正在保存忽略决定…"
          : hostedDiagnostics && pendingAction === "prepare"
            ? "正在生成方案…"
            : pendingAction === "decision"
              ? decision?.kind === "conflict" && conflictStrategy === "skip"
                ? "正在保存跳过决定…"
                : "正在保存决定…"
              : null
      : null;
  const decisionRequestStatus = (
    <p className="mf-sr-only" role="status">
      {decisionRequestMessage}
    </p>
  );

  const recoveryReadback =
    repeatLocked && submittedConfirmation === null && !analysisUnknown ? (
      <RecoveryReadbackButton
        fetching={query.isFetching}
        onReadback={reconcile}
      />
    ) : null;

  if (decisionMode) {
    return (
      <section
        className="mf-organize-decision-host"
        aria-label="条目审核与恢复"
      >
        <RecoveryDecisionView
          recovery={recovery}
          filesDecision={filesDecision}
          ownsDecision={owesRecoveryAction}
          analysisVisible={savedDecisionAnalysisVisible}
          decisionRequestMessage={decisionRequestMessage}
          decisionRequestStatus={decisionRequestStatus}
          confirmationStatusText={confirmationStatusText}
          formProps={formProps}
          savedDecisionPanel={savedDecisionPanel}
          recoveryReadback={recoveryReadback}
        />
      </section>
    );
  }

  // In the Task Center file-evidence host the readable body already carries
  // this file's outcome, target and basis facts, and the host owns the single
  // unified diagnostics entry. A four-type action, a durable summary, a
  // lineage link, a completed analysis continuation or unresolved session
  // feedback renders below; anything else is a no-op shell, so the host shows
  // no 审核与恢复 area at all. The recovery read still happened and the
  // session state stays intact for the next render.
  const hasLiveRecoveryAction =
    (owesRecoveryAction &&
      (decision !== null ||
        savedDecisionPanel !== null ||
        canPreparePreview)) ||
    (activePreparation !== null && (!hostedDiagnostics || recoveryExpected));
  if (
    hostedDiagnostics &&
    !hasLiveRecoveryAction &&
    !hasSessionFeedback &&
    !holdingSummary
  ) {
    return null;
  }
  return (
    <section
      className={hostedDiagnostics ? "mf-recovery-host" : "mf-count-section"}
      aria-label="条目审核与恢复"
    >
      {!hostedDiagnostics && (
        <RecoveryCheckpointFacts
          checkpoint={checkpoint}
          owesRecoveryAction={owesRecoveryAction}
          permitted={permitted}
          onRefresh={() => query.refetch({ cancelRefetch: false })}
        />
      )}
      {recoveryExpected && evidenceFile && planPreviewId === null && (
        <RecoveryFileHeader
          file={evidenceFile}
          kind={
            decision?.kind ?? decisionReceipt?.kind ?? evidenceFile.blockerKind
          }
        />
      )}
      {busy &&
        pendingAction !== null &&
        !holdingSummary &&
        !(hostedDiagnostics && submittingConfirmation && !recoveryExpected) &&
        !(pendingAction === "continue" && savedDecisionAnalysisVisible) &&
        decisionRequestMessage === null && (
          <StatusBanner variant="info" title="操作请求仍在进行">
            <p>
              “{PENDING_ACTION_LABELS[pendingAction] ?? pendingAction}
              ”请求尚未返回；该条目的恢复操作保持等待，关闭或重新打开弹卡不会重发请求。结果返回后会显示在这里。
            </p>
          </StatusBanner>
        )}
      {hostedDiagnostics && decisionRequestStatus}
      <RecoveryPlanSummary
        recovery={recovery}
        confirmation={confirmation}
        hostedDiagnostics={hostedDiagnostics}
        recoveryExpected={recoveryExpected}
        showReadStatus={showReadStatus}
      />
      {message &&
        !holdingSummary &&
        decisionRequestMessage === null &&
        submittedConfirmation === null &&
        !savedDecisionAnalysisVisible &&
        !(activePreparation !== null && message.startsWith("选择已保存")) && (
          <StatusBanner
            variant={repeatLocked ? "warning" : "info"}
            title={hostedDiagnostics ? "恢复未完成" : "恢复操作状态"}
          >
            <p>{message}</p>
          </StatusBanner>
        )}
      {recoveryReadback}
      {owesRecoveryAction && formProps !== null && (
        <RecoveryDecisionForm {...formProps} />
      )}
      {planPreviewId === null &&
        (activePreparation === null || readingAnalyzedSummary) &&
        savedDecisionPanel}
      <RecoveryPreparePlan
        recovery={recovery}
        confirmation={confirmation}
        hostedDiagnostics={hostedDiagnostics}
      />
    </section>
  );
}
