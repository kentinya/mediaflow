/**
 * 手动/批量整理逐文件弹窗 — Slice53 RO-1/RO-2/RO-3 (V2-OPS-018/019, TARGET).
 *
 * The Files page keeps its background (library, directory, selection and
 * scroll position) and mounts this one centered card over it. The card owns
 * the whole operator-facing preparation/review/confirmation journey of one
 * admitted Files organize selection:
 *
 * - admission submitting → durable discovery/analysis states with real
 *   counters and refusal reasons (zero media mutation);
 * - one main file plus its attachments per page with `第 i / N 个`, durable
 *   `itemId` keyed drafts, inclusion selection and bounded diagnostics;
 * - an explicit per-file `保存并重新分析` that saves a legal decision first
 *   and reports save-vs-analysis failures separately; paging never saves;
 * - one compact batch review of the exact ready subset, then one explicit
 *   `确认整理 N 项` execution confirmation;
 * - success (and a proved unknown-response reconciliation) hands the exact
 *   durable `taskId` to the host's shared task detail; the organizer closes,
 *   it never shows a second result center.
 *
 * The card reuses the shared modal shell (backdrop, inert background, scroll
 * lock, focus trap, exit motion) and the existing typed API/query boundary.
 * It owns no domain authority: every decision, version fence, one-shot
 * confirmation and destructive authorization stays with the backend.
 */

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  useManualOrganizePlan,
  type ManualOrganizeDialogSession,
} from "./use-manual-organize-plan";
import { useAuthToken } from "../../../shared/api/auth-context";
import type { OrganizeIntentItemModel } from "../../../entities/operations/organize";
import type { ManualPreviewItemModel } from "../../../entities/operations/preview";
import { Button } from "../../../shared/ui/Button";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { ManualOrganizeDialogShell } from "./ManualOrganizeDialogShell";
import {
  canRefreshManualOrganizeSubset,
  selectManualOrganizeItems,
  useManualOrganizeExecutionScope,
} from "./use-manual-organize-execution-scope";
import {
  useManualOrganizeCorrection,
  type DecisionReturn,
  type FileDraft,
  type SaveNotice,
} from "./use-manual-organize-correction";
import {
  useManualOrganizeAnalysisReturn,
  type FilesAnalysisArrival,
  type FilesOverviewFocus,
} from "./use-manual-organize-analysis-return";
import {
  useManualOrganizeDecisionResults,
  useManualOrganizeSettledReturn,
} from "./use-manual-organize-decision-results";
import {
  useManualOrganizeDialogExit,
  useManualOrganizeStage,
} from "./use-manual-organize-dialog-exit";
import { useManualOrganizePreparationPolling } from "./use-manual-organize-preparation";
import { useManualOrganizeSubmission } from "./use-manual-organize-submission";
import { useManualOrganizeSourceCancel } from "./use-manual-organize-source-cancel";
import { useManualOrganizeTaskHandoff } from "./use-manual-organize-task-handoff";
import {
  PREPARATION_STATUS_LABELS,
  REASON_LABELS,
  label,
} from "./organize-status-labels";
import { OrganizeHistoryReminder } from "./organize-summary";
import {
  filesSourceLocation,
  metadataKey,
  previewItemTechnicalStage,
} from "./manual-organize-review-text";
import { useManualOrganizePreparationView } from "./use-manual-organize-preparation-view";
import { ManualOrganizeConfirmationReview } from "./ManualOrganizeBatchReview";
import { getManualOrganizeConfirmation } from "./manual-organize-confirmation";
import {
  ManualOrganizeConfirmFooter,
  ManualOrganizeRetainedFooter,
  ManualOrganizeSourceChangedFooter,
  type ManualOrganizeConfirmAction,
} from "./ManualOrganizeConfirmFooter";
import {
  ManualOrganizeAnalysisReadback,
  ManualOrganizeFileReview,
} from "./ManualOrganizeFileReview";
import {
  ManualOrganizeFilesReviewFooter,
  ManualOrganizeContinuationReviewFooter,
  ManualOrganizePreparationFooter,
} from "./ManualOrganizeReviewFooter";
import { ManualOrganizeRecordDetail } from "./ManualOrganizeFileRecord";
import {
  previewItemProblemKind,
  previewItemResultSignature,
} from "./manual-organize-item-review";
import {
  ManualOrganizeOverview,
  ManualOrganizeFilesOverviewRow,
  type FilesOverviewNotice,
} from "./ManualOrganizeOverview";
import {
  getManualOrganizeOverviewRows,
  type FilesOverviewRow,
} from "./manual-organize-overview-rows";
import { type FilesSettledRecord } from "./use-manual-organize-file-records";
import { FilesStatusCard } from "./FilesStatusCard";
import { usePrincipalIdentity } from "../principal-identity-query";
import type { TaskItemDecisionKind } from "../../../entities/operations/task-item-recovery";
import { useManualOrganizeNativeDecision } from "./use-manual-organize-native-decision";

export type { ManualOrganizeDialogSession } from "./use-manual-organize-plan";

export type ManualOrganizeDialogHost = "files" | "continuation";

export interface ManualOrganizeDialogProps {
  readonly session: ManualOrganizeDialogSession;
  readonly onPreparationFound?: (discoveryId: string) => void;
  /**
   * Which existing entry hosts this shared card. Files owns the readable
   * preparation/overview detail hierarchy; Task Center in-place continuation
   * uses the same preparation and batch review.
   */
  readonly host?: ManualOrganizeDialogHost;
  readonly onClose: () => void;
  /** Hand the exact durable Task to the host's task detail. */
  readonly onHandoff: (taskId: string) => void;
  /**
   * Focus target when the invoking control no longer exists. The Files host
   * keeps its refresh control; the in-place Task Center host returns to its
   * exact run detail instead.
   */
  readonly fallbackFocusId?: string;
  /**
   * An optional host-read problem shown inside this same card. The in-place
   * Task Center host uses it when its background Task-detail read fails: the
   * mounted dialog keeps the operator's unsaved input and command state while
   * the host explains and retries only that read.
   */
  readonly taskReadNotice?: ReactNode;
}

export function ManualOrganizeDialog({
  session,
  onPreparationFound,
  host = "continuation",
  onClose,
  onHandoff,
  fallbackFocusId = "mf-files-title",
  taskReadNotice = null,
}: ManualOrganizeDialogProps) {
  const filesHost = host === "files";
  const token = useAuthToken();
  const principalIdentity = usePrincipalIdentity();
  const principalId =
    principalIdentity.resolved === true ? principalIdentity.principalId : null;
  const {
    preparationRead,
    subset,
    discoveryId,
    checkingOriginalRequest,
    originalRequestRead,
    initialFilesSubmission,
    submittingFeedback,
    intent,
    intentQuery,
    preview,
    previewQuery,
    readPreview,
    summaryPreviewId,
    rangeReanalysisFrom,
    setRangeReanalysisFrom,
    rangeReanalysisPending,
    preparationSourceReadIncomplete,
    preparationPlanObserved,
    preparationHandoffReadFailed,
    retryPreparationHandoff,
    preparationUnavailable,
    preparationEnteredReview,
    resourceLibraries,
    mediaLibraries,
  } = useManualOrganizePlan({ token, filesHost, session, onPreparationFound });
  const {
    preparation,
    preparationQuery,
    organizeFlowEnded,
    showLiveFileSettlement,
  } = preparationRead;
  const filesOrganizeTaskId = preparation?.organizeTaskId ?? null;
  const {
    executionHistoryAvailable,
    executionHistoryReading,
    admittedItemIds,
    executableIds,
    items,
    continuedSubset,
    enteringSubset,
  } = useManualOrganizeExecutionScope({
    token,
    filesHost,
    preview,
    organizeTaskId: filesOrganizeTaskId,
    intentId: preparation?.intentId,
  });

  // ---- per-file state ------------------------------------------------
  const [step, setStep] = useState<"review" | "confirm">("review");
  /**
   * Files enters through its same-dialog overview before any file detail.
   * Task Center in-place/historical continuation keeps the Slice53 review
   * entry unchanged.
   */
  const [filesOverviewVisible, setFilesOverviewVisible] = useState(filesHost);
  const [filesOverviewNotice, setFilesOverviewNotice] =
    useState<FilesOverviewNotice | null>(null);
  /**
   * The read-only detail of a durable skipped/ignored row whose file no
   * longer appears in any current plan. It is the snapshot this overview read
   * proved; opening it never reopens a decision form.
   */
  const [filesRecordDetail, setFilesRecordDetail] =
    useState<FilesSettledRecord | null>(null);
  const [filesOverviewFocus, setFilesOverviewFocus] =
    useState<FilesOverviewFocus | null>(null);
  const [filesDecisionReturn, setFilesDecisionReturn] =
    useState<DecisionReturn | null>(null);
  const [filesAnalysisArrival, setFilesAnalysisArrival] =
    useState<FilesAnalysisArrival | null>(null);
  const [continuationDecisionReturn, setContinuationDecisionReturn] =
    useState<DecisionReturn | null>(null);
  /**
   * The in-place host's pre-action baseline. It is captured before the request
   * and arms the in-place resolution only when that request's result is
   * unknown, so the ordinary success path keeps its existing presentation.
   */
  const continuationDecisionBaselineRef = useRef<DecisionReturn | null>(null);
  /**
   * The in-place baseline whose result was already stated. A read completion
   * that lands after that result must not re-open the wait for it.
   */
  const resolvedContinuationBaselineRef = useRef<DecisionReturn | null>(null);
  /** Bumped only by a real operator edit, never by saving or read-back. */
  const fileDraftRevision = useRef(0);
  /** The visible position before any durable anchor has been picked. */
  const [index, setIndex] = useState(0);
  /**
   * The durable `itemId` the visible page follows. Paging and row jumps set
   * it, so a newer summary that reorders items keeps the operator on the same
   * file instead of drifting by array position (AC-5).
   */
  const [anchorItemId, setAnchorItemId] = useState<string | null>(null);
  /**
   * Items the operator explicitly excluded from this confirmation, keyed by
   * durable `itemId` so a new summary, a late response or a same-name sibling
   * can never carry an inclusion decision across items by array position.
   */
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [result, setResult] = useState<string | null>(null);
  const [allowOverwrite, setAllowOverwrite] = useState(false);
  const [allowSourceCleanup, setAllowSourceCleanup] = useState(false);
  const [confirmationSelectionKey, setConfirmationSelectionKey] = useState<
    string | null
  >(null);
  const [openingTaskDetail, setOpeningTaskDetail] = useState(false);

  const {
    hasRetainedConfirmation,
    latestRetained,
    retainedPlan,
    latestWatchState,
    canResubmitRetained,
    resubmitRetained,
    refreshRetained,
    executePending,
    pendingSelection: submittedItemIds,
    confirmationRejection,
    permissionReadResult,
    permissionReadPending,
    readPermission,
    resetConfirmationRejection,
    retryRetainedRead,
    submitCurrentConfirmation,
  } = useManualOrganizeSubmission({
    token,
    principalId,
    discoveryId,
    filesHost,
    preview,
    previewQuery,
    summaryPreviewId,
    organizeFlowEnded,
    setResult,
    clearAuthorization: () => {
      setAllowOverwrite(false);
      setAllowSourceCleanup(false);
    },
    onTaskHandoff: (taskId, clearConfirmation, progressMinimum) =>
      handleHandoff(taskId, clearConfirmation, progressMinimum),
  });
  const subsetEntryPending =
    !filesHost &&
    preview !== undefined &&
    !preparationPlanObserved &&
    (previewQuery.isFetching || executionHistoryReading);
  if (enteringSubset !== null && enteringSubset.size > 0) {
    setExcluded((previous) => new Set([...previous, ...enteringSubset]));
    const first = items.find((item) => enteringSubset.has(item.itemId));
    if (first !== undefined) setAnchorItemId(first.itemId);
  }
  const {
    filesTaskItemFacts,
    filesSettledRecords,
    filesSettledRecordsUnreadable,
    filesSettledRecordsTruncated,
    filesSettledRecordsFetching,
    rereadFilesSettledRecords,
    filesSettledDecisionFor,
    beginFilesDecisionSettle,
    recordFilesDecisionSettled,
    decisionSettlement,
  } = useManualOrganizeDecisionResults({
    token,
    filesHost,
    preview,
    items,
    filesOrganizeTaskId,
    readSettledRecords:
      (!organizeFlowEnded && (filesHost || preview !== undefined)) ||
      showLiveFileSettlement,
    fileDraftRevisionRef: fileDraftRevision,
    refetchPreview: previewQuery.refetch,
    refetchPreparation: preparationQuery.refetch,
  });
  const activeSelection = selectManualOrganizeItems({
    items,
    executableIds,
    excluded,
    admittedItemIds,
    continuedSubset,
    filesSettledDecisionFor,
    refreshedSelection:
      step === "confirm" && subset.session !== null
        ? subset.session.selected
        : null,
  });
  const {
    rows: filesOverviewRows,
    hasCapabilityRefusal,
    hasMetadataFailure,
    allRowsHaveFinalResults,
    readyCount: filesReadyCount,
    livePendingCount,
    staleSettledCount,
    staleLiveCount,
  } = getManualOrganizeOverviewRows({
    items,
    executableIds,
    admittedItemIds,
    excluded,
    filesSettledRecords,
    filesSettledDecisionFor,
  });
  // Keep the final result visible in the overview that owned the decision.
  const filesSettledOverview =
    organizeFlowEnded &&
    showLiveFileSettlement &&
    allRowsHaveFinalResults &&
    (preparationEnteredReview ||
      hasCapabilityRefusal ||
      (hasMetadataFailure && filesDecisionReturn !== null) ||
      filesOverviewNotice?.kind === "error");

  const {
    drafts,
    setDrafts,
    notices,
    setNotices,
    preparationNotice,
    setPreparationNotice,
    filesCorrectionRequest,
    analysisReadback,
    clearAnalysisReadback,
    retryAnalysisReadback,
    saveMutation,
  } = useManualOrganizeCorrection({
    token,
    filesHost,
    preparation,
    intent,
    items,
    hasRetainedConfirmation,
    preparationQuery,
    intentQuery,
    setResult,
    clearRangeReanalysis: () => setRangeReanalysisFrom(null),
    clearOverviewNotice: () => setFilesOverviewNotice(null),
    decisionBaselineFor: (item) => decisionBaselineFor(item),
    setFilesDecisionReturn,
    setContinuationDecisionReturn,
    continuationDecisionBaselineRef,
    resolvedContinuationBaselineRef,
  });

  // ---- render-time synchronisation of identity-keyed state ------------
  // A new exact summary supersedes the earlier one: the reviewed selection
  // stays (keyed by itemId), but any overwrite / source-cleanup authorization
  // belongs to the superseded plan and is dropped immediately; the current
  // page follows its file by durable itemId, never by array position.
  const [summaryKey, setSummaryKey] = useState<string | null>(null);
  const currentSummaryKey = preview?.previewId ?? null;
  if (currentSummaryKey !== summaryKey) {
    setSummaryKey(currentSummaryKey);
    if (summaryKey !== null) {
      setAllowOverwrite(false);
      setAllowSourceCleanup(false);
      setConfirmationSelectionKey(null);
      resetConfirmationRejection();
      if (
        rangeReanalysisFrom !== null &&
        currentSummaryKey !== rangeReanalysisFrom.previewId
      ) {
        setRangeReanalysisFrom(null);
        if (readPreview?.current === true) {
          setFilesOverviewNotice({
            kind: "success",
            text: "",
            planUpdated: true,
          });
        }
      }
      // Per-file refusals stay keyed by the durable itemId because the
      // refusal is still the operator's next-step fact.  A success notice only
      // described the analysis that produced this new plan, so it must not
      // keep occupying the ready page as if the file still waits.
      setResult(null);
      setNotices((previous) => {
        const next: Record<string, SaveNotice> = {};
        for (const [itemId, notice] of Object.entries(previous)) {
          if (notice.kind !== "success") next[itemId] = notice;
        }
        return next;
      });
      setPreparationNotice((previous) =>
        previous?.kind === "success" ? null : previous,
      );
    }
    // The visible file itself is anchored by durable itemId, never by array
    // position, so no re-indexing is needed when a newer summary arrives.
  }

  // ---- confirmation binding -----------------------------------------
  /** A durable Worker stage of this preparation is still running. */
  const preparationStatusRunning =
    preparation !== undefined &&
    ["queued", "running", "waiting_stability", "analyzing"].includes(
      preparation.status,
    );
  const selectionOverlapsAdmitted = (preview?.items ?? []).some(
    (item) =>
      admittedItemIds.has(item.itemId) &&
      !excluded.has(item.itemId) &&
      executableIds.includes(item.itemId),
  );
  /**
   * Items of the displayed summary that the backend no longer treats as
   * plan-affecting inputs.  A first analysis can publish blocked items beside
   * ready siblings; that makes the aggregate non-current without any newer
   * plan existing.
   */
  const stalePlanItemCount =
    preview?.items.filter((item) => !item.current).length ?? 0;
  /** Only a different latest durable plan proves this summary was superseded. */
  const previewSupersededByNewerPlan =
    preview !== undefined &&
    intent?.latestPlan != null &&
    intent.latestPlan.previewId !== preview.previewId;
  const canRefreshContinuedSubset = canRefreshManualOrganizeSubset({
    continuedSubset,
    preparation,
    preview,
    preparationStatusRunning,
    previewSupersededByNewerPlan,
    executionHistoryReading,
    hasRetainedConfirmation,
    stalePlanItemCount,
    executableIds,
    admittedItemIds,
  });
  const {
    selectionKey,
    effectiveAllowOverwrite,
    effectiveAllowSourceCleanup,
    requiresOverwrite,
    requiresCleanup,
    executeDisabled,
    summaryConfirmationBlocker,
    confirmationBlocker,
    filesConfirmableCount,
  } = getManualOrganizeConfirmation({
    preview,
    preparation: {
      ended: organizeFlowEnded,
      running: preparationStatusRunning,
      action: preparation?.actions.prepare,
    },
    summary: {
      reading: previewQuery.isFetching,
      superseded: previewSupersededByNewerPlan,
      staleItemCount: stalePlanItemCount,
      historyAvailable: executionHistoryAvailable,
      historyReading: executionHistoryReading,
      files: filesHost
        ? {
            livePending: livePendingCount,
            settledStale: staleSettledCount,
          }
        : null,
    },
    subset: {
      pending: subset.pending,
      refreshing: subset.refreshing,
      copy: subset.notice,
      selectedCount: subset.session?.selected.length ?? null,
    },
    submitting: executePending || openingTaskDetail,
    hasRetainedConfirmation: hasRetainedConfirmation,
    selection: {
      itemIds: activeSelection,
      authorizationKey: confirmationSelectionKey,
      allowOverwrite,
      allowSourceCleanup,
    },
    filesReadyCount,
  });
  /** A settled-only stale summary may be refreshed by its original preparation. */
  const filesReanalysisEligible =
    filesHost &&
    preview !== undefined &&
    !organizeFlowEnded &&
    !preparationStatusRunning &&
    preview.current === false &&
    livePendingCount === 0 &&
    staleLiveCount === 0 &&
    staleSettledCount > 0 &&
    preparation?.actions.prepare.available === true;

  const { sourceCancelNeedsRead, sourceCancelPending, cancelSourceTask } =
    useManualOrganizeSourceCancel({
      token,
      taskId: filesOrganizeTaskId,
      setResult,
      onRecorded: () => commitClose(),
    });
  const {
    decisionDrafts,
    decisionStatuses,
    clearDecisionDrafts,
    renderRecovery,
  } = useManualOrganizeNativeDecision({
    token,
    filesHost,
    preview,
    linkedPreviewId: preparation?.previewId,
    preparationQuery,
    intentQuery,
    previewQuery,
    markDraftEdited: () => {
      fileDraftRevision.current += 1;
    },
    setFilesDecisionReturn,
    setNotices,
    beginFilesDecisionReturn: (itemId, savedChoice, savedKind) =>
      beginFilesDecisionReturn(itemId, savedChoice, savedKind),
    beginFilesDecisionSettle,
    recordFilesDecisionSettled,
  });

  const closeLocked =
    (session.phase === "submitting" && !checkingOriginalRequest) ||
    saveMutation.isPending ||
    executePending ||
    sourceCancelPending ||
    openingTaskDetail;
  // A terminal read can replace the decision panel before its request callback
  // clears the draft. Only suppress the draft for that exact durable TaskItem.
  const settledTaskItemIds = new Set(
    filesOverviewRows.flatMap((row) =>
      row.settled === null ? [] : [row.settled.taskItemId],
    ),
  );
  const hasUnsavedDecisionDrafts = Object.entries(decisionDrafts).some(
    ([taskItemId, draft]) => draft.dirty && !settledTaskItemIds.has(taskItemId),
  );
  const hasUnsavedDrafts =
    Object.keys(drafts).length > 0 || hasUnsavedDecisionDrafts;

  const {
    layerRef,
    closing,
    handoff,
    attemptClose,
    commitClose,
    allowNavigation,
  } = useManualOrganizeDialogExit({
    filesHost,
    closeLocked,
    hasUnsavedDrafts,
    fallbackFocusId,
    onClose,
    discardDrafts: () => {
      setDrafts({});
      clearDecisionDrafts();
    },
  });
  const handleHandoff = useManualOrganizeTaskHandoff({
    token,
    filesHost,
    layerRef,
    onOpening: () => setOpeningTaskDetail(true),
    onHandoff: (taskId) => {
      refreshRetained();
      allowNavigation();
      onHandoff(taskId);
    },
  });

  useManualOrganizePreparationPolling({
    preparation,
    organizeFlowEnded,
    preparationEnteredReview,
    preparationHandoffReadFailed,
    workerCheckRequired: preparationRead.workerCheckRequired,
    preparationPlanExpected: preparationRead.preparationPlanExpected,
    primaryLimitAwaitingSettlement:
      preparationRead.primaryLimitAwaitingSettlement,
    subsetRefreshPolling: subset.polling,
    refetchPreparation: preparationQuery.refetch,
  });

  // ---- helpers --------------------------------------------------------
  // The page derives from the durable item anchor whenever the item is still
  // in the summary; only a first entry (or a vanished item) falls back to the
  // stored position.
  const anchoredPosition =
    anchorItemId === null
      ? -1
      : items.findIndex((item) => item.itemId === anchorItemId);
  const pageInfo =
    anchoredPosition >= 0
      ? anchoredPosition
      : items.length === 0
        ? 0
        : Math.max(0, Math.min(index, items.length - 1));
  const filesReturningToSameFile =
    filesHost &&
    filesRecordDetail === null &&
    !filesOverviewVisible &&
    step === "review" &&
    filesDecisionReturn !== null &&
    filesDecisionReturn.itemId === anchorItemId;
  // Only the old file identity may be carried over a read gap. The unread
  // plan never inherits the old plan's selections or confirmation authority.
  const filesSummaryReadback =
    filesReturningToSameFile && preview === undefined && !organizeFlowEnded
      ? filesDecisionReturn
      : null;
  const filesAnalysisArrivalView =
    filesAnalysisArrival !== null &&
    filesReturningToSameFile &&
    !organizeFlowEnded &&
    filesAnalysisArrival.decision === filesDecisionReturn &&
    filesAnalysisArrival.previewId === preview?.previewId
      ? filesAnalysisArrival
      : null;
  // Adopt the durable anchor as soon as items exist (first entry), and
  // re-adopt once when a newer summary no longer contains it, so a later
  // reorder can never fall back to a stale array position.
  if (
    items.length > 0 &&
    anchoredPosition < 0 &&
    !filesReturningToSameFile &&
    !subsetEntryPending &&
    (enteringSubset?.size ?? 0) === 0
  ) {
    const fallback = items[pageInfo];
    if (fallback !== undefined && fallback.itemId !== anchorItemId) {
      setAnchorItemId(fallback.itemId);
    }
  }
  /** One browse-only page move: it saves nothing and runs no analysis. */
  const goTo = (
    position: number,
    itemIds: readonly string[] = items.map((item) => item.itemId),
  ) => {
    clearAnalysisReadback();
    setFilesDecisionReturn(null);
    const clamped = Math.max(
      0,
      Math.min(position, Math.max(itemIds.length - 1, 0)),
    );
    setIndex(clamped);
    setAnchorItemId(itemIds[clamped] ?? null);
  };
  const currentItem = items[pageInfo];
  const currentItemId = currentItem?.itemId ?? null;
  const currentIntentItem: OrganizeIntentItemModel | undefined =
    intent?.items.find((item) => item.itemId === currentItemId);
  const currentDraft =
    currentItemId === null ? undefined : drafts[currentItemId];
  const currentNotice =
    currentItemId === null ? undefined : notices[currentItemId];
  const currentAnalysisReadback =
    analysisReadback?.itemId === currentItemId ? analysisReadback : null;
  const isExecutable =
    currentItemId !== null &&
    executableIds.includes(currentItemId) &&
    !admittedItemIds.has(currentItemId) &&
    !continuedSubset?.completed.some((item) => item.itemId === currentItemId) &&
    !organizeFlowEnded;
  const isIncluded =
    currentItemId !== null && isExecutable && !excluded.has(currentItemId);
  const currentProblemItemId = currentItem?.problemTaskItemId ?? null;
  const currentDecisionStatus =
    currentProblemItemId === null
      ? null
      : (decisionStatuses[currentProblemItemId] ?? null);
  const filesReviewingDecision =
    filesHost &&
    filesRecordDetail === null &&
    !filesOverviewVisible &&
    step === "review" &&
    !organizeFlowEnded;
  const filesNativeAnalysis =
    filesReviewingDecision &&
    !isExecutable &&
    currentDecisionStatus !== null &&
    currentDecisionStatus !== "decision_required";
  const filesCorrectionStarting =
    filesReturningToSameFile &&
    saveMutation.isPending &&
    filesCorrectionRequest?.itemId === anchorItemId
      ? filesCorrectionRequest
      : null;
  const filesCorrectionWaiting =
    filesReviewingDecision &&
    currentProblemItemId === null &&
    (filesCorrectionStarting !== null ||
      currentAnalysisReadback?.phase === "awaiting" ||
      (currentNotice?.acceptedAnalysis !== undefined &&
        currentNotice.acceptedAnalysis.previewId === preview?.previewId));
  const filesReanalysisView = filesNativeAnalysis || filesCorrectionWaiting;
  const recognitionOptions = (intent?.options.recognitionTypes ?? []).filter(
    (value) => value.enabled,
  );
  const savedRecognitionId = currentIntentItem?.choice.recognitionTypeId ?? "";
  const draftRecognitionId =
    currentDraft?.recognitionTypeId ?? savedRecognitionId;
  const savedMetadataKey =
    currentIntentItem === undefined ||
    currentIntentItem.choice.metadata === null
      ? ""
      : metadataKey(currentIntentItem.choice.metadata);
  const draftMetadataKey = currentDraft?.metadataKey ?? savedMetadataKey;
  const draftDirty =
    currentItemId !== null &&
    (draftRecognitionId !== savedRecognitionId ||
      draftMetadataKey !== savedMetadataKey);
  const currentDecisionDraftDirty =
    currentItem?.problemTaskItemId != null &&
    decisionDrafts[currentItem.problemTaskItemId]?.dirty === true;
  const selectedRecognition = recognitionOptions.find(
    (value) => value.id === draftRecognitionId,
  );
  const mappingComplete =
    selectedRecognition !== undefined &&
    selectedRecognition.namingPolicyId !== null &&
    selectedRecognition.classificationPolicyId !== null &&
    selectedRecognition.organizePolicyId !== null;
  const currentCorrectionSaveDisabled =
    saveMutation.isPending ||
    currentAnalysisReadback !== null ||
    preparationStatusRunning ||
    (!draftDirty && currentNotice?.retryAnalysis !== true) ||
    (draftDirty &&
      draftMetadataKey !== "" &&
      currentIntentItem !== undefined &&
      currentIntentItem.allowedMetadataIdentities.every(
        (value) => metadataKey(value) !== draftMetadataKey,
      ));
  const submitCurrentCorrection = (itemId: string) => {
    saveMutation.mutate({
      itemId,
      onlyAnalysis: currentNotice?.retryAnalysis === true && !draftDirty,
    });
  };

  /**
   * Capture the exact item read-back that existed when this analysis was
   * accepted. Only that item's own newer durable facts may complete it; an
   * accepted request or any sibling summary cannot.
   */
  const decisionBaselineFor = (
    item: ManualPreviewItemModel,
    savedChoice?: string,
    savedKind?: TaskItemDecisionKind,
  ): DecisionReturn | null => {
    if (preview === undefined) return null;
    return {
      itemId: item.itemId,
      filename: item.sourceFilename ?? item.itemId,
      source: filesHost
        ? filesSourceLocation(item, resourceLibraries).text.replace(
            /^来源 /,
            "",
          )
        : `${item.sourceStorageId ?? "—"}:${item.sourcePath ?? "—"}`,
      pageLabel: `第 ${pageInfo + 1} / ${items.length} 个文件`,
      pagePosition: pageInfo,
      pageItemIds: items.map((value) => value.itemId),
      savedChoice,
      previewId: preview.previewId,
      signature: previewItemResultSignature(item),
      problem: savedKind ?? previewItemProblemKind(item, !filesHost),
      displayProblem: savedKind ?? previewItemProblemKind(item),
      draftRevision: fileDraftRevision.current,
    };
  };
  const beginFilesDecisionReturn = (
    itemId: string,
    savedChoice?: string,
    savedKind?: TaskItemDecisionKind,
  ) => {
    const item = items.find((value) => value.itemId === itemId);
    const baseline =
      item === undefined
        ? null
        : decisionBaselineFor(item, savedChoice, savedKind);
    if (baseline !== null)
      setFilesDecisionReturn({ ...baseline, analysisPhase: "starting" });
  };
  const openFilesOverviewItem = (itemId: string) => {
    clearAnalysisReadback();
    const position = items.findIndex((item) => item.itemId === itemId);
    if (position < 0) return;
    setIndex(position);
    setAnchorItemId(itemId);
    setFilesRecordDetail(null);
    setStep("review");
    setFilesOverviewVisible(false);
    setFilesOverviewNotice(null);
  };

  const openFilesOverviewRecord = (taskItemId: string) => {
    const record = filesSettledRecords.find(
      (value) => value.taskItemId === taskItemId,
    );
    if (record === undefined) return;
    clearAnalysisReadback();
    setFilesRecordDetail(record);
    setStep("review");
    setFilesOverviewVisible(false);
    setFilesOverviewNotice(null);
  };

  const returnToFilesOverview = () => {
    clearAnalysisReadback();
    const record = filesRecordDetail;
    setFilesRecordDetail(null);
    setStep("review");
    setFilesOverviewVisible(true);
    setFilesDecisionReturn(null);
    setFilesOverviewFocus(
      record !== null
        ? { kind: "item", itemId: `record:${record.taskItemId}` }
        : currentItemId === null
          ? { kind: "heading" }
          : { kind: "item", itemId: currentItemId },
    );
  };

  useManualOrganizeSettledReturn({
    filesHost,
    filesOverviewVisible,
    step,
    currentItemId,
    items,
    fileDraftRevisionRef: fileDraftRevision,
    decisionSettlement,
    clearAnalysisReadback,
    setFilesDecisionReturn,
    setFilesOverviewNotice,
    setFilesOverviewFocus,
    setFilesOverviewVisible,
    setStep,
  });
  useManualOrganizeAnalysisReturn({
    filesHost,
    step,
    currentItemId,
    items,
    executableIds,
    preview,
    linkedPreviewId: preparation?.previewId,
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
  });

  const overviewHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const overviewListRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!filesHost || !filesOverviewVisible || filesOverviewFocus === null) {
      return;
    }
    if (filesOverviewFocus.kind === "item") {
      const buttons =
        overviewListRef.current?.querySelectorAll<HTMLButtonElement>(
          "[data-organize-overview-item]",
        ) ?? [];
      const target = [...buttons].find(
        (button) =>
          button.dataset.organizeOverviewItem === filesOverviewFocus.itemId,
      );
      target?.focus();
      target?.scrollIntoView?.({ block: "nearest" });
    } else {
      overviewHeadingRef.current?.focus();
    }
    // The focus request is consumed once by this layout boundary.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFilesOverviewFocus(null);
  }, [filesHost, filesOverviewFocus, filesOverviewVisible]);

  const patchDraft = (patch: Partial<FileDraft>) => {
    if (currentItemId === null) return;
    fileDraftRevision.current += 1;
    setFilesDecisionReturn(null);
    clearAnalysisReadback();
    setDrafts((previous) => ({
      ...previous,
      [currentItemId]: {
        recognitionTypeId:
          patch.recognitionTypeId ??
          previous[currentItemId]?.recognitionTypeId ??
          savedRecognitionId,
        metadataKey:
          patch.metadataKey ??
          previous[currentItemId]?.metadataKey ??
          savedMetadataKey,
      },
    }));
  };

  const {
    preparationContent,
    preparationNoticeContent,
    preparationSummaryReadFailed,
    preparationTerminalFirstScreen,
    preparationScopeSummary,
    preparationStep,
    preparationStatusView,
    preparationWorkerBlocking,
    showSubmittingFeedback,
    holdPlanReadingFeedback,
    firstPlanPreparationView,
  } = useManualOrganizePreparationView({
    filesHost,
    submitting: session.phase === "submitting" ? session : null,
    initialFilesSubmission,
    submittingFeedback,
    checkingOriginalRequest: checkingOriginalRequest,
    preparation,
    preparationUnavailable,
    preparationEnteredReview,
    preparationStartedFull: preparationRead.preparationStartedFull,
    preparationObservedLive: preparationRead.preparationObservedLive,
    preparationTwoStep: preparationRead.preparationTwoStep,
    preparationPlanExpected: preparationRead.preparationPlanExpected,
    preparationPlanObserved,
    preparationHandoffReadFailed,
    retryPreparationHandoff,
    preparationSourceReadIncomplete,
    organizeFlowEnded,
    workerCheckRequired: preparationRead.workerCheckRequired,
    workerReadFailed: preparationRead.workerReadFailed,
    primaryLimitStopped: preparationRead.primaryLimitStopped,
    primaryLimitAwaitingSettlement:
      preparationRead.primaryLimitAwaitingSettlement,
    summaryExpected: summaryPreviewId !== "",
    hasPreview: preview !== undefined,
    previewReadFailed: previewQuery.isError || previewQuery.data?.ok === false,
    hasSubsetRefresh: subset.session !== null,
    readingFileSummary: filesSummaryReadback !== null,
    resourceLibraries: resourceLibraries,
    preparationNotice,
    preparationQuery,
    analysisPending: saveMutation.isPending,
    requestingAnalysis: saveMutation.variables?.onlyAnalysis === true,
    requestAnalysis: () =>
      saveMutation.mutate({ itemId: "", onlyAnalysis: true }),
  });

  /** The original preparation's advertised re-analysis, used only when the
   *  persisted plan is stale because its remaining unresolved rows are settled. */
  const filesReanalysisAction = () =>
    filesReanalysisEligible ? (
      <div className="mf-actions mf-organize-reanalysis-action">
        <Button
          type="button"
          variant="secondary"
          disabled={saveMutation.isPending}
          onClick={() =>
            saveMutation.mutate({ itemId: "", onlyAnalysis: true })
          }
        >
          {saveMutation.isPending && saveMutation.variables?.itemId === ""
            ? "正在请求分析…"
            : "重新分析同一准备"}
        </Button>
        <span className="mf-dashboard-meta">
          只重新运行零变更分析；不执行任何整理。
        </span>
      </div>
    ) : null;

  const renderSourceReadFindings = (labelText: string) =>
    preparationSourceReadIncomplete && preparation !== undefined ? (
      <details className="mf-organize-overview-refused">
        <summary>
          {labelText} · {preparation.progress.errorEntries} 项
        </summary>
        {preparation.progress.findings
          .filter((finding) => finding.kind === "error")
          .map((finding) => (
            <p key={finding.path} className="mf-exact-identity">
              {finding.path} · {label(REASON_LABELS, finding.reason)}
            </p>
          ))}
        <p>未能读取来源，该范围未进入计划。其余已核对的文件仍可确认。</p>
      </details>
    ) : null;

  const renderFilesOverviewRow = (
    row: FilesOverviewRow,
    omitted = false,
    reanalyzing = false,
  ) => (
    <ManualOrganizeFilesOverviewRow
      key={`overview-${row.key}`}
      row={row}
      omitted={omitted}
      reanalyzing={reanalyzing}
      taskFact={
        row.item === null ? undefined : filesTaskItemFacts.get(row.item.itemId)
      }
      organizeTaskId={filesOrganizeTaskId}
      organizeFlowEnded={organizeFlowEnded}
      onOpenItem={openFilesOverviewItem}
      onOpenRecord={openFilesOverviewRecord}
    />
  );

  const renderFilesOverview = () =>
    preview === undefined ? null : (
      <ManualOrganizeOverview
        preview={preview}
        rows={filesOverviewRows}
        confirmableCount={filesConfirmableCount}
        renderRow={(row, reanalyzing) =>
          renderFilesOverviewRow(row, false, reanalyzing)
        }
        selection={preparation?.selection}
        notice={filesOverviewNotice}
        blocker={filesSettledOverview ? null : confirmationBlocker}
        rangeReanalysisPending={rangeReanalysisPending}
        preparationStatusRunning={preparationStatusRunning}
        previewSupersededByNewerPlan={previewSupersededByNewerPlan}
        previewReadFailed={previewQuery.data?.ok === false}
        readingPreview={previewQuery.isFetching}
        onReadPreview={() => void previewQuery.refetch()}
        records={{
          taskId: filesOrganizeTaskId,
          unreadable: filesSettledRecordsUnreadable,
          truncated: filesSettledRecordsTruncated,
          reading: filesSettledRecordsFetching,
          onRead: rereadFilesSettledRecords,
        }}
        overviewHeadingRef={overviewHeadingRef}
        overviewListRef={overviewListRef}
        sourceReadFindings={renderSourceReadFindings("查看读取失败条目")}
        reanalysisAction={filesReanalysisAction()}
      />
    );

  const renderReview = () => (
    <ManualOrganizeFileReview
      item={currentItem}
      pageInfo={pageInfo}
      itemCount={items.length}
      filesHost={filesHost}
      organizeFlowEnded={organizeFlowEnded}
      organizeTaskId={filesOrganizeTaskId}
      settledDecision={
        currentItem === undefined ? null : filesSettledDecisionFor(currentItem)
      }
      filesDecisionReturn={filesDecisionReturn}
      filesReanalysisView={filesReanalysisView}
      filesCorrectionWaiting={filesCorrectionWaiting}
      filesCorrectionStarting={filesCorrectionStarting}
      resourceLibraries={resourceLibraries}
      mediaLibraries={mediaLibraries}
      currentIntentItem={currentIntentItem}
      recognitionTypes={intent?.options.recognitionTypes}
      draft={{
        recognitionTypeId: draftRecognitionId,
        metadataKey: draftMetadataKey,
        dirty: draftDirty,
        nativeDirty: currentDecisionDraftDirty,
        notice: currentNotice,
        itemAnalysisReadback: currentAnalysisReadback,
        saving: saveMutation.isPending,
        saveDisabled: currentCorrectionSaveDisabled,
        recognitionOptions,
        mappingComplete,
        onChange: patchDraft,
        onSave: submitCurrentCorrection,
        onRead: retryAnalysisReadback,
      }}
      inclusion={{
        admitted: currentItemId !== null && admittedItemIds.has(currentItemId),
        executableCandidate:
          currentItemId !== null && executableIds.includes(currentItemId),
        included: isIncluded,
        executable: isExecutable,
        continuingSubset: continuedSubset !== null,
        decisionStatus: currentDecisionStatus,
        onChange: (itemId, included) => {
          setExcluded((previous) => {
            const next = new Set(previous);
            if (included) next.delete(itemId);
            else next.add(itemId);
            return next;
          });
          setConfirmationSelectionKey(null);
        },
      }}
      renderRecovery={renderRecovery}
    />
  );

  const confirmationInProgress =
    filesHost && step === "confirm" && (executePending || openingTaskDetail);
  const renderConfirm = () => (
    <ManualOrganizeConfirmationReview
      preview={preview}
      confirmationInProgress={confirmationInProgress}
      submittedItemIds={submittedItemIds}
      activeSelection={activeSelection}
      items={items}
      completedItems={continuedSubset?.completed ?? []}
      filesOverviewRows={filesOverviewRows}
      renderFilesOverviewRow={renderFilesOverviewRow}
      latestRetained={latestRetained}
      retainedPlan={retainedPlan}
      latestWatchState={latestWatchState}
      canResubmitRetained={canResubmitRetained}
      confirmationRejection={confirmationRejection}
      permissionReadResult={permissionReadResult}
      summaryConfirmationBlocker={summaryConfirmationBlocker}
      subsetRefreshPending={subset.pending}
      refreshBlocked={
        subset.refused || subset.readFailed || subset.analysisStopped
      }
      stalePreview={{
        superseded: previewSupersededByNewerPlan,
        itemCount: stalePlanItemCount,
        files: filesHost
          ? { pendingCount: livePendingCount, settledCount: staleSettledCount }
          : null,
      }}
      filesResourceLibraries={resourceLibraries}
      filesMediaLibraries={mediaLibraries}
      refusedEntries={preparation?.selection.refused ?? []}
      sourceReadFindings={renderSourceReadFindings("计划之外 · 来源读取失败")}
      reanalysisAction={filesReanalysisAction()}
      selectionOverlapsAdmitted={selectionOverlapsAdmitted}
      requiresOverwrite={requiresOverwrite}
      effectiveAllowOverwrite={effectiveAllowOverwrite}
      requiresCleanup={requiresCleanup}
      effectiveAllowSourceCleanup={effectiveAllowSourceCleanup}
      onAllowOverwrite={(checked) => {
        setAllowOverwrite(checked);
        setConfirmationSelectionKey(selectionKey);
      }}
      onAllowSourceCleanup={(checked) => {
        setAllowSourceCleanup(checked);
        setConfirmationSelectionKey(selectionKey);
      }}
      result={result}
    />
  );

  // Once the choice is saved, one snapshot owns the visible analysis stage.
  // The request session lives outside the paged form, so it can finish or
  // reconcile a refusal even while only this analysis card is mounted.
  const analysisReadbackFile = organizeFlowEnded
    ? null
    : (filesAnalysisArrivalView?.decision ??
      (filesReturningToSameFile && filesDecisionReturn?.analysisPhase
        ? filesDecisionReturn
        : filesSummaryReadback));
  const analysisPagePosition = analysisReadbackFile?.pagePosition ?? pageInfo;
  const analysisPageItemIds =
    analysisReadbackFile?.pageItemIds ?? items.map((item) => item.itemId);
  const showAnalysisArrival =
    analysisReadbackFile !== null &&
    !preparationSummaryReadFailed &&
    analysisReadbackFile.analysisPhase !== "unknown" &&
    analysisReadbackFile.analysisPhase !== "refused";
  const reviewFile = analysisReadbackFile?.itemId ?? currentItemId ?? "";
  const handoffPending = !filesHost && (executePending || openingTaskDetail);
  const stageTransitionKey = confirmationInProgress
    ? "confirm"
    : handoffPending
      ? "handoff"
      : firstPlanPreparationView && analysisReadbackFile === null
        ? `preparation:${preparationStep ?? preparationStatusView?.title ?? "loading"}`
        : organizeFlowEnded && !filesSettledOverview
          ? "ended"
          : filesRecordDetail !== null
            ? `record:${filesRecordDetail.taskItemId}`
            : filesHost && filesOverviewVisible
              ? "overview"
              : step === "confirm"
                ? "confirm"
                : `review:${reviewFile}${filesReanalysisView || analysisReadbackFile !== null ? ":analysis" : ""}`;
  const stageRef = useManualOrganizeStage(filesHost, stageTransitionKey);

  const renderBody = () =>
    confirmationInProgress && preview !== undefined ? (
      renderConfirm()
    ) : session.phase === "submitting" ||
      showSubmittingFeedback ||
      holdPlanReadingFeedback ||
      (subset.session === null &&
        analysisReadbackFile === null &&
        (preparationUnavailable || preparation === undefined)) ? (
      preparationContent
    ) : filesSettledOverview ? (
      filesRecordDetail !== null ? (
        <ManualOrganizeRecordDetail record={filesRecordDetail} />
      ) : filesOverviewVisible ? (
        renderFilesOverview()
      ) : (
        renderReview()
      )
    ) : organizeFlowEnded ? (
      preparationContent
    ) : filesRecordDetail !== null ? (
      <ManualOrganizeRecordDetail record={filesRecordDetail} />
    ) : analysisReadbackFile !== null ? (
      <ManualOrganizeAnalysisReadback
        file={analysisReadbackFile}
        summaryReadFailed={preparationSummaryReadFailed}
        summaryReading={previewQuery.isFetching}
        readUnavailable={analysisReadback?.phase === "unreadable"}
        savedChoice={
          analysisReadbackFile.savedChoice ??
          filesCorrectionStarting?.savedChoice ??
          notices[analysisReadbackFile.itemId]?.acceptedAnalysis?.savedChoice
        }
        onReadSummary={() => void previewQuery.refetch()}
      />
    ) : subsetEntryPending && !firstPlanPreparationView ? (
      <FilesStatusCard
        tag="正在读取方案"
        title="正在读取已生成的方案"
        copy="正在核对同一任务中哪些文件仍未提交。"
        busy
      />
    ) : firstPlanPreparationView || preview === undefined ? (
      preparationContent
    ) : (
      <>
        {!rangeReanalysisPending && preparationNoticeContent}
        {preparationStatusRunning &&
        !filesReanalysisView &&
        !rangeReanalysisPending &&
        !subset.pending ? (
          <StatusBanner variant="info" title="正在重新分析,当前方案不可确认">
            <p role="status">
              {label(PREPARATION_STATUS_LABELS, preparation?.status ?? "")};
              新的精确方案就绪前,下面的内容只供核对,不能确认执行。
              翻页与查看不会保存决定,也不会修改文件。
            </p>
          </StatusBanner>
        ) : null}
        {continuedSubset === null &&
        executionHistoryAvailable &&
        admittedItemIds.size > 0 ? (
          <StatusBanner variant="info" title="已有受理的兄弟项">
            <p>
              本准备中已有 {admittedItemIds.size}
              项被明确确认并进入执行;它们保留各自独立的进度与结果,不纳入本次确认,
              也不会被重放。
            </p>
          </StatusBanner>
        ) : null}
        <OrganizeHistoryReminder items={items} />
        {filesHost &&
        filesOverviewVisible &&
        preview !== undefined &&
        items.length > 0
          ? renderFilesOverview()
          : step === "review"
            ? renderReview()
            : renderConfirm()}
      </>
    );

  // ---- footer ---------------------------------------------------------
  // The first preparation has no per-file navigation or confirmation.
  const preparationOnlyFooter =
    !organizeFlowEnded &&
    analysisReadbackFile === null &&
    (preview === undefined ||
      items.length === 0 ||
      !preparationPlanObserved ||
      subsetEntryPending);
  const filesOverviewFooter =
    filesHost &&
    filesOverviewVisible &&
    !organizeFlowEnded &&
    preview !== undefined &&
    items.length > 0;
  /** The approved Files decision/per-file footer, distinct from overview. */
  const filesDecisionFooter =
    filesHost &&
    filesRecordDetail === null &&
    step === "review" &&
    !organizeFlowEnded &&
    !preparationOnlyFooter;
  const openBatchReview = () => {
    clearAnalysisReadback();
    setFilesOverviewNotice(null);
    setStep("confirm");
    setFilesOverviewVisible(false);
    if (canRefreshContinuedSubset && activeSelection.length > 0) {
      subset.refresh(preview, activeSelection);
    }
  };
  const retainedHasEditableSibling =
    latestRetained !== null &&
    items.some(
      (item) =>
        !latestRetained.submission.itemIds.includes(item.itemId) &&
        !admittedItemIds.has(item.itemId) &&
        filesSettledDecisionFor(item) === null,
    );
  const currentNativeProblem =
    currentItem !== undefined &&
    currentItem.problemTaskItemId !== null &&
    !organizeFlowEnded &&
    filesSettledDecisionFor(currentItem) === null;
  /**
   * The Files host owns one fixed save area for the current file. A native
   * decision form portals its own submit there; the lightweight correction
   * form renders the same submit/validation/retry facts here instead of in
   * the scrolling body.
   */
  const filesReviewCorrectionAction =
    filesHost &&
    step === "review" &&
    currentItem !== undefined &&
    !organizeFlowEnded &&
    !currentNativeProblem &&
    analysisReadbackFile === null &&
    !filesCorrectionWaiting &&
    previewItemTechnicalStage(currentItem) !== "metadata" &&
    filesSettledDecisionFor(currentItem) === null &&
    (draftDirty ||
      currentNotice?.retryAnalysis === true ||
      currentAnalysisReadback !== null) &&
    currentIntentItem !== undefined &&
    intent !== undefined;
  const preparationTerminalFirstScreenFooter =
    organizeFlowEnded && preparationTerminalFirstScreen;
  // The sole file's durable result can be visible before the Task-level read
  // catches up. Its results are already readable; don't offer a 0-item review
  // while waiting. Retained submissions and recoverable plans keep their
  // existing review action.
  const singleFileDecisionResult =
    filesOverviewFooter &&
    preparation?.primarySourceCount === 1 &&
    preview?.truncated === false &&
    filesOverviewRows.length === 1 &&
    filesOverviewRows[0]?.settled != null &&
    !preparationStatusRunning &&
    !filesReanalysisEligible &&
    latestRetained === null;
  const filesSettlementFooter =
    singleFileDecisionResult ||
    (filesSettledOverview && (filesOverviewVisible || step !== "review"));
  const reanalyzeCurrentRange = () => {
    if (filesHost && preview !== undefined) {
      setRangeReanalysisFrom(preview);
      returnToFilesOverview();
    }
    saveMutation.mutate({ itemId: "", onlyAnalysis: true });
  };
  const renderConfirmFooter = () => {
    let action: ManualOrganizeConfirmAction;
    let actionDisabled: boolean | undefined;
    let onAction: () => void;
    if (subset.readFailed && subset.session !== null) {
      action = "readSubset";
      actionDisabled =
        preparationQuery.isFetching ||
        previewQuery.isFetching ||
        subset.refreshing;
      onAction = subset.retryRead;
    } else if (subset.refused && canRefreshContinuedSubset) {
      action = "refreshSubset";
      actionDisabled = subset.refreshing;
      onAction = () => subset.refresh(preview, activeSelection);
    } else if (confirmationRejection === "stale") {
      if (preparation?.actions.prepare.available === true) {
        action = "reanalyze";
        actionDisabled = saveMutation.isPending;
        onAction = reanalyzeCurrentRange;
      } else {
        action = "readPlan";
        onAction = () => void previewQuery.refetch();
      }
    } else if (confirmationRejection === "permission") {
      action = "readPermission";
      actionDisabled = permissionReadPending;
      onAction = readPermission;
    } else {
      action = "submit";
      actionDisabled = executeDisabled || confirmationBlocker !== null;
      onAction = () =>
        submitCurrentConfirmation(
          activeSelection,
          requiresOverwrite && effectiveAllowOverwrite,
          requiresCleanup && effectiveAllowSourceCleanup,
        );
    }
    return (
      <ManualOrganizeConfirmFooter
        filesHost={filesHost}
        returnDisabled={
          confirmationInProgress ||
          openingTaskDetail ||
          (subset.pending && !subset.refused)
        }
        onReturn={
          filesHost
            ? returnToFilesOverview
            : () => {
                subset.clear();
                setStep("review");
              }
        }
        blocker={confirmationBlocker}
        showBlocker={!subset.pending && confirmationRejection === null}
        action={action}
        actionDisabled={actionDisabled}
        onAction={onAction}
        selectionCount={
          confirmationInProgress
            ? (submittedItemIds?.length ?? activeSelection.length)
            : activeSelection.length
        }
        submitting={confirmationInProgress}
      />
    );
  };
  const defaultFooter = filesSettlementFooter ? (
    <>
      {!filesOverviewVisible && (
        <Button
          type="button"
          variant="secondary"
          onClick={returnToFilesOverview}
        >
          返回整理概览
        </Button>
      )}
      <span className="mf-modal-footer-spacer" />
      <Button type="button" variant="secondary" onClick={attemptClose}>
        关闭
      </Button>
      {filesOverviewVisible && filesOrganizeTaskId !== null && (
        <Button
          type="button"
          disabled={openingTaskDetail}
          onClick={() => void handleHandoff(filesOrganizeTaskId, () => {})}
        >
          查看任务结果
        </Button>
      )}
    </>
  ) : preparationOnlyFooter ? (
    <ManualOrganizePreparationFooter
      filesHost={filesHost}
      onClose={attemptClose}
      closeLocked={closeLocked}
    />
  ) : filesOverviewFooter ? (
    <>
      <span className="mf-dashboard-meta mf-organize-overview-scope">
        {preparationScopeSummary}
      </span>
      <span className="mf-modal-footer-spacer" />
      <Button
        type="button"
        variant="secondary"
        disabled={closeLocked}
        onClick={attemptClose}
      >
        关闭
      </Button>
      <Button
        type="button"
        disabled={
          rangeReanalysisPending ||
          (latestRetained === null &&
            activeSelection.length === 0 &&
            preview?.current === true)
        }
        onClick={openBatchReview}
      >
        {latestRetained === null
          ? `整批复核 · ${rangeReanalysisPending ? 0 : activeSelection.length} 项`
          : "整批复核 · 核对原批次"}
      </Button>
    </>
  ) : filesRecordDetail !== null ? (
    <Button
      type="button"
      className="mf-organize-return-overview"
      variant="secondary"
      onClick={
        filesHost
          ? returnToFilesOverview
          : () => {
              setFilesRecordDetail(null);
              openBatchReview();
            }
      }
    >
      {filesHost ? "返回整理概览" : "返回整批复核"}
    </Button>
  ) : step === "review" && filesHost ? (
    <ManualOrganizeFilesReviewFooter
      position={analysisPagePosition}
      itemCount={analysisPageItemIds.length}
      onPage={(position) => goTo(position, analysisPageItemIds)}
      onReturn={returnToFilesOverview}
      analysisPhase={analysisReadbackFile?.analysisPhase}
      correctionPhase={currentAnalysisReadback?.phase}
      saving={saveMutation.isPending}
      saveDisabled={currentCorrectionSaveDisabled}
      retryDisabled={saveMutation.isPending || preparationStatusRunning}
      onRead={() => void retryAnalysisReadback()}
      onRetryAnalysis={() => {
        if (analysisReadbackFile !== null)
          saveMutation.mutate({
            itemId: analysisReadbackFile.itemId,
            onlyAnalysis: true,
          });
      }}
      onSave={
        filesReviewCorrectionAction && currentItemId !== null
          ? () => submitCurrentCorrection(currentItemId)
          : null
      }
    />
  ) : step === "review" ? (
    <ManualOrganizeContinuationReviewFooter
      position={pageInfo}
      itemCount={items.length}
      draftDirty={
        currentItemId !== null && (draftDirty || currentDecisionDraftDirty)
      }
      selectedCount={activeSelection.length}
      continuingSubset={continuedSubset !== null}
      closeLocked={closeLocked}
      onPage={(position) => goTo(position)}
      onClose={attemptClose}
      onReview={openBatchReview}
    />
  ) : step === "confirm" &&
    latestRetained !== null &&
    !confirmationInProgress ? (
    <ManualOrganizeRetainedFooter
      filesHost={filesHost}
      selectionCount={latestRetained.submission.itemIds.length}
      onReturn={
        retainedHasEditableSibling
          ? () => {
              if (filesHost) returnToFilesOverview();
              else setStep("review");
            }
          : null
      }
      onClose={attemptClose}
      onResubmit={canResubmitRetained ? resubmitRetained : null}
      check={
        latestWatchState?.phase !== "known" &&
        latestWatchState?.phase !== "not_equivalent"
          ? {
              disabled: latestWatchState === null || latestWatchState.reading,
              reading: latestWatchState?.reading === true,
              onRead: retryRetainedRead,
            }
          : null
      }
    />
  ) : step === "confirm" && confirmationRejection === "source" ? (
    <ManualOrganizeSourceChangedFooter
      filesHost={filesHost}
      needsRead={sourceCancelNeedsRead}
      pending={sourceCancelPending}
      disabled={filesOrganizeTaskId === null || sourceCancelPending}
      onAction={cancelSourceTask}
    />
  ) : (
    renderConfirmFooter()
  );
  const footer = confirmationInProgress ? (
    renderConfirmFooter()
  ) : checkingOriginalRequest ||
    ((preparationSummaryReadFailed || preparationWorkerBlocking) &&
      firstPlanPreparationView &&
      !organizeFlowEnded) ? (
    <ManualOrganizePreparationFooter
      filesHost={filesHost}
      onClose={attemptClose}
      recovery={{
        originalRequest: checkingOriginalRequest,
        workerBlocking: preparationWorkerBlocking,
        busy: preparationWorkerBlocking && preparationRead.workerReadPending,
        disabled: checkingOriginalRequest
          ? originalRequestRead.isFetching
          : preparationWorkerBlocking
            ? preparationRead.workerReadPending
            : previewQuery.isFetching,
        onRead: () => {
          if (checkingOriginalRequest) void originalRequestRead.refetch();
          else if (preparationWorkerBlocking) preparationRead.checkWorker();
          else void previewQuery.refetch();
        },
      }}
    />
  ) : preparationTerminalFirstScreenFooter ? (
    <ManualOrganizePreparationFooter
      filesHost={filesHost}
      onClose={attemptClose}
      closeLocked={closeLocked}
      terminal
    />
  ) : organizeFlowEnded && !filesSettledOverview ? (
    <>
      <span className="mf-modal-footer-spacer" />
      <Button type="button" variant="secondary" onClick={attemptClose}>
        {filesHost ? "返回文件页" : "关闭"}
      </Button>
      {filesHost && filesOrganizeTaskId !== null && (
        <Button
          type="button"
          disabled={openingTaskDetail}
          onClick={() => void handleHandoff(filesOrganizeTaskId, () => {})}
        >
          查看任务结果
        </Button>
      )}
    </>
  ) : (
    defaultFooter
  );

  return (
    <ManualOrganizeDialogShell
      filesHost={filesHost}
      layerRef={layerRef}
      closing={closing}
      handoff={handoff}
      closeLocked={closeLocked}
      attemptClose={attemptClose}
      filesDecisionFooter={filesDecisionFooter}
      footer={footer}
      handoffPending={handoffPending}
      openingTaskDetail={openingTaskDetail}
      stageRef={stageRef}
      showAnalysisArrival={showAnalysisArrival}
      taskReadNotice={taskReadNotice}
      description={
        filesHost &&
        !organizeFlowEnded &&
        (!firstPlanPreparationView || analysisReadbackFile !== null) &&
        !handoffPending
          ? "每次复核一个主文件及其关联附件。分析与翻页不会修改文件。确认后可在任务中心查看结果。"
          : null
      }
    >
      {handoffPending ? null : renderBody()}
    </ManualOrganizeDialogShell>
  );
}
