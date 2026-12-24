/**
 * V2 Webhook definition card.
 *
 * The card opens over the Notification definition list and reads the bounded
 * definition document: exact published Active identity and deployment-owned
 * secret readiness. Edit, copy and the signed test stay row entries in that
 * inventory; this deep link stays read-only so it always reviews the
 * definition the list actually showed.
 */

import { useState } from "react";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import {
  useAuthGeneration,
  useAuthToken,
} from "../../../shared/api/auth-context";
import {
  fetchNotificationDefinition,
  type NotificationDefinitionRead,
} from "../../../shared/api/notification-api";
import type { WebhookDefinitionModel } from "../../../entities/operations/notification";
import { useNotificationOpening } from "./notification-opening";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { Button } from "../../../shared/ui/Button";
import { ScrollRegion } from "../../../shared/ui/scroll-area";
import { notificationEventLabel } from "./notification-presentation";
import {
  NotificationCard,
  NotificationDiscardConfirmation,
  useMissingObjectReadback,
  useNotificationCardGuard,
  useNotificationListCardAddress,
} from "./notification-card";

const READ_FAILURE_TITLES: Readonly<Record<string, string>> = {
  forbidden: "当前账号不能读取这个定义",
  unauthorized: "读取需要重新登录",
  unavailable: "通知服务暂时不可用",
  rejected: "定义读取被拒绝",
  malformed: "定义读取结果无法理解",
  not_found: "这个 Webhook 定义已不在当前配置中",
};

/**
 * The one bounded line under this card's failure mark.
 *
 * A read that answered with its own failure document names its real cause; a
 * read that answered with nothing at all names only the fact that it did not
 * finish, so the card never claims that the definition is absent.
 */
function readFailureDetail(
  read: NotificationDefinitionRead | null,
): string | null {
  if (read === null) return "本次读取没有完成";
  return read.ok ? null : READ_FAILURE_TITLES[read.failure.kind];
}

const READ_FAILURE_NEXT_ACTIONS: Readonly<Record<string, string>> = {
  forbidden:
    "保持当前登录；改用有配置读取权限的账号后，从通知清单重新打开这个定义。",
  unauthorized: "通过正式登录恢复会话后，从原入口重新打开这个定义。",
  unavailable: "确认 MediaFlow 服务可用后，从原入口重新打开这个定义。",
  rejected: "这个定义当前不可读；从通知清单重新选择现有定义。",
  malformed: "关闭后从原入口重新打开；服务端可能正在更新。",
  not_found: "关闭卡片，在通知清单里选择仍然存在的定义。",
};

interface KnownOutcome {
  readonly title: string;
  readonly message: string;
}

function readCreatedOutcome(
  state: unknown,
  expectedWebhookId: string,
): KnownOutcome | null {
  if (state === null || typeof state !== "object") return null;
  const value = (state as Record<string, unknown>)["notificationCreateOutcome"];
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record["webhookId"] !== "string" ||
    record["webhookId"] !== expectedWebhookId ||
    typeof record["revisionId"] !== "string" ||
    typeof record["version"] !== "number"
  ) {
    return null;
  }
  return {
    title: "定义已发布",
    message: `Webhook ${record["webhookId"]} 已发布为新的生效配置（版本 ${record["version"]}）。页面正在读取真实生效状态。`,
  };
}

function readActivationOutcome(
  state: unknown,
  expectedWebhookId: string,
): KnownOutcome | null {
  if (state === null || typeof state !== "object") return null;
  const value = (state as Record<string, unknown>)[
    "notificationActivationOutcome"
  ];
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record["webhookId"] !== "string" ||
    record["webhookId"] !== expectedWebhookId ||
    typeof record["revisionId"] !== "string" ||
    typeof record["version"] !== "number"
  ) {
    return null;
  }
  return {
    title: "定义已发布为已生效配置",
    message: `Webhook ${record["webhookId"]} 已发布，版本 ${record["version"]}。页面正在读取真实已生效状态；读取失败时这条命令结果仍然有效。`,
  };
}

/**
 * Keep the last successfully read definition while this card's own re-read
 * fails or while another definition replaces it.
 *
 * The retained document is never presented as current truth: the card labels
 * it stale and offers the same read again. A different authenticated authority
 * drops it, so no content of another account survives a session change.
 */
function useRetainedDefinition(
  value: WebhookDefinitionModel | null,
  generation: number,
): WebhookDefinitionModel | null {
  const [retained, setRetained] = useState<{
    readonly generation: number;
    readonly value: WebhookDefinitionModel | null;
  }>({ generation, value: null });
  const current = retained.generation === generation ? retained.value : null;
  // Adopt a freshly read document during render, which is React's own
  // "adjust state when the input changes" pattern; a failed later read keeps
  // this snapshot instead of erasing a known command result.
  if (
    value !== null &&
    (retained.generation !== generation || retained.value !== value)
  ) {
    setRetained({ generation, value });
  }
  return value ?? current;
}

export function NotificationDetailPage({
  webhookId: openedWebhookId,
  onClose,
}: {
  readonly webhookId?: string;
  readonly onClose?: () => void;
} = {}) {
  const params = useParams({ strict: false }) as { webhookId?: string };
  const webhookId = openedWebhookId ?? params.webhookId ?? "";
  useNotificationListCardAddress();
  const token = useAuthToken();
  const navigate = useNavigate();
  const location = useLocation();
  // One bounded opening owns this card's first read. It starts with the
  // authenticated route entry exactly as it starts with a list click, so a deep
  // link, a browser Back and a fresh tab share the same 0.5/2/8 second rules.
  const authGeneration = useAuthGeneration();
  const subject = token === null ? "" : `${token.length}:${webhookId}`;
  const opening = useNotificationOpening<NotificationDefinitionRead>({
    subject,
    read: (fetchImpl) =>
      fetchNotificationDefinition(token, webhookId, fetchImpl),
    isFailure: (read) => !read.ok,
  });
  const currentRead: NotificationDefinitionRead | null = opening.value;
  const liveDefinition =
    currentRead !== null && currentRead.ok ? currentRead.model : null;
  const readFailure =
    currentRead !== null && !currentRead.ok ? currentRead.failure : null;
  const definition = useRetainedDefinition(liveDefinition, authGeneration);
  // The retained document is labelled as not current only once this opening's
  // own re-read has actually failed or timed out; while it is still in flight
  // the card says that instead.
  const document = definition?.document ?? null;
  const missing =
    opening.phase === "failed" && readFailure?.kind === "not_found";
  useMissingObjectReadback(missing, `view:${webhookId}`);
  const busy = false;
  const closeCard = () => {
    if (onClose !== undefined) {
      onClose();
      return;
    }
    void navigate({ to: "/operations/notifications" });
  };
  const guard = useNotificationCardGuard({
    busy,
    dirty: false,
    onClose: closeCard,
    onDiscard: () => {},
    firstFieldId: "notification-detail-close",
    fallbackFocusId: "notification-definitions-background",
    painted: opening.phase !== "reading",
  });

  const knownOutcome =
    readActivationOutcome(location.state, webhookId) ??
    readCreatedOutcome(location.state, webhookId);

  return (
    <>
      <NotificationCard
        layerRef={guard.layerRef}
        closing={guard.closing || guard.formExiting}
        hidden={guard.formHidden}
        inert={guard.formInert}
        busy={busy}
        title="查看定义"
        titleId="notification-detail-title"
        accessibleName={`Webhook ${webhookId}`}
        description={null}
        closeDisabled={busy}
        onRequestClose={guard.attemptClose}
        opening={{
          phase:
            knownOutcome !== null &&
            (opening.phase === "failed" || opening.phase === "timeout")
              ? "ready"
              : opening.phase,
          shown: opening.shown,
        }}
        openingDetail={
          opening.phase === "failed" ? readFailureDetail(opening.value) : null
        }
        footer={
          <Button
            type="button"
            variant="primary"
            id="notification-detail-close"
            disabled={busy}
            onClick={guard.attemptClose}
          >
            关闭
          </Button>
        }
      >
        {knownOutcome !== null && (
          <div className="mf-notification-attention">
            <StatusBanner variant="success" title={knownOutcome.title}>
              <p>{knownOutcome.message}</p>
            </StatusBanner>
          </div>
        )}
        {knownOutcome !== null && definition === null && (
          <div className="mf-notification-card-status">
            <StatusBanner variant="warning" title="定义的后续读取没有完成">
              <p>
                上面这条命令结果仍然有效。关闭卡片后从原入口重新打开即可读取当前定义，不会重发命令。
              </p>
            </StatusBanner>
          </div>
        )}
        {knownOutcome !== null && readFailure !== null && (
          <div className="mf-notification-card-status">
            <StatusBanner variant="warning" title="命令结果有效，定义暂不可读">
              <p>{READ_FAILURE_NEXT_ACTIONS[readFailure.kind]}</p>
            </StatusBanner>
          </div>
        )}
        {readFailure !== null && definition === null && (
          <div className="mf-notification-card-status">
            <StatusBanner
              variant={readFailure.kind === "forbidden" ? "warning" : "error"}
              title={READ_FAILURE_TITLES[readFailure.kind]}
            >
              <p>{READ_FAILURE_NEXT_ACTIONS[readFailure.kind]}</p>
            </StatusBanner>
          </div>
        )}
        {definition !== null && document !== null && (
          <ScrollRegion className="mf-notification-card-scroll" axis="y">
            <div className="mf-notification-identity">
              <div className="mf-notification-identity-head">
                <strong>{document.id}</strong>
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

            {!document.structuralValid && document.validationError !== null && (
              <StatusBanner variant="error" title="定义无效">
                <p>{document.validationError}</p>
              </StatusBanner>
            )}

            <dl className="mf-notification-facts">
              <dt>HTTPS 接收地址</dt>
              <dd className="mf-notification-endpoint">{document.url}</dd>
              <dt>订阅事件</dt>
              <dd>
                <span className="mf-notification-events">
                  {document.events.map((event) => (
                    <span className="mf-notification-event" key={event}>
                      {notificationEventLabel(event)}
                    </span>
                  ))}
                </span>
              </dd>
              <dt>请求超时</dt>
              <dd>{document.timeoutSeconds} 秒</dd>
              <dt>最大尝试次数</dt>
              <dd>{document.maxAttempts} 次</dd>
              <dt>重试间隔</dt>
              <dd>
                {document.baseRetrySeconds}–{document.maxRetrySeconds} 秒
              </dd>
            </dl>
          </ScrollRegion>
        )}
      </NotificationCard>
      <NotificationDiscardConfirmation guard={guard} />
    </>
  );
}
