/**
 * V2 Storage management workspace (Slice 39, Tasks 39.1 and 39.2).
 *
 * Read-only view-and-diagnose journey: a six-column inventory table with name above ID, and a fresh detail whose
 * exact-Active View intent runs one bounded Connection/Read check. Task 39.2
 * adds the typed four-step Add/Edit drawer whose page-local
 * Save publishes one Active successor through the same application
 * command the API exposes. All data derives from the exact immutable Active
 * snapshot via `/api/operations/storage-management/*` and
 * `/api/storages*`; no recursive Storage read, scan, Provider call,
 * Job/Task or mutation happens on load or paging. Copy,
 * full typed form; state and removal changes use centered confirmation cards
 * with original-request evidence for uncertain results.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Link, useBlocker } from "@tanstack/react-router";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthToken } from "../../shared/api/auth-context";
import type { FetchLike } from "../../shared/api/api-client";
import { authStore } from "../../shared/api/auth-store";
import { ApiReadError } from "../../shared/api/api-errors";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { registerPrincipalSessionDataCleaner } from "../../shared/auth/principal-session-data";
import {
  useExpiredSignIn,
  useNotificationFormSignIn,
} from "../../shared/auth/form-sign-in";
import { newRequestId } from "../../shared/api/request-id";
import { Icon } from "../../shared/ui/Icons";
import { PageHeader } from "../../shared/ui/PageHeader";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import {
  READ_REVEAL_DELAY_MS,
  READ_REVEAL_MINIMUM_MS,
  useReadReveal,
} from "../../shared/ui/read-reveal";
import { ReferenceBlockContent } from "../../shared/ui/reference-block-content";
import { WorkspaceReadRegion } from "../../shared/ui/workspace-read-region";
import { useInventoryReadback } from "../../shared/ui/inventory-readback";
import {
  INVENTORY_HIGHLIGHT_MS,
  captureRowRemoval,
  focusAvailableEntry,
  locateInventoryRow,
  neighboringRowEntryIds,
  rowHighlightClass,
} from "../../shared/ui/inventory-row-feedback";
import {
  CardOpeningSurface,
  type CardOpeningViewPhase,
} from "../../shared/ui/CardOpening";
import { createCardReadDeadline } from "../../shared/ui/card-opening-read";
import { startCardOpening } from "../../shared/ui/card-opening";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  ModalCardShell,
  useModalCardExit,
  WORKSPACE_CARD_EXIT_MS,
  useModalLayer,
} from "../../shared/ui/modal-card";
import { sameFormValue } from "../../shared/ui/form-values";
import {
  PROVIDER_ROOT_LABEL,
  type StorageDetailModel,
  type StorageActiveIdentity,
  type StorageInventoryModel,
} from "../../entities/storage/storage-management";
import type {
  StorageFieldValue,
  StorageFormModel,
  StorageFormValues,
  StorageSaveCandidate,
} from "../../entities/storage/storage-form";
import {
  fetchStorageEdit,
  fetchStorageAuthority,
  fetchStorageDetail,
  fetchStorageInventory,
  submitStorageLifecycle,
} from "../../shared/api/api-client";
import type {
  StorageSaveAuthority,
  StorageSubmissionReceipt,
} from "../../shared/api/api-client";
import { useConfirmedStorageExit } from "./confirmed-storage-exit";
import {
  STORAGE_FORM_TIMEOUT,
  waitForStorageForm,
  waitForStorageSubmission,
} from "./storage-form-feedback";
import {
  STORAGE_INVENTORY_QUERY_KEY,
  mergeStorageInventoryPages,
  storageInventoryPagesShareActive,
  storageInventoryQueryOptions,
} from "./storage-management-query";
import {
  useStorageDetailCheck,
  type StorageDetailNotice,
  type StorageViewIntent,
} from "./storage-detail-check";
import {
  StorageEditCard,
  addStorageContent,
  copyStorageContent,
  editStorageContent,
  type StorageDrawerContent,
  type StorageSaveNotice,
} from "./StorageEditDrawer";

const PROVIDER_TYPE_LABELS: Readonly<Record<string, string>> = {
  local: "本地存储",
  smb: "SMB",
  openlist: "OpenList",
  s3: "S3",
  r2: "R2",
  "s3-compatible": "S3 兼容",
};

function providerTypeLabel(type: string): string {
  return PROVIDER_TYPE_LABELS[type] ?? type;
}

function activeMatchesAuthority(
  active: StorageActiveIdentity,
  authority: StorageSaveAuthority,
): boolean {
  return (
    active.revisionId === authority.expectedRevisionId &&
    (active.revisionSequence ?? active.version) === authority.expectedVersion
  );
}

const LIFECYCLE_LABELS = {
  enable: "启用",
  disable: "停用",
  remove: "移除",
} as const;

function lifecycleFailureMessage(
  target: StorageLifecycleTarget,
  code: string,
): string {
  const label = LIFECYCLE_LABELS[target];
  switch (code) {
    case "storage_disable_referenced":
      return "未停用：仍有启用的库引用此存储。请先改绑或停用对应库，再重新确认。";
    case "configuration_object_referenced":
      return "未移除：仍有库引用此存储。请先解除全部引用，再重新确认。";
    case "storage_not_found":
      return `${label}未完成：清单中已没有该存储，请查看更新后的清单。`;
    case "forbidden":
      return `未${label}：当前账号没有管理并激活存储配置的权限。`;
    case "configuration_unavailable":
      return `未${label}：当前配置不可用。请在系统设置中检查后再操作。`;
    case "storage_validation_failed":
      return `未${label}：配置校验未通过。请修正当前配置后再操作。`;
    case "storage_persistence_failed":
      return `${label}未完成：配置写入失败，本次未生效。请检查配置存储状态。`;
    case "storage_runtime_failed":
      return `未${label}：运行配置无法切换。请检查系统设置后再操作。`;
    case "configuration_version_conflict":
    case "storage_enable_stale":
    case "storage_disable_stale":
    case "storage_remove_stale":
      return `${label}未完成：生效配置已变化，本次未生效。请核对更新后的清单再操作。`;
    default:
      return `未${label}：命令未生效。请从清单重新打开确认。`;
  }
}

/**
 * Label one stored provider root for operator-facing text.
 *
 * OpenList resolves both an empty root and a stored `/` to the same service
 * root, so both are shown as the same provider root instead of repeating a `/`
 * that reads like a subdirectory. A genuinely empty root of any remote provider
 * is its provider root too; every other stored root keeps its own characters.
 * Local roots are execution-environment paths and are shown as stored.
 */
function storedRootLabel(type: string, rootPath: string): string {
  if (rootPath === "") return PROVIDER_ROOT_LABEL;
  if (type === "openlist" && rootPath === "/") return PROVIDER_ROOT_LABEL;
  return rootPath;
}

/**
 * Render one provider-safe location for display.
 *
 * The stored root characters are shown as the Active snapshot holds them, and
 * the two OpenList spellings of its service root share one label. The operator
 * can still tell the provider root apart from a real subdirectory without
 * opening the detail view.
 */
function locationLabel(
  type: string,
  location: StorageDetailSafeLocation,
): string {
  if (location.kind === "local") {
    return location.rootPath === "" ? "/" : location.rootPath;
  }
  const parts: string[] = [];
  if (location.endpoint) parts.push(location.endpoint);
  if (location.host) {
    parts.push(
      location.share ? `${location.host}/${location.share}` : location.host,
    );
  }
  if (location.bucket) parts.push(location.bucket);
  const rootLabel = storedRootLabel(type, location.rootPath);
  if (parts.length === 0) {
    return rootLabel;
  }
  return `${parts.join(" · ")} / ${rootLabel}`;
}

/**
 * Label one stored root for operator-facing text outside the location cell.
 *
 * Local roots are execution-environment paths and are never empty, so they are
 * shown as stored. A provider root shows the explicit provider-root label
 * instead of an empty cell or a misleading `/`.
 */
function rootPathLabel(type: string, rootPath: string): string {
  if (type === "local") {
    return rootPath === "" ? "/" : rootPath;
  }
  return storedRootLabel(type, rootPath);
}

interface StorageDetailSafeLocation {
  readonly kind: "local" | "remote";
  readonly rootPath: string;
  readonly host?: string;
  readonly share?: string;
  readonly bucket?: string;
  readonly endpoint?: string;
  readonly region?: string;
}

interface StorageRowItem {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly enabled: boolean;
  readonly readOnly: boolean;
  readonly location: StorageDetailSafeLocation;
  readonly referencesTotal: number;
  readonly referencesResource: number;
  readonly referencesMedia: number;
  readonly referencesTruncated: boolean;
}

function toRowItem(
  inventory: StorageInventoryModel,
): readonly StorageRowItem[] {
  return inventory.items.map((item) => ({
    id: item.id,
    name: item.name,
    type: item.type,
    enabled: item.enabled,
    readOnly: item.readOnly,
    location: item.location,
    referencesTotal: item.references.total,
    referencesResource: item.references.resourceLibraries,
    referencesMedia: item.references.mediaLibraries,
    referencesTruncated: item.references.truncated,
  }));
}
interface StorageReadbackPlan {
  readonly id: number;
  readonly message: string;
  readonly previousRevisionId: string | null;
  readonly principalId: string;
  readonly loadedPages: number;
  readonly action: "add" | "edit" | "copy" | "lifecycle";
  readonly storageId: string | null;
  readonly sourceId: string | null;
  readonly candidate: StorageSaveCandidate | null;
}

interface StorageReadbackResult {
  readonly pages: readonly StorageInventoryModel[];
  readonly merged: StorageInventoryModel;
  readonly sourceRemoved: boolean | null;
}

function storageRowMatchesCandidate(
  row: StorageRowItem,
  candidate: StorageSaveCandidate,
): boolean {
  return (
    row.id === candidate.storageId &&
    row.name.trimEnd() === candidate.name.trim() &&
    row.type === candidate.type &&
    row.enabled === candidate.enabled &&
    row.readOnly === candidate.readOnly &&
    row.location.rootPath === candidate.rootPath
  );
}

function InventoryHeader({
  canManage,
  available,
  addDisabledReason,
  hideAdd = false,
  onAdd,
}: {
  readonly canManage: boolean;
  readonly available: boolean;
  /** Why Add cannot start while the list itself could not be read. */
  readonly addDisabledReason?: string;
  /** The list is being read back after a command; Add waits for that read. */
  readonly hideAdd?: boolean;
  readonly onAdd: () => void;
}) {
  const disabled = !canManage || !available;
  return (
    <PageHeader
      className="mf-files-header"
      title="存储管理"
      headingLevel={2}
      description="管理系统中的存储位置,用于访问本地文件或者各类云存储服务。"
      actionsClassName="mf-files-header-actions"
      actions={
        hideAdd ? (
          <button
            className="mf-button mf-button-primary mf-card-opening-invoker"
            type="button"
            aria-hidden="true"
            tabIndex={-1}
            style={{ visibility: "hidden" }}
          >
            + 添加存储
          </button>
        ) : (
          <button
            id="mf-add-storage-button"
            className="mf-button mf-button-primary mf-card-opening-invoker"
            type="button"
            disabled={disabled}
            title={
              addDisabledReason ??
              (!canManage
                ? "当前账号没有管理存储的权限"
                : !available
                  ? "需要先有已激活的托管配置才能添加存储"
                  : undefined)
            }
            onClick={onAdd}
          >
            + 添加存储
          </button>
        )
      }
    />
  );
}

/**
 * The list area's own state when the main inventory read fails.
 *
 * The page header and every other surface stay where they are; only the list
 * is replaced. One retry repeats exactly the same inventory GET and keeps this
 * state with its disabled button while that read is in flight. The next
 * successful read restores the real rows or the real empty state.
 */
function StorageInventoryReadFailure({
  isFetching,
  onRetry,
}: {
  readonly isFetching: boolean;
  readonly onRetry: () => void;
}) {
  return (
    <div className="mf-rules-state" role="alert">
      <p>暂时无法读取存储清单。</p>
      <button
        type="button"
        className="mf-button mf-button-secondary"
        disabled={isFetching}
        onClick={onRetry}
      >
        重新读取
      </button>
    </div>
  );
}

/**
 * The list continues itself as the operator approaches the bottom.
 *
 * Each read batch is appended to the rows already shown, so a slow next batch
 * never clears the table. A failed batch keeps every read row in place and
 * offers one recovery for that batch only; a last batch ends the walk without
 * an extra request. Reduced motion and keyboard reading are unaffected because
 * the edge is only an observation point, not a control.
 */
function InventoryContinuation({
  data,
  failed,
  waiting,
  rebuilding,
  rebuildFailed,
  onContinue,
}: {
  readonly data: StorageInventoryModel;
  readonly failed: boolean;
  readonly waiting: boolean;
  /** The browsed range is being rebuilt; the retained table stays still. */
  readonly rebuilding: boolean;
  /** The last rebuild attempt failed and this stage can be read again. */
  readonly rebuildFailed: boolean;
  readonly onContinue: () => void;
}) {
  const edge = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (
      !data.hasMore ||
      failed ||
      rebuilding ||
      rebuildFailed ||
      typeof IntersectionObserver !== "function"
    )
      return;
    const node = edge.current;
    if (node === null) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onContinue();
      },
      { rootMargin: "0px 0px 600px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [
    data.hasMore,
    data.nextAfter,
    failed,
    rebuildFailed,
    rebuilding,
    onContinue,
  ]);
  if (!data.hasMore && !rebuildFailed) return null;
  return (
    <div className="mf-storage-continuation" role="status" aria-live="polite">
      {rebuildFailed ? (
        <>
          <p>清单重建失败，已读取的存储仍可查看。</p>
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={onContinue}
          >
            重新加载
          </button>
        </>
      ) : rebuilding ? null : failed ? (
        <>
          <p>后续存储读取失败，已读取的存储仍可查看。</p>
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={onContinue}
          >
            重新加载
          </button>
        </>
      ) : waiting ? (
        <p className="mf-wait-reveal">正在加载更多存储。</p>
      ) : null}
      <div
        ref={edge}
        className="mf-storage-continuation-edge"
        aria-hidden="true"
      />
    </div>
  );
}

function StateBadge({ enabled }: { readonly enabled: boolean }) {
  return enabled ? (
    <span className="mf-storage-state mf-storage-state-enabled">
      <span className="mf-storage-state-dot" aria-hidden="true" /> 已启用
    </span>
  ) : (
    <span className="mf-storage-state mf-storage-state-disabled">
      <span className="mf-storage-state-dot" aria-hidden="true" /> 已停用
    </span>
  );
}

function ReferencesCell({ item }: { readonly item: StorageRowItem }) {
  return (
    <div className="mf-storage-references">
      <span>资源库 {item.referencesResource}</span>
      <span>媒体库 {item.referencesMedia}</span>
      {item.referencesTruncated && (
        <span className="mf-storage-ref-truncated">引用已截断</span>
      )}
    </div>
  );
}

function InventoryTable({
  items,
  canManage,
  onOpenMore,
  updatedStorageId,
  onView,
  onEdit,
  onAction,
  continuation,
}: {
  readonly items: readonly StorageRowItem[];
  readonly canManage: boolean;
  readonly onOpenMore: (storageId: string) => boolean;
  /** The in-scroll continuation edge after the last read row. */
  readonly continuation: ReactNode;
  /** The one row this page just published, as bound to the current Active. */
  readonly updatedStorageId: string | null;
  readonly onView: (storageId: string) => void;
  readonly onEdit: (storageId: string) => void;
  readonly onAction: (
    action: "copy" | "toggle" | "remove",
    item: StorageRowItem,
    invoker: HTMLElement,
  ) => void;
}) {
  return (
    <ScrollRegion
      className="mf-files-table-scroll"
      label="存储表格，可横向滚动"
      focusable
    >
      <table className="mf-files-table mf-storage-table">
        <thead>
          <tr>
            <th scope="col">名称</th>
            <th scope="col">类型</th>
            <th scope="col">根路径 / 位置</th>
            <th scope="col">状态</th>
            <th scope="col">引用情况</th>
            <th scope="col">操作</th>
          </tr>
        </thead>
        <tbody data-workspace-list-rows>
          {items.map((item) => (
            <tr
              key={item.id}
              className={rowHighlightClass(
                undefined,
                item.id === updatedStorageId,
              )}
              data-updated={item.id === updatedStorageId ? "true" : undefined}
            >
              <td>
                <div className="mf-storage-name-cell">
                  <span className="mf-storage-type-icon" aria-hidden="true">
                    <Icon name="storage" />
                  </span>
                  <div>
                    <div className="mf-storage-name">{item.name}</div>
                    <div className="mf-storage-id">{item.id}</div>
                  </div>
                </div>
              </td>
              <td>{providerTypeLabel(item.type)}</td>
              <td className="mf-storage-location">
                {locationLabel(item.type, item.location)}
              </td>
              <td>
                <StateBadge enabled={item.enabled} />
                {item.readOnly && (
                  <div className="mf-storage-readonly-tag">只读</div>
                )}
              </td>
              <td>
                <ReferencesCell item={item} />
              </td>
              <td>
                <div className="mf-storage-row-actions">
                  <button
                    type="button"
                    className="mf-link-button mf-card-opening-invoker"
                    id={`mf-view-storage-${item.id}`}
                    aria-label={`查看 ${item.name}`}
                    onClick={() => onView(item.id)}
                  >
                    查看
                  </button>
                  <button
                    type="button"
                    className="mf-link-button mf-card-opening-invoker"
                    id={`mf-edit-storage-${item.id}`}
                    aria-label={`编辑 ${item.name}`}
                    disabled={!canManage}
                    title={canManage ? undefined : "当前账号没有管理存储的权限"}
                    onClick={() => onEdit(item.id)}
                  >
                    编辑
                  </button>
                  <StorageMoreMenu
                    item={item}
                    canManage={canManage}
                    onOpen={() => onOpenMore(item.id)}
                    onAction={onAction}
                  />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {continuation}
    </ScrollRegion>
  );
}

function captureRemovalMotion(storageId: string): (() => boolean) | null {
  const removed = document
    .getElementById(`mf-view-storage-${storageId}`)
    ?.closest("tr");
  if (removed === null || removed === undefined) return null;
  const animate = captureRowRemoval(removed);
  if (animate === null) return null;
  return () => {
    if (removed.isConnected) return false;
    animate();
    return true;
  };
}

function StorageMoreMenu({
  item,
  canManage,
  onOpen,
  onAction,
}: {
  readonly item: StorageRowItem;
  readonly canManage: boolean;
  readonly onOpen: () => boolean;
  readonly onAction: (
    action: "copy" | "toggle" | "remove",
    item: StorageRowItem,
    invoker: HTMLElement,
  ) => void;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{
    readonly top: number;
    readonly left: number;
  } | null>(null);
  const summaryRef = useRef<HTMLElement | null>(null);
  const detailsRef = useRef<HTMLDetailsElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const ignoreToggleRef = useRef(false);

  const closeAndRestoreFocus = useCallback(() => {
    ignoreToggleRef.current = true;
    detailsRef.current?.removeAttribute("open");
    setOpen(false);
    setPosition(null);
    // Restore before starting another action. A delayed frame can steal focus
    // from the copy drawer (or its input) after the authority read completes.
    summaryRef.current?.focus({ preventScroll: true });
  }, []);

  // A row-anchored menu is positioned in viewport coordinates and clamped to
  // the viewport, so a narrow window, the table's horizontal scroller or the
  // last row's edge cannot clip it. Scrolling/resizing dismisses it instead of
  // leaving it detached from its row.
  useLayoutEffect(() => {
    if (!open) return undefined;
    const summary = summaryRef.current;
    if (summary === null) return undefined;
    const rect = summary.getBoundingClientRect();
    const width = 196;
    const height = 132;
    const left = Math.max(
      8,
      Math.min(rect.right - width, window.innerWidth - width - 8),
    );
    const below = rect.bottom + 6;
    const top =
      below + height > window.innerHeight - 8
        ? Math.max(8, rect.top - height - 6)
        : below;
    setPosition({ top, left });
    const dismiss = () => closeAndRestoreFocus();
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        detailsRef.current !== null &&
        !detailsRef.current.contains(target)
      ) {
        closeAndRestoreFocus();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [open, closeAndRestoreFocus]);

  // Once the positioned menu exists, its first enabled action receives focus so
  // Enter/Space from the summary and the mouse path both land on the same item.
  useLayoutEffect(() => {
    if (!open || position === null) return;
    menuRef.current
      ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus({ preventScroll: true });
  }, [open, position]);

  return (
    <details
      ref={detailsRef}
      className="mf-storage-more"
      open={open}
      onToggle={(event) => {
        if (ignoreToggleRef.current) {
          ignoreToggleRef.current = false;
          return;
        }
        const nextOpen = event.currentTarget.open;
        setOpen(nextOpen);
        if (!nextOpen) {
          setPosition(null);
          summaryRef.current?.focus({ preventScroll: true });
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          closeAndRestoreFocus();
        }
      }}
    >
      <summary
        ref={summaryRef}
        id={`mf-more-storage-${item.id}`}
        className="mf-link-button mf-card-opening-invoker"
        aria-label={`更多操作 ${item.name}`}
        onClick={(event) => {
          if (!open && !onOpen()) event.preventDefault();
        }}
      >
        更多
      </summary>
      {open && position !== null && (
        <div
          ref={menuRef}
          className="mf-storage-more-menu"
          role="menu"
          style={{
            position: "fixed",
            top: `${position.top}px`,
            left: `${position.left}px`,
            zIndex: 120,
          }}
        >
          <button
            type="button"
            role="menuitem"
            disabled={!canManage}
            onClick={() => {
              closeAndRestoreFocus();
              if (summaryRef.current !== null)
                onAction("copy", item, summaryRef.current);
            }}
          >
            <Icon name="action" />
            复制
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!canManage}
            onClick={() => {
              closeAndRestoreFocus();
              if (summaryRef.current !== null)
                onAction("toggle", item, summaryRef.current);
            }}
          >
            <Icon name="refresh" />
            {item.enabled ? "停用" : "启用"}
          </button>
          <button
            type="button"
            role="menuitem"
            className="mf-storage-more-danger"
            disabled={!canManage}
            onClick={() => {
              closeAndRestoreFocus();
              if (summaryRef.current !== null)
                onAction("remove", item, summaryRef.current);
            }}
          >
            <Icon name="trash" />
            移除配置
          </button>
        </div>
      )}
    </details>
  );
}

type StorageLifecycleConfirmationAction = "toggle" | "remove";

type StorageLifecycleTarget = "enable" | "disable" | "remove";

function lifecycleTarget(
  action: StorageLifecycleConfirmationAction,
  item: StorageRowItem,
): StorageLifecycleTarget {
  if (action === "remove") return "remove";
  return item.enabled ? "disable" : "enable";
}

function lifecycleIntentKey(
  principalId: string,
  action: StorageLifecycleConfirmationAction,
  item: StorageRowItem,
): string {
  return `${principalId}:${lifecycleTarget(action, item)}:${item.id}`;
}

class StorageOpeningFailure extends Error {
  constructor(
    readonly detail: string | null,
    readonly missing = false,
  ) {
    super(detail ?? "storage opening failed");
  }
}

function copyIdentityForSuffix(sourceId: string, suffix: string): string {
  const prefixLength = Math.max(1, 64 - suffix.length);
  return `${sourceId.slice(0, prefixLength)}${suffix}`;
}

/**
 * Pick the first unoccupied copy ID from the complete exact-Active inventory.
 *
 * Exact-ID searches are paged independently of the workspace's visible type
 * page, so an earlier hidden copy cannot be suggested again. If either the
 * Active identity moves or the search cannot finish, the card stops instead of
 * presenting an unverified ID.
 */
async function availableCopyIdentity(
  token: string | null,
  source: StorageFormModel,
  readBeforeDeadline: ReturnType<typeof createCardReadDeadline>,
): Promise<
  | { readonly id: string }
  | { readonly error: string }
  | { readonly readFailed: true }
> {
  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const suffix = attempt === 1 ? "-copy" : `-copy-${attempt}`;
    const candidateId = copyIdentityForSuffix(source.values.id, suffix);
    let after: string | null = null;
    let occupied = false;
    let complete = false;
    for (let page = 0; page < 100; page += 1) {
      let inventory: StorageInventoryModel;
      try {
        inventory = await readBeforeDeadline((read) =>
          fetchStorageInventory(
            token,
            { query: candidateId, limit: 100, after },
            read,
          ),
        );
      } catch (error) {
        if (
          error instanceof ApiReadError &&
          (error.category === "unauthorized" || error.category === "forbidden")
        ) {
          throw error;
        }
        return { readFailed: true };
      }
      if (
        inventory.active === null ||
        inventory.active.revisionId !== source.activeRevisionId ||
        (inventory.active.revisionSequence ?? inventory.active.version) !==
          source.activeRevisionSequence
      ) {
        return { error: "无法确认可用的副本标识符" };
      }
      if (inventory.items.some((item) => item.id === candidateId)) {
        occupied = true;
        break;
      }
      if (!inventory.hasMore) {
        complete = true;
        break;
      }
      if (inventory.nextAfter === null) {
        return { readFailed: true };
      }
      if (inventory.nextAfter === after) {
        return { readFailed: true };
      }
      after = inventory.nextAfter;
    }
    if (!occupied && !complete) {
      return { readFailed: true };
    }
    if (!occupied) return { id: candidateId };
  }
  return { error: "连续 100 个复制 ID 均已占用，无法确认可用的副本标识符" };
}

function lifecycleBlockingReferences(
  detail: StorageDetailModel,
  target: StorageLifecycleTarget,
) {
  const references = [
    ...detail.references.resourceLibraries.map((entry) => ({
      ...entry,
      kind: "资源库",
    })),
    ...detail.references.mediaLibraries.map((entry) => ({
      ...entry,
      kind: "媒体库",
    })),
  ];
  if (target === "enable") {
    return { references, blocked: [], incomplete: false };
  }
  const blocked =
    target === "remove"
      ? references
      : references.filter((entry) => entry.enabled);
  const incomplete =
    detail.references.truncated && detail.references.total > references.length;
  return { references, blocked, incomplete };
}

function useStorageOpeningFocus(
  layerRef: RefObject<HTMLDivElement | null>,
  phase: CardOpeningViewPhase | "ready" | "reading",
) {
  useLayoutEffect(() => {
    const layer = layerRef.current;
    // On entry, or when a focused control is removed at handoff, land on
    // Close. A control that survives the handoff keeps the operator's focus.
    if (layer !== null && !layer.contains(document.activeElement)) {
      layer
        .querySelector<HTMLButtonElement>(".mf-modal-close")
        ?.focus({ preventScroll: true });
    }
  }, [layerRef, phase]);
}

/**
 * The Enable/Disable/Remove entry point.
 *
 * Before the shared opening paints the compact stage this component mounts
 * nothing: no layer, no scroll lock, no inert list and no focus trap. The
 * visible compact card and the settled confirmation are the same card.
 */
function StorageLifecycleCard({
  opening,
  ...props
}: Parameters<typeof StorageLifecycleConfirmCard>[0]) {
  if (opening.phase === "loading" && !opening.painted) return null;
  return <StorageLifecycleConfirmCard opening={opening} {...props} />;
}

function StorageLifecycleConfirmCard({
  action,
  item,
  entryId,
  detail,
  opening,
  reading,
  error,
  needsVerify,
  busy,
  progress,
  closing: cancelling,
  onExitFinished,
  onConfirm,
  onVerify,
  onClose,
}: {
  readonly action: StorageLifecycleConfirmationAction;
  readonly item: StorageRowItem;
  /** The 更多 entry this card belongs to, kept for every stage of the card. */
  readonly entryId: string;
  readonly detail: StorageDetailModel | null;
  readonly opening: {
    readonly phase: CardOpeningViewPhase | "ready" | "reading";
    readonly shown: boolean;
    /** The compact stage has already been painted for this read. */
    readonly painted?: boolean;
  };
  readonly reading: boolean;
  readonly error: string | null;
  readonly needsVerify: boolean;
  readonly busy: boolean;
  readonly progress: boolean;
  readonly closing: boolean;
  readonly onExitFinished: (() => void) | null;
  readonly onConfirm: () => void;
  readonly onVerify: () => void;
  readonly onClose: () => void;
}) {
  const closing = cancelling || onExitFinished !== null;
  const subject = detail?.storage ?? item;
  // Every lifecycle stage returns to the 更多 the operator used: the cancel,
  // failure and reference-block cards are the same opening, and the row is
  // still there until a successful removal rereads the list.
  const layer = useModalLayer({
    onEscape: onClose,
    escapeDisabled: () => busy || closing,
    invokerId: entryId,
    fallbackFocusId: entryId,
  });
  // The one sent lifecycle command keeps the card and its address until its
  // own result is handed back; after that the normal Back behavior resumes.
  useBlocker({
    shouldBlockFn: () => busy,
    enableBeforeUnload: false,
    withResolver: false,
  });
  useStorageOpeningFocus(layer.layerRef, opening.phase);
  useConfirmedStorageExit(layer.layerRef, onExitFinished);
  const target = lifecycleTarget(action, item);
  const impact =
    detail === null ? null : lifecycleBlockingReferences(detail, target);
  const blocked =
    impact !== null && (impact.blocked.length > 0 || impact.incomplete);
  const targetReached =
    action === "toggle" &&
    detail !== null &&
    detail.storage.enabled === (target === "enable");
  const referenceOnly = blocked && !targetReached && error === null;
  const title = referenceOnly
    ? impact.blocked.some((entry) => entry.enabled)
      ? "仍有启用的库引用"
      : impact.blocked.length > 0
        ? "仍有库引用"
        : "库引用尚未核清"
    : action === "remove"
      ? "移除存储配置"
      : target === "disable"
        ? "停用存储"
        : "启用存储";
  const confirmLabel =
    action === "remove"
      ? "确认移除"
      : target === "disable"
        ? "确认停用"
        : "确认启用";
  const progressLabel = `正在${LIFECYCLE_LABELS[target]}`;
  // The compact opening names the intended operation; whether an already
  // read reference list blocks it is only known after the read settles.
  const openingTitle =
    target === "remove"
      ? "移除存储配置"
      : target === "disable"
        ? "停用存储"
        : "启用存储";
  const confirmUnavailable = detail === null || blocked || targetReached;
  const confirmLocked =
    reading || busy || closing || needsVerify || error !== null;
  const closeLocked = busy || closing;
  const blockedReferences = blocked && (
    <div>
      {impact.blocked.length > 0 && (
        <ul>
          {impact.blocked.map((entry) => (
            <li key={`${entry.kind}-${entry.id}`}>
              {entry.kind}「{entry.name}」({entry.id}) ·{" "}
              {entry.enabled ? "已启用" : "已停用"}
            </li>
          ))}
        </ul>
      )}
      {impact.incomplete && (
        <p>引用清单不完整；请先到对应库页面核对全部引用。</p>
      )}
    </div>
  );
  const openingPhase = opening.phase;
  // The loading mark, the failure mark and the timeout mark are one compact
  // card with its single close control; only the settled confirmation grows
  // this same card in place.
  const compact = openingPhase !== "ready";
  const cardClassName = [
    "mf-storage-lifecycle-confirm-card",
    !compact && referenceOnly ? "mf-reference-block-card" : "",
    compact ? "mf-card-opening-compact" : "",
    !compact && detail === null ? "mf-storage-operation-empty" : "",
  ]
    .filter((value) => value !== "")
    .join(" ");
  return (
    <ModalCardShell
      workspaceExit
      layerRef={layer.layerRef}
      closing={closing}
      busy={reading || busy}
      role={
        compact
          ? "dialog"
          : referenceOnly || action === "remove"
            ? "alertdialog"
            : "dialog"
      }
      title={compact ? openingTitle : title}
      titleId="mf-storage-lifecycle-title"
      accessibleName={`${compact ? openingTitle : title} ${subject.name}`}
      description={`${subject.name} · ${subject.id}`}
      closeLabel={`关闭${compact ? openingTitle : title}`}
      closeDisabled={closeLocked}
      keepCloseStyle
      onRequestClose={onClose}
      size="detail"
      cardClassName={cardClassName}
      bodyClassName={
        compact ? "mf-card-opening-body" : "mf-storage-operation-body"
      }
      footerClassName="mf-storage-card-actions"
      footer={
        compact || referenceOnly ? (
          <button
            key="dismiss"
            type="button"
            className="mf-button mf-button-primary mf-card-opening-dismiss"
            aria-disabled={closeLocked || undefined}
            onClick={() => {
              if (!closeLocked) onClose();
            }}
          >
            关闭
          </button>
        ) : (
          <>
            <button
              type="button"
              className="mf-button mf-button-secondary"
              aria-disabled={closeLocked || undefined}
              onClick={() => {
                if (!closeLocked) onClose();
              }}
            >
              取消
            </button>
            <button
              type="button"
              className={`mf-button mf-storage-lifecycle-confirm mf-storage-form-submit ${action === "remove" ? "mf-button-danger" : "mf-button-primary"}`}
              disabled={confirmUnavailable}
              aria-disabled={confirmLocked || undefined}
              aria-busy={progress || undefined}
              aria-label={progress ? progressLabel : confirmLabel}
              data-pending={progress || undefined}
              onClick={() => {
                if (!confirmLocked) onConfirm();
              }}
            >
              <span
                className="mf-storage-form-submit-labels"
                aria-hidden="true"
              >
                <span className="mf-storage-form-submit-idle">
                  {confirmLabel}
                </span>
                <span className="mf-storage-form-submit-progress">
                  <span className="mf-storage-form-submit-spinner" />
                  {progressLabel}
                </span>
              </span>
            </button>
          </>
        )
      }
    >
      <CardOpeningSurface
        phase={openingPhase === "reading" ? "loading" : openingPhase}
        shown={opening.shown}
      >
        {compact ? null : (
          <>
            {error !== null && (
              <StorageProblem label="存储操作问题">
                <p>{error}</p>
                <button
                  type="button"
                  className="mf-button mf-button-secondary"
                  aria-disabled={reading || closing || undefined}
                  onClick={() => {
                    if (!reading && !closing) onVerify();
                  }}
                >
                  重新读取
                </button>
              </StorageProblem>
            )}
            {referenceOnly ? (
              <ReferenceBlockContent label="存储库引用">
                <p>
                  {target === "remove"
                    ? "本次未移除配置。请先在对应库中解除全部引用，包括已停用的库，再重新发起移除。"
                    : impact.blocked.length > 0
                      ? "本次未停用。请先把这些库改绑到其他已启用的存储，或停用对应库，再重新发起停用。"
                      : "本次未停用。核对全部引用后，再重新发起停用。"}
                </p>
                {blockedReferences}
              </ReferenceBlockContent>
            ) : (
              <ScrollRegion
                className="mf-modal-body mf-modal-body-scroll"
                frameClassName="mf-modal-body-frame"
                axis="y"
                label="存储操作确认正文"
                focusable
                role="region"
              >
                <p>
                  {action === "remove"
                    ? "仅移除配置，不会删除磁盘或远程存储上的文件。"
                    : target === "disable"
                      ? "停用后配置仍保留，新的库绑定和媒体操作不再使用此存储。"
                      : "启用后，此存储可重新用于新的库绑定与媒体操作。"}
                </p>
                {detail !== null && (
                  <>
                    <dl className="mf-storage-detail-facts">
                      <div className="mf-storage-detail-fact">
                        <dt>当前位置</dt>
                        <dd>
                          {rootPathLabel(
                            detail.storage.type,
                            detail.storage.location.rootPath,
                          )}
                        </dd>
                      </div>
                      <div className="mf-storage-detail-fact">
                        <dt>当前状态</dt>
                        <dd>
                          {detail.storage.enabled ? "已启用" : "已停用"} · 共{" "}
                          {detail.references.total} 项库引用
                        </dd>
                      </div>
                    </dl>
                    {targetReached && (
                      <p role="status">
                        当前状态已达到本次操作意图，无需再次提交；本次只读取了当前配置。
                      </p>
                    )}
                  </>
                )}
                {blockedReferences}
              </ScrollRegion>
            )}
          </>
        )}
      </CardOpeningSurface>
    </ModalCardShell>
  );
}

/**
 * The View entry point.
 *
 * The silent first half second of a View mount nothing: no layer, no scroll
 * lock, no inert list and no focus trap. The visible compact card and the
 * settled detail are the same card, and the list keeps its keyboard until that
 * card can be seen.
 */
function StorageDetailEntry({
  opening,
  ...props
}: Parameters<typeof StorageDetailCard>[0]) {
  if (opening.phase === "loading" && !opening.painted) return null;
  return <StorageDetailCard opening={opening} {...props} />;
}

function StorageDetailCard({
  detail,
  entryId,
  notice,
  opening,
  openingDetail,
  closing,
  onClose,
}: {
  readonly detail: StorageDetailModel | null;
  /** The list entry this View was invoked from, before any content arrived. */
  readonly entryId: string;
  readonly notice: StorageDetailNotice | null;
  readonly opening: {
    readonly phase: "loading" | "failed" | "timeout" | "ready";
    readonly shown: boolean;
    /** The compact stage has already been painted for this read. */
    readonly painted?: boolean;
  };
  readonly openingDetail?: string | null;
  readonly closing: boolean;
  readonly onClose: () => void;
}) {
  const card = useModalLayer({
    onEscape: onClose,
    escapeDisabled: () => closing,
    invokerId: entryId,
    fallbackFocusId: entryId,
  });
  useStorageOpeningFocus(card.layerRef, opening.phase);
  const ready = opening.phase === "ready" && detail !== null;
  const title = "查看存储";
  const compact = opening.phase !== "ready";
  const cardClassName = [
    "mf-rules-form-card",
    "mf-rules-form-card-complex",
    "mf-unified-card",
    "mf-storage-detail-card",
    compact ? "mf-card-opening-compact" : "",
  ]
    .filter((value) => value !== "")
    .join(" ");
  return (
    <ModalCardShell
      workspaceExit
      layerRef={card.layerRef}
      closing={closing}
      busy={opening.phase === "loading"}
      title={title}
      titleId="mf-storage-detail-title"
      accessibleName={ready ? `存储详情 ${detail.storage.name}` : undefined}
      description={null}
      closeLabel={ready ? "关闭存储详情" : "关闭查看存储"}
      closeDisabled={closing}
      keepCloseStyle
      onRequestClose={onClose}
      size="detail"
      cardClassName={cardClassName}
      bodyClassName={
        ready ? "mf-storage-operation-body" : "mf-card-opening-body"
      }
      footerClassName="mf-storage-card-actions"
      footer={
        <button
          type="button"
          className={`mf-button mf-button-primary${compact ? " mf-card-opening-dismiss" : ""}`}
          aria-disabled={closing || undefined}
          onClick={() => {
            if (!closing) onClose();
          }}
        >
          关闭
        </button>
      }
    >
      <CardOpeningSurface
        phase={opening.phase}
        shown={opening.shown}
        detail={opening.phase === "failed" ? (openingDetail ?? null) : null}
      >
        {ready ? (
          <>
            {notice !== null && (
              <StorageProblem label="存储详情问题">
                <h3>{notice.title}</h3>
                <p>{notice.summary}</p>
              </StorageProblem>
            )}
            <ScrollRegion
              className="mf-modal-body mf-modal-body-scroll"
              frameClassName="mf-modal-body-frame"
              axis="y"
              label="存储详情正文"
              focusable
              role="region"
            >
              <StorageDetailFacts detail={detail} />
            </ScrollRegion>
          </>
        ) : null}
      </CardOpeningSurface>
    </ModalCardShell>
  );
}

function StorageProblem({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="mf-storage-operation-problem">
      <section
        className="mf-storage-save-layer mf-storage-operation-notice is-error"
        role="alert"
        aria-label={label}
      >
        {children}
      </section>
    </div>
  );
}

const CAPABILITY_LABELS: Readonly<Record<string, string>> = {
  can_move: "移动",
  can_copy: "复制",
  can_delete: "删除",
  can_hard_link: "硬链接",
  can_soft_link: "软链接",
};

function StorageDetailFacts({
  detail,
}: {
  readonly detail: StorageDetailModel;
}) {
  const storage = detail.storage;
  const capabilities = Object.entries(storage.capabilities)
    .filter(([, value]) => value)
    .map(([key]) => CAPABILITY_LABELS[key] ?? key);
  const references = [
    ...detail.references.resourceLibraries.map((entry) => ({
      ...entry,
      kind: "资源库",
    })),
    ...detail.references.mediaLibraries.map((entry) => ({
      ...entry,
      kind: "媒体库",
    })),
  ];
  const omitted = Math.max(0, detail.references.total - references.length);
  return (
    <div className="mf-storage-detail-grid">
      <section
        className="mf-storage-detail-section"
        aria-labelledby="mf-storage-detail-facts"
      >
        <h3 id="mf-storage-detail-facts">基本信息</h3>
        <dl className="mf-storage-detail-facts">
          <div className="mf-storage-detail-fact">
            <dt>存储</dt>
            <dd>
              {storage.name} · {providerTypeLabel(storage.type)} ·{" "}
              <code>{storage.id}</code>
            </dd>
          </div>
          <div className="mf-storage-detail-fact">
            <dt>配置状态</dt>
            <dd className="mf-storage-detail-badges">
              <StateBadge enabled={storage.enabled} />
              {storage.readOnly && (
                <span className="mf-storage-readonly-tag">只读</span>
              )}
            </dd>
          </div>
          <div className="mf-storage-detail-fact">
            <dt>根路径 / 位置</dt>
            <dd>
              <code className="mf-storage-detail-path">
                {locationLabel(storage.type, storage.location)}
              </code>
            </dd>
          </div>
          <div className="mf-storage-detail-fact">
            <dt>适配器声明能力</dt>
            <dd>
              {!storage.capabilitiesKnown ? (
                "暂无适配器能力声明"
              ) : capabilities.length === 0 ? (
                "适配器声明无写入能力"
              ) : (
                <div className="mf-storage-detail-badges">
                  {capabilities.map((capability) => (
                    <span className="mf-storage-detail-pill" key={capability}>
                      {capability}
                    </span>
                  ))}
                </div>
              )}
            </dd>
          </div>
          {storage.secretReadiness.length > 0 && (
            <div className="mf-storage-detail-fact">
              <dt>凭据引用</dt>
              <dd>
                <ul className="mf-storage-detail-credentials">
                  {storage.secretReadiness.map((entry) => (
                    <li key={entry.field}>
                      <span>{entry.field}</span>
                      <span
                        className={
                          entry.state === "SET"
                            ? "mf-storage-credential-ready"
                            : "mf-storage-credential-missing"
                        }
                      >
                        {entry.state === "SET" ? "已就绪" : "缺失"}
                      </span>
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          )}
        </dl>
      </section>
      <section
        className="mf-storage-detail-section"
        aria-labelledby="mf-storage-detail-references"
      >
        <div className="mf-storage-detail-section-heading">
          <h3 id="mf-storage-detail-references">引用情况</h3>
          <span>共 {detail.references.total} 项</span>
        </div>
        <dl className="mf-storage-detail-counts">
          <div>
            <dt>资源库</dt>
            <dd>{storage.references.resourceLibraries}</dd>
          </div>
          <div>
            <dt>媒体库</dt>
            <dd>{storage.references.mediaLibraries}</dd>
          </div>
        </dl>
        {references.length === 0 ? (
          <p className="mf-storage-detail-empty">暂无库引用</p>
        ) : (
          <ul className="mf-storage-detail-references">
            {references.map((entry) => (
              <li key={`${entry.kind}-${entry.id}`}>
                <div className="mf-storage-detail-reference-heading">
                  <div>
                    <span className="mf-storage-detail-reference-kind">
                      {entry.kind}
                    </span>
                    <span className="mf-storage-detail-reference-name">
                      {entry.name}
                    </span>
                  </div>
                  <StateBadge enabled={entry.enabled} />
                </div>
                <code>{entry.id}</code>
                <code className="mf-storage-detail-path">
                  {entry.path === "" ? "/" : `/${entry.path}`}
                </code>
              </li>
            ))}
          </ul>
        )}
        {detail.references.truncated && (
          <p className="mf-storage-ref-truncated" role="note">
            当前列出 {references.length} 项，其余 {omitted} 项未展示。
          </p>
        )}
      </section>
    </div>
  );
}

interface StorageSaveFailureView extends StorageSaveNotice {
  readonly refreshAuthoritativeState: boolean;
}

/**
 * The operator-facing reason and next step for one failed read-only check.
 *
 * Only the allowlisted backend categories map to authored Chinese text; an
 * unknown or missing category gets a bounded fallback instead of echoing an
 * internal code or provider-authored prose.
 */
export function storageSaveFailure(
  code: string,
  details?: {
    readonly durableState?: string;
    readonly reason?: string;
    readonly failureCategory?: string;
    readonly affectedStorageId?: string;
    readonly affectedStorageName?: string;
    readonly nextAction?: string;
  },
  copying = false,
): StorageSaveFailureView {
  if (
    code === "configuration_unavailable" ||
    code === "runtime_not_configured"
  ) {
    if (
      details?.durableState === "no_active_configuration" ||
      details?.reason === "active_missing"
    ) {
      return {
        message:
          "保存失败:当前没有可用的存储配置,候选存储未保存;请先恢复或发布配置后重试。",
        refreshAuthoritativeState: true,
      };
    }
    return {
      message: "保存失败：生效配置不可用，本次未保存。请在系统设置中修复配置。",
      refreshAuthoritativeState: true,
    };
  }
  switch (code) {
    case "invalid_request":
      return {
        message:
          "保存失败:候选存储未保存。请修正名称、存储 ID、类型、根路径或连接参数后重试。",
        refreshAuthoritativeState: false,
      };
    case "storage_duplicate":
      return {
        message:
          "保存失败:该存储 ID 已存在于当前 Active 配置;旧 Active 仍在使用,请更换 ID 后重试。",
        refreshAuthoritativeState: false,
      };
    case "storage_copy_stale":
      return {
        message:
          "保存失败:复制源或当前 Active 已变化,本次未保存;输入已保留。请重新读取当前复制源,核对后明确保存。",
        refreshAuthoritativeState: true,
      };
    case "storage_disable_referenced":
      return {
        message:
          "未保存：仍有启用的库使用此存储，当前配置没有变化。请恢复启用，或先改绑／停用对应的库。",
        refreshAuthoritativeState: true,
      };
    case "storage_referenced":
      return {
        message:
          "移除未完成:仍有库引用此存储,包括已停用的库;当前配置和物理文件没有变化。请先解除全部库引用,再重新读取并确认。",
        refreshAuthoritativeState: true,
      };
    case "storage_remove_stale":
      return {
        message:
          "移除未完成:当前存储或 Active 已变化,本次未保存。请重新读取对应存储与引用后再确认。",
        refreshAuthoritativeState: true,
      };
    case "storage_not_found":
    case "not_found":
      return {
        message: copying
          ? "未保存：复制源已不在当前配置中。请关闭卡片后从清单重新选择。"
          : "未保存：要编辑的存储已不在当前配置中。请关闭卡片后从清单重新选择。",
        refreshAuthoritativeState: true,
      };
    case "storage_validation_failed":
      return {
        message:
          "保存失败:候选配置未通过完整校验,旧 Active 仍在使用;请检查该存储的启用、只读设置及引用它的资源库和媒体库，修正后重试。",
        refreshAuthoritativeState: false,
      };
    case "forbidden":
      return {
        message:
          "保存失败:当前账号没有管理与激活存储配置的权限,未执行任何更改;请使用有权限的账号。",
        refreshAuthoritativeState: false,
      };
    case "unauthorized":
      return {
        message: "保存失败:登录状态已失效,未执行任何更改;请重新连接后再试。",
        refreshAuthoritativeState: false,
      };
    case "submission_mismatch":
      return {
        message: "本次提交未生效。请关闭卡片后从原入口重新打开。",
        refreshAuthoritativeState: true,
      };
    case "configuration_conflict":
    case "configuration_version_conflict":
      return {
        message:
          details?.durableState === "active_winner_preserved"
            ? "保存失败:Active 已被其他变更替换,本次候选未保存;当前获胜的 Active 仍为权威。请刷新后核对再重试。"
            : "保存失败:Active 配置在打开表单后已变化,本次候选未保存;请刷新当前状态后重试。",
        refreshAuthoritativeState: true,
      };
    case "storage_persistence_failed":
      return {
        title: "保存失败",
        message:
          "新配置写入失败，本次未生效。请联系部署管理员检查配置数据库的写入权限和磁盘空间，修复后在此卡再次保存。",
        refreshAuthoritativeState: false,
      };
    case "storage_runtime_failed":
      return {
        message:
          "保存失败：新配置无法切换生效，原配置仍在使用。请重新读取当前配置后再决定是否保存。",
        refreshAuthoritativeState: true,
      };
    default:
      return {
        message:
          "保存失败:候选存储未保存,当前 Active 未被本次操作替换;请修正问题后重试或刷新状态。",
        refreshAuthoritativeState: false,
      };
  }
}

/**
 * The Storage workspace's recovery state when no inventory can be read.
 *
 * The API publishes the default empty configuration before it serves, so an
 * instance with a healthy empty Active shows the real empty inventory and its
 * Add entry. Only an unavailable or unreadable Active arrives here, and it
 * keeps the configuration troubleshooting entry instead of asking the
 * administrator to initialize another configuration by hand.
 *
 * The router link stays inside the V2 application so the HttpOnly session
 * authority survives the continuation. The only URL state is the fixed return
 * target; nothing here creates a Draft, runs a check, activates configuration
 * or starts media work.
 */
function StorageConfigurationUnavailable({
  reason,
  isFetching,
  onRefresh,
}: {
  readonly reason: string | null;
  readonly isFetching: boolean;
  readonly onRefresh: () => void;
}) {
  const refreshButton = (
    <button
      type="button"
      className="mf-button mf-button-secondary"
      onClick={onRefresh}
      disabled={isFetching}
    >
      {isFetching ? "刷新中..." : "刷新"}
    </button>
  );
  return (
    <StatusBanner
      variant="error"
      title={reason === "malformed" ? "配置快照无法解析" : "存储配置暂不可用"}
    >
      <p>
        {reason === "malformed"
          ? "已激活的配置快照无法解析,存储清单不能被信任地呈现。已有配置未被本次读取修改;请在配置页面核实后重试。"
          : reason === "no_active"
            ? "当前没有可用的存储配置,因此没有可显示的存储清单。配置发布后,本页会显示真实清单。"
            : "已激活的配置快照暂不可用,存储清单无法读取。请稍后刷新重试。"}
      </p>
      <div className="mf-actions">
        {refreshButton}
        <Link className="mf-button mf-button-secondary" to="/configuration">
          打开配置页面排查
        </Link>
      </div>
    </StatusBanner>
  );
}

type StorageDrawerIntent =
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly storageId: string }
  | { readonly kind: "copy"; readonly item: StorageRowItem };

interface RetainedStoragePage {
  readonly principalId: string;
  readonly inventory: StorageInventoryModel;
}

type StorageDrawerState = {
  readonly open: boolean;
  readonly editing: boolean;
  readonly copying: boolean;
  readonly subject: StorageFormModel | null;
  readonly storageId: string | null;
  /** The exact list entry this opening was invoked from. */
  readonly invokerId: string;
  readonly requestId: number;
  readonly content: StorageDrawerContent;
  readonly originalOptions: Readonly<Record<string, StorageFieldValue>> | null;
  readonly expected: {
    readonly expectedRevisionId: string;
    readonly expectedVersion: number;
    readonly expectedDigest: string;
  } | null;
  readonly restoredValues?: StorageFormValues;
};

let formLoginRecovery: {
  principal: string;
  drawer: StorageDrawerState;
  values: StorageFormValues;
  candidate: StorageSaveCandidate;
} | null = null;
registerPrincipalSessionDataCleaner(() => {
  formLoginRecovery = null;
});

function sameStorageSubject(
  opened: StorageFormModel | null,
  fresh: StorageFormModel,
) {
  return (
    opened !== null &&
    (opened.storageDigest !== undefined && fresh.storageDigest !== undefined
      ? opened.storageDigest === fresh.storageDigest
      : sameFormValue(opened.values, fresh.values) &&
        sameFormValue(opened.unexposedOptions, fresh.unexposedOptions))
  );
}

function projectionAuthority(model: StorageFormModel): StorageSaveAuthority {
  return {
    expectedRevisionId: model.activeRevisionId,
    expectedVersion: model.activeRevisionSequence,
    expectedDigest: model.activeDigest,
  };
}

export function StorageManagementPage() {
  const token = useAuthToken();
  const queryClient = useQueryClient();
  // A stable explicit reread entry for callbacks created before the inventory
  // query itself; it always calls the current query's own refetch.
  const inventoryRefetchRef = useRef<
    () => Promise<{
      readonly data?: {
        readonly pages: readonly StorageInventoryModel[];
      };
      readonly isError: boolean;
    }>
  >(() => Promise.resolve({ isError: false }));
  const refetchInventory = useCallback(() => inventoryRefetchRef.current(), []);
  const [detailIntent, setDetailIntent] = useState<StorageViewIntent | null>(
    null,
  );
  const detailIntentIdRef = useRef(0);

  // A prepared form and the exact Active it can save against open together.
  const [drawer, setDrawer] = useState<StorageDrawerState>({
    open: false,
    editing: false,
    copying: false,
    subject: null,
    storageId: null,
    invokerId: "mf-add-storage-button",
    requestId: 0,
    content: addStorageContent("local"),
    originalOptions: null,
    expected: null,
  });
  const drawerRequestRef = useRef(0);
  // One exact opening for the Add/Edit/Copy form: the compact loading card,
  // its settled content, its failure and its timeout share this state, and a
  // late answer for a closed, left or replaced intent never rewrites it.
  const [drawerOpening, setDrawerOpening] = useState<{
    readonly sequence: number;
    readonly entryId: string;
    readonly principalId: string | null;
    readonly phase: "reading" | "loading" | "ready" | "failed" | "timeout";
    readonly shown: boolean;
    readonly timeout: boolean;
    readonly failureDetail: string | null;
    readonly missing: boolean;
  } | null>(null);
  const drawerOpeningSequenceRef = useRef(0);
  const drawerOpeningCancelRef = useRef<(() => void) | null>(null);
  const abandonDrawerPreflight = useCallback(() => {
    drawerOpeningCancelRef.current?.();
    drawerOpeningCancelRef.current = null;
    setDrawerOpening((current) => {
      // Only an opening that has not presented its form can still be
      // abandoned here. A settled form owns its own dirty/close lifecycle.
      if (current === null || current.phase !== "reading") return current;
      drawerRequestRef.current += 1;
      return null;
    });
  }, []);
  useEffect(() => abandonDrawerPreflight, [token, abandonDrawerPreflight]);
  const [savePresentation, setSavePresentation] = useState<{
    readonly retainedPage: RetainedStoragePage | null;
    readonly subjectRemoved: boolean;
  } | null>(null);
  // The pre-command list stays in place from the receipt until the card exit
  // takes over; the readback may land during that window.
  const [saveHoldPage, setSaveHoldPage] = useState<RetainedStoragePage | null>(
    null,
  );
  const [missingOpeningHold, setMissingOpeningHold] = useState<{
    readonly principalId: string;
    readonly key: string;
    readonly inventory: StorageInventoryModel;
  } | null>(null);
  const missingOpeningStartedRef = useRef<string | null>(null);
  const shownInventoryRef = useRef<StorageInventoryModel | null>(null);
  const saveHoldPageRef = useRef<RetainedStoragePage | null>(null);
  const confirmedSaveExit = savePresentation !== null;
  const lastCandidateRef = useRef<StorageSaveCandidate | null>(null);
  const [savingDrawer, setSavingDrawer] = useState(false);
  const [saveProgress, setSaveProgress] = useState(false);
  const saveWaiting = useRef<(() => void) | null>(null);
  const saveExitNotice = useRef<{
    generation: number;
    message: string;
    warning: boolean;
    timeout: boolean;
    afterExit?: () => void;
  } | null>(null);
  const authorityReadRef = useRef(0);
  const returnToSignIn = useNotificationFormSignIn();
  const expiredSignIn = useExpiredSignIn();
  useLayoutEffect(
    () => () => {
      saveWaiting.current?.();
      saveWaiting.current = null;
      saveExitNotice.current = null;
      authorityReadRef.current += 1;
    },
    [token],
  );
  const [saveError, setSaveError] = useState<string | StorageSaveNotice | null>(
    null,
  );
  const [authorityRefreshRequired, setAuthorityRefreshRequired] =
    useState(false);
  const [lifecycle, setLifecycle] = useState<{
    readonly key: string;
    readonly principalId: string;
    readonly action: StorageLifecycleConfirmationAction;
    readonly target: StorageLifecycleTarget;
    readonly item: StorageRowItem;
    /** The 更多 entry this confirmation was invoked from. */
    readonly entryId: string;
    readonly detail: StorageDetailModel | null;
    readonly authority: StorageSaveAuthority | null;
    readonly reading: boolean;
    readonly error: string | null;
    readonly readFailed?: boolean;
    readonly timeout?: boolean;
    /** The shared opening already painted this read's compact loading card. */
    readonly revealed?: boolean;
    readonly busy: boolean;
    readonly needsVerify: boolean;
  } | null>(null);
  const lifecycleInvokerRef = useRef<HTMLElement | null>(null);
  const lifecycleOpeningCancelRef = useRef<(() => void) | null>(null);
  const lifecycleRequestRef = useRef(0);
  const lifecycleWaiting = useRef<(() => void) | null>(null);
  const [lifecycleProgress, setLifecycleProgress] = useState(false);
  useLayoutEffect(
    () => () => {
      lifecycleRequestRef.current += 1;
      lifecycleOpeningCancelRef.current?.();
      lifecycleWaiting.current?.();
      lifecycleWaiting.current = null;
    },
    [token],
  );
  const lifecycleFocusAfterCloseRef = useRef<(() => void) | null>(null);
  const [lifecyclePresentation, setLifecyclePresentation] = useState<{
    readonly complete: (() => void) | null;
    readonly retainedPage: RetainedStoragePage | null;
  } | null>(null);
  const removalMotionRef = useRef<{
    readonly principalId: string;
    readonly apply: () => boolean;
  } | null>(null);
  const [storageToast, setStorageToast] = useState<{
    readonly sequence: number;
    readonly messages: readonly {
      readonly text: string;
      readonly warning: boolean;
      readonly timeout: boolean;
    }[];
    readonly corner: boolean;
  } | null>(null);
  const storageToastSequenceRef = useRef(0);
  // The one displayed row this save's matching read-back highlights once.
  const [updatedRow, setUpdatedRow] = useState<{
    readonly storageId: string;
    readonly principalId: string | null;
  } | null>(null);
  // The list position this save produced: a new Storage is first, a copy sits
  // directly under its visible source, and an edit stays where it was.
  const [savedPlacement, setSavedPlacement] = useState<{
    readonly storageId: string;
    readonly operation: "add" | "edit" | "copy";
    readonly sourceId: string | null;
    readonly revisionId: string;
    readonly revisionSequence: number | null;
    readonly principalId: string | null;
    readonly sourceRemoved?: boolean;
  } | null>(null);
  const savedPlacementRef = useRef<typeof savedPlacement>(null);
  useEffect(() => {
    savedPlacementRef.current = savedPlacement;
  }, [savedPlacement]);

  const showStorageToast = useCallback(
    (
      message: string | readonly string[],
      warning = false,
      timeout = false,
      corner = false,
    ) => {
      storageToastSequenceRef.current += 1;
      const texts = typeof message === "string" ? [message] : message;
      setStorageToast({
        sequence: storageToastSequenceRef.current,
        messages: texts.map((text) => ({ text, warning, timeout })),
        // Every timeout is a corner notice, including the unconfirmed-command
        // timeout that carries no explicit corner flag.
        corner: corner || timeout,
      });
    },
    [],
  );

  useEffect(() => {
    if (storageToast === null) return undefined;
    const timer = window.setTimeout(() => {
      setStorageToast((current) =>
        current?.sequence === storageToast.sequence ? null : current,
      );
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [storageToast]);

  // The Web workspace appends the complete Active object set one bounded batch
  // at a time. The principal is the only cache identity; each batch continues
  // from the stable cursor its predecessor returned.
  const inventoryQuery = useInfiniteQuery(storageInventoryQueryOptions(token));
  const inventoryPages = useMemo(
    () => inventoryQuery.data?.pages ?? [],
    [inventoryQuery.data],
  );
  const inventory = useMemo(
    () => mergeStorageInventoryPages(inventoryPages),
    [inventoryPages],
  );
  const inventoryFetchNextPage = inventoryQuery.fetchNextPage;
  const inventoryFetchNextRef = useRef(inventoryFetchNextPage);
  const inventoryRefetch = inventoryQuery.refetch;
  useEffect(() => {
    inventoryFetchNextRef.current = inventoryFetchNextPage;
    inventoryRefetchRef.current = () =>
      inventoryRefetch({ cancelRefetch: true });
  });
  // Slice52 RO-3: the content-shaped panel is mounted only when the inventory
  // read is genuinely slow; a fast or cached return presents the workspace
  // directly without the panel flashing in and out.
  const inventoryWaitScope = `storage:${token ?? ""}`;
  // The main list read is the page's authority read; a batch this page is
  // already appending has its own continuation recovery. Both stay in the
  // list area instead of taking over the page, and one main-read retry that
  // starts without retained data keeps its failure and button until the read
  // settles. Authentication and permission failures still go to the shared
  // authority boundary.
  const inventoryQueryError = inventoryQuery.isError
    ? inventoryQuery.error
    : null;
  const inventoryAuthorityError =
    inventoryQueryError instanceof ApiReadError &&
    (inventoryQueryError.category === "unauthorized" ||
      inventoryQueryError.category === "forbidden");
  const liveInventoryReadFailure =
    inventoryQueryError !== null &&
    !inventoryQuery.isFetchNextPageError &&
    !inventoryAuthorityError;
  const [heldInventoryReadFailure, setHeldInventoryReadFailure] = useState<
    string | null
  >(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- The read result is the external transition that keeps or clears the list failure state.
    if (token === null) setHeldInventoryReadFailure(null);
    else if (liveInventoryReadFailure) setHeldInventoryReadFailure(token);
    else if (inventoryQuery.isSuccess) setHeldInventoryReadFailure(null);
  }, [inventoryQuery.isSuccess, liveInventoryReadFailure, token]);
  const inventoryPending =
    inventoryQuery.data === undefined &&
    !inventoryQuery.isError &&
    !liveInventoryReadFailure &&
    !(token !== null && heldInventoryReadFailure === token);
  const boundaryQuery =
    inventoryQueryError !== null && !inventoryAuthorityError
      ? { ...inventoryQuery, isError: false }
      : inventoryQuery;
  // A publish between two batch reads changes the immutable Active identity.
  // Those rows must never be stitched into one list: keep the last settled
  // list visible while restarting from the first cursor and rebuilding the
  // browsed range. The whole list is replaced only once every rebuilt batch
  // belongs to one Active again. A change during the rebuild restarts it.
  const inventoryPagesConsistent =
    inventoryPages.length === 0 ||
    storageInventoryPagesShareActive(inventoryPages);
  const [settledInventory, setSettledInventory] =
    useState<StorageInventoryModel | null>(null);
  const [rebuildingInventory, setRebuildingInventory] = useState(false);
  const [rebuildFailed, setRebuildFailed] = useState(false);
  const inventoryRebuildTargetRef = useRef(0);
  const inventoryRebuildRunRef = useRef(0);
  const rebuildInventory = useCallback(async () => {
    if (token === null) return;
    const target = inventoryRebuildTargetRef.current;
    const run = ++inventoryRebuildRunRef.current;
    setRebuildingInventory(true);
    setRebuildFailed(false);
    const queryKey = [STORAGE_INVENTORY_QUERY_KEY, token];
    await queryClient.resetQueries({ queryKey, exact: true });
    if (inventoryRebuildRunRef.current !== run) return;
    const currentPages = () =>
      queryClient.getQueryData<{
        readonly pages?: readonly StorageInventoryModel[];
      }>(queryKey)?.pages ?? [];
    let pages = currentPages();
    if (pages.length === 0) {
      setRebuildFailed(true);
      return;
    }
    while (pages.length < target) {
      if (inventoryRebuildRunRef.current !== run) return;
      const result = await inventoryFetchNextRef.current();
      if (inventoryRebuildRunRef.current !== run) return;
      if (result.isError === true) {
        setRebuildFailed(true);
        return;
      }
      const nextPages = result.data?.pages ?? [];
      // Advance only a successful, real batch. A repeated cursor or a failed
      // read ends this attempt and exposes the retry entry for this stage.
      if (nextPages.length <= pages.length) break;
      pages = nextPages;
      if (result.hasNextPage !== true) break;
    }
  }, [queryClient, token]);
  useEffect(() => {
    if (token === null || inventoryPages.length === 0) return;
    if (!inventoryPagesConsistent) {
      inventoryRebuildTargetRef.current = Math.max(
        inventoryRebuildTargetRef.current,
        inventoryPages.length,
      );
      // eslint-disable-next-line react-hooks/set-state-in-effect -- A changed Active starts the visible rebuild handoff.
      void rebuildInventory();
      return;
    }
    if (rebuildingInventory) {
      if (rebuildFailed) return;
      if (
        inventoryPages.length >= inventoryRebuildTargetRef.current ||
        inventory?.hasMore !== true
      ) {
        setSettledInventory(inventory);
        setRebuildingInventory(false);
        inventoryRebuildTargetRef.current = 0;
      }
      return;
    }
    setSettledInventory(inventory);
  }, [
    inventory,
    inventoryPages.length,
    inventoryPagesConsistent,
    queryClient,
    rebuildFailed,
    rebuildInventory,
    rebuildingInventory,
    token,
  ]);
  useEffect(() => {
    if (token === null || formLoginRecovery === null) return;
    const recovery = formLoginRecovery;
    if (token !== recovery.principal) {
      formLoginRecovery = null;
      return;
    }
    if (!inventory?.available || !inventory.canManage) return;
    formLoginRecovery = null;
    const requestId = ++drawerRequestRef.current;
    lastCandidateRef.current = recovery.candidate;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Restore the one-shot draft after the signed-in inventory resolves.
    setAuthorityRefreshRequired(true);
    setSaveError("登录已恢复。请先核对当前配置，再保存保留的输入。");
    setDrawer({
      ...recovery.drawer,
      requestId,
      restoredValues: recovery.values,
    });
    setDrawerOpening({
      sequence: ++drawerOpeningSequenceRef.current,
      entryId: recovery.drawer.invokerId,
      principalId: token,
      phase: "ready",
      shown: false,
      timeout: false,
      failureDetail: null,
      missing: false,
    });
  }, [token, inventory]);
  const retainedLifecyclePage = lifecyclePresentation?.retainedPage;
  const heldLifecyclePage =
    retainedLifecyclePage?.principalId === token ? retainedLifecyclePage : null;
  const saveExitPage = savePresentation?.retainedPage;
  const heldSavePage =
    (saveExitPage ?? saveHoldPage)?.principalId === token
      ? (saveExitPage ?? saveHoldPage)
      : null;
  const heldMissingOpeningPage =
    missingOpeningHold?.principalId === token ? missingOpeningHold : null;
  const heldInventory =
    heldLifecyclePage?.inventory ??
    heldSavePage?.inventory ??
    heldMissingOpeningPage?.inventory ??
    null;
  const liveInventory = inventoryPagesConsistent ? inventory : null;
  const retainedInventory =
    rebuildingInventory || liveInventory === null
      ? settledInventory
      : liveInventory;
  const shownInventory = heldInventory ?? retainedInventory;
  const rows = useMemo(() => {
    if (shownInventory === null) return [];
    const base = toRowItem(shownInventory);
    const placement =
      savedPlacement !== null &&
      savedPlacement.principalId === token &&
      shownInventory.active !== null &&
      (savedPlacement.revisionSequence !== null &&
      shownInventory.active.revisionSequence !== null
        ? shownInventory.active.revisionSequence >=
          savedPlacement.revisionSequence
        : shownInventory.active.revisionId === savedPlacement.revisionId)
        ? savedPlacement
        : null;
    if (placement === null || placement.operation === "edit") return base;
    const target = base.find((item) => item.id === placement.storageId);
    if (target === undefined) return base;
    const rest = base.filter((item) => item !== target);
    if (placement.operation === "add") return [target, ...rest];
    const sourceIndex = rest.findIndex(
      (item) => item.id === placement.sourceId,
    );
    if (sourceIndex < 0) {
      if (placement.sourceRemoved === true) return base;
      return [...rest, target];
    }
    return [
      ...rest.slice(0, sourceIndex + 1),
      target,
      ...rest.slice(sourceIndex + 1),
    ];
  }, [savedPlacement, shownInventory, token]);
  // A card that is still leaving keeps the list it started from; the read
  // failure reaches the list area only when that exit has completed.
  const showInventoryReadFailure =
    (liveInventoryReadFailure ||
      (token !== null && heldInventoryReadFailure === token)) &&
    heldInventory === null &&
    !rebuildingInventory;
  const captureInventoryPage = useCallback(
    (principalId: string) =>
      retainedInventory === null
        ? null
        : { principalId, inventory: retainedInventory },
    [retainedInventory],
  );
  useLayoutEffect(() => {
    const motion = removalMotionRef.current;
    if (motion === null) return;
    if (motion.principalId !== token) {
      removalMotionRef.current = null;
    } else if (
      heldLifecyclePage === null &&
      !inventoryQuery.isFetching &&
      !inventoryQuery.isError &&
      inventory?.available
    ) {
      // Consume the captured displacement only after the settled list has
      // actually removed the row. Calling it before the new list paints sees
      // the row still connected and loses the one 180 ms compaction.
      if (motion.apply()) removalMotionRef.current = null;
    }
  }, [
    heldLifecyclePage,
    inventory,
    inventoryQuery.isFetching,
    inventoryQuery.isError,
    token,
  ]);
  // One confirmed command starts the shared list read at once. The card exit
  // decides when the retained list hands over; a failed read keeps its result
  // and offers one silent retry plus manual takeover.
  const [readbackPlan, setReadbackPlan] = useState<StorageReadbackPlan | null>(
    null,
  );
  const readbackPlanRef = useRef<StorageReadbackPlan | null>(null);
  const readbackPlanSequenceRef = useRef(0);
  const announcedReadbackRef = useRef<number | null>(null);
  const appliedReadbackRef = useRef<StorageReadbackResult | null>(null);
  const inventoryPagesCountRef = useRef(inventoryPages.length);
  useEffect(() => {
    inventoryPagesCountRef.current = inventoryPages.length;
  }, [inventoryPages.length]);

  const readStorageReadback =
    useCallback(async (): Promise<StorageReadbackResult> => {
      const plan = readbackPlanRef.current;
      if (plan === null || plan.principalId !== token) {
        throw new Error("storage readback unavailable");
      }
      const targetPages = Math.max(1, plan.loadedPages);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const pages: StorageInventoryModel[] = [];
        let cursor: string | null = null;
        let active: StorageInventoryModel["active"] = null;
        let restart = false;
        while (pages.length < targetPages) {
          const page = await fetchStorageInventory(
            token,
            cursor === null ? {} : { after: cursor },
          );
          if (!page.available || page.active === null) {
            throw new Error("storage readback unavailable");
          }
          if (active === null) active = page.active;
          else if (
            page.active.revisionId !== active.revisionId ||
            page.active.version !== active.version ||
            page.active.revisionSequence !== active.revisionSequence
          ) {
            restart = true;
            break;
          }
          pages.push(page);
          if (!page.hasMore || page.nextAfter === null) break;
          cursor = page.nextAfter;
        }
        if (restart) continue;
        const merged = mergeStorageInventoryPages(pages);
        if (merged === null || merged.active === null) {
          throw new Error("storage readback unavailable");
        }
        let sourceRemoved: boolean | null = null;
        if (
          plan.action === "copy" &&
          plan.sourceId !== null &&
          !merged.items.some((item) => item.id === plan.sourceId) &&
          token !== null
        ) {
          sourceRemoved = !merged.hasMore;
          if (!sourceRemoved) {
            try {
              const source = await fetchStorageEdit(token, plan.sourceId);
              sourceRemoved =
                !source.ok &&
                (source.status === 404 ||
                  source.code === "storage_not_found" ||
                  source.code === "not_found");
            } catch {
              sourceRemoved = false;
            }
          }
        }
        return { pages, merged, sourceRemoved };
      }
      throw new Error("storage readback unavailable");
    }, [token]);

  const inventoryReadback = useInventoryReadback<StorageReadbackResult>({
    scopeKey: `${token ?? ""}|${authStore.getGeneration()}|storage`,
    read: readStorageReadback,
    accept: (result) => {
      const plan = readbackPlanRef.current;
      return (
        plan !== null &&
        result.merged.active !== null &&
        (plan.previousRevisionId === null ||
          result.merged.active.revisionId !== plan.previousRevisionId)
      );
    },
  });
  const readbackStart = inventoryReadback.start;
  const readbackExitCompleteMark = inventoryReadback.exitCompleteMark;
  const readbackRetry = inventoryReadback.retry;
  const readbackReset = inventoryReadback.reset;

  const beginStorageReadback = useCallback(
    (options: {
      readonly message: string;
      readonly previousRevisionId: string | null;
      readonly action: "add" | "edit" | "copy" | "lifecycle";
      readonly storageId: string | null;
      readonly sourceId: string | null;
      readonly candidate: StorageSaveCandidate | null;
    }) => {
      if (token === null) return;
      const plan: StorageReadbackPlan = {
        id: ++readbackPlanSequenceRef.current,
        message: options.message,
        previousRevisionId: options.previousRevisionId,
        principalId: token,
        loadedPages: Math.max(1, inventoryPagesCountRef.current),
        action: options.action,
        storageId: options.storageId,
        sourceId: options.sourceId,
        candidate: options.candidate,
      };
      readbackPlanRef.current = plan;
      appliedReadbackRef.current = null;
      announcedReadbackRef.current = null;
      setReadbackPlan(plan);
      readbackStart();
    },
    [readbackStart, token],
  );

  const markReadbackExitComplete = useCallback(() => {
    readbackExitCompleteMark();
  }, [readbackExitCompleteMark]);

  const resetReadbackState = useCallback(() => {
    setReadbackPlan(null);
    readbackPlanRef.current = null;
    announcedReadbackRef.current = null;
    appliedReadbackRef.current = null;
    setSavedPlacement(null);
    setUpdatedRow(null);
    readbackReset();
  }, [readbackReset]);
  useEffect(() => resetReadbackState, [resetReadbackState, token]);

  const readbackActive =
    inventoryReadback.exitComplete &&
    (inventoryReadback.phase === "reading" ||
      inventoryReadback.phase === "failed") &&
    readbackPlan !== null;
  const readbackFailed = readbackActive && inventoryReadback.phase === "failed";
  const readbackWaiting =
    readbackActive &&
    inventoryReadback.phase === "reading" &&
    inventoryReadback.showWaiting;
  const revealWaiting =
    readbackWaiting ||
    (readbackActive &&
      inventoryReadback.phase === "reading" &&
      inventoryReadback.showWaiting);

  useEffect(() => {
    if (!inventoryReadback.exitComplete || readbackPlan === null) return;
    if (announcedReadbackRef.current === readbackPlan.id) return;
    announcedReadbackRef.current = readbackPlan.id;
    showStorageToast(readbackPlan.message);
  }, [inventoryReadback.exitComplete, readbackPlan, showStorageToast]);

  useLayoutEffect(() => {
    if (
      !inventoryReadback.exitComplete ||
      inventoryReadback.phase !== "done" ||
      inventoryReadback.result === null ||
      readbackPlan === null
    ) {
      return;
    }
    const result = inventoryReadback.result;
    if (appliedReadbackRef.current === result) return;
    appliedReadbackRef.current = result;
    queryClient.setQueryData([STORAGE_INVENTORY_QUERY_KEY, token], {
      pages: result.pages,
      pageParams: result.pages.map((_, index) =>
        index === 0 ? null : (result.pages[index - 1]?.nextAfter ?? null),
      ),
    });
    setSettledInventory(result.merged);
    const plan = readbackPlan;
    const placement = savedPlacementRef.current;
    if (
      plan.action === "copy" &&
      result.sourceRemoved === true &&
      placement?.operation === "copy"
    ) {
      setSavedPlacement({ ...placement, sourceRemoved: true });
    }
    const row =
      plan.storageId === null
        ? undefined
        : toRowItem(result.merged).find((item) => item.id === plan.storageId);
    const matches =
      row !== undefined &&
      plan.candidate !== null &&
      storageRowMatchesCandidate(row, plan.candidate);
    if (!inventoryReadback.recovered && matches && plan.storageId !== null) {
      setUpdatedRow({ storageId: plan.storageId, principalId: token });
    } else {
      setUpdatedRow(null);
      if (!matches && plan.storageId !== null) {
        setSavedPlacement((previous) =>
          previous?.storageId === plan.storageId ? null : previous,
        );
      }
    }
    if (plan.storageId !== null && plan.action !== "lifecycle") {
      const targetId = plan.storageId;
      window.requestAnimationFrame(() => {
        const target = document.getElementById(`mf-view-storage-${targetId}`);
        if (target !== null) {
          locateInventoryRow(target.closest("tr"), target);
        } else {
          const first = document.querySelector<HTMLElement>(
            "[id^='mf-view-storage-']",
          );
          focusAvailableEntry([first?.id, "mf-add-storage-button"]);
        }
      });
    }
  }, [
    inventoryReadback.exitComplete,
    inventoryReadback.phase,
    inventoryReadback.recovered,
    inventoryReadback.result,
    queryClient,
    readbackPlan,
    token,
  ]);

  useEffect(() => {
    const revealedRowId =
      updatedRow !== null && updatedRow.principalId === token
        ? updatedRow.storageId
        : null;
    if (revealedRowId === null) return undefined;
    const timer = window.setTimeout(
      () => setUpdatedRow(null),
      INVENTORY_HIGHLIGHT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [token, updatedRow]);

  const revealedRowId =
    updatedRow !== null && updatedRow.principalId === token
      ? updatedRow.storageId
      : null;
  const showNextPageWait = useReadReveal(
    inventoryQuery.isFetchingNextPage && rows.length > 0,
    READ_REVEAL_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
    `storage-next:${token ?? ""}:${inventoryPages.length}`,
  );
  const refreshInventoryAuthority = useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: [STORAGE_INVENTORY_QUERY_KEY],
      }),
    [queryClient],
  );
  const activeDetailIntent =
    detailIntent !== null && detailIntent.principalId === token
      ? detailIntent
      : null;
  const detailRead = useStorageDetailCheck(
    activeDetailIntent,
    refreshInventoryAuthority,
  );
  const withdrawDetail = detailRead.withdraw;
  const discardDetailIntent = useCallback(() => {
    withdrawDetail();
    setDetailIntent(null);
  }, [withdrawDetail]);

  useEffect(() => {
    shownInventoryRef.current = shownInventory;
  }, [shownInventory]);
  // The missing View/Edit/Copy failure mark starts one list reread at its
  // appearance; the old list stays held until that card finishes leaving.
  useEffect(() => {
    const viewKey =
      activeDetailIntent !== null &&
      detailRead.phase === "failed" &&
      detailRead.missing
        ? `view:${activeDetailIntent.intentId}`
        : null;
    const drawerKey =
      drawerOpening?.principalId === token &&
      drawerOpening.phase === "failed" &&
      drawerOpening.missing
        ? `drawer:${drawerOpening.sequence}`
        : null;
    const key = viewKey ?? drawerKey;
    if (
      token === null ||
      key === null ||
      missingOpeningStartedRef.current === key
    )
      return;
    missingOpeningStartedRef.current = key;
    const snapshot = shownInventoryRef.current;
    if (snapshot !== null) {
      setMissingOpeningHold({
        principalId: token,
        key,
        inventory: snapshot,
      });
    }
    void refetchInventory();
  }, [
    activeDetailIntent,
    detailRead.missing,
    detailRead.phase,
    drawerOpening,
    refetchInventory,
    token,
  ]);
  // Release the held list only after the failed card has finished exiting.
  useEffect(() => {
    if (missingOpeningHold === null) return;
    if (missingOpeningHold.key.startsWith("view:")) {
      if (
        activeDetailIntent === null ||
        `view:${activeDetailIntent.intentId}` !== missingOpeningHold.key
      ) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- The View exit completion releases its held list.
        setMissingOpeningHold(null);
      }
      return;
    }
    if (
      drawerOpening === null ||
      `drawer:${drawerOpening.sequence}` !== missingOpeningHold.key
    ) {
      setMissingOpeningHold(null);
    }
  }, [activeDetailIntent, drawerOpening, missingOpeningHold]);
  useEffect(() => {
    if (activeDetailIntent === null) return undefined;
    if (detailRead.phase !== "reading" && detailRead.phase !== "loading") {
      return undefined;
    }
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") discardDetailIntent();
    };
    document.addEventListener("keydown", cancelOnEscape);
    return () => document.removeEventListener("keydown", cancelOnEscape);
  }, [activeDetailIntent, detailRead.phase, discardDetailIntent]);
  const detailExit = useModalCardExit(WORKSPACE_CARD_EXIT_MS);
  const editExit = useModalCardExit(WORKSPACE_CARD_EXIT_MS);
  const lifecycleExit = useModalCardExit(WORKSPACE_CARD_EXIT_MS);
  // The intended operation names the compact card before its read settles;
  // the settled title follows what the read actually found.
  const lifecycleOpeningPhase: "loading" | "ready" | "failed" | "timeout" =
    lifecycle === null
      ? "loading"
      : lifecycle.readFailed
        ? lifecycle.timeout
          ? "timeout"
          : "failed"
        : lifecycle.detail !== null || lifecycle.error !== null
          ? "ready"
          : "loading";
  // The entry wrappers below decide when a card becomes a visible layer:
  // until the shared opening paints its compact stage they mount nothing, so
  // the list keeps its keyboard, its scroll and its Tab order. The failure,
  // timeout and settled stages are the same card and mount as soon as they are
  // reported.
  const lifecycleRevealed = lifecycle?.revealed === true;
  const lifecycleVisible =
    lifecycle !== null && lifecycle.principalId === token;
  const detailOpeningPhase: "loading" | "ready" | "failed" | "timeout" =
    detailRead.phase === "reading" ? "loading" : detailRead.phase;
  const detailVisible = activeDetailIntent !== null;
  const drawerOpeningPhase: CardOpeningViewPhase | "ready" | "reading" =
    drawer.open ? "ready" : (drawerOpening?.phase ?? "reading");
  const drawerOpeningKind: "add" | "edit" | "copy" = drawer.open
    ? drawer.editing
      ? "edit"
      : drawer.copying
        ? "copy"
        : "add"
    : drawerOpening === null
      ? "add"
      : drawerOpening.entryId === "mf-add-storage-button"
        ? "add"
        : drawerOpening.entryId.startsWith("mf-edit-storage-")
          ? "edit"
          : "copy";

  useEffect(() => {
    if (lifecycleVisible) return;
    // The confirmation's unmount releases the inert list before it can take focus.
    lifecycleFocusAfterCloseRef.current?.();
    lifecycleFocusAfterCloseRef.current = null;
  }, [lifecycleVisible]);
  const abandonLifecyclePreflight = useCallback(() => {
    // Only an opening whose card has not been painted can still be replaced by
    // another entry. A painted compact card, a failure, a timeout and a
    // settled confirmation already own their own close control.
    if (
      lifecycle === null ||
      lifecycle.detail !== null ||
      lifecycle.error !== null ||
      lifecycle.readFailed === true ||
      lifecycle.revealed === true
    )
      return;
    lifecycleOpeningCancelRef.current?.();
    lifecycleOpeningCancelRef.current = null;
    lifecycleRequestRef.current += 1;
    lifecycleInvokerRef.current = null;
    setLifecycle(null);
  }, [lifecycle]);

  useEffect(() => {
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      abandonDrawerPreflight();
      abandonLifecyclePreflight();
    };
    document.addEventListener("keydown", cancelOnEscape);
    return () => document.removeEventListener("keydown", cancelOnEscape);
  }, [abandonDrawerPreflight, abandonLifecyclePreflight]);

  const completeLifecycleExit = useCallback(
    (returnFocus: () => void) => {
      lifecycleFocusAfterCloseRef.current = returnFocus;
      setLifecycle(null);
      setLifecycleProgress(false);
      setLifecyclePresentation(null);
      lifecycleInvokerRef.current = null;
      markReadbackExitComplete();
    },
    [markReadbackExitComplete],
  );

  /**
   * One read of the current authority, projection and detail for a lifecycle
   * confirmation.
   *
   * A lifecycle card follows the shared opening: nothing for its first half
   * second, one compact loading card that stays at least two seconds for a
   * slow read, then the real confirmation on that same card. A failure stays
   * on that card as its failure mark, and an eight-second deadline is the
   * timeout. A missing subject returns to the current list instead. The read
   * is cancelled with its intent, so a late answer cannot rewrite a later card.
   */
  const loadLifecycleConfirmation = useCallback(
    (item: StorageRowItem, requestId: number, key: string, opening = false) => {
      type LifecyclePatch = Partial<{
        readonly reading: boolean;
        readonly readFailed: boolean;
        readonly timeout: boolean;
        readonly error: string | null;
        readonly detail: StorageDetailModel | null;
        readonly authority: StorageSaveAuthority | null;
        readonly needsVerify: boolean;
        readonly refresh: boolean;
      }>;
      lifecycleOpeningCancelRef.current?.();
      lifecycleOpeningCancelRef.current = null;
      const apply = (result: LifecyclePatch | "missing", revealed = false) => {
        // A close or a replaced intent already bumped the request, so an
        // answer that reaches its reveal afterwards never settles the card
        // being withdrawn.
        if (lifecycleRequestRef.current !== requestId) return;
        if (result === "missing") {
          const finish = () => {
            if (lifecycleRequestRef.current !== requestId) return;
            // The list reread may disable all row actions. The Add entry
            // remains available on the retained page.
            completeLifecycleExit(() =>
              document
                .getElementById("mf-add-storage-button")
                ?.focus({ preventScroll: true }),
            );
            showStorageToast("存储已不在当前配置中。", true, false, true);
            void refetchInventory();
          };
          if (!opening || revealed) {
            setLifecyclePresentation({ retainedPage: null, complete: finish });
          } else {
            finish();
          }
          return;
        }
        const { refresh, ...lifecyclePatch } = result;
        setLifecycle((current) =>
          current === null || current.key !== key
            ? current
            : {
                ...current,
                ...lifecyclePatch,
                ...(revealed ? { revealed } : {}),
              },
        );
        if (refresh === true) void refetchInventory();
      };
      // An opening is bounded by the shared opening deadline and its abort
      // signal; a later explicit re-read keeps its own bounded deadline.
      const readBeforeDeadline: ReturnType<typeof createCardReadDeadline> =
        opening ? (operation) => operation(fetch) : createCardReadDeadline();

      /**
       * Read the exact current authority, projection and detail, and describe
       * the settled card. It never writes the card itself: an opening applies
       * this only once the shared opening delivers its outcome, so the compact
       * stage keeps its own minimum.
       */
      const verify = async (
        signal?: AbortSignal,
      ): Promise<LifecyclePatch | "missing"> => {
        const readWithSignal: FetchLike = (url, init) =>
          fetch(url, {
            ...init,
            ...(signal === undefined ? {} : { signal }),
          });
        const read = signal === undefined ? undefined : readWithSignal;
        let authority: Awaited<ReturnType<typeof fetchStorageAuthority>>;
        let projection: Awaited<ReturnType<typeof fetchStorageEdit>>;
        try {
          [authority, projection] = await readBeforeDeadline((fetchLike) =>
            Promise.all([
              fetchStorageAuthority(token, read ?? fetchLike),
              fetchStorageEdit(token, item.id, read ?? fetchLike),
            ]),
          );
        } catch {
          return { reading: false, readFailed: true } satisfies LifecyclePatch;
        }
        if (
          !projection.ok &&
          projection.status === 404 &&
          (projection.code === "storage_not_found" ||
            projection.code === "not_found")
        ) {
          return "missing";
        }
        if (authority?.status === 401 || projection?.status === 401) {
          throw new ApiReadError("unauthorized");
        }
        if (authority?.status === 403 || projection?.status === 403) {
          throw new ApiReadError("forbidden");
        }
        if (!authority?.ok || !projection?.ok) {
          return { reading: false, readFailed: true } satisfies LifecyclePatch;
        }
        if (
          !sameFormValue(projectionAuthority(projection.model), authority.model)
        ) {
          return {
            reading: false,
            error:
              "读取时当前配置已变化，本次没有提交。请核实当前状态后再决定。",
            needsVerify: true,
            refresh: true,
          } satisfies LifecyclePatch;
        }
        const listChanged =
          inventory?.active != null &&
          !activeMatchesAuthority(inventory.active, authority.model);
        let detail: StorageDetailModel;
        try {
          detail = await readBeforeDeadline((fetchLike) =>
            fetchStorageDetail(token, item.id, read ?? fetchLike),
          );
        } catch {
          return {
            reading: false,
            readFailed: true,
            refresh: listChanged,
          } satisfies LifecyclePatch;
        }
        const matchesAuthority =
          detail.activeConfiguration !== null &&
          activeMatchesAuthority(detail.activeConfiguration, authority.model);
        return {
          reading: false,
          error: matchesAuthority
            ? null
            : "读取时当前配置已变化，本次没有提交。请核实当前状态后再决定。",
          detail: matchesAuthority ? detail : null,
          authority: matchesAuthority ? authority.model : null,
          needsVerify: !matchesAuthority,
          refresh: !matchesAuthority || listChanged,
        } satisfies LifecyclePatch;
      };

      if (opening) {
        const started = startCardOpening(
          verify,
          () => apply({ reading: true }, true),
          (outcome) => {
            if (outcome.kind === "ready") {
              apply(outcome.value, outcome.shown);
              return;
            }
            if (outcome.kind === "timeout") {
              apply({ reading: false, readFailed: true, timeout: true });
              return;
            }
            if (
              outcome.error instanceof ApiReadError &&
              outcome.error.category === "unauthorized"
            ) {
              expiredSignIn({
                nextAction: "请重新登录后从存储清单重新打开。",
              });
              return;
            }
            apply({ reading: false, readFailed: true });
          },
        );
        lifecycleOpeningCancelRef.current = started.cancel;
        return;
      }
      void verify().then(apply);
    },
    [
      inventory,
      token,
      completeLifecycleExit,
      expiredSignIn,
      refetchInventory,
      showStorageToast,
    ],
  );

  const openDrawer = useCallback(
    (intent: StorageDrawerIntent) => {
      const editing = intent.kind === "edit";
      const copying = intent.kind === "copy";
      const storageId = editing
        ? intent.storageId
        : copying
          ? intent.item.id
          : null;
      const invokerId = editing
        ? `mf-edit-storage-${storageId}`
        : copying
          ? `mf-more-storage-${storageId}`
          : "mf-add-storage-button";
      const pending = drawerOpening;
      if (
        pending !== null &&
        pending.entryId === invokerId &&
        pending.principalId === token &&
        (pending.phase === "reading" || pending.phase === "loading")
      ) {
        // A repeated click on the same pending entry keeps one deadline.
        return;
      }
      drawerOpeningCancelRef.current?.();
      abandonLifecyclePreflight();
      discardDetailIntent();
      setStorageToast(null);
      const sequence = ++drawerOpeningSequenceRef.current;
      const requestId = ++drawerRequestRef.current;
      setDrawerOpening({
        sequence,
        entryId: invokerId,
        principalId: token,
        phase: "reading",
        shown: false,
        timeout: false,
        failureDetail: null,
        missing: false,
      });
      const current = () => drawerRequestRef.current === requestId;

      const showForm = (
        content: StorageDrawerContent,
        expected: StorageSaveAuthority,
        source: StorageFormModel | null = null,
      ) => {
        if (!current()) return;
        // The card is the live form now. Its opening record stays at `ready`
        // so the same card keeps the handoff classes until it closes.
        setDrawerOpening((opening) =>
          opening === null || opening.sequence !== sequence
            ? opening
            : { ...opening, phase: "ready" },
        );
        setSaveError(null);
        setAuthorityRefreshRequired(false);
        setDrawer({
          open: true,
          editing,
          copying,
          subject: source,
          storageId,
          invokerId,
          requestId,
          content,
          originalOptions: source?.values.options ?? null,
          expected,
        });
      };
      const read = async (signal: AbortSignal) => {
        const fetchWithSignal = (url: string, init?: RequestInit) =>
          fetch(url, { ...init, signal });
        if (storageId === null) {
          const authority = await fetchStorageAuthority(token, fetchWithSignal);
          if (!authority.ok) {
            if (authority.status === 401)
              throw new ApiReadError("unauthorized");
            if (authority.status === 403) throw new ApiReadError("forbidden");
            throw new Error("authority read failed");
          }
          return {
            content: addStorageContent("local"),
            expected: authority.model,
            source: null,
          };
        }
        const projection = await fetchStorageEdit(
          token,
          storageId,
          fetchWithSignal,
        );
        if (!projection.ok) {
          if (
            projection.status === 404 ||
            projection.code === "storage_not_found" ||
            projection.code === "not_found"
          ) {
            throw new StorageOpeningFailure(
              editing
                ? "要编辑的存储已不在当前配置中"
                : "复制源已不在当前配置中",
              true,
            );
          }
          if (projection.status === 401) throw new ApiReadError("unauthorized");
          if (projection.status === 403) throw new ApiReadError("forbidden");
          throw new Error("projection read failed");
        }
        const source = projection.model;
        const expected = {
          expectedRevisionId: source.activeRevisionId,
          expectedVersion: source.activeRevisionSequence,
          expectedDigest: source.activeDigest,
        };
        if (editing) {
          return {
            content: editStorageContent(source),
            expected,
            source,
          };
        }
        const available = await availableCopyIdentity(
          token,
          source,
          (operation, explicitSignal) =>
            operation((url, init) =>
              fetch(url, { ...init, signal: explicitSignal ?? signal }),
            ),
        );
        if ("readFailed" in available) throw new Error("copy lookup failed");
        if ("error" in available) {
          throw new StorageOpeningFailure(available.error);
        }
        const content = copyStorageContent(source);
        return {
          content: {
            ...content,
            values: { ...content.values, id: available.id },
          },
          expected,
          source,
        };
      };

      const opening = startCardOpening(
        read,
        () => {
          if (!current()) return;
          setDrawerOpening((state) =>
            state === null || state.sequence !== sequence
              ? state
              : { ...state, phase: "loading", shown: true },
          );
        },
        (outcome) => {
          // A close gesture increments the request, so an answer that reaches
          // its reveal after the operator asked to leave never turns this
          // compact card into a form or a later stage.
          if (!current()) return;
          if (outcome.kind === "ready") {
            const value = outcome.value;
            showForm(value.content, value.expected, value.source);
            return;
          }
          if (
            outcome.kind === "failed" &&
            outcome.error instanceof ApiReadError &&
            outcome.error.category === "unauthorized"
          ) {
            expiredSignIn({
              nextAction: "请重新登录后从存储清单重新打开。",
            });
            return;
          }
          const failure =
            outcome.kind === "failed" &&
            outcome.error instanceof StorageOpeningFailure
              ? outcome.error
              : null;
          setDrawerOpening((state) =>
            state === null || state.sequence !== sequence
              ? state
              : outcome.kind === "timeout"
                ? {
                    ...state,
                    phase: "timeout",
                    shown: true,
                    timeout: true,
                    failureDetail: null,
                    missing: false,
                  }
                : {
                    ...state,
                    phase: "failed",
                    shown: outcome.shown,
                    failureDetail: failure?.detail ?? null,
                    missing: failure?.missing === true,
                  },
          );
        },
      );
      drawerOpeningCancelRef.current = opening.cancel;
    },
    [
      abandonLifecyclePreflight,
      discardDetailIntent,
      drawerOpening,
      expiredSignIn,
      token,
    ],
  );

  const openLifecycleConfirmation = useCallback(
    (
      action: StorageLifecycleConfirmationAction,
      item: StorageRowItem,
      invoker: HTMLElement,
    ) => {
      if (token === null) return;
      abandonDrawerPreflight();
      const requestId = ++lifecycleRequestRef.current;
      lifecycleInvokerRef.current = invoker;
      const key = lifecycleIntentKey(token, action, item);
      const target = lifecycleTarget(action, item);
      discardDetailIntent();
      setStorageToast(null);
      setLifecycle({
        key,
        principalId: token,
        action,
        target,
        item,
        entryId: `mf-more-storage-${item.id}`,
        detail: null,
        authority: null,
        reading: true,
        error: null,
        busy: false,
        needsVerify: false,
      });
      void loadLifecycleConfirmation(item, requestId, key, true);
    },
    [
      abandonDrawerPreflight,
      loadLifecycleConfirmation,
      discardDetailIntent,
      token,
    ],
  );

  const lifecycleReturnFocus = useCallback(
    (
      action: StorageLifecycleConfirmationAction,
      item: StorageRowItem,
      removing = false,
    ) => {
      const row = document
        .getElementById(`mf-view-storage-${item.id}`)
        ?.closest("tr");
      const neighbors = neighboringRowEntryIds(row, "[id^='mf-view-storage-']");
      const entries =
        action === "remove" && removing
          ? neighbors
          : [`mf-more-storage-${item.id}`, ...neighbors];
      return () => {
        focusAvailableEntry([...entries, "mf-add-storage-button"]);
      };
    },
    [],
  );

  const closeLifecycle = useCallback(() => {
    if (lifecycle?.busy) return;
    const invoker = lifecycleInvokerRef.current;
    lifecycleOpeningCancelRef.current?.();
    lifecycleOpeningCancelRef.current = null;
    lifecycleRequestRef.current += 1;
    if (lifecycle !== null && heldLifecyclePage !== null) {
      const returnFocus = lifecycleReturnFocus(
        lifecycle.action,
        lifecycle.item,
      );
      setLifecyclePresentation({
        retainedPage: heldLifecyclePage,
        complete: () =>
          completeLifecycleExit(() => {
            if (invoker?.isConnected) invoker.focus({ preventScroll: true });
            else returnFocus();
          }),
      });
      return;
    }
    lifecycleExit.beginClose(() => {
      setLifecycle(null);
      lifecycleInvokerRef.current = null;
      invoker?.focus({ preventScroll: true });
    });
  }, [
    lifecycle,
    heldLifecyclePage,
    lifecycleReturnFocus,
    completeLifecycleExit,
    lifecycleExit,
  ]);

  const confirmLifecycle = () => {
    if (
      token === null ||
      lifecycle?.authority == null ||
      lifecycle.detail === null ||
      lifecycle.busy ||
      lifecycleWaiting.current !== null ||
      lifecyclePresentation?.complete != null
    )
      return;

    const { action, authority, detail, item, target } = lifecycle;
    const previousRevisionId = inventory?.active?.revisionId ?? null;
    const requestId = lifecycleRequestRef.current;
    const generation = authStore.getGeneration();
    const current = () =>
      lifecycleRequestRef.current === requestId &&
      authStore.getGeneration() === generation;
    const retainedPage = captureInventoryPage(token);
    const label = LIFECYCLE_LABELS[target];
    setLifecycle({ ...lifecycle, busy: true });
    setLifecyclePresentation({ retainedPage, complete: null });
    removalMotionRef.current = null;

    const present = (
      message: string,
      outcome: "success" | "refused" | "not-submitted" | "timeout" | "login",
      refresh = false,
      removing = false,
    ) => {
      const returnFocus = lifecycleReturnFocus(action, item, removing);
      const motion = removing ? captureRemovalMotion(item.id) : null;
      if (motion !== null) {
        removalMotionRef.current = { principalId: token, apply: motion };
      }
      setLifecyclePresentation({
        retainedPage,
        complete: () => {
          completeLifecycleExit(returnFocus);
          if (!current()) return;
          if (outcome === "login") {
            authStore.setEntryNotice({
              kind: "warning",
              title: "登录已过期",
              message: "本次未执行。",
              nextAction: "请重新登录后，从存储清单重新选择操作。",
            });
            returnToSignIn();
          } else if (outcome !== "success") {
            showStorageToast(
              message,
              outcome === "timeout" ||
                outcome === "refused" ||
                outcome === "not-submitted",
              outcome === "timeout",
              true,
            );
          }
        },
      });
      if (refresh) void refetchInventory();
    };

    const beginPublishedLifecycle = (
      result:
        | Exclude<StorageSubmissionReceipt, { state: "UNRESOLVED" }>
        | "timeout"
        | "unavailable"
        | "stale"
        | "login"
        | "forbidden",
    ) => {
      if (typeof result === "string" || result.state !== "COMMITTED") return;
      if (!current()) return;
      const message =
        action === "remove"
          ? `已移除「${detail.storage.name}」的配置。`
          : `已${label}「${detail.storage.name}」。`;
      beginStorageReadback({
        message,
        previousRevisionId,
        action: "lifecycle",
        storageId: item.id,
        sourceId: null,
        candidate: null,
      });
    };

    const submissionId = newRequestId();
    if (submissionId === null) {
      present(
        `未${label}：本次未提交。请重新打开页面后再操作。`,
        "not-submitted",
      );
      return;
    }
    let sent = false;
    const cancel = waitForStorageSubmission(
      token,
      submissionId,
      async (_signal, submit) => {
        return submit(() => {
          sent = true;
          return submitStorageLifecycle(token, {
            submissionId,
            storageId: item.id,
            authority,
            operation: target,
          });
        });
      },
      () => {
        if (current()) setLifecycleProgress(true);
      },
      (result) => {
        unsubscribe();
        lifecycleWaiting.current = null;
        if (!current()) return;
        if (result === "unavailable" || (result === "timeout" && !sent)) {
          present(
            `未${label}：无法读取最新配置，本次未提交。请稍后重新打开确认。`,
            "not-submitted",
          );
        } else if (result === "stale") {
          present(
            `未${label}：当前配置已变化，本次未提交。请从清单重新打开确认。`,
            "not-submitted",
            true,
          );
        } else if (result === "timeout") {
          present(STORAGE_FORM_TIMEOUT, "timeout");
        } else if (
          result === "login" ||
          (typeof result !== "string" &&
            result.state === "NOT_COMMITTED" &&
            result.code === "unauthorized")
        ) {
          present("", "login");
        } else if (result === "forbidden") {
          present(
            lifecycleFailureMessage(target, "forbidden"),
            "not-submitted",
          );
        } else if (result.state === "COMMITTED") {
          const message =
            action === "remove"
              ? `已移除「${detail.storage.name}」的配置。`
              : `已${label}「${detail.storage.name}」。`;
          present(message, "success", false, action === "remove");
        } else {
          const code =
            result.state === "NOT_COMMITTED"
              ? result.code
              : "submission_mismatch";
          present(lifecycleFailureMessage(target, code), "refused", true);
        }
      },
      beginPublishedLifecycle,
    );
    const unsubscribe = authStore.subscribe(() => {
      if (!current()) {
        lifecycleWaiting.current?.();
        lifecycleWaiting.current = null;
      }
    });
    lifecycleWaiting.current = () => {
      cancel();
      unsubscribe();
    };
  };

  const verifyLifecycle = useCallback(() => {
    if (lifecycle === null || lifecycle.reading) return;
    const requestId = ++lifecycleRequestRef.current;
    setLifecycle({ ...lifecycle, reading: true });
    void loadLifecycleConfirmation(lifecycle.item, requestId, lifecycle.key);
  }, [lifecycle, loadLifecycleConfirmation]);

  const closeDetailCard = useCallback(() => {
    // The close gesture immediately withdraws this View: its pending read can
    // no longer swap the compact card for a detail or admit a new check while
    // the exit animation still plays. An already submitted check keeps its
    // own lifecycle.
    withdrawDetail();
    detailExit.beginClose(discardDetailIntent);
  }, [withdrawDetail, detailExit, discardDetailIntent]);

  const closeDrawer = useCallback(() => {
    drawerOpeningCancelRef.current?.();
    drawerOpeningCancelRef.current = null;
    saveWaiting.current?.();
    saveWaiting.current = null;
    drawerRequestRef.current += 1;
    setSavePresentation(null);
    setDrawer((current) => ({
      ...current,
      open: false,
      restoredValues: undefined,
    }));
    setDrawerOpening(null);
    saveHoldPageRef.current = null;
    setSaveHoldPage(null);
    setSavingDrawer(false);
    setSaveProgress(false);
    setSaveError(null);
    setAuthorityRefreshRequired(false);
    const notice = saveExitNotice.current;
    saveExitNotice.current = null;
    if (notice !== null && notice.generation === authStore.getGeneration()) {
      showStorageToast(notice.message, notice.warning, notice.timeout);
      notice.afterExit?.();
    }
    markReadbackExitComplete();
  }, [markReadbackExitComplete, showStorageToast]);

  const beginDrawerExit = useCallback(() => {
    drawerOpeningCancelRef.current?.();
    drawerOpeningCancelRef.current = null;
    drawerRequestRef.current += 1;
    editExit.beginClose(closeDrawer);
  }, [editExit, closeDrawer]);

  const rereadSaveAuthority = useCallback(async () => {
    const verificationId = ++authorityReadRef.current;
    const generation = authStore.getGeneration();
    const stillCurrent = () =>
      authorityReadRef.current === verificationId &&
      drawerRequestRef.current === drawer.requestId &&
      authStore.getGeneration() === generation;
    const targetId = lastCandidateRef.current?.storageId;
    const [authority, source, target] = await Promise.all([
      fetchStorageAuthority(token),
      drawer.storageId === null
        ? null
        : fetchStorageEdit(token, drawer.storageId),
      drawer.editing || !targetId ? null : fetchStorageEdit(token, targetId),
    ]);
    if (!stillCurrent()) return;
    if (!authority.ok) {
      setSaveError(
        "无法读取当前状态；请在系统设置中确认配置可用，再重新读取。",
      );
      return;
    }
    const missing = (code: string) =>
      code === "storage_not_found" || code === "not_found";
    if (source && !source.ok) {
      setSaveError(
        missing(source.code)
          ? (drawer.copying
              ? "复制源已不在当前配置中。"
              : "要编辑的存储已不在当前配置中。") + "请关闭后从清单重新选择。"
          : "无法读取当前存储，请重新读取。",
      );
      return;
    }
    if (target && !target.ok && !missing(target.code)) {
      setSaveError("无法核对该存储 ID，请重新读取。");
      return;
    }
    if (
      (source?.ok &&
        !sameFormValue(projectionAuthority(source.model), authority.model)) ||
      (target?.ok &&
        !sameFormValue(projectionAuthority(target.model), authority.model))
    ) {
      setSaveError("读取期间配置再次变化，请重新读取。");
      return;
    }
    if (
      drawer.editing &&
      source?.ok &&
      !sameStorageSubject(drawer.subject, source.model)
    ) {
      setSaveError(
        `当前存储「${source.model.values.name}」已被修改。请关闭卡片，重新打开编辑后在当前设置上处理改动。`,
      );
      return;
    }
    if (
      drawer.copying &&
      source?.ok &&
      !sameStorageSubject(drawer.subject, source.model)
    ) {
      const latest = source.model;
      setDrawer((previous) => ({
        ...previous,
        content: copyStorageContent(latest),
        subject: latest,
        expected: authority.model,
        originalOptions: latest.values.options,
        restoredValues: undefined,
      }));
    } else {
      setDrawer((previous) => ({ ...previous, expected: authority.model }));
    }
    setAuthorityRefreshRequired(false);
    if (target?.ok) {
      setSaveError("上次填写的存储 ID 已存在，请换用其他 ID 后保存。");
      return;
    }
    setSaveError(null);
    showStorageToast("已核对当前配置");
    window.requestAnimationFrame(() => {
      const saveButton = document.getElementById("mf-storage-save");
      if (saveButton instanceof HTMLButtonElement && !saveButton.disabled) {
        saveButton.focus({ preventScroll: true });
        return;
      }
      document
        .getElementById("mf-storage-name")
        ?.focus({ preventScroll: true });
    });
  }, [token, drawer, showStorageToast]);

  const dismissSaveError = useCallback(() => {
    setSaveError(null);
  }, []);

  const submitDrawer = (
    candidate: StorageSaveCandidate,
    values: StorageFormValues,
  ) => {
    const { copying, editing, expected, storageId, requestId } = drawer;
    if (
      token === null ||
      saveWaiting.current !== null ||
      saveExitNotice.current !== null ||
      authorityRefreshRequired ||
      expected === null
    )
      return;
    const submissionId = newRequestId();
    if (submissionId === null) {
      setSaveError("本次未提交，请重新打开页面后保存。");
      return;
    }
    const previousRevisionId = inventory?.active?.revisionId ?? null;
    const generation = authStore.getGeneration();
    const current = () =>
      drawerRequestRef.current === requestId &&
      authStore.getGeneration() === generation;
    const beginPublished = (
      result:
        Exclude<StorageSubmissionReceipt, { state: "UNRESOLVED" }> | "timeout",
    ) => {
      if (typeof result === "string") return;
      if (!current() || result.state !== "COMMITTED") return;
      const retained = captureInventoryPage(token);
      saveHoldPageRef.current = retained;
      setSaveHoldPage(retained);
      const label = copying ? "复制" : editing ? "保存" : "添加";
      const message = `已${label}存储「${candidate.name}」${copying || candidate.enabled ? "。" : "；保存为停用。"}`;
      setSavedPlacement((previous) => {
        const next = {
          storageId: candidate.storageId,
          operation: (copying ? "copy" : editing ? "edit" : "add") as
            "copy" | "edit" | "add",
          sourceId: copying ? storageId : null,
          revisionId: result.revisionId,
          revisionSequence: result.revisionSequence,
          principalId: token,
        };
        if (
          editing &&
          previous?.operation === "copy" &&
          previous.storageId === candidate.storageId &&
          previous.principalId === token
        ) {
          return {
            ...previous,
            revisionId: result.revisionId,
            revisionSequence: result.revisionSequence,
          };
        }
        return next;
      });
      beginStorageReadback({
        message,
        previousRevisionId,
        action: copying ? "copy" : editing ? "edit" : "add",
        storageId: candidate.storageId,
        sourceId: copying ? storageId : null,
        candidate,
      });
    };
    lastCandidateRef.current = candidate;
    setSaveError(null);
    setSavingDrawer(true);
    const operation = copying ? "copy" : editing ? "edit" : "add";
    const cancel = waitForStorageForm(
      token,
      {
        submissionId,
        operation,
        candidate,
        authority: expected,
        sourceId: copying ? storageId : null,
      },
      () => {
        if (current()) setSaveProgress(true);
      },
      (result) => {
        unsubscribe();
        if (!current()) return;
        saveWaiting.current = null;
        const present = (
          message: string,
          kind: "saved" | "timeout" | "subject-removed" = "saved",
        ) => {
          const subjectRemoved = kind === "subject-removed";
          saveExitNotice.current = {
            generation,
            message,
            warning: kind !== "saved",
            timeout: kind === "timeout",
            afterExit: subjectRemoved
              ? () => void refetchInventory()
              : undefined,
          };
          setSavePresentation({
            retainedPage: captureInventoryPage(token),
            subjectRemoved,
          });
        };
        if (result === "timeout") {
          present(STORAGE_FORM_TIMEOUT, "timeout");
          return;
        }
        if (result.state === "NOT_COMMITTED" || result.state === "MISMATCH") {
          const code =
            result.state === "MISMATCH" ? "submission_mismatch" : result.code;
          if (code === "storage_not_found" && (editing || copying)) {
            present(
              copying
                ? "未保存：复制源已被移除。"
                : "未保存：要编辑的存储已被移除。",
              "subject-removed",
            );
            return;
          }
          if (code === "storage_duplicate") {
            setSavingDrawer(false);
            setSaveProgress(false);
            setAuthorityRefreshRequired(false);
            setSaveError({
              title: "本次未保存",
              message: "此标识符已存在，请换一个。",
              field: "id",
              firstStep: true,
            });
            return;
          }
          if (code === "unauthorized") {
            formLoginRecovery = { principal: token, drawer, values, candidate };
            authStore.setEntryNotice({
              kind: "warning",
              title: "登录已过期",
              message: "本次未执行。",
              nextAction: "请重新登录后核对当前配置。",
            });
            closeDrawer();
            returnToSignIn();
            return;
          }
          setSavingDrawer(false);
          setSaveProgress(false);
          const failure = storageSaveFailure(
            code,
            {
              reason:
                result.state === "NOT_COMMITTED" ? result.reason : undefined,
              nextAction:
                result.state === "NOT_COMMITTED"
                  ? result.nextAction
                  : undefined,
            },
            copying,
          );
          setSaveError(failure);
          setAuthorityRefreshRequired(failure.refreshAuthoritativeState);
          return;
        }
        saveExitNotice.current = null;
        const retained = saveHoldPageRef.current;
        saveHoldPageRef.current = null;
        setSaveHoldPage(null);
        setSavePresentation({
          retainedPage: retained ?? captureInventoryPage(token),
          subjectRemoved: false,
        });
      },
      beginPublished,
    );
    const unsubscribe = authStore.subscribe(() => {
      if (!current()) {
        cancel();
        unsubscribe();
        saveWaiting.current = null;
      }
    });
    saveWaiting.current = () => {
      cancel();
      unsubscribe();
    };
  };

  const storageReadbackBlocking = inventoryReadback.blockInteractions;
  return (
    <div
      className="mf-files-page mf-storage-page"
      onClickCapture={
        storageReadbackBlocking
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
            }
          : undefined
      }
      onKeyDownCapture={
        storageReadbackBlocking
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
      <AuthorizedReadBoundary
        // An explicit list-read fault stays in the list area. Authentication
        // and permission failures still reach the shared authority boundary.
        query={boundaryQuery}
        unavailableTitle="存储管理不可用"
      >
        {({ isFetching, refresh }) => {
          const data = heldInventory ?? retainedInventory;
          return (
            <>
              <InventoryHeader
                canManage={data?.canManage ?? false}
                available={data?.available ?? false}
                hideAdd={data === null && !showInventoryReadFailure}
                addDisabledReason={
                  data === null && showInventoryReadFailure
                    ? "暂时无法读取存储清单，暂不能添加存储。"
                    : undefined
                }
                onAdd={() => void openDrawer({ kind: "add" })}
              />
              <WorkspaceReadRegion
                pending={data === null && inventoryPending}
                scope={inventoryWaitScope}
                title="正在读取存储清单"
                description="读取当前 Active 配置中的存储。"
              >
                {data === null ? (
                  showInventoryReadFailure ? (
                    <StorageInventoryReadFailure
                      isFetching={inventoryQuery.isFetching}
                      onRetry={() => void refetchInventory()}
                    />
                  ) : null
                ) : !data.available ? (
                  <StorageConfigurationUnavailable
                    reason={data.reason}
                    isFetching={isFetching}
                    onRefresh={refresh}
                  />
                ) : (
                  <>
                    {lifecycleVisible && lifecycle !== null && (
                      <StorageLifecycleCard
                        action={lifecycle.action}
                        item={lifecycle.item}
                        entryId={lifecycle.entryId}
                        detail={lifecycle.detail}
                        opening={{
                          phase: lifecycleOpeningPhase,
                          shown: lifecycleRevealed,
                          painted:
                            lifecycleOpeningPhase !== "loading" ||
                            lifecycleRevealed,
                        }}
                        reading={lifecycle.reading}
                        error={lifecycle.error}
                        needsVerify={lifecycle.needsVerify}
                        busy={lifecycle.busy}
                        progress={lifecycleProgress}
                        closing={lifecycleExit.closing}
                        onExitFinished={lifecyclePresentation?.complete ?? null}
                        onConfirm={() => {
                          void confirmLifecycle();
                        }}
                        onVerify={() => {
                          void verifyLifecycle();
                        }}
                        onClose={closeLifecycle}
                      />
                    )}
                    {readbackActive ? (
                      readbackFailed || revealWaiting ? (
                        <div className="mf-rules-state" role="status">
                          <StatusBanner
                            variant={readbackFailed ? "error" : "info"}
                            title={
                              readbackFailed ? "清单读取失败" : "正在读回清单"
                            }
                          >
                            <p>
                              {readbackFailed
                                ? "本次操作结果已确认；当前清单没有读回。"
                                : "正在读取本次操作后的当前存储清单。"}
                            </p>
                            {readbackFailed && (
                              <div className="mf-actions">
                                <button
                                  type="button"
                                  className="mf-button mf-button-secondary"
                                  onClick={readbackRetry}
                                >
                                  重新读取
                                </button>
                              </div>
                            )}
                          </StatusBanner>
                        </div>
                      ) : (
                        <InventoryTable
                          items={rows}
                          canManage={data.canManage}
                          continuation={null}
                          onOpenMore={() => true}
                          updatedStorageId={null}
                          onView={() => {}}
                          onEdit={() => {}}
                          onAction={() => {}}
                        />
                      )
                    ) : showInventoryReadFailure ? (
                      <StorageInventoryReadFailure
                        isFetching={inventoryQuery.isFetching}
                        onRetry={() => void refetchInventory()}
                      />
                    ) : rows.length > 0 ? (
                      <InventoryTable
                        items={rows}
                        canManage={data.canManage}
                        continuation={
                          <InventoryContinuation
                            data={data}
                            failed={inventoryQuery.isFetchNextPageError}
                            waiting={showNextPageWait}
                            rebuilding={rebuildingInventory}
                            rebuildFailed={rebuildFailed}
                            onContinue={() => {
                              if (rebuildFailed) {
                                void rebuildInventory();
                                return;
                              }
                              if (inventoryQuery.isFetchingNextPage) return;
                              void inventoryFetchNextRef.current();
                            }}
                          />
                        }
                        onOpenMore={(id) => {
                          if (
                            (drawerOpening !== null &&
                              drawerOpening.entryId ===
                                `mf-more-storage-${id}` &&
                              (drawerOpening.phase === "reading" ||
                                drawerOpening.phase === "loading")) ||
                            (lifecycle?.reading && lifecycle.item.id === id)
                          )
                            return false;
                          abandonDrawerPreflight();
                          abandonLifecyclePreflight();
                          discardDetailIntent();
                          return true;
                        }}
                        updatedStorageId={revealedRowId}
                        onView={(id) => {
                          if (data.active === null || token === null) return;
                          if (activeDetailIntent?.storageId === id) return;
                          setStorageToast(null);
                          abandonDrawerPreflight();
                          abandonLifecyclePreflight();
                          withdrawDetail();
                          setDetailIntent({
                            intentId: ++detailIntentIdRef.current,
                            principalId: token,
                            storageId: id,
                            entryId: `mf-view-storage-${id}`,
                            active: data.active,
                          });
                        }}
                        onEdit={(id) =>
                          void openDrawer({ kind: "edit", storageId: id })
                        }
                        onAction={(action, item, invoker) => {
                          if (action === "copy") {
                            void openDrawer({ kind: "copy", item });
                            return;
                          }
                          openLifecycleConfirmation(action, item, invoker);
                        }}
                      />
                    ) : data.total === 0 ? (
                      // Only a configuration with no Storage at all offers the Add
                      // guidance. A later page emptied by its own removals keeps its
                      // return-to-first-page control instead.
                      <StatusBanner variant="info" title="没有存储">
                        <p>
                          当前 Active 配置中没有存储对象。可以添加一个存储。
                        </p>
                      </StatusBanner>
                    ) : null}
                    {detailVisible ? (
                      <StorageDetailEntry
                        detail={detailRead.detail}
                        entryId={
                          detailRead.entryId ??
                          `mf-view-storage-${activeDetailIntent.storageId}`
                        }
                        notice={detailRead.notice}
                        openingDetail={
                          detailRead.missing ? "存储已不在当前配置中" : null
                        }
                        opening={{
                          phase: detailOpeningPhase,
                          shown: detailRead.shown,
                          painted: detailRead.phase !== "reading",
                        }}
                        onClose={closeDetailCard}
                        closing={detailExit.closing}
                      />
                    ) : null}
                    {drawerOpening?.principalId === token &&
                      (drawer.open || drawerOpening !== null) && (
                        <StorageEditCard
                          open={drawer.open}
                          opening={{
                            phase: drawerOpeningPhase,
                            shown: drawerOpening?.shown ?? false,
                            kind: drawerOpeningKind,
                            detail: drawerOpening?.failureDetail ?? null,
                          }}
                          editing={drawer.editing}
                          copying={drawer.copying}
                          invokerId={
                            savePresentation?.subjectRemoved
                              ? "mf-add-storage-button"
                              : drawer.open
                                ? drawer.invokerId
                                : (drawerOpening?.entryId ??
                                  "mf-add-storage-button")
                          }
                          copySourceName={
                            drawer.copying
                              ? drawer.subject?.values.name
                              : undefined
                          }
                          content={drawer.content}
                          originalOptions={drawer.originalOptions}
                          saving={savingDrawer}
                          saveProgress={saveProgress}
                          restoredValues={drawer.restoredValues}
                          saveError={saveError}
                          authorityRefreshRequired={authorityRefreshRequired}
                          onRefreshAuthority={() => {
                            void rereadSaveAuthority();
                          }}
                          onDismissSaveError={dismissSaveError}
                          onClose={beginDrawerExit}
                          onClosed={closeDrawer}
                          closing={editExit.closing || confirmedSaveExit}
                          confirmedSaveExit={confirmedSaveExit}
                          onSave={submitDrawer}
                        />
                      )}
                  </>
                )}
              </WorkspaceReadRegion>
            </>
          );
        }}
      </AuthorizedReadBoundary>
      {token !== null && storageToast !== null && (
        <div
          className={`mf-storage-success-feedback${storageToast.corner ? " is-corner" : ""}`}
          aria-live="polite"
        >
          {storageToast.messages.map((message, index) => (
            <div
              className={`mf-storage-success-toast${message.warning ? " is-warning" : ""}${message.timeout ? " is-timeout" : ""}`}
              key={`${message.text}-${index}`}
              role="status"
            >
              {message.timeout ? (
                message.text
              ) : (
                <>
                  <span aria-hidden="true">
                    {message.warning ? (storageToast.corner ? "×" : "!") : "✓"}
                  </span>
                  <span>{message.text}</span>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
