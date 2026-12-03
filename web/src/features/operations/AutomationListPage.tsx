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
 * The submitted tab, filters, sort, time window and server page cursor live in
 * the route search, so a reload, a reconnect and a return from an edit card
 * re-read the same population instead of resetting to a local default.
 *
 * Reading never creates a Draft, a Job, a Task, a grant or a Storage/Provider
 * effect, and no record row offers a recovery command: after a durable formal
 * organizing Task exists, Task Center owns execution recovery.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  useNavigate,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import {
  AUTOMATION_RETURN_KEY,
  automationReturnSearch,
  readAutomationReturnContext,
} from "../../shared/navigation/automation-return";
import { useAuthGeneration, useAuthToken } from "../../shared/api/auth-context";
import { authStore } from "../../shared/api/auth-store";
import {
  admitAutomationRunOnce,
  fetchAutomationCopyIntent,
  fetchAutomationFormAuthority,
  reconcileAutomationRunOnce,
  type AutomationDefinitionsRead,
} from "../../shared/api/api-client";
import { usePrincipalIdentity } from "./principal-identity-query";
import {
  beginRunOnceSubmission,
  clearRunOnceIntent,
  readRunOnceSession,
  type PendingRunOnceIntent,
} from "./automation-run-once-session";
import {
  clearCopyIntent,
  readCopySession,
  type PendingCopyIntent,
} from "./automation-copy-session";
import {
  clearRemovalIntent,
  readRemovalSession,
  type PendingRemovalIntent,
} from "./automation-removal-session";
import {
  automationListQueryKey,
  automationListQueryOptions,
  automationRecordsQueryOptions,
} from "./automation-query";
import {
  AUTOMATION_TABS,
  AUTOMATION_TAB_LABELS,
  AutomationDefinitionRow,
  AutomationMetricCards,
  AutomationRecordRow,
  type AutomationCopyRowFeedback,
  type AutomationTab,
} from "./AutomationInventory";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { PageHeader } from "../../shared/ui/PageHeader";
import { RefreshControl } from "../../shared/ui/RefreshControl";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { useReadReveal } from "../../shared/ui/read-reveal";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  AutomationCreateDialog,
  type AutomationCreateOutcomeMeta,
} from "./AutomationCreateDialog";
import { AutomationEditDialog } from "./AutomationEditDialog";
import {
  AutomationCopyDialog,
  type AutomationCopiedOutcome,
} from "./AutomationCopyDialog";
import {
  AutomationRemovalDialog,
  type RemovalOutcomeMeta,
} from "./AutomationRemovalDialog";
import { AutomationRunOnceConfirmDialog } from "./AutomationRunOnceConfirmDialog";
import {
  AutomationSuccessToast,
  type AutomationSuccessToastModel,
} from "./AutomationSuccessToast";
import type {
  AutomationDefinitionDocumentModel,
  AutomationDefinitionModel,
  AutomationLatestRunModel,
  AutomationRecordModel,
} from "../../entities/operations/automation";

/** Bounded definition sort options the backend accepts. */
const SORT_OPTIONS = [
  ["name", "名称"],
  ["enabled", "启用状态"],
  ["nextRun", "下次运行"],
  ["latest", "最近结果"],
  ["limit", "单次上限"],
] as const;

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
  ["paused", "已暂停"],
  ["waiting", "等待中"],
  ["unknown", "状态未知"],
] as const;

interface CopyCurrentStateNotice {
  readonly title: string;
  readonly historical: string;
  readonly current: string;
  readonly next: string;
  readonly editDefinitionId?: string;
}

interface RemovalCurrentStateNotice {
  readonly title: string;
  readonly historical: string;
  readonly current: string;
  readonly next: string;
}

function buildRemovalCurrentStateNotice(
  name: string | null,
  currentDefinitionState: "present" | "absent" | "unreadable",
): RemovalCurrentStateNotice {
  const target = name ? `「${name}」` : "";
  const historical = `已从持久证据确认本次移除${target}曾发布。`;
  if (currentDefinitionState === "present") {
    return {
      title: "本次移除已发布，当前配置又存在同一内部 ID",
      historical: `已从持久证据确认本次移除${target}曾发布；当前配置中又存在同一内部 ID。`,
      current: "该 ID 当前可能由其他会话重新创建；列表显示的是当前实际状态。",
      next: "系统不会重新发送这次移除。请核对当前任务；如仍需移除，重新读取影响后再明确确认。",
    };
  }
  return {
    title: "本次移除已发布，当前状态不可读",
    historical,
    current: "当前保存状态暂时无法读取，不能确认同一内部 ID 是否已重新创建。",
    next: "系统不会重新发送这次移除。请刷新任务列表核对当前状态后再决定。",
  };
}

function ordinaryCopiedToast(
  outcome: AutomationCopiedOutcome,
): Omit<AutomationSuccessToastModel, "sequence"> {
  const historical = outcome.name
    ? `已从持久证据确认本次复制发布了停用副本「${outcome.name}」`
    : `已从持久证据确认本次复制发布了停用副本（内部 ID ${outcome.definitionId}）`;
  const base = {
    copyName: outcome.name,
    sourceDefinitionId: outcome.sourceId,
  };
  if (!outcome.reconciled) {
    return {
      ...base,
      message: outcome.name
        ? `已保存停用副本「${outcome.name}」；来源任务和运行授权保持不变。`
        : `已保存停用副本 ${outcome.definitionId}；来源任务和运行授权保持不变。`,
      copyDefinitionId: outcome.definitionId,
    };
  }
  return {
    ...base,
    message: `${historical}；当前保存状态与本次发布一致，来源任务保持不变。`,
    copyDefinitionId: outcome.definitionId,
  };
}

function buildCopyCurrentStateNotice(
  outcome: AutomationCopiedOutcome,
): CopyCurrentStateNotice {
  const historical = outcome.name
    ? `已从持久证据确认本次复制发布了停用副本「${outcome.name}」。`
    : `已从持久证据确认本次复制发布了停用副本（内部 ID ${outcome.definitionId}）。`;
  const current =
    outcome.currentDefinition?.id === outcome.definitionId
      ? outcome.currentDefinition
      : null;
  const currentSummaryMatches =
    outcome.currentDefinition === null || current !== null;
  if (outcome.currentDefinitionState === "modified") {
    const currentState = current
      ? `该副本之后已被修改，当前名称为「${current.name}」，当前${
          current.enabled ? "已启用" : "已停用"
        }。`
      : "该副本之后已被修改，当前保存内容与本次发布不同。";
    return {
      title: "本次复制已发布，副本之后已变更",
      historical,
      current: currentState,
      next: currentSummaryMatches
        ? "系统不会重新发布这次复制。请编辑当前副本核对后再决定。"
        : "系统不会重新发布这次复制。请刷新任务列表核对后再决定。",
      editDefinitionId: currentSummaryMatches
        ? outcome.definitionId
        : undefined,
    };
  }
  if (outcome.currentDefinitionState === "absent") {
    return {
      title: "本次复制已发布，副本当前已移除",
      historical,
      current: "该副本当前已不在生效配置中（可能已被移除）。",
      next: "系统不会重新发布这次复制。请刷新任务列表核对当前状态。",
    };
  }
  if (outcome.currentDefinitionState === "unreadable") {
    return {
      title: "本次复制已发布，当前状态不可读",
      historical,
      current: "当前保存状态暂时无法读取。",
      next: "系统不会重新发布这次复制。请刷新任务列表核对后再决定下一步。",
    };
  }
  return {
    title: "本次复制已发布，当前状态未确认",
    historical,
    current: "当前保存状态尚未确认。",
    next: "系统不会重新发布这次复制。请刷新任务列表核对后再决定下一步。",
  };
}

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
  "q",
  "enabled",
  "library",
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
  sort: "name",
  dir: "next",
};

/**
 * The browser keeps the list DOM while the create route is open, but the
 * route transition remounts the list component. This bounded module memory
 * restores the operator's own scroll position and exact return search after
 * the re-read; it stores no form, token or draft.
 */
let automationListScrollMemory: {
  readonly key: string;
  readonly y: number;
  readonly search: Record<string, string>;
} | null = null;
let focusCreateEntryOnNextList = false;
let focusEditEntryOnNextList: string | null = null;

let automationSuccessToastMemory:
  (AutomationSuccessToastModel & { readonly createdAt: number }) | null = null;
let automationSuccessToastSequence = 0;
/**
 * The confirmed command whose list read-back has not been presented yet.
 *
 * The create card exits and its route returns to the list while the read that
 * decides the feedback is still running, so this pending decision outlives the
 * closing card's render tree. Whichever list instance renders the answered read
 * applies the note there, from that read — never from the submitted rows.
 */
let automationPendingReadBack: {
  readonly definitionId: string;
  readonly sequence: number;
  readonly baseMessage: string;
  readonly readStartedAt: number;
} | null = null;

const FILTERED_READ_BACK_NOTE =
  "当前筛选或分页下不显示该任务；可调整筛选查看。";

/**
 * The last proved create reconciliation whose outcome is not the plain create
 * success: the publication was proved from durable audit while the current
 * saved state differs, is gone, or cannot be confirmed.
 */
let automationReconciledCreateMemory: {
  readonly publishedEnabled: boolean;
  readonly currentState: "modified" | "absent" | "unreadable";
  readonly definitionId: string | null;
  readonly definitionName: string | null;
  readonly currentEnabled: boolean | null;
} | null = null;

function listSearchKey(searchParams: Record<string, unknown>): string {
  return JSON.stringify(
    Object.entries(searchParams)
      .filter(
        ([key, value]) =>
          (LIST_SEARCH_KEYS as readonly string[]).includes(key) &&
          typeof value === "string" &&
          value !== "" &&
          DEFAULT_LIST_SEARCH[key] !== value,
      )
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

function listSearchForClose(
  searchParams: Record<string, unknown>,
): Record<string, string> {
  const search: Record<string, string> = {};
  for (const key of LIST_SEARCH_KEYS) {
    const value = searchParams[key];
    if (typeof value === "string" && value !== "") search[key] = value;
  }
  return search;
}

/**
 * Whether a route search already carries the exact list identity a filter
 * submit would write. An unchanged value that is already in the URL is not a
 * navigation: the operator's page, rows and scroll position stay untouched.
 */
function sameListSearch(
  next: Record<string, string>,
  current: Record<string, unknown>,
): boolean {
  const written: Record<string, string> = {};
  for (const [key, value] of Object.entries(next)) {
    if (value !== "") written[key] = value;
  }
  const currentWritten = listSearchForClose(current);
  const keys = new Set([
    ...Object.keys(written),
    ...Object.keys(currentWritten),
  ]);
  for (const key of keys) {
    const left = written[key] ?? DEFAULT_LIST_SEARCH[key] ?? "";
    const right = currentWritten[key] ?? DEFAULT_LIST_SEARCH[key] ?? "";
    if (left !== right) return false;
  }
  return true;
}

/** Module-memory writes live at module scope; handlers call these helpers. */
function saveListScrollMemory(memory: {
  readonly key: string;
  readonly y: number;
  readonly search: Record<string, string>;
}) {
  automationListScrollMemory = memory;
}

function markCreateEntryFocus() {
  focusCreateEntryOnNextList = true;
}

function markEditEntryFocus(definitionId: string | null) {
  focusEditEntryOnNextList = definitionId;
}

type RunOnceFeedback =
  | { readonly state: "submitting" }
  | { readonly state: "checking" }
  | { readonly state: "admitted"; readonly taskId: string }
  | {
      readonly state: "rejected";
      readonly reason: string;
      readonly nextAction: string;
    }
  | {
      readonly state: "pending";
      readonly detail: string;
      readonly note: string | null;
    };

interface RejectedRunOnceCopy {
  readonly reason: string;
  readonly nextAction: string;
}

/**
 * A bounded operator explanation for a proved Run-once refusal.
 *
 * Backend error codes and raw exception text are diagnostic only. The list
 * tells the operator which stage refused the command, that no run was admitted
 * by this submission, and the one safe next action. A changed definition is
 * always followed by a fresh read; it is never retried with a new snapshot
 * silently bound in place of the one the operator saw.
 */
function rejectedRunOnceCopy(
  status: number,
  code: string | null,
): RejectedRunOnceCopy {
  if (code === "definition_changed") {
    return {
      reason: "保存的任务或配置已更新，本次提交未受理。",
      nextAction: "列表已刷新；请确认最新保存内容后再运行一次。",
    };
  }
  if (code === "queue_full") {
    return {
      reason: "当前整理任务已满，本次提交未受理。",
      nextAction: "等待正在运行的任务结束后再试，或稍后刷新列表。",
    };
  }
  if (
    code === "scope_root_invalid" ||
    code === "resource_library_unavailable"
  ) {
    return {
      reason: "保存的来源范围或资源库当前不可用，本次提交未受理。",
      nextAction: "先在编辑页修正来源范围或资源库并保存，再运行一次。",
    };
  }
  if (status === 401) {
    return {
      reason: "登录身份已失效，本次提交未受理。",
      nextAction: "重新连接后确认列表内容，再运行一次。",
    };
  }
  if (status === 403) {
    return {
      reason: "当前身份没有运行一次的权限，本次提交未受理。",
      nextAction: "请使用具备手动整理权限的身份，或请管理员调整权限。",
    };
  }
  if (status === 404) {
    return {
      reason: "这个任务在当前保存配置中已不存在，本次提交未受理。",
      nextAction: "刷新列表，确认任务仍然存在后再运行。",
    };
  }
  if (status === 503) {
    return {
      reason: "运行一次服务暂时不可用，本次提交未受理。",
      nextAction: "稍后刷新列表，确认任务状态后再运行。",
    };
  }
  if (status === 400) {
    return {
      reason: "本次提交内容无效，未发送运行请求。",
      nextAction: "刷新列表，确认任务内容后再运行。",
    };
  }
  return {
    reason: "当前保存的任务或配置不允许这次运行，本次提交未受理。",
    nextAction: "刷新列表，确认任务状态和来源后再运行一次。",
  };
}

const PENDING_RUN_ONCE_DETAIL = "任务可能已提交，请先查看提交结果。";

/**
 * Whether this inventory read says the submitted position no longer exists.
 *
 * The backend refuses a cursor whose boundary definition left the population
 * with `stale_page`, and a boundary row that left without successors answers
 * with a readable empty page under a non-empty population. Neither is the
 * empty inventory: both mean this page was lost while the same filters remain
 * readable at their first page.
 */
/**
 * The surviving row action an operator continues from after a removal.
 *
 * The removed row's own button is gone with the row, and a settled read may
 * have replaced the whole table. This reads the list that really rendered and
 * continues from the row that took the removed row's place, so the next
 * clickable row action is one gesture away instead of a trip through the
 * filter field (which would rewrite an unchanged search and jump the page).
 */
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

function pageLostResult(
  data: AutomationDefinitionsRead | undefined,
  cursor: string | null,
): boolean {
  if (data === undefined) return false;
  if (!data.ok) return data.failure.code === "stale_page";
  if (cursor === null || data.model.items.length > 0) return false;
  return data.model.total > 0;
}

export function AutomationListPage({
  createDialogOpen = false,
  editDefinitionId,
}: {
  readonly createDialogOpen?: boolean;
  /** The saved definition whose shared edit card is open over this list. */
  readonly editDefinitionId?: string;
}) {
  const editDialogOpen =
    typeof editDefinitionId === "string" && editDefinitionId !== "";
  const token = useAuthToken();
  const navigate = useNavigate();
  const router = useRouter();
  // The route search is the single source of truth for the submitted tab,
  // filters, sort, time window and server page cursor, so a deep entry, a
  // reload and a reconnect always read the same population.
  const searchParams = useSearch({ strict: false }) as Record<string, unknown>;
  const queryClient = useQueryClient();
  const listKey = listSearchKey(searchParams);
  // The create/edit routes mount this same list as the overlay background.
  // Keep the operator's exact scroll position from the first paint: reserve
  // the previous document height (so the initial list read cannot clamp the
  // scroll to zero) and restore the position in a layout effect before the
  // browser paints. This preserves the same background instead of visibly
  // jumping to the top and correcting it later.
  const [initialScrollY] = useState(() =>
    automationListScrollMemory !== null &&
    automationListScrollMemory.key === listKey
      ? automationListScrollMemory.y
      : 0,
  );
  const [reservedScrollHeight, setReservedScrollHeight] =
    useState(initialScrollY);
  useLayoutEffect(() => {
    if (!Number.isFinite(initialScrollY) || initialScrollY <= 0) return;
    try {
      window.scrollTo({ top: initialScrollY, left: 0 });
    } catch {
      // A DOM-only test environment may not implement scrolling; the list is
      // still rendered in the correct server page and filter state.
    }
  }, [initialScrollY]);
  const [successToast, setSuccessToast] =
    useState<AutomationSuccessToastModel | null>(() => {
      const memory = automationSuccessToastMemory;
      return memory === null || Date.now() - memory.createdAt >= 6_000
        ? null
        : memory;
    });
  const [copySourceId, setCopySourceId] = useState<string | null>(null);
  const [removalSource, setRemovalSource] = useState<{
    readonly id: string;
    readonly name: string;
  } | null>(null);
  // A confirmed removal closes its card over a list whose page is still being
  // decided, so the card's own exit cannot name the control the operator
  // continues from: it returns focus to the removed row's button, which the
  // continuing read takes away. This marker hands that return to the list
  // render that really happened.
  const [removalWaitingForList, setRemovalWaitingForList] = useState(false);
  // The row position the operator just removed, captured before its command so
  // the settled list can continue from the row that took its place.
  const removedRowIndexRef = useRef(0);
  const [runOnceConfirmation, setRunOnceConfirmation] =
    useState<AutomationDefinitionModel | null>(null);
  const [reconciledCreate, setReconciledCreate] = useState<{
    readonly publishedEnabled: boolean;
    readonly currentState: "modified" | "absent" | "unreadable";
    readonly definitionId: string | null;
    readonly definitionName: string | null;
    readonly currentEnabled: boolean | null;
  } | null>(() => automationReconciledCreateMemory);
  // Only a reconciled create marks its row: that banner reports a proved
  // publication whose current saved state differs, is gone or cannot be read,
  // so the operator needs to see which row it names. An ordinary create, save,
  // copy or Run-once success is reported by the top-right toast alone and never
  // changes a row's color, badge or height.
  const [highlightedDefinitionId, setHighlightedDefinitionId] = useState<
    string | null
  >(null);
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
  const cursor = searchText(searchParams, "cursor") || null;
  const direction =
    searchText(searchParams, "dir") === "previous" ? "previous" : "next";
  const search = searchText(searchParams, "q");
  const enabledFilter = searchText(searchParams, "enabled");
  const libraryFilter = searchText(searchParams, "library");
  const sort = searchText(searchParams, "sort") || "name";
  const recordStatus = searchText(searchParams, "rstatus");
  const recordTrigger = searchText(searchParams, "rtrigger");
  const recordDefinition = searchText(searchParams, "rdefinition");
  const recordFrom = searchText(searchParams, "rfrom");
  const recordTo = searchText(searchParams, "rto");

  // Free-text filters are edited locally and submitted explicitly (Enter or
  // blur). Writing every keystroke into the route search would re-read the
  // population per character and reset the input from the newest read.
  const [searchDraft, setSearchDraft] = useState(search);
  const [lastSubmittedSearch, setLastSubmittedSearch] = useState(search);
  if (lastSubmittedSearch !== search) {
    setLastSubmittedSearch(search);
    setSearchDraft(search);
  }
  const [libraryDraft, setLibraryDraft] = useState(libraryFilter);
  const [lastSubmittedLibrary, setLastSubmittedLibrary] =
    useState(libraryFilter);
  if (lastSubmittedLibrary !== libraryFilter) {
    setLastSubmittedLibrary(libraryFilter);
    setLibraryDraft(libraryFilter);
  }
  const [definitionDraft, setDefinitionDraft] = useState(recordDefinition);
  const [lastSubmittedDefinition, setLastSubmittedDefinition] =
    useState(recordDefinition);
  if (lastSubmittedDefinition !== recordDefinition) {
    setLastSubmittedDefinition(recordDefinition);
    setDefinitionDraft(recordDefinition);
  }

  useEffect(() => {
    if (focusEditEntryOnNextList !== null) {
      const definitionId = focusEditEntryOnNextList;
      focusEditEntryOnNextList = null;
      const timer = window.setTimeout(() => {
        const entry = document.querySelector<HTMLElement>(
          `[data-automation-edit-entry="${CSS.escape(definitionId)}"]`,
        );
        if (entry !== null) {
          entry.focus({ preventScroll: true });
          return;
        }
        document
          .getElementById("automation-create-entry")
          ?.focus({ preventScroll: true });
      }, 0);
      return () => window.clearTimeout(timer);
    }
    if (!focusCreateEntryOnNextList) return;
    focusCreateEntryOnNextList = false;
    const timer = window.setTimeout(() => {
      document
        .getElementById("automation-create-entry")
        ?.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const listQuery = useQuery(
    automationListQueryOptions(
      token,
      {
        q: search.trim() === "" ? null : search.trim(),
        enabled:
          enabledFilter === "true"
            ? true
            : enabledFilter === "false"
              ? false
              : null,
        library: libraryFilter.trim() === "" ? null : libraryFilter.trim(),
        sort,
        limit: 20,
        cursor,
      },
      tab === "definitions",
    ),
  );

  // Once the stable rows exist again the temporary height reservation is no
  // longer needed; removing it cannot shorten the real list below its content.
  useEffect(() => {
    if (!listQuery.isFetched || reservedScrollHeight === 0) return;
    const timer = window.setTimeout(() => setReservedScrollHeight(0), 0);
    return () => window.clearTimeout(timer);
  }, [listQuery.isFetched, reservedScrollHeight]);

  // A confirmed create's list read-back is presented by the list that really
  // renders it. The submitting card has exited and this route has returned to
  // the same filters and page, so the one answered read decides the note. The
  // settled read is the external answer this effect synchronizes; the note is
  // applied once and the pending record is cleared.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const pending = automationPendingReadBack;
    if (pending === null) return;
    // Only a settled read is an answer. While one is still running, the toast
    // keeps the confirmed success it already carries.
    if (listQuery.fetchStatus !== "idle") return;
    if (listQuery.dataUpdatedAt <= pending.readStartedAt) {
      // The read that answered since this command failed: it says nothing
      // about the population, so no note is claimed from it.
      if (listQuery.isError) automationPendingReadBack = null;
      return;
    }
    const data = listQuery.data;
    // This is the read that decides the confirmed command's feedback. A
    // readable answer names whether the row is really in the shown population;
    // an unavailable answer makes no claim and leaves the success text alone.
    automationPendingReadBack = null;
    if (data === undefined || !data.ok) return;
    if (
      data.model.items.some((item) => item.document.id === pending.definitionId)
    ) {
      // The row is really there: the success text already says what happened.
      return;
    }
    const filteredMessage = `${pending.baseMessage} ${FILTERED_READ_BACK_NOTE}`;
    setSuccessToast((current) => {
      if (current === null || current.sequence !== pending.sequence) {
        return current;
      }
      if (current.message === filteredMessage) return current;
      const next = { ...current, message: filteredMessage };
      automationSuccessToastMemory = { ...next, createdAt: Date.now() };
      return next;
    });
  }, [
    listQuery.data,
    listQuery.dataUpdatedAt,
    listQuery.fetchStatus,
    listQuery.isError,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // The removal's visible return lands on the list this page really renders:
  // the same filters at a readable page when the submitted one was lost. It
  // waits for that read's own render, keeps to this tab, and never takes focus
  // from a control the operator has since used.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!removalWaitingForList) return;
    if (tab !== "definitions") {
      // The operator moved to the other tab: that is their current view.
      setRemovalWaitingForList(false);
      return;
    }
    if (!listQuery.isFetched || listQuery.isFetching) return;
    // The submitted page is still being left: the continuation's own render
    // decides the page the operator lands on, and focus follows that one.
    if (pageLostResult(listQuery.data, cursor)) return;
    setRemovalWaitingForList(false);
    const active = document.activeElement;
    const released =
      active === null || active === document.body || !active.isConnected;
    // A connected control already holds focus: that is the operator's own
    // choice, so this return never takes it away.
    if (!released) return;
    // The removed row's own button is gone with the row. Continue from the
    // neighbour that really rendered in its place, so the operator's next
    // action is one click away and never a trip through the filter field.
    const continuation =
      removalContinuationEntry(removedRowIndexRef.current) ??
      document.querySelector<HTMLElement>(
        '[aria-label="自动化任务"] [data-automation-edit-entry]',
      ) ??
      document.getElementById("automation-create-entry");
    continuation?.focus({ preventScroll: true });
  }, [
    cursor,
    listQuery.data,
    listQuery.isFetched,
    listQuery.isFetching,
    removalWaitingForList,
    tab,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // The list Run-once command is a submission layer only. It reuses the exact
  // definition/Active snapshot this row was read from, retains the caller's
  // request identity before POST, and after admission leaves all run status to
  // the existing Task Center/records reads.
  const authGeneration = useAuthGeneration();
  const principalIdentity = usePrincipalIdentity();
  const principalId = principalIdentity.resolved
    ? principalIdentity.principalId
    : null;
  const showSuccessToast = useCallback(
    (toast: Omit<AutomationSuccessToastModel, "sequence">): number => {
      automationSuccessToastSequence += 1;
      const value: AutomationSuccessToastModel = {
        ...toast,
        sequence: automationSuccessToastSequence,
      };
      automationSuccessToastMemory = { ...value, createdAt: Date.now() };
      setSuccessToast(value);
      return value.sequence;
    },
    [],
  );

  /**
   * One confirmed definition's list read-back.
   *
   * The command's own answer is the only trigger: the list is invalidated
   * without a hidden second read and then read once, and the success feedback
   * says whether that read really shows the row. The row is never fabricated
   * and no filter changes behind the operator's back.
   *
   * The answer is presented by the list that renders it: a create closes its
   * card and returns to this route while the one read is still deciding, so
   * the note lands on the list that really shows the read population.
   */
  function readBackConfirmedRow(
    definitionId: string,
    sequence: number | null,
  ): void {
    void queryClient.invalidateQueries({
      queryKey: [automationListQueryKey],
      refetchType: "none",
    });
    const memory = automationSuccessToastMemory;
    if (sequence === null || memory === null || memory.sequence !== sequence) {
      return;
    }
    automationPendingReadBack = {
      definitionId,
      sequence,
      baseMessage: memory.message,
      // This create's page read must begin after the command's own answer; an
      // earlier page render is not the read that decides its feedback.
      readStartedAt: listQuery.dataUpdatedAt,
    };
    void listQuery.refetch();
  }
  const [runOnceSession, setRunOnceSession] = useState(() =>
    readRunOnceSession(null),
  );
  const [runOnceBusy, setRunOnceBusy] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [runOnceChecking, setRunOnceChecking] = useState<string | null>(null);
  const [runOnceRejected, setRunOnceRejected] = useState<
    Readonly<Record<string, RejectedRunOnceCopy>>
  >({});
  const [runOnceUnknownNotes, setRunOnceUnknownNotes] = useState<
    Readonly<Record<string, string>>
  >({});
  const runOnceInFlight = useRef<Set<string>>(new Set());
  // A principal change is a hard boundary: pending context is principal-scoped
  // and the old session's async responses must not update or clear the new one.
  // Reading sessionStorage is the external synchronization this effect owns;
  // the state reset is the boundary, not a derived render value.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setRunOnceSession(readRunOnceSession(principalId));
    setRunOnceBusy(new Set());
    setRunOnceChecking(null);
    setRunOnceRejected({});
    setRunOnceUnknownNotes({});
    runOnceInFlight.current.clear();
  }, [principalId, authGeneration]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // The list Copy command reuses the existing focused Copy command and the
  // exact Active authority the create/edit cards read. The form authority is
  // the same backend projection, so its advertised `copy` action and Active
  // identity fence the command; the list never infers permission.
  const copyAuthorityQuery = useQuery({
    queryKey: ["operations.automation-lifecycle-authority"],
    queryFn: () => fetchAutomationFormAuthority(token),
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

  const [copySession, setCopySession] = useState(() => readCopySession(null));
  const [copyChecking, setCopyChecking] = useState<string | null>(null);
  const [copyNotes, setCopyNotes] = useState<Readonly<Record<string, string>>>(
    {},
  );
  const [copyCurrentState, setCopyCurrentState] = useState<{
    readonly owner: string;
    readonly notice: CopyCurrentStateNotice;
  } | null>(null);
  const copyCurrentStateNotice =
    copyCurrentState?.owner === principalId ? copyCurrentState.notice : null;
  const [removalCurrentState, setRemovalCurrentState] = useState<{
    readonly owner: string;
    readonly notice: RemovalCurrentStateNotice;
  } | null>(null);
  const removalCurrentStateNotice =
    removalCurrentState?.owner === principalId
      ? removalCurrentState.notice
      : null;
  // A principal change is a hard boundary: the old principal's async responses
  // must not update or clear the new principal's Copy state.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setCopySession(readCopySession(principalId));
    setCopyChecking(null);
    setCopyNotes({});
  }, [principalId, authGeneration]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const [removalSession, setRemovalSession] = useState(() =>
    readRemovalSession(null),
  );
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setRemovalSession(readRemovalSession(principalId));
    setRemovalCurrentState(null);
  }, [principalId, authGeneration]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const copyFeedback = useMemo(() => {
    const feedback: Record<string, AutomationCopyRowFeedback> = {};
    if (copyChecking !== null && !feedback[copyChecking]) {
      feedback[copyChecking] = { state: "checking" };
    }
    for (const pending of copySession.pending) {
      if (feedback[pending.sourceId]) continue;
      feedback[pending.sourceId] = {
        state: "pending",
        note: copyNotes[pending.sourceId] ?? null,
      };
    }
    return feedback;
  }, [copyChecking, copyNotes, copySession]);

  const runOnceFeedback = useMemo(() => {
    const feedback: Record<string, RunOnceFeedback> = {};
    for (const definitionId of runOnceBusy) {
      feedback[definitionId] = { state: "submitting" };
    }
    if (runOnceChecking !== null && !feedback[runOnceChecking]) {
      feedback[runOnceChecking] = { state: "checking" };
    }
    for (const [definitionId, copy] of Object.entries(runOnceRejected)) {
      if (!feedback[definitionId]) {
        feedback[definitionId] = { state: "rejected", ...copy };
      }
    }
    for (const pending of runOnceSession.pending) {
      if (feedback[pending.definitionId]) continue;
      feedback[pending.definitionId] = {
        state: "pending",
        detail: PENDING_RUN_ONCE_DETAIL,
        note: runOnceUnknownNotes[pending.definitionId] ?? null,
      };
    }
    return feedback;
  }, [
    runOnceBusy,
    runOnceChecking,
    runOnceRejected,
    runOnceSession,
    runOnceUnknownNotes,
  ]);

  const refreshDefinitionRead = () => {
    // One bounded read decides the list. An invalidate plus its own refetch
    // would issue the same GET twice and repaint the rows twice under the
    // success feedback.
    void queryClient.invalidateQueries({
      queryKey: [automationListQueryKey],
      refetchType: "none",
    });
    void listQuery.refetch();
    // A refusal or a page refresh must update the authority the next Copy
    // submits, not only the rows. Otherwise a retry would pair the new list
    // with the stale Active fence and be refused again.
    void queryClient.invalidateQueries({
      queryKey: ["operations.automation-lifecycle-authority"],
    });
    void copyAuthorityQuery.refetch();
  };

  const rememberAdmitted = (
    owner: string,
    definitionId: string,
    taskId: string,
    requestId?: string,
  ) => {
    clearRunOnceIntent(owner, definitionId, requestId);
    setRunOnceSession(readRunOnceSession(owner));
    setRunOnceUnknownNotes((current) => {
      if (current[definitionId] === undefined) return current;
      const next = { ...current };
      delete next[definitionId];
      return next;
    });
    setRunOnceRejected((current) => {
      if (current[definitionId] === undefined) return current;
      const next = { ...current };
      delete next[definitionId];
      return next;
    });
    showSuccessToast({
      message: "运行一次已受理；任务尚未完成，进度与结果请在任务中心查看。",
      taskId,
      sourceDefinitionId: definitionId,
    });
    setRunOnceConfirmation(null);
    refreshDefinitionRead();
  };

  /** Drop only this row's displayed result before a new explicit attempt. */
  const clearRunOnceRowFeedback = (definitionId: string) => {
    setSuccessToast((current) => {
      if (current?.sourceDefinitionId !== definitionId) return current;
      automationSuccessToastMemory = null;
      return null;
    });
    setRunOnceRejected((current) => {
      if (current[definitionId] === undefined) return current;
      const next = { ...current };
      delete next[definitionId];
      return next;
    });
    setRunOnceUnknownNotes((current) => {
      if (current[definitionId] === undefined) return current;
      const next = { ...current };
      delete next[definitionId];
      return next;
    });
  };

  const submitRunOnce = async (definition: AutomationDefinitionModel) => {
    const definitionId = definition.document.id;
    if (runOnceInFlight.current.has(definitionId)) return;
    if (
      readRunOnceSession(
        principalIdentity.resolved ? principalIdentity.principalId : null,
      ).pending.some((pending) => pending.definitionId === definitionId)
    ) {
      return;
    }
    // This explicit click is a new submission for this row, so the row must
    // stop showing the previous submission's result. Leaving the old
    // "已提交"/Task link in place would present the earlier admission as the
    // outcome of this attempt while it is submitting, refused or unanswered.
    // Other rows and retained request contexts are untouched.
    clearRunOnceRowFeedback(definitionId);
    if (!principalIdentity.resolved || token === null) {
      setRunOnceRejected((current) => ({
        ...current,
        [definitionId]: {
          reason: principalIdentity.resolved
            ? "当前登录状态不可用，本次提交未发送。"
            : "正在确认当前登录身份，本次提交未发送。",
          nextAction: "请稍后刷新列表，身份确认后再运行一次。",
        },
      }));
      return;
    }
    if (!definition.actions.runOnce.available) {
      setRunOnceRejected((current) => ({
        ...current,
        [definitionId]: {
          reason: "当前任务状态不允许运行一次，本次提交未发送。",
          nextAction: "刷新列表，确认任务仍已发布并可执行后再试。",
        },
      }));
      return;
    }
    const authority = definition.activeConfiguration;
    if (
      authority === null ||
      authority.revisionId.trim() === "" ||
      !Number.isInteger(authority.revisionSequence) ||
      authority.revisionSequence < 1
    ) {
      setRunOnceRejected((current) => ({
        ...current,
        [definitionId]: {
          reason: "当前保存的版本信息不可用，本次提交未发送。",
          nextAction: "刷新列表，确认任务仍已发布后再运行一次。",
        },
      }));
      return;
    }

    runOnceInFlight.current.add(definitionId);
    setRunOnceBusy((current) => new Set(current).add(definitionId));
    const generation = authStore.getGeneration();
    const owner = principalIdentity.principalId;
    const begin = beginRunOnceSubmission(owner, definitionId);
    if (!begin.ok) {
      runOnceInFlight.current.delete(definitionId);
      setRunOnceBusy((current) => {
        const next = new Set(current);
        next.delete(definitionId);
        return next;
      });
      setRunOnceRejected((current) => ({
        ...current,
        [definitionId]: {
          reason:
            begin.reason === "request-id-unavailable"
              ? "浏览器暂时无法生成可靠的提交标识，本次提交未发送。"
              : begin.reason === "storage-unavailable"
                ? "浏览器无法保存这次提交的核对信息，本次提交未发送。"
                : begin.reason === "capacity"
                  ? "待核对的一次运行提交过多，本次提交未发送。"
                  : "这次提交已有待核对的结果，本次未再次发送。",
          nextAction:
            begin.reason === "capacity"
              ? "先核对或等待现有待核对提交完成，再运行这个任务。"
              : "刷新页面后确认当前任务状态，再决定是否重新运行。",
        },
      }));
      return;
    }
    setRunOnceSession(readRunOnceSession(owner));

    try {
      const result = await admitAutomationRunOnce(token, {
        definitionId,
        admissionRequestId: begin.intent.requestId,
        // Exactly the row's own read: the Active revision and its sequence.
        // The operator projection deliberately carries no digest/fingerprint.
        expectedRevisionId: authority.revisionId,
        expectedRevisionVersion: authority.revisionSequence,
      });
      if (authStore.getGeneration() !== generation) return;
      if (!result.ok || result.model === undefined) {
        const unknown =
          result.status === 0 ||
          result.status >= 500 ||
          result.code === "malformed_response";
        if (unknown) {
          // Keep the exact retained request. The operator can read it back by
          // identity after refresh/reconnect; this is not a failed Task.
          setRunOnceSession(readRunOnceSession(owner));
          return;
        }
        clearRunOnceIntent(owner, definitionId, begin.intent.requestId);
        setRunOnceSession(readRunOnceSession(owner));
        setRunOnceRejected((current) => ({
          ...current,
          [definitionId]: rejectedRunOnceCopy(
            result.status,
            result.code ?? null,
          ),
        }));
        refreshDefinitionRead();
        return;
      }
      if (result.model.taskId === null) {
        setRunOnceSession(readRunOnceSession(owner));
        return;
      }
      rememberAdmitted(
        owner,
        definitionId,
        result.model.taskId,
        begin.intent.requestId,
      );
    } catch {
      if (authStore.getGeneration() !== generation) return;
      // A transport exception is an unknown durable outcome, never a proved
      // refusal. Retain the exact request context for read-only reconciliation.
      setRunOnceSession(readRunOnceSession(owner));
    } finally {
      // A response from the previous principal must not clear the new
      // principal's independent in-flight marker for the same definition.
      if (authStore.getGeneration() === generation) {
        runOnceInFlight.current.delete(definitionId);
        setRunOnceBusy((current) => {
          if (!current.has(definitionId)) return current;
          const next = new Set(current);
          next.delete(definitionId);
          return next;
        });
      }
    }
  };

  const checkRunOnce = async (definitionId: string) => {
    const pending = readRunOnceSession(principalId).pending.find(
      (item) => item.definitionId === definitionId,
    );
    if (pending === undefined || runOnceChecking !== null) return;
    if (principalId === null || token === null) {
      setRunOnceUnknownNotes((current) => ({
        ...current,
        [definitionId]: "当前登录身份不可用，暂时无法核对；请稍后刷新再试。",
      }));
      return;
    }
    setRunOnceChecking(definitionId);
    const generation = authStore.getGeneration();
    try {
      const result = await reconcileAutomationRunOnce(token, {
        definitionId: pending.definitionId,
        admissionRequestId: pending.requestId,
      });
      if (authStore.getGeneration() !== generation) return;
      if (result.ok && result.model?.taskId) {
        rememberAdmitted(
          principalId,
          pending.definitionId,
          result.model.taskId,
        );
        return;
      }
      setRunOnceUnknownNotes((current) => ({
        ...current,
        [definitionId]:
          result.code === "run_once_request_not_found"
            ? "刚才没有查到这次提交的结果；这不表示任务没有提交。请稍后再核对，或打开执行记录确认。"
            : "暂时无法确认这次提交的结果；任务可能已提交，请不要重复运行，稍后再核对。",
      }));
    } catch {
      if (authStore.getGeneration() !== generation) return;
      setRunOnceUnknownNotes((current) => ({
        ...current,
        [definitionId]:
          "暂时无法确认这次提交的结果；任务可能已提交，请不要重复运行，稍后再核对。",
      }));
    } finally {
      if (authStore.getGeneration() === generation) {
        setRunOnceChecking((current) =>
          current === definitionId ? null : current,
        );
      }
    }
  };

  const checkCopy = async (sourceId: string) => {
    const pending = readCopySession(principalId).pending.find(
      (item) => item.sourceId === sourceId,
    );
    if (pending === undefined || copyChecking !== null) return;
    if (principalId === null || token === null) {
      setCopyNotes((current) => ({
        ...current,
        [sourceId]: "当前登录身份不可用，暂时无法核对；请稍后刷新再试。",
      }));
      return;
    }
    setCopyChecking(sourceId);
    const generation = authStore.getGeneration();
    try {
      const params = new URLSearchParams();
      params.set("expectedRevisionId", pending.authority.revisionId);
      params.set("expectedVersion", String(pending.authority.version));
      params.set("expectedDigest", pending.authority.digest);
      if (pending.candidateId !== null) {
        params.set("candidateId", pending.candidateId);
      }
      if (pending.requestId !== null) {
        params.set("requestId", pending.requestId);
      }
      const result = await fetchAutomationCopyIntent(
        token,
        pending.sourceId,
        fetch,
        `?${params.toString()}`,
      );
      if (authStore.getGeneration() !== generation) return;
      if (!result.ok) {
        setCopyNotes((current) => ({
          ...current,
          [sourceId]:
            "暂时无法核对这次复制的结果；副本可能已发布，请不要重复复制，稍后再核对。",
        }));
        return;
      }
      const intent = result.model;
      if (intent.committed && intent.committedDefinitionId !== null) {
        clearCopyIntent(principalId, sourceId);
        setCopySession(readCopySession(principalId));
        setCopyNotes((current) => {
          if (current[sourceId] === undefined) return current;
          const next = { ...current };
          delete next[sourceId];
          return next;
        });
        handleCopied({
          sourceId,
          definitionId: intent.committedDefinitionId,
          name: intent.committedName,
          reconciled: true,
          currentDefinitionState: intent.currentDefinitionState,
          currentDefinition: intent.currentDefinition,
        });
        return;
      }
      if (
        intent.committed === false &&
        intent.evidenceComplete &&
        intent.observedCommands === 0
      ) {
        setCopyNotes((current) => ({
          ...current,
          [sourceId]:
            "本次核对还没有看到原提交记录，但请求可能仍在处理；请保留核对入口，稍后再次核对，不要重复提交。",
        }));
        return;
      }
      setCopyNotes((current) => ({
        ...current,
        [sourceId]: intent.evidenceComplete
          ? "持久证据中未证实这次副本已发布；请从当前清单核对，不要为这次意图再次提交复制。"
          : "持久命令证据无法完整读取，因此这次复制的结果仍未知。请从当前清单核对；不要为这次意图再提交复制。",
      }));
    } catch {
      if (authStore.getGeneration() !== generation) return;
      setCopyNotes((current) => ({
        ...current,
        [sourceId]:
          "暂时无法核对这次复制的结果；副本可能已发布，请不要重复复制，稍后再核对。",
      }));
    } finally {
      if (authStore.getGeneration() === generation) {
        setCopyChecking((current) => (current === sourceId ? null : current));
      }
    }
  };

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
  // Slice52 RO-3: each tab's one-line loading banner is revealed only when
  // that tab's own read is genuinely slow. A tab activation remains fast: a
  // quick definition or record read shows its content directly with no banner
  // flash, while a slow one keeps one stable waiting state. The read itself,
  // its cache identity and the failure branch are untouched.
  const showDefinitionsWait = useReadReveal(
    tab === "definitions" && listQuery.data === undefined && !listQuery.isError,
  );
  const showRecordsWait = useReadReveal(
    tab === "records" &&
      recordsQuery.data === undefined &&
      !recordsQuery.isError,
  );

  // Restore the exact list scroll position saved by the create or edit entry.
  // The query must have produced its rows first; the restored position is then
  // the operator's original page, not the top of a loading skeleton.
  useEffect(() => {
    if (!listQuery.isFetched || createDialogOpen || editDialogOpen) return;
    const memory = automationListScrollMemory;
    if (memory === null || memory.key !== listKey) return;
    automationListScrollMemory = null;
    const timer = window.setTimeout(() => {
      if (!Number.isFinite(memory.y) || memory.y <= 0) return;
      try {
        window.scrollTo({ top: memory.y, left: 0 });
      } catch {
        // A test/DOM environment may not implement scrolling; the list itself
        // is still rendered at its server page and filters.
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [createDialogOpen, editDialogOpen, listKey, listQuery.isFetched]);

  // The reconciled row mark is bounded like the toast: it names the row while
  // the operator reads the reconciliation notice, then drops away.
  useEffect(() => {
    if (highlightedDefinitionId === null) return;
    const timer = window.setTimeout(() => {
      setHighlightedDefinitionId(null);
    }, 6_000);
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
      q: search,
      enabled: enabledFilter,
      library: libraryFilter,
      sort,
      cursor: "",
      dir: "",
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

  function selectedTab(next: AutomationTab) {
    if (next === "definitions") {
      submitSearch(definitionState());
    } else if (next === "records") {
      submitSearch(recordState());
    } else {
      submitSearch({ tab: next });
    }
  }

  /** The exact return context the edit card carries back to this list. */
  function listReturnState(): Record<string, string> {
    if (tab === "records") {
      return recordState({ cursor: cursor ?? "", dir: direction });
    }
    return definitionState({ cursor: cursor ?? "", dir: direction });
  }

  function openCreateDialog() {
    automationListScrollMemory = {
      key: listKey,
      y: Number.isFinite(window.scrollY) ? window.scrollY : 0,
      // Keep the exact URL the operator was reading. The create route adds
      // ordinary defaults to its own search, so deriving the return address
      // from that route would rewrite an omitted-default list into a different
      // URL and lose the saved scroll identity.
      search: listSearchForClose(searchParams),
    };
  }

  function closeCreateDialog() {
    markCreateEntryFocus();
    navigateBackToList();
  }

  /** The edit card's close returns to the list and its own row entry. */
  function closeEditDialog() {
    markEditEntryFocus(editDialogOpen ? (editDefinitionId ?? null) : null);
    navigateBackToList();
  }

  function navigateBackToList() {
    const memory = automationListScrollMemory;
    const search =
      memory !== null && memory.key === listKey
        ? memory.search
        : listSearchForClose(searchParams);
    void navigate({
      to: "/operations/automation",
      search: Object.keys(search).length > 0 ? search : undefined,
      replace: true,
      // Returning from the overlay is not a page visit: keep the exact list
      // scroll position the operator left instead of jumping to the top and
      // visibly restoring it afterwards.
      resetScroll: false,
    });
  }

  function openEditDialog(definitionId: string) {
    saveListScrollMemory({
      key: listKey,
      y: Number.isFinite(window.scrollY) ? window.scrollY : 0,
      // Keep the exact URL the operator was reading, so the edit card's close
      // restores the same conditions, page and scroll identity.
      search: listSearchForClose(searchParams),
    });
    void navigate({
      to: "/operations/automation/lifecycle/$definitionId",
      params: { definitionId },
      search: listReturnState(),
      resetScroll: false,
    });
  }

  function requestRunOnce(definition: AutomationDefinitionModel) {
    setRunOnceConfirmation(definition);
  }

  function openCopyDialog(definitionId: string) {
    setSuccessToast((current) => {
      if (current?.sourceDefinitionId !== definitionId) return current;
      automationSuccessToastMemory = null;
      return null;
    });
    setCopySourceId(definitionId);
  }

  async function confirmRunOnce() {
    const definition = runOnceConfirmation;
    if (definition === null) return;
    await submitRunOnce(definition);
    setRunOnceConfirmation(null);
  }

  function handleCopied(outcome: AutomationCopiedOutcome) {
    setCopySession(readCopySession(principalId));
    setCopySourceId(null);
    if (
      !outcome.reconciled ||
      outcome.currentDefinitionState === "current" ||
      outcome.currentDefinitionState === "present"
    ) {
      setCopyCurrentState(null);
      const sequence = showSuccessToast(ordinaryCopiedToast(outcome));
      // The confirmed copy advanced the Active: the next card must compose its
      // fence from that newer state, not from the cached pre-copy projection.
      void queryClient.invalidateQueries({
        queryKey: ["operations.automation-copy-candidate", outcome.sourceId],
        refetchType: "none",
      });
      void queryClient.invalidateQueries({
        queryKey: ["operations.automation-lifecycle-authority"],
      });
      void copyAuthorityQuery.refetch();
      readBackConfirmedRow(outcome.definitionId, sequence);
      return;
      return;
    }
    if (principalId !== null) {
      setCopyCurrentState({
        owner: principalId,
        notice: buildCopyCurrentStateNotice(outcome),
      });
    }
    refreshDefinitionRead();
  }

  function handleRemoved(
    definitionId: string,
    name: string | null,
    meta: RemovalOutcomeMeta,
  ) {
    clearRemovalIntent(principalId, definitionId);
    setRemovalSession(readRemovalSession(principalId));
    setRemovalSource(null);
    if (meta.reconciled && meta.currentDefinitionState !== "absent") {
      // A proved removal whose current saved state is no longer absent is a
      // historical fact plus a current fact. It stays readable on the page
      // instead of disappearing with an auto-dismissed success toast.
      setRemovalCurrentState({
        owner: principalId ?? "",
        notice: buildRemovalCurrentStateNotice(
          name,
          meta.currentDefinitionState,
        ),
      });
    } else {
      setRemovalCurrentState(null);
      showSuccessToast({
        message: `已移除${name ? `「${name}」` : "自动化任务"}；后续定时运行已停止，历史和审计保留。`,
      });
    }
    void queryClient.invalidateQueries({
      queryKey: [automationListQueryKey],
      // The submitted page is decided explicitly below; re-reading it here
      // would be a second read of the same cursor before that decision.
      refetchType: "none",
    });
    // The page this row was read from is not automatically the page to return
    // to: the removal changed the population the submitted cursor was minted
    // from. Re-read the real current inventory through this page's own list
    // query and let its answer decide where the operator continues, instead of
    // guessing from the pre-removal row count and a cursor anchored on the
    // removed object.
    setRemovalWaitingForList(true);
    settleAfterRemoval();
  }

  /**
   * Continue the submitted page with the position the refreshed inventory has.
   *
   * A page cursor names the exact boundary definition it was minted from, so a
   * removal can invalidate the page the operator was reading even when other
   * rows remain. The re-read goes through this page's ordinary list query, so
   * the result is the same bounded read the URL asks for: authorization is the
   * shared read boundary's decision, not a raw response this handler reads.
   *
   * - A page that still reads keeps the exact URL, rows, scroll position and
   *   visible focus. A re-created definition of the same ID and a page with
   *   remaining rows belong here.
   * - The backend's own `stale_page` refusal, or a readable page that now holds
   *   no rows while the population is not empty, means the submitted position
   *   no longer exists. The list then continues at the first readable page
   *   under the same filters and sort.
   * - A rejected (401/403) or otherwise unavailable read is the current truth
   *   of that same list query: the shared boundary presents it and this handler
   *   neither navigates nor presents the old rows as the answer.
   *
   * The answer is only applied while the route still describes this removal's
   * own list: a tab switch, filter change or departure after the command leaves
   * the operator's newer view untouched.
   */
  function settleAfterRemoval() {
    const submittedListKey = listKey;
    const generation = authStore.getGeneration();
    void listQuery.refetch().then((result) => {
      // A different account is a hard boundary: its reads own its own list.
      if (authStore.getGeneration() !== generation) return;
      // The route still names the exact list this removal was submitted from:
      // the definitions tab, the same filters and the same cursor. A tab
      // switch, a filter change or a departure is the operator's newer view,
      // and its read is not this answer's to overwrite.
      if (router.state.location.pathname !== "/operations/automation") return;
      if (listSearchKey(router.state.location.search) !== submittedListKey) {
        return;
      }
      // A rejected or malformed read is the shared read boundary's state; the
      // old rows are not this read's answer and no continuation is guessed.
      if (result.isError) return;
      const data = result.data;
      if (data === undefined) return;
      if (pageLostResult(data, cursor)) {
        // The submitted cursor's boundary left the population: continue at a
        // page the backend serves under the same filters and sort.
        submitSearch(definitionState(), true);
      }
    });
  }

  /**
   * The confirmed create's list feedback and its one read-back.
   *
   * The create card exits while the list route returns to the same filters and
   * page, so the answer of this one read is recorded for that route instead of
   * being lost with the closing card's render tree.
   */
  function handleCreated(
    definition: AutomationDefinitionDocumentModel | null,
    meta?: AutomationCreateOutcomeMeta,
  ) {
    if (
      meta?.reconciled === true &&
      (meta.currentState === "modified" ||
        meta.currentState === "absent" ||
        meta.currentState === "unreadable")
    ) {
      // A proved reconciliation names what the command did and what the saved
      // state is now; it never re-creates or re-toggles anything.
      automationReconciledCreateMemory = {
        publishedEnabled: meta.publishedEnabled,
        currentState: meta.currentState,
        definitionId: definition?.id ?? null,
        definitionName: definition?.name ?? null,
        currentEnabled: definition === null ? null : definition.enabled,
      };
      setReconciledCreate(automationReconciledCreateMemory);
      if (definition !== null) setHighlightedDefinitionId(definition.id);
      void queryClient.invalidateQueries({
        queryKey: [automationListQueryKey],
        refetchType: "none",
      });
      void listQuery.refetch();
      return;
    }
    if (definition === null) return;
    // Ordinary success is the page's top-right toast: no row highlight, no
    // in-row badge and no temporary row height or color change. The list reads
    // the real population once after the confirmed result.
    const sequence = showSuccessToast({
      message: definition.enabled
        ? `已创建并启用「${definition.name}」；后续按保存的计划定时运行。`
        : `已创建「${definition.name}」，当前停用，不会定时运行。`,
    });
    readBackConfirmedRow(definition.id, sequence);
  }

  /** The confirmed Save's list feedback: refresh real rows and mark the row. */
  function handleSaved(definition: AutomationDefinitionDocumentModel) {
    const sequence = showSuccessToast({
      message: definition.enabled
        ? `已保存并启用「${definition.name}」；后续按保存的计划定时运行。`
        : `已保存「${definition.name}」，当前停用，不会定时运行。`,
    });
    readBackConfirmedRow(definition.id, sequence);
  }

  const definitionsPage =
    listQuery.data?.ok === true ? listQuery.data.model : null;
  // Creation is offered only when this exact principal's backend projection
  // advertises it; the page never infers the permission.
  const createAvailable =
    definitionsPage !== null && definitionsPage.actions.create.available;
  const createdListUnavailable =
    listQuery.data !== undefined && !listQuery.data.ok;

  // The four cards read full-population backend aggregates. They are never
  // derived from the current page, and a filtered/paged read cannot change
  // them: `inventoryCounts` and the metric document are computed server-side
  // over the complete authorized population.
  const inventoryCounts = definitionsPage?.inventoryCounts ?? null;
  const definitionFiltered =
    search.trim() !== "" || enabledFilter !== "" || libraryFilter.trim() !== "";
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
      style={
        reservedScrollHeight > 0
          ? { minHeight: `calc(100vh + ${reservedScrollHeight}px)` }
          : undefined
      }
    >
      <div className="mf-automation-create-background">
        <PageHeader
          className="mf-dashboard-head"
          title="自动化"
          headingLevel={2}
          description="配置和管理自动化任务，定时扫描、识别并整理媒体文件。"
          actionsClassName="mf-actions"
          actions={
            createAvailable ? (
              <Link
                id="automation-create-entry"
                className="mf-button mf-button-primary"
                to="/operations/automation/lifecycle"
                search={listReturnState()}
                resetScroll={false}
                onClick={openCreateDialog}
              >
                新建自动化任务
              </Link>
            ) : undefined
          }
        />

        {reconciledCreate !== null && (
          <StatusBanner variant="info" title="已核对本次创建">
            <p>
              {`创建命令已从持久审计证实（${
                reconciledCreate.publishedEnabled
                  ? "创建当时已启用"
                  : "创建当时未启用"
              }）；`}
              {reconciledCreate.currentState === "modified"
                ? `该定义之后被再次修改，当前为${
                    reconciledCreate.currentEnabled ? "启用" : "停用"
                  }状态。`
                : reconciledCreate.currentState === "absent"
                  ? "该定义当前已不在生效配置中（可能已被移除）。"
                  : "当前保存状态暂时无法确认，请刷新列表核对实际状态。"}
              {"系统不会重新创建或自动启停。"}
              {createdListUnavailable
                ? "当前任务列表暂不可用；刷新后可核对实际状态。"
                : reconciledCreate.currentState === "modified" &&
                    reconciledCreate.definitionId !== null
                  ? listQuery.isFetching
                    ? "正在刷新任务列表…"
                    : definitionsPage !== null &&
                        definitionsPage.items.some(
                          (item) =>
                            item.document.id === reconciledCreate.definitionId,
                        )
                      ? "列表行显示当前实际状态，已在本页标出。"
                      : "当前筛选或分页下未展示该任务；可调整筛选查看。"
                  : ""}
            </p>
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={() => {
                automationReconciledCreateMemory = null;
                setReconciledCreate(null);
              }}
            >
              关闭提示
            </button>
          </StatusBanner>
        )}

        {copyCurrentStateNotice !== null && (
          <StatusBanner variant="warning" title={copyCurrentStateNotice.title}>
            <p>{copyCurrentStateNotice.historical}</p>
            <p>{copyCurrentStateNotice.current}</p>
            <p>{copyCurrentStateNotice.next}</p>
            <div className="mf-actions">
              {copyCurrentStateNotice.editDefinitionId !== undefined && (
                <button
                  type="button"
                  className="mf-button mf-button-secondary"
                  onClick={() =>
                    openEditDialog(
                      copyCurrentStateNotice.editDefinitionId ?? "",
                    )
                  }
                >
                  编辑当前副本
                </button>
              )}
              <button
                type="button"
                className="mf-button mf-button-secondary"
                onClick={() => setCopyCurrentState(null)}
              >
                关闭提示
              </button>
            </div>
          </StatusBanner>
        )}

        {removalCurrentStateNotice !== null && (
          <StatusBanner
            variant="warning"
            title={removalCurrentStateNotice.title}
          >
            <p>{removalCurrentStateNotice.historical}</p>
            <p>{removalCurrentStateNotice.current}</p>
            <p>{removalCurrentStateNotice.next}</p>
            <div className="mf-actions">
              <button
                type="button"
                className="mf-button mf-button-secondary"
                onClick={() => setRemovalCurrentState(null)}
              >
                关闭提示
              </button>
            </div>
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

        {tab === "definitions" && (
          <AuthorizedReadBoundary
            query={listQuery}
            unavailableTitle="自动化不可用"
          >
            {({ data, isFetching, refresh }) => {
              if (data === undefined) {
                return showDefinitionsWait ? (
                  <StatusBanner variant="info" title="正在读取自动化任务">
                    <p>正在读取已生效与草稿中的自动化任务。</p>
                  </StatusBanner>
                ) : null;
              }
              if (!data.ok) {
                return (
                  <StatusBanner variant="error" title={data.failure.title}>
                    <p>{data.failure.nextAction}</p>
                    <div className="mf-actions">
                      {data.failure.code === "stale_page" && (
                        // Retrying the same cursor would be refused again, so
                        // the recovery the operator is offered is the one the
                        // backend named: the same filters at a readable page.
                        <button
                          type="button"
                          className="mf-button mf-button-secondary"
                          onClick={() => submitSearch(definitionState(), true)}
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
                <DefinitionsTab
                  page={data.model}
                  scrollMemoryKey={listKey}
                  initialized={data.model.activeConfiguration !== null}
                  latestRuns={latestRuns}
                  search={searchDraft}
                  enabled={enabledFilter}
                  library={libraryDraft}
                  sort={sort}
                  filtered={definitionFiltered}
                  highlightedDefinitionId={highlightedDefinitionId}
                  onSearchChange={setSearchDraft}
                  onSearchSubmit={(value) => {
                    setSearchDraft(value);
                    setLastSubmittedSearch(value);
                    // Leaving the field with the value the list already
                    // reflects is not a filter change: it must not navigate at
                    // all, so the row the operator moves to stays where it is.
                    if (value !== search) {
                      submitSearch(definitionState({ q: value }));
                      return;
                    }
                    // The route still names the same list, but a default URL
                    // may have omitted it: write the exact identity once.
                    const next = definitionState({
                      q: value,
                      cursor: cursor ?? "",
                      dir: cursor === null ? "" : direction,
                    });
                    if (sameListSearch(next, searchParams)) return;
                    submitSearch(next);
                  }}
                  onLibraryChange={setLibraryDraft}
                  onLibrarySubmit={(value) => {
                    setLibraryDraft(value);
                    setLastSubmittedLibrary(value);
                    if (value !== libraryFilter) {
                      submitSearch(definitionState({ library: value }));
                      return;
                    }
                    const next = definitionState({
                      library: value,
                      cursor: cursor ?? "",
                      dir: cursor === null ? "" : direction,
                    });
                    if (sameListSearch(next, searchParams)) return;
                    submitSearch(next);
                  }}
                  onEnabled={(value) =>
                    submitSearch(definitionState({ enabled: value }))
                  }
                  onSort={(value) =>
                    submitSearch(definitionState({ sort: value }))
                  }
                  onEdit={openEditDialog}
                  copyAllowed={copyActionAvailable}
                  copyUnavailableReason={
                    copyAuthorityFailed || copyAuthorityQuery.isError
                      ? "复制暂不可用：无法读取当前配置授权；请刷新后重试。"
                      : copyAuthority !== null && !copyAuthority.actions.copy
                        ? "复制暂不可用：当前身份没有配置管理或配置激活权限。"
                        : null
                  }
                  onCopy={(definition) =>
                    openCopyDialog(definition.document.id)
                  }
                  onCheckCopy={(definitionId) => void checkCopy(definitionId)}
                  copyFeedback={copyFeedback}
                  copyPending={copySession.pending}
                  removalPending={removalSession.pending}
                  onCheckRemoval={(sourceId, sourceName) =>
                    setRemovalSource({
                      id: sourceId,
                      name: sourceName ?? "自动化任务",
                    })
                  }
                  onRemove={(definition, entry) => {
                    const row = entry.closest("tr");
                    removedRowIndexRef.current =
                      row === null
                        ? 0
                        : Array.from(row.parentElement?.children ?? []).indexOf(
                            row,
                          );
                    setRemovalSource({
                      id: definition.document.id,
                      name: definition.document.name,
                    });
                  }}
                  onRunOnce={requestRunOnce}
                  onCheckRunOnce={(definitionId) =>
                    void checkRunOnce(definitionId)
                  }
                  runOnceFeedback={runOnceFeedback}
                  runOncePending={runOnceSession.pending}
                  onNext={(next) =>
                    submitSearch(
                      definitionState({ cursor: next, dir: "next" }),
                      false,
                    )
                  }
                  onPrevious={(previous) =>
                    submitSearch(
                      definitionState({ cursor: previous, dir: "previous" }),
                      false,
                    )
                  }
                  onReset={() => submitSearch({ tab: "definitions" })}
                />
              );
            }}
          </AuthorizedReadBoundary>
        )}

        {tab === "records" && (
          <AuthorizedReadBoundary
            query={recordsQuery}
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
                  <StatusBanner variant="error" title={data.failure.title}>
                    <p>{data.failure.nextAction}</p>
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

      {createDialogOpen && (
        <AutomationCreateDialog
          onClose={closeCreateDialog}
          onCreated={handleCreated}
        />
      )}

      {editDialogOpen && editDefinitionId !== undefined && (
        <AutomationEditDialog
          definitionId={editDefinitionId}
          onClose={closeEditDialog}
          onSaved={handleSaved}
        />
      )}

      {copySourceId !== null && (
        <AutomationCopyDialog
          sourceId={copySourceId}
          onClose={() => {
            setCopySession(readCopySession(principalId));
            setCopySourceId(null);
          }}
          onCopied={handleCopied}
        />
      )}

      {removalSource !== null && (
        <AutomationRemovalDialog
          sourceId={removalSource.id}
          sourceName={removalSource.name}
          onClose={() => {
            setRemovalSession(readRemovalSession(principalId));
            setRemovalSource(null);
          }}
          onRemoved={handleRemoved}
        />
      )}

      {runOnceConfirmation !== null && (
        <AutomationRunOnceConfirmDialog
          definition={runOnceConfirmation}
          resourceLibraryName={
            copyAuthority?.resourceLibraries.find(
              (library) =>
                library.id === runOnceConfirmation.document.resourceLibraryId,
            )?.name ?? null
          }
          submitting={runOnceBusy.has(runOnceConfirmation.document.id)}
          onCancel={() => setRunOnceConfirmation(null)}
          onConfirm={() => void confirmRunOnce()}
        />
      )}

      {successToast !== null && (
        <AutomationSuccessToast
          key={successToast.sequence}
          toast={successToast}
          onClose={() => {
            automationSuccessToastMemory = null;
            setSuccessToast(null);
          }}
          onOpenTask={(taskId) =>
            void navigate({ to: "/operations", search: { run: taskId } })
          }
          onEditCopy={openEditDialog}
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
  search,
  enabled,
  library,
  sort,
  filtered,
  highlightedDefinitionId,
  onSearchChange,
  onSearchSubmit,
  onEnabled,
  onLibraryChange,
  onLibrarySubmit,
  onSort,
  onEdit,
  copyAllowed,
  copyUnavailableReason,
  onCopy,
  onCheckCopy,
  copyFeedback,
  copyPending,
  removalPending,
  onCheckRemoval,
  onRemove,
  onRunOnce,
  onCheckRunOnce,
  runOnceFeedback,
  runOncePending,
  onNext,
  onPrevious,
  onReset,
}: {
  readonly scrollMemoryKey: string;
  readonly page: {
    readonly items: readonly AutomationDefinitionModel[];
    readonly total: number;
    readonly truncated: boolean;
    readonly itemsTruncatedByCap: boolean;
    readonly nextCursor: string | null;
    readonly previousCursor: string | null;
  } | null;
  readonly initialized: boolean;
  readonly latestRuns: Readonly<Record<string, AutomationLatestRunModel>>;
  readonly search: string;
  readonly enabled: string;
  readonly library: string;
  readonly sort: string;
  readonly filtered: boolean;
  readonly highlightedDefinitionId: string | null;
  readonly copyAllowed: boolean;
  readonly copyUnavailableReason: string | null;
  readonly onSearchChange: (value: string) => void;
  readonly onSearchSubmit: (value: string) => void;
  readonly onEnabled: (value: string) => void;
  readonly onLibraryChange: (value: string) => void;
  readonly onLibrarySubmit: (value: string) => void;
  readonly onSort: (value: string) => void;
  readonly onEdit: (definitionId: string) => void;
  readonly onCopy: (definition: AutomationDefinitionModel) => void;
  readonly onCheckCopy: (definitionId: string) => void;
  readonly copyFeedback: Readonly<Record<string, AutomationCopyRowFeedback>>;
  readonly copyPending: readonly PendingCopyIntent[];
  readonly removalPending: readonly PendingRemovalIntent[];
  readonly onCheckRemoval: (
    sourceId: string,
    sourceName: string | null,
  ) => void;
  readonly onRemove: (
    definition: AutomationDefinitionModel,
    entry: HTMLElement,
  ) => void;
  readonly onRunOnce: (definition: AutomationDefinitionModel) => void;
  readonly onCheckRunOnce: (definitionId: string) => void;
  readonly runOnceFeedback: Readonly<Record<string, RunOnceFeedback>>;
  readonly runOncePending: readonly PendingRunOnceIntent[];
  readonly onNext: (cursor: string) => void;
  readonly onPrevious: (cursor: string) => void;
  readonly onReset: () => void;
}) {
  if (page === null) {
    return null;
  }
  const visibleDefinitionIds = new Set(
    page.items.map((item) => item.document.id),
  );
  const hiddenPending = runOncePending.filter(
    (pending) => !visibleDefinitionIds.has(pending.definitionId),
  );
  const hasHiddenRunOnce = hiddenPending.length > 0;
  const hiddenCopyPending = copyPending.filter(
    (pending) => !visibleDefinitionIds.has(pending.sourceId),
  );
  return (
    <section className="mf-count-section" aria-label="自动化任务列表">
      <div className="mf-actions mf-automation-filters">
        <div className="mf-automation-filter-field">
          <label htmlFor="automation-search">搜索</label>
          <input
            id="automation-search"
            type="search"
            value={search}
            placeholder="名称、来源库或范围"
            onChange={(event) => onSearchChange(event.target.value)}
            onBlur={(event) => onSearchSubmit(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onSearchSubmit(event.currentTarget.value);
              }
            }}
          />
        </div>
        <div className="mf-automation-filter-field">
          <label htmlFor="automation-enabled">启用状态</label>
          <select
            id="automation-enabled"
            value={enabled}
            onChange={(event) => onEnabled(event.target.value)}
          >
            <option value="">全部</option>
            <option value="true">已启用</option>
            <option value="false">未启用</option>
          </select>
        </div>
        <div className="mf-automation-filter-field">
          <label htmlFor="automation-library">来源库</label>
          <input
            id="automation-library"
            type="text"
            value={library}
            onChange={(event) => onLibraryChange(event.target.value)}
            onBlur={(event) => onLibrarySubmit(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onLibrarySubmit(event.currentTarget.value);
              }
            }}
          />
        </div>
        <div className="mf-automation-filter-field">
          <label htmlFor="automation-sort">排序</label>
          <select
            id="automation-sort"
            value={sort}
            onChange={(event) => onSort(event.target.value)}
          >
            {SORT_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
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

      {copyUnavailableReason !== null && (
        <p className="mf-dashboard-meta">{copyUnavailableReason}</p>
      )}

      {hiddenCopyPending.length > 0 && (
        <StatusBanner variant="info" title="有复制结果待核对">
          {hiddenCopyPending.length > 0 && (
            <p>
              下面的来源任务不在当前筛选或分页中，但那次复制命令仍可安全核对。
              核对只读取原命令的持久证据，不会再次复制。
            </p>
          )}
          {hiddenCopyPending.map((pending) => {
            const feedback = copyFeedback[pending.sourceId];
            return (
              <div
                key={pending.sourceId}
                className="mf-automation-hidden-pending"
              >
                <strong>一个自动化任务</strong>
                {feedback?.state === "checking" ? (
                  <span className="mf-dashboard-meta">正在确认…</span>
                ) : (
                  <button
                    type="button"
                    className="mf-button mf-button-secondary"
                    onClick={() => onCheckCopy(pending.sourceId)}
                  >
                    核对复制结果
                  </button>
                )}
                {feedback?.state === "pending" && feedback.note !== null && (
                  <p className="mf-dashboard-meta">{feedback.note}</p>
                )}
              </div>
            );
          })}
        </StatusBanner>
      )}

      {removalPending.length > 0 && (
        <StatusBanner variant="info" title="有移除结果待核对">
          <p>
            下面的移除命令可能已经生效。核对只读取原提交的持久证据，不会再次删除。
          </p>
          {removalPending.map((pending) => (
            <div
              key={pending.sourceId}
              className="mf-automation-hidden-pending"
            >
              <strong>{pending.sourceName ?? "一个自动化任务"}</strong>
              <button
                type="button"
                className="mf-button mf-button-secondary"
                onClick={() =>
                  onCheckRemoval(pending.sourceId, pending.sourceName)
                }
              >
                核对移除结果
              </button>
            </div>
          ))}
        </StatusBanner>
      )}

      {hasHiddenRunOnce && (
        <StatusBanner variant="info" title="有提交结果待核对">
          {hiddenPending.length > 0 && (
            <p>
              下面的任务不在当前筛选或分页中，但那次提交的结果仍可安全核对。
              核对只读取原提交结果，不会再次运行。
            </p>
          )}
          {hiddenPending.map((pending) => {
            const feedback = runOnceFeedback[pending.definitionId];
            return (
              <div
                key={pending.definitionId}
                className="mf-automation-hidden-pending"
              >
                <strong>一个自动化任务</strong>
                {feedback?.state === "checking" ? (
                  <span className="mf-dashboard-meta">正在确认…</span>
                ) : (
                  <button
                    type="button"
                    className="mf-button mf-button-secondary"
                    onClick={() => onCheckRunOnce(pending.definitionId)}
                  >
                    查看提交结果
                  </button>
                )}
                {feedback?.state === "pending" && feedback.note !== null && (
                  <p className="mf-dashboard-meta">{feedback.note}</p>
                )}
              </div>
            );
          })}
        </StatusBanner>
      )}
      {page.items.length === 0 ? (
        <StatusBanner
          variant="info"
          title={filtered ? "没有匹配的自动化任务" : "还没有自动化任务"}
        >
          <p>
            {filtered
              ? "当前筛选条件下没有自动化任务。清除筛选可查看全部已授权任务。"
              : "创建后任务默认停用；可在列表中启用或运行一次，创建本身不会扫描或整理媒体文件。"}
          </p>
          {!filtered && !initialized && (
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
            <table className="mf-automation-table" aria-label="自动化任务">
              <thead>
                <tr>
                  <th scope="col">名称</th>
                  <th scope="col">状态</th>
                  <th scope="col">运行模式</th>
                  <th scope="col">资源库</th>
                  <th scope="col">调度</th>
                  <th scope="col">单次上限</th>
                  <th scope="col">下次运行</th>
                  <th scope="col">最近结果</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((definition) => {
                  const feedback = copyFeedback[definition.document.id] ?? null;
                  return (
                    <AutomationDefinitionRow
                      key={definition.document.id}
                      definition={definition}
                      latestRun={latestRuns[definition.document.id] ?? null}
                      onEdit={() => onEdit(definition.document.id)}
                      onCopy={copyAllowed ? () => onCopy(definition) : null}
                      onCheckCopy={() => onCheckCopy(definition.document.id)}
                      copyFeedback={feedback}
                      onRemove={(entry) => onRemove(definition, entry)}
                      onRunOnce={
                        definition.actions.runOnce.available
                          ? () => onRunOnce(definition)
                          : null
                      }
                      onCheckRunOnce={() =>
                        onCheckRunOnce(definition.document.id)
                      }
                      runOnceFeedback={
                        runOnceFeedback[definition.document.id] ?? null
                      }
                      highlighted={
                        highlightedDefinitionId === definition.document.id
                      }
                      highlightedLabel="本次已核对"
                    />
                  );
                })}
              </tbody>
            </table>
          </ScrollRegion>
          <p className="mf-dashboard-meta" role="status">
            共 {page.total} 个自动化任务
            {page.truncated ? "（还有更多，请翻页）" : ""}
            {page.itemsTruncatedByCap
              ? "；超出安全上限的任务未显示，请缩小筛选范围"
              : ""}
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

function RecordsTab({
  page,
  scrollMemoryKey,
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
                  <AutomationRecordRow key={record.recordId} record={record} />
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
