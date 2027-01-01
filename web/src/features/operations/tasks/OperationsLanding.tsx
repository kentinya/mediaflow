/**
 * The unified `操作与任务` run inventory (Slice 42 RO-1/RO-2).
 *
 * The default full-width list stays mounted under the selected run's
 * detail card. Attention is the union of the four business problem types.
 * The view and exact selection live in the URL; continuation appends
 * server-owned batches without changing that address. All reads are
 * read-only and never replay a command.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useAuthToken } from "../../../shared/api/auth-context";
import { AuthorizedReadBoundary } from "../../../shared/auth/AuthorizedReadBoundary";
import { readAutomationReturnContext } from "../../../shared/navigation/automation-return";
import { useWorkspaceTabSwitch } from "../../../shared/ui/use-workspace-tab-switch";
import { ScrollRegion } from "../../../shared/ui/scroll-area";
import { PageHeader } from "../../../shared/ui/PageHeader";
import {
  PRIMARY_RUN_VIEWS,
  RUN_VIEW_LABELS,
  type PrimaryRunView,
} from "../../../entities/operations/run";
import {
  RUN_PAGE_LIMIT,
  runInventoryRangeOptions,
  runOverviewQueryKey,
  runOverviewQueryOptions,
  runProblemFilesRangeOptions,
} from "./run-query";
import { TaskItemRecoverySessionProvider } from "./task-item-recovery-session";
import {
  readRunDetailState,
  runDetailStateSearch,
  type RunDetailState,
} from "./run-detail-state";
import { runItemsQueryKey, runRecordsQueryKey } from "./run-detail-query";
import {
  canonicalOperationsListSearch,
  operationsLandingSearch,
  readOperationsReturnContext,
} from "../../../shared/navigation/operations-return";
import {
  OPERATIONS_DIALOG_KEY,
  OPERATIONS_ORGANIZE_DIALOG,
  readOperationsDialog,
  withoutOperationsDialog,
} from "../../../shared/navigation/operations-organize";
import { OrganizeContinuationHost } from "../organize/OrganizeContinuationCard";
import { ProblemInbox } from "./ProblemInbox";
import { RunDetailPanel } from "./RunDetailPanel";
import { RunInventoryList, runInventoryEntryId } from "./RunInventoryList";
import {
  readTaskCenterListLocation,
  taskCenterListSearch,
  taskCenterViewSearch,
} from "./task-center-list-location";
import { canShowRetainedRange } from "./task-center-range";
import { usePreparedTaskCenterEntry } from "./task-center-entry-read";
import {
  EMPTY_RUN_CONTROL_SESSION,
  type RunControlSession,
} from "./use-run-detail-lifecycle";
import { useTaskCenterOrganizeContinuation } from "./use-task-center-organize-continuation";
import "./task-center-list.css";
import "./task-center-detail.css";

export function OperationsLanding() {
  const token = useAuthToken();
  const queryClient = useQueryClient();
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const searchParams = useMemo(
    () => canonicalOperationsListSearch(rawSearch),
    [rawSearch],
  );
  const returnContext = readOperationsReturnContext(searchParams);
  const navigate = useNavigate();
  const listLocation = readTaskCenterListLocation(searchParams);
  const { view, selectedId, runPage, problemPage } = listLocation;
  const { cursor, direction } = runPage;
  const viewSwitch = useWorkspaceTabSwitch<PrimaryRunView>();
  // The one closed hosted-card marker. It names no preparation: the exact
  // discovery is read from the selected Task's own backend association below.
  const organizeDialogRequested =
    readOperationsDialog(searchParams) === OPERATIONS_ORGANIZE_DIALOG;
  // Per-run control sessions outlive the card: closing or switching away and
  // reopening the same run still reconciles the exact original control request
  // instead of offering an unknown-effect resubmission.
  const [controlSessions, setControlSessions] = useState<
    Readonly<Record<string, RunControlSession>>
  >({});
  const updateControlSession = useCallback(
    (runId: string, patch: Partial<RunControlSession>) => {
      setControlSessions((previous) => ({
        ...previous,
        [runId]: {
          ...(previous[runId] ?? EMPTY_RUN_CONTROL_SESSION),
          ...patch,
        },
      }));
    },
    [],
  );
  // The file rows visible when a problem file opens its exact detail. The
  // card returns to the invoking row while it is still present; when a live
  // problem read removed that row while the card was open, the nearest
  // remaining row is the next safe return target instead of the list heading.
  const problemReturnRows = useRef<readonly HTMLElement[]>([]);
  const rememberProblemReturn = (trigger: HTMLElement) => {
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>("[data-problem-file-row]"),
    );
    const index = rows.indexOf(trigger);
    problemReturnRows.current =
      index < 0
        ? [trigger]
        : [...rows.slice(index), ...rows.slice(0, index).reverse()];
  };
  const resolveProblemReturn = (): HTMLElement | null => {
    for (const candidate of problemReturnRows.current) {
      if (candidate.isConnected && candidate.closest("[inert]") === null) {
        return candidate;
      }
    }
    return null;
  };
  const problemSurface = view === "attention";
  const detailState = readRunDetailState(searchParams);
  useEffect(() => {
    if (returnContext !== null) {
      void navigate({
        to: "/operations",
        search: operationsLandingSearch(returnContext, null),
        replace: true,
      });
    } else if (searchParams !== rawSearch) {
      void navigate({
        to: "/operations",
        search: searchParams,
        replace: true,
        resetScroll: false,
      });
    }
  }, [navigate, rawSearch, returnContext, searchParams]);

  const preparedEntry = usePreparedTaskCenterEntry();
  const query = useInfiniteQuery({
    ...runInventoryRangeOptions(token, {
      view: view === "all" ? null : view,
      limit: RUN_PAGE_LIMIT,
      cursor: problemSurface ? null : cursor,
    }),
    refetchOnMount: problemSurface ? true : preparedEntry ? false : "always",
  });
  const problemQuery = useInfiniteQuery({
    ...runProblemFilesRangeOptions(
      token,
      { limit: RUN_PAGE_LIMIT, cursor: problemPage.cursor },
      problemSurface,
    ),
    refetchOnMount: "always",
  });
  const manualPaging = typeof IntersectionObserver !== "function";
  const listSearch = (runId?: string) =>
    taskCenterListSearch(listLocation, runId);

  /** Switch to one of the two first-level views, always from page one. */
  const selectView = (next: PrimaryRunView) => {
    if (next === view && viewSwitch.pending !== null) {
      viewSwitch.cancel();
      return;
    }
    const runs = runInventoryRangeOptions(token, {
      view: null,
      limit: RUN_PAGE_LIMIT,
      cursor: null,
    });
    const problems = runProblemFilesRangeOptions(
      token,
      { limit: RUN_PAGE_LIMIT, cursor: null },
      true,
    );
    const targetKey = next === "attention" ? problems.queryKey : runs.queryKey;
    const prepare =
      token !== null &&
      next !== view &&
      queryClient.getQueryData(targetKey) === undefined
        ? () =>
            next === "attention"
              ? queryClient.fetchInfiniteQuery(problems)
              : queryClient.fetchInfiniteQuery(runs)
        : undefined;
    viewSwitch.switchTo(next, prepare, () =>
      navigate({
        to: "/operations",
        search: taskCenterViewSearch(next),
        replace: true,
      }),
    );
  };

  const selectRun = (runId: string) => {
    if (viewSwitch.pending !== null) viewSwitch.cancel();
    // A pushed history entry carrying the full list state: browser Back
    // after selecting returns to this exact list entry instead of leaving
    // the route, and closing (replace) still drops only the selection.
    void navigate({
      to: "/operations",
      search: listSearch(runId),
      replace: false,
      // Opening the card is not a list visit: the operator keeps the exact
      // row/page position behind it. Preparing a page visit or restoring the
      // position after paint would move the list the card is anchored to.
      resetScroll: false,
    });
  };

  const closeRun = () => {
    void navigate({
      to: "/operations",
      search: listSearch(),
      replace: true,
      // Closing restores the list the operator was reading, not the top of
      // the page; the shared layer already returns focus with preventScroll.
      resetScroll: false,
    });
    // A closed selection drops its overview cache so a later selection of
    // the same run starts from a fresh bounded read.
    void queryClient.removeQueries({ queryKey: [runOverviewQueryKey] });
  };

  /** Move one aggregate problem-file page by replacing the list state. */
  const turnProblemPage = (
    nextCursor: string,
    nextDirection: "forward" | "backward",
  ) => {
    const search = listSearch();
    search["problemCursor"] = nextCursor;
    search["problemDir"] = nextDirection;
    void navigate({
      to: "/operations",
      search,
      replace: true,
      resetScroll: false,
    });
  };

  const resetProblemPage = () => {
    void navigate({
      to: "/operations",
      search: taskCenterViewSearch("attention"),
      replace: true,
      resetScroll: false,
    });
  };

  /**
   * Open the exact Task detail with this file's evidence expanded. The row is
   * the complete control; no per-run intermediate list is introduced, so the
   * same Task and TaskItem identity is carried to the existing native
   * recovery surface.
   */
  const openProblemItemEvidence = (
    taskId: string,
    itemId: string,
    trigger: HTMLElement,
  ) => {
    rememberProblemReturn(trigger);
    void navigate({
      to: "/operations",
      search: {
        ...listSearch(),
        run: taskId,
        ...runDetailStateSearch(
          readRunDetailState({ tab: "detail", item: itemId }),
        ),
      },
      resetScroll: false,
    });
  };

  /** Move one server page by replacing the URL (no extra history entries). */
  const turnPage = (
    nextCursor: string,
    nextDirection: "forward" | "backward",
  ) => {
    const search = taskCenterViewSearch(view);
    search["cursor"] = nextCursor;
    search["dir"] = nextDirection;
    if (selectedId !== "") {
      search["run"] = selectedId;
      Object.assign(search, runDetailStateSearch(detailState));
    }
    void navigate({ to: "/operations", search, replace: true });
  };

  /** Persist one detail-view change (tab/filter/cursor/inspected item) into
   * the URL while keeping the exact list context around it. */
  const applyDetailState = (next: Partial<RunDetailState>) => {
    if (selectedId === "") {
      return;
    }
    const search = listSearch(selectedId);
    const nextState = { ...detailState, ...next };
    Object.assign(search, runDetailStateSearch(nextState));
    if (
      nextState.evidenceItem !== null &&
      nextState.evidenceItem === detailState.evidenceItem &&
      typeof searchParams["problemType"] === "string"
    ) {
      search["problemType"] = searchParams["problemType"];
    }
    return navigate({
      to: "/operations",
      search,
      replace: true,
      // Tab/filter/evidence changes stay inside the open card; the list
      // behind it keeps the operator's reading position.
      resetScroll: false,
    });
  };

  /**
   * Close the hosted organizer without leaving the exact task center context.
   * Only the dialog marker is removed; list view, cursor page, selection,
   * detail tab/filters and scroll all stay exactly as they were.
   */
  const closeOrganizeContinuation = () => {
    void navigate({
      to: "/operations",
      search: withoutOperationsDialog(searchParams),
      replace: true,
      resetScroll: false,
    });
  };

  /**
   * One proved execution admission selects the exact returned Task in place.
   * The hosted marker is cleared in the same navigation, and the necessary
   * overview/items/records reads discard their pre-admission snapshots before
   * revealing the detail. Same-route navigation preserves the reading address
   * but must not reveal the previous waiting-confirmation state.
   */
  const handoffOrganizeContinuation = (taskId: string) => {
    const search = listSearch();
    const target = taskId === "" ? selectedId : taskId;
    if (target !== "") {
      search["run"] = target;
      // A different Task is a different detail object: the previous detail
      // state (tab/item/cursors) never addresses the returned Task. The same
      // Task keeps the operator's exact reading context.
      if (target === selectedId) {
        Object.assign(search, runDetailStateSearch(detailState));
      }
    }
    if (target !== "") {
      // Reset only this Task's pre-admission reads. The detail's own read
      // boundary presents loading or a read failure until fresh facts arrive.
      void queryClient.resetQueries({
        queryKey: [runItemsQueryKey, target],
      });
      void queryClient.resetQueries({
        queryKey: [runRecordsQueryKey, target],
      });
      void queryClient.resetQueries({
        queryKey: [runOverviewQueryKey, target],
        exact: true,
      });
    }
    void navigate({
      to: "/operations",
      search,
      replace: true,
      resetScroll: false,
    });
  };

  // An Automation record's "打开任务中心运行" carries the exact record list it
  // came from, so the task center offers one explicit return that restores the
  // same `执行记录` tab/filters/page instead of losing the context.
  const automationReturn = readAutomationReturnContext(searchParams);
  const overviewQuery = useQuery(runOverviewQueryOptions(token, selectedId));
  const { organizeContinuation, retainedOrganizeReadIssue, ended } =
    useTaskCenterOrganizeContinuation(
      organizeDialogRequested,
      selectedId,
      overviewQuery,
    );
  useEffect(() => {
    if (!ended) return;
    void navigate({
      to: "/operations",
      search: withoutOperationsDialog(searchParams),
      replace: true,
      resetScroll: false,
    });
  }, [navigate, ended, searchParams]);
  const organizeLayerOpen = organizeContinuation !== null;
  const organizeFallbackFocusId =
    selectedId === "" ? "mf-operations-heading" : "mf-run-detail-close";
  // The continue link is one same-route navigation: it keeps the exact list
  // and detail state and adds only the closed dialog marker. The background
  // therefore stays mounted, positioned and scrolled where it was.
  const preparationLinkSearch =
    selectedId === ""
      ? {}
      : {
          ...listSearch(selectedId),
          ...runDetailStateSearch(detailState),
          [OPERATIONS_DIALOG_KEY]: OPERATIONS_ORGANIZE_DIALOG,
        };
  return (
    <TaskItemRecoverySessionProvider key={token ?? "disconnected"}>
      <div className="mf-dashboard mf-operations-inventory">
        <PageHeader
          className="mf-dashboard-head"
          title="任务中心"
          titleId="mf-operations-heading"
          headingLevel={1}
          description="跟踪整理进度，集中处理问题，查看每个文件的结果。"
        />
        {automationReturn !== null && (
          <div className="mf-dashboard-meta" role="note">
            <p>本次运行来自自动化执行记录。</p>
            <div className="mf-actions">
              <button
                type="button"
                className="mf-button mf-button-secondary"
                onClick={() =>
                  void navigate({
                    to: "/operations/automation",
                    search: { returnAutomation: automationReturn },
                  })
                }
              >
                返回自动化执行记录
              </button>
            </div>
          </div>
        )}
        <AuthorizedReadBoundary
          query={{
            ...query,
            isError: query.isError && !canShowRetainedRange(query),
          }}
          unavailableTitle="任务中心暂不可用"
        >
          {() => (
            <>
              <div className="mf-task-center-panel">
                <ViewNavigation
                  view={view}
                  pending={viewSwitch.pending}
                  onSelectView={selectView}
                />
                <div className="mf-run-layout">
                  <div className="mf-run-main">
                    {problemSurface ? (
                      <ProblemInbox
                        query={problemQuery}
                        tabWaiting={viewSwitch.waiting !== null}
                        paused={selectedId !== "" || organizeLayerOpen}
                        manualPaging={manualPaging}
                        readScope={JSON.stringify([token, problemPage.cursor])}
                        onOpenTask={selectRun}
                        onOpenItem={openProblemItemEvidence}
                        onPage={turnProblemPage}
                        hasCursor={problemPage.cursor !== null}
                        onResetPage={resetProblemPage}
                      />
                    ) : (
                      <RunInventoryList
                        query={query}
                        tabWaiting={viewSwitch.waiting !== null}
                        readScope={JSON.stringify([token, view, cursor])}
                        view={view}
                        selectedId={selectedId}
                        direction={direction}
                        manualPaging={manualPaging}
                        paused={selectedId !== "" || organizeLayerOpen}
                        onSelect={selectRun}
                        onPage={turnPage}
                      />
                    )}
                  </div>
                </div>
              </div>
              {/* The selected run's centered detail card overlays the full-width
                list; the per-run control sessions live in the landing so
                close/reopen keeps every unresolved request's reconciliation
                context. */}
              {selectedId !== "" && (
                <RunDetailPanel
                  // A different selected run is a different control object:
                  // remounting resets the in-flight flags so a pending action or
                  // a reconciliation read can never carry over to another run's
                  // controls; the durable session store keeps each run's own
                  // unknown outcomes and confirmations isolated by run id.
                  key={selectedId}
                  openingRunId={selectedId}
                  fromOrganizeHandoff={false}
                  query={overviewQuery}
                  onClose={closeRun}
                  detailState={detailState}
                  onDetailStateChange={applyDetailState}
                  controlSession={
                    controlSessions[selectedId] ?? EMPTY_RUN_CONTROL_SESSION
                  }
                  onControlSession={(patch) =>
                    updateControlSession(selectedId, patch)
                  }
                  preparationLinkSearch={preparationLinkSearch}
                  fallbackFocusId={
                    problemSurface
                      ? "mf-problem-inbox"
                      : "mf-operations-heading"
                  }
                  fallbackFocus={
                    problemSurface
                      ? resolveProblemReturn
                      : () =>
                          document.getElementById(
                            runInventoryEntryId(selectedId),
                          )
                  }
                  // The hosted organizer is the topmost card: the run detail
                  // keeps its content and state but must not keep its own focus
                  // trap/inert ownership beside it.
                  suspended={organizeLayerOpen}
                />
              )}
            </>
          )}
        </AuthorizedReadBoundary>
        {organizeContinuation !== null && (
          <OrganizeContinuationHost
            state={organizeContinuation}
            readIssue={retainedOrganizeReadIssue}
            fallbackFocusId={organizeFallbackFocusId}
            retrying={overviewQuery.isFetching}
            onClose={closeOrganizeContinuation}
            onRetry={() => {
              void overviewQuery.refetch({ cancelRefetch: false });
            }}
            onHandoff={handoffOrganizeContinuation}
          />
        )}
      </div>
    </TaskItemRecoverySessionProvider>
  );
}

function ViewNavigation({
  view,
  pending,
  onSelectView,
}: {
  readonly view: PrimaryRunView;
  readonly pending: PrimaryRunView | null;
  readonly onSelectView: (next: PrimaryRunView) => void;
}) {
  return (
    <div className="mf-run-view-context" aria-label="当前任务视图">
      <ScrollRegion
        className="mf-run-tabs mf-view-tabs"
        axis="x"
        role="navigation"
        label="任务中心视图"
      >
        {PRIMARY_RUN_VIEWS.map((candidate) => (
          <button
            key={candidate}
            type="button"
            aria-label={RUN_VIEW_LABELS[candidate]}
            aria-current={view === candidate ? "page" : undefined}
            className="mf-workspace-tab-target"
            data-tab-requested={pending === candidate ? "" : undefined}
            onFocus={(event) =>
              event.currentTarget.scrollIntoView?.({
                block: "nearest",
                inline: "nearest",
              })
            }
            onClick={() => onSelectView(candidate)}
          >
            {RUN_VIEW_LABELS[candidate]}
          </button>
        ))}
      </ScrollRegion>
    </div>
  );
}
