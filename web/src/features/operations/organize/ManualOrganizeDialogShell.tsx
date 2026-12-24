import { type ReactNode, type RefObject } from "react";
import { Button } from "../../../shared/ui/Button";
import {
  FormDiscardConfirmation,
  type FormExitHandoff,
} from "../../../shared/ui/form-exit";
import { ModalCardShell } from "../../../shared/ui/modal-card";

interface ManualOrganizeDialogShellProps {
  readonly filesHost: boolean;
  readonly layerRef: RefObject<HTMLDivElement | null>;
  readonly closing: boolean;
  readonly handoff: FormExitHandoff;
  readonly closeLocked: boolean;
  readonly attemptClose: () => void;
  readonly filesDecisionFooter: boolean;
  readonly footer: ReactNode;
  readonly handoffPending: boolean;
  readonly openingTaskDetail: boolean;
  readonly stageRef: RefObject<HTMLDivElement | null>;
  readonly showAnalysisArrival: boolean;
  readonly taskReadNotice: ReactNode;
  readonly description: string | null;
  readonly children: ReactNode;
}

export function ManualOrganizeDialogShell({
  filesHost,
  layerRef,
  closing,
  handoff,
  closeLocked,
  attemptClose,
  filesDecisionFooter,
  footer,
  handoffPending,
  openingTaskDetail,
  stageRef,
  showAnalysisArrival,
  taskReadNotice,
  description,
  children,
}: ManualOrganizeDialogShellProps) {
  return (
    <>
      <ModalCardShell
        workspaceExit={!filesHost}
        layerRef={layerRef}
        closing={closing || handoff.formExiting}
        hidden={handoff.formHidden}
        inert={handoff.formInert}
        busy={closeLocked}
        title="整理所选文件"
        titleId="mf-organize-dialog-title"
        description={description}
        closeLabel="关闭整理弹窗"
        closeDisabled={closeLocked}
        onRequestClose={attemptClose}
        size="detail"
        bodyClassName="mf-modal-body-scroll mf-organize-dialog-body"
        cardClassName="mf-organize-dialog"
        footer={
          handoffPending ? (
            <>
              <span className="mf-modal-footer-spacer" />
              <Button type="button" disabled>
                {openingTaskDetail ? "正在打开任务详情…" : "正在提交…"}
              </Button>
            </>
          ) : (
            footer
          )
        }
        footerClassName={
          filesDecisionFooter
            ? "mf-organize-files-decision-footer mf-organize-reanalysis-footer"
            : undefined
        }
      >
        {!handoffPending && taskReadNotice}
        <div
          ref={stageRef}
          className="mf-organize-stage"
          data-analysis-arrival={showAnalysisArrival ? "" : undefined}
          role="group"
          aria-label="整理内容"
          tabIndex={-1}
        >
          {handoffPending ? (
            <p className="mf-organize-handoff mf-dashboard-meta" role="status">
              <span className="mf-organize-busy-dot" aria-hidden="true" />
              {openingTaskDetail ? "正在打开任务详情…" : "正在提交整理…"}
            </p>
          ) : (
            children
          )}
        </div>
      </ModalCardShell>
      {handoff.confirmVisible && (
        <FormDiscardConfirmation
          workspaceExit={!filesHost}
          active={handoff.confirmActive}
          exiting={handoff.confirmExiting}
          continueLabel={handoff.continueLabel}
          discardLabel={handoff.discardLabel}
          onContinue={handoff.continueEditing}
          onDiscard={handoff.discardAndExit}
        />
      )}
    </>
  );
}
