import type { ComponentProps, ReactNode } from "react";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { RecoveryDecisionForm } from "./RecoveryDecisionForm";
import type { useTaskItemRecovery } from "./use-task-item-recovery";
import { PENDING_ACTION_LABELS } from "./RecoveryRequestStatus";

export function RecoveryDecisionView({
  recovery,
  filesDecision,
  ownsDecision,
  analysisVisible,
  decisionRequestMessage,
  decisionRequestStatus,
  confirmationStatusText,
  formProps,
  savedDecisionPanel,
  recoveryReadback,
}: {
  readonly recovery: ReturnType<typeof useTaskItemRecovery>;
  readonly filesDecision: boolean;
  readonly ownsDecision: boolean;
  readonly analysisVisible: boolean;
  readonly decisionRequestMessage: string | null;
  readonly decisionRequestStatus: ReactNode;
  readonly confirmationStatusText: string | null;
  readonly formProps: ComponentProps<typeof RecoveryDecisionForm> | null;
  readonly savedDecisionPanel: ReactNode;
  readonly recoveryReadback: ReactNode;
}) {
  const {
    query,
    decision,
    state: {
      busy,
      pendingAction,
      message,
      repeatLocked,
      submittedConfirmation,
    },
  } = recovery;
  // The organizer already owns the "当前状态" section heading. The native
  // decision form is that section's content, not a second nested card with
  // its own header and refresh toolbar.
  return (
    <>
      {query.isLoading && (
        <p className="mf-dashboard-meta" role="status">
          正在读取当前文件的合法决定…
        </p>
      )}
      {query.isError && (
        <StatusBanner variant="error" title="无法读取当前文件的决定">
          <p>
            尚未获得可保存的选择，没有保存或执行任何操作。请重新读取该条目后再继续。
          </p>
          <button
            type="button"
            className="mf-button mf-button-secondary"
            disabled={query.isFetching}
            onClick={() => query.refetch({ cancelRefetch: false })}
          >
            {query.isFetching ? "正在重新读取…" : "重新读取当前文件的决定"}
          </button>
        </StatusBanner>
      )}
      {busy &&
        pendingAction !== null &&
        !analysisVisible &&
        decisionRequestMessage === null && (
          <StatusBanner variant="info" title="操作请求仍在进行">
            <p>
              “{PENDING_ACTION_LABELS[pendingAction] ?? pendingAction}
              ”请求尚未返回；结果返回前不会重复提交，保存也不会执行整理。
            </p>
          </StatusBanner>
        )}
      {decisionRequestStatus}
      {message &&
        message !== "决定未保存，未请求分析" &&
        submittedConfirmation === null &&
        decisionRequestMessage === null &&
        !(
          filesDecision &&
          decision !== null &&
          message.startsWith("选择已保存")
        ) &&
        !analysisVisible && (
          <StatusBanner
            variant={repeatLocked ? "warning" : "info"}
            title="决定与重新分析状态"
          >
            <p>{message}</p>
          </StatusBanner>
        )}
      {confirmationStatusText !== null && (
        <p className="mf-dashboard-meta" role="status">
          {confirmationStatusText}
        </p>
      )}
      {ownsDecision && formProps !== null && (
        <RecoveryDecisionForm {...formProps} />
      )}
      {message === "决定未保存，未请求分析" && (
        <StatusBanner
          variant="warning"
          title={message}
          className="mf-operations-inline-notice"
        >
          <p>输入和当前文件位置已保留。</p>
        </StatusBanner>
      )}
      {ownsDecision &&
        decision === null &&
        (savedDecisionPanel ?? (
          <p className="mf-dashboard-meta">
            此文件当前没有可保存的审核决定；请按上方当前问题与下一步处理。
            这里不会重新提交整理，也不会执行任何文件操作。
          </p>
        ))}
      {recoveryReadback}
    </>
  );
}
