import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  useLocation,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { useAuthToken } from "../../shared/api/auth-context";
import { ApiReadError } from "../../shared/api/api-errors";
import {
  notificationDeliveriesQueryKey,
  notificationDeliveriesQueryOptions,
} from "./notification-query";
import {
  NOTIFICATION_DELIVERY_STATUSES,
  type NotificationDeliveriesPage,
  type NotificationDeliveryStatus,
} from "../../entities/operations/notification";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { RefreshControl } from "../../shared/ui/RefreshControl";
import { NotificationWorkspaceHeader } from "./NotificationWorkspaceHeader";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { NotificationShortNotice } from "./NotificationShortNotice";
import {
  deliveryLatestResultLabel,
  deliveryStatusLabel,
  formatNotificationTime,
  notificationEventLabel,
} from "./notification-presentation";
import {
  readDeliveryRecoveryOutcome,
  type DeliveryRecoveryOutcome,
} from "./delivery-recovery";

function useRetainedDeliveries(
  value: NotificationDeliveriesPage | null,
  subject: string,
): NotificationDeliveriesPage | null {
  const [retained, setRetained] = useState<{
    readonly subject: string;
    readonly value: NotificationDeliveriesPage | null;
  }>({ subject, value: null });
  const current = retained.subject === subject ? retained.value : null;
  if (
    value !== null &&
    (retained.subject !== subject || retained.value !== value)
  ) {
    setRetained({ subject, value });
  }
  return value ?? current;
}

function readSafeSearchValue(
  search: Record<string, unknown>,
  key: string,
): string | null {
  const value = search[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readbackStatement(outcome: DeliveryRecoveryOutcome): string {
  return outcome.action === "timeout"
    ? `本次恢复未确认：${outcome.message}`
    : `本次恢复已确认：${outcome.message}`;
}

export function DeliveryListPage() {
  const token = useAuthToken();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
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
  const livePage =
    !query.isError && query.data?.ok === true ? query.data.model : null;
  const retainedSubject = `${effectiveStatus ?? "all"}:${cursor ?? ""}`;
  const page = useRetainedDeliveries(livePage, retainedSubject);
  const authorityError =
    query.error instanceof ApiReadError &&
    (query.error.category === "unauthorized" ||
      query.error.category === "forbidden");
  const stale = page !== null && livePage === null && !authorityError;

  const [recoveryOutcome, setRecoveryOutcome] =
    useState<DeliveryRecoveryOutcome | null>(null);
  const [readback, setReadback] = useState<{
    readonly outcome: DeliveryRecoveryOutcome;
    readonly subject: string;
    readonly dataUpdatedAt: number;
  } | null>(null);
  const activeReadback =
    readback !== null && readback.subject === retainedSubject ? readback : null;
  const [focusAfterRead, setFocusAfterRead] = useState<{
    readonly subject: string;
    readonly deliveryId: string;
    readonly index: number;
  } | null>(null);
  const presentedState = useRef<unknown>(null);
  const readbackFetching = useRef(false);
  const focusGeneration = useRef(0);
  const automaticFallbackSubject = useRef<string | null>(null);
  const cancelFocusAfterRead = () => {
    focusGeneration.current += 1;
    automaticFallbackSubject.current = null;
    setFocusAfterRead(null);
  };

  useEffect(() => {
    if (automaticFallbackSubject.current === retainedSubject) {
      // The empty last page fell back to this condition's first page as part
      // of the same recovery. Its focus continues on that page.
      automaticFallbackSubject.current = null;
      return;
    }
    // A filter or page change is a new list decision. It ends any readback
    // focus the previous list had pending, including one whose response has
    // not arrived yet.
    focusGeneration.current += 1;
    setFocusAfterRead(null);
  }, [retainedSubject]);

  useEffect(() => {
    const outcome = readDeliveryRecoveryOutcome(location.state);
    if (outcome === null || presentedState.current === location.state) return;
    presentedState.current = location.state;
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>(
        ".mf-notification-list-section .mf-notification-list-card",
      ),
    );
    const row = document.getElementById(
      `notification-delivery-${outcome.deliveryId}`,
    );
    const index = row === null ? 0 : Math.max(0, rows.indexOf(row));
    const subject = retainedSubject;
    const generation = focusGeneration.current;
    setRecoveryOutcome(outcome);
    setReadback({
      outcome,
      subject,
      dataUpdatedAt: query.dataUpdatedAt,
    });
    readbackFetching.current = false;
    void queryClient
      .invalidateQueries({ queryKey: [notificationDeliveriesQueryKey] })
      .finally(() => {
        if (focusGeneration.current !== generation) return;
        setFocusAfterRead({
          subject,
          deliveryId: outcome.deliveryId,
          index,
        });
      });
    void navigate({
      to: "/operations/notifications/deliveries",
      search: effectiveStatus === null ? {} : { status: effectiveStatus },
      state: {} as never,
      replace: true,
    });
  }, [
    effectiveStatus,
    location.state,
    navigate,
    query.dataUpdatedAt,
    queryClient,
    retainedSubject,
  ]);

  useEffect(() => {
    if (readback === null) return;
    if (readback.subject !== retainedSubject) {
      // A filter or page change is its own read; the previous recovery result
      // no longer describes this list's state.
      readbackFetching.current = false;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setReadback(null);
      return;
    }
    if (query.isFetching) {
      readbackFetching.current = true;
      return;
    }
    if (
      livePage !== null &&
      (readbackFetching.current ||
        query.dataUpdatedAt !== readback.dataUpdatedAt)
    ) {
      readbackFetching.current = false;
      setReadback(null);
    }
  }, [
    livePage,
    query.dataUpdatedAt,
    query.isFetching,
    readback,
    retainedSubject,
  ]);

  useEffect(() => {
    if (recoveryOutcome === null) return undefined;
    const timer = window.setTimeout(() => setRecoveryOutcome(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [recoveryOutcome]);

  useEffect(() => {
    if (focusAfterRead === null) return;
    if (focusAfterRead.subject !== retainedSubject) {
      // The list this focus belongs to is no longer the visible one. Nothing
      // from its readback may move the current list's focus or cursor.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFocusAfterRead(null);
      return;
    }
    if (query.isFetching || livePage === null) {
      return;
    }
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>(
        ".mf-notification-list-section .mf-notification-list-card",
      ),
    );
    if (rows.length === 0 && cursor !== null) {
      // The recovered row left the last page of this condition. A bounded
      // page that no longer exists falls back to this condition's first page,
      // and this same recovery keeps its focus for that page's readback.
      const fallbackSubject = `${effectiveStatus ?? "all"}:`;
      automaticFallbackSubject.current = fallbackSubject;
      setFocusAfterRead({
        subject: fallbackSubject,
        deliveryId: focusAfterRead.deliveryId,
        index: 0,
      });
      setCursor(null);
      return;
    }
    setFocusAfterRead(null);
    const direct = document.getElementById(
      `notification-delivery-${focusAfterRead.deliveryId}`,
    );
    const order = [
      ...(direct !== null && rows.includes(direct) ? [direct] : []),
      ...rows.slice(focusAfterRead.index),
      ...rows.slice(0, focusAfterRead.index).reverse(),
    ];
    const target = order.find((row) =>
      row.querySelector("[id^='notification-delivery-view-']"),
    );
    if (target !== undefined) {
      target
        .querySelector<HTMLElement>("[id^='notification-delivery-view-']")
        ?.focus({ preventScroll: true });
      return;
    }
    document
      .getElementById("notification-deliveries-background")
      ?.focus({ preventScroll: true });
  }, [
    cursor,
    effectiveStatus,
    focusAfterRead,
    livePage,
    query.isFetching,
    retainedSubject,
  ]);

  return (
    <>
      {recoveryOutcome !== null && (
        <NotificationShortNotice
          message={recoveryOutcome.message}
          tone={recoveryOutcome.tone}
        />
      )}
      <AuthorizedReadBoundary
        query={stale ? { ...query, isError: false } : query}
        unavailableTitle="通知投递记录暂时不可用"
      >
        {({ data, isFetching, refresh }) => {
          if (page === null && data === undefined) {
            return (
              <StatusBanner variant="info" title="正在读取投递记录">
                <p>读取持久的通知投递状态。</p>
              </StatusBanner>
            );
          }
          if (page === null && data?.ok === false) {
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
          if (page === null) return null;
          const paged =
            page.previousCursor !== null || page.nextCursor !== null;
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
              {activeReadback !== null && query.isFetching && !stale && (
                <StatusBanner variant="info" title="正在读回清单">
                  <p>{readbackStatement(activeReadback.outcome)}</p>
                  <p>
                    正在读取恢复后的投递记录；下面是上次读取的清单，不是当前状态。
                  </p>
                </StatusBanner>
              )}
              {stale && (
                <StatusBanner variant="warning" title="清单读取失败 · 上次读取">
                  {activeReadback !== null && (
                    <p>{readbackStatement(activeReadback.outcome)}</p>
                  )}
                  <p>显示的是上次成功读取的投递记录，不是当前状态。</p>
                  <RefreshControl
                    onRefresh={refresh}
                    refreshing={isFetching}
                    label="重试读取"
                    refreshingLabel="正在重试…"
                  />
                </StatusBanner>
              )}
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
                          cancelFocusAfterRead();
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
                          cancelFocusAfterRead();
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
                    onClick={() => {
                      cancelFocusAfterRead();
                      setCursor(page.previousCursor);
                    }}
                  >
                    上一页
                  </button>
                  <button
                    type="button"
                    className="mf-button mf-button-secondary"
                    disabled={page.nextCursor === null || isFetching}
                    onClick={() => {
                      cancelFocusAfterRead();
                      setCursor(page.nextCursor);
                    }}
                  >
                    下一页
                  </button>
                </div>
              )}
            </div>
          );
        }}
      </AuthorizedReadBoundary>
    </>
  );
}
