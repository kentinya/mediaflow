import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthToken } from "../../../shared/api/auth-context";
import {
  organizeDiscoveryQueryKey,
  organizeDiscoveryQueryOptions,
} from "../organize/discovery-query";
import { usePrincipalIdentity } from "../principal-identity-query";
import {
  runItemEvidenceQueryKey,
  runItemsQueryKey,
  taskItemRecoveryQueryKey,
  taskItemRecoveryQueryOptions,
} from "./run-detail-query";
import { runOverviewQueryKey, runOverviewQueryOptions } from "./run-query";
import {
  useTaskItemRecoverySession,
  type TaskItemRecoveryPendingAction,
} from "./task-item-recovery-session";
import type { TaskItemRecoveryPanelProps } from "./task-item-recovery-panel-types";

export function recoveryOutcomeMessage(code: string, status: number): string {
  if (code === "stale_checkpoint" || code === "decision_changed") {
    return "条目已变化。先重新读取当前证据，再决定下一步。";
  }
  if (code === "capacity_full" || code === "queue_full") {
    return "共享队列已满：已保存的决定、当前摘要和结果都保留，未登记自动继续。等待其他整理结束或进入人工等待后，再次点击“保存并重新分析”只补做分析。 ";
  }
  if (code === "continuation_exists") {
    return "此条目已有持久化续作。先读取该续作的状态，不要提交第二份。";
  }
  if (status === 403) return "当前账号没有执行此项审核或恢复操作的权限。";
  if (status === 404)
    return "原条目或关联决策已不可用，请返回运行列表重新打开。";
  if (status === 0)
    return "请求响应未送达，暂时无法判断操作是否已保存。请重新读取条目状态。";
  if (status >= 500 || code === "malformed_response") {
    return "服务响应无法确认操作结果。请重新读取条目状态后再继续。";
  }
  return "操作未完成。查看条目当前状态和下一步说明后再提交。";
}

export function isUnknownRecoveryOutcome(
  status: number,
  code: string,
): boolean {
  return status === 0 || status >= 500 || code === "malformed_response";
}

export function useTaskItemRecovery({
  taskId,
  itemId,
  runId,
  active,
}: Pick<TaskItemRecoveryPanelProps, "taskId" | "itemId" | "runId" | "active">) {
  const token = useAuthToken();
  const queryClient = useQueryClient();
  const query = useQuery(
    taskItemRecoveryQueryOptions(token, { taskId, itemId, runId, active }),
  );
  // The request lifecycle belongs to the exact principal/run/Task/item and is
  // preserved by the landing while this card is closed.  A reopened panel sees
  // the same in-flight request or unresolved reconciliation instead of a fresh
  // form that could submit the command again.
  const recoverySession = useTaskItemRecoverySession({
    token,
    runId,
    taskId,
    itemId,
  });
  const updateRecoverySession = recoverySession.update;
  // The retained confirmation request is scoped to the backend-authenticated
  // principal, not the in-memory token: a reload or re-auth rebuilds this
  // panel and the session store, and the original request must still be
  // readable from the same subject, run, Task and item.
  const principalIdentity = usePrincipalIdentity();
  // This read supplies the linked Files discovery, when the Task owns one.
  // A discovery-free kernel Task uses the recovery detail's bounded scheduling
  // projection below; the whole-Task flow status is never admission proof.
  const runOverviewQuery = useQuery(runOverviewQueryOptions(token, runId));
  const linkedDiscoveryId =
    runOverviewQuery.data?.ok === true
      ? (runOverviewQuery.data.model.filesPreparation?.discoveryId ?? null)
      : null;
  const linkedDiscoveryQuery = useQuery(
    organizeDiscoveryQueryOptions(
      token,
      linkedDiscoveryId ?? "",
      linkedDiscoveryId !== null,
    ),
  );
  const refreshReads = async () => {
    await Promise.all([
      query.refetch({ cancelRefetch: false }),
      runOverviewQuery.refetch(),
      linkedDiscoveryId !== null
        ? linkedDiscoveryQuery.refetch()
        : Promise.resolve(),
    ]);
  };
  const beginAction = (
    action: TaskItemRecoveryPendingAction,
    message: string | null = null,
  ) =>
    updateRecoverySession({
      busy: true,
      pendingAction: action,
      message,
    });
  const finishAction = () =>
    updateRecoverySession({ busy: false, pendingAction: null });
  const model = query.data?.ok === true ? query.data.model : null;
  const checkpoint = model?.checkpoint ?? null;
  const decision = model?.decision ?? null;
  const permitted = new Set(checkpoint?.permittedActionIds ?? []);
  const refreshLinkedReads = (includeRecovery = true) => {
    if (includeRecovery) {
      void queryClient.invalidateQueries({
        queryKey: [taskItemRecoveryQueryKey, taskId, itemId],
      });
    }
    void queryClient.invalidateQueries({
      queryKey: [runItemEvidenceQueryKey, runId, itemId],
    });
    void queryClient.invalidateQueries({ queryKey: [runItemsQueryKey, runId] });
    void queryClient.invalidateQueries({
      queryKey: [runOverviewQueryKey, runId],
    });
    if (linkedDiscoveryId !== null) {
      void queryClient.invalidateQueries({
        queryKey: [organizeDiscoveryQueryKey, linkedDiscoveryId],
      });
    }
  };

  const reportUnknown = async (code: string, status: number) => {
    updateRecoverySession({
      repeatLocked: isUnknownRecoveryOutcome(status, code),
      message: recoveryOutcomeMessage(code, status),
    });
  };

  return {
    token,
    runId,
    taskId,
    itemId,
    queryClient,
    query,
    state: recoverySession.state,
    updateRecoverySession,
    principalIdentity,
    runOverviewQuery,
    linkedDiscoveryId,
    linkedDiscoveryQuery,
    refreshReads,
    beginAction,
    finishAction,
    model,
    checkpoint,
    decision,
    permitted,
    refreshLinkedReads,
    reportUnknown,
  };
}
