import { useMemo, useState, type Dispatch, type SetStateAction } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { OrganizePreviewModel } from "../../../entities/operations/organize";
import type { ManualPreviewItemModel } from "../../../entities/operations/preview";
import type { TaskItemDecisionKind } from "../../../entities/operations/task-item-recovery";
import type { OrganizeDiscoveryReadResult } from "../../../shared/api/files-organize-api";
import type {
  OrganizeIntentRead,
  OrganizePreviewRead,
} from "../../../shared/api/organize-api";
import { FILES_REVIEW_ACTION_ID } from "./ManualOrganizeReviewFooter";
import {
  TaskItemRecoveryPanel,
  type TaskItemDecisionDraft,
  type TaskItemDecisionSettled,
  type TaskItemRecoveryDecisionStatus,
} from "../tasks/TaskItemRecoveryPanel";
import type {
  DecisionReturn,
  SaveNotice,
} from "./use-manual-organize-correction";

interface ManualOrganizeNativeDecisionOptions {
  readonly token: string | null;
  readonly filesHost: boolean;
  readonly preview: OrganizePreviewModel | undefined;
  readonly linkedPreviewId: string | null | undefined;
  readonly preparationQuery: Pick<
    UseQueryResult<OrganizeDiscoveryReadResult>,
    "refetch"
  >;
  readonly intentQuery: Pick<UseQueryResult<OrganizeIntentRead>, "refetch">;
  readonly previewQuery: Pick<UseQueryResult<OrganizePreviewRead>, "refetch">;
  readonly markDraftEdited: () => void;
  readonly setFilesDecisionReturn: Dispatch<
    SetStateAction<DecisionReturn | null>
  >;
  readonly setNotices: Dispatch<
    SetStateAction<Readonly<Record<string, SaveNotice>>>
  >;
  readonly beginFilesDecisionReturn: (
    itemId: string,
    savedChoice?: string,
    savedKind?: TaskItemDecisionKind,
  ) => void;
  readonly beginFilesDecisionSettle: (
    itemId: string,
    taskItemId: string,
  ) => void;
  readonly recordFilesDecisionSettled: (
    itemId: string,
    taskItemId: string,
    result: TaskItemDecisionSettled,
  ) => void;
}

export function useManualOrganizeNativeDecision({
  token,
  filesHost,
  preview,
  linkedPreviewId,
  preparationQuery,
  intentQuery,
  previewQuery,
  markDraftEdited,
  setFilesDecisionReturn,
  setNotices,
  beginFilesDecisionReturn,
  beginFilesDecisionSettle,
  recordFilesDecisionSettled,
}: ManualOrganizeNativeDecisionOptions) {
  const [decisionDrafts, setDecisionDrafts] = useState<
    Readonly<Record<string, TaskItemDecisionDraft>>
  >({});
  /**
   * The panel's one primary state per exact problem TaskItem, so the dialog's
   * nearby copy follows the real decision/waiting/refusal instead of repeating
   * an outdated instruction.  It is presentation only and grants nothing.
   */
  const [decisionStatuses, setDecisionStatuses] = useState<
    Readonly<Record<string, TaskItemRecoveryDecisionStatus>>
  >({});
  /**
   * The native problems this exact summary currently exposes. A stored
   * decision draft whose TaskItem is no longer part of it belongs to a
   * superseded analysis and must never pin the close prompt by itself.
   */
  const liveProblemItemIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of preview?.items ?? []) {
      if (item.problemTaskItemId !== null) ids.add(item.problemTaskItemId);
    }
    return ids;
  }, [preview]);
  const liveProblemKey = JSON.stringify([...liveProblemItemIds].sort());
  const [problemItemsKey, setProblemItemsKey] = useState<string | null>(null);
  if (preview !== undefined && problemItemsKey !== liveProblemKey) {
    setProblemItemsKey(liveProblemKey);
    setDecisionDrafts((previous) => {
      const keys = Object.keys(previous);
      if (keys.every((key) => liveProblemItemIds.has(key))) return previous;
      const next: Record<string, TaskItemDecisionDraft> = {};
      for (const key of keys) {
        const draft = previous[key];
        if (draft !== undefined && liveProblemItemIds.has(key)) {
          next[key] = draft;
        }
      }
      return next;
    });
  }

  const renderRecovery = (
    item: ManualPreviewItemModel,
    organizeTaskId: string,
    problemTaskItemId: string,
  ) => {
    const decisionAnalysisRequested = () => {
      if (filesHost) {
        setFilesDecisionReturn((previous) =>
          previous?.itemId === item.itemId &&
          previous.analysisPhase === "starting"
            ? { ...previous, analysisPhase: "waiting" }
            : previous,
        );
      }
      setNotices((previous) => ({
        ...previous,
        [item.itemId]: {
          kind: "success",
          text: "当前文件的决定已保存并请求重新分析;保存不会执行整理,新的精确方案就绪后会自动显示。",
          retryAnalysis: false,
        },
      }));
      void preparationQuery.refetch();
      void intentQuery.refetch();
      void previewQuery.refetch();
    };
    return (
      <TaskItemRecoveryPanel
        key={`${organizeTaskId}:${problemTaskItemId}:${token ?? "disconnected"}`}
        taskId={organizeTaskId}
        itemId={problemTaskItemId}
        runId={organizeTaskId}
        active={false}
        mode="decision"
        actionBarTargetId={filesHost ? FILES_REVIEW_ACTION_ID : undefined}
        onAnalysisStarted={(savedChoice, savedKind) => {
          // The baseline reads the edit revision captured at the
          // operator's action, never during this render. Only the
          // Files host returns to its overview from this native form;
          // the in-place host keeps the panel's own status handling.
          if (!filesHost) return;
          beginFilesDecisionReturn(item.itemId, savedChoice, savedKind);
        }}
        onAnalysisRequested={decisionAnalysisRequested}
        onAnalysisFailed={(unknown) => {
          if (!filesHost) return;
          const updatePhase = (phase: DecisionReturn["analysisPhase"]) => {
            setFilesDecisionReturn((previous) =>
              previous?.itemId === item.itemId &&
              (previous.analysisPhase === "starting" ||
                previous.analysisPhase === "checking")
                ? { ...previous, analysisPhase: phase }
                : previous,
            );
          };
          if (!unknown) {
            updatePhase(null);
            return;
          }
          // A lost response can still have reached the Worker. Keep
          // the saved file while the same preparation is read once.
          // The recovery session retains its unknown-request lock
          // if this read cannot prove that analysis is underway.
          updatePhase("checking");
          void preparationQuery
            .refetch({ cancelRefetch: false })
            .then((read) => {
              const latest = read.data?.ok ? read.data.model : null;
              const analysisObserved =
                latest !== null &&
                ([
                  "queued",
                  "running",
                  "waiting_stability",
                  "analyzing",
                ].includes(latest.status) ||
                  latest.previewId !== linkedPreviewId);
              updatePhase(analysisObserved ? "waiting" : null);
            });
        }}
        onDecisionStarted={() => {
          // The Files host records the exact file and edit position
          // before this command, so a late terminal result can
          // update its row without moving an operator who left.
          beginFilesDecisionSettle(item.itemId, problemTaskItemId);
        }}
        onDecisionSettled={(settled) => {
          // The retained dialog read owns the same-row fallback even
          // when this panel is replaced before its own effect runs.
          recordFilesDecisionSettled(item.itemId, problemTaskItemId, settled);
        }}
        decisionDraft={decisionDrafts[problemTaskItemId]}
        onDecisionDraftChange={(draft) => {
          if (draft.dirty) {
            markDraftEdited();
            setFilesDecisionReturn(null);
          }
          setDecisionDrafts((previous) => ({
            ...previous,
            [problemTaskItemId]: draft,
          }));
        }}
        onDecisionStatusChange={(status) => {
          setDecisionStatuses((previous) =>
            previous[problemTaskItemId] === status
              ? previous
              : { ...previous, [problemTaskItemId]: status },
          );
          // The same preparation read proves the accepted or
          // unknown analysis for this exact item; it does not rely
          // on the Task Center's separate run-overview read.
          if (status === "analysis_waiting" || status === "analysis_unknown") {
            void preparationQuery.refetch();
            void intentQuery.refetch();
          }
        }}
      />
    );
  };
  return {
    decisionDrafts,
    decisionStatuses,
    clearDecisionDrafts: () => setDecisionDrafts({}),
    renderRecovery,
  };
}
