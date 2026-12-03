import { useEffect, useRef, useState } from "react";

export interface AutomationSuccessToastModel {
  readonly sequence: number;
  readonly message: string;
  readonly taskId?: string;
  readonly copyDefinitionId?: string;
  readonly copyName?: string | null;
  readonly sourceDefinitionId?: string;
}

const TOAST_DURATION_MS = 6_000;

export function AutomationSuccessToast({
  toast,
  note,
  onClose,
  onOpenTask,
  onEditCopy,
}: {
  readonly toast: AutomationSuccessToastModel;
  readonly note?: string;
  readonly onClose: () => void;
  readonly onOpenTask: (taskId: string) => void;
  readonly onEditCopy: (definitionId: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const remainingRef = useRef(TOAST_DURATION_MS);
  const deadlineRef = useRef(0);
  const pointerInsideRef = useRef(false);
  const focusInsideRef = useRef(false);
  const pausedRef = useRef(false);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (paused) return undefined;
    deadlineRef.current = Date.now() + remainingRef.current;
    const timer = window.setTimeout(() => {
      onCloseRef.current();
    }, remainingRef.current);
    return () => window.clearTimeout(timer);
  }, [paused, toast.sequence]);

  function syncPaused() {
    const nextPaused = pointerInsideRef.current || focusInsideRef.current;
    if (nextPaused === pausedRef.current) return;
    if (nextPaused) {
      remainingRef.current = Math.max(0, deadlineRef.current - Date.now());
    }
    pausedRef.current = nextPaused;
    setPaused(nextPaused);
  }

  return (
    <div className="mf-automation-success-feedback">
      <div
        ref={rootRef}
        className="mf-automation-success-toast"
        onMouseEnter={() => {
          pointerInsideRef.current = true;
          syncPaused();
        }}
        onMouseLeave={() => {
          pointerInsideRef.current = false;
          syncPaused();
        }}
        onFocusCapture={() => {
          focusInsideRef.current = true;
          syncPaused();
        }}
        onBlurCapture={(event) => {
          const next = event.relatedTarget;
          if (!(next instanceof Node) || !rootRef.current?.contains(next)) {
            focusInsideRef.current = false;
            syncPaused();
          }
        }}
      >
        <span className="mf-automation-success-icon" aria-hidden="true">
          ✓
        </span>
        <div className="mf-automation-success-content">
          <p role="status">{toast.message}</p>
          {note !== undefined && <p>{note}</p>}
          {toast.taskId !== undefined && (
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={() => onOpenTask(toast.taskId ?? "")}
            >
              查看本次任务
            </button>
          )}
          {toast.copyDefinitionId !== undefined && (
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={() => onEditCopy(toast.copyDefinitionId ?? "")}
            >
              编辑副本
            </button>
          )}
        </div>
        <button
          type="button"
          className="mf-automation-success-close"
          aria-label="关闭成功提示"
          onClick={onClose}
        >
          ×
        </button>
      </div>
    </div>
  );
}
