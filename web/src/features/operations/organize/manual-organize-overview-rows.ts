import type { ManualPreviewItemModel } from "../../../entities/operations/preview";
import { previewItemTechnicalStage } from "./manual-organize-review-text";
import {
  filesSourceIdentity,
  type FilesSettledDecision,
  type FilesSettledRecord,
} from "./use-manual-organize-file-records";

export type OrganizeOverviewStatus =
  "pending" | "ready" | "included" | "recorded";

/** One overview row, backed by the current plan, its record, or both. */
export interface FilesOverviewRow {
  readonly item: ManualPreviewItemModel | null;
  readonly record: FilesSettledRecord | null;
  readonly settled: FilesSettledDecision | null;
  readonly status: OrganizeOverviewStatus;
  /** The stable row identity used for focus and merge checks. */
  readonly key: string;
}

function overviewStatusFor(
  item: ManualPreviewItemModel,
  executableIds: readonly string[],
  admittedItemIds: ReadonlySet<string>,
  excluded: ReadonlySet<string>,
  settled: FilesSettledDecision | null,
): OrganizeOverviewStatus {
  if (admittedItemIds.has(item.itemId)) return "recorded";
  if (settled !== null) return "recorded";
  if (item.capabilities?.verdict === "capability_gap") return "recorded";
  if (previewItemTechnicalStage(item) === "metadata") return "recorded";
  if (!item.current || !executableIds.includes(item.itemId)) return "pending";
  return excluded.has(item.itemId) ? "ready" : "included";
}

interface ManualOrganizeOverviewRowsOptions {
  readonly items: readonly ManualPreviewItemModel[];
  readonly executableIds: readonly string[];
  readonly admittedItemIds: ReadonlySet<string>;
  readonly excluded: ReadonlySet<string>;
  readonly filesSettledRecords: readonly FilesSettledRecord[];
  readonly filesSettledDecisionFor: (
    item: ManualPreviewItemModel,
  ) => FilesSettledDecision | null;
}

/**
 * The one Files overview projection: the counts, row groups, footer and
 * batch omission all read these exact rows and their settled results.
 *
 * A current plan row and a durable record of the same proven file identity
 * are one row: the record updates that row in place. A record whose file no
 * longer appears in any newer plan stays as its own read-only row, so a
 * skipped or ignored result never disappears from the original overview.
 */
export function getManualOrganizeOverviewRows({
  items,
  executableIds,
  admittedItemIds,
  excluded,
  filesSettledRecords,
  filesSettledDecisionFor,
}: ManualOrganizeOverviewRowsOptions) {
  const planOverviewRows: FilesOverviewRow[] = items.map((item) => {
    const settled = filesSettledDecisionFor(item);
    return {
      item,
      record: null,
      settled,
      status: overviewStatusFor(
        item,
        executableIds,
        admittedItemIds,
        excluded,
        settled,
      ),
      key: item.itemId,
    };
  });
  const planOverviewTaskItemIds = new Set(
    items
      .map((item) => item.problemTaskItemId)
      .filter((value): value is string => value !== null),
  );
  const planOverviewIdentities = new Set(
    items
      .map((item) => filesSourceIdentity(item.sourceStorageId, item.sourcePath))
      .filter((value): value is string => value !== null),
  );
  const recordOnlyOverviewRows: FilesOverviewRow[] = filesSettledRecords
    .filter((record) => {
      if (planOverviewTaskItemIds.has(record.taskItemId)) return false;
      const identity = filesSourceIdentity(record.storageId, record.sourcePath);
      return identity === null || !planOverviewIdentities.has(identity);
    })
    .map((record) => ({
      item: null,
      record,
      settled: { taskItemId: record.taskItemId, status: record.status },
      status: "recorded" as const,
      key: `record:${record.taskItemId}`,
    }));
  const filesOverviewRows: FilesOverviewRow[] = [
    ...planOverviewRows,
    ...recordOnlyOverviewRows,
  ];
  const hasCapabilityRefusal = filesOverviewRows.some(
    (row) => row.item?.capabilities?.verdict === "capability_gap",
  );
  const hasMetadataFailure = filesOverviewRows.some(
    (row) =>
      row.item !== null && previewItemTechnicalStage(row.item) === "metadata",
  );
  const allRowsHaveFinalResults =
    filesOverviewRows.length > 0 &&
    filesOverviewRows.every(
      (row) =>
        row.settled !== null ||
        row.item?.capabilities?.verdict === "capability_gap" ||
        (row.item !== null &&
          previewItemTechnicalStage(row.item) === "metadata"),
    );
  const readyCount = filesOverviewRows.filter(
    (row) => row.status === "ready" || row.status === "included",
  ).length;
  /**
   * The exact rows that still need one operator decision. A settled skip or
   * ignore is never counted here: its TaskItem already ended, even if the
   * persisted plan has not been re-analysed yet.
   */
  const livePendingCount = filesOverviewRows.filter(
    (row) => row.status === "pending" && row.settled === null,
  ).length;
  const staleSettledCount = filesOverviewRows.filter(
    (row) => row.item !== null && !row.item.current && row.settled !== null,
  ).length;
  const staleLiveCount = filesOverviewRows.filter(
    (row) => row.item !== null && !row.item.current && row.settled === null,
  ).length;

  return {
    rows: filesOverviewRows,
    hasCapabilityRefusal,
    hasMetadataFailure,
    allRowsHaveFinalResults,
    readyCount,
    livePendingCount,
    staleSettledCount,
    staleLiveCount,
  };
}
