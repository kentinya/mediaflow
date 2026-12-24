import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import type { OrganizePreviewModel } from "../../../entities/operations/organize";
import type { ManualPreviewItemModel } from "../../../entities/operations/preview";
import type { TaskItemDecisionSettled } from "../tasks/TaskItemRecoveryPanel";
import type { FilesOverviewNotice } from "./ManualOrganizeOverview";
import type { FilesOverviewFocus } from "./use-manual-organize-analysis-return";
import type { DecisionReturn } from "./use-manual-organize-correction";
import {
  useManualOrganizeFileRecords,
  type FilesSettledDecision,
} from "./use-manual-organize-file-records";

interface ManualOrganizeDecisionResultsOptions {
  readonly token: string | null;
  readonly filesHost: boolean;
  readonly preview: OrganizePreviewModel | undefined;
  readonly items: readonly ManualPreviewItemModel[];
  readonly filesOrganizeTaskId: string | null;
  readonly readSettledRecords: boolean;
  readonly fileDraftRevisionRef: RefObject<number>;
  readonly refetchPreview: (options: {
    cancelRefetch: boolean;
  }) => Promise<unknown>;
  readonly refetchPreparation: () => Promise<unknown>;
}

export function useManualOrganizeDecisionResults({
  token,
  filesHost,
  preview,
  items,
  filesOrganizeTaskId,
  readSettledRecords,
  fileDraftRevisionRef,
  refetchPreview,
  refetchPreparation,
}: ManualOrganizeDecisionResultsOptions) {
  /**
   * The exact item result a saved decision/ignore proved for a Files row. It
   * is keyed by the durable item and its TaskItem so a later plan cannot reuse
   * the result for another problem. A durable same-item read covers refresh.
   */
  const [filesDecisionResults, setFilesDecisionResults] = useState<
    Readonly<Record<string, FilesSettledDecision>>
  >({});
  /**
   * The file and edit position visible when a decision command started. A
   * response only returns to the overview while these are still the exact
   * values the operator saw; a late result otherwise just updates its row.
   */
  const filesDecisionActionRef = useRef<{
    readonly itemId: string;
    readonly taskItemId: string;
    readonly filename: string;
    readonly draftRevision: number;
  } | null>(null);
  const [filesSettledDecision, setFilesSettledDecision] = useState<{
    readonly itemId: string;
    readonly taskItemId: string;
    readonly status: "skipped" | "ignored";
  } | null>(null);
  const {
    filesTaskItemFacts,
    filesSettledRecords,
    filesSettledRecordsUnreadable,
    filesSettledRecordsTruncated,
    filesSettledRecordsFetching,
    rereadFilesSettledRecords,
    filesSettledDecisionFor,
    linkedSettlements,
  } = useManualOrganizeFileRecords({
    token,
    filesHost,
    preview,
    filesOrganizeTaskId,
    readSettledRecords,
    filesDecisionResults,
  });
  /**
   * Every settled result this exact summary's linked TaskItems prove. The
   * Files host keeps this read authoritative: when a decision response is
   * lost, the panel that made the request may already be replaced by this
   * item's terminal row. The retained dialog read must still update that row
   * and, if the operator is still on the same file, return to the overview.
   */
  const filesDurableSettlementKey = linkedSettlements
    .map(
      ({ itemId, taskItemId, status }) => `${itemId}:${taskItemId}:${status}`,
    )
    .sort()
    .join("|");
  const filesDurableSettlementsSeen = useRef<Set<string>>(new Set());
  useLayoutEffect(() => {
    if (!filesHost || filesDurableSettlementKey === "") return;
    const fresh = linkedSettlements.filter(({ itemId, taskItemId, status }) => {
      const key = `${itemId}:${taskItemId}:${status}`;
      if (filesDurableSettlementsSeen.current.has(key)) return false;
      filesDurableSettlementsSeen.current.add(key);
      return true;
    });
    if (fresh.length === 0) return;
    // The durable result is this row's own outcome, never a sibling's. It is
    // recorded even when the operator has moved elsewhere, so a later
    // confirmation can never include a just-settled item.
    setFilesDecisionResults((previous) => {
      const next = { ...previous };
      for (const row of fresh) {
        next[row.itemId] = {
          taskItemId: row.taskItemId,
          status: row.status,
        };
      }
      return next;
    });
    const action = filesDecisionActionRef.current;
    if (action === null) return;
    const matched = fresh.find(
      (row) =>
        row.itemId === action.itemId && row.taskItemId === action.taskItemId,
    );
    if (matched === undefined) return;
    // The existing settlement effect applies the exact position, draft and
    // review guards and then returns to the overview with focus on this row.
    setFilesSettledDecision(matched);
    void refetchPreview({ cancelRefetch: false });
    void refetchPreparation();
    // The status key changes exactly when a durable result appears or ends;
    // the objects it was derived from are the same render's exact reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesDurableSettlementKey, filesHost]);
  /**
   * Capture the exact visible file and edit position before this item's
   * decision/ignore command. The response may only move the operator while
   * these values are still what they see; otherwise it updates this row.
   */
  const beginFilesDecisionSettle = (itemId: string, taskItemId: string) => {
    if (!filesHost) return;
    const item = items.find((value) => value.itemId === itemId);
    filesDecisionActionRef.current = {
      itemId,
      taskItemId,
      filename: item?.sourceFilename ?? itemId,
      draftRevision: fileDraftRevisionRef.current,
    };
  };
  const recordFilesDecisionSettled = (
    itemId: string,
    taskItemId: string,
    result: TaskItemDecisionSettled,
  ) => {
    if (!filesHost) return;
    setFilesDecisionResults((previous) => ({
      ...previous,
      [itemId]: { taskItemId, status: result.status },
    }));
    setFilesSettledDecision({
      itemId,
      taskItemId,
      status: result.status,
    });
    // A skip/ignore changes the reviewed input behind the persisted plan. The
    // exact plan must be re-read so the overview and batch never present the
    // superseded confirmation eligibility as if the decision changed nothing.
    const action = filesDecisionActionRef.current;
    if (
      action !== null &&
      action.itemId === itemId &&
      action.taskItemId === taskItemId
    ) {
      void refetchPreview({ cancelRefetch: false });
      // A final decision can complete the linked Task in the same write.
      // The linked plan id stays the same, so a plan read alone cannot show it.
      void refetchPreparation();
    }
  };

  const clearSettledDecision = useCallback(
    () => setFilesSettledDecision(null),
    [],
  );
  return {
    filesTaskItemFacts,
    filesSettledRecords,
    filesSettledRecordsUnreadable,
    filesSettledRecordsTruncated,
    filesSettledRecordsFetching,
    rereadFilesSettledRecords,
    filesSettledDecisionFor,
    beginFilesDecisionSettle,
    recordFilesDecisionSettled,
    decisionSettlement: {
      filesDecisionActionRef,
      filesSettledDecision,
      clearSettledDecision,
    },
  };
}

interface ManualOrganizeSettledReturnOptions {
  readonly filesHost: boolean;
  readonly filesOverviewVisible: boolean;
  readonly step: "review" | "confirm";
  readonly currentItemId: string | null;
  readonly items: readonly ManualPreviewItemModel[];
  readonly fileDraftRevisionRef: RefObject<number>;
  readonly decisionSettlement: ReturnType<
    typeof useManualOrganizeDecisionResults
  >["decisionSettlement"];
  readonly clearAnalysisReadback: () => void;
  readonly setFilesDecisionReturn: Dispatch<
    SetStateAction<DecisionReturn | null>
  >;
  readonly setFilesOverviewNotice: Dispatch<
    SetStateAction<FilesOverviewNotice | null>
  >;
  readonly setFilesOverviewFocus: Dispatch<
    SetStateAction<FilesOverviewFocus | null>
  >;
  readonly setFilesOverviewVisible: Dispatch<SetStateAction<boolean>>;
  readonly setStep: Dispatch<SetStateAction<"review" | "confirm">>;
}

export function useManualOrganizeSettledReturn({
  filesHost,
  filesOverviewVisible,
  step,
  currentItemId,
  items,
  fileDraftRevisionRef,
  decisionSettlement,
  clearAnalysisReadback,
  setFilesDecisionReturn,
  setFilesOverviewNotice,
  setFilesOverviewFocus,
  setFilesOverviewVisible,
  setStep,
}: ManualOrganizeSettledReturnOptions) {
  const { filesDecisionActionRef, filesSettledDecision, clearSettledDecision } =
    decisionSettlement;
  // A decision command may only return to the overview while the exact file
  // and edit position it started from are still visible. Leaving this file,
  // entering the batch review or any real edit retires that possibility; the
  // late result then only updates its own row.
  useEffect(() => {
    if (!filesHost || filesDecisionActionRef.current === null) return;
    const action = filesDecisionActionRef.current;
    if (
      filesOverviewVisible ||
      step !== "review" ||
      currentItemId !== action.itemId
    ) {
      filesDecisionActionRef.current = null;
    }
  }, [
    filesHost,
    filesOverviewVisible,
    step,
    currentItemId,
    filesDecisionActionRef,
  ]);
  // The terminal item replaces the form. Return to the overview in the same
  // paint instead of briefly showing its read-only file record and footer.
  useLayoutEffect(() => {
    if (!filesHost || filesSettledDecision === null) return;
    const settled = filesSettledDecision;
    const action = filesDecisionActionRef.current;
    clearSettledDecision();
    if (
      action === null ||
      action.itemId !== settled.itemId ||
      action.taskItemId !== settled.taskItemId ||
      action.draftRevision !== fileDraftRevisionRef.current ||
      filesOverviewVisible ||
      step !== "review" ||
      currentItemId !== settled.itemId
    ) {
      return;
    }
    filesDecisionActionRef.current = null;
    clearAnalysisReadback();
    setFilesDecisionReturn(null);
    setFilesOverviewNotice({
      kind: "success",
      title: settled.status === "skipped" ? "已记录跳过决定" : "文件已忽略",
      text:
        settled.status === "skipped"
          ? `「${action.filename}」已按当前决定跳过，未纳入本次整理；来源与现有目标保持原状。`
          : `「${action.filename}」已忽略，未纳入本次整理；审核记录保留该结果，来源与现有目标保持原状。`,
    });
    setFilesOverviewFocus({
      kind: "item",
      itemId: items.some((value) => value.itemId === settled.itemId)
        ? settled.itemId
        : `record:${settled.taskItemId}`,
    });
    setFilesOverviewVisible(true);
    setStep("review");
  }, [
    clearAnalysisReadback,
    currentItemId,
    filesHost,
    filesOverviewVisible,
    filesSettledDecision,
    items,
    step,
    filesDecisionActionRef,
    fileDraftRevisionRef,
    clearSettledDecision,
    setFilesDecisionReturn,
    setFilesOverviewNotice,
    setFilesOverviewFocus,
    setFilesOverviewVisible,
    setStep,
  ]);
}
