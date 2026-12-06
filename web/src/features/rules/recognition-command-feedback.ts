import type {
  RecognitionEntry,
  RecognitionReceipt,
} from "../../entities/rules/recognition-editor";
import { isRecognitionAction } from "../../entities/rules/recognition-editor";
import {
  reconcileRecognitionCommand,
  submitRecognitionCommand,
} from "../../shared/api/api-client";
import { isRequestId } from "../../shared/api/request-id";
import { startRecognitionOpening } from "./recognition-view-opening";

type ResolvedReceipt = Exclude<RecognitionReceipt, { state: "UNRESOLVED" }>;
export const RECOGNITION_RETURN_TIMEOUT = "返回超时，请刷新页面核对。";

export interface PendingRecognition {
  submissionId: string;
  action: RecognitionEntry["action"];
  id?: string;
  checked: boolean;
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
        isRequestId(entry?.submissionId) && isRecognitionAction(entry?.action),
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
) {
  return readPendingRecognition(principal).some(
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
  submissionId: string,
): void {
  writePending(principal, [
    ...readPendingRecognition(principal),
    { ...entry, submissionId, checked: false },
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
  const toCheck = entries.filter(
    (entry) => !entry.checked && !issuedHere.has(entry.submissionId),
  );
  if (toCheck.length > 0) {
    writePending(
      principal,
      entries.map((entry) =>
        toCheck.includes(entry) ? { ...entry, checked: true } : entry,
      ),
    );
  }
  return toCheck;
}

/** Send once; only the read of that same submission may race the response. */
export function waitForRecognitionCommand({
  token,
  submissionId,
  command,
  onSlow,
  onOutcome,
}: {
  token: string | null;
  submissionId: string;
  command: Readonly<Record<string, unknown>>;
  onSlow: () => void;
  onOutcome: (result: ResolvedReceipt | "timeout") => void;
}) {
  const controller = new AbortController();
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
        nextRead = setTimeout(() => void read(), 850);
        void submitRecognitionCommand(token, submissionId, command).then(
          accept,
        );
      }),
    onSlow,
    (outcome) => {
      stopReads();
      onOutcome(outcome.kind === "ready" ? outcome.value : "timeout");
    },
  );
  return () => {
    waiting.cancel();
    stopReads();
  };
}
