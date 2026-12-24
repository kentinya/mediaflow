import { useQueryClient } from "@tanstack/react-query";
import { useRef, type RefObject } from "react";
import { holdProgressMinimum } from "../../../shared/ui/read-reveal";
import { runItemsQueryOptions } from "../tasks/run-detail-query";
import { runOverviewQueryOptions } from "../tasks/run-query";

const FILES_CONFIRM_PROGRESS_MINIMUM_MS = 500;

export function holdManualOrganizeSubmitFeedback(): Promise<void> {
  return new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => {
      void holdProgressMinimum(
        performance.now(),
        FILES_CONFIRM_PROGRESS_MINIMUM_MS,
      ).then(resolve);
    });
  });
}

interface ManualOrganizeTaskHandoffOptions {
  readonly token: string | null;
  readonly filesHost: boolean;
  readonly layerRef: RefObject<HTMLDivElement | null>;
  readonly onOpening: () => void;
  readonly onHandoff: (taskId: string) => void;
}

export function useManualOrganizeTaskHandoff({
  token,
  filesHost,
  layerRef,
  onOpening,
  onHandoff,
}: ManualOrganizeTaskHandoffOptions) {
  const queryClient = useQueryClient();
  const handoffDoneRef = useRef(false);

  /** One deliberate handoff to the Task named by the admission evidence. */
  return (
    taskId: string,
    clearConfirmation: () => void,
    progressMinimum?: Promise<void>,
  ) => {
    if (handoffDoneRef.current || (filesHost && layerRef.current === null))
      return;
    handoffDoneRef.current = true;
    onOpening();
    if (filesHost) {
      // Discard exact pre-admission reads. The destination can mount while its
      // data is loading, and shares the same in-flight read with this prefetch.
      const overview = runOverviewQueryOptions(token, taskId);
      const firstItems = runItemsQueryOptions(token, {
        runId: taskId,
        status: null,
        cursor: null,
        active: false,
      });
      void queryClient.resetQueries({
        queryKey: overview.queryKey,
        exact: true,
      });
      void queryClient.resetQueries({
        queryKey: firstItems.queryKey,
        exact: true,
      });
      void queryClient
        .fetchQuery(overview)
        .then((read) => {
          if (read.ok) return queryClient.prefetchQuery(firstItems);
        })
        .catch(() => {
          // The detail owns read errors and retry.
        });
    }
    const openDetail = () => {
      if (filesHost && !layerRef.current?.isConnected) return;
      clearConfirmation();
      onHandoff(taskId);
    };
    if (progressMinimum === undefined) openDetail();
    else return progressMinimum.then(openDetail);
  };
}
