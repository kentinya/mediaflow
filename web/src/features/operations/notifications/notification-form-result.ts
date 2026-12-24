/**
 * The one bounded outcome a Notification form hands back to its inventory.
 *
 * The form cards open over the definition list, so a settled save closes the
 * card and returns to that same mounted list with this outcome. The outcome is
 * carried in the navigation entry's state rather than in the URL, so a reload
 * or a later re-entry reads only the current Active and never replays an old
 * notice. It names one exact action and the definition that action published;
 * the row shown on the list is still the row the server read back.
 */

import type { WebhookFormValues } from "./notification-presentation";

export interface NotificationFormEvidence {
  readonly values: WebhookFormValues;
}

/**
 * The exact Active revision a settled form published.
 *
 * The inventory judges its own read-back against this identity: a read of the
 * same or a later revision may place the row, an earlier Active is a known
 * stale list and never the confirmation of this request.
 */
export interface NotificationFormRevision {
  readonly revisionId: string;
  readonly version: number;
}

export type NotificationFormOutcome =
  | {
      readonly kind: "created";
      readonly webhookId: string;
      readonly readbackId?: string;
      readonly published?: NotificationFormRevision;
      readonly evidence?: NotificationFormEvidence;
    }
  | {
      readonly kind: "saved";
      readonly webhookId: string;
      readonly readbackId?: string;
      readonly published?: NotificationFormRevision;
      readonly evidence?: NotificationFormEvidence;
    }
  | {
      readonly kind: "copied";
      readonly webhookId: string;
      readonly sourceWebhookId: string;
      readonly readbackId?: string;
      readonly published?: NotificationFormRevision;
      readonly evidence?: NotificationFormEvidence;
    }
  | { readonly kind: "timeout" }
  | { readonly kind: "test-unknown" }
  | {
      readonly kind: "removed";
      readonly action: "edit" | "copy";
      readonly subject: string;
    };

const FORM_OUTCOME_KEY = "notificationFormOutcome";

function boundedId(value: unknown): string | null {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 64 &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
    ? value
    : null;
}

function boundedEvidence(value: unknown): NotificationFormEvidence | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const values = (value as Record<string, unknown>)["values"];
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return undefined;
  }
  const form = values as Record<string, unknown>;
  const url = form["url"];
  const secretEnv = form["secretEnv"];
  const events = form["events"];
  const enabled = form["enabled"];
  const timeoutSeconds = form["timeoutSeconds"];
  const maxAttempts = form["maxAttempts"];
  const baseRetrySeconds = form["baseRetrySeconds"];
  const maxRetrySeconds = form["maxRetrySeconds"];
  if (
    typeof url !== "string" ||
    typeof secretEnv !== "string" ||
    !Array.isArray(events) ||
    !events.every((event) => typeof event === "string") ||
    typeof enabled !== "boolean" ||
    typeof timeoutSeconds !== "string" ||
    typeof maxAttempts !== "string" ||
    typeof baseRetrySeconds !== "string" ||
    typeof maxRetrySeconds !== "string"
  ) {
    return undefined;
  }
  return {
    values: {
      url,
      secretEnv,
      events,
      enabled,
      timeoutSeconds,
      maxAttempts,
      baseRetrySeconds,
      maxRetrySeconds,
    },
  };
}

function boundedRevision(value: unknown): NotificationFormRevision | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const revisionId = boundedId(record["revisionId"]);
  const version = record["version"];
  return revisionId === null ||
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 0
    ? undefined
    : { revisionId, version };
}

/** Read the one outcome this navigation entry carries, or nothing. */
export function readNotificationFormOutcome(
  state: unknown,
): NotificationFormOutcome | null {
  if (state === null || typeof state !== "object") return null;
  const value = (state as Record<string, unknown>)[FORM_OUTCOME_KEY];
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const kind = record["kind"];
  if (kind === "timeout") return { kind: "timeout" };
  if (kind === "test-unknown") return { kind: "test-unknown" };
  if (kind === "removed") {
    const subject = boundedId(record["subject"]);
    const action = record["action"];
    if (subject === null) return null;
    if (action !== "edit" && action !== "copy") return null;
    return { kind: "removed", action, subject };
  }
  const webhookId = boundedId(record["webhookId"]);
  const readbackId = boundedId(record["readbackId"]) ?? undefined;
  const published = boundedRevision(record["published"]);
  const evidence = boundedEvidence(record["evidence"]);
  if (kind === "created" || kind === "saved") {
    return webhookId === null
      ? null
      : {
          kind,
          webhookId,
          ...(readbackId === undefined ? {} : { readbackId }),
          ...(published === undefined ? {} : { published }),
          ...(evidence === undefined ? {} : { evidence }),
        };
  }
  if (kind === "copied") {
    const sourceWebhookId = boundedId(record["sourceWebhookId"]);
    return webhookId === null || sourceWebhookId === null
      ? null
      : {
          kind: "copied",
          webhookId,
          sourceWebhookId,
          ...(readbackId === undefined ? {} : { readbackId }),
          ...(published === undefined ? {} : { published }),
          ...(evidence === undefined ? {} : { evidence }),
        };
  }
  return null;
}

/** The route state a settled form carries back to its inventory. */
export function notificationFormOutcomeState(
  outcome: NotificationFormOutcome,
): Record<string, unknown> {
  return { [FORM_OUTCOME_KEY]: outcome };
}

export interface NotificationFormNotice {
  readonly message: string;
  readonly tone: "status" | "warning" | "error";
  /** The definition row this notice is about, when it was read back. */
  readonly mark: string | null;
  /** The copy source: the published copy is placed directly after it. */
  readonly after: string | null;
}

/** The short top notice one outcome states, in the operator's own words. */
export function notificationFormNotice(
  outcome: NotificationFormOutcome,
): NotificationFormNotice {
  switch (outcome.kind) {
    case "created":
      return {
        message: `已新建 Webhook「${outcome.webhookId}」。`,
        tone: "status",
        mark: outcome.webhookId,
        after: null,
      };
    case "saved":
      return {
        message: `已保存 Webhook「${outcome.webhookId}」。`,
        tone: "status",
        mark: outcome.webhookId,
        after: null,
      };
    case "copied":
      return {
        message: `已保存停用副本「${outcome.webhookId}」。`,
        tone: "status",
        mark: outcome.webhookId,
        after: outcome.sourceWebhookId,
      };
    case "removed":
      return {
        message:
          outcome.action === "copy"
            ? "复制源已被移除，本次未保存。"
            : "编辑对象已被移除，本次未保存。",
        tone: "error",
        mark: null,
        after: null,
      };
    case "timeout":
      return {
        message: "操作超时，请以实际页面为准",
        tone: "warning",
        mark: null,
        after: null,
      };
    case "test-unknown":
      return {
        message:
          "测试结果未知。签名请求可能已发送，请先核对接收端，再决定是否重测。不会自动重发。",
        tone: "warning",
        mark: null,
        after: null,
      };
  }
}

/**
 * Place the just-published row where the design shows it without inventing it:
 * a new definition first, a copy directly after its source, and every other
 * row in the order the server read.
 */
export function orderNotificationRows<T>(
  rows: readonly T[],
  mark: string | null,
  sourceId: string | null,
  idOf: (row: T) => string,
  sourceRemoved = false,
): T[] {
  if (mark === null) return [...rows];
  const target = rows.find((row) => idOf(row) === mark);
  if (target === undefined) return [...rows];
  const rest = rows.filter((row) => row !== target);
  if (sourceId === null) return [target, ...rest];
  if (sourceRemoved) return [...rows];
  const sourceIndex = rest.findIndex((row) => idOf(row) === sourceId);
  if (sourceIndex < 0) return [...rest, target];
  return [
    ...rest.slice(0, sourceIndex + 1),
    target,
    ...rest.slice(sourceIndex + 1),
  ];
}
