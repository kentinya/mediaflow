import type { RuleFormFamily } from "../../entities/rules/rules-form";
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

interface PolicyLoginRecovery {
  principal: string;
  entry: RulesCardSession;
  draft: FormValues;
  subjectDigest: string | null;
}

let recovery: PolicyLoginRecovery | null = null;
registerPrincipalSessionDataCleaner(() => {
  recovery = null;
});

export function retainPolicyForLogin(next: PolicyLoginRecovery) {
  recovery = next;
}

export function policyLoginRecovery(principal: string | null) {
  return recovery?.principal === principal ? recovery : null;
}

export function clearPolicyLoginRecovery(principal: string | null) {
  if (recovery?.principal === principal) recovery = null;
}

export function discardPolicyLoginRecoveryForOtherPrincipal(
  principal: string | null,
) {
  if (principal !== null && recovery?.principal !== principal) recovery = null;
}
