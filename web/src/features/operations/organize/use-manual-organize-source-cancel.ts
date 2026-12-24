import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { mutateLifecycle } from "../../../shared/api/task-api";
import {
  runInventoryQueryKey,
  runOverviewQueryKey,
  runOverviewQueryOptions,
} from "../tasks/run-query";

interface ManualOrganizeSourceCancelOptions {
  readonly token: string | null;
  readonly taskId: string | null;
  readonly setResult: (result: string | null) => void;
  readonly onRecorded: () => void;
}

export function useManualOrganizeSourceCancel({
  token,
  taskId,
  setResult,
  onRecorded,
}: ManualOrganizeSourceCancelOptions) {
  const queryClient = useQueryClient();
  const [sourceCancelNeedsRead, setSourceCancelNeedsRead] = useState(false);
  const sourceCancelMutation = useMutation({
    mutationFn: async ({
      taskId,
      readOnly,
    }: {
      taskId: string;
      readOnly: boolean;
    }) => {
      const read = await queryClient.fetchQuery({
        ...runOverviewQueryOptions(token, taskId),
        staleTime: 0,
      });
      const run = read.ok ? read.model : null;
      if (run?.taskId !== taskId) return "unreadable";
      const lifecycle = run.lifecycle;
      if (lifecycle?.terminal || lifecycle?.cancellationRequested)
        return "recorded";
      if (
        !lifecycle?.actions.some(
          (action) => action.action === "cancel" && action.available,
        )
      )
        return "denied";
      if (readOnly) return "not_recorded";
      const outcome = await mutateLifecycle(token, {
        objectType: "task",
        objectId: taskId,
        action: "cancel",
        expectedVersion: lifecycle.version,
      });
      if (outcome.ok) return "recorded";
      return outcome.status === 0 ||
        outcome.status >= 500 ||
        outcome.code === "malformed_response"
        ? "unreadable"
        : "denied";
    },
    retry: false,
    onMutate: () => setResult(null),
    onSuccess: (outcome, { taskId }) => {
      if (outcome === "recorded") {
        void queryClient.invalidateQueries({
          queryKey: [runInventoryQueryKey],
        });
        void queryClient.invalidateQueries({
          queryKey: [runOverviewQueryKey, taskId],
        });
        onRecorded();
        return;
      }
      if (outcome === "unreadable") {
        setSourceCancelNeedsRead(true);
        setResult(
          "暂时无法确认原任务是否已取消。请先核对原任务，不会自动重发取消。",
        );
        return;
      }
      setSourceCancelNeedsRead(false);
      setResult(
        outcome === "not_recorded"
          ? "原任务尚未取消。可再次明确取消后返回文件页。"
          : "当前无法取消原任务。请检查任务状态和权限后再试。",
      );
    },
    onError: () => {
      setSourceCancelNeedsRead(true);
      setResult("暂时无法读取原任务的取消状态。请先核对，不会自动重发取消。");
    },
  });
  return {
    sourceCancelNeedsRead,
    sourceCancelPending: sourceCancelMutation.isPending,
    cancelSourceTask: () => {
      if (taskId !== null)
        sourceCancelMutation.mutate({
          taskId,
          readOnly: sourceCancelNeedsRead,
        });
    },
  };
}
