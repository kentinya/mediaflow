import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MediaLibraryRemovalPreviewModel } from "../../entities/library/media-library";
import type { ApiMutationFailureDetails } from "../../shared/api/api-mutation";
import {
  fetchMediaLibraryRemovalPreview,
  removeMediaLibrary,
} from "../../shared/api/library-configuration-api";
import { DeleteMediaLibraryDialog } from "./DeleteMediaLibraryDialog";
import { MEDIA_LIBRARY_LIST_QUERY_KEY } from "./media-library-query";
import { SYSTEM_STATUS_QUERY_KEY } from "./system-status-query";

/**
 * Maps a MediaLibrary removal failure code to a single action-oriented,
 * secret-free message.  The `active_winner_preserved` durable state is
 * explained first, then the removal-specific `media_library_*` family.
 */
export function mediaLibraryRemovalFailureMessage(
  code: string,
  details?: ApiMutationFailureDetails,
): string {
  if (details?.durableState === "active_winner_preserved") {
    return "Active 已被其他变更替换，本次移除未执行；当前获胜的 Active 仍为权威。状态已刷新，请检查后重试。";
  }
  switch (code) {
    case "configuration_object_referenced":
      return "该媒体库仍被识别配置引用。请在配置工具更新引用后再移除。";
    case "media_library_removal_stale":
      return "移除确认已过期：Active 配置在预览后发生了变化，本次移除未执行；请重新获取预览并再次确认。";
    case "media_library_disabled":
      return "所选媒体库已停用，不能移除；请刷新后选择已启用的媒体库。";
    case "media_library_not_found":
      return "所选媒体库不在当前 Active 配置中，可能已被移除或停用；请刷新后重试。";
    case "forbidden":
      return "当前账号没有移除媒体库所需权限，请切换有权限的账号。";
    case "configuration_conflict":
    case "configuration_version_conflict":
      return "Active 配置已被其他变更替换，本次移除未执行；请刷新后重试。";
    case "media_library_validation_failed":
    case "media_library_storage_check_failed":
    case "media_library_strategy_test_failed":
    case "media_library_destination_check_failed":
    case "media_library_evidence_failed":
      return "移除未发布：移除该媒体库后的配置未通过完整校验；原 Active 仍在使用，Storage 未被修改。";
    case "media_library_runtime_failed":
    case "media_library_persistence_failed":
    case "configuration_unavailable":
      return "移除未发布：配置服务暂不可用；原 Active 仍在使用，请稍后重试。";
    default:
      return "移除未执行，配置与 Storage 均未被修改；请刷新状态后重试。";
  }
}

export function useMediaLibraryRemoval({
  token,
  cancelDirectorySwitch,
  onRemoved,
}: {
  readonly token: string | null;
  readonly cancelDirectorySwitch: () => void;
  readonly onRemoved: () => void;
}) {
  const queryClient = useQueryClient();
  const [removalDialogId, setRemovalDialogId] = useState<string | null>(null);
  const [removalError, setRemovalError] = useState<string | null>(null);

  const requestRemoval = (id: string) => {
    cancelDirectorySwitch();
    setRemovalError(null);
    setRemovalDialogId(id);
  };

  // The removal preview is read against the exact Active revision; the
  // confirmation binds that same revision/version/digest and library id, so a
  // stale snapshot can never authorize a removal of a different Active.
  const removalPreviewQuery = useQuery({
    queryKey: ["media-library-removal", removalDialogId],
    queryFn: () => {
      if (removalDialogId === null) throw new Error("unreachable");
      return fetchMediaLibraryRemovalPreview(token, removalDialogId);
    },
    enabled: removalDialogId !== null && token !== null,
    retry: false,
  });
  const removalPreview: MediaLibraryRemovalPreviewModel | null =
    removalPreviewQuery.data !== undefined && removalPreviewQuery.data.ok
      ? removalPreviewQuery.data.model
      : null;

  // Confirmed removal deletes only the MediaLibrary configuration, never files.
  // An unknown transport outcome is not auto-retried; a stale/conflict result
  // re-reads the preview so the operator confirms against the current Active.
  const removalMutation = useMutation({
    mutationFn: (input: {
      readonly id: string;
      readonly expected: {
        readonly revisionId: string;
        readonly version: number;
        readonly digest: string;
        readonly libraryId: string;
      };
    }) => removeMediaLibrary(token, input.id, input.expected),
    retry: false,
    onSuccess: (result) => {
      if (!result.ok) {
        setRemovalError(
          mediaLibraryRemovalFailureMessage(result.code, result.details),
        );
        if (
          result.code === "media_library_removal_stale" ||
          result.code === "configuration_conflict" ||
          result.code === "configuration_version_conflict"
        ) {
          void queryClient.invalidateQueries({
            queryKey: ["media-library-removal", removalDialogId],
          });
        }
        if (result.status >= 500 || result.code === "transport_unavailable") {
          void queryClient.invalidateQueries({
            queryKey: MEDIA_LIBRARY_LIST_QUERY_KEY,
          });
          void queryClient.invalidateQueries({
            queryKey: SYSTEM_STATUS_QUERY_KEY,
          });
        }
        return;
      }
      setRemovalError(null);
      setRemovalDialogId(null);
      onRemoved();
      void queryClient.invalidateQueries({
        queryKey: MEDIA_LIBRARY_LIST_QUERY_KEY,
      });
      void queryClient.invalidateQueries({ queryKey: SYSTEM_STATUS_QUERY_KEY });
    },
    onError: () => {
      setRemovalError(
        "移除结果未知，未自动重试；该媒体库配置可能仍然存在。请刷新 Active 状态后核查。",
      );
      void queryClient.invalidateQueries({
        queryKey: MEDIA_LIBRARY_LIST_QUERY_KEY,
      });
    },
  });

  const removalDialog =
    removalDialogId !== null ? (
      <DeleteMediaLibraryDialog
        preview={removalPreview}
        loading={removalPreviewQuery.isFetching}
        mismatched={
          removalPreview !== null &&
          removalPreview.mediaLibrary.id !== removalDialogId
        }
        error={
          removalError ??
          (removalPreviewQuery.data !== undefined &&
          !removalPreviewQuery.data.ok
            ? mediaLibraryRemovalFailureMessage(
                removalPreviewQuery.data.code,
                removalPreviewQuery.data.details,
              )
            : null)
        }
        removing={removalMutation.isPending}
        onCancel={() => {
          setRemovalError(null);
          setRemovalDialogId(null);
        }}
        onRefreshPreview={() => {
          setRemovalError(null);
          void removalPreviewQuery.refetch();
        }}
        onConfirm={() => {
          setRemovalError(null);
          if (removalPreview === null || removalDialogId === null) return;
          removalMutation.mutate({
            id: removalDialogId,
            expected: {
              revisionId: removalPreview.active.revisionId,
              version: removalPreview.active.version,
              digest: removalPreview.active.digest,
              libraryId: removalDialogId,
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
