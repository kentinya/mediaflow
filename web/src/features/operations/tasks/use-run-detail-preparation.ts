import { useQuery } from "@tanstack/react-query";
import type { OrganizeDiscoveryModel } from "../../../entities/operations/discovery";
import type { RunSummary } from "../../../entities/operations/run";
import { organizeDiscoveryQueryOptions } from "../organize/discovery-query";
import { organizePreviewQueryOptions } from "../organize/organize-query";
import { RUN_REFETCH_INTERVAL } from "./run-query";

/**
 * The exact durable stage of the selected Task's own Files preparation while
 * it has not published a plan yet.
 *
 * Only the discovery read proves this stage: a Task `pending`/`running` status
 * alone does not admit that execution was confirmed, and the plan summary can
 * only be confirmed after it exists. `reading`/`unreadable` keep the honest
 * limit of what this page can verify instead of guessing an execution state.
 */
export type RunPreparationStage =
  | "reading"
  | "unreadable"
  | "queued"
  | "discovering"
  | "waiting-stability"
  | "analyzing"
  | "plan-pending"
  | "plan-frozen"
  | "stopped";

/** Map one linked discovery to its pre-plan stage, or null once it has a plan. */
function preparationStageOf(
  discovery: OrganizeDiscoveryModel,
): RunPreparationStage | null {
  if (discovery.previewId !== null) {
    return null;
  }
  switch (discovery.status) {
    case "queued":
      return "queued";
    case "running":
      return "discovering";
    case "waiting_stability":
      return "waiting-stability";
    case "analyzing":
      return "analyzing";
    case "completed":
    case "partial_success":
      return discovery.frozen ? "plan-frozen" : "plan-pending";
    case "failed":
    case "cancelled":
      return "stopped";
    default:
      return null;
  }
}

export function useRunDetailPreparation(
  token: string | null,
  overview: RunSummary | null,
  suspended: boolean,
) {
  // The current plan is an independent bounded read of this exact Task's
  // linked Files preparation. It supplies the confirmable range only when the
  // plan is current and complete. An unavailable read can only fall back to
  // the Task's published waiting disposition.
  const linkedDiscoveryId =
    overview?.filesPreparation?.continuable === true
      ? overview.filesPreparation.discoveryId
      : null;
  // The linked preparation keeps its own bounded read while it has no plan
  // yet: a status poll of this same discovery is a side-effect-free GET, and
  // it is what moves the detail from queued/discovering/analyzing to the
  // current plan or to the stopped state. Once a plan id exists the plan read
  // owns the next change, so this poll settles.
  const linkedDiscoveryQuery = useQuery({
    ...organizeDiscoveryQueryOptions(
      token,
      linkedDiscoveryId ?? "",
      linkedDiscoveryId !== null,
    ),
    refetchInterval: (query) => {
      const read = query.state.data;
      if (
        suspended ||
        read === undefined ||
        !read.ok ||
        read.model.previewId !== null
      ) {
        return false;
      }
      return RUN_REFETCH_INTERVAL;
    },
  });
  const linkedDiscovery =
    linkedDiscoveryQuery.data?.ok === true
      ? linkedDiscoveryQuery.data.model
      : null;
  const preparationStage: RunPreparationStage | null =
    linkedDiscoveryId === null
      ? null
      : linkedDiscovery !== null
        ? preparationStageOf(linkedDiscovery)
        : linkedDiscoveryQuery.isError ||
            linkedDiscoveryQuery.data !== undefined
          ? "unreadable"
          : "reading";
  const linkedPreviewId = linkedDiscovery?.previewId ?? null;
  const linkedPreviewQuery = useQuery(
    organizePreviewQueryOptions(
      token,
      linkedPreviewId ?? "",
      linkedPreviewId !== null,
    ),
  );
  const linkedPreview =
    linkedPreviewQuery.data?.ok === true ? linkedPreviewQuery.data.model : null;
  // Subset execution can retire the linked plan while another file remains
  // durably waiting. The stale plan is not executable; the remaining file
  // can still reopen the original preparation for a fresh review.
  const planCandidateCount = linkedPreview?.truncated
    ? 0
    : linkedPreview?.current
      ? linkedPreview.executionCandidateItemIds.length
      : null;
  return { preparationStage, linkedPreview, planCandidateCount };
}
