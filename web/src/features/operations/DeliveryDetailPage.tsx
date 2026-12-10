/**
 * V2 Notification delivery detail and its exact recovery confirmation.
 *
 * The card opens over the filtered delivery list and reads the bounded
 * delivery detail: durable status, attempts, response category, lease state,
 * known receiver effects and the backend-advertised recovery actions. Only a
 * server-advertised action for this operator appears in the footer. Opening
 * the confirmation or cancelling it sends no command; the confirmation binds
 * the exact delivery, action, observed status, update time and lease
 * eligibility. A conflict keeps the card open with a read-only check of the
 * same delivery, and a late recovery answer never rewrites a later state.
 *
 * A successful recovery keeps its known result even when the follow-up list
 * read fails; the list then labels its retained rows as not current.
 */

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useAuthGeneration, useAuthToken } from "../../shared/api/auth-context";
import {
  fetchNotificationDeliveryDetail,
  type NotificationDeliveryDetailRead,
} from "../../shared/api/api-client";
import {
  NOTIFICATION_DELIVERY_STATUSES,
  type NotificationDeliveryDetailModel,
} from "../../entities/operations/notification";
import {
  useNotificationOpening,
  useNotificationReadback,
} from "./notification-opening";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { Button } from "../../shared/ui/Button";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  measureModalCardBox,
  prefersReducedMotion,
  type ModalCardBox,
} from "../../shared/ui/modal-card";
import {
  CARD_OPENING_EASING,
  CARD_OPENING_HANDOFF_MS,
} from "../../shared/ui/card-opening";
import {
  deliveryLatestResultLabel,
  deliveryStatusLabel,
  deliveryTargetBlockedEvidence,
  formatNotificationTime,
  leaseStateLabel,
  notificationEventLabel,
} from "./notification-presentation";
import {
  NotificationCard,
  NotificationDiscardConfirmation,
  useNotificationCardGuard,
} from "./notification-card";
import { DeliveryRecoveryConfirmation } from "./DeliveryRecoveryConfirmation";
import {
  deliveryRecoveryActionLabel,
  deliveryRecoveryState,
  type DeliveryRecoveryAction,
  type DeliveryRecoveryOutcome,
} from "./delivery-recovery";

const DELIVERY_READ_FAILURE_TITLES: Readonly<Record<string, string>> = {
  forbidden: "当前账号不能读取这条投递",
  unauthorized: "读取需要重新登录",
  unavailable: "通知投递服务暂时不可用",
  rejected: "这条投递当前不可读",
  malformed: "投递读取结果无法理解",
  not_found: "这条投递已不存在",
};

/** The one bounded reason line under this card's failure mark. */
function deliveryFailureDetail(
  read: NotificationDeliveryDetailRead | null,
): string {
  if (read === null || read.ok) return "本次读取没有完成";
  return DELIVERY_READ_FAILURE_TITLES[read.failure.kind];
}

const DELIVERY_READ_FAILURE_NEXT_ACTIONS: Readonly<Record<string, string>> = {
  forbidden:
    "保持当前登录；改用有投递读取权限的账号后，从投递记录重新打开这一条。",
  unauthorized: "通过正式登录恢复会话后，从原入口重新打开这条投递。",
  unavailable: "确认 MediaFlow 服务可用后，从原入口重新打开这条投递。",
  rejected: "关闭卡片，在投递记录里重新选择当前可读的投递。",
  malformed: "关闭后从原入口重新打开；服务端可能正在更新。",
  not_found: "关闭卡片，在投递记录里选择仍然存在的投递。",
};

/**
 * Keep the last successfully read delivery for the same authenticated
 * authority. A failed re-read never erases a known recovery result, and no
 * content of another account survives a session change.
 */
function useRetainedDelivery(
  value: NotificationDeliveryDetailModel | null,
  generation: number,
  deliveryId: string,
): NotificationDeliveryDetailModel | null {
  const [retained, setRetained] = useState<{
    readonly generation: number;
    readonly deliveryId: string;
    readonly value: NotificationDeliveryDetailModel | null;
  }>({ generation, deliveryId, value: null });
  const current =
    retained.generation === generation && retained.deliveryId === deliveryId
      ? retained.value
      : null;
  // Adopt a freshly read delivery during render (React's own "adjust state
  // when the input changes" pattern); a failed later read keeps this snapshot
  // instead of erasing a known recovery result.
  if (
    value !== null &&
    (retained.generation !== generation ||
      retained.deliveryId !== deliveryId ||
      retained.value !== value)
  ) {
    setRetained({ generation, deliveryId, value });
  }
  return value ?? current;
}

/** The latest recorded result, or the durable state when none was recorded. */
function latestResultText(
  latestResult: string | null,
  status: string,
  leaseState: string,
): string {
  if (latestResult !== null) return latestResult;
  if (leaseState === "expired") return "没有已记录的接收结果";
  switch (status) {
    case "delivering":
      return "尚无接收结果";
    case "retry":
      return "等待自动重试";
    case "delivered":
      return "已确认送达";
    case "dead-letter":
      return "没有已记录的接收结果";
    default:
      return "等待下一次投递";
  }
}

/** One bounded caveat beside the result when the receiver effect is not proven. */
function resultCaveat(
  status: string,
  leaseState: string,
  attempts: number,
  targetBlockedReason: string | null,
): string | null {
  if (targetBlockedReason !== null) return targetBlockedReason;
  if (status === "delivering" && leaseState === "expired") {
    return "投递租约已过期，原请求可能已到达接收端。";
  }
  if (status === "delivering") {
    return "接收端尚未确认最终结果；原请求可能已到达接收端。";
  }
  if (status === "retry") {
    return "自动重试仍可能让接收端收到重复请求。";
  }
  if (status === "dead-letter") {
    return "没有确认成功；恢复会再次发送，接收端需要容忍重复。";
  }
  if (status === "pending" && attempts > 0) {
    return "此前是否已有请求到达接收端，不能仅由当前状态证明。";
  }
  return null;
}

function recoveryAction(
  model: NotificationDeliveryDetailModel,
): DeliveryRecoveryAction | null {
  if (model.actions.requeue?.available) return "requeue";
  if (model.actions.resolveStale?.available) return "resolveStale";
  return null;
}

/** A display-only copy of the detail card as it was before the switch. */
function cloneNotificationCard(card: HTMLElement): HTMLElement {
  const clone = card.cloneNode(true) as HTMLElement;
  clone.removeAttribute("id");
  for (const node of clone.querySelectorAll<HTMLElement>("[id]")) {
    node.removeAttribute("id");
  }
  clone.setAttribute("aria-hidden", "true");
  clone.setAttribute("inert", "");
  clone.removeAttribute("role");
  clone.removeAttribute("tabindex");
  clone.removeAttribute("aria-modal");
  clone.removeAttribute("aria-labelledby");
  clone.removeAttribute("aria-label");
  clone.style.animation = "none";
  clone.style.pointerEvents = "none";
  clone.style.margin = "0";
  const originalScroll = card.querySelectorAll<HTMLElement>(
    ".mf-notification-card-scroll",
  );
  const cloneScroll = clone.querySelectorAll<HTMLElement>(
    ".mf-notification-card-scroll",
  );
  originalScroll.forEach((node, index) => {
    const target = cloneScroll[index];
    if (target !== undefined) target.scrollTop = node.scrollTop;
  });
  return clone;
}

/** The exiting detail card, painted above the confirmation until it lands. */
function RecoveryCardVisualExit({
  card,
  fromBox,
  targetBox,
  onDone,
}: {
  readonly card: HTMLElement;
  readonly fromBox: ModalCardBox;
  readonly targetBox: ModalCardBox;
  readonly onDone: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (host === null) return undefined;
    Object.assign(card.style, {
      position: "fixed",
      left: `${fromBox.left}px`,
      top: `${fromBox.top}px`,
      width: `${fromBox.width}px`,
      height: `${fromBox.height}px`,
      margin: "0",
      zIndex: "96",
      pointerEvents: "none",
    });
    host.appendChild(card);
    const animation = card.animate(
      [
        {
          left: `${fromBox.left}px`,
          top: `${fromBox.top}px`,
          width: `${fromBox.width}px`,
          height: `${fromBox.height}px`,
          opacity: 1,
          offset: 0,
        },
        {
          left: `${fromBox.left}px`,
          top: `${fromBox.top}px`,
          width: `${fromBox.width}px`,
          height: `${fromBox.height}px`,
          opacity: 1,
          offset: 0.15,
        },
        {
          left: `${targetBox.left}px`,
          top: `${targetBox.top}px`,
          width: `${targetBox.width}px`,
          height: `${targetBox.height}px`,
          opacity: 0,
          offset: 0.7,
        },
        {
          left: `${targetBox.left}px`,
          top: `${targetBox.top}px`,
          width: `${targetBox.width}px`,
          height: `${targetBox.height}px`,
          opacity: 0,
          offset: 1,
        },
      ],
      {
        duration: CARD_OPENING_HANDOFF_MS,
        easing: CARD_OPENING_EASING,
        fill: "forwards",
      },
    );
    let cancelled = false;
    void animation.finished.then(
      () => {
        if (!cancelled) onDone();
      },
      () => {
        if (!cancelled) onDone();
      },
    );
    return () => {
      cancelled = true;
      animation.cancel();
      card.remove();
    };
  }, [card, fromBox, targetBox, onDone]);
  return createPortal(
    <div ref={hostRef} className="mf-modal-visual-exit" aria-hidden="true" />,
    document.body,
  );
}

function DeliveryDetailCard({
  deliveryId,
  returnSearch,
  onBeginRecovery,
}: {
  readonly deliveryId: string;
  readonly returnSearch: { readonly status?: string };
  readonly onBeginRecovery: (
    action: DeliveryRecoveryAction,
    model: NotificationDeliveryDetailModel,
    fromBox: ModalCardBox | null,
    visual: HTMLElement | null,
  ) => void;
}) {
  const token = useAuthToken();
  const navigate = useNavigate();

  // The delivery card opens with one bounded read of this exact delivery,
  // from a list click as well as from the authenticated deep link.
  const authGeneration = useAuthGeneration();
  const subject = token === null ? "" : `${token.length}:${deliveryId}`;
  const opening = useNotificationOpening<NotificationDeliveryDetailRead>({
    subject,
    read: (fetchImpl) =>
      fetchNotificationDeliveryDetail(token, deliveryId, fetchImpl),
    isFailure: (read) => !read.ok,
  });
  const readback = useNotificationReadback<NotificationDeliveryDetailRead>({
    subject,
    read: (fetchImpl) =>
      fetchNotificationDeliveryDetail(token, deliveryId, fetchImpl),
  });
  // Once this opening re-read its own delivery, only that read decides what the
  // card shows: the opening answer is history, not the current durable row.
  const currentRead: NotificationDeliveryDetailRead | null = readback.attempted
    ? readback.value
    : opening.value;
  const refreshing = readback.attempted && readback.fetching;

  const closeCard = () => {
    void navigate({
      to: "/operations/notifications/deliveries",
      search: returnSearch,
    });
  };
  const guard = useNotificationCardGuard({
    busy: false,
    dirty: false,
    onClose: closeCard,
    onDiscard: () => undefined,
    firstFieldId: "notification-delivery-close",
    fallbackFocusId: "notification-deliveries-background",
    painted: opening.phase !== "reading",
  });

  const liveModel =
    currentRead !== null && currentRead.ok ? currentRead.model : null;
  const readFailure =
    currentRead !== null && !currentRead.ok ? currentRead.failure : null;
  const model = useRetainedDelivery(liveModel, authGeneration, deliveryId);
  // The retained row is labelled as not current only once this opening's own
  // re-read has actually failed or timed out; while it is still in flight the
  // card says that instead.
  const readDegraded = liveModel === null && model !== null && !refreshing;
  const readUnavailable = readDegraded || refreshing;
  const delivery = model?.delivery ?? null;
  const action = model === null ? null : recoveryAction(model);
  const latestResult =
    delivery === null
      ? null
      : deliveryLatestResultLabel(
          delivery.responseStatus,
          delivery.failureCategory,
        );
  const targetBlocked =
    model === null
      ? null
      : deliveryTargetBlockedEvidence(model.recovery.reason, model.nextAction);
  const resultFallback =
    delivery === null || model === null
      ? "等待下一次投递"
      : latestResultText(latestResult, delivery.status, model.lease.state);
  const caveat =
    delivery === null || model === null
      ? null
      : resultCaveat(
          delivery.status,
          model.lease.state,
          delivery.attempts,
          targetBlocked?.reason ?? null,
        );

  return (
    <>
      <NotificationCard
        layerRef={guard.layerRef}
        closing={guard.closing || guard.formExiting}
        hidden={guard.formHidden}
        inert={guard.formInert}
        busy={false}
        title="查看投递"
        titleId="notification-delivery-title"
        description={null}
        closeDisabled={false}
        onRequestClose={guard.attemptClose}
        opening={opening}
        openingDetail={
          opening.phase === "failed"
            ? deliveryFailureDetail(opening.value)
            : null
        }
        accessibleName={`投递 ${deliveryId}`}
        footer={
          action !== null && model !== null ? (
            <>
              <Button
                type="button"
                variant="secondary"
                id="notification-delivery-close"
                onClick={guard.attemptClose}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="primary"
                id={`notification-delivery-recover-${deliveryId}`}
                disabled={readUnavailable}
                onClick={() => {
                  const card =
                    guard.layerRef.current?.querySelector<HTMLElement>(
                      ".mf-modal-card",
                    ) ?? null;
                  const animate =
                    action === "resolveStale" &&
                    card !== null &&
                    !prefersReducedMotion();
                  onBeginRecovery(
                    action,
                    model,
                    animate ? measureModalCardBox(card) : null,
                    animate ? cloneNotificationCard(card) : null,
                  );
                }}
              >
                {deliveryRecoveryActionLabel(action)}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="primary"
              id="notification-delivery-close"
              onClick={guard.attemptClose}
            >
              关闭
            </Button>
          )
        }
      >
        {readFailure !== null && model === null && (
          <div className="mf-notification-card-status">
            <StatusBanner
              variant={readFailure.kind === "forbidden" ? "warning" : "error"}
              title={DELIVERY_READ_FAILURE_TITLES[readFailure.kind]}
            >
              <p>{DELIVERY_READ_FAILURE_NEXT_ACTIONS[readFailure.kind]}</p>
            </StatusBanner>
          </div>
        )}
        {model !== null && delivery !== null && (
          <ScrollRegion className="mf-notification-card-scroll" axis="y">
            {readDegraded && (
              <StatusBanner variant="warning" title="最新读取失败">
                <p>
                  显示的是上次成功读取的投递状态，不是当前状态。已完成的恢复命令结果仍然有效；
                  恢复读取后再决定新的恢复动作。
                </p>
                <p>
                  就地重新读取只会发出一次
                  GET，不会重放任何恢复命令；也可以关闭卡片后从原入口重新打开。
                </p>
                <div className="mf-notification-read-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={readback.fetching}
                    onClick={readback.read}
                  >
                    {readback.fetching ? "正在读取…" : "重新读取投递"}
                  </Button>
                </div>
              </StatusBanner>
            )}
            {refreshing && (
              <StatusBanner variant="info" title="正在读取最新投递">
                <p>
                  读取返回前，下面显示的是上次读取的投递；这段时间内不会执行新的恢复。
                </p>
              </StatusBanner>
            )}

            <div className="mf-notification-identity">
              <div className="mf-notification-identity-head">
                <strong>{notificationEventLabel(delivery.eventType)}</strong>
                <span
                  className={
                    delivery.status === "dead-letter"
                      ? "mf-notification-badge mf-notification-badge-danger"
                      : delivery.status === "delivered"
                        ? "mf-notification-badge mf-notification-badge-active"
                        : "mf-notification-badge"
                  }
                >
                  {deliveryStatusLabel(delivery.status)}
                </span>
              </div>
            </div>

            <dl className="mf-notification-facts">
              <dt>Webhook</dt>
              <dd>{delivery.webhookId}</dd>
              <dt>投递标识</dt>
              <dd>{delivery.deliveryId}</dd>
              <dt>更新时间</dt>
              <dd>
                <time dateTime={delivery.updatedAt}>
                  {formatNotificationTime(delivery.updatedAt)}
                </time>
              </dd>
              <dt>已尝试</dt>
              <dd>{delivery.attempts} 次</dd>
              <dt>最近结果</dt>
              <dd>
                <span className="mf-notification-fact-result">
                  {resultFallback}
                </span>
                {caveat !== null && (
                  <span className="mf-notification-fact-note">{caveat}</span>
                )}
              </dd>
            </dl>

            <details className="mf-notification-diagnostics">
              <summary>诊断信息</summary>
              <dl>
                <dt>事件标识</dt>
                <dd>
                  {delivery.eventType}（{delivery.eventId}）
                </dd>
                <dt>状态</dt>
                <dd>{delivery.status}</dd>
                <dt>失败类别</dt>
                <dd>{delivery.failureCategory ?? "无"}</dd>
                <dt>租约</dt>
                <dd>
                  {leaseStateLabel(model.lease.state)}
                  {model.lease.expiresAt !== null
                    ? ` · ${formatNotificationTime(model.lease.expiresAt)} 到期`
                    : ""}
                </dd>
                <dt>下次自动尝试</dt>
                <dd>
                  <time dateTime={delivery.nextAttemptAt}>
                    {formatNotificationTime(delivery.nextAttemptAt)}
                  </time>
                </dd>
                <dt>创建时间</dt>
                <dd>{delivery.createdAt}</dd>
                <dt>送达时间</dt>
                <dd>{delivery.deliveredAt ?? "未送达"}</dd>
                <dt>重试安全性</dt>
                <dd>{model.retrySafe ? "可安全重试" : "不可安全重试"}</dd>
                <dt>服务端影响证据</dt>
                <dd>{model.knownEffects}</dd>
                <dt>服务端下一步</dt>
                <dd>{targetBlocked?.nextAction ?? model.nextAction}</dd>
                <dt>展示边界</dt>
                <dd>投递正文、签名请求头和密钥值不会显示。</dd>
              </dl>
              <div className="mf-notification-diagnostics-actions">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={readback.fetching}
                  onClick={readback.read}
                >
                  {readback.fetching ? "正在读取…" : "读取最新投递"}
                </Button>
              </div>
            </details>
          </ScrollRegion>
        )}
      </NotificationCard>
      <NotificationDiscardConfirmation guard={guard} />
    </>
  );
}

export function DeliveryDetailPage() {
  const { deliveryId } = useParams({
    from: "/operations/notifications/deliveries/$deliveryId",
  });
  const navigate = useNavigate();
  const searchParams = useSearch({ strict: false }) as Record<string, unknown>;
  const rawStatus = searchParams["status"];
  const returnStatus =
    typeof rawStatus === "string" &&
    (NOTIFICATION_DELIVERY_STATUSES as readonly string[]).includes(rawStatus)
      ? rawStatus
      : null;
  const returnSearch: { readonly status?: string } =
    returnStatus === null ? {} : { status: returnStatus };
  const returnSearchString =
    returnStatus === null ? "" : `?status=${encodeURIComponent(returnStatus)}`;
  const [pending, setPending] = useState<{
    readonly action: DeliveryRecoveryAction;
    readonly model: NotificationDeliveryDetailModel;
    readonly fromBox: ModalCardBox | null;
    readonly visual: HTMLElement | null;
    readonly targetBox: ModalCardBox | null;
  } | null>(null);
  const handoffTarget = useCallback((box: ModalCardBox) => {
    setPending((previous) =>
      previous === null ? previous : { ...previous, targetBox: box },
    );
  }, []);
  const visualDone = useCallback(() => {
    setPending((previous) =>
      previous === null ? previous : { ...previous, visual: null },
    );
  }, []);

  const backToList = (outcome: DeliveryRecoveryOutcome | null) => {
    void navigate({
      to: "/operations/notifications/deliveries",
      search: returnSearch,
      ...(outcome === null
        ? {}
        : { state: deliveryRecoveryState(outcome) as never }),
    });
  };

  if (pending !== null) {
    return (
      <>
        <DeliveryRecoveryConfirmation
          action={pending.action}
          model={pending.model}
          returnSearch={returnSearchString}
          handoffFrom={pending.fromBox}
          onHandoffTarget={handoffTarget}
          returnFocusId={`notification-delivery-view-${deliveryId}`}
          onCancel={() => backToList(null)}
          onSettled={(outcome) => backToList(outcome)}
        />
        {pending.visual !== null &&
          pending.fromBox !== null &&
          pending.targetBox !== null && (
            <RecoveryCardVisualExit
              card={pending.visual}
              fromBox={pending.fromBox}
              targetBox={pending.targetBox}
              onDone={visualDone}
            />
          )}
      </>
    );
  }

  return (
    <DeliveryDetailCard
      deliveryId={deliveryId}
      returnSearch={returnSearch}
      onBeginRecovery={(action, model, fromBox, visual) =>
        setPending({
          action,
          model,
          fromBox,
          visual,
          targetBox: null,
        })
      }
    />
  );
}
