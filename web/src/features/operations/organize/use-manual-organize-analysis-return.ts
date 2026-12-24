import {
  useEffect,
  useLayoutEffect,
  type Dispatch,
  type SetStateAction,
  type RefObject,
} from "react";
import type { OrganizePreviewModel } from "../../../entities/operations/organize";
import type { ManualPreviewItemModel } from "../../../entities/operations/preview";
import type { FilesOverviewNotice } from "./ManualOrganizeOverview";
import {
  previewItemProblemKind,
  previewItemResultSignature,
  problemFamily,
  problemKindLabel,
} from "./manual-organize-item-review";
import { previewItemTechnicalStage } from "./manual-organize-review-text";
import type {
  DecisionReturn,
  SaveNotice,
} from "./use-manual-organize-correction";

const FILES_ANALYSIS_RETURN_MS = 460;

export type FilesOverviewFocus =
  | { readonly kind: "heading" }
  | { readonly kind: "item"; readonly itemId: string };
export interface FilesAnalysisArrival {
  readonly decision: DecisionReturn;
  readonly previewId: string;
  readonly notice: FilesOverviewNotice;
}

interface ManualOrganizeAnalysisReturnOptions {
  readonly filesHost: boolean;
  readonly step: "review" | "confirm";
  readonly currentItemId: string | null;
  readonly items: readonly ManualPreviewItemModel[];
  readonly executableIds: readonly string[];
  readonly preview: OrganizePreviewModel | undefined;
  readonly linkedPreviewId: string | null | undefined;
  readonly preparationStatusRunning: boolean;
  readonly hasMetadataFailure: boolean;
  readonly analysisReadback: {
    readonly itemId: string;
    readonly phase: string;
  } | null;
  readonly clearAnalysisReadback: () => void;
  readonly fileDraftRevision: RefObject<number>;
  readonly filesReturningToSameFile: boolean;
  readonly filesOverviewVisible: boolean;
  readonly filesDecisionReturn: DecisionReturn | null;
  readonly filesAnalysisArrivalView: FilesAnalysisArrival | null;
  readonly continuationDecisionReturn: DecisionReturn | null;
  readonly resolvedContinuationBaselineRef: RefObject<DecisionReturn | null>;
  readonly setFilesOverviewNotice: Dispatch<
    SetStateAction<FilesOverviewNotice | null>
  >;
  readonly setFilesOverviewFocus: Dispatch<
    SetStateAction<FilesOverviewFocus | null>
  >;
  readonly setFilesOverviewVisible: Dispatch<SetStateAction<boolean>>;
  readonly setFilesDecisionReturn: Dispatch<
    SetStateAction<DecisionReturn | null>
  >;
  readonly setFilesAnalysisArrival: Dispatch<
    SetStateAction<FilesAnalysisArrival | null>
  >;
  readonly setContinuationDecisionReturn: Dispatch<
    SetStateAction<DecisionReturn | null>
  >;
  readonly setNotices: Dispatch<
    SetStateAction<Readonly<Record<string, SaveNotice>>>
  >;
}

export function useManualOrganizeAnalysisReturn({
  filesHost,
  step,
  currentItemId,
  items,
  executableIds,
  preview,
  linkedPreviewId,
  preparationStatusRunning,
  hasMetadataFailure,
  analysisReadback,
  clearAnalysisReadback,
  fileDraftRevision,
  filesReturningToSameFile,
  filesOverviewVisible,
  filesDecisionReturn,
  filesAnalysisArrivalView,
  continuationDecisionReturn,
  resolvedContinuationBaselineRef,
  setFilesOverviewNotice,
  setFilesOverviewFocus,
  setFilesOverviewVisible,
  setFilesDecisionReturn,
  setFilesAnalysisArrival,
  setContinuationDecisionReturn,
  setNotices,
}: ManualOrganizeAnalysisReturnOptions) {
  const filesDecisionReturnItem =
    filesDecisionReturn === null
      ? undefined
      : items.find((item) => item.itemId === filesDecisionReturn.itemId);
  const filesDecisionReturnSignature =
    filesDecisionReturnItem === undefined
      ? ""
      : previewItemResultSignature(filesDecisionReturnItem);
  useLayoutEffect(() => {
    if (filesAnalysisArrivalView === null) return;
    const timer = window.setTimeout(() => {
      setFilesOverviewNotice(filesAnalysisArrivalView.notice);
      setFilesOverviewFocus({ kind: "heading" });
      setFilesOverviewVisible(true);
      setFilesDecisionReturn(null);
      setFilesAnalysisArrival(null);
      clearAnalysisReadback();
    }, FILES_ANALYSIS_RETURN_MS);
    return () => window.clearTimeout(timer);
  }, [
    clearAnalysisReadback,
    filesAnalysisArrivalView,
    setFilesOverviewNotice,
    setFilesOverviewFocus,
    setFilesOverviewVisible,
    setFilesDecisionReturn,
    setFilesAnalysisArrival,
  ]);
  useLayoutEffect(() => {
    if (!filesHost || filesDecisionReturn === null) return;
    // The operator already moved to another file, the batch review or the
    // overview: the late read still updates data, but never navigates or
    // steals focus from the interface they chose.
    // A newly linked summary has a short read window with no preview value;
    // that is not the operator leaving this file.
    if (preview === undefined) return;
    if (
      filesOverviewVisible ||
      step !== "review" ||
      !filesReturningToSameFile
    ) {
      // Leaving this exact file is the event that retires the pending return.
      setFilesDecisionReturn(null);
      clearAnalysisReadback();
      return;
    }
    if (
      preparationStatusRunning ||
      linkedPreviewId !== preview.previewId ||
      (!preview.current && !hasMetadataFailure)
    )
      return;
    if (filesDecisionReturn.draftRevision !== fileDraftRevision.current) {
      // A newer edit belongs to the operator, not to the old response.
      setFilesDecisionReturn(null);
      clearAnalysisReadback();
      return;
    }
    if (filesAnalysisArrivalView !== null) return;
    const item = filesDecisionReturnItem;
    if (preview.previewId === filesDecisionReturn.previewId) {
      // Some plan projections enrich a previously blocked item in-place.
      // Show those readable facts once analysis is accepted, but a same-id
      // read cannot prove arrival of a newly generated overview.
      if (
        filesDecisionReturn.analysisPhase === "waiting" &&
        item?.current &&
        executableIds.includes(item.itemId) &&
        filesDecisionReturnSignature !== filesDecisionReturn.signature
      ) {
        setFilesDecisionReturn({ ...filesDecisionReturn, analysisPhase: null });
      }
      return;
    }
    const arriveAtOverview = (notice: FilesOverviewNotice) => {
      if (
        window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches
      ) {
        setFilesAnalysisArrival({
          decision: filesDecisionReturn,
          previewId: preview.previewId,
          notice,
        });
        return;
      }
      setFilesOverviewNotice(notice);
      setFilesDecisionReturn(null);
      clearAnalysisReadback();
      setFilesOverviewFocus({ kind: "heading" });
      setFilesOverviewVisible(true);
    };
    if (item === undefined) {
      // The exact item is absent from the newly linked exact summary. That is
      // this item's own read-back result (for example an explicit ignore),
      // not a sibling's change; return to the overview without inventing a row.
      arriveAtOverview({
        kind: "warning",
        text: `「${filesDecisionReturn.filename}」已重新分析，但未出现在当前方案中；请核对当前范围。`,
      });
      return;
    }
    if (!item.current && previewItemTechnicalStage(item) !== "metadata") {
      // A superseded item is still history. It cannot prove the result of
      // this analysis, including a same-family problem or its resolution.
      return;
    }
    if (filesDecisionReturnSignature === filesDecisionReturn.signature) {
      if (filesDecisionReturn.analysisPhase) {
        setFilesDecisionReturn({ ...filesDecisionReturn, analysisPhase: null });
      }
      // A newer summary was published for other files. This item's own
      // readable facts did not change, so its analysis result is not proven.
      // If the same-preparation read already proved this analysis and the
      // newer plan leaves this file's facts unchanged, keep the real facts
      // readable and release the lock instead of waiting forever for a
      // difference that this summary does not contain.
      if (
        analysisReadback?.itemId === filesDecisionReturn.itemId &&
        analysisReadback.phase === "awaiting"
      ) {
        clearAnalysisReadback();
        setNotices((previous) => ({
          ...previous,
          [filesDecisionReturn.itemId]: {
            kind: "warning",
            text: "已重新分析并读回当前准备；当前文件的可读方案事实没有变化。请按当前状态继续核对。",
            retryAnalysis: false,
          },
        }));
      }
      return;
    }
    const problem = previewItemProblemKind(item, false);
    const executable = item.current && executableIds.includes(item.itemId);
    if (executable) {
      arriveAtOverview({
        kind: "success",
        planUpdated: true,
        text: "",
      });
      return;
    }
    if (
      problem !== null &&
      problemFamily(problem) !== problemFamily(filesDecisionReturn.problem)
    ) {
      arriveAtOverview({
        kind: "warning",
        title:
          problem === "classification"
            ? "需要处理新的分类问题"
            : `需要处理新的${problemKindLabel(problem)}问题`,
        text:
          problem === "classification" &&
          filesDecisionReturn.problem === "recognition"
            ? "识别决定已保存。新的分析发现分类目标需要确认，可从本行继续。"
            : `原决定已保存。新的分析发现「${filesDecisionReturn.filename}」需要继续处理，可从本行打开。`,
      });
      return;
    }
    if (previewItemTechnicalStage(item) === "metadata") {
      arriveAtOverview({
        kind: "error",
        title: "元数据服务查询失败",
        text: "原决定和失败记录已保存。文件未进入执行，可展开该项查看原因。",
      });
      return;
    }
    if (problem !== null) {
      // The same decision kind still needs correction: keep the form, the
      // operator's place and any inputs exactly where they are.
      clearAnalysisReadback();
      setNotices((previous) => ({
        ...previous,
        [item.itemId]: {
          kind: "warning",
          text: `已重新分析，当前文件仍需处理${problemKindLabel(problem)}；输入和位置已保留。`,
          retryAnalysis: false,
        },
      }));
      if (filesDecisionReturn.analysisPhase) {
        setFilesDecisionReturn({ ...filesDecisionReturn, analysisPhase: null });
      }
      // A later exact summary may still publish this item's resolved plan.
      // Keep the same-file wait armed until the operator edits or leaves.
      return;
    }
    // A technical, terminal or otherwise non-decision result is shown where
    // the operator acted; it never becomes a fabricated overview state.
    setNotices((previous) => ({
      ...previous,
      [item.itemId]: {
        kind: "warning",
        text: `分析已完成，但该文件当前未就绪：${
          item.failure?.message ??
          item.nextAction ??
          "请核对当前文件的实际结果。"
        }`,
        retryAnalysis: false,
      },
    }));
    setFilesDecisionReturn(null);
    clearAnalysisReadback();
  }, [
    clearAnalysisReadback,
    executableIds,
    filesAnalysisArrivalView,
    filesDecisionReturn,
    filesDecisionReturnItem,
    filesDecisionReturnSignature,
    hasMetadataFailure,
    analysisReadback,
    filesHost,
    filesOverviewVisible,
    filesReturningToSameFile,
    linkedPreviewId,
    preparationStatusRunning,
    preview,
    step,
    fileDraftRevision,
    setFilesOverviewNotice,
    setFilesOverviewFocus,
    setFilesOverviewVisible,
    setFilesDecisionReturn,
    setFilesAnalysisArrival,
    setNotices,
  ]);

  const continuationDecisionReturnItem =
    continuationDecisionReturn === null
      ? undefined
      : items.find((item) => item.itemId === continuationDecisionReturn.itemId);
  /**
   * The in-place Task Center host reads an unknown per-file analysis into the
   * file the operator acted on instead of into a Files overview. A newer exact
   * summary that carries this item's own changed facts ends the wait and
   * states the real result beside that file; a sibling-only summary releases
   * the wait without claiming this item's result. Nothing here navigates,
   * re-indexes, resets a draft or steals focus.
   */
  useEffect(() => {
    if (filesHost || continuationDecisionReturn === null) return;
    if (preview === undefined) return;
    if (
      step !== "review" ||
      currentItemId !== continuationDecisionReturn.itemId
    ) {
      // The operator left this file or opened the batch review: the late read
      // may still update data, but never replaces what they chose to read.
      setContinuationDecisionReturn(null);
      clearAnalysisReadback();
      return;
    }
    if (preview.previewId === continuationDecisionReturn.previewId) return;
    if (
      continuationDecisionReturn.draftRevision !== fileDraftRevision.current
    ) {
      // A newer edit belongs to the operator, not to the old response.
      setContinuationDecisionReturn(null);
      clearAnalysisReadback();
      return;
    }
    const item = continuationDecisionReturnItem;
    if (item === undefined) {
      resolvedContinuationBaselineRef.current = continuationDecisionReturn;
      setNotices((previous) => ({
        ...previous,
        [continuationDecisionReturn.itemId]: {
          kind: "warning",
          text: `「${continuationDecisionReturn.filename}」已重新分析，但未出现在当前方案中；请核对当前范围。`,
          retryAnalysis: false,
        },
      }));
      setContinuationDecisionReturn(null);
      clearAnalysisReadback();
      return;
    }
    if (
      previewItemResultSignature(item) !== continuationDecisionReturn.signature
    ) {
      const problem = previewItemProblemKind(item);
      const executable = item.current && executableIds.includes(item.itemId);
      const sameProblem =
        problem !== null &&
        problemFamily(problem) ===
          problemFamily(continuationDecisionReturn.problem);
      resolvedContinuationBaselineRef.current = continuationDecisionReturn;
      const text = executable
        ? item.operation === "SKIP"
          ? "已重新分析并读回当前方案：该文件按当前决定明确跳过文件操作。"
          : "已重新分析并读回当前方案：现在可以纳入本次整理。"
        : problem !== null
          ? sameProblem
            ? `已重新分析并读回当前方案：当前文件仍需处理${problemKindLabel(problem)}；输入和位置已保留。`
            : `已重新分析并读回当前方案：当前出现新的待处理问题：${problemKindLabel(problem)}。`
          : `已重新分析，但该文件当前未就绪：${
              item.failure?.message ??
              item.nextAction ??
              "请核对当前文件的实际结果。"
            }`;
      setNotices((previous) => ({
        ...previous,
        [item.itemId]: {
          kind: executable ? "success" : "warning",
          text,
          retryAnalysis: false,
        },
      }));
      setContinuationDecisionReturn(null);
      clearAnalysisReadback();
      return;
    }
    // The newer summary belongs to other files. Release the wait with the real
    // facts rather than holding this file for a difference this summary does
    // not contain; a later summary may still publish this item's result.
    if (
      analysisReadback?.itemId === continuationDecisionReturn.itemId &&
      analysisReadback.phase === "awaiting"
    ) {
      resolvedContinuationBaselineRef.current = continuationDecisionReturn;
      clearAnalysisReadback();
      setNotices((previous) => ({
        ...previous,
        [continuationDecisionReturn.itemId]: {
          kind: "warning",
          text: "已重新分析并读回当前方案；当前文件的可读方案事实没有变化。请按当前状态继续核对。",
          retryAnalysis: false,
        },
      }));
    }
  }, [
    analysisReadback,
    clearAnalysisReadback,
    continuationDecisionReturn,
    continuationDecisionReturnItem,
    currentItemId,
    executableIds,
    filesHost,
    preview,
    step,
    fileDraftRevision,
    resolvedContinuationBaselineRef,
    setContinuationDecisionReturn,
    setNotices,
  ]);
}
