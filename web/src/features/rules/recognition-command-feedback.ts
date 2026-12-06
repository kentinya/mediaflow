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

/** Send once; only the read of that same submission may race the response. */
export function waitForRecognitionCommand({
  token,
  submissionId,
  command,
  preflight,
  reconcile,
  onSlow,
  onOutcome,
}: {
  token: string | null;
  submissionId: string;
  command: Readonly<Record<string, unknown>>;
  preflight?: () => Promise<
    "unauthorized" | "forbidden" | "preflight_unavailable" | null
  >;
  reconcile: boolean;
  onSlow: () => void;
  onOutcome: (result: ResolvedReceipt | "timeout", dispatched: boolean) => void;
}) {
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
        const read = async () => {
          if (controller.signal.aborted) return;
          accept(
            await reconcileRecognitionCommand(
              token,
              submissionId,
              controller.signal,
            ),
          );
          if (!controller.signal.aborted)
            nextRead = setTimeout(() => void read(), 1000);
        };
        const send = async () => {
          const code = await preflight?.();
          if (controller.signal.aborted) return;
          if (code) {
            accept({ state: "NOT_COMMITTED", code });
            return;
          }
          dispatched = true;
          if (reconcile) nextRead = setTimeout(() => void read(), 850);
          accept(await submitRecognitionCommand(token, submissionId, command));
        };
        void send();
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
