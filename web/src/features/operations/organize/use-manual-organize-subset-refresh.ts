import { useMutation, type UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import type { OrganizeDiscoveryModel } from "../../../entities/operations/discovery";
import type { OrganizePreviewModel } from "../../../entities/operations/organize";
import {
  requestOrganizeDiscoveryAnalysis,
  type OrganizeDiscoveryReadResult,
} from "../../../shared/api/files-organize-api";
import type { OrganizePreviewRead } from "../../../shared/api/organize-api";

interface ManualOrganizeSubsetRefreshOptions {
  readonly token: string | null;
  readonly preparation: OrganizeDiscoveryModel | undefined;
  readonly preparationQuery: Pick<
    UseQueryResult<OrganizeDiscoveryReadResult>,
    "data" | "isError" | "refetch"
  >;
  readonly previewQuery: Pick<
    UseQueryResult<OrganizePreviewRead>,
    "data" | "isError" | "refetch"
  >;
  readonly summaryPreviewId: string;
  readonly readPreview: OrganizePreviewModel | undefined;
}

export function useManualOrganizeSubsetRefresh({
  token,
  preparation,
  preparationQuery,
  previewQuery,
  summaryPreviewId,
  readPreview,
}: ManualOrganizeSubsetRefreshOptions) {
  const [subsetRefresh, setSubsetRefresh] = useState<{
    readonly from: OrganizePreviewModel;
    readonly preparation: OrganizeDiscoveryModel;
    readonly selected: readonly string[];
    readonly phase: "reading" | "awaiting" | "unreadable" | "refused";
    readonly accepted?: boolean;
  } | null>(null);
  const subsetRefreshPending =
    subsetRefresh !== null &&
    (readPreview === undefined ||
      readPreview.previewId === subsetRefresh.from.previewId ||
      readPreview.previewId !== preparation?.previewId);

  const readSubsetRefresh = async (
    baseline: OrganizeDiscoveryModel,
    accepted: boolean,
  ) => {
    const read = await preparationQuery.refetch();
    const now =
      read.data?.ok === true && !read.isError ? read.data.model : null;
    setSubsetRefresh((state) => {
      if (state === null || state.preparation !== baseline) return state;
      return {
        ...state,
        accepted,
        phase:
          now === null
            ? "unreadable"
            : !accepted &&
                now.version === baseline.version &&
                now.status === baseline.status &&
                now.previewId === baseline.previewId
              ? "refused"
              : "awaiting",
      };
    });
    if (
      now !== null &&
      now.previewId === summaryPreviewId &&
      now.previewId !== baseline.previewId
    ) {
      void previewQuery.refetch({ cancelRefetch: false });
    }
  };
  const refreshSubsetMutation = useMutation({
    mutationFn: (baseline: OrganizeDiscoveryModel) =>
      requestOrganizeDiscoveryAnalysis(token, {
        discoveryId: baseline.discoveryId,
        expectedVersion: baseline.version,
      }),
    retry: false,
    onSuccess: (response, baseline) => readSubsetRefresh(baseline, response.ok),
    onError: (_error, baseline) => readSubsetRefresh(baseline, false),
  });
  const subsetReadFailed =
    subsetRefreshPending &&
    (subsetRefresh?.phase === "unreadable" ||
      preparationQuery.isError ||
      preparationQuery.data?.ok === false ||
      previewQuery.isError ||
      previewQuery.data?.ok === false);
  const subsetRefused =
    subsetRefreshPending && subsetRefresh?.phase === "refused";
  const subsetAnalysisStopped =
    subsetRefreshPending && preparation?.status === "failed";
  const subsetRefreshCopy = subsetReadFailed
    ? "暂时无法读取同一任务的新方案。当前不会确认或重发，重新读取方案后再继续。"
    : subsetRefused
      ? "本次分析未受理，文件没有变更。可重新更新剩余文件的方案。"
      : subsetAnalysisStopped
        ? "新方案未生成，本次没有提交整理。关闭后可在原任务中核对原因。"
        : "正在更新剩余文件的方案；已整理的文件不会再次执行。";

  const refreshSubset = (
    preview: OrganizePreviewModel | undefined,
    activeSelection: readonly string[],
  ) => {
    if (
      preview === undefined ||
      preparation === undefined ||
      refreshSubsetMutation.isPending
    )
      return;
    setSubsetRefresh({
      from: preview,
      preparation,
      selected: [...activeSelection],
      phase: "reading",
    });
    refreshSubsetMutation.mutate(preparation);
  };

  const subsetRefreshPolling =
    subsetRefreshPending &&
    subsetRefresh?.phase === "awaiting" &&
    preparation?.previewId === subsetRefresh.from.previewId &&
    !subsetAnalysisStopped &&
    !subsetReadFailed;

  const retrySubsetRead = () => {
    if (subsetRefresh !== null) {
      void readSubsetRefresh(
        subsetRefresh.preparation,
        subsetRefresh.accepted === true,
      );
    }
  };

  return {
    session: subsetRefresh,
    pending: subsetRefreshPending,
    readFailed: subsetReadFailed,
    refused: subsetRefused,
    analysisStopped: subsetAnalysisStopped,
    notice: subsetRefreshCopy,
    polling: subsetRefreshPolling,
    refreshing: refreshSubsetMutation.isPending,
    refresh: refreshSubset,
    retryRead: retrySubsetRead,
    clear: () => setSubsetRefresh(null),
  };
}
