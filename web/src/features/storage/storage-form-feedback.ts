import {
  readStorageFormSubmission,
  submitStorageForm,
  type StorageFormSubmission,
  type StorageSubmissionReceipt,
} from "../../shared/api/storage-configuration-api";
import { authStore } from "../../shared/api/auth-store";
import { startCommandSubmission } from "../../shared/ui/command-submission";

export const STORAGE_FORM_TIMEOUT = "操作超时，请以实际页面为准";

type TerminalReceipt = Exclude<
  StorageSubmissionReceipt,
  { state: "UNRESOLVED" }
>;

export function waitForStorageSubmission<T>(
  principal: string,
  submissionId: string,
  attempt: (
    signal: AbortSignal,
    submit: (
      send: () => Promise<StorageSubmissionReceipt>,
    ) => Promise<TerminalReceipt>,
  ) => Promise<TerminalReceipt | T>,
  onSlow: () => void,
  onResult: (
    result: TerminalReceipt | T | "timeout",
    reconciled: boolean,
  ) => void,
  onSettled?: (
    result: TerminalReceipt | T | "timeout",
    reconciled: boolean,
  ) => void,
) {
  const generation = authStore.getGeneration();
  const ownerToken = authStore.getToken();
  const attemptAbort = new AbortController();
  let reconciled = false;
  type Sent = TerminalReceipt | T | StorageSubmissionReceipt;
  const waiting = startCommandSubmission<Sent, TerminalReceipt>({
    send: () =>
      attempt(
        attemptAbort.signal,
        (send) => send() as Promise<TerminalReceipt>,
      ),
    reconcile: async (signal) => {
      const receipt = await readStorageFormSubmission(
        principal,
        submissionId,
        signal,
      );
      if (receipt.state === "UNRESOLVED") return null;
      reconciled = true;
      return receipt;
    },
    answered: (result) => {
      if (
        typeof result === "object" &&
        result !== null &&
        "state" in result &&
        result.state === "UNRESOLVED"
      ) {
        return false;
      }
      return true;
    },
    isCurrent: () =>
      authStore.getGeneration() === generation &&
      authStore.getToken() === ownerToken,
    onConfirmed: (outcome) => {
      const value = outcome.kind === "reply" ? outcome.value : outcome.value;
      if (
        typeof value === "object" &&
        value !== null &&
        "state" in value &&
        value.state === "UNRESOLVED"
      ) {
        return;
      }
      onSettled?.(value as TerminalReceipt | T, reconciled);
    },
    onProgress: onSlow,
    onOutcome: (outcome) => {
      if (outcome.kind === "abandoned") {
        attemptAbort.abort();
        return;
      }
      if (outcome.kind === "timeout") {
        attemptAbort.abort();
        onResult("timeout", reconciled);
        return;
      }
      const value = outcome.value;
      if (
        typeof value === "object" &&
        value !== null &&
        "state" in value &&
        value.state === "UNRESOLVED"
      ) {
        attemptAbort.abort();
        onResult("timeout", reconciled);
        return;
      }
      onResult(value as TerminalReceipt | T, reconciled);
    },
  });
  return () => {
    waiting.stop();
    attemptAbort.abort();
  };
}

export function waitForStorageForm(
  principal: string,
  command: StorageFormSubmission,
  onSlow: () => void,
  onResult: (result: TerminalReceipt | "timeout", reconciled: boolean) => void,
  onSettled?: (
    result: TerminalReceipt | "timeout",
    reconciled: boolean,
  ) => void,
) {
  return waitForStorageSubmission<never>(
    principal,
    command.submissionId,
    (_signal, submit) => submit(() => submitStorageForm(principal, command)),
    onSlow,
    onResult,
    onSettled,
  );
}
