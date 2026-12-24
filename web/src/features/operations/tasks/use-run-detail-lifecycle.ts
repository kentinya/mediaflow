import { useState } from "react";
import {
  useMutation,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { LifecycleAction } from "../../../entities/operations/lifecycle";
import type { RunOverviewRead } from "../../../shared/api/run-api";
import {
  mutateLifecycle,
  type LifecycleMutationResult,
} from "../../../shared/api/task-api";
import { isUnknownLifecycleOutcome } from "./RunLifecycleControls";
import { runItemsQueryKey, runRecordsQueryKey } from "./run-detail-query";

/**
 * The per-run lifecycle-control session one card open/close cycle must
 * preserve. An unknown control outcome locks every control of that exact run
 * until one explicit reconciliation read succeeds, so closing and reopening
 * the same run's card still reconciles the original request instead of
 * offering a resubmission whose effect is unknown.
 */
export interface RunControlSession {
  readonly pendingAction: string | null;
  readonly result: LifecycleMutationResult | null;
  readonly locked: boolean;
}

export const EMPTY_RUN_CONTROL_SESSION: RunControlSession = {
  pendingAction: null,
  result: null,
  locked: false,
};

export function useRunDetailLifecycle(
  token: string | null,
  query: UseQueryResult<RunOverviewRead, Error>,
  objectId: string,
  controlSession: RunControlSession,
  onControlSession: (patch: Partial<RunControlSession>) => void,
) {
  const queryClient = useQueryClient();
  // In-flight flags only: the submission outcomes themselves live in the
  // host's per-run session store, so closing the card mid-request never
  // loses an unknown outcome or its reconciliation context.
  const [reconciling, setReconciling] = useState(false);

  // Exactly one authenticated POST per deliberate click, carrying the version
  // of the projection that was rendered at click time. There is no retry
  // policy: an unknown or refused outcome requires the operator to reconcile
  // and act again deliberately. The outcome lands in the host's per-run
  // session store, so even a card closed while the request was in flight
  // reopens with the same recorded result and lock.
  const lifecycleMutation = useMutation({
    mutationFn: (request: {
      readonly action: LifecycleAction;
      readonly objectType: "task";
      readonly objectId: string;
      readonly expectedVersion: string;
    }) =>
      mutateLifecycle(token, {
        objectType: request.objectType,
        objectId: request.objectId,
        action: request.action.action,
        expectedVersion: request.expectedVersion,
      }),
    retry: false,
  });

  const invokeLifecycle = async (
    action: LifecycleAction,
    expectedVersion: string,
  ) => {
    onControlSession({ pendingAction: action.action, result: null });
    const result = await lifecycleMutation.mutateAsync({
      action,
      objectType: "task",
      objectId,
      expectedVersion,
    });
    if (result.ok) {
      // The accepted control changed durable state: re-read the overview
      // (which carries the new projection/version) and invalidate the open
      // detail tabs' bounded reads. Nothing is replayed.
      onControlSession({ pendingAction: null, result });
      void query.refetch();
      void queryClient.invalidateQueries({ queryKey: [runItemsQueryKey] });
      void queryClient.invalidateQueries({ queryKey: [runRecordsQueryKey] });
      return;
    }
    // An unknown outcome locks every control of this exact run until one
    // explicit reconciliation read proves the durable state again. The lock
    // is never cleared by a poll, a cache event or a second submission.
    onControlSession({
      pendingAction: null,
      result,
      locked: isUnknownLifecycleOutcome(result) ? true : controlSession.locked,
    });
    if (!isUnknownLifecycleOutcome(result)) {
      void query.refetch({ cancelRefetch: false });
    }
  };

  /** One explicit reconciliation read; the lock clears only on success. */
  const reconcile = async () => {
    setReconciling(true);
    try {
      const outcome = await query.refetch();
      if (outcome.data !== undefined && outcome.data.ok) {
        onControlSession({ locked: false, result: null });
        void queryClient.invalidateQueries({ queryKey: [runItemsQueryKey] });
        void queryClient.invalidateQueries({
          queryKey: [runRecordsQueryKey],
        });
      }
    } finally {
      setReconciling(false);
    }
  };

  return { invokeLifecycle, reconcile, reconciling };
}
