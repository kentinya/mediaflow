import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { OrganizePreviewModel } from "../../entities/operations/organize";
import type { ManualPreviewItemModel } from "../../entities/operations/preview";
import { organizeExecutionListQueryOptions } from "./organize-query";
import type { FilesSettledDecision } from "./use-manual-organize-file-records";

interface ContinuedSubset {
  readonly completed: readonly ManualPreviewItemModel[];
  readonly remaining: ReadonlySet<string>;
}

interface ManualOrganizeExecutionScopeOptions {
  readonly token: string | null;
  readonly filesHost: boolean;
  readonly preview: OrganizePreviewModel | undefined;
  readonly organizeTaskId: string | null;
  readonly intentId: string | null | undefined;
}

export function useManualOrganizeExecutionScope({
  token,
  filesHost,
  preview,
  organizeTaskId,
  intentId,
}: ManualOrganizeExecutionScopeOptions) {
  const executionHistoryQuery = useQuery({
    ...organizeExecutionListQueryOptions(
      token,
      { previewId: preview?.previewId ?? "", limit: 100 },
      preview !== undefined,
    ),
    refetchOnMount: filesHost ? true : "always",
  });
  const executionHistory =
    executionHistoryQuery.data?.ok === true
      ? executionHistoryQuery.data.model
      : undefined;
  const admittedItemIds = useMemo(() => {
    const values = new Set<string>();
    for (const execution of executionHistory?.items ?? []) {
      for (const itemId of execution.selectedItemIds) values.add(itemId);
    }
    return values;
  }, [executionHistory]);

  const executableIds = useMemo(
    () => (preview ? [...preview.executionCandidateItemIds] : []),
    [preview],
  );
  const items = useMemo(() => preview?.items ?? [], [preview]);
  const [continuedSubset, setContinuedSubset] =
    useState<ContinuedSubset | null>(null);
  const subsetExecution = !filesHost
    ? executionHistory?.items.find(
        (entry) =>
          entry.taskId === organizeTaskId &&
          entry.previewId === preview?.previewId &&
          entry.intentId === intentId &&
          entry.status === "completed" &&
          executableIds.some((id) => entry.unselectedItemIds.includes(id)),
      )
    : undefined;
  const enteringSubset =
    continuedSubset === null && subsetExecution !== undefined
      ? new Set(
          subsetExecution.unselectedItemIds.filter(
            (id) => executableIds.includes(id) && !admittedItemIds.has(id),
          ),
        )
      : null;
  if (
    enteringSubset !== null &&
    enteringSubset.size > 0 &&
    subsetExecution !== undefined
  ) {
    setContinuedSubset({
      completed: items.filter((item) =>
        subsetExecution.selectedItemIds.includes(item.itemId),
      ),
      remaining: enteringSubset,
    });
  }

  return {
    executionHistoryAvailable: executionHistory !== undefined,
    executionHistoryReading: executionHistoryQuery.isFetching,
    admittedItemIds,
    executableIds,
    items,
    continuedSubset,
    enteringSubset,
  };
}

interface ManualOrganizeSelectionOptions {
  readonly items: readonly ManualPreviewItemModel[];
  readonly executableIds: readonly string[];
  readonly excluded: ReadonlySet<string>;
  readonly admittedItemIds: ReadonlySet<string>;
  readonly continuedSubset: ContinuedSubset | null;
  readonly filesSettledDecisionFor: (
    item: ManualPreviewItemModel,
  ) => FilesSettledDecision | null;
  readonly refreshedSelection: readonly string[] | null;
}

export function selectManualOrganizeItems({
  items,
  executableIds,
  excluded,
  admittedItemIds,
  continuedSubset,
  filesSettledDecisionFor,
  refreshedSelection,
}: ManualOrganizeSelectionOptions): readonly string[] {
  /**
   * The entered selection is the exact executable candidates minus every
   * durable terminal result. A settled skip/ignore must never re-enter a
   * fresh confirmation even when an older readable summary still lists it.
   */
  const settledSelectionIds = new Set(
    items
      .filter((item) => filesSettledDecisionFor(item) !== null)
      .map((item) => item.itemId),
  );
  const reviewSelection = executableIds
    .filter(
      (itemId) => !excluded.has(itemId) && !settledSelectionIds.has(itemId),
    )
    // Already-admitted siblings are never part of a fresh confirmation: the
    // filter runs over the exact candidate list, so stale local state or a
    // reload can never re-submit a completed, failed or uncertain sibling.
    .filter(
      (itemId) =>
        !admittedItemIds.has(itemId) &&
        !continuedSubset?.completed.some((item) => item.itemId === itemId),
    );
  return refreshedSelection === null
    ? reviewSelection
    : refreshedSelection.filter((id) => reviewSelection.includes(id));
}
