/**
 * Retained Webhook form drafts for the three Notification form cards.
 *
 * A form card keeps its unsaved input in this page session for an explicit
 * re-entry and the formal sign-in continuation. A page reload discards it. The
 * draft is bound to one principal, one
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

import { registerPrincipalSessionDataCleaner } from "../../../shared/auth/principal-session-data";

const drafts = new Map<string, NotificationFormDraft>();

registerPrincipalSessionDataCleaner(() => drafts.clear());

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
  return `${encodeURIComponent(principalId).slice(0, 160)}:${encodeURIComponent(scope).slice(0, 160)}`;
}

export function readNotificationFormDraft(
  principalId: string | null,
  scope: string,
): NotificationFormDraft | null {
  if (principalId === null) return null;
  const draft = drafts.get(draftKey(principalId, scope));
  if (draft === undefined) return null;
  return {
    ...draft,
    form: { ...draft.form, events: [...draft.form.events] },
    ...(draft.sourceValues === undefined
      ? {}
      : {
          sourceValues: {
            ...draft.sourceValues,
            events: [...draft.sourceValues.events],
          },
        }),
  };
}

/**
 * Retain this exact draft in this page session only. A reload discards it;
 * the same authenticated principal may still recover it through formal login.
 */
export function writeNotificationFormDraft(
  principalId: string | null,
  scope: string,
  draft: NotificationFormDraft,
): boolean {
  if (principalId === null) return false;
  drafts.set(draftKey(principalId, scope), draft);
  return true;
}

export function clearNotificationFormDraft(
  principalId: string | null,
  scope: string,
): void {
  if (principalId === null) return;
  drafts.delete(draftKey(principalId, scope));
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
