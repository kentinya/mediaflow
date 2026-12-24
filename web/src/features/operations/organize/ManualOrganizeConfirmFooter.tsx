import { Button } from "../../../shared/ui/Button";

const recoveryLabels = {
  readSubset: "重新读取方案",
  refreshSubset: "重新更新方案",
  reanalyze: "重新分析当前范围",
  readPlan: "重新读取原计划",
  readPermission: "重新读取权限",
};

export type ManualOrganizeConfirmAction =
  "submit" | keyof typeof recoveryLabels;

interface ManualOrganizeConfirmFooterProps {
  readonly filesHost: boolean;
  readonly returnDisabled: boolean;
  readonly onReturn: () => void;
  readonly blocker: {
    readonly reason: string;
    readonly nextAction: string;
  } | null;
  readonly showBlocker: boolean;
  readonly action: ManualOrganizeConfirmAction;
  readonly actionDisabled: boolean | undefined;
  readonly onAction: () => void;
  readonly selectionCount: number;
  readonly submitting: boolean;
}

export function ManualOrganizeConfirmFooter({
  filesHost,
  returnDisabled,
  onReturn,
  blocker,
  showBlocker,
  action,
  actionDisabled,
  onAction,
  selectionCount,
  submitting,
}: ManualOrganizeConfirmFooterProps) {
  const confirmLabel = `确认整理 ${selectionCount} 项`;

  return (
    <>
      <Button
        type="button"
        className="mf-organize-return-overview"
        variant="secondary"
        disabled={returnDisabled}
        onClick={onReturn}
      >
        {filesHost ? "返回整理概览" : "返回逐项复核"}
      </Button>
      <span className="mf-modal-footer-spacer" />
      <div
        className={`mf-organize-confirm-submit${
          blocker === null ? " mf-organize-confirm-submit-inline" : ""
        }`}
      >
        {showBlocker && blocker !== null ? (
          <span className="mf-organize-confirm-blocker" role="status">
            暂不能确认：{blocker.reason}
            {blocker.nextAction === "" ? "" : ` ${blocker.nextAction}`}
          </span>
        ) : null}
        {action === "submit" ? (
          <Button
            type="button"
            disabled={actionDisabled}
            className={filesHost ? "mf-organize-confirm-button" : undefined}
            progress={
              filesHost
                ? {
                    shown: submitting,
                    label: "正在提交…",
                    idleLabel: confirmLabel,
                  }
                : undefined
            }
            onClick={onAction}
          >
            {confirmLabel}
          </Button>
        ) : (
          <Button
            type="button"
            variant={action === "readPermission" ? "secondary" : undefined}
            disabled={actionDisabled}
            aria-busy={action === "readPermission" ? actionDisabled : undefined}
            onClick={onAction}
          >
            {recoveryLabels[action]}
          </Button>
        )}
      </div>
    </>
  );
}

interface ManualOrganizeRetainedFooterProps {
  readonly filesHost: boolean;
  readonly selectionCount: number;
  readonly onReturn: (() => void) | null;
  readonly onClose: () => void;
  readonly onResubmit: (() => void) | null;
  readonly check: {
    readonly disabled: boolean;
    readonly reading: boolean;
    readonly onRead: () => void;
  } | null;
}

export function ManualOrganizeRetainedFooter({
  filesHost,
  selectionCount,
  onReturn,
  onClose,
  onResubmit,
  check,
}: ManualOrganizeRetainedFooterProps) {
  return (
    <>
      {onReturn !== null ? (
        <Button type="button" variant="secondary" onClick={onReturn}>
          {filesHost ? "返回整理概览" : "返回逐项复核"}
        </Button>
      ) : (
        <span className="mf-dashboard-meta">原批次已保留</span>
      )}
      <span className="mf-modal-footer-spacer" />
      {onResubmit !== null ? (
        <Button type="button" onClick={onResubmit}>
          确认同一批（{selectionCount} 项）
        </Button>
      ) : (
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            关闭
          </Button>
          {check !== null && (
            <Button
              type="button"
              disabled={check.disabled}
              aria-busy={check.reading}
              onClick={check.onRead}
            >
              核对本次提交
            </Button>
          )}
        </>
      )}
    </>
  );
}

interface ManualOrganizeSourceChangedFooterProps {
  readonly filesHost: boolean;
  readonly needsRead: boolean;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly onAction: () => void;
}

export function ManualOrganizeSourceChangedFooter({
  filesHost,
  needsRead,
  pending,
  disabled,
  onAction,
}: ManualOrganizeSourceChangedFooterProps) {
  return (
    <>
      <span className="mf-dashboard-meta">原方案已失效</span>
      <span className="mf-modal-footer-spacer" />
      <Button
        type="button"
        disabled={disabled}
        aria-busy={pending}
        onClick={onAction}
      >
        {needsRead
          ? "核对原任务取消状态"
          : filesHost
            ? "返回文件页重新选择"
            : "取消原任务"}
      </Button>
    </>
  );
}
