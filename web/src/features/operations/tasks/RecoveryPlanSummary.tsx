import { SamePagePlanSummary } from "./SamePagePlanSummary";
import type { useTaskItemRecovery } from "./use-task-item-recovery";
import type { useTaskItemRecoveryConfirmation } from "./use-task-item-recovery-confirmation";

interface RecoveryPlanProps {
  readonly recovery: ReturnType<typeof useTaskItemRecovery>;
  readonly confirmation: ReturnType<typeof useTaskItemRecoveryConfirmation>;
  readonly hostedDiagnostics: boolean;
}

export function RecoveryPlanSummary({
  recovery,
  confirmation,
  hostedDiagnostics,
  recoveryExpected,
  showReadStatus,
}: RecoveryPlanProps & {
  readonly recoveryExpected: boolean;
  readonly showReadStatus: boolean;
}) {
  const {
    token,
    state: { busy, repeatLocked, submittedConfirmation },
  } = recovery;
  const {
    confirmationStatusText,
    holdingSummary,
    submittingConfirmation,
    canResubmitRetained,
    confirmRetainedPreparation,
    readingSummary,
    readingAnalyzedSummary,
    planPreviewId,
    confirmPreparation,
  } = confirmation;
  return (
    <>
      {confirmationStatusText !== null &&
        !holdingSummary &&
        !(hostedDiagnostics && submittingConfirmation && !recoveryExpected) && (
          <p className="mf-dashboard-meta" role="status">
            {confirmationStatusText}
          </p>
        )}
      {canResubmitRetained && submittedConfirmation !== null && (
        <div className="mf-actions">
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={() => void confirmRetainedPreparation()}
          >
            确认同一批（{submittedConfirmation.itemIds.length} 项）
          </button>
        </div>
      )}
      {readingSummary && !readingAnalyzedSummary && showReadStatus && (
        <p className="mf-recovery-progress" role="status">
          正在读取方案…
        </p>
      )}
      {planPreviewId !== null && (
        <SamePagePlanSummary
          token={token}
          previewId={planPreviewId}
          selected={confirmation.selected}
          onSelected={confirmation.onSelected}
          allowOverwrite={confirmation.allowOverwrite}
          onAllowOverwrite={confirmation.onAllowOverwrite}
          allowCleanup={confirmation.allowCleanup}
          onAllowCleanup={confirmation.onAllowCleanup}
          busy={busy || repeatLocked || holdingSummary}
          submitting={holdingSummary}
          onConfirm={() => void confirmPreparation()}
          heading="新计划摘要（零变更）"
          compact={hostedDiagnostics}
        />
      )}
    </>
  );
}

export function RecoveryPreparePlan({
  recovery,
  confirmation,
  hostedDiagnostics,
}: RecoveryPlanProps) {
  const {
    checkpoint,
    state: { busy, repeatLocked },
  } = recovery;
  const { canPreparePreview, planPreviewId, prepareSummary } = confirmation;
  return (
    <>
      {canPreparePreview && planPreviewId === null && checkpoint !== null && (
        <div
          className={
            hostedDiagnostics ? "mf-recovery-prepare" : "mf-count-section"
          }
        >
          {!hostedDiagnostics && (
            <>
              <h6>原手动整理恢复</h6>
              <p>
                Worker 已完成此原条目的
                DryRun。在当前界面生成新的零变更计划摘要，
                检查后选择就绪子集并明确确认继续；普通恢复不再需要跳转独立
                Preview。
              </p>
            </>
          )}
          <div className="mf-actions">
            <button
              type="button"
              className="mf-button"
              disabled={busy || repeatLocked}
              onClick={() => void prepareSummary()}
            >
              {busy ? "正在准备…" : "生成计划摘要并在此确认"}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
