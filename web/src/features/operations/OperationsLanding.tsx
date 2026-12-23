/**
 * The unified `操作与任务` run inventory (Slice 42 RO-1/RO-2).
 *
 * The default full-width list stays mounted under the selected run's
 * detail card. Attention is the union of the four business problem types.
 * The view and exact selection live in the URL; continuation appends
 * server-owned batches without changing that address. All reads are
 * read-only and never replay a command.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch, Link } from "@tanstack/react-router";
import { useAuthAccount, useAuthToken } from "../../shared/api/auth-context";
import {
  mutateLifecycle,
  type LifecycleMutationResult,
} from "../../shared/api/task-api";
import {
  type RunOverviewRead,
  type RunProblemFilesRead,
} from "../../shared/api/run-api";
import { ApiReadError } from "../../shared/api/api-errors";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { readAutomationReturnContext } from "../../shared/navigation/automation-return";
import { TaskRefreshControl as RefreshControl } from "./TaskRefreshControl";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { Button } from "../../shared/ui/Button";
import { CardOpeningSurface } from "../../shared/ui/CardOpening";
import { WorkspaceReadRegion } from "../../shared/ui/workspace-read-region";
import { useWorkspaceTabSwitch } from "../../shared/ui/use-workspace-tab-switch";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import { PageHeader } from "../../shared/ui/PageHeader";
import {
  ModalCardShell,
  useModalCardExit,
  WORKSPACE_CARD_EXIT_MS,
  useModalLayer,
} from "../../shared/ui/modal-card";
import {
  PRIMARY_RUN_VIEWS,
  RUN_PROBLEM_LABELS,
  RUN_STATUS_LABELS,
  RUN_TRIGGER_LABELS,
  RUN_VIEW_LABELS,
  TERMINAL_RUN_STATUSES,
  type PrimaryRunView,
  type RunInventoryPage,
  type RunProblemType,
  type RunSummary,
} from "../../entities/operations/run";
import {
  RUN_REFETCH_INTERVAL,
  RUN_PAGE_LIMIT,
  runInventoryRangeOptions,
  runOverviewQueryKey,
  runOverviewQueryOptions,
  runProblemFilesRangeOptions,
} from "./run-query";
import {
  RunDetailTabs,
  RunDetailToolbar,
  type RunProgressPhase,
} from "./RunDetailTabs";
import { RUN_ITEM_STATUS_LABELS } from "../../entities/operations/run-detail";
import { organizeDiscoveryQueryOptions } from "./discovery-query";
import type { OrganizeDiscoveryModel } from "../../entities/operations/discovery";
import { organizePreviewQueryOptions } from "./organize-query";
import { RunRetainedSubmissionNotice } from "./RunRetainedSubmissionNotice";
import { taskFailureReason } from "./task-failure-reason";
import { TaskItemRecoverySessionProvider } from "./task-item-recovery-session";
import {
  readRunDetailState,
  runDetailStateSearch,
  type RunDetailState,
} from "./run-detail-state";
import { runItemsQueryKey, runRecordsQueryKey } from "./run-detail-query";
import {
  RunLifecycleControls,
  hasRunLifecycleContent,
  isUnknownLifecycleOutcome,
} from "./RunLifecycleControls";
import type { LifecycleAction } from "../../entities/operations/lifecycle";
import {
  canonicalOperationsListSearch,
  operationsLandingSearch,
  readOperationsReturnContext,
} from "../../shared/navigation/operations-return";
import {
  OPERATIONS_DIALOG_KEY,
  OPERATIONS_ORGANIZE_DIALOG,
  readOperationsDialog,
  withoutOperationsDialog,
} from "../../shared/navigation/operations-organize";
import {
  OrganizeContinuationHost,
  type OrganizeContinuationState,
} from "./OrganizeContinuationCard";
import {
  useQueryClient,
  type UseInfiniteQueryResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { TaskCenterListTail } from "./TaskCenterListTail";
import { canShowRetainedRange } from "./task-center-range";
import { formatRunDateTime } from "./run-time";
import { useTaskCenterDetailOpening } from "./use-task-center-detail-opening";
import "./task-center-list.css";
import "./task-center-detail.css";

/** The server cursor page, reflected in the URL so paging survives reload. */
interface RunPageState {
  readonly cursor: string | null;
  readonly direction: "forward" | "backward";
}

interface ProblemPageState {
  readonly cursor: string | null;
  readonly direction: "forward" | "backward";
}

/**
 * The per-run lifecycle-control session one card open/close cycle must
 * preserve. An unknown control outcome locks every control of that exact run
 * until one explicit reconciliation read succeeds, so closing and reopening
 * the same run's card still reconciles the original request instead of
 * offering a resubmission whose effect is unknown.
 */
export interface RunControlSession {
  readonly pendingAction: string | null;
  readonly result: LifecycleMutationResult | null;
  readonly locked: boolean;
}

export const EMPTY_RUN_CONTROL_SESSION: RunControlSession = {
  pendingAction: null,
  result: null,
  locked: false,
};

/** The bounded cursor grammar a run-inventory URL may carry. */
const CURSOR_TOKEN = /^[A-Za-z0-9._=-]{1,512}$/;

function readSafeSearchValue(
  search: Record<string, unknown>,
  key: string,
): string {
  const value = search[key];
  return typeof value === "string" ? value : "";
}

/**
 * The submitted cursor page. An out-of-contract cursor or direction drops to
 * the first page instead of being replayed against the server, so a tampered
 * or stale URL can never address a page the backend would refuse.
 */
function readPageState(search: Record<string, unknown>): RunPageState {
  const cursor = readSafeSearchValue(search, "cursor");
  const direction = readSafeSearchValue(search, "dir");
  if (direction !== "" && direction !== "forward" && direction !== "backward") {
    return { cursor: null, direction: "forward" };
  }
  if (cursor !== "" && !CURSOR_TOKEN.test(cursor)) {
    return { cursor: null, direction: "forward" };
  }
  return {
    cursor: cursor === "" ? null : cursor,
    direction: direction === "backward" ? "backward" : "forward",
  };
}

function readProblemPageState(
  search: Record<string, unknown>,
): ProblemPageState {
  const cursor = readSafeSearchValue(search, "problemCursor");
  const direction = readSafeSearchValue(search, "problemDir");
  if (direction !== "" && direction !== "forward" && direction !== "backward") {
    return { cursor: null, direction: "forward" };
  }
  if (cursor !== "" && !CURSOR_TOKEN.test(cursor)) {
    return { cursor: null, direction: "forward" };
  }
  return {
    cursor: cursor === "" ? null : cursor,
    direction: direction === "backward" ? "backward" : "forward",
  };
}

type RunSearchValue = string | boolean;

function readView(search: Record<string, unknown>): PrimaryRunView {
  return PRIMARY_RUN_VIEWS.find((view) => view === search["view"]) ?? "all";
}

function listStateSearch(view: PrimaryRunView): Record<string, RunSearchValue> {
  return view === "all" ? {} : { view };
}

const PROBLEM_REASON_LABELS: Readonly<Record<RunProblemType, string>> = {
  recognition: "识别类型需要确认",
  metadata: "元数据候选或搜索需要修正",
  classification: "分类目标需要确认",
  conflict: "目标位置存在冲突",
};

function fileNameOf(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

/**
 * Resolve the one hosted organizer state from the selected Task's own backend
 * projection.
 *
 * The `dialog=organize` marker names no preparation and no library: the exact
 * discovery is read from the selected Task's durable association. A marker
 * without a Task, a still-pending read, a failed/refused read and a Task
 * without that exact association stay distinct states; none of them guesses a
 * preparation or creates work.
 */
function resolveOrganizeContinuation(
  requested: boolean,
  selectedId: string,
  query: UseQueryResult<RunOverviewRead, Error>,
): OrganizeContinuationState | { readonly kind: "ended" } | null {
  if (!requested) return null;
  if (selectedId === "") return { kind: "missing-run" };
  if (query.isPending) return null;
  if (query.isError) {
    const category =
      query.error instanceof ApiReadError ? query.error.category : null;
    return {
      kind: "unavailable",
      title: "无法读取该任务的整理准备关联",
      nextAction: null,
      category,
      canRetry: category !== "unauthorized" && category !== "forbidden",
      canRetainSession: category !== "unauthorized" && category !== "forbidden",
    };
  }
  const read = query.data;
  if (read === undefined) {
    return {
      kind: "unavailable",
      title: "任务详情暂时不可用",
      nextAction: null,
      category: null,
      canRetry: true,
      canRetainSession: true,
    };
  }
  if (!read.ok) {
    return {
      kind: "unavailable",
      title: read.failure.title,
      nextAction: read.failure.nextAction,
      category: null,
      canRetry: true,
      canRetainSession:
        read.failure.kind !== "not_found" &&
        read.failure.kind !== "unauthorized" &&
        read.failure.kind !== "forbidden",
    };
  }
  const preparation = read.model.filesPreparation;
  if (preparation === null) return { kind: "no-association" };
  if (!preparation.continuable) return { kind: "ended" };
  return { kind: "ready", discoveryId: preparation.discoveryId };
}

/** The durable status label, including the bounded preparation refusal fact. */
function runStatusLabel(run: RunSummary): string {
  if (run.status === "failed" && run.filesPreparationPrimaryLimit) {
    return "失败／准备阶段超限";
  }
  return RUN_STATUS_LABELS[run.status];
}

/** Chinese business label of one run's operation kind. */
function commandLabelOf(run: RunSummary): string {
  if (run.commandLabel !== null) {
    return run.commandLabel;
  }
  // An unknown legacy command stays honest: show the recorded identity
  // bounded, never a guessed business meaning.
  return run.command ?? "未知操作";
}

function detailLinkOf(run: RunSummary): string | null {
  // Slice46 RO-4 / B46.4-04: the retired task/job collection deep links are
  // closed, so the "more detailed evidence" action points at the same exact run
  // *inside* the center, where its own detail tabs already live.  An identity
  // the center did not list never gets a link (the row simply has no native
  // detail), and no second mixed collection is involved.
  if (run.taskId !== null) {
    return `/operations?run=${encodeURIComponent(run.runId)}`;
  }
  return null;
}

function formatDate(value: string): string {
  return formatRunDateTime(value);
}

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
  const view = readView(searchParams);
  const viewSwitch = useWorkspaceTabSwitch<PrimaryRunView>();
  const selectedId = readSafeSearchValue(searchParams, "run");
  // The one closed hosted-card marker. It names no preparation: the exact
  // discovery is read from the selected Task's own backend association below.
  const organizeDialogRequested =
    readOperationsDialog(searchParams) === OPERATIONS_ORGANIZE_DIALOG;
  const problemPage = readProblemPageState(searchParams);
  // Per-run control sessions outlive the card: closing or switching away and
  // reopening the same run still reconciles the exact original control request
  // instead of offering an unknown-effect resubmission.
  const [controlSessions, setControlSessions] = useState<
    Readonly<Record<string, RunControlSession>>
  >({});
  // The exact association an already-open continuation came from. It is only
  // a mount-retention latch: the dialog's own durable reads and the Task's
  // current eligibility still decide what can be edited, analyzed or
  // confirmed. A successful Task read always replaces it; closing the card,
  // selecting another Task or losing the read authority clears it.
  const [openedOrganizeAssociation, setOpenedOrganizeAssociation] = useState<{
    readonly runId: string;
    readonly discoveryId: string;
  } | null>(null);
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
  const { cursor, direction } = readPageState(searchParams);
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

  const query = useInfiniteQuery(
    runInventoryRangeOptions(token, {
      view: view === "all" ? null : view,
      limit: RUN_PAGE_LIMIT,
      cursor: problemSurface ? null : cursor,
    }),
  );
  const problemQuery = useInfiniteQuery(
    runProblemFilesRangeOptions(
      token,
      { limit: RUN_PAGE_LIMIT, cursor: problemPage.cursor },
      problemSurface,
    ),
  );
  const manualPaging = typeof IntersectionObserver !== "function";
  /** The full current list state (view, page and selection) as URL search. */
  const listSearch = (runId?: string): Record<string, RunSearchValue> => {
    const search = listStateSearch(view);
    if (problemSurface) {
      if (problemPage.cursor !== null) {
        search["problemCursor"] = problemPage.cursor;
        search["problemDir"] = problemPage.direction;
      }
    } else if (cursor !== null) {
      search["cursor"] = cursor;
      search["dir"] = direction;
    }
    if (runId !== undefined && runId !== "") {
      search["run"] = runId;
    }
    return search;
  };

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
        search: listStateSearch(next),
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
      search: listStateSearch("attention"),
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
    const search = listStateSearch(view);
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

  const page: RunInventoryPage | null =
    query.data?.ok === true ? query.data.model : null;

  // An Automation record's "打开任务中心运行" carries the exact record list it
  // came from, so the task center offers one explicit return that restores the
  // same `执行记录` tab/filters/page instead of losing the context.
  const automationReturn = readAutomationReturnContext(searchParams);
  const overviewQuery = useQuery(runOverviewQueryOptions(token, selectedId));
  // The hosted organizer never trusts a browser-supplied preparation: the
  // exact discovery comes from this selected Task's backend projection. While
  // that first read is pending the existing run-detail loading state remains
  // the honest intermediate frame; a settled marker without usable association
  // opens one bounded explanation instead of guessing work.
  const resolvedOrganizeContinuation = resolveOrganizeContinuation(
    organizeDialogRequested,
    selectedId,
    overviewQuery,
  );
  const resolvedOrganizeKind = resolvedOrganizeContinuation?.kind ?? null;
  useEffect(() => {
    if (resolvedOrganizeKind !== "ended") return;
    void navigate({
      to: "/operations",
      search: withoutOperationsDialog(searchParams),
      replace: true,
      resetScroll: false,
    });
  }, [navigate, resolvedOrganizeKind, searchParams]);
  const resolvedOrganizeDiscoveryId =
    resolvedOrganizeContinuation?.kind === "ready"
      ? resolvedOrganizeContinuation.discoveryId
      : null;
  const resolvedOrganizeCanRetain =
    resolvedOrganizeContinuation?.kind === "unavailable"
      ? resolvedOrganizeContinuation.canRetainSession
      : null;
  // Adjust the retention while rendering only when the exact resolved read
  // value changed. A successful read replaces it; a settled absence, a
  // missing Task or lost read authority clears it; a transient read problem
  // leaves it in place for the same selected Task. This is derived state, not
  // an effect, so it never schedules a second render for unchanged input.
  if (
    resolvedOrganizeKind === "ready" &&
    resolvedOrganizeDiscoveryId !== null &&
    (openedOrganizeAssociation === null ||
      openedOrganizeAssociation.runId !== selectedId ||
      openedOrganizeAssociation.discoveryId !== resolvedOrganizeDiscoveryId)
  ) {
    setOpenedOrganizeAssociation({
      runId: selectedId,
      discoveryId: resolvedOrganizeDiscoveryId,
    });
  }
  if (
    openedOrganizeAssociation !== null &&
    (!organizeDialogRequested ||
      selectedId === "" ||
      resolvedOrganizeKind === "no-association" ||
      resolvedOrganizeKind === "missing-run" ||
      resolvedOrganizeKind === "ended" ||
      resolvedOrganizeCanRetain === false)
  ) {
    setOpenedOrganizeAssociation(null);
  }
  const retainedOrganizeAssociation =
    organizeDialogRequested &&
    selectedId !== "" &&
    openedOrganizeAssociation !== null &&
    openedOrganizeAssociation.runId === selectedId
      ? openedOrganizeAssociation
      : null;
  // A background Task-detail read failure may not unmount the already-open
  // exact continuation: the card keeps its per-file input, selection and
  // unknown-command reconciliation, while the same read is explained and
  // retried inside it. Permission loss, a missing Task and a settled
  // association change keep their existing eligibility/auth presentation.
  const retainedOrganizeReadIssue =
    retainedOrganizeAssociation !== null &&
    resolvedOrganizeContinuation !== null &&
    resolvedOrganizeContinuation.kind === "unavailable" &&
    resolvedOrganizeContinuation.canRetainSession
      ? {
          title: resolvedOrganizeContinuation.title,
          nextAction: resolvedOrganizeContinuation.nextAction,
          category: resolvedOrganizeContinuation.category,
          canRetry: resolvedOrganizeContinuation.canRetry,
        }
      : null;
  const organizeContinuation: OrganizeContinuationState | null =
    retainedOrganizeAssociation !== null && retainedOrganizeReadIssue !== null
      ? {
          kind: "ready",
          discoveryId: retainedOrganizeAssociation.discoveryId,
        }
      : resolvedOrganizeContinuation?.kind === "ended"
        ? null
        : resolvedOrganizeContinuation;
  const organizeLayerOpen = organizeContinuation !== null;
  const organizeFallbackFocusId =
    selectedId === "" ? "mf-operations-heading" : "mf-run-detail-close";
  // The continue link is one same-route navigation: it keeps the exact list
  // and detail state and adds only the closed dialog marker. The background
  // therefore stays mounted, positioned and scrolled where it was.
  const preparationLinkSearch: Record<string, RunSearchValue> =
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
                      <WorkspaceReadRegion
                        tabWaiting={viewSwitch.waiting !== null}
                        pending={query.data === undefined && !query.isError}
                        scope={JSON.stringify([token, view, cursor])}
                        title="正在加载运行清单"
                        description="正在从 MediaFlow API 读取运行清单。"
                      >
                        {(waitStatus) => (
                          <>
                            {query.data?.ok !== false && (
                              <RunInventoryList
                                page={query.data?.ok === true ? page : null}
                                pending={
                                  query.data === undefined && !query.isError
                                }
                                waitStatus={waitStatus}
                                selectedId={selectedId}
                                direction={direction}
                                manualPaging={manualPaging}
                                onSelect={selectRun}
                                onForward={() => {
                                  if (page?.nextCursor) {
                                    turnPage(page.nextCursor, "forward");
                                  }
                                }}
                                onBackward={() => {
                                  if (page?.previousCursor) {
                                    turnPage(page.previousCursor, "backward");
                                  }
                                }}
                              />
                            )}
                            {page !== null && !manualPaging && (
                              <TaskCenterListTail
                                query={query}
                                scope={page.nextCursor}
                                paused={selectedId !== "" || organizeLayerOpen}
                              />
                            )}
                            {query.data === undefined ? null : !query.data
                                .ok ? (
                              <StatusBanner
                                variant="error"
                                title={query.data.failure.title}
                              >
                                <p>{query.data.failure.nextAction}</p>
                                <div className="mf-actions">
                                  <RefreshControl
                                    onRefresh={() =>
                                      query.refetch({ cancelRefetch: false })
                                    }
                                  />
                                </div>
                              </StatusBanner>
                            ) : page?.items.length === 0 ? (
                              <StatusBanner
                                variant="info"
                                title="当前视图没有任务"
                              >
                                {view === "all" && (
                                  <p>可从资源库文件页选择文件开始整理。</p>
                                )}
                              </StatusBanner>
                            ) : null}
                          </>
                        )}
                      </WorkspaceReadRegion>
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

const INBOX_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: "待处理",
  processing: "进行中",
  waiting_confirm: "待确认",
  waiting_recognition: "待决定",
  waiting_metadata: "待决定",
  waiting_metadata_correction: "待修正",
  waiting_classification: "待决定",
  failed: "待核对",
  partial: "部分完成",
  success: "已完成",
  skipped: "已跳过",
  ignored: "已忽略",
  cancelled: "已取消",
  dry_run: "分析完成",
};

/** One file's durable, operator-readable short reason and problem type. */
function problemReason(entry: {
  readonly problemTypes: readonly RunProblemType[];
  readonly item: { readonly failure: { readonly category: string } | null };
}): string {
  const category =
    entry.item.failure === null ? null : entry.item.failure.category;
  const fromFailure = category === null ? null : taskFailureReason(category);
  if (fromFailure !== null) return fromFailure;
  return (
    PROBLEM_REASON_LABELS[entry.problemTypes[0] ?? "recognition"] ??
    "当前文件需要处理"
  );
}

function ProblemInbox({
  query,
  tabWaiting,
  paused,
  manualPaging,
  readScope,
  onOpenTask,
  onOpenItem,
  onPage,
  hasCursor,
  onResetPage,
}: {
  readonly query: UseInfiniteQueryResult<RunProblemFilesRead, Error>;
  readonly paused: boolean;
  readonly manualPaging: boolean;
  readonly tabWaiting: boolean;
  readonly readScope: string;
  readonly onOpenTask: (runId: string) => void;
  readonly onOpenItem: (
    taskId: string,
    itemId: string,
    trigger: HTMLElement,
  ) => void;
  readonly onPage: (cursor: string, direction: "forward" | "backward") => void;
  readonly hasCursor: boolean;
  readonly onResetPage: () => void;
}) {
  const page = query.data?.ok === true ? query.data.model : null;
  const readFailed =
    (query.isError && !canShowRetainedRange(query)) ||
    (query.data !== undefined && !query.data.ok);
  const authorityFailure =
    query.isError &&
    query.error instanceof ApiReadError &&
    (query.error.category === "unauthorized" ||
      query.error.category === "forbidden");
  const resetPageAction =
    hasCursor && (readFailed || page?.items.length === 0) ? (
      <button
        type="button"
        className="mf-button mf-button-secondary"
        onClick={onResetPage}
      >
        回到第一页
      </button>
    ) : null;
  const groups =
    page === null
      ? []
      : page.items.reduce<
          {
            readonly runId: string;
            readonly run: (typeof page.items)[number]["run"];
            readonly items: (typeof page.items)[number][];
          }[]
        >((all, entry) => {
          const group = all.find(
            (candidate) => candidate.runId === entry.run.runId,
          );
          if (group === undefined) {
            all.push({
              runId: entry.run.runId,
              run: entry.run,
              items: [entry],
            });
          } else {
            group.items.push(entry);
          }
          return all;
        }, []);
  return (
    <AuthorizedReadBoundary
      query={{ ...query, isError: authorityFailure }}
      unavailableTitle="问题文件暂不可用"
    >
      {() => (
        <section
          id="mf-problem-inbox"
          className="mf-problem-inbox"
          aria-label="问题文件"
          tabIndex={-1}
        >
          <WorkspaceReadRegion
            tabWaiting={tabWaiting}
            pending={query.data === undefined && !query.isError}
            scope={readScope}
            title="正在加载问题文件"
            description="正在从 MediaFlow API 读取当前问题文件。"
          >
            {query.isError && !canShowRetainedRange(query) ? (
              <StatusBanner variant="error" title="问题文件暂时不可用">
                <p>
                  本次读取未完成。请重新读取；重读不会创建任务或修改媒体文件。
                </p>
                <div className="mf-actions">
                  <RefreshControl
                    onRefresh={() => query.refetch({ cancelRefetch: false })}
                  />
                  {resetPageAction}
                </div>
              </StatusBanner>
            ) : query.data === undefined ? null : !query.data.ok ? (
              <StatusBanner variant="error" title="问题文件暂时不可用">
                <p>{query.data.failure.nextAction}</p>
                <div className="mf-actions">
                  <RefreshControl
                    onRefresh={() => query.refetch({ cancelRefetch: false })}
                  />
                  {resetPageAction}
                </div>
              </StatusBanner>
            ) : page === null ? null : page.items.length === 0 ? (
              <StatusBanner variant="info" title="当前没有问题文件">
                <p>当前没有识别、元数据、分类或冲突问题需要处理。</p>
                {resetPageAction ? (
                  <div className="mf-actions">{resetPageAction}</div>
                ) : null}
              </StatusBanner>
            ) : (
              <>
                <div className="mf-problem-groups mf-workspace-list-surface">
                  {groups.map((group) => (
                    <section
                      className="mf-problem-group"
                      key={group.runId}
                      aria-labelledby={`mf-problem-group-${group.runId}`}
                    >
                      <header className="mf-problem-group-head">
                        <div>
                          <h4 id={`mf-problem-group-${group.runId}`}>
                            {group.run.sourceScope ?? commandLabelOf(group.run)}
                          </h4>
                          <p>
                            {commandLabelOf(group.run)} ·{" "}
                            {RUN_TRIGGER_LABELS[group.run.trigger]} ·{" "}
                            {runStatusLabel(group.run)}
                          </p>
                        </div>
                        <button
                          type="button"
                          className="mf-link-button"
                          onClick={() => onOpenTask(group.run.runId)}
                        >
                          查看任务详情
                        </button>
                      </header>
                      <ul className="mf-problem-file-list">
                        {group.items.map((entry) => (
                          <li key={`${entry.run.runId}:${entry.item.itemId}`}>
                            <button
                              type="button"
                              className="mf-problem-file-row"
                              data-problem-file-row="true"
                              onClick={(event) =>
                                onOpenItem(
                                  entry.run.runId,
                                  entry.item.itemId,
                                  event.currentTarget,
                                )
                              }
                              aria-label={`${fileNameOf(entry.item.sourcePath)}，${entry.problemTypes
                                .map((type) => RUN_PROBLEM_LABELS[type])
                                .join("、")}；打开任务详情并展开文件证据`}
                            >
                              <span className="mf-problem-file-copy">
                                <span className="mf-problem-file-name">
                                  {fileNameOf(entry.item.sourcePath)}
                                </span>
                                <span className="mf-problem-file-reason">
                                  {entry.problemTypes
                                    .map((type) => RUN_PROBLEM_LABELS[type])
                                    .join("、")}
                                  {" · "}
                                  {problemReason(entry)}
                                </span>
                              </span>
                              <span
                                className="mf-problem-file-status"
                                data-status={entry.item.status}
                              >
                                {INBOX_STATUS_LABELS[entry.item.status] ??
                                  RUN_ITEM_STATUS_LABELS[entry.item.status] ??
                                  entry.item.status}
                              </span>
                              <span
                                className="mf-problem-file-arrow"
                                aria-hidden="true"
                              >
                                ›
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ))}
                </div>
                {manualPaging ? (
                  <div className="mf-actions" aria-label="问题文件分页">
                    <button
                      type="button"
                      className="mf-button mf-button-secondary"
                      disabled={page.previousCursor === null}
                      onClick={() =>
                        page.previousCursor &&
                        onPage(page.previousCursor, "backward")
                      }
                    >
                      上一页
                    </button>
                    <button
                      type="button"
                      className="mf-button mf-button-secondary"
                      disabled={page.nextCursor === null}
                      onClick={() =>
                        page.nextCursor && onPage(page.nextCursor, "forward")
                      }
                    >
                      下一页
                    </button>
                  </div>
                ) : (
                  <TaskCenterListTail
                    query={query}
                    scope={page.nextCursor}
                    paused={paused}
                  />
                )}
              </>
            )}
          </WorkspaceReadRegion>
        </section>
      )}
    </AuthorizedReadBoundary>
  );
}

const COMPACT_RUN_INVENTORY = "(max-width: 760px)";

function subscribeRunInventoryLayout(onChange: () => void) {
  const query = window.matchMedia?.(COMPACT_RUN_INVENTORY);
  query?.addEventListener?.("change", onChange);
  return () => query?.removeEventListener?.("change", onChange);
}

function isCompactRunInventory() {
  return window.matchMedia?.(COMPACT_RUN_INVENTORY)?.matches ?? false;
}

function runInventoryEntryId(runId: string) {
  return `mf-task-center-run-${encodeURIComponent(runId)}`;
}

function RunInventoryList({
  page,
  pending,
  waitStatus,
  selectedId,
  direction,
  manualPaging,
  onSelect,
  onForward,
  onBackward,
}: {
  readonly page: RunInventoryPage | null;
  readonly pending: boolean;
  readonly waitStatus: ReactNode;
  readonly selectedId: string;
  readonly manualPaging: boolean;
  readonly direction: "forward" | "backward";
  readonly onSelect: (runId: string) => void;
  readonly onForward: () => void;
  readonly onBackward: () => void;
}) {
  const compact = useSyncExternalStore(
    subscribeRunInventoryLayout,
    isCompactRunInventory,
    () => false,
  );
  const hasRows = page !== null && page.items.length > 0;
  const entries = page?.items.map((run, index) => {
    const operation = commandLabelOf(run);
    const taskName = run.sourceScope ?? operation;
    const showOperation = taskName !== operation;
    const selected = run.runId === selectedId;
    const identity = (
      <>
        <button
          type="button"
          id={runInventoryEntryId(run.runId)}
          className="mf-run-select"
          title={taskName}
          aria-label={
            showOperation ? `${taskName}，${operation}详情` : `${taskName}详情`
          }
          onClick={() => onSelect(run.runId)}
        >
          {taskName}
        </button>
        {showOperation && <span className="mf-run-kind">{operation}</span>}
        {!run.recognizedCommand && (
          <span className="mf-run-kind">（未识别的历史命令）</span>
        )}
        {detailLinkOf(run) === null && (
          <span className="mf-run-kind">（无原生详情）</span>
        )}
      </>
    );
    const status = (
      <>
        <span className={run.attention ? "mf-run-attention" : undefined}>
          {run.recoveredCompletion ? "已完成（恢复成功）" : runStatusLabel(run)}
        </span>
        {run.status === "unknown" && "（证据不足）"}
        {run.problemTypes.length > 0 && (
          <span className="mf-run-kind">
            {" "}
            {run.problemTypes
              .map((problem) => RUN_PROBLEM_LABELS[problem])
              .join("、")}
          </span>
        )}
      </>
    );
    const result =
      run.processedItems === null || run.totalItems === null
        ? "不可用"
        : `${run.processedItems} / ${run.totalItems} 项`;
    const time = `${RUN_TRIGGER_LABELS[run.trigger]} · ${formatDate(run.createdAt)}`;
    if (compact) {
      return (
        <li
          key={run.runId}
          className={
            selected
              ? "mf-run-compact-card mf-run-selected"
              : "mf-run-compact-card"
          }
        >
          {index === 0 && waitStatus}
          <div className="mf-run-compact-head">
            <div className="mf-run-compact-identity">{identity}</div>
            <div className="mf-run-compact-status">{status}</div>
          </div>
          <dl className="mf-run-compact-facts">
            <div>
              <dt>处理进度</dt>
              <dd>{result}</dd>
            </div>
            <div>
              <dt>创建时间</dt>
              <dd>{time}</dd>
            </div>
          </dl>
        </li>
      );
    }
    return (
      <tr
        key={run.runId}
        className={selected ? "mf-run-selected" : undefined}
        aria-selected={selected}
      >
        <td className="mf-run-name-cell">
          {index === 0 && waitStatus}
          {identity}
        </td>
        <td className="mf-run-progress-cell">{result}</td>
        <td className="mf-run-status-cell">{status}</td>
        <td className="mf-run-time-cell">{time}</td>
      </tr>
    );
  });

  return (
    <>
      {compact ? (
        (pending || hasRows) && (
          <ul
            className={
              pending
                ? "mf-run-compact-list"
                : "mf-run-compact-list mf-workspace-list-surface"
            }
            aria-label="运行清单"
            role="list"
          >
            {pending ? (
              <li
                className="mf-run-compact-card mf-run-compact-pending"
                role="presentation"
              >
                {waitStatus}
              </li>
            ) : (
              entries
            )}
          </ul>
        )
      ) : (
        <ScrollRegion
          className="mf-run-table-wrap"
          frameClassName={
            hasRows
              ? "mf-run-inventory-frame mf-workspace-list-surface"
              : "mf-run-inventory-frame"
          }
          label="运行清单，可横向滚动"
          focusable
        >
          <table className="mf-run-table" aria-busy={pending || undefined}>
            <caption className="mf-visually-hidden">运行清单</caption>
            <thead>
              <tr>
                <th className="mf-run-col-name">任务</th>
                <th className="mf-run-col-progress">处理进度</th>
                <th className="mf-run-col-status">状态</th>
                <th className="mf-run-col-time">触发方式 / 创建时间</th>
              </tr>
            </thead>
            {pending && (
              <tbody className="mf-run-table-wait">
                <tr>
                  <td colSpan={4}>
                    <div className="mf-run-table-pending-space">
                      {waitStatus}
                    </div>
                  </td>
                </tr>
              </tbody>
            )}
            <tbody className="mf-run-table-entries">{entries}</tbody>
          </table>
        </ScrollRegion>
      )}
      {hasRows && (
        <div className="mf-actions">
          {manualPaging && (
            <>
              <button
                type="button"
                className="mf-button mf-button-secondary"
                disabled={!page.previousCursor}
                onClick={onBackward}
              >
                上一页
              </button>
              <button
                type="button"
                className="mf-button mf-button-secondary"
                disabled={
                  direction === "forward" ? !page.truncated : !page.nextCursor
                }
                onClick={onForward}
              >
                下一页
              </button>
            </>
          )}
          <span className="mf-dashboard-meta" data-task-center-run-total>
            共 {page.total} 条
          </span>
        </div>
      )}
    </>
  );
}

/**
 * The explicitly selected run overview. It renders only bounded durable
 * facts; unknown or missing evidence is stated as such, and deeper evidence
 * stays on the exact existing Task detail route. The query itself is
 * owned by the landing, so the header refresh, the shared bounded polling
 * policy and the selection lifecycle all reach this panel.
 *
 * Opening the panel moves focus onto its heading; closing it (the close
 * control or Escape) returns focus to the element that opened it — the
 * selecting row button — so keyboard and screen-reader users keep the list
 * context they came from.
 */
export function RunDetailPanel({
  openingRunId,
  fromOrganizeHandoff,
  query,
  onClose,
  detailState,
  onDetailStateChange,
  controlSession,
  onControlSession,
  preparationLinkSearch,
  fallbackFocusId,
  fallbackFocus,
  suspended,
}: {
  readonly openingRunId?: string;
  readonly fromOrganizeHandoff: boolean;
  readonly query: UseQueryResult<RunOverviewRead, Error>;
  readonly onClose: () => void;
  readonly detailState: RunDetailState;
  readonly onDetailStateChange: (
    next: Partial<RunDetailState>,
  ) => void | Promise<void>;
  /** This exact run's preserved lifecycle-control session. */
  readonly controlSession: RunControlSession;
  /** Persist one control-session change (submission outcome, lock) in the
   * landing so it survives this card closing and reopening. */
  readonly onControlSession: (patch: Partial<RunControlSession>) => void;
  /** The same-route continue search: exact Task plus the hosted marker. */
  readonly preparationLinkSearch: Record<string, RunSearchValue>;
  /** The nearest still-present list control when the invoking row resolved. */
  readonly fallbackFocusId: string;
  /** A nearer mounted row/control when the invoking file row left the page. */
  readonly fallbackFocus?: () => HTMLElement | null;
  /**
   * Whether a stacked card above owns interaction. The detail keeps its
   * content, scroll and state, but yields the focus trap and background
   * inertness so two cards never handle Tab/Escape at once.
   */
  readonly suspended: boolean;
}) {
  const token = useAuthToken();
  const account = useAuthAccount();
  // Manual organize preparation shares the published DryRun permission.
  const canConfirmOrganize =
    account?.permissions.includes("submit_dry_run") === true &&
    account.permissions.includes("execute_manual_organize");
  const queryClient = useQueryClient();
  // In-flight flags only: the submission outcomes themselves live in the
  // landing's per-run session store, so closing the card mid-request never
  // loses an unknown outcome or its reconciliation context.
  const [reconciling, setReconciling] = useState(false);
  // Search edits inside this mounted card (including opening evidence)
  // replace history state. The entrance mode belongs to the card's mount.
  const [handoffEntrance] = useState(fromOrganizeHandoff);
  const { opening, cancel, retry } = useTaskCenterDetailOpening(
    token,
    openingRunId,
    detailState,
  );
  const useOpening = openingRunId !== undefined;
  const visible = !useOpening || opening.phase !== "pending";
  const compact = useOpening && opening.phase !== "ready";
  const timedOut = opening.phase === "timeout" || opening.phase === "retrying";
  const overview = query.data?.ok === true ? query.data.model : null;
  // The current plan is an independent bounded read of this exact Task's
  // linked Files preparation. It supplies the confirmable range only when the
  // plan is current and complete. An unavailable read can only fall back to
  // the Task's published waiting disposition.
  const linkedDiscoveryId =
    overview?.filesPreparation?.continuable === true
      ? overview.filesPreparation.discoveryId
      : null;
  // The linked preparation keeps its own bounded read while it has no plan
  // yet: a status poll of this same discovery is a side-effect-free GET, and
  // it is what moves the detail from queued/discovering/analyzing to the
  // current plan or to the stopped state. Once a plan id exists the plan read
  // owns the next change, so this poll settles.
  const linkedDiscoveryQuery = useQuery({
    ...organizeDiscoveryQueryOptions(
      token,
      linkedDiscoveryId ?? "",
      linkedDiscoveryId !== null,
    ),
    refetchInterval: (query) => {
      const read = query.state.data;
      if (
        suspended ||
        read === undefined ||
        !read.ok ||
        read.model.previewId !== null
      ) {
        return false;
      }
      return RUN_REFETCH_INTERVAL;
    },
  });
  const linkedDiscovery =
    linkedDiscoveryQuery.data?.ok === true
      ? linkedDiscoveryQuery.data.model
      : null;
  const preparationStage: RunPreparationStage | null =
    linkedDiscoveryId === null
      ? null
      : linkedDiscovery !== null
        ? preparationStageOf(linkedDiscovery)
        : linkedDiscoveryQuery.isError ||
            linkedDiscoveryQuery.data !== undefined
          ? "unreadable"
          : "reading";
  const linkedPreviewId = linkedDiscovery?.previewId ?? null;
  const linkedPreviewQuery = useQuery(
    organizePreviewQueryOptions(
      token,
      linkedPreviewId ?? "",
      linkedPreviewId !== null,
    ),
  );
  const linkedPreview =
    linkedPreviewQuery.data?.ok === true ? linkedPreviewQuery.data.model : null;
  // Subset execution can retire the linked plan while another file remains
  // durably waiting. The stale plan is not executable; the remaining file
  // can still reopen the original preparation for a fresh review.
  const planCandidateCount = linkedPreview?.truncated
    ? 0
    : linkedPreview?.current
      ? linkedPreview.executionCandidateItemIds.length
      : null;
  // The shared centered-card presentation: backdrop, scroll lock, inert
  // background, focus trap, Escape/exit coordination and focus return. The
  // invoking row button stays mounted, so closing returns focus to it; a
  // deep link without an opener falls back to the page heading.
  const { pendingAction, result: controlResult, locked } = controlSession;
  const exit = useModalCardExit(WORKSPACE_CARD_EXIT_MS);
  const requestClose = () => {
    cancel();
    exit.beginClose(onClose);
  };
  const modal = useModalLayer({
    onEscape: requestClose,
    fallbackFocusId,
    fallbackFocus,
    active: visible && !suspended,
    scrollLock: visible,
  });

  useEffect(() => {
    if (!visible) return;
    // Move keyboard focus into the card on open, matching the V2 Storage and
    // Automation cards' stable first focus target.
    modal.layerRef.current
      ?.querySelector<HTMLElement>(".mf-modal-close")
      ?.focus({ preventScroll: true });
  }, [modal.layerRef, visible]);

  // Exactly one authenticated POST per deliberate click, carrying the version
  // of the projection that was rendered at click time. There is no retry
  // policy: an unknown or refused outcome requires the operator to reconcile
  // and act again deliberately. The outcome lands in the landing's per-run
  // session store, so even a card closed while the request was in flight
  // reopens with the same recorded result and lock.
  const lifecycleMutation = useMutation({
    mutationFn: (request: {
      readonly action: LifecycleAction;
      readonly objectType: "task";
      readonly objectId: string;
      readonly expectedVersion: string;
    }) =>
      mutateLifecycle(token, {
        objectType: request.objectType,
        objectId: request.objectId,
        action: request.action.action,
        expectedVersion: request.expectedVersion,
      }),
    retry: false,
  });

  const invokeLifecycle = async (
    action: LifecycleAction,
    expectedVersion: string,
  ) => {
    onControlSession({ pendingAction: action.action, result: null });
    const result = await lifecycleMutation.mutateAsync({
      action,
      objectType: "task",
      objectId: overview?.lifecycle?.objectId ?? overview?.runId ?? "",
      expectedVersion,
    });
    if (result.ok) {
      // The accepted control changed durable state: re-read the overview
      // (which carries the new projection/version) and invalidate the open
      // detail tabs' bounded reads. Nothing is replayed.
      onControlSession({ pendingAction: null, result });
      void query.refetch();
      void queryClient.invalidateQueries({ queryKey: [runItemsQueryKey] });
      void queryClient.invalidateQueries({ queryKey: [runRecordsQueryKey] });
      return;
    }
    // An unknown outcome locks every control of this exact run until one
    // explicit reconciliation read proves the durable state again. The lock
    // is never cleared by a poll, a cache event or a second submission.
    onControlSession({
      pendingAction: null,
      result,
      locked: isUnknownLifecycleOutcome(result) ? true : controlSession.locked,
    });
    if (!isUnknownLifecycleOutcome(result)) {
      void query.refetch({ cancelRefetch: false });
    }
  };

  /** One explicit reconciliation read; the lock clears only on success. */
  const reconcile = async () => {
    setReconciling(true);
    try {
      const outcome = await query.refetch();
      if (outcome.data !== undefined && outcome.data.ok) {
        onControlSession({ locked: false, result: null });
        void queryClient.invalidateQueries({ queryKey: [runItemsQueryKey] });
        void queryClient.invalidateQueries({
          queryKey: [runRecordsQueryKey],
        });
      }
    } finally {
      setReconciling(false);
    }
  };

  const renderRunReadUnavailable = (retry: () => void, retrying: boolean) => (
    <section className="mf-run-detail-tabs" aria-label="任务详情与操作记录">
      <RunDetailToolbar
        tab={detailState.tab}
        onTabChange={(tab) => onDetailStateChange({ tab })}
        actions={
          <Button type="button" variant="secondary" disabled>
            导出结果 JSON
          </Button>
        }
      />
      <div className="mf-run-tab-panel">
        <StatusBanner
          variant="warning"
          className="mf-operations-inline-notice"
          title="运行详情暂不可用"
        >
          <p>原任务身份已保留。重新读取此任务可核对进度与结果。</p>
        </StatusBanner>
        <div className="mf-actions mf-run-read-retry">
          <Button type="button" onClick={retry} disabled={retrying}>
            {retrying ? "正在重新读取…" : "重新读取任务"}
          </Button>
        </div>
      </div>
    </section>
  );
  if (!visible) return null;

  const content = (
    <AuthorizedReadBoundary
      query={query}
      unavailableTitle="运行详情暂不可用"
      renderUnavailable={renderRunReadUnavailable}
    >
      {({ data, refresh, isFetching }) => {
        if (data === undefined) {
          return (
            <StatusBanner variant="info" title="正在加载运行详情">
              <p>正在读取该运行的概览。</p>
            </StatusBanner>
          );
        }
        if (!data.ok) {
          if (data.failure.kind === "unavailable")
            return renderRunReadUnavailable(refresh, isFetching);
          return (
            <StatusBanner variant="warning" title={data.failure.title}>
              <p>{data.failure.nextAction}</p>
              <div className="mf-actions">
                <RefreshControl
                  onRefresh={() => query.refetch({ cancelRefetch: false })}
                />
              </div>
            </StatusBanner>
          );
        }
        const run = data.model;
        const admitted = new Set(
          run.manualOrganizeSubmissions.flatMap(
            (entry) => entry.selectedItemIds,
          ),
        );
        const waitingItems =
          run.progress?.available === true
            ? run.progress.dispositions.waiting
            : 0;
        const remainingPlanCount =
          planCandidateCount !== null &&
          linkedPreview !== null &&
          admitted.size > 0
            ? Math.min(
                waitingItems,
                linkedPreview.executionCandidateItemIds.filter(
                  (id) => !admitted.has(id),
                ).length,
              )
            : planCandidateCount;
        const lifecycleVisible =
          run.lifecycle !== null &&
          hasRunLifecycleContent({
            projection: run.lifecycle,
            pendingAction,
            result: controlResult,
            locked,
          });
        const headline = runStatusHeadline(
          run,
          remainingPlanCount,
          preparationStage,
          canConfirmOrganize,
        );
        const confirmableWaiting =
          remainingPlanCount !== null
            ? remainingPlanCount
            : waitingConfirmationOpen(run)
              ? run.progress?.available === true
                ? run.progress.dispositions.waiting
                : null
              : null;
        // The count's real stage: preparation/analysis while this Task's
        // own Files plan does not exist yet, and the confirmation boundary
        // while the current plan's candidates are still unconfirmed. Every
        // other reading keeps the backend's own accounting basis.
        const progressPhase: RunProgressPhase | null =
          preparationStage !== null &&
          preparationStage !== "reading" &&
          preparationStage !== "unreadable"
            ? "preparing"
            : (confirmableWaiting ?? 0) > 0 && waitingItems > 0
              ? "confirming"
              : null;
        return (
          <>
            {/* The admitted preparation's first read and a failed read are
                  explicit states, never an empty panel: the loading notice
                  says the preparation is admitted while its durable state is
                  being read, and the failure notice carries the stage, the
                  admitted-but-not-executed fact, the last known state (or
                  that the new state is unknown) and one explicit re-read
                  action — a GET of this same discovery id, never another
                  preparation POST. */}
            <RunDetailTabs
              runId={run.runId}
              progress={run.progress}
              status={run.status}
              confirmableWaiting={confirmableWaiting}
              remainingFilesReady={headline.remainingFilesReady}
              progressPhase={progressPhase}
              compactProgress={
                headline.compactProgress === true ||
                (TERMINAL_RUN_STATUSES.includes(run.status) &&
                  run.progress?.available === true &&
                  run.progress.kind === "organize")
              }
              state={detailState}
              onStateChange={onDetailStateChange}
              tabSwitchEnabled={!exit.closing && !suspended}
              active={!TERMINAL_RUN_STATUSES.includes(run.status)}
              statusTone={headline.tone ?? runStatusTone(run)}
              flow={
                <>
                  <RunFlowSummary headline={headline} />
                  {!suspended && <RunRetainedSubmissionNotice run={run} />}
                </>
              }
              results={{
                success: run.successItems,
                partial: run.partialItems,
                failed: run.failedOnlyItems,
                uncertain: run.uncertainEffectItems,
                missingResult: run.missingResultItems,
                fileResultCounts: run.fileResultCounts,
              }}
              facts={<RunDetailFacts run={run} />}
              taskActions={
                <>
                  {headline.showContinue && (
                    <Link
                      // The exact Task names this entry, so a focus return
                      // can find the same continuation after the detail body
                      // was rebuilt by a failed then recovered read.
                      id={`mf-run-continue-${run.runId}`}
                      className="mf-button mf-button-primary"
                      to="/operations"
                      search={preparationLinkSearch}
                      // Opening the card is not a list visit: the task
                      // center background stays at its exact scroll
                      // position behind it.
                      resetScroll={false}
                    >
                      继续整理
                    </Link>
                  )}
                  {lifecycleVisible && run.lifecycle !== null && (
                    <RunLifecycleControls
                      projection={run.lifecycle}
                      pendingAction={pendingAction}
                      result={controlResult}
                      locked={locked}
                      reconciling={reconciling}
                      onReconcile={reconcile}
                      onInvoke={(action, expectedVersion) =>
                        void invokeLifecycle(action, expectedVersion)
                      }
                    />
                  )}
                </>
              }
            />
          </>
        );
      }}
    </AuthorizedReadBoundary>
  );
  return (
    <ModalCardShell
      workspaceExit
      layerRef={modal.layerRef}
      closing={exit.closing}
      skipEntrance={handoffEntrance}
      busy={compact ? opening.phase === "loading" : query.isPending}
      title={
        compact || overview === null
          ? "运行详情"
          : (overview.sourceScope ?? commandLabelOf(overview))
      }
      titleId="mf-run-detail-title"
      accessibleName="运行详情"
      description={
        compact ? undefined : "该运行的流程状态、逐文件结果与操作记录。"
      }
      closeLabel="关闭详情"
      closeDisabled={exit.closing}
      closeButtonId="mf-run-detail-close"
      onRequestClose={requestClose}
      cardClassName={`mf-run-detail-card${compact ? " mf-card-opening-compact" : ""}${timedOut ? " mf-card-opening-answered" : ""}`}
      bodyClassName="mf-modal-body-scroll"
      footer={
        timedOut ? (
          <Button
            type="button"
            variant="secondary"
            onClick={retry}
            disabled={opening.phase === "retrying" || exit.closing}
          >
            重新读取任务
          </Button>
        ) : undefined
      }
    >
      {useOpening ? (
        <CardOpeningSurface
          phase={timedOut ? "timeout" : compact ? "loading" : "ready"}
          shown={opening.shown}
        >
          {content}
        </CardOpeningSurface>
      ) : (
        content
      )}
    </ModalCardShell>
  );
}

/**
 * Bounded, secret-free copy for one failed preparation read.  Auth outcomes
 * are deliberately absent: they reuse the shared auth boundary copy so a
 * rejected or forbidden read follows the shared recovery everywhere.
 */
/** The visual tone of the one status-and-progress card. */
type RunStatusTone =
  "pending" | "running" | "attention" | "success" | "failure" | "neutral";

/**
 * The card tone comes only from the durable flow status and its independent
 * file facts. A completed flow with mixed or unconfirmed files is not painted
 * as an all-success card; a failed/cancelled flow never turns green.
 */
function runStatusTone(run: RunSummary): RunStatusTone {
  if (run.status === "failed") return "failure";
  if (run.status === "cancelled") return "attention";
  if (run.status === "running") return "running";
  if (run.status === "waiting" || run.attention) return "attention";
  if (run.status === "pending") return "pending";
  if (run.status === "completed") {
    if (run.recoveredCompletion) return "success";
    if (
      (run.fileResultCounts?.partial ?? run.partialItems ?? 0) > 0 ||
      (run.fileResultCounts?.failed ?? run.failedOnlyItems ?? 0) > 0 ||
      (run.fileResultCounts?.uncertain ?? run.uncertainEffectItems ?? 0) > 0 ||
      (run.fileResultCounts?.missing ?? run.missingResultItems ?? 0) > 0 ||
      run.problemTypes.length > 0
    ) {
      return "attention";
    }
    if ((run.fileResultCounts?.success ?? run.successItems ?? 0) > 0)
      return "success";
  }
  return "neutral";
}

/** How many durable items are in the waiting disposition, if published. */
function waitingItemCount(run: RunSummary): number | null {
  if (run.progress?.available !== true) return null;
  return run.progress.dispositions.waiting;
}

/**
 * Whether the waiting disposition is the exact Files confirmation the shared
 * "继续整理" action opens. The plan read supplies the current candidate range;
 * before that read settles, only an organize-kind progress model with an open
 * continuation and no current business problem can name the waiters as the
 * same Files confirmation. A recognition/metadata/classification wait is not
 * a plan to confirm.
 */
function waitingConfirmationOpen(run: RunSummary): boolean {
  return (
    run.filesPreparation?.continuable === true &&
    run.progress?.available === true &&
    run.progress.kind === "organize" &&
    run.progress.dispositions.waiting > 0 &&
    run.problemTypes.length === 0
  );
}

/**
 * The exact durable stage of the selected Task's own Files preparation while
 * it has not published a plan yet.
 *
 * Only the discovery read proves this stage: a Task `pending`/`running` status
 * alone does not admit that execution was confirmed, and the plan summary can
 * only be confirmed after it exists. `reading`/`unreadable` keep the honest
 * limit of what this page can verify instead of guessing an execution state.
 */
type RunPreparationStage =
  | "reading"
  | "unreadable"
  | "queued"
  | "discovering"
  | "waiting-stability"
  | "analyzing"
  | "plan-pending"
  | "plan-frozen"
  | "stopped";

/** Map one linked discovery to its pre-plan stage, or null once it has a plan. */
function preparationStageOf(
  discovery: OrganizeDiscoveryModel,
): RunPreparationStage | null {
  if (discovery.previewId !== null) {
    return null;
  }
  switch (discovery.status) {
    case "queued":
      return "queued";
    case "running":
      return "discovering";
    case "waiting_stability":
      return "waiting-stability";
    case "analyzing":
      return "analyzing";
    case "completed":
    case "partial_success":
      return discovery.frozen ? "plan-frozen" : "plan-pending";
    case "failed":
    case "cancelled":
      return "stopped";
    default:
      return null;
  }
}

/** The actual preparation stage, never an execution claim it has not reached. */
function preparationHeadline(stage: RunPreparationStage): {
  readonly title: string;
  readonly copy: string;
} {
  switch (stage) {
    case "reading":
      return {
        title: "正在读取准备状态",
        copy: "任务状态与文件结果以下方持久记录为准。",
      };
    case "unreadable":
      return {
        title: "准备状态暂时无法读取",
        copy: "任务状态与文件结果以下方持久记录为准。",
      };
    case "queued":
      return {
        title: "准备已受理，正在排队",
        copy: "后台尚未开始检查所选文件；确认前不会执行整理。",
      };
    case "discovering":
      return {
        title: "正在检查所选文件",
        copy: "检查完成后继续分析与生成方案；确认前不会执行整理。",
      };
    case "waiting-stability":
      return {
        title: "正在等待来源文件稳定",
        copy: "文件稳定后继续检查所选范围；确认前不会执行整理。",
      };
    case "analyzing":
      return {
        title: "正在分析并生成方案",
        copy: "方案生成后可核对并确认整理；确认前不会执行整理。",
      };
    case "plan-pending":
      return {
        title: "准备已完成，等待生成方案",
        copy: "后台生成方案后才能确认整理；确认前不会执行整理。",
      };
    case "plan-frozen":
      return {
        title: "正在生成整理方案",
        copy: "来源已冻结，方案生成后在本页核对；确认前不会执行整理。",
      };
    case "stopped":
      return {
        title: "准备未完成",
        copy: "本次没有生成可确认方案。可展开对应文件的证据查看原因。",
      };
  }
}

interface RunHeadline {
  readonly compactProgress?: boolean;
  readonly remainingFilesReady?: boolean;
  readonly title: string;
  readonly copy: string;
  readonly tone?: RunStatusTone;
  readonly showContinue?: boolean;
}

const FILE_RECOVERY_HEADLINE: RunHeadline = {
  title: "等待处理",
  copy: "在下方展开对应文件的证据，查看原因和可用操作。",
  tone: "attention",
  compactProgress: true,
};

/** The waiting title and its exact range, never a whole-Task running guess. */
function waitingHeadline(
  run: RunSummary,
  waiting: number,
  mixed: boolean,
  planCandidateCount: number | null,
  preparationStage: RunPreparationStage | null,
  canConfirmOrganize: boolean,
): RunHeadline {
  if (
    run.progress?.available === true &&
    run.progress.filesRecoveryConfirmationPending
  ) {
    return {
      title: mixed ? "部分文件等待确认" : "等待确认",
      copy: "在下方展开对应文件的证据，核对新方案并确认继续整理。",
      tone: "attention",
      compactProgress: true,
    };
  }
  // The current plan is the exact confirmable range once it is readable. A
  // pending/failed plan read never guesses: the durable waiting count and the
  // existing continuation remain the verifiable facts.
  const confirmableRange =
    planCandidateCount ?? (waitingConfirmationOpen(run) ? waiting : 0);
  const remaining = Math.max(waiting - confirmableRange, 0);
  const confirmed = run.manualOrganizeSubmissions.length;
  const prefix = confirmed > 0 ? `已有 ${confirmed} 次确认记录被受理；` : "";
  if (mixed) {
    if (confirmableRange > 0) {
      return {
        title: "部分文件等待确认",
        copy: `${prefix}${confirmableRange} 个文件等待确认${remaining > 0 ? `，另有 ${remaining} 个等待处理` : ""}，其余文件正在处理或排队；已执行文件的结果保留在下方。`,
      };
    }
    return {
      title: "部分文件等待处理",
      copy: `${prefix}${waiting} 个文件等待处理，其余文件正在处理或排队；已执行文件的结果保留在下方。`,
      compactProgress: run.problemTypes.length > 0,
      tone: "attention",
    };
  }
  if (confirmableRange > 0) {
    const showContinue =
      canConfirmOrganize &&
      run.filesPreparation?.continuable === true &&
      run.lifecycle?.cancellationRequested !== true;
    const nextStep = showContinue
      ? `点击右上角「继续整理」，核对 ${confirmableRange} 个文件的方案。`
      : "在下方展开对应文件的证据，核对方案。";
    const settledSubset =
      confirmed > 0 &&
      remaining === 0 &&
      run.problemTypes.length === 0 &&
      run.progress?.available === true &&
      run.progress.processed !== null &&
      run.progress.processed > waiting;
    return {
      title: "等待确认",
      remainingFilesReady: settledSubset,
      compactProgress:
        settledSubset ||
        (preparationStage === null &&
          confirmed === 0 &&
          remaining === 0 &&
          run.problemTypes.length === 0),
      copy: `${settledSubset ? "" : prefix}${remaining > 0 ? `${confirmableRange} 个文件可确认，另有 ${remaining} 个等待处理。` : ""}${nextStep}`,
      tone: "attention",
      showContinue,
    };
  }
  if (run.problemTypes.length > 0) {
    return FILE_RECOVERY_HEADLINE;
  }
  return {
    title: "等待处理",
    copy: `${prefix}${waiting} 个文件尚未结束。可展开对应文件的证据查看当前状态。`,
  };
}

/** The card title and its one-sentence truthful explanation. */
function runStatusHeadline(
  run: RunSummary,
  planCandidateCount: number | null,
  preparationStage: RunPreparationStage | null,
  canConfirmOrganize: boolean,
): RunHeadline {
  const success = run.fileResultCounts?.success ?? run.successItems ?? 0;
  const partial = run.fileResultCounts?.partial ?? run.partialItems ?? 0;
  const failed = run.fileResultCounts?.failed ?? run.failedOnlyItems ?? 0;
  const uncertain =
    run.fileResultCounts?.uncertain ?? run.uncertainEffectItems ?? 0;
  const missing = run.fileResultCounts?.missing ?? run.missingResultItems ?? 0;
  const waiting = waitingItemCount(run);
  // A known pre-plan stage (queued/discovering/analyzing/..., including a
  // stopped preparation) is the durable proof that no plan exists yet, so it
  // wins over a fallback confirmation guess. A reading/unreadable preparation
  // proves nothing and falls through to the accepted waiting evidence instead
  // of inventing a stage.
  const knownPreparation =
    preparationStage !== null &&
    preparationStage !== "reading" &&
    preparationStage !== "unreadable";
  const progress = run.progress?.available === true ? run.progress : null;
  const queued =
    progress !== null &&
    progress.dispositions.active === 0 &&
    progress.dispositions.pending > 0;
  const organizeQueued: RunHeadline = {
    title: "已受理，等待执行",
    copy: "",
    compactProgress: true,
  };
  // While a saved decision is being analyzed its item can move out of the
  // waiting disposition. The durable problem still belongs to this file,
  // and its analysis stage is shown in the expanded evidence.
  if (
    !TERMINAL_RUN_STATUSES.includes(run.status) &&
    run.problemTypes.length > 0 &&
    (preparationStage === "analyzing" || (!knownPreparation && waiting === 0))
  ) {
    return FILE_RECOVERY_HEADLINE;
  }
  switch (run.status) {
    case "completed":
      if (run.recoveredCompletion) {
        return {
          title: "流程已完成（恢复成功）",
          copy: "必要文件效果均已验证，原处理记录仍可查阅。",
        };
      }
      if (uncertain > 0) {
        return {
          title: "流程已完成，文件效果待核对",
          copy: "执行已尝试但目标效果尚未确认；展开文件证据核对，不要直接重放。",
        };
      }
      if (missing > 0) {
        return {
          title: "流程已完成，有文件结果缺失",
          copy: "展开文件证据，查看最后已知状态。",
        };
      }
      if (partial > 0 || (failed > 0 && success > 0)) {
        return {
          title: "流程已完成，文件结果不一",
          copy: "展开对应文件的证据，核对失败原因或附件结果。",
        };
      }
      if (failed > 0) {
        return {
          title: "流程已完成，有文件失败",
          copy: "展开失败文件的证据，查看失败阶段和已知影响。",
        };
      }
      if (success > 0) {
        return { title: "流程已完成", copy: "" };
      }
      if (run.problemTypes.length > 0) {
        return {
          title: "流程已完成，仍有待处理项",
          copy: "同一任务的问题保留在对应文件中，可逐项处理。",
        };
      }
      if (run.progress?.available === true) {
        const control =
          run.progress.dispositions.skipped +
          run.progress.dispositions.ignored +
          run.progress.dispositions.cancelled;
        if (control > 0) {
          return {
            title: "流程已完成，没有执行文件操作",
            copy: "跳过与忽略决定保留在原任务。",
          };
        }
      }
      return {
        title: "流程已完成",
        copy:
          run.totalItems === 0
            ? "该任务没有需要处理的文件。"
            : "该任务没有记录成功的文件操作。",
      };
    case "failed":
      return run.filesPreparationPrimaryLimit
        ? {
            title: "准备阶段超限，本次未执行整理",
            copy: "最多支持 100 个主文件，请缩小选择范围后重新发起。",
          }
        : {
            title: "任务流程失败",
            copy: "流程在结束前失败；各文件已验证的效果仍可查阅。",
          };
    case "cancelled":
      return {
        title: "任务已取消",
        copy: "未开始的操作已停止，已完成的文件效果继续保留。",
      };
    case "running": {
      if (knownPreparation) {
        return preparationHeadline(preparationStage);
      }
      if (run.progress?.available === true && waiting !== null && waiting > 0) {
        const active =
          run.progress.dispositions.active + run.progress.dispositions.pending;
        return waitingHeadline(
          run,
          waiting,
          active > 0,
          planCandidateCount,
          preparationStage,
          canConfirmOrganize,
        );
      }
      // Only a reading/unreadable preparation remains here; a published
      // waiting range above is the stronger verifiable fact.
      if (preparationStage !== null) {
        return preparationHeadline(preparationStage);
      }
      if (queued) {
        return progress?.kind === "organize"
          ? organizeQueued
          : {
              title: "已受理，等待执行",
              copy: "后台尚未开始处理这些文件；文件结果将在执行后独立记录。",
            };
      }
      if (run.currentStage === "organizing") {
        return {
          title: "正在整理文件",
          copy: "",
          compactProgress: progress?.kind === "organize",
        };
      }
      if (run.currentStage === "scanning") {
        return {
          title: "正在扫描文件",
          copy: "扫描完成后继续分析与整理；文件结果以后端记录为准。",
        };
      }
      if (run.currentStage === "processing") {
        return {
          title: "正在分析文件",
          copy: "分析完成后继续整理；文件结果以后端记录为准。",
        };
      }
      if (run.currentStage === "multiple") {
        return {
          title: "正在处理多个阶段",
          copy: "文件结果与后续阶段以后端记录为准。",
        };
      }
      return {
        title: "正在处理",
        copy: "文件结果与当前阶段以后端记录为准。",
      };
    }
    case "waiting":
    case "pending":
      if (knownPreparation) {
        return preparationHeadline(preparationStage);
      }
      if (waiting !== null && waiting > 0) {
        const mixed =
          run.progress?.available === true &&
          run.progress.dispositions.active + run.progress.dispositions.pending >
            0;
        return waitingHeadline(
          run,
          waiting,
          mixed,
          planCandidateCount,
          preparationStage,
          canConfirmOrganize,
        );
      }
      if (preparationStage !== null) {
        return preparationHeadline(preparationStage);
      }
      if (run.status === "pending" && queued && progress?.kind === "organize") {
        return organizeQueued;
      }
      return run.status === "waiting"
        ? {
            title: "等待处理",
            copy: "同一任务仍有文件需要决定或确认。",
          }
        : {
            title: "已受理，等待执行",
            copy: "后台尚未开始处理；文件结果将在执行后独立记录。",
          };
    default:
      return {
        title: "任务状态证据不足",
        copy: "当前读取没有足够的流程证据，已记录的文件结果仍可查阅。",
      };
  }
}

/**
 * The selected run's readable status card (Slice50 RO-1 / V2-UX-006,
 * Slice59 AC-06).
 *
 * The first block answers "流程到哪一步、有什么要处理": the durable flow status
 * and the next action. The corresponding file evidence carries its type and
 * reasons. Progress and actions are rendered separately by `RunDetailTabs`.
 */
function RunFlowSummary({ headline }: { readonly headline: RunHeadline }) {
  return (
    <div className="mf-run-fact-flow">
      <h3 className="mf-run-status-title">{headline.title}</h3>
      {headline.copy !== "" && (
        <p className="mf-run-status-copy">{headline.copy}</p>
      )}
    </div>
  );
}

function RunDetailFacts({ run }: { readonly run: RunSummary }) {
  const hasDiagnostics =
    run.workerId !== null || run.configurationSnapshotId !== null;
  return (
    <details className="mf-run-fact-diagnostics">
      <summary>任务信息与技术诊断</summary>
      <section className="mf-run-fact-meta" aria-label="任务信息">
        <dl className="mf-dashboard-facts">
          <div>
            <dt>触发方式</dt>
            <dd>{RUN_TRIGGER_LABELS[run.trigger]}</dd>
          </div>
          <div>
            <dt>目标范围</dt>
            <dd>{run.targetScope ?? "历史目标范围证据不可用"}</dd>
          </div>
          <div>
            <dt>创建时间</dt>
            <dd>{formatDate(run.createdAt)}</dd>
          </div>
          <div>
            <dt>更新时间</dt>
            <dd>{formatDate(run.updatedAt)}</dd>
          </div>
        </dl>
      </section>
      {hasDiagnostics && (
        <dl className="mf-dashboard-facts">
          {run.workerId !== null && (
            <div>
              <dt>Worker</dt>
              <dd>{run.workerId}</dd>
            </div>
          )}
          {run.configurationSnapshotId !== null && (
            <div>
              <dt>固定配置</dt>
              <dd>{run.configurationSnapshotId}</dd>
            </div>
          )}
        </dl>
      )}
    </details>
  );
}
