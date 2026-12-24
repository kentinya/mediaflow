import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type {
  OrganizeDiscoveryModel,
  OrganizeDiscoveryStatus,
} from "../../../entities/operations/discovery";
import { fetchOrganizeDiscovery } from "../../../shared/api/files-organize-api";
import { organizeDiscoveryQueryOptions } from "./discovery-query";

function waitsForUnavailableWorker(preparation: OrganizeDiscoveryModel) {
  return (
    preparation.worker.ready !== true &&
    preparation.previewId === null &&
    preparation.organizeFlow?.continuable !== false &&
    preparation.progress.materialRefusal === null &&
    (["queued", "running", "waiting_stability", "analyzing"].includes(
      preparation.status,
    ) ||
      (["completed", "partial_success"].includes(preparation.status) &&
        preparation.primarySourceCount > 0 &&
        (preparation.autoPrepare || preparation.frozen)))
  );
}

interface ManualOrganizePreparationOptions {
  readonly token: string | null;
  readonly discoveryId: string;
  readonly filesHost: boolean;
  readonly submitting: boolean;
}

export function useManualOrganizePreparation({
  token,
  discoveryId,
  filesHost,
  submitting,
}: ManualOrganizePreparationOptions) {
  const queryClient = useQueryClient();
  const queryOptions = organizeDiscoveryQueryOptions(token, discoveryId);
  const preparationQuery = useQuery(queryOptions);
  const readPreparation =
    preparationQuery.data?.ok === true
      ? preparationQuery.data.model
      : undefined;
  const [blockedPreparation, setBlockedPreparation] =
    useState<typeof readPreparation>(undefined);
  if (
    readPreparation !== undefined &&
    readPreparation.discoveryId === discoveryId &&
    waitsForUnavailableWorker(readPreparation) &&
    blockedPreparation?.discoveryId !== discoveryId
  ) {
    // A Worker outage belongs to this exact preparation. Even another
    // observer reading a recovered Worker must not advance this screen.
    setBlockedPreparation(readPreparation);
  }
  const workerCheckRequired = blockedPreparation?.discoveryId === discoveryId;
  const preparation = workerCheckRequired
    ? blockedPreparation
    : readPreparation;
  const [workerReadFailed, setWorkerReadFailed] = useState(false);
  const workerRead = useMutation({
    mutationFn: () => fetchOrganizeDiscovery(token, discoveryId),
    retry: false,
    onSuccess: (read) => {
      if (!read.ok || read.model.discoveryId !== discoveryId) {
        setWorkerReadFailed(true);
        return;
      }
      setWorkerReadFailed(false);
      queryClient.setQueryData(queryOptions.queryKey, read);
      // The current durable result can advance without a Worker if it
      // has already linked its plan or ended.
      if (!waitsForUnavailableWorker(read.model)) {
        setBlockedPreparation(undefined);
      }
    },
    onError: () => setWorkerReadFailed(true),
  });
  /**
   * A preparation that was observed during its bounded walk is one full
   * two-step journey. A preparation reopened only for generation or a summary
   * read keeps the actual single step instead of inventing a completed one.
   * The entry status is captured once; later polls keep the same flow.
   */
  const [preparationStartedFull] = useState(submitting);
  const [preparationEntryStatus, setPreparationEntryStatus] =
    useState<OrganizeDiscoveryStatus | null>(null);
  if (preparation !== undefined && preparationEntryStatus === null) {
    setPreparationEntryStatus(preparation.status);
  }
  const preparationTwoStep =
    preparationStartedFull ||
    preparationEntryStatus === "queued" ||
    preparationEntryStatus === "running" ||
    preparationEntryStatus === "waiting_stability";
  const organizeFlowEnded = preparation?.organizeFlow?.continuable === false;
  const [preparationObservedLive, setPreparationObservedLive] = useState(false);
  if (
    preparation !== undefined &&
    !organizeFlowEnded &&
    !preparationObservedLive
  ) {
    setPreparationObservedLive(true);
  }
  // A Files card that saw this work live can still show its own final
  // skip/ignore or capability result. A reopened ended address reads only
  // the current preparation and exact Task identity, not the old plan.
  const showLiveFileSettlement =
    filesHost &&
    (preparationStartedFull || preparationObservedLive) &&
    preparation?.organizeFlow?.status === "completed";
  const primaryLimitStopped =
    preparation !== undefined &&
    (preparation.progress.incompleteReason === "primary_limit" ||
      preparation.progress.materialRefusal === "primary_limit" ||
      preparation.progress.refusalReasons.includes("primary_limit"));
  // The walk's durable refusal and the linked Task's settlement are published
  // by separate commits.  While that exact flow is still continuable, the card
  // keeps reading the same preparation so the operator sees the real failed
  // end instead of stopping on a truncated intermediate state.
  const primaryLimitAwaitingSettlement =
    primaryLimitStopped && preparation?.organizeFlow?.continuable === true;
  /**
   * A full preparation publishes its completed walk *before* it freezes and
   * enters the analysis stage, so `completed` alone does not prove that the
   * whole preparation ended.  While this exact admitted preparation still has
   * sources an automatic analysis is expected to link, the card keeps reading
   * the same durable record instead of settling on the intermediate walk
   * state and missing the plan.
   */
  const preparationPlanExpected =
    preparation !== undefined &&
    preparation.previewId === null &&
    (preparation.status === "completed" ||
      preparation.status === "partial_success") &&
    preparation.primarySourceCount > 0 &&
    preparation.progress.materialRefusal === null &&
    (preparation.autoPrepare || preparation.frozen);

  return {
    preparationQuery,
    preparation,
    workerCheckRequired,
    workerReadFailed,
    workerReadPending: workerRead.isPending,
    checkWorker: workerRead.mutate,
    preparationStartedFull,
    preparationTwoStep,
    organizeFlowEnded,
    preparationObservedLive,
    showLiveFileSettlement,
    primaryLimitStopped,
    primaryLimitAwaitingSettlement,
    preparationPlanExpected,
  };
}

interface ManualOrganizePreparationPollingOptions {
  readonly preparation: OrganizeDiscoveryModel | undefined;
  readonly organizeFlowEnded: boolean;
  readonly preparationEnteredReview: boolean;
  readonly preparationHandoffReadFailed: boolean;
  readonly workerCheckRequired: boolean;
  readonly preparationPlanExpected: boolean;
  readonly primaryLimitAwaitingSettlement: boolean;
  readonly subsetRefreshPolling: boolean;
  readonly refetchPreparation: (options: {
    cancelRefetch: boolean;
  }) => Promise<unknown>;
}

export function useManualOrganizePreparationPolling({
  preparation,
  organizeFlowEnded,
  preparationEnteredReview,
  preparationHandoffReadFailed,
  workerCheckRequired,
  preparationPlanExpected,
  primaryLimitAwaitingSettlement,
  subsetRefreshPolling,
  refetchPreparation,
}: ManualOrganizePreparationPollingOptions) {
  const preparationStatus = preparation?.status;
  /**
   * A linked summary read is still part of this first preparation until the
   * exact plan is actually handed to the review. Keep reading the same durable
   * preparation so a cancellation from another tab settles the shared first
   * screen instead of being discovered only after the late summary arrives.
   */
  const preparationAwaitingPlanHandoff =
    preparation !== undefined &&
    preparation.previewId !== null &&
    !organizeFlowEnded &&
    !preparationEnteredReview &&
    !preparationHandoffReadFailed;
  const preparationPolling =
    preparationStatus !== undefined &&
    !workerCheckRequired &&
    !organizeFlowEnded &&
    ((preparation?.previewId == null &&
      !["failed", "cancelled", "paused"].includes(preparationStatus) &&
      (["queued", "running", "waiting_stability", "analyzing"].includes(
        preparationStatus,
      ) ||
        preparationPlanExpected ||
        primaryLimitAwaitingSettlement)) ||
      preparationAwaitingPlanHandoff ||
      subsetRefreshPolling);
  useEffect(() => {
    if (!preparationPolling) return;
    // An interval, not a self-rescheduling timeout: a poll whose response is
    // structurally identical (the common `waiting_stability` case) produces no
    // render, so a timeout would never be armed again.  The read stays bounded
    // and only observes the durable preparation.
    const timer = window.setInterval(() => {
      void refetchPreparation({ cancelRefetch: false });
    }, 1_500);
    return () => window.clearInterval(timer);
  }, [preparationPolling, refetchPreparation]);
}
