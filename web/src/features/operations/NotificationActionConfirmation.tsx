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
 * request's own retained identity inside the eight second window. At eight
 * seconds the card closes with the timeout statement; the write itself is not
 * cancelled and is never replayed.
 */

import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuthToken } from "../../shared/api/auth-context";
import { authStore } from "../../shared/api/auth-store";
import {
  deleteWebhookDefinition,
  setWebhookDefinitionEnabled,
  type AutomationMutationResult,
} from "../../shared/api/api-client";
import type { WebhookDefinitionMutationModel } from "../../entities/operations/notification";
import { notificationListQueryKey } from "./notification-query";
import { Button } from "../../shared/ui/Button";
import {
  ModalCardShell,
  useModalCardExit,
  useModalLayer,
} from "../../shared/ui/modal-card";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import {
  startNotificationSubmission,
  type NotificationSubmission,
} from "./notification-submission";
import {
  notificationPublicationAnswered,
  notificationPublicationFailure,
  readNotificationApply,
  type NotificationPublicationAction,
} from "./notification-publication";
import {
  clearNotificationAction,
  retainNotificationAction,
} from "./notification-action-session";
import { isUnknownCommandResult } from "./notification-presentation";
import { usePrincipalIdentity } from "./principal-identity-query";
import { newRequestId } from "../../shared/api/request-id";

export type NotificationListActionKind = "enable" | "disable" | "delete";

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
};

const ACTION_CONFIRM_LABELS: Readonly<
  Record<NotificationListActionKind, string>
> = {
  enable: "确认启用",
  disable: "确认停用",
  delete: "确认删除",
};

const ACTION_PROGRESS_LABELS: Readonly<
  Record<NotificationListActionKind, string>
> = {
  enable: "正在启用",
  disable: "正在停用",
  delete: "正在删除",
};

const RECEIPT_ACTIONS: Readonly<
  Record<NotificationListActionKind, NotificationPublicationAction>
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
    }
  | {
      readonly kind: "timeout";
      readonly action: NotificationListActionKind;
    };

function actionStatement(kind: NotificationListActionKind): string {
  return kind === "delete"
    ? "删除后，该 Webhook 将停止生成新的通知；已有投递记录仍可查看，已经发出的请求不会撤回。"
    : kind === "enable"
      ? "启用后，该 Webhook 会接收后续匹配事件的通知。"
      : "停用后，该 Webhook 不再接收新的通知；已有投递记录仍可查看。";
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
  const queryClient = useQueryClient();
  const principalIdentity = usePrincipalIdentity();
  const principalId = principalIdentity.resolved
    ? principalIdentity.principalId
    : null;
  const titleId = useId();
  const [progress, setProgress] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submissionRef = useRef<NotificationSubmission | null>(null);
  const exit = useModalCardExit();
  const busy = saving || exit.closing;
  const layer = useModalLayer({
    onEscape: () => {
      if (busy) return;
      exit.beginClose(onClose);
    },
    escapeDisabled: () => busy,
    invokerId: returnFocusId,
    fallbackFocusId: fallbackFocusId ?? returnFocusId,
  });
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    confirmRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => () => submissionRef.current?.stop(), []);

  const mutation = useMutation({
    mutationFn: (input: {
      revisionId: string;
      expectedVersion: number;
      submissionId: string;
    }): Promise<AutomationMutationResult<WebhookDefinitionMutationModel>> => {
      if (action === "delete") {
        return deleteWebhookDefinition(token, {
          revisionId: input.revisionId,
          webhookId: target.webhookId,
          expectedVersion: input.expectedVersion,
          submissionId: input.submissionId,
        });
      }
      return setWebhookDefinitionEnabled(token, {
        revisionId: input.revisionId,
        webhookId: target.webhookId,
        expectedVersion: input.expectedVersion,
        enabled: action === "enable",
        submissionId: input.submissionId,
      });
    },
    retry: false,
  });

  const closeAfterSettled = (result: NotificationListActionResult) => {
    exit.beginClose(() => onSettled(result));
  };

  const confirm = () => {
    if (busy) return;
    const submissionId = newRequestId();
    if (submissionId === null) {
      setError("浏览器无法生成请求身份，本次未提交。");
      return;
    }
    const intent = {
      submissionId,
      webhookId: target.webhookId,
      action,
      baselineRevisionId: target.revisionId,
      baselineVersion: target.version,
    };
    if (!retainNotificationAction(principalId, intent)) {
      setError(
        "浏览器无法保存这次的核对信息，本次未提交。恢复会话存储后再确认。",
      );
      return;
    }
    const generation = authStore.getGeneration();
    setError(null);
    setSaving(false);
    setProgress(false);
    submissionRef.current = startNotificationSubmission({
      send: () =>
        mutation.mutateAsync({
          revisionId: target.revisionId,
          expectedVersion: target.version,
          submissionId,
        }),
      reconcile: (signal) =>
        readNotificationApply(
          token,
          {
            submissionId,
            webhookId: target.webhookId,
            baselineRevisionId: target.revisionId,
            baselineVersion: target.version,
            action: RECEIPT_ACTIONS[action],
            sourceWebhookId: null,
          },
          signal,
        ),
      answered: (result) =>
        result.ok ||
        notificationPublicationAnswered(result.status, result.code),
      isCurrent: () => authStore.getGeneration() === generation,
      onProgress: () => setProgress(true),
      onOutcome: (outcome) => {
        submissionRef.current = null;
        setProgress(false);
        setSaving(false);
        if (outcome.kind === "abandoned") return;
        clearNotificationAction(principalId, target.webhookId);
        void queryClient.invalidateQueries({
          queryKey: [notificationListQueryKey],
        });
        if (outcome.kind === "timeout") {
          closeAfterSettled({ kind: "timeout", action });
          return;
        }
        const result = (outcome as Extract<typeof outcome, { kind: "reply" }>)
          .value;
        if (result.ok) {
          closeAfterSettled({
            kind: "applied",
            action,
            webhookId: target.webhookId,
          });
          return;
        }
        const failure = notificationPublicationFailure(result.code);
        if (failure !== null) {
          setError(`本次未${ACTION_VERBS[action]}：${failure}`);
          return;
        }
        if (isUnknownCommandResult(result.status, result.code)) {
          setError(
            `本次${ACTION_VERBS[action]}结果未知。请按实际页面核对当前清单，系统不会自动重试。`,
          );
          return;
        }
        if (result.status === 401) {
          setError(
            "登录已过期，本次未执行。关闭后通过正式登录回到清单重新选择。",
          );
          return;
        }
        if (result.status === 403) {
          setError(
            "当前账号没有管理配置的权限，本次未执行。改用具备该权限的账号后重新选择。",
          );
          return;
        }
        if (
          result.status === 409 ||
          result.code === "configuration_version_conflict"
        ) {
          setError(
            "配置已被更新，本次未应用。关闭卡片，核对最新清单后重新选择。",
          );
          return;
        }
        if (
          result.code === "webhook_definition_not_found" ||
          result.status === 404
        ) {
          setError(
            `这个 Webhook 已不在当前配置中，本次未${ACTION_VERBS[action]}。关闭卡片查看最新清单。`,
          );
          return;
        }
        setError(
          `本次未${ACTION_VERBS[action]}（${result.code}）。关闭卡片核对最新清单后再操作；系统没有自动重试。`,
        );
      },
    });
    setSaving(true);
  };

  const submission = mutation.isPending;
  const unconfirmed = !principalIdentity.resolved;

  return (
    <ModalCardShell
      layerRef={layer.layerRef}
      closing={exit.closing}
      busy={busy}
      title={ACTION_TITLES[action]}
      titleId={titleId}
      accessibleName={`${ACTION_TITLES[action]} ${target.webhookId}`}
      description={null}
      closeLabel="关闭确认卡片"
      closeDisabled={busy}
      onRequestClose={() => {
        if (busy) return;
        exit.beginClose(onClose);
      }}
      role={action === "delete" ? "alertdialog" : "dialog"}
      size="detail"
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
            type="button"
            variant="primary"
            className={
              action === "delete" ? "mf-notification-danger-action" : undefined
            }
            disabled={saving || submission || unconfirmed}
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
        <strong>{target.webhookId}</strong>
        <p className="mf-notification-endpoint">{target.url}</p>
      </div>
      <p className="mf-notification-confirm-statement">
        {actionStatement(action)}
      </p>
      {unconfirmed && (
        <p className="mf-notification-confirm-statement">
          {principalIdentity.reason === "loading"
            ? "正在核对当前账号，核对完成后才能确认；此时不会提交任何命令。"
            : "无法核对当前账号，本次不会提交。恢复连接后关闭卡片，从清单重新选择。"}
        </p>
      )}
      {error !== null && (
        <StatusBanner variant="error" title="本次未应用">
          <p>{error}</p>
        </StatusBanner>
      )}
    </ModalCardShell>
  );
}

const ACTION_VERBS: Readonly<Record<NotificationListActionKind, string>> = {
  enable: "启用",
  disable: "停用",
  delete: "删除",
};
