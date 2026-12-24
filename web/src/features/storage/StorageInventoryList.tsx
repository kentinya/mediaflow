import { useRef, type ComponentProps } from "react";
import { Link } from "@tanstack/react-router";
import type { StorageInventoryModel } from "../../entities/storage/storage-management";
import { rowHighlightClass } from "../../shared/ui/inventory-row-feedback";
import { PageHeader } from "../../shared/ui/PageHeader";
import {
  READ_REVEAL_DELAY_MS,
  READ_REVEAL_MINIMUM_MS,
  useReadReveal,
} from "../../shared/ui/read-reveal";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { useNearListEnd } from "../../shared/ui/use-near-list-end";
import { WorkspaceReadRegion } from "../../shared/ui/workspace-read-region";
import { StorageStateBadge } from "./storage-management-presentation";
import type {
  StorageRowItem,
  useStorageInventory,
} from "./use-storage-inventory";
import type { useStorageInventoryReadback } from "./use-storage-inventory-readback";

export function StorageInventoryHeader({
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
      headingLevel={1}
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
  useNearListEnd({
    marker: edge,
    enabled: data.hasMore && !failed && !rebuilding && !rebuildFailed,
    scope: data.nextAfter,
    rootMargin: "0px 0px 600px 0px",
    onNearEnd: onContinue,
  });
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

function StorageInventoryCards({
  items,
  canManage,
  updatedStorageId,
  onView,
  onEdit,
  onAction,
}: {
  readonly items: readonly StorageRowItem[];
  readonly canManage: boolean;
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
    <ul
      className="mf-workspace-card-list mf-workspace-list-surface"
      aria-label="存储清单"
    >
      {items.map((item) => (
        <li
          key={item.id}
          aria-label={`${item.name} · ${item.id}`}
          className={rowHighlightClass(
            "mf-workspace-card-row",
            item.id === updatedStorageId,
          )}
          data-storage-row={item.id}
          data-updated={item.id === updatedStorageId ? "true" : undefined}
        >
          <div className="mf-workspace-card-identity">
            <h3 title={item.name}>{item.name}</h3>
            <code title={item.id}>{item.id}</code>
          </div>
          <div className="mf-workspace-card-state">
            <StorageStateBadge enabled={item.enabled} />
          </div>
          <div className="mf-rules-actions mf-workspace-card-actions">
            <button
              type="button"
              className="mf-card-opening-invoker"
              id={`mf-view-storage-${item.id}`}
              aria-label={`查看 ${item.name}`}
              onClick={() => onView(item.id)}
            >
              查看
            </button>
            <button
              type="button"
              className="mf-card-opening-invoker"
              id={`mf-edit-storage-${item.id}`}
              aria-label={`编辑 ${item.name}`}
              disabled={!canManage}
              title={canManage ? undefined : "当前账号没有管理存储的权限"}
              onClick={() => onEdit(item.id)}
            >
              编辑
            </button>
            {(
              [
                ["copy", "复制"],
                ["toggle", item.enabled ? "停用" : "启用"],
                ["remove", "移除配置"],
              ] as const
            ).map(([action, label]) => (
              <button
                key={action}
                type="button"
                className="mf-card-opening-invoker"
                id={`mf-${action}-storage-${item.id}`}
                aria-label={`${label} ${item.name}`}
                disabled={!canManage}
                title={canManage ? undefined : "当前账号没有管理存储的权限"}
                onClick={(event) => onAction(action, item, event.currentTarget)}
              >
                {label}
              </button>
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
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

export function StorageInventoryList({
  data,
  rows,
  inventory,
  readback,
  refreshing,
  refresh,
  showInventoryReadFailure,
  onView,
  onEdit,
  onAction,
}: Pick<
  ComponentProps<typeof StorageInventoryCards>,
  "onView" | "onEdit" | "onAction"
> & {
  readonly data: StorageInventoryModel | null;
  readonly rows: readonly StorageRowItem[];
  readonly inventory: ReturnType<typeof useStorageInventory>;
  readonly readback: ReturnType<typeof useStorageInventoryReadback>;
  readonly refreshing: boolean;
  readonly refresh: () => void;
  readonly showInventoryReadFailure: boolean;
}) {
  const {
    readbackActive,
    readbackFailed,
    revealWaiting,
    readbackRetry,
    revealedRowId,
  } = readback;
  const showNextPageWait = useReadReveal(
    inventory.isFetchingNextPage && rows.length > 0,
    READ_REVEAL_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
    `${inventory.waitScope}:next:${inventory.pagesLoaded}`,
  );
  return (
    <>
      <WorkspaceReadRegion
        cardList="frame"
        pending={data === null && inventory.pending}
        scope={inventory.waitScope}
        title="正在读取存储清单"
      >
        {data === null ? (
          showInventoryReadFailure ? (
            <StorageInventoryReadFailure
              isFetching={inventory.isFetching}
              onRetry={() => void inventory.refetchInventory()}
            />
          ) : null
        ) : !data.available ? (
          <StorageConfigurationUnavailable
            reason={data.reason}
            isFetching={refreshing}
            onRefresh={refresh}
          />
        ) : readbackActive ? (
          readbackFailed || revealWaiting ? (
            <div className="mf-rules-state" role="status">
              <StatusBanner
                variant={readbackFailed ? "error" : "info"}
                title={readbackFailed ? "清单读取失败" : "正在读回清单"}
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
            <StorageInventoryCards
              items={rows}
              canManage={data.canManage}
              updatedStorageId={null}
              onView={() => {}}
              onEdit={() => {}}
              onAction={() => {}}
            />
          )
        ) : showInventoryReadFailure ? (
          <StorageInventoryReadFailure
            isFetching={inventory.isFetching}
            onRetry={() => void inventory.refetchInventory()}
          />
        ) : rows.length > 0 ? (
          <StorageInventoryCards
            items={rows}
            canManage={data.canManage}
            updatedStorageId={revealedRowId}
            onView={onView}
            onEdit={onEdit}
            onAction={onAction}
          />
        ) : data.total === 0 ? (
          // Only a configuration with no Storage at all offers the Add
          // guidance. A later page emptied by its own removals keeps its
          // return-to-first-page control instead.
          <StatusBanner variant="info" title="没有存储">
            <p>当前 Active 配置中没有存储对象。可以添加一个存储。</p>
          </StatusBanner>
        ) : null}
      </WorkspaceReadRegion>
      {data?.available &&
        !readbackActive &&
        !showInventoryReadFailure &&
        rows.length > 0 && (
          <InventoryContinuation
            data={data}
            failed={inventory.isFetchNextPageError}
            waiting={showNextPageWait}
            rebuilding={inventory.rebuilding}
            rebuildFailed={inventory.rebuildFailed}
            onContinue={inventory.continueInventory}
          />
        )}
    </>
  );
}
