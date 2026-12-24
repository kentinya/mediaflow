/**
 * The one in-list confirmation card for a Notification Webhook action.
 *
 * The inventory rows carry the six in-line entries of the design. Enable,
 * disable and delete open this card over that same list: it names the selected
 * identifier and receiver address, states what the command changes, and sends
 * at most one request only after the operator confirms it.
 *
 * The card follows the shared submission rhythm of every Notification command:
 * nothing for the first half second, then progress only on the confirm button
 * for at least two seconds, and a lost reply is reconciled only by this
 * request's own retained identity inside the eight second window. A confirmed
 * refusal leaves earlier so the inventory can state what did not apply; at
 * eight seconds the card closes with the timeout statement. The write itself
 * is not cancelled and is never replayed. While that one command is in
 * flight, the card holds in-app Back so its own answer is reported where it
 * was submitted; the design's toggle card adds no prose beyond the identity
 * and its two actions, and only a removal states what the removal keeps.
 */

import { useEffect, useId, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { useAuthToken } from "../../../shared/api/auth-context";
import { authStore } from "../../../shared/api/auth-store";
import {
  deleteWebhookDefinition,
  fetchNotificationDefinition,
  setWebhookDefinitionEnabled,
  testWebhookDefinition,
} from "../../../shared/api/notification-api";
import type { ApiMutationResult } from "../../../shared/api/api-mutation";
import type {
  WebhookDefinitionMutationModel,
  WebhookTestResultModel,
} from "../../../entities/operations/notification";
import { Button } from "../../../shared/ui/Button";
import {
  useModalCardExit,
  useModalLayer,
  WORKSPACE_CARD_EXIT_MS,
} from "../../../shared/ui/modal-card";
import { startCardOpening } from "../../../shared/ui/card-opening";
import { ApiReadError } from "../../../shared/api/api-errors";
import { useExpiredSignIn } from "../../../shared/auth/form-sign-in";
import {
  startNotificationSubmission,
  type NotificationSubmission,
} from "./notification-submission";
import {
  notificationPublicationAnswered,
  readNotificationApply,
  type NotificationPublicationAction,
} from "./notification-publication";
import {
  clearNotificationAction,
  retainNotificationAction,
} from "./notification-action-session";
import {
  NotificationCard,
  NotificationSaveReview,
  type NotificationSaveReviewFeedback,
} from "./notification-card";
import { usePrincipalIdentity } from "../principal-identity-query";
import { newRequestId } from "../../../shared/api/request-id";
import {
  NOTIFICATION_LIST_TEST_SUCCESS_MESSAGE,
  webhookTestFeedback,
  webhookTestReplyFailure,
} from "./notification-test-result";
import {
  newNotificationReadbackId,
  startConfirmedDefinitionReadback,
} from "./notification-inventory-readback";

export type NotificationListActionKind =
  "enable" | "disable" | "delete" | "test";

/** The definition a confirmation card names, read from the list row. */
export interface NotificationListActionTarget {
  readonly webhookId: string;
  readonly url: string;
  readonly enabled: boolean;
  readonly revisionId: string;
  readonly version: number;
}

const ACTION_TITLES: Readonly<Record<NotificationListActionKind, string>> = {
  enable: "启用定义",
  disable: "停用定义",
  delete: "删除定义",
  test: "发送测试",
};

const ACTION_CONFIRM_LABELS: Readonly<
  Record<NotificationListActionKind, string>
> = {
  enable: "确认启用",
  disable: "确认停用",
  delete: "确认删除",
  test: "发送测试",
};

const ACTION_PROGRESS_LABELS: Readonly<
  Record<NotificationListActionKind, string>
> = {
  enable: "正在启用",
  disable: "正在停用",
  delete: "正在删除",
  test: "发送中",
};

const RECEIPT_ACTIONS: Readonly<
  Record<
    Exclude<NotificationListActionKind, "test">,
    NotificationPublicationAction
  >
> = {
  enable: "enable",
  disable: "disable",
  delete: "delete",
};

/** What one settled confirmation hands back to the inventory. */
export type NotificationListActionResult =
  | {
      readonly kind: "applied";
      readonly action: NotificationListActionKind;
      readonly webhookId: string;
      readonly readbackId?: string;
      /** The Active revision this command published, when its reply carried it. */
      readonly published?: {
        readonly revisionId: string;
        readonly version: number;
      };
    }
  | {
      readonly kind: "rejected";
      readonly action: NotificationListActionKind;
      readonly webhookId: string;
      readonly message: string;
      readonly signIn: boolean;
    }
  | {
      readonly kind: "tested";
      readonly webhookId: string;
      readonly readbackId?: string;
      readonly tone: "success" | "error";
      readonly message: string;
      readonly signIn: boolean;
      /** The fixed short notice rather than a closeable receiver failure. */
      readonly shortNotice: boolean;
    }
  | {
      readonly kind: "timeout";
      readonly action: NotificationListActionKind;
    };

/**
 * The one confirmed refusal of this request.
 *
 * A direct reply and the request's own reconciled receipt describe the same
 * refusal, so both use this statement. Leaving the card is the inventory's
 * job: it states what did not apply and reads the current list once.
 */
function rejectionForFailure(
  action: NotificationListActionKind,
  status: number,
  code: string,
): { readonly message: string; readonly signIn: boolean } {
  const verb = ACTION_VERBS[action];
  if (code === "webhook_persistence_failed") {
    return {
      message: `本次未${verb}：配置写入已回滚，原配置仍生效。请在部署端恢复配置数据库写入后重新操作。`,
      signIn: false,
    };
  }
  if (code === "webhook_runtime_failed") {
    return {
      message: `本次未${verb}：候选配置未能载入，原配置仍生效。请在部署端恢复配置运行状态后重新操作。`,
      signIn: false,
    };
  }
  if (status === 401) {
    return { message: `登录已过期，本次未${verb}。`, signIn: true };
  }
  if (status === 403) {
    return {
      message: `当前账号没有管理配置的权限，本次未${verb}。改用具备该权限的账号后重新选择。`,
      signIn: false,
    };
  }
  if (code === "webhook_definition_not_found" || status === 404) {
    return {
      message: `这个 Webhook 已不在当前配置中，本次未${verb}。请核对最新清单后重新选择。`,
      signIn: false,
    };
  }
  if (status === 409 || code === "configuration_version_conflict") {
    return {
      message: `配置已被更新，本次未${verb}。请核对最新清单后重新选择。`,
      signIn: false,
    };
  }
  if (status === 400 || code === "invalid_request") {
    return {
      message: `配置校验未通过，本次未${verb}。请先修正配置。`,
      signIn: false,
    };
  }
  return {
    message: `本次未${verb}（${code}）。请核对最新清单后再操作；系统没有自动重试。`,
    signIn: false,
  };
}

const CONFIRM_CLOSE_ID = "notification-confirm-close";
const CONFIRM_PRIMARY_ID = "notification-confirm-primary";

/**
 * The one removal statement the design keeps under the identity.
 *
 * Enable and disable name their target and their single button, so the design
 * adds no further prose there; only a destructive confirmation states what the
 * removal keeps.
 */
function actionStatement(kind: NotificationListActionKind): string {
  return kind === "delete"
    ? "删除后，该 Webhook 将停止接收新通知。已有投递记录仍可查看。"
    : "";
}

export interface NotificationActionConfirmationProps {
  readonly action: NotificationListActionKind;
  readonly target: NotificationListActionTarget;
  readonly returnFocusId: string;
  /** The entry that keeps focus when the removed row is gone. */
  readonly fallbackFocusId?: string;
  readonly onClose: () => void;
  readonly onSettled: (result: NotificationListActionResult) => void;
}

export function NotificationActionConfirmation({
  action,
  target,
  returnFocusId,
  fallbackFocusId,
  onClose,
  onSettled,
}: NotificationActionConfirmationProps) {
  const token = useAuthToken();
  const principalIdentity = usePrincipalIdentity();
  const principalId = principalIdentity.resolved
    ? principalIdentity.principalId
    : null;
  const titleId = useId();
  const [progress, setProgress] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preflight, setPreflight] =
    useState<NotificationSaveReviewFeedback | null>(null);
  const expiredSignIn = useExpiredSignIn();
  const [actionOpening, setActionOpening] = useState<{
    readonly phase: "reading" | "loading" | "ready" | "failed" | "timeout";
    readonly shown: boolean;
    readonly target: NotificationListActionTarget | null;
    readonly alreadyReached: boolean;
    readonly message: string | null;
  }>(() => ({
    phase: action === "test" ? "ready" : "reading",
    shown: false,
    target: action === "test" ? target : null,
    alreadyReached: false,
    message: null,
  }));
  const submissionRef = useRef<NotificationSubmission | null>(null);
  const exit = useModalCardExit(WORKSPACE_CARD_EXIT_MS);
  const busy = saving || exit.closing;
  const openingVisible = action === "test" || actionOpening.phase !== "reading";
  const layer = useModalLayer({
    active: openingVisible,
    scrollLock: openingVisible,
    onEscape: () => {
      if (!openingVisible || busy) return;
      exit.beginClose(onClose);
    },
    escapeDisabled: () => busy,
    invokerId: returnFocusId,
    fallbackFocusId: fallbackFocusId ?? returnFocusId,
  });
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  // From the final confirmation until this request's own result is shown, an
  // in-app Back must not abandon the card: the one sent write is still being
  // reconciled here, and leaving would lose both its answer and the notice.
  // The retained request identity keeps its exact operator/object/baseline, so
  // holding the navigation neither replays nor cancels anything.
  const commandPendingRef = useRef(false);
  useEffect(() => {
    commandPendingRef.current = saving;
  }, [saving]);
  useBlocker({
    shouldBlockFn: () => commandPendingRef.current,
    enableBeforeUnload: false,
    withResolver: false,
  });
  // Opening the card reads the current published definition and the selected
  // action's own eligibility. Only those exact facts may enable Confirm; the
  // final write uses the card's checked version directly and lets the backend
  // reject a later change. A stale list row never blocks this fresh check.
  useEffect(() => {
    if (action === "test") return undefined;
    const started = startCardOpening<{
      readonly target: NotificationListActionTarget;
      readonly alreadyReached: boolean;
    }>(
      async (signal) => {
        let result: Awaited<ReturnType<typeof fetchNotificationDefinition>>;
        try {
          result = await fetchNotificationDefinition(
            token,
            target.webhookId,
            (url, init) => fetch(url, { ...init, signal }),
          );
        } catch (error) {
          if (error instanceof ApiReadError) throw error;
          throw new ApiReadError("unavailable");
        }
        if (!result.ok) {
          throw new ApiReadError(
            result.failure.kind === "not_found"
              ? "rejected"
              : result.failure.kind === "unauthorized"
                ? "unauthorized"
                : result.failure.kind === "forbidden"
                  ? "forbidden"
                  : "unavailable",
            result.failure.kind === "not_found"
              ? "这个 Webhook 已不在当前配置中。请关闭后从清单重新选择。"
              : result.failure.nextAction,
          );
        }
        const current = result.model;
        const active = current.activeConfiguration;
        if (active === null) {
          throw new ApiReadError(
            "unavailable",
            "当前配置不可用，本次未提交。请关闭后重新选择。",
          );
        }
        const fresh: NotificationListActionTarget = {
          webhookId: current.document.id,
          url: current.document.url,
          enabled: current.document.enabled,
          revisionId: active.revisionId,
          version: active.version,
        };
        const alreadyReached =
          action === "enable"
            ? current.document.enabled === true
            : action === "disable"
              ? current.document.enabled === false
              : false;
        if (!alreadyReached) {
          const eligible = current.actions[action];
          if (!eligible.available) {
            throw new ApiReadError(
              "rejected",
              eligible.reason ??
                "当前账号不能执行这个操作。请关闭后从清单重新选择。",
            );
          }
        }
        return { target: fresh, alreadyReached };
      },
      () =>
        setActionOpening((previous) => ({
          ...previous,
          phase: "loading",
          shown: true,
        })),
      (outcome) => {
        if (outcome.kind === "ready") {
          setActionOpening({
            phase: "ready",
            shown: outcome.shown,
            target: outcome.value.target,
            alreadyReached: outcome.value.alreadyReached,
            message: null,
          });
          return;
        }
        if (outcome.kind === "timeout") {
          setActionOpening((previous) => ({
            ...previous,
            phase: "timeout",
            shown: true,
            message: null,
          }));
          return;
        }
        if (
          outcome.error instanceof ApiReadError &&
          outcome.error.category === "unauthorized"
        ) {
          expiredSignIn({
            nextAction: "请重新登录后从通知清单重新选择。",
          });
          return;
        }
        setActionOpening((previous) => ({
          ...previous,
          phase: "failed",
          shown: outcome.shown,
          message:
            outcome.error instanceof ApiReadError
              ? outcome.error.message
              : "无法读取当前配置，本次不会提交。请关闭后重新选择。",
        }));
      },
    );
    return () => started.cancel();
  }, [action, expiredSignIn, target, target.webhookId, token]);

  useEffect(() => () => submissionRef.current?.stop(), []);

  const mutation = useMutation({
    mutationFn: (input: {
      revisionId: string;
      expectedVersion: number;
      submissionId?: string;
    }): Promise<
      | ApiMutationResult<WebhookDefinitionMutationModel>
      | ApiMutationResult<WebhookTestResultModel>
    > => {
      if (action === "test") {
        return testWebhookDefinition(token, {
          webhookId: activeTarget.webhookId,
          expectedRevisionId: input.revisionId,
          expectedVersion: input.expectedVersion,
        });
      }
      if (input.submissionId === undefined) {
        throw new Error(
          "a configuration command requires its request identity",
        );
      }
      if (action === "delete") {
        return deleteWebhookDefinition(token, {
          revisionId: input.revisionId,
          webhookId: activeTarget.webhookId,
          expectedVersion: input.expectedVersion,
          submissionId: input.submissionId,
        });
      }
      return setWebhookDefinitionEnabled(token, {
        revisionId: input.revisionId,
        webhookId: activeTarget.webhookId,
        expectedVersion: input.expectedVersion,
        enabled: action === "enable",
        submissionId: input.submissionId,
      });
    },
    retry: false,
  });

  const activeTarget =
    action === "test" ? target : (actionOpening.target ?? target);
  const closeAfterSettled = (result: NotificationListActionResult) => {
    exit.beginClose(() => onSettled(result));
  };

  const confirm = () => {
    if (busy) return;
    if (action !== "test" && actionOpening.phase !== "ready") return;
    if (action !== "test" && actionOpening.alreadyReached) return;
    const generation = authStore.getGeneration();
    setPreflight(null);
    setSaving(false);
    setProgress(false);
    if (action === "test") {
      // A signed test has no retained request receipt: the service answers
      // this exact probe once. A missing reply stays unknown and is never
      // read back as a delivery or replayed.
      const readbackId = newNotificationReadbackId();
      submissionRef.current = startNotificationSubmission({
        send: () =>
          mutation.mutateAsync({
            revisionId: activeTarget.revisionId,
            expectedVersion: activeTarget.version,
          }),
        answered: (result) =>
          result.ok ||
          webhookTestReplyFailure(result.status, result.code) !== null,
        isCurrent: () => authStore.getGeneration() === generation,
        onConfirmed: (settlement) => {
          const result =
            settlement.value as ApiMutationResult<WebhookTestResultModel>;
          if (
            result.ok ||
            webhookTestReplyFailure(result.status, result.code) !== null
          ) {
            startConfirmedDefinitionReadback(token, readbackId);
          }
        },
        onProgress: () => setProgress(true),
        onOutcome: (outcome, timing) => {
          submissionRef.current = null;
          if (outcome.kind === "abandoned" || !timing.progressShown) {
            setProgress(false);
            setSaving(false);
          }
          if (outcome.kind === "abandoned") return;
          if (outcome.kind === "timeout") {
            closeAfterSettled({ kind: "timeout", action: "test" });
            return;
          }
          const result = (outcome as Extract<typeof outcome, { kind: "reply" }>)
            .value as ApiMutationResult<WebhookTestResultModel>;
          if (result.ok) {
            const feedback = webhookTestFeedback(result.model);
            closeAfterSettled({
              kind: "tested",
              webhookId: activeTarget.webhookId,
              readbackId,
              tone: feedback.tone === "success" ? "success" : "error",
              message:
                feedback.tone === "success"
                  ? NOTIFICATION_LIST_TEST_SUCCESS_MESSAGE
                  : feedback.message,
              signIn: false,
              shortNotice: false,
            });
            return;
          }
          const refusal = webhookTestReplyFailure(result.status, result.code);
          if (refusal === null) return;
          const stale =
            result.status === 409 ||
            result.code === "configuration_version_conflict";
          closeAfterSettled({
            kind: "tested",
            webhookId: activeTarget.webhookId,
            readbackId,
            tone: "error",
            message: stale
              ? "未发送测试：配置已更新。请刷新清单后重新确认。"
              : refusal.message,
            signIn: refusal.signIn,
            shortNotice: stale,
          });
        },
      });
      setSaving(true);
      return;
    }
    const submissionId = newRequestId();
    if (submissionId === null) {
      setPreflight({
        title: "本次未提交",
        message: "浏览器无法生成请求身份。请更新浏览器后，再确认。",
      });
      return;
    }
    const intent = {
      submissionId,
      webhookId: activeTarget.webhookId,
      action,
      baselineRevisionId: activeTarget.revisionId,
      baselineVersion: activeTarget.version,
    };
    if (!retainNotificationAction(principalId, intent)) {
      setPreflight({
        title: "本次未提交，没有写入",
        message:
          "浏览器无法保存这次的核对信息，本次未提交。恢复会话存储后再确认。",
      });
      return;
    }
    const receiptAction = RECEIPT_ACTIONS[action];
    const readbackId = newNotificationReadbackId();
    submissionRef.current = startNotificationSubmission({
      send: () =>
        mutation.mutateAsync({
          revisionId: activeTarget.revisionId,
          expectedVersion: activeTarget.version,
          submissionId,
        }),
      reconcile: (signal) =>
        readNotificationApply(
          token,
          {
            submissionId,
            webhookId: activeTarget.webhookId,
            baselineRevisionId: activeTarget.revisionId,
            baselineVersion: activeTarget.version,
            action: receiptAction,
            sourceWebhookId: null,
          },
          signal,
        ),
      answered: (result) =>
        result.ok ||
        notificationPublicationAnswered(result.status, result.code),
      isCurrent: () => authStore.getGeneration() === generation,
      onConfirmed: (settlement) => {
        const result =
          settlement.value as ApiMutationResult<WebhookDefinitionMutationModel>;
        if (result.ok) startConfirmedDefinitionReadback(token, readbackId);
      },
      onProgress: () => setProgress(true),
      onOutcome: (outcome, timing) => {
        submissionRef.current = null;
        // A slow command that already shows its own progress keeps that
        // button content through the shared exit; a fast answer that never
        // showed progress leaves with its original label. Either way the
        // visual exit never extends the request window.
        if (outcome.kind === "abandoned" || !timing.progressShown) {
          setProgress(false);
          setSaving(false);
        }
        if (outcome.kind === "abandoned") return;
        clearNotificationAction(principalId, activeTarget.webhookId);
        if (outcome.kind === "timeout") {
          closeAfterSettled({ kind: "timeout", action });
          return;
        }
        const result = (outcome as Extract<typeof outcome, { kind: "reply" }>)
          .value as ApiMutationResult<WebhookDefinitionMutationModel>;
        if (result.ok) {
          closeAfterSettled({
            kind: "applied",
            action,
            webhookId: activeTarget.webhookId,
            readbackId,
            ...(outcome.kind === "reply" && result.model !== null
              ? {
                  published: {
                    revisionId: result.model.revisionId,
                    version: result.model.version,
                  },
                }
              : {}),
          });
          return;
        }
        const rejection = rejectionForFailure(
          action,
          result.status,
          result.code,
        );
        closeAfterSettled({
          kind: "rejected",
          action,
          webhookId: activeTarget.webhookId,
          message: rejection.message,
          signIn: rejection.signIn,
        });
      },
    });
    setSaving(true);
  };

  const submission = mutation.isPending;
  const unconfirmed = action !== "test" && !principalIdentity.resolved;

  const opening =
    action === "test"
      ? undefined
      : {
          phase: actionOpening.phase as
            "reading" | "loading" | "ready" | "failed" | "timeout",
          shown: actionOpening.shown,
        };
  const confirmDisabled =
    action === "test"
      ? saving || submission
      : saving ||
        submission ||
        unconfirmed ||
        actionOpening.phase !== "ready" ||
        actionOpening.alreadyReached;

  return (
    <NotificationCard
      layerRef={layer.layerRef}
      closing={exit.closing}
      busy={
        busy || (opening !== undefined && actionOpening.phase === "loading")
      }
      title={ACTION_TITLES[action]}
      titleId={titleId}
      accessibleName={`${ACTION_TITLES[action]} ${activeTarget.webhookId}`}
      description={null}
      closeButtonId={CONFIRM_CLOSE_ID}
      closeLabel="关闭确认卡片"
      closeDisabled={busy}
      onRequestClose={() => {
        if (busy) return;
        exit.beginClose(onClose);
      }}
      opening={opening}
      role={action === "delete" ? "alertdialog" : "dialog"}
      openingDetail={
        actionOpening.phase === "failed"
          ? (actionOpening.message ?? "无法读取当前配置，本次不会提交。")
          : null
      }
      cardClassName="mf-notification-confirm-card"
      bodyClassName="mf-notification-confirm-body"
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              if (busy) return;
              exit.beginClose(onClose);
            }}
          >
            取消
          </Button>
          <Button
            ref={confirmRef}
            id={CONFIRM_PRIMARY_ID}
            type="button"
            variant="primary"
            className={
              action === "delete" ? "mf-notification-danger-action" : undefined
            }
            disabled={confirmDisabled}
            aria-disabled={
              action === "test" && (saving || submission) ? true : undefined
            }
            title={
              unconfirmed ? "正在核对当前账号，核对完成后才能确认。" : undefined
            }
            onClick={confirm}
            progress={{
              shown: progress,
              label: ACTION_PROGRESS_LABELS[action],
              idleLabel: ACTION_CONFIRM_LABELS[action],
            }}
          >
            {ACTION_CONFIRM_LABELS[action]}
          </Button>
        </>
      }
    >
      <div className="mf-notification-identity">
        <strong>{activeTarget.webhookId}</strong>
        <p className="mf-notification-endpoint">{activeTarget.url}</p>
      </div>
      {actionOpening.alreadyReached && (
        <p className="mf-notification-confirm-statement" role="status">
          {action === "enable" ? "已启用" : "已停用"}
          ，当前状态已达到本次操作意图。
        </p>
      )}
      {action === "delete" && (
        <p className="mf-notification-confirm-statement">
          {actionStatement(action)}
        </p>
      )}
      {unconfirmed && (
        <p className="mf-notification-confirm-statement">
          {principalIdentity.reason === "loading"
            ? "正在核对当前账号，核对完成后才能确认；此时不会提交任何命令。"
            : "无法核对当前账号，本次不会提交。恢复连接后关闭卡片，从清单重新选择。"}
        </p>
      )}
      <NotificationSaveReview
        feedback={preflight}
        checking={false}
        returnFocusId={CONFIRM_PRIMARY_ID}
        onDismiss={() => setPreflight(null)}
      />
    </NotificationCard>
  );
}

const ACTION_VERBS: Readonly<Record<NotificationListActionKind, string>> = {
  enable: "启用",
  disable: "停用",
  delete: "删除",
  test: "测试",
};
