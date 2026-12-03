import { useEffect, useId, useRef } from "react";
import type { AutomationDefinitionModel } from "../../entities/operations/automation";
import {
  ModalCardShell,
  useModalCardExit,
  useModalLayer,
} from "../../shared/ui/modal-card";

export const AUTOMATION_RUN_ONCE_PRIMARY_LIMIT = 100;

export function AutomationRunOnceConfirmDialog({
  definition,
  resourceLibraryName,
  submitting,
  onCancel,
  onConfirm,
}: {
  readonly definition: AutomationDefinitionModel;
  readonly resourceLibraryName: string | null;
  readonly submitting: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => Promise<(() => void) | undefined>;
}) {
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const exit = useModalCardExit();
  const locked = submitting || exit.closing;
  const requestClose = () => {
    if (locked) return;
    exit.beginClose(onCancel);
  };
  async function confirm() {
    if (locked) return;
    const complete = await onConfirm();
    if (complete === undefined) return;
    exit.beginClose(() => {
      onCancel();
      complete();
    });
  }
  const layer = useModalLayer({
    onEscape: requestClose,
    escapeDisabled: () => locked,
    fallbackFocusId: `automation-run-once-entry-${definition.document.id}`,
  });
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  const effectiveLimit = Math.min(
    definition.document.itemLimit,
    AUTOMATION_RUN_ONCE_PRIMARY_LIMIT,
  );
  const sourceScope = definition.document.sourceScope?.trim() || "整个资源库";

  return (
    <ModalCardShell
      layerRef={layer.layerRef}
      closing={exit.closing}
      busy={submitting}
      title="确认运行一次"
      titleId={titleId}
      description="确认后才会提交本次运行，不会启用或修改定时计划。"
      closeLabel="关闭运行确认"
      closeDisabled={locked}
      keepCloseStyle
      onRequestClose={requestClose}
      size="detail"
      cardClassName="mf-automation-confirm-card"
      bodyClassName="mf-automation-confirm-body"
      bodyLabel="运行一次确认正文"
      footerClassName="mf-automation-confirm-footer"
      footer={
        <>
          <button
            ref={cancelRef}
            type="button"
            className="mf-button mf-button-secondary"
            aria-disabled={locked || undefined}
            onClick={requestClose}
          >
            取消
          </button>
          <button
            type="button"
            className="mf-button mf-button-primary"
            aria-disabled={locked || undefined}
            onClick={() => void confirm()}
          >
            确认运行
          </button>
        </>
      }
    >
      <dl className="mf-automation-confirm-summary">
        <div>
          <dt>任务</dt>
          <dd>{definition.document.name}</dd>
        </div>
        <div>
          <dt>资源库</dt>
          <dd>
            {resourceLibraryName ?? definition.document.resourceLibraryId}
          </dd>
        </div>
        <div>
          <dt>来源范围</dt>
          <dd>{sourceScope}</dd>
        </div>
        <div>
          <dt>本次单次上限</dt>
          <dd>{effectiveLimit} 项</dd>
        </div>
      </dl>
      <p className="mf-dashboard-meta">
        受理后会创建真实整理任务；受理不等于文件整理成功，进度和结果在任务中心查看。
      </p>
    </ModalCardShell>
  );
}
