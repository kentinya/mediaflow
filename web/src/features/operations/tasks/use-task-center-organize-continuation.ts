import { useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { ApiReadError } from "../../../shared/api/api-errors";
import type { RunOverviewRead } from "../../../shared/api/run-api";
import type { OrganizeContinuationState } from "../organize/OrganizeContinuationCard";

/**
 * Resolve the one hosted organizer state from the selected Task's own backend
 * projection.
 *
 * The `dialog=organize` marker names no preparation and no library: the exact
 * discovery is read from the selected Task's durable association. A marker
 * without a Task, a still-pending read, a failed/refused read and a Task
 * without that exact association stay distinct states; none of them guesses a
 * preparation or creates work.
 */
function resolveOrganizeContinuation(
  requested: boolean,
  selectedId: string,
  query: UseQueryResult<RunOverviewRead, Error>,
): OrganizeContinuationState | { readonly kind: "ended" } | null {
  if (!requested) return null;
  if (selectedId === "") return { kind: "missing-run" };
  if (query.isPending) return null;
  if (query.isError) {
    const category =
      query.error instanceof ApiReadError ? query.error.category : null;
    return {
      kind: "unavailable",
      title: "无法读取该任务的整理准备关联",
      nextAction: null,
      category,
      canRetry: category !== "unauthorized" && category !== "forbidden",
      canRetainSession: category !== "unauthorized" && category !== "forbidden",
    };
  }
  const read = query.data;
  if (read === undefined) {
    return {
      kind: "unavailable",
      title: "任务详情暂时不可用",
      nextAction: null,
      category: null,
      canRetry: true,
      canRetainSession: true,
    };
  }
  if (!read.ok) {
    return {
      kind: "unavailable",
      title: read.failure.title,
      nextAction: read.failure.nextAction,
      category: null,
      canRetry: true,
      canRetainSession:
        read.failure.kind !== "not_found" &&
        read.failure.kind !== "unauthorized" &&
        read.failure.kind !== "forbidden",
    };
  }
  const preparation = read.model.filesPreparation;
  if (preparation === null) return { kind: "no-association" };
  if (!preparation.continuable) return { kind: "ended" };
  return { kind: "ready", discoveryId: preparation.discoveryId };
}

export function useTaskCenterOrganizeContinuation(
  organizeDialogRequested: boolean,
  selectedId: string,
  overviewQuery: UseQueryResult<RunOverviewRead, Error>,
) {
  // The exact association an already-open continuation came from. It is only
  // a mount-retention latch: the dialog's own durable reads and the Task's
  // current eligibility still decide what can be edited, analyzed or
  // confirmed. A successful Task read always replaces it; closing the card,
  // selecting another Task or losing the read authority clears it.
  const [openedOrganizeAssociation, setOpenedOrganizeAssociation] = useState<{
    readonly runId: string;
    readonly discoveryId: string;
  } | null>(null);

  // The hosted organizer never trusts a browser-supplied preparation: the
  // exact discovery comes from this selected Task's backend projection. While
  // that first read is pending the existing run-detail loading state remains
  // the honest intermediate frame; a settled marker without usable association
  // opens one bounded explanation instead of guessing work.
  const resolvedOrganizeContinuation = resolveOrganizeContinuation(
    organizeDialogRequested,
    selectedId,
    overviewQuery,
  );
  const resolvedOrganizeKind = resolvedOrganizeContinuation?.kind ?? null;
  const resolvedOrganizeDiscoveryId =
    resolvedOrganizeContinuation?.kind === "ready"
      ? resolvedOrganizeContinuation.discoveryId
      : null;
  const resolvedOrganizeCanRetain =
    resolvedOrganizeContinuation?.kind === "unavailable"
      ? resolvedOrganizeContinuation.canRetainSession
      : null;
  // Adjust the retention while rendering only when the exact resolved read
  // value changed. A successful read replaces it; a settled absence, a
  // missing Task or lost read authority clears it; a transient read problem
  // leaves it in place for the same selected Task. This is derived state, not
  // an effect, so it never schedules a second render for unchanged input.
  if (
    resolvedOrganizeKind === "ready" &&
    resolvedOrganizeDiscoveryId !== null &&
    (openedOrganizeAssociation === null ||
      openedOrganizeAssociation.runId !== selectedId ||
      openedOrganizeAssociation.discoveryId !== resolvedOrganizeDiscoveryId)
  ) {
    setOpenedOrganizeAssociation({
      runId: selectedId,
      discoveryId: resolvedOrganizeDiscoveryId,
    });
  }
  if (
    openedOrganizeAssociation !== null &&
    (!organizeDialogRequested ||
      selectedId === "" ||
      resolvedOrganizeKind === "no-association" ||
      resolvedOrganizeKind === "missing-run" ||
      resolvedOrganizeKind === "ended" ||
      resolvedOrganizeCanRetain === false)
  ) {
    setOpenedOrganizeAssociation(null);
  }
  const retainedOrganizeAssociation =
    organizeDialogRequested &&
    selectedId !== "" &&
    openedOrganizeAssociation !== null &&
    openedOrganizeAssociation.runId === selectedId
      ? openedOrganizeAssociation
      : null;
  // A background Task-detail read failure may not unmount the already-open
  // exact continuation: the card keeps its per-file input, selection and
  // unknown-command reconciliation, while the same read is explained and
  // retried inside it. Permission loss, a missing Task and a settled
  // association change keep their existing eligibility/auth presentation.
  const retainedOrganizeReadIssue =
    retainedOrganizeAssociation !== null &&
    resolvedOrganizeContinuation !== null &&
    resolvedOrganizeContinuation.kind === "unavailable" &&
    resolvedOrganizeContinuation.canRetainSession
      ? {
          title: resolvedOrganizeContinuation.title,
          nextAction: resolvedOrganizeContinuation.nextAction,
          category: resolvedOrganizeContinuation.category,
          canRetry: resolvedOrganizeContinuation.canRetry,
        }
      : null;
  const organizeContinuation: OrganizeContinuationState | null =
    retainedOrganizeAssociation !== null && retainedOrganizeReadIssue !== null
      ? {
          kind: "ready",
          discoveryId: retainedOrganizeAssociation.discoveryId,
        }
      : resolvedOrganizeContinuation?.kind === "ended"
        ? null
        : resolvedOrganizeContinuation;
  return {
    organizeContinuation,
    retainedOrganizeReadIssue,
    ended: resolvedOrganizeKind === "ended",
  };
}
