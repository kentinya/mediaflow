/**
 * The one confirmation card of an eligible delivery recovery.
 *
 * The detail card fixes the delivery, action, durable status and exact update
 * time it displayed before this card opens. Only an explicit confirm submits
 * those observed values; a conflict or changed lease keeps the operator here
 * with a read-only check of the same delivery. A completed recovery hands its
 * own statement back to the list, which then reads the current page again.
 */

import { useEffect, useId, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { useAuthToken } from "../../shared/api/auth-context";
import { ApiReadError } from "../../shared/api/api-errors";
import { authStore } from "../../shared/api/auth-store";
import {
  fetchNotificationDeliveryDetail,
  requeueDeadLetterDelivery,
  resolveStaleDelivery,
} from "../../shared/api/api-client";
import type {
  NotificationDeliveryDetailModel,
  NotificationRecoveryResultModel,
} from "../../entities/operations/notification";
import { Button } from "../../shared/ui/Button";
import {
  ModalCardShell,
  useModalCardExit,
  useModalLayer,
  type ModalCardBox,
} from "../../shared/ui/modal-card";
import {
  NOTIFICATION_CARD_EXIT_MS,
  NotificationSaveReview,
} from "./notification-card";
import { NotificationShortNotice } from "./NotificationShortNotice";
import { createCardReadDeadline } from "../../shared/ui/card-opening-read";
import {
  startNotificationSubmission,
  type NotificationSubmission,
} from "./notification-submission";
import {
  deliveryRecoveryActionLabel,
  deliveryRecoveryConfirmLabel,
  deliveryRecoverySuccessMessage,
  type DeliveryRecoveryAction,
  type DeliveryRecoveryOutcome,
} from "./delivery-recovery";
import { notificationReasonLabel } from "./notification-presentation";
import { NOTIFICATION_TIMEOUT_MESSAGE } from "./notification-submission";
import { useNotificationFormSignIn } from "../../shared/auth/form-sign-in";
import {
  newNotificationReadbackId,
  startConfirmedDeliveryReadback,
} from "./notification-inventory-readback";

const CONFIRM_CLOSE_ID = "notification-delivery-confirm-close";
const CONFIRM_PRIMARY_ID = "notification-delivery-confirm-primary";
const CONFIRM_CANCEL_ID = "notification-delivery-confirm-cancel";
const CONFIRM_CHECK_ID = "notification-delivery-confirm-check";

function duplicateStatement(action: DeliveryRecoveryAction): string {
  return action === "requeue"
    ? "接收端可能收到重复通知。"
    : "原请求可能已到达接收端。恢复后可能重复投递。";
}

interface Feedback {
  readonly variant: "error" | "warning" | "info";
  readonly title: string;
  readonly message: string;
}

export interface DeliveryRecoveryConfirmationProps {
  readonly action: DeliveryRecoveryAction;
  readonly model: NotificationDeliveryDetailModel;
  /** The plain list route this card closes back to. */
  readonly returnSearch: string;
  /** The box of the detail card this confirmation directly replaces. */
  readonly handoffFrom?: ModalCardBox | null;
  readonly returnFocusId: string;
  readonly onCancel: () => void;
  readonly onSettled: (outcome: DeliveryRecoveryOutcome) => void;
}

export function DeliveryRecoveryConfirmation({
  action,
  model,
  returnSearch,
  handoffFrom = null,
  returnFocusId,
  onCancel,
  onSettled,
}: DeliveryRecoveryConfirmationProps) {
  const token = useAuthToken();
  const titleId = useId();
  const [progress, setProgress] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkRequired, setCheckRequired] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [checkedNotice, setCheckedNotice] = useState(false);
  const [confirmBlockedByKey, setConfirmBlockedByKey] = useState(false);
  const activationKeyRef = useRef<string | null>(null);
  const submissionRef = useRef<NotificationSubmission | null>(null);
  const checkRef = useRef<AbortController | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const restoreConfirmFocus = useRef(false);
  const exit = useModalCardExit(NOTIFICATION_CARD_EXIT_MS);
  const busy = saving || exit.closing;
  const returnToSignIn = useNotificationFormSignIn({
    path: "/operations/notifications/deliveries",
    search: returnSearch,
  });

  const layer = useModalLayer({
    onEscape: () => {
      if (busy) return;
      exit.beginClose(onCancel);
    },
    escapeDisabled: () => busy,
    invokerId: returnFocusId,
    fallbackFocusId: "notification-deliveries-background",
  });

  const commandPendingRef = useRef(false);
  useEffect(() => {
    commandPendingRef.current = saving;
  }, [saving]);
  useBlocker({
    shouldBlockFn: () => commandPendingRef.current,
    enableBeforeUnload: false,
    withResolver: false,
  });
  // The design switches the card in place and leaves initial focus on the card
  // itself, so a held Enter that opened it cannot repeat into the command.
  useEffect(() => {
    layer.layerRef.current
      ?.querySelector<HTMLElement>('section[role="dialog"]')
      ?.focus({ preventScroll: true });
  }, [layer.layerRef]);
  useEffect(() => {
    if (!restoreConfirmFocus.current || checkRequired || blocked) return;
    restoreConfirmFocus.current = false;
    confirmRef.current?.focus({ preventScroll: true });
  }, [blocked, checkRequired]);
  useEffect(() => {
    if (!checkedNotice) return undefined;
    const timer = window.setTimeout(() => setCheckedNotice(false), 4_000);
    return () => window.clearTimeout(timer);
  }, [checkedNotice]);
  useEffect(() => {
    // A held Enter or Space that activated the read-only check must end on
    // key-up before the confirm button may submit. Focus still moves to the
    // confirm button as the design requires.
    const remember = (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") {
        activationKeyRef.current = event.key;
      }
    };
    const release = (event: KeyboardEvent) => {
      if (activationKeyRef.current !== event.key) return;
      activationKeyRef.current = null;
      setConfirmBlockedByKey(false);
    };
    window.addEventListener("keydown", remember, true);
    window.addEventListener("keyup", release, true);
    return () => {
      window.removeEventListener("keydown", remember, true);
      window.removeEventListener("keyup", release, true);
    };
  }, []);
  useEffect(
    () => () => {
      submissionRef.current?.stop();
      checkRef.current?.abort();
    },
    [],
  );

  const mutation = useMutation({
    mutationFn: (input: {
      expectedStatus: string;
      expectedUpdatedAt: string;
    }): Promise<
      | { readonly ok: true; readonly model: NotificationRecoveryResultModel }
      | { readonly ok: false; readonly status: number; readonly code: string }
    > => {
      const options = {
        deliveryId: model.delivery.deliveryId,
        expectedStatus: input.expectedStatus,
        expectedUpdatedAt: input.expectedUpdatedAt,
      };
      return action === "requeue"
        ? requeueDeadLetterDelivery(token, options)
        : resolveStaleDelivery(token, options);
    },
    retry: false,
  });

  const closeAfterSettled = (outcome: DeliveryRecoveryOutcome) => {
    exit.beginClose(() => onSettled(outcome));
  };

  const beginRecovery = () => {
    if (
      busy ||
      checkRequired ||
      blocked ||
      confirmBlockedByKey ||
      submissionRef.current !== null
    ) {
      return;
    }
    const generation = authStore.getGeneration();
    setFeedback(null);
    setProgress(false);
    const readbackId = newNotificationReadbackId();
    const returnStatus = new URLSearchParams(
      returnSearch.startsWith("?") ? returnSearch.slice(1) : returnSearch,
    ).get("status");
    const listSubject = returnStatus ?? "all";
    submissionRef.current = startNotificationSubmission({
      send: () =>
        mutation.mutateAsync({
          expectedStatus: model.delivery.status,
          expectedUpdatedAt: model.delivery.updatedAt,
        }),
      answered: (result) =>
        result.ok || (result.status >= 400 && result.status < 500),
      isCurrent: () => authStore.getGeneration() === generation,
      onConfirmed: (settlement) => {
        if (settlement.value.ok) {
          startConfirmedDeliveryReadback(token, listSubject, readbackId);
        }
      },
      onProgress: () => setProgress(true),
      onOutcome: (outcome, timing) => {
        submissionRef.current = null;
        if (outcome.kind === "abandoned") {
          if (!timing.progressShown) {
            setProgress(false);
            setSaving(false);
          }
          return;
        }
        const closeWithProgress = () => {
          // The visible progress label stays on the main button through the
          // shared exit; only a request that never showed it leaves with its
          // original label.
          if (!timing.progressShown) setProgress(false);
          commandPendingRef.current = false;
          setSaving(false);
        };
        if (outcome.kind === "timeout") {
          closeWithProgress();
          closeAfterSettled({
            deliveryId: model.delivery.deliveryId,
            action: "timeout",
            message: NOTIFICATION_TIMEOUT_MESSAGE,
            tone: "warning",
          });
          return;
        }
        const result = (outcome as Extract<typeof outcome, { kind: "reply" }>)
          .value;
        if (result.ok) {
          closeWithProgress();
          closeAfterSettled({
            deliveryId: model.delivery.deliveryId,
            action,
            readbackId,
            message: deliveryRecoverySuccessMessage(action),
            tone: "status",
          });
          return;
        }
        setProgress(false);
        setSaving(false);
        if (result.status === 401) {
          authStore.setEntryNotice({
            kind: "warning",
            title: "登录已过期",
            message: "本次恢复未确认：登录已过期。",
            nextAction: "请重新登录后回到投递记录，核对当前投递再重新选择。",
          });
          returnToSignIn();
          return;
        }
        if (result.status === 403) {
          setBlocked(true);
          setFeedback({
            variant: "error",
            title: "当前账号没有恢复权限",
            message:
              "本次未恢复。改用具备配置管理权限的账号后，关闭卡片并从投递记录重新打开这一条。",
          });
          return;
        }
        if (result.status === 404) {
          setBlocked(true);
          setFeedback({
            variant: "error",
            title: "投递已不存在",
            message: "本次未恢复。请关闭卡片，查看当前投递清单。",
          });
          return;
        }
        if (result.status === 409) {
          setCheckRequired(true);
          setFeedback({
            variant: "error",
            title: "投递状态或租约已变化，未恢复",
            message: "请先核对当前投递。",
          });
          return;
        }
        setBlocked(true);
        setFeedback({
          variant: "error",
          title: "本次未恢复",
          message: `MediaFlow 拒绝了这次恢复（${result.code}）。请关闭卡片，核对当前投递后再操作；系统没有自动重试。`,
        });
      },
    });
    setSaving(true);
  };

  const checkCurrentDelivery = () => {
    if (checking || busy) return;
    setChecking(true);
    setFeedback(null);
    const controller = new AbortController();
    checkRef.current = controller;
    void createCardReadDeadline()(
      (fetchImpl) =>
        fetchNotificationDeliveryDetail(
          token,
          model.delivery.deliveryId,
          fetchImpl,
        ),
      controller.signal,
    ).then(
      (read) => {
        if (controller.signal.aborted) return;
        setChecking(false);
        if (!read.ok) {
          if (read.failure.kind === "not_found") {
            setBlocked(true);
            setFeedback({
              variant: "error",
              title: "投递已不存在",
              message: "请关闭卡片，查看当前投递清单。",
            });
            return;
          }
          setFeedback({
            variant: "warning",
            title: "暂无法核对",
            message:
              read.failure.kind === "forbidden"
                ? "当前账号不能读取这条投递。请保持登录，并改用有投递读取权限的账号。"
                : "请重新读取当前投递。旧证据仍不能提交。",
          });
          return;
        }
        const current =
          action === "requeue"
            ? read.model.actions.requeue
            : read.model.actions.resolveStale;
        const unchanged =
          read.model.delivery.deliveryId === model.delivery.deliveryId &&
          read.model.delivery.status === model.delivery.status &&
          read.model.delivery.updatedAt === model.delivery.updatedAt &&
          current !== null;
        if (unchanged && current.available) {
          setCheckRequired(false);
          setBlocked(false);
          setFeedback(null);
          setCheckedNotice(true);
          if (activationKeyRef.current !== null) {
            setConfirmBlockedByKey(true);
          }
          restoreConfirmFocus.current = true;
          return;
        }
        if (current !== null && !current.available) {
          setFeedback({
            variant: "error",
            title: "当前账号不能恢复这条投递",
            message:
              notificationReasonLabel(
                current.reason,
                "当前账号没有恢复通知投递的权限。",
              ) + " 请关闭卡片，改用具备权限的账号后重新打开。",
          });
          return;
        }
        if (read.model.delivery.status === model.delivery.status) {
          setFeedback({
            variant: "error",
            title: "投递租约已变化，未恢复",
            message: "请关闭后从投递清单重新打开这条投递。",
          });
          return;
        }
        setFeedback({
          variant: "error",
          title: "当前投递已变化，未恢复",
          message: "请关闭后从投递清单重新打开这条投递。",
        });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setChecking(false);
        if (error instanceof ApiReadError) {
          if (error.category === "unauthorized") {
            authStore.setEntryNotice({
              kind: "warning",
              title: "登录已过期",
              message: "核对投递未完成：登录已过期。",
              nextAction: "请重新登录后回到投递记录，核对当前投递再重新选择。",
            });
            returnToSignIn();
            return;
          }
          if (error.category === "forbidden") {
            setFeedback({
              variant: "error",
              title: "当前账号不能读取这条投递",
              message:
                "本次核对未完成。保持当前登录，改用有投递读取权限的账号后重新打开。",
            });
            return;
          }
        }
        setFeedback({
          variant: "warning",
          title: "暂无法核对",
          message: "请重新读取当前投递。旧证据仍不能提交。",
        });
      },
    );
  };

  const actionTitle = deliveryRecoveryActionLabel(action);
  const confirmLabel = deliveryRecoveryConfirmLabel(action);
  const statement = duplicateStatement(action);

  return (
    <>
      <ModalCardShell
        layerRef={layer.layerRef}
        closing={exit.closing}
        skipEntrance
        handoffFrom={handoffFrom}
        busy={busy}
        title={actionTitle}
        titleId={titleId}
        accessibleName={`${actionTitle} ${model.delivery.deliveryId}`}
        description={null}
        closeLabel="关闭确认卡片"
        closeButtonId={CONFIRM_CLOSE_ID}
        closeDisabled={busy}
        onRequestClose={() => {
          if (busy) return;
          exit.beginClose(onCancel);
        }}
        role="dialog"
        size="detail"
        cardClassName="mf-notification-confirm-card"
        bodyClassName="mf-notification-confirm-body"
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              id={CONFIRM_CANCEL_ID}
              disabled={busy}
              onClick={() => {
                if (busy) return;
                exit.beginClose(onCancel);
              }}
            >
              取消
            </Button>
            {checkRequired && (
              <Button
                type="button"
                variant="secondary"
                id={CONFIRM_CHECK_ID}
                disabled={checking || saving}
                onClick={checkCurrentDelivery}
              >
                {checking ? "正在核对…" : "核对当前投递"}
              </Button>
            )}
            <Button
              ref={confirmRef}
              type="button"
              variant="primary"
              id={CONFIRM_PRIMARY_ID}
              disabled={!saving && (checkRequired || blocked)}
              aria-disabled={
                saving ||
                exit.closing ||
                checkRequired ||
                blocked ||
                confirmBlockedByKey ||
                undefined
              }
              onClick={beginRecovery}
              progress={{
                shown: progress,
                label: "正在恢复",
                idleLabel: confirmLabel,
              }}
            >
              {confirmLabel}
            </Button>
          </>
        }
      >
        <div className="mf-notification-identity">
          <strong>{model.delivery.deliveryId}</strong>
          <p className="mf-notification-endpoint">{model.delivery.webhookId}</p>
        </div>
        <p className="mf-notification-confirm-statement">{statement}</p>
        <NotificationSaveReview
          feedback={
            feedback === null
              ? null
              : {
                  title: feedback.title,
                  message: checkRequired
                    ? `${feedback.message} 核对只读取这一条投递；若事实未变且仍符合资格，才可再次明确确认。`
                    : feedback.message,
                }
          }
          checking={false}
          returnFocusId={
            checkRequired
              ? CONFIRM_CHECK_ID
              : blocked
                ? CONFIRM_CANCEL_ID
                : CONFIRM_PRIMARY_ID
          }
          onDismiss={() => setFeedback(null)}
        />
      </ModalCardShell>
      {checkedNotice && (
        <NotificationShortNotice message="已核对当前投递" tone="status" />
      )}
    </>
  );
}
