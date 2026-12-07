import {
  readStorageFormSubmission,
  submitStorageForm,
  type StorageFormSubmission,
  type StorageSubmissionReceipt,
} from "../../shared/api/api-client";
import { startCardOpening } from "../../shared/ui/card-opening";

export const STORAGE_FORM_TIMEOUT = "操作超时，请以实际页面为准";

type StorageFormResult = Exclude<
  StorageSubmissionReceipt,
  { state: "UNRESOLVED" }
>;

export function waitForStorageForm(
  principal: string,
  command: StorageFormSubmission,
  onSlow: () => void,
  onResult: (
    result: StorageFormResult | "timeout",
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
    () =>
      new Promise<StorageFormResult>((resolve) => {
        if (reconciliation.signal.aborted) return;
        const accept = (
          receipt: StorageSubmissionReceipt,
          fromRead = false,
        ) => {
          if (reconciliation.signal.aborted || receipt.state === "UNRESOLVED")
            return;
          reconciled = fromRead;
          stopPoll();
          resolve(receipt);
        };
        const poll = async () => {
          accept(
            await readStorageFormSubmission(
              principal,
              command.submissionId,
              reconciliation.signal,
            ),
            true,
          );
          if (!reconciliation.signal.aborted)
            pollTimer = setTimeout(() => void poll(), 1000);
        };
        pollTimer = setTimeout(() => void poll(), 850);
        // The read may be cancelled; the final click already authorized the write.
        void submitStorageForm(principal, command).then(accept);
      }),
    onSlow,
    (result) => {
      stopPoll();
      onResult(result.kind === "ready" ? result.value : "timeout", reconciled);
    },
  );
  return () => {
    stopPoll();
    wait.cancel();
  };
}
