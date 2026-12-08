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

export type NotificationPublicationAction = "create" | "edit" | "copy";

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
  kind: "editor" | "create" | "copy",
  webhookId: string,
): string {
  if (kind === "create") return "create";
  return kind === "copy" ? `copy:${webhookId}` : `editor:${webhookId}`;
}
