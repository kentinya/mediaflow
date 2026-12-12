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
import type { AutomationCreateForm } from "./automation-create-form";

const DRAFT_PREFIX = "mediaflow.operations.automation-form-draft:";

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

/** Read the retained unsaved input of this principal and form, if any. */
export function readAutomationFormDraft(
  principalId: string | null,
  scope: AutomationFormDraftScope,
  subject: string,
): AutomationCreateForm | null {
  if (principalId === null || typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(
      draftKey(principalId, scope, subject),
    );
    if (raw === null || raw.length > 16384) return null;
    const value = JSON.parse(raw) as unknown;
    return isForm(value) ? value : null;
  } catch {
    return null;
  }
}

/** Retain or clear one exact unsaved form for this principal. */
export function writeAutomationFormDraft(
  principalId: string | null,
  scope: AutomationFormDraftScope,
  subject: string,
  form: AutomationCreateForm | null,
): void {
  if (principalId === null || typeof window === "undefined") return;
  try {
    const key = draftKey(principalId, scope, subject);
    if (form === null) {
      window.sessionStorage.removeItem(key);
      return;
    }
    window.sessionStorage.setItem(key, JSON.stringify(form));
  } catch {
    // Draft retention is best effort; the sign-in path still returns to the
    // route, and the operator sees an empty form instead of a wrong one.
  }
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
