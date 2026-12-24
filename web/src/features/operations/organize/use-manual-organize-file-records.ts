import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import type { OrganizePreviewModel } from "../../../entities/operations/organize";
import type { ManualPreviewItemModel } from "../../../entities/operations/preview";
import type { TaskItemRecoveryModel } from "../../../entities/operations/task-item-recovery";
import {
  filesSettledRecordsQueryOptions,
  taskItemRecoveryQueryOptions,
} from "../tasks/run-detail-query";

/** One exact decision result already read back for a Files overview row. */
export interface FilesSettledDecision {
  readonly taskItemId: string;
  readonly status: "skipped" | "ignored";
}

/**
 * One durable skipped/ignored TaskItem of this exact organize Task. A newer
 * exact summary may stop publishing a settled file, so this read is the only
 * evidence that keeps its result readable on the original overview.
 */
export interface FilesSettledRecord extends FilesSettledDecision {
  readonly storageId: string;
  readonly sourcePath: string;
  readonly resourceLibraryId: string | null;
  readonly filename: string;
}

export function filesSourceIdentity(
  storageId: string | null,
  sourcePath: string | null,
): string | null {
  if (storageId === null || storageId === "" || sourcePath === null) {
    return null;
  }
  const path = sourcePath.replace(/^\/+/, "");
  return path === "" ? null : `${storageId}\u0000${path}`;
}

function filesRecordFilename(sourcePath: string): string {
  const parts = sourcePath.split("/").filter((part) => part !== "");
  return parts.at(-1) ?? sourcePath;
}

/** The durable per-item recovery fact the Files overview may read back. */
export function taskItemSettledStatus(
  fact: TaskItemRecoveryModel | undefined,
): FilesSettledDecision["status"] | null {
  if (fact === undefined) return null;
  return fact.checkpoint.status === "skipped" ||
    fact.checkpoint.status === "ignored"
    ? fact.checkpoint.status
    : null;
}

interface ManualOrganizeFileRecordsOptions {
  readonly token: string | null;
  readonly filesHost: boolean;
  readonly preview: OrganizePreviewModel | undefined;
  readonly filesOrganizeTaskId: string | null;
  readonly readSettledRecords: boolean;
  readonly filesDecisionResults: Readonly<Record<string, FilesSettledDecision>>;
}

export function useManualOrganizeFileRecords({
  token,
  filesHost,
  preview,
  filesOrganizeTaskId,
  readSettledRecords,
  filesDecisionResults,
}: ManualOrganizeFileRecordsOptions) {
  /**
   * A plan item whose exact TaskItem is still readable is the only place the
   * overview may learn that a published problem ended (skipped or ignored) or
   * still owes this file a correction. It is bounded to these exact links and
   * is disabled outside the Files host.
   */
  const filesProblemItems = useMemo(() => {
    if (!filesHost || filesOrganizeTaskId === null) return [];
    return (preview?.items ?? []).flatMap((item) =>
      item.problemTaskItemId !== null
        ? [
            {
              itemId: item.itemId,
              taskItemId: item.problemTaskItemId,
            },
          ]
        : [],
    );
  }, [filesHost, filesOrganizeTaskId, preview]);
  const filesProblemReads = useQueries({
    queries: filesProblemItems.map((value) =>
      taskItemRecoveryQueryOptions(token, {
        taskId: filesOrganizeTaskId ?? "",
        itemId: value.taskItemId,
        runId: filesOrganizeTaskId ?? "",
        active: false,
      }),
    ),
  });
  const filesTaskItemFacts = new Map<string, TaskItemRecoveryModel>();
  filesProblemItems.forEach((value, index) => {
    const read = filesProblemReads[index]?.data;
    if (
      read?.ok === true &&
      read.model.taskId === filesOrganizeTaskId &&
      read.model.itemId === value.taskItemId
    ) {
      filesTaskItemFacts.set(value.itemId, read.model);
    }
  });
  /**
   * The same Task's durable skipped and ignored items for either review host.
   * Read only those two dispositions through the bounded run-items endpoint, so
   * a normal success or a technical failure never becomes an overview record.
   */
  const filesSettledRecordReads = useQueries({
    queries: (["skipped", "ignored"] as const).map((status) =>
      filesSettledRecordsQueryOptions(token, {
        runId: readSettledRecords ? (filesOrganizeTaskId ?? "") : "",
        status,
      }),
    ),
  });
  const filesSettledRecords: FilesSettledRecord[] = [];
  if (filesOrganizeTaskId !== null) {
    filesSettledRecordReads.forEach(({ data: read }) => {
      if (read?.ok !== true) return;
      if (
        read.model.taskId !== null &&
        read.model.taskId !== filesOrganizeTaskId
      )
        return;
      for (const item of read.model.items) {
        const settled = item.checkpoint?.status ?? item.status;
        if (settled !== "skipped" && settled !== "ignored") continue;
        filesSettledRecords.push({
          taskItemId: item.itemId,
          status: settled,
          storageId: item.storageId,
          sourcePath: item.sourcePath,
          resourceLibraryId: item.resourceLibraryId,
          filename: filesRecordFilename(item.sourcePath),
        });
      }
    });
  }
  const filesSettledRecordsUnreadable =
    filesHost &&
    filesOrganizeTaskId !== null &&
    filesSettledRecordReads.some(
      (read) => read.isError || read.data?.ok === false,
    );
  const filesSettledRecordsTruncated = filesSettledRecordReads.some(
    (read) =>
      read.data?.ok === true &&
      (read.data.model.truncated ||
        read.data.model.matchingTotal > read.data.model.items.length),
  );
  const filesSettledRecordsFetching = filesSettledRecordReads.some(
    (read) => read.isFetching,
  );
  const rereadFilesSettledRecords = () => {
    for (const read of filesSettledRecordReads) {
      void read.refetch({ cancelRefetch: false });
    }
  };
  const filesSettledDecisionFor = (
    item: ManualPreviewItemModel,
  ): FilesSettledDecision | null => {
    const local = filesDecisionResults[item.itemId];
    if (
      local !== undefined &&
      (item.problemTaskItemId === null ||
        local.taskItemId === item.problemTaskItemId)
    ) {
      // A skip/ignore ends the item without another analysis, so its newer
      // plan may stop publishing the problem TaskItem. The exact result read
      // for this durable item stays the same result on every later row.
      return local;
    }
    const fact = filesTaskItemFacts.get(item.itemId);
    const status = taskItemSettledStatus(fact);
    if (
      fact !== undefined &&
      status !== null &&
      (item.problemTaskItemId === null ||
        item.problemTaskItemId === fact.itemId)
    ) {
      return { taskItemId: fact.itemId, status };
    }
    // A later exact summary may stop publishing a settled file altogether.
    // Only the same Task's durable TaskItem remains then: the exact published
    // link first, otherwise the proven Storage identity of this source.
    const identity = filesSourceIdentity(item.sourceStorageId, item.sourcePath);
    const durable =
      item.problemTaskItemId === null
        ? undefined
        : filesSettledRecords.find(
            (record) => record.taskItemId === item.problemTaskItemId,
          );
    if (durable !== undefined) {
      return { taskItemId: durable.taskItemId, status: durable.status };
    }
    const sameSource =
      identity === null
        ? undefined
        : filesSettledRecords.find(
            (record) =>
              filesSourceIdentity(record.storageId, record.sourcePath) ===
              identity,
          );
    return sameSource === undefined
      ? null
      : { taskItemId: sameSource.taskItemId, status: sameSource.status };
  };

  const linkedSettlements = filesProblemItems.flatMap((value) => {
    const status = taskItemSettledStatus(filesTaskItemFacts.get(value.itemId));
    return status === null ? [] : [{ ...value, status }];
  });

  return {
    filesTaskItemFacts,
    filesSettledRecords,
    filesSettledRecordsUnreadable,
    filesSettledRecordsTruncated,
    filesSettledRecordsFetching,
    rereadFilesSettledRecords,
    filesSettledDecisionFor,
    linkedSettlements,
  };
}
