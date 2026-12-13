import {
  readStorageFormSubmission,
  submitStorageForm,
  type StorageFormSubmission,
  type StorageSubmissionReceipt,
} from "../../shared/api/api-client";
import { startCardOpening } from "../../shared/ui/card-opening";

export const STORAGE_FORM_TIMEOUT = "操作超时，请以实际页面为准";
export const STORAGE_INVENTORY_FAILED = "读取清单失败";
export const STORAGE_INVENTORY_TIMEOUT = "读取清单超时";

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
  const reconciliation = new AbortController();
  let pollTimer: ReturnType<typeof setTimeout>;
  const stopPoll = () => {
    clearTimeout(pollTimer);
    reconciliation.abort();
  };
  let reconciled = false;
  const wait = startCardOpening(
    (signal) =>
      attempt(
        signal,
        (send) =>
          new Promise<TerminalReceipt>((resolve) => {
            if (signal.aborted) return;
            const accept = (
              receipt: StorageSubmissionReceipt,
              fromRead = false,
            ) => {
              if (
                reconciliation.signal.aborted ||
                receipt.state === "UNRESOLVED"
              )
                return;
              reconciled = fromRead;
              stopPoll();
              resolve(receipt);
            };
            const poll = async () => {
              accept(
                await readStorageFormSubmission(
                  principal,
                  submissionId,
                  reconciliation.signal,
                ),
                true,
              );
              if (!reconciliation.signal.aborted)
                pollTimer = setTimeout(() => void poll(), 1000);
            };
            pollTimer = setTimeout(() => void poll(), 850);
            // Once sent, the write can finish independently of the browser window.
            void send().then(accept);
          }),
      ),
    onSlow,
    (result) => {
      stopPoll();
      onResult(result.kind === "ready" ? result.value : "timeout", reconciled);
    },
    // A confirmed receipt starts the real readback at once; the progress
    // minimum only controls what the button shows before the exit.
    {
      deliverImmediately: true,
      onSettled: (outcome) =>
        onSettled?.(
          outcome.kind === "ready" ? outcome.value : "timeout",
          reconciled,
        ),
    },
  );
  return () => {
    stopPoll();
    wait.cancel();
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
