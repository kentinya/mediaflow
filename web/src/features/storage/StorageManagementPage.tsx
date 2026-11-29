/**
 * V2 Storage management workspace (Slice 39, Tasks 39.1 and 39.2).
 *
 * Read-only view-and-diagnose journey: bounded provider summary/filter cards,
 * six-column inventory table with name above ID, inspectable detail/readiness
 * with reference breakdown, and an explicit zero-mutation Connection/Read
 * check. Task 39.2 adds the typed four-step Add/Edit drawer whose page-local
 * Save publishes one checked Active successor through the same application
 * command the API exposes. All data derives from the exact immutable Active
 * snapshot via `/api/operations/storage-management/*` and
 * `/api/storages*`; no recursive Storage read, scan, Provider call,
 * Job/Task or mutation happens on load, filter or search. Copy,
 * enable/disable and removal remain a subsequent mutation unit.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthToken } from "../../shared/api/auth-context";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { Icon } from "../../shared/ui/Icons";
import { PageHeader } from "../../shared/ui/PageHeader";
import { LoadingPanel } from "../../shared/ui/LoadingPanel";
import { StatusBanner } from "../../shared/ui/StatusBanner";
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
  PROVIDER_ROOT_LABEL,
  STORAGE_FAMILIES,
  type StorageCheckResultModel,
  type StorageDetailModel,
  type StorageFamily,
  type StorageActiveIdentity,
  type StorageInventoryModel,
  type StorageSetupAuthority,
} from "../../entities/storage/storage-management";
import type {
  StorageFieldValue,
  StorageFormModel,
  StorageSaveCandidate,
} from "../../entities/storage/storage-form";
import {
  editStorage,
  fetchStorageCheckRun,
  fetchStorageDetail,
  fetchStorageEdit,
  fetchStorageAuthority,
  fetchStorageInventory,
  copyStorage,
  setStorageEnabled,
  removeStorage,
  saveStorage,
} from "../../shared/api/api-client";
import type { StorageSaveAuthority } from "../../shared/api/api-client";
import type { AutomationMutationFailureDetails } from "../../shared/api/api-client";
import {
  STORAGE_INVENTORY_QUERY_KEY,
  storageInventoryQueryOptions,
} from "./storage-management-query";
import {
  StorageEditCard,
  addStorageContent,
  editStorageContent,
  type StorageDrawerContent,
} from "./StorageEditDrawer";

const FAMILY_LABELS: Readonly<Record<string, string>> = {
  local: "本地存储",
  smb: "SMB",
  openlist: "OpenList",
  s3: "S3 / R2",
  other: "其他",
};

const FAMILY_ICONS: Readonly<Record<string, "storage" | "settings">> = {
  local: "storage",
  smb: "storage",
  openlist: "storage",
  s3: "storage",
  other: "storage",
};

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
  const affected = details?.affectedStorageName
    ? `失败依赖: ${details.affectedStorageName} (${details.affectedStorageId ?? "未知 ID"})。`
    : details?.affectedStorageId
      ? `失败依赖: ${details.affectedStorageId}。`
      : "";
  const cause = details?.failureCategory
    ? `原因: ${details.failureCategory}。`
    : "";
  const durable = details?.durableState
    ? `当前状态: ${details.durableState}。`
    : "";
  const candidate = details?.candidateState
    ? `候选状态: ${details.candidateState}。`
    : "";
  const next =
    details?.nextAction ?? "请刷新当前 Active 后重新审核，再明确提交。";
  const recovery =
    code === "storage_storage_check_failed"
      ? "请修复上述依赖的挂载、权限或凭据引用,返回本页面后再次明确提交。"
      : next;
  return `${label}未完成: ${code}。${affected}${cause}${durable}${candidate}${recovery}`;
}

/**
 * Bounded, action-oriented copy for a rejected or undelivered read-check
 * attempt. Raw protocol detail never reaches the operator; every message says
 * what remains durable and which explicit action continues.
 */
function checkFailureMessage(code: string): string {
  switch (code) {
    case "configuration_version_conflict":
      return "Active 配置已变化;请刷新存储清单,重新查看后再次运行检查。";
    case "forbidden":
      return "当前账号没有运行连接检查的权限。";
    case "unauthorized":
      return "登录状态已失效;请重新连接后再试。";
    case "not_found":
      return "该存储已不在当前 Active 配置中;请刷新存储清单。";
    case "invalid_request":
      return "检查请求参数无效;请刷新后重新查看该存储。";
    case "transport_unavailable":
    case "malformed_response":
    case "service_unavailable":
    case "internal_error":
      return "本次检查结果未知;请先刷新核实状态,再手动重试。";
    default:
      return "检查未完成;请刷新核实当前状态后再手动重试。";
  }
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

/** How the provider cards and bounded paging are applied server-side. */
interface InventorySelection {
  readonly family: StorageFamily | null;
  readonly after: string | null;
}

interface StorageRowItem {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly family: StorageFamily | "other";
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
    family: item.family,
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

function ProviderCards({
  families,
  selected,
  onSelect,
}: {
  readonly families: Readonly<Record<string, number>>;
  readonly selected: StorageFamily | null;
  readonly onSelect: (family: StorageFamily | null) => void;
}) {
  const ordered = [...STORAGE_FAMILIES, "other"].filter(
    (family) => (families[family] ?? 0) > 0,
  );
  if (ordered.length === 0) {
    return null;
  }
  return (
    <ul className="mf-storage-cards" aria-label="存储类型汇总">
      {ordered.map((family) => {
        const selectedState = selected === family;
        return (
          <li key={family}>
            <button
              type="button"
              className={
                selectedState
                  ? "mf-storage-card is-selected"
                  : "mf-storage-card"
              }
              aria-pressed={selectedState}
              onClick={() =>
                onSelect(selectedState ? null : (family as StorageFamily))
              }
            >
              <span className="mf-storage-card-icon" aria-hidden="true">
                <Icon name={FAMILY_ICONS[family] ?? "storage"} />
              </span>
              <span className="mf-storage-card-name">
                {FAMILY_LABELS[family] ?? family}
              </span>
              <span className="mf-storage-card-count">
                {families[family] ?? 0}
              </span>
            </button>
          </li>
        );
      })}
      {selected !== null && (
        <li>
          <button
            type="button"
            className="mf-storage-card mf-storage-card-clear"
            onClick={() => onSelect(null)}
          >
            全部类型
          </button>
        </li>
      )}
    </ul>
  );
}

/**
 * Truthful bounded-inventory disclosure.
 *
 * The provider counts above always describe the complete Active object set.
 * When the returned page is not the complete matching inventory, this states
 * how many of how many are shown and offers explicit bounded continuation, so
 * a configured Storage is never silently hidden by the page limit.
 */
function InventoryScopeNote({
  data,
  hasFilter,
  onContinue,
  onReset,
}: {
  readonly data: StorageInventoryModel;
  readonly hasFilter: boolean;
  readonly onContinue: () => void;
  readonly onReset: () => void;
}) {
  if (!data.truncated) {
    return null;
  }
  return (
    <div className="mf-storage-scope-note" role="status">
      <p>
        当前显示 {data.returned} / {data.matched} 个匹配的存储
        {hasFilter ? "（已应用类型筛选）" : ""};Active 配置中共有 {data.total}{" "}
        个存储。未显示的存储仍可通过上方类型筛选或继续翻页查看。
      </p>
      <div className="mf-actions">
        {data.hasMore && data.nextAfter !== null && (
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={onContinue}
          >
            继续显示更多
          </button>
        )}
        {data.returned > 0 && (
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={onReset}
          >
            返回第一页
          </button>
        )}
      </div>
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
  lifecycleBusy,
  onView,
  onEdit,
  onAction,
  onCheck,
}: {
  readonly items: readonly StorageRowItem[];
  readonly canManage: boolean;
  readonly lifecycleBusy: boolean;
  readonly onView: (storageId: string) => void;
  readonly onEdit: (storageId: string) => void;
  readonly onAction: (
    action: "copy" | "toggle" | "remove",
    item: StorageRowItem,
    invoker: HTMLElement,
  ) => void;
  readonly onCheck: (item: StorageRowItem) => void;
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
            <tr key={item.id}>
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
                    onClick={() => onView(item.id)}
                  >
                    查看
                  </button>
                  <button
                    type="button"
                    className="mf-link-button"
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
                    busy={lifecycleBusy}
                    onAction={onAction}
                    onCheck={onCheck}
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

function StorageMoreMenu({
  item,
  canManage,
  busy,
  onAction,
  onCheck,
}: {
  readonly item: StorageRowItem;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly onAction: (
    action: "copy" | "toggle" | "remove",
    item: StorageRowItem,
    invoker: HTMLElement,
  ) => void;
  readonly onCheck: (item: StorageRowItem) => void;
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
    const height = 168;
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
        aria-disabled={busy || undefined}
        onClick={(event) => {
          // While this row's lifecycle command is in flight the menu cannot
          // start a second command; the current operation remains visible as
          // the row's busy entry instead.
          if (busy) event.preventDefault();
        }}
      >
        {busy ? "处理中…" : "更多"}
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
            disabled={!canManage || busy}
            onClick={() => {
              closeAndRestoreFocus();
              onCheck(item);
            }}
          >
            <Icon name="search" />
            运行只读检查
          </button>
          <button
            type="button"
            role="menuitem"
            className="mf-storage-more-danger"
            disabled={!canManage || busy}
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

/** The bounded check-evidence fields the panel renders; satisfied both by the
 * persisted detail evidence and by the explicit run result. */
interface CheckEvidenceView {
  readonly status: string;
  readonly current: boolean;
  readonly stale: boolean;
  readonly staleReason: string | null;
  readonly operations: readonly string[];
  readonly attemptedOperations: readonly string[];
  readonly failureCategory: string | null;
  readonly message: string | null;
  readonly nextAction: string | null;
  readonly sideEffects: string;
  readonly retrySafe: boolean;
}

function CheckEvidencePanel({
  check,
}: {
  readonly check: CheckEvidenceView | null;
}) {
  if (check === null) {
    return null;
  }
  const unknownOutcome =
    check.failureCategory === "unknown" || !check.retrySafe;
  return (
    <section
      className={`mf-card mf-storage-check ${
        check.status === "passed"
          ? "mf-storage-check-passed"
          : "mf-storage-check-failed"
      }`}
      role="status"
    >
      <h4>连接/读取检查结果: {check.status === "passed" ? "通过" : "失败"}</h4>
      <ul>
        <li>证据当前性: {check.current ? "当前" : "已过期"}</li>
        {!check.current && check.staleReason && (
          <li>过期原因: {check.staleReason}</li>
        )}
        <li>已尝试操作: {check.attemptedOperations.join(", ") || "无"}</li>
        <li>已完成读取: {check.operations.join(", ") || "无"}</li>
        {check.failureCategory && <li>失败类别: {check.failureCategory}</li>}
        {check.message && <li>说明: {check.message}</li>}
        {check.nextAction && <li>下一步: {check.nextAction}</li>}
        <li>副作用: {check.sideEffects}</li>
      </ul>
      <p className="mf-storage-check-note">
        此检查仅验证连接与读取访问,未测试写入权限。
      </p>
      {unknownOutcome && (
        <p className="mf-storage-check-note" role="alert">
          结果未知或不可自动重试;请先核实当前状态,再手动重试。
        </p>
      )}
    </section>
  );
}

function StorageCopyVerificationCard({
  onVerify,
  onClose,
}: {
  readonly onVerify: () => void;
  readonly onClose: () => void;
}) {
  const layer = useModalLayer({ onEscape: onClose });
  return (
    <ModalCardShell
      layerRef={layer.layerRef}
      closing={false}
      busy={false}
      title="需要核实当前 Active"
      titleId="mf-storage-copy-verify-title"
      description="操作结果未能确认,系统不会自动重放。请先读取当前 Active 清单,再从当前对象重新发起操作。"
      closeLabel="关闭核实提示"
      closeDisabled={false}
      onRequestClose={onClose}
      size="detail"
      footer={
        <>
          <button
            type="button"
            className="mf-button mf-button-primary"
            onClick={onVerify}
          >
            核实当前状态
          </button>
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={onClose}
          >
            关闭
          </button>
        </>
      }
    >
      <p>
        当前读取尚未确认原操作结果。系统不会自动重放;请核对后从当前对象重新发起。
      </p>
    </ModalCardShell>
  );
}

function StorageCopyCard({
  sourceName,
  newId,
  name,
  needsReview,
  submitting,
  onNewId,
  onName,
  onSave,
  onReview,
  onClose,
}: {
  readonly sourceName: string;
  readonly newId: string;
  readonly name: string;
  readonly needsReview: boolean;
  readonly submitting: boolean;
  readonly onNewId: (value: string) => void;
  readonly onName: (value: string) => void;
  readonly onSave: () => Promise<void> | void;
  readonly onReview: () => Promise<void> | void;
  readonly onClose: () => void;
}) {
  const baselineRef = useRef({ newId, name });
  const formLayerRef = useRef<HTMLDivElement | null>(null);
  const attemptCloseRef = useRef<() => void>(() => {});
  const [busy, setBusy] = useState(false);
  const handoff = useFormExitHandoff({
    isDirty: () => !sameFormValue({ newId, name }, baselineRef.current),
    isBusy: () => busy || submitting,
    formRef: formLayerRef,
    onDiscard: () => {
      onNewId(baselineRef.current.newId);
      onName(baselineRef.current.name);
    },
    exit: () => onClose(),
  });
  const card = useModalLayer({
    onEscape: () => attemptCloseRef.current(),
    escapeDisabled: () => busy || submitting || !handoff.formActive,
    active: handoff.formActive,
  });
  useEffect(() => {
    formLayerRef.current = card.layerRef.current;
  });
  const requestClose = () => {
    if (busy || submitting || !handoff.formActive) return;
    handoff.requestExit(onClose);
  };
  useEffect(() => {
    attemptCloseRef.current = requestClose;
  });
  const run = async (action: () => Promise<void> | void) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <ModalCardShell
        layerRef={card.layerRef}
        closing={handoff.formExiting}
        hidden={handoff.formHidden}
        inert={handoff.formInert}
        busy={busy || submitting}
        title={`复制存储“${sourceName}”`}
        titleId="mf-storage-copy-title"
        accessibleName="复制存储"
        description="复制配置,不会复制物理文件。启用状态、只读意图和已批准的引用将按当前 Active 保留。"
        closeLabel="关闭复制存储"
        closeDisabled={busy || submitting}
        onRequestClose={requestClose}
        size="detail"
        footer={
          <>
            <button
              type="button"
              className="mf-button mf-button-primary"
              onClick={() => void run(onSave)}
              disabled={busy || needsReview}
            >
              保存复制
            </button>
            {needsReview && (
              <button
                type="button"
                className="mf-button mf-button-secondary"
                onClick={() => void run(onReview)}
                disabled={busy}
              >
                刷新并审核复制源
              </button>
            )}
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={requestClose}
              disabled={busy}
            >
              取消
            </button>
          </>
        }
      >
        {needsReview && (
          <StatusBanner variant="error" title="复制源已变化">
            <p>已保留新存储 ID 和名称。请刷新并审核当前复制源后,再明确保存。</p>
          </StatusBanner>
        )}
        <label>
          新存储 ID
          <input
            value={newId}
            disabled={busy}
            onChange={(event) => onNewId(event.target.value)}
          />
        </label>
        <label>
          新存储名称
          <input
            value={name}
            disabled={busy}
            onChange={(event) => onName(event.target.value)}
          />
        </label>
      </ModalCardShell>
      {handoff.confirmVisible && (
        <FormDiscardConfirmation
          active={handoff.confirmActive}
          exiting={handoff.confirmExiting}
          detail="将丢弃本次复制使用的新存储 ID 和名称；没有复制任何存储配置或物理文件。"
          continueLabel={handoff.continueLabel}
          discardLabel={handoff.discardLabel}
          onContinue={handoff.continueEditing}
          onDiscard={handoff.discardAndExit}
        />
      )}
    </>
  );
}

function StorageDetailCard({
  detail,
  reading,
  failed,
  canManage,
  closing,
  onRetry,
  onClose,
}: {
  readonly detail: StorageDetailViewModel | null;
  readonly reading: boolean;
  readonly failed: boolean;
  readonly canManage: boolean;
  readonly closing: boolean;
  readonly onRetry: () => void;
  readonly onClose: () => void;
}) {
  const card = useModalLayer({
    onEscape: onClose,
    fallbackFocusId:
      detail === null ? undefined : `mf-view-storage-${detail.storage.id}`,
  });
  // On open and after a retry the close control is the stable focus target;
  // ready content does not move it. Heading text can change without moving
  // the card because every state uses the same card geometry.
  useEffect(() => {
    card.layerRef.current
      ?.querySelector<HTMLElement>(".mf-modal-close")
      ?.focus({ preventScroll: true });
  }, [card.layerRef]);
  const title = reading
    ? "正在读取存储详情"
    : failed
      ? "存储详情不可用"
      : detail === null
        ? "存储详情"
        : detail.storage.name;
  const description =
    detail === null
      ? reading
        ? "正在读取该存储的配置、引用与检查证据。"
        : "已有配置未被本次读取修改。"
      : `${detail.storage.id} · ${providerTypeLabel(detail.storage.type)}`;
  return (
    <ModalCardShell
      layerRef={card.layerRef}
      closing={closing}
      busy={reading}
      title={title}
      titleId="mf-storage-detail-title"
      accessibleName={
        detail === null
          ? reading
            ? "存储详情"
            : "存储详情不可用"
          : `存储详情 ${detail.storage.name}`
      }
      description={description}
      closeLabel="关闭存储详情"
      closeDisabled={closing}
      onRequestClose={onClose}
      size="detail"
      bodyClassName="mf-modal-body-scroll"
    >
      {reading ? (
        <div className="mf-modal-card-status">
          <p role="status">正在读取该存储的配置与引用信息…</p>
        </div>
      ) : failed || detail === null ? (
        <div className="mf-modal-card-status mf-modal-card-status-error">
          <div role="alert">
            <p>
              无法读取该存储的详情；已有配置未被本次读取修改。请确认当前 Active
              与 API 可用后重试，或返回存储清单。
            </p>
          </div>
          <div className="mf-actions">
            <button
              type="button"
              className="mf-button mf-button-primary"
              onClick={onRetry}
              disabled={closing}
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
        </div>
      ) : (
        <StorageDetailFacts detail={detail} canManage={canManage} />
      )}
    </ModalCardShell>
  );
}

function StorageDetailFacts({
  detail,
  canManage,
}: {
  readonly detail: StorageDetailViewModel;
  readonly canManage: boolean;
}) {
  const storage = detail.storage;
  return (
    <>
      <div className="mf-storage-detail-section">
        <h3>基本状态</h3>
        <p>
          <StateBadge enabled={storage.enabled} />
          {storage.readOnly && (
            <span className="mf-storage-readonly-tag">只读</span>
          )}
        </p>
        <p>位置: {locationLabel(storage.location)}</p>
        <p>
          声明能力:{" "}
          {storage.capabilitiesKnown
            ? Object.entries(storage.capabilities)
                .filter(([, value]) => value)
                .map(([key]) => key)
                .join(", ") || "适配器声明不支持写入操作"
            : "当前 Active 尚无适配器能力声明;运行只读检查可读取声明。"}
        </p>
        {storage.secretReadiness.length > 0 && (
          <p>
            凭据引用就绪:{" "}
            {storage.secretReadiness
              .map((entry) => `${entry.field} (${entry.state})`)
              .join(", ")}
          </p>
        )}
      </div>
      <div className="mf-storage-detail-section">
        <h3>引用情况</h3>
        <p>
          资源库 {storage.references.resourceLibraries} · 媒体库{" "}
          {storage.references.mediaLibraries} · 共计 {storage.references.total}
          {storage.references.truncated ? "(已截断)" : ""}
        </p>
        {detail.references.resourceLibraries.length > 0 && (
          <ul>
            {detail.references.resourceLibraries.map((entry) => (
              <li key={entry.id}>
                资源库 {entry.name} ({entry.id}) —{" "}
                {entry.enabled ? "已启用" : "已停用"} · 路径{" "}
                {entry.path === "" ? "/" : `/${entry.path}`}
              </li>
            ))}
          </ul>
        )}
        {detail.references.mediaLibraries.length > 0 && (
          <ul>
            {detail.references.mediaLibraries.map((entry) => (
              <li key={entry.id}>
                媒体库 {entry.name} ({entry.id}) —{" "}
                {entry.enabled ? "已启用" : "已停用"} · 路径{" "}
                {entry.path === "" ? "/" : `/${entry.path}`}
              </li>
            ))}
          </ul>
        )}
        {detail.references.truncated && (
          <p className="mf-storage-ref-truncated" role="note">
            引用列表已截断;可能还存在更多依赖项。
          </p>
        )}
      </div>
      <div className="mf-storage-detail-section">
        <h3>连接/读取检查</h3>
        <CheckEvidencePanel check={detail.checkResult ?? null} />
        {detail.checkError !== null && (
          <p className="mf-error" role="alert">
            {detail.checkError}
          </p>
        )}
        <div className="mf-storage-check-actions">
          <button
            type="button"
            className="mf-button mf-button-primary"
            disabled={
              !canManage ||
              !detail.actions.check.available ||
              detail.checkRunning ||
              detail.checkBlocked
            }
            title={
              detail.checkBlocked
                ? "请先核实当前状态再重试"
                : detail.actions.check.available
                  ? undefined
                  : (detail.actions.check.reason ?? undefined)
            }
            onClick={detail.onRunCheck}
          >
            {detail.checkRunning ? "检查中..." : "运行只读检查"}
          </button>
          {detail.checkBlocked && (
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={detail.onVerifyCheck}
            >
              核实当前状态
            </button>
          )}
        </div>
        <p className="mf-storage-check-note">{detail.writeCapabilityNote}</p>
      </div>
    </>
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

export function storageSaveFailure(
  code: string,
  details?: {
    readonly durableState?: string;
    readonly reason?: string;
    readonly nextAction?: string;
    readonly failureCategory?: string;
    readonly affectedStorageId?: string;
    readonly affectedStorageName?: string;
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
    case "storage_storage_check_failed": {
      const affected =
        details?.affectedStorageName ||
        details?.affectedStorageId ||
        "相关存储";
      const category = details?.failureCategory
        ? `失败原因: ${details.failureCategory}。`
        : "";
      const nextAction =
        details?.nextAction || "修正该存储的挂载、权限或凭据引用,然后重试保存";
      return {
        message: `保存失败:存储“${affected}”的只读连接/读取检查未通过,候选未发布;旧 Active 与 Storage 内容均未改变。${category}${nextAction}。`,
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

interface StorageDetailViewModel {
  readonly storage: StorageDetailModel["storage"];
  readonly references: StorageDetailModel["references"];
  readonly latestCheck: StorageDetailModel["latestCheck"];
  readonly activeConfiguration: StorageDetailModel["activeConfiguration"];
  readonly actions: StorageDetailModel["actions"];
  readonly writeCapabilityNote: string;
  readonly checkResult: CheckEvidenceView | null;
  readonly checkError: string | null;
  readonly checkRunning: boolean;
  readonly checkBlocked: boolean;
  readonly onRunCheck: () => void;
  readonly onVerifyCheck: () => void;
}

/** Map the normalized detail model into the drawer's view model. */
function toDetailViewModel(
  detail: StorageDetailModel,
  runState: {
    readonly running: boolean;
    readonly result: StorageCheckResultModel | null;
    readonly error: string | null;
    readonly blocked: boolean;
    readonly onRun: () => void;
    readonly onVerify: () => void;
  },
): StorageDetailViewModel {
  return {
    storage: detail.storage,
    references: detail.references,
    latestCheck: detail.latestCheck,
    activeConfiguration: detail.activeConfiguration,
    actions: detail.actions,
    writeCapabilityNote: detail.writeCapabilityNote,
    checkResult: runState.result ?? detail.latestCheck,
    checkError: runState.error,
    checkRunning: runState.running,
    checkBlocked: runState.blocked,
    onRunCheck: runState.onRun,
    onVerifyCheck: runState.onVerify,
  };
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
  const [familyFilter, setFamilyFilter] = useState<StorageFamily | null>(null);
  // Explicit continuation through the stable ID cursor the server returns.
  // The provider card updates the type and clears this cursor together, so a
  // new type never combines with the previous page (for example
  // `?family=smb&after=local-099`) and never falsely reports that a configured
  // Storage does not exist.
  const [afterCursor, setAfterCursor] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  // A rejected or undelivered read-check attempt blocks another attempt until
  // the operator explicitly verifies current state (AC: unknown result is
  // verified before another attempt).
  const [checkBlocked, setCheckBlocked] = useState<string | null>(null);

  // Add/Edit card state. The card is an operator-invoked action surface: it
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
    storageId: null,
    requestId: 0,
    reading: false,
    readError: null,
    content: addStorageContent("local"),
    originalOptions: null,
    expected: null,
  });
  const drawerRequestRef = useRef(0);
  const lastCandidateRef = useRef<StorageSaveCandidate | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // An outcome the browser cannot confirm (transport/malformed/internal) is a
  // state-verification problem: another submission stays blocked until the
  // operator refreshes the durable Active state.
  const [awaitingVerification, setAwaitingVerification] = useState(false);
  // Lifecycle (Copy/Remove) read errors remain page-level: they belong to an
  // action outside the Add/Edit card and must not be hidden inside one.
  const [editLoadError, setEditLoadError] = useState<string | null>(null);
  // Copy/enable/remove share one row-menu command boundary; a second command
  // cannot start from the same menu while this one is in flight.
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [lifecycle, setLifecycle] = useState<{
    readonly action: "copy" | "remove";
    readonly item: StorageRowItem;
    readonly authority: StorageSaveAuthority;
    readonly newId: string;
    readonly name: string;
    readonly unknown: boolean;
    readonly needsReview: boolean;
  } | null>(null);
  const lifecycleInvokerRef = useRef<HTMLElement | null>(null);

  // The provider filter is applied by the backend over the complete Active
  // object set, not over one already-truncated page. The request uses exactly
  // the operator's current type and page window.
  const selection = useMemo<InventorySelection>(
    () => ({
      family: familyFilter,
      after: afterCursor,
    }),
    [familyFilter, afterCursor],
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

  const checkMutation = useMutation({
    mutationFn: async ({
      storageId,
      expectedRevisionId,
      expectedVersion,
    }: {
      readonly storageId: string;
      readonly expectedRevisionId: string;
      readonly expectedVersion: number;
    }) =>
      fetchStorageCheckRun(token, {
        storageId,
        expectedRevisionId,
        expectedVersion,
      }),
    onSuccess: (result) => {
      if (result.ok) {
        setCheckBlocked(null);
      } else {
        // A rejected or unknown outcome must be verified from durable state
        // before another attempt; the message is bounded and actionable.
        setCheckBlocked(checkFailureMessage(result.code));
      }
      // Refresh inventory/detail so latest-check evidence stays truthful.
      void queryClient.invalidateQueries({
        queryKey: [STORAGE_INVENTORY_QUERY_KEY],
      });
      void queryClient.invalidateQueries({
        queryKey: ["storage-management-detail"],
      });
    },
  });

  const detailQuery = useQuery({
    queryKey: ["storage-management-detail", detailId],
    queryFn: () => fetchStorageDetail(token, detailId ?? ""),
    enabled: token !== null && detailId !== null,
    retry: false,
  });

  const inventory = inventoryQuery.data ?? null;
  const rows = useMemo(
    () => (inventory === null ? [] : toRowItem(inventory)),
    [inventory],
  );
  // The table keeps the previous bounded read visible while a new type/page
  // read is in flight. `isPlaceholderData` is the only truthful signal that
  // those rows belong to the previous selection, so filter, continuation and
  // empty-state claims wait for the current selection's own result.
  const awaitingInventory = inventoryQuery.isPlaceholderData;
  const requestedSelectionLabel =
    familyFilter === null
      ? "全部类型"
      : (FAMILY_LABELS[familyFilter] ?? familyFilter);

  const runCheck = useCallback(
    (storageId: string) => {
      if (inventory === null || inventory.active === null) return;
      if (checkBlocked !== null) return;
      checkMutation.mutate({
        storageId,
        expectedRevisionId: inventory.active.revisionId,
        expectedVersion:
          inventory.active.revisionSequence ?? inventory.active.version,
      });
    },
    [inventory, checkMutation, checkBlocked],
  );

  // Explicit verification before another attempt: refresh durable evidence
  // from the server and only then release the retry gate.
  const verifyCheck = useCallback(async () => {
    if (detailId === null) return;
    try {
      const detail = await fetchStorageDetail(token, detailId);
      queryClient.setQueryData(["storage-management-detail", detailId], detail);
      setCheckBlocked(null);
      checkMutation.reset();
    } catch {
      setCheckBlocked("无法核实当前状态;请确认 API 可用后再次核实。");
    }
  }, [detailId, token, queryClient, checkMutation]);

  const refreshInventoryAuthority = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: [STORAGE_INVENTORY_QUERY_KEY],
    });
    void queryClient.invalidateQueries({
      queryKey: ["storage-management-detail"],
    });
  }, [queryClient]);

  const runLifecycleAction = useCallback(
    async (
      action: "copy" | "toggle" | "remove",
      item: StorageRowItem,
      invoker: HTMLElement,
    ) => {
      if (!inventory?.active || !inventory.canManage) return;
      setLifecycleBusy(true);
      try {
        const authority = await fetchStorageAuthority(token);
        if (!authority.ok) {
          setEditLoadError("无法核实当前 Active 配置,请刷新后重试。");
          return;
        }
        if (!activeMatchesAuthority(inventory.active, authority.model)) {
          setEditLoadError(
            "当前 Active 已在清单显示后发生变化。请刷新并重新查看当前存储后再操作。",
          );
          refreshInventoryAuthority();
          return;
        }
        if (action === "copy") {
          lifecycleInvokerRef.current = invoker;
          setLifecycle({
            action,
            item,
            authority: authority.model,
            newId: `${item.id}-copy`,
            name: `${item.name} copy`,
            unknown: false,
            needsReview: false,
          });
          return;
        }
        if (
          action === "remove" &&
          !window.confirm(
            `仅移除存储“${item.name}”的配置,物理文件不会被删除。当前确认绑定到已读取的 Active,继续?`,
          )
        )
          return;
        const result =
          action === "toggle"
            ? await setStorageEnabled(token, {
                storageId: item.id,
                enabled: !item.enabled,
                authority: authority.model,
              })
            : await removeStorage(token, {
                storageId: item.id,
                authority: authority.model,
              });
        if (!result.ok) {
          const details = result.details;
          setEditLoadError(
            lifecycleFailureMessage(action, result.code, details),
          );
          if (
            [
              "transport_unavailable",
              "malformed_response",
              "internal_error",
              "service_unavailable",
            ].includes(result.code)
          ) {
            setLifecycle({
              action: "remove",
              item,
              authority: authority.model,
              newId: "",
              name: "",
              unknown: true,
              needsReview: false,
            });
          }
          if (action === "remove" && result.code === "storage_remove_stale") {
            setLifecycle(null);
          }
          refreshInventoryAuthority();
          return;
        }
        setEditLoadError(null);
        refreshInventoryAuthority();
      } finally {
        setLifecycleBusy(false);
      }
    },
    [inventory, token, refreshInventoryAuthority],
  );

  const closeLifecycle = useCallback(() => {
    const invoker = lifecycleInvokerRef.current;
    const fallback = lifecycle
      ? document.getElementById(`mf-more-storage-${lifecycle.item.id}`)
      : null;
    (invoker ?? fallback)?.focus();
    setLifecycle(null);
    lifecycleInvokerRef.current = null;
  }, [lifecycle]);

  const submitCopy = useCallback(async () => {
    if (lifecycle === null || lifecycle.action !== "copy") return;
    const result = await copyStorage(token, {
      storageId: lifecycle.item.id,
      newStorageId: lifecycle.newId,
      name: lifecycle.name,
      authority: lifecycle.authority,
    });
    if (!result.ok) {
      setEditLoadError(
        lifecycleFailureMessage("copy", result.code, result.details),
      );
      setLifecycle((current) =>
        current === null
          ? null
          : {
              ...current,
              unknown: [
                "transport_unavailable",
                "malformed_response",
                "internal_error",
                "service_unavailable",
              ].includes(result.code),
              needsReview: result.code === "storage_copy_stale",
            },
      );
      refreshInventoryAuthority();
      return;
    }
    setLifecycle(null);
    setEditLoadError(null);
    refreshInventoryAuthority();
  }, [lifecycle, token, refreshInventoryAuthority]);

  const reviewCopy = useCallback(async () => {
    if (lifecycle === null || lifecycle.action !== "copy") return;
    // Resolve the selected source by its stable ID. Inventory is intentionally
    // bounded and may omit a valid source outside the first page.
    const projection = await fetchStorageEdit(token, lifecycle.item.id);
    if (!projection.ok) {
      if (
        projection.code === "storage_not_found" ||
        projection.code === "not_found"
      ) {
        setEditLoadError(
          "当前复制源已不在 Active 配置中。请刷新后选择现有存储。已保留复制输入。",
        );
      } else {
        setEditLoadError(
          "无法读取当前复制源,请确认 API 可用后重试。已保留复制输入。",
        );
      }
      return;
    }
    const authority: StorageSaveAuthority = {
      expectedRevisionId: projection.model.activeRevisionId,
      expectedVersion: projection.model.activeRevisionSequence,
      expectedDigest: projection.model.activeDigest,
    };
    setLifecycle((existing) =>
      existing === null
        ? null
        : {
            ...existing,
            item: { ...existing.item, name: projection.model.values.name },
            authority,
            needsReview: false,
          },
    );
    setEditLoadError(null);
  }, [lifecycle, token]);

  const verifyLifecycle = useCallback(async () => {
    const current = await fetchStorageInventory(token);
    if (!current.available) {
      setEditLoadError("无法核实当前 Active 状态,请确认 API 可用后重试。");
      return;
    }
    setLifecycle(null);
    setEditLoadError(
      "已核实当前 Active 清单;如需继续,请从当前行重新发起明确操作。",
    );
    refreshInventoryAuthority();
  }, [token, refreshInventoryAuthority]);

  // Both cards play the shared modal exit before their owner state unmounts
  // them: the close button, cancel, backdrop, layer edge, Escape and the
  // read-failure return all route through the same exit, while the in-flight
  // save keeps its existing exit refusal (closeDisabled).
  const detailExit = useModalCardExit();
  const editExit = useModalCardExit();
  const closeDetailCard = useCallback(() => {
    detailExit.beginClose(() => {
      setDetailId(null);
      setCheckBlocked(null);
      checkMutation.reset();
    });
  }, [detailExit, checkMutation]);

  const closeDrawer = useCallback(() => {
    // Invalidate any in-flight Add authority / Edit projection read so a late
    // response can never reopen the card or overwrite a newer intent. Focus
    // return is owned by the card's unmount (preventScroll).
    drawerRequestRef.current += 1;
    setDrawer((current) => ({
      ...current,
      open: false,
      reading: false,
      readError: null,
    }));
    setSaveError(null);
    setAwaitingVerification(false);
  }, []);

  // Every close gesture of the Add/Edit card (close button, cancel, backdrop,
  // layer edge, Escape, read-failure return and the successful checked Save)
  // plays the same exit; closeDrawer then fences late reads and clears intent.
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
    setDetailId(null);
    setCheckBlocked(null);
    checkMutation.reset();
    setEditLoadError(null);
    setSaveError(null);
    setAwaitingVerification(false);
    setDrawer({
      open: true,
      editing: false,
      storageId: null,
      requestId,
      reading: true,
      readError: null,
      content: addStorageContent("local"),
      originalOptions: null,
      expected: null,
    });
    void loadAddAuthority(requestId);
  }, [checkMutation, loadAddAuthority]);

  const openEditDrawer = useCallback(
    (storageId: string) => {
      const requestId = ++drawerRequestRef.current;
      setDetailId(null);
      setCheckBlocked(null);
      checkMutation.reset();
      setEditLoadError(null);
      setSaveError(null);
      setAwaitingVerification(false);
      const placeholder = addStorageContent("local");
      setDrawer({
        open: true,
        editing: true,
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
    [checkMutation, token, refreshInventoryAuthority],
  );

  const retryDrawerRead = useCallback(() => {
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
  }, [drawer.editing, drawer.storageId, loadAddAuthority, openEditDrawer]);

  const saveMutation = useMutation({
    mutationFn: async ({
      candidate,
      editing,
      expected,
    }: {
      readonly candidate: StorageSaveCandidate;
      readonly editing: boolean;
      readonly expected: {
        readonly expectedRevisionId: string;
        readonly expectedVersion: number;
        readonly expectedDigest: string;
      } | null;
    }) => {
      if (expected === null)
        throw new Error("Storage form authority is missing");
      return editing
        ? editStorage(token, candidate, expected)
        : saveStorage(token, candidate, expected);
    },
    retry: false,
    onSuccess: (result) => {
      if (!result.ok) {
        const failure = storageSaveFailure(result.code, result.details);
        setSaveError(failure.message);
        setAwaitingVerification(
          failure.unknownOutcome || failure.refreshAuthoritativeState,
        );
        if (failure.refreshAuthoritativeState) refreshInventoryAuthority();
        return;
      }
      setSaveError(null);
      setAwaitingVerification(false);
      beginDrawerExit();
      refreshInventoryAuthority();
      setSavedNotice(
        result.model.values.enabled
          ? null
          : `存储“${result.model.values.name}”已保存并激活,但当前为停用状态:它仍出现在存储清单中,只作为配置事实存在。Storage 内容未被改动。`,
      );
    },
    onError: () => {
      // A transport-level failure never replays automatically: the operator
      // verifies the current Active state before another explicit submission.
      setSaveError(
        "保存结果未知,未自动重试;候选配置未被确认发布。请刷新 Active 状态后再决定是否重试。",
      );
      setAwaitingVerification(true);
      refreshInventoryAuthority();
    },
  });

  // Explicit verification before another submission: re-read the authoritative
  // Active inventory, then release the unknown-outcome gate.
  const verifySaveState = useCallback(async () => {
    const result = await fetchStorageAuthority(token);
    if (!result.ok) {
      setSaveError("无法核实当前状态;请确认 API 可用后再次核实。");
      return;
    }
    // A failed inventory read must not unlock Save. React Query's default
    // refetch resolves even on error, so explicitly request error propagation.
    try {
      const current = await inventoryQuery.refetch({ throwOnError: true });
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
    saveMutation.reset();
  }, [token, inventoryQuery, saveMutation, drawer.expected, drawer.editing]);

  const submitDrawer = useCallback(
    (candidate: StorageSaveCandidate) => {
      if (saveMutation.isPending || awaitingVerification) return;
      lastCandidateRef.current = candidate;
      saveMutation.mutate({
        candidate,
        editing: drawer.editing,
        expected: drawer.expected,
      });
    },
    [drawer.editing, drawer.expected, saveMutation, awaitingVerification],
  );

  return (
    <div className="mf-files-page mf-storage-page">
      <AuthorizedReadBoundary
        query={inventoryQuery}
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
                canManage={data.canManage && !saveMutation.isPending}
                available={data.available}
                onAdd={openAddDrawer}
              />
              {savedNotice !== null && (
                <StatusBanner variant="info" title="已保存">
                  <p>{savedNotice}</p>
                  <div className="mf-actions">
                    <button
                      id="mf-storage-saved-notice"
                      type="button"
                      className="mf-button mf-button-secondary"
                      onClick={() => setSavedNotice(null)}
                    >
                      知道了
                    </button>
                  </div>
                </StatusBanner>
              )}
              {editLoadError !== null && (
                <StatusBanner variant="error" title="存储操作未完成">
                  <p>{editLoadError}</p>
                  <div className="mf-actions">
                    <button
                      type="button"
                      className="mf-button mf-button-secondary"
                      onClick={() => setEditLoadError(null)}
                    >
                      关闭
                    </button>
                  </div>
                </StatusBanner>
              )}
              {lifecycle !== null &&
                (lifecycle.action === "copy" && !lifecycle.unknown ? (
                  <StorageCopyCard
                    sourceName={lifecycle.item.name}
                    newId={lifecycle.newId}
                    name={lifecycle.name}
                    needsReview={lifecycle.needsReview}
                    submitting={lifecycleBusy}
                    onNewId={(value) =>
                      setLifecycle(
                        (current) => current && { ...current, newId: value },
                      )
                    }
                    onName={(value) =>
                      setLifecycle(
                        (current) => current && { ...current, name: value },
                      )
                    }
                    onSave={submitCopy}
                    onReview={reviewCopy}
                    onClose={closeLifecycle}
                  />
                ) : lifecycle.action === "copy" ? (
                  <StorageCopyVerificationCard
                    onVerify={() => {
                      void verifyLifecycle();
                    }}
                    onClose={closeLifecycle}
                  />
                ) : null)}
              <ProviderCards
                families={data.families}
                selected={familyFilter}
                onSelect={(family) => {
                  setAfterCursor(null);
                  setFamilyFilter(family);
                }}
              />
              {awaitingInventory ? (
                <StatusBanner variant="info" title="正在读取所选的存储清单">
                  <p>
                    {`已选择「${requestedSelectionLabel}」；新的清单读取尚未返回，页面保留上一次读取的结果。新结果到达后会按当前选择显示条目、分页提示或空态。`}
                  </p>
                </StatusBanner>
              ) : (
                <InventoryScopeNote
                  data={data}
                  hasFilter={familyFilter !== null}
                  onContinue={() => setAfterCursor(data.nextAfter)}
                  onReset={() => setAfterCursor(null)}
                />
              )}
              {rows.length > 0 ? (
                <InventoryTable
                  items={rows}
                  canManage={data.canManage && !saveMutation.isPending}
                  lifecycleBusy={lifecycleBusy}
                  onView={(id) => {
                    if (id !== detailId) {
                      setCheckBlocked(null);
                      checkMutation.reset();
                    }
                    setDetailId(id);
                  }}
                  onEdit={(id) => {
                    void openEditDrawer(id);
                  }}
                  onAction={(action, item, invoker) => {
                    void runLifecycleAction(action, item, invoker);
                  }}
                  onCheck={(item) => {
                    setCheckBlocked(null);
                    checkMutation.reset();
                    setDetailId(item.id);
                    runCheck(item.id);
                  }}
                />
              ) : awaitingInventory ? null : (
                <StatusBanner variant="info" title="没有匹配的存储">
                  <p>
                    {data.matched === 0 && familyFilter === null
                      ? "当前 Active 配置中没有存储对象。"
                      : "没有符合当前类型筛选的存储。可以切换类型或返回全部类型。"}
                  </p>
                </StatusBanner>
              )}
              {detailId !== null && (
                <StorageDetailCard
                  detail={
                    detailQuery.data === undefined
                      ? null
                      : toDetailViewModel(detailQuery.data, {
                          running: checkMutation.isPending,
                          result: checkMutation.data?.ok
                            ? checkMutation.data.model
                            : null,
                          error: checkBlocked,
                          blocked: checkBlocked !== null,
                          onRun: () => runCheck(detailId),
                          onVerify: verifyCheck,
                        })
                  }
                  reading={
                    detailQuery.data === undefined && !detailQuery.isError
                  }
                  failed={detailQuery.isError && detailQuery.data === undefined}
                  onRetry={() => {
                    void detailQuery.refetch();
                  }}
                  onClose={closeDetailCard}
                  closing={detailExit.closing}
                  canManage={data.canManage && !saveMutation.isPending}
                />
              )}
              {drawer.open && (
                <StorageEditCard
                  open
                  editing={drawer.editing}
                  content={drawer.content}
                  originalOptions={drawer.originalOptions}
                  reading={drawer.reading}
                  readError={drawer.readError}
                  authorityReady={drawer.expected !== null}
                  saving={saveMutation.isPending}
                  saveError={saveError}
                  awaitingVerification={awaitingVerification}
                  onVerify={() => {
                    void verifySaveState();
                  }}
                  onRetryRead={retryDrawerRead}
                  onClose={beginDrawerExit}
                  onClosed={closeDrawer}
                  closing={editExit.closing}
                  onSave={submitDrawer}
                />
              )}
            </div>
          );
        }}
      </AuthorizedReadBoundary>
    </div>
  );
}
