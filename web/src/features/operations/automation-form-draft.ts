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

import { principalIdStorageSegment } from "../../shared/auth/principal-identity";
import { registerPrincipalSessionDataCleaner } from "../../shared/auth/principal-session-data";
import {
  sameAutomationDraft,
  type AutomationCreateForm,
} from "./automation-create-form";
import { sameFormValue } from "../../shared/ui/form-values";

const DRAFT_PREFIX = "mediaflow.operations.automation-form-draft:";

export interface AutomationFormDraft {
  /** The operator's exact typed input at the refusal. */
  readonly form: AutomationCreateForm;
  /** The saved values the refused card was opened with. */
  readonly baseline: AutomationCreateForm;
}

export type AutomationFormDraftScope = "create" | "edit" | "copy";

const STRING_FIELDS = [
  "id",
  "name",
  "resourceLibraryId",
  "sourceScope",
  "itemLimit",
  "intervalValue",
  "dailyTime",
  "weeklyDay",
  "weeklyTime",
  "cron",
  "timezone",
] as const;

const SCHEDULES = ["interval", "daily", "weekly", "cron"] as const;
const UNITS = ["seconds", "minutes", "hours"] as const;
const SCOPE_MODES = ["root", "subdirectory"] as const;

function draftKey(
  principalId: string,
  scope: AutomationFormDraftScope,
  subject: string,
): string {
  return `${DRAFT_PREFIX}${principalIdStorageSegment(principalId)}:${scope}:${encodeURIComponent(subject)}`;
}

function isForm(value: unknown): value is AutomationCreateForm {
  if (value === null || typeof value !== "object") return false;
  const form = value as Record<string, unknown>;
  return (
    typeof form.name === "string" &&
    typeof form.enabled === "boolean" &&
    (form.scopeMode === "root" || form.scopeMode === "subdirectory") &&
    SCHEDULES.includes(form.schedule as (typeof SCHEDULES)[number]) &&
    UNITS.includes(form.intervalUnit as (typeof UNITS)[number]) &&
    SCOPE_MODES.includes(form.scopeMode as (typeof SCOPE_MODES)[number]) &&
    STRING_FIELDS.every((key) => typeof form[key] === "string")
  );
}

/** Read the retained unsaved input and the values it was measured against. */
export function readAutomationFormDraft(
  principalId: string | null,
  scope: AutomationFormDraftScope,
  subject: string,
): AutomationFormDraft | null {
  if (principalId === null || typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(
      draftKey(principalId, scope, subject),
    );
    if (raw === null || raw.length > 16384) return null;
    const value = JSON.parse(raw) as unknown;
    if (value === null || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    if (isForm(record.form) && isForm(record.baseline)) {
      return { form: record.form, baseline: record.baseline };
    }
    // A draft written before the baseline existed remains readable input.
    return isForm(value) ? { form: value, baseline: value } : null;
  } catch {
    return null;
  }
}

/** Retain or clear one exact unsaved form for this principal. */
export function writeAutomationFormDraft(
  principalId: string | null,
  scope: AutomationFormDraftScope,
  subject: string,
  draft: AutomationFormDraft | null,
): boolean {
  if (principalId === null || typeof window === "undefined") return false;
  try {
    const key = draftKey(principalId, scope, subject);
    if (draft === null) {
      window.sessionStorage.removeItem(key);
      return true;
    }
    window.sessionStorage.setItem(key, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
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

const CLEARED_PREFIXES = [DRAFT_PREFIX];

registerPrincipalSessionDataCleaner(() => {
  if (typeof window === "undefined") return;
  const storage = window.sessionStorage;
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(CLEARED_PREFIXES[0])) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
});
