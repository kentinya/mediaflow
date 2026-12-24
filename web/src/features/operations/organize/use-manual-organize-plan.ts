import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { OrganizePreviewModel } from "../../../entities/operations/organize";
import { fetchFilesOrganizeWork } from "../../../shared/api/files-organize-api";
import { readOpeningCard } from "../../../shared/ui/card-opening-read";
import { useReadReveal } from "../../../shared/ui/read-reveal";
import { mediaLibraryListQueryOptions } from "../../library/media-library-query";
import { systemStatusQueryOptions } from "../../library/system-status-query";
import {
  organizeIntentQueryOptions,
  organizePreviewQueryOptions,
} from "./organize-query";
import { useManualOrganizePreparation } from "./use-manual-organize-preparation";
import { useManualOrganizePreparationHandoff } from "./use-manual-organize-preparation-handoff";
import { FILES_PREPARATION_STAGE_MINIMUM_MS } from "./use-manual-organize-preparation-view";
import { useManualOrganizeSubsetRefresh } from "./use-manual-organize-subset-refresh";

/** One admitted Files organize selection the dialog follows. */
export type ManualOrganizeDialogSession =
  | {
      readonly phase: "submitting";
      readonly resourceLibraryId: string;
      readonly paths: readonly string[];
      readonly requestId?: string;
    }
  | { readonly phase: "admitted"; readonly discoveryId: string };

export type OriginalRequestReadState = "checking" | "unavailable" | "not-found";

interface ManualOrganizePlanOptions {
  readonly token: string | null;
  readonly filesHost: boolean;
  readonly session: ManualOrganizeDialogSession;
  readonly onPreparationFound?: (discoveryId: string) => void;
}

export function useManualOrganizePlan({
  token,
  filesHost,
  session,
  onPreparationFound,
}: ManualOrganizePlanOptions) {
  const originalRequest =
    session.phase === "submitting" && session.requestId !== undefined
      ? {
          resourceLibraryId: session.resourceLibraryId,
          requestId: session.requestId,
        }
      : null;
  const submittingFromFiles =
    filesHost && session.phase === "submitting" && originalRequest === null;
  const [initialFilesSubmission] = useState(
    submittingFromFiles ? session : null,
  );
  const submittingFeedback = useReadReveal(
    submittingFromFiles,
    0,
    FILES_PREPARATION_STAGE_MINIMUM_MS,
  );
  const originalRequestRead = useQuery({
    queryKey: ["files-organize-original-request", token, originalRequest],
    queryFn: ({ signal }) =>
      readOpeningCard(
        (read) => fetchFilesOrganizeWork(token, originalRequest!, read),
        signal,
      ),
    enabled: token !== null && originalRequest !== null,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const originalDiscoveryId =
    originalRequest !== null && originalRequestRead.data?.ok
      ? originalRequestRead.data.items.find(
          (item) =>
            item.admissionRequestId === originalRequest.requestId &&
            item.resourceLibraryId === originalRequest.resourceLibraryId &&
            item.discoveryId !== "",
        )?.discoveryId
      : undefined;
  let originalRequestState: OriginalRequestReadState | null = null;
  if (originalRequest !== null) {
    if (
      originalDiscoveryId !== undefined ||
      (token !== null &&
        !originalRequestRead.isPaused &&
        (originalRequestRead.isFetching || originalRequestRead.isPending))
    ) {
      originalRequestState = "checking";
    } else {
      originalRequestState =
        originalRequestRead.isError || originalRequestRead.data?.ok !== true
          ? "unavailable"
          : "not-found";
    }
  }
  useEffect(() => {
    if (originalDiscoveryId !== undefined)
      onPreparationFound?.(originalDiscoveryId);
  }, [originalDiscoveryId, onPreparationFound]);
  const discoveryId = session.phase === "admitted" ? session.discoveryId : "";

  const preparationRead = useManualOrganizePreparation({
    token,
    discoveryId,
    filesHost,
    submitting: session.phase === "submitting",
  });
  const {
    preparation,
    preparationQuery,
    organizeFlowEnded,
    showLiveFileSettlement,
  } = preparationRead;
  const intentQuery = useQuery(
    organizeIntentQueryOptions(
      token,
      preparation?.intentId ?? "",
      !organizeFlowEnded && preparation?.intentId != null,
    ),
  );
  const intent =
    intentQuery.data?.ok === true ? intentQuery.data.model : undefined;
  // A re-analysis temporarily clears the linked Preview while the resident
  // Worker plans again.  The intent's own latest saved plan stays readable as
  // the superseded review during that window, so the card never hides the file
  // the operator just saved; every mutating control is separately blocked
  // while the Worker runs or the plan is no longer current.
  const savedPlanId =
    !organizeFlowEnded && preparation?.previewId == null
      ? (intent?.latestPlan?.previewId ?? null)
      : null;
  const summaryPreviewId =
    !organizeFlowEnded || showLiveFileSettlement
      ? (preparation?.previewId ?? savedPlanId ?? "")
      : "";
  const previewQuery = useQuery({
    ...organizePreviewQueryOptions(
      token,
      summaryPreviewId,
      summaryPreviewId !== "",
    ),
    // A completed sibling can retire a cached preview before its stale time.
    refetchOnMount: filesHost ? true : "always",
  });
  // Keep the old overview readable while this explicitly requested refresh
  // links and reads its replacement. It cannot authorize confirmation.
  const [rangeReanalysisFrom, setRangeReanalysisFrom] =
    useState<OrganizePreviewModel | null>(null);
  const readPreview =
    previewQuery.data?.ok === true ? previewQuery.data.model : undefined;
  const subset = useManualOrganizeSubsetRefresh({
    token,
    preparation,
    preparationQuery,
    previewQuery,
    summaryPreviewId,
    readPreview,
  });
  const rangeReanalysisPending =
    rangeReanalysisFrom !== null &&
    (readPreview === undefined ||
      rangeReanalysisFrom.previewId === readPreview.previewId);
  const preview =
    readPreview ?? subset.session?.from ?? rangeReanalysisFrom ?? undefined;
  const preparationSourceReadIncomplete =
    preparation !== undefined &&
    preparation.progress.incomplete &&
    preparation.progress.incompleteReason === "read_failure" &&
    preparation.progress.materialRefusal === null;
  const {
    preparationPlanObserved,
    preparationHandoffReadFailed,
    retryPreparationHandoff,
  } = useManualOrganizePreparationHandoff({
    token,
    discoveryId,
    preparation,
    previewSummaryId: preview?.previewId,
    organizeFlowEnded,
    startedWithFilesSubmission: initialFilesSubmission !== null,
    preparationSourceReadIncomplete,
  });
  const preparationUnavailable =
    session.phase === "admitted" &&
    !preparationRead.workerCheckRequired &&
    (preparationQuery.isError || preparationQuery.data?.ok === false) &&
    !preparationHandoffReadFailed &&
    !preparationPlanObserved;
  const preparationEnteredReview =
    preparationRead.preparationObservedLive && preparationPlanObserved;
  // Both batch-review entries use the verified library names and paths.
  const filesSystemStatusQuery = useQuery({
    ...systemStatusQueryOptions(token),
    enabled:
      token !== null &&
      (filesHost || (preview !== undefined && !organizeFlowEnded)),
  });
  const filesMediaLibraryListQuery = useQuery({
    ...mediaLibraryListQueryOptions(token),
    enabled:
      token !== null &&
      (filesHost || (preview !== undefined && !organizeFlowEnded)),
  });
  return {
    preparationRead,
    subset,
    discoveryId,
    originalRequestState,
    originalRequestRead,
    initialFilesSubmission,
    submittingFeedback,
    intent,
    intentQuery,
    preview,
    previewQuery,
    readPreview,
    summaryPreviewId,
    rangeReanalysisFrom,
    setRangeReanalysisFrom,
    rangeReanalysisPending,
    preparationSourceReadIncomplete,
    preparationPlanObserved,
    preparationHandoffReadFailed,
    retryPreparationHandoff,
    preparationUnavailable,
    preparationEnteredReview,
    resourceLibraries: filesSystemStatusQuery.data?.resourceLibraries ?? [],
    mediaLibraries: filesMediaLibraryListQuery.data?.items ?? [],
  };
}
