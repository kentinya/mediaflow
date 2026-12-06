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
import { startRecognitionOpening } from "./recognition-view-opening";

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
  reconcile,
  ...callbacks
}: {
  token: string | null;
  submissionId: string;
  command: Readonly<Record<string, unknown>>;
  reconcile: boolean;
} & Pick<RulesCommandFeedback, "preflight" | "onSlow" | "onOutcome">) {
  return waitForRulesCommand({
    ...callbacks,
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
  onOutcome: (result: ResolvedReceipt | "timeout", dispatched: boolean) => void;
};

/** Send once; only the read of that same submission may race the response. */
export function waitForRulesCommand({
  send,
  read,
  preflight,
  onSlow,
  onOutcome,
}: RulesCommandFeedback) {
  const controller = new AbortController();
  let dispatched = false;
  let nextRead: ReturnType<typeof setTimeout> | undefined;
  const stopReads = () => {
    clearTimeout(nextRead);
    controller.abort();
  };
  const waiting = startRecognitionOpening(
    () =>
      new Promise<ResolvedReceipt>((resolve) => {
        const accept = (result: RecognitionReceipt) => {
          if (controller.signal.aborted || result.state === "UNRESOLVED")
            return;
          stopReads();
          resolve(result);
        };
        const poll = async () => {
          if (controller.signal.aborted || !read) return;
          accept(await read(controller.signal));
          if (!controller.signal.aborted)
            nextRead = setTimeout(() => void poll(), 1000);
        };
        const dispatch = async () => {
          const code = await preflight?.();
          if (controller.signal.aborted) return;
          if (code) {
            accept({ state: "NOT_COMMITTED", code });
            return;
          }
          dispatched = true;
          if (read) nextRead = setTimeout(() => void poll(), 850);
          accept(await send());
        };
        void dispatch();
      }),
    onSlow,
    (outcome) => {
      stopReads();
      onOutcome(
        outcome.kind === "ready" ? outcome.value : "timeout",
        dispatched,
      );
    },
  );
  return () => {
    waiting.cancel();
    stopReads();
  };
}
