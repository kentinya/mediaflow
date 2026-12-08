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
import { createPortal } from "react-dom";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { fetchNotificationDefinition } from "../../shared/api/api-client";
import { ApiReadError } from "../../shared/api/api-errors";
import { useAuthToken } from "../../shared/api/auth-context";
import {
  notificationListQueryKey,
  notificationListQueryOptions,
} from "./notification-query";
import {
  AuthorizedReadBoundary,
  useAuthorizedReadAuthorityRecovery,
} from "../../shared/auth/AuthorizedReadBoundary";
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
  type NotificationFormOutcome,
} from "./notification-form-result";

import { useLastSuccessfulRead } from "./notification-card";

type SavedOutcome = Extract<NotificationFormOutcome, { webhookId: string }>;

export function NotificationListPage() {
  const token = useAuthToken();
  const navigate = useNavigate();
  const location = useLocation();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [saved, setSaved] = useState<SavedOutcome | null>(null);
  const [expiredMark, setExpiredMark] = useState<SavedOutcome | null>(null);
  const [toast, setToast] = useState<ReturnType<
    typeof notificationFormNotice
  > | null>(null);
  const presentedOutcome = useRef<unknown>(null);

  const query = useQuery(notificationListQueryOptions(token));
  const livePage =
    !query.isError && query.data?.ok === true ? query.data.model : null;
  const page = useLastSuccessfulRead(livePage);
  const authorityError =
    query.error instanceof ApiReadError &&
    (query.error.category === "unauthorized" ||
      query.error.category === "forbidden");
  const stale = page !== null && livePage === null && !authorityError;
  const showLoadingWait = useReadReveal(
    query.data === undefined && !query.isError,
  );

  useEffect(() => {
    const outcome = readNotificationFormOutcome(location.state);
    if (outcome === null || presentedOutcome.current === location.state) return;
    presentedOutcome.current = location.state;
    setToast(notificationFormNotice(outcome));
    void queryClient
      .invalidateQueries({
        queryKey: [notificationListQueryKey],
      })
      .then(() => {
        if (presentedOutcome.current === location.state) {
          setSaved("webhookId" in outcome ? outcome : null);
        }
      });
    void navigate({
      to: "/operations/notifications",
      search: {},
      state: {} as never,
      replace: true,
    });
  }, [location.state, navigate, queryClient]);

  const targetId = saved?.webhookId ?? null;
  const inPage =
    targetId !== null &&
    livePage?.items.some((item) => item.document.id === targetId);
  const needsDetail =
    targetId !== null && !inPage && livePage?.truncated === true;
  const detail = useQuery({
    queryKey: [
      "operations.notification-readback",
      targetId,
      query.dataUpdatedAt,
    ],
    queryFn:
      targetId === null
        ? skipToken
        : ({ signal }) =>
            fetchNotificationDefinition(token, targetId, (url, init) =>
              fetch(url, { ...init, signal }),
            ),
    enabled: token !== null && needsDetail,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  useAuthorizedReadAuthorityRecovery(detail);

  const exact = needsDetail && detail.data?.ok ? detail.data.model : null;
  const active = livePage?.activeConfiguration;
  const extra =
    exact !== null &&
    exact.activeConfiguration?.revisionId === active?.revisionId &&
    exact.activeConfiguration?.version === active?.version
      ? exact
      : null;
  const detailFailed =
    needsDetail &&
    (detail.isError ||
      (detail.data?.ok === false && detail.data.failure.kind !== "not_found") ||
      (exact !== null && extra === null));
  const verified = inPage || extra !== null ? targetId : null;
  const copySource = saved?.kind === "copied" ? saved.sourceWebhookId : null;
  const position = saved?.kind === "saved" ? null : verified;

  useEffect(() => {
    if (verified === null) return;
    const element = document.getElementById(
      `notification-definition-${verified}`,
    );
    element?.scrollIntoView?.({ block: "nearest" });
    if (position !== null) {
      document
        .getElementById(`notification-view-${verified}`)
        ?.focus({ preventScroll: true });
    }
    const timer = window.setTimeout(() => setExpiredMark(saved), 6_000);
    return () => window.clearTimeout(timer);
  }, [position, saved, verified]);

  useEffect(() => {
    if (toast === null) return;
    const timer = window.setTimeout(() => setToast(null), 4_000);
    const unsubscribe = router.subscribe(
      "onBeforeNavigate",
      ({ toLocation }) => {
        if (
          /^\/operations\/notifications\/(webhooks|editor|copy)\//.test(
            toLocation.pathname,
          )
        ) {
          setToast(null);
        }
      },
    );
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [router, toast]);

  const notice =
    toast === null
      ? null
      : createPortal(
          <div className="mf-storage-success-feedback mf-notification-outcome">
            <div
              className={`mf-storage-success-toast mf-notification-outcome-${toast.tone}`}
              role={toast.tone === "error" ? "alert" : "status"}
            >
              {toast.tone !== "warning" && (
                <span aria-hidden="true">
                  {toast.tone === "status" ? "✓" : "×"}
                </span>
              )}
              <span>{toast.message}</span>
            </div>
          </div>,
          document.body,
        );

  const inventory = (
    <AuthorizedReadBoundary
      query={stale ? { ...query, isError: false } : query}
      unavailableTitle="通知定义暂时不可用"
    >
      {({ data, isFetching, refresh }) => {
        if (page === null && data === undefined) {
          if (!showLoadingWait) return null;
          return (
            <StatusBanner variant="info" title="正在读取通知定义">
              <p>读取当前已生效的 Webhook 定义。</p>
            </StatusBanner>
          );
        }
        if (page === null && data?.ok === false) {
          return (
            <>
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
        if (page === null) return null;
        const create = page.actions.create;
        const items =
          extra === null
            ? page.items
            : [...page.items, extra].filter((_, index) => {
                const last = page.items.length - 1;
                return (
                  index !==
                  (page.items[last]?.document.id === copySource
                    ? last - 1
                    : last)
                );
              });
        const rows = orderNotificationRows(
          items,
          position,
          copySource,
          (item) => item.document.id,
        );
        return (
          <div
            className="mf-notifications-page"
            id="notification-definitions-background"
            tabIndex={-1}
          >
            <NotificationWorkspaceHeader section="webhooks">
              {!stale && create.available && (
                <Link
                  className="mf-button mf-button-primary mf-card-opening-invoker"
                  id="notification-create-entry"
                  to="/operations/notifications/webhooks/new"
                >
                  新建 Webhook
                </Link>
              )}
            </NotificationWorkspaceHeader>
            {(stale || detailFailed) && (
              <StatusBanner
                variant="warning"
                title={
                  stale ? "清单读取失败 · 上次读取" : "未能核对保存后的定义"
                }
              >
                <RefreshControl
                  onRefresh={refresh}
                  refreshing={isFetching}
                  label="重试读取"
                  refreshingLabel="正在重试…"
                />
              </StatusBanner>
            )}
            {!stale && !create.available && create.reason !== null && (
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
                  {rows.map((item) => {
                    const document = item.document;
                    const entryId = `notification-definition-${document.id}`;
                    return (
                      <li
                        className={
                          saved !== expiredMark && verified === document.id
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
                        {!stale && (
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
                        )}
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
                仅显示 {page.items.length} 条 Webhook。
              </p>
            )}
          </div>
        );
      }}
    </AuthorizedReadBoundary>
  );

  return (
    <>
      {notice}
      {inventory}
    </>
  );
}
