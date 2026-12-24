/**
 * Principal-scoped retention of the operator's unsaved Automation form input.
 *
 * A save that answered 401 keeps the exact submitted form and its internal ID
 * for the same authenticated principal, so the formal re-sign-in can return to
 * the same card and continue deliberately. The draft carries no token, no
 * observed Active fence and no execution authority; it is ordinary input, and
 * the next save still requires an explicit click against freshly read values.
 * Switching accounts never restores another principal's input.
 */

import { registerPrincipalSessionDataCleaner } from "../../../shared/auth/principal-session-data";
import {
  sameAutomationDraft,
  type AutomationCreateForm,
} from "./automation-create-form";
import { sameFormValue } from "../../../shared/ui/form-values";

export interface AutomationFormDraft {
  /** The operator's exact typed input at the refusal. */
  readonly form: AutomationCreateForm;
  /** The saved values the refused card was opened with. */
  readonly baseline: AutomationCreateForm;
}

export type AutomationFormDraftScope = "create" | "edit" | "copy";

const drafts = new Map<string, AutomationFormDraft>();

function draftKey(
  principalId: string,
  scope: AutomationFormDraftScope,
  subject: string,
): string {
  return `${principalId}:${scope}:${subject}`;
}

/** Read the retained unsaved input and the values it was measured against. */
export function readAutomationFormDraft(
  principalId: string | null,
  scope: AutomationFormDraftScope,
  subject: string,
): AutomationFormDraft | null {
  if (principalId === null) return null;
  return drafts.get(draftKey(principalId, scope, subject)) ?? null;
}

/** Retain or clear one exact unsaved form in this page session only. */
export function writeAutomationFormDraft(
  principalId: string | null,
  scope: AutomationFormDraftScope,
  subject: string,
  draft: AutomationFormDraft | null,
): boolean {
  if (principalId === null) return false;
  const key = draftKey(principalId, scope, subject);
  if (draft === null) {
    drafts.delete(key);
  } else {
    drafts.set(key, draft);
  }
  return true;
}

/**
 * Keep the operator's edited fields and take every untouched field from the
 * values read now. A peer's saved change in a field this draft never edited is
 * therefore never written back by a later save.
 */
export function restoreAutomationFormDraft(
  draft: AutomationFormDraft,
  current: AutomationCreateForm,
): {
  readonly form: AutomationCreateForm;
  readonly definitionChanged: boolean;
} {
  const form: Record<string, unknown> = { ...current };
  for (const key of Object.keys(current)) {
    if (key === "id") continue;
    const typed = draft.form[key as keyof AutomationCreateForm];
    const baseline = draft.baseline[key as keyof AutomationCreateForm];
    if (!sameFormValue(typed, baseline)) {
      form[key] = typed;
    }
  }
  return {
    form: form as unknown as AutomationCreateForm,
    definitionChanged: !sameAutomationDraft(draft.baseline, current),
  };
}

registerPrincipalSessionDataCleaner(() => {
  drafts.clear();
});
