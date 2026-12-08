/**
 * One retained request identity for a Notification list command.
 *
 * Enabling, disabling and deleting a definition from the inventory publishes a
 * managed configuration revision. The browser keeps the exact request identity
 * before it sends the command, so a lost reply is verified read-only by that
 * request instead of being inferred from "the enabled flag already matches",
 * "the row is gone" or "no record was found".
 *
 * The identity is scoped to the authenticated principal and the definition it
 * belongs to, and it lives only inside the card's own eight second window: a
 * reload, a later visit or a different account reads the current inventory and
 * never resumes an old receipt. A command whose identity cannot be retained is
 * never sent.
 */

import { principalIdStorageSegment } from "../../shared/auth/principal-identity";
import { registerPrincipalSessionDataCleaner } from "../../shared/auth/principal-session-data";

const INTENT_PREFIX = "mediaflow.notification.action-intent:v1:";

export type NotificationListAction = "enable" | "disable" | "delete";

export interface NotificationActionIntent {
  readonly submissionId: string;
  readonly webhookId: string;
  readonly action: NotificationListAction;
  /** The exact Active revision and version the card was read from. */
  readonly baselineRevisionId: string;
  readonly baselineVersion: number;
}

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function intentKey(principalSegment: string, webhookId: string): string {
  return `${INTENT_PREFIX}${principalSegment}:${encodeURIComponent(webhookId)}`;
}

/**
 * Retain this command's request identity, and report whether the browser
 * really kept it.
 */
export function retainNotificationAction(
  principalId: string | null,
  intent: NotificationActionIntent,
): boolean {
  const session = storage();
  if (session === null || principalId === null) return false;
  let segment: string;
  try {
    segment = principalIdStorageSegment(principalId);
  } catch {
    return false;
  }
  try {
    session.setItem(
      intentKey(segment, intent.webhookId),
      JSON.stringify(intent),
    );
    return session.getItem(intentKey(segment, intent.webhookId)) !== null;
  } catch {
    return false;
  }
}

export function clearNotificationAction(
  principalId: string | null,
  webhookId: string,
): void {
  const session = storage();
  if (session === null || principalId === null) return;
  try {
    session.removeItem(
      intentKey(principalIdStorageSegment(principalId), webhookId),
    );
  } catch {
    // A confirmed command stays true even if this cleanup is blocked.
  }
}

registerPrincipalSessionDataCleaner(() => {
  if (typeof window === "undefined") return;
  const session = storage();
  if (session === null) return;
  const keys: string[] = [];
  for (let index = 0; index < session.length; index += 1) {
    const key = session.key(index);
    if (key?.startsWith(INTENT_PREFIX)) keys.push(key);
  }
  for (const key of keys) {
    try {
      session.removeItem(key);
    } catch {
      // Continue clearing the remaining principal-scoped entries.
    }
  }
});
