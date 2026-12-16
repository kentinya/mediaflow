import type {
  RecognitionCandidate,
  RecognitionEditorModel,
  RecognitionEntry,
  RecognitionReceipt,
} from "../../entities/rules/recognition-editor";
import {
  reconcileRecognitionCommand,
  submitRecognitionCommand,
} from "../../shared/api/api-client";
import { registerPrincipalSessionDataCleaner } from "../../shared/auth/principal-session-data";
import { authStore } from "../../shared/api/auth-store";
import { startCommandSubmission } from "../../shared/ui/command-submission";

type ResolvedReceipt = Exclude<RecognitionReceipt, { state: "UNRESOLVED" }>;
export const RECOGNITION_RETURN_TIMEOUT = "操作超时，请以实际页面为准";

export interface RecognitionLoginRecovery {
  principal: string;
  entry: RecognitionEntry;
  draft: RecognitionCandidate;
  subjectDigest: RecognitionEditorModel["subjectDigest"];
}

let loginRecovery: RecognitionLoginRecovery | null = null;
registerPrincipalSessionDataCleaner(() => {
  loginRecovery = null;
});

export function retainRecognitionForLogin(recovery: RecognitionLoginRecovery) {
  loginRecovery = recovery;
}

export function recognitionLoginRecovery(principal: string | null) {
  return loginRecovery?.principal === principal ? loginRecovery : null;
}

export function clearRecognitionLoginRecovery(principal: string | null) {
  if (loginRecovery?.principal === principal) loginRecovery = null;
}

export function waitForRecognitionCommand({
  token,
  submissionId,
  command,
  reconcile = true,
  preflight,
  onSlow,
  onConfirmed,
  onOutcome,
}: {
  token: string | null;
  submissionId: string;
  command: Readonly<Record<string, unknown>>;
  reconcile?: boolean;
  preflight?: () => Promise<
    "unauthorized" | "forbidden" | "preflight_unavailable" | null
  >;
} & Pick<RulesCommandFeedback, "onSlow" | "onConfirmed" | "onOutcome">) {
  return waitForRulesCommand({
    preflight,
    onSlow,
    onConfirmed,
    onOutcome,
    send: () => submitRecognitionCommand(token, submissionId, command),
    read: reconcile
      ? (signal) => reconcileRecognitionCommand(token, submissionId, signal)
      : undefined,
  });
}

type RulesCommandFeedback = {
  send: () => Promise<RecognitionReceipt>;
  read?: (signal: AbortSignal) => Promise<RecognitionReceipt>;
  preflight?: () => Promise<
    "unauthorized" | "forbidden" | "preflight_unavailable" | null
  >;
  onSlow: () => void;
  onConfirmed?: (result: ResolvedReceipt, dispatched: boolean) => void;
  onOutcome: (result: ResolvedReceipt | "timeout", dispatched: boolean) => void;
};

/** Send once; only the read of that same submission may race the response. */
export function waitForRulesCommand({
  send,
  read,
  preflight,
  onSlow,
  onConfirmed,
  onOutcome,
}: RulesCommandFeedback) {
  const generation = authStore.getGeneration();
  const ownerToken = authStore.getToken();
  let dispatched = false;
  const waiting = startCommandSubmission<
    RecognitionReceipt,
    RecognitionReceipt
  >({
    send: async () => {
      if (preflight !== undefined) {
        let code: "unauthorized" | "forbidden" | "preflight_unavailable" | null;
        try {
          code = await preflight();
        } catch {
          code = "preflight_unavailable";
        }
        if (code !== null) {
          return {
            state: "NOT_COMMITTED",
            code,
          } as RecognitionReceipt;
        }
      }
      dispatched = true;
      return send();
    },
    reconcile:
      read === undefined
        ? undefined
        : async (signal) => {
            const result = await read(signal);
            return result.state === "UNRESOLVED" ? null : result;
          },
    answered: (result) => result.state !== "UNRESOLVED",
    isCurrent: () =>
      authStore.getGeneration() === generation &&
      authStore.getToken() === ownerToken,
    onConfirmed: (outcome) => {
      const result = outcome.kind === "reply" ? outcome.value : outcome.value;
      if (result.state === "UNRESOLVED") return;
      onConfirmed?.(result as ResolvedReceipt, dispatched);
    },
    onProgress: onSlow,
    onOutcome: (outcome) => {
      if (outcome.kind === "abandoned") return;
      if (outcome.kind === "timeout") {
        onOutcome("timeout", dispatched);
        return;
      }
      const result = outcome.value;
      if (result.state === "UNRESOLVED") {
        onOutcome("timeout", dispatched);
        return;
      }
      onOutcome(result as ResolvedReceipt, dispatched);
    },
  });
  return () => waiting.stop();
}
