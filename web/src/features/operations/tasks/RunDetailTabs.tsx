/**
 * The task detail and records tabs share the selected run's URL state,
 * draft ownership, focus restoration, and read refresh on settlement.
 */

import type { RunDetailTab, RunDetailState } from "./run-detail-state";
import {
  type ReactNode,
  useRef,
  useEffect,
  useState,
  useLayoutEffect,
} from "react";
import type {
  RunProgress,
  RunDisposition,
  RunRecordKind,
} from "../../../entities/operations/run-detail";
import type { RunStatus } from "../../../entities/operations/run";
import {
  type RunProgressPhase,
  type RunFileResults,
  RunProgressCard,
  RunFileResultsCard,
} from "./RunProgressCards";
import { useAuthToken } from "../../../shared/api/auth-context";
import { useQueryClient } from "@tanstack/react-query";
import { useWorkspaceTabSwitch } from "../../../shared/ui/use-workspace-tab-switch";
import {
  runRecordsRangeOptions,
  runItemsQueryKey,
  runItemsRangeQueryKey,
  runRecordsQueryKey,
  runItemEvidenceQueryKey,
} from "./run-detail-query";
import type { TaskItemDecisionDraft } from "./TaskItemRecoveryPanel";
import { RunExportAction } from "./RunExportAction";
import { WorkspaceTabWait } from "../../../shared/ui/workspace-tab-wait";
import { RunItemsSection } from "./RunItemsSection";
import { RunRecordsSection } from "./RunRecordsSection";

export type { RunFileResults, RunProgressPhase } from "./RunProgressCards";

/** The visual tone shared by the status card and its badge. */
export type RunDetailStatusTone =
  "pending" | "running" | "attention" | "success" | "failure" | "neutral";

export function RunDetailToolbar({
  tab,
  onTabChange,
  detailTabRef,
  actions,
}: {
  readonly tab: RunDetailTab;
  readonly onTabChange: (tab: RunDetailTab) => void;
  readonly detailTabRef?: React.Ref<HTMLButtonElement>;
  readonly actions: ReactNode;
}) {
  return (
    <nav className="mf-run-tabs" aria-label="运行详情与操作记录">
      <button
        ref={detailTabRef}
        type="button"
        aria-current={tab === "detail" ? "page" : undefined}
        onClick={() => onTabChange("detail")}
      >
        任务详情
      </button>
      <button
        type="button"
        aria-current={tab === "records" ? "page" : undefined}
        onClick={() => onTabChange("records")}
      >
        操作记录
      </button>
      <div className="mf-run-tab-actions">{actions}</div>
    </nav>
  );
}

export interface RunDetailTabsProps {
  /** The exact canonical run identity from the overview read. */
  readonly runId: string;
  readonly progress: RunProgress | null;
  /** The durable flow status that gives the processed range its stage. */
  readonly status?: RunStatus;
  /** The exact confirmable subset of the waiting range, when it is readable. */
  readonly confirmableWaiting?: number | null;
  readonly remainingFilesReady?: boolean;
  /** The owner of the processed count while this flow has not executed the
   * waiting files: preparation/analysis or the confirmation boundary. */
  readonly progressPhase?: RunProgressPhase | null;
  readonly state: RunDetailState;
  readonly onStateChange: (
    next: Partial<RunDetailState>,
  ) => void | Promise<void>;
  readonly tabSwitchEnabled?: boolean;
  /** Poll the detail reads while the selected run is non-terminal. */
  readonly active: boolean;
  /** The status card tone derived from this exact run's durable facts. */
  readonly statusTone?: RunDetailStatusTone;
  /** Show the settled main-file count in the offline design's compact card. */
  readonly compactProgress?: boolean;
  /** The run's flow status/stage/problems, read before progress and results. */
  readonly flow?: ReactNode;
  /** The independent per-file outcome counts shown after the status card. */
  readonly results?: RunFileResults | null;
  /** Secondary run facts available from the records tab. */
  readonly facts?: ReactNode;
  /**
   * The backend-advertised task-level controls (continue, cancel). They share
   * the tab strip with the export action, so both tabs read the same actions
   * in the same place instead of duplicating or hiding them per tab.
   */
  readonly taskActions?: ReactNode;
}

export function RunDetailTabs({
  runId,
  progress,
  status,
  confirmableWaiting = null,
  remainingFilesReady = false,
  progressPhase = null,
  state,
  onStateChange,
  tabSwitchEnabled = true,
  active,
  statusTone = "neutral",
  compactProgress = false,
  flow,
  results,
  facts,
  taskActions,
}: RunDetailTabsProps) {
  const authToken = useAuthToken();
  const queryClient = useQueryClient();
  const tabSwitch = useWorkspaceTabSwitch<RunDetailTab>(tabSwitchEnabled);
  /** A filter change always starts from the first page: a cursor minted for
   * the previous filter state is never carried into a new one (the server
   * would refuse it anyway). */
  const changeItemStatus = (status: RunDisposition | null) => {
    onStateChange({
      itemStatus: status,
      itemCursor: null,
      itemDirection: "forward",
    });
  };
  const changeRecordKind = (kind: RunRecordKind | null) => {
    onStateChange({
      recordKind: kind,
      recordCursor: null,
      recordDirection: "forward",
    });
  };
  const changeTab = (tab: RunDetailTab) => {
    if (tab === state.tab) {
      tabSwitch.cancel();
      return;
    }
    let prepare: (() => Promise<unknown>) | undefined;
    if (tab === "records" && authToken !== null) {
      const options = runRecordsRangeOptions(authToken, {
        runId,
        kind: state.recordKind,
        cursor: state.recordCursor,
        active,
      });
      const cached = queryClient.getQueryState(options.queryKey);
      if (cached?.data === undefined || cached.isInvalidated) {
        prepare = () => queryClient.fetchInfiniteQuery(options);
      }
    }
    tabSwitch.switchTo(tab, prepare, async () => onStateChange({ tab }));
  };
  // The item page is scoped to the 任务详情 tab, but the flow settles from
  // the overview read shared by both tabs. Every visited item page/filter
  // under this run was read before settlement, so the terminal transition
  // cancels those in-flight reads and marks the whole run-items prefix stale.
  // The visible page still repeats its read in place; every hidden page reads
  // the post-terminal row when reopened instead of reusing its old cache.
  // The ref holds only the previous activity of this same run; page/filter
  // changes keep their own fresh read.
  const previousActivity = useRef({ runId, active });
  const { itemStatus, itemCursor, tab, evidenceItem } = state;
  useEffect(() => {
    const previous = previousActivity.current;
    previousActivity.current = { runId, active };
    if (previous.runId !== runId || !previous.active || active) {
      return;
    }
    const runItemsKey = [runItemsQueryKey, runId] as const;
    const pageKey = runItemsRangeQueryKey(authToken, {
      runId,
      status: itemStatus,
      cursor: itemCursor,
    });
    void queryClient.invalidateQueries({
      queryKey: [runRecordsQueryKey, runId],
    });
    // The overview may settle just before the evidence poll. Refresh the
    // visible file at the same boundary as its page and mark closed evidence
    // stale for the next open.
    void queryClient.invalidateQueries({
      queryKey: [runItemEvidenceQueryKey, runId],
      refetchType: "none",
    });
    if (tab === "detail" && evidenceItem !== null) {
      void queryClient.refetchQueries({
        queryKey: [runItemEvidenceQueryKey, runId, evidenceItem],
        exact: true,
      });
    }
    void (async () => {
      await queryClient.cancelQueries({ queryKey: runItemsKey });
      await queryClient.invalidateQueries({
        queryKey: runItemsKey,
        refetchType: "none",
      });
      if (tab === "detail") {
        await queryClient.refetchQueries({
          queryKey: pageKey,
          exact: true,
        });
      }
    })();
  }, [
    authToken,
    active,
    evidenceItem,
    itemCursor,
    itemStatus,
    queryClient,
    runId,
    tab,
  ]);
  const detailTabRef = useRef<HTMLButtonElement | null>(null);
  // Unsaved decision inputs belong to this exact run + item, not to the
  // filtered/paged list that happens to render the evidence right now.  The
  // list remounts on every filter/cursor change, so keeping the draft here is
  // what lets a title typed for the same file survive that move.
  const [evidenceDecisionDrafts, setEvidenceDecisionDrafts] = useState<
    Readonly<Record<string, TaskItemDecisionDraft>>
  >({});
  const updateEvidenceDecisionDraft = (
    itemId: string,
    draft: TaskItemDecisionDraft,
  ) => {
    setEvidenceDecisionDrafts((current) =>
      current[itemId] === draft ? current : { ...current, [itemId]: draft },
    );
  };
  const evidenceTriggerRef = useRef<HTMLElement | null>(null);
  const pendingEvidenceFocusRef = useRef<{
    readonly trigger: HTMLElement | null;
    readonly itemId: string;
    readonly scroller: HTMLElement | null;
    readonly scrollTop: number;
  } | null>(null);
  const inspectItem = (itemId: string | null) => {
    if (itemId !== null) {
      const activeElement = document.activeElement;
      evidenceTriggerRef.current =
        activeElement instanceof HTMLElement ? activeElement : null;
    } else if (state.evidenceItem !== null) {
      const scroller =
        detailTabRef.current?.closest<HTMLElement>(".mf-modal-body-scroll") ??
        null;
      pendingEvidenceFocusRef.current = {
        trigger: evidenceTriggerRef.current,
        itemId: state.evidenceItem,
        scroller,
        scrollTop: scroller?.scrollTop ?? 0,
      };
      evidenceTriggerRef.current = null;
    }
    onStateChange({
      evidenceItem: itemId,
      ...(itemId !== null ? { tab: "detail" as const } : {}),
    });
  };
  // Closing returns focus to the exact control that opened the evidence, or
  // to the same item's row when the original entry is gone. Collapsing a
  // long evidence block can shorten the scroll range. Restore the prior
  // reading position up to the new bottom before the browser paints.
  useLayoutEffect(() => {
    if (state.evidenceItem !== null) {
      return;
    }
    const pending = pendingEvidenceFocusRef.current;
    if (pending === null) {
      return;
    }
    pendingEvidenceFocusRef.current = null;
    const trigger =
      pending.trigger !== null && pending.trigger.isConnected
        ? pending.trigger
        : Array.from(
            pending.scroller?.querySelectorAll<HTMLButtonElement>(
              "button[data-evidence-item]",
            ) ?? [],
          ).find((button) => button.dataset["evidenceItem"] === pending.itemId);
    (trigger ?? detailTabRef.current)?.focus({ preventScroll: true });
    if (pending.scroller !== null) {
      pending.scroller.scrollTop = pending.scrollTop;
    }
  }, [state.evidenceItem]);

  return (
    <section className="mf-run-detail-tabs" aria-label="任务详情与操作记录">
      <RunDetailToolbar
        tab={state.tab}
        onTabChange={changeTab}
        detailTabRef={detailTabRef}
        actions={
          <>
            {taskActions}
            <RunExportAction runId={runId} progress={progress} />
          </>
        }
      />
      {state.tab === "detail" ? (
        <div className="mf-run-tab-panel">
          {tabSwitch.waiting === "records" && <WorkspaceTabWait />}
          <section
            className={`mf-run-status-card mf-run-status-card-${statusTone}${compactProgress ? " mf-run-status-card-compact" : ""}`}
            aria-label="状态与流程"
          >
            {flow}
            <RunProgressCard
              progress={progress}
              status={status}
              confirmableWaiting={confirmableWaiting}
              phase={progressPhase}
              compactProgress={compactProgress}
            />
          </section>
          <RunFileResultsCard
            results={results}
            progress={progress}
            active={active}
            taskFailed={status === "failed"}
            revealInPlace={evidenceItem !== null}
          />
          <RunItemsSection
            key={JSON.stringify([
              runId,
              state.itemStatus,
              state.itemCursor,
              authToken,
            ])}
            runId={runId}
            state={state}
            onStatusChange={changeItemStatus}
            onStateChange={onStateChange}
            onInspectItem={inspectItem}
            active={active}
            remainingFilesReady={remainingFilesReady}
            evidenceDecisionDrafts={evidenceDecisionDrafts}
            onEvidenceDecisionDraftChange={updateEvidenceDecisionDraft}
          />
        </div>
      ) : (
        <div className="mf-run-tab-panel">
          <RunRecordsSection
            runId={runId}
            state={state}
            onKindChange={changeRecordKind}
            onStateChange={onStateChange}
            active={active}
          />
          {facts}
        </div>
      )}
    </section>
  );
}
