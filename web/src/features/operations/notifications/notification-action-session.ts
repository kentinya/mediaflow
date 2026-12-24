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

import { registerPrincipalSessionDataCleaner } from "../../../shared/auth/principal-session-data";

const retainedIntents = new Map<string, NotificationActionIntent>();

export type NotificationListAction = "enable" | "disable" | "delete";

export interface NotificationActionIntent {
  readonly submissionId: string;
  readonly webhookId: string;
  readonly action: NotificationListAction;
  /** The exact Active revision and version the card was read from. */
  readonly baselineRevisionId: string;
  readonly baselineVersion: number;
}

/**
 * Retain this command's request identity, and report whether the browser
 * really kept it.
 */
export function retainNotificationAction(
  principalId: string | null,
  intent: NotificationActionIntent,
): boolean {
  if (principalId === null) return false;
  retainedIntents.set(`${principalId}:${intent.webhookId}`, intent);
  return retainedIntents.get(`${principalId}:${intent.webhookId}`) === intent;
}

export function clearNotificationAction(
  principalId: string | null,
  webhookId: string,
): void {
  if (principalId === null) return;
  retainedIntents.delete(`${principalId}:${webhookId}`);
}

registerPrincipalSessionDataCleaner(() => {
  retainedIntents.clear();
});
