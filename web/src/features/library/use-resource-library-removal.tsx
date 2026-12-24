import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { RemovalPreviewModel } from "../../entities/library/resource-library-removal";
import {
  fetchResourceLibraryRemovalPreview,
  removeResourceLibrary,
} from "../../shared/api/library-configuration-api";
import type { ApiMutationFailureDetails } from "../../shared/api/api-mutation";
import { DeleteResourceLibraryDialog } from "./DeleteResourceLibraryDialog";
import { STORAGE_FILES_QUERY_KEY } from "./storage-files-query";
import { SYSTEM_STATUS_QUERY_KEY } from "./system-status-query";

export function removalFailureMessage(
  code: string,
  details?: ApiMutationFailureDetails,
): string {
  if (details?.durableState === "active_winner_preserved") {
    return "Active 已被其他变更替换，本次删除未执行；当前获胜的 Active 仍为权威。状态已刷新，请检查后重试。";
  }
  switch (code) {
    case "configuration_object_referenced":
      return "该资源库仍被整理规则或自动化任务引用，不能删除；请先处理这些引用后再删除。";
    case "resource_library_removal_stale":
      return "删除确认已过期：Active 配置在预览后发生了变化，本次删除未执行；请重新获取预览并再次确认。";
    case "resource_library_disabled":
      return "所选资源库已停用，不能删除；请刷新后选择已启用的资源库。";
    case "resource_library_not_found":
      return "所选资源库不在当前 Active 配置中，可能已被删除或停用；请刷新后重试。";
    case "forbidden":
      return "当前账号没有删除资源库所需权限，请切换有权限的账号。";
    case "configuration_conflict":
    case "configuration_version_conflict":
      return "Active 配置已被其他变更替换，本次删除未执行；请刷新后重试。";
    case "resource_library_validation_failed":
    case "resource_library_storage_check_failed":
    case "resource_library_strategy_test_failed":
    case "resource_library_destination_check_failed":
    case "resource_library_evidence_failed":
      return "删除未发布：移除该资源库后的配置未通过完整校验；原 Active 仍在使用，Storage 未被修改。";
    case "resource_library_runtime_failed":
    case "resource_library_persistence_failed":
    case "configuration_unavailable":
      return "删除未发布：配置服务暂不可用；原 Active 仍在使用，请稍后重试。";
    default:
      return "删除未执行，配置与 Storage 均未被修改；请刷新状态后重试。";
  }
}

export function useResourceLibraryRemoval({
  token,
  cancelDirectorySwitch,
  onRemoved,
}: {
  readonly token: string | null;
  readonly cancelDirectorySwitch: () => void;
  readonly onRemoved: () => void;
}) {
  const queryClient = useQueryClient();
  const [removalTargetId, setRemovalTargetId] = useState<string | null>(null);
  const [removalError, setRemovalError] = useState<string | null>(null);
  const removalPreviewQuery = useQuery({
    queryKey: ["resource-library-removal", removalTargetId],
    queryFn: () => {
      if (removalTargetId === null) throw new Error("unreachable");
      return fetchResourceLibraryRemovalPreview(token, removalTargetId);
    },
    enabled: removalTargetId !== null && token !== null,
    retry: false,
  });
  const removalPreview: RemovalPreviewModel | null =
    removalPreviewQuery.data !== undefined && removalPreviewQuery.data.ok
      ? removalPreviewQuery.data.model
      : null;

  const removalMutation = useMutation({
    mutationFn: (input: {
      readonly id: string;
      readonly expected: {
        readonly revisionId: string;
        readonly version: number;
        readonly digest: string;
        readonly libraryId: string;
      };
    }) => removeResourceLibrary(token, input.id, input.expected),
    retry: false,
    onSuccess: (result) => {
      if (!result.ok) {
        setRemovalError(removalFailureMessage(result.code, result.details));
        if (
          result.code === "resource_library_removal_stale" ||
          result.code === "configuration_conflict" ||
          result.code === "configuration_version_conflict"
        ) {
          // The confirmation context stays open; re-read the preview from the
          // new Active so the operator can re-review and confirm again.
          void queryClient.invalidateQueries({
            queryKey: ["resource-library-removal", removalTargetId],
          });
        }
        if (result.status >= 500 || result.code === "transport_unavailable") {
          void queryClient.invalidateQueries({
            queryKey: SYSTEM_STATUS_QUERY_KEY,
          });
        }
        return;
      }
      setRemovalError(null);
      setRemovalTargetId(null);
      onRemoved();
      void queryClient.invalidateQueries({ queryKey: SYSTEM_STATUS_QUERY_KEY });
      void queryClient.invalidateQueries({
        queryKey: [STORAGE_FILES_QUERY_KEY],
      });
    },
    onError: () => {
      setRemovalError(
        "删除结果未知，未自动重试；该资源库配置可能仍存在。请刷新 Active 状态后核查。",
      );
      void queryClient.invalidateQueries({ queryKey: SYSTEM_STATUS_QUERY_KEY });
    },
  });

  const requestRemoval = (id: string) => {
    cancelDirectorySwitch();
    setRemovalError(null);
    setRemovalTargetId(id);
  };

  const removalDialog =
    removalTargetId !== null ? (
      <DeleteResourceLibraryDialog
        preview={removalPreview}
        loading={removalPreviewQuery.isFetching}
        mismatched={
          removalPreview !== null &&
          removalPreview.resourceLibrary.id !== removalTargetId
        }
        error={
          removalError ??
          (removalPreviewQuery.data !== undefined &&
          !removalPreviewQuery.data.ok
            ? removalFailureMessage(
                removalPreviewQuery.data.code,
                removalPreviewQuery.data.details,
              )
            : null)
        }
        removing={removalMutation.isPending}
        onCancel={() => {
          setRemovalError(null);
          setRemovalTargetId(null);
        }}
        onRefreshPreview={() => {
          setRemovalError(null);
          void removalPreviewQuery.refetch();
        }}
        onConfirm={() => {
          setRemovalError(null);
          if (removalPreview === null) return;
          removalMutation.mutate({
            id: removalTargetId,
            expected: {
              revisionId: removalPreview.active.revisionId,
              version: removalPreview.active.version,
              digest: removalPreview.active.digest,
              libraryId: removalTargetId,
            },
          });
        }}
      />
    ) : null;

  return {
    requestRemoval,
    removalBusy: removalMutation.isPending,
    removalDialog,
  };
}
