import { useLayoutEffect, useRef } from "react";
import { continueTaskItemAnalysis } from "../../../shared/api/task-item-recovery-api";
import type {
  TaskItemDecisionKind,
  TaskItemRecoveryModel,
} from "../../../entities/operations/task-item-recovery";
import { organizeDiscoveryQueryOptions } from "../organize/discovery-query";
import type {
  TaskItemRecoveryDecisionStatus,
  TaskItemRecoveryPanelProps,
} from "./task-item-recovery-panel-types";
import {
  isUnknownRecoveryOutcome,
  recoveryOutcomeMessage,
  type useTaskItemRecovery,
} from "./use-task-item-recovery";
import type { useTaskItemRecoveryConfirmation } from "./use-task-item-recovery-confirmation";

const ACTIVE_DISCOVERY_ANALYSIS = new Set([
  "queued",
  "running",
  "waiting_stability",
  "analyzing",
]);

export function useTaskItemRecoveryAnalysis(
  recovery: ReturnType<typeof useTaskItemRecovery>,
  {
    owesRecoveryAction,
    offersExplicitSummaryStep,
    readingAnalyzedSummary,
  }: Pick<
    ReturnType<typeof useTaskItemRecoveryConfirmation>,
    | "owesRecoveryAction"
    | "offersExplicitSummaryStep"
    | "readingAnalyzedSummary"
  >,
  {
    hostedDiagnostics,
    onAnalysisStarted,
    onAnalysisRequested,
    onAnalysisFailed,
    onDecisionStatusChange,
  }: Pick<
    TaskItemRecoveryPanelProps,
    | "onAnalysisStarted"
    | "onAnalysisRequested"
    | "onAnalysisFailed"
    | "onDecisionStatusChange"
  > & {
    readonly hostedDiagnostics: boolean;
  },
) {
  const {
    token,
    taskId,
    itemId,
    model,
    checkpoint,
    decision,
    permitted,
    query,
    queryClient,
    runOverviewQuery,
    linkedDiscoveryId,
    linkedDiscoveryQuery,
    updateRecoverySession,
    refreshLinkedReads,
    beginAction,
    finishAction,
    state: {
      busy,
      repeatLocked,
      decisionReceipt,
      analysis: analysisObservation,
    },
  } = recovery;
  const continueAt = async (
    expectedCheckpointVersion: string,
    manageBusy = true,
    savedChoice?: string,
    savedKind?: TaskItemDecisionKind,
  ) => {
    if (manageBusy) {
      if (busy || repeatLocked) return false;
      beginAction("continue");
    } else {
      // The save-decision request owns this session's busy flag; its explicit
      // follow-up is part of the same operator action, not a second command.
      updateRecoverySession({ pendingAction: "continue" });
    }
    const receipt =
      decisionReceipt?.checkpointVersion === expectedCheckpointVersion
        ? decisionReceipt
        : null;
    onAnalysisStarted?.(
      savedChoice ?? receipt?.label,
      savedKind ?? receipt?.kind,
    );
    updateRecoverySession({
      analysis: {
        phase: "requesting",
        checkpointVersion: expectedCheckpointVersion,
        code: null,
      },
    });
    try {
      const result = await continueTaskItemAnalysis(
        token,
        taskId,
        itemId,
        expectedCheckpointVersion,
      );
      if (result.ok) {
        updateRecoverySession({
          analysis: {
            phase: "accepted",
            checkpointVersion: expectedCheckpointVersion,
            code: null,
          },
          message: hostedDiagnostics
            ? null
            : result.model.nativeAnalysis
              ? "选择已保存；原 Task 已重新排入零变更分析，Storage 尚未修改。等待 Worker 生成新的精确方案后，再在此显式确认就绪子集。 "
              : "选择已保存，单项分析已进入队列；Storage 尚未修改。等待 Worker 生成新的精确方案后再继续。 ",
          repeatLocked: false,
        });
        refreshLinkedReads();
        onAnalysisRequested?.();
        return true;
      }
      const unknown = isUnknownRecoveryOutcome(result.status, result.code);
      updateRecoverySession({
        analysis: {
          phase: unknown
            ? "unknown"
            : result.code === "queue_full" || result.code === "capacity_full"
              ? "refused"
              : "failed",
          checkpointVersion: expectedCheckpointVersion,
          code: result.code,
        },
        repeatLocked: unknown,
        message: recoveryOutcomeMessage(result.code, result.status),
      });
      refreshLinkedReads();
      onAnalysisFailed?.(unknown);
      return false;
    } finally {
      if (manageBusy) finishAction();
    }
  };

  const readDurableAnalysisState = async (
    recoveryModel: TaskItemRecoveryModel | null,
  ): Promise<{
    readonly known: boolean;
    readonly active: boolean;
  }> => {
    const runRead = await runOverviewQuery.refetch();
    const discoveryId =
      runRead.data?.ok === true
        ? (runRead.data.model.filesPreparation?.discoveryId ?? null)
        : null;
    if (discoveryId !== null) {
      // A Files-admitted Task's own discovery is the exact analysis stage.
      const discoveryRead = await queryClient.fetchQuery(
        organizeDiscoveryQueryOptions(token, discoveryId),
      );
      if (!discoveryRead.ok) {
        return { known: false, active: false };
      }
      const discoveryStatus = discoveryRead.model.status;
      return {
        known: true,
        active: ACTIVE_DISCOVERY_ANALYSIS.has(discoveryStatus),
      };
    }
    // A discovery-free kernel Task reads the exact scheduling row: only a
    // queued/claimed analysis stage is admission.  Human waiting, a full-queue
    // refusal or a settled Task is a known non-admission.
    const projection = recoveryModel?.nativeAnalysis ?? null;
    if (projection === null || !projection.readable) {
      return { known: false, active: false };
    }
    return {
      known: true,
      active:
        (projection.queueState === "queued" ||
          projection.queueState === "claimed") &&
        projection.machineStage === "analysis",
    };
  };

  const reconcile = async () => {
    const result = await query.refetch();
    if (result.data?.ok !== true) {
      updateRecoverySession({
        message: "这次读取失败。原决定保留，分析是否受理仍待核对。",
      });
      return;
    }
    const refreshedCheckpointVersion =
      result.data.model.checkpoint?.checkpointVersion ?? null;
    if (
      analysisObservation?.phase === "unknown" &&
      refreshedCheckpointVersion !== analysisObservation.checkpointVersion
    ) {
      // The exact item moved while its analysis admission was unresolved. A
      // published summary proves the request reached its plan; otherwise this
      // read cannot attribute the change to the original submission.
      const refreshedModel = result.data.model;
      const durablePreparation = refreshedModel.manualRecoveryPreparation;
      if (
        durablePreparation?.status === "prepared" ||
        durablePreparation?.status === "confirmed" ||
        refreshedModel.manualRecoveryAnalysisReady
      ) {
        updateRecoverySession({
          repeatLocked: false,
          analysis: {
            phase: "accepted",
            checkpointVersion: analysisObservation.checkpointVersion,
            code: analysisObservation.code,
          },
          message: hostedDiagnostics
            ? null
            : "已读取到本次分析产生的当前计划摘要；本次请求已受理，请检查摘要后再确认。 ",
        });
        return;
      }
      const durableState = await readDurableAnalysisState(result.data.model);
      if (durableState.active) {
        updateRecoverySession({
          repeatLocked: false,
          analysis: {
            phase: "accepted",
            checkpointVersion: analysisObservation.checkpointVersion,
            code: analysisObservation.code,
          },
          message: hostedDiagnostics
            ? null
            : "已读取同一 Task 的持久状态：本次零变更分析已经受理；没有重发请求，文件未被修改。 ",
        });
        return;
      }
      updateRecoverySession({
        repeatLocked: true,
        message:
          "条目已变化且尚未读回本次分析对应的摘要或运行状态；保持请求锁定，请刷新页面后按当前持久状态处理。 ",
      });
      return;
    }
    if (
      analysisObservation?.phase === "unknown" &&
      refreshedCheckpointVersion === analysisObservation.checkpointVersion
    ) {
      // An unresolved analysis POST is reconciled against the same Task's
      // durable flow: a queued/running Task proves admission, while a still
      // human-waiting (or ended) Task proves this request did not take the
      // analysis.  A failed read never unlocks the original submission.
      const durableState = await readDurableAnalysisState(result.data.model);
      if (!durableState.known) {
        updateRecoverySession({
          repeatLocked: true,
          message:
            "尚未读回同一 Task 可证明已受理或未受理的分析状态；保持请求锁定，请刷新页面后按当前持久状态处理。 ",
        });
        return;
      }
      if (durableState.active) {
        updateRecoverySession({
          repeatLocked: false,
          analysis: {
            phase: "accepted",
            checkpointVersion: analysisObservation.checkpointVersion,
            code: analysisObservation.code,
          },
          message: hostedDiagnostics
            ? null
            : "已读取同一 Task 的持久状态：本次零变更分析已经受理并仍在等待新方案；没有重发请求，文件未被修改。 ",
        });
        return;
      }
      updateRecoverySession({
        repeatLocked: false,
        analysis: {
          phase: "refused",
          checkpointVersion: analysisObservation.checkpointVersion,
          code: analysisObservation.code,
        },
        message: "未受理这次分析。原决定仍保留，同一操作只补做分析。",
      });
      return;
    }
    const durable = result.data.model.manualRecoveryPreparation ?? null;
    updateRecoverySession({
      repeatLocked: false,
      message: hostedDiagnostics
        ? null
        : durable?.status === "confirmed"
          ? "已读取持久状态：本次确认已经受理。"
          : "已重新读取此 TaskItem 的持久状态。请按当前展示的动作继续。 ",
    });
  };

  // The same explicit save/analyse action owns a saved decision that still
  // needs its zero-mutation analysis.  A Files Task reads its linked discovery;
  // a discovery-free kernel Task reads the recovery detail's exact scheduling
  // projection.  The overall Task flow is deliberately not admission proof:
  // an ordinary human wait also reads ``running``.
  const linkedDiscoveryStatus =
    linkedDiscoveryQuery.data?.ok === true
      ? linkedDiscoveryQuery.data.model.status
      : null;
  const nativeAnalysis = model?.nativeAnalysis ?? null;
  const nativeAnalysisActive =
    nativeAnalysis?.readable === true &&
    (nativeAnalysis.queueState === "queued" ||
      nativeAnalysis.queueState === "claimed") &&
    nativeAnalysis.machineStage === "analysis";
  const analysisDurableActive =
    linkedDiscoveryId !== null
      ? linkedDiscoveryStatus !== null &&
        ACTIVE_DISCOVERY_ANALYSIS.has(linkedDiscoveryStatus)
      : nativeAnalysisActive;
  const analysisDurableKnown =
    linkedDiscoveryId !== null
      ? linkedDiscoveryStatus !== null
      : nativeAnalysis?.readable === true;
  const currentAnalysisObservation =
    analysisObservation !== null &&
    analysisObservation.checkpointVersion === checkpoint?.checkpointVersion
      ? analysisObservation
      : null;
  const analysisAcceptedBySession =
    currentAnalysisObservation?.phase === "requesting" ||
    currentAnalysisObservation?.phase === "accepted";
  const analysisRefusedBySession =
    currentAnalysisObservation?.phase === "refused" ||
    currentAnalysisObservation?.phase === "failed";
  const analysisUnknownBySession =
    currentAnalysisObservation?.phase === "unknown";
  const savedDecisionAwaitingAnalysis = decision === null && owesRecoveryAction;
  const savedDecisionAnalysisVisible =
    savedDecisionAwaitingAnalysis &&
    (!offersExplicitSummaryStep || readingAnalyzedSummary);
  const analysisUnknown =
    savedDecisionAnalysisVisible &&
    (analysisUnknownBySession || (repeatLocked && decision === null));
  const analysisWaiting =
    savedDecisionAnalysisVisible &&
    !analysisUnknown &&
    (analysisAcceptedBySession ||
      analysisDurableActive ||
      readingAnalyzedSummary);
  const analysisActionVisible =
    savedDecisionAnalysisVisible &&
    !analysisWaiting &&
    !analysisUnknown &&
    !repeatLocked &&
    permitted.has("retry") &&
    (analysisRefusedBySession || analysisDurableKnown);
  const analysisReadPending =
    savedDecisionAnalysisVisible &&
    !analysisWaiting &&
    !analysisUnknown &&
    !repeatLocked &&
    !analysisDurableKnown &&
    linkedDiscoveryId !== null &&
    (linkedDiscoveryQuery.isLoading || linkedDiscoveryQuery.isFetching);
  const decisionStatus: TaskItemRecoveryDecisionStatus | null =
    owesRecoveryAction && decision !== null
      ? "decision_required"
      : savedDecisionAnalysisVisible
        ? analysisWaiting
          ? "analysis_waiting"
          : analysisUnknown
            ? "analysis_unknown"
            : analysisActionVisible
              ? "analysis_refused"
              : "analysis_read_pending"
        : null;
  const lastDecisionStatusRef = useRef<TaskItemRecoveryDecisionStatus | null>(
    null,
  );
  // Keep the organizer's file header, decision footer and this analysis body
  // in the same painted frame when a saved decision replaces its editor.
  useLayoutEffect(() => {
    if (
      decisionStatus === null ||
      lastDecisionStatusRef.current === decisionStatus
    ) {
      return;
    }
    lastDecisionStatusRef.current = decisionStatus;
    onDecisionStatusChange?.(decisionStatus);
  }, [decisionStatus, onDecisionStatusChange]);
  const requestAnalysisOnly = () => {
    if (checkpoint === null || busy || repeatLocked) return;
    void continueAt(checkpoint.checkpointVersion);
  };

  return {
    continueAt,
    reconcile,
    requestAnalysisOnly,
    savedDecisionAnalysisVisible,
    analysisWaiting,
    analysisUnknown,
    analysisActionVisible,
    analysisDurableActive,
    analysisReadPending,
    currentAnalysisObservation,
  };
}
