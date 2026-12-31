import { useLayoutEffect, useRef } from "react";
import { continueTaskItemAnalysis } from "../../../shared/api/task-item-recovery-api";
import type { TaskItemDecisionKind } from "../../../entities/operations/task-item-recovery";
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
          message: null,
          repeatLocked: false,
        });
        refreshLinkedReads();
        onAnalysisRequested?.();
        return true;
      }
      const unknown = isUnknownRecoveryOutcome(result.status, result.code);
      if (!unknown) await query.refetch({ cancelRefetch: false });
      updateRecoverySession({
        analysis: {
          phase: unknown
            ? "unknown"
            : result.code === "queue_full" || result.code === "capacity_full"
              ? "refused"
              : "failed",
          checkpointVersion: expectedCheckpointVersion,
          code: result.code,
          detail: unknown
            ? "未能确认本次分析结果。请重新读取条目。"
            : recoveryOutcomeMessage(result.code, result.status),
        },
      });
      refreshLinkedReads(unknown);
      onAnalysisFailed?.(unknown);
      return false;
    } finally {
      if (manageBusy) finishAction();
    }
  };

  const currentAnalysisObservation =
    analysisObservation?.checkpointVersion === checkpoint?.checkpointVersion
      ? analysisObservation
      : null;
  const nativeState = model?.nativeAnalysis?.itemState ?? null;
  const discovery =
    linkedDiscoveryQuery.data?.ok === true
      ? linkedDiscoveryQuery.data.model
      : null;
  const discoveryAnalysisActive = discovery?.status === "analyzing";
  const analysisWaitingForBatch = nativeState === "waiting_for_batch";
  const analysisDurableActive =
    nativeState === "waiting_for_batch" ||
    nativeState === "analyzing" ||
    discoveryAnalysisActive;
  const savedDecisionAnalysisVisible =
    decision === null &&
    (owesRecoveryAction || analysisDurableActive) &&
    (!offersExplicitSummaryStep || readingAnalyzedSummary);
  const analysisUnknown =
    savedDecisionAnalysisVisible &&
    !readingAnalyzedSummary &&
    currentAnalysisObservation?.phase !== "requesting" &&
    (analysisObservation?.phase === "unknown" || repeatLocked);
  const analysisWaiting =
    savedDecisionAnalysisVisible &&
    !analysisUnknown &&
    (currentAnalysisObservation?.phase === "requesting" ||
      currentAnalysisObservation?.phase === "accepted" ||
      analysisDurableActive ||
      readingAnalyzedSummary);
  const analysisActionVisible =
    savedDecisionAnalysisVisible &&
    !analysisWaiting &&
    !analysisUnknown &&
    permitted.has("retry") &&
    (nativeState === "retry_available" ||
      discovery?.actions.prepare.available === true) &&
    (currentAnalysisObservation?.phase !== "failed" ||
      currentAnalysisObservation.code === "continuation_not_admitted");
  const analysisReadPending =
    savedDecisionAnalysisVisible &&
    !analysisWaiting &&
    !analysisUnknown &&
    !analysisActionVisible &&
    (query.isFetching || linkedDiscoveryQuery.isFetching);

  const reconcile = async () => {
    const result = await query.refetch({ cancelRefetch: false });
    if (result.data?.ok !== true) {
      return;
    }
    if (analysisObservation?.phase === "unknown") {
      const refreshed = result.data.model;
      const version = refreshed.checkpoint.checkpointVersion;
      const sameDecision = version === analysisObservation.checkpointVersion;
      const state = refreshed.nativeAnalysis?.itemState;
      const preparation = refreshed.manualRecoveryPreparation;
      const hasNewSummary =
        !sameDecision &&
        refreshed.checkpoint.status === "waiting_confirm" &&
        (refreshed.manualRecoveryAnalysisReady ||
          (preparation?.status === "prepared" &&
            preparation.checkpointVersion === version));
      let filesAnalysisActive = false;
      if (state == null && !hasNewSummary && sameDecision) {
        const runRead = await runOverviewQuery.refetch();
        const discoveryId =
          runRead.data?.ok === true
            ? runRead.data.model.filesPreparation?.discoveryId
            : null;
        if (discoveryId) {
          const discoveryRead = await queryClient.fetchQuery(
            organizeDiscoveryQueryOptions(token, discoveryId),
          );
          filesAnalysisActive =
            discoveryRead.ok && discoveryRead.model.status === "analyzing";
        }
      }
      if (
        hasNewSummary ||
        (sameDecision && state === "waiting_for_batch") ||
        (!sameDecision && state === "analyzing") ||
        filesAnalysisActive
      ) {
        // Current item evidence can prove the work is covered without
        // claiming the lost POST was the request that started it.
        updateRecoverySession({ analysis: null, message: null });
        refreshLinkedReads(false);
        return;
      }
      // A read can precede a delayed POST. Human waiting is not by itself
      // proof that an unacknowledged request won't still be admitted.
      updateRecoverySession({
        analysis: {
          ...analysisObservation,
          detail: "分析结果仍待核对。原决定已保留。",
        },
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
          : "已重新读取条目。",
    });
  };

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
    if (checkpoint === null || busy || !analysisActionVisible) return;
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
    analysisWaitingForBatch,
    analysisReadPending,
    currentAnalysisObservation,
    analysisDetail: analysisUnknown
      ? analysisObservation?.detail
      : currentAnalysisObservation?.detail,
  };
}
