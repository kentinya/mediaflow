import { useRef } from "react";
import { Link } from "@tanstack/react-router";
import { AuthorizedReadBoundary } from "../../../shared/auth/AuthorizedReadBoundary";
import { Button } from "../../../shared/ui/Button";
import { RefreshControl } from "../../../shared/ui/RefreshControl";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { WorkspaceReadRegion } from "../../../shared/ui/workspace-read-region";
import { useNearListEnd } from "../../../shared/ui/use-near-list-end";
import { rowHighlightClass } from "../../../shared/ui/inventory-row-feedback";
import type {
  NotificationDefinitionsPage,
  WebhookDefinitionModel,
} from "../../../entities/operations/notification";
import {
  NotificationWorkspaceHeader,
  type useNotificationTabSwitch,
} from "./NotificationWorkspaceHeader";
import { notificationReasonLabel } from "./notification-presentation";
import type { NotificationListActionKind } from "./NotificationActionConfirmation";
import type { useNotificationListCards } from "./use-notification-list-cards";
import type { useNotificationDefinitions } from "./use-notification-definitions";
import type { useNotificationListReadback } from "./use-notification-list-readback";

type NotificationDefinitionEntries = Pick<
  ReturnType<typeof useNotificationListCards>,
  "openCard" | "openAction"
>;

function NotificationListContinuation({
  hasMore,
  nextAfter,
  failed,
  waiting,
  onContinue,
}: {
  readonly hasMore: boolean;
  readonly nextAfter: string | null;
  readonly failed: boolean;
  readonly waiting: boolean;
  readonly onContinue: () => void;
}) {
  const edge = useRef<HTMLDivElement | null>(null);
  useNearListEnd({
    marker: edge,
    enabled: hasMore && !failed && !waiting,
    scope: nextAfter,
    rootMargin: "0px 0px 600px 0px",
    onNearEnd: onContinue,
  });
  if (!hasMore) return null;
  return (
    <div
      className="mf-notification-continuation"
      role="status"
      aria-live="polite"
    >
      {failed ? (
        <>
          <p>后续定义读取失败，已读取的定义仍可查看。</p>
          <Button type="button" variant="secondary" onClick={onContinue}>
            重新加载
          </Button>
        </>
      ) : waiting ? (
        <p className="mf-wait-reveal">正在加载更多定义。</p>
      ) : null}
      <div
        ref={edge}
        className="mf-notification-continuation-edge"
        aria-hidden="true"
      />
    </div>
  );
}

interface NotificationDefinitionsListProps extends NotificationDefinitionEntries {
  readonly token: string | null;
  readonly tabs: ReturnType<typeof useNotificationTabSwitch>;
  readonly inventory: ReturnType<typeof useNotificationDefinitions>;
  readonly readback: ReturnType<typeof useNotificationListReadback>["view"];
}

export function NotificationDefinitionsList({
  token,
  tabs,
  inventory: {
    query,
    firstRead,
    livePage,
    authorityError,
    rebuildingActive,
    rebuildFailed,
    continueInventory,
  },
  readback: {
    page,
    rows,
    isHighlighted,
    holdingPage,
    hasReadback,
    readbackVisible,
    readbackFailed,
    readbackBehind,
    detailFailed,
    blockRetainedRows,
    readbackRetry,
  },
  openCard,
  openAction,
}: NotificationDefinitionsListProps) {
  const stale =
    !holdingPage &&
    page !== null &&
    livePage === null &&
    !authorityError &&
    !rebuildingActive &&
    !rebuildFailed;
  const loadingWaitScope = `notifications:${token ?? ""}`;
  const disabledCreate = (
    <button
      type="button"
      className="mf-button mf-button-primary mf-card-opening-invoker"
      id="notification-create-entry"
      disabled
      title="无法确认添加资格，请重新读取当前清单。"
    >
      新建 Webhook
    </button>
  );
  return (
    <AuthorizedReadBoundary
      query={
        (stale ||
          (query.isFetchNextPageError && !authorityError) ||
          rebuildingActive) &&
        !authorityError
          ? { ...query, isError: false }
          : query
      }
      unavailableTitle="通知定义暂时不可用"
    >
      {({ isFetching, refresh }) => {
        const create = page === null ? null : page.actions.create;
        return (
          <div
            className="mf-notifications-page"
            id="notification-definitions-background"
            tabIndex={-1}
            onClickCapture={
              blockRetainedRows
                ? (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }
                : undefined
            }
            onKeyDownCapture={
              blockRetainedRows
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
            <NotificationWorkspaceHeader section="webhooks" tabs={tabs}>
              {stale || (page === null && firstRead?.ok === false) ? (
                disabledCreate
              ) : create?.available ? (
                <button
                  type="button"
                  className="mf-button mf-button-primary mf-card-opening-invoker"
                  id="notification-create-entry"
                  onClick={(event) => {
                    openCard("new", undefined, event.currentTarget);
                  }}
                >
                  新建 Webhook
                </button>
              ) : null}
            </NotificationWorkspaceHeader>
            <WorkspaceReadRegion
              tabWaiting={tabs.waiting !== null}
              pending={
                page === null && firstRead?.ok !== false && !query.isError
              }
              scope={loadingWaitScope}
              cardList="placeholder"
              title="正在读取通知定义"
              description="读取当前已生效的 Webhook 定义。"
            >
              {page === null && firstRead === undefined ? null : page ===
                  null &&
                firstRead !== undefined &&
                !firstRead.ok ? (
                <>
                  <StatusBanner variant="error" title={firstRead.failure.title}>
                    <p>{firstRead.failure.nextAction}</p>
                    <div className="mf-actions">
                      <Link
                        className="mf-button mf-button-secondary"
                        to="/operations"
                      >
                        返回运维总览
                      </Link>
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
                </>
              ) : stale && !hasReadback ? (
                <>
                  <StatusBanner variant="error" title="清单读取失败">
                    <p>当前清单没有读回，下面不再展示上次读到的卡片。</p>
                    <div className="mf-actions">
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
                </>
              ) : page === null ? null : (
                <>
                  {!readbackVisible && detailFailed && (
                    <StatusBanner
                      variant="warning"
                      title="未能核对保存后的定义"
                    >
                      <RefreshControl
                        onRefresh={refresh}
                        refreshing={isFetching}
                        label="重新读取"
                        refreshingLabel="正在重新读取…"
                      />
                    </StatusBanner>
                  )}
                  {!stale &&
                    create !== null &&
                    !create.available &&
                    create.reason !== null && (
                      <p className="mf-notification-inline-reason">
                        {notificationReasonLabel(
                          create.reason,
                          "当前不能新建 Webhook；请先处理权限或完成配置初始化。",
                        )}
                      </p>
                    )}

                  <section
                    className="mf-notification-list-section"
                    aria-label="Webhook"
                  >
                    {readbackVisible && hasReadback ? (
                      <div className="mf-notification-readback" role="status">
                        <StatusBanner
                          variant={
                            readbackFailed
                              ? readbackBehind
                                ? "warning"
                                : "error"
                              : "info"
                          }
                          title={
                            readbackFailed
                              ? readbackBehind
                                ? "清单尚未更新"
                                : "清单读取失败"
                              : "正在读回清单"
                          }
                        >
                          <p>
                            {readbackFailed
                              ? readbackBehind
                                ? "读取到的仍是较早的生效配置，不能定位本次结果。"
                                : "本次操作结果已确认；当前清单没有读回，下面的旧清单不再展示。"
                              : "正在读取本次操作后的当前定义。"}
                          </p>
                          {readbackFailed && (
                            <div className="mf-actions">
                              <Button
                                type="button"
                                variant="secondary"
                                onClick={readbackRetry}
                              >
                                重新读取
                              </Button>
                            </div>
                          )}
                        </StatusBanner>
                      </div>
                    ) : page.items.length === 0 ? (
                      <div className="mf-notification-empty">
                        <p>还没有 Webhook 定义。</p>
                      </div>
                    ) : (
                      <ul
                        className="mf-workspace-card-list mf-workspace-list-surface"
                        aria-label="Webhook 清单"
                      >
                        {rows.map((item, rowIndex) => (
                          <NotificationDefinitionRow
                            key={item.document.id}
                            item={item}
                            active={page.activeConfiguration}
                            rowIndex={rowIndex}
                            stale={stale}
                            highlighted={isHighlighted(item)}
                            openCard={openCard}
                            openAction={openAction}
                          />
                        ))}
                      </ul>
                    )}
                    {!readbackVisible && !stale && (
                      <NotificationListContinuation
                        hasMore={
                          page.hasMore || rebuildingActive || rebuildFailed
                        }
                        nextAfter={page.nextAfter}
                        failed={query.isFetchNextPageError || rebuildFailed}
                        waiting={
                          query.isFetchingNextPage ||
                          (rebuildingActive && !rebuildFailed)
                        }
                        onContinue={continueInventory}
                      />
                    )}
                  </section>
                </>
              )}
            </WorkspaceReadRegion>
          </div>
        );
      }}
    </AuthorizedReadBoundary>
  );
}

interface NotificationDefinitionRowProps extends NotificationDefinitionEntries {
  readonly item: WebhookDefinitionModel;
  readonly active: NotificationDefinitionsPage["activeConfiguration"];
  readonly rowIndex: number;
  readonly stale: boolean;
  readonly highlighted: boolean;
}

function NotificationDefinitionRow({
  item,
  active,
  rowIndex,
  stale,
  highlighted,
  openCard,
  openAction,
}: NotificationDefinitionRowProps) {
  const document = item.document;
  const entryId = `notification-definition-${document.id}`;
  const toggleAction = document.enabled ? "disable" : "enable";
  const toggleProjection =
    toggleAction === "enable" ? item.actions.enable : item.actions.disable;

  const actionBaseline = item.activeConfiguration ?? active;
  const actionable =
    !stale && actionBaseline !== null && actionBaseline !== undefined;
  const requestAction = (action: NotificationListActionKind) => {
    if (!actionable || actionBaseline === null) return;
    openAction(
      {
        action,
        webhookId: document.id,
        url: document.url,
        enabled: document.enabled,
        revisionId: actionBaseline.revisionId,
        version: actionBaseline.version,
      },
      rowIndex,
    );
  };
  return (
    <li
      className={rowHighlightClass("mf-workspace-card-row", highlighted)}
      tabIndex={-1}
      data-updated={highlighted ? "true" : undefined}
      data-webhook-row={document.id}
      id={entryId}
    >
      <div className="mf-workspace-card-identity">
        <h3 title={document.id}>{document.id}</h3>
      </div>
      <div className="mf-workspace-card-state">
        <span
          className={
            document.enabled
              ? "mf-notification-badge mf-notification-badge-active"
              : "mf-notification-badge"
          }
        >
          {document.enabled ? "已启用" : "已停用"}
        </span>
        {!document.structuralValid && (
          <span className="mf-notification-badge mf-notification-badge-danger">
            定义无效
          </span>
        )}
      </div>
      {!stale && (
        <div
          className="mf-rules-actions mf-workspace-card-actions"
          role="group"
          aria-label={`${document.id} 的操作`}
        >
          <button
            type="button"
            className="mf-card-opening-invoker"
            id={`notification-view-${document.id}`}
            onClick={(event) => {
              openCard("view", document.id, event.currentTarget);
            }}
          >
            查看定义
          </button>
          {item.actions.edit.available ? (
            <button
              type="button"
              className="mf-card-opening-invoker"
              id={`notification-edit-${document.id}`}
              onClick={(event) => {
                openCard("edit", document.id, event.currentTarget);
              }}
            >
              编辑定义
            </button>
          ) : (
            <button
              type="button"
              disabled
              title={notificationReasonLabel(
                item.actions.edit.reason,
                "当前没有可编辑的定义",
              )}
            >
              编辑定义（不可用）
            </button>
          )}
          {item.actions.test.available && actionable ? (
            <button
              type="button"
              id={`notification-test-${document.id}`}
              onClick={() => requestAction("test")}
            >
              发送测试
            </button>
          ) : (
            <button
              type="button"
              disabled
              title={
                actionable
                  ? notificationReasonLabel(
                      item.actions.test.reason,
                      "当前不能发送签名测试",
                    )
                  : "当前清单没有已生效配置，无法发送测试"
              }
            >
              发送测试（不可用）
            </button>
          )}
          {item.actions.copy.available ? (
            <button
              type="button"
              className="mf-card-opening-invoker"
              id={`notification-copy-${document.id}`}
              onClick={(event) => {
                openCard("copy", document.id, event.currentTarget);
              }}
            >
              复制
            </button>
          ) : (
            <button
              type="button"
              disabled
              title={notificationReasonLabel(
                item.actions.copy.reason,
                "当前没有可复制的定义",
              )}
            >
              复制（不可用）
            </button>
          )}
          {toggleProjection.available && actionable ? (
            <button
              type="button"
              id={`notification-${toggleAction}-${document.id}`}
              onClick={() => requestAction(toggleAction)}
            >
              {toggleAction === "enable" ? "启用" : "停用"}
            </button>
          ) : (
            <button
              type="button"
              disabled
              title={
                actionable
                  ? notificationReasonLabel(
                      toggleProjection.reason,
                      "当前不能更改这个定义的启用状态",
                    )
                  : "当前清单没有已生效配置，无法更改启用状态"
              }
            >
              {toggleAction === "enable" ? "启用（不可用）" : "停用（不可用）"}
            </button>
          )}
          {item.actions.delete.available && actionable ? (
            <button
              type="button"
              id={`notification-delete-${document.id}`}
              onClick={() => requestAction("delete")}
            >
              删除
            </button>
          ) : (
            <button
              type="button"
              disabled
              title={
                actionable
                  ? notificationReasonLabel(
                      item.actions.delete.reason,
                      "当前不能删除这个定义",
                    )
                  : "当前清单没有已生效配置，无法删除定义"
              }
            >
              删除（不可用）
            </button>
          )}
        </div>
      )}
    </li>
  );
}
