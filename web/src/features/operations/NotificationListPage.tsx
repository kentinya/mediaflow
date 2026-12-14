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
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import {
  fetchNotificationDefinition,
  type NotificationDefinitionsRead,
} from "../../shared/api/api-client";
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
import { Button } from "../../shared/ui/Button";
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
import {
  NotificationActionConfirmation,
  type NotificationListActionKind,
  type NotificationListActionResult,
} from "./NotificationActionConfirmation";
import { NOTIFICATION_TIMEOUT_MESSAGE } from "./notification-submission";
import { NOTIFICATION_TEST_UNKNOWN_MESSAGE } from "./notification-test-result";
import { AutomationSuccessToast } from "./AutomationSuccessToast";
import { NotificationShortNotice } from "./NotificationShortNotice";
import { Icon } from "../../shared/ui/Icons";
import { useNotificationFormSignIn } from "../../shared/auth/form-sign-in";
import { authStore } from "../../shared/api/auth-store";

import { useLastSuccessfulRead } from "./notification-card";

type SavedOutcome = Extract<NotificationFormOutcome, { webhookId: string }>;

type ReadbackPhase = "reading" | "confirmed" | "behind" | "failed";

/**
 * One confirmed command and the inventory read that has to place it.
 *
 * The operator statement is only painted after this list has really read the
 * Active the command published. An earlier Active is a known stale list, never
 * this request's confirmation; a failed read keeps the confirmed statement in
 * the same region and offers one read-only retry. Old rows disappear at once
 * only after the short reveal window, so a fast read never flashes.
 */
interface InventoryReadback {
  readonly statement: string;
  readonly tone: "status" | "warning" | "error";
  readonly phase: ReadbackPhase;
  /** The Active revision the command published, when its own reply carried it. */
  readonly published: {
    readonly revisionId: string;
    readonly version: number;
  } | null;
  /** This command changed the list, so its previous rows are known stale. */
  readonly changesList: boolean;
  /** The settled form outcome this read has to place; list actions carry none. */
  readonly outcome: SavedOutcome | null;
  /** This read owns the operator statement; it is painted after confirmation. */
  readonly notifyOnConfirm: boolean;
}

/** The row one in-list confirmation was opened from. */
interface ActionTarget {
  readonly action: NotificationListActionKind;
  readonly webhookId: string;
  readonly url: string;
  readonly enabled: boolean;
  readonly revisionId: string;
  readonly version: number;
}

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
  const [readback, setReadback] = useState<InventoryReadback | null>(null);
  const readbackRevealed = useReadReveal(readback?.phase === "reading");
  const readbackSeq = useRef(0);
  const presentedOutcome = useRef<unknown>(null);
  const [actionTarget, setActionTarget] = useState<ActionTarget | null>(null);
  // The row position this command started from, so the settled list can
  // continue from the row that really rendered in its place.
  const actionRowIndex = useRef(0);
  const [actionNotice, setActionNotice] = useState<{
    readonly message: string;
    readonly tone: "status" | "error" | "warning";
  } | null>(null);
  // A signed-test failure is a longer, closeable statement than the ordinary
  // short notice: it distinguishes a sent request from a MediaFlow refusal and
  // keeps the next step readable. Closing it returns focus to the row entry.
  const [testFailure, setTestFailure] = useState<{
    readonly sequence: number;
    readonly message: string;
  } | null>(null);
  const testFailureFocusId = useRef<string | null>(null);
  const [focusAfterRead, setFocusAfterRead] = useState<{
    readonly action: "view" | "enable" | "disable" | "entry";
    readonly webhookId: string;
    readonly ordinal: number;
    readonly index: number;
    readonly entryId?: string;
  } | null>(null);
  const returnToSignIn = useNotificationFormSignIn();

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

  /**
   * Read the list once and decide what the confirmed command may claim.
   *
   * The command's own navigation outcome is its confirmation; this read only
   * places that result. A successful read of an earlier Active is a known
   * stale list, not this request's row, so it keeps the same-region
   * placeholder and asks for one explicit read.
   */
  const settleReadback = (
    current: InventoryReadback,
    next: { data?: NotificationDefinitionsRead; isError?: boolean } | undefined,
  ) => {
    const model =
      next !== undefined && next.data?.ok === true ? next.data.model : null;
    if (model === null) {
      setReadback((previous) =>
        previous === current ? { ...current, phase: "failed" } : previous,
      );
      // The command's own result stays confirmed; the read that places it did
      // not answer, so the same statement remains and one read-only retry
      // replaces the old rows.
      if (current.notifyOnConfirm) {
        setToast({
          message: current.statement,
          tone: "warning",
          mark: null,
          after: null,
        });
      }
      return;
    }
    const active = model.activeConfiguration;
    const behind =
      current.published !== null &&
      (active === null ||
        (active.revisionId !== current.published.revisionId &&
          active.version < current.published.version));
    setReadback((previous) =>
      previous === current
        ? { ...current, phase: behind ? "behind" : "confirmed" }
        : previous,
    );
    if (!behind) {
      if (current.outcome !== null) setSaved(current.outcome);
      if (current.notifyOnConfirm) {
        setToast({
          message: current.statement,
          tone: current.tone,
          mark: null,
          after: null,
        });
      }
    }
  };

  const beginReadback = (next: Omit<InventoryReadback, "phase">) => {
    const current: InventoryReadback = { ...next, phase: "reading" };
    const sequence = ++readbackSeq.current;
    setReadback(current);
    void query.refetch().then((refreshed) => {
      if (readbackSeq.current !== sequence) return;
      settleReadback(current, refreshed);
    });
  };

  const retryReadback = () => {
    if (readback === null) return;
    const current: InventoryReadback = { ...readback, phase: "reading" };
    const sequence = ++readbackSeq.current;
    setReadback(current);
    void query.refetch().then((refreshed) => {
      if (readbackSeq.current !== sequence) return;
      settleReadback(current, refreshed);
    });
  };

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const outcome = readNotificationFormOutcome(location.state);
    if (outcome === null || presentedOutcome.current === location.state) return;
    presentedOutcome.current = location.state;
    const notice = notificationFormNotice(outcome);
    // An outcome that changed the list is painted only after this list really
    // read the Active the command published. A timeout or an unknown test
    // changed nothing provable, so its statement keeps the rows in place.
    if ("webhookId" in outcome || outcome.kind === "removed") {
      setToast(null);
      beginReadback({
        statement: notice.message,
        tone: notice.tone,
        published: "published" in outcome ? (outcome.published ?? null) : null,
        changesList: true,
        outcome: "webhookId" in outcome ? outcome : null,
        notifyOnConfirm: true,
      });
    } else {
      setToast(notice);
    }
    void navigate({
      to: "/operations/notifications",
      search: {},
      state: {} as never,
      replace: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state, navigate]);
  /* eslint-enable react-hooks/set-state-in-effect */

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
    actionNotice !== null ? (
      <NotificationShortNotice
        message={actionNotice.message}
        tone={actionNotice.tone}
      />
    ) : toast !== null ? (
      <NotificationShortNotice message={toast.message} tone={toast.tone} />
    ) : null;

  useEffect(() => {
    if (actionNotice === null) return;
    const timer = window.setTimeout(() => setActionNotice(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [actionNotice]);

  /**
   * Continue from the current list after a settled command.
   *
   * A completed toggle continues on the row's opposite action, a completed
   * removal on its neighbour, and a known refusal returns to the entry that
   * opened the card while it still exists. When a competing command removed
   * that row, the nearest remaining entry or the list itself keeps the
   * keyboard usable.
   */
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (focusAfterRead === null) return;
    if (query.isFetching) return;
    setFocusAfterRead(null);
    if (focusAfterRead.action === "entry") {
      const entry = document.getElementById(focusAfterRead.entryId ?? "");
      if (entry !== null) {
        entry.focus({ preventScroll: true });
        return;
      }
    }
    if (focusAfterRead.action === "view" || focusAfterRead.action === "entry") {
      const rows = Array.from(
        document.querySelectorAll<HTMLElement>(
          ".mf-notifications-page .mf-notification-list-card",
        ),
      );
      if (rows.length === 0) {
        document
          .getElementById("notification-definitions-background")
          ?.focus({ preventScroll: true });
        return;
      }
      const order = [
        ...rows.slice(focusAfterRead.index),
        ...rows.slice(0, focusAfterRead.index).reverse(),
      ];
      const target = order.find((row) =>
        row.querySelector("[id^='notification-view-']"),
      );
      target?.querySelector<HTMLElement>("[id^='notification-view-']")?.focus({
        preventScroll: true,
      });
      return;
    }
    document
      .getElementById(
        `notification-${focusAfterRead.action}-${focusAfterRead.webhookId}`,
      )
      ?.focus({ preventScroll: true });
  }, [focusAfterRead, livePage, query.isFetching]);
  /* eslint-enable react-hooks/set-state-in-effect */

  /** Opening the next card dismisses the list's short notice. */
  const dismissNotice = () => {
    setActionNotice(null);
    setTestFailure(null);
  };

  const settleAction = (result: NotificationListActionResult) => {
    const settledTarget = actionTarget;
    setActionTarget(null);
    if (result.kind === "tested") {
      if (result.signIn) {
        authStore.setEntryNotice({
          kind: "warning",
          title: "登录已过期",
          message: result.message,
          nextAction: "请重新登录后回到清单，核对当前 Webhook 再重新选择。",
        });
        returnToSignIn();
        return;
      }
      if (result.tone === "success") {
        setActionNotice({ message: result.message, tone: "status" });
      } else if (result.shortNotice) {
        // A moved configuration is a MediaFlow refusal, not a receiver
        // failure: the fixed design states it in the one short corner notice.
        setActionNotice({ message: result.message, tone: "error" });
      } else {
        testFailureFocusId.current = `notification-test-${result.webhookId}`;
        setTestFailure({ sequence: Date.now(), message: result.message });
      }
      setFocusAfterRead({
        action: "entry",
        webhookId: result.webhookId,
        ordinal: 2,
        index: actionRowIndex.current,
        entryId: `notification-test-${result.webhookId}`,
      });
      void queryClient.invalidateQueries({
        queryKey: [notificationListQueryKey],
      });
      return;
    }
    if (result.kind === "timeout") {
      setActionNotice({
        message:
          result.action === "test"
            ? NOTIFICATION_TEST_UNKNOWN_MESSAGE
            : NOTIFICATION_TIMEOUT_MESSAGE,
        tone: "warning",
      });
      if (result.action === "test") {
        setFocusAfterRead({
          action: "entry",
          webhookId: settledTarget?.webhookId ?? "",
          ordinal: 2,
          index: actionRowIndex.current,
          entryId:
            settledTarget === null
              ? undefined
              : `notification-test-${settledTarget.webhookId}`,
        });
      }
      void queryClient.invalidateQueries({
        queryKey: [notificationListQueryKey],
      });
      return;
    }
    if (result.kind === "rejected") {
      if (result.signIn) {
        authStore.setEntryNotice({
          kind: "warning",
          title: "登录已过期",
          message: result.message,
          nextAction: "请重新登录后回到清单，核对当前状态再重新选择。",
        });
        returnToSignIn();
        return;
      }
      setActionNotice({ message: result.message, tone: "error" });
      setFocusAfterRead({
        action: "entry",
        webhookId: result.webhookId,
        ordinal: 0,
        index: actionRowIndex.current,
        entryId:
          result.action === "delete"
            ? `notification-delete-${result.webhookId}`
            : `notification-${result.action}-${result.webhookId}`,
      });
      void queryClient.invalidateQueries({
        queryKey: [notificationListQueryKey],
      });
      return;
    }
    const verb =
      result.action === "delete"
        ? "删除"
        : result.action === "enable"
          ? "启用"
          : "停用";
    const statement = `「${result.webhookId}」已${verb}`;
    setActionNotice({ message: statement, tone: "status" });
    setFocusAfterRead({
      action:
        result.action === "delete"
          ? "view"
          : result.action === "enable"
            ? "disable"
            : "enable",
      webhookId: result.webhookId,
      ordinal: result.action === "enable" ? 0 : 1,
      index: actionRowIndex.current,
    });
    // The command is confirmed; this read only places it on the current list.
    beginReadback({
      statement,
      tone: "status",
      published: result.published ?? null,
      changesList: true,
      outcome: null,
      notifyOnConfirm: false,
    });
  };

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
        // A list-changing command makes the rows above known stale. Until this
        // list reads the Active it published, the same region carries its own
        // bounded read-back state instead of those rows. A fast read settles
        // inside the shared reveal window and never flashes a placeholder.
        const readbackBlocking =
          readback !== null &&
          readback.changesList &&
          readback.phase !== "confirmed";
        const readbackVisible =
          readbackBlocking &&
          (readback?.phase !== "reading" || readbackRevealed);
        return (
          <div
            className="mf-notifications-page"
            id="notification-definitions-background"
            tabIndex={-1}
          >
            <NotificationWorkspaceHeader section="webhooks">
              {!stale && !readbackBlocking && create.available && (
                <Link
                  className="mf-button mf-button-primary mf-card-opening-invoker"
                  id="notification-create-entry"
                  to="/operations/notifications/webhooks/new"
                  onClick={dismissNotice}
                >
                  新建 Webhook
                </Link>
              )}
            </NotificationWorkspaceHeader>
            {!readbackVisible && (stale || detailFailed) && (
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
              {readbackVisible && readback !== null ? (
                <div className="mf-notification-readback" role="status">
                  <StatusBanner
                    variant={
                      readback.phase === "failed"
                        ? "error"
                        : readback.phase === "behind"
                          ? "warning"
                          : "info"
                    }
                    title={
                      readback.phase === "failed"
                        ? "清单读取失败"
                        : readback.phase === "behind"
                          ? "清单尚未更新"
                          : "正在读回清单"
                    }
                  >
                    <p>
                      {readback.phase === "failed"
                        ? "本次操作结果已确认；当前清单没有读回，下面的旧清单不再展示。"
                        : readback.phase === "behind"
                          ? "读取到的仍是较早的生效配置，不能定位本次结果。"
                          : "正在读取本次操作后的当前定义。"}
                    </p>
                    {readback.phase !== "reading" && (
                      <div className="mf-actions">
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={isFetching}
                          onClick={retryReadback}
                        >
                          {isFetching ? "正在重试…" : "重试读取"}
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
                <ul className="mf-notification-cards">
                  {rows.map((item, rowIndex) => {
                    const document = item.document;
                    const entryId = `notification-definition-${document.id}`;
                    const toggleAction = document.enabled
                      ? "disable"
                      : "enable";
                    const toggleProjection =
                      toggleAction === "enable"
                        ? item.actions.enable
                        : item.actions.disable;
                    const actionBaseline =
                      item.activeConfiguration ?? page.activeConfiguration;
                    const actionable =
                      !stale &&
                      actionBaseline !== null &&
                      actionBaseline !== undefined;
                    const openAction = (action: NotificationListActionKind) => {
                      if (!actionable || actionBaseline === null) return;
                      dismissNotice();
                      actionRowIndex.current = rowIndex;
                      setActionTarget({
                        action,
                        webhookId: document.id,
                        url: document.url,
                        enabled: document.enabled,
                        revisionId: actionBaseline.revisionId,
                        version: actionBaseline.version,
                      });
                    };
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
                              onClick={dismissNotice}
                            >
                              <Icon
                                className="mf-notification-action-icon"
                                name="view"
                              />
                              查看定义
                            </Link>
                            {item.actions.edit.available ? (
                              <Link
                                className="mf-button mf-button-secondary mf-card-opening-invoker"
                                id={`notification-edit-${document.id}`}
                                to="/operations/notifications/editor/$webhookId"
                                params={{ webhookId: document.id }}
                                onClick={dismissNotice}
                              >
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="edit"
                                />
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
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="edit"
                                />
                                编辑定义（不可用）
                              </button>
                            )}
                            {item.actions.test.available && actionable ? (
                              <button
                                type="button"
                                className="mf-button mf-button-secondary"
                                id={`notification-test-${document.id}`}
                                onClick={() => openAction("test")}
                              >
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="test"
                                />
                                发送测试
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="mf-button mf-button-secondary"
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
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="test"
                                />
                                发送测试（不可用）
                              </button>
                            )}
                            {item.actions.copy.available ? (
                              <Link
                                className="mf-button mf-button-secondary mf-card-opening-invoker"
                                id={`notification-copy-${document.id}`}
                                to="/operations/notifications/copy/$webhookId"
                                params={{ webhookId: document.id }}
                                onClick={dismissNotice}
                              >
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="copy"
                                />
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
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="copy"
                                />
                                复制（不可用）
                              </button>
                            )}
                            {toggleProjection.available && actionable ? (
                              <button
                                type="button"
                                className="mf-button mf-button-secondary"
                                id={`notification-${toggleAction}-${document.id}`}
                                onClick={() => openAction(toggleAction)}
                              >
                                <Icon
                                  className="mf-notification-action-icon"
                                  name={
                                    toggleAction === "enable" ? "play" : "pause"
                                  }
                                />
                                {toggleAction === "enable" ? "启用" : "停用"}
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="mf-button mf-button-secondary"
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
                                <Icon
                                  className="mf-notification-action-icon"
                                  name={
                                    toggleAction === "enable" ? "play" : "pause"
                                  }
                                />
                                {toggleAction === "enable"
                                  ? "启用（不可用）"
                                  : "停用（不可用）"}
                              </button>
                            )}
                            {item.actions.delete.available && actionable ? (
                              <button
                                type="button"
                                className="mf-button mf-button-secondary mf-notification-danger-text"
                                id={`notification-delete-${document.id}`}
                                onClick={() => openAction("delete")}
                              >
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="trash"
                                />
                                删除
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="mf-button mf-button-secondary mf-notification-danger-text"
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
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="trash"
                                />
                                删除（不可用）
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
      {testFailure !== null && (
        <AutomationSuccessToast
          toast={{
            sequence: testFailure.sequence,
            message: testFailure.message,
            tone: "error",
          }}
          onClose={() => {
            setTestFailure(null);
            const id = testFailureFocusId.current;
            const target = id === null ? null : document.getElementById(id);
            (
              target ??
              document.getElementById("notification-definitions-background")
            )?.focus({ preventScroll: true });
          }}
        />
      )}
      {inventory}
      {actionTarget !== null && (
        <NotificationActionConfirmation
          action={actionTarget.action}
          target={actionTarget}
          returnFocusId={
            actionTarget.action === "delete"
              ? `notification-delete-${actionTarget.webhookId}`
              : `notification-${actionTarget.action}-${actionTarget.webhookId}`
          }
          fallbackFocusId="notification-definitions-background"
          onClose={() => setActionTarget(null)}
          onSettled={settleAction}
        />
      )}
    </>
  );
}
