/**
 * Request identity for one Notification publication.
 *
 * A direct Webhook apply publishes a managed configuration revision. The
 * browser keeps the exact request identity so a lost response can be verified
 * read-only instead of replayed. The identity is scoped to the authenticated
 * principal and the definition (or new-definition/copy form) it belongs to, so
 * one card's outstanding publication can never be adopted by another.
 *
 * The identity lives only for the card's own eight second reconciliation
 * window: a reload or a later visit reads the current Active and never resumes
 * an old receipt. A write that cannot retain this identity before it is sent is
 * never sent: the card keeps its input and says the operation was not
 * submitted.
 */

import type { AutomationMutationResult } from "../../shared/api/api-client";
import { reconcileSystemSettings } from "../../shared/api/configuration-api";
import {
  isUnknownCommandResult,
  type WebhookFormIssue,
} from "./notification-presentation";

export type NotificationPublicationAction =
  "create" | "edit" | "copy" | "enable" | "disable" | "delete";

const PENDING_APPLY_PREFIX = "mediaflow.notification.apply-pending:v1:";

export interface PendingNotificationApply {
  readonly submissionId: string;
  /** The definition this request writes: the created id, or the edited id. */
  readonly webhookId: string;
  /** The exact Active revision the submitted form was read against. */
  readonly baselineRevisionId: string;
  readonly baselineVersion: number;
  readonly action: NotificationPublicationAction;
  /** The copy source for a copy; `null` for every other action. */
  readonly sourceWebhookId: string | null;
}

export function newNotificationSubmissionId(): string | null {
  try {
    const cryptoApi = globalThis.crypto;
    if (typeof cryptoApi?.randomUUID === "function") {
      return cryptoApi.randomUUID();
    }
    if (typeof cryptoApi?.getRandomValues === "function") {
      const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (value) =>
        value.toString(16).padStart(2, "0"),
      ).join("");
      return `apply-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Retain one request identity before it is sent, and report whether the
 * browser really kept it.
 *
 * The write request is only allowed after this answered `true`: a request
 * whose receipt could never be reconciled would become an unrecoverable
 * unknown outcome, so the card keeps its input and sends nothing instead.
 */
export function retainNotificationApply(
  principalId: string | null,
  scope: string,
  pending: PendingNotificationApply,
): boolean {
  if (principalId === null || typeof window === "undefined") return false;
  try {
    const key = `${PENDING_APPLY_PREFIX}${encodeURIComponent(principalId).slice(0, 160)}:${encodeURIComponent(scope).slice(0, 160)}`;
    window.sessionStorage.setItem(key, JSON.stringify(pending));
    return window.sessionStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

/**
 * The exact card one retained form or request belongs to. The create card is
 * one per-principal entry; an edit is scoped to its definition and a copy to
 * its source, so each card owns exactly one input and one request identity.
 */
export function notificationApplyScope(
  kind: "editor" | "create" | "copy" | "list-action",
  webhookId: string,
): string {
  if (kind === "create") return "create";
  if (kind === "list-action") return `action:${webhookId}`;
  return kind === "copy" ? `copy:${webhookId}` : `editor:${webhookId}`;
}

/** The retained receipt action name each submitted operator action records. */
const RECEIPT_ACTIONS: Readonly<Record<NotificationPublicationAction, string>> =
  {
    create: "guided_create",
    edit: "guided_update",
    copy: "copy",
    enable: "enable",
    disable: "disable",
    delete: "guided_delete",
  };

export async function readNotificationApply(
  token: string | null,
  pending: PendingNotificationApply,
  signal: AbortSignal,
): Promise<AutomationMutationResult<null> | null> {
  const result = await reconcileSystemSettings(
    token,
    pending.submissionId,
    (url, init) => fetch(url, { ...init, signal }),
  );
  const receipt = result.webhookReceipt;
  const action = RECEIPT_ACTIONS[pending.action];
  if (
    result.submissionId !== pending.submissionId ||
    typeof receipt !== "object" ||
    receipt === null ||
    !("action" in receipt && receipt.action === action) ||
    !("objectId" in receipt && receipt.objectId === pending.webhookId) ||
    !("sourceId" in receipt && receipt.sourceId === pending.sourceWebhookId) ||
    !(
      "baselineRevisionId" in receipt &&
      receipt.baselineRevisionId === pending.baselineRevisionId
    ) ||
    !(
      "baselineVersion" in receipt &&
      receipt.baselineVersion === pending.baselineVersion
    )
  ) {
    return null;
  }
  if (result.state === "COMMITTED" || result.state === "SUPERSEDED") {
    return { ok: true, status: 200, model: null };
  }
  if (
    result.state === "NOT_COMMITTED" &&
    "code" in receipt &&
    typeof receipt.code === "string"
  ) {
    const code = receipt.code;
    const status =
      notificationPublicationFailure(code) !== null
        ? 503
        : code === "invalid_request"
          ? 400
          : 409;
    const details: Record<string, string> = {};
    if (
      code === "invalid_request" &&
      "field" in receipt &&
      typeof receipt.field === "string"
    ) {
      details.field = receipt.field;
    }
    if (
      code === "invalid_request" &&
      "reason" in receipt &&
      receipt.reason === "candidate_validation_failed"
    ) {
      details.reason = receipt.reason;
    }
    return {
      ok: false,
      status,
      code,
      ...(Object.keys(details).length === 0 ? {} : { details }),
    };
  }
  return null;
}

const publicationFieldIssues: readonly WebhookFormIssue[] = [
  {
    field: "url",
    message: "请输入不含用户名、密码、查询字符串或片段的有效 HTTPS 地址。",
  },
  { field: "secretEnv", message: "请输入合法的密钥环境变量名。" },
  { field: "events", message: "请选择至少一个受支持的订阅事件。" },
  { field: "timeoutSeconds", message: "请求超时必须在 0.1 至 120 秒之间。" },
  { field: "maxAttempts", message: "最大尝试次数必须为 1 至 20 之间的整数。" },
  {
    field: "baseRetrySeconds",
    message: "基础重试间隔必须在 0.1 至 86400 秒之间。",
  },
  {
    field: "maxRetrySeconds",
    message: "最大重试间隔必须在 0.1 至 86400 秒之间，且不能小于基础重试间隔。",
  },
];

/** The one bounded statement of a whole-candidate validation refusal. */
export const NOTIFICATION_CANDIDATE_REJECTED_MESSAGE =
  "完整配置校验未通过。请修正配置后再保存。";

/**
 * The whole candidate failed canonical validation.
 *
 * This is the one 400 refusal that names no field: the complete Webhook was
 * rejected as a unit, so the card states one bounded reason without moving any
 * single input or pretending the operator's own fields are individually wrong.
 */
export function notificationPublicationCandidateRejected(
  result: Extract<AutomationMutationResult<unknown>, { ok: false }>,
): boolean {
  return (
    result.status === 400 &&
    result.code === "invalid_request" &&
    result.details?.reason === "candidate_validation_failed"
  );
}

export function notificationPublicationFieldIssue(
  result: Extract<AutomationMutationResult<unknown>, { ok: false }>,
): WebhookFormIssue | null {
  return result.status === 400 && result.code === "invalid_request"
    ? (publicationFieldIssues.find(
        (issue) => issue.field === result.details?.field,
      ) ?? null)
    : null;
}

export function notificationPublicationFailure(code: string): string | null {
  if (code === "webhook_persistence_failed") {
    return "配置写入已回滚，原配置仍生效。请在部署端恢复配置数据库写入，再保存。";
  }
  if (code === "webhook_runtime_failed") {
    return "候选配置未能载入，原配置仍生效。请在部署端恢复配置运行状态，再保存。";
  }
  return null;
}

export function notificationPublicationAnswered(
  status: number,
  code: string,
): boolean {
  return (
    notificationPublicationFailure(code) !== null ||
    !isUnknownCommandResult(status, code)
  );
}
