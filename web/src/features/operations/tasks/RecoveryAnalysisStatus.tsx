import { createPortal } from "react-dom";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { OrganizeReanalysis } from "../organize/OrganizeReanalysis";
import { TaskRefreshControl as RefreshControl } from "./TaskRefreshControl";
import type { useTaskItemRecovery } from "./use-task-item-recovery";
import type { useTaskItemRecoveryAnalysis } from "./use-task-item-recovery-analysis";

export function renderRecoveryAnalysisStatus({
  recovery,
  analysis,
  readingAnalyzedSummary,
  actionBarTarget,
  hostedDiagnostics,
  filesDecision,
}: {
  readonly recovery: ReturnType<typeof useTaskItemRecovery>;
  readonly analysis: ReturnType<typeof useTaskItemRecoveryAnalysis>;
  readonly readingAnalyzedSummary: boolean;
  readonly actionBarTarget: HTMLElement | null;
  readonly hostedDiagnostics: boolean;
  readonly filesDecision: boolean;
}) {
  const {
    checkpoint,
    model,
    query,
    permitted,
    refreshReads,
    state: { decisionReceipt, message, busy },
  } = recovery;
  const {
    savedDecisionAnalysisVisible,
    analysisActionVisible,
    analysisUnknown,
    analysisWaiting,
    analysisDurableActive,
    analysisReadPending,
    currentAnalysisObservation,
    reconcile,
    requestAnalysisOnly,
  } = analysis;
  if (!savedDecisionAnalysisVisible) return null;
  const savedChoice =
    readingAnalyzedSummary ||
    decisionReceipt?.checkpointVersion === checkpoint?.checkpointVersion
      ? decisionReceipt?.label
      : null;
  const action =
    analysisActionVisible || analysisUnknown ? (
      <div className="mf-actions">
        <button
          type="button"
          className="mf-button"
          disabled={analysisUnknown ? query.isFetching : busy}
          onClick={
            analysisUnknown ? () => void reconcile() : requestAnalysisOnly
          }
        >
          {analysisUnknown
            ? query.isFetching
              ? "正在重新读取…"
              : "重新读取条目"
            : busy
              ? "正在保存并重新分析…"
              : "保存并重新分析"}
        </button>
      </div>
    ) : null;
  const actions =
    action !== null && actionBarTarget !== null
      ? createPortal(action, actionBarTarget)
      : action;
  if (analysisWaiting) {
    if (hostedDiagnostics) {
      return (
        <p className="mf-recovery-progress" role="status">
          正在重新分析
        </p>
      );
    }
    return (
      <OrganizeReanalysis
        phase={
          currentAnalysisObservation?.phase === "requesting" &&
          !analysisDurableActive
            ? filesDecision || hostedDiagnostics
              ? "starting"
              : "requesting"
            : "waiting"
        }
        savedChoice={savedChoice}
      />
    );
  }
  if (analysisUnknown) {
    return (
      <OrganizeReanalysis
        phase="unknown"
        savedChoice={savedChoice}
        detail={message}
        actions={actions}
      />
    );
  }
  if (analysisActionVisible) {
    return (
      <OrganizeReanalysis
        phase="refused"
        savedChoice={savedChoice}
        detail={
          currentAnalysisObservation?.code === "queue_full" ||
          currentAnalysisObservation?.code === "capacity_full"
            ? "共享队列已满。再次使用同一按钮只补做分析，原决定继续保留。"
            : (message ??
              (model?.manualRecoveryPreparation?.status === "stale"
                ? "当前方案已过期。重新分析后核对新目标，再确认整理。"
                : null))
        }
        actions={actions}
      />
    );
  }
  if (hostedDiagnostics) {
    if (!analysisReadPending && permitted.has("retry")) {
      return (
        <StatusBanner variant="warning" title="暂时无法读取分析状态">
          <RefreshControl onRefresh={refreshReads} />
        </StatusBanner>
      );
    }
    return null;
  }
  if (analysisReadPending) {
    return (
      <div
        className="mf-organize-decision mf-saved-analysis"
        aria-label="已保存决定的分析状态"
      >
        <h6>选择已保存</h6>
        <p role="status">
          正在读取同一 Task 的分析状态；读取完成前不会补做分析，也不会执行整理。
        </p>
      </div>
    );
  }
  return (
    <div
      className="mf-organize-decision mf-saved-analysis"
      aria-label="已保存决定的分析状态"
    >
      <h6>选择已保存</h6>
      <p role="status">
        {permitted.has("retry")
          ? "暂时无法读取同一 Task 的分析状态。请刷新核对后再决定，不会自动提交分析。"
          : "当前检查点没有可用的分析动作，请按上方当前阶段与下一步处理。"}
      </p>
    </div>
  );
}
