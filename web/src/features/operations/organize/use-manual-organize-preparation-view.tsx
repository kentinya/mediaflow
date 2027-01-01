import { useState } from "react";
import type { SystemResourceLibrary } from "../../../entities/library/system-status";
import type { OrganizeDiscoveryModel } from "../../../entities/operations/discovery";
import { useFirstProgressMinimum } from "../../../shared/ui/read-reveal";
import {
  ManualOrganizePreparation,
  ManualOrganizePreparationNotice,
  ManualOrganizeSourceReadFindings,
} from "./ManualOrganizePreparation";
import {
  describePreparationScope,
  getPreparationStoppedTitle,
  presentManualOrganizePreparation,
} from "./manual-organize-preparation-presentation";
import type { SaveNotice } from "./use-manual-organize-correction";
import type { OriginalRequestReadState } from "./use-manual-organize-plan";

export const FILES_PREPARATION_STAGE_MINIMUM_MS = 700;

interface SubmittedScope {
  readonly resourceLibraryId: string;
  readonly paths: readonly string[];
}

interface ManualOrganizePreparationViewOptions {
  readonly filesHost: boolean;
  readonly submitting: SubmittedScope | null;
  readonly initialFilesSubmission: SubmittedScope | null;
  readonly submittingFeedback: boolean;
  readonly originalRequestState: OriginalRequestReadState | null;
  readonly preparation: OrganizeDiscoveryModel | undefined;
  readonly preparationUnavailable: boolean;
  readonly preparationEnteredReview: boolean;
  readonly preparationStartedFull: boolean;
  readonly preparationObservedLive: boolean;
  readonly preparationTwoStep: boolean;
  readonly preparationPlanExpected: boolean;
  readonly preparationPlanObserved: boolean;
  readonly preparationHandoffReadFailed: boolean;
  readonly retryPreparationHandoff: () => void;
  readonly preparationSourceReadIncomplete: boolean;
  readonly organizeFlowEnded: boolean;
  readonly workerCheckRequired: boolean;
  readonly workerReadFailed: boolean;
  readonly primaryLimitStopped: boolean;
  readonly primaryLimitAwaitingSettlement: boolean;
  readonly summaryExpected: boolean;
  readonly hasPreview: boolean;
  readonly previewReadFailed: boolean;
  readonly hasSubsetRefresh: boolean;
  readonly readingFileSummary: boolean;
  readonly resourceLibraries: readonly SystemResourceLibrary[];
  readonly preparationNotice: SaveNotice | null;
  readonly preparationQuery: {
    readonly isFetching: boolean;
    readonly refetch: () => Promise<unknown>;
  };
  readonly analysisPending: boolean;
  readonly requestingAnalysis: boolean;
  readonly requestAnalysis: () => void;
}

export function useManualOrganizePreparationView({
  filesHost,
  submitting,
  initialFilesSubmission,
  submittingFeedback,
  originalRequestState,
  preparation,
  preparationUnavailable,
  preparationEnteredReview,
  preparationStartedFull,
  preparationObservedLive,
  preparationTwoStep,
  preparationPlanExpected,
  preparationPlanObserved,
  preparationHandoffReadFailed,
  retryPreparationHandoff,
  preparationSourceReadIncomplete,
  organizeFlowEnded,
  workerCheckRequired,
  workerReadFailed,
  primaryLimitStopped,
  primaryLimitAwaitingSettlement,
  summaryExpected,
  hasPreview,
  previewReadFailed,
  hasSubsetRefresh,
  readingFileSummary,
  resourceLibraries,
  preparationNotice,
  preparationQuery,
  analysisPending,
  requestingAnalysis,
  requestAnalysis,
}: ManualOrganizePreparationViewOptions) {
  const preparationNoticeContent = (
    <ManualOrganizePreparationNotice
      notice={preparationNotice}
      reading={preparationQuery.isFetching}
      onRead={() => void preparationQuery.refetch()}
    />
  );

  const preparationWorkerUnavailable =
    preparation !== undefined && preparation.worker.ready !== true;
  const preparationSummaryReadFailed =
    preparation !== undefined &&
    summaryExpected &&
    !hasPreview &&
    previewReadFailed;
  const preparationNoPrimarySources =
    preparation !== undefined &&
    preparation.previewId === null &&
    preparation.primarySourceCount === 0 &&
    !primaryLimitStopped &&
    (preparation.status === "completed" ||
      preparation.status === "partial_success") &&
    preparation.failure === null;
  /**
   * A frozen first preparation the resident Worker left at the human-waiting
   * boundary without linking its plan.  Only this exact advertised backend
   * action can continue the same Task zero-mutation analysis; it is never
   * shown while the Worker still owns the stage.
   */
  const preparationManualAnalysisAvailable =
    preparation !== undefined &&
    !preparationWorkerUnavailable &&
    preparationPlanExpected &&
    preparation.frozen &&
    preparation.status !== "analyzing" &&
    preparation.previewId === null &&
    preparation.actions.prepare.available;
  const preparationStopReasons = {
    primaryLimitStopped,
    preparationSummaryReadFailed,
    preparationNoPrimarySources,
    preparationManualAnalysisAvailable,
  };
  const preparationStoppedTitle = getPreparationStoppedTitle(
    preparation,
    preparationStopReasons,
  );
  const preparationTerminalFirstScreen =
    organizeFlowEnded &&
    preparationStoppedTitle !== null &&
    !preparationEnteredReview &&
    (preparationStartedFull ||
      preparationObservedLive ||
      (filesHost &&
        preparation?.previewId == null &&
        (preparation?.status === "cancelled" ||
          preparation?.progress.incompleteReason === "read_failure" ||
          primaryLimitStopped ||
          preparationNoPrimarySources ||
          preparation?.progress.materialRefusal != null)));
  const preparationFeedbackAvailable =
    !organizeFlowEnded &&
    originalRequestState === null &&
    !preparationUnavailable &&
    !preparationHandoffReadFailed &&
    !workerCheckRequired &&
    !preparationSourceReadIncomplete &&
    preparationStoppedTitle === null;
  const showSubmittingFeedback =
    submittingFeedback && preparationFeedbackAvailable;
  // Keep the submitted scope on screen until the submitting view leaves.
  const displayedPreparation = showSubmittingFeedback ? undefined : preparation;
  const displayedSubmission =
    submitting !== null
      ? submitting
      : displayedPreparation === undefined
        ? initialFilesSubmission
        : null;
  const showingOriginalScope =
    originalRequestState !== null ||
    (submitting === null &&
      displayedSubmission !== null &&
      !showSubmittingFeedback);
  const submittingPaths = displayedSubmission?.paths ?? [];
  const preparationResourceLibraryId =
    displayedPreparation?.resourceLibraryId ??
    displayedSubmission?.resourceLibraryId;
  const preparationResourceLibraryName =
    resourceLibraries.find(
      (library) => library.id === preparationResourceLibraryId,
    )?.name ??
    preparationResourceLibraryId ??
    "—";
  const [initialResourceLibraryName] = useState(preparationResourceLibraryName);
  const preparationSelection = displayedPreparation?.selection;
  const preparationExclusions = displayedPreparation?.progress.reasons ?? [];
  const preparationScopeSummary = describePreparationScope(
    preparationSelection,
    displayedSubmission === null ? null : submittingPaths.length,
    showingOriginalScope,
  );
  // The plan can be verified while the submitting screen is still visible.
  // Start this minimum only when the reading screen can take its place.
  const holdPlanReadingFeedback = useFirstProgressMinimum(
    initialFilesSubmission !== null &&
      preparationFeedbackAvailable &&
      !showSubmittingFeedback &&
      (preparation?.status === "completed" ||
        preparation?.status === "partial_success") &&
      preparation.previewId !== null,
    FILES_PREPARATION_STAGE_MINIMUM_MS,
  );
  const firstPlanPreparationView =
    submitting !== null ||
    showSubmittingFeedback ||
    holdPlanReadingFeedback ||
    (!hasSubsetRefresh &&
      (preparationUnavailable || preparation === undefined)) ||
    preparationTerminalFirstScreen ||
    (!organizeFlowEnded &&
      !readingFileSummary &&
      (!hasPreview || !preparationPlanObserved));
  /**
   * Only a step that actually needs the resident Worker reports it missing.
   * A preparation that already reached its own durable result (zero primary
   * sources, failure, cancellation, refusal) or whose plan is linked keeps
   * reporting that result while its plan summary is read, even if the Worker
   * stopped or its heartbeat expired after the result was published.
   */
  const preparationWorkerBlocking = workerCheckRequired;
  const { preparationStep, preparationStatusView, preparationProgressText } =
    presentManualOrganizePreparation({
      ...preparationStopReasons,
      preparation,
      preparationStoppedTitle,
      primaryLimitAwaitingSettlement,
      preparationTwoStep,
      originalRequestState,
      submitting: submitting !== null,
      showSubmittingFeedback,
      preparationWorkerBlocking,
      workerReadFailed,
      preparationHandoffReadFailed,
      preparationSourceReadIncomplete,
    });

  const preparationContent = (
    <ManualOrganizePreparation
      mode={
        preparationUnavailable
          ? "unavailable"
          : submitting === null &&
              preparation !== undefined &&
              organizeFlowEnded &&
              !preparationTerminalFirstScreen
            ? "ended"
            : "progress"
      }
      statusView={preparationStatusView}
      preparationStep={preparationStep}
      // A linked plan can still be read after its Worker becomes unavailable.
      canProgress={
        preparationStoppedTitle === null &&
        (showSubmittingFeedback ||
          !preparationWorkerUnavailable ||
          preparation?.previewId != null)
      }
      showRecovery={
        originalRequestState !== null ||
        preparationWorkerBlocking ||
        preparationSummaryReadFailed ||
        preparationSourceReadIncomplete ||
        primaryLimitStopped ||
        preparation?.status === "cancelled" ||
        preparation?.progress.materialRefusal != null
      }
      slideText={filesHost && preparationFeedbackAvailable}
      libraryName={
        showSubmittingFeedback
          ? initialResourceLibraryName
          : preparationResourceLibraryName
      }
      scope={{
        originalRequest: originalRequestState !== null,
        showingOriginalScope,
        preparationScopeSummary,
        submittingPaths,
        selection: preparationSelection,
      }}
      preparationProgressText={preparationProgressText}
      preparationExclusions={
        !preparationSourceReadIncomplete &&
        (preparationStoppedTitle === null || preparationNoPrimarySources)
          ? preparationExclusions
          : []
      }
      onRetryPreparation={() => void preparationQuery.refetch()}
      onRetryHandoff={
        preparationHandoffReadFailed ? retryPreparationHandoff : undefined
      }
      analysis={
        preparationManualAnalysisAvailable
          ? {
              pending: analysisPending,
              requesting: analysisPending && requestingAnalysis,
              onRun: requestAnalysis,
            }
          : null
      }
      failureDetails={
        preparation?.status === "failed" && preparationSourceReadIncomplete ? (
          <ManualOrganizeSourceReadFindings
            labelText="查看读取失败条目"
            progress={preparation.progress}
            allowSubset={false}
          />
        ) : null
      }
      notice={preparationNoticeContent}
    />
  );

  return {
    preparationContent,
    preparationNoticeContent,
    preparationSummaryReadFailed,
    preparationTerminalFirstScreen,
    preparationScopeSummary,
    preparationStep,
    preparationStatusView,
    preparationWorkerBlocking,
    showSubmittingFeedback,
    holdPlanReadingFeedback,
    firstPlanPreparationView,
  };
}
