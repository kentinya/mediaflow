import {
  useCallback,
  useEffect,
  useRef,
  useMemo,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useAuthToken } from "../../shared/api/auth-context";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { settingsReturnSearch } from "../../shared/navigation/settings-return";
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
import { Icon } from "../../shared/ui/Icons";
import { PageHeader } from "../../shared/ui/PageHeader";
import { useReadReveal } from "../../shared/ui/read-reveal";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  FilesBreadcrumbs,
  IdentityLabel,
  identityAccessibleName,
} from "../../shared/ui/files-path";
import type {
  MediaLibraryFilesEntry,
  MediaLibraryFilesModel,
} from "../../entities/library/media-library-files";
import type { MediaLibraryRemovalPreviewModel } from "../../entities/library/media-library";
import { rememberRulesDirectCard } from "../rules/rules-card-session";
import {
  isTextFileName,
  type DeleteImpactModel,
  type DirectFileCommandResult,
  type TransferConflictMode,
  type TransferImpactModel,
  type TransferProjectionModel,
} from "../../entities/library/direct-files";
import type { SystemStorage } from "../../entities/library/system-status";
import {
  DeleteImpactDialog,
  ModalDialog,
  NamePromptDialog,
  TextEditorDialog,
  type TextEditorState,
} from "./FileCommandDialogs";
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
  MEDIA_LIBRARY_DELETE_IMPACT_QUERY_KEY,
  MEDIA_LIBRARY_FILES_QUERY_KEY,
  MEDIA_LIBRARY_RENAME_EVIDENCE_QUERY_KEY,
  MEDIA_LIBRARY_TEXT_QUERY_KEY,
  mediaLibraryFilesQueryOptions,
  mediaLibraryListQueryOptions,
} from "./media-library-query";
import { systemStatusQueryOptions } from "./system-status-query";
import {
  fetchMediaLibraryDeleteImpact,
  fetchMediaLibraryDeleteStatus,
  fetchMediaLibraryRemovalPreview,
  fetchMediaLibraryRenameEvidence,
  fetchMediaLibraryTextFile,
  removeMediaLibrary,
  saveMediaLibrary,
  fetchMediaLibraryEdit,
  editMediaLibrary,
  submitMediaLibraryDirectCommand,
  submitMediaLibraryTransfer,
  type AutomationMutationFailureDetails,
  type DirectFileCommandOptions,
  type SaveMediaLibraryOptions,
} from "../../shared/api/api-client";
import { TransferDialog } from "./TransferDialog";
import { LibraryCardStrip } from "./LibraryCardStrip";
import { LibraryLoadingPanel } from "./library-loading";
import { FilesRefreshState } from "./FilesRefreshState";
import {
  LibrarySaveRecoveryPanel,
  classifyLibrarySaveFailure,
  type LibrarySaveOutcome,
  type LibrarySaveRecoveryView,
} from "./library-save-recovery";
import {
  clearDeleteAdmission,
  newDeleteRequestId,
  readDeleteAdmission,
  saveDeleteAdmission,
  type SavedDeleteAdmission,
} from "./delete-admission-session";

type MediaView = "list" | "grid";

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

/**
 * The command affordance of the Files direct-command journey.  The normal page
 * stays read-only until the operator explicitly chooses one of these.
 */
type MediaFilesDialog =
  | { readonly kind: "create_folder" }
  | { readonly kind: "create_text" }
  | {
      readonly kind: "rename";
      readonly path: string;
      readonly name: string;
      readonly expected: { readonly size: number; readonly modifiedAt: string };
    }
  | { readonly kind: "delete"; readonly paths: readonly string[] }
  | { readonly kind: "editor"; readonly path: string }
  | {
      readonly kind: "transfer";
      readonly operation: "copy" | "move";
      readonly paths: readonly string[];
    }
  | {
      readonly kind: "operations";
      /**
       * The exact durable origin being inspected.
       *
       * It is normally the browsed MediaLibrary, but the status dialog may select
       * a historical origin that today's Active no longer enables — that
       * origin's work must stay inspectable without re-enabling it or silently
       * inspecting another enabled library.
       */
      readonly originId?: string;
    }
  | null;

/** The row-local version facts Rename admission needs to echo back. */
interface EntryVersionEvidenceVm {
  readonly size: number;
  readonly modifiedAt: string;
}

interface MediaRowVm {
  readonly name: string;
  readonly path: string;
  readonly size: number;
  readonly modifiedAt: string;
  readonly isDirectory: boolean;
  readonly isSymlink: boolean;
  readonly traversable: boolean;
  readonly typeLabel: string;
  readonly sizeLabel: string;
  readonly modifiedLabel: string;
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
  const requestedLibraryId = search.get("mediaLibraryId") ?? "";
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
 * MediaLibrary-owned route state: the selected MediaLibrary together with its
 * exact library-relative directory stays in the URL, so an in-app revisit, a
 * deep link or a reload followed by authentication recovery restores only the
 * location that is currently valid. Both values are always written together,
 * so the route can never name a directory that belongs to another library, and
 * a library change never leaves the previous library's directory behind.
 * This state is fully independent of the ResourceLibrary Files route state.
 *
 * The write is a no-op when the URL already describes the same location, so
 * repeated navigation to the current directory does not rewrite history.
 */
function syncLibraryRouteState(libraryId: string, relativePath: string): void {
  if (typeof window === "undefined") return;
  const search = new URLSearchParams(window.location.search);
  if (libraryId === "") search.delete("mediaLibraryId");
  else search.set("mediaLibraryId", libraryId);
  if (relativePath === "") search.delete("path");
  else search.set("path", relativePath);
  const query = search.toString();
  const current = window.location.search.replace(/^\?/, "");
  if (query === current) return;
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + (query === "" ? "" : `?${query}`),
  );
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
  if (/\.(nfo|txt|md|json|xml)$/.test(lower)) return "文本";
  return "其他";
}

function entryTypeLabel(entry: MediaLibraryFilesEntry): string {
  if (entry.isDirectory) return "文件夹";
  if (entry.isSymlink || entry.type === "symlink") return "链接";
  return mediaTypeLabel(entry.name);
}

function buildRows(
  model: MediaLibraryFilesModel,
  selected: ReadonlySet<string>,
): readonly MediaRowVm[] {
  return model.entries.map((entry) => ({
    name: entry.name,
    path: entry.path,
    size: entry.size,
    modifiedAt: entry.modifiedAt,
    isDirectory: entry.isDirectory,
    isSymlink: entry.isSymlink || entry.type === "symlink",
    traversable: entry.traversable,
    typeLabel: entryTypeLabel(entry),
    sizeLabel: entry.isDirectory ? "-" : formatBytes(entry.size),
    modifiedLabel: formatModified(entry.modifiedAt),
    checked: selected.has(entry.path),
  }));
}

function formatSelectedSize(
  model: MediaLibraryFilesModel,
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

function MediaState({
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
              返回媒体库根目录
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function MediaGridView({
  rows,
  allChecked,
  onToggle,
  onToggleAll,
  onOpenPath,
  onOpenMenu,
  renderMenu,
}: {
  readonly rows: readonly MediaRowVm[];
  readonly allChecked: boolean;
  readonly onToggle: (path: string) => void;
  readonly onToggleAll: () => void;
  readonly onOpenPath: (path: string) => void;
  readonly onOpenMenu: (
    row: MediaRowVm,
    event: ReactMouseEvent | ReactKeyboardEvent,
  ) => void;
  readonly renderMenu: (row: MediaRowVm) => ReactNode;
}) {
  return (
    <>
      <FilesGridSelectAll allChecked={allChecked} onToggleAll={onToggleAll} />
      <ScrollRegion
        className="mf-files-grid-scroll"
        axis="y"
        label="媒体库文件网格，可纵向滚动"
      >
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
                    <Icon name="folder" />
                  </span>
                  <span className="mf-grid-name">
                    <IdentityLabel value={row.name} />
                  </span>
                </button>
              ) : (
                <span className="mf-grid-button">
                  <span className="mf-grid-icon" aria-hidden="true">
                    <Icon name="file" />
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

/** Type icon for one MediaLibrary row. No thumbnail or artwork is fetched. */
function MediaRowIcon({ row }: { readonly row: MediaRowVm }) {
  if (row.isDirectory) {
    return (
      <span className="mf-file-icon mf-file-icon-folder" aria-hidden="true">
        <Icon name="folder" />
      </span>
    );
  }
  if (row.typeLabel === "视频") {
    return (
      <span className="mf-file-icon" aria-hidden="true">
        <Icon name="video" />
      </span>
    );
  }
  if (row.typeLabel === "图片") {
    return (
      <span className="mf-file-icon" aria-hidden="true">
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
  const where = path === "" ? "媒体库根目录" : "“" + path + "”";
  switch (kind) {
    case "storage_unavailable":
      return (
        "存储暂不可用，无法读取 " + where + " 的内容。请等待存储恢复后重试。"
      );
    case "media_library_not_found":
      return "所选媒体库在当前 Active 配置中不可用。请选择其他已启用的媒体库。";
    case "invalid_path":
      return "请求的路径不是安全的媒体库相对路径。请通过面包屑或返回根目录重新进入。";
    case "not_found":
      return "未在 " + where + " 找到该目录。它可能已在 MediaFlow 之外被删除。";
    case "not_directory":
      return "请求的路径不是目录。请通过面包屑或返回根目录重新进入。";
    case "invalid_cursor":
      return "分页游标已失效，与当前媒体库或目录不匹配。请刷新本目录后重新浏览。";
    case "configuration_unavailable":
      return "托管 Active 配置快照暂不可用。请稍后重试。";
    case "storage_disabled":
      return "该媒体库使用的存储已被禁用。请在配置中恢复存储后重试。";
    case "storage_not_found":
      return "该媒体库绑定的存储不在当前配置中。请检查配置后重试。";
    default:
      return "文件读取被拒绝。未修改任何文件，可以安全地重试。";
  }
}

/**
 * Maps a MediaLibrary direct-command failure to an action-oriented, secret-free
 * message.  It mirrors the ResourceLibrary Files command contract — the backend
 * runs one admission boundary for both kinds — but names the MediaLibrary
 * journey and its own `files_direct_media_library_not_found` code, so an
 * operator is never told to fix a ResourceLibrary while maintaining a
 * MediaLibrary.
 */
export function mediaLibraryCommandFailure(
  code: string,
  details?: AutomationMutationFailureDetails,
): string {
  if (details?.durableState === "mutation_effect_uncertain") {
    return "操作结果不确定,未自动重试;请刷新目录查看实际状态并在任务详情中核查。";
  }
  switch (code) {
    case "files_direct_target_exists":
      return "目标已存在,未替换任何内容;请换一个名称或刷新目录后重试。";
    case "files_direct_stale_content":
      return "文件在打开后已发生变化,本次编辑未保存;请重新加载最新内容后再保存。";
    case "files_direct_stale_source":
    case "source_changed":
      return "目标在操作前已发生变化,未做任何修改;请刷新目录后重试。";
    case "files_direct_stale_confirmation":
      return "删除范围已变化,本次未执行;请重新确认最新影响摘要后再删除。";
    case "files_direct_invalid_name":
      return "名称不是单个安全文件名;请去除路径分隔符、保留字或结尾的点/空格后重试。";
    case "files_direct_invalid_path":
    case "invalid_media_path":
      return "路径不是安全的媒体库相对路径,未做任何修改。";
    case "files_direct_root_protected":
      return "媒体库根目录不能被重命名或删除。";
    case "files_direct_capability_denied":
      return "该媒体库使用的存储为只读,不能执行该操作。";
    case "files_direct_entry_identity_unavailable":
      return "当前存储无法校验该条目的版本身份,为避免重命名或删除被替换的目标,本次操作未执行;请刷新目录后改用支持该能力的存储。";
    case "unsupported_capability":
      return "当前存储不支持该操作,未做任何修改;请改用支持该能力的存储后重试。";
    case "files_direct_unsupported_text_type":
      return "该扩展名不在可编辑的文本类型内。";
    case "files_direct_text_too_large":
      return "文本超过可编辑大小上限(512 KB),未保存。";
    case "files_direct_text_not_decodable":
      return "文件不是有效的 UTF-8 文本,无法在编辑器中打开。";
    case "files_direct_symlink_not_supported":
      return "链接文件不支持该操作。";
    case "files_direct_media_library_not_found":
      return "所选媒体库在当前 Active 配置中不可用或已停用;请选择其他已启用的媒体库。";
    case "files_direct_not_found":
      return "目标不存在,可能已被删除或移动;请刷新目录后重试。";
    case "files_direct_is_a_directory":
      return "目标是一个文件夹,不能作为文本打开。";
    case "files_direct_not_a_directory":
      return "目标父目录不存在或不是文件夹;请选择现有目录后重试。";
    case "files_direct_impact_entry_limit_exceeded":
    case "files_direct_impact_depth_limit_exceeded":
    case "files_direct_impact_size_limit_exceeded":
      return "删除范围超出限制,未执行任何删除;请选择更小的范围分批删除。";
    case "files_direct_invalid_confirmation":
      return "缺少有效的影响确认证据;请重新获取影响摘要后再确认删除。";
    case "files_direct_path_locked":
      return "目标正被其他任务占用,未做修改;请稍后重试。";
      return "该命令的任务已在执行前被暂停,未做修改;请在“当前页面操作状态”中查看并继续该任务。";
    case "files_direct_storage_unavailable":
    case "files_direct_connection_failed":
    case "files_direct_timeout":
    case "files_direct_authentication_failed":
    case "files_direct_rate_limited":
    case "files_direct_storage_failure":
      return "存储暂不可用或读取失败,未做任何修改;请等待存储恢复后重试。";
    case "forbidden":
      return "当前账号没有执行该操作所需权限,请切换有权限的账号。";
    case "transport_unavailable":
      return "命令结果未知,未自动重试;请刷新目录核实当前状态后再决定下一步。";
    case "malformed_response":
      return "服务返回了无法理解的结果,未自动重试;请刷新目录核实当前状态。";
    default:
      return "命令未执行,当前数据未被修改;请根据原因修正后重试或刷新目录。";
  }
}

/**
 * Maps a MediaLibrary Copy/Move transfer failure to an action-oriented,
 * secret-free message.
 *
 * The backend runs one transfer admission/execution boundary for both library
 * kinds, so the categories mirror the Files transfer contract exactly — but
 * every message names the MediaLibrary journey, and no host root, provider
 * payload, claim token or raw exception ever reaches the operator.
 */
export function mediaLibraryTransferFailure(
  code: string,
  details?: AutomationMutationFailureDetails,
): string {
  if (details?.durableState === "mutation_effect_uncertain") {
    return "操作结果不确定,未自动重试;请刷新来源与目标目录核实实际状态。";
  }
  switch (code) {
    case "files_transfer_stale_manifest":
      return "传输范围已变化,本次未执行;请重新确认最新的影响摘要后再试。";
    case "files_transfer_invalid_manifest":
      return "缺少有效的传输确认证据;请重新获取影响摘要后再试。";
    case "files_transfer_overlap":
      return "目标不能是来源本身或其子目录;请选择范围之外的目标。";
    case "files_transfer_not_a_directory":
      return "目标目录不存在或不是文件夹;请选择现有目录后重试。";
    case "files_transfer_capability_denied":
      return "目标存储为只读,不能执行该操作;请选择可写的目标媒体库。";
    case "files_transfer_unsupported_capability":
      return "当前存储不支持该传输操作;请改用支持该能力的存储。";
    case "files_transfer_unsupported_entry":
      return "所选内容包含不受支持的条目类型(如符号链接),未执行任何修改。";
    case "files_transfer_entry_limit_exceeded":
    case "files_transfer_depth_limit_exceeded":
    case "files_transfer_size_limit_exceeded":
      return "传输范围超出限制,未执行任何修改;请选择更小的范围分批传输。";
    case "files_transfer_root_protected":
      return "媒体库根目录不能被传输;请选择内部的文件或文件夹。";
    case "files_transfer_invalid_request":
      return "传输请求无效,未执行任何修改;请检查所选内容和目标后重试。";
    case "files_transfer_invalid_path":
      return "路径不是安全的媒体库相对路径,未做任何修改。";
    case "files_transfer_media_library_not_found":
      return "所选媒体库在当前 Active 配置中不可用或已停用;请选择其他已启用的媒体库。";
    case "files_transfer_storage_unavailable":
    case "files_transfer_connection_failed":
    case "files_transfer_timeout":
    case "files_transfer_authentication_failed":
    case "files_transfer_rate_limited":
    case "files_transfer_storage_failure":
      return "存储暂不可用或读取失败,未做任何修改;请等待存储恢复后重试。";
    case "files_transfer_resume_running":
      return "该传输仍由当前 Worker 持有,未重复提交;请等待其结束或先暂停。";
    case "files_transfer_resume_unavailable":
      return "该传输没有可继续的耐久授权,未重复提交;请在任务详情中查看逐项结果。";
    case "forbidden":
      return "当前账号没有执行传输所需权限,请切换有权限的账号。";
    case "transport_unavailable":
      return "传输结果未知,未自动重试;请刷新来源与目标目录核实当前状态。";
    case "malformed_response":
      return "服务返回了无法理解的结果,未自动重试;请刷新目录核实当前状态。";
    default:
      return "传输未执行,来源与目标均未被修改;请修正原因后重试或刷新目录。";
  }
}

function MediaBrowseView({
  model,
  selected,
  view,
  sort,
  onSortChange,
  columnWidths,
  onColumnWidthsChange,
  page,
  canPrev,
  busy,
  refreshing,
  onViewChange,
  onToggle,
  onToggleAll,
  onClearSelection,
  onRefresh,
  onOpenPath,
  onNextPage,
  onPrevPage,
  onReturnRoot,
  onCreateFolder,
  onCreateText,
  onRename,
  onEdit,
  onDelete,
  onTransfer,
}: {
  readonly model: MediaLibraryFilesModel;
  readonly selected: ReadonlySet<string>;
  readonly view: MediaView;
  readonly sort: FilesSortState | null;
  readonly onSortChange: (sort: FilesSortState | null) => void;
  readonly columnWidths: FilesColumnWidths | null;
  readonly onColumnWidthsChange: (widths: FilesColumnWidths | null) => void;
  readonly page: number;
  readonly canPrev: boolean;
  /** True while one command is admitted or executing: no control submits twice. */
  readonly busy: boolean;
  /** A same-context re-read keeps the rendered rows and states it explicitly. */
  readonly refreshing: boolean;
  readonly onViewChange: (view: MediaView) => void;
  readonly onToggle: (path: string) => void;
  readonly onToggleAll: () => void;
  readonly onClearSelection: () => void;
  readonly onRefresh: () => void;
  readonly onOpenPath: (path: string) => void;
  readonly onNextPage: () => void;
  readonly onPrevPage: () => void;
  readonly onReturnRoot: () => void;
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
  const allChecked =
    rows.length > 0 && rows.every((row) => selected.has(row.path));
  const hasNext = model.hasNext && model.nextCursor !== null;
  // Model order keeps a bounded Delete selection deterministic across pages.
  const selectedPaths = model.entries
    .filter((entry) => selected.has(entry.path))
    .map((entry) => entry.path);
  const openEntryMenu = useCallback(
    (row: MediaRowVm, event: ReactMouseEvent | ReactKeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const point =
        "clientX" in event && event.clientX > 0
          ? { x: event.clientX, y: event.clientY }
          : undefined;
      setRowMenu({ path: row.path, point });
    },
    [],
  );
  const renderEntryMenu = (row: MediaRowVm) =>
    rowMenu?.path === row.path ? (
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
        {!row.isDirectory && !row.isSymlink && isTextFileName(row.name) && (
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
      </RowActionMenu>
    ) : null;
  return (
    <section className="mf-files mf-content-settle" aria-label="媒体库文件浏览">
      <div className="mf-files-workarea">
        <div className="mf-files-pane" aria-busy={refreshing}>
          <div className="mf-files-toolbar">
            <FilesBreadcrumbs
              label="媒体库面包屑"
              homeLabel="返回媒体库根目录"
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
              >
                新建文件夹
              </button>
              <button
                className="mf-button mf-button-secondary"
                type="button"
                onClick={onCreateText}
              >
                新建文本文件
              </button>
              <button
                className="mf-button mf-button-secondary"
                type="button"
                onClick={onRefresh}
                disabled={busy}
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
          {rows.length === 0 ? (
            <p className="mf-files-state">
              此目录为空。可以刷新或返回上一级目录。
            </p>
          ) : view === "grid" ? (
            <MediaGridView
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
              label="媒体库文件表格，可横向滚动"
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
                            <MediaRowIcon row={row} />{" "}
                            <IdentityLabel value={row.name} />
                          </button>
                        ) : (
                          <span>
                            <MediaRowIcon row={row} />{" "}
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
          {selectedCount === 0
            ? "项目"
            : selectedCount === 1 && selectedRows[0]?.isDirectory
              ? "文件夹"
              : selectedRows.some((row) => row.isDirectory)
                ? "项目"
                : "文件"}
          {selectedCount > 0
            ? "（" + formatSelectedSize(model, selected) + "）"
            : ""}
        </span>
        {selectedCount > 0 && (
          <button
            className="mf-button mf-button-secondary"
            type="button"
            title={
              selectedPaths.length > 50 ? "单次删除最多选择 50 项" : undefined
            }
            onClick={() => onDelete(selectedPaths)}
            disabled={busy || selectedCount === 0 || selectedPaths.length > 50}
          >
            删除
          </button>
        )}
        <button
          className="mf-button mf-button-secondary"
          type="button"
          onClick={() => onTransfer("copy", selectedPaths)}
          disabled={busy || selectedCount === 0 || selectedPaths.length > 50}
          title={
            selectedPaths.length > 50 ? "单次复制最多选择 50 项" : undefined
          }
        >
          复制
        </button>
        <button
          className="mf-button mf-button-secondary"
          type="button"
          onClick={() => onTransfer("move", selectedPaths)}
          disabled={busy || selectedCount === 0 || selectedPaths.length > 50}
          title={
            selectedPaths.length > 50 ? "单次移动最多选择 50 项" : undefined
          }
        >
          移动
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

/**
 * The MediaLibrary-worded safety note: removal only drops the MediaFlow
 * configuration entry.  No physical media file or folder in Storage is ever
 * deleted by removing a MediaLibrary.
 */
const MEDIA_SAFETY_NOTE =
  "只会移除 MediaFlow 中的媒体库配置。不会删除 Storage 中的任何媒体文件或文件夹。";

interface MediaLibrarySaveFailureView {
  readonly message: string;
  readonly refreshAuthoritativeState: boolean;
  /** Proven refusal, unconfirmed outcome, or a lost competing-Active race. */
  readonly outcome: LibrarySaveOutcome;
}

/**
 * Maps a MediaLibrary Save failure code to an action-oriented, secret-free
 * message and whether the authoritative Active state must be re-read.  It
 * mirrors the ResourceLibrary Save contract but names the MediaLibrary journey
 * and its own `media_library_*` code family.
 */
export function mediaLibrarySaveFailure(
  code: string,
  details?: AutomationMutationFailureDetails,
  status?: number,
): MediaLibrarySaveFailureView {
  const outcome = classifyLibrarySaveFailure(code, status, details);
  if (outcome === "unknown") {
    return {
      message:
        "响应没有送达或无法解读，候选媒体库可能已经发布。系统不会自动重发；请核对当前 Active 中的实际配置后再决定下一步。",
      refreshAuthoritativeState: true,
      outcome,
    };
  }
  return { ...mediaLibraryRefusal(code, details), outcome };
}

function mediaLibraryRefusal(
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
          "保存失败：当前没有可用的 Active 配置，候选媒体库未保存；请先激活有效配置后重试。",
        refreshAuthoritativeState: true,
      };
    }
    return {
      message:
        "保存失败：当前 Active 配置不可用，候选媒体库未保存；请先修复或替换有效配置后重试。",
      refreshAuthoritativeState: true,
    };
  }
  switch (code) {
    case "configuration_object_referenced":
      return {
        message:
          "媒体库仍被已启用的识别配置引用。请在配置工具更新引用，或保留启用后保存。",
        refreshAuthoritativeState: false,
      };
    case "configuration_credential_missing":
      return {
        message: `未保存，原配置和输入已保留。${details?.nextAction ?? "请补齐部署凭据并重新加载服务环境后再次保存。"}`,
        refreshAuthoritativeState: false,
      };
    case "invalid_request":
      return {
        message:
          "保存失败：候选媒体库未保存，请修正名称、ID、Storage 或根路径后重试。",
        refreshAuthoritativeState: false,
      };
    case "media_library_duplicate":
      return {
        message:
          "保存失败：候选媒体库未保存，媒体库 ID 已存在；旧 Active 仍在使用，请更换 ID 后重试。",
        refreshAuthoritativeState: false,
      };
    case "forbidden":
      return {
        message:
          "保存失败：候选媒体库未保存，当前账号没有保存并激活媒体库所需权限，请切换有权限的账号。",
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
    case "media_library_storage_unavailable":
    case "media_library_storage_check_failed":
    case "media_library_strategy_test_failed":
    case "media_library_destination_check_failed":
    case "media_library_evidence_failed":
      return {
        message:
          "保存失败：候选配置未发布，Storage 或只读检查未通过；旧 Active 仍在使用，请修正后重试。",
        refreshAuthoritativeState: false,
      };
    case "media_library_runtime_failed":
      return {
        message:
          "保存失败：候选配置无法绑定运行时，未发布；旧 Active 仍在使用，请修正后重试。",
        refreshAuthoritativeState: false,
      };
    default:
      return {
        message:
          "保存失败：候选媒体库未保存，当前 Active 未被本次操作替换；请修正问题后重试或刷新状态。",
        refreshAuthoritativeState: code === "transport_unavailable",
      };
  }
}

/** The exact card entry a pending Save belongs to. */
function mediaLibrarySaveKey(editing: boolean, libraryId: string): string {
  return editing ? `edit:${libraryId}` : "add";
}

/** One Save whose publication still needs the operator's explicit read. */
interface PendingMediaLibrarySave {
  readonly mode: "unknown" | "conflict";
  readonly message: string;
  readonly candidate: SaveMediaLibraryOptions;
  readonly editing: boolean;
  /** The binding the Edit form started from; `null` for an Add. */
  readonly baseline: {
    readonly storageId: string;
    readonly rootPath: string;
  } | null;
  /** The exact Storage options the submitted form was filled from. */
  readonly storages: readonly SystemStorage[];
}

/**
 * Whether the exact current Active already is the submitted candidate.  Only
 * the fields a MediaLibrary Save publishes are compared, so a matching
 * name-only edit is never reported as a mismatch.
 */
export function mediaLibraryCandidateMatches(
  candidate: SaveMediaLibraryOptions,
  current: SaveMediaLibraryOptions,
): boolean {
  return (
    candidate.name === current.name &&
    candidate.enabled === current.enabled &&
    candidate.storageId === current.storageId &&
    candidate.rootPath === current.rootPath
  );
}

/** The secret-free current values a verification read can actually prove. */
function describeMediaLibrary(
  library: SaveMediaLibraryOptions,
  storages: readonly SystemStorage[],
): string {
  const storage = storages.find((item) => item.id === library.storageId);
  const storageLabel =
    storage === undefined || storage.name === library.storageId
      ? library.storageId
      : `${storage.name}（${library.storageId}）`;
  const root =
    library.rootPath === "" ? "/（Storage 根目录）" : library.rootPath;
  return `名称“${library.name}”，Storage ${storageLabel}，根路径“${root}”，状态${library.enabled ? "启用" : "停用"}`;
}

/**
 * Maps a MediaLibrary removal failure code to a single action-oriented,
 * secret-free message.  The `active_winner_preserved` durable state is
 * explained first, then the removal-specific `media_library_*` family.
 */
export function mediaLibraryRemovalFailureMessage(
  code: string,
  details?: AutomationMutationFailureDetails,
): string {
  if (details?.durableState === "active_winner_preserved") {
    return "Active 已被其他变更替换，本次移除未执行；当前获胜的 Active 仍为权威。状态已刷新，请检查后重试。";
  }
  switch (code) {
    case "configuration_object_referenced":
      return "该媒体库仍被识别配置引用。请在配置工具更新引用后再移除。";
    case "media_library_removal_stale":
      return "移除确认已过期：Active 配置在预览后发生了变化，本次移除未执行；请重新获取预览并再次确认。";
    case "media_library_disabled":
      return "所选媒体库已停用，不能移除；请刷新后选择已启用的媒体库。";
    case "media_library_not_found":
      return "所选媒体库不在当前 Active 配置中，可能已被移除或停用；请刷新后重试。";
    case "forbidden":
      return "当前账号没有移除媒体库所需权限，请切换有权限的账号。";
    case "configuration_conflict":
    case "configuration_version_conflict":
      return "Active 配置已被其他变更替换，本次移除未执行；请刷新后重试。";
    case "media_library_validation_failed":
    case "media_library_storage_check_failed":
    case "media_library_strategy_test_failed":
    case "media_library_destination_check_failed":
    case "media_library_evidence_failed":
      return "移除未发布：移除该媒体库后的配置未通过完整校验；原 Active 仍在使用，Storage 未被修改。";
    case "media_library_runtime_failed":
    case "media_library_persistence_failed":
    case "configuration_unavailable":
      return "移除未发布：配置服务暂不可用；原 Active 仍在使用，请稍后重试。";
    default:
      return "移除未执行，配置与 Storage 均未被修改；请刷新状态后重试。";
  }
}

/**
 * The right-side three-step Add MediaLibrary drawer: 基本信息 → 存储位置 → 确认.
 * It is an operator-invoked action surface only; the page keeps it closed on
 * mount, re-entry, reload and authentication recovery.  Escape, the close
 * control and 取消 all dismiss it, and inline validation keeps correctable
 * input in place rather than discarding a rejected candidate.
 */
interface AddMediaLibraryDrawerProps {
  readonly open: boolean;
  readonly storages: readonly SystemStorage[];
  readonly onClose: () => void;
  /** Final owner close after the shared exit already played (discard path). */
  readonly onClosed?: () => void;
  readonly onSave: (candidate: SaveMediaLibraryOptions) => void;
  readonly saving: boolean;
  readonly saveError: string | null;
  readonly initial?: SaveMediaLibraryOptions;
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
 * The Add/Edit MediaLibrary configuration card.
 *
 * The explicit Edit intent opens this card immediately in its reading state:
 * only the exact projection the backend returns can seed the form and its
 * checked Save fence. A failed read keeps the card open with the existing
 * re-read path and no candidate to submit.
 */
export function AddMediaLibraryDrawer(props: AddMediaLibraryDrawerProps) {
  if (!props.open) return null;
  return <MediaLibraryConfigCard {...props} />;
}

function MediaLibraryConfigCard({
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
}: AddMediaLibraryDrawerProps) {
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const formLayerRef = useRef<HTMLDivElement | null>(null);
  const attemptCloseRef = useRef<() => void>(() => {});
  const firstStorageId = initial?.storageId ?? storages[0]?.id ?? "";
  const [step, setStep] = useState(1);
  const [baseline, setBaseline] = useState(() => ({
    name: initial?.name ?? "",
    mediaLibraryId: initial?.mediaLibraryId ?? "",
    storageId: firstStorageId,
    rootPath: initial?.rootPath ?? "media",
    enabled: initial?.enabled ?? true,
  }));
  const [name, setName] = useState(initial?.name ?? "");
  const [mediaLibraryId, setMediaLibraryId] = useState(
    initial?.mediaLibraryId ?? "",
  );
  const [storageId, setStorageId] = useState(firstStorageId);
  const [rootPath, setRootPath] = useState(initial?.rootPath ?? "media");
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [validationError, setValidationError] = useState<string | null>(null);
  const seededProjectionRef = useRef(initial);
  useEffect(() => {
    if (initial === undefined || seededProjectionRef.current === initial) {
      return;
    }
    seededProjectionRef.current = initial;
    const seeded = {
      name: initial.name,
      mediaLibraryId: initial.mediaLibraryId,
      storageId: initial.storageId,
      rootPath: initial.rootPath,
      enabled: initial.enabled,
    };
    setBaseline(seeded);
    setName(seeded.name);
    setMediaLibraryId(seeded.mediaLibraryId);
    setStorageId(seeded.storageId);
    setRootPath(seeded.rootPath);
    setEnabled(seeded.enabled);
    setValidationError(null);
    setStep(1);
  }, [initial]);
  const selectedStorageId = storages.some((storage) => storage.id === storageId)
    ? storageId
    : (storages[0]?.id ?? "");
  const baselineStorageId =
    baseline.storageId !== "" ? baseline.storageId : (storages[0]?.id ?? "");
  const currentDraft = {
    name,
    mediaLibraryId,
    storageId: selectedStorageId,
    rootPath,
    enabled,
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
    onDiscard: () => {
      setName(baseline.name);
      setMediaLibraryId(baseline.mediaLibraryId);
      setStorageId(baselineStorageId);
      setRootPath(baseline.rootPath);
      setEnabled(baseline.enabled);
      setValidationError(null);
      setStep(1);
    },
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

  // A pending explicit Edit read keeps the stable card. Focus moves to the
  // close control until editable content is ready, then to the first field.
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
    nameInputRef.current?.focus({ preventScroll: true });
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
      setValidationError("请输入媒体库名称。");
      return false;
    }
    if (
      name.length > 120 ||
      name.includes("\u0000") ||
      name.includes("\r") ||
      name.includes("\n")
    ) {
      setValidationError("媒体库名称不能超过 120 个字符，且不能包含控制字符。");
      return false;
    }
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(mediaLibraryId)) {
      setValidationError(
        "媒体库 ID 仅支持小写字母、数字和连字符，长度为 1-64。",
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

  const save = () => {
    if (!validateBasics() || !validateStorage()) return;
    onSave({
      mediaLibraryId: mediaLibraryId.trim(),
      name: name.trim(),
      enabled,
      storageId: selectedStorageId,
      rootPath: rootPath.trim(),
    });
  };

  const selectedStorage = storages.find(
    (storage) => storage.id === selectedStorageId,
  );
  const selectedStorageName =
    selectedStorage?.name ??
    (selectedStorageId === "" ? "未选择" : selectedStorageId);
  const title = editing ? "编辑媒体库" : "添加媒体库";
  const cardBody = reading ? (
    <div className="mf-modal-card-status">
      <p role="status">正在读取该媒体库的精确保存状态与当前 Active 配置…</p>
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
      <ol className="mf-files-drawer-steps" aria-label="媒体库配置步骤">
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
            <p className="mf-files-drawer-helper">设置媒体库的基本信息</p>
            <label htmlFor="mf-media-library-name">名称 *</label>
            <input
              id="mf-media-library-name"
              ref={nameInputRef}
              placeholder="例如：电影库"
              maxLength={120}
              value={name}
              disabled={fieldsDisabled}
              onChange={(event) => {
                setValidationError(null);
                setName(event.target.value);
              }}
            />
            <small>请输入易于识别的名称</small>
            <label htmlFor="mf-media-library-id">媒体库 ID *</label>
            <input
              id="mf-media-library-id"
              placeholder="例如：movies"
              maxLength={64}
              value={mediaLibraryId}
              disabled={editing || fieldsDisabled}
              onChange={(event) => {
                setValidationError(null);
                setMediaLibraryId(event.target.value);
              }}
            />
            <small>仅支持小写字母、数字、连字符，创建后不可修改</small>
            <label
              className="mf-files-toggle"
              htmlFor="mf-media-library-enabled"
            >
              <span>状态</span>
              <input
                id="mf-media-library-enabled"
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
            <small>关闭后将在媒体库列表中隐藏，但不会删除数据</small>
          </div>
        )}
        {step === 2 && (
          <div className="mf-files-drawer-panel">
            <h3>存储位置</h3>
            <p className="mf-files-drawer-helper">
              选择 Storage，并设置安全的相对根路径
            </p>
            <label htmlFor="mf-media-library-storage">Storage *</label>
            <select
              id="mf-media-library-storage"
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
            <label htmlFor="mf-media-library-root">媒体库根路径 *</label>
            <input
              id="mf-media-library-root"
              maxLength={4096}
              value={rootPath}
              disabled={fieldsDisabled}
              onChange={(event) => {
                setValidationError(null);
                setRootPath(event.target.value);
              }}
            />
            <small>
              仅填写 Storage
              内的相对路径，作为已整理媒体的目标根目录，不会访问任意主机路径
            </small>
          </div>
        )}
        {step === 3 && (
          <div className="mf-files-drawer-panel">
            <h3>确认</h3>
            <p className="mf-files-drawer-helper">
              确认 MediaLibrary 配置后再保存
            </p>
            <dl className="mf-files-drawer-summary">
              <div>
                <dt>名称</dt>
                <dd>{name || "未填写"}</dd>
              </div>
              <div>
                <dt>媒体库 ID</dt>
                <dd>{mediaLibraryId || "未填写"}</dd>
              </div>
              <div>
                <dt>Storage</dt>
                <dd>{selectedStorageName}</dd>
              </div>
              <div>
                <dt>根路径</dt>
                <dd>{rootPath === "" ? "/（Storage 根目录）" : rootPath}</dd>
              </div>
              <div>
                <dt>状态</dt>
                <dd>{enabled ? "启用" : "停用"}</dd>
              </div>
            </dl>
            <p className="mf-files-drawer-note">
              保存会验证并激活这个
              MediaLibrary。被拒绝时候选配置不会发布，Storage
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
        titleId="mf-media-library-config-title"
        accessibleName={title}
        description={
          editing
            ? "编辑只提交当前读到的精确 Active 配置；被拒绝时旧 Active 与 Storage 内容均保持不变。"
            : "保存会验证并激活完整的 MediaLibrary 配置；被拒绝时候选配置不会发布，Storage 内容不受影响。"
        }
        closeLabel={editing ? "关闭编辑媒体库" : "关闭添加媒体库"}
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

/**
 * The explicit MediaLibrary removal confirmation, bound to the selected library
 * and the exact previewed Active revision.  It names the library, Storage and
 * relative root, reports managed-configuration references that block removal,
 * and makes unmistakable that only the MediaFlow configuration is removed while
 * every physical media file in Storage is preserved.
 */
export function DeleteMediaLibraryDialog({
  preview,
  loading,
  error,
  mismatched,
  removing,
  onCancel,
  onConfirm,
  onRefreshPreview,
}: {
  readonly preview: MediaLibraryRemovalPreviewModel | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly mismatched: boolean;
  readonly removing: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly onRefreshPreview: () => void;
}) {
  const navigate = useNavigate();
  const referenced = (preview?.references.total ?? 0) > 0;
  const disabledLibrary = preview !== null && !preview.mediaLibrary.enabled;
  const blocked =
    loading || preview === null || referenced || mismatched || disabledLibrary;
  const libraryName = preview?.mediaLibrary.name ?? "";
  return (
    <ModalDialog
      title="移除媒体库"
      onClose={onCancel}
      busy={removing}
      footer={
        <>
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={onCancel}
            disabled={removing}
          >
            取消
          </button>
          <button
            type="button"
            className="mf-button mf-button-danger"
            onClick={onConfirm}
            disabled={blocked || removing}
            aria-busy={removing}
          >
            {removing ? "移除中…" : "移除媒体库"}
          </button>
        </>
      }
    >
      {error !== null && (
        <p className="mf-dialog-error" role="alert">
          {error}
        </p>
      )}
      {loading && <p className="mf-dialog-hint">正在读取媒体库信息…</p>}
      {mismatched && (
        <p className="mf-dialog-error" role="alert">
          当前预览与所选媒体库不一致，已阻止移除；请重新获取预览后再确认。
        </p>
      )}
      {preview !== null && (
        <>
          <div className="mf-removal-heading">
            <span className="mf-removal-warning-icon" aria-hidden="true">
              !
            </span>
            <h4>确定移除“{libraryName}”吗？</h4>
          </div>
          <dl className="mf-removal-summary">
            <div>
              <dt>媒体库</dt>
              <dd>{libraryName}</dd>
            </div>
            <div>
              <dt>存储</dt>
              <dd>{preview.storage?.name ?? preview.mediaLibrary.storageId}</dd>
            </div>
            <div>
              <dt>路径</dt>
              <dd>
                {preview.mediaLibrary.rootPath === ""
                  ? "/"
                  : "/" + preview.mediaLibrary.rootPath}
              </dd>
            </div>
          </dl>
          {disabledLibrary && (
            <p className="mf-dialog-error" role="alert">
              该媒体库当前处于停用状态，不能移除；请刷新后选择已启用的媒体库。
            </p>
          )}
          {referenced ? (
            <div className="mf-removal-references" role="alert">
              <p>
                该媒体库仍被 {preview.references.total}{" "}
                个托管配置对象引用，不能移除：
              </p>
              <ul>
                {preview.references.items.map((item) => (
                  <li key={`${item.section}:${item.id}`}>
                    <Link
                      to="/rules"
                      onClick={() => {
                        rememberRulesDirectCard({
                          kind: "recognition-view",
                          id: item.id,
                        });
                        onCancel();
                      }}
                    >
                      识别配置 · {item.id}
                    </Link>
                  </li>
                ))}
                {preview.references.truncated && <li>… 更多引用已省略</li>}
              </ul>
              <button
                type="button"
                className="mf-link-button"
                onClick={() => {
                  onCancel();
                  navigate({ to: "/rules" });
                }}
              >
                前往整理规则查看引用
              </button>
            </div>
          ) : (
            <p className="mf-removal-unreferenced" role="status">
              <Icon name="info" /> 未发现自动化任务或整理规则引用
            </p>
          )}
          <div className="mf-removal-safety" role="note">
            {MEDIA_SAFETY_NOTE}
          </div>
        </>
      )}
      {error !== null && !removing && (
        <p className="mf-dialog-hint">
          <button
            type="button"
            className="mf-link-button"
            onClick={onRefreshPreview}
          >
            重新获取预览并重审
          </button>
        </p>
      )}
    </ModalDialog>
  );
}

function MediaLibraryHeader({
  canAdd,
  addDisabledReason,
  onOpenDrawer,
  onOpenOperations,
}: {
  readonly canAdd: boolean;
  readonly addDisabledReason: string | null;
  readonly onOpenDrawer: () => void;
  readonly onOpenOperations: () => void;
}) {
  return (
    <PageHeader
      className="mf-files-header"
      title="媒体库"
      headingLevel={1}
      description="选择媒体库，浏览其中的文件。媒体库用于存放已整理的媒体文件，支持文件的常规操作。"
      actionsClassName="mf-files-header-actions"
      actions={
        <>
          {/* Reading this library's own durable operation status never depends on
              the Add permission or a resolvable Storage: a viewer keeps it. */}
          <button
            id="mf-media-library-operation-status-button"
            className="mf-button mf-button-primary"
            type="button"
            onClick={onOpenOperations}
          >
            当前页面操作状态
          </button>
          <button
            id="mf-add-media-library-button"
            className="mf-button mf-button-primary"
            type="button"
            onClick={onOpenDrawer}
            disabled={!canAdd}
            title={addDisabledReason ?? undefined}
          >
            + 添加媒体库
          </button>
        </>
      }
    />
  );
}

export function MediaLibraryFilesPage() {
  const token = useAuthToken();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const initialBrowse = useMemo(() => readInitialBrowseState(), []);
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
  const [view, setView] = useState<MediaView>("list");
  // Presentation state lives above the directory read: a first uncached read
  // unmounts the browse body, but the operator's current-page order and column
  // widths stay for the same page session.
  const [filesSort, setFilesSort] = useState<FilesSortState | null>(null);
  const [filesColumnWidths, setFilesColumnWidths] =
    useState<FilesColumnWidths | null>(null);
  // Operator-invoked action state for the Add drawer and the removal dialog.
  // Mount, re-entry, reload and authentication reconnect all start with both
  // closed: neither survives as durable page state.
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerInvokerId, setDrawerInvokerId] = useState<string | null>(null);
  const editDrawerInvokerRef = useRef<HTMLElement | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [editTargetId, setEditTargetId] = useState<string | null>(null);
  const [editReading, setEditReading] = useState(false);
  const [editReadError, setEditReadError] = useState<string | null>(null);
  // Fences a late explicit-Edit read after the card was closed or a different
  // intent started: a resolved projection can never reopen it or replace a
  // newer one.
  const editRequestRef = useRef(0);
  const drawerExit = useModalCardExit();
  const [editInitial, setEditInitial] = useState<
    SaveMediaLibraryOptions | undefined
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
    ReadonlyMap<string, PendingMediaLibrarySave>
  >(() => new Map());
  const saveRecoveriesRef =
    useRef<ReadonlyMap<string, PendingMediaLibrarySave>>(saveRecoveries);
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
    readonly rootPath: string;
  } | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [removalDialogId, setRemovalDialogId] = useState<string | null>(null);
  const [removalError, setRemovalError] = useState<string | null>(null);
  // Direct-file command state.  A command dialog is operator-invoked only: it
  // never survives mount, reload or authentication reconnect, and an admitted
  // command is never re-submitted automatically.
  // A proven Tasks/run deep link pre-selects the exact local operation *and*
  // its exact originating library.  The browser hint only selects; the durable
  // read under that library's own authority still decides whether the operation
  // is readable and what it says.  Using the URL's proven identity (rather than
  // today's first enabled library) keeps the journey correct when the
  // originating library has since been disabled or removed.
  const [dialog, setDialog] = useState<MediaFilesDialog>(() =>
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
  const [editorStale, setEditorStale] = useState(false);
  const [editorSaved, setEditorSaved] = useState(false);
  // The MediaLibrary transfer journey.  A transfer dialog is operator-invoked
  // only, its error survives a recoverable failure so the entered context stays
  // correctable, and the admitted durable identity is the one the dialog
  // follows — a refresh or reconnect never resubmits the mutation.
  const [transferError, setTransferError] = useState<string | null>(null);
  const [admittedTransferId, setAdmittedTransferId] = useState<string | null>(
    null,
  );
  // Auxiliary to the browse boundary: the Add prerequisites (an Active
  // configuration and at least one enabled Storage) come from system status,
  // never from the MediaLibrary list, so a status hiccup only disables Add.
  const statusQuery = useQuery(systemStatusQueryOptions(token));
  const status = statusQuery.data;
  const eligibleStorages: readonly SystemStorage[] = useMemo(
    () => status?.storages.filter((item) => item.enabled) ?? [],
    [status?.storages],
  );
  const canAddMediaLibrary =
    Boolean(status?.configurationActive) && eligibleStorages.length > 0;
  // While the parallel system-status read is still outstanding, the Add entry
  // states that wait instead of claiming “no Active configuration” for a
  // status that simply has not arrived yet.
  const statusAwaiting = statusQuery.data === undefined && !statusQuery.isError;
  const addDisabledReason = statusAwaiting
    ? "正在读取系统状态,完成后即可判断能否添加媒体库"
    : status?.configurationActive
      ? eligibleStorages.length > 0
        ? null
        : "当前 Active 配置没有可用的已启用 Storage,请先启用 Storage"
      : "当前没有 Active 配置,请先激活配置";
  const listQuery = useQuery(mediaLibraryListQueryOptions(token));
  const libraries = useMemo(
    () => listQuery.data?.items ?? [],
    [listQuery.data],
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
    const saved = readDeleteAdmission("media", activeLibraryId);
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
  const statusReady = libraries.length > 0 && !invalidPath;
  const filesQuery = useQuery(
    mediaLibraryFilesQueryOptions(
      token,
      {
        mediaLibraryId: activeLibraryId,
        path: effectivePath,
        cursor,
      },
      statusReady,
    ),
  );
  // Slice52 RO-3: the first MediaLibrary-list wait and the first directory
  // wait are revealed only when that exact read is genuinely slow; a fast or
  // cached return shows its ready content directly, and an error branch is
  // never held behind the reveal window.
  const librariesAwaiting = listQuery.data === undefined && !listQuery.isError;
  const showLibrariesWait = useReadReveal(librariesAwaiting);
  const filesAwaiting =
    statusReady && filesQuery.data === undefined && !filesQuery.isError;
  const showFilesWait = useReadReveal(filesAwaiting);

  const resetBrowseState = () => {
    setSelectedFiles(new Set());
    setCursor(null);
    setCursorHistory([]);
  };

  // Refresh boundary: a refresh drops the selection and repeats only the
  // bounded live read; the selected library and current path are preserved so a
  // still-valid location stays where the operator was.
  const refreshBrowse = (refetch: () => void) => {
    setSelectedFiles(new Set());
    refetch();
  };

  const libraryNotice = useMemo(() => {
    if (
      initialBrowse.requestedLibraryId === "" ||
      libraries.length === 0 ||
      libraries.some((item) => item.id === initialBrowse.requestedLibraryId)
    ) {
      return null;
    }
    return `媒体库“${initialBrowse.requestedLibraryId}”不可用或已停用，已切换到“${libraries[0]?.name ?? libraries[0]?.id ?? ""}”。`;
  }, [initialBrowse.requestedLibraryId, libraries]);

  /**
   * True while the address still names a MediaLibrary that is not enabled in
   * the Active runtime. The live read then belongs to a different library, so
   * the address must not keep the stale request next to a foreign directory.
   */
  const requestedLibraryUnavailable =
    libraries.length > 0 &&
    selectedLibraryId !== "" &&
    activeLibraryId !== "" &&
    selectedLibraryId !== activeLibraryId;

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
    // A command dialog belongs to one exact library; switching library closes it
    // rather than letting it act on a different authority than it describes.
    setDialog(null);
    setCommandError(null);
    setCommandResult(null);
    resetBrowseState();
  };

  // Add drawer open/close keep operator focus recoverable: the invoking control
  // is remembered on open and refocused on close, and a fresh open never
  // carries a prior save error or the disabled-save handoff notice forward.
  const updateSaveRecovery = (
    editing: boolean,
    libraryId: string,
    next: PendingMediaLibrarySave | null,
  ) => {
    const key = mediaLibrarySaveKey(editing, libraryId);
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
  const requestRemoval = (id: string) => {
    setRemovalError(null);
    setRemovalDialogId(id);
  };

  const applyPublishedLibraryState = (
    model: {
      readonly id: string;
      readonly name: string;
      readonly enabled: boolean;
    },
    candidate: SaveMediaLibraryOptions,
    baseline: {
      readonly storageId: string;
      readonly rootPath: string;
    } | null,
  ) => {
    const savedId = model.enabled ? model.id : "";
    setSelectedLibraryId(savedId);
    setInvalidPath(false);
    const bindingChanged =
      baseline !== null &&
      (baseline.storageId !== candidate.storageId ||
        baseline.rootPath !== candidate.rootPath);
    const nextPath = model.enabled && !bindingChanged ? path : "";
    setPath(nextPath);
    resetBrowseState();
    syncLibraryRouteState(savedId, nextPath);
    if (bindingChanged && model.enabled) {
      const rootQueryKey = mediaLibraryFilesQueryOptions(token, {
        mediaLibraryId: savedId,
        path: "",
        cursor: null,
      }).queryKey;
      const rootQuery = queryClient
        .getQueryCache()
        .find({ queryKey: rootQueryKey });
      // The library ID survives a rebind; its cached directories and cursors do not.
      queryClient.removeQueries({
        queryKey: [MEDIA_LIBRARY_FILES_QUERY_KEY, { mediaLibraryId: savedId }],
        predicate: (query) => query !== rootQuery,
      });
      void queryClient.resetQueries({ queryKey: rootQueryKey, exact: true });
    }
    setSaveNotice(
      model.enabled
        ? null
        : `媒体库“${model.name}”已保存，但当前为停用状态：不会出现在媒体库列表中，也无法浏览其中的文件；Storage 中的文件未被改动。可在配置页面启用后再来浏览。`,
    );
    void queryClient.invalidateQueries({ queryKey: ["media-libraries"] });
    void queryClient.invalidateQueries({ queryKey: ["system-status"] });
  };

  // Page-local Save publishes an Active successor. The result
  // is never auto-retried: an unknown transport outcome leaves the candidate
  // unconfirmed, and only an explicit verification read decides the next step.
  const saveMediaLibraryMutation = useMutation({
    mutationFn: (input: SaveMediaLibraryOptions) =>
      editTargetId !== null &&
      editExpected !== undefined &&
      editTargetId === input.mediaLibraryId
        ? editMediaLibrary(token, { ...input, ...editExpected })
        : saveMediaLibrary(token, input),
    retry: false,
    onSuccess: (result, candidate) => {
      if (!result.ok) {
        const failure = mediaLibrarySaveFailure(
          result.code,
          result.details,
          result.status,
        );
        if (failure.outcome === "definite") {
          setSaveError(failure.message);
        } else {
          setSaveError(null);
          updateSaveRecovery(editTargetId !== null, candidate.mediaLibraryId, {
            mode: failure.outcome,
            message: failure.message,
            candidate,
            editing: editTargetId !== null,
            baseline: editBaselineRef.current,
            storages:
              editTargetId === null ? eligibleStorages : (editStorages ?? []),
          });
        }
        if (failure.refreshAuthoritativeState) {
          void queryClient.invalidateQueries({ queryKey: ["media-libraries"] });
          void queryClient.invalidateQueries({ queryKey: ["system-status"] });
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
      // A successful Save also returns through the shared exit; a disabled
      // library focuses the existing enable entry after the card is gone.
      drawerExit.beginClose(() => {
        closeDrawer();
        if (!wasEditing) return;
        requestAnimationFrame(() => {
          if (result.model.enabled && editInvoker?.isConnected) return;
          document.getElementById("mf-media-library-enable-handoff")?.focus();
        });
      });
    },
    onError: (_error, candidate) => {
      setSaveError(null);
      updateSaveRecovery(editTargetId !== null, candidate.mediaLibraryId, {
        mode: "unknown",
        message:
          "响应没有送达或无法解读，候选媒体库可能已经发布。系统不会自动重发；请核对当前 Active 中的实际配置后再决定下一步。",
        candidate,
        editing: editTargetId !== null,
        baseline: editBaselineRef.current,
        storages:
          editTargetId === null ? eligibleStorages : (editStorages ?? []),
      });
      void queryClient.invalidateQueries({ queryKey: ["media-libraries"] });
      void queryClient.invalidateQueries({ queryKey: ["system-status"] });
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
    const key = mediaLibrarySaveKey(
      recovery.editing,
      recovery.candidate.mediaLibraryId,
    );
    setVerifyReading(true);
    setVerifyError(null);
    const result = await fetchMediaLibraryEdit(
      token,
      recovery.candidate.mediaLibraryId,
    );
    if (verifyRequestRef.current !== requestId) return;
    if (saveRecoveriesRef.current.get(key) !== recovery) return;
    setVerifyReading(false);
    if (!result.ok) {
      if (result.code === "media_library_not_found") {
        updateSaveRecovery(
          recovery.editing,
          recovery.candidate.mediaLibraryId,
          null,
        );
        if (recovery.editing) {
          setVerifiedNotice(
            "已核对：该媒体库不在当前 Active 中；你的输入已保留。请关闭卡片并刷新媒体库列表。",
          );
          setVerified("unavailable");
          return;
        }
        setVerifiedNotice(
          "已核对：当前 Active 中没有该媒体库 ID。你的输入已保留，可明确再次保存。",
        );
        return;
      }
      setVerifyError(
        "无法核对当前配置：读取未成功，本次保存结果仍未确认。你的输入和待核对状态已保留，请稍后再次核对。",
      );
      return;
    }
    const current = result.model.library;
    if (mediaLibraryCandidateMatches(recovery.candidate, current)) {
      updateSaveRecovery(
        recovery.editing,
        recovery.candidate.mediaLibraryId,
        null,
      );
      setVerifiedNotice(
        `已核对：当前 Active 中的媒体库已是本次提交的配置（${describeMediaLibrary(current, result.model.storages)}）。${recovery.mode === "unknown" ? "原请求结果仍未确认。" : ""}当前配置无需再次保存；关闭卡片即可继续。`,
      );
      setVerified("published");
      applyPublishedLibraryState(
        {
          id: current.mediaLibraryId,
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
      recovery.candidate.mediaLibraryId,
      null,
    );
    setVerifiedNotice(
      `已核对当前 Active：${describeMediaLibrary(current, result.model.storages)}。它与本次提交不同；你的输入已保留。如要继续，请明确保存：它会以刚核对到的 Active 版本为基准。`,
    );
    if (recovery.editing) {
      setEditExpected({
        expectedRevisionId: result.model.activeRevisionId,
        expectedVersion: result.model.activeVersion,
        expectedDigest: result.model.activeDigest,
      });
    }
  };

  const openMediaLibraryEdit = async (id: string) => {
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
    const result = await fetchMediaLibraryEdit(token, id);
    if (editRequestRef.current !== requestId) return;
    setEditReading(false);
    if (!result.ok) {
      setEditReadError(
        result.code === "transport_unavailable"
          ? "无法读取媒体库编辑信息，结果未知且未自动重试。没有提交任何更改。请重新读取；若仍失败，请检查连接并刷新 Active 状态。"
          : "无法读取媒体库编辑信息，未执行任何更改。请重新读取；若仍失败，请刷新 Active 状态、确认权限和媒体库状态。",
      );
      return;
    }
    if (
      !result.model.storages.some(
        (storage) => storage.id === result.model.library.storageId,
      )
    ) {
      setEditReadError(
        "当前 Active 媒体库绑定的 Storage 无法在编辑表单中表示，未执行任何更改。请刷新或修复 Active 配置后重新读取。",
      );
      return;
    }
    setEditInitial(result.model.library);
    setEditStorages(result.model.storages);
    editBaselineRef.current = {
      storageId: result.model.library.storageId,
      rootPath: result.model.library.rootPath,
    };
    setEditExpected({
      expectedRevisionId: result.model.activeRevisionId,
      expectedVersion: result.model.activeVersion,
      expectedDigest: result.model.activeDigest,
    });
  };

  // The removal preview is read against the exact Active revision; the
  // confirmation binds that same revision/version/digest and library id, so a
  // stale snapshot can never authorize a removal of a different Active.
  const removalPreviewQuery = useQuery({
    queryKey: ["media-library-removal", removalDialogId],
    queryFn: () => {
      if (removalDialogId === null) throw new Error("unreachable");
      return fetchMediaLibraryRemovalPreview(token, removalDialogId);
    },
    enabled: removalDialogId !== null && token !== null,
    retry: false,
  });
  const removalPreview: MediaLibraryRemovalPreviewModel | null =
    removalPreviewQuery.data !== undefined && removalPreviewQuery.data.ok
      ? removalPreviewQuery.data.model
      : null;

  // Confirmed removal deletes only the MediaLibrary configuration, never files.
  // An unknown transport outcome is not auto-retried; a stale/conflict result
  // re-reads the preview so the operator confirms against the current Active.
  const removalMutation = useMutation({
    mutationFn: (input: {
      readonly id: string;
      readonly expected: {
        readonly revisionId: string;
        readonly version: number;
        readonly digest: string;
        readonly libraryId: string;
      };
    }) => removeMediaLibrary(token, input.id, input.expected),
    retry: false,
    onSuccess: (result) => {
      if (!result.ok) {
        setRemovalError(
          mediaLibraryRemovalFailureMessage(result.code, result.details),
        );
        if (
          result.code === "media_library_removal_stale" ||
          result.code === "configuration_conflict" ||
          result.code === "configuration_version_conflict"
        ) {
          void queryClient.invalidateQueries({
            queryKey: ["media-library-removal", removalDialogId],
          });
        }
        if (result.status >= 500 || result.code === "transport_unavailable") {
          void queryClient.invalidateQueries({ queryKey: ["media-libraries"] });
          void queryClient.invalidateQueries({ queryKey: ["system-status"] });
        }
        return;
      }
      setRemovalError(null);
      setRemovalDialogId(null);
      setSelectedLibraryId("");
      setInvalidPath(false);
      setPath("");
      resetBrowseState();
      syncLibraryRouteState("", "");
      void queryClient.invalidateQueries({ queryKey: ["media-libraries"] });
      void queryClient.invalidateQueries({ queryKey: ["system-status"] });
    },
    onError: () => {
      setRemovalError(
        "移除结果未知，未自动重试；该媒体库配置可能仍然存在。请刷新 Active 状态后核查。",
      );
      void queryClient.invalidateQueries({ queryKey: ["media-libraries"] });
    },
  });

  // Rename/Delete success must clear or remap exactly the affected selection;
  // unrelated sibling selections stay independent.  The
  // live read remains the only authority — this only forgets local memory that
  // the known result proves stale.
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
    [],
  );

  // Every MediaLibrary mutation goes through the media-scoped command route,
  // which admits and executes it against the exact Active MediaLibrary.  The
  // mutation is never retried: an unknown transport outcome is reported and the
  // operator recovers by refreshing the live listing.
  const commandMutation = useMutation({
    mutationFn: ({ options }: { readonly options: DirectFileCommandOptions }) =>
      submitMediaLibraryDirectCommand(token, activeLibraryId, options),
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
            clearDeleteAdmission("media", activeLibraryId);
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
            mediaLibraryCommandFailure(result.code, result.details),
          );
          setEditorStale(true);
          return;
        }
        setCommandError(
          mediaLibraryCommandFailure(result.code, result.details),
        );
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
          mediaLibraryCommandFailure(result.model.errorCategory ?? "", {
            durableState: result.model.durableState,
          }),
        );
        return;
      }
      setCommandError(null);
      void queryClient.invalidateQueries({
        queryKey: [MEDIA_LIBRARY_FILES_QUERY_KEY],
      });
      void queryClient.invalidateQueries({ queryKey: ["system-status"] });
      if (dialog?.kind === "editor") {
        setEditorStale(false);
        if (variables.options.operation === "save_text") {
          // The exact saved version is authoritative: refresh the editor
          // evidence so the next Save submits the current version, and keep the
          // editor open for consecutive saves.
          setEditorSaved(true);
          void queryClient
            .refetchQueries({
              queryKey: [
                MEDIA_LIBRARY_TEXT_QUERY_KEY,
                activeLibraryId,
                dialog.path,
              ],
              exact: true,
            })
            .then(() => {
              const refreshed = queryClient.getQueryData<{
                readonly ok: boolean;
              }>([MEDIA_LIBRARY_TEXT_QUERY_KEY, activeLibraryId, dialog.path]);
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
      setCommandResult(null);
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
        "命令结果未知,未自动重试;请刷新目录核实当前状态后再决定下一步。",
      );
    },
  });

  // The media transfer admission is the one explicit submission: the impact
  // read and this mutation are the only requests that can create the durable
  // transfer, and the response is the queued identity the dialog then follows.
  const transferMutation = useMutation({
    mutationFn: (input: {
      readonly operation: "copy" | "move";
      readonly paths: readonly string[];
      readonly destinationMediaLibraryId: string;
      readonly destinationDirectory: string;
      readonly conflictMode: TransferConflictMode;
      readonly manifestDigest: string;
    }) =>
      submitMediaLibraryTransfer(token, activeLibraryId, {
        operation: input.operation,
        paths: input.paths,
        destinationMediaLibraryId: input.destinationMediaLibraryId,
        destinationDirectory: input.destinationDirectory,
        conflictMode: input.conflictMode,
        manifestDigest: input.manifestDigest,
      }),
    retry: false,
    onSuccess: (result) => {
      if (!result.ok) {
        setTransferError(
          mediaLibraryTransferFailure(result.code, {
            durableState: result.details?.durableState,
          }),
        );
        return;
      }
      setTransferError(null);
      // Admission only: the durable queued identity is followed through the
      // media-scoped projection; live source and destination truth is
      // refreshed when the terminal projection arrives.
      setAdmittedTransferId(result.model.taskId);
    },
    onError: () => {
      setTransferError(
        "传输结果未知,未自动重试;请刷新来源与目标目录核实当前状态后再决定下一步。",
      );
      void queryClient.invalidateQueries({
        queryKey: [MEDIA_LIBRARY_FILES_QUERY_KEY],
      });
    },
  });

  // Terminal projection: refresh authoritative source/destination truth and
  // prune only the selection whose physical truth changed.  A Copy leaves the
  // source present, so only a Move whose known effect proves the source no
  // longer exists may prune the selection; skipped, partial and uncertain
  // sources keep their selection.
  const handleTransferTerminal = useCallback(
    (projection: TransferProjectionModel) => {
      void queryClient.invalidateQueries({
        queryKey: [MEDIA_LIBRARY_FILES_QUERY_KEY],
      });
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

  const editorPath = dialog?.kind === "editor" ? dialog.path : null;
  const editorQuery = useQuery({
    queryKey: [MEDIA_LIBRARY_TEXT_QUERY_KEY, activeLibraryId, editorPath],
    queryFn: () => {
      if (editorPath === null) throw new Error("unreachable");
      return fetchMediaLibraryTextFile(token, activeLibraryId, editorPath);
    },
    enabled: editorPath !== null && token !== null,
    retry: false,
  });
  const editorState: TextEditorState = {
    loading: editorQuery.isFetching,
    loadError:
      editorQuery.data !== undefined && !editorQuery.data.ok
        ? mediaLibraryCommandFailure(editorQuery.data.code)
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
            ? mediaLibraryCommandFailure(commandResult.errorCategory ?? "", {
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
    queryKey: [
      MEDIA_LIBRARY_DELETE_IMPACT_QUERY_KEY,
      activeLibraryId,
      deletePathsKey,
    ],
    queryFn: () => {
      if (deletePaths === null) throw new Error("unreachable");
      return fetchMediaLibraryDeleteImpact(token, activeLibraryId, deletePaths);
    },
    enabled: deletePaths !== null && token !== null,
    retry: false,
  });
  const deleteTaskId =
    pendingDelete?.libraryId === activeLibraryId
      ? pendingDelete.requestId
      : null;
  const deleteStatusQuery = useQuery({
    queryKey: ["media-library-delete-status", activeLibraryId, deleteTaskId],
    queryFn: () => {
      if (deleteTaskId === null) throw new Error("unreachable");
      return fetchMediaLibraryDeleteStatus(
        token,
        activeLibraryId,
        deleteTaskId,
      );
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
      ? mediaLibraryCommandFailure(deleteStatusQuery.data.code)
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
      void queryClient.invalidateQueries({
        queryKey: [MEDIA_LIBRARY_FILES_QUERY_KEY],
      });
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
      clearDeleteAdmission("media", activeLibraryId);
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
    if (!saveDeleteAdmission("media", activeLibraryId, saved)) {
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

  // Rename must return the version evidence the backend issued for this exact
  // entry, so the dialog loads it before the operator can submit.
  const renamePath = dialog?.kind === "rename" ? dialog.path : null;
  const renameEvidenceQuery = useQuery({
    queryKey: [
      MEDIA_LIBRARY_RENAME_EVIDENCE_QUERY_KEY,
      activeLibraryId,
      renamePath,
    ],
    queryFn: () => {
      if (renamePath === null) throw new Error("unreachable");
      return fetchMediaLibraryRenameEvidence(
        token,
        activeLibraryId,
        renamePath,
      );
    },
    enabled: renamePath !== null && token !== null,
    retry: false,
  });
  const renameEvidence =
    renameEvidenceQuery.data !== undefined && renameEvidenceQuery.data.ok
      ? renameEvidenceQuery.data.model
      : null;
  const impactModel: DeleteImpactModel | null =
    impactQuery.data !== undefined && impactQuery.data.ok
      ? impactQuery.data.model
      : null;

  /**
   * One writer keeps the address equal to the location actually being browsed:
   * the enabled MediaLibrary the live read resolved, plus the library-relative
   * directory browsed inside that library. Writing both values from one
   * resolved location is what makes navigation, return-to-root and library
   * switching recoverable:
   *
   * - entering a directory records it, so refresh and authentication
   *   reconnect restore that directory instead of the library root;
   * - switching library records the new library at its own root, so the
   *   previous library's directory can never remain in the address;
   * - a library the Active runtime does not enable is replaced by the one
   *   actually browsed, at the root, so no stale request and no foreign
   *   directory survive a reload.
   *
   * A path this page rejected locally is deliberately left in the address: the
   * truthful invalid-path state must not be silently rewritten into a
   * fabricated root location; its explicit root recovery clears the path and
   * this same writer then records the root. The write is skipped while the
   * address already describes the browsed location, so it never fights the
   * operator's own navigation or churns history.
   */
  useEffect(() => {
    if (activeLibraryId === "" || invalidPath) {
      return;
    }
    syncLibraryRouteState(
      activeLibraryId,
      requestedLibraryUnavailable ? "" : path,
    );
  }, [activeLibraryId, invalidPath, path, requestedLibraryUnavailable]);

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
      <MediaLibraryHeader
        canAdd={canAddMediaLibrary}
        addDisabledReason={addDisabledReason}
        onOpenDrawer={() => openDrawer("mf-add-media-library-button")}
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
              id="mf-media-library-enable-handoff"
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
        query={listQuery}
        unavailableTitle="媒体库列表不可用"
      >
        {({ isPending: librariesPending }) => {
          if (librariesPending && listQuery.data === undefined) {
            return showLibrariesWait ? (
              <LibraryLoadingPanel
                variant="cards"
                title="正在读取媒体库信息"
                detail="正在读取当前 Active 配置中已启用的媒体库..."
              />
            ) : null;
          }
          if (libraries.length === 0) {
            return (
              <div className="mf-library-empty-block">
                <section
                  className="mf-card mf-library-empty"
                  aria-label="尚未添加媒体库"
                >
                  <span className="mf-library-empty-icon" aria-hidden="true">
                    <Icon name="library" />
                  </span>
                  <h3>尚未添加媒体库</h3>
                  <p>
                    当前 Active
                    配置没有已启用的媒体库。添加后即可在这里浏览其中的文件。
                  </p>
                  {canAddMediaLibrary ? (
                    <button
                      id="mf-empty-add-media-library-button"
                      type="button"
                      className="mf-button mf-button-primary"
                      onClick={() =>
                        openDrawer("mf-empty-add-media-library-button")
                      }
                    >
                      + 添加媒体库
                    </button>
                  ) : (
                    <>
                      <p className="mf-library-empty-prerequisite">
                        {addDisabledReason ?? ""}
                      </p>
                      <Link
                        className="mf-button mf-button-secondary"
                        to="/configuration"
                        search={settingsReturnSearch({
                          target: "media-files",
                          libraryId: activeLibraryId || undefined,
                          path: effectivePath,
                        })}
                      >
                        前往系统设置
                      </Link>
                    </>
                  )}
                </section>
              </div>
            );
          }
          const currentLibrary =
            libraries.find((item) => item.id === activeLibraryId) ??
            libraries[0] ??
            null;
          if (currentLibrary === null || invalidPath) {
            return (
              <MediaState
                title="路径无效"
                onRoot={() => {
                  setInvalidPath(false);
                  openPath("");
                }}
              >
                请求的路径不是安全的媒体库相对路径。请通过面包屑或返回根目录重新进入。
              </MediaState>
            );
          }
          return (
            <div className="mf-files-layout">
              <LibraryCardStrip
                libraries={libraries}
                selectedLibraryId={activeLibraryId}
                rootPath={currentLibrary.rootPath}
                onLibraryChange={changeLibrary}
                onRemoveRequest={requestRemoval}
                onEditRequest={(id) => void openMediaLibraryEdit(id)}
                removalBusy={removalMutation.isPending}
                iconName="library"
                actionLabel="媒体库"
                editLabel="编辑媒体库"
                removeLabel="移除媒体库"
              />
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
              {libraryNotice !== null && (
                <p className="mf-error" role="status">
                  {libraryNotice}
                </p>
              )}
              <AuthorizedReadBoundary
                query={filesQuery}
                unavailableTitle="媒体库文件读取不可用"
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
                            ? "媒体库根目录"
                            : "“" + effectivePath + "”") +
                          "的文件..."
                        }
                      />
                    ) : null;
                  }
                  if (!filesRead.ok) {
                    return (
                      <MediaState
                        title={filesRead.failure.title}
                        onRetry={() => {
                          refreshBrowse(refresh);
                          void queryClient.invalidateQueries({
                            queryKey: ["media-libraries"],
                          });
                        }}
                        onRoot={
                          effectivePath === "" ? undefined : () => openPath("")
                        }
                      >
                        {failureDetail(filesRead.failure.kind, effectivePath) +
                          " " +
                          filesRead.failure.nextAction}
                      </MediaState>
                    );
                  }
                  const model = filesRead.model;
                  return (
                    <MediaBrowseView
                      model={model}
                      selected={selectedFiles}
                      view={view}
                      sort={filesSort}
                      onSortChange={setFilesSort}
                      columnWidths={filesColumnWidths}
                      onColumnWidthsChange={setFilesColumnWidths}
                      page={cursorHistory.length + 1}
                      canPrev={cursorHistory.length > 0}
                      onViewChange={setView}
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
                      busy={commandMutation.isPending}
                      refreshing={isFetching}
                      onClearSelection={() => setSelectedFiles(new Set())}
                      onRefresh={() => refreshBrowse(refresh)}
                      onOpenPath={openPath}
                      onCreateFolder={() => {
                        setCommandError(null);
                        setCommandResult(null);
                        setDialog({ kind: "create_folder" });
                      }}
                      onCreateText={() => {
                        setCommandError(null);
                        setCommandResult(null);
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
            </div>
          );
        }}
      </AuthorizedReadBoundary>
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
              ? mediaLibraryCommandFailure(renameEvidenceQuery.data.code)
              : null)
          }
          onClose={() => {
            setCommandError(null);
            setDialog(null);
          }}
          onSubmit={(name) => {
            if (renameEvidence === null) {
              setCommandError(
                "尚未取得该条目的服务器版本证据,未执行重命名;请刷新目录后重新打开重命名。",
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
              queryKey: [
                MEDIA_LIBRARY_TEXT_QUERY_KEY,
                activeLibraryId,
                dialog.path,
              ],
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
          impact={impactModel}
          rootLabel="媒体库"
          loading={impactQuery.isFetching}
          error={
            deleteStatusError ??
            (impactQuery.data !== undefined && !impactQuery.data.ok
              ? mediaLibraryCommandFailure(impactQuery.data.code)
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
            if (impactModel === null) return;
            confirmDelete(dialog.paths, impactModel.scopeDigest);
          }}
          onInspectOperation={() => {
            setCommandError(null);
            setCommandResult(null);
            setPendingDelete(null);
            setOperationSelection(
              commandResult?.taskId ?? deleteStatusModel?.taskId ?? null,
            );
            setDialog({ kind: "operations" });
            void queryClient.invalidateQueries({
              queryKey: [MEDIA_LIBRARY_FILES_QUERY_KEY],
            });
          }}
          onClose={() => {
            setCommandError(null);
            setCommandResult(null);
            setDialog(null);
            void queryClient.invalidateQueries({
              queryKey: [MEDIA_LIBRARY_FILES_QUERY_KEY],
            });
          }}
        />
      )}
      {dialog?.kind === "transfer" && (
        <TransferDialog
          kind="media"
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
            setAdmittedTransferId(null);
            setOperationSelection(taskId);
            setDialog({ kind: "operations" });
            void queryClient.invalidateQueries({
              queryKey: [MEDIA_LIBRARY_FILES_QUERY_KEY],
            });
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
              destinationMediaLibraryId: impact.destinationResourceLibraryId,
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
            void queryClient.invalidateQueries({
              queryKey: [MEDIA_LIBRARY_FILES_QUERY_KEY],
            });
            void queryClient.invalidateQueries({ queryKey: ["system-status"] });
          }}
        />
      )}
      {dialog?.kind === "operations" && (
        <LibraryFileOperationsDialog
          kind="media"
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
            void queryClient.invalidateQueries({
              queryKey: [MEDIA_LIBRARY_FILES_QUERY_KEY],
            });
          }}
        />
      )}
      {drawerOpen && (
        <AddMediaLibraryDrawer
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
            saveMediaLibraryMutation.mutate(candidate);
          }}
          saving={saveMediaLibraryMutation.isPending}
          saveError={saveError}
          initial={editInitial}
          editing={editTargetId !== null}
          closing={drawerExit.closing}
          reading={editReading}
          readError={editReadError}
          onRetryRead={
            editTargetId === null
              ? undefined
              : () => void openMediaLibraryEdit(editTargetId)
          }
          onRefreshAuthority={() => {
            void listQuery.refetch();
            void statusQuery.refetch();
          }}
          recovery={cardRecovery}
          verifying={verifyReading}
          verifyError={verifyError}
          onVerify={() => void verifySaveRecovery()}
          verified={verified}
          verifiedNotice={verifiedNotice}
        />
      )}
      {removalDialogId !== null && (
        <DeleteMediaLibraryDialog
          preview={removalPreview}
          loading={removalPreviewQuery.isFetching}
          mismatched={
            removalPreview !== null &&
            removalPreview.mediaLibrary.id !== removalDialogId
          }
          error={
            removalError ??
            (removalPreviewQuery.data !== undefined &&
            !removalPreviewQuery.data.ok
              ? mediaLibraryRemovalFailureMessage(
                  removalPreviewQuery.data.code,
                  removalPreviewQuery.data.details,
                )
              : null)
          }
          removing={removalMutation.isPending}
          onCancel={() => {
            setRemovalError(null);
            setRemovalDialogId(null);
          }}
          onRefreshPreview={() => {
            setRemovalError(null);
            void removalPreviewQuery.refetch();
          }}
          onConfirm={() => {
            setRemovalError(null);
            if (removalPreview === null || removalDialogId === null) return;
            removalMutation.mutate({
              id: removalDialogId,
              expected: {
                revisionId: removalPreview.active.revisionId,
                version: removalPreview.active.version,
                digest: removalPreview.active.digest,
                libraryId: removalDialogId,
              },
            });
          }}
        />
      )}
    </div>
  );
}

export default MediaLibraryFilesPage;
