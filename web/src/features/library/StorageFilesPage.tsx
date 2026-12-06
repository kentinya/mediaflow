import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useAuthAccount, useAuthToken } from "../../shared/api/auth-context";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { settingsReturnSearch } from "../../shared/navigation/settings-return";
import { Icon } from "../../shared/ui/Icons";
import { PageHeader } from "../../shared/ui/PageHeader";
import { useReadReveal } from "../../shared/ui/read-reveal";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  ModalCardShell,
  useModalCardExit,
  useModalLayer,
} from "../../shared/ui/modal-card";
import {
  FormDiscardConfirmation,
  useFormExitHandoff,
} from "../../shared/ui/form-exit";
import { sameFormValue } from "../../shared/ui/form-values";
import {
  FilesBreadcrumbs,
  IdentityLabel,
  identityAccessibleName,
} from "../../shared/ui/files-path";
import {
  operationsLandingSearch,
  readOperationsReturnContext,
} from "../../shared/navigation/operations-return";
import {
  ManualOrganizeDialog,
  type ManualOrganizeDialogSession,
} from "../operations/ManualOrganizeDialog";
import { TaskItemRecoverySessionProvider } from "../operations/task-item-recovery-session";
import {
  EMPTY_RUN_CONTROL_SESSION,
  RunDetailPanel,
  type RunControlSession,
} from "../operations/OperationsLanding";
import {
  readRunDetailState,
  RUN_DETAIL_SEARCH_KEYS,
  runDetailStateSearch,
  type RunDetailState,
} from "../operations/run-detail-state";
import { runOverviewQueryOptions } from "../operations/run-query";
import type {
  StorageFilesEntry,
  StorageFilesModel,
} from "../../entities/library/storage-files";
import type {
  SystemResourceLibrary,
  SystemStorage,
} from "../../entities/library/system-status";
import {
  isTextFileName,
  type DirectFileCommandResult,
  type RemovalPreviewModel,
} from "../../entities/library/direct-files";
import { systemStatusQueryOptions } from "./system-status-query";
import { storageFilesQueryOptions } from "./storage-files-query";
import { LibraryCardStrip } from "./LibraryCardStrip";
import { LibraryLoadingPanel } from "./library-loading";
import { FilesRefreshState } from "./FilesRefreshState";
import {
  LibrarySaveRecoveryPanel,
  classifyLibrarySaveFailure,
  type LibrarySaveOutcome,
  type LibrarySaveRecoveryView,
} from "./library-save-recovery";
import { DeleteResourceLibraryDialog } from "./DeleteResourceLibraryDialog";
import {
  DeleteImpactDialog,
  NamePromptDialog,
  TextEditorDialog,
  type TextEditorState,
} from "./FileCommandDialogs";
import { TransferDialog } from "./TransferDialog";
import { LibraryFileOperationsDialog } from "./LibraryFileOperationsDialog";
import { RowActionMenu } from "./RowActionMenu";
import {
  FilesColumnResizeHandle,
  FilesDisplaySettings,
  FilesGridSelectAll,
  FilesSortButton,
  FilesTableColumnGroup,
  nextFilesSort,
  sortFilesRows,
  useFilesColumnWidths,
  type FilesColumnWidths,
  type FilesSortState,
} from "./files-browse-presentation";
import {
  fetchDeleteImpact,
  fetchDeleteStatus,
  fetchRenameEvidence,
  fetchResourceLibraryRemovalPreview,
  fetchTextFile,
  removeResourceLibrary,
  saveResourceLibrary,
  fetchResourceLibraryEdit,
  editResourceLibrary,
  submitDirectFileCommand,
  submitFilesDiscovery,
  submitTransfer,
  type AutomationMutationFailureDetails,
  type DirectFileCommandOptions,
  type ResourceLibraryScanRule,
  type ResourceLibraryStabilityPolicy,
  type SaveResourceLibraryOptions,
} from "../../shared/api/api-client";
import {
  clearDeleteAdmission,
  newDeleteRequestId,
  readDeleteAdmission,
  saveDeleteAdmission,
  type SavedDeleteAdmission,
} from "./delete-admission-session";
import { newRequestId } from "../../shared/api/request-id";
import type {
  TransferConflictMode,
  TransferImpactModel,
  TransferProjectionModel,
} from "../../entities/library/direct-files";

type FilesView = "list" | "grid";

type DeleteAdmissionPhase =
  "submitting" | "checking" | "not_found" | "unavailable" | "admitted";

interface PendingDeleteAdmission extends SavedDeleteAdmission {
  readonly libraryId: string;
  readonly phase: DeleteAdmissionPhase;
}

interface EntryMenuState {
  readonly path: string;
  readonly point?: { readonly x: number; readonly y: number };
}

type FilesDialog =
  | { readonly kind: "create_folder" }
  | { readonly kind: "create_text" }
  | {
      readonly kind: "rename";
      readonly path: string;
      readonly name: string;
      readonly expected: { readonly size: number; readonly modifiedAt: string };
    }
  | { readonly kind: "delete"; readonly paths: readonly string[] }
  | {
      readonly kind: "transfer";
      readonly operation: "copy" | "move";
      readonly paths: readonly string[];
    }
  | { readonly kind: "editor"; readonly path: string }
  | { readonly kind: "remove_library"; readonly id: string }
  | {
      readonly kind: "operations";
      /**
       * The exact durable origin being inspected.
       *
       * It is normally the browsed library, but the status dialog may select a
       * historical origin that today's Active no longer enables — that origin's
       * work must stay inspectable without re-enabling it or silently inspecting
       * another enabled library.
       */
      readonly originId?: string;
    }
  | null;

interface EntryVersionEvidenceVm {
  readonly size: number;
  readonly modifiedAt: string;
}

interface FilesRowVm {
  readonly name: string;
  readonly path: string;
  readonly size: number;
  readonly modifiedAt: string;
  readonly isDirectory: boolean;
  readonly traversable: boolean;
  readonly selectable: boolean;
  readonly organizeEligible: boolean;
  readonly organizeKind: "file" | "directory" | null;
  readonly typeLabel: string;
  readonly sizeLabel: string;
  readonly modifiedLabel: string;
  readonly organizeAction: "整理" | "查看" | "打开";
  readonly checked: boolean;
}

interface InitialBrowseState {
  readonly path: string;
  readonly invalidPath: boolean;
  readonly requestedLibraryId: string;
  /**
   * An exact ordinary operation Task a Tasks/run deep link proved belongs to
   * this library.  It only pre-selects the local status entry; the read still
   * resolves the durable document under this library's own authority.
   */
  readonly requestedOperationTaskId: string | null;
}

/** One Task identifier usable as a local selection hint, or nothing. */
function readOperationTaskHint(value: string | null): string | null {
  if (value === null || value.length === 0 || value.length > 128) return null;
  return /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value) ? value : null;
}

function isSafeRelativePath(value: string): boolean {
  if (value === "") return true;
  if (
    value.length > 4096 ||
    value.startsWith("/") ||
    value.includes("\\") ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    return false;
  }
  return value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");
}

export interface ResourceLibrarySaveFailureView {
  readonly message: string;
  readonly refreshAuthoritativeState: boolean;
  /** Proven refusal, unconfirmed outcome, or a lost competing-Active race. */
  readonly outcome: LibrarySaveOutcome;
}

export function resourceLibrarySaveFailure(
  code: string,
  details?: AutomationMutationFailureDetails,
  status?: number,
): ResourceLibrarySaveFailureView {
  const outcome = classifyLibrarySaveFailure(code, status, details);
  if (outcome === "unknown") {
    return {
      message:
        "响应没有送达或无法解读，候选资源库可能已经发布。系统不会自动重发；请核对当前 Active 中的实际配置后再决定下一步。",
      refreshAuthoritativeState: true,
      outcome,
    };
  }
  return { ...resourceLibraryRefusal(code, details), outcome };
}

function resourceLibraryRefusal(
  code: string,
  details?: AutomationMutationFailureDetails,
): { message: string; refreshAuthoritativeState: boolean } {
  const durableState = details?.durableState;
  if (
    code === "configuration_unavailable" ||
    code === "runtime_not_configured"
  ) {
    if (
      durableState === "no_active_configuration" ||
      details?.reason === "active_missing"
    ) {
      return {
        message:
          "保存失败：当前没有可用的 Active 配置，候选资源库未保存；请先激活有效配置后重试。",
        refreshAuthoritativeState: true,
      };
    }
    return {
      message:
        "保存失败：当前 Active 配置不可用，候选资源库未保存；请先修复或替换有效配置后重试。",
      refreshAuthoritativeState: true,
    };
  }
  switch (code) {
    case "configuration_credential_missing":
      return {
        message: `未保存，原配置和输入已保留。${details?.nextAction ?? "请补齐部署凭据并重新加载服务环境后再次保存。"}`,
        refreshAuthoritativeState: false,
      };
    case "invalid_request":
      return {
        message:
          "保存失败：候选资源库未保存，请修正名称、ID、Storage 或根路径后重试。",
        refreshAuthoritativeState: false,
      };
    case "resource_library_duplicate":
      return {
        message:
          "保存失败：候选资源库未保存，资源库 ID 已存在；旧 Active 仍在使用，请更换 ID 后重试。",
        refreshAuthoritativeState: false,
      };
    case "forbidden":
      return {
        message:
          "保存失败：候选资源库未保存，当前账号没有保存并激活资源库所需权限，请切换有权限的账号。",
        refreshAuthoritativeState: false,
      };
    case "configuration_conflict":
    case "configuration_version_conflict":
      return {
        message:
          durableState === "active_winner_preserved"
            ? "保存失败：Active 已被其他变更替换，本次候选未保存；当前获胜的 Active 仍为权威。系统不会自动覆盖它；请核对当前配置后再决定是否保存。"
            : "保存失败：Active 配置已变化，本次候选未保存；请核对当前配置后再决定是否保存。",
        refreshAuthoritativeState: true,
      };
    case "resource_library_storage_unavailable":
    case "resource_library_storage_check_failed":
    case "resource_library_strategy_test_failed":
    case "resource_library_destination_check_failed":
    case "resource_library_evidence_failed":
      return {
        message:
          "保存失败：候选配置未发布，Storage 或只读检查未通过；旧 Active 仍在使用，请修正后重试。",
        refreshAuthoritativeState: false,
      };
    case "resource_library_runtime_failed":
      return {
        message:
          "保存失败：候选配置无法绑定运行时，未发布；旧 Active 仍在使用，请修正后重试。",
        refreshAuthoritativeState: false,
      };
    default:
      return {
        message:
          "保存失败：候选资源库未保存，当前 Active 未被本次操作替换；请修正问题后重试或刷新状态。",
        refreshAuthoritativeState: code === "transport_unavailable",
      };
  }
}

/** The exact card entry a pending Save belongs to. */
function resourceLibrarySaveKey(editing: boolean, libraryId: string): string {
  return editing ? `edit:${libraryId}` : "add";
}

/** One Save whose publication still needs the operator's explicit read. */
interface PendingResourceLibrarySave {
  readonly mode: "unknown" | "conflict";
  readonly message: string;
  readonly candidate: SaveResourceLibraryOptions;
  readonly editing: boolean;
  /** The binding the Edit form started from; `null` for an Add. */
  readonly baseline: {
    readonly storageId: string;
    readonly storagePath: string;
  } | null;
  /** The exact Storage options the submitted form was filled from. */
  readonly storages: readonly SystemStorage[];
}

/** Canonical rule text, so stored and submitted shapes compare by meaning. */
function resourceLibraryRulesKey(
  rules?: readonly (string | ResourceLibraryScanRule)[],
): string {
  if (rules === undefined) return "";
  return rules
    .map((rule) =>
      typeof rule === "string"
        ? `glob:${rule}`
        : `${rule.kind ?? "glob"}:${rule.pattern}`,
    )
    .join("\n");
}

/**
 * Whether the exact current Active already is the submitted candidate.
 *
 * Only fields the candidate actually published are compared: an untouched
 * hidden policy never turns a matching name-only edit into a mismatch, and a
 * differing visible field is never reported as the submitted value.
 */
export function resourceLibraryCandidateMatches(
  candidate: SaveResourceLibraryOptions,
  current: SaveResourceLibraryOptions,
): boolean {
  if (
    candidate.name !== current.name ||
    candidate.enabled !== current.enabled ||
    candidate.storageId !== current.storageId ||
    candidate.storagePath !== current.storagePath
  ) {
    return false;
  }
  if (
    candidate.includeRules !== undefined &&
    resourceLibraryRulesKey(candidate.includeRules) !==
      resourceLibraryRulesKey(current.includeRules)
  ) {
    return false;
  }
  if (
    candidate.excludeRules !== undefined &&
    resourceLibraryRulesKey(candidate.excludeRules) !==
      resourceLibraryRulesKey(current.excludeRules)
  ) {
    return false;
  }
  if (candidate.stability !== undefined) {
    const stability = current.stability ?? {};
    if (
      (candidate.stability.minimumAgeSeconds ?? 0) !==
        (stability.minimumAgeSeconds ?? 0) ||
      (candidate.stability.modifiedThresholdSeconds ?? 0) !==
        (stability.modifiedThresholdSeconds ?? 0) ||
      (candidate.stability.stableSizeDurationSeconds ?? 0) !==
        (stability.stableSizeDurationSeconds ?? 0)
    ) {
      return false;
    }
  }
  return true;
}

/** The secret-free current values a verification read can actually prove. */
function describeResourceLibrary(
  library: SaveResourceLibraryOptions,
  storages: readonly SystemStorage[],
): string {
  const storage = storages.find((item) => item.id === library.storageId);
  const storageLabel =
    storage === undefined || storage.name === library.storageId
      ? library.storageId
      : `${storage.name}（${library.storageId}）`;
  const root =
    library.storagePath === "" ? "/（Storage 根目录）" : library.storagePath;
  return `名称“${library.name}”，Storage ${storageLabel}，根路径“${root}”，状态${library.enabled ? "启用" : "停用"}`;
}

export function removalFailureMessage(
  code: string,
  details?: AutomationMutationFailureDetails,
): string {
  if (details?.durableState === "active_winner_preserved") {
    return "Active 已被其他变更替换，本次删除未执行；当前获胜的 Active 仍为权威。状态已刷新，请检查后重试。";
  }
  switch (code) {
    case "configuration_object_referenced":
      return "该资源库仍被整理规则或自动化任务引用，不能删除；请先处理这些引用后再删除。";
    case "resource_library_removal_stale":
      return "删除确认已过期：Active 配置在预览后发生了变化，本次删除未执行；请重新获取预览并再次确认。";
    case "resource_library_disabled":
      return "所选资源库已停用，不能删除；请刷新后选择已启用的资源库。";
    case "resource_library_not_found":
      return "所选资源库不在当前 Active 配置中，可能已被删除或停用；请刷新后重试。";
    case "forbidden":
      return "当前账号没有删除资源库所需权限，请切换有权限的账号。";
    case "configuration_conflict":
    case "configuration_version_conflict":
      return "Active 配置已被其他变更替换，本次删除未执行；请刷新后重试。";
    case "resource_library_validation_failed":
    case "resource_library_storage_check_failed":
    case "resource_library_strategy_test_failed":
    case "resource_library_destination_check_failed":
    case "resource_library_evidence_failed":
      return "删除未发布：移除该资源库后的配置未通过完整校验；原 Active 仍在使用，Storage 未被修改。";
    case "resource_library_runtime_failed":
    case "resource_library_persistence_failed":
    case "configuration_unavailable":
      return "删除未发布：配置服务暂不可用；原 Active 仍在使用，请稍后重试。";
    default:
      return "删除未执行，配置与 Storage 均未被修改；请刷新状态后重试。";
  }
}

function readInitialBrowseState(): InitialBrowseState {
  if (typeof window === "undefined") {
    return {
      path: "",
      invalidPath: false,
      requestedLibraryId: "",
      requestedOperationTaskId: null,
    };
  }
  const search = new URLSearchParams(window.location.search);
  const value = search.get("path") ?? "";
  const requestedLibraryId = search.get("resourceLibraryId") ?? "";
  return {
    path: isSafeRelativePath(value) ? value : "",
    invalidPath: value !== "" && !isSafeRelativePath(value),
    requestedLibraryId,
    requestedOperationTaskId: readOperationTaskHint(
      search.get("operationTaskId"),
    ),
  };
}

/**
 * Files-owned route state changes only the bounded view keys of the current
 * Files address.  The router owns this browser-history entry, so the write
 * must carry its existing history state (`__TSR_index`/key) instead of
 * replacing it: the router uses that index to classify a later Back/Forward.
 * Dropping it made a Back from an open preparation look like an unknown
 * traversal, so a cancelled Back restored a different address and a reload
 * lost the admitted `organizeDiscovery` card.  A write that changes nothing is
 * skipped so repeated renders do not rewrite the same entry.
 */
function replaceFilesRouteSearch(
  update: (search: URLSearchParams) => void,
): void {
  if (typeof window === "undefined") return;
  const search = new URLSearchParams(window.location.search);
  update(search);
  const query = search.toString();
  const next = window.location.pathname + (query === "" ? "" : `?${query}`);
  if (next === `${window.location.pathname}${window.location.search}`) return;
  window.history.replaceState(window.history.state, "", next);
}

/**
 * Files-owned route state: keep the selected ResourceLibrary in the URL so an
 * in-app revisit, deep link or reload followed by normal authentication
 * recovery selects it again when it remains enabled.
 */
function updateLibraryRouteState(libraryId: string): void {
  replaceFilesRouteSearch((search) => {
    if (libraryId === "") search.delete("resourceLibraryId");
    else search.set("resourceLibraryId", libraryId);
  });
}

function updateDirectoryRouteState(relativePath: string): void {
  replaceFilesRouteSearch((search) => {
    if (relativePath === "") search.delete("path");
    else search.set("path", relativePath);
  });
}

/**
 * Slice53 RO-1: the admitted preparation identity the Files URL carries so a
 * reload or an authentication reconnect reopens the same durable card instead
 * of re-submitting an admission.  Only a bounded identifier matches; anything
 * else simply never restores a session.
 */
function readOrganizeSessionSearch(): ManualOrganizeDialogSession | null {
  if (typeof window === "undefined") return null;
  const value =
    new URLSearchParams(window.location.search).get("organizeDiscovery") ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) return null;
  return { phase: "admitted", discoveryId: value };
}

function updateOrganizeRouteState(discoveryId: string | null): void {
  replaceFilesRouteSearch((search) => {
    if (discoveryId === null) search.delete("organizeDiscovery");
    else search.set("organizeDiscovery", discoveryId);
  });
}

function readFilesRun() {
  if (typeof window === "undefined") return null;
  const search = new URLSearchParams(window.location.search);
  // A deep link only opens one Files card. Existing preparation and local
  // file-operation links own their explicit selection.
  if (
    readOrganizeSessionSearch() !== null ||
    readOperationTaskHint(search.get("operationTaskId")) !== null
  ) {
    return null;
  }
  const id = readOperationTaskHint(search.get("run"));
  return id === null
    ? null
    : {
        id,
        detail: readRunDetailState(Object.fromEntries(search)),
        handoff: false,
      };
}

function updateFilesRunRoute(id: string | null, detail?: RunDetailState) {
  replaceFilesRouteSearch((search) => {
    search.delete("organizeDiscovery");
    search.delete("operationTaskId");
    for (const key of RUN_DETAIL_SEARCH_KEYS) search.delete(key);
    if (id === null) search.delete("run");
    else search.set("run", id);
    if (id !== null && detail !== undefined) {
      for (const [key, value] of Object.entries(runDetailStateSearch(detail))) {
        search.set(key, value);
      }
    }
  });
}

function discoveryAdmissionFailureMessage(
  code: string,
  reason?: string | null,
): string {
  switch (code) {
    case "source_missing":
      return "所选文件夹或文件已不存在，请刷新后重试。";
    case "source_symlink":
      return "符号链接不会被整理，请选择真实的文件夹或文件。";
    case "source_unsupported":
      return "所选条目的类型不支持整理，请选择普通文件夹或文件。";
    case "source_excluded":
      // The refusal reason is what the operator must read: a temporary download,
      // a configured extension exclusion, a depth bound and a directory rule are
      // different problems with different next actions.  Only the first two are
      // deliberate exclusions; a depth refusal is a reachability fact.
      switch (reason) {
        case "temporary_file":
          return (
            "所选文件仍在下载或写入(临时后缀)，未创建整理工作；" +
            "请等下载结束后再选择该文件。"
          );
        case "excluded_extension_rule":
          return (
            "所选文件命中配置的扩展名排除规则，未创建整理工作；" +
            "请选择其他文件，或调整资源库策略并重新发布。"
          );
        case "configured_depth_exceeded":
          return (
            "所选条目超出资源库配置的深度上限，整理不会进入该层级，未创建整理工作；" +
            "请选择更浅的文件夹，或提高配置深度并重新发布。"
          );
        case "configured_exclude":
          return (
            "所选条目被资源库配置的排除规则排除，未创建整理工作；" +
            "请选择其他条目，或调整资源库策略并重新发布。"
          );
        case "not_included":
          return (
            "所选条目不在资源库配置的包含范围内，未创建整理工作；" +
            "请选择其他条目，或调整资源库策略并重新发布。"
          );
        default:
          return (
            "所选条目被配置明确排除(临时/下载中的文件或配置的扩展名排除规则)，" +
            "未创建任何整理工作；请选择其他文件，或结束下载后再提交。"
          );
      }
    case "source_already_organizing":
      // One verified concrete source is already held by an unfinished organizing
      // work.  The operator opens that real work; nothing here starts a second one.
      return "所选文件已有未结束的整理工作,未创建重复任务;请打开已有整理继续或取消。";
    case "source_owned_by_another_operator":
      // Another operator's unfinished work holds the source.  Its identity is not
      // published (that is their private context), so the operator can only pick
      // other files or wait for that work to settle.
      return (
        "所选文件已被其他操作员未结束的整理工作占用，本次未创建重复任务；" +
        "请选择其他文件，或等对方工作完成/取消后再提交。"
      );
    case "admission_not_committed":
      // The scope changed before this source could be committed.  No durable work
      // holds it, so the truthful next action is to submit it again.
      return "所选范围在提交前发生变化,该文件未加入整理工作;请刷新后重新提交这次选择。";
    case "source_not_included":
      return "所选文件夹不满足配置的包含规则，未创建任何整理工作；请选择其他文件夹，或更新资源库策略后重新发布。";
    case "invalid_path":
    case "malformed_selection":
      return "所选范围无效，请重新选择资源库内的文件夹或文件。";
    case "selection_empty":
      return "请选择至少一个文件夹或文件。";
    case "selection_over_limit":
      return "所选范围过大，请缩小选择后重试。";
    case "capacity_full":
    case "queue_full":
      return (
        "系统整理队列已满，本次没有创建整理工作；已选择的范围和摘要未改变。" +
        "请等待其他整理完成或进入人工等待，然后显式重新提交这次选择。"
      );
    case "resource_library_not_found":
      return "所选资源库不可用，请刷新后重新选择。";
    case "forbidden":
    case "permission_denied":
      return "当前账号没有创建整理任务的权限。";
    case "storage_unavailable":
    case "transport_unavailable":
    case "service_unavailable":
      // A lost/failed admission response is an unknown outcome, never a
      // promise that no work was created: the admission may already be
      // durable. The reconciliation read below locates the original record
      // before any resubmission is allowed.
      return "暂时无法确认发现申请结果;正在读取同一申请的持久状态,不会重复创建。";
    default:
      return "无法开始整理发现，请刷新后重试。";
  }
}

function directFileCommandFailure(
  code: string,
  details?: AutomationMutationFailureDetails,
): string {
  if (details?.durableState === "mutation_effect_uncertain") {
    return "操作结果不确定，未自动重试；请刷新目录查看实际状态并在任务详情中核查。";
  }
  switch (code) {
    case "files_direct_target_exists":
      return "目标已存在，未替换任何内容；请换一个名称或刷新目录后重试。";
    case "files_direct_stale_content":
      return "文件在打开后已发生变化，本次编辑未保存；请重新加载最新内容后再保存。";
    case "files_direct_stale_source":
    case "source_changed":
      return "目标在操作前已发生变化，未做任何修改；请刷新目录后重试。";
    case "files_direct_stale_confirmation":
      return "删除范围已变化，本次未执行；请重新确认最新影响摘要后再删除。";
    case "files_direct_invalid_name":
      return "名称不是单个安全文件名；请去除路径分隔符、保留字或结尾的点/空格后重试。";
    case "files_direct_invalid_path":
      return "路径不是安全的资源库相对路径，未做任何修改。";
    case "files_direct_root_protected":
      return "资源库根目录不能被重命名或删除。";
    case "files_direct_capability_denied":
      return "该资源库使用的存储为只读，不能执行该操作。";
    case "files_direct_entry_identity_unavailable":
      return "当前存储无法校验该条目的版本身份，为避免重命名或删除被替换的目标，本次操作未执行；请刷新目录后改用支持该能力的存储。";
    case "unsupported_capability":
      return "当前存储不支持该操作，未做任何修改；请改用支持该能力的存储后重试。";
    case "files_direct_unsupported_text_type":
      return "该扩展名不在可编辑的文本类型内。";
    case "files_direct_text_too_large":
      return "文本超过可编辑大小上限（512 KB），未保存。";
    case "files_direct_text_not_decodable":
      return "文件不是有效的 UTF-8 文本，无法在编辑器中打开。";
    case "files_direct_symlink_not_supported":
      return "链接文件不支持该操作。";
    case "files_direct_resource_library_not_found":
      return "所选资源库在当前 Active 配置中不可用；请选择其他已启用的资源库。";
    case "files_direct_not_found":
      return "目标不存在，可能已被删除或移动；请刷新目录后重试。";
    case "files_direct_is_a_directory":
      return "目标是一个文件夹，不能作为文本打开。";
    case "files_direct_not_a_directory":
      return "目标父目录不存在或不是文件夹；请选择现有目录后重试。";
    case "files_direct_impact_entry_limit_exceeded":
    case "files_direct_impact_depth_limit_exceeded":
    case "files_direct_impact_size_limit_exceeded":
      return "删除范围超出限制，未执行任何删除；请选择更小的范围分批删除。";
    case "files_direct_invalid_confirmation":
      return "缺少有效的影响确认证据；请重新获取影响摘要后再确认删除。";
    case "files_direct_path_locked":
      return "目标正被其他任务占用，未做修改；请稍后重试。";
    case "files_direct_storage_unavailable":
    case "files_direct_connection_failed":
    case "files_direct_timeout":
    case "files_direct_authentication_failed":
    case "files_direct_rate_limited":
    case "files_direct_storage_failure":
      return "存储暂不可用或读取失败，未做任何修改；请等待存储恢复后重试。";
    case "forbidden":
      return "当前账号没有执行该操作所需权限，请切换有权限的账号。";
    default:
      return "命令未执行，当前数据未被修改；请根据原因修正后重试或刷新目录。";
  }
}

function transferFailureMessage(
  code: string,
  details?: AutomationMutationFailureDetails,
): string {
  if (details?.durableState === "mutation_effect_uncertain") {
    return "传输结果不确定，未自动重试；请刷新来源与目标目录核实实际状态。";
  }
  switch (code) {
    case "files_transfer_stale_manifest":
      return "传输范围已变化，本次未执行；请重新确认最新的影响摘要后再试。";
    case "files_transfer_invalid_manifest":
      return "缺少有效的传输确认证据；请重新获取影响摘要后再试。";
    case "files_transfer_overlap":
      return "目标不能是来源本身或其子目录；请选择范围之外的目标。";
    case "files_transfer_not_a_directory":
      return "目标目录不存在或不是文件夹；请选择现有目录后重试。";
    case "files_transfer_capability_denied":
      return "目标存储为只读，不能执行该操作；请选择可写的目标资源库。";
    case "files_transfer_unsupported_capability":
      return "当前存储不支持该传输操作；请改用支持该能力的存储。";
    case "files_transfer_unsupported_entry":
      return "所选内容包含不受支持的条目类型（如符号链接），未执行任何修改。";
    case "files_transfer_entry_limit_exceeded":
    case "files_transfer_depth_limit_exceeded":
    case "files_transfer_size_limit_exceeded":
      return "传输范围超出限制，未执行任何修改；请选择更小的范围分批传输。";
    case "files_transfer_root_protected":
      return "资源库根目录不能被传输；请选择内部的文件或文件夹。";
    case "files_transfer_invalid_request":
    case "invalid_request":
      return "传输请求无效，未执行任何修改；请检查所选内容和目标后重试。";
    case "files_direct_storage_unavailable":
    case "files_transfer_storage_unavailable":
    case "files_transfer_connection_failed":
    case "files_transfer_timeout":
    case "files_transfer_authentication_failed":
    case "files_transfer_rate_limited":
    case "files_transfer_storage_failure":
      return "存储暂不可用，未做任何修改；请等待存储恢复后重试。";
    case "forbidden":
      return "当前账号没有执行传输所需权限，请切换有权限的账号。";
    default:
      return "传输未执行，来源与目标均未被修改；请修正原因后重试或刷新目录。";
  }
}

function formatBytes(value: number): string {
  const render = (bytes: number, unit: string, divisor: number) => {
    const rendered = (bytes / divisor).toFixed(1);
    return (
      (rendered.endsWith(".0") ? rendered.slice(0, -2) : rendered) + " " + unit
    );
  };
  if (value < 1024) return value + " B";
  if (value < 1024 * 1024) return render(value, "KB", 1024);
  if (value < 1024 * 1024 * 1024) {
    return render(value, "MB", 1024 * 1024);
  }
  return render(value, "GB", 1024 * 1024 * 1024);
}

function formatModified(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  const pad = (part: number) => String(part).padStart(2, "0");
  return (
    parsed.getUTCFullYear() +
    "-" +
    pad(parsed.getUTCMonth() + 1) +
    "-" +
    pad(parsed.getUTCDate()) +
    " " +
    pad(parsed.getUTCHours()) +
    ":" +
    pad(parsed.getUTCMinutes())
  );
}

function mediaTypeLabel(name: string): string {
  const lower = name.toLowerCase();
  if (/\.(mp4|mkv|avi|mov|wmv|flv|ts|m2ts)$/.test(lower)) return "视频";
  if (/\.(mp3|flac|m4a|wav|aac|ogg)$/.test(lower)) return "音频";
  if (/\.(jpg|jpeg|png|gif|webp|bmp)$/.test(lower)) return "图片";
  if (/\.(srt|ass|ssa|vtt|sub|sup)$/.test(lower)) return "字幕";
  return "其他";
}

function entryTypeLabel(entry: StorageFilesEntry): string {
  if (entry.isDirectory) return "文件夹";
  if (entry.isSymlink || entry.type === "symlink") return "链接";
  return mediaTypeLabel(entry.name);
}

function buildRows(
  model: StorageFilesModel,
  selected: ReadonlySet<string>,
): readonly FilesRowVm[] {
  return model.entries.map((entry) => {
    const organizeEligible = entry.organizeEligible === true;
    return {
      name: entry.name,
      path: entry.path,
      size: entry.size,
      modifiedAt: entry.modifiedAt,
      isDirectory: entry.isDirectory,
      traversable: entry.traversable,
      // General selection is intentionally independent from the backend
      // organize admission flag. Future direct-file commands can attach
      // their own capability checks to this bounded local selection set.
      selectable: true,
      organizeEligible,
      organizeKind: entry.organizeKind,
      typeLabel: entryTypeLabel(entry),
      sizeLabel: entry.isDirectory ? "-" : formatBytes(entry.size),
      modifiedLabel: formatModified(entry.modifiedAt),
      organizeAction: entry.isDirectory
        ? organizeEligible
          ? "整理"
          : "打开"
        : organizeEligible
          ? "整理"
          : "查看",
      checked: selected.has(entry.path),
    };
  });
}

function formatSelectedSize(
  model: StorageFilesModel,
  selected: ReadonlySet<string>,
): string {
  const total = model.entries.reduce(
    (sum, entry) =>
      selected.has(entry.path) && !entry.isDirectory && !entry.isSymlink
        ? sum + entry.size
        : sum,
    0,
  );
  return formatBytes(total);
}

function FilesState({
  title,
  children,
  onRetry,
  onRoot,
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly onRetry?: () => void;
  readonly onRoot?: () => void;
}) {
  return (
    <section className="mf-card mf-files-state" role="status">
      <h3>{title}</h3>
      <p>{children}</p>
      {(onRetry !== undefined || onRoot !== undefined) && (
        <div className="mf-actions">
          {onRetry !== undefined && (
            <button type="button" className="mf-button" onClick={onRetry}>
              重试
            </button>
          )}
          {onRoot !== undefined && (
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={onRoot}
            >
              返回资源库根目录
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function GridView({
  rows,
  allChecked,
  onToggle,
  onToggleAll,
  onOpenPath,
  onOpenMenu,
  renderMenu,
}: {
  readonly rows: readonly FilesRowVm[];
  readonly allChecked: boolean;
  readonly onToggle: (path: string) => void;
  readonly onToggleAll: () => void;
  readonly onOpenPath: (path: string) => void;
  readonly onOpenMenu: (
    row: FilesRowVm,
    event: ReactMouseEvent | ReactKeyboardEvent,
  ) => void;
  readonly renderMenu: (row: FilesRowVm) => ReactNode;
}) {
  return (
    <>
      <ScrollRegion
        className="mf-files-grid-scroll"
        axis="y"
        label="文件网格，可纵向滚动"
      >
        <FilesGridSelectAll allChecked={allChecked} onToggleAll={onToggleAll} />
        <ul className="mf-files-grid">
          {rows.map((row) => (
            <li
              key={row.path}
              className={
                row.checked ? "mf-grid-cell is-selected" : "mf-grid-cell"
              }
              tabIndex={0}
              data-row-menu={row.path}
              aria-label={`文件条目 ${identityAccessibleName(row.name)}`}
              onClick={(event) => {
                if (
                  row.isDirectory &&
                  row.traversable &&
                  !(event.target as Element).closest("input, button, a")
                ) {
                  onOpenPath(row.path);
                }
              }}
              onContextMenu={(event) => onOpenMenu(row, event)}
              onKeyDown={(event) => {
                if (
                  event.key === "ContextMenu" ||
                  (event.shiftKey && event.key === "F10") ||
                  (event.key === "Enter" &&
                    event.target === event.currentTarget)
                ) {
                  onOpenMenu(row, event);
                }
              }}
            >
              <input
                type="checkbox"
                className="mf-grid-select"
                aria-label={"选择 " + identityAccessibleName(row.name)}
                checked={row.checked}
                onChange={() => onToggle(row.path)}
              />
              {row.isDirectory && row.traversable ? (
                <button
                  type="button"
                  className="mf-grid-button"
                  onClick={() => onOpenPath(row.path)}
                >
                  <span className="mf-grid-icon" aria-hidden="true">
                    📁
                  </span>
                  <span className="mf-grid-name">
                    <IdentityLabel value={row.name} />
                  </span>
                </button>
              ) : (
                <span className="mf-grid-button">
                  <span className="mf-grid-icon" aria-hidden="true">
                    🎞
                  </span>
                  <span className="mf-grid-name">
                    <IdentityLabel value={row.name} />
                  </span>
                </span>
              )}
              {renderMenu(row)}
            </li>
          ))}
        </ul>
      </ScrollRegion>
    </>
  );
}

function FileRowIcon({ row }: { readonly row: FilesRowVm }) {
  if (row.isDirectory) {
    return (
      <span className="mf-file-icon mf-file-icon-folder" aria-hidden="true">
        <Icon name="folder" />
      </span>
    );
  }
  if (row.typeLabel === "视频") {
    return (
      <span
        className={`mf-file-thumbnail mf-file-thumbnail-${row.name.toLowerCase().includes("behind") ? "behind" : "avatar"}`}
        aria-hidden="true"
      >
        <Icon name="video" />
      </span>
    );
  }
  if (row.typeLabel === "图片") {
    return (
      <span
        className={`mf-file-thumbnail mf-file-thumbnail-${row.name.toLowerCase().includes("poster") ? "poster" : row.name.toLowerCase().includes("fanart") ? "fanart" : "sample"}`}
        aria-hidden="true"
      >
        <Icon name="image" />
      </span>
    );
  }
  return (
    <span className="mf-file-icon mf-file-icon-document" aria-hidden="true">
      <Icon name="file" />
    </span>
  );
}

function failureDetail(kind: string, path: string): string {
  const where = path === "" ? "资源库根目录" : "“" + path + "”";
  switch (kind) {
    case "storage_unavailable":
      return (
        "存储暂不可用，无法读取 " + where + " 的内容。请等待存储恢复后重试。"
      );
    case "resource_library_not_found":
      return "所选资源库在当前 Active 配置中不可用。请选择其他已启用的资源库。";
    case "resource_library_mismatch":
      return "请求与所选资源库不一致。请返回资源库根目录后重试。";
    case "invalid_path":
      return "请求的路径不是安全的资源库相对路径。请通过面包屑或返回根目录重新进入。";
    case "not_found":
      return "未在 " + where + " 找到该目录。请返回资源库根目录后重试。";
    case "not_directory":
      return "请求的路径不是目录。请通过面包屑或返回根目录重新进入。";
    case "invalid_cursor":
      return "分页游标已失效，与当前资源库或目录不匹配。请刷新本目录后重新浏览。";
    case "configuration_unavailable":
      return "托管 Active 配置快照暂不可用。请稍后重试。";
    case "storage_disabled":
      return "该资源库使用的存储已被禁用。请在配置中恢复存储后重试。";
    default:
      return "文件读取被拒绝。未修改任何文件，可以安全地重试。";
  }
}

function FileBrowseView({
  model,
  libraries,
  selectedLibraryId,
  selected,
  view,
  sort,
  onSortChange,
  columnWidths,
  onColumnWidthsChange,
  previewing,
  canPrepareOrganize,
  canChangeFiles,
  refreshing,
  previewError,
  page,
  canPrev,
  removalBusy,
  onViewChange,
  onLibraryChange,
  onRemoveLibraryRequest,
  onEditLibraryRequest,
  onCreateFolder,
  onCreateText,
  onRename,
  onEdit,
  onDelete,
  onTransfer,
  onToggle,
  onToggleAll,
  onPreviewOne,
  onPreviewSelected,
  onClearSelection,
  onRefresh,
  onOpenPath,
  onNextPage,
  onPrevPage,
  onReturnRoot,
}: {
  readonly model: StorageFilesModel;
  readonly libraries: readonly SystemResourceLibrary[];
  readonly selectedLibraryId: string;
  readonly selected: ReadonlySet<string>;
  readonly view: FilesView;
  readonly sort: FilesSortState | null;
  readonly onSortChange: (sort: FilesSortState | null) => void;
  readonly columnWidths: FilesColumnWidths | null;
  readonly onColumnWidthsChange: (widths: FilesColumnWidths | null) => void;
  readonly previewing: boolean;
  readonly canPrepareOrganize: boolean;
  readonly canChangeFiles: boolean;
  /** A same-context re-read keeps the rendered rows and states it explicitly. */
  readonly refreshing: boolean;
  readonly previewError: string | null;
  readonly page: number;
  readonly canPrev: boolean;
  readonly removalBusy: boolean;
  readonly onViewChange: (view: FilesView) => void;
  readonly onLibraryChange: (id: string) => void;
  readonly onRemoveLibraryRequest: (id: string) => void;
  readonly onEditLibraryRequest: (id: string) => void;
  readonly onCreateFolder: () => void;
  readonly onCreateText: () => void;
  readonly onRename: (
    path: string,
    name: string,
    expected: EntryVersionEvidenceVm,
  ) => void;
  readonly onEdit: (path: string) => void;
  readonly onDelete: (paths: readonly string[]) => void;
  readonly onTransfer: (
    operation: "copy" | "move",
    paths: readonly string[],
  ) => void;
  readonly onToggle: (path: string) => void;
  readonly onToggleAll: () => void;
  readonly onPreviewOne: (path: string, discovery: boolean) => void;
  readonly onPreviewSelected: () => void;
  readonly onClearSelection: () => void;
  readonly onRefresh: () => void;
  readonly onOpenPath: (path: string) => void;
  readonly onNextPage: () => void;
  readonly onPrevPage: () => void;
  readonly onReturnRoot: () => void;
}) {
  const [rowMenu, setRowMenu] = useState<EntryMenuState | null>(null);
  const {
    tableRef: columnTableRef,
    values: columnWidthValues,
    resizedWidths: columnResizedWidths,
    tableStyle: columnWidthStyle,
    setColumnWidth: setFilesColumnWidth,
    resetWidths: resetFilesColumnWidths,
  } = useFilesColumnWidths(view === "list", {
    resized: columnWidths,
    onResizedChange: onColumnWidthsChange,
  });
  const rows = useMemo(
    () => sortFilesRows(buildRows(model, selected), sort),
    [model, selected, sort],
  );
  const selectedRows = rows.filter((row) => selected.has(row.path));
  const selectedCount = selectedRows.length;
  const organizeCount = selectedRows.filter(
    (row) => row.organizeEligible,
  ).length;
  const allChecked =
    rows.length > 0 && rows.every((row) => selected.has(row.path));
  const fileWriteRestriction = canChangeFiles
    ? undefined
    : "当前账号没有修改文件的权限";
  const library = model.resourceLibrary;
  const hasNext = model.hasNext && model.nextCursor !== null;
  const selectedPaths = model.entries
    .filter((entry) => selected.has(entry.path))
    .map((entry) => entry.path);
  const openEntryMenu = useCallback(
    (row: FilesRowVm, event: ReactMouseEvent | ReactKeyboardEvent) => {
      if (!canPrepareOrganize && !canChangeFiles) return;
      event.preventDefault();
      event.stopPropagation();
      const point =
        "clientX" in event && event.clientX > 0
          ? { x: event.clientX, y: event.clientY }
          : undefined;
      setRowMenu({ path: row.path, point });
    },
    [canPrepareOrganize, canChangeFiles],
  );
  const renderEntryMenu = (row: FilesRowVm) =>
    (canPrepareOrganize || canChangeFiles) && rowMenu?.path === row.path ? (
      <RowActionMenu
        path={row.path}
        label={`条目操作 ${identityAccessibleName(row.name)}`}
        anchorPoint={rowMenu.point}
        onClose={() => setRowMenu(null)}
      >
        {row.isDirectory && row.traversable && (
          <button
            type="button"
            role="menuitem"
            className="mf-card-menu-item"
            onClick={() => {
              setRowMenu(null);
              onOpenPath(row.path);
            }}
          >
            打开
          </button>
        )}
        {canChangeFiles && !row.isDirectory && isTextFileName(row.name) && (
          <button
            type="button"
            role="menuitem"
            className="mf-card-menu-item"
            onClick={() => {
              setRowMenu(null);
              onEdit(row.path);
            }}
          >
            编辑
          </button>
        )}
        {canPrepareOrganize && row.organizeEligible && (
          <button
            type="button"
            role="menuitem"
            className="mf-card-menu-item"
            disabled={previewing}
            onClick={() => {
              setRowMenu(null);
              onPreviewOne(row.path, row.organizeKind === "directory");
            }}
          >
            整理
          </button>
        )}
        {canChangeFiles && (
          <>
            <button
              type="button"
              role="menuitem"
              className="mf-card-menu-item"
              onClick={() => {
                setRowMenu(null);
                onRename(row.path, row.name, {
                  size: row.size,
                  modifiedAt: row.modifiedAt,
                });
              }}
            >
              重命名
            </button>
            <button
              type="button"
              role="menuitem"
              className="mf-card-menu-item"
              onClick={() => {
                setRowMenu(null);
                onTransfer("copy", [row.path]);
              }}
            >
              复制
            </button>
            <button
              type="button"
              role="menuitem"
              className="mf-card-menu-item"
              onClick={() => {
                setRowMenu(null);
                onTransfer("move", [row.path]);
              }}
            >
              移动
            </button>
            <button
              type="button"
              role="menuitem"
              className="mf-card-menu-item mf-card-menu-danger"
              onClick={() => {
                setRowMenu(null);
                onDelete([row.path]);
              }}
            >
              删除
            </button>
          </>
        )}
      </RowActionMenu>
    ) : null;
  return (
    <section className="mf-files mf-content-settle" aria-label="文件浏览">
      <LibraryCardStrip
        libraries={libraries}
        selectedLibraryId={selectedLibraryId}
        rootPath={library?.rootPath ?? ""}
        onLibraryChange={onLibraryChange}
        onRemoveRequest={onRemoveLibraryRequest}
        onEditRequest={onEditLibraryRequest}
        removalBusy={removalBusy}
      />
      <div className="mf-files-workarea">
        <div className="mf-files-pane" aria-busy={refreshing}>
          <div className="mf-files-toolbar">
            <FilesBreadcrumbs
              label="资源库面包屑"
              homeLabel="返回资源库根目录"
              crumbs={model.breadcrumbs}
              currentPath={model.path}
              onReturnRoot={onReturnRoot}
              onOpenPath={onOpenPath}
            />
            <div className="mf-toolbar-controls">
              <button
                className="mf-button mf-button-secondary"
                type="button"
                onClick={onCreateFolder}
                disabled={!canChangeFiles}
                title={fileWriteRestriction}
              >
                新建文件夹
              </button>
              <button
                className="mf-button mf-button-secondary"
                type="button"
                onClick={onCreateText}
                disabled={!canChangeFiles}
                title={fileWriteRestriction}
              >
                新建文本文件
              </button>
              <button
                className="mf-button mf-button-secondary"
                type="button"
                onClick={onRefresh}
                disabled={previewing}
              >
                <Icon name="refresh" /> 刷新
              </button>
              <button
                className={
                  view === "list"
                    ? "mf-view-toggle is-active"
                    : "mf-view-toggle"
                }
                type="button"
                aria-pressed={view === "list"}
                aria-label="列表视图"
                onClick={() => onViewChange("list")}
              >
                <Icon name="list" />
              </button>
              <button
                className={
                  view === "grid"
                    ? "mf-view-toggle is-active"
                    : "mf-view-toggle"
                }
                type="button"
                aria-pressed={view === "grid"}
                aria-label="网格视图"
                onClick={() => onViewChange("grid")}
              >
                <Icon name="grid" />
              </button>
              {rows.length > 0 && (
                <FilesDisplaySettings
                  sort={sort}
                  onResetSort={() => onSortChange(null)}
                  onResetWidths={
                    view === "list" ? resetFilesColumnWidths : undefined
                  }
                  widthsResettable={
                    view === "list" && columnResizedWidths !== null
                  }
                />
              )}
            </div>
          </div>
          <FilesRefreshState refreshing={refreshing} />
          {previewError !== null && (
            <p className="mf-error" role="status">
              {previewError}
            </p>
          )}
          {rows.length === 0 ? (
            <p className="mf-files-state">
              此目录为空。可以刷新或返回上一级目录。
            </p>
          ) : view === "grid" ? (
            <GridView
              rows={rows}
              allChecked={allChecked}
              onToggle={onToggle}
              onToggleAll={onToggleAll}
              onOpenPath={onOpenPath}
              onOpenMenu={openEntryMenu}
              renderMenu={renderEntryMenu}
            />
          ) : (
            <ScrollRegion
              className="mf-files-table-scroll"
              label="文件表格，可横向滚动"
              focusable
            >
              <table
                ref={columnTableRef}
                className="mf-files-table"
                style={columnWidthStyle}
              >
                {columnResizedWidths !== null && (
                  <FilesTableColumnGroup widths={columnResizedWidths} />
                )}
                <thead>
                  <tr>
                    <th scope="col" className="mf-col-check">
                      <input
                        type="checkbox"
                        aria-label="选择全部"
                        checked={allChecked}
                        onChange={onToggleAll}
                      />
                    </th>
                    <th
                      scope="col"
                      data-column-width="name"
                      aria-sort={
                        sort?.field === "name"
                          ? sort.direction === "asc"
                            ? "ascending"
                            : "descending"
                          : undefined
                      }
                    >
                      <FilesSortButton
                        field="name"
                        label="名称"
                        sort={sort}
                        onSort={(field) =>
                          onSortChange(nextFilesSort(sort, field))
                        }
                      />
                      <FilesColumnResizeHandle
                        column="name"
                        width={columnWidthValues.name}
                        onWidthChange={setFilesColumnWidth}
                        onReset={resetFilesColumnWidths}
                      />
                    </th>
                    <th scope="col" data-column-width="type">
                      类型
                      <FilesColumnResizeHandle
                        column="type"
                        width={columnWidthValues.type}
                        onWidthChange={setFilesColumnWidth}
                        onReset={resetFilesColumnWidths}
                      />
                    </th>
                    <th
                      scope="col"
                      data-column-width="size"
                      aria-sort={
                        sort?.field === "size"
                          ? sort.direction === "asc"
                            ? "ascending"
                            : "descending"
                          : undefined
                      }
                    >
                      <FilesSortButton
                        field="size"
                        label="大小"
                        sort={sort}
                        onSort={(field) =>
                          onSortChange(nextFilesSort(sort, field))
                        }
                      />
                      <FilesColumnResizeHandle
                        column="size"
                        width={columnWidthValues.size}
                        onWidthChange={setFilesColumnWidth}
                        onReset={resetFilesColumnWidths}
                      />
                    </th>
                    <th scope="col" data-column-width="modified">
                      修改时间
                      <FilesColumnResizeHandle
                        column="modified"
                        width={columnWidthValues.modified}
                        onWidthChange={setFilesColumnWidth}
                        onReset={resetFilesColumnWidths}
                      />
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.path}
                      className={row.checked ? "is-selected" : undefined}
                      tabIndex={0}
                      data-row-menu={row.path}
                      aria-label={`文件条目 ${identityAccessibleName(row.name)}`}
                      onClick={(event) => {
                        if (
                          row.isDirectory &&
                          row.traversable &&
                          !(event.target as Element).closest("input, button, a")
                        ) {
                          onOpenPath(row.path);
                        }
                      }}
                      onContextMenu={(event) => openEntryMenu(row, event)}
                      onKeyDown={(event) => {
                        if (
                          event.key === "ContextMenu" ||
                          (event.shiftKey && event.key === "F10") ||
                          (event.key === "Enter" &&
                            event.target === event.currentTarget)
                        ) {
                          openEntryMenu(row, event);
                        }
                      }}
                    >
                      <td className="mf-col-check">
                        <input
                          type="checkbox"
                          aria-label={
                            "选择 " + identityAccessibleName(row.name)
                          }
                          checked={row.checked}
                          onChange={() => onToggle(row.path)}
                        />
                      </td>
                      <td className="mf-cell-name">
                        {row.isDirectory && row.traversable ? (
                          <button
                            type="button"
                            className="mf-link-button"
                            onClick={() => onOpenPath(row.path)}
                          >
                            <FileRowIcon row={row} />{" "}
                            <IdentityLabel value={row.name} />
                          </button>
                        ) : (
                          <span>
                            <FileRowIcon row={row} />{" "}
                            <IdentityLabel value={row.name} />
                          </span>
                        )}
                      </td>
                      <td>{row.typeLabel}</td>
                      <td>{row.sizeLabel}</td>
                      <td>
                        {row.modifiedLabel}
                        {renderEntryMenu(row)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollRegion>
          )}
        </div>
      </div>
      <footer className="mf-files-footer">
        <span className="mf-selection-summary">
          已选择 {selectedCount} 个
          {selectedCount === 1 && selectedRows[0]?.isDirectory
            ? "文件夹"
            : selectedRows.some((row) => row.isDirectory)
              ? "项目"
              : "文件"}
          {selectedCount > 0
            ? "（" + formatSelectedSize(model, selected) + "）"
            : ""}
        </span>
        {selectedCount > 0 && organizeCount !== selectedCount ? (
          <span className="mf-selection-hint">
            可进入整理分析 {organizeCount} 个；其余选择保留给文件管理操作。
          </span>
        ) : null}
        <button
          className="mf-button mf-button-primary"
          type="button"
          onClick={onPreviewSelected}
          disabled={!canPrepareOrganize || organizeCount === 0 || previewing}
          title={canPrepareOrganize ? undefined : "当前账号没有整理权限"}
        >
          批量整理
        </button>
        <button
          className="mf-button mf-button-secondary"
          type="button"
          onClick={() => onTransfer("copy", selectedPaths)}
          disabled={
            !canChangeFiles || selectedCount === 0 || selectedPaths.length > 50
          }
          title={
            fileWriteRestriction ??
            (selectedPaths.length > 50 ? "单次复制最多选择 50 项" : undefined)
          }
        >
          复制
        </button>
        <button
          className="mf-button mf-button-secondary"
          type="button"
          onClick={() => onTransfer("move", selectedPaths)}
          disabled={
            !canChangeFiles || selectedCount === 0 || selectedPaths.length > 50
          }
          title={
            fileWriteRestriction ??
            (selectedPaths.length > 50 ? "单次移动最多选择 50 项" : undefined)
          }
        >
          移动
        </button>
        <button
          className="mf-button mf-button-danger"
          type="button"
          onClick={() => onDelete(selectedPaths)}
          disabled={
            !canChangeFiles || selectedCount === 0 || selectedPaths.length > 50
          }
          title={
            fileWriteRestriction ??
            (selectedPaths.length > 50 ? "单次删除最多选择 50 项" : undefined)
          }
        >
          删除
        </button>
        <button
          className="mf-button mf-button-secondary"
          type="button"
          onClick={onClearSelection}
          disabled={selectedCount === 0}
        >
          取消选择
        </button>
        <span className="mf-files-pagination">
          <span>共 {model.entries.length.toLocaleString("en-US")} 个项目</span>
          <button
            type="button"
            className="mf-page-button"
            aria-label="上一页"
            onClick={onPrevPage}
            disabled={!canPrev}
          >
            ‹
          </button>
          <span className="mf-page-number">{page}</span>
          <button
            type="button"
            className="mf-page-button"
            aria-label="下一页"
            onClick={onNextPage}
            disabled={!hasNext}
          >
            ›
          </button>
        </span>
      </footer>
    </section>
  );
}

function FilesHeader({
  canAddResourceLibrary,
  addDisabledReason,
  onOpenDrawer,
  onOpenOperations,
}: {
  readonly canAddResourceLibrary: boolean;
  readonly addDisabledReason: string | null;
  readonly onOpenDrawer: () => void;
  readonly onOpenOperations: () => void;
}) {
  return (
    <PageHeader
      className="mf-files-header"
      title="文件"
      titleId="mf-files-title"
      tabIndex={-1}
      headingLevel={2}
      description="浏览资源库中的文件，选择需要整理的文件。"
      actionsClassName="mf-files-header-actions"
      actions={
        <>
          {/* Reading this library's own durable operation status never depends on
              the Add permission or on a resolvable Storage: a viewer keeps it. */}
          <button
            id="mf-files-operation-status-button"
            className="mf-button mf-button-primary"
            type="button"
            onClick={onOpenOperations}
          >
            当前页面操作状态
          </button>
          <button
            id="mf-add-resource-library-button"
            className="mf-button mf-button-primary"
            type="button"
            onClick={onOpenDrawer}
            disabled={!canAddResourceLibrary}
            title={addDisabledReason ?? undefined}
          >
            + 添加资源库
          </button>
        </>
      }
    />
  );
}

interface ResourceLibraryDraft {
  readonly name: string;
  readonly resourceId: string;
  readonly storageId: string;
  readonly rootPath: string;
  readonly enabled: boolean;
  readonly includeRulesText: string;
  readonly excludeRulesText: string;
  readonly minimumAgeSeconds: string;
  readonly modifiedThresholdSeconds: string;
  readonly stableSizeDurationSeconds: string;
}

function resourceLibraryDraft(
  initial: SaveResourceLibraryOptions | undefined,
  storageId: string,
): ResourceLibraryDraft {
  const rulesText = (
    rules: SaveResourceLibraryOptions["includeRules"] | undefined,
  ) =>
    rules === undefined
      ? ""
      : rules
          .map((rule) =>
            typeof rule === "string"
              ? rule
              : `${rule.kind ?? "glob"}:${rule.pattern}`,
          )
          .join("\n");
  return {
    name: initial?.name ?? "",
    resourceId: initial?.resourceLibraryId ?? "",
    storageId: initial?.storageId ?? storageId,
    rootPath: initial?.storagePath ?? "media/incoming",
    enabled: initial?.enabled ?? true,
    includeRulesText: rulesText(initial?.includeRules),
    excludeRulesText: rulesText(initial?.excludeRules),
    minimumAgeSeconds: String(initial?.stability?.minimumAgeSeconds ?? 0),
    modifiedThresholdSeconds: String(
      initial?.stability?.modifiedThresholdSeconds ?? 0,
    ),
    stableSizeDurationSeconds: String(
      initial?.stability?.stableSizeDurationSeconds ?? 0,
    ),
  };
}

interface AddResourceLibraryDrawerProps {
  readonly open: boolean;
  readonly storages: readonly SystemStorage[];
  readonly onClose: () => void;
  /** Final owner close after the shared exit already played (discard path). */
  readonly onClosed?: () => void;
  readonly onSave: (candidate: SaveResourceLibraryOptions) => void;
  readonly saving: boolean;
  readonly saveError: string | null;
  readonly initial?: SaveResourceLibraryOptions;
  readonly editing?: boolean;
  /** True while the explicit Edit read of the exact Active projection runs. */
  readonly reading?: boolean;
  /** A failed explicit Edit read: no candidate exists and no Save is offered. */
  readonly readError?: string | null;
  readonly onRetryRead?: () => void;
  /** The page's existing authority refresh for a failed explicit Edit read. */
  readonly onRefreshAuthority?: () => void;
  /** True between a legal close request and the shared card exit finishing. */
  readonly closing?: boolean;
  /** A Save whose publication still needs the operator's explicit read. */
  readonly recovery?: LibrarySaveRecoveryView | null;
  readonly verifying?: boolean;
  readonly verifyError?: string | null;
  readonly onVerify?: () => void;
  /** A verification result that ends this form with a legal exit. */
  readonly verified?: "published" | "unavailable" | null;
  readonly verifiedNotice?: string | null;
}

/**
 * The Add/Edit ResourceLibrary configuration card.
 *
 * The explicit Edit intent opens this card immediately in its reading state:
 * only the exact projection the backend returns can seed the form and its
 * checked Save fence. A failed read keeps the card open with the existing
 * re-read path and no candidate to submit.
 */
export function AddResourceLibraryDrawer(props: AddResourceLibraryDrawerProps) {
  if (!props.open) return null;
  return <ResourceLibraryConfigCard {...props} />;
}

function ResourceLibraryConfigCard({
  storages,
  onClose,
  onClosed,
  onSave,
  saving,
  saveError,
  initial,
  editing = false,
  reading = false,
  readError = null,
  onRetryRead,
  onRefreshAuthority,
  closing = false,
  recovery = null,
  verifying = false,
  verifyError = null,
  onVerify,
  verified = null,
  verifiedNotice = null,
}: AddResourceLibraryDrawerProps) {
  const firstFieldRef = useRef<HTMLInputElement | null>(null);
  const formLayerRef = useRef<HTMLDivElement | null>(null);
  const attemptCloseRef = useRef<() => void>(() => {});
  const initialDraft = resourceLibraryDraft(initial, storages[0]?.id ?? "");
  const [step, setStep] = useState(1);
  const [baseline, setBaseline] = useState<ResourceLibraryDraft>(initialDraft);
  const [name, setName] = useState(initialDraft.name);
  const [resourceId, setResourceId] = useState(initialDraft.resourceId);
  const [storageId, setStorageId] = useState(initialDraft.storageId);
  const [rootPath, setRootPath] = useState(initialDraft.rootPath);
  const [enabled, setEnabled] = useState(initialDraft.enabled);
  const [includeRulesText, setIncludeRulesText] = useState(
    initialDraft.includeRulesText,
  );
  const [excludeRulesText, setExcludeRulesText] = useState(
    initialDraft.excludeRulesText,
  );
  const [minimumAgeSeconds, setMinimumAgeSeconds] = useState(
    initialDraft.minimumAgeSeconds,
  );
  const [modifiedThresholdSeconds, setModifiedThresholdSeconds] = useState(
    initialDraft.modifiedThresholdSeconds,
  );
  const [stableSizeDurationSeconds, setStableSizeDurationSeconds] = useState(
    initialDraft.stableSizeDurationSeconds,
  );
  const [validationError, setValidationError] = useState<string | null>(null);
  // The explicit Edit read arrives after the card has opened in its reading
  // state, so the exact projection seeds the form once, in place. Add stays
  // local: a later storages refresh never overwrites entered input.
  const seededProjectionRef = useRef(initial);
  useEffect(() => {
    if (initial === undefined || seededProjectionRef.current === initial) {
      return;
    }
    seededProjectionRef.current = initial;
    const seeded = resourceLibraryDraft(initial, storages[0]?.id ?? "");
    setBaseline(seeded);
    setName(seeded.name);
    setResourceId(seeded.resourceId);
    setStorageId(seeded.storageId);
    setRootPath(seeded.rootPath);
    setEnabled(seeded.enabled);
    setIncludeRulesText(seeded.includeRulesText);
    setExcludeRulesText(seeded.excludeRulesText);
    setMinimumAgeSeconds(seeded.minimumAgeSeconds);
    setModifiedThresholdSeconds(seeded.modifiedThresholdSeconds);
    setStableSizeDurationSeconds(seeded.stableSizeDurationSeconds);
    setValidationError(null);
    setStep(1);
  }, [initial, storages]);
  const selectedStorageId = storages.some((storage) => storage.id === storageId)
    ? storageId
    : (storages[0]?.id ?? "");
  const baselineStorageId =
    baseline.storageId !== "" ? baseline.storageId : (storages[0]?.id ?? "");
  const currentDraft: ResourceLibraryDraft = {
    name,
    resourceId,
    storageId: selectedStorageId,
    rootPath,
    enabled,
    includeRulesText,
    excludeRulesText,
    minimumAgeSeconds,
    modifiedThresholdSeconds,
    stableSizeDurationSeconds,
  };
  const applyDraft = (draft: ResourceLibraryDraft) => {
    setName(draft.name);
    setResourceId(draft.resourceId);
    setStorageId(draft.storageId);
    setRootPath(draft.rootPath);
    setEnabled(draft.enabled);
    setIncludeRulesText(draft.includeRulesText);
    setExcludeRulesText(draft.excludeRulesText);
    setMinimumAgeSeconds(draft.minimumAgeSeconds);
    setModifiedThresholdSeconds(draft.modifiedThresholdSeconds);
    setStableSizeDurationSeconds(draft.stableSizeDurationSeconds);
    setValidationError(null);
    setStep(1);
  };
  const handoff = useFormExitHandoff({
    isDirty: () =>
      recovery === null &&
      verified === null &&
      !saving &&
      !sameFormValue(currentDraft, {
        ...baseline,
        storageId: baselineStorageId,
      }),
    isBusy: () => saving,
    formRef: formLayerRef,
    onDiscard: () => applyDraft({ ...baseline, storageId: baselineStorageId }),
    exit: (_intent, kind) => {
      if (kind === "clean") {
        onClose();
        return;
      }
      if (onClosed !== undefined) onClosed();
      else onClose();
    },
  });
  const card = useModalLayer({
    onEscape: () => attemptCloseRef.current(),
    escapeDisabled: () => saving || closing || !handoff.formActive,
    active: handoff.formActive,
  });
  useEffect(() => {
    formLayerRef.current = card.layerRef.current;
  });
  const requestClose = () => {
    if (saving || closing || !handoff.formActive) return;
    if (verified !== null) {
      onClose();
      return;
    }
    handoff.requestExit(onClose);
  };
  useEffect(() => {
    attemptCloseRef.current = requestClose;
  });

  // A pending explicit Edit read keeps its stable card; the form exists only
  // once the exact projection has arrived, so late/cached data can never seed a
  // submit. The first field takes focus when editable content is ready.
  const formReady = !reading && readError === null;
  // While a Save waits for its explicit verification, and after a verification
  // proves this form is finished, the body only presents the submitted values.
  // Editing resumes only when the read proves a different Active that may be
  // replaced by an explicit Save.
  const fieldsDisabled = saving || recovery !== null || verified !== null;
  useEffect(() => {
    if (!formReady) {
      card.layerRef.current
        ?.querySelector<HTMLElement>(".mf-modal-close")
        ?.focus({ preventScroll: true });
      return;
    }
    firstFieldRef.current?.focus({ preventScroll: true });
  }, [card.layerRef, formReady]);

  // An unconfirmed or competing Save moves focus to its one verification
  // action, so the retained input and the read stay reachable on every step.
  useEffect(() => {
    if (recovery === null) return;
    card.layerRef.current
      ?.querySelector<HTMLElement>(".mf-library-save-recovery button")
      ?.focus();
  }, [card.layerRef, recovery]);

  // When the verification block ends, its focused button is gone; hand focus
  // to the footer's remaining primary action (Save or the single legal exit).
  const hadRecoveryRef = useRef(false);
  useEffect(() => {
    if (recovery !== null) {
      hadRecoveryRef.current = true;
      return;
    }
    if (!hadRecoveryRef.current) return;
    hadRecoveryRef.current = false;
    card.layerRef.current
      ?.querySelector<HTMLElement>(".mf-modal-footer .mf-button-primary")
      ?.focus({ preventScroll: true });
  }, [card.layerRef, recovery]);

  const validateBasics = (): boolean => {
    if (name.trim() === "") {
      setValidationError("请输入资源库名称。");
      return false;
    }
    if (
      name.length > 120 ||
      name.includes("\u0000") ||
      name.includes("\r") ||
      name.includes("\n")
    ) {
      setValidationError("资源库名称不能超过 120 个字符，且不能包含控制字符。");
      return false;
    }
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(resourceId)) {
      setValidationError(
        "资源库 ID 仅支持小写字母、数字和连字符，长度为 1-64。",
      );
      return false;
    }
    setValidationError(null);
    return true;
  };

  const validateStorage = (): boolean => {
    if (!storages.some((storage) => storage.id === selectedStorageId)) {
      setValidationError("请选择当前 Active 配置中的可用 Storage。");
      return false;
    }
    if (!isSafeRelativePath(rootPath)) {
      setValidationError("根路径必须是 Storage 内安全的相对路径。");
      return false;
    }
    setValidationError(null);
    return true;
  };

  const goNext = () => {
    if (step === 1 && !validateBasics()) return;
    if (step === 2 && !validateStorage()) return;
    setValidationError(null);
    setStep((current) => Math.min(3, current + 1));
  };

  const goToStep = (target: number) => {
    if (target <= step) {
      setValidationError(null);
      setStep(target);
      return;
    }
    goNext();
  };

  /**
   * Parse the operator's rule text into the exact backend rule shape.
   *
   * Each non-empty line is either a bare glob/path string or an explicit
   * `kind:pattern` object, matching the managed document vocabulary. Invalid
   * input is refused here rather than published as a weaker policy.
   */
  const parseRules = (
    text: string,
  ): readonly (string | ResourceLibraryScanRule)[] | null => {
    const rules: (string | ResourceLibraryScanRule)[] = [];
    for (const line of text.split("\n")) {
      const value = line.trim();
      if (value === "") continue;
      const separator = value.indexOf(":");
      const kind = separator > 0 ? value.slice(0, separator) : "";
      const pattern = separator > 0 ? value.slice(separator + 1) : value;
      if (pattern === "") return null;
      rules.push(kind === "" ? pattern : { kind, pattern });
    }
    return rules;
  };

  const parseSeconds = (value: string): number | null => {
    const trimmed = value.trim();
    if (trimmed === "") return 0;
    if (!/^\d+$/.test(trimmed)) return null;
    return Number(trimmed);
  };

  const save = () => {
    if (!validateBasics() || !validateStorage()) return;
    const includeRules = parseRules(includeRulesText);
    const excludeRules = parseRules(excludeRulesText);
    const minimumAge = parseSeconds(minimumAgeSeconds);
    const modifiedThreshold = parseSeconds(modifiedThresholdSeconds);
    const stableSize = parseSeconds(stableSizeDurationSeconds);
    if (
      includeRules === null ||
      excludeRules === null ||
      minimumAge === null ||
      modifiedThreshold === null ||
      stableSize === null
    ) {
      setValidationError(
        "整理规则或稳定性设置格式无效：规则每行一条（可用 kind:pattern），稳定性必须是非负整数秒。",
      );
      return;
    }
    setValidationError(null);
    const candidate: {
      resourceLibraryId: string;
      name: string;
      enabled: boolean;
      storageId: string;
      storagePath: string;
      includeRules?: readonly (string | ResourceLibraryScanRule)[];
      excludeRules?: readonly (string | ResourceLibraryScanRule)[];
      stability?: ResourceLibraryStabilityPolicy;
    } = {
      resourceLibraryId: resourceId.trim(),
      name: name.trim(),
      enabled,
      storageId: selectedStorageId,
      storagePath: rootPath.trim(),
    };
    // Only publish policy the operator actually supplied or edited, so an
    // untouched field preserves the exact admitted value.
    const policyEdited =
      includeRules.length > 0 ||
      excludeRules.length > 0 ||
      minimumAge > 0 ||
      modifiedThreshold > 0 ||
      stableSize > 0 ||
      initial?.includeRules !== undefined ||
      initial?.excludeRules !== undefined ||
      initial?.stability !== undefined;
    if (policyEdited) {
      if (includeRules.length > 0) candidate.includeRules = includeRules;
      if (excludeRules.length > 0) candidate.excludeRules = excludeRules;
      candidate.stability = {
        minimumAgeSeconds: minimumAge,
        modifiedThresholdSeconds: modifiedThreshold,
        stableSizeDurationSeconds: stableSize,
      };
    }
    onSave(candidate);
  };

  const selectedStorage = storages.find(
    (storage) => storage.id === selectedStorageId,
  );
  const selectedStorageName =
    selectedStorage?.name ??
    (selectedStorageId === "" ? "未选择" : selectedStorageId);
  const title = editing ? "编辑资源库" : "添加资源库";
  const cardBody = reading ? (
    <div className="mf-modal-card-status">
      <p role="status">正在读取该资源库的精确保存状态与当前 Active 配置…</p>
    </div>
  ) : readError !== null ? (
    <div className="mf-modal-card-status mf-modal-card-status-error">
      <div role="alert">
        <p>{readError}</p>
      </div>
      <div className="mf-actions">
        {onRetryRead !== undefined && (
          <button
            type="button"
            className="mf-button mf-button-primary"
            onClick={onRetryRead}
            disabled={closing}
          >
            重新读取
          </button>
        )}
        {onRefreshAuthority !== undefined && (
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={onRefreshAuthority}
            disabled={closing}
          >
            刷新 Active 状态
          </button>
        )}
      </div>
    </div>
  ) : (
    <div className="mf-storage-card-grid">
      <ol className="mf-files-drawer-steps" aria-label="资源库配置步骤">
        {[
          ["1", "基本信息"],
          ["2", "存储位置"],
          ["3", "确认"],
        ].map(([number, label], index) => (
          <li
            key={number}
            className={step === index + 1 ? "is-active" : undefined}
          >
            <button
              type="button"
              disabled={saving || closing}
              onClick={() => goToStep(index + 1)}
            >
              <span>{number}</span> {label}
            </button>
          </li>
        ))}
      </ol>
      <ScrollRegion
        className="mf-files-drawer-body"
        frameClassName="mf-drawer-scroll"
        axis="both"
      >
        {recovery !== null && (
          <LibrarySaveRecoveryPanel
            recovery={recovery}
            verifying={verifying}
            verifyError={verifyError}
            closing={closing}
            onVerify={() => onVerify?.()}
          />
        )}
        {verifiedNotice !== null && (
          <p className="mf-storage-card-notice" role="status">
            {verifiedNotice}
          </p>
        )}
        {validationError !== null && (
          <p className="mf-files-drawer-error" role="alert">
            {validationError}
          </p>
        )}
        {saveError !== null && (
          <p className="mf-files-drawer-error" role="alert">
            {saveError}
          </p>
        )}
        {step === 1 && (
          <div className="mf-files-drawer-panel">
            <h3>基本信息</h3>
            <p className="mf-files-drawer-helper">设置资源库的基本信息</p>
            <label htmlFor="mf-library-name">名称 *</label>
            <input
              id="mf-library-name"
              ref={firstFieldRef}
              placeholder="例如：115电影"
              maxLength={120}
              value={name}
              disabled={fieldsDisabled}
              onChange={(event) => {
                setValidationError(null);
                setName(event.target.value);
              }}
            />
            <small>请输入易于识别的名称</small>
            <label htmlFor="mf-library-id">资源库 ID *</label>
            <input
              id="mf-library-id"
              placeholder="例如：source"
              maxLength={64}
              value={resourceId}
              disabled={editing || fieldsDisabled}
              onChange={(event) => {
                setValidationError(null);
                setResourceId(event.target.value);
              }}
            />
            <small>仅支持小写字母、数字、连字符，创建后不可修改</small>
            <label className="mf-files-toggle" htmlFor="mf-library-enabled">
              <span>状态</span>
              <input
                id="mf-library-enabled"
                type="checkbox"
                checked={enabled}
                disabled={fieldsDisabled}
                onChange={(event) => {
                  setValidationError(null);
                  setEnabled(event.target.checked);
                }}
              />
              <span>{enabled ? "启用" : "停用"}</span>
            </label>
            <small>关闭后将在资源库列表中隐藏，但不会删除数据</small>
          </div>
        )}
        {step === 2 && (
          <div className="mf-files-drawer-panel">
            <h3>存储位置</h3>
            <p className="mf-files-drawer-helper">
              选择 Storage，并设置安全的相对根路径
            </p>
            <label htmlFor="mf-library-storage">Storage *</label>
            <select
              id="mf-library-storage"
              value={selectedStorageId}
              disabled={fieldsDisabled}
              onChange={(event) => {
                setValidationError(null);
                setStorageId(event.target.value);
              }}
            >
              {storages.length === 0 && (
                <option value="">没有可用 Storage</option>
              )}
              {storages.map((storage) => (
                <option key={storage.id} value={storage.id}>
                  {storage.name}（{storage.id}）
                </option>
              ))}
            </select>
            <label htmlFor="mf-library-root">资源库根路径 *</label>
            <input
              id="mf-library-root"
              maxLength={4096}
              value={rootPath}
              disabled={fieldsDisabled}
              onChange={(event) => {
                setValidationError(null);
                setRootPath(event.target.value);
              }}
            />
            <small>仅填写 Storage 内的相对路径，不会访问任意主机路径</small>
            <label htmlFor="mf-library-include-rules">包含规则</label>
            <textarea
              id="mf-library-include-rules"
              rows={3}
              value={includeRulesText}
              disabled={fieldsDisabled}
              onChange={(event) => {
                setValidationError(null);
                setIncludeRulesText(event.target.value);
              }}
            />
            <small>
              每行一条规则；可写 glob 或 path/filename/extension/directory/regex
              规则， 也可写成 kind:pattern。留空表示不限制。
            </small>
            <label htmlFor="mf-library-exclude-rules">排除规则</label>
            <textarea
              id="mf-library-exclude-rules"
              rows={3}
              value={excludeRulesText}
              disabled={fieldsDisabled}
              onChange={(event) => {
                setValidationError(null);
                setExcludeRulesText(event.target.value);
              }}
            />
            <small>
              每行一条规则；留空保留系统默认排除规则（临时文件、回收站等）。
            </small>
            <label htmlFor="mf-library-min-age">最小文件年龄（秒）</label>
            <input
              id="mf-library-min-age"
              inputMode="numeric"
              value={minimumAgeSeconds}
              disabled={fieldsDisabled}
              onChange={(event) => {
                setValidationError(null);
                setMinimumAgeSeconds(event.target.value);
              }}
            />
            <label htmlFor="mf-library-modified-threshold">
              最后修改阈值（秒）
            </label>
            <input
              id="mf-library-modified-threshold"
              inputMode="numeric"
              value={modifiedThresholdSeconds}
              disabled={fieldsDisabled}
              onChange={(event) => {
                setValidationError(null);
                setModifiedThresholdSeconds(event.target.value);
              }}
            />
            <label htmlFor="mf-library-stable-size">
              稳定大小持续时间（秒）
            </label>
            <input
              id="mf-library-stable-size"
              inputMode="numeric"
              value={stableSizeDurationSeconds}
              disabled={fieldsDisabled}
              onChange={(event) => {
                setValidationError(null);
                setStableSizeDurationSeconds(event.target.value);
              }}
            />
            <small>
              0 表示不等待；大于 0 时发现阶段会按真实间隔重新观察文件。
            </small>
          </div>
        )}
        {step === 3 && (
          <div className="mf-files-drawer-panel">
            <h3>确认</h3>
            <p className="mf-files-drawer-helper">
              确认 ResourceLibrary 配置后再保存
            </p>
            <dl className="mf-files-drawer-summary">
              <div>
                <dt>名称</dt>
                <dd>{name || "未填写"}</dd>
              </div>
              <div>
                <dt>资源库 ID</dt>
                <dd>{resourceId || "未填写"}</dd>
              </div>
              <div>
                <dt>Storage</dt>
                <dd>{selectedStorageName}</dd>
              </div>
              <div>
                <dt>根路径</dt>
                <dd>{rootPath || "未填写"}</dd>
              </div>
              <div>
                <dt>状态</dt>
                <dd>{enabled ? "启用" : "停用"}</dd>
              </div>
            </dl>
            <p className="mf-files-drawer-note">
              保存会验证并激活这个
              ResourceLibrary。被拒绝时候选配置不会发布，Storage
              不会被修改；页面会说明当前 Active 状态和下一步操作。
            </p>
          </div>
        )}
      </ScrollRegion>
    </div>
  );
  const confirmation = handoff.confirmVisible ? (
    <FormDiscardConfirmation
      active={handoff.confirmActive}
      exiting={handoff.confirmExiting}
      continueLabel={handoff.continueLabel}
      discardLabel={handoff.discardLabel}
      onContinue={handoff.continueEditing}
      onDiscard={handoff.discardAndExit}
    />
  ) : null;
  return (
    <>
      <ModalCardShell
        layerRef={card.layerRef}
        closing={closing || handoff.formExiting}
        hidden={handoff.formHidden}
        inert={handoff.formInert}
        busy={saving || reading || verifying}
        title={title}
        titleId="mf-library-config-title"
        accessibleName={title}
        description={
          editing
            ? "编辑只提交当前读到的精确 Active 配置；被拒绝时旧 Active 与 Storage 内容均保持不变。"
            : "保存会验证并激活完整的 ResourceLibrary 配置；被拒绝时候选配置不会发布，Storage 内容不受影响。"
        }
        closeLabel={editing ? "关闭编辑资源库" : "关闭添加资源库"}
        closeDisabled={saving || closing}
        onRequestClose={requestClose}
        size="form"
        footer={
          verified !== null ? (
            <button
              type="button"
              className="mf-button mf-button-primary"
              onClick={requestClose}
              disabled={closing}
            >
              关闭
            </button>
          ) : (
            <>
              <button
                type="button"
                className="mf-button mf-button-secondary"
                onClick={requestClose}
                disabled={saving || closing}
              >
                取消
              </button>
              {formReady &&
                (step < 3 ? (
                  <button
                    type="button"
                    className="mf-button mf-button-primary"
                    onClick={goNext}
                    disabled={saving}
                  >
                    下一步
                  </button>
                ) : (
                  <button
                    type="button"
                    className="mf-button mf-button-primary"
                    onClick={save}
                    disabled={saving || recovery !== null}
                    aria-busy={saving}
                    title={
                      recovery === null
                        ? undefined
                        : "请先核对当前配置，再决定是否保存"
                    }
                  >
                    {saving ? "保存中…" : editing ? "保存并激活" : "保存"}
                  </button>
                ))}
            </>
          )
        }
      >
        {cardBody}
      </ModalCardShell>
      {confirmation}
    </>
  );
}

export function StorageFilesPage() {
  const token = useAuthToken();
  const account = useAuthAccount();
  const canPrepareOrganize =
    account === null || account.permissions.includes("submit_dry_run");
  const canChangeFiles =
    account === null || account.permissions.includes("execute_manual_organize");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const searchParams = useSearch({ strict: false }) as Record<string, unknown>;
  const initialBrowse = useMemo(() => readInitialBrowseState(), []);
  // The task-center-originated organizing journey keeps one bounded return
  // context.  Read it from the router's committed search, not a one-time
  // `window.location` snapshot: an ordinary sidebar Files click must clear
  // the visible return surface in the same route instead of leaving a stale
  // mount-time copy behind.  The helper re-validates every inner key.
  const operationsReturn = readOperationsReturnContext(searchParams);
  const [selectedLibraryId, setSelectedLibraryId] = useState(
    initialBrowse.requestedLibraryId,
  );
  const [path, setPath] = useState(initialBrowse.path);
  const [invalidPath, setInvalidPath] = useState(initialBrowse.invalidPath);
  const [cursor, setCursor] = useState<string | null>(null);
  const [cursorHistory, setCursorHistory] = useState<readonly string[]>([]);
  const [selectedFiles, setSelectedFiles] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [view, setView] = useState<FilesView>("list");
  // Presentation state lives above the directory read: a first uncached read
  // unmounts the browse body, but the operator's current-page order and column
  // widths stay for the same page session.
  const [filesSort, setFilesSort] = useState<FilesSortState | null>(null);
  const [filesColumnWidths, setFilesColumnWidths] =
    useState<FilesColumnWidths | null>(null);
  // The Add ResourceLibrary drawer is an operator-invoked action state only:
  // mount, re-entry, refresh and authentication recovery keep it closed.
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerInvokerId, setDrawerInvokerId] = useState<string | null>(null);
  const editDrawerInvokerRef = useRef<HTMLElement | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [editTargetId, setEditTargetId] = useState<string | null>(null);
  const [editReading, setEditReading] = useState(false);
  const [editReadError, setEditReadError] = useState<string | null>(null);
  // Fences a late explicit-Edit read after the card was closed or a different
  // intent started: a resolved projection can never reopen it or replace a
  // newer one.
  const editRequestRef = useRef(0);
  const drawerExit = useModalCardExit();
  const [editInitial, setEditInitial] = useState<
    SaveResourceLibraryOptions | undefined
  >();
  const [editStorages, setEditStorages] = useState<
    readonly SystemStorage[] | undefined
  >();
  const [editExpected, setEditExpected] = useState<
    | {
        readonly expectedRevisionId: string;
        readonly expectedVersion: number;
        readonly expectedDigest: string;
      }
    | undefined
  >();
  // Saves whose publication still needs an explicit read, keyed by their exact
  // entry (one Add slot, one per Edit).  An unconfirmed publication survives
  // closing the card, so reopening the same entry resumes the verification
  // instead of losing the submitted candidate, and an unrelated Save never
  // drops it.  A definite conflict is cleared on close because reopening an
  // Edit already reads the exact current projection.
  const [saveRecoveries, setSaveRecoveries] = useState<
    ReadonlyMap<string, PendingResourceLibrarySave>
  >(() => new Map());
  const saveRecoveriesRef =
    useRef<ReadonlyMap<string, PendingResourceLibrarySave>>(saveRecoveries);
  const [verifyReading, setVerifyReading] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verifiedNotice, setVerifiedNotice] = useState<string | null>(null);
  const [verified, setVerified] = useState<"published" | "unavailable" | null>(
    null,
  );
  // Fences a verification read that outlives its card/context.
  const verifyRequestRef = useRef(0);
  // The exact binding the operator's Edit form started from, so a published
  // binding change returns to the correct root even after a verification read.
  const editBaselineRef = useRef<{
    readonly storageId: string;
    readonly storagePath: string;
  } | null>(null);
  // A proven Tasks/run deep link pre-selects the exact local operation *and*
  // its exact originating library.  The browser hint only selects; the durable
  // read under that library's own authority still decides whether the operation
  // is readable and what it says.  Using the URL's proven identity (rather than
  // today's first enabled library) keeps the journey correct when the
  // originating library has since been disabled or removed.
  const [dialog, setDialog] = useState<FilesDialog>(() =>
    initialBrowse.requestedOperationTaskId === null
      ? null
      : {
          kind: "operations",
          ...(initialBrowse.requestedLibraryId === ""
            ? {}
            : { originId: initialBrowse.requestedLibraryId }),
        },
  );
  const [operationSelection, setOperationSelection] = useState<string | null>(
    initialBrowse.requestedOperationTaskId,
  );
  const [commandError, setCommandError] = useState<string | null>(null);
  const [commandResult, setCommandResult] =
    useState<DirectFileCommandResult | null>(null);
  const [pendingDelete, setPendingDelete] =
    useState<PendingDeleteAdmission | null>(null);
  const [deleteSessionAvailable, setDeleteSessionAvailable] = useState(true);
  const restoredDeleteSessionRef = useRef("");
  const [transferError, setTransferError] = useState<string | null>(null);
  // The durable identity of the admitted transfer the dialog follows; the
  // projection polling and lifecycle actions live inside the dialog.
  const [admittedTransferId, setAdmittedTransferId] = useState<string | null>(
    null,
  );
  const [editorStale, setEditorStale] = useState(false);
  const [editorSaved, setEditorSaved] = useState(false);
  const [removalError, setRemovalError] = useState<string | null>(null);
  const statusQuery = useQuery(systemStatusQueryOptions(token));
  const status = statusQuery.data;
  const libraries = useMemo(
    () => status?.resourceLibraries.filter((item) => item.enabled) ?? [],
    [status?.resourceLibraries],
  );
  const eligibleStorages = useMemo(
    () => status?.storages.filter((item) => item.enabled) ?? [],
    [status?.storages],
  );
  // Deterministic fallback: the URL-requested library when still enabled,
  // otherwise the first eligible library; never a hard-coded default id.
  const effectiveLibraryId = libraries.some(
    (item) => item.id === selectedLibraryId,
  )
    ? selectedLibraryId
    : (libraries[0]?.id ?? "");
  const activeLibrary =
    libraries.find((item) => item.id === effectiveLibraryId) ?? null;
  const activeLibraryId = activeLibrary?.id ?? "";
  useEffect(() => {
    if (token === null || activeLibraryId === "") return;
    const restoreKey = `${token}:${activeLibraryId}`;
    if (restoredDeleteSessionRef.current === restoreKey) return;
    restoredDeleteSessionRef.current = restoreKey;
    const saved = readDeleteAdmission("resource", activeLibraryId);
    const restore = window.setTimeout(() => {
      setPendingDelete(null);
      setCommandResult(null);
      setDeleteSessionAvailable(saved.available);
      if (!saved.available || saved.value === null) return;
      setPendingDelete({
        ...saved.value,
        libraryId: activeLibraryId,
        phase: "checking",
      });
      setCommandError("正在读取上次删除请求的持久状态；不会重新提交删除。");
      setDialog({ kind: "delete", paths: saved.value.paths });
    }, 0);
    return () => window.clearTimeout(restore);
  }, [activeLibraryId, token]);
  const effectivePath = invalidPath ? "" : path;
  const filesQuery = useQuery(
    storageFilesQueryOptions(
      token,
      {
        resourceLibraryId: activeLibraryId,
        path: effectivePath,
        cursor,
      },
      Boolean(status?.configurationActive && activeLibraryId && !invalidPath),
    ),
  );
  // Slice52 RO-3: distinguish the first library-information wait and the
  // first directory wait from everything faster. Each waiting branch below is
  // revealed only when that exact read stays slow; fast or cached returns show
  // the ready content directly. Error branches are excluded so a failure is
  // never delayed behind the reveal window.
  const statusAwaiting = statusQuery.data === undefined && !statusQuery.isError;
  const showStatusWait = useReadReveal(statusAwaiting);
  const filesAwaiting =
    statusQuery.data !== undefined &&
    filesQuery.data === undefined &&
    !filesQuery.isError;
  const showFilesWait = useReadReveal(filesAwaiting);

  /**
   * Slice53 RO-1: an admitted Files selection opens the one centered
   * preparation/review/confirmation card over this unchanged Files background
   * (library, directory, selection and scroll position stay mounted) instead
   * of leaving for the legacy full page. A refused admission never opens the
   * card: it stays an inline Files failure with the selection intact for an
   * explicit retry.
   */
  const [organizeSession, setOrganizeSession] =
    useState<ManualOrganizeDialogSession | null>(readOrganizeSessionSearch);
  const [organizeRun, setOrganizeRun] = useState(readFilesRun);
  const [runControls, setRunControls] = useState<
    ReadonlyMap<string, RunControlSession>
  >(new Map());
  const organizeRunQuery = useQuery(
    runOverviewQueryOptions(
      token,
      organizeSession === null ? (organizeRun?.id ?? "") : "",
    ),
  );
  const openOrganizeDialog = (session: ManualOrganizeDialogSession) => {
    setOrganizeSession(session);
    if (session.phase === "admitted") {
      updateOrganizeRouteState(session.discoveryId);
    }
  };
  const closeOrganizeDialog = () => {
    setOrganizeSession(null);
    // Closing never cancels the durable admission; it only stops this URL
    // from re-opening the card, so a refresh cannot resurrect a discarded one.
    updateOrganizeRouteState(null);
  };
  /** Swap the card, not the Files route or the mounted directory. */
  const showOrganizeRun = (taskId: string) => {
    updateFilesRunRoute(taskId);
    setOrganizeRun({
      id: taskId,
      detail: readRunDetailState({}),
      handoff: true,
    });
    setOrganizeSession(null);
  };
  const closeOrganizeRun = () => {
    updateFilesRunRoute(null);
    setOrganizeRun(null);
    void filesQuery.refetch();
  };

  const organizeMutation = useMutation({
    mutationFn: async ({
      libraryId,
      paths,
    }: {
      readonly libraryId: string;
      readonly paths: readonly string[];
      readonly returnPath: string;
      readonly discovery: boolean;
    }) => {
      if (paths.length === 0) {
        throw new Error("请选择至少一个可整理的文件夹或文件。");
      }
      // Single, multiple, folder and mixed selections all enter the one
      // in-context creation workspace.  The backend admits one durable
      // preparation, and the resident Worker performs the bounded
      // metadata-only walk plus the complete analysis before linking the
      // exact zero-mutation plan summary.  Nothing is executed here.
      //
      // The caller generates its own identity for this exact request *before*
      // submitting.  The backend resolves the immutable Active pin at
      // admission time, so a pin this page rendered earlier cannot prove
      // which admission the POST became: a successor activation legally
      // admits the same relative scope under a new pin, and an equivalent
      // older open admission can exist under the rendered pin.  The echoed
      // request identity is the genuine proof a lost response reconciles
      // against.
      const requestId = newRequestId();
      const admitted = await submitFilesDiscovery(token, {
        resourceLibraryId: libraryId,
        paths,
        autoPrepare: true,
        ...(requestId === null ? {} : { requestId }),
      });
      if (!admitted.ok) {
        const message = discoveryAdmissionFailureMessage(
          admitted.code,
          admitted.reason,
        );
        if (
          admitted.status === 0 ||
          admitted.status >= 500 ||
          admitted.code === "malformed_response"
        ) {
          // The response was lost, but the admission may already be
          // durable. Reconcile first: locate the durable record this exact
          // request created instead of ever resubmitting a duplicate
          // admission.  Without a client identity there is no proof at all,
          // so the honest unresolved state stands rather than a guess.
          // Reconcile by *this* request's own durable identity, on this library's
          // own bounded work read.  The rendered Storage/pin binding is
          // deliberately not used as proof: a successor activation legitimately
          // re-admits the same relative scope under a different pin, so
          // navigating there would present another live source context as the
          // recovered request.  Nothing here resubmits.
          if (requestId === null) throw new Error(message);
          return { kind: "unknown" as const, libraryId, paths, requestId };
        }
        throw new Error(message);
      }
      return { kind: "discovery" as const, id: admitted.discoveryId };
    },
    onSuccess: (admitted) => {
      setPreviewError(null);
      if (admitted.kind === "unknown") {
        setOrganizeSession({
          phase: "submitting",
          resourceLibraryId: admitted.libraryId,
          paths: admitted.paths,
          requestId: admitted.requestId,
        });
        return;
      }
      // Slice53: the durable discovery opens the preparation card on this
      // same page; browsing, selection and scroll position stay untouched.
      // Its identity also enters this route's URL, so a reload or a reconnect
      // reopens exactly this preparation instead of admitting a duplicate.
      openOrganizeDialog({ phase: "admitted", discoveryId: admitted.id });
    },
    onError: (error) => {
      closeOrganizeDialog();
      setPreviewError(
        error instanceof Error
          ? error.message
          : "无法创建整理准备，请刷新后重试",
      );
    },
  });

  const resetBrowseState = () => {
    setSelectedFiles(new Set());
    setPreviewError(null);
    setCursor(null);
    setCursorHistory([]);
  };

  // The refresh boundary.  A refresh drops the selection and repeats only the
  // bounded live read: the refreshed read is the sole authority for the visible
  // entries.  The selected ResourceLibrary and current directory path are
  // deliberately preserved, so a still-valid context stays where the operator
  // was.
  const refreshBrowse = (refetch: () => void) => {
    setSelectedFiles(new Set());
    refetch();
  };

  // A requested selection that no longer resolves is explained and
  // deterministically re-pointed at a current eligible library entirely by
  // render-time derivation; no lifecycle effect mutates the selection.
  const libraryNotice = useMemo(() => {
    if (
      status?.configurationActive !== true ||
      initialBrowse.requestedLibraryId === "" ||
      libraries.length === 0 ||
      libraries.some((item) => item.id === initialBrowse.requestedLibraryId)
    ) {
      return null;
    }
    return `资源库“${initialBrowse.requestedLibraryId}”不可用或已停用，已切换到“${libraries[0]?.name ?? libraries[0]?.id ?? ""}”。`;
  }, [
    status?.configurationActive,
    initialBrowse.requestedLibraryId,
    libraries,
  ]);

  const openPath = (nextPath: string) => {
    if (!isSafeRelativePath(nextPath)) {
      setInvalidPath(true);
      setPath("");
      resetBrowseState();
      return;
    }
    setInvalidPath(false);
    setPath(nextPath);
    resetBrowseState();
  };

  const changeLibrary = (id: string) => {
    setSelectedLibraryId(id);
    setInvalidPath(false);
    setPath("");
    resetBrowseState();
    updateLibraryRouteState(id);
  };

  const updateSaveRecovery = (
    editing: boolean,
    libraryId: string,
    next: PendingResourceLibrarySave | null,
  ) => {
    const key = resourceLibrarySaveKey(editing, libraryId);
    const current = saveRecoveriesRef.current;
    if ((current.get(key) ?? null) === next) return;
    const map = new Map(current);
    if (next === null) map.delete(key);
    else map.set(key, next);
    saveRecoveriesRef.current = map;
    setSaveRecoveries(map);
  };

  const resetRecoveryPresentation = () => {
    verifyRequestRef.current += 1;
    setVerifyReading(false);
    setVerifyError(null);
    setVerifiedNotice(null);
    setVerified(null);
  };

  const openDrawer = (invokerId: string) => {
    editRequestRef.current += 1;
    resetRecoveryPresentation();
    setDrawerInvokerId(invokerId);
    setSaveError(null);
    setSaveNotice(null);
    setEditTargetId(null);
    setEditReading(false);
    setEditReadError(null);
    setEditStorages(undefined);
    setEditExpected(undefined);
    editBaselineRef.current = null;
    // An unconfirmed Add resumes its exact submitted candidate; reopening the
    // Add entry never presents a blank form as if nothing was pending.
    const retained = saveRecoveriesRef.current.get("add") ?? null;
    setEditInitial(retained?.candidate);
    setDrawerOpen(true);
  };

  /** Immediate close: clears intent and returns focus to the invoking control. */
  const closeDrawer = () => {
    editRequestRef.current += 1;
    resetRecoveryPresentation();
    setSaveError(null);
    setEditTargetId(null);
    setEditReading(false);
    setEditReadError(null);
    setEditInitial(undefined);
    setEditStorages(undefined);
    setEditExpected(undefined);
    editBaselineRef.current = null;
    setDrawerOpen(false);
    // An unconfirmed Save stays retained for its verification; a definite
    // conflict is re-read by the next explicit Edit.
    const closingRecovery =
      editTargetId === null
        ? (saveRecoveriesRef.current.get("add") ?? null)
        : (saveRecoveriesRef.current.get(`edit:${editTargetId}`) ?? null);
    if (closingRecovery?.mode === "conflict") {
      updateSaveRecovery(editTargetId !== null, editTargetId ?? "", null);
    }
    if (drawerInvokerId !== null) {
      document.getElementById(drawerInvokerId)?.focus();
    } else {
      editDrawerInvokerRef.current?.focus();
    }
    editDrawerInvokerRef.current = null;
  };

  /** Every close gesture plays the shared card exit before unmounting. */
  const beginDrawerClose = () => drawerExit.beginClose(closeDrawer);

  const applyPublishedLibraryState = (
    model: {
      readonly id: string;
      readonly name: string;
      readonly enabled: boolean;
    },
    candidate: SaveResourceLibraryOptions,
    baseline: {
      readonly storageId: string;
      readonly storagePath: string;
    } | null,
  ) => {
    const savedId = model.enabled ? model.id : "";
    setSelectedLibraryId(savedId);
    setInvalidPath(false);
    const bindingChanged =
      baseline !== null &&
      (baseline.storageId !== candidate.storageId ||
        baseline.storagePath !== candidate.storagePath);
    const nextPath = model.enabled && !bindingChanged ? path : "";
    setPath(nextPath);
    resetBrowseState();
    updateLibraryRouteState(savedId);
    updateDirectoryRouteState(nextPath);
    setSaveNotice(
      model.enabled
        ? null
        : `资源库“${model.name}”已保存，但当前为停用状态：不会出现在文件列表中，也无法浏览其中的文件；Storage 中的文件未被改动。可在配置页面启用后再来浏览。`,
    );
    void queryClient.invalidateQueries({ queryKey: ["system-status"] });
    void queryClient.invalidateQueries({ queryKey: ["storage-files"] });
  };

  const saveLibraryMutation = useMutation({
    mutationFn: (candidate: SaveResourceLibraryOptions) =>
      editTargetId !== null &&
      editExpected !== undefined &&
      editTargetId === candidate.resourceLibraryId
        ? editResourceLibrary(token, { ...candidate, ...editExpected })
        : saveResourceLibrary(token, candidate),
    retry: false,
    onSuccess: (result, candidate) => {
      if (!result.ok) {
        const failure = resourceLibrarySaveFailure(
          result.code,
          result.details,
          result.status,
        );
        if (failure.outcome === "definite") {
          setSaveError(failure.message);
        } else {
          setSaveError(null);
          updateSaveRecovery(
            editTargetId !== null,
            candidate.resourceLibraryId,
            {
              mode: failure.outcome,
              message: failure.message,
              candidate,
              editing: editTargetId !== null,
              baseline: editBaselineRef.current,
              storages:
                editTargetId === null ? eligibleStorages : (editStorages ?? []),
            },
          );
        }
        if (failure.refreshAuthoritativeState) {
          void queryClient.invalidateQueries({ queryKey: ["system-status"] });
          void queryClient.invalidateQueries({ queryKey: ["storage-files"] });
        }
        return;
      }
      setSaveError(null);
      const wasEditing = editTargetId !== null;
      updateSaveRecovery(wasEditing, result.model.id, null);
      const editInvoker = editDrawerInvokerRef.current;
      applyPublishedLibraryState(
        result.model,
        candidate,
        editBaselineRef.current,
      );
      // A successful Save also returns through the shared exit; the handoff
      // for a disabled library focuses the existing enable entry once the card
      // has finished leaving, never behind the still-open card.
      drawerExit.beginClose(() => {
        closeDrawer();
        if (!wasEditing) return;
        requestAnimationFrame(() => {
          if (result.model.enabled && editInvoker?.isConnected) return;
          document
            .getElementById("mf-resource-library-enable-handoff")
            ?.focus();
        });
      });
    },
    onError: (_error, candidate) => {
      setSaveError(null);
      updateSaveRecovery(editTargetId !== null, candidate.resourceLibraryId, {
        mode: "unknown",
        message:
          "响应没有送达或无法解读，候选资源库可能已经发布。系统不会自动重发；请核对当前 Active 中的实际配置后再决定下一步。",
        candidate,
        editing: editTargetId !== null,
        baseline: editBaselineRef.current,
        storages:
          editTargetId === null ? eligibleStorages : (editStorages ?? []),
      });
      void queryClient.invalidateQueries({ queryKey: ["system-status"] });
      void queryClient.invalidateQueries({ queryKey: ["storage-files"] });
    },
  });

  // Explicit verification of one Save: read the same exact Active projection an
  // Edit uses, then state only what that read proves.  It never resends Save,
  // never replaces the retained candidate and never asserts that "current value
  // is equal" proves the original command's history.
  const verifySaveRecovery = async () => {
    const recovery =
      editTargetId === null
        ? (saveRecoveriesRef.current.get("add") ?? null)
        : (saveRecoveriesRef.current.get(`edit:${editTargetId}`) ?? null);
    if (recovery === null || verifyReading) return;
    const requestId = ++verifyRequestRef.current;
    const key = resourceLibrarySaveKey(
      recovery.editing,
      recovery.candidate.resourceLibraryId,
    );
    setVerifyReading(true);
    setVerifyError(null);
    const result = await fetchResourceLibraryEdit(
      token,
      recovery.candidate.resourceLibraryId,
    );
    if (verifyRequestRef.current !== requestId) return;
    if (saveRecoveriesRef.current.get(key) !== recovery) return;
    setVerifyReading(false);
    if (!result.ok) {
      if (result.code === "resource_library_not_found") {
        updateSaveRecovery(
          recovery.editing,
          recovery.candidate.resourceLibraryId,
          null,
        );
        if (recovery.editing) {
          setVerifiedNotice(
            "已核对：该资源库不在当前 Active 中；你的输入已保留。请关闭卡片并刷新资源库列表。",
          );
          setVerified("unavailable");
          return;
        }
        setVerifiedNotice(
          "已核对：当前 Active 中没有该资源库 ID。你的输入已保留，可明确再次保存。",
        );
        return;
      }
      setVerifyError(
        "无法核对当前配置：读取未成功，本次保存结果仍未确认。你的输入和待核对状态已保留，请稍后再次核对。",
      );
      return;
    }
    const current = result.model.library;
    if (resourceLibraryCandidateMatches(recovery.candidate, current)) {
      updateSaveRecovery(
        recovery.editing,
        recovery.candidate.resourceLibraryId,
        null,
      );
      setVerifiedNotice(
        `已核对：当前 Active 中的资源库已是本次提交的配置（${describeResourceLibrary(current, result.model.storages)}）。${recovery.mode === "unknown" ? "原请求结果仍未确认。" : ""}当前配置无需再次保存；关闭卡片即可继续。`,
      );
      setVerified("published");
      applyPublishedLibraryState(
        {
          id: current.resourceLibraryId,
          name: current.name,
          enabled: current.enabled,
        },
        recovery.candidate,
        recovery.baseline,
      );
      return;
    }
    updateSaveRecovery(
      recovery.editing,
      recovery.candidate.resourceLibraryId,
      null,
    );
    setVerifiedNotice(
      `已核对当前 Active：${describeResourceLibrary(current, result.model.storages)}。它与本次提交不同；你的输入已保留。如要继续，请明确保存：它会以刚核对到的 Active 版本为基准。`,
    );
    if (recovery.editing) {
      setEditExpected({
        expectedRevisionId: result.model.activeRevisionId,
        expectedVersion: result.model.activeVersion,
        expectedDigest: result.model.activeDigest,
      });
    }
  };

  const openResourceLibraryEdit = async (id: string) => {
    const requestId = ++editRequestRef.current;
    editDrawerInvokerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setDrawerInvokerId(null);
    resetRecoveryPresentation();
    setSaveError(null);
    setSaveNotice(null);
    setEditTargetId(id);
    setEditReadError(null);
    setEditInitial(undefined);
    setEditStorages(undefined);
    setEditExpected(undefined);
    editBaselineRef.current = null;
    setDrawerOpen(true);
    const retained = saveRecoveriesRef.current.get(`edit:${id}`) ?? null;
    if (retained !== null) {
      // Resume the retained submission itself: the exact candidate and its
      // Storage options reappear, no projection read re-seeds the form and no
      // Save is resent.
      setEditReading(false);
      setEditInitial(retained.candidate);
      setEditStorages(retained.storages);
      editBaselineRef.current = retained.baseline;
      return;
    }
    setEditReading(true);
    const result = await fetchResourceLibraryEdit(token, id);
    if (editRequestRef.current !== requestId) return;
    setEditReading(false);
    if (!result.ok) {
      setEditReadError(
        result.code === "transport_unavailable"
          ? "无法读取资源库编辑信息，结果未知且未自动重试。没有提交任何更改。请重新读取；若仍失败，请检查连接并刷新 Active 状态。"
          : "无法读取资源库编辑信息，未执行任何更改。请重新读取；若仍失败，请刷新 Active 状态、确认权限和资源库状态。",
      );
      return;
    }
    if (
      !result.model.storages.some(
        (storage) => storage.id === result.model.library.storageId,
      )
    ) {
      setEditReadError(
        "当前 Active 资源库绑定的 Storage 无法在编辑表单中表示，未执行任何更改。请刷新或修复 Active 配置后重新读取。",
      );
      return;
    }
    setEditInitial(result.model.library);
    setEditStorages(result.model.storages);
    editBaselineRef.current = {
      storageId: result.model.library.storageId,
      storagePath: result.model.library.storagePath,
    };
    setEditExpected({
      expectedRevisionId: result.model.activeRevisionId,
      expectedVersion: result.model.activeVersion,
      expectedDigest: result.model.activeDigest,
    });
  };

  // Rename/Delete success must clear or remap exactly the affected selection;
  // unrelated sibling selections stay independent.
  const pruneAffectedBrowseState = useCallback(
    (
      removedPaths: readonly string[],
      renameRemap: { readonly from: string; readonly to: string } | null,
    ) => {
      if (renameRemap !== null) {
        const { from, to } = renameRemap;
        setSelectedFiles((current) => {
          if (!current.has(from)) return current;
          const next = new Set(current);
          next.delete(from);
          next.add(to);
          return next;
        });
        return;
      }
      if (removedPaths.length === 0) return;
      const isRemoved = (value: string) =>
        removedPaths.some(
          (path) => value === path || value.startsWith(path + "/"),
        );
      setSelectedFiles((current) => {
        const next = new Set([...current].filter((path) => !isRemoved(path)));
        return next.size === current.size ? current : next;
      });
    },
    [setSelectedFiles],
  );

  const commandMutation = useMutation({
    mutationFn: ({ options }: { readonly options: DirectFileCommandOptions }) =>
      submitDirectFileCommand(token, activeLibraryId, options),
    retry: false,
    onSuccess: (result, variables) => {
      if (!result.ok) {
        if (variables.options.operation === "delete") {
          const requestId = variables.options.requestId;
          const unknown =
            result.status === 0 ||
            result.status >= 500 ||
            result.code === "malformed_response";
          if (requestId !== undefined && unknown) {
            setPendingDelete((current) =>
              current !== null && current.requestId === requestId
                ? { ...current, phase: "checking" }
                : current,
            );
            setCommandError(
              "删除请求响应未确认；正在读取同一请求的持久状态。不会新建另一个删除请求。",
            );
            return;
          }
          if (requestId !== undefined) {
            clearDeleteAdmission("resource", activeLibraryId);
            setPendingDelete(null);
          }
        }
        if (
          result.code === "files_direct_stale_content" &&
          dialog?.kind === "editor"
        ) {
          // A stale save keeps the local edits and explicitly enters the
          // reloadable editor state instead of a generic failure.
          setCommandError(
            directFileCommandFailure(result.code, result.details),
          );
          setEditorStale(true);
          return;
        }
        setCommandError(directFileCommandFailure(result.code, result.details));
        return;
      }
      setCommandResult(result.model);
      const knownEffectFailed =
        result.model.status === "FAILED" ||
        result.model.durableState === "mutation_effect_uncertain";
      if (variables.options.operation === "delete") {
        const requestId = variables.options.requestId;
        if (requestId !== undefined && result.model.taskId !== requestId) {
          setCommandResult(null);
          setPendingDelete((current) =>
            current !== null && current.requestId === requestId
              ? { ...current, phase: "checking" }
              : current,
          );
          setCommandError(
            "删除受理响应与原请求不匹配；正在读取原请求状态，没有重发删除。",
          );
          return;
        }
        // Admission is durable but has no Storage effect yet. The status
        // query owns final refresh/pruning after the Worker records terminal
        // per-item outcomes.
        setPendingDelete((current) =>
          current !== null && current.requestId === requestId
            ? { ...current, phase: "admitted" }
            : current,
        );
        setCommandError(null);
        return;
      }
      if (knownEffectFailed) {
        setCommandError(
          directFileCommandFailure(result.model.errorCategory ?? "", {
            durableState: result.model.durableState,
          }),
        );
        return;
      }
      setCommandError(null);
      void queryClient.invalidateQueries({ queryKey: ["storage-files"] });
      void queryClient.invalidateQueries({ queryKey: ["system-status"] });
      if (dialog?.kind === "editor") {
        setEditorStale(false);
        if (variables.options.operation === "save_text") {
          // The exact saved version is now authoritative: refresh the editor
          // evidence so the next Save submits the current version, and keep
          // the editor open for consecutive saves.
          setEditorSaved(true);
          void queryClient
            .refetchQueries({
              queryKey: ["files-text", activeLibraryId, dialog.path],
              exact: true,
            })
            .then(() => {
              const refreshed = queryClient.getQueryData<{
                readonly ok: boolean;
              }>(["files-text", activeLibraryId, dialog.path]);
              if (!refreshed || !refreshed.ok) {
                // Without fresh evidence the next Save would fail stale;
                // surface the explicit reload path instead.
                setEditorStale(true);
                setEditorSaved(false);
              }
            });
          return;
        }
      }
      if (dialog?.kind === "delete") {
        // Keep the impact dialog open: it now shows the durable per-item
        // outcome and recovery path.
        return;
      }
      if (dialog?.kind === "rename") {
        // Remap the renamed path so no stale selection survives.
        const renamePath =
          variables.options.operation === "rename"
            ? variables.options.path
            : null;
        const renameTarget =
          variables.options.operation === "rename"
            ? (result.model.target ?? variables.options.path)
            : null;
        if (renamePath !== null && renameTarget !== null) {
          pruneAffectedBrowseState([], { from: renamePath, to: renameTarget });
        }
      }
      const createdFile =
        dialog?.kind === "create_text" && result.model.target
          ? {
              path: result.model.target,
              name: result.model.target.split("/").pop() ?? result.model.target,
            }
          : null;
      setDialog(null);
      if (createdFile !== null) {
        setDialog({ kind: "editor", path: createdFile.path });
      }
    },
    onError: (_error, variables) => {
      if (variables.options.operation === "delete") {
        const requestId = variables.options.requestId;
        setPendingDelete((current) =>
          current !== null && current.requestId === requestId
            ? { ...current, phase: "checking" }
            : current,
        );
        setCommandError(
          "删除请求响应未确认；正在读取同一请求的持久状态。不会新建另一个删除请求。",
        );
        return;
      }
      setCommandError(
        "命令结果未知，未自动重试；请刷新目录核实当前状态后再决定下一步。",
      );
    },
  });

  const editorPath = dialog?.kind === "editor" ? dialog.path : null;
  const editorQuery = useQuery({
    queryKey: ["files-text", activeLibraryId, editorPath],
    queryFn: () => {
      if (editorPath === null) throw new Error("unreachable");
      return fetchTextFile(token, activeLibraryId, editorPath);
    },
    enabled: editorPath !== null && token !== null,
    retry: false,
  });
  const editorState: TextEditorState = {
    loading: editorQuery.isFetching,
    loadError:
      editorQuery.data !== undefined && !editorQuery.data.ok
        ? directFileCommandFailure(editorQuery.data.code)
        : null,
    document:
      editorQuery.data !== undefined && editorQuery.data.ok
        ? editorQuery.data.model
        : null,
    saveError:
      dialog?.kind === "editor"
        ? (commandError ??
          (commandResult !== null &&
          commandResult.status !== "SUCCESS" &&
          commandResult.status !== "PARTIAL"
            ? directFileCommandFailure(commandResult.errorCategory ?? "", {
                durableState: commandResult.durableState,
              })
            : null))
        : null,
    stale: editorStale,
    saved: editorSaved,
  };

  const deletePaths =
    dialog?.kind === "delete" &&
    pendingDelete === null &&
    commandResult?.operation !== "delete"
      ? dialog.paths
      : null;
  const deletePathsKey = deletePaths === null ? "" : deletePaths.join("\n");
  const impactQuery = useQuery({
    queryKey: ["files-delete-impact", activeLibraryId, deletePathsKey],
    queryFn: () => {
      if (deletePaths === null) throw new Error("unreachable");
      return fetchDeleteImpact(token, activeLibraryId, deletePaths);
    },
    enabled: deletePaths !== null && token !== null,
    retry: false,
  });
  const deleteTaskId =
    pendingDelete?.libraryId === activeLibraryId
      ? pendingDelete.requestId
      : null;
  const deleteStatusQuery = useQuery({
    queryKey: ["files-delete-status", activeLibraryId, deleteTaskId],
    queryFn: () => {
      if (deleteTaskId === null) throw new Error("unreachable");
      return fetchDeleteStatus(token, activeLibraryId, deleteTaskId);
    },
    enabled:
      deleteTaskId !== null &&
      pendingDelete?.phase !== "submitting" &&
      token !== null,
    refetchInterval: (query) =>
      query.state.data?.ok && query.state.data.model.terminal === true
        ? false
        : query.state.data?.ok
          ? 1_000
          : false,
    retry: false,
  });
  const deleteStatusModel =
    deleteStatusQuery.data?.ok === true ? deleteStatusQuery.data.model : null;
  const deleteStatusError =
    pendingDelete === null &&
    deleteStatusQuery.data !== undefined &&
    !deleteStatusQuery.data.ok
      ? directFileCommandFailure(deleteStatusQuery.data.code)
      : null;
  useEffect(() => {
    if (pendingDelete === null || pendingDelete.libraryId !== activeLibraryId)
      return;
    if (pendingDelete.phase === "submitting" || deleteStatusQuery.isFetching)
      return;
    const readback = deleteStatusQuery.data;
    if (readback === undefined) return;
    const update = window.setTimeout(() => {
      if (readback.ok) {
        setPendingDelete((current) =>
          current !== null && current.requestId === pendingDelete.requestId
            ? current.phase === "admitted"
              ? current
              : { ...current, phase: "admitted" }
            : current,
        );
        setCommandResult(readback.model);
        setCommandError(null);
        return;
      }
      if (
        readback.status === 404 ||
        readback.code === "files_direct_delete_not_found"
      ) {
        setPendingDelete((current) =>
          current !== null && current.requestId === pendingDelete.requestId
            ? current.phase === "not_found"
              ? current
              : { ...current, phase: "not_found" }
            : current,
        );
        setCommandError(
          "按原请求尚未读到持久 Task。此读取不证明原请求没有完成；可再次核对，或使用原确认范围和同一请求安全续交。",
        );
        return;
      }
      setPendingDelete((current) =>
        current !== null && current.requestId === pendingDelete.requestId
          ? current.phase === "unavailable"
            ? current
            : { ...current, phase: "unavailable" }
          : current,
      );
      setCommandError(
        "暂时无法读取删除请求状态。保留原确认范围；恢复读取前不会允许新建删除请求。",
      );
    }, 0);
    return () => window.clearTimeout(update);
  }, [
    activeLibraryId,
    deleteStatusQuery.data,
    deleteStatusQuery.isFetching,
    pendingDelete,
    queryClient,
  ]);
  useEffect(() => {
    if (deleteStatusModel?.terminal !== true) return;
    const completion = window.setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: ["storage-files"] });
      void queryClient.invalidateQueries({ queryKey: ["system-status"] });
      const deletedTargets = (deleteStatusModel.knownEffects ?? [])
        .filter((effect) => effect.effect === "deleted")
        .map((effect) => effect.path);
      pruneAffectedBrowseState(deletedTargets, null);
      setCommandResult(deleteStatusModel);
      setCommandError(
        (deleteStatusModel.failedItems ?? 0) > 0 ||
          deleteStatusModel.durableState === "mutation_effect_uncertain"
          ? "部分项目失败或结果待核实；未自动重试。刷新目录并检查逐项结果后，再明确选择剩余操作。"
          : null,
      );
      clearDeleteAdmission("resource", activeLibraryId);
      setPendingDelete(null);
    }, 0);
    return () => window.clearTimeout(completion);
  }, [
    activeLibraryId,
    deleteStatusModel,
    pruneAffectedBrowseState,
    queryClient,
  ]);

  const checkPendingDelete = () => {
    if (pendingDelete === null) return;
    setPendingDelete({ ...pendingDelete, phase: "checking" });
    setCommandError("正在读取原删除请求的持久状态；不会重新提交删除。");
    void deleteStatusQuery.refetch();
  };

  const continuePendingDelete = () => {
    if (
      pendingDelete === null ||
      pendingDelete.libraryId !== activeLibraryId ||
      pendingDelete.phase !== "not_found"
    ) {
      return;
    }
    setPendingDelete({ ...pendingDelete, phase: "submitting" });
    setCommandResult(null);
    setCommandError(null);
    commandMutation.mutate({
      options: {
        operation: "delete",
        paths: pendingDelete.paths,
        confirmationDigest: pendingDelete.confirmationDigest,
        requestId: pendingDelete.requestId,
      },
    });
  };

  const confirmDelete = (
    paths: readonly string[],
    confirmationDigest: string,
  ) => {
    if (pendingDelete !== null) {
      if (pendingDelete.libraryId === activeLibraryId) {
        setDialog({ kind: "delete", paths: pendingDelete.paths });
        void deleteStatusQuery.refetch();
      }
      return;
    }
    if (!deleteSessionAvailable) {
      setCommandError(
        "浏览器会话无法保存删除请求核对记录；未发送删除。请重新连接或使用可用的浏览器会话存储后再试。",
      );
      return;
    }
    const requestId = newDeleteRequestId();
    if (requestId === null) {
      setCommandError(
        "无法生成删除请求核对记录；未发送删除。请刷新页面后重试。",
      );
      return;
    }
    const saved: SavedDeleteAdmission = {
      requestId,
      paths,
      confirmationDigest,
    };
    if (!saveDeleteAdmission("resource", activeLibraryId, saved)) {
      setDeleteSessionAvailable(false);
      setCommandError(
        "无法保存删除请求核对记录；未发送删除。请检查浏览器会话存储后重试。",
      );
      return;
    }
    setPendingDelete({
      ...saved,
      libraryId: activeLibraryId,
      phase: "submitting",
    });
    setCommandResult(null);
    setCommandError(null);
    commandMutation.mutate({
      options: { operation: "delete", paths, confirmationDigest, requestId },
    });
  };

  const openDeleteDialog = (paths: readonly string[]) => {
    setCommandError(null);
    if (pendingDelete?.libraryId === activeLibraryId) {
      setDialog({ kind: "delete", paths: pendingDelete.paths });
      void deleteStatusQuery.refetch();
      return;
    }
    setCommandResult(null);
    setDialog({ kind: "delete", paths });
  };

  // The Rename command must return the version evidence the backend issues for
  // this exact entry, so the dialog loads it before the operator can submit.
  const renamePath = dialog?.kind === "rename" ? dialog.path : null;
  const renameEvidenceQuery = useQuery({
    queryKey: ["files-rename-evidence", activeLibraryId, renamePath],
    queryFn: () => {
      if (renamePath === null) throw new Error("unreachable");
      return fetchRenameEvidence(token, activeLibraryId, renamePath);
    },
    enabled: renamePath !== null && token !== null,
    retry: false,
  });
  const renameEvidence =
    renameEvidenceQuery.data !== undefined && renameEvidenceQuery.data.ok
      ? renameEvidenceQuery.data.model
      : null;

  const transferMutation = useMutation({
    mutationFn: (input: {
      readonly operation: "copy" | "move";
      readonly paths: readonly string[];
      readonly destinationResourceLibraryId: string;
      readonly destinationDirectory: string;
      readonly conflictMode: TransferConflictMode;
      readonly manifestDigest: string;
    }) =>
      submitTransfer(token, activeLibraryId, {
        operation: input.operation,
        paths: input.paths,
        destinationResourceLibraryId: input.destinationResourceLibraryId,
        destinationDirectory: input.destinationDirectory,
        conflictMode: input.conflictMode,
        manifestDigest: input.manifestDigest,
      }),
    retry: false,
    onSuccess: (result) => {
      if (!result.ok) {
        setTransferError(
          transferFailureMessage(result.code, {
            durableState: result.details?.durableState,
          }),
        );
        return;
      }
      setTransferError(null);
      // Admission only: the response is the durable queued identity.  The
      // dialog follows the bounded projection from here; live source and
      // destination truth is refreshed when the terminal projection arrives.
      setAdmittedTransferId(result.model.taskId);
    },
    onError: () => {
      setTransferError(
        "传输结果未知，未自动重试；请刷新来源与目标目录核实当前状态后再决定下一步。",
      );
      void queryClient.invalidateQueries({ queryKey: ["storage-files"] });
    },
  });

  // Terminal projection: refresh authoritative source/destination truth and
  // prune only selection whose physical truth changed.  A Copy leaves the
  // source present, so only a Move whose known effect proves the source no
  // longer exists may prune the selection; skipped, partial and uncertain
  // sources keep their selection.
  const handleTransferTerminal = useCallback(
    (projection: TransferProjectionModel) => {
      void queryClient.invalidateQueries({ queryKey: ["storage-files"] });
      void queryClient.invalidateQueries({ queryKey: ["system-status"] });
      if (
        projection.operation === "move" &&
        (projection.status === "SUCCESS" || projection.status === "PARTIAL")
      ) {
        const removed = projection.knownEffects
          .filter((effect) => effect.effect === "transferred")
          .map((effect) => effect.path);
        pruneAffectedBrowseState(removed, null);
      }
    },
    [queryClient, pruneAffectedBrowseState],
  );

  const removalTargetId = dialog?.kind === "remove_library" ? dialog.id : null;
  const removalPreviewQuery = useQuery({
    queryKey: ["resource-library-removal", removalTargetId],
    queryFn: () => {
      if (removalTargetId === null) throw new Error("unreachable");
      return fetchResourceLibraryRemovalPreview(token, removalTargetId);
    },
    enabled: removalTargetId !== null && token !== null,
    retry: false,
  });
  const removalPreview: RemovalPreviewModel | null =
    removalPreviewQuery.data !== undefined && removalPreviewQuery.data.ok
      ? removalPreviewQuery.data.model
      : null;

  const removalMutation = useMutation({
    mutationFn: (input: {
      readonly id: string;
      readonly expected: {
        readonly revisionId: string;
        readonly version: number;
        readonly digest: string;
        readonly libraryId: string;
      };
    }) => removeResourceLibrary(token, input.id, input.expected),
    retry: false,
    onSuccess: (result) => {
      if (!result.ok) {
        setRemovalError(removalFailureMessage(result.code, result.details));
        if (
          result.code === "resource_library_removal_stale" ||
          result.code === "configuration_conflict" ||
          result.code === "configuration_version_conflict"
        ) {
          // The confirmation context stays open; re-read the preview from the
          // new Active so the operator can re-review and confirm again.
          void queryClient.invalidateQueries({
            queryKey: ["resource-library-removal", removalTargetId],
          });
        }
        if (result.status >= 500 || result.code === "transport_unavailable") {
          void queryClient.invalidateQueries({ queryKey: ["system-status"] });
        }
        return;
      }
      setRemovalError(null);
      setDialog(null);
      setSelectedLibraryId("");
      setInvalidPath(false);
      setPath("");
      resetBrowseState();
      updateLibraryRouteState("");
      void queryClient.invalidateQueries({ queryKey: ["system-status"] });
      void queryClient.invalidateQueries({ queryKey: ["storage-files"] });
    },
    onError: () => {
      setRemovalError(
        "删除结果未知，未自动重试；该资源库配置可能仍存在。请刷新 Active 状态后核查。",
      );
      void queryClient.invalidateQueries({ queryKey: ["system-status"] });
    },
  });

  // Only the Save that belongs to this card's exact target is presented; an
  // unconfirmed Save for another library stays retained without blocking this
  // entry.
  const cardSaveRecovery =
    editTargetId === null
      ? (saveRecoveries.get("add") ?? null)
      : (saveRecoveries.get(`edit:${editTargetId}`) ?? null);
  const cardRecovery: LibrarySaveRecoveryView | null =
    cardSaveRecovery === null
      ? null
      : { mode: cardSaveRecovery.mode, message: cardSaveRecovery.message };

  return (
    <div className="mf-files-page">
      {operationsReturn !== null && (
        <nav className="mf-actions" aria-label="整理来源返回">
          <Link
            className="mf-button mf-button-secondary"
            to="/operations"
            search={operationsLandingSearch(operationsReturn, null)}
          >
            返回任务中心
          </Link>
        </nav>
      )}
      <FilesHeader
        canAddResourceLibrary={
          Boolean(status?.configurationActive) && eligibleStorages.length > 0
        }
        addDisabledReason={
          !status?.configurationActive
            ? "当前没有 Active 配置，请先激活配置"
            : eligibleStorages.length > 0
              ? null
              : "当前 Active 配置没有可用的已启用 Storage，请先启用 Storage"
        }
        onOpenDrawer={() => openDrawer("mf-add-resource-library-button")}
        onOpenOperations={() => {
          setOperationSelection(null);
          setDialog({ kind: "operations" });
        }}
      />
      {saveNotice !== null && (
        <div className="mf-files-banner" role="status">
          <span className="mf-banner-icon" aria-hidden="true">
            <Icon name="info" />
          </span>
          <span className="mf-banner-text">{saveNotice}</span>
          <span className="mf-banner-actions">
            <button
              type="button"
              className="mf-link-button"
              onClick={() => navigate({ to: "/configuration" })}
              id="mf-resource-library-enable-handoff"
            >
              前往配置启用
            </button>
            <button
              type="button"
              className="mf-link-button"
              onClick={() => setSaveNotice(null)}
            >
              知道了
            </button>
          </span>
        </div>
      )}
      <AuthorizedReadBoundary
        query={statusQuery}
        unavailableTitle="文件页不可用"
      >
        {({
          data: currentStatus,
          isFetching: statusFetching,
          refresh: refreshStatus,
        }) => {
          if (currentStatus === undefined) {
            // The header above stays put through the un-revealed first frame;
            // a genuinely slow read then shows one stable panel.
            return showStatusWait ? (
              <LibraryLoadingPanel
                variant="cards"
                title="正在读取资源库信息"
                detail="正在读取 Active 配置、可用 Storage 与资源库列表..."
              />
            ) : null;
          }
          if (!currentStatus.configurationActive) {
            return (
              <FilesState title="没有 Active 配置">
                请先在配置中激活托管配置；激活后选择已启用的
                Storage，再添加资源库。
                <div className="mf-actions">
                  <Link
                    className="mf-button mf-button-primary"
                    to="/configuration"
                    search={settingsReturnSearch({
                      target: "resource-files",
                      libraryId: activeLibraryId || undefined,
                      path: effectivePath,
                    })}
                  >
                    前往系统设置
                  </Link>
                </div>
              </FilesState>
            );
          }
          const currentEligibleStorages = currentStatus.storages.filter(
            (item) => item.enabled,
          );
          const currentLibraries = currentStatus.resourceLibraries.filter(
            (item) => item.enabled,
          );
          const currentLibrary =
            currentLibraries.find((item) => item.id === activeLibraryId) ??
            currentLibraries[0] ??
            null;
          if (currentLibrary === null) {
            // Full-width zero-ResourceLibrary state: no cards, paths,
            // breadcrumb, table rows or fabricated identity, and no
            // ResourceLibrary-scoped Files request.
            return (
              <div className="mf-library-empty-block">
                <div className="mf-files-banner" role="note">
                  <span className="mf-banner-icon" aria-hidden="true">
                    i
                  </span>
                  尚未添加资源库。添加后即可在这里浏览和整理文件。
                </div>
                <section
                  className="mf-card mf-library-empty"
                  aria-label="尚未添加资源库"
                >
                  <span className="mf-library-empty-icon" aria-hidden="true">
                    <Icon name="folder" />
                  </span>
                  <h3>尚未添加资源库</h3>
                  <p>请先添加一个资源库，选择存储位置和文件根路径。</p>
                  {currentEligibleStorages.length > 0 ? (
                    <button
                      id="mf-empty-add-resource-library-button"
                      type="button"
                      className="mf-button mf-button-primary"
                      onClick={() =>
                        openDrawer("mf-empty-add-resource-library-button")
                      }
                    >
                      + 添加资源库
                    </button>
                  ) : (
                    <p className="mf-library-empty-prerequisite">
                      当前 Active 配置没有已启用的 Storage。请先启用
                      Storage，再添加资源库。
                    </p>
                  )}
                </section>
              </div>
            );
          }
          const requestRemoval = (id: string) => {
            setRemovalError(null);
            setDialog({ kind: "remove_library", id });
          };
          const renderLibraryHeader = () => (
            <LibraryCardStrip
              libraries={currentLibraries}
              selectedLibraryId={activeLibraryId}
              rootPath={currentLibrary.rootPath}
              onLibraryChange={changeLibrary}
              onRemoveRequest={requestRemoval}
              onEditRequest={(id) => void openResourceLibraryEdit(id)}
              removalBusy={removalMutation.isPending}
            />
          );
          // The one shared page context for every read state before the
          // directory body: notice, library cards and the exact path context.
          // Loading, failure and the browse success state each render it once.
          const renderBrowseContext = () => (
            <>
              {libraryNotice !== null && (
                <p className="mf-error" role="status">
                  {libraryNotice}
                </p>
              )}
              {renderLibraryHeader()}
            </>
          );
          if (invalidPath) {
            return (
              <FilesState
                title="路径无效"
                onRoot={() => {
                  setInvalidPath(false);
                  openPath("");
                }}
              >
                请求的路径不是安全的资源库相对路径。请通过面包屑或返回根目录重新进入。
              </FilesState>
            );
          }
          return (
            <div className="mf-files-layout">
              {pendingDelete?.libraryId === activeLibraryId &&
                dialog?.kind !== "delete" && (
                  <div className="mf-files-banner" role="status">
                    <span className="mf-banner-icon" aria-hidden="true">
                      <Icon name="info" />
                    </span>
                    <span className="mf-banner-text">
                      上次删除请求仍需核对或正在处理；不会自动重新提交。
                    </span>
                    <span className="mf-banner-actions">
                      <button
                        type="button"
                        className="mf-link-button"
                        onClick={() => openDeleteDialog(pendingDelete.paths)}
                      >
                        查看删除状态
                      </button>
                    </span>
                  </div>
                )}
              {filesQuery.data === undefined && !filesQuery.isError ? (
                <>
                  {renderBrowseContext()}
                  {showFilesWait ? (
                    <LibraryLoadingPanel
                      variant="rows"
                      title="正在读取文件"
                      detail={
                        "正在读取" +
                        (effectivePath === ""
                          ? "资源库根目录"
                          : "“" + effectivePath + "”") +
                        "的文件..."
                      }
                    />
                  ) : null}
                </>
              ) : filesQuery.isError ? (
                <>
                  {renderBrowseContext()}
                  <AuthorizedReadBoundary
                    query={filesQuery}
                    unavailableTitle="文件读取不可用"
                  >
                    {() => null}
                  </AuthorizedReadBoundary>
                </>
              ) : (
                <AuthorizedReadBoundary
                  query={filesQuery}
                  unavailableTitle="文件读取不可用"
                >
                  {({ data: filesRead, isFetching, refresh }) => {
                    if (filesRead === undefined) {
                      return showFilesWait ? (
                        <LibraryLoadingPanel
                          variant="rows"
                          title="正在读取文件"
                          detail={
                            "正在读取" +
                            (effectivePath === ""
                              ? "资源库根目录"
                              : "“" + effectivePath + "”") +
                            "的文件..."
                          }
                        />
                      ) : null;
                    }
                    if (!filesRead.ok) {
                      return (
                        <FilesState
                          title={filesRead.failure.title}
                          onRetry={() => {
                            refreshStatus();
                            refreshBrowse(refresh);
                          }}
                          onRoot={
                            effectivePath === ""
                              ? undefined
                              : () => openPath("")
                          }
                        >
                          {failureDetail(
                            filesRead.failure.kind,
                            effectivePath,
                          ) +
                            " " +
                            filesRead.failure.nextAction}
                        </FilesState>
                      );
                    }
                    const model = filesRead.model;
                    return (
                      <FileBrowseView
                        model={model}
                        libraries={currentLibraries}
                        selectedLibraryId={activeLibraryId}
                        selected={selectedFiles}
                        view={view}
                        sort={filesSort}
                        onSortChange={setFilesSort}
                        columnWidths={filesColumnWidths}
                        onColumnWidthsChange={setFilesColumnWidths}
                        previewing={
                          organizeMutation.isPending ||
                          isFetching ||
                          statusFetching
                        }
                        canPrepareOrganize={canPrepareOrganize}
                        canChangeFiles={canChangeFiles}
                        refreshing={isFetching}
                        previewError={previewError}
                        page={cursorHistory.length + 1}
                        canPrev={cursorHistory.length > 0}
                        removalBusy={removalMutation.isPending}
                        onViewChange={setView}
                        onLibraryChange={changeLibrary}
                        onRemoveLibraryRequest={requestRemoval}
                        onEditLibraryRequest={(id) =>
                          void openResourceLibraryEdit(id)
                        }
                        onCreateFolder={() => {
                          setCommandError(null);
                          setDialog({ kind: "create_folder" });
                        }}
                        onCreateText={() => {
                          setCommandError(null);
                          setDialog({ kind: "create_text" });
                        }}
                        onRename={(entryPath, name, expected) => {
                          setCommandError(null);
                          setCommandResult(null);
                          setDialog({
                            kind: "rename",
                            path: entryPath,
                            name,
                            expected,
                          });
                        }}
                        onEdit={(entryPath) => {
                          setCommandError(null);
                          setCommandResult(null);
                          setEditorStale(false);
                          setEditorSaved(false);
                          setDialog({ kind: "editor", path: entryPath });
                        }}
                        onDelete={(paths) => {
                          openDeleteDialog(paths);
                        }}
                        onTransfer={(operation, paths) => {
                          setTransferError(null);
                          setAdmittedTransferId(null);
                          setDialog({ kind: "transfer", operation, paths });
                        }}
                        onToggle={(entryPath) => {
                          setSelectedFiles((current) => {
                            const next = new Set(current);
                            if (next.has(entryPath)) next.delete(entryPath);
                            else next.add(entryPath);
                            return next;
                          });
                        }}
                        onToggleAll={() => {
                          setSelectedFiles((current) => {
                            const selectablePaths = model.entries.map(
                              (entry) => entry.path,
                            );
                            const every = selectablePaths.every((entryPath) =>
                              current.has(entryPath),
                            );
                            return every ? new Set() : new Set(selectablePaths);
                          });
                        }}
                        onPreviewOne={(entryPath, discovery) => {
                          setPreviewError(null);
                          // A new admission supersedes any URL-recorded one:
                          // this card's outcome decides what a refresh may
                          // restore, never an older durable record.
                          updateOrganizeRouteState(null);
                          // The card opens immediately and shows the real
                          // submitting state while the admission resolves.
                          setOrganizeSession({
                            phase: "submitting",
                            resourceLibraryId: currentLibrary.id,
                            paths: [entryPath],
                          });
                          organizeMutation.mutate({
                            libraryId: currentLibrary.id,
                            paths: [entryPath],
                            returnPath: model.path,
                            discovery,
                          });
                        }}
                        onPreviewSelected={() => {
                          const admitted = model.entries.filter(
                            (entry) =>
                              selectedFiles.has(entry.path) &&
                              entry.organizeEligible === true,
                          );
                          setPreviewError(null);
                          updateOrganizeRouteState(null);
                          setOrganizeSession({
                            phase: "submitting",
                            resourceLibraryId: currentLibrary.id,
                            paths: admitted.map((entry) => entry.path),
                          });
                          organizeMutation.mutate({
                            libraryId: currentLibrary.id,
                            paths: admitted.map((entry) => entry.path),
                            returnPath: model.path,
                            // Any admitted folder makes the whole selection a
                            // bounded discovery; a file-only selection keeps
                            // the existing direct intent admission.
                            discovery: admitted.some(
                              (entry) => entry.organizeKind === "directory",
                            ),
                          });
                        }}
                        onClearSelection={() => setSelectedFiles(new Set())}
                        onRefresh={() => refreshBrowse(refresh)}
                        onOpenPath={openPath}
                        onNextPage={() => {
                          if (model.nextCursor !== null) {
                            setCursorHistory((current) => [
                              ...current,
                              model.nextCursor as string,
                            ]);
                            setCursor(model.nextCursor);
                            setSelectedFiles(new Set());
                          }
                        }}
                        onPrevPage={() => {
                          setCursorHistory((current) => {
                            const next = current.slice(0, -1);
                            setCursor(
                              next.length === 0
                                ? null
                                : (next[next.length - 1] ?? null),
                            );
                            setSelectedFiles(new Set());
                            return next;
                          });
                        }}
                        onReturnRoot={() => openPath("")}
                      />
                    );
                  }}
                </AuthorizedReadBoundary>
              )}
            </div>
          );
        }}
      </AuthorizedReadBoundary>
      {drawerOpen && (
        <AddResourceLibraryDrawer
          key={editTargetId ?? "new"}
          open
          storages={
            editTargetId === null ? eligibleStorages : (editStorages ?? [])
          }
          onClose={beginDrawerClose}
          onClosed={closeDrawer}
          onSave={(candidate) => {
            setSaveError(null);
            resetRecoveryPresentation();
            saveLibraryMutation.mutate(candidate);
          }}
          saving={saveLibraryMutation.isPending}
          saveError={saveError}
          initial={editInitial}
          editing={editTargetId !== null}
          closing={drawerExit.closing}
          reading={editReading}
          readError={editReadError}
          onRetryRead={
            editTargetId === null
              ? undefined
              : () => void openResourceLibraryEdit(editTargetId)
          }
          onRefreshAuthority={() => void statusQuery.refetch()}
          recovery={cardRecovery}
          verifying={verifyReading}
          verifyError={verifyError}
          onVerify={() => void verifySaveRecovery()}
          verified={verified}
          verifiedNotice={verifiedNotice}
        />
      )}
      {dialog?.kind === "create_folder" && (
        <NamePromptDialog
          kind="create_folder"
          initialValue=""
          busy={commandMutation.isPending}
          error={commandError}
          onClose={() => {
            setCommandError(null);
            setDialog(null);
          }}
          onSubmit={(name) => {
            setCommandError(null);
            commandMutation.mutate({
              options: {
                operation: "create_directory",
                parentPath: effectivePath,
                name,
              },
            });
          }}
        />
      )}
      {dialog?.kind === "create_text" && (
        <NamePromptDialog
          kind="create_text"
          initialValue=""
          busy={commandMutation.isPending}
          error={commandError}
          onClose={() => {
            setCommandError(null);
            setDialog(null);
          }}
          onSubmit={(name) => {
            setCommandError(null);
            commandMutation.mutate({
              options: {
                operation: "create_text",
                parentPath: effectivePath,
                name,
                content: "",
              },
            });
          }}
        />
      )}
      {dialog?.kind === "rename" && (
        <NamePromptDialog
          kind="rename"
          initialValue={dialog.name}
          busy={commandMutation.isPending || renameEvidenceQuery.isFetching}
          submitDisabled={
            renameEvidenceQuery.data !== undefined &&
            !renameEvidenceQuery.data.ok
          }
          error={
            commandError ??
            (renameEvidenceQuery.data !== undefined &&
            !renameEvidenceQuery.data.ok
              ? directFileCommandFailure(renameEvidenceQuery.data.code)
              : null)
          }
          onClose={() => {
            setCommandError(null);
            setDialog(null);
          }}
          onSubmit={(name) => {
            if (renameEvidence === null) {
              setCommandError(
                "尚未取得该条目的服务器版本证据，未执行重命名；请刷新目录后重新打开重命名。",
              );
              return;
            }
            setCommandError(null);
            commandMutation.mutate({
              options: {
                operation: "rename",
                path: dialog.path,
                name,
                expected: {
                  size: dialog.expected.size,
                  modifiedAt: dialog.expected.modifiedAt,
                  evidence: renameEvidence.evidence,
                },
              },
            });
          }}
        />
      )}
      {dialog?.kind === "editor" && (
        <TextEditorDialog
          fileName={dialog.path.split("/").pop() ?? dialog.path}
          state={editorState}
          saving={commandMutation.isPending}
          onClose={() => {
            setCommandError(null);
            setCommandResult(null);
            setEditorStale(false);
            setEditorSaved(false);
            setDialog(null);
          }}
          onReload={() => {
            setCommandError(null);
            setCommandResult(null);
            setEditorStale(false);
            setEditorSaved(false);
            void queryClient.invalidateQueries({
              queryKey: ["files-text", activeLibraryId, dialog.path],
            });
          }}
          onSave={(content, evidence) => {
            setCommandError(null);
            setCommandResult(null);
            setEditorSaved(false);
            commandMutation.mutate({
              options: {
                operation: "save_text",
                path: dialog.path,
                content,
                expected: { size: evidence.size, digest: evidence.digest },
              },
            });
          }}
        />
      )}
      {dialog?.kind === "delete" && (
        <DeleteImpactDialog
          impact={
            impactQuery.data !== undefined && impactQuery.data.ok
              ? impactQuery.data.model
              : null
          }
          loading={impactQuery.isFetching}
          error={
            deleteStatusError ??
            (impactQuery.data !== undefined && !impactQuery.data.ok
              ? directFileCommandFailure(impactQuery.data.code)
              : (commandError ??
                (!deleteSessionAvailable
                  ? "浏览器会话无法保存删除请求核对记录；未发送删除。"
                  : null)))
          }
          confirming={commandMutation.isPending}
          confirmDisabled={!deleteSessionAvailable}
          admissionUnknown={
            pendingDelete?.libraryId === activeLibraryId &&
            pendingDelete.phase !== "admitted"
          }
          admissionReadbackMissing={
            pendingDelete?.libraryId === activeLibraryId &&
            pendingDelete.phase === "not_found"
          }
          admissionChecking={
            pendingDelete?.libraryId === activeLibraryId &&
            (pendingDelete.phase === "submitting" ||
              pendingDelete.phase === "checking" ||
              deleteStatusQuery.isFetching)
          }
          result={
            deleteStatusModel ??
            (commandResult !== null && commandResult.operation === "delete"
              ? commandResult
              : null)
          }
          onCheckAdmission={checkPendingDelete}
          onRepeatAdmission={continuePendingDelete}
          onRefreshImpact={() => void impactQuery.refetch()}
          onConfirm={() => {
            const impact =
              impactQuery.data !== undefined && impactQuery.data.ok
                ? impactQuery.data.model
                : null;
            if (impact === null) return;
            confirmDelete(dialog.paths, impact.scopeDigest);
          }}
          onInspectOperation={() => {
            // The Delete result stays visible in its own dialog; the local
            // status entry reads the same durable Task in this library.
            setCommandError(null);
            setCommandResult(null);
            setPendingDelete(null);
            setOperationSelection(
              commandResult?.taskId ?? deleteStatusModel?.taskId ?? null,
            );
            setDialog({ kind: "operations" });
            void queryClient.invalidateQueries({ queryKey: ["storage-files"] });
          }}
          onClose={() => {
            setCommandError(null);
            setCommandResult(null);
            setDialog(null);
            void queryClient.invalidateQueries({ queryKey: ["storage-files"] });
          }}
        />
      )}
      {dialog?.kind === "transfer" && (
        <TransferDialog
          state={{
            operation: dialog.operation,
            paths: dialog.paths,
          }}
          libraries={libraries}
          currentLibraryId={activeLibraryId}
          token={token}
          submitting={transferMutation.isPending}
          admittedTaskId={admittedTransferId}
          error={transferError}
          onTerminal={handleTransferTerminal}
          onInspectOperation={(taskId) => {
            setTransferError(null);
            setOperationSelection(taskId);
            setDialog({ kind: "operations" });
            void queryClient.invalidateQueries({ queryKey: ["storage-files"] });
          }}
          onSubmit={({
            impact,
            conflictMode,
          }: {
            readonly impact: TransferImpactModel;
            readonly conflictMode: TransferConflictMode;
          }) => {
            setTransferError(null);
            transferMutation.mutate({
              operation: dialog.operation,
              paths: dialog.paths,
              destinationResourceLibraryId: impact.destinationResourceLibraryId,
              destinationDirectory: impact.destinationDirectory,
              conflictMode,
              manifestDigest: impact.manifestDigest,
            });
          }}
          onImpactFailure={(message: string) => {
            setTransferError(message);
          }}
          onClose={() => {
            setTransferError(null);
            setAdmittedTransferId(null);
            setDialog(null);
            void queryClient.invalidateQueries({ queryKey: ["storage-files"] });
            void queryClient.invalidateQueries({ queryKey: ["system-status"] });
          }}
        />
      )}
      {dialog?.kind === "operations" && (
        <LibraryFileOperationsDialog
          kind="resource"
          libraryId={dialog.originId ?? activeLibraryId}
          libraryName={
            (dialog.originId ?? activeLibraryId) === activeLibraryId
              ? (activeLibrary?.name ?? null)
              : null
          }
          initialTaskId={operationSelection}
          onSelectOrigin={(originId) => {
            // A historical origin is only a read scope: the dialog keeps
            // listing that exact library's work and the page's live browse
            // location is not rebound to it.
            setOperationSelection(null);
            setDialog({ kind: "operations", originId });
          }}
          onClose={() => {
            setDialog(null);
            setOperationSelection(null);
            void queryClient.invalidateQueries({ queryKey: ["storage-files"] });
          }}
        />
      )}
      {dialog?.kind === "remove_library" && (
        <DeleteResourceLibraryDialog
          preview={removalPreview}
          loading={removalPreviewQuery.isFetching}
          mismatched={
            removalPreview !== null &&
            removalPreview.resourceLibrary.id !== dialog.id
          }
          error={
            removalError ??
            (removalPreviewQuery.data !== undefined &&
            !removalPreviewQuery.data.ok
              ? removalFailureMessage(
                  removalPreviewQuery.data.code,
                  removalPreviewQuery.data.details,
                )
              : null)
          }
          removing={removalMutation.isPending}
          onCancel={() => {
            setRemovalError(null);
            setDialog(null);
          }}
          onRefreshPreview={() => {
            setRemovalError(null);
            void removalPreviewQuery.refetch();
          }}
          onConfirm={() => {
            setRemovalError(null);
            if (removalPreview === null) return;
            removalMutation.mutate({
              id: dialog.id,
              expected: {
                revisionId: removalPreview.active.revisionId,
                version: removalPreview.active.version,
                digest: removalPreview.active.digest,
                libraryId: dialog.id,
              },
            });
          }}
        />
      )}
      {(organizeSession !== null || organizeRun !== null) && (
        <TaskItemRecoverySessionProvider key={token ?? "disconnected"}>
          {organizeSession !== null ? (
            <ManualOrganizeDialog
              host="files"
              session={organizeSession}
              onPreparationFound={(discoveryId) =>
                openOrganizeDialog({ phase: "admitted", discoveryId })
              }
              onClose={closeOrganizeDialog}
              onHandoff={showOrganizeRun}
            />
          ) : organizeRun !== null ? (
            <RunDetailPanel
              key={organizeRun.id}
              query={organizeRunQuery}
              fromOrganizeHandoff={organizeRun.handoff}
              onClose={closeOrganizeRun}
              detailState={organizeRun.detail}
              onDetailStateChange={(patch) => {
                const detail = { ...organizeRun.detail, ...patch };
                updateFilesRunRoute(organizeRun.id, detail);
                setOrganizeRun({ ...organizeRun, detail });
              }}
              controlSession={
                runControls.get(organizeRun.id) ?? EMPTY_RUN_CONTROL_SESSION
              }
              onControlSession={(patch) =>
                setRunControls((previous) =>
                  new Map(previous).set(organizeRun.id, {
                    ...(previous.get(organizeRun.id) ??
                      EMPTY_RUN_CONTROL_SESSION),
                    ...patch,
                  }),
                )
              }
              preparationLinkSearch={{
                ...operationsLandingSearch(operationsReturn, organizeRun.id),
                dialog: "organize",
              }}
              fallbackFocusId="mf-files-title"
              suspended={false}
            />
          ) : null}
        </TaskItemRecoverySessionProvider>
      )}
    </div>
  );
}

export default StorageFilesPage;
