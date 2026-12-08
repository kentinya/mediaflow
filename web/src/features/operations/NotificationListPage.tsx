/**
 * V2 Notification definitions workspace.
 *
 * The inventory reads the backend's bounded definitions page: the exact
 * immutable Active identity and one bounded published Webhook document per
 * definition with deployment-owned secret readiness (never a secret value) and
 * backend-advertised actions.
 *
 * The page is always the background of the Notification cards: creating,
 * viewing and editing open over this list, so the route/browser-back journey
 * preserves its filter, scroll and focus. The ordinary state carries no refresh
 * or filter toolbar: the list is read when it is entered and after a command
 * whose card already shows the read-back.
 */

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useAuthToken } from "../../shared/api/auth-context";
import {
  notificationListQueryKey,
  notificationListQueryOptions,
} from "./notification-query";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { RefreshControl } from "../../shared/ui/RefreshControl";
import { NotificationWorkspaceHeader } from "./NotificationWorkspaceHeader";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { useReadReveal } from "../../shared/ui/read-reveal";
import {
  notificationEventLabel,
  notificationReasonLabel,
  secretReadinessDetail,
  secretReadinessLabel,
} from "./notification-presentation";
import {
  notificationFormNotice,
  orderNotificationRows,
  readNotificationFormOutcome,
} from "./notification-form-result";

export function NotificationListPage() {
  const token = useAuthToken();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const outcome = readNotificationFormOutcome(location.state);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [placedAfter, setPlacedAfter] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    readonly sequence: number;
    readonly message: string;
    readonly tone: "status" | "warning" | "error";
  } | null>(null);
  const toastSequence = useRef(0);
  const presentedOutcome = useRef<unknown>(null);

  const query = useQuery(notificationListQueryOptions(token));
  // A fast or cached read presents the inventory directly instead of swapping
  // a short loading banner for the whole page.
  const showLoadingWait = useReadReveal(
    query.data === undefined && !query.isError,
  );

  // A settled form leaves one bounded outcome behind: a short notice in the
  // operator's words and the row it really named. The list itself is the
  // authoritative read after the command, so the notice waits for the row to
  // arrive rather than being derived from the form.
  useEffect(() => {
    if (outcome === null) return;
    if (presentedOutcome.current === location.state) return;
    presentedOutcome.current = location.state;
    const notice = notificationFormNotice(outcome);
    setToast({
      sequence: ++toastSequence.current,
      message: notice.message,
      tone: notice.tone,
    });
    setHighlighted(notice.mark);
    setPlacedAfter(notice.after);
    void queryClient.invalidateQueries({
      queryKey: [notificationListQueryKey],
    });
    void navigate({
      to: "/operations/notifications",
      search: {},
      state: {} as never,
      replace: true,
    });
  }, [location.state, navigate, outcome, queryClient]);

  // The row mark and the notice are both bounded: they name one outcome and
  // drop away, so a later reconnect never re-presents an old receipt.
  useEffect(() => {
    if (highlighted === null) return undefined;
    const element = document.getElementById(
      `notification-definition-${highlighted}`,
    );
    element?.scrollIntoView?.({ block: "nearest" });
    const timer = window.setTimeout(() => setHighlighted(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [highlighted]);
  useEffect(() => {
    if (toast === null) return undefined;
    const timer = window.setTimeout(() => setToast(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // The one settled notice belongs to the command, not to the inventory read:
  // a failed read-back keeps it and labels the list as its last successful read
  // instead of erasing a known publication result.
  const notice =
    toast === null ? null : (
      <div
        className="mf-notification-outcome"
        data-tone={toast.tone}
        role={toast.tone === "status" ? "status" : "alert"}
      >
        <span className="mf-notification-outcome-mark" aria-hidden="true">
          {toast.tone === "status" ? "✓" : "!"}
        </span>
        <p>{toast.message}</p>
        <button
          type="button"
          className="mf-notification-outcome-close"
          aria-label="关闭提示"
          onClick={() => setToast(null)}
        >
          ×
        </button>
      </div>
    );

  return (
    <AuthorizedReadBoundary query={query} unavailableTitle="通知定义暂时不可用">
      {({ data, isFetching, refresh }) => {
        if (data === undefined) {
          if (!showLoadingWait && notice === null) return null;
          return (
            <>
              {notice}
              {showLoadingWait && (
                <StatusBanner variant="info" title="正在读取通知定义">
                  <p>读取当前已生效的 Webhook 定义。</p>
                </StatusBanner>
              )}
            </>
          );
        }
        if (!data.ok) {
          return (
            <>
              {notice}
              <StatusBanner variant="error" title={data.failure.title}>
                <p>{data.failure.nextAction}</p>
                <div className="mf-actions">
                  <Link
                    className="mf-button mf-button-secondary"
                    to="/operations"
                  >
                    返回运维总览
                  </Link>
                  <RefreshControl
                    onRefresh={refresh}
                    refreshing={isFetching}
                    label="重试读取"
                    refreshingLabel="正在重试…"
                  />
                </div>
              </StatusBanner>
            </>
          );
        }
        const page = data.model;
        const create = page.actions.create;
        return (
          <div
            className="mf-notifications-page"
            id="notification-definitions-background"
            tabIndex={-1}
          >
            {notice}
            <NotificationWorkspaceHeader section="webhooks">
              {create.available && (
                <Link
                  className="mf-button mf-button-primary mf-card-opening-invoker"
                  id="notification-create-entry"
                  to="/operations/notifications/webhooks/new"
                >
                  新建 Webhook
                </Link>
              )}
            </NotificationWorkspaceHeader>
            {!create.available && create.reason !== null && (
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
              {page.items.length === 0 ? (
                <div className="mf-notification-empty">
                  <p>还没有 Webhook 定义。</p>
                </div>
              ) : (
                <ul className="mf-notification-cards">
                  {orderNotificationRows(
                    page.items,
                    highlighted,
                    placedAfter,
                    (item) => item.document.id,
                  ).map((item) => {
                    const document = item.document;
                    const entryId = `notification-definition-${document.id}`;
                    return (
                      <li
                        className={
                          highlighted === document.id
                            ? "mf-notification-list-card mf-automation-row-created"
                            : "mf-notification-list-card"
                        }
                        key={document.id}
                        tabIndex={-1}
                        id={entryId}
                      >
                        <div className="mf-notification-list-info">
                          <div className="mf-notification-card-head">
                            <div className="mf-notification-id-row">
                              <strong className="mf-notification-webhook-name">
                                {document.id}
                              </strong>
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
                          </div>
                          <p
                            className="mf-notification-endpoint"
                            title={document.url}
                          >
                            {document.url}
                          </p>
                          <p className="mf-notification-events">
                            {document.events.map((event) => (
                              <span
                                className="mf-notification-event"
                                key={event}
                              >
                                {notificationEventLabel(event)}
                              </span>
                            ))}
                          </p>
                          {document.validationError !== null && (
                            <p className="mf-notification-card-error">
                              {document.validationError}
                            </p>
                          )}
                        </div>
                        <div
                          className="mf-notification-actions"
                          role="group"
                          aria-label={`${document.id} 的操作`}
                        >
                          <Link
                            className="mf-button mf-button-secondary mf-card-opening-invoker"
                            id={`notification-view-${document.id}`}
                            to="/operations/notifications/webhooks/$webhookId"
                            params={{ webhookId: document.id }}
                          >
                            查看定义
                          </Link>
                          {item.actions.edit.available ? (
                            <Link
                              className="mf-button mf-button-secondary mf-card-opening-invoker"
                              id={`notification-edit-${document.id}`}
                              to="/operations/notifications/editor/$webhookId"
                              params={{ webhookId: document.id }}
                            >
                              编辑定义
                            </Link>
                          ) : (
                            <button
                              type="button"
                              className="mf-button mf-button-secondary"
                              disabled
                              title={notificationReasonLabel(
                                item.actions.edit.reason,
                                "当前没有可编辑的定义",
                              )}
                            >
                              编辑定义（不可用）
                            </button>
                          )}
                          {item.actions.copy.available ? (
                            <Link
                              className="mf-button mf-button-secondary mf-card-opening-invoker"
                              id={`notification-copy-${document.id}`}
                              to="/operations/notifications/copy/$webhookId"
                              params={{ webhookId: document.id }}
                            >
                              复制
                            </Link>
                          ) : (
                            <button
                              type="button"
                              className="mf-button mf-button-secondary"
                              disabled
                              title={notificationReasonLabel(
                                item.actions.copy.reason,
                                "当前没有可复制的定义",
                              )}
                            >
                              复制（不可用）
                            </button>
                          )}
                        </div>
                        <details className="mf-notification-diagnostics">
                          <summary>诊断信息</summary>
                          <dl>
                            <dt>事件标识</dt>
                            <dd>{document.events.join(", ")}</dd>
                            <dt>密钥引用</dt>
                            <dd>
                              {secretReadinessDetail(document.secretReadiness)}
                            </dd>
                            <dt>密钥就绪状态</dt>
                            <dd>
                              {secretReadinessLabel(document.secretReadiness)}
                            </dd>
                            <dt>已生效修订</dt>
                            <dd>
                              {item.activeConfiguration === null
                                ? "无"
                                : `${item.activeConfiguration.revisionId} · 版本 ${item.activeConfiguration.version}`}
                            </dd>
                            <dt>投递边界</dt>
                            <dd>
                              超时 {document.timeoutSeconds} 秒 · 最大尝试{" "}
                              {document.maxAttempts} 次 · 重试{" "}
                              {document.baseRetrySeconds}–
                              {document.maxRetrySeconds} 秒
                            </dd>
                          </dl>
                        </details>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
            {page.truncated && (
              <p className="mf-dashboard-meta">
                仅显示前 {page.items.length} 条 Webhook。
              </p>
            )}
          </div>
        );
      }}
    </AuthorizedReadBoundary>
  );
}
