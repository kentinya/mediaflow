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
  fetchAutomationTaskDefinitionRow,
  reconcileAutomationRunOnce,
  type AutomationDefinitionsRead,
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
  automationListQueryKey,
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
import { RefreshControl } from "../../shared/ui/RefreshControl";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { useReadReveal } from "../../shared/ui/read-reveal";
import {
  INVENTORY_HIGHLIGHT_MS,
  captureRowRemoval,
  focusAvailableEntry,
  locateInventoryRow,
} from "../../shared/ui/inventory-row-feedback";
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
  AutomationRecordModel,
} from "../../entities/operations/automation";

const EMPTY_RECORD_IDS: ReadonlySet<string> = new Set<string>();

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
  "cursor",
  "dir",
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
    if (definitions && (key === "cursor" || key === "dir" || key === "sort"))
      continue;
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

interface PendingSaveHandoff {
  readonly definition: ReadBackDefinition;
  readonly action: SaveReadbackAction;
  /** The list read that was already newer than this timestamp is current. */
  readonly afterUpdate: number;
  /** The fixed-copy success line when this exact readback value matches. */
  readonly matchedMessage?: string;
  readonly sourceId?: string | null;
  readonly sequence: number;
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
  const removalReadBaseline = useRef(0);
  const removalFocusPending = useRef(false);
  const removalFocusTarget = useRef<"same" | "continuation">("continuation");
  const removalFocusId = useRef("");
  // A confirmed removal closes its card over a list whose page is still being
  // decided, so the card's own exit cannot name the control the operator
  // continues from: it returns focus to the removed row's button, which the
  // continuing read takes away. This marker hands that return to the list
  // render that really happened.
  const [removalReadAfter, setRemovalReadAfter] = useState<number | null>(null);
  // The row position the operator just removed, captured before its command so
  // the settled list can continue from the row that took its place.
  const removedRowIndexRef = useRef(0);
  const listReadbackFocusRef = useRef(false);
  const recordsReadbackFocusRef = useRef(false);
  const [runOnceSource, setRunOnceSource] =
    useState<AutomationDefinitionModel | null>(null);
  const [highlightedDefinitionId, setHighlightedDefinitionId] = useState<
    string | null
  >(null);
  const savedRowFocusRef = useRef<string | null>(null);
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
  const [listReadbackManual, setListReadbackManual] = useState(false);
  const [confirmedReadbackSince, setConfirmedReadbackSince] = useState<
    number | null
  >(null);
  const silentListRetryAttempted = useRef(false);
  const silentListRetryTimerRef = useRef<number | null>(null);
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
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- A new authenticated principal starts without previous save placement.
    setSupplementedDefinitions({});
    setSavedPlacement(null);
  }, [token, authGeneration]);
  // The one current-list read started by the first confirmed save reply. The
  // card handoff waits for this same read instead of issuing another.
  const saveReadbackAfterRef = useRef<number | null>(null);
  const [saveHandoff, setSaveHandoff] = useState<PendingSaveHandoff | null>(
    null,
  );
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
  const tab = tabFromSearch(searchText(searchParams, "tab"));
  const listSearch = listSearchForClose(searchParams);
  const cursor = tab === "records" ? (listSearch.cursor ?? null) : null;
  const direction = listSearch.dir === "previous" ? "previous" : "next";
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
    cursor,
    direction,
  });
  const expandedRecordIds =
    recordExpansion?.key === recordsViewKey
      ? recordExpansion.ids
      : EMPTY_RECORD_IDS;
  const lastExpandedRecordId =
    recordExpansion?.key === recordsViewKey ? recordExpansion.last : null;

  const [definitionDraft, setDefinitionDraft] = useState(recordDefinition);
  const [lastSubmittedDefinition, setLastSubmittedDefinition] =
    useState(recordDefinition);
  if (lastSubmittedDefinition !== recordDefinition) {
    setLastSubmittedDefinition(recordDefinition);
    setDefinitionDraft(recordDefinition);
  }

  const definitionsQuery = useInfiniteQuery({
    queryKey: [automationListQueryKey, "id", token],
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
        }>([automationListQueryKey, "id", token]);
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
  const applyDefinitionPages = useCallback(
    (pages: readonly AutomationDefinitionsRead[]) => {
      queryClient.setQueryData([automationListQueryKey, "id", token], {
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
    [queryClient, token],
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
  const confirmedReadbackFailure =
    confirmedReadbackSince !== null &&
    !listQuery.isFetching &&
    (listQuery.isError || listQuery.data?.ok === false);
  const readbackFailure = listReadbackPending || confirmedReadbackFailure;
  const displayedListQuery = listReadbackPending
    ? { ...listQuery, isError: false, error: null }
    : listQuery;
  const viewListQuery =
    removalHold === null
      ? displayedListQuery
      : { ...displayedListQuery, data: removalHold };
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
      tab !== "definitions" ||
      end === null ||
      !hasNextPage ||
      fetchingDefinitions ||
      isFetchNextPageError ||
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
    tab,
    hasNextPage,
    fetchingDefinitions,
    fetchNextPage,
    isFetchNextPageError,
  ]);

  useLayoutEffect(() => {
    if (
      listQuery.isFetching ||
      !listQuery.data?.ok ||
      removalReadAfter === null ||
      listQuery.dataUpdatedAt <= removalReadAfter ||
      rowMotion.current === null
    )
      return;
    const animate = rowMotion.current;
    rowMotion.current = null;
    animate();
  }, [
    listQuery.data,
    listQuery.dataUpdatedAt,
    listQuery.isFetching,
    removalReadAfter,
  ]);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (saveHandoff === null || listQuery.isFetching) return;
    if (
      listQuery.dataUpdatedAt <= saveHandoff.afterUpdate &&
      !listQuery.isError
    )
      return;
    setSaveHandoff(null);
    void completeSaveHandoff(
      saveHandoff.definition,
      saveHandoff.action,
      saveHandoff.matchedMessage,
      saveHandoff.sequence,
      saveHandoff.sourceId ?? null,
    );
    // The helper reads this render's current list/query state and is not state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    saveHandoff,
    listQuery.dataUpdatedAt,
    listQuery.isFetching,
    listQuery.isError,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // The removal's visible return lands on the list this page really renders:
  // a readable page when the submitted one was lost. It
  // waits for that read's own render, keeps to this tab, and never takes focus
  // from a control the operator has since used.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (removalReadAfter === null) return;
    if (tab !== "definitions") {
      // The operator moved to the other tab: that is their current view.
      rowMotion.current = null;
      removalFocusPending.current = false;
      setRemovalReadAfter(null);
      return;
    }
    if (listQuery.isFetching || listQuery.dataUpdatedAt <= removalReadAfter)
      return;
    setRemovalReadAfter(null);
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
    // A changed object returns to its own available operation; a removed row
    // continues from the neighbour that really rendered in its place.
    const firstEdit = document.querySelector<HTMLElement>(
      '[aria-label="自动化任务"] [data-automation-edit-entry]',
    );
    focusAvailableEntry([
      sameTarget?.id,
      removalContinuationEntry(removedRowIndexRef.current)?.id,
      firstEdit?.id,
      "automation-create-entry",
    ]);
  }, [listQuery.dataUpdatedAt, listQuery.isFetching, removalReadAfter, tab]);
  /* eslint-enable react-hooks/set-state-in-effect */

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
  const [runOnceReadAfter, setRunOnceReadAfter] = useState<number | null>(null);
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
  const runOnceReadBaseline = useRef(0);
  const runOnceRowIndex = useRef(0);
  const runOnceInFlight = useRef(false);
  const runOnceOpening = useRef<{ readonly id: string } | null>(null);
  const runOnceSubmission = useRef<CommandSubmission | null>(null);
  const runOnceReadStarted = useRef(false);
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
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (runOnceReadAfter === null) return;
    if (tab !== "definitions") {
      runOnceFocusPending.current = false;
      setRunOnceReadAfter(null);
      return;
    }
    if (listQuery.isFetching || listQuery.dataUpdatedAt <= runOnceReadAfter)
      return;
    setRunOnceReadAfter(null);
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
  }, [listQuery.dataUpdatedAt, listQuery.isFetching, runOnceReadAfter, tab]);
  /* eslint-enable react-hooks/set-state-in-effect */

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

  // A failed confirmed readback gets one silent read-only retry after one
  // second. Manual retry cancels the pending silent read and owns the current
  // generation; its failure leaves only manual retry.
  useEffect(() => {
    if (listQuery.isFetching) return undefined;
    if (!readbackFailure || token === null) {
      silentListRetryAttempted.current = false;
      return undefined;
    }
    if (listReadbackManual || silentListRetryAttempted.current) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      silentListRetryTimerRef.current = null;
      if (silentListRetryAttempted.current) return;
      silentListRetryAttempted.current = true;
      refreshDefinitionRead();
    }, 1_000);
    silentListRetryTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (silentListRetryTimerRef.current === timer) {
        silentListRetryTimerRef.current = null;
      }
    };
  }, [
    readbackFailure,
    listQuery.isFetching,
    listReadbackManual,
    refreshDefinitionRead,
    token,
  ]);
  useEffect(() => {
    if (listQuery.isFetching) return;
    if (listReadbackPending) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- The settled list read ends its manual waiting state.
    setListReadbackManual(false);
  }, [listQuery.isFetching, listReadbackPending]);
  useEffect(() => {
    if (confirmedReadbackSince === null || listQuery.isFetching) return;
    if (listQuery.isError || listQuery.data?.ok === false) return;
    if (listQuery.dataUpdatedAt <= confirmedReadbackSince) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- The successful read settles the confirmed operation readback.
    setConfirmedReadbackSince(null);
  }, [
    confirmedReadbackSince,
    listQuery.dataUpdatedAt,
    listQuery.data?.ok,
    listQuery.isError,
    listQuery.isFetching,
  ]);
  // At eight seconds the current inventory is read at once. The timeout
  // statement waits for the card's exit callback, so it is never painted over
  // the still-visible form.
  const onSaveTimeoutRead = useCallback(() => {
    // The timeout is this save's final conclusion: it takes the feedback handoff
    // from every older save. Any older list, identity or manual read which
    // resolves later must not replace the timeout statement or its highlight.
    saveHandoffSequenceRef.current += 1;
    setSaveHandoff(null);
    setPagedSaveReadback(null);
    refreshDefinitionRead();
  }, [refreshDefinitionRead]);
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

  const recordsQuery = useQuery(
    automationRecordsQueryOptions(
      token,
      {
        definition:
          recordDefinition.trim() === "" ? null : recordDefinition.trim(),
        trigger: recordTrigger === "" ? null : recordTrigger,
        outcome: recordStatus === "" ? null : recordStatus,
        from: utcBoundary(recordFrom),
        to: utcBoundary(recordTo),
        direction,
        limit: 20,
        cursor,
      },
      tab === "records",
    ),
  );
  const showRecordsWait = useReadReveal(
    tab === "records" &&
      recordsQuery.data === undefined &&
      !recordsQuery.isError,
  );
  const recordsAuthorityRejected =
    recordsQuery.isError &&
    recordsQuery.error instanceof ApiReadError &&
    (recordsQuery.error.category === "unauthorized" ||
      recordsQuery.error.category === "forbidden");
  const recordsReadbackPending =
    recordsQuery.isError &&
    recordsQuery.data?.ok === true &&
    !recordsAuthorityRejected;
  const displayedRecordsQuery = recordsReadbackPending
    ? { ...recordsQuery, isError: false, error: null }
    : recordsQuery;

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
      cursor: "",
      dir: "",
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
      cursor: "",
      dir: "",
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
    setRunOnceReadAfter(null);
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
    rememberListReturn();
    void navigate({
      to: "/operations/automation/lifecycle/$definitionId",
      params: { definitionId },
      search: {},
      resetScroll: false,
    });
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
    refreshDefinitionRead();
  }

  function closeRunOnce() {
    runOnceOpening.current = null;
    setRunOnceSource(null);
    setRunOnceWaitPromise(null);
    runOnceWaitingId.current = null;
    const conflictId = runOnceConflictId.current;
    const conflictBaseline = runOnceConflictBaseline.current;
    runOnceConflictId.current = null;
    runOnceConflictBaseline.current = 0;
    if (conflictId === null) return;
    runOnceFocusPending.current = true;
    runOnceFocusId.current = conflictId;
    setRunOnceReadAfter(conflictBaseline);
  }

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
    setRunOnceReadAfter(null);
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
    setRunOnceReadAfter(null);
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
          runOnceReadBaseline.current = listQuery.dataUpdatedAt;
          refreshDefinitionRead();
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
            });
            return;
          }
          const result = outcome.result;
          if (result.ok) {
            resolve(() => {
              release(false);
              showLifecycleFeedback("已受理");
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
          resolve(() => {
            if (runOnceRefusalUsesResultNotice(result.status, result.code))
              showFeedback(refusal, "error", true);
            else showLifecycleFeedback(refusal, "error");
            release(!runOnceReadStarted.current);
            if (!focusAfterRead) return;
            runOnceFocusPending.current = true;
            runOnceFocusId.current = id;
            setRunOnceReadAfter(runOnceReadBaseline.current);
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
    setSavedPlacement({
      id: current.id,
      action,
      sourceId,
      sourceVisible,
      sourceRemoved,
      activeConfiguration: active,
    });
    setHighlightedDefinitionId(current.id);
    savedRowFocusRef.current = current.id;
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
        queryKey: [automationListQueryKey, "id", token],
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
    // This save result takes ownership of all feedback from every older
    // handoff and paged recovery read.
    const sequence = ++saveHandoffSequenceRef.current;
    const readAfter = saveReadbackAfterRef.current;
    saveReadbackAfterRef.current = null;
    if (readAfter === null) {
      // No first-reply callback reached this mount: start the one required
      // read now and finish from it rather than reusing stale content.
      setSaveHandoff({
        definition,
        action,
        afterUpdate: listQuery.dataUpdatedAt,
        matchedMessage,
        sourceId,
        sequence,
      });
      refreshDefinitionRead();
      return;
    }
    if (
      listQuery.isFetching ||
      (listQuery.dataUpdatedAt <= readAfter && !listQuery.isError)
    ) {
      // The save fact is already confirmed. State it as the card closes; the
      // same toast is updated by the single current read that follows.
      setSaveHandoff({
        definition,
        action,
        afterUpdate: readAfter,
        matchedMessage,
        sourceId,
        sequence,
      });
      showSaveFeedback(
        matchedMessage ?? savedSuccessMessage(action, definition),
      );
      return;
    }
    void completeSaveHandoff(
      definition,
      action,
      matchedMessage,
      sequence,
      sourceId,
    );
  }

  const handleSaveConfirmed = useCallback(() => {
    saveReadbackAfterRef.current = listQuery.dataUpdatedAt;
    setConfirmedReadbackSince(listQuery.dataUpdatedAt);
    refreshDefinitionRead();
  }, [listQuery.dataUpdatedAt, refreshDefinitionRead]);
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
    removalReadBaseline.current = listQuery.dataUpdatedAt;
    setConfirmedReadbackSince(listQuery.dataUpdatedAt);
    captureRemovalMotion(removalSource?.id ?? "");
    if (displayedListQuery.data !== undefined) {
      setRemovalHold(displayedListQuery.data);
    }
    refreshDefinitionRead();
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
    setRemovalReadAfter(removalReadBaseline.current);
    if (!removalReadStarted.current) refreshDefinitionRead();
    removalReadStarted.current = false;
    removalReadBaseline.current = 0;
  }

  function handleRemoved(
    removedId: string,
    _name: string | null,
    meta: RemovalOutcomeMeta,
  ) {
    setRemovalSource(null);
    setRemovalHold(null);
    if (meta.currentDefinitionState === "absent") {
      // The read already started at the confirmed reply. Present its settled
      // list only now, and let the captured positions animate the rows that
      // remain. Focus returns here, not to the closing card's fallback.
      removalFocusPending.current = true;
      setRemovalReadAfter(removalReadBaseline.current);
      if (rowMotion.current === null) captureRemovalMotion(removedId);
    }
    if (!removalReadStarted.current) refreshDefinitionRead();
    removalReadStarted.current = false;
    removalReadBaseline.current = 0;
  }
  // Confirmed save results are announced only after the shared card exit.
  function handleCreatedResult() {}
  function handleSavedResult() {}
  function handleCopiedResult() {}
  function closeCreateOrEdit() {
    setLocalCreateOpen(false);
    setLocalEditId(undefined);
    returnToList.current = null;
    if (createOpen || typeof editOpenId === "string") {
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
  const listReadbackWaiting =
    (saveHandoff !== null || removalReadAfter !== null || listReadbackManual) &&
    listQuery.isFetching &&
    !listReadbackPending;
  const listReadbackWaitingRevealed = useReadReveal(listReadbackWaiting);
  const blockRetainedDefinitions =
    listQuery.isFetching &&
    (saveHandoff !== null || removalReadAfter !== null || listReadbackManual);
  const confirmedReadbackWaitingRevealed = useReadReveal(
    confirmedReadbackSince !== null &&
      listQuery.isFetching &&
      (listQuery.data?.ok !== true || listReadbackManual),
  );
  const readbackReading =
    (listReadbackManual && listQuery.isFetching) ||
    listReadbackWaitingRevealed ||
    confirmedReadbackWaitingRevealed;
  const readbackRegion = readbackReading ? (
    <div className="mf-count-section" aria-label="自动化任务列表">
      <div className="mf-rules-state" role="status">
        <StatusBanner variant="info" title="正在读回清单">
          <p>正在读取本次操作后的当前自动化任务清单。</p>
        </StatusBanner>
      </div>
    </div>
  ) : readbackFailure ? (
    <div className="mf-count-section" aria-label="自动化任务列表">
      <div className="mf-rules-state" role="status">
        <StatusBanner variant="error" title="清单读取失败">
          <p>本次操作结果已确认；当前清单没有读回。</p>
          <div className="mf-actions">
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={() => {
                if (silentListRetryTimerRef.current !== null) {
                  window.clearTimeout(silentListRetryTimerRef.current);
                  silentListRetryTimerRef.current = null;
                }
                silentListRetryAttempted.current = true;
                setListReadbackManual(true);
                listReadbackFocusRef.current = true;
                refreshDefinitionRead();
              }}
            >
              重新读取
            </button>
          </div>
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
    const id = highlightedDefinitionId;
    if (id === null || savedRowFocusRef.current !== id) return;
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
  }, [displayedDefinitionItems, highlightedDefinitionId]);
  useEffect(() => {
    if (
      !listReadbackFocusRef.current ||
      listReadbackPending ||
      listQuery.isFetching
    )
      return;
    listReadbackFocusRef.current = false;
    window.requestAnimationFrame(() => {
      const id = highlightedDefinitionId ?? saveHandoff?.definition.id ?? null;
      const named =
        id === null
          ? null
          : document.getElementById(`automation-edit-entry-${id}`);
      if (named !== null) {
        locateInventoryRow(
          document.querySelector(`[data-automation-definition-row="${id}"]`),
          named,
        );
      } else {
        const first = document.querySelector<HTMLElement>(
          "[data-automation-edit-entry]",
        );
        focusAvailableEntry([first?.id]);
      }
    });
  }, [
    highlightedDefinitionId,
    listQuery.isFetching,
    listReadbackPending,
    saveHandoff,
  ]);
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
  const headerReadFailed =
    displayedListQuery.isError || displayedListQuery.data?.ok === false;
  const headerFailure =
    listQuery.data?.ok === false
      ? listQuery.data.failure
      : listQuery.isError
        ? {
            title: "统计与新建入口暂不可用",
            nextAction:
              "重新读取只重复这次只读查询；执行记录仍按当前筛选独立读取。",
          }
        : null;
  const showHeaderWait = useReadReveal(
    tab === "records" && !headerReadFailed && definitionsPage === null,
  );
  const retiredRecordStatus =
    recordStatus !== "" &&
    !RECORD_STATUS_OPTIONS.some(([value]) => value === recordStatus);
  // Creation is offered only when this exact principal's backend projection
  // advertises it; the page never infers the permission.
  const createAvailable =
    definitionsPage !== null && definitionsPage.actions.create.available;
  // The four cards read full-population backend aggregates. They are never
  // derived from the current page, and a paged read cannot change
  // them: `inventoryCounts` and the metric document are computed server-side
  // over the complete authorized population.
  const inventoryCounts = definitionsPage?.inventoryCounts ?? null;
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
    <div className="mf-dashboard mf-automation-workspace">
      <div className="mf-automation-create-background">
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
                    readPendingAutomationPublication(principalId, "create") !==
                    null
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
            ) : undefined
          }
        />

        {tab === "records" && headerFailure !== null && (
          <StatusBanner variant="error" title={headerFailure.title}>
            <p>{headerFailure.nextAction}</p>
            <div className="mf-actions">
              <RefreshControl
                label="重新读取统计"
                refreshingLabel="重新读取中…"
                onRefresh={refreshDefinitionRead}
                refreshing={listQuery.isFetching}
              />
            </div>
          </StatusBanner>
        )}
        {tab === "records" && showHeaderWait && (
          <p className="mf-dashboard-meta" role="status">
            正在读取统计与新建入口…
          </p>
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
          <section className="mf-automation-metrics" aria-label="自动化统计">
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

        {tab === "definitions" &&
        confirmedReadbackSince !== null &&
        readbackRegion !== null
          ? readbackRegion
          : tab === "definitions" && (
              <AuthorizedReadBoundary<AutomationDefinitionsRead>
                query={viewListQuery}
                unavailableTitle="自动化不可用"
              >
                {({ data, isFetching, refresh }) => {
                  if (data === undefined) return null;
                  if (readbackRegion !== null) {
                    return readbackRegion;
                  }
                  if (!data.ok) {
                    return (
                      <StatusBanner variant="error" title={data.failure.title}>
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
                          <RefreshControl
                            label="刷新"
                            refreshingLabel="刷新中…"
                            onRefresh={refresh}
                            refreshing={isFetching}
                          />
                        </div>
                      </StatusBanner>
                    );
                  }
                  return (
                    <div
                      onClickCapture={
                        blockRetainedDefinitions
                          ? (event) => {
                              event.preventDefault();
                              event.stopPropagation();
                            }
                          : undefined
                      }
                      onKeyDownCapture={
                        blockRetainedDefinitions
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
                            : copyAuthorityFailed || copyAuthorityQuery.isError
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
                          removalReadBaseline.current = 0;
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
            )}

        {tab === "records" && (
          <AuthorizedReadBoundary
            query={displayedRecordsQuery}
            unavailableTitle="执行记录不可用"
          >
            {({ data, isFetching, refresh }) => {
              if (data === undefined) {
                return showRecordsWait ? (
                  <StatusBanner variant="info" title="正在读取执行记录">
                    <p>正在读取已受理的自动化执行记录。</p>
                  </StatusBanner>
                ) : null;
              }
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
                      <RefreshControl
                        label="刷新"
                        refreshingLabel="刷新中…"
                        onRefresh={refresh}
                        refreshing={isFetching}
                      />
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
                        current?.key === recordsViewKey ? current.last : null;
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
                  onTo={(value) => submitSearch(recordState({ rto: value }))}
                  onReset={() => submitSearch({ tab: "records" })}
                  onNext={(next) =>
                    submitSearch(
                      recordState({ cursor: next, dir: "next" }),
                      false,
                    )
                  }
                  onPrevious={(previous) =>
                    submitSearch(
                      recordState({ cursor: previous, dir: "previous" }),
                      false,
                    )
                  }
                />
              );
            }}
          </AuthorizedReadBoundary>
        )}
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
          refreshing={recordsQuery.isFetching}
          onRetry={() => {
            recordsReadbackFocusRef.current = true;
            void recordsQuery.refetch();
          }}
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
  onStatus,
  onTrigger,
  onDefinitionChange,
  onDefinitionSubmit,
  onFrom,
  onTo,
  onReset,
  onNext,
  onPrevious,
}: {
  readonly scrollMemoryKey: string;
  readonly expandedRecordIds: ReadonlySet<string>;
  readonly onToggleRecord: (recordId: string) => void;
  readonly page: {
    readonly items: readonly AutomationRecordModel[];
    readonly total: number;
    readonly truncated: boolean;
    readonly historyBasis: string;
    readonly nextCursor: string | null;
    readonly previousCursor: string | null;
  } | null;
  readonly status: string;
  readonly trigger: string;
  readonly definition: string;
  readonly from: string;
  readonly to: string;
  readonly filtered: boolean;
  readonly onStatus: (value: string) => void;
  readonly onTrigger: (value: string) => void;
  readonly onDefinitionChange: (value: string) => void;
  readonly onDefinitionSubmit: (value: string) => void;
  readonly onFrom: (value: string) => void;
  readonly onTo: (value: string) => void;
  readonly onReset: () => void;
  readonly onNext: (cursor: string) => void;
  readonly onPrevious: (cursor: string) => void;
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
            {page.truncated ? "（还有更多，请翻页）" : ""}
          </p>
          <div className="mf-actions">
            <button
              type="button"
              className="mf-button mf-button-secondary"
              disabled={page.previousCursor === null}
              onClick={() => {
                if (page.previousCursor !== null) {
                  onPrevious(page.previousCursor);
                }
              }}
            >
              上一页
            </button>
            <button
              type="button"
              className="mf-button mf-button-secondary"
              disabled={page.nextCursor === null}
              onClick={() => {
                if (page.nextCursor !== null) {
                  onNext(page.nextCursor);
                }
              }}
            >
              下一页
            </button>
          </div>
        </>
      )}
    </section>
  );
}
