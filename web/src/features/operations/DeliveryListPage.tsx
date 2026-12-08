/**
 * V2 Notification delivery workspace.
 *
 * The durable delivery list is the background of the delivery-detail card.
 * Its status filter lives in the route search and its cursor stays in this
 * mounted page, so opening one delivery and closing it returns to the same
 * filter, page, scroll position and focus. Statuses, attempts, response
 * categories and due times are shown in operator language; delivery bodies,
 * signed headers, secret values and raw exceptions are never published by the
 * API and never appear here.
 *
 * The ordinary list adds no filter toolbar of its own: the design shows the
 * delivery cards directly. A status filter entered through its durable deep
 * link, or a bounded continuation page, adds only the control needed to clear
 * or page that state.
 */

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useAuthToken } from "../../shared/api/auth-context";
import { notificationDeliveriesQueryOptions } from "./notification-query";
import {
  NOTIFICATION_DELIVERY_STATUSES,
  type NotificationDeliveryStatus,
} from "../../entities/operations/notification";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { RefreshControl } from "../../shared/ui/RefreshControl";
import { NotificationWorkspaceHeader } from "./NotificationWorkspaceHeader";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import {
  deliveryLatestResultLabel,
  deliveryStatusLabel,
  formatNotificationTime,
  notificationEventLabel,
} from "./notification-presentation";

function readSafeSearchValue(
  search: Record<string, unknown>,
  key: string,
): string | null {
  const value = search[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function DeliveryListPage() {
  const token = useAuthToken();
  const navigate = useNavigate();
  const searchParams = useSearch({ strict: false }) as Record<string, unknown>;
  const rawStatus = readSafeSearchValue(searchParams, "status");
  // An unknown status filter is read as "all": the backend rejects arbitrary
  // status tokens, so the UI never sends one.
  const statusFilter: NotificationDeliveryStatus | "all" =
    rawStatus !== null &&
    (NOTIFICATION_DELIVERY_STATUSES as readonly string[]).includes(rawStatus)
      ? (rawStatus as NotificationDeliveryStatus)
      : "all";
  const effectiveStatus = statusFilter === "all" ? null : statusFilter;
  const [cursor, setCursor] = useState<string | null>(null);

  const query = useQuery(
    notificationDeliveriesQueryOptions(token, effectiveStatus, cursor),
  );

  return (
    <AuthorizedReadBoundary
      query={query}
      unavailableTitle="通知投递记录暂时不可用"
    >
      {({ data, isFetching, refresh }) => {
        if (data === undefined) {
          return (
            <StatusBanner variant="info" title="正在读取投递记录">
              <p>读取持久的通知投递状态。</p>
            </StatusBanner>
          );
        }
        if (!data.ok) {
          return (
            <StatusBanner variant="error" title={data.failure.title}>
              <p>{data.failure.nextAction}</p>
              <div className="mf-actions">
                <Link
                  className="mf-button mf-button-secondary"
                  to="/operations/notifications"
                >
                  返回通知
                </Link>
                <RefreshControl
                  onRefresh={refresh}
                  refreshing={isFetching}
                  label="重试读取"
                  refreshingLabel="正在重试…"
                />
              </div>
            </StatusBanner>
          );
        }
        const page = data.model;
        const paged = page.previousCursor !== null || page.nextCursor !== null;
        // The ordinary short list carries no toolbar. A status condition and a
        // bounded continuation page are the two states that need one: the first
        // keeps its own switch and clear entry, the second only needs the switch
        // that reaches another condition from this page.
        const showStatusSwitch = statusFilter !== "all" || paged;
        return (
          <div
            className="mf-notifications-page"
            id="notification-deliveries-background"
            tabIndex={-1}
          >
            <NotificationWorkspaceHeader section="deliveries" />
            {showStatusSwitch && (
              <div className="mf-notification-toolbar">
                <div className="mf-notification-toolbar-primary">
                  <label
                    className="mf-notification-filter"
                    htmlFor="delivery-status-filter"
                  >
                    投递状态
                    <select
                      id="delivery-status-filter"
                      value={statusFilter}
                      onChange={(event) => {
                        setCursor(null);
                        const next = event.target.value as
                          NotificationDeliveryStatus | "all";
                        void navigate({
                          to: "/operations/notifications/deliveries",
                          search: next === "all" ? {} : { status: next },
                        });
                      }}
                    >
                      <option value="all">全部状态</option>
                      {NOTIFICATION_DELIVERY_STATUSES.map((status) => (
                        <option key={status} value={status}>
                          {deliveryStatusLabel(status)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {statusFilter !== "all" && (
                    <button
                      type="button"
                      className="mf-button mf-button-secondary"
                      onClick={() => {
                        setCursor(null);
                        void navigate({
                          to: "/operations/notifications/deliveries",
                          search: {},
                        });
                      }}
                    >
                      清除筛选
                    </button>
                  )}
                </div>
              </div>
            )}

            <section
              className="mf-notification-list-section"
              aria-label="投递记录"
            >
              {page.items.length === 0 ? (
                <div className="mf-notification-empty">
                  <p>暂无投递记录。</p>
                </div>
              ) : (
                <ul className="mf-notification-cards">
                  {page.items.map((item) => {
                    const latestResult = deliveryLatestResultLabel(
                      item.responseStatus,
                      item.failureCategory,
                    );
                    const failed =
                      item.failureCategory !== null &&
                      item.failureCategory !== `http_${item.responseStatus}`;
                    return (
                      <li
                        className="mf-notification-list-card"
                        key={item.deliveryId}
                        tabIndex={-1}
                        id={`notification-delivery-${item.deliveryId}`}
                      >
                        <div className="mf-notification-list-info">
                          <div className="mf-notification-card-head">
                            <div className="mf-notification-id-row">
                              <strong className="mf-notification-webhook-name">
                                {notificationEventLabel(item.eventType)}
                              </strong>
                              <span
                                className={
                                  item.status === "dead-letter"
                                    ? "mf-notification-badge mf-notification-badge-danger"
                                    : item.status === "delivered"
                                      ? "mf-notification-badge mf-notification-badge-active"
                                      : "mf-notification-badge"
                                }
                              >
                                {deliveryStatusLabel(item.status)}
                              </span>
                            </div>
                          </div>
                          <p className="mf-notification-events">
                            {item.webhookId} ·{" "}
                            {formatNotificationTime(item.updatedAt)} · 尝试{" "}
                            {item.attempts} 次
                          </p>
                          {latestResult !== null && (
                            <p className="mf-notification-events">
                              <span
                                className={
                                  failed
                                    ? "mf-notification-event mf-notification-event-danger"
                                    : "mf-notification-event"
                                }
                              >
                                {latestResult}
                              </span>
                            </p>
                          )}
                        </div>
                        <div className="mf-notification-actions">
                          <Link
                            className="mf-button mf-button-secondary mf-card-opening-invoker"
                            id={`notification-delivery-view-${item.deliveryId}`}
                            to="/operations/notifications/deliveries/$deliveryId"
                            params={{ deliveryId: item.deliveryId }}
                            search={(previous) => ({
                              ...previous,
                              ...(statusFilter === "all"
                                ? {}
                                : { status: statusFilter }),
                            })}
                          >
                            查看投递
                          </Link>
                        </div>
                        <details className="mf-notification-diagnostics">
                          <summary>诊断信息</summary>
                          <dl>
                            <dt>投递标识</dt>
                            <dd>{item.deliveryId}</dd>
                            <dt>Webhook</dt>
                            <dd>{item.webhookId}</dd>
                            <dt>事件标识</dt>
                            <dd>
                              {item.eventType}（{item.eventId}）
                            </dd>
                            <dt>上次更新</dt>
                            <dd>{item.updatedAt}</dd>
                            <dt>下次自动尝试</dt>
                            <dd>{item.nextAttemptAt}</dd>
                            <dt>失败类别</dt>
                            <dd>{item.failureCategory ?? "无"}</dd>
                          </dl>
                        </details>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {paged && (
              <div className="mf-notification-pagination">
                <button
                  type="button"
                  className="mf-button mf-button-secondary"
                  disabled={page.previousCursor === null || isFetching}
                  onClick={() => setCursor(page.previousCursor)}
                >
                  上一页
                </button>
                <button
                  type="button"
                  className="mf-button mf-button-secondary"
                  disabled={page.nextCursor === null || isFetching}
                  onClick={() => setCursor(page.nextCursor)}
                >
                  下一页
                </button>
              </div>
            )}
          </div>
        );
      }}
    </AuthorizedReadBoundary>
  );
}
