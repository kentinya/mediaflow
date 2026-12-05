/**
 * V2 Storage management workspace (Slice 39, Tasks 39.1 and 39.2).
 *
 * Read-only view-and-diagnose journey: a non-interactive provider summary,
 * six-column inventory table with name above ID, and a fresh detail whose
 * exact-Active View intent runs one bounded Connection/Read check. Task 39.2
 * adds the typed four-step Add/Edit drawer whose page-local
 * Save publishes one Active successor through the same application
 * command the API exposes. All data derives from the exact immutable Active
 * snapshot via `/api/operations/storage-management/*` and
 * `/api/storages*`; no recursive Storage read, scan, Provider call,
 * Job/Task or mutation happens on load or paging. Copy,
 * full typed form; state and removal changes use centered confirmation cards
 * with exact-target read-back for uncertain results.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthToken } from "../../shared/api/auth-context";
import { authStore } from "../../shared/api/auth-store";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { Icon } from "../../shared/ui/Icons";
import { PageHeader } from "../../shared/ui/PageHeader";
import { LoadingPanel } from "../../shared/ui/LoadingPanel";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { useReadReveal } from "../../shared/ui/read-reveal";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  ModalCardShell,
  prefersReducedMotion,
  useModalCardExit,
  useModalLayer,
} from "../../shared/ui/modal-card";
import { sameFormValue } from "../../shared/ui/form-values";
import {
  PROVIDER_ROOT_LABEL,
  type StorageDetailModel,
  type StorageActiveIdentity,
  type StorageInventoryModel,
  type StorageSetupAuthority,
} from "../../entities/storage/storage-management";
import type {
  StorageFieldValue,
  StorageFormModel,
  StorageSaveCandidate,
} from "../../entities/storage/storage-form";
import { storageCopyCandidateMatchesProjection } from "../../entities/storage/storage-form";
import {
  editStorage,
  fetchStorageEdit,
  fetchStorageAuthority,
  fetchStorageDetail,
  fetchStorageInventory,
  copyStorage,
  setStorageEnabled,
  removeStorage,
  saveStorage,
} from "../../shared/api/api-client";
import {
  StorageManagementApiError,
  type StorageSaveAuthority,
} from "../../shared/api/api-client";
import type { AutomationMutationFailureDetails } from "../../shared/api/api-client";
import { useConfirmedStorageExit } from "./confirmed-storage-exit";
import {
  sameSaveAuthority,
  useStorageRemovalCheck,
} from "./storage-removal-check";
import {
  STORAGE_INVENTORY_QUERY_KEY,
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

function lifecycleFailureMessage(
  action: "copy" | "toggle" | "remove",
  code: string,
  details?: AutomationMutationFailureDetails,
): string {
  const label =
    action === "copy" ? "复制" : action === "remove" ? "移除" : "状态变更";
  if (code === "configuration_credential_missing") {
    return `${label}未完成：${details?.nextAction ?? "请补齐部署凭据并重新加载服务环境后再操作。"}`;
  }
  if (code === "storage_disable_referenced") {
    return "停用未完成：仍有已启用的库使用此存储，当前 Active 没有变化。请先在文件或媒体库中改绑或停用对应库，再重新读取并确认。";
  }
  if (code === "storage_referenced") {
    return "移除未完成：仍有库引用此存储，包括已停用的库；当前配置和物理文件没有变化。请先解除全部引用，再重新读取并确认。";
  }
  if (code.endsWith("_stale")) {
    return `${label}未完成：当前存储或 Active 已变化，本次没有保存。请先读取当前状态，重新核对后再确认。`;
  }
  if (code === "storage_storage_check_failed") {
    const dependency =
      details?.affectedStorageName ?? details?.affectedStorageId ?? "相关存储";
    return `${label}未完成：存储「${dependency}」的只读连接/读取检查未通过，当前配置没有变化。请修复挂载、权限或凭据引用后重新读取。`;
  }
  if (code === "forbidden") {
    return `${label}未完成：当前账号没有管理并激活存储配置的权限，未执行任何更改。`;
  }
  if (code === "unauthorized") {
    return `${label}未完成：登录状态已失效，未执行任何更改；请重新登录。`;
  }
  if (
    [
      "transport_unavailable",
      "malformed_response",
      "internal_error",
      "service_unavailable",
    ].includes(code)
  ) {
    return `${label}结果尚未确认。请读取当前存储状态核对；系统不会自动重发。`;
  }
  return `${label}未完成：当前配置没有变化。请重新读取当前状态，确认后再操作。`;
}

/**
 * Render one provider-safe location for display.
 *
 * The stored root characters are shown exactly as the Active snapshot holds
 * them. Only a genuinely empty provider root gets the explicit provider-root
 * label, so the operator can tell the service root apart from a stored `/` or a
 * real subdirectory without opening the detail view.
 */
function locationLabel(location: StorageDetailSafeLocation): string {
  const root = location.rootPath;
  const emptyRoot = root === "";
  if (location.kind === "local") {
    return emptyRoot ? "/" : root;
  }
  const parts: string[] = [];
  if (location.endpoint) parts.push(location.endpoint);
  if (location.host) {
    parts.push(
      location.share ? `${location.host}/${location.share}` : location.host,
    );
  }
  if (location.bucket) parts.push(location.bucket);
  const rootLabel = emptyRoot ? PROVIDER_ROOT_LABEL : root;
  if (parts.length === 0) {
    return rootLabel;
  }
  return `${parts.join(" · ")} / ${rootLabel}`;
}

/**
 * Label one stored root for operator-facing text outside the location cell.
 *
 * Local roots are execution-environment paths and are never empty, so they are
 * shown as stored. A remote provider that is deliberately rooted at its service
 * root shows the explicit provider-root label instead of an empty cell or a
 * misleading `/`.
 */
function rootPathLabel(type: string, rootPath: string): string {
  if (type !== "local" && rootPath === "") {
    return PROVIDER_ROOT_LABEL;
  }
  return rootPath === "" ? "/" : rootPath;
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

/** Provider page counts shown as read-only summary facts. */
interface InventorySelection {
  readonly after: string | null;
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
function InventoryHeader({
  canManage,
  available,
  onAdd,
}: {
  readonly canManage: boolean;
  readonly available: boolean;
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
        <button
          id="mf-add-storage-button"
          className="mf-button mf-button-primary"
          type="button"
          disabled={disabled}
          title={
            !canManage
              ? "当前账号没有管理存储的权限"
              : !available
                ? "需要先有已激活的托管配置才能添加存储"
                : undefined
          }
          onClick={onAdd}
        >
          + 添加存储
        </button>
      }
    />
  );
}

/**
 * Truthful bounded-inventory disclosure.
 *
 * The table browses the complete Active object set one bounded page at a time,
 * so a configured Storage is never silently hidden by the page limit. Each
 * direction keeps its own fact: `hasMore`/`nextAfter` offer continuation, while
 * the current cursor decides whether the first page is still reachable. A last
 * page — including one emptied by removing its objects — can therefore always
 * return to the first page.
 *
 * A retained page whose reread failed keeps this block in place: hiding it
 * would move the table the operator is reading. Only continuation depends on
 * the retained response's own `nextAfter`, so only continuation waits for
 * that page to be read again; returning to the first page follows the current
 * cursor and stays usable.
 */
function InventoryScopeNote({
  data,
  cursor,
  stale,
  onContinue,
  onReset,
}: {
  readonly data: StorageInventoryModel;
  readonly cursor: string | null;
  /** The page is an earlier result after a failed reread. */
  readonly stale: boolean;
  readonly onContinue: () => void;
  readonly onReset: () => void;
}) {
  const canContinue = data.hasMore && data.nextAfter !== null;
  const canReturn = cursor !== null;
  if (!data.truncated && !canContinue && !canReturn) {
    return null;
  }
  const pagingOnly = !data.truncated;
  return (
    <div
      className={pagingOnly ? "mf-storage-paging" : "mf-storage-scope-note"}
      role={pagingOnly ? undefined : "status"}
    >
      {data.truncated && (
        <p>
          当前显示 {data.returned} / {data.matched} 个存储;Active 配置中共有{" "}
          {data.total} 个存储。未显示的存储仍可继续翻页查看。
        </p>
      )}
      {(canContinue || canReturn) && (
        <div className="mf-actions">
          {canContinue && (
            <button
              type="button"
              className="mf-button mf-button-secondary"
              disabled={stale}
              title={stale ? "清单未更新，请先重新读取再继续" : undefined}
              onClick={onContinue}
            >
              继续显示更多
            </button>
          )}
          {canReturn && (
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={onReset}
            >
              返回第一页
            </button>
          )}
        </div>
      )}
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
  stale,
  busyStorageId,
  pendingRemovals,
  updatedStorageId,
  onView,
  onEdit,
  onAction,
}: {
  readonly items: readonly StorageRowItem[];
  readonly canManage: boolean;
  /**
   * The page is a retained earlier result after a failed reread. Its rows are
   * still readable, but they are not current state and so start no action.
   */
  readonly stale: boolean;
  readonly busyStorageId: string | null;
  readonly pendingRemovals: ReadonlyMap<string, boolean>;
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
        <tbody>
          {items.map((item) => (
            <tr
              key={item.id}
              className={
                item.id === updatedStorageId
                  ? "mf-storage-row-updated"
                  : undefined
              }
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
                {locationLabel(item.location)}
              </td>
              <td>
                <StateBadge enabled={item.enabled} />
                {pendingRemovals.get(item.id) && (
                  <span className="mf-storage-removal-pending">移除待确认</span>
                )}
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
                    className="mf-link-button"
                    id={`mf-view-storage-${item.id}`}
                    aria-label={`查看 ${item.name}`}
                    disabled={stale}
                    title={stale ? "清单未更新，请先重新读取" : undefined}
                    onClick={() => onView(item.id)}
                  >
                    查看
                  </button>
                  <button
                    type="button"
                    className="mf-link-button"
                    id={`mf-edit-storage-${item.id}`}
                    aria-label={`编辑 ${item.name}`}
                    disabled={!canManage || stale}
                    title={
                      stale
                        ? "清单未更新，请先重新读取"
                        : canManage
                          ? undefined
                          : "当前账号没有管理存储的权限"
                    }
                    onClick={() => onEdit(item.id)}
                  >
                    编辑
                  </button>
                  <StorageMoreMenu
                    item={item}
                    canManage={canManage}
                    stale={stale}
                    busy={busyStorageId === item.id}
                    removalPending={pendingRemovals.has(item.id)}
                    onAction={onAction}
                  />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function captureRemovalMotion(storageId: string): (() => boolean) | null {
  const removed = document
    .getElementById(`mf-view-storage-${storageId}`)
    ?.closest("tr");
  if (!removed || prefersReducedMotion()) return null;
  const following = Array.from(
    (removed.parentElement as HTMLTableSectionElement).rows,
  )
    .slice(removed.sectionRowIndex + 1)
    .map((row) => ({ row, top: row.offsetTop }));
  return () => {
    if (removed.isConnected) return false;
    if (!prefersReducedMotion()) {
      // Read positions before starting any row animations. They are relative
      // to the table, so scrolling while a read is pending is not a movement.
      const shifts = following
        .filter(({ row }) => row.isConnected)
        .map(({ row, top }) => ({ row, delta: top - row.offsetTop }));
      for (const { row, delta } of shifts) {
        if (delta !== 0) {
          row.animate?.(
            [{ transform: `translateY(${delta}px)` }, { transform: "none" }],
            { duration: 180, easing: "ease-out" },
          );
        }
      }
    }
    return true;
  };
}

function StorageMoreMenu({
  item,
  canManage,
  stale,
  busy,
  removalPending,
  onAction,
}: {
  readonly item: StorageRowItem;
  readonly canManage: boolean;
  readonly stale: boolean;
  readonly busy: boolean;
  readonly removalPending: boolean;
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
      aria-busy={busy}
      data-storage-more-busy={busy ? "true" : undefined}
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
        className="mf-link-button"
        aria-label={`更多操作 ${item.name}`}
        aria-disabled={busy || stale || undefined}
        onClick={(event) => {
          // While this row's lifecycle command is in flight the menu cannot
          // start a second command, and a retained earlier page is not current
          // state. Keep the entry label stable while either is unavailable.
          if (busy || stale) event.preventDefault();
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
            disabled={!canManage || busy}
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
            disabled={!canManage || busy}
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
            disabled={!canManage || busy || removalPending}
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

interface PersistedLifecycleIntent {
  readonly key: string;
  readonly principalId: string;
  readonly action: StorageLifecycleConfirmationAction;
  readonly target: StorageLifecycleTarget;
  readonly item: StorageRowItem;
  readonly detail: StorageDetailModel;
  readonly authority: StorageSaveAuthority;
  readonly submittedAuthority: StorageSaveAuthority;
  readonly error: string;
}

interface PersistedCopyIntent {
  readonly key: string;
  readonly principalId: string;
  readonly sourceId: string;
  readonly sourceName: string;
  readonly source: StorageFormModel;
  readonly candidate: StorageSaveCandidate;
  readonly content: StorageDrawerContent;
  readonly originalOptions: Readonly<Record<string, StorageFieldValue>>;
  readonly authority: StorageSaveAuthority;
}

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

function lifecycleIntentLabel(intent: PersistedLifecycleIntent): string {
  return intent.target === "enable" ? "核对启用结果" : "核对停用结果";
}

function removalVerifiedMessage(name: string): string {
  return `已核对：当前配置中已无「${name}」。`;
}

function copyIntentKey(principalId: string, sourceId: string): string {
  return `${principalId}:copy:${sourceId}`;
}

function copyCandidateContent(
  source: StorageDrawerContent,
  candidate: StorageSaveCandidate,
): StorageDrawerContent {
  const options: Record<string, StorageFieldValue> = {
    ...source.values.options,
  };
  for (const [key, value] of Object.entries(candidate.options)) {
    options[key] =
      typeof value === "number" ? String(value) : (value as StorageFieldValue);
  }
  return {
    values: {
      ...source.values,
      id: candidate.storageId,
      name: candidate.name,
      type: candidate.type,
      rootPath: candidate.rootPath,
      readOnly: candidate.readOnly,
      enabled: false,
      options,
    },
    unexposedOptions: source.unexposedOptions,
    secretReadiness: source.secretReadiness,
  };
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
): Promise<{ readonly id: string } | { readonly error: string }> {
  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const suffix = attempt === 1 ? "-copy" : `-copy-${attempt}`;
    const candidateId = copyIdentityForSuffix(source.values.id, suffix);
    let after: string | null = null;
    let occupied = false;
    let complete = false;
    for (let page = 0; page < 100; page += 1) {
      let inventory: StorageInventoryModel;
      try {
        inventory = await fetchStorageInventory(token, {
          query: candidateId,
          limit: 100,
          after,
        });
      } catch {
        return {
          error:
            "无法核对复制 ID 是否已占用，没有创建副本；请确认存储清单可用后重新读取。",
        };
      }
      if (
        inventory.active === null ||
        inventory.active.revisionId !== source.activeRevisionId ||
        (inventory.active.revisionSequence ?? inventory.active.version) !==
          source.activeRevisionSequence
      ) {
        return {
          error:
            "当前 Active 已在读取复制源后发生变化，没有创建副本；请关闭并重新读取当前清单。",
        };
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
        return {
          error:
            "无法完成复制 ID 核对，没有创建副本；请关闭并重新读取当前清单。",
        };
      }
      if (inventory.nextAfter === after) {
        return {
          error:
            "无法完成复制 ID 核对，没有创建副本；请关闭并重新读取当前清单。",
        };
      }
      after = inventory.nextAfter;
    }
    if (!occupied && !complete) {
      return {
        error: "复制 ID 核对超出有界范围，没有创建副本；请缩小当前配置后重试。",
      };
    }
    if (!occupied) return { id: candidateId };
  }
  return {
    error:
      "连续 100 个复制 ID 均已占用，没有创建副本；请修改源 ID 或释放一个副本 ID。",
  };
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

function StorageLifecycleConfirmCard({
  action,
  item,
  detail,
  reading,
  error,
  needsVerify,
  unknown,
  busy,
  closing: cancelling,
  onExitFinished,
  onConfirm,
  onVerify,
  onClose,
}: {
  readonly action: StorageLifecycleConfirmationAction;
  readonly item: StorageRowItem;
  readonly detail: StorageDetailModel | null;
  readonly reading: boolean;
  readonly error: string | null;
  readonly needsVerify: boolean;
  readonly unknown: boolean;
  readonly busy: boolean;
  readonly closing: boolean;
  readonly onExitFinished: (() => void) | null;
  readonly onConfirm: () => void;
  readonly onVerify: () => void;
  readonly onClose: () => void;
}) {
  const closing = cancelling || onExitFinished !== null;
  const layer = useModalLayer({
    onEscape: onClose,
    escapeDisabled: () => busy || closing,
    fallbackFocusId:
      action === "toggle"
        ? `mf-more-storage-${item.id}`
        : `mf-view-storage-${item.id}`,
  });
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
  const confirmUnavailable = detail === null || blocked || targetReached;
  const confirmLocked =
    reading || busy || closing || needsVerify || unknown || error !== null;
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
  return (
    <ModalCardShell
      layerRef={layer.layerRef}
      closing={closing}
      busy={reading || busy}
      role={referenceOnly || action === "remove" ? "alertdialog" : "dialog"}
      title={title}
      titleId="mf-storage-lifecycle-title"
      accessibleName={`${title} ${item.name}`}
      description={`${item.name} · ${item.id}`}
      closeLabel={`关闭${title}`}
      closeDisabled={closeLocked}
      onRequestClose={onClose}
      size="detail"
      cardClassName={`mf-storage-lifecycle-confirm-card${detail === null ? " mf-storage-operation-empty" : ""}`}
      bodyClassName="mf-storage-operation-body"
      footer={
        <>
          {!referenceOnly && (
            <button
              type="button"
              className={
                action === "remove"
                  ? "mf-button mf-button-secondary mf-storage-more-danger"
                  : "mf-button mf-button-primary"
              }
              onClick={() => {
                if (!confirmLocked) onConfirm();
              }}
              disabled={confirmUnavailable}
              aria-disabled={confirmLocked || undefined}
            >
              {confirmLabel}
            </button>
          )}
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={() => {
              if (!closeLocked) onClose();
            }}
            aria-disabled={closeLocked || undefined}
          >
            {referenceOnly ? "知道了" : "取消"}
          </button>
        </>
      }
    >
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
            {unknown || needsVerify ? "核实当前状态" : "重新读取"}
          </button>
        </StorageProblem>
      )}
      <ScrollRegion
        className="mf-modal-body mf-modal-body-scroll"
        frameClassName="mf-modal-body-frame"
        axis="y"
        label={referenceOnly ? "存储库引用" : "存储操作确认正文"}
        focusable
        role="region"
      >
        {referenceOnly ? (
          <p>
            {target === "remove"
              ? "本次未移除配置。请先在对应库中解除全部引用，包括已停用的库，再重新发起移除。"
              : impact.blocked.length > 0
                ? "本次未停用。请先把这些库改绑到其他已启用的存储，或停用对应库，再重新发起停用。"
                : "本次未停用。核对全部引用后，再重新发起停用。"}
          </p>
        ) : (
          <p>
            {action === "remove"
              ? "仅移除配置，不会删除磁盘或远程存储上的文件。"
              : target === "disable"
                ? "停用后配置仍保留，新的库绑定和媒体操作不再使用此存储。"
                : "启用后，此存储可重新用于新的库绑定与媒体操作。"}
          </p>
        )}
        {!referenceOnly && detail !== null && (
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
    </ModalCardShell>
  );
}

function StorageDetailCard({
  detail,
  reading,
  failed,
  failureMessage,
  notice,
  closing,
  onRetry,
  onClose,
}: {
  readonly detail: StorageDetailModel | null;
  readonly reading: boolean;
  readonly failed: boolean;
  readonly failureMessage: string | null;
  readonly notice: StorageDetailNotice | null;
  readonly closing: boolean;
  readonly onRetry: () => void;
  readonly onClose: () => void;
}) {
  const card = useModalLayer({
    onEscape: onClose,
    fallbackFocusId:
      detail === null ? undefined : `mf-view-storage-${detail.storage.id}`,
  });
  useEffect(() => {
    card.layerRef.current
      ?.querySelector<HTMLElement>(".mf-modal-close")
      ?.focus({ preventScroll: true });
  }, [card.layerRef, failed]);
  const title = detail?.storage.name ?? "存储详情不可用";
  return (
    <ModalCardShell
      layerRef={card.layerRef}
      closing={closing}
      busy={reading}
      title={title}
      titleId="mf-storage-detail-title"
      accessibleName={detail === null ? title : `存储详情 ${title}`}
      description={
        detail === null
          ? "已有配置未被本次读取修改。"
          : `${providerTypeLabel(detail.storage.type)} · ${detail.storage.id}`
      }
      closeLabel="关闭存储详情"
      closeDisabled={closing}
      onRequestClose={onClose}
      size="detail"
      cardClassName={`mf-storage-detail-card${failed ? " mf-storage-operation-empty" : ""}`}
      bodyClassName="mf-storage-operation-body"
    >
      {failed ? (
        <StorageProblem label="存储详情问题">
          <p>{failureMessage}</p>
          <div className="mf-actions">
            <button
              type="button"
              className="mf-button mf-button-primary"
              onClick={() => {
                if (!reading && !closing) onRetry();
              }}
              aria-disabled={reading || closing || undefined}
            >
              重新读取
            </button>
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={onClose}
              disabled={closing}
            >
              返回存储列表
            </button>
          </div>
        </StorageProblem>
      ) : (
        detail !== null && (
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
        )
      )}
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
                {locationLabel(storage.location)}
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

/**
 * Bounded, action-oriented Add/Edit failure states.
 *
 * Every rejected Save names the affected object, states that the previous
 * Active and Storage contents remain, and offers the explicit next action. An
 * undelivered outcome is a state-verification problem, never an automatic
 * replay: `unknownOutcome` blocks a second submission until the operator has
 * refreshed the durable Active state.
 */
export interface StorageSaveFailureView {
  readonly message: string;
  readonly refreshAuthoritativeState: boolean;
  readonly unknownOutcome: boolean;
}

const STORAGE_UNKNOWN_OUTCOME_CODES = new Set([
  "transport_unavailable",
  "malformed_response",
  "internal_error",
  "service_unavailable",
]);

/**
 * The operator-facing reason and next step for one failed read-only check.
 *
 * Only the allowlisted backend categories map to authored Chinese text; an
 * unknown or missing category gets a bounded fallback instead of echoing an
 * internal code or provider-authored prose.
 */
function storageCheckReason(category: string | undefined): string {
  switch (category) {
    case "not_found":
      return "找不到根目录，请核对路径和挂载。";
    case "invalid_path":
      return "根目录路径无效，请核对该存储的根路径。";
    case "permission_denied":
      return "无法读取根目录，请检查访问权限。";
    case "authentication_failed":
      return "连接凭据未被接受，请核对部署注入的凭据引用。";
    case "missing_secret":
      return "缺少凭据引用，请检查部署设置。";
    case "timeout":
      return "连接超时，请检查存储服务状态后再保存。";
    case "connection_failed":
      return "无法连接，请检查存储服务与连接配置。";
    case "rate_limited":
      return "存储服务限制了请求，请稍后重试。";
    case "read_only_violation":
      return "只读检查尝试了写入，已拒绝；请核对存储的只读意图。";
    case "invalid_configuration":
      return "该存储的连接配置不完整，请检查必填字段。";
    default:
      return "请检查挂载、访问权限或连接配置，修正后再保存。";
  }
}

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
): StorageSaveFailureView {
  if (STORAGE_UNKNOWN_OUTCOME_CODES.has(code)) {
    return {
      message:
        "保存结果未知:系统不会自动重发。请先核实当前 Active 状态,再手动重试。",
      refreshAuthoritativeState: true,
      unknownOutcome: true,
    };
  }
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
          "保存失败:当前没有已激活的托管配置,候选存储未保存;请先完成首次设置并激活配置后重试。",
        refreshAuthoritativeState: true,
        unknownOutcome: false,
      };
    }
    return {
      message:
        "保存失败:当前 Active 配置不可用,候选存储未保存;请先修复或替换有效配置后重试。",
      refreshAuthoritativeState: true,
      unknownOutcome: false,
    };
  }
  switch (code) {
    case "invalid_request":
      return {
        message:
          "保存失败:候选存储未保存。请修正名称、存储 ID、类型、根路径或连接参数后重试。",
        refreshAuthoritativeState: false,
        unknownOutcome: false,
      };
    case "storage_duplicate":
      return {
        message:
          "保存失败:该存储 ID 已存在于当前 Active 配置;旧 Active 仍在使用,请更换 ID 后重试。",
        refreshAuthoritativeState: false,
        unknownOutcome: false,
      };
    case "storage_copy_stale":
      return {
        message:
          "保存失败:复制源或当前 Active 已变化,本次未保存;输入已保留。请重新读取当前复制源,核对后明确保存。",
        refreshAuthoritativeState: true,
        unknownOutcome: false,
      };
    case "storage_disable_referenced":
      return {
        message: `未保存：仍有已启用的库使用此存储，当前配置没有变化。${details?.nextAction ?? "请先改绑或停用对应库，再保存。"}`,
        refreshAuthoritativeState: true,
        unknownOutcome: false,
      };
    case "storage_referenced":
      return {
        message:
          "移除未完成:仍有库引用此存储,包括已停用的库;当前配置和物理文件没有变化。请先解除全部库引用,再重新读取并确认。",
        refreshAuthoritativeState: true,
        unknownOutcome: false,
      };
    case "storage_remove_stale":
      return {
        message:
          "移除未完成:当前存储或 Active 已变化,本次未保存。请重新读取对应存储与引用后再确认。",
        refreshAuthoritativeState: true,
        unknownOutcome: false,
      };
    case "storage_not_found":
    case "not_found":
      return {
        message:
          "保存失败:该存储已不在当前 Active 配置中,未创建新对象;请刷新存储清单后重新选择。",
        refreshAuthoritativeState: true,
        unknownOutcome: false,
      };
    case "storage_validation_failed":
      return {
        message:
          "保存失败:候选配置未通过完整校验,旧 Active 仍在使用;请检查该存储的启用、只读设置及引用它的资源库和媒体库，修正后重试。",
        refreshAuthoritativeState: false,
        unknownOutcome: false,
      };
    case "forbidden":
      return {
        message:
          "保存失败:当前账号没有管理与激活存储配置的权限,未执行任何更改;请使用有权限的账号。",
        refreshAuthoritativeState: false,
        unknownOutcome: false,
      };
    case "unauthorized":
      return {
        message: "保存失败:登录状态已失效,未执行任何更改;请重新连接后再试。",
        refreshAuthoritativeState: false,
        unknownOutcome: false,
      };
    case "configuration_conflict":
    case "configuration_version_conflict":
      return {
        message:
          details?.durableState === "active_winner_preserved"
            ? "保存失败:Active 已被其他变更替换,本次候选未保存;当前获胜的 Active 仍为权威。请刷新后核对再重试。"
            : "保存失败:Active 配置在打开表单后已变化,本次候选未保存;请刷新当前状态后重试。",
        refreshAuthoritativeState: true,
        unknownOutcome: false,
      };
    case "configuration_credential_missing":
      return {
        message: `未保存，原配置和输入已保留。${details?.nextAction ?? "请补齐部署凭据并重新加载服务环境后再次保存。"}`,
        refreshAuthoritativeState: false,
        unknownOutcome: false,
      };
    case "storage_storage_check_failed": {
      const affected =
        details?.affectedStorageName ||
        details?.affectedStorageId ||
        "相关存储";
      return {
        message: `保存失败：存储「${affected}」未通过只读检查，原配置仍在使用，输入已保留。${storageCheckReason(details?.failureCategory)}`,
        refreshAuthoritativeState: false,
        unknownOutcome: false,
      };
    }
    case "storage_strategy_test_failed":
    case "storage_destination_check_failed":
    case "storage_evidence_failed":
      return {
        message:
          "保存失败:离线识别策略测试或目标预检未通过,候选未发布;旧 Active 仍在使用,请修正相关策略后重试。",
        refreshAuthoritativeState: false,
        unknownOutcome: false,
      };
    case "storage_persistence_failed":
      return {
        message:
          "保存失败:候选配置无法持久化,未发布;旧 Active 仍在使用。请检查配置存储健康状态后重试。",
        refreshAuthoritativeState: false,
        unknownOutcome: false,
      };
    case "storage_runtime_failed":
      return {
        message:
          "保存失败:候选配置无法绑定运行时,未发布;旧 Active 仍在使用,请刷新状态后重试。",
        refreshAuthoritativeState: true,
        unknownOutcome: false,
      };
    default:
      return {
        message:
          "保存失败:候选存储未保存,当前 Active 未被本次操作替换;请修正问题后重试或刷新状态。",
        refreshAuthoritativeState: false,
        unknownOutcome: false,
      };
  }
}

/** How a rejected edit-prefill read is presented (the drawer never opened). */
export function storageEditLoadFailure(code: string): string {
  switch (code) {
    case "forbidden":
      return "无法打开编辑表单:当前账号没有读取该存储配置的权限。";
    case "unauthorized":
      return "无法打开编辑表单:登录状态已失效;请重新连接后再试。";
    case "storage_not_found":
    case "not_found":
      return "无法打开编辑表单:该存储已不在当前 Active 配置中;请刷新存储清单。";
    case "configuration_unavailable":
    case "runtime_not_configured":
      return "无法打开编辑表单:当前没有可用的托管 Active 配置;请完成首次设置并激活配置。";
    case "transport_unavailable":
    case "malformed_response":
      return "无法打开编辑表单,未执行任何更改;结果未知且不会自动重试,请刷新当前 Active 状态后再试。";
    default:
      return "无法打开编辑表单,未执行任何更改;请刷新存储清单后重试。";
  }
}

/**
 * The Storage workspace's recovery state when no inventory can be read.
 *
 * Three durable states must stay distinguishable, because repeating setup is
 * the wrong answer for two of them:
 *
 * - first setup is genuinely outstanding — an administrator continues native
 *   V2 Settings, and returns here afterwards;
 * - a managed Active exists but is temporarily unavailable — the operator waits
 *   and refreshes; initialization is not the problem;
 * - the Active snapshot is unreadable — recovery is a configuration decision,
 *   not a first run.
 *
 * The router link stays inside the V2 application so the HttpOnly session
 * authority survives the continuation. The only URL state is the fixed return
 * target; nothing here creates a Draft, runs a check, activates configuration
 * or starts media work.
 */
function StorageSetupHandoff({
  setup,
  reason,
  canStartSetup,
  isFetching,
  onRefresh,
}: {
  readonly setup: StorageSetupAuthority;
  readonly reason: string | null;
  readonly canStartSetup: boolean;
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
  if (setup.setupRequired) {
    return (
      <StatusBanner variant="warning" title="尚未完成首次设置">
        <p>
          当前还没有已激活的托管配置,因此没有可显示的存储清单。请在现有配置页初始化空配置或导入完整配置,完成后回到本页查看真实清单。
        </p>
        <p>前往设置只会打开配置页面;本页不会自动初始化、运行检查或发布配置。</p>
        {canStartSetup ? (
          <div className="mf-actions">
            <Link
              className="mf-button mf-button-primary"
              to="/configuration"
              search={{ returnTo: "storage" }}
            >
              去完成设置
            </Link>
            {refreshButton}
          </div>
        ) : (
          <>
            <p>当前账号没有管理配置的权限,无法初始化或发布配置。</p>
            <div className="mf-actions">
              <Link
                className="mf-button mf-button-primary"
                to="/configuration"
                search={{ returnTo: "storage" }}
              >
                查看设置页面
              </Link>
              {refreshButton}
            </div>
          </>
        )}
      </StatusBanner>
    );
  }
  if (setup.recoveryRequired) {
    // A managed Active was published before and is not usable right now. The
    // configuration is not missing, so repeating initialization would be wrong.
    return (
      <StatusBanner variant="error" title="已激活配置暂不可用">
        <p>
          系统已存在已激活的托管配置,但当前无法读取该快照,因此不能显示存储清单。这不是首次设置;
          请检查配置状态,恢复后刷新重试。
        </p>
        <div className="mf-actions">
          {refreshButton}
          <Link
            className="mf-button mf-button-secondary"
            to="/configuration"
            search={{ returnTo: "storage" }}
          >
            打开配置页面排查
          </Link>
        </div>
      </StatusBanner>
    );
  }
  return (
    <StatusBanner
      variant="error"
      title={reason === "malformed" ? "配置快照无法解析" : "存储管理暂不可用"}
    >
      <p>
        {reason === "malformed"
          ? "已激活的配置快照无法解析,存储清单不能被信任地呈现。已有配置未被本次读取修改;请在配置页面核实后重试。"
          : "托管 Active 配置快照暂不可用,存储清单无法读取。请稍后刷新重试。"}
      </p>
      <div className="mf-actions">
        {refreshButton}
        <Link
          className="mf-button mf-button-secondary"
          to="/configuration"
          search={{ returnTo: "storage" }}
        >
          打开配置页面排查
        </Link>
      </div>
    </StatusBanner>
  );
}

export function StorageManagementPage() {
  const token = useAuthToken();
  const queryClient = useQueryClient();
  // Explicit continuation through the stable ID cursor the server returns. The
  // Web workspace browses the complete Active object set; there is no provider
  // type filter here, so no stale type/query can ever combine with a page.
  const [afterCursor, setAfterCursor] = useState<string | null>(null);
  const [silentLifecycleRead, setSilentLifecycleRead] = useState<{
    readonly principalId: string | null;
    readonly after: string | null;
  } | null>(null);
  const [detailIntent, setDetailIntent] = useState<StorageViewIntent | null>(
    null,
  );
  const detailIntentIdRef = useRef(0);

  // Add/Edit/Copy card state. The card is an operator-invoked action surface: it
  // stays closed on normal entry, reload and reconnect, and a failed Save
  // keeps the entered values instead of discarding a rejected candidate.
  //
  // `requestId` fences the asynchronous Add authority / Edit projection read:
  // a response for a closed, replaced or different intent is discarded rather
  // than reopening the card or overwriting the current object. `reading` and
  // `readError` render inside the same card, so opening never waits on a
  // side-channel page banner. The exact edit values and their Active fence are
  // always committed together in one state update.
  const [drawer, setDrawer] = useState<{
    readonly open: boolean;
    readonly editing: boolean;
    readonly copying: boolean;
    readonly copySourceName: string | null;
    readonly copySource: StorageFormModel | null;
    readonly storageId: string | null;
    readonly requestId: number;
    readonly reading: boolean;
    readonly readError: string | null;
    readonly content: StorageDrawerContent;
    readonly originalOptions: Readonly<
      Record<string, StorageFieldValue>
    > | null;
    readonly expected: {
      readonly expectedRevisionId: string;
      readonly expectedVersion: number;
      readonly expectedDigest: string;
    } | null;
  }>({
    open: false,
    editing: false,
    copying: false,
    copySourceName: null,
    copySource: null,
    storageId: null,
    requestId: 0,
    reading: false,
    readError: null,
    content: addStorageContent("local"),
    originalOptions: null,
    expected: null,
  });
  const drawerRequestRef = useRef(0);
  const [confirmedSaveExit, setConfirmedSaveExit] = useState(false);
  const lastCandidateRef = useRef<StorageSaveCandidate | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // An outcome the browser cannot confirm (transport/malformed/internal) is a
  // state-verification problem: another submission stays blocked until the
  // operator refreshes the durable Active state.
  const [awaitingVerification, setAwaitingVerification] = useState(false);
  const [verificationKind, setVerificationKind] = useState<
    "unknown" | "copy-stale" | null
  >(null);
  const copyVerificationRef = useRef(0);
  const [copySourceReview, setCopySourceReview] =
    useState<StorageFormModel | null>(null);
  const lastCopySubmissionRef = useRef<{
    readonly principalId: string;
    readonly sourceId: string;
    readonly source: StorageFormModel;
    readonly candidate: StorageSaveCandidate;
    readonly authority: StorageSaveAuthority;
  } | null>(null);
  const copyIntentsRef = useRef<Map<string, PersistedCopyIntent>>(new Map());
  const [copyIntentEntries, setCopyIntentEntries] = useState<
    readonly PersistedCopyIntent[]
  >([]);
  const [lifecycle, setLifecycle] = useState<{
    readonly key: string;
    readonly principalId: string;
    readonly action: StorageLifecycleConfirmationAction;
    readonly target: StorageLifecycleTarget;
    readonly item: StorageRowItem;
    readonly detail: StorageDetailModel | null;
    readonly authority: StorageSaveAuthority | null;
    readonly reading: boolean;
    readonly error: string | null;
    readonly busy: boolean;
    readonly unknown: boolean;
    readonly needsVerify: boolean;
    readonly submittedAuthority: StorageSaveAuthority | null;
  } | null>(null);
  const lifecycleInvokerRef = useRef<HTMLElement | null>(null);
  const lifecycleRequestRef = useRef(0);
  const lifecycleFocusAfterCloseRef = useRef<(() => void) | null>(null);
  const [lifecyclePresentation, setLifecyclePresentation] = useState<{
    readonly complete: (() => void) | null;
    readonly retainedPage: {
      readonly principalId: string;
      readonly after: string | null;
      readonly inventory: StorageInventoryModel;
      readonly pendingIntents: readonly PersistedLifecycleIntent[];
    } | null;
  } | null>(null);
  const removalMotionRef = useRef<{
    readonly principalId: string;
    readonly after: string | null;
    readonly apply: () => boolean;
  } | null>(null);
  const lifecycleIntentsRef = useRef<Map<string, PersistedLifecycleIntent>>(
    new Map(),
  );
  const [lifecycleIntentEntries, setLifecycleIntentEntries] = useState<
    readonly PersistedLifecycleIntent[]
  >([]);
  const [storageToast, setStorageToast] = useState<{
    readonly sequence: number;
    readonly message: string;
  } | null>(null);
  const storageToastSequenceRef = useRef(0);
  // The one row this page published, bound to the exact successor Active.
  // It is never inserted optimistically: the mark is consumed once only when
  // the exact page and account have read that successor back and the row is in
  // the table, so a slow reread still highlights it after the short success
  // message has already gone.
  const [updatedRow, setUpdatedRow] = useState<{
    readonly storageId: string;
    readonly revisionId: string;
    readonly after: string | null;
    readonly principalId: string | null;
  } | null>(null);
  // A confirmed write is remembered until the reread of that exact successor
  // lands. The mark and the "updating" line therefore describe real state, not
  // an optimistic row. Both belong to the bounded page they were made from, so
  // paging away never inherits them.
  const [savedRowRevision, setSavedRowRevision] = useState<{
    readonly storageId: string;
    readonly revisionId: string;
    readonly after: string | null;
    readonly principalId: string | null;
  } | null>(null);
  // The exact confirmed successor whose mark has already been spent, so one
  // published write produces one bounded beat and a later refetch of the same
  // page never replays it.
  const [spentRowMark, setSpentRowMark] = useState<string | null>(null);

  const markUpdatedRow = useCallback(
    (storageId: string, revisionId: string) => {
      setSavedRowRevision({
        storageId,
        revisionId,
        after: afterCursor,
        principalId: token,
      });
    },
    [afterCursor, token],
  );

  const showStorageToast = useCallback((message: string) => {
    storageToastSequenceRef.current += 1;
    setStorageToast({
      sequence: storageToastSequenceRef.current,
      message,
    });
  }, []);

  const rememberCopyIntent = useCallback((intent: PersistedCopyIntent) => {
    copyIntentsRef.current.set(intent.key, intent);
    setCopyIntentEntries([...copyIntentsRef.current.values()]);
  }, []);

  const forgetCopyIntent = useCallback((key: string) => {
    copyIntentsRef.current.delete(key);
    setCopyIntentEntries([...copyIntentsRef.current.values()]);
  }, []);

  const rememberLifecycleIntent = useCallback(
    (intent: PersistedLifecycleIntent) => {
      lifecycleIntentsRef.current.set(intent.key, intent);
      setLifecycleIntentEntries([...lifecycleIntentsRef.current.values()]);
    },
    [],
  );

  const forgetLifecycleIntent = useCallback((key: string) => {
    lifecycleIntentsRef.current.delete(key);
    setLifecycleIntentEntries([...lifecycleIntentsRef.current.values()]);
  }, []);

  useEffect(() => {
    if (storageToast === null) return undefined;
    const timer = window.setTimeout(() => {
      setStorageToast((current) =>
        current?.sequence === storageToast.sequence ? null : current,
      );
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [storageToast]);

  // The Web workspace reads the complete Active object set one bounded page at
  // a time; the only selection state is the stable continuation cursor.
  const selection = useMemo<InventorySelection>(
    () => ({
      after: afterCursor,
    }),
    [afterCursor],
  );
  const inventoryQuery = useQuery(
    storageInventoryQueryOptions(token, selection),
  );
  // Slice52 RO-3: the content-shaped panel is mounted only when the inventory
  // read is genuinely slow; a fast or cached return presents the workspace
  // directly without the panel flashing in and out.
  const showInventoryWait = useReadReveal(
    inventoryQuery.data === undefined && !inventoryQuery.isError,
  );

  const inventory = inventoryQuery.data ?? null;
  const retainedLifecyclePage = lifecyclePresentation?.retainedPage;
  const heldLifecyclePage =
    retainedLifecyclePage?.principalId === token &&
    retainedLifecyclePage.after === afterCursor
      ? retainedLifecyclePage
      : null;
  const heldInventory = heldLifecyclePage?.inventory ?? null;
  const shownInventory = heldInventory ?? inventory;
  const rows = useMemo(
    () => (shownInventory === null ? [] : toRowItem(shownInventory)),
    [shownInventory],
  );
  useLayoutEffect(() => {
    const motion = removalMotionRef.current;
    if (
      motion !== null &&
      (motion.principalId !== token ||
        motion.after !== afterCursor ||
        motion.apply())
    ) {
      removalMotionRef.current = null;
    }
  }, [rows, afterCursor, token]);
  const pendingLifecycleIntents = useMemo(
    () =>
      lifecycleIntentEntries
        .filter((intent) => intent.principalId === token)
        .sort((left, right) => left.key.localeCompare(right.key)),
    [lifecycleIntentEntries, token],
  );
  const shownLifecycleIntents =
    heldLifecyclePage?.pendingIntents ?? pendingLifecycleIntents;
  const captureLifecyclePage = useCallback(
    (principalId: string) =>
      inventory === null
        ? null
        : {
            principalId,
            after: afterCursor,
            inventory,
            pendingIntents: pendingLifecycleIntents,
          },
    [inventory, afterCursor, pendingLifecycleIntents],
  );
  // The table keeps the previous bounded page visible while a continuation
  // read is in flight. `isPlaceholderData` is the only truthful signal that
  // those rows belong to the previous read, so continuation and empty-state
  // claims wait for the current selection's own result.
  const awaitingInventory = inventoryQuery.isPlaceholderData;
  // A temporary reread failure keeps the same page visible but labelled as not
  // current, and rereads only that page. Authentication, permission, a genuine
  // empty Active and an unusable Active snapshot keep their own authoritative
  // states instead of being masked by the retained page.
  const retainedPageFailure =
    inventory !== null &&
    inventoryQuery.isError &&
    inventoryQuery.error instanceof StorageManagementApiError &&
    (inventoryQuery.error.category === "unavailable" ||
      inventoryQuery.error.category === "malformed");
  const shownPageFailure = retainedPageFailure && heldInventory === null;
  // A mark is bound to the exact successor Active, so it never carries onto a
  // later page or a different snapshot. It is spent on the reread result that
  // actually contains the confirmed successor, never on the write receipt: a
  // reread landing after the short success message still highlights that row
  // once, and a readback without the row is never marked.
  const readBackSuccessor =
    !confirmedSaveExit &&
    !awaitingInventory &&
    savedRowRevision !== null &&
    inventory !== null &&
    savedRowRevision.principalId === token &&
    savedRowRevision.after === afterCursor &&
    inventory.active?.revisionId === savedRowRevision.revisionId &&
    inventory.items.some((item) => item.id === savedRowRevision.storageId);
  if (
    readBackSuccessor &&
    savedRowRevision !== null &&
    spentRowMark !== savedRowRevision.revisionId
  ) {
    // Start the beat on the settled read, after any confirmed Edit/Copy exit.
    setSpentRowMark(savedRowRevision.revisionId);
    setUpdatedRow({ ...savedRowRevision });
  }
  const revealedRowId =
    updatedRow !== null &&
    updatedRow.principalId === token &&
    updatedRow.after === afterCursor &&
    updatedRow.revisionId === inventory?.active?.revisionId
      ? updatedRow.storageId
      : null;
  // A pending update is only named once the read has genuinely stayed pending:
  // a fast or cached reread finishes inside the shared reveal window, so no
  // waiting line flashes in and out.
  const pendingUpdate =
    awaitingInventory || (inventoryQuery.isFetching && inventory !== null);
  const silentUpdate =
    silentLifecycleRead?.principalId === token &&
    silentLifecycleRead.after === afterCursor;
  const showUpdateWait = useReadReveal(pendingUpdate && !silentUpdate);
  const pendingUpdateNamesWrite =
    savedRowRevision !== null &&
    savedRowRevision.principalId === token &&
    savedRowRevision.after === afterCursor &&
    inventory?.active?.revisionId !== savedRowRevision.revisionId;

  // The highlight is one bounded beat; the timer is an external subscription,
  // so a later render never replays it.
  useEffect(() => {
    if (updatedRow === null) return undefined;
    const timer = window.setTimeout(() => setUpdatedRow(null), 2400);
    return () => window.clearTimeout(timer);
  }, [updatedRow]);
  const refreshInventoryAuthority = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: [STORAGE_INVENTORY_QUERY_KEY],
    });
  }, [queryClient]);
  const refreshLifecycleInventory = useCallback(() => {
    const read = { principalId: token, after: afterCursor };
    setSilentLifecycleRead(read);
    return queryClient
      .invalidateQueries({ queryKey: [STORAGE_INVENTORY_QUERY_KEY] })
      .finally(() => {
        setSilentLifecycleRead((current) =>
          current === read ? null : current,
        );
      });
  }, [queryClient, token, afterCursor]);
  const showVerifiedRemoval = useCallback(
    (name: string) => showStorageToast(removalVerifiedMessage(name)),
    [showStorageToast],
  );
  const {
    entries: removalEntries,
    startRemovalCheck,
    hasPendingRemoval,
  } = useStorageRemovalCheck(
    token,
    refreshLifecycleInventory,
    showVerifiedRemoval,
  );
  const pendingRemovals = useMemo(
    () =>
      new Map(
        removalEntries
          .filter(
            ({ intent }) =>
              intent.principalId === token &&
              !(
                lifecycle?.action === "remove" &&
                lifecycle.item.id === intent.storageId
              ),
          )
          .map(
            ({ intent, unresolved }) => [intent.storageId, unresolved] as const,
          ),
      ),
    [removalEntries, token, lifecycle],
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
  const detailShowing =
    activeDetailIntent !== null &&
    (detailRead.detail !== null || detailRead.failed);
  const detailOpening = activeDetailIntent !== null && !detailShowing;
  useEffect(() => {
    if (!detailOpening) return;
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") discardDetailIntent();
    };
    document.addEventListener("keydown", cancelOnEscape);
    return () => document.removeEventListener("keydown", cancelOnEscape);
  }, [detailOpening, discardDetailIntent]);
  const detailExit = useModalCardExit();
  const editExit = useModalCardExit();
  const lifecycleExit = useModalCardExit();
  const lifecycleShowing =
    lifecycle !== null &&
    (lifecycle.detail !== null || lifecycle.error !== null);
  useEffect(() => {
    if (lifecycleShowing) return;
    // The confirmation's unmount releases the inert list before it can take focus.
    lifecycleFocusAfterCloseRef.current?.();
    lifecycleFocusAfterCloseRef.current = null;
  }, [lifecycleShowing]);
  const abandonLifecyclePreflight = () => {
    if (lifecycle === null || lifecycleShowing) return;
    lifecycleRequestRef.current += 1;
    lifecycleInvokerRef.current = null;
    setLifecycle(null);
  };

  const loadLifecycleConfirmation = useCallback(
    async (item: StorageRowItem, requestId: number, key: string) => {
      const [authority, projection] = await Promise.all([
        fetchStorageAuthority(token),
        fetchStorageEdit(token, item.id),
      ]);
      if (lifecycleRequestRef.current !== requestId) return;
      if (!authority.ok || !projection.ok) {
        setLifecycle((current) =>
          current === null || current.key !== key
            ? current
            : {
                ...current,
                reading: false,
                error:
                  "无法读取该存储、引用或当前 Active，没有提交任何更改；请确认 API 可用后重新读取。",
              },
        );
        return;
      }
      const projectionAuthority = {
        expectedRevisionId: projection.model.activeRevisionId,
        expectedVersion: projection.model.activeRevisionSequence,
        expectedDigest: projection.model.activeDigest,
      };
      if (
        projectionAuthority.expectedRevisionId !==
          authority.model.expectedRevisionId ||
        projectionAuthority.expectedVersion !==
          authority.model.expectedVersion ||
        projectionAuthority.expectedDigest !== authority.model.expectedDigest ||
        // A retained earlier page is not current state, so it cannot fence a
        // new decision; that path re-reads the authority itself below.
        (inventory !== null &&
          !retainedPageFailure &&
          inventory.active !== null &&
          !activeMatchesAuthority(inventory.active, authority.model))
      ) {
        setLifecycle((current) =>
          current === null || current.key !== key
            ? current
            : {
                ...current,
                reading: false,
                error:
                  "当前 Active 已在清单显示后发生变化，本次没有提交。请关闭并从当前清单重新发起。",
                needsVerify: true,
              },
        );
        refreshLifecycleInventory();
        return;
      }
      try {
        const detail = await fetchStorageDetail(token, item.id);
        if (lifecycleRequestRef.current !== requestId) return;
        const matchesAuthority =
          detail.activeConfiguration?.revisionId ===
            authority.model.expectedRevisionId &&
          (detail.activeConfiguration.revisionSequence ??
            detail.activeConfiguration.version) ===
            authority.model.expectedVersion;
        setLifecycle((current) =>
          current === null || current.key !== key
            ? current
            : {
                ...current,
                reading: false,
                error: matchesAuthority
                  ? null
                  : "读取时当前配置已变化，本次没有提交。请核实当前状态后再决定。",
                detail: matchesAuthority ? detail : current.detail,
                authority: matchesAuthority
                  ? authority.model
                  : current.authority,
                needsVerify: !matchesAuthority,
              },
        );
        if (!matchesAuthority) refreshLifecycleInventory();
      } catch (error) {
        if (lifecycleRequestRef.current !== requestId) return;
        const category =
          error instanceof StorageManagementApiError ? error.category : null;
        setLifecycle((current) =>
          current === null || current.key !== key
            ? current
            : {
                ...current,
                reading: false,
                error:
                  category === "rejected"
                    ? "该存储已不在当前 Active 中，本次没有提交。请关闭并刷新存储清单。"
                    : "无法读取该存储的当前引用，本次没有提交；请重新读取后再确认。",
                needsVerify: category !== "rejected",
              },
        );
      }
    },
    [inventory, retainedPageFailure, token, refreshLifecycleInventory],
  );

  const openPersistedCopyIntent = useCallback(
    (intent: PersistedCopyIntent, invoker: HTMLElement) => {
      const requestId = ++drawerRequestRef.current;
      lifecycleInvokerRef.current = invoker;
      discardDetailIntent();
      lastCandidateRef.current = intent.candidate;
      lastCopySubmissionRef.current = {
        principalId: intent.principalId,
        sourceId: intent.sourceId,
        source: intent.source,
        candidate: intent.candidate,
        authority: intent.authority,
      };
      setDrawer({
        open: true,
        editing: false,
        copying: true,
        copySourceName: intent.sourceName,
        copySource: intent.source,
        storageId: intent.sourceId,
        requestId,
        reading: false,
        readError: null,
        content: intent.content,
        originalOptions: intent.originalOptions,
        expected: intent.authority,
      });
      setSaveError(
        "本次复制结果尚未确认。已恢复原目标 ID 与候选；请先按当前 Active 核对，不能重新提交。",
      );
      setAwaitingVerification(true);
      setVerificationKind("unknown");
      setCopySourceReview(null);
    },
    [discardDetailIntent],
  );

  const openCopyDrawer = useCallback(
    (item: StorageRowItem, invoker: HTMLElement) => {
      const requestId = ++drawerRequestRef.current;
      lifecycleInvokerRef.current = invoker;
      discardDetailIntent();
      const accountKey = token === null ? null : copyIntentKey(token, item.id);
      const pendingIntent =
        accountKey === null
          ? undefined
          : copyIntentsRef.current.get(accountKey);
      if (pendingIntent !== undefined) {
        openPersistedCopyIntent(pendingIntent, invoker);
        return;
      }
      setSaveError(null);
      setAwaitingVerification(false);
      setVerificationKind(null);
      setCopySourceReview(null);
      const placeholder = addStorageContent("local");
      setDrawer({
        open: true,
        editing: false,
        copying: true,
        copySourceName: item.name,
        copySource: null,
        storageId: item.id,
        requestId,
        reading: true,
        readError: null,
        content: {
          ...placeholder,
          values: { ...placeholder.values, id: item.id, name: item.name },
        },
        originalOptions: null,
        expected: null,
      });
      void (async () => {
        const projection = await fetchStorageEdit(token, item.id);
        if (drawerRequestRef.current !== requestId) return;
        if (!projection.ok) {
          setDrawer((current) =>
            current.open && current.requestId === requestId
              ? {
                  ...current,
                  reading: false,
                  readError:
                    projection.code === "storage_not_found" ||
                    projection.code === "not_found"
                      ? "复制源已不在当前 Active 中，没有创建副本；请关闭并刷新存储清单。"
                      : "无法读取当前复制源，没有创建副本；请确认 API 可用后重新读取。",
                }
              : current,
          );
          return;
        }
        if (
          inventory?.active !== null &&
          inventory?.active !== undefined &&
          (projection.model.activeRevisionId !== inventory.active.revisionId ||
            projection.model.activeRevisionSequence !==
              (inventory.active.revisionSequence ?? inventory.active.version))
        ) {
          setDrawer((current) =>
            current.open && current.requestId === requestId
              ? {
                  ...current,
                  reading: false,
                  readError:
                    "当前 Active 已在清单显示后发生变化，没有创建副本；请关闭并刷新当前清单后重新发起复制。",
                }
              : current,
          );
          refreshInventoryAuthority();
          return;
        }
        const available = await availableCopyIdentity(token, projection.model);
        if (drawerRequestRef.current !== requestId) return;
        if ("error" in available) {
          setDrawer((current) =>
            current.open && current.requestId === requestId
              ? {
                  ...current,
                  reading: false,
                  readError: available.error,
                }
              : current,
          );
          return;
        }
        const initialContent = copyStorageContent(projection.model);
        const content: StorageDrawerContent = {
          ...initialContent,
          values: { ...initialContent.values, id: available.id },
        };
        setDrawer((current) =>
          current.open && current.requestId === requestId
            ? {
                ...current,
                reading: false,
                readError: null,
                content,
                copySource: projection.model,
                originalOptions: projection.model.values.options,
                expected: {
                  expectedRevisionId: projection.model.activeRevisionId,
                  expectedVersion: projection.model.activeRevisionSequence,
                  expectedDigest: projection.model.activeDigest,
                },
              }
            : current,
        );
      })();
    },
    [
      inventory,
      token,
      refreshInventoryAuthority,
      openPersistedCopyIntent,
      discardDetailIntent,
    ],
  );

  const openPersistedLifecycleIntent = useCallback(
    (intent: PersistedLifecycleIntent, invoker: HTMLElement) => {
      discardDetailIntent();
      lifecycleRequestRef.current += 1;
      lifecycleInvokerRef.current = invoker;
      setLifecycle({
        key: intent.key,
        principalId: intent.principalId,
        action: intent.action,
        target: intent.target,
        item: intent.item,
        detail: intent.detail,
        authority: intent.authority,
        reading: false,
        error: intent.error,
        busy: false,
        unknown: true,
        needsVerify: true,
        submittedAuthority: intent.submittedAuthority,
      });
    },
    [discardDetailIntent],
  );

  const openLifecycleConfirmation = useCallback(
    (
      action: StorageLifecycleConfirmationAction,
      item: StorageRowItem,
      invoker: HTMLElement,
    ) => {
      if (token === null) return;
      if (action === "remove" && hasPendingRemoval(token, item.id)) return;
      const requestId = ++lifecycleRequestRef.current;
      lifecycleInvokerRef.current = invoker;
      const key = lifecycleIntentKey(token, action, item);
      const target = lifecycleTarget(action, item);
      const pendingIntent = lifecycleIntentsRef.current.get(key);
      if (pendingIntent !== undefined) {
        openPersistedLifecycleIntent(pendingIntent, invoker);
        return;
      }
      discardDetailIntent();
      setLifecycle({
        key,
        principalId: token,
        action,
        target,
        item,
        detail: null,
        authority: null,
        reading: true,
        error: null,
        busy: false,
        unknown: false,
        needsVerify: false,
        submittedAuthority: null,
      });
      void loadLifecycleConfirmation(item, requestId, key);
    },
    [
      loadLifecycleConfirmation,
      openPersistedLifecycleIntent,
      discardDetailIntent,
      hasPendingRemoval,
      token,
    ],
  );

  const lifecycleReturnFocus = useCallback(
    (action: StorageLifecycleConfirmationAction, item: StorageRowItem) => {
      const row = document
        .getElementById(`mf-view-storage-${item.id}`)
        ?.closest("tr");
      const entries =
        action === "toggle"
          ? [`mf-more-storage-${item.id}`]
          : [row?.nextElementSibling, row?.previousElementSibling].flatMap(
              (neighbor) => {
                const view = neighbor?.querySelector<HTMLElement>(
                  "[id^='mf-view-storage-']",
                );
                return view === null || view === undefined ? [] : [view.id];
              },
            );
      return () => {
        const entry = entries
          .map((id) => document.getElementById(id))
          .find(
            (element) =>
              element !== null &&
              !element.matches(":disabled, [aria-disabled='true']"),
          );
        (entry ?? document.getElementById("mf-add-storage-button"))?.focus({
          preventScroll: true,
        });
      };
    },
    [],
  );

  const completeLifecycleExit = useCallback((returnFocus: () => void) => {
    lifecycleFocusAfterCloseRef.current = returnFocus;
    setLifecycle(null);
    setLifecyclePresentation(null);
    lifecycleInvokerRef.current = null;
  }, []);

  const finishLifecycle = useCallback(
    async (message: string | null) => {
      const current = lifecycle;
      if (current === null) return;
      const returnFocus = lifecycleReturnFocus(current.action, current.item);
      if (message !== null) showStorageToast(message);
      const removing = current.action === "remove" && message !== null;
      const motion = removing ? captureRemovalMotion(current.item.id) : null;
      if (motion !== null) {
        removalMotionRef.current = {
          principalId: current.principalId,
          after: afterCursor,
          apply: motion,
        };
      }
      setLifecyclePresentation((presentation) => ({
        // Read back in parallel, but keep the old list visible through the
        // disable or removal fade. Reveal the actual result after it closes.
        retainedPage:
          presentation?.retainedPage ??
          (current.target !== "enable"
            ? captureLifecyclePage(current.principalId)
            : null),
        complete: () => completeLifecycleExit(returnFocus),
      }));
      await refreshLifecycleInventory();
    },
    [
      lifecycle,
      afterCursor,
      captureLifecyclePage,
      completeLifecycleExit,
      refreshLifecycleInventory,
      showStorageToast,
      lifecycleReturnFocus,
    ],
  );

  const closeLifecycle = useCallback(() => {
    if (lifecycle?.busy) return;
    const invoker = lifecycleInvokerRef.current;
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

  const confirmLifecycle = useCallback(async () => {
    if (
      lifecycle === null ||
      lifecycle.authority === null ||
      lifecycle.detail === null ||
      lifecycle.busy
    ) {
      return;
    }
    const submittedIntent = lifecycle;
    const submittedAuthority = lifecycle.authority;
    const requestId = lifecycleRequestRef.current;
    const generation = authStore.getGeneration();
    setLifecycle((current) =>
      current === null
        ? null
        : {
            ...current,
            busy: true,
            submittedAuthority,
            error: null,
            unknown: false,
            needsVerify: false,
          },
    );
    const result =
      lifecycle.action === "toggle"
        ? await setStorageEnabled(token, {
            storageId: lifecycle.item.id,
            enabled: !lifecycle.item.enabled,
            authority: submittedAuthority,
          })
        : await removeStorage(token, {
            storageId: lifecycle.item.id,
            authority: submittedAuthority,
          });
    if (!result.ok) {
      const unknown = [
        "transport_unavailable",
        "malformed_response",
        "internal_error",
        "service_unavailable",
      ].includes(result.code);
      if (unknown && submittedIntent.action === "remove") {
        if (generation !== authStore.getGeneration()) return;
        setLifecyclePresentation({
          retainedPage: captureLifecyclePage(submittedIntent.principalId),
          complete: null,
        });
        // Leave the original confirmation intact and allow dismissal while the
        // system reads. Dismissal only ends this card, not the verification.
        setLifecycle({
          ...submittedIntent,
          busy: false,
          submittedAuthority,
          needsVerify: true,
        });
        startRemovalCheck(
          {
            principalId: submittedIntent.principalId,
            storageId: submittedIntent.item.id,
            name: submittedIntent.item.name,
            submittedAuthority,
          },
          async (confirmed) => {
            if (lifecycleRequestRef.current === requestId) {
              await finishLifecycle(
                confirmed
                  ? removalVerifiedMessage(submittedIntent.item.name)
                  : null,
              );
            } else {
              if (confirmed) showVerifiedRemoval(submittedIntent.item.name);
              await refreshLifecycleInventory();
            }
          },
        );
        return;
      }
      const message = lifecycleFailureMessage(
        lifecycle.action,
        result.code,
        result.details,
      );
      if (unknown) {
        // Keep the visible list and its recovery entries unchanged while the
        // new issue is shown in the card. The readback still starts below.
        setLifecyclePresentation({
          retainedPage: captureLifecyclePage(submittedIntent.principalId),
          complete: null,
        });
        rememberLifecycleIntent({
          key: submittedIntent.key,
          principalId: submittedIntent.principalId,
          action: submittedIntent.action,
          target: submittedIntent.target,
          item: submittedIntent.item,
          detail: submittedIntent.detail!,
          authority: submittedAuthority,
          submittedAuthority,
          error: message,
        });
      }
      setLifecycle((current) =>
        current === null || current.key !== submittedIntent.key
          ? null
          : {
              ...current,
              busy: false,
              error: message,
              unknown,
              needsVerify: unknown || result.code.includes("stale"),
            },
      );
      // Reread the same page either way: it is a read-only query, never a
      // resend, and an unconfirmed receipt keeps its own verification entry.
      void refreshLifecycleInventory();
      return;
    }
    forgetLifecycleIntent(submittedIntent.key);
    await finishLifecycle(
      lifecycle.action === "remove"
        ? `已移除「${lifecycle.item.name}」的配置。`
        : `已${lifecycle.item.enabled ? "停用" : "启用"}「${lifecycle.item.name}」。`,
    );
  }, [
    lifecycle,
    token,
    captureLifecyclePage,
    startRemovalCheck,
    showVerifiedRemoval,
    refreshLifecycleInventory,
    finishLifecycle,
    rememberLifecycleIntent,
    forgetLifecycleIntent,
  ]);

  const verifyLifecycle = useCallback(async () => {
    if (lifecycle === null || lifecycle.reading) return;
    const currentState = lifecycle;
    const verificationId = ++lifecycleRequestRef.current;
    const stillCurrent = () => lifecycleRequestRef.current === verificationId;
    setLifecycle((current) =>
      current === null ? null : { ...current, reading: true },
    );
    if (currentState.unknown) {
      const before = await fetchStorageAuthority(token);
      if (!stillCurrent()) return;
      if (!before.ok) {
        setLifecycle((current) =>
          current === null || current.key !== currentState.key
            ? null
            : {
                ...current,
                reading: false,
                error:
                  "无法读取当前 Active，原操作结果仍未确认；本卡会保留，不会自动重发。",
                needsVerify: true,
              },
        );
        return;
      }
      const projection = await fetchStorageEdit(token, currentState.item.id);
      if (!stillCurrent()) return;
      const after = await fetchStorageAuthority(token);
      if (!stillCurrent()) return;
      const stableActive =
        after.ok && sameSaveAuthority(before.model, after.model);
      const projectionMatchesActive =
        projection.ok &&
        projection.model.activeRevisionId === before.model.expectedRevisionId &&
        projection.model.activeRevisionSequence ===
          before.model.expectedVersion &&
        projection.model.activeDigest === before.model.expectedDigest;
      const changed =
        currentState.submittedAuthority !== null &&
        !sameSaveAuthority(currentState.submittedAuthority, before.model);
      if (!after.ok) {
        const message =
          "无法再次读取同一当前 Active，原操作结果仍未确认；本操作保持核对状态，不会自动重发。";
        setLifecycle((current) =>
          current === null || current.key !== currentState.key
            ? null
            : {
                ...current,
                reading: false,
                error: message,
                needsVerify: true,
              },
        );
        return;
      }
      if (!stableActive) {
        const message =
          "两次读取得到的当前 Active 不一致，原操作结果仍未确认；核对入口保留，不会自动重发。";
        const persisted: PersistedLifecycleIntent = {
          key: currentState.key,
          principalId: currentState.principalId,
          action: currentState.action,
          target: currentState.target,
          item: currentState.item,
          detail: currentState.detail!,
          authority: after.model,
          submittedAuthority:
            currentState.submittedAuthority ?? currentState.authority!,
          error: message,
        };
        rememberLifecycleIntent(persisted);
        setLifecycle((current) =>
          current === null || current.key !== currentState.key
            ? null
            : {
                ...current,
                reading: false,
                detail: persisted.detail,
                authority: persisted.authority,
                error: message,
                needsVerify: true,
              },
        );
        return;
      }
      if (!changed) {
        const message =
          "当前 Active 与提交前一致，当前目标状态尚未达到本次意图；不能据此确认原操作结果，核对入口保留，不会自动重发。";
        const persisted: PersistedLifecycleIntent = {
          key: currentState.key,
          principalId: currentState.principalId,
          action: currentState.action,
          target: currentState.target,
          item: currentState.item,
          detail: currentState.detail!,
          authority: after.model,
          submittedAuthority:
            currentState.submittedAuthority ?? currentState.authority!,
          error: message,
        };
        rememberLifecycleIntent(persisted);
        setLifecycle((current) =>
          current === null || current.key !== currentState.key
            ? null
            : {
                ...current,
                reading: false,
                detail: persisted.detail,
                authority: persisted.authority,
                error: message,
                needsVerify: true,
              },
        );
        return;
      }
      if (
        projection.ok &&
        projectionMatchesActive &&
        projection.model.values.enabled === (currentState.target === "enable")
      ) {
        forgetLifecycleIntent(currentState.key);
        await finishLifecycle(
          `已核对：「${currentState.item.name}」当前为${projection.model.values.enabled ? "已启用" : "已停用"}。`,
        );
        return;
      }
      const message =
        "当前目标状态尚未达到本次意图。无关换版或较早的状态不能证明原请求完成；核对入口保留，不会自动重发。";
      const persisted: PersistedLifecycleIntent = {
        key: currentState.key,
        principalId: currentState.principalId,
        action: currentState.action,
        target: currentState.target,
        item: currentState.item,
        detail: currentState.detail!,
        authority: after.model,
        submittedAuthority:
          currentState.submittedAuthority ?? currentState.authority!,
        error: message,
      };
      rememberLifecycleIntent(persisted);
      setLifecycle((current) =>
        current === null || current.key !== currentState.key
          ? null
          : {
              ...current,
              reading: false,
              detail: persisted.detail,
              authority: persisted.authority,
              error: message,
              needsVerify: true,
            },
      );
      return;
    }
    if (!currentState.authority || !currentState.detail) {
      await loadLifecycleConfirmation(
        currentState.item,
        verificationId,
        currentState.key,
      );
      return;
    }
    await loadLifecycleConfirmation(
      currentState.item,
      verificationId,
      currentState.key,
    );
  }, [
    lifecycle,
    token,
    finishLifecycle,
    loadLifecycleConfirmation,
    rememberLifecycleIntent,
    forgetLifecycleIntent,
  ]);

  // The cards play the shared modal exit before their owner state unmounts
  // them: the close button, cancel, backdrop, layer edge, Escape and the
  // read-failure return all route through the same exit, while the in-flight
  // save keeps its existing exit refusal (closeDisabled).
  const closeDetailCard = useCallback(() => {
    // The close gesture immediately withdraws this View's admission for a new
    // check: a detail that arrives while the exit animation still plays can
    // no longer POST. An already submitted check keeps its own lifecycle.
    withdrawDetail();
    detailExit.beginClose(discardDetailIntent);
  }, [withdrawDetail, detailExit, discardDetailIntent]);

  const closeDrawer = useCallback(() => {
    // Invalidate any in-flight Add authority / Edit projection read so a late
    // response can never reopen the card or overwrite a newer intent. Focus
    // return is owned by the card's unmount (preventScroll).
    drawerRequestRef.current += 1;
    setConfirmedSaveExit(false);
    setDrawer((current) => ({
      ...current,
      open: false,
      reading: false,
      readError: null,
    }));
    setSaveError(null);
    setAwaitingVerification(false);
    setVerificationKind(null);
    setCopySourceReview(null);
  }, []);

  // Ordinary closes and successful Add use the shared exit. Successful Edit
  // and Copy let the card finish its rendered exit before releasing the list.
  const beginDrawerExit = useCallback(() => {
    editExit.beginClose(closeDrawer);
  }, [editExit, closeDrawer]);

  const loadAddAuthority = useCallback(
    async (requestId: number) => {
      const authority = await fetchStorageAuthority(token);
      if (drawerRequestRef.current !== requestId) return;
      setDrawer((current) => {
        if (!current.open || current.requestId !== requestId) return current;
        if (!authority.ok) {
          return {
            ...current,
            reading: false,
            expected: null,
            readError:
              "无法读取当前 Active 保存授权；没有提交任何更改，已填写的输入会保留。请确认托管配置可用后重试。",
          };
        }
        return {
          ...current,
          reading: false,
          readError: null,
          expected: authority.model,
        };
      });
    },
    [token],
  );

  const openAddDrawer = useCallback(() => {
    const requestId = ++drawerRequestRef.current;
    lifecycleInvokerRef.current = null;
    discardDetailIntent();
    setSaveError(null);
    setAwaitingVerification(false);
    setVerificationKind(null);
    setCopySourceReview(null);
    setDrawer({
      open: true,
      editing: false,
      copying: false,
      copySourceName: null,
      copySource: null,
      storageId: null,
      requestId,
      reading: true,
      readError: null,
      content: addStorageContent("local"),
      originalOptions: null,
      expected: null,
    });
    void loadAddAuthority(requestId);
  }, [loadAddAuthority, discardDetailIntent]);

  const openEditDrawer = useCallback(
    (storageId: string) => {
      const requestId = ++drawerRequestRef.current;
      lifecycleInvokerRef.current = null;
      discardDetailIntent();
      setSaveError(null);
      setAwaitingVerification(false);
      setVerificationKind(null);
      setCopySourceReview(null);
      const placeholder = addStorageContent("local");
      setDrawer({
        open: true,
        editing: true,
        copying: false,
        copySourceName: null,
        copySource: null,
        storageId,
        requestId,
        reading: true,
        readError: null,
        content: {
          ...placeholder,
          values: { ...placeholder.values, id: storageId },
        },
        originalOptions: null,
        expected: null,
      });
      void (async () => {
        const result = await fetchStorageEdit(token, storageId);
        if (drawerRequestRef.current !== requestId) return;
        if (!result.ok) {
          if (
            result.code === "transport_unavailable" ||
            result.code === "malformed_response"
          ) {
            refreshInventoryAuthority();
          }
          setDrawer((current) =>
            current.open && current.requestId === requestId
              ? {
                  ...current,
                  reading: false,
                  readError: storageEditLoadFailure(result.code),
                }
              : current,
          );
          return;
        }
        const model: StorageFormModel = result.model;
        setDrawer((current) =>
          current.open && current.requestId === requestId
            ? {
                ...current,
                reading: false,
                readError: null,
                content: editStorageContent(model),
                originalOptions: model.values.options,
                expected: {
                  expectedRevisionId: model.activeRevisionId,
                  expectedVersion: model.activeRevisionSequence,
                  expectedDigest: model.activeDigest,
                },
              }
            : current,
        );
      })();
    },
    [token, refreshInventoryAuthority, discardDetailIntent],
  );

  const retryDrawerRead = useCallback(() => {
    if (drawer.copying && drawer.storageId !== null) {
      const row = rows.find((item) => item.id === drawer.storageId);
      const invoker =
        lifecycleInvokerRef.current ??
        document.getElementById(`mf-more-storage-${drawer.storageId}`);
      if (row !== undefined && invoker instanceof HTMLElement) {
        openCopyDrawer(row, invoker);
        return;
      }
      setDrawer((current) => ({
        ...current,
        reading: false,
        readError: "当前清单已不包含复制源，请关闭并刷新后重新选择存储。",
      }));
      return;
    }
    if (drawer.editing && drawer.storageId !== null) {
      openEditDrawer(drawer.storageId);
      return;
    }
    const requestId = ++drawerRequestRef.current;
    setDrawer((current) => ({
      ...current,
      requestId,
      reading: true,
      readError: null,
    }));
    void loadAddAuthority(requestId);
  }, [
    drawer.copying,
    drawer.editing,
    drawer.storageId,
    loadAddAuthority,
    openEditDrawer,
    openCopyDrawer,
    rows,
  ]);

  const saveMutation = useMutation({
    mutationFn: async ({
      candidate,
      editing,
      copying,
      sourceId,
      expected,
    }: {
      readonly candidate: StorageSaveCandidate;
      readonly editing: boolean;
      readonly copying: boolean;
      readonly sourceId: string | null;
      readonly expected: {
        readonly expectedRevisionId: string;
        readonly expectedVersion: number;
        readonly expectedDigest: string;
      } | null;
      readonly drawerRequestId: number;
      readonly principalId: string;
    }) => {
      if (expected === null)
        throw new Error("Storage form authority is missing");
      if (copying) {
        if (sourceId === null)
          throw new Error("Storage copy source identity is missing");
        return copyStorage(token, {
          storageId: sourceId,
          candidate,
          authority: expected,
        });
      }
      return editing
        ? editStorage(token, candidate, expected)
        : saveStorage(token, candidate, expected);
    },
    retry: false,
    onSuccess: (result, variables) => {
      const copyIntent =
        variables.copying && variables.sourceId !== null
          ? copyIntentKey(variables.principalId, variables.sourceId)
          : null;
      const sameDrawer =
        drawerRequestRef.current === variables.drawerRequestId &&
        token === variables.principalId;
      if (!result.ok) {
        const failure = storageSaveFailure(result.code, result.details);
        if (!failure.unknownOutcome && copyIntent !== null) {
          forgetCopyIntent(copyIntent);
        }
        if (sameDrawer) {
          setSaveError(failure.message);
          setAwaitingVerification(
            failure.unknownOutcome || failure.refreshAuthoritativeState,
          );
          setVerificationKind(
            failure.unknownOutcome
              ? "unknown"
              : variables.copying && result.code === "storage_copy_stale"
                ? "copy-stale"
                : null,
          );
        }
        if (failure.refreshAuthoritativeState) refreshInventoryAuthority();
        return;
      }
      if (copyIntent !== null) forgetCopyIntent(copyIntent);
      if (!sameDrawer) {
        refreshInventoryAuthority();
        if (variables.copying && token === variables.principalId) {
          showStorageToast(`已复制存储「${result.model.values.name}」。`);
        }
        return;
      }
      setSaveError(null);
      setAwaitingVerification(false);
      setVerificationKind(null);
      setCopySourceReview(null);
      if (variables.editing || variables.copying) setConfirmedSaveExit(true);
      else beginDrawerExit();
      refreshInventoryAuthority();
      // A copy is published like any other successor: the visible row is
      // highlighted only if this page's reread actually contains it.
      markUpdatedRow(result.model.values.id, result.model.activeRevisionId);
      if (variables.copying) {
        showStorageToast(`已复制存储「${result.model.values.name}」。`);
        return;
      }
      showStorageToast(
        variables.editing
          ? result.model.values.enabled
            ? `已保存存储「${result.model.values.name}」。`
            : `已保存存储「${result.model.values.name}」；当前仍为停用。`
          : result.model.values.enabled
            ? `已添加存储「${result.model.values.name}」。`
            : `已添加存储「${result.model.values.name}」；当前为停用。`,
      );
    },
    onError: (_error, variables) => {
      // A transport-level failure never replays automatically: the operator
      // verifies the current Active state before another explicit submission.
      if (
        drawerRequestRef.current === variables.drawerRequestId &&
        token === variables.principalId
      ) {
        setSaveError(
          "保存结果未知,未自动重试;候选配置未被确认发布。请刷新 Active 状态后再决定是否重试。",
        );
        setAwaitingVerification(true);
        setVerificationKind("unknown");
      }
      refreshInventoryAuthority();
    },
  });

  const pendingCopyIntents = useMemo(
    () =>
      copyIntentEntries
        .filter((intent) => intent.principalId === token)
        // The entry appears only once this exact submission is genuinely
        // awaiting verification. The durable intent is still recorded at
        // submit time, so a lost receipt keeps its readback entry.
        .filter(
          (intent) =>
            !(
              saveMutation.isPending &&
              saveMutation.variables?.copying === true &&
              saveMutation.variables.sourceId === intent.sourceId &&
              saveMutation.variables.principalId === intent.principalId
            ),
        )
        .sort((left, right) => left.key.localeCompare(right.key)),
    [copyIntentEntries, token, saveMutation.isPending, saveMutation.variables],
  );

  // Explicit verification before another submission: re-read the authoritative
  // Active inventory, then release the unknown-outcome gate.
  const verifySaveState = useCallback(async () => {
    const verificationId = ++copyVerificationRef.current;
    const drawerRequestId = drawer.requestId;
    const stillCurrent = () =>
      copyVerificationRef.current === verificationId &&
      drawerRequestRef.current === drawerRequestId;
    if (drawer.copying && drawer.storageId !== null) {
      const submitted = lastCopySubmissionRef.current;
      if (verificationKind === "unknown" && submitted !== null) {
        const before = await fetchStorageAuthority(token);
        if (!stillCurrent()) return;
        if (!before.ok) {
          setSaveError(
            "无法读取当前 Active；原保存结果仍未确认，不会自动重发。",
          );
          return;
        }
        const target = await fetchStorageEdit(
          token,
          submitted.candidate.storageId,
        );
        if (!stillCurrent()) return;
        const after = await fetchStorageAuthority(token);
        if (!stillCurrent()) return;
        const targetMatchesCurrent =
          target.ok &&
          after.ok &&
          sameSaveAuthority(before.model, after.model) &&
          target.model.activeRevisionId === before.model.expectedRevisionId &&
          target.model.activeRevisionSequence ===
            before.model.expectedVersion &&
          target.model.activeDigest === before.model.expectedDigest;
        const activeChanged = !sameSaveAuthority(
          submitted.authority,
          before.model,
        );
        if (targetMatchesCurrent && activeChanged) {
          if (
            storageCopyCandidateMatchesProjection(
              submitted.candidate,
              submitted.source,
              target.model,
            )
          ) {
            forgetCopyIntent(
              copyIntentKey(submitted.principalId, submitted.sourceId),
            );
            setAwaitingVerification(false);
            setVerificationKind(null);
            setSaveError(null);
            showStorageToast(
              `已核对：当前存储清单包含「${target.model.values.name}」。`,
            );
            setConfirmedSaveExit(true);
            refreshInventoryAuthority();
            return;
          }
          setSaveError(
            "当前 Active 中存在同 ID 的存储，但与本次候选内容不完全一致；不能据此认定本次保存成功，请保留核对入口。",
          );
          return;
        }
        setSaveError(
          !target.ok
            ? "按精确目标 ID 的读取未返回可绑定到同一当前 Active 的对象，不能证明本次复制已完成或未完成；核对入口保留，不会自动重发。"
            : !activeChanged
              ? "当前 Active 未变化，目标对象不能证明由本次请求创建；核对入口保留，不会自动重发。"
              : "当前同一 Active 的目标对象与本次候选不完全一致，尚不能确认原请求结果；核对入口保留，不会自动重发。",
        );
        return;
      }

      const [sourceResult, authorityResult] = await Promise.all([
        fetchStorageEdit(token, drawer.storageId),
        fetchStorageAuthority(token),
      ]);
      if (!stillCurrent()) return;
      const currentAuthority: StorageSaveAuthority | null = sourceResult.ok
        ? {
            expectedRevisionId: sourceResult.model.activeRevisionId,
            expectedVersion: sourceResult.model.activeRevisionSequence,
            expectedDigest: sourceResult.model.activeDigest,
          }
        : authorityResult.ok
          ? authorityResult.model
          : null;
      if (currentAuthority === null) {
        setSaveError(
          "无法读取当前 Active 或复制源；原结果仍未确认，请稍后再次核实。",
        );
        return;
      }
      if (!sourceResult.ok) {
        setSaveError(
          sourceResult.code === "storage_not_found" ||
            sourceResult.code === "not_found"
            ? "复制源已不在当前 Active 中；已保留本次输入，但没有确认本次副本。请关闭后刷新清单。"
            : "无法读取当前复制源；原结果仍未确认，请稍后再次核实。",
        );
        return;
      }
      const current = sourceResult.model;
      const sourceChanged =
        drawer.copySource === null ||
        !sameFormValue(current.values, drawer.copySource.values) ||
        JSON.stringify(current.secretReadiness) !==
          JSON.stringify(drawer.copySource.secretReadiness);
      setDrawer((previous) => ({
        ...previous,
        expected: currentAuthority,
        copySource: current,
        copySourceName: current.values.name,
      }));
      if (sourceChanged) {
        setCopySourceReview(current);
        setSaveError(
          "复制源配置已更新。请核对最新源设置，然后采用当前源设置或保留本次输入；本次只读取配置，没有提交。",
        );
        return;
      }
      setAwaitingVerification(false);
      setVerificationKind(null);
      setCopySourceReview(null);
      setSaveError(
        "已读取当前 Active；复制源配置未变化。请核对保留的输入后再明确保存。",
      );
      saveMutation.reset();
      return;
    }
    const result = await fetchStorageAuthority(token);
    if (!stillCurrent()) return;
    if (!result.ok) {
      setSaveError("无法核实当前状态;请确认 API 可用后再次核实。");
      return;
    }
    // A failed inventory read must not unlock Save. React Query's default
    // refetch resolves even on error, so explicitly request error propagation.
    try {
      const current = await inventoryQuery.refetch({ throwOnError: true });
      if (!stillCurrent()) return;
      if (
        !current.data?.available ||
        current.data.active?.revisionId !== result.model.expectedRevisionId
      ) {
        setSaveError("当前配置仍不可用或已再次变化；请重新核实后再保存。");
        return;
      }
    } catch {
      setSaveError("无法核实当前状态;请确认 API 可用后再次核实。");
      return;
    }
    const changed =
      result.model.expectedRevisionId !== drawer.expected?.expectedRevisionId;
    if (changed) {
      // Inspect the current object before allowing the retained input to be
      // applied to a newer snapshot. Never silently rebase or replay Save.
      const id = lastCandidateRef.current?.storageId;
      if (id) {
        const current = await fetchStorageEdit(token, id);
        if (!stillCurrent()) return;
        if (current.ok) {
          setSaveError(
            `已核实当前存储：${current.model.values.name}，${providerTypeLabel(current.model.values.type)}，${rootPathLabel(current.model.values.type, current.model.values.rootPath)}。当前 Active 已变化；请核对保留的输入后再明确保存，或关闭并重新编辑。`,
          );
          setDrawer((previous) => ({
            ...previous,
            expected: {
              expectedRevisionId: current.model.activeRevisionId,
              expectedVersion: current.model.activeRevisionSequence,
              expectedDigest: current.model.activeDigest,
            },
          }));
          if (!drawer.editing) {
            setSaveError(
              "已核实：此 ID 已存在于当前 Active。请关闭后查看该存储，再选择编辑；不会重复新增。",
            );
            return;
          }
        } else if (current.code !== "storage_not_found") {
          setSaveError("无法核实该存储的当前状态；请稍后再次核实。");
          return;
        } else {
          setDrawer((previous) => ({ ...previous, expected: result.model }));
          setSaveError(
            "已核实：当前 Active 已变化且该 ID 不存在。请核对保留的输入后再明确保存。",
          );
        }
      }
    } else {
      setSaveError(
        "已核实：Active 未变化，本次候选尚未发布；可修正输入后手动保存。",
      );
    }
    setAwaitingVerification(false);
    setVerificationKind(null);
    saveMutation.reset();
  }, [
    token,
    inventoryQuery,
    saveMutation,
    drawer.expected,
    drawer.editing,
    drawer.copying,
    drawer.storageId,
    drawer.copySource,
    drawer.requestId,
    verificationKind,
    refreshInventoryAuthority,
    showStorageToast,
    forgetCopyIntent,
  ]);

  const adoptCopySource = useCallback(() => {
    const source = copySourceReview;
    const candidate = lastCandidateRef.current;
    if (source === null || candidate === null) return;
    const content = copyStorageContent(source);
    const adopted: StorageDrawerContent = {
      ...content,
      values: {
        ...content.values,
        id: candidate.storageId,
        name: candidate.name,
        enabled: false,
      },
    };
    setDrawer((previous) => ({
      ...previous,
      content: adopted,
      copySource: source,
      copySourceName: source.values.name,
      originalOptions: source.values.options,
    }));
    setCopySourceReview(null);
    setAwaitingVerification(false);
    setVerificationKind(null);
    setSaveError(
      "已采用当前复制源设置，并保留本次新 ID 与名称。请核对后明确保存。",
    );
    saveMutation.reset();
  }, [copySourceReview, saveMutation]);

  const keepCopyInput = useCallback(() => {
    const source = copySourceReview;
    if (source === null) return;
    setDrawer((previous) => ({ ...previous, copySource: source }));
    setCopySourceReview(null);
    setAwaitingVerification(false);
    setVerificationKind(null);
    setSaveError("已保留本次输入并读取最新 Active。请再次核对后明确保存。");
    saveMutation.reset();
  }, [copySourceReview, saveMutation]);

  // Closing an ordinary Save notice drops only its text. A pending
  // verification entry stays reachable and Save stays locked until it is
  // verified; retained input is untouched.
  const dismissSaveError = useCallback(() => {
    setSaveError(null);
  }, []);

  const submitDrawer = useCallback(
    (candidate: StorageSaveCandidate) => {
      if (saveMutation.isPending || awaitingVerification) return;
      lastCandidateRef.current = candidate;
      if (
        drawer.copying &&
        drawer.storageId !== null &&
        drawer.expected !== null &&
        drawer.copySource !== null
      ) {
        const intentKey = copyIntentKey(token ?? "", drawer.storageId);
        rememberCopyIntent({
          key: intentKey,
          principalId: token ?? "",
          sourceId: drawer.storageId,
          sourceName: drawer.copySourceName ?? drawer.copySource.values.name,
          source: drawer.copySource,
          candidate,
          content: copyCandidateContent(drawer.content, candidate),
          originalOptions:
            drawer.originalOptions ?? drawer.copySource.values.options,
          authority: drawer.expected,
        });
        lastCopySubmissionRef.current = {
          principalId: token ?? "",
          sourceId: drawer.storageId,
          source: drawer.copySource,
          candidate,
          authority: drawer.expected,
        };
      }
      saveMutation.mutate({
        candidate,
        editing: drawer.editing,
        copying: drawer.copying,
        sourceId: drawer.storageId,
        expected: drawer.expected,
        drawerRequestId: drawer.requestId,
        principalId: token ?? "",
      });
    },
    [
      drawer.editing,
      drawer.copying,
      drawer.storageId,
      drawer.expected,
      drawer.copySource,
      drawer.copySourceName,
      drawer.content,
      drawer.originalOptions,
      drawer.requestId,
      saveMutation,
      awaitingVerification,
      token,
      rememberCopyIntent,
    ],
  );

  // The modal already makes the background inert. Do not repaint its
  // management controls as disabled while an Edit or Copy is submitting.
  const lockInventoryControls =
    saveMutation.isPending &&
    !(drawer.open && (drawer.editing || drawer.copying));

  return (
    <div className="mf-files-page mf-storage-page">
      <AuthorizedReadBoundary
        // A failed reread of an already read page is presented by the page
        // itself as a retained, explicitly stale list; every other read
        // failure keeps the shared authoritative boundary.
        query={
          retainedPageFailure
            ? { ...inventoryQuery, isError: false }
            : inventoryQuery
        }
        unavailableTitle="存储管理不可用"
      >
        {({ data, isPending, isFetching, refresh }) => {
          if (isPending || data === undefined) {
            return showInventoryWait ? (
              <LoadingPanel
                variant="rows"
                title="正在加载存储管理"
                detail="正在读取 Active 配置中的存储清单..."
              />
            ) : null;
          }
          if (!data.available) {
            return (
              <>
                <InventoryHeader
                  canManage={data.canManage && !saveMutation.isPending}
                  available={false}
                  onAdd={openAddDrawer}
                />
                <StorageSetupHandoff
                  setup={data.setup}
                  reason={data.reason}
                  canStartSetup={data.canStartSetup}
                  isFetching={isFetching}
                  onRefresh={refresh}
                />
              </>
            );
          }
          return (
            <div className="mf-content-settle">
              <InventoryHeader
                canManage={data.canManage && !lockInventoryControls}
                available={data.available}
                onAdd={() => {
                  abandonLifecyclePreflight();
                  openAddDrawer();
                }}
              />
              {lifecycleShowing && (
                <StorageLifecycleConfirmCard
                  action={lifecycle.action}
                  item={lifecycle.item}
                  detail={lifecycle.detail}
                  reading={lifecycle.reading}
                  error={lifecycle.error}
                  needsVerify={lifecycle.needsVerify}
                  unknown={lifecycle.unknown}
                  busy={lifecycle.busy}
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
              {/*
               * The readback slot stays on screen so a fast reread never
               * flashes a line in and out. A failed reread keeps the last page
               * visibly labelled as not current and rereads only that page;
               * the data itself is never replayed as a confirmed result.
               */}
              <div className="mf-storage-readback-slot">
                {shownPageFailure ? (
                  <p className="mf-storage-readback is-stale" role="status">
                    清单未更新，显示上次结果。
                    <button
                      type="button"
                      disabled={isFetching}
                      onClick={refresh}
                    >
                      重新读取
                    </button>
                  </p>
                ) : showUpdateWait ? (
                  <p
                    className="mf-storage-readback mf-wait-reveal"
                    role="status"
                  >
                    {pendingUpdateNamesWrite
                      ? "已保存，正在更新清单。"
                      : "正在更新清单。"}
                  </p>
                ) : null}
              </div>
              {!awaitingInventory && (
                <InventoryScopeNote
                  data={heldInventory ?? data}
                  cursor={afterCursor}
                  stale={shownPageFailure}
                  onContinue={() => {
                    abandonLifecyclePreflight();
                    discardDetailIntent();
                    setAfterCursor(data.nextAfter);
                  }}
                  onReset={() => {
                    abandonLifecyclePreflight();
                    discardDetailIntent();
                    setAfterCursor(null);
                  }}
                />
              )}
              {shownLifecycleIntents.length > 0 && (
                <StatusBanner variant="warning" title="有待核对的存储操作">
                  <p>
                    以下操作的写请求回执未确认，原目标与提交时的 Active
                    已保留。只读核对不会重发请求。
                  </p>
                  <ul className="mf-actions">
                    {shownLifecycleIntents.map((intent) => (
                      <li key={intent.key}>
                        <span>
                          {intent.item.name}（{intent.item.id}）·
                          {intent.target === "enable" ? "启用" : "停用"}
                        </span>
                        <button
                          type="button"
                          className="mf-button mf-button-secondary"
                          onClick={(event) =>
                            openPersistedLifecycleIntent(
                              intent,
                              event.currentTarget,
                            )
                          }
                        >
                          {lifecycleIntentLabel(intent)}
                        </button>
                      </li>
                    ))}
                  </ul>
                </StatusBanner>
              )}
              {pendingCopyIntents.length > 0 && (
                <StatusBanner variant="warning" title="有待核对的复制操作">
                  <p>
                    复制回执尚未确认，原目标 ID、候选与提交时的 Active
                    已保留。入口不依赖源存储仍出现在当前清单。
                  </p>
                  <ul className="mf-actions">
                    {pendingCopyIntents.map((intent) => (
                      <li key={intent.key}>
                        <span>
                          {intent.sourceName}（{intent.sourceId}）→{" "}
                          {intent.candidate.name}（{intent.candidate.storageId}
                          ）
                        </span>
                        <button
                          type="button"
                          className="mf-button mf-button-secondary"
                          onClick={(event) =>
                            openPersistedCopyIntent(intent, event.currentTarget)
                          }
                        >
                          核对复制结果
                        </button>
                      </li>
                    ))}
                  </ul>
                </StatusBanner>
              )}
              {rows.length > 0 ? (
                <InventoryTable
                  items={rows}
                  canManage={data.canManage && !lockInventoryControls}
                  stale={shownPageFailure}
                  pendingRemovals={pendingRemovals}
                  busyStorageId={
                    lifecycle?.busy || lifecycle?.reading
                      ? lifecycle.item.id
                      : null
                  }
                  updatedStorageId={revealedRowId}
                  onView={(id) => {
                    if (data.active === null || token === null) return;
                    if (activeDetailIntent?.storageId === id) return;
                    abandonLifecyclePreflight();
                    withdrawDetail();
                    setDetailIntent({
                      intentId: ++detailIntentIdRef.current,
                      principalId: token,
                      storageId: id,
                      active: data.active,
                    });
                  }}
                  onEdit={(id) => {
                    abandonLifecyclePreflight();
                    void openEditDrawer(id);
                  }}
                  onAction={(action, item, invoker) => {
                    if (action === "copy") {
                      abandonLifecyclePreflight();
                      openCopyDrawer(item, invoker);
                      return;
                    }
                    openLifecycleConfirmation(action, item, invoker);
                  }}
                />
              ) : awaitingInventory || retainedPageFailure ? null : (
                  heldInventory ?? data
                ).total === 0 ? (
                // Only a configuration with no Storage at all offers the Add
                // guidance. A later page emptied by its own removals keeps its
                // return-to-first-page control instead.
                <StatusBanner variant="info" title="没有存储">
                  <p>当前 Active 配置中没有存储对象。可以添加一个存储。</p>
                </StatusBanner>
              ) : null}
              {detailShowing && (
                <StorageDetailCard
                  detail={detailRead.detail}
                  reading={detailRead.reading}
                  failed={detailRead.failed}
                  failureMessage={detailRead.failureMessage}
                  notice={detailRead.notice}
                  onRetry={detailRead.retry}
                  onClose={closeDetailCard}
                  closing={detailExit.closing}
                />
              )}
              {drawer.open && (
                <StorageEditCard
                  open
                  editing={drawer.editing}
                  copying={drawer.copying}
                  copySourceId={drawer.storageId ?? undefined}
                  copySourceName={drawer.copySourceName ?? undefined}
                  content={drawer.content}
                  originalOptions={drawer.originalOptions}
                  reading={drawer.reading}
                  readError={drawer.readError}
                  authorityReady={drawer.expected !== null}
                  saving={saveMutation.isPending}
                  saveError={saveError}
                  awaitingVerification={awaitingVerification}
                  copySourceReview={copySourceReview}
                  onVerify={() => {
                    void verifySaveState();
                  }}
                  onAdoptCopySource={adoptCopySource}
                  onKeepCopyInput={keepCopyInput}
                  onRetryRead={retryDrawerRead}
                  onDismissSaveError={dismissSaveError}
                  onClose={beginDrawerExit}
                  onClosed={closeDrawer}
                  closing={editExit.closing || confirmedSaveExit}
                  confirmedSaveExit={confirmedSaveExit}
                  onSave={submitDrawer}
                />
              )}
            </div>
          );
        }}
      </AuthorizedReadBoundary>
      {token !== null && storageToast !== null && (
        <div className="mf-storage-success-feedback" aria-live="polite">
          <div className="mf-storage-success-toast" role="status">
            <span aria-hidden="true">✓</span>
            <span>{storageToast.message}</span>
          </div>
        </div>
      )}
    </div>
  );
}
