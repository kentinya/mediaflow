import { Button } from "../../../shared/ui/Button";
import type { DecisionReturn } from "./use-manual-organize-correction";

/** The Files footer slot for the current file's decision action. */
export const FILES_REVIEW_ACTION_ID = "mf-organize-files-review-action";

interface FilesReviewFooterProps {
  readonly position: number;
  readonly itemCount: number;
  readonly onPage: (position: number) => void;
  readonly onReturn: () => void;
  readonly analysisPhase: DecisionReturn["analysisPhase"];
  readonly correctionPhase: "reading" | "awaiting" | "unreadable" | undefined;
  readonly saving: boolean;
  readonly saveDisabled: boolean;
  readonly retryDisabled: boolean;
  readonly onRead: () => void;
  readonly onRetryAnalysis: () => void;
  readonly onSave: (() => void) | null;
}

export function ManualOrganizeFilesReviewFooter({
  position,
  itemCount,
  onPage,
  onReturn,
  analysisPhase,
  correctionPhase,
  saving,
  saveDisabled,
  retryDisabled,
  onRead,
  onRetryAnalysis,
  onSave,
}: FilesReviewFooterProps) {
  return (
    <>
      <span className="mf-organize-footer-return">
        <Button type="button" variant="secondary" onClick={onReturn}>
          返回整理概览
        </Button>
      </span>
      <span className="mf-modal-footer-spacer" />
      {itemCount > 1 ? (
        <span className="mf-organize-footer-paging">
          <Button
            type="button"
            variant="secondary"
            disabled={position <= 0}
            onClick={() => onPage(position - 1)}
          >
            上一项
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={position >= itemCount - 1}
            onClick={() => onPage(position + 1)}
          >
            下一项
          </Button>
        </span>
      ) : null}
      <div id={FILES_REVIEW_ACTION_ID} className="mf-organize-footer-action">
        {analysisPhase === "unknown" ? (
          <Button type="button" onClick={onRead}>
            重新读取条目
          </Button>
        ) : analysisPhase === "refused" ? (
          <Button
            type="button"
            disabled={retryDisabled}
            onClick={onRetryAnalysis}
          >
            保存并重新分析
          </Button>
        ) : onSave !== null ? (
          <div className="mf-actions">
            <Button
              type="button"
              disabled={saveDisabled}
              aria-busy={saving || undefined}
              onClick={onSave}
            >
              {correctionPhase === "reading"
                ? "正在核对分析结果…"
                : correctionPhase === "awaiting"
                  ? "等待新的零变更方案…"
                  : correctionPhase === "unreadable"
                    ? "分析结果待核对"
                    : "保存并重新分析"}
            </Button>
            {correctionPhase === "unreadable" ? (
              <Button
                type="button"
                variant="secondary"
                disabled={saving}
                onClick={onRead}
              >
                重新读取分析状态
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  );
}

interface ContinuationReviewFooterProps {
  readonly position: number;
  readonly itemCount: number;
  readonly draftDirty: boolean;
  readonly selectedCount: number;
  readonly continuingSubset: boolean;
  readonly closeLocked: boolean;
  readonly onPage: (position: number) => void;
  readonly onClose: () => void;
  readonly onReview: () => void;
}

export function ManualOrganizeContinuationReviewFooter({
  position,
  itemCount,
  draftDirty,
  selectedCount,
  continuingSubset,
  closeLocked,
  onPage,
  onClose,
  onReview,
}: ContinuationReviewFooterProps) {
  return (
    <>
      <span className="mf-dashboard-meta mf-organize-hosted-position">
        第 {itemCount === 0 ? 0 : position + 1} / {itemCount} 个
        {draftDirty ? " · 有未保存的修正" : ""}
      </span>
      <div className="mf-organize-hosted-actions">
        <Button
          type="button"
          variant="secondary"
          disabled={position <= 0 || itemCount === 0}
          onClick={() => onPage(position - 1)}
        >
          上一项
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={position >= itemCount - 1}
          onClick={() => onPage(position + 1)}
        >
          下一项
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={closeLocked}
          onClick={onClose}
        >
          关闭
        </Button>
        <Button
          type="button"
          disabled={
            itemCount === 0 || (continuingSubset && selectedCount === 0)
          }
          onClick={onReview}
        >
          整批复核(已选 {selectedCount} 项)
        </Button>
      </div>
    </>
  );
}

interface PreparationFooterProps {
  readonly filesHost: boolean;
  readonly onClose: () => void;
  readonly closeLocked?: boolean;
  readonly terminal?: boolean;
  readonly recovery?: {
    readonly originalRequest: boolean;
    readonly workerBlocking: boolean;
    readonly busy: boolean;
    readonly disabled: boolean;
    readonly onRead: () => void;
  };
}

export function ManualOrganizePreparationFooter({
  filesHost,
  onClose,
  closeLocked,
  terminal,
  recovery,
}: PreparationFooterProps) {
  return (
    <>
      <span className="mf-dashboard-meta">
        {recovery?.originalRequest && recovery.busy
          ? "正在核对原请求"
          : "此阶段无媒体变更"}
      </span>
      <span className="mf-modal-footer-spacer" />
      <Button
        type="button"
        variant={terminal && filesHost ? "primary" : "secondary"}
        disabled={closeLocked}
        onClick={onClose}
      >
        {terminal && filesHost ? "返回文件页" : "关闭"}
      </Button>
      {recovery !== undefined && (
        <Button
          type="button"
          aria-busy={recovery.busy}
          disabled={recovery.disabled}
          onClick={recovery.onRead}
        >
          {recovery.originalRequest || recovery.workerBlocking
            ? "核对原请求"
            : "重新读取原计划"}
        </Button>
      )}
    </>
  );
}
