/**
 * Retained Webhook form drafts for the three Notification form cards.
 *
 * A form card keeps its unsaved input across an explicit re-entry, a reload
 * that ended the session, or the formal sign-in continuation, so the operator
 * never retypes a reviewed form. The draft is bound to one principal, one
 * exact card (create, editor or copy of one source) and the exact Active
 * baseline the input was reviewed against.
 *
 * The draft is only input: opening, restoring or discarding it writes nothing.
 * When the current Active no longer matches the retained baseline the input is
 * kept and the card says that a current-configuration check is required; a
 * save is still one explicit, newly reviewed command against the read
 * baseline. A sent request is never retained or replayed by this module.
 */

import type { WebhookFormValues } from "./notification-presentation";

const DRAFT_PREFIX = "mediaflow.notification.form-draft:v1:";

export type NotificationFormDraftKind = "create" | "edit" | "copy";

export interface NotificationFormDraft {
  readonly kind: NotificationFormDraftKind;
  /** The edited definition, the copy source, or empty for create. */
  readonly subject: string;
  readonly revisionId: string;
  readonly version: number;
  readonly form: WebhookFormValues;
  readonly checkAfterSignIn?: boolean;
  /** The "超时与重试" block this input was reviewed with, still open or closed. */
  readonly advancedOpen?: boolean;
  /** The copy identity the operator chose; only a copy draft carries one. */
  readonly copyId?: string;
  /**
   * The definition values this input was reviewed on top of. An editor or copy
   * draft is only restored while the definition it belonged to is still the
   * one the card read: input for a definition that has since changed is not
   * silently re-bound to the new values, and reopening starts from the current
   * definition instead of a check that can never pass.
   */
  readonly sourceValues?: WebhookFormValues;
}

export function notificationFormDraftScope(
  kind: NotificationFormDraftKind,
  subject: string,
): string {
  return kind === "create" ? "create" : `${kind}:${subject}`;
}

function draftKey(principalId: string, scope: string): string {
  return `${DRAFT_PREFIX}${encodeURIComponent(principalId).slice(0, 160)}:${encodeURIComponent(scope).slice(0, 160)}`;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function formValues(value: unknown): WebhookFormValues | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const url = text(record["url"]);
  const secretEnv = text(record["secretEnv"]);
  const events = record["events"];
  const enabled = record["enabled"];
  const timeoutSeconds = text(record["timeoutSeconds"]);
  const maxAttempts = text(record["maxAttempts"]);
  const baseRetrySeconds = text(record["baseRetrySeconds"]);
  const maxRetrySeconds = text(record["maxRetrySeconds"]);
  if (
    url === null ||
    secretEnv === null ||
    !Array.isArray(events) ||
    !events.every((event) => typeof event === "string") ||
    typeof enabled !== "boolean" ||
    timeoutSeconds === null ||
    maxAttempts === null ||
    baseRetrySeconds === null ||
    maxRetrySeconds === null
  ) {
    return null;
  }
  return {
    url,
    secretEnv,
    events: [...(events as string[])],
    enabled,
    timeoutSeconds,
    maxAttempts,
    baseRetrySeconds,
    maxRetrySeconds,
  };
}

export function readNotificationFormDraft(
  principalId: string | null,
  scope: string,
): NotificationFormDraft | null {
  if (principalId === null || typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(draftKey(principalId, scope));
    if (raw === null) return null;
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }
    const record = value as Record<string, unknown>;
    const kind = record["kind"];
    const subject = record["subject"];
    const revisionId = record["revisionId"];
    const version = record["version"];
    const form = formValues(record["form"]);
    const copyId = record["copyId"];
    const sourceValues =
      record["sourceValues"] === undefined
        ? undefined
        : formValues(record["sourceValues"]);
    if (record["sourceValues"] !== undefined && sourceValues === null) {
      return null;
    }
    if (
      (kind !== "create" && kind !== "edit" && kind !== "copy") ||
      typeof subject !== "string" ||
      typeof revisionId !== "string" ||
      revisionId === "" ||
      typeof version !== "number" ||
      !Number.isSafeInteger(version) ||
      version < 0 ||
      form === null ||
      (copyId !== undefined && typeof copyId !== "string")
    ) {
      return null;
    }
    return {
      kind,
      subject,
      revisionId,
      version,
      form,
      ...(record["checkAfterSignIn"] === true
        ? { checkAfterSignIn: true }
        : {}),
      ...(typeof record["advancedOpen"] === "boolean"
        ? { advancedOpen: record["advancedOpen"] }
        : {}),
      ...(typeof copyId === "string" ? { copyId } : {}),
      ...(sourceValues === null || sourceValues === undefined
        ? {}
        : { sourceValues }),
    };
  } catch {
    return null;
  }
}

/**
 * Retain this exact draft. A browser that cannot keep it reports `false`; the
 * card then says the input could not be retained instead of pretending it is
 * safe across a re-entry.
 */
export function writeNotificationFormDraft(
  principalId: string | null,
  scope: string,
  draft: NotificationFormDraft,
): boolean {
  if (principalId === null || typeof window === "undefined") return false;
  try {
    const key = draftKey(principalId, scope);
    window.sessionStorage.setItem(key, JSON.stringify(draft));
    return window.sessionStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

export function clearNotificationFormDraft(
  principalId: string | null,
  scope: string,
): void {
  if (principalId === null || typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(draftKey(principalId, scope));
  } catch {
    // The durable Active remains authoritative; an unavailable browser store
    // cannot change what was published.
  }
}

/**
 * Whether a retained draft is still against the Active the card just read.
 *
 * A moved revision, a moved version or a missing Active means the reviewed
 * baseline is gone: the input stays but the card requires one explicit current
 * configuration check before it can be saved.
 */
export function draftBaselineMatches(
  draft: NotificationFormDraft,
  active: { readonly revisionId: string; readonly version: number } | null,
): boolean {
  return (
    active !== null &&
    active.revisionId === draft.revisionId &&
    active.version === draft.version
  );
}
