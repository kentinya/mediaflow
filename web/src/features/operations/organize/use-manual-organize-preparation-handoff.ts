import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { OrganizeDiscoveryModel } from "../../../entities/operations/discovery";
import { fetchOrganizeDiscovery } from "../../../shared/api/files-organize-api";
import { organizeDiscoveryQueryKey } from "./discovery-query";

const ORGANIZE_PLAN_READING_MS = 900;

interface ManualOrganizePreparationHandoffOptions {
  readonly token: string | null;
  readonly discoveryId: string;
  readonly preparation: OrganizeDiscoveryModel | undefined;
  readonly previewSummaryId: string | undefined;
  readonly organizeFlowEnded: boolean;
  readonly startedWithFilesSubmission: boolean;
  readonly preparationSourceReadIncomplete: boolean;
}

export function useManualOrganizePreparationHandoff({
  token,
  discoveryId,
  preparation,
  previewSummaryId,
  organizeFlowEnded,
  startedWithFilesSubmission,
  preparationSourceReadIncomplete,
}: ManualOrganizePreparationHandoffOptions) {
  const queryClient = useQueryClient();
  const linkedPlanId = preparation?.previewId;
  const planReadingStarted = useRef<{ id: string; time: number } | null>(null);
  useLayoutEffect(() => {
    planReadingStarted.current = linkedPlanId
      ? { id: linkedPlanId, time: performance.now() }
      : null;
  }, [linkedPlanId]);
  const [preparationPlanObserved, setPreparationPlanObserved] = useState(false);
  /**
   * The exact summary whose own handoff read failed.  A readable summary is
   * not yet an entry into review: one fresh read of the same preparation must
   * confirm that its linked flow is still continuable and still links this
   * exact summary.  When that read fails the shared preparation screen keeps
   * the operator in place with an explicit re-read instead of handing a stale
   * plan to the overview.
   */
  const [preparationHandoffFailure, setPreparationHandoffFailure] = useState<
    string | null
  >(null);
  const [preparationHandoffAttempt, setPreparationHandoffAttempt] = useState(0);
  const preparationHandoffReadFailed =
    previewSummaryId !== undefined &&
    preparationHandoffFailure === previewSummaryId;
  useEffect(() => {
    if (
      previewSummaryId === undefined ||
      organizeFlowEnded ||
      preparationPlanObserved ||
      preparationHandoffReadFailed
    ) {
      return;
    }
    const previewId = previewSummaryId;
    let active = true;
    let handoffTimer: number | undefined;
    // A fresh read through the same bounded discovery endpoint, issued after
    // the summary resolved. It never reuses a poll that may have started
    // before this exact handoff.
    void fetchOrganizeDiscovery(token, discoveryId)
      .then((result) => {
        if (!active) return;
        if (!result.ok) {
          setPreparationHandoffFailure(previewId);
          return;
        }
        queryClient.setQueryData(
          [organizeDiscoveryQueryKey, discoveryId],
          result,
        );
        if (
          result.model.previewId === previewId &&
          result.model.organizeFlow?.continuable === true
        ) {
          const started = planReadingStarted.current;
          const remaining =
            (preparationSourceReadIncomplete ||
              (!startedWithFilesSubmission &&
                window.matchMedia?.("(prefers-reduced-motion: no-preference)")
                  .matches)) &&
            started?.id === previewId
              ? ORGANIZE_PLAN_READING_MS - (performance.now() - started.time)
              : 0;
          if (remaining > 0) {
            handoffTimer = window.setTimeout(
              () => setPreparationPlanObserved(true),
              remaining,
            );
          } else {
            setPreparationPlanObserved(true);
          }
        }
      })
      .catch(() => {
        if (active) setPreparationHandoffFailure(previewId);
      });
    return () => {
      active = false;
      window.clearTimeout(handoffTimer);
    };
  }, [
    discoveryId,
    startedWithFilesSubmission,
    organizeFlowEnded,
    preparation?.previewId,
    preparation?.status,
    preparationHandoffAttempt,
    preparationHandoffReadFailed,
    preparationPlanObserved,
    preparationSourceReadIncomplete,
    previewSummaryId,
    queryClient,
    token,
  ]);

  const retryPreparationHandoff = () => {
    setPreparationHandoffFailure(null);
    setPreparationHandoffAttempt((value) => value + 1);
  };

  return {
    preparationPlanObserved,
    preparationHandoffReadFailed,
    retryPreparationHandoff,
  };
}
