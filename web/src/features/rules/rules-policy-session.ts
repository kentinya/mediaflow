import type {
  ActiveAuthorityIdentity,
  RuleFormFamily,
} from "../../entities/rules/rules-form";
import { registerPrincipalSessionDataCleaner } from "../../shared/auth/principal-session-data";
import type { FormValues } from "./RulesObjectForm";
import { rulesCardSubject, type RulesCardSession } from "./rules-card-session";

export type RulePolicyAction =
  | RulesCardSession
  | {
      mode: "enable" | "disable" | "remove";
      family: RuleFormFamily;
      objectId: string;
      rowName: string;
    };

export function isPolicyForm(
  entry: RulePolicyAction,
): entry is RulesCardSession {
  return (
    entry.mode === "create" || entry.mode === "edit" || entry.mode === "copy"
  );
}

export function policySubject(entry: RulePolicyAction) {
  return isPolicyForm(entry)
    ? rulesCardSubject(entry)
    : `${entry.mode}|${entry.family}|${entry.objectId}`;
}

export interface PolicyDraftRead {
  baseline: ActiveAuthorityIdentity;
  subjectDigest: string | null;
}

interface PolicyDraft {
  principal: string;
  subject: string;
  values: FormValues;
  read: PolicyDraftRead;
  refusal?: string;
}

const DRAFT_KEY = "mediaflow.rules.policy-draft";

function readDraft(): PolicyDraft | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    return raw === null ? null : (JSON.parse(raw) as PolicyDraft);
  } catch {
    return null;
  }
}

function removeDraft() {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // The form remains editable when browser storage is unavailable.
  }
}

registerPrincipalSessionDataCleaner(removeDraft);

export function readPolicyDraft(principal: string, entry: RulesCardSession) {
  const draft = readDraft();
  return draft?.principal === principal &&
    draft.subject === rulesCardSubject(entry)
    ? draft
    : null;
}

export function storePolicyDraft(
  principal: string,
  entry: RulesCardSession,
  values: FormValues,
  { baseline, subjectDigest }: PolicyDraftRead,
  refusal?: string,
) {
  const draft: PolicyDraft = {
    principal,
    subject: rulesCardSubject(entry),
    values,
    read: { baseline, subjectDigest },
    refusal,
  };
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // The form keeps its current input in memory.
  }
}

export function clearPolicyDraft(principal: string, entry: RulesCardSession) {
  if (readPolicyDraft(principal, entry)) removeDraft();
}

export function otherPrincipalPolicySubject(principal: string) {
  const draft = readDraft();
  return draft && draft.principal !== principal ? draft.subject : null;
}

export function discardOtherPrincipalPolicyDraft(principal: string) {
  if (otherPrincipalPolicySubject(principal) !== null) removeDraft();
}
