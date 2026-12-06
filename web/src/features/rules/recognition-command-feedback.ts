import type {
  RecognitionCandidate,
  RecognitionEditorModel,
  RecognitionEntry,
  RecognitionReceipt,
} from "../../entities/rules/recognition-editor";
import { isRecognitionAction } from "../../entities/rules/recognition-editor";
import {
  reconcileRecognitionCommand,
  submitRecognitionCommand,
} from "../../shared/api/api-client";
import { isRequestId } from "../../shared/api/request-id";
import { registerPrincipalSessionDataCleaner } from "../../shared/auth/principal-session-data";
import { startRecognitionOpening } from "./recognition-view-opening";

type ResolvedReceipt = Exclude<RecognitionReceipt, { state: "UNRESOLVED" }>;
export const RECOGNITION_RETURN_TIMEOUT = "返回超时，请刷新页面核对。";

export interface PendingRecognition {
  submissionId: string;
  action: RecognitionEntry["action"];
  id?: string;
  targetId?: string;
  checked: boolean;
  successMessage: string;
}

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

const issuedHere = new Set<string>();
const key = (principal: string) => `mediaflow.rules.recognition.${principal}`;

export function readPendingRecognition(
  principal: string,
): PendingRecognition[] {
  try {
    const entries: unknown = JSON.parse(
      sessionStorage.getItem(key(principal)) ?? "[]",
    );
    if (!Array.isArray(entries)) return [];
    return entries.filter(
      (entry) =>
        isRequestId(entry?.submissionId) &&
        isRecognitionAction(entry?.action) &&
        typeof entry.successMessage === "string",
    );
  } catch {
    return [];
  }
}

function writePending(principal: string, entries: PendingRecognition[]): void {
  if (entries.length === 0) sessionStorage.removeItem(key(principal));
  else sessionStorage.setItem(key(principal), JSON.stringify(entries));
}

export function isRecognitionPending(
  principal: string,
  entry: RecognitionEntry,
  targetId?: string,
) {
  const entries = readPendingRecognition(principal).filter((entry) =>
    issuedHere.has(entry.submissionId),
  );
  if (entry.action === "create" || entry.action === "copy") {
    return (
      targetId !== undefined &&
      entries.some(
        (pending) =>
          (pending.action === "create" || pending.action === "copy") &&
          pending.targetId === targetId,
      )
    );
  }
  return entries.some(
    (pending) => pending.action === entry.action && pending.id === entry.id,
  );
}

export function isRecognitionPendingFromPreviousPage(
  principal: string,
  entry: RecognitionEntry,
) {
  return readPendingRecognition(principal).some(
    (pending) =>
      pending.action === entry.action &&
      pending.id === entry.id &&
      !issuedHere.has(pending.submissionId),
  );
}

export function rememberRecognition(
  principal: string,
  entry: RecognitionEntry,
  targetId: string,
  submissionId: string,
  successMessage: string,
): void {
  const { action, id } = entry;
  writePending(principal, [
    ...readPendingRecognition(principal),
    {
      action,
      ...(action === "create" || action === "copy" ? { targetId } : { id }),
      submissionId,
      checked: false,
      successMessage,
    },
  ]);
  issuedHere.add(submissionId);
}

export function forgetRecognition(
  principal: string,
  submissionId: string,
): void {
  writePending(
    principal,
    readPendingRecognition(principal).filter(
      (entry) => entry.submissionId !== submissionId,
    ),
  );
}

export function claimRefreshReads(principal: string): PendingRecognition[] {
  const entries = readPendingRecognition(principal);
  const current = entries.filter((entry) => issuedHere.has(entry.submissionId));
  if (current.length === entries.length) return [];
  writePending(principal, current);
  return entries.filter(
    (entry) => !entry.checked && !issuedHere.has(entry.submissionId),
  );
}

/** Send once; only the read of that same submission may race the response. */
export function waitForRecognitionCommand({
  token,
  submissionId,
  command,
  preflight,
  onDispatch,
  onSlow,
  onOutcome,
}: {
  token: string | null;
  submissionId: string;
  command: Readonly<Record<string, unknown>>;
  preflight?: () => Promise<
    "unauthorized" | "forbidden" | "preflight_unavailable" | null
  >;
  onDispatch: () => void;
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
          try {
            onDispatch();
          } catch {
            accept({
              state: "NOT_COMMITTED",
              code: "session_storage_unavailable",
            });
            return;
          }
          dispatched = true;
          nextRead = setTimeout(() => void read(), 850);
          accept(await submitRecognitionCommand(token, submissionId, command));
        };
        void send();
      }),
    onSlow,
    (outcome) => {
      stopReads();
      onOutcome(
        outcome.kind === "ready"
          ? outcome.value
          : dispatched
            ? "timeout"
            : { state: "NOT_COMMITTED", code: "preflight_unavailable" },
        dispatched,
      );
    },
  );
  return () => {
    waiting.cancel();
    stopReads();
  };
}
