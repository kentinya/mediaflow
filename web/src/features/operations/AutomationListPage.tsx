/**
 * V2 Automation workspace — reference-aligned inventory.
 *
 * Two sibling tabs share one shell: `任务列表` (the bounded definition
 * inventory) and `执行记录` (read-only admitted-run records). Runtime settings
 * live in the separate System Settings route; a `tab` value outside the two
 * closed tabs is the ordinary list fallback, never a redirect or hidden page.
 * Every number and row
 * comes from a backend read; nothing is filtered, aggregated or authorized in
 * the browser.
 *
 * The submitted tab, record filters and server page cursor live in
 * the route search, so a reload, a reconnect and a return from an edit card
 * re-read the same population instead of resetting to a local default.
 *
 * Reading never creates a Draft, a Job, a Task, a grant or a Storage/Provider
 * effect, and no record row offers a recovery command: after a durable formal
 * organizing Task exists, Task Center owns execution recovery.
 */

import { readOpeningCard } from "../../shared/ui/card-opening-read";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Link,
  useLocation,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import {
  AUTOMATION_RETURN_KEY,
  automationReturnSearch,
  readAutomationReturnContext,
} from "../../shared/navigation/automation-return";
import { useAuthGeneration, useAuthToken } from "../../shared/api/auth-context";
import { authStore } from "../../shared/api/auth-store";
import { useNotificationFormSignIn } from "../../shared/auth/form-sign-in";
import type { CommandSubmission } from "../../shared/ui/command-submission";
import { ApiReadError } from "../../shared/api/api-errors";
import {
  admitAutomationRunOnce,
  fetchAutomationDefinitions,
  fetchAutomationFormAuthority,
  fetchAutomationRecords,
  fetchAutomationTaskDefinitionRow,
  reconcileAutomationRunOnce,
  type AutomationDefinitionsRead,
  type AutomationRecordsRead,
} from "../../shared/api/api-client";
import {
  AUTOMATION_RECEIPT_PENDING,
  COMMAND_TIMEOUT_MESSAGE,
  startAutomationLifecycleSubmission,
} from "./automation-receipt";
import {
  readPendingAutomationPublication,
  writePendingAutomationPublication,
} from "./automation-publication-session";
import { usePrincipalIdentity } from "./principal-identity-query";
import {
  beginRunOnceSubmission,
  clearRunOnceIntent,
} from "./automation-run-once-session";
import { clearCopyIntent, readCopySession } from "./automation-copy-session";
import {
  AutomationRecordsReadError,
  automationListQueryKey,
  automationRecordsInfiniteQueryKey,
  automationRecordsQueryOptions,
} from "./automation-query";
import {
  AUTOMATION_TABS,
  AUTOMATION_TAB_LABELS,
  AutomationDefinitionRow,
  AutomationMetricCards,
  AutomationRecordRow,
  type AutomationTab,
} from "./AutomationInventory";
import {
  AuthorizedReadBoundary,
  useAuthorizedReadAuthorityRecovery,
} from "../../shared/auth/AuthorizedReadBoundary";
import { PageHeader } from "../../shared/ui/PageHeader";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import {
  READ_REVEAL_DELAY_MS,
  READ_REVEAL_LIST_DELAY_MS,
  READ_REVEAL_MINIMUM_MS,
  useReadHint,
  useReadReveal,
  useReservedReadWait,
} from "../../shared/ui/read-reveal";
import { ReadWaitStatus } from "../../shared/ui/read-wait-status";
import { historyEntryKeyFromState } from "../../shared/navigation/history-entry";
import {
  beginUserScrollIntent,
  captureScrollAnchor,
  isDocumentScrollKeyboardEvent,
  isFocusNavigationKeyboardEvent,
  scheduleScrollAnchorRestore,
  userScrollHasMoved,
  userScrollIsActive,
  type ScrollAnchor,
  type UserScrollIntentState,
} from "../../shared/navigation/scroll-anchor";
import {
  readAutomationListSnapshot as readStoredAutomationListSnapshot,
  writeAutomationListSnapshot,
} from "./automation-list-return";
import {
  INVENTORY_HIGHLIGHT_MS,
  captureRowRemoval,
  focusAvailableEntry,
  locateInventoryRow,
} from "../../shared/ui/inventory-row-feedback";
import { useInventoryReadback } from "../../shared/ui/inventory-readback";
import { takeDirectCard } from "../../shared/navigation/direct-card";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import { AutomationCreateDialog } from "./AutomationCreateDialog";
import { AutomationEditDialog } from "./AutomationEditDialog";
import { AutomationCopyDialog } from "./AutomationCopyDialog";
import {
  AutomationRemovalDialog,
  type RemovalOutcomeMeta,
} from "./AutomationRemovalDialog";
import { AutomationRunOnceConfirmDialog } from "./AutomationRunOnceConfirmDialog";
import { AutomationReadbackNotice } from "./AutomationReadbackNotice";
import {
  AutomationSuccessToast,
  type AutomationSuccessToastModel,
} from "./AutomationSuccessToast";
import type {
  AutomationActiveConfigurationModel,
  AutomationDefinitionDocumentModel,
  AutomationDefinitionModel,
  AutomationDefinitionsPage,
  AutomationLatestRunModel,
  AutomationRecordsPage,
  AutomationRecordModel,
} from "../../entities/operations/automation";

const EMPTY_RECORD_IDS: ReadonlySet<string> = new Set<string>();

let automationListVisitCounter = 0;
function nextAutomationListVisit(): string {
  return `automation-list-${(automationListVisitCounter += 1)}`;
}

let automationRecordsEpochCounter = 0;
function nextAutomationRecordsEpoch(): number {
  return (automationRecordsEpochCounter += 1);
}

const RECORD_STATUS_OPTIONS = [
  ["", "全部结果"],
  // Slice 48 RO-4: the outcome is the Task flow status — "已完成" says the
  // flow ended, never that every file succeeded; a cancellation is its own
  // flow outcome in the records.
  ["completed", "已完成"],
  ["failed", "失败"],
  ["cancelled", "已取消"],
  ["running", "进行中"],
  ["pending", "等待执行"],
  ["waiting", "等待中"],
  ["unknown", "状态未知"],
] as const;

const RECORD_TRIGGER_OPTIONS = [
  ["", "全部触发方式"],
  ["scheduled", "定时触发"],
  ["manual", "手动运行一次"],
] as const;

/** The bounded weekday-free date/time input values the backend accepts (UTC). */
const RECORD_TIME_TOKEN = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/;

function tabFromSearch(value: unknown): AutomationTab {
  return typeof value === "string" &&
    (AUTOMATION_TABS as readonly string[]).includes(value)
    ? (value as AutomationTab)
    : "definitions";
}

/** One route search value that only ever carries a safe, bounded string. */
function searchText(
  searchParams: Record<string, unknown>,
  key: string,
): string {
  const value = searchParams[key];
  return typeof value === "string" ? value : "";
}

/**
 * Normalize a date/datetime input into the UTC instant the records API accepts.
 *
 * The operator's browser `datetime-local` value has no timezone; it is read as
 * UTC (the metric calendar is the *system* timezone, separately published) so
 * the submitted window is unambiguous and the backend's UTC-only grammar is
 * satisfied. An out-of-grammar value is not submitted at all.
 */
function utcBoundary(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "" || !RECORD_TIME_TOKEN.test(trimmed)) {
    return null;
  }
  const normalized = trimmed.includes("T") ? trimmed : `${trimmed}T00:00`;
  const withSeconds =
    normalized.length === 16 ? `${normalized}:00` : normalized;
  return `${withSeconds}+00:00`;
}

/** The list search keys a create dialog may preserve on open/close. */
const LIST_SEARCH_KEYS = [
  "tab",
  "sort",
  "rstatus",
  "rtrigger",
  "rdefinition",
  "rfrom",
  "rto",
] as const;

/**
 * Values that describe the ordinary list even when they are written into the
 * URL. The create link publishes them explicitly while the operator may have
 * arrived from a URL that omitted them, so both forms must identify the same
 * list for scroll restoration.
 */
const DEFAULT_LIST_SEARCH: Readonly<Record<string, string>> = {
  tab: "definitions",
  sort: "id",
  dir: "next",
};

function findAutomationDefinitionRow(id: string): HTMLElement | null {
  return (
    Array.from(
      document.querySelectorAll<HTMLTableRowElement>(
        "[data-automation-definition-row]",
      ),
    ).find((row) => row.dataset.automationDefinitionRow === id) ?? null
  );
}

function listSearchKey(searchParams: Record<string, unknown>): string {
  return JSON.stringify(
    Object.entries(listSearchForClose(searchParams))
      .filter(([key, value]) => DEFAULT_LIST_SEARCH[key] !== value)
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

function listSearchForClose(
  searchParams: Record<string, unknown>,
): Record<string, string> {
  const definitions = tabFromSearch(searchParams.tab) === "definitions";
  const search: Record<string, string> = {};
  for (const key of LIST_SEARCH_KEYS) {
    if (definitions && key === "sort") continue;
    const value = searchParams[key];
    if (typeof value === "string" && value !== "") search[key] = value;
  }
  return search;
}

function runOnceRefusalReadsCurrent(status: number, code: string): boolean {
  return status === 404 || code === "definition_changed";
}

/**
 * A full organizing queue and a definition another page already removed are
 * ordinary list refusals: the fixed draft presents each of them as the wide,
 * closable error notice that stays for six seconds.  Only the
 * configuration-changed result keeps the compact lifecycle row.
 */
function runOnceRefusalUsesResultNotice(status: number, code: string): boolean {
  return (
    (status === 409 && code === "queue_full") ||
    (status === 404 && code === "run_once_rejected")
  );
}

function rejectedRunOnceMessage(status: number, code: string) {
  if (code === "definition_changed")
    return "未运行：配置已更新。请从任务列表重新确认。";
  if (code === "queue_full") return "当前整理任务已满，本次提交未受理。";
  if (code === "scope_root_invalid" || code === "resource_library_unavailable")
    return "保存的来源范围或资源库当前不可用，本次提交未受理。";
  if (status === 401) return "登录身份已失效，本次提交未受理。";
  if (status === 403) return "当前身份没有运行一次的权限，本次提交未受理。";
  if (status === 404) return "这项任务已不存在，本次提交未受理。";
  if (status === 503) return "运行服务暂不可用，本次提交未受理。";
  return "本次运行未受理，请刷新后重试。";
}

type ReadBackDefinition = Pick<
  AutomationDefinitionDocumentModel,
  "id" | "name" | "enabled"
> &
  Partial<AutomationDefinitionDocumentModel>;

type SaveReadbackAction = "create" | "edit" | "copy";

interface AutomationListReadbackMeta {
  readonly kind: "save" | "remove" | "runonce";
  readonly sequence: number;
  readonly definition?: ReadBackDefinition;
  readonly action?: SaveReadbackAction;
  readonly matchedMessage?: string;
  readonly sourceId?: string | null;
  readonly removalFocus?: boolean;
  readonly focusId?: string;
}

interface SaveHandoffMeta {
  readonly matchedMessage?: string;
}

function matchesReadBack(
  current: AutomationDefinitionDocumentModel,
  expected: ReadBackDefinition,
) {
  return Object.entries(expected).every(
    ([field, value]) =>
      current[field as keyof AutomationDefinitionDocumentModel] === value,
  );
}

function removalContinuationEntry(index: number): HTMLElement | null {
  const rows = Array.from(
    document.querySelectorAll<HTMLTableRowElement>(
      '[aria-label="自动化任务"] tbody tr',
    ),
  );
  if (rows.length === 0) return null;
  const order = [
    ...rows.slice(Math.max(0, index)),
    ...rows.slice(0, Math.max(0, index)).reverse(),
  ];
  for (const row of order) {
    const entry = row.querySelector<HTMLElement>(
      "[data-automation-remove-entry]",
    );
    if (entry !== null) return entry;
  }
  return null;
}

export function AutomationListPage({
  createDialogOpen = false,
  editDefinitionId,
}: {
  readonly createDialogOpen?: boolean;
  /** The saved definition whose shared edit card is open over this list. */
  readonly editDefinitionId?: string;
}) {
  const token = useAuthToken();
  const authGeneration = useAuthGeneration();
  const navigate = useNavigate();
  const location = useLocation();
  // The route search is the single source of truth for the submitted tab,
  // record filters and server page cursor, so a deep entry, a
  // reload and a reconnect always read the same population.
  const searchParams = useSearch({ strict: false }) as Record<string, unknown>;
  const queryClient = useQueryClient();
  const listKey = listSearchKey(searchParams);
  const historyEntryKey = historyEntryKeyFromState(location.state);
  const historyEntryKeyRef = useRef(historyEntryKey);
  if (location.pathname.startsWith("/operations/automation")) {
    historyEntryKeyRef.current = historyEntryKey;
  }
  const tab = tabFromSearch(searchText(searchParams, "tab"));
  const [listVisit] = useState(() => {
    const id = nextAutomationListVisit();
    const stored =
      token === null
        ? null
        : readStoredAutomationListSnapshot(
            token,
            authGeneration,
            historyEntryKey,
          );
    const usable =
      stored !== null && stored.tab === tab && stored.listKey === listKey
        ? stored
        : null;
    const key = [automationListQueryKey, "id", token, id] as const;
    if (usable !== null && queryClient.getQueryData(key) === undefined) {
      queryClient.setQueryData(key, {
        pages: usable.pages,
        pageParams: usable.pages.map((_, index) => {
          if (index === 0) return null;
          const previous = usable.pages[index - 1];
          return previous !== undefined && previous.ok
            ? previous.model.nextCursor
            : null;
        }),
      });
    }
    return { id, snapshot: usable };
  });
  const definitionsQueryKey = useMemo(
    () => [automationListQueryKey, "id", token, listVisit.id] as const,
    [listVisit.id, token],
  );
  const returnToList = useRef<{
    readonly key: string;
    readonly search: Record<string, string>;
  } | null>(null);
  const toastSequence = useRef(0);
  const [successToast, setSuccessToast] =
    useState<AutomationSuccessToastModel | null>(null);
  const [copySourceId, setCopySourceId] = useState<string | null>(null);
  const copySourceReadbackRef = useRef<string | null>(null);
  const [localCreateOpen, setLocalCreateOpen] = useState(false);
  const [localEditId, setLocalEditId] = useState<string | undefined>(undefined);
  const createOpen = createDialogOpen || localCreateOpen;
  const editOpenId = editDefinitionId ?? localEditId;
  const editDialogOpen = typeof editOpenId === "string" && editOpenId !== "";
  const [removalSource, setRemovalSource] = useState<{
    readonly id: string;
    readonly name: string;
  } | null>(null);
  // A confirmed removal starts its list read while the card still holds the
  // progress minimum. The readable snapshot it was confirmed over stays on
  // screen until that exit, so the row change is presented afterwards.
  const [removalHold, setRemovalHold] =
    useState<AutomationDefinitionsRead | null>(null);
  const removalReadStarted = useRef(false);
  const removalFocusPending = useRef(false);
  const removalFocusTarget = useRef<"same" | "continuation">("continuation");
  const removalFocusId = useRef("");
  // The row position the operator just removed, captured before its command so
  // the settled list can continue from the row that took its place.
  const removedRowIndexRef = useRef(0);
  const recordsReadbackFocusRef = useRef(false);
  const [runOnceSource, setRunOnceSource] =
    useState<AutomationDefinitionModel | null>(null);
  const [highlightedDefinitionId, setHighlightedDefinitionId] = useState<
    string | null
  >(null);
  const savedRowFocusRef = useRef<string | null>(null);
  const [savedRowFocusRequest, setSavedRowFocusRequest] = useState(0);
  const [supplementedDefinitions, setSupplementedDefinitions] = useState<
    Readonly<
      Record<
        string,
        {
          readonly item: AutomationDefinitionModel;
          readonly activeConfiguration: AutomationActiveConfigurationModel | null;
        }
      >
    >
  >({});
  const [savedPlacement, setSavedPlacement] = useState<{
    readonly id: string;
    readonly action: SaveReadbackAction;
    readonly sourceId: string | null;
    readonly sourceVisible: boolean;
    readonly sourceRemoved: boolean;
    readonly activeConfiguration: AutomationActiveConfigurationModel | null;
  } | null>(null);
  const [definitionRebuilding, setDefinitionRebuilding] = useState(false);
  const [definitionRebuildFailed, setDefinitionRebuildFailed] = useState(false);
  const definitionRebuildRunRef = useRef(0);
  const [definitionRefreshFailure, setDefinitionRefreshFailure] =
    useState(false);
  const [definitionRefreshRunning, setDefinitionRefreshRunning] =
    useState(false);
  const definitionRefreshFailureRef = useRef(false);
  definitionRefreshFailureRef.current = definitionRefreshFailure;
  const definitionRefreshRunRef = useRef(0);
  const definitionsPagesRef = useRef<readonly AutomationDefinitionsRead[]>([]);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const generationRef = useRef(authGeneration);
  generationRef.current = authGeneration;
  const tabRef = useRef(tab);
  const listKeyRef = useRef(listKey);
  if (location.pathname.startsWith("/operations/automation")) {
    tabRef.current = tab;
    listKeyRef.current = listKey;
  }
  const scrollYRef = useRef(
    listVisit.snapshot?.scrollY ??
      (typeof window === "undefined" ? 0 : window.scrollY),
  );
  const scrollRestoreRef = useRef<ScrollAnchor | null>(
    listVisit.snapshot?.tab === "definitions"
      ? (listVisit.snapshot.anchor ?? {
          id: "",
          top: 0,
          scrollY: listVisit.snapshot.scrollY,
        })
      : null,
  );
  const scrollAnchorRef = useRef<ScrollAnchor | null>(null);
  const scrollRestoreCancelRef = useRef<(() => void) | null>(null);
  const pendingAnchorApplyRef = useRef(scrollRestoreRef.current !== null);
  const awaitingRebuildRef = useRef(scrollRestoreRef.current !== null);
  const userScrollIntentRef = useRef<UserScrollIntentState | null>(null);
  const restoringAnchorRef = useRef(false);
  const restoreTimerRef = useRef<number | null>(null);
  const [anchorTick, setAnchorTick] = useState(0);
  const [listReadbackMeta, setListReadbackMeta] =
    useState<AutomationListReadbackMeta | null>(null);
  const listReadbackMetaRef = useRef<AutomationListReadbackMeta | null>(null);
  const appliedListReadbackRef = useRef(0);
  const readbackSequenceRef = useRef(0);
  const pendingListReadRef = useRef<Promise<void> | null>(null);
  const readbackBaselineActiveRef =
    useRef<AutomationActiveConfigurationModel | null>(null);
  const runOnceReadStarted = useRef(false);
  /* eslint-disable react-hooks/set-state-in-effect -- A one-shot direct URL handoff opens the requested session card once after navigation. */
  useEffect(() => {
    if (location.pathname !== "/operations/automation" || token === null)
      return;
    const payload = takeDirectCard("automation");
    if (payload === null || typeof payload !== "object") return;
    const value = payload as {
      readonly kind?: string;
      readonly definitionId?: string;
      readonly sourceId?: string;
      readonly owner?: string;
    };
    if (value.owner !== undefined && value.owner !== token) return;
    if (value.kind === "new") {
      abandonOpening();
      setLocalCreateOpen(true);
      return;
    }
    if (
      value.kind === "edit" &&
      typeof value.definitionId === "string" &&
      value.definitionId.length > 0
    ) {
      abandonOpening();
      setLocalEditId(value.definitionId);
      return;
    }
    if (
      value.kind === "copy" &&
      typeof value.sourceId === "string" &&
      value.sourceId.length > 0
    ) {
      copySourceReadbackRef.current = value.sourceId;
      abandonOpening();
      setCopySourceId(value.sourceId);
    }
  }, [location.pathname, token]);
  /* eslint-enable react-hooks/set-state-in-effect */
  const saveHandoffSequenceRef = useRef(0);
  const [pagedSaveReadback, setPagedSaveReadback] = useState<{
    readonly definition: ReadBackDefinition;
    readonly action: SaveReadbackAction;
    readonly matchedMessage?: string;
    readonly sourceId?: string | null;
    readonly sequence: number;
  } | null>(null);
  const [pagedSaveReadbackChecking, setPagedSaveReadbackChecking] =
    useState(false);
  const rowMotion = useRef<(() => void) | null>(null);
  // A Task Center record round trip returns here with the exact `执行记录` list
  // state it left. The marker is consumed once and dropped, so the URL stays
  // the single source of truth and a later reconnect restores the same view.
  useEffect(() => {
    const context = readAutomationReturnContext(searchParams);
    if (context === null) {
      return;
    }
    void navigate({
      to: "/operations/automation",
      search: automationReturnSearch(context),
      replace: true,
    });
    // Restore only on the transition into a context-bearing URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams[AUTOMATION_RETURN_KEY]]);
  const recordStatus = searchText(searchParams, "rstatus");
  const recordTrigger = searchText(searchParams, "rtrigger");
  const recordDefinition = searchText(searchParams, "rdefinition");
  const recordFrom = searchText(searchParams, "rfrom");
  const recordTo = searchText(searchParams, "rto");
  const [recordExpansion, setRecordExpansion] = useState<{
    readonly key: string;
    readonly ids: ReadonlySet<string>;
    readonly last: string | null;
  } | null>(null);
  const recordsViewKey = JSON.stringify({
    definition: recordDefinition.trim(),
    trigger: recordTrigger,
    status: recordStatus,
    from: recordFrom,
    to: recordTo,
  });
  const expandedRecordIds =
    recordExpansion?.key === recordsViewKey
      ? recordExpansion.ids
      : EMPTY_RECORD_IDS;
  const lastExpandedRecordId =
    recordExpansion?.key === recordsViewKey ? recordExpansion.last : null;
  const previousRecordsFilterRef = useRef(recordsViewKey);
  const retainedRecordsRef = useRef<{
    readonly filterKey: string;
    readonly model: AutomationRecordsPage;
    readonly pages: number;
  } | null>(null);
  useEffect(() => {
    if (previousRecordsFilterRef.current === recordsViewKey) return;
    previousRecordsFilterRef.current = recordsViewKey;
    setRecordExpansion(null);
  }, [recordsViewKey]);

  const [definitionDraft, setDefinitionDraft] = useState(recordDefinition);
  const [lastSubmittedDefinition, setLastSubmittedDefinition] =
    useState(recordDefinition);
  if (lastSubmittedDefinition !== recordDefinition) {
    setLastSubmittedDefinition(recordDefinition);
    setDefinitionDraft(recordDefinition);
  }

  const definitionsQuery = useInfiniteQuery({
    queryKey: definitionsQueryKey,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const page = await fetchAutomationDefinitions(token, {
        sort: "id",
        limit: 20,
        cursor: pageParam,
      });
      if (!page.ok) {
        const previous = queryClient.getQueryData<{
          readonly pages?: readonly AutomationDefinitionsRead[];
        }>(definitionsQueryKey);
        const hasSnapshot = previous?.pages?.some((value) => value.ok) === true;
        // A later same-condition read keeps the last readable snapshot:
        // throwing lets TanStack Query retain its data while the page shows
        // the readback notice. The first read still publishes its bounded
        // failure document.
        if (pageParam !== null || hasSnapshot) {
          const failure = new Error(page.failure.title);
          failure.name = page.failure.code ?? page.failure.kind;
          throw failure;
        }
      }
      return page;
    },
    getNextPageParam: (last) =>
      last.ok ? (last.model.nextCursor ?? undefined) : undefined,
    // The first published page also supplies the header statistics and the
    // create action. A direct records link reads it in parallel with the
    // record page; scrolling still appends only in the task tab.
    enabled: token !== null,
    retry: false,
    staleTime: 5_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const definitionsReadSettled =
    definitionsQuery.data !== undefined || definitionsQuery.isError;
  const applyDefinitionPages = useCallback(
    (pages: readonly AutomationDefinitionsRead[]) => {
      queryClient.setQueryData(definitionsQueryKey, {
        pages,
        pageParams: pages.map((_, index) => {
          if (index === 0) return null;
          const previous = pages[index - 1];
          return previous !== undefined && previous.ok
            ? previous.model.nextCursor
            : null;
        }),
      });
    },
    [definitionsQueryKey, queryClient],
  );

  const rebuildDefinitionRange = useCallback(
    async (targetPages: number) => {
      if (token === null) return;
      const run = ++definitionRebuildRunRef.current;
      const ownerToken = token;
      const ownerGeneration = authStore.getGeneration();
      setDefinitionRebuilding(true);
      setDefinitionRebuildFailed(false);
      try {
        let required = Math.max(1, targetPages);
        for (let attempt = 0; attempt < 6; attempt += 1) {
          const pages: AutomationDefinitionsRead[] = [];
          let cursor: string | null = null;
          let active: AutomationActiveConfigurationModel | null = null;
          let restart = false;
          while (pages.length < required) {
            const page = await fetchAutomationDefinitions(ownerToken, {
              sort: "id",
              limit: 20,
              cursor,
            });
            if (definitionRebuildRunRef.current !== run) return;
            if (
              authStore.getToken() !== ownerToken ||
              authStore.getGeneration() !== ownerGeneration
            ) {
              return;
            }
            if (!page.ok) {
              if (cursor !== null || page.failure.code === "stale_page") {
                restart = true;
                break;
              }
              throw new Error(page.failure.title);
            }
            const config = page.model.activeConfiguration;
            if (active === null) {
              active = config;
            } else if (!sameActiveConfiguration(config, active)) {
              required = Math.max(required, pages.length + 1);
              restart = true;
              break;
            }
            pages.push(page);
            cursor = page.model.nextCursor;
            if (cursor === null) break;
          }
          if (restart) continue;
          applyDefinitionPages(pages);
          return;
        }
        throw new Error("automation definitions rebuild did not settle");
      } catch {
        if (definitionRebuildRunRef.current !== run) return;
        setDefinitionRebuildFailed(true);
      } finally {
        if (definitionRebuildRunRef.current === run) {
          setDefinitionRebuilding(false);
        }
      }
    },
    [applyDefinitionPages, token],
  );

  const refreshDefinitionRange = useCallback(
    async (targetPages: number) => {
      if (token === null) return false;
      const run = ++definitionRefreshRunRef.current;
      const ownerToken = token;
      const ownerGeneration = authStore.getGeneration();
      const ownerKey = definitionsQueryKey;
      setDefinitionRefreshRunning(true);
      try {
        const required = Math.max(1, targetPages);
        for (let attempt = 0; attempt < 6; attempt += 1) {
          const pages: AutomationDefinitionsRead[] = [];
          let cursor: string | null = null;
          let active: AutomationActiveConfigurationModel | null = null;
          let restart = false;
          while (pages.length < required) {
            const page = await fetchAutomationDefinitions(ownerToken, {
              sort: "id",
              limit: 20,
              cursor,
            });
            if (definitionRefreshRunRef.current !== run) return false;
            if (
              authStore.getToken() !== ownerToken ||
              authStore.getGeneration() !== ownerGeneration
            ) {
              return false;
            }
            if (!page.ok) {
              if (
                cursor !== null &&
                (page.failure.code === "stale_page" ||
                  page.failure.kind === "rejected")
              ) {
                restart = true;
                break;
              }
              throw new Error(page.failure.title);
            }
            const config = page.model.activeConfiguration;
            if (active === null) {
              active = config;
            } else if (!sameActiveConfiguration(config, active)) {
              restart = true;
              break;
            }
            pages.push(page);
            cursor = page.model.nextCursor;
            if (cursor === null) break;
          }
          if (restart) continue;
          if (definitionRefreshRunRef.current !== run) return false;
          if (
            authStore.getToken() !== ownerToken ||
            authStore.getGeneration() !== ownerGeneration
          ) {
            return false;
          }
          queryClient.setQueryData(ownerKey, {
            pages,
            pageParams: pages.map((_, index) => {
              if (index === 0) return null;
              const previous = pages[index - 1];
              return previous !== undefined && previous.ok
                ? previous.model.nextCursor
                : null;
            }),
          });
          setDefinitionRefreshFailure(false);
          if (awaitingRebuildRef.current) {
            awaitingRebuildRef.current = false;
            pendingAnchorApplyRef.current = true;
            setAnchorTick((value) => value + 1);
          }
          return true;
        }
        throw new Error("automation definitions refresh did not settle");
      } catch {
        if (definitionRefreshRunRef.current !== run) return false;
        setDefinitionRefreshFailure(true);
        return false;
      } finally {
        if (definitionRefreshRunRef.current === run) {
          setDefinitionRefreshRunning(false);
        }
      }
    },
    [definitionsQueryKey, queryClient, token],
  );

  const returnSnapshotRef = useRef(listVisit.snapshot);
  useEffect(() => {
    const snapshot = returnSnapshotRef.current;
    if (snapshot === null || token === null) return;
    returnSnapshotRef.current = null;
    void refreshDefinitionRange(Math.max(1, snapshot.pages.length));
  }, [refreshDefinitionRange, token]);

  useEffect(() => {
    definitionsPagesRef.current = definitionsQuery.data?.pages ?? [];
  });

  const captureListAnchor = useCallback(() => {
    if (
      typeof document === "undefined" ||
      !window.location.pathname.startsWith("/operations/automation")
    ) {
      return null;
    }
    scrollYRef.current = window.scrollY;
    const anchor = captureScrollAnchor(
      "[data-automation-definition-row]",
      (element) =>
        (element as HTMLTableRowElement).dataset.automationDefinitionRow ??
        null,
    );
    if (anchor !== null) {
      scrollAnchorRef.current = anchor;
    }
    return anchor;
  }, []);

  const applyReturnAnchor = useCallback(() => {
    const target = scrollRestoreRef.current;
    if (
      target === null ||
      typeof window === "undefined" ||
      typeof window.scrollTo !== "function" ||
      (target.id === "" && target.scrollY <= 0)
    ) {
      return;
    }
    scrollRestoreCancelRef.current?.();
    restoringAnchorRef.current = true;
    if (restoreTimerRef.current !== null) {
      window.clearTimeout(restoreTimerRef.current);
    }
    restoreTimerRef.current = window.setTimeout(() => {
      restoringAnchorRef.current = false;
      restoreTimerRef.current = null;
    }, 220);
    scrollRestoreCancelRef.current = scheduleScrollAnchorRestore(
      target,
      findAutomationDefinitionRow,
      { isUserScrollActive: () => userScrollIsActive(userScrollIntentRef) },
    );
  }, []);

  useEffect(() => {
    captureListAnchor();
  });

  useEffect(() => {
    return () => {
      scrollRestoreCancelRef.current?.();
      scrollRestoreCancelRef.current = null;
      if (restoreTimerRef.current !== null) {
        window.clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
      restoringAnchorRef.current = false;
    };
  }, []);

  useEffect(() => {
    const persist = () => {
      const pages = definitionsPagesRef.current;
      if (
        pages.length === 0 ||
        definitionRefreshFailureRef.current ||
        !pages.every((page) => page.ok)
      ) {
        return;
      }
      writeAutomationListSnapshot(
        tokenRef.current,
        generationRef.current,
        historyEntryKeyRef.current,
        {
          tab: tabRef.current,
          listKey: listKeyRef.current,
          pages,
          scrollY: scrollYRef.current,
          anchor: scrollAnchorRef.current,
        },
      );
    };
    const updateUserScrollAnchor = () => {
      const anchor = captureListAnchor();
      if (anchor !== null && scrollRestoreRef.current !== null) {
        scrollRestoreRef.current = anchor;
      }
    };
    const markUserScrollGesture = () => {
      beginUserScrollIntent(userScrollIntentRef);
      updateUserScrollAnchor();
    };
    const markKeyScrollIntent = () => {
      beginUserScrollIntent(userScrollIntentRef);
    };
    const onScroll = () => {
      const anchor = captureListAnchor();
      if (
        anchor !== null &&
        userScrollHasMoved(userScrollIntentRef, window.scrollY)
      ) {
        scrollRestoreCancelRef.current?.();
        scrollRestoreCancelRef.current = null;
        if (scrollRestoreRef.current !== null) {
          scrollRestoreRef.current = anchor;
        }
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        isDocumentScrollKeyboardEvent(event) ||
        isFocusNavigationKeyboardEvent(event)
      ) {
        markKeyScrollIntent();
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("wheel", markUserScrollGesture, { passive: true });
    window.addEventListener("touchmove", markUserScrollGesture, {
      passive: true,
    });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("wheel", markUserScrollGesture);
      window.removeEventListener("touchmove", markUserScrollGesture);
      window.removeEventListener("keydown", onKeyDown);
      persist();
    };
  }, [captureListAnchor]);

  const definitionPages = definitionsQuery.data?.pages ?? [];
  const firstDefinitionPage = definitionPages[0];
  const definitionPagesBaseActive =
    firstDefinitionPage?.ok === true
      ? firstDefinitionPage.model.activeConfiguration
      : null;
  const definitionPagesMismatch =
    definitionPages.length > 1 &&
    definitionPages.some(
      (page) =>
        !page.ok ||
        !sameActiveConfiguration(
          page.model.activeConfiguration,
          definitionPagesBaseActive,
        ),
    );

  useEffect(() => {
    if (!definitionPagesMismatch || definitionRebuilding || token === null) {
      return;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- A cross-version page rebuild starts from the first batch.
    void rebuildDefinitionRange(definitionPages.length);
  }, [
    definitionPages.length,
    definitionPagesMismatch,
    definitionRebuilding,
    rebuildDefinitionRange,
    token,
  ]);

  useEffect(() => {
    if (
      !definitionsQuery.isFetchNextPageError ||
      definitionRebuilding ||
      token === null
    ) {
      return;
    }
    const error = definitionsQuery.error;
    if (
      error instanceof Error &&
      (error.name === "stale_page" || error.name === "rejected")
    ) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- A stale cursor starts a bounded rebuild from the first batch.
      void rebuildDefinitionRange(
        Math.max(1, definitionsQuery.data?.pages?.length ?? 1),
      );
    }
  }, [
    definitionRebuilding,
    definitionsQuery.data?.pages?.length,
    definitionsQuery.error,
    definitionsQuery.isFetchNextPageError,
    rebuildDefinitionRange,
    token,
  ]);

  const listQuery = useMemo((): Omit<typeof definitionsQuery, "data"> & {
    data: AutomationDefinitionsRead | undefined;
  } => {
    const first = definitionsQuery.data?.pages[0];
    if (!first?.ok) return { ...definitionsQuery, data: first };
    const rawPages = definitionsQuery.data!.pages;
    const baseActive =
      rawPages[0]?.ok === true ? rawPages[0].model.activeConfiguration : null;
    const consistentPages = rawPages.filter(
      (page): page is Extract<AutomationDefinitionsRead, { ok: true }> =>
        page.ok &&
        (page === rawPages[0] ||
          sameActiveConfiguration(page.model.activeConfiguration, baseActive)),
    );
    const pages = consistentPages.map((page) => page.model);
    const items = new Map(
      pages.flatMap((page) =>
        page.items.map((item) => [item.document.id, item] as const),
      ),
    );
    return {
      ...definitionsQuery,
      isError:
        definitionsQuery.isError && !definitionsQuery.isFetchNextPageError,
      data: {
        ok: true as const,
        model: {
          ...first.model,
          items: [...items.values()],
          nextCursor: pages.at(-1)?.nextCursor ?? null,
          previousCursor: null,
        },
      },
    };
  }, [definitionsQuery]);
  useAuthorizedReadAuthorityRecovery(listQuery);
  // A same-condition background re-read does not discard the last readable
  // list: a temporary failure marks the retained snapshot as needing
  // verification and offers the same read again. Authority rejection never
  // retains content.
  const authorityRejected =
    listQuery.isError &&
    listQuery.error instanceof ApiReadError &&
    (listQuery.error.category === "unauthorized" ||
      listQuery.error.category === "forbidden");
  const listReadbackPending =
    listQuery.isError && listQuery.data?.ok === true && !authorityRejected;
  const displayedListQuery = listReadbackPending
    ? { ...listQuery, isError: false, error: null }
    : listQuery;
  const viewListQuery =
    removalHold === null
      ? displayedListQuery
      : { ...displayedListQuery, data: removalHold };
  const startListReadEarly = useCallback(() => {
    if (token === null) return;
    const key = definitionsQueryKey;
    const cached = queryClient.getQueryData<{
      readonly pages?: readonly AutomationDefinitionsRead[];
    }>(key);
    const first = cached?.pages?.[0];
    readbackBaselineActiveRef.current =
      first !== undefined && first.ok ? first.model.activeConfiguration : null;
    pendingListReadRef.current = queryClient
      .refetchQueries({ queryKey: key, exact: true })
      .then(
        () => undefined,
        () => undefined,
      );
  }, [definitionsQueryKey, queryClient, token]);

  const readAutomationListSnapshot =
    useCallback(async (): Promise<AutomationDefinitionsPage> => {
      if (token === null) throw new Error("automation readback unavailable");
      const key = definitionsQueryKey;
      const pending = pendingListReadRef.current;
      pendingListReadRef.current = null;
      if (pending !== null) await pending.catch(() => undefined);
      else
        await queryClient
          .refetchQueries({ queryKey: key, exact: true })
          .catch(() => undefined);
      const queryState = queryClient.getQueryState(key);
      const cached = queryClient.getQueryData<{
        readonly pages?: readonly AutomationDefinitionsRead[];
      }>(key);
      const rawPages = cached?.pages ?? [];
      if (
        queryState?.status === "error" ||
        rawPages.length === 0 ||
        rawPages.some((page) => !page.ok)
      ) {
        throw new Error("automation readback unavailable");
      }
      const first = rawPages[0];
      if (first === undefined || !first.ok) {
        throw new Error("automation readback unavailable");
      }
      const base = first.model.activeConfiguration;
      if (
        !rawPages.every(
          (page) =>
            page.ok &&
            sameActiveConfiguration(page.model.activeConfiguration, base),
        )
      ) {
        throw new Error("automation readback unavailable");
      }
      const pages = rawPages.map(
        (page) =>
          (page as Extract<AutomationDefinitionsRead, { ok: true }>).model,
      );
      const items = new Map(
        pages.flatMap((page) =>
          page.items.map((item) => [item.document.id, item] as const),
        ),
      );
      return {
        ...first.model,
        items: [...items.values()],
        nextCursor: pages.at(-1)?.nextCursor ?? null,
        previousCursor: null,
      };
    }, [definitionsQueryKey, queryClient, token]);

  const listReadback = useInventoryReadback<AutomationDefinitionsPage>({
    scopeKey: `${token ?? ""}|${authStore.getGeneration()}|automation`,
    read: readAutomationListSnapshot,
    accept: () => listReadbackMetaRef.current !== null,
  });
  const listReadbackStart = listReadback.start;
  const listReadbackExitCompleteMark = listReadback.exitCompleteMark;
  const listReadbackRetry = listReadback.retry;
  const listReadbackReset = listReadback.reset;
  const resetListReadbackState = useCallback(() => {
    setSupplementedDefinitions({});
    setSavedPlacement(null);
    setHighlightedDefinitionId(null);
    setListReadbackMeta(null);
    listReadbackMetaRef.current = null;
    appliedListReadbackRef.current = 0;
    pendingListReadRef.current = null;
    listReadbackReset();
  }, [listReadbackReset]);
  useEffect(
    () => resetListReadbackState,
    [authGeneration, resetListReadbackState, token],
  );

  const startAutomationReadback = useCallback(
    (meta: Omit<AutomationListReadbackMeta, "sequence">) => {
      const sequence = ++readbackSequenceRef.current;
      const full: AutomationListReadbackMeta = { ...meta, sequence };
      listReadbackMetaRef.current = full;
      setListReadbackMeta(full);
      appliedListReadbackRef.current = 0;
      listReadbackStart();
      listReadbackExitCompleteMark();
    },
    [listReadbackExitCompleteMark, listReadbackStart],
  );

  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const {
    fetchNextPage,
    hasNextPage,
    isFetching: fetchingDefinitions,
    isFetchNextPageError,
  } = definitionsQuery;
  useEffect(() => {
    const end = loadMoreRef.current;
    if (
      !definitionsReadSettled ||
      tab !== "definitions" ||
      end === null ||
      !hasNextPage ||
      fetchingDefinitions ||
      isFetchNextPageError ||
      definitionRefreshRunning ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) void fetchNextPage({ cancelRefetch: false });
      },
      { rootMargin: "160px" },
    );
    observer.observe(end);
    return () => observer.disconnect();
  }, [
    definitionRefreshRunning,
    fetchingDefinitions,
    fetchNextPage,
    hasNextPage,
    definitionsReadSettled,
    isFetchNextPageError,
    tab,
  ]);

  useLayoutEffect(() => {
    if (
      listReadbackMeta === null ||
      !listReadback.exitComplete ||
      listReadback.phase !== "done" ||
      listReadback.result === null
    ) {
      return;
    }
    if (appliedListReadbackRef.current === listReadbackMeta.sequence) return;
    appliedListReadbackRef.current = listReadbackMeta.sequence;
    const meta = listReadbackMeta;
    if (meta.kind === "save" && meta.definition && meta.action) {
      void completeSaveHandoff(
        meta.definition,
        meta.action,
        meta.matchedMessage,
        meta.sequence,
        meta.sourceId ?? null,
        listReadback.recovered,
      );
      return;
    }
    if (meta.kind === "runonce") {
      const focusRunOnce = () => {
        const background = document.querySelector<HTMLElement>(
          ".mf-automation-create-background",
        );
        if (
          background?.hasAttribute("inert") === true &&
          document.querySelector("[data-modal-card]") === null
        ) {
          background.removeAttribute("inert");
        }
        const pending = runOnceFocusPending.current;
        const focusId = runOnceFocusId.current;
        runOnceFocusPending.current = false;
        runOnceFocusId.current = "";
        if (!pending || document.querySelector("[data-modal-card]") !== null)
          return;
        const active = document.activeElement;
        const same =
          focusId === ""
            ? null
            : document.getElementById(`automation-run-once-entry-${focusId}`);
        const released =
          active === null || active === document.body || !active.isConnected;
        const restoredCreate =
          active === document.getElementById("automation-create-entry");
        if (!released && !restoredCreate && active !== same) return;
        const continuation =
          same ??
          runOnceContinuationEntry(runOnceRowIndex.current) ??
          document.getElementById("automation-create-entry");
        continuation?.focus({ preventScroll: true });
      };
      if (document.querySelector("[data-modal-card]") !== null) {
        window.setTimeout(focusRunOnce, 250);
        return;
      }
      focusRunOnce();
      return;
    }
    if (tab !== "definitions") {
      rowMotion.current = null;
      removalFocusPending.current = false;
      return;
    }
    const animate = rowMotion.current;
    rowMotion.current = null;
    animate?.();
    const applyFocus = () => {
      // A removed confirmation whose layer has already left the document may
      // finish after the list read; release that stale background inertness
      // before placing focus on the rebuilt list.
      const background = document.querySelector<HTMLElement>(
        ".mf-automation-create-background",
      );
      if (
        background?.hasAttribute("inert") === true &&
        document.querySelector("[data-modal-card]") === null
      ) {
        background.removeAttribute("inert");
      }
      const active = document.activeElement;
      const released =
        active === null || active === document.body || !active.isConnected;
      // The closing removal card may restore focus to its generic create
      // fallback. A successful removal hands that return to this rendered list,
      // but never over an operator-chosen control or another open card.
      const restoredFallback =
        active === document.getElementById("automation-create-entry") &&
        document.querySelector("[data-modal-card]") === null;
      const target = removalFocusTarget.current;
      const sameTarget =
        target === "same" && removalFocusId.current !== ""
          ? document.getElementById(
              `automation-remove-entry-${removalFocusId.current}`,
            )
          : null;
      const restoredSame = sameTarget !== null && active === sameTarget;
      const pending = removalFocusPending.current;
      removalFocusPending.current = false;
      removalFocusTarget.current = "continuation";
      removalFocusId.current = "";
      if (!released && !(pending && (restoredFallback || restoredSame))) return;
      const firstEdit = document.querySelector<HTMLElement>(
        '[aria-label="自动化任务"] [data-automation-edit-entry]',
      );
      focusAvailableEntry([
        sameTarget?.id,
        removalContinuationEntry(removedRowIndexRef.current)?.id,
        firstEdit?.id,
        "automation-create-entry",
      ]);
    };
    // The confirmation's own exit may still own the layer when the list read
    // settles. Wait for that layer, then place focus on the rebuilt list.
    if (document.querySelector("[data-modal-card]") !== null) {
      window.setTimeout(applyFocus, 250);
      return;
    }
    applyFocus();
    // completeSaveHandoff reads this render's current list state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    listReadback.exitComplete,
    listReadback.phase,
    listReadback.recovered,
    listReadback.result,
    listReadbackMeta,
    tab,
  ]);

  // The list Run-once command is a submission layer only. It reuses the exact
  // definition/Active snapshot this row was read from, retains the caller's
  // request identity before POST, and after admission leaves all run status to
  // the existing Task Center/records reads.
  const principalIdentity = usePrincipalIdentity();
  const principalId = principalIdentity.resolved
    ? principalIdentity.principalId
    : null;
  const returnToSignIn = useNotificationFormSignIn({
    path: "/operations/automation",
  });
  const showFeedback = useCallback(
    (message: string, tone?: "error" | "warning", afterCardExit?: boolean) => {
      setSuccessToast((current) =>
        current !== null &&
        current.message === message &&
        current.tone === tone &&
        current.afterCardExit === afterCardExit
          ? current
          : {
              message,
              tone,
              sequence: ++toastSequence.current,
              ...(afterCardExit === true ? { afterCardExit } : {}),
            },
      );
    },
    [setSuccessToast],
  );
  const showLifecycleFeedback = useCallback(
    (message: string, tone?: "error" | "warning", startAtEntry?: boolean) => {
      setSuccessToast((current) =>
        current !== null &&
        current.message === message &&
        current.tone === tone &&
        current.variant === "lifecycle" &&
        current.startAtEntry === startAtEntry
          ? current
          : {
              message,
              tone,
              variant: "lifecycle",
              sequence: ++toastSequence.current,
              ...(startAtEntry === true ? { startAtEntry } : {}),
            },
      );
    },
    [setSuccessToast],
  );
  const showSaveFeedback = useCallback(
    (message: string, tone?: "error" | "warning") => {
      setSuccessToast((current) =>
        current !== null &&
        current.message === message &&
        current.tone === tone &&
        current.variant === "save"
          ? current
          : {
              message,
              tone,
              variant: "save",
              sequence: ++toastSequence.current,
            },
      );
    },
    [setSuccessToast],
  );
  const onReceiptPending = useCallback(
    () => showFeedback(AUTOMATION_RECEIPT_PENDING, "warning"),
    [showFeedback],
  );
  const [runOnceBusy, setRunOnceBusy] = useState(false);
  const [runOnceProgress, setRunOnceProgress] = useState(false);
  const [runOnceWaitPromise, setRunOnceWaitPromise] =
    useState<Promise<AutomationDefinitionModel | null> | null>(null);
  const runOncePendingRefresh = useRef<{
    readonly id: string;
    readonly baseline: number;
    readonly promise: Promise<AutomationDefinitionModel | null>;
    readonly resolve: (definition: AutomationDefinitionModel | null) => void;
  } | null>(null);
  const runOnceWaitingId = useRef<string | null>(null);
  const runOnceConflictId = useRef<string | null>(null);
  const runOnceConflictBaseline = useRef(0);
  const runOnceFocusPending = useRef(false);
  const runOnceFocusId = useRef("");
  const runOnceRowIndex = useRef(0);
  const runOnceInFlight = useRef(false);
  const runOnceOpening = useRef<{ readonly id: string } | null>(null);
  const runOnceSubmission = useRef<CommandSubmission | null>(null);
  useEffect(
    () => () => {
      runOnceOpening.current = null;
      runOnceSubmission.current?.stop();
      runOnceSubmission.current = null;
    },
    [token],
  );

  // A conflict or missing target leaves the Run once card over a list whose
  // entry may be replaced or gone. Return focus to the same entry when it
  // remains, otherwise to the nearest remaining row action or the create entry.

  // One conflicted opening reuses its in-flight current-list read. When the
  // refreshed row exists, reopen that exact task; when it is gone, finish the
  // waiting card on the list's normal focus handoff.
  useEffect(() => {
    const pending = runOncePendingRefresh.current;
    if (pending === null || listQuery.isFetching) return;
    if (!listQuery.isError && listQuery.dataUpdatedAt <= pending.baseline)
      return;
    runOncePendingRefresh.current = null;
    const refreshed = listQuery.data?.ok
      ? (listQuery.data.model.items.find(
          (item) => item.document.id === pending.id,
        ) ?? null)
      : null;
    pending.resolve(refreshed);
    if (runOnceWaitingId.current !== pending.id) return;
    runOnceWaitingId.current = null;
    setRunOnceWaitPromise(null);
    // A late reply updates the list only. The confirmation card's own opening
    // still owns its appearance, failure, timeout and close; a tab change or a
    // removed row must not mount or unmount it from here.
    if (refreshed !== null && runOnceOpening.current?.id === pending.id)
      setRunOnceSource(refreshed);
  }, [
    listQuery.data,
    listQuery.dataUpdatedAt,
    listQuery.isError,
    listQuery.isFetching,
  ]);

  const copyAuthorityQuery = useQuery({
    queryKey: ["operations.automation-lifecycle-authority", token],
    queryFn: ({ signal }) =>
      readOpeningCard(
        (read) => fetchAutomationFormAuthority(token, read),
        signal,
      ),
    enabled: token !== null,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const copyAuthorityResult = copyAuthorityQuery.data;
  const copyAuthority =
    copyAuthorityResult !== undefined && copyAuthorityResult.ok
      ? copyAuthorityResult.model
      : null;
  const copyAuthorityFailed =
    copyAuthorityResult !== undefined && !copyAuthorityResult.ok;
  const copyActionAvailable =
    copyAuthority !== null && copyAuthority.actions.copy;

  const refreshDefinitionRead = useCallback(() => {
    setSavedPlacement(null);
    setHighlightedDefinitionId(null);
    setSupplementedDefinitions({});
    void queryClient.invalidateQueries({ queryKey: [automationListQueryKey] });
  }, [queryClient]);

  // At eight seconds the current inventory is read at once. The timeout
  // statement waits for the card's exit callback, so it is never painted over
  // the still-visible form.
  const onSaveTimeoutRead = useCallback(() => {
    // The timeout is this save's final conclusion: it takes the feedback handoff
    // from every older save. Any older list, identity or manual read which
    // resolves later must not replace the timeout statement or its highlight.
    saveHandoffSequenceRef.current += 1;
    listReadbackReset();
    setListReadbackMeta(null);
    listReadbackMetaRef.current = null;
    setPagedSaveReadback(null);
    refreshDefinitionRead();
  }, [listReadbackReset, refreshDefinitionRead]);
  const onSaveTimedOut = useCallback(() => {
    showSaveFeedback(COMMAND_TIMEOUT_MESSAGE, "warning");
  }, [showSaveFeedback]);

  // A reopen reads only current state. Submission identities from an earlier
  // page are released here; no removal or Run once is read back, replayed or
  // allowed to occupy the next explicit action. Saves keep their own retained
  // commands and the Copy cleanup accepted with them.
  useEffect(() => {
    if (principalId === null || token === null) return;
    for (const scope of ["create", "definition"] as const) {
      if (readPendingAutomationPublication(principalId, scope) !== null)
        writePendingAutomationPublication(principalId, scope, null);
    }
    for (const intent of readCopySession(principalId).pending) {
      clearCopyIntent(principalId, intent.sourceId);
    }
  }, [principalId, token, authGeneration]);

  const recordQueryDefinition =
    recordDefinition.trim() === "" ? null : recordDefinition.trim();
  const recordQueryFrom = utcBoundary(recordFrom);
  const recordQueryTo = utcBoundary(recordTo);
  const recordQueryOptions = useMemo(
    () => ({
      definition: recordQueryDefinition,
      trigger: recordTrigger === "" ? null : recordTrigger,
      outcome: recordStatus === "" ? null : recordStatus,
      from: recordQueryFrom,
      to: recordQueryTo,
      limit: 20,
    }),
    [
      recordQueryDefinition,
      recordQueryFrom,
      recordQueryTo,
      recordStatus,
      recordTrigger,
    ],
  );
  const recordsConditionKey = `${tab}|${recordsViewKey}`;
  const [recordRange, setRecordRange] = useState<{
    readonly key: string;
    readonly rebuilding: boolean;
    readonly failed: boolean;
  } | null>(null);
  const recordRebuildRunRef = useRef(0);
  const rebuiltRecordFailureRef = useRef<unknown>(null);
  const [recordsScope, setRecordsScope] = useState<{
    readonly key: string;
    readonly tab: AutomationTab;
    readonly filterKey: string;
    readonly epoch: number;
    readonly retained: {
      readonly model: AutomationRecordsPage;
      readonly pages: number;
    } | null;
  }>(() => ({
    key: recordsConditionKey,
    tab,
    filterKey: recordsViewKey,
    epoch: nextAutomationRecordsEpoch(),
    retained: null,
  }));
  const [recordsRestore, setRecordsRestore] = useState<{
    readonly key: string;
    readonly targetPages: number;
    readonly mode: "restoring" | "failed";
  } | null>(null);
  if (recordsScope.key !== recordsConditionKey) {
    const retained = retainedRecordsRef.current;
    const keep =
      tab === "records" &&
      recordsScope.tab === "definitions" &&
      retained !== null &&
      retained.filterKey === recordsViewKey;
    const nextRetained =
      keep && retained !== null
        ? { model: retained.model, pages: retained.pages }
        : null;
    setRecordsScope({
      key: recordsConditionKey,
      tab,
      filterKey: recordsViewKey,
      epoch: nextAutomationRecordsEpoch(),
      retained: nextRetained,
    });
    setRecordsRestore(
      nextRetained === null
        ? null
        : {
            key: recordsConditionKey,
            targetPages: Math.max(1, nextRetained.pages),
            mode: "restoring",
          },
    );
    recordRebuildRunRef.current += 1;
    setRecordRange(null);
    rebuiltRecordFailureRef.current = null;
  }
  const recordsScopeKey = `${recordsScope.key}|${recordsScope.epoch}`;
  const recordsScopeRef = useRef(recordsScope.epoch);
  recordsScopeRef.current = recordsScope.epoch;
  const recordsQueryKey = automationRecordsInfiniteQueryKey(
    token,
    recordQueryOptions,
    recordsScope.epoch,
  );
  const recordsQuery = useInfiniteQuery(
    automationRecordsQueryOptions(
      token,
      recordQueryOptions,
      tab === "records",
      recordsScope.epoch,
    ),
  );
  const recordsPages = useMemo(
    () => recordsQuery.data?.pages ?? [],
    [recordsQuery.data?.pages],
  );
  const recordsFirst = recordsPages[0];
  const recordsModel = useMemo(() => {
    const pages = recordsPages.filter(
      (page): page is Extract<AutomationRecordsRead, { ok: true }> => page.ok,
    );
    const first = pages[0];
    if (first === undefined) return null;
    const deduped = new Map<string, (typeof first.model.items)[number]>();
    for (const page of pages) {
      for (const item of page.model.items) {
        if (!deduped.has(item.recordId)) deduped.set(item.recordId, item);
      }
    }
    return {
      ...first.model,
      items: [...deduped.values()],
      nextCursor: pages.at(-1)?.model.nextCursor ?? null,
    };
  }, [recordsPages]);
  const recordsRestoreActive =
    recordsRestore !== null &&
    recordsRestore.key === recordsScope.key &&
    tab === "records";
  const recordsAuthorityRejected =
    recordsQuery.isError &&
    recordsQuery.error instanceof ApiReadError &&
    (recordsQuery.error.category === "unauthorized" ||
      recordsQuery.error.category === "forbidden");
  const recordsFetchNextError = recordsQuery.isFetchNextPageError;
  const recordsRestoreFailure =
    recordsRestoreActive &&
    !recordsAuthorityRejected &&
    (recordsRestore.mode === "failed" ||
      recordsFetchNextError ||
      (recordsQuery.data !== undefined &&
        recordsQuery.data.pages[0]?.ok === false));
  const recordsSameConditionFailure =
    !recordsRestoreActive &&
    recordsQuery.isError &&
    !recordsQuery.isFetchNextPageError &&
    recordsModel !== null &&
    !recordsAuthorityRejected;
  const recordsReadbackPending =
    !recordsAuthorityRejected &&
    (recordsRestoreFailure || recordsSameConditionFailure);
  const retainedModel =
    recordsRestoreActive && recordsScope.retained !== null
      ? recordsScope.retained.model
      : null;
  const recordsDisplayModel = recordsAuthorityRejected
    ? null
    : (retainedModel ??
      (recordsRestoreFailure
        ? (recordsScope.retained?.model ?? null)
        : recordsModel));
  if (
    tab === "records" &&
    recordsModel !== null &&
    !recordsRestoreActive &&
    !recordsAuthorityRejected &&
    recordsQuery.data !== undefined &&
    recordsQuery.data.pages.every((page) => page.ok)
  ) {
    retainedRecordsRef.current = {
      filterKey: recordsViewKey,
      model: recordsModel,
      pages: recordsPages.length,
    };
  }
  const displayedRecordsQuery = {
    data: recordsAuthorityRejected
      ? undefined
      : recordsDisplayModel !== null
        ? { ok: true as const, model: recordsDisplayModel }
        : recordsFirst,
    isPending: recordsQuery.isPending,
    isError: recordsAuthorityRejected,
    error: recordsAuthorityRejected ? recordsQuery.error : null,
    isFetching: recordsQuery.isFetching,
    refetch: async () => {
      await recordsQuery.refetch();
    },
  };
  const recordsLoadMoreRef = useRef<HTMLDivElement | null>(null);
  const recordsFetchNextPage = recordsQuery.fetchNextPage;
  const recordsHasNextPage = recordsQuery.hasNextPage;
  const recordsFetchingNextPage = recordsQuery.isFetchingNextPage;
  const recordsFailure = recordsQuery.error;

  const recordsSettled =
    recordsQuery.data !== undefined || recordsQuery.isError;
  const shellPending =
    tab === "definitions"
      ? !definitionsReadSettled
      : !(definitionsReadSettled && recordsSettled);
  const [shellSettled, setShellSettled] = useState(false);
  if (!shellSettled && !shellPending) setShellSettled(true);
  const showShell = shellSettled || !shellPending;
  const shellWaitScope = `automation-shell|${authGeneration}|${token ?? ""}|${tab}`;
  const shellWait = useReadHint(
    !showShell,
    READ_REVEAL_LIST_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
    shellWaitScope,
  );
  const shellWaitRef = useRef<HTMLElement | null>(null);
  const shellWaitSlot = useReservedReadWait(
    shellWait.visible,
    shellWaitScope,
    shellWaitRef,
  );
  const recordWaitScope = JSON.stringify([
    tab,
    token,
    recordQueryDefinition,
    recordTrigger,
    recordStatus,
    recordQueryFrom,
    recordQueryTo,
    recordsScope.epoch,
  ]);
  const recordsInlinePending =
    showShell &&
    tab === "records" &&
    recordsDisplayModel === null &&
    !recordsAuthorityRejected &&
    !recordsRestoreActive &&
    recordsQuery.data === undefined &&
    !recordsQuery.isError &&
    !recordsReadbackPending;
  const recordsInlineWait = useReadHint(
    recordsInlinePending,
    READ_REVEAL_LIST_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
    recordWaitScope,
  );
  const recordsWaitRef = useRef<HTMLElement | null>(null);
  const recordsWaitSlot = useReservedReadWait(
    recordsInlineWait.visible,
    recordWaitScope,
    recordsWaitRef,
  );

  useEffect(() => {
    if (
      !recordsRestoreActive ||
      recordsRestore === null ||
      recordsQuery.data === undefined
    ) {
      return;
    }
    const first = recordsQuery.data.pages[0];
    if (first === undefined) return;
    if (!first.ok || recordsQuery.isFetchNextPageError) {
      if (recordsRestore.mode !== "failed") {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- The settled query turns the active restore into its bounded recovery mark.
        setRecordsRestore({ ...recordsRestore, mode: "failed" });
      }
      return;
    }
    if (recordsQuery.isFetching) return;
    if (
      recordsPages.length < recordsRestore.targetPages &&
      recordsQuery.hasNextPage
    ) {
      void recordsQuery.fetchNextPage({ cancelRefetch: false });
      return;
    }
    setRecordsRestore(null);
    setRecordsScope((previous) =>
      previous.key === recordsScope.key && previous.retained !== null
        ? { ...previous, retained: null }
        : previous,
    );
    // The normalized pages array is the effect's input; query identity alone
    // changes every render in React Query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    recordsFetchNextError,
    recordsHasNextPage,
    recordsPages.length,
    recordsQuery.data,
    recordsQuery.isFetching,
    recordsRestore,
    recordsRestoreActive,
    recordsScope.key,
  ]);

  useEffect(() => {
    if (
      !showShell ||
      tab !== "records" ||
      recordsLoadMoreRef.current === null ||
      !recordsHasNextPage ||
      recordsFetchingNextPage ||
      recordsFetchNextError ||
      recordsRestoreActive ||
      (recordRange?.key === recordsScopeKey &&
        (recordRange.rebuilding || recordRange.failed))
    ) {
      return undefined;
    }
    const end = recordsLoadMoreRef.current;
    if (end === null || typeof IntersectionObserver === "undefined") {
      return undefined;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          void recordsFetchNextPage({ cancelRefetch: false });
        }
      },
      { rootMargin: "240px 0px" },
    );
    observer.observe(end);
    return () => observer.disconnect();
  }, [
    recordRange,
    recordsFetchNextError,
    recordsFetchNextPage,
    recordsFetchingNextPage,
    recordsHasNextPage,
    recordsRestoreActive,
    recordsScopeKey,
    showShell,
    tab,
  ]);

  const rebuildRecordRange = useCallback(
    async (targetPages: number) => {
      if (token === null) return;
      const run = ++recordRebuildRunRef.current;
      const ownerToken = token;
      const ownerGeneration = authStore.getGeneration();
      const ownerEpoch = recordsScope.epoch;
      const key = recordsQueryKey;
      setRecordRange({
        key: recordsScopeKey,
        rebuilding: true,
        failed: false,
      });
      try {
        const required = Math.max(1, targetPages);
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const pages: AutomationRecordsRead[] = [];
          let cursor: string | null = null;
          let restart = false;
          while (pages.length < required) {
            const result = await fetchAutomationRecords(ownerToken, {
              ...recordQueryOptions,
              direction: "next",
              cursor,
            });
            if (
              recordRebuildRunRef.current !== run ||
              recordsScopeRef.current !== ownerEpoch
            ) {
              return;
            }
            if (
              authStore.getToken() !== ownerToken ||
              authStore.getGeneration() !== ownerGeneration
            ) {
              return;
            }
            if (!result.ok) {
              if (
                cursor !== null &&
                (result.failure.kind === "rejected" ||
                  result.failure.code === "stale_page")
              ) {
                restart = true;
                break;
              }
              throw new Error(result.failure.title);
            }
            pages.push(result);
            cursor = result.model.nextCursor;
            if (cursor === null) break;
          }
          if (restart) continue;
          if (
            recordRebuildRunRef.current !== run ||
            recordsScopeRef.current !== ownerEpoch
          ) {
            return;
          }
          queryClient.setQueryData(key, {
            pages,
            pageParams: pages.map((_, index) => {
              if (index === 0) return null;
              const previous = pages[index - 1];
              return previous?.ok ? previous.model.nextCursor : null;
            }),
          });
          setRecordRange({
            key: recordsScopeKey,
            rebuilding: false,
            failed: false,
          });
          return;
        }
        throw new Error("automation record range did not settle");
      } catch {
        if (
          recordRebuildRunRef.current !== run ||
          recordsScopeRef.current !== ownerEpoch
        ) {
          return;
        }
        setRecordRange({
          key: recordsScopeKey,
          rebuilding: false,
          failed: true,
        });
      }
    },
    [
      queryClient,
      recordQueryOptions,
      recordsQueryKey,
      recordsScope.epoch,
      recordsScopeKey,
      token,
    ],
  );
  useEffect(() => {
    if (
      tab !== "records" ||
      !recordsFetchNextError ||
      recordsFailure === rebuiltRecordFailureRef.current
    ) {
      return;
    }
    if (
      recordsFailure instanceof AutomationRecordsReadError &&
      (recordsFailure.failure.kind === "rejected" ||
        recordsFailure.failure.code === "stale_page")
    ) {
      rebuiltRecordFailureRef.current = recordsFailure;
      const target = Math.max(1, recordsPages.length + 1);
      queueMicrotask(() => {
        void rebuildRecordRange(target);
      });
    }
  }, [
    rebuildRecordRange,
    recordsFailure,
    recordsFetchNextError,
    recordsPages.length,
    tab,
  ]);
  const retryRecordTail = () => {
    const range = recordRange;
    if (range?.key === recordsScopeKey && range.failed) {
      void rebuildRecordRange(Math.max(1, recordsPages.length + 1));
      return;
    }
    void recordsFetchNextPage({ cancelRefetch: false });
  };
  const retryRecordsReadback = () => {
    recordsReadbackFocusRef.current = true;
    recordRebuildRunRef.current += 1;
    setRecordRange(null);
    rebuiltRecordFailureRef.current = null;
    const retained =
      recordsScope.retained ??
      (recordsModel !== null
        ? {
            model: recordsModel,
            pages: Math.max(1, recordsPages.length),
          }
        : null);
    setRecordsRestore({
      key: recordsScope.key,
      targetPages: Math.max(1, retained?.pages ?? 1),
      mode: "failed",
    });
    setRecordsScope((previous) => ({
      ...previous,
      epoch:
        previous.key === recordsConditionKey
          ? nextAutomationRecordsEpoch()
          : previous.epoch,
      retained: retained ?? previous.retained,
    }));
  };
  const recordTailWait = useReadReveal(
    tab === "records" &&
      recordsFetchingNextPage &&
      !recordsRestoreActive &&
      recordsReadbackPending === false,
    READ_REVEAL_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
    recordWaitScope,
  );

  // The reconciled row mark is bounded like the toast: it names the row while
  // the operator reads the reconciliation notice, then drops away.
  useEffect(() => {
    if (highlightedDefinitionId === null) return;
    const timer = window.setTimeout(() => {
      setHighlightedDefinitionId(null);
    }, INVENTORY_HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [highlightedDefinitionId]);

  /**
   * Write one submitted surface state into the route search.
   *
   * Every setter goes through here, so a filter change, a page turn, a tab
   * switch and a return from an edit card all produce a repeatable URL. A new
   * filter always drops the cursor: a cursor minted for another population is
   * never submitted.
   */
  function submitSearch(values: Record<string, string>, replace = true) {
    const next: Record<string, string> = {};
    for (const [key, value] of Object.entries(values)) {
      if (value !== "") {
        next[key] = value;
      }
    }
    void navigate({
      to: "/operations/automation",
      search: Object.keys(next).length > 0 ? next : undefined,
      replace,
    });
  }

  function definitionState(overrides: Record<string, string> = {}) {
    return {
      tab: "definitions",
      // The record filters belong to the other tab, but they stay in the URL
      // while that tab is left so returning restores the same record query.
      rstatus: recordStatus,
      rtrigger: recordTrigger,
      rdefinition: recordDefinition,
      rfrom: recordFrom,
      rto: recordTo,
      ...overrides,
    };
  }

  function recordState(overrides: Record<string, string> = {}) {
    return {
      tab: "records",
      rstatus: recordStatus,
      rtrigger: recordTrigger,
      rdefinition: recordDefinition,
      rfrom: recordFrom,
      rto: recordTo,
      ...overrides,
    };
  }

  function abandonOpening() {
    setLocalCreateOpen(false);
    setLocalEditId(undefined);
    runOnceOpening.current = null;
    runOnceWaitingId.current = null;
    runOnceConflictId.current = null;
    runOnceConflictBaseline.current = 0;
    runOnceFocusPending.current = false;
    setRunOnceSource(null);
    setRunOnceWaitPromise(null);
    setCopySourceId(null);
    setRemovalSource(null);
  }

  function selectedTab(next: AutomationTab) {
    abandonOpening();
    if (next === "definitions") {
      submitSearch(definitionState());
    } else if (next === "records") {
      submitSearch(recordState());
    } else {
      submitSearch({ tab: next });
    }
  }

  function rememberListReturn() {
    returnToList.current = {
      key: listKey,
      search: listSearchForClose(searchParams),
    };
  }

  function navigateBackToList() {
    const context = returnToList.current;
    const search =
      context?.key === listKey
        ? context.search
        : listSearchForClose(searchParams);
    returnToList.current = null;
    return navigate({
      to: "/operations/automation",
      search: Object.keys(search).length > 0 ? search : undefined,
      replace: true,
      resetScroll: false,
    });
  }

  function openEditDialog(definitionId: string) {
    if (editOpenId === definitionId) return;
    abandonOpening();
    if (readPendingAutomationPublication(principalId, "definition") !== null) {
      onReceiptPending();
      return;
    }
    setLocalEditId(definitionId);
  }

  function runOnceContinuationEntry(index: number): HTMLElement | null {
    const rows = Array.from(
      document.querySelectorAll<HTMLTableRowElement>(
        '[aria-label="自动化任务"] tbody tr',
      ),
    );
    if (rows.length === 0) return null;
    const order = [
      ...rows.slice(Math.max(0, index)),
      ...rows.slice(0, Math.max(0, index)).reverse(),
    ];
    for (const row of order) {
      const entry = row.querySelector<HTMLElement>(
        'button[id^="automation-run-once-entry-"]',
      );
      if (entry !== null) return entry;
    }
    return null;
  }

  function handleRunOnceStale(id: string) {
    runOnceConflictId.current = id;
    runOnceConflictBaseline.current = listQuery.dataUpdatedAt;
    if (runOncePendingRefresh.current?.id === id) return;
    let resolve!: (definition: AutomationDefinitionModel | null) => void;
    const promise = new Promise<AutomationDefinitionModel | null>((done) => {
      resolve = done;
    });
    runOncePendingRefresh.current = {
      id,
      baseline: listQuery.dataUpdatedAt,
      promise,
      resolve,
    };
    startListReadEarly();
  }

  const [runOnceFocusRequest, setRunOnceFocusRequest] = useState(0);
  function closeRunOnce() {
    runOnceOpening.current = null;
    setRunOnceSource(null);
    setRunOnceWaitPromise(null);
    runOnceWaitingId.current = null;
    const conflictId = runOnceConflictId.current;
    runOnceConflictId.current = null;
    runOnceConflictBaseline.current = 0;
    if (conflictId === null) return;
    runOnceFocusPending.current = true;
    runOnceFocusId.current = conflictId;
    setRunOnceFocusRequest((value) => value + 1);
  }

  // Closing a stale Run once opening waits for the list read it already
  // started, without taking the list away from the operator: the recovered
  // row keeps the same entry when present, otherwise its neighbour or the
  // create entry receives focus.
  useEffect(() => {
    if (runOnceFocusRequest === 0) return;
    if (listQuery.isFetching || tab !== "definitions") return;
    if (document.querySelector("[data-modal-card]") !== null) return;
    const pending = runOnceFocusPending.current;
    const focusId = runOnceFocusId.current;
    runOnceFocusPending.current = false;
    runOnceFocusId.current = "";
    const active = document.activeElement;
    const same =
      focusId === ""
        ? null
        : document.getElementById(`automation-run-once-entry-${focusId}`);
    const released =
      active === null || active === document.body || !active.isConnected;
    if (!pending && !released) return;
    const continuation =
      same ??
      runOnceContinuationEntry(runOnceRowIndex.current) ??
      document.getElementById("automation-create-entry");
    continuation?.focus({ preventScroll: true });
  }, [runOnceFocusRequest, listQuery.isFetching, listQuery.dataUpdatedAt, tab]);

  function requestRunOnce(definition: AutomationDefinitionModel) {
    const id = definition.document.id;
    if (runOnceOpening.current?.id === id) return;
    abandonOpening();
    if (createOpen || editDialogOpen) void navigateBackToList();
    const pending = runOncePendingRefresh.current;
    if (pending?.id === id) {
      runOnceWaitingId.current = id;
      runOnceConflictId.current = id;
      runOnceConflictBaseline.current = pending.baseline;
      setRunOnceWaitPromise(pending.promise);
      runOnceOpening.current = { id };
      setRunOnceSource(definition);
      return;
    }
    runOnceWaitingId.current = null;
    setRunOnceWaitPromise(null);
    runOnceConflictId.current = null;
    runOnceConflictBaseline.current = 0;
    const entry = document.getElementById(`automation-run-once-entry-${id}`);
    const row = entry?.closest("tr");
    runOnceRowIndex.current =
      row === null || row === undefined
        ? 0
        : Array.from(row.parentElement?.children ?? []).indexOf(row);
    runOnceFocusPending.current = false;
    runOnceFocusId.current = "";
    runOnceOpening.current = { id };
    setRunOnceSource(definition);
  }

  async function confirmRunOnce(
    definition: AutomationDefinitionModel,
  ): Promise<(() => void) | undefined> {
    if (runOnceInFlight.current) return undefined;
    runOnceInFlight.current = true;
    setRunOnceBusy(true);
    setRunOnceProgress(false);
    runOnceReadStarted.current = false;
    runOnceFocusPending.current = false;
    runOnceFocusId.current = "";
    const authority = definition.activeConfiguration;
    if (
      principalId === null ||
      token === null ||
      authority === null ||
      !definition.actions.runOnce.available
    ) {
      return () => {
        runOnceInFlight.current = false;
        setRunOnceBusy(false);
        showLifecycleFeedback("运行未受理，请刷新后重试。", "error");
      };
    }
    const id = definition.document.id;
    const begin = beginRunOnceSubmission(principalId, id);
    if (!begin.ok) {
      return () => {
        runOnceInFlight.current = false;
        setRunOnceBusy(false);
        showLifecycleFeedback("运行未提交，请刷新后重试。", "error");
      };
    }
    const requestId = begin.intent.requestId;
    return new Promise((resolve) => {
      runOnceSubmission.current = startAutomationLifecycleSubmission({
        send: () =>
          admitAutomationRunOnce(token, {
            definitionId: id,
            admissionRequestId: requestId,
            expectedRevisionId: authority.revisionId,
            expectedRevisionVersion: authority.revisionSequence,
          }).then((reply) =>
            reply.ok && reply.model?.taskId
              ? { ok: true as const, status: reply.status, model: reply.model }
              : {
                  ok: false as const,
                  status: reply.status,
                  code: reply.code ?? "malformed_response",
                  details: reply.details,
                },
          ),
        verify: async (signal) => {
          const read = await reconcileAutomationRunOnce(token, {
            definitionId: id,
            admissionRequestId: requestId,
            signal,
          });
          return read.ok ? (read.model?.taskId ?? null) : null;
        },
        onConfirmed: (settlement) => {
          if (settlement.kind === "reply") {
            const result = settlement.result;
            if (
              !result.ok &&
              !runOnceRefusalReadsCurrent(result.status, result.code)
            )
              return;
          }
          if (runOnceReadStarted.current) return;
          runOnceReadStarted.current = true;
          startListReadEarly();
        },
        onProgress: () => setRunOnceProgress(true),
        onOutcome: (outcome) => {
          runOnceSubmission.current = null;
          const release = (refresh = false) => {
            runOnceInFlight.current = false;
            setRunOnceBusy(false);
            setRunOnceProgress(false);
            if (refresh) refreshDefinitionRead();
          };
          if (outcome.kind === "abandoned") {
            release();
            resolve(undefined);
            return;
          }
          clearRunOnceIntent(principalId, id, requestId);
          if (outcome.kind === "timeout") {
            resolve(() => {
              release();
              showLifecycleFeedback(COMMAND_TIMEOUT_MESSAGE, "warning");
            });
            return;
          }
          if (outcome.kind === "verified") {
            resolve(() => {
              release(false);
              showLifecycleFeedback("已受理");
              startAutomationReadback({ kind: "runonce" });
            });
            return;
          }
          const result = outcome.result;
          if (result.ok) {
            resolve(() => {
              release(false);
              showLifecycleFeedback("已受理");
              startAutomationReadback({ kind: "runonce" });
            });
            return;
          }
          if (result.status === 401) {
            release();
            returnToSignIn();
            resolve(undefined);
            return;
          }
          const refusal = rejectedRunOnceMessage(result.status, result.code);
          // A conflict or missing target already started its current-list
          // read at the accepted reply; do not issue a second one on exit.
          const focusAfterRead =
            result.status === 404 || result.code === "definition_changed";
          const resultNotice = runOnceRefusalUsesResultNotice(
            result.status,
            result.code,
          );
          // The wide closable refusal mounts with its card still exiting and
          // enters only after that layer is gone; ordinary lifecycle refusals
          // remain compact notices announced on the settled list.
          if (resultNotice) showFeedback(refusal, "error", true);
          resolve(() => {
            if (!resultNotice) showLifecycleFeedback(refusal, "error");
            release(!runOnceReadStarted.current);
            if (!focusAfterRead) return;
            runOnceFocusPending.current = true;
            runOnceFocusId.current = id;
            startAutomationReadback({ kind: "runonce" });
          });
        },
      });
    });
  }

  function savedResultLabel(
    action: SaveReadbackAction,
    definition: ReadBackDefinition,
  ): string {
    if (action === "create") {
      return definition.enabled
        ? `已创建并启用「${definition.name}」`
        : `已创建「${definition.name}」，保存时停用`;
    }
    if (action === "copy") {
      return `已保存停用副本「${definition.name}」`;
    }
    return `已保存「${definition.name}」，保存时${
      definition.enabled ? "启用" : "停用"
    }`;
  }

  function savedSuccessMessage(
    action: SaveReadbackAction,
    definition: ReadBackDefinition,
  ): string {
    if (action === "create") {
      return definition.enabled
        ? `已创建并启用「${definition.name}」。`
        : `已创建「${definition.name}」，当前停用。`;
    }
    if (action === "copy") {
      return `已保存停用副本「${definition.name}」。`;
    }
    return `已保存「${definition.name}」，当前${
      definition.enabled ? "启用" : "停用"
    }。`;
  }

  /**
   * Finish the save handoff from the one current readback already requested by
   * the first confirmed reply. A peer change, removal or failed read is never
   * presented as the save's present value.
   */
  function sameActiveConfiguration(
    left: AutomationActiveConfigurationModel | null,
    right: AutomationActiveConfigurationModel | null,
  ) {
    return (
      left !== null &&
      right !== null &&
      left.revisionId === right.revisionId &&
      left.version === right.version &&
      left.revisionSequence === right.revisionSequence
    );
  }

  async function applyMatchedSave(
    definition: ReadBackDefinition,
    action: SaveReadbackAction,
    current: AutomationDefinitionDocumentModel,
    matchedMessage: string | undefined,
    model: AutomationDefinitionsPage,
    sourceId: string | null,
    sequence: number,
    suppressMark = false,
  ) {
    if (sequence !== saveHandoffSequenceRef.current) return;
    const active = model.activeConfiguration;
    const rows = model.items.map((item) => item.document);
    let sourceVisible = false;
    let sourceRemoved = false;
    if (action === "copy" && sourceId !== null) {
      if (rows.some((row) => row.id === sourceId)) {
        sourceVisible = true;
      } else {
        try {
          const source = await fetchAutomationTaskDefinitionRow(
            token,
            sourceId,
          );
          if (sequence !== saveHandoffSequenceRef.current) return;
          if (
            source.ok &&
            source.model.definition.definitionState === "active" &&
            sameActiveConfiguration(source.model.activeConfiguration, active)
          ) {
            sourceVisible = false;
            sourceRemoved = false;
          } else if (!source.ok && source.failure.kind === "not_found") {
            sourceRemoved = true;
          } else if (
            source.ok &&
            source.model.definition.definitionState === "historical"
          ) {
            sourceRemoved = true;
          }
        } catch {
          sourceVisible = false;
          sourceRemoved = false;
        }
      }
    }
    if (suppressMark) {
      setSavedPlacement(null);
      setHighlightedDefinitionId(null);
      savedRowFocusRef.current = current.id;
      setSavedRowFocusRequest((value) => value + 1);
    } else {
      setSavedPlacement((previous) => {
        if (
          action === "edit" &&
          previous?.id === current.id &&
          previous.action === "copy"
        ) {
          return { ...previous, activeConfiguration: active };
        }
        return {
          id: current.id,
          action,
          sourceId,
          sourceVisible,
          sourceRemoved,
          activeConfiguration: active,
        };
      });
      setHighlightedDefinitionId(current.id);
      savedRowFocusRef.current = current.id;
      setSavedRowFocusRequest((value) => value + 1);
    }
    showSaveFeedback(matchedMessage ?? savedSuccessMessage(action, definition));
  }

  /**
   * Finish the save handoff from the one current readback already requested by
   * the first confirmed reply. A peer change, removal or failed read is never
   * presented as the save's present value.
   */
  async function completeSaveHandoff(
    definition: ReadBackDefinition,
    action: SaveReadbackAction,
    matchedMessage?: string,
    sequence?: number,
    sourceId: string | null = null,
    suppressMark = false,
  ) {
    if (sequence !== undefined && sequence !== saveHandoffSequenceRef.current)
      return;
    setPagedSaveReadback(null);
    const model = listQuery.data?.ok === true ? listQuery.data.model : null;
    const baseCurrent =
      model?.items.find((row) => row.document.id === definition.id)?.document ??
      null;
    const supplement = supplementedDefinitions[definition.id];
    const current =
      baseCurrent ??
      (supplement !== undefined &&
      model !== null &&
      sameActiveConfiguration(
        supplement.activeConfiguration,
        model.activeConfiguration,
      )
        ? supplement.item.document
        : null);
    if (listQuery.isError || listQuery.data?.ok !== true) {
      setHighlightedDefinitionId(null);
      setSavedPlacement(null);
      showSaveFeedback(
        matchedMessage ?? savedSuccessMessage(action, definition),
      );
      return;
    }
    if (current === null) {
      if (
        sequence !== undefined &&
        model?.nextCursor !== null &&
        model?.nextCursor !== undefined
      ) {
        await verifyUnloadedSaveHandoff(
          definition,
          action,
          matchedMessage,
          sequence,
          sourceId,
          suppressMark,
        );
        return;
      }
      setHighlightedDefinitionId(null);
      setSavedPlacement(null);
      showSaveFeedback(
        `${savedResultLabel(action, definition)}；当前不在任务列表。`,
        "warning",
      );
      return;
    }
    if (matchesReadBack(current, definition)) {
      if (sequence === undefined || model === null) return;
      await applyMatchedSave(
        definition,
        action,
        current,
        matchedMessage,
        model,
        sourceId,
        sequence,
        suppressMark,
      );
      return;
    }
    setHighlightedDefinitionId(null);
    setSavedPlacement(null);
    showSaveFeedback(
      action === "copy"
        ? `${savedResultLabel(action, definition)}；设置随后有变，当前为「${current.name}」，上限 ${current.itemLimit}，已${current.enabled ? "启用" : "停用"}。`
        : `${savedResultLabel(action, definition)}；当前为「${current.name}」，已${
            current.enabled ? "启用" : "停用"
          }。`,
      "warning",
    );
  }

  /** Verify and supplement a saved row the bounded list read has not loaded yet. */
  async function verifyUnloadedSaveHandoff(
    definition: ReadBackDefinition,
    action: SaveReadbackAction,
    matchedMessage?: string,
    sequence?: number,
    sourceId: string | null = null,
    suppressMark = false,
  ) {
    const result = await fetchAutomationTaskDefinitionRow(token, definition.id);
    if (sequence !== undefined && sequence !== saveHandoffSequenceRef.current)
      return;
    const model = listQuery.data?.ok === true ? listQuery.data.model : null;
    if (
      result.ok &&
      result.model.definition.definitionState === "active" &&
      (model === null ||
        sameActiveConfiguration(
          result.model.activeConfiguration,
          model.activeConfiguration,
        ))
    ) {
      const current = result.model.definition.document;
      if (matchesReadBack(current, definition)) {
        setPagedSaveReadback(null);
        setSupplementedDefinitions((previous) => ({
          ...previous,
          [current.id]: {
            item: result.model.definition,
            activeConfiguration: result.model.activeConfiguration,
          },
        }));
        if (model !== null) {
          await applyMatchedSave(
            definition,
            action,
            current,
            matchedMessage,
            {
              ...model,
              items: [...model.items, result.model.definition],
            },
            sourceId,
            sequence ?? saveHandoffSequenceRef.current,
            suppressMark,
          );
        }
        return;
      }
      setPagedSaveReadback(null);
      setHighlightedDefinitionId(null);
      setSavedPlacement(null);
      showSaveFeedback(
        action === "copy"
          ? `${savedResultLabel(action, definition)}；设置随后有变，当前为「${current.name}」，上限 ${current.itemLimit}，已${current.enabled ? "启用" : "停用"}。`
          : `${savedResultLabel(action, definition)}；当前为「${current.name}」，已${
              current.enabled ? "启用" : "停用"
            }。`,
        "warning",
      );
      return;
    }
    setHighlightedDefinitionId(null);
    if (result.ok) {
      if (
        result.model.definition.definitionState === "active" &&
        model !== null &&
        !sameActiveConfiguration(
          result.model.activeConfiguration,
          model.activeConfiguration,
        )
      ) {
        setPagedSaveReadback(null);
        showSaveFeedback(
          `${savedResultLabel(action, definition)}；任务列表已更新，请重新读取清单核对。`,
          "warning",
        );
        refreshDefinitionRead();
        return;
      }
      setPagedSaveReadback(null);
      setSavedPlacement(null);
      showSaveFeedback(
        `${savedResultLabel(action, definition)}；当前不在任务列表。`,
        "warning",
      );
      return;
    }
    if (sequence === undefined) return;
    setPagedSaveReadback({
      definition,
      action,
      matchedMessage,
      sourceId,
      sequence,
    });
    showSaveFeedback(matchedMessage ?? savedSuccessMessage(action, definition));
  }

  async function retryPagedSaveReadback() {
    const pending = pagedSaveReadback;
    if (pending === null || pagedSaveReadbackChecking) return;
    setPagedSaveReadbackChecking(true);
    try {
      await queryClient.refetchQueries({
        queryKey: definitionsQueryKey,
        exact: true,
        type: "active",
      });
      await verifyUnloadedSaveHandoff(
        pending.definition,
        pending.action,
        pending.matchedMessage,
        pending.sequence,
        copySourceReadbackRef.current,
      );
    } finally {
      setPagedSaveReadbackChecking(false);
    }
  }

  function markDefinitionReadBack(
    definition: ReadBackDefinition,
    action: SaveReadbackAction,
    matchedMessage?: string,
    sourceId: string | null = null,
  ) {
    const sequence = ++saveHandoffSequenceRef.current;
    setSavedPlacement((previous) =>
      action === "edit" && previous?.id === definition.id ? previous : null,
    );
    setHighlightedDefinitionId(null);
    setSupplementedDefinitions({});
    showSaveFeedback(matchedMessage ?? savedSuccessMessage(action, definition));
    void sequence;
    startAutomationReadback({
      kind: "save",
      definition,
      action,
      matchedMessage,
      sourceId,
    });
  }

  const handleSaveConfirmed = useCallback(() => {
    startListReadEarly();
  }, [startListReadEarly]);
  function openCopyDialog(sourceId: string) {
    if (copySourceId === sourceId) return;
    abandonOpening();
    if (createOpen || editDialogOpen) {
      setLocalCreateOpen(false);
      setLocalEditId(undefined);
    }
    if (
      readCopySession(principalId).pending.some(
        (item) => item.sourceId === sourceId,
      )
    ) {
      onReceiptPending();
      return;
    }
    copySourceReadbackRef.current = sourceId;
    setCopySourceId(sourceId);
  }
  function handleCopied(definition: ReadBackDefinition | null) {
    const sourceId = copySourceReadbackRef.current;
    setCopySourceId(null);
    if (definition === null) {
      refreshDefinitionRead();
    } else {
      markDefinitionReadBack(definition, "copy", undefined, sourceId);
    }
  }
  /** The first settled removal result; start its one current-list read. */
  function handleRemovalConfirmed(target: "same" | "continuation") {
    if (removalReadStarted.current) return;
    removalReadStarted.current = true;
    removalFocusTarget.current = target;
    removalFocusId.current = removalSource?.id ?? "";
    captureRemovalMotion(removalSource?.id ?? "");
    if (displayedListQuery.data !== undefined) {
      setRemovalHold(displayedListQuery.data);
    }
    startListReadEarly();
  }

  function captureRemovalMotion(removedId: string) {
    const removed =
      Array.from(
        document.querySelectorAll<HTMLTableRowElement>(
          "[data-automation-definition-row]",
        ),
      ).find((row) => row.dataset.automationDefinitionRow === removedId) ??
      null;
    rowMotion.current = captureRowRemoval(removed);
  }

  function handleRemovedElsewhere() {
    handleRemoved("", null, {
      reconciled: true,
      currentDefinitionState: "absent",
    });
  }

  function handleRemovedPresent() {
    setRemovalSource(null);
    setRemovalHold(null);
    removalFocusPending.current = true;
    rowMotion.current = null;
    if (!removalReadStarted.current) {
      startListReadEarly();
    }
    removalReadStarted.current = false;
    startAutomationReadback({ kind: "remove", removalFocus: true });
  }

  function handleRemoved(
    removedId: string,
    _name: string | null,
    meta: RemovalOutcomeMeta,
  ) {
    setRemovalSource(null);
    setRemovalHold(null);
    if (meta.currentDefinitionState === "absent") {
      removalFocusPending.current = true;
      if (rowMotion.current === null) captureRemovalMotion(removedId);
    }
    if (!removalReadStarted.current) startListReadEarly();
    removalReadStarted.current = false;
    startAutomationReadback({ kind: "remove" });
  }
  // Confirmed save results are announced only after the shared card exit.
  function handleCreatedResult() {}
  function handleSavedResult() {}
  function handleCopiedResult() {}
  function closeCreateOrEdit() {
    const localListCard = createOpen || typeof editOpenId === "string";
    const context = returnToList.current;
    const targetSearch =
      context?.key === listKey
        ? context.search
        : listSearchForClose(searchParams);
    const currentKeys = Object.entries(searchParams)
      .filter(([, value]) => typeof value === "string" && value !== "")
      .map(([key, value]) => [key, value as string] as const)
      .sort(([left], [right]) => left.localeCompare(right));
    const targetKeys = Object.entries(targetSearch).sort(([left], [right]) =>
      left.localeCompare(right),
    );
    const sameSearch =
      currentKeys.length === targetKeys.length &&
      currentKeys.every(
        ([key, value], index) =>
          targetKeys[index]?.[0] === key && targetKeys[index]?.[1] === value,
      );
    setLocalCreateOpen(false);
    setLocalEditId(undefined);
    returnToList.current = null;
    if (
      location.pathname !== "/operations/automation" ||
      (localListCard && !sameSearch)
    ) {
      void navigateBackToList();
    }
  }
  async function handleCreated(
    definition: AutomationDefinitionDocumentModel | null,
  ) {
    closeCreateOrEdit();
    if (definition === null) refreshDefinitionRead();
    else markDefinitionReadBack(definition, "create");
  }
  async function handleSaved(
    definition: AutomationDefinitionDocumentModel,
    meta?: SaveHandoffMeta,
  ) {
    closeCreateOrEdit();
    markDefinitionReadBack(definition, "edit", meta?.matchedMessage);
  }
  const definitionsPage =
    viewListQuery.data?.ok === true ? viewListQuery.data.model : null;
  useLayoutEffect(() => {
    if (!pendingAnchorApplyRef.current) return undefined;
    if (token === null || definitionsPage === null || tab !== "definitions") {
      return undefined;
    }
    pendingAnchorApplyRef.current = false;
    applyReturnAnchor();
    if (!awaitingRebuildRef.current) scrollRestoreRef.current = null;
    return undefined;
  }, [anchorTick, applyReturnAnchor, definitionsPage, tab, token]);
  const listReadbackActive =
    listReadbackMeta !== null &&
    listReadback.exitComplete &&
    listReadback.phase !== "idle";
  const listReadbackFailed =
    listReadbackActive && listReadback.phase === "failed";
  const listReadbackVisible =
    listReadbackActive &&
    (listReadbackFailed ||
      (listReadback.phase === "reading" && listReadback.showWaiting));
  const listReadbackBlocking = listReadback.blockInteractions;
  const readbackRegion = listReadbackVisible ? (
    <div className="mf-count-section" aria-label="自动化任务列表">
      <div className="mf-rules-state" role="status">
        <StatusBanner
          variant={listReadbackFailed ? "error" : "info"}
          title={listReadbackFailed ? "清单读取失败" : "正在读回清单"}
        >
          <p>
            {listReadbackFailed
              ? "本次操作结果已确认；当前清单没有读回。"
              : "正在读取本次操作后的当前自动化任务清单。"}
          </p>
          {listReadbackFailed && (
            <div className="mf-actions">
              <button
                type="button"
                className="mf-button mf-button-secondary"
                onClick={listReadbackRetry}
              >
                重新读取
              </button>
            </div>
          )}
        </StatusBanner>
      </div>
    </div>
  ) : null;
  const displayedDefinitionItems = useMemo(() => {
    if (definitionsPage === null) return [];
    const map = new Map<string, AutomationDefinitionModel>();
    for (const item of definitionsPage.items) {
      map.set(item.document.id, item);
    }
    for (const [id, extra] of Object.entries(supplementedDefinitions)) {
      if (
        !map.has(id) &&
        sameActiveConfiguration(
          extra.activeConfiguration,
          definitionsPage.activeConfiguration,
        )
      ) {
        map.set(id, extra.item);
      }
    }
    const items = Array.from(map.values()).sort((left, right) =>
      left.document.id < right.document.id
        ? -1
        : left.document.id > right.document.id
          ? 1
          : 0,
    );
    const placement =
      savedPlacement !== null &&
      sameActiveConfiguration(
        savedPlacement.activeConfiguration,
        definitionsPage.activeConfiguration,
      )
        ? savedPlacement
        : null;
    if (placement === null) return items;
    const target = items.find((item) => item.document.id === placement.id);
    if (target === undefined) return items;
    const rest = items.filter((item) => item !== target);
    if (placement.action === "create") return [target, ...rest];
    if (
      placement.action === "copy" &&
      placement.sourceVisible &&
      placement.sourceId !== null
    ) {
      const sourceIndex = rest.findIndex(
        (item) => item.document.id === placement.sourceId,
      );
      if (sourceIndex >= 0) {
        return [
          ...rest.slice(0, sourceIndex + 1),
          target,
          ...rest.slice(sourceIndex + 1),
        ];
      }
      return [...rest, target];
    }
    if (
      placement.action === "copy" &&
      !placement.sourceRemoved &&
      placement.sourceId !== null
    ) {
      return [...rest, target];
    }
    return items;
  }, [definitionsPage, savedPlacement, supplementedDefinitions]);
  useEffect(() => {
    const id = savedRowFocusRef.current;
    if (id === null) return;
    const row =
      Array.from(
        document.querySelectorAll<HTMLTableRowElement>(
          "[data-automation-definition-row]",
        ),
      ).find((candidate) => candidate.dataset.automationDefinitionRow === id) ??
      null;
    if (row === null) return;
    savedRowFocusRef.current = null;
    const entry =
      document.getElementById(`automation-edit-entry-${id}`) ??
      row.querySelector<HTMLElement>("[data-automation-edit-entry]");
    window.requestAnimationFrame(() => locateInventoryRow(row, entry));
  }, [displayedDefinitionItems, savedRowFocusRequest]);
  useEffect(() => {
    if (
      !recordsReadbackFocusRef.current ||
      recordsReadbackPending ||
      recordsQuery.isFetching
    )
      return;
    recordsReadbackFocusRef.current = false;
    window.requestAnimationFrame(() => {
      const named =
        lastExpandedRecordId === null
          ? null
          : document.querySelector<HTMLElement>(
              `[data-automation-record-row="${lastExpandedRecordId}"] .mf-automation-record-expand`,
            );
      const expanded = document.querySelector<HTMLElement>(
        '[aria-label="自动化执行记录"] .mf-automation-record-expand[aria-expanded="true"]',
      );
      (
        named ??
        expanded ??
        document.querySelector<HTMLElement>(
          '[aria-label="自动化执行记录"] .mf-automation-record-expand',
        )
      )?.focus({ preventScroll: true });
    });
  }, [lastExpandedRecordId, recordsQuery.isFetching, recordsReadbackPending]);
  const headerFailure =
    tab !== "records"
      ? null
      : definitionRefreshFailure
        ? {
            title: "统计与新建入口暂不可用",
            nextAction:
              "重新读取只重复这次只读查询；执行记录仍按当前筛选独立读取。",
          }
        : listQuery.data?.ok === false
          ? listQuery.data.failure
          : listQuery.isError
            ? {
                title: "统计与新建入口暂不可用",
                nextAction:
                  "重新读取只重复这次只读查询；执行记录仍按当前筛选独立读取。",
              }
            : null;
  const definitionsInitialReadFailed =
    definitionsQuery.data?.pages[0]?.ok === false ||
    (listQuery.isError &&
      !listQuery.isFetchNextPageError &&
      !listReadbackPending);
  const definitionsLookupFailed =
    tab === "definitions"
      ? definitionRefreshFailure ||
        definitionsInitialReadFailed ||
        (listReadbackVisible && listReadbackFailed)
      : headerFailure !== null;
  const retryDefinitionRefresh = () => {
    if (definitionRefreshRunning) return;
    void refreshDefinitionRange(
      Math.max(1, definitionsQuery.data?.pages?.length ?? 1),
    );
  };
  const retryHeaderRead = () => {
    if (definitionRefreshFailure) {
      retryDefinitionRefresh();
      return;
    }
    refreshDefinitionRead();
  };
  const retiredRecordStatus =
    recordStatus !== "" &&
    !RECORD_STATUS_OPTIONS.some(([value]) => value === recordStatus);
  // Creation is offered only when this exact principal's backend projection
  // advertises it and a current list read confirms the eligibility.
  const createAvailable =
    definitionsPage !== null &&
    definitionsPage.actions.create.available &&
    !definitionsLookupFailed &&
    !(tab === "records" && headerFailure !== null);
  // The four cards read full-population backend aggregates. They are never
  // derived from the current page, and a paged read cannot change
  // them: `inventoryCounts` and the metric document are computed server-side
  // over the complete authorized population.
  const inventoryCounts = definitionsPage?.inventoryCounts ?? null;
  const headerRefreshing = listQuery.isFetching || definitionRefreshRunning;
  const recordFiltered =
    recordStatus !== "" ||
    recordTrigger !== "" ||
    recordDefinition.trim() !== "" ||
    recordFrom !== "" ||
    recordTo !== "";

  // The latest admitted run per definition, merged from all durable evidence.
  const latestRuns = (definitionsPage?.latestAdmittedRuns ?? {}) as Readonly<
    Record<string, AutomationLatestRunModel>
  >;

  return (
    <div
      className="mf-dashboard mf-automation-workspace"
      onClickCapture={
        listReadbackBlocking
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
            }
          : undefined
      }
      onKeyDownCapture={
        listReadbackBlocking
          ? (event) => {
              if (
                event.key === "Enter" ||
                event.key === " " ||
                event.key === "Spacebar"
              ) {
                event.preventDefault();
                event.stopPropagation();
              }
            }
          : undefined
      }
    >
      <div className="mf-automation-create-background">
        <ReadWaitStatus
          hint={shellWait}
          slot={shellWaitSlot}
          elementRef={shellWaitRef}
          title={
            tab === "records" ? "正在读取执行记录" : "正在读取自动化任务清单"
          }
        >
          <p>
            {tab === "records"
              ? "正在读取已受理的自动化执行记录。"
              : "读取当前已发布的自动化任务定义。"}
          </p>
        </ReadWaitStatus>
        {showShell ? (
          <>
            <PageHeader
              className="mf-dashboard-head"
              title="自动化"
              headingLevel={2}
              description="配置和管理自动化任务，定时扫描、识别并整理媒体文件。"
              actionsClassName="mf-actions"
              actions={
                createAvailable ? (
                  <button
                    id="automation-create-entry"
                    type="button"
                    className="mf-button mf-button-primary mf-card-opening-invoker"
                    onClick={() => {
                      if (createOpen) return;
                      abandonOpening();
                      if (
                        readPendingAutomationPublication(
                          principalId,
                          "create",
                        ) !== null
                      ) {
                        onReceiptPending();
                        return;
                      }
                      rememberListReturn();
                      setLocalEditId(undefined);
                      setLocalCreateOpen(true);
                    }}
                  >
                    新建自动化任务
                  </button>
                ) : definitionsLookupFailed ? (
                  <button
                    id="automation-create-entry"
                    type="button"
                    className="mf-button mf-button-primary mf-card-opening-invoker"
                    disabled
                    title="无法确认创建资格，请重新读取当前清单。"
                  >
                    新建自动化任务
                  </button>
                ) : undefined
              }
            />

            {tab === "records" && headerFailure !== null && (
              <StatusBanner variant="error" title={headerFailure.title}>
                <p>{headerFailure.nextAction}</p>
                <div className="mf-actions">
                  <button
                    type="button"
                    className="mf-button mf-button-secondary"
                    disabled={headerRefreshing}
                    onClick={retryHeaderRead}
                  >
                    重新读取统计
                  </button>
                </div>
              </StatusBanner>
            )}
            {tab === "records" &&
              definitionsPage !== null &&
              definitionsPage.activeConfiguration === null && (
                <StatusBanner variant="info" title="尚未初始化配置">
                  <p>
                    执行记录仍可读取；创建自动化任务需要先前往
                    <Link to="/configuration">系统设置</Link>
                    完成初始化。
                  </p>
                </StatusBanner>
              )}
            {definitionsPage !== null && (
              <section
                className="mf-automation-metrics"
                aria-label="自动化统计"
              >
                <AutomationMetricCards
                  metrics={definitionsPage.metrics}
                  inventoryCounts={inventoryCounts}
                  onOpenDefinitions={() => selectedTab("definitions")}
                />
                {!definitionsPage.metrics.available && (
                  <p className="mf-dashboard-meta" role="status">
                    指标暂不可用：
                    {definitionsPage.metrics.nextAction ?? "请刷新后核对"}
                  </p>
                )}
              </section>
            )}

            <ScrollRegion
              className="mf-run-tabs mf-view-tabs"
              axis="x"
              role="navigation"
              label="自动化分区"
            >
              {AUTOMATION_TABS.map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-current={tab === value ? "page" : undefined}
                  onClick={() => selectedTab(value)}
                >
                  {AUTOMATION_TAB_LABELS[value]}
                </button>
              ))}
            </ScrollRegion>

            {tab === "definitions" && listReadbackVisible ? (
              readbackRegion
            ) : tab === "definitions" && definitionRefreshFailure ? (
              <div className="mf-count-section" aria-label="自动化任务列表">
                <div className="mf-rules-state" role="status">
                  <StatusBanner variant="error" title="清单读取失败">
                    <p>暂时无法读取当前自动化任务清单。</p>
                    <div className="mf-actions">
                      <button
                        type="button"
                        className="mf-button mf-button-secondary"
                        disabled={definitionRefreshRunning}
                        onClick={retryDefinitionRefresh}
                      >
                        重新读取
                      </button>
                    </div>
                  </StatusBanner>
                </div>
              </div>
            ) : (
              tab === "definitions" && (
                <AuthorizedReadBoundary<AutomationDefinitionsRead>
                  query={viewListQuery}
                  unavailableTitle="自动化不可用"
                >
                  {({ data, isFetching, refresh }) => {
                    if (data === undefined) return null;
                    if (!data.ok) {
                      return (
                        <StatusBanner
                          variant="error"
                          title={data.failure.title}
                        >
                          <p>{data.failure.nextAction}</p>
                          <div className="mf-actions">
                            {data.failure.code === "stale_page" && (
                              // Retrying the same cursor would be refused again, so
                              // the recovery the operator is offered is the one the
                              // backend named: the first readable page.
                              <button
                                type="button"
                                className="mf-button mf-button-secondary"
                                onClick={() =>
                                  submitSearch(definitionState(), true)
                                }
                              >
                                读取当前可读页
                              </button>
                            )}
                            <button
                              type="button"
                              className="mf-button mf-button-secondary"
                              disabled={isFetching || definitionRefreshRunning}
                              onClick={refresh}
                            >
                              重新读取
                            </button>
                          </div>
                        </StatusBanner>
                      );
                    }
                    return (
                      <div>
                        <DefinitionsTab
                          page={{
                            ...data.model,
                            items: displayedDefinitionItems,
                          }}
                          scrollMemoryKey={listKey}
                          initialized={data.model.activeConfiguration !== null}
                          latestRuns={latestRuns}
                          highlightedDefinitionId={highlightedDefinitionId}
                          onEdit={openEditDialog}
                          copyAllowed={
                            copyActionAvailable && !data.model.capacityReached
                          }
                          copyUnavailableReason={
                            data.model.capacityReached
                              ? "已达到自动化任务上限，请先移除不用的任务。"
                              : copyAuthorityFailed ||
                                  copyAuthorityQuery.isError
                                ? "复制暂不可用：无法读取当前配置授权；请刷新后重试。"
                                : copyAuthority !== null &&
                                    !copyAuthority.actions.copy
                                  ? "复制暂不可用：当前身份没有配置管理或配置激活权限。"
                                  : null
                          }
                          onCopy={(definition) =>
                            openCopyDialog(definition.document.id)
                          }
                          onRemove={(definition, entry) => {
                            if (removalSource?.id === definition.document.id)
                              return;
                            abandonOpening();
                            if (createOpen || editDialogOpen)
                              void navigateBackToList();
                            const row = entry.closest("tr");
                            removedRowIndexRef.current =
                              row === null
                                ? 0
                                : Array.from(
                                    row.parentElement?.children ?? [],
                                  ).indexOf(row);
                            removalReadStarted.current = false;
                            removalFocusPending.current = false;
                            removalFocusTarget.current = "continuation";
                            removalFocusId.current = definition.document.id;
                            setRemovalHold(null);
                            setRemovalSource({
                              id: definition.document.id,
                              name: definition.document.name,
                            });
                          }}
                          onRunOnce={requestRunOnce}
                          loadMoreRef={loadMoreRef}
                          retryLoadMore={
                            isFetchNextPageError
                              ? () => {
                                  void rebuildDefinitionRange(
                                    Math.max(
                                      1,
                                      definitionsQuery.data?.pages?.length ?? 1,
                                    ) + 1,
                                  );
                                }
                              : undefined
                          }
                        />
                      </div>
                    );
                  }}
                </AuthorizedReadBoundary>
              )
            )}

            {tab === "records" && (
              <ReadWaitStatus
                hint={recordsInlineWait}
                slot={recordsWaitSlot}
                elementRef={recordsWaitRef}
                title="正在读取执行记录"
              >
                <p>正在读取已受理的自动化执行记录。</p>
              </ReadWaitStatus>
            )}
            {tab === "records" && (
              <AuthorizedReadBoundary
                query={displayedRecordsQuery}
                unavailableTitle="执行记录不可用"
              >
                {({ data, isFetching, refresh }) => {
                  if (data === undefined) return null;
                  if (!data.ok) {
                    return (
                      <StatusBanner
                        variant="error"
                        title={
                          retiredRecordStatus
                            ? "结果筛选已退役"
                            : data.failure.title
                        }
                      >
                        <p>
                          {retiredRecordStatus
                            ? "当前结果筛选已不再提供；清除筛选可查看全部记录。"
                            : data.failure.nextAction}
                        </p>
                        <div className="mf-actions">
                          {recordFiltered && (
                            <button
                              type="button"
                              className="mf-button mf-button-secondary"
                              onClick={() => submitSearch({ tab: "records" })}
                            >
                              清除筛选
                            </button>
                          )}
                          <button
                            type="button"
                            className="mf-button mf-button-secondary"
                            disabled={isFetching}
                            onClick={refresh}
                          >
                            重新读取
                          </button>
                        </div>
                      </StatusBanner>
                    );
                  }
                  return (
                    <RecordsTab
                      page={data.model}
                      scrollMemoryKey={listKey}
                      expandedRecordIds={expandedRecordIds}
                      onToggleRecord={(recordId) =>
                        setRecordExpansion((current) => {
                          const ids = new Set(
                            current?.key === recordsViewKey ? current.ids : [],
                          );
                          let last =
                            current?.key === recordsViewKey
                              ? current.last
                              : null;
                          if (ids.has(recordId)) {
                            ids.delete(recordId);
                            if (last === recordId) last = null;
                          } else {
                            ids.add(recordId);
                            last = recordId;
                          }
                          return { key: recordsViewKey, ids, last };
                        })
                      }
                      status={recordStatus}
                      trigger={recordTrigger}
                      definition={definitionDraft}
                      from={recordFrom}
                      to={recordTo}
                      filtered={recordFiltered}
                      loadMoreRef={recordsLoadMoreRef}
                      hasMore={recordsHasNextPage}
                      loadingMore={
                        recordTailWait ||
                        (recordRange?.key === recordsScopeKey &&
                          recordRange.rebuilding)
                      }
                      rebuilding={
                        recordRange?.key === recordsScopeKey &&
                        recordRange.rebuilding
                      }
                      tailError={
                        recordRange?.key === recordsScopeKey &&
                        recordRange.failed
                          ? "执行记录读取失败，已读取的记录仍可查看。"
                          : recordsFetchNextError
                            ? "加载更多执行记录失败，已读取的记录仍可查看。"
                            : null
                      }
                      onRetryTail={retryRecordTail}
                      onStatus={(value) =>
                        submitSearch(recordState({ rstatus: value }))
                      }
                      onTrigger={(value) =>
                        submitSearch(recordState({ rtrigger: value }))
                      }
                      onDefinitionChange={setDefinitionDraft}
                      onDefinitionSubmit={(value) => {
                        setDefinitionDraft(value);
                        setLastSubmittedDefinition(value);
                        submitSearch(recordState({ rdefinition: value }));
                      }}
                      onFrom={(value) =>
                        submitSearch(recordState({ rfrom: value }))
                      }
                      onTo={(value) =>
                        submitSearch(recordState({ rto: value }))
                      }
                      onReset={() => submitSearch({ tab: "records" })}
                    />
                  );
                }}
              </AuthorizedReadBoundary>
            )}
          </>
        ) : null}
      </div>

      {createOpen && (
        <AutomationCreateDialog
          key={token ?? "no-session"}
          onReceiptPending={onReceiptPending}
          onTimeoutRead={onSaveTimeoutRead}
          onTimeout={onSaveTimedOut}
          onFeedback={showFeedback}
          onSaveConfirmed={handleSaveConfirmed}
          onSaveResult={handleCreatedResult}
          onClose={closeCreateOrEdit}
          onCreated={handleCreated}
        />
      )}
      {editDialogOpen && editOpenId !== undefined && (
        <AutomationEditDialog
          key={`${token ?? "no-session"}:${editOpenId}`}
          definitionId={editOpenId}
          onReceiptPending={onReceiptPending}
          onTimeoutRead={onSaveTimeoutRead}
          onTimeout={onSaveTimedOut}
          onFeedback={showFeedback}
          onSubjectRemoved={() =>
            showLifecycleFeedback(
              "未保存：要编辑的任务已被移除。",
              "error",
              true,
            )
          }
          onSaveConfirmed={handleSaveConfirmed}
          onSaveResult={handleSavedResult}
          onClose={closeCreateOrEdit}
          onSaved={handleSaved}
        />
      )}
      {copySourceId !== null && (
        <AutomationCopyDialog
          key={`${token ?? "no-session"}:${copySourceId}`}
          sourceId={copySourceId}
          onReceiptPending={onReceiptPending}
          onTimeoutRead={onSaveTimeoutRead}
          onTimeout={onSaveTimedOut}
          onFeedback={showFeedback}
          onSubjectRemoved={() =>
            showLifecycleFeedback("未保存：复制源已被移除。", "error", true)
          }
          onSaveConfirmed={handleSaveConfirmed}
          onSaveResult={handleCopiedResult}
          onClose={() => setCopySourceId(null)}
          onCopied={handleCopied}
        />
      )}
      {removalSource !== null && (
        <AutomationRemovalDialog
          key={`${token ?? "no-session"}:${removalSource.id}`}
          sourceId={removalSource.id}
          sourceName={removalSource.name}
          onFeedback={showLifecycleFeedback}
          onClose={() => {
            setRemovalSource(null);
            setRemovalHold(null);
            removalFocusPending.current = false;
          }}
          onConfirmed={handleRemovalConfirmed}
          onRemoved={handleRemoved}
          onRemovedElsewhere={handleRemovedElsewhere}
          onRemovedPresent={handleRemovedPresent}
        />
      )}
      {runOnceSource !== null && (
        <AutomationRunOnceConfirmDialog
          key={`${token ?? "no-session"}:${runOnceSource.document.id}`}
          definition={runOnceSource}
          entryId={`automation-run-once-entry-${runOnceSource.document.id}`}
          submitting={runOnceBusy}
          progressShown={runOnceProgress}
          waitForDefinition={runOnceWaitPromise ?? undefined}
          onCancel={closeRunOnce}
          onStale={handleRunOnceStale}
          onConfirm={confirmRunOnce}
        />
      )}
      {definitionRebuildFailed && (
        <AutomationReadbackNotice
          title="清单读取失败"
          message="当前任务清单重建失败，已读内容仍保留；请重新读取当前清单。"
          retryLabel="重新读取"
          refreshing={definitionRebuilding}
          onRetry={() => {
            void rebuildDefinitionRange(
              Math.max(1, definitionsQuery.data?.pages?.length ?? 1),
            );
          }}
        />
      )}
      {pagedSaveReadback !== null && (
        <AutomationReadbackNotice
          title="清单读取失败"
          message="本次保存结果已确认；当前任务清单没有读回。"
          retryLabel="重新读取"
          refreshing={pagedSaveReadbackChecking}
          onRetry={() => void retryPagedSaveReadback()}
        />
      )}
      {recordsReadbackPending && (
        <AutomationReadbackNotice
          title="执行记录读回待核对"
          message="当前显示上次同条件成功读取的执行记录；请重新读取后核对。"
          retryLabel="重新读取执行记录"
          refreshing={
            recordsQuery.isFetching ||
            (recordsRestoreActive && recordsQuery.data === undefined)
          }
          onRetry={retryRecordsReadback}
        />
      )}
      {successToast !== null && (
        <AutomationSuccessToast
          key={successToast.sequence}
          toast={successToast}
          onClose={() => setSuccessToast(null)}
        />
      )}
    </div>
  );
}

function DefinitionsTab({
  page,
  scrollMemoryKey,
  initialized,
  latestRuns,
  highlightedDefinitionId,
  onEdit,
  copyAllowed,
  copyUnavailableReason,
  onCopy,
  onRemove,
  onRunOnce,
  loadMoreRef,
  retryLoadMore,
}: {
  readonly scrollMemoryKey: string;
  readonly page: {
    readonly items: readonly AutomationDefinitionModel[];
    readonly total: number;
    readonly itemsTruncatedByCap: boolean;
    readonly nextCursor: string | null;
    readonly previousCursor: string | null;
  } | null;
  readonly initialized: boolean;
  readonly latestRuns: Readonly<Record<string, AutomationLatestRunModel>>;
  readonly highlightedDefinitionId: string | null;
  readonly copyAllowed: boolean;
  readonly copyUnavailableReason: string | null;
  readonly onEdit: (definitionId: string) => void;
  readonly onCopy: (definition: AutomationDefinitionModel) => void;
  readonly onRemove: (
    definition: AutomationDefinitionModel,
    entry: HTMLElement,
  ) => void;
  readonly onRunOnce: (definition: AutomationDefinitionModel) => void;
  readonly loadMoreRef: React.RefObject<HTMLDivElement | null>;
  readonly retryLoadMore?: () => void;
}) {
  if (page === null) {
    return null;
  }
  return (
    <section className="mf-count-section" aria-label="自动化任务列表">
      {copyUnavailableReason !== null && (
        <p className="mf-dashboard-meta">{copyUnavailableReason}</p>
      )}

      {page.items.length === 0 ? (
        <StatusBanner variant="info" title="还没有自动化任务">
          <p>
            创建后任务默认停用；可在编辑中启用，或从列表运行一次。创建本身不会扫描或整理媒体文件。
          </p>
          {!initialized && (
            <p>
              尚未初始化配置。请先前往
              <Link to="/configuration">系统设置</Link>
              完成初始化，再创建自动化任务。
            </p>
          )}
        </StatusBanner>
      ) : (
        <>
          <ScrollRegion
            className="mf-run-table-wrap"
            label="自动化任务表格，可横向滚动"
            focusable
            scrollMemoryKey={`automation-definitions:${scrollMemoryKey}`}
          >
            <table
              className="mf-automation-table mf-automation-definitions-table"
              aria-label="自动化任务"
            >
              <thead>
                <tr>
                  <th scope="col">名称</th>
                  <th scope="col" className="mf-automation-col-state">
                    状态
                  </th>
                  <th scope="col" className="mf-automation-col-mode">
                    运行模式
                  </th>
                  <th scope="col" className="mf-automation-col-library">
                    资源库
                  </th>
                  <th scope="col" className="mf-automation-col-schedule">
                    调度
                  </th>
                  <th scope="col" className="mf-automation-col-limit">
                    单次上限
                  </th>
                  <th scope="col" className="mf-automation-col-next">
                    下次运行
                  </th>
                  <th scope="col" className="mf-automation-col-result">
                    最近结果
                  </th>
                  <th scope="col" className="mf-automation-col-actions">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((definition) => {
                  return (
                    <AutomationDefinitionRow
                      key={definition.document.id}
                      definition={definition}
                      latestRun={latestRuns[definition.document.id] ?? null}
                      onEdit={() => onEdit(definition.document.id)}
                      onCopy={copyAllowed ? () => onCopy(definition) : null}
                      onRemove={(entry) => onRemove(definition, entry)}
                      onRunOnce={
                        definition.actions.runOnce.available
                          ? () => onRunOnce(definition)
                          : null
                      }
                      highlighted={
                        highlightedDefinitionId === definition.document.id
                      }
                    />
                  );
                })}
              </tbody>
            </table>
          </ScrollRegion>
          {page.nextCursor !== null && (
            <div ref={loadMoreRef} className="mf-automation-load-sentinel" />
          )}
          {retryLoadMore !== undefined && (
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={retryLoadMore}
            >
              无法加载更多，重新读取
            </button>
          )}
        </>
      )}
    </section>
  );
}

function RecordsTab({
  page,
  scrollMemoryKey,
  expandedRecordIds,
  onToggleRecord,
  status,
  trigger,
  definition,
  from,
  to,
  filtered,
  loadMoreRef,
  hasMore,
  loadingMore,
  rebuilding,
  tailError,
  onRetryTail,
  onStatus,
  onTrigger,
  onDefinitionChange,
  onDefinitionSubmit,
  onFrom,
  onTo,
  onReset,
}: {
  readonly scrollMemoryKey: string;
  readonly expandedRecordIds: ReadonlySet<string>;
  readonly onToggleRecord: (recordId: string) => void;
  readonly page: {
    readonly items: readonly AutomationRecordModel[];
    readonly total: number;
    readonly historyBasis: string;
  } | null;
  readonly status: string;
  readonly trigger: string;
  readonly definition: string;
  readonly from: string;
  readonly to: string;
  readonly filtered: boolean;
  readonly loadMoreRef: React.RefObject<HTMLDivElement | null>;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly rebuilding: boolean;
  readonly tailError: string | null;
  readonly onRetryTail: () => void;
  readonly onStatus: (value: string) => void;
  readonly onTrigger: (value: string) => void;
  readonly onDefinitionChange: (value: string) => void;
  readonly onDefinitionSubmit: (value: string) => void;
  readonly onFrom: (value: string) => void;
  readonly onTo: (value: string) => void;
  readonly onReset: () => void;
}) {
  if (page === null) {
    return null;
  }
  return (
    <section className="mf-count-section" aria-label="自动化执行记录">
      <div className="mf-actions mf-automation-filters">
        <div className="mf-automation-filter-field">
          <label htmlFor="record-definition">定义</label>
          <input
            id="record-definition"
            type="text"
            value={definition}
            onChange={(event) => onDefinitionChange(event.target.value)}
            onBlur={(event) => onDefinitionSubmit(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onDefinitionSubmit(event.currentTarget.value);
              }
            }}
          />
        </div>
        <div className="mf-automation-filter-field">
          <label htmlFor="record-trigger">触发方式</label>
          <select
            id="record-trigger"
            value={trigger}
            onChange={(event) => onTrigger(event.target.value)}
          >
            {RECORD_TRIGGER_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="mf-automation-filter-field">
          <label htmlFor="record-status">结果</label>
          <select
            id="record-status"
            value={status}
            onChange={(event) => onStatus(event.target.value)}
          >
            {status !== "" &&
              !RECORD_STATUS_OPTIONS.some(([value]) => value === status) && (
                <option value={status}>无效结果筛选</option>
              )}
            {RECORD_STATUS_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="mf-automation-filter-field">
          <label htmlFor="record-from">起始时间（UTC）</label>
          <input
            id="record-from"
            type="datetime-local"
            value={from}
            onChange={(event) => onFrom(event.target.value)}
          />
        </div>
        <div className="mf-automation-filter-field">
          <label htmlFor="record-to">结束时间（UTC）</label>
          <input
            id="record-to"
            type="datetime-local"
            value={to}
            onChange={(event) => onTo(event.target.value)}
          />
        </div>
        {filtered && (
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={onReset}
          >
            清除筛选
          </button>
        )}
      </div>
      {page.items.length === 0 ? (
        <StatusBanner
          variant="info"
          title={filtered ? "没有匹配的执行记录" : "还没有执行记录"}
        >
          <p>
            {filtered
              ? "当前筛选条件下没有执行记录。清除定义、触发方式、结果与时间筛选可查看全部记录。"
              : "定时任务尚未到达执行时间，也没有手动运行一次；执行后会在这里显示原始结果。"}
          </p>
        </StatusBanner>
      ) : (
        <>
          <ScrollRegion
            className="mf-run-table-wrap"
            label="自动化执行记录表格，可横向滚动"
            focusable
            scrollMemoryKey={`automation-records:${scrollMemoryKey}`}
          >
            <table className="mf-automation-table" aria-label="自动化执行记录">
              <thead>
                <tr>
                  <th scope="col">定义</th>
                  <th scope="col">结果</th>
                  <th scope="col">开始（本地时间）</th>
                  <th scope="col">结束（本地时间）</th>
                  <th scope="col">条目</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((record) => (
                  <AutomationRecordRow
                    key={record.recordId}
                    record={record}
                    expanded={expandedRecordIds.has(record.recordId)}
                    onToggle={onToggleRecord}
                  />
                ))}
              </tbody>
            </table>
          </ScrollRegion>
          <p className="mf-dashboard-meta" role="status">
            共 {page.total} 条执行记录
          </p>
          {tailError !== null && (
            <div className="mf-actions mf-automation-records-tail">
              <p className="mf-dashboard-meta">{tailError}</p>
              <button
                type="button"
                className="mf-button mf-button-secondary"
                onClick={onRetryTail}
              >
                重新加载
              </button>
            </div>
          )}
          {tailError === null && loadingMore && (
            <p className="mf-dashboard-meta mf-wait-reveal">
              {rebuilding ? "正在重新读取执行记录…" : "正在读取更多执行记录…"}
            </p>
          )}
          {hasMore && tailError === null && (
            <div
              ref={loadMoreRef}
              className="mf-automation-load-sentinel"
              aria-hidden="true"
            />
          )}
        </>
      )}
    </section>
  );
}
