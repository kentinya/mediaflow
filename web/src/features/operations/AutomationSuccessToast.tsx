import { useEffect, useRef, useState } from "react";

export interface AutomationSuccessToastModel {
  readonly sequence: number;
  readonly message: string;
  readonly tone?: "error" | "warning";
  /** Confirmed save or lifecycle result presentation from the fixed draft. */
  readonly variant?: "save" | "lifecycle";
  /** This result replaces a card that still exits; wait for that exit. */
  readonly afterCardExit?: boolean;
}

const ERROR_TOAST_DURATION_MS = 6_000;
const RESULT_TOAST_DURATION_MS = 4_000;

export function AutomationSuccessToast({
  toast,
  onClose,
}: {
  readonly toast: AutomationSuccessToastModel;
  readonly onClose: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const duration =
    toast.variant !== "lifecycle" && toast.tone === "error"
      ? ERROR_TOAST_DURATION_MS
      : RESULT_TOAST_DURATION_MS;
  const remainingRef = useRef(duration);
  const deadlineRef = useRef(0);
  const pointerInsideRef = useRef(false);
  const focusInsideRef = useRef(false);
  const pausedRef = useRef(false);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Every new result gets its own full display window; a tone change between
  // an error and an ordinary result also changes that window.
  useEffect(() => {
    remainingRef.current = duration;
  }, [duration, toast.sequence]);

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
    <div
      className={`mf-automation-success-feedback${
        toast.variant === "save" ? " is-save" : ""
      }${toast.variant === "lifecycle" ? " is-lifecycle" : ""}${
        toast.tone === "error" ? " is-error" : ""
      }`}
    >
      <div
        ref={rootRef}
        className={`mf-automation-success-toast${
          toast.tone ? ` is-${toast.tone}` : ""
        }${toast.variant === "save" ? " is-save" : ""}${
          toast.variant === "lifecycle" ? " is-lifecycle" : ""
        }${toast.afterCardExit ? " is-card-exit-entry" : ""}`}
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
          {toast.variant === "lifecycle" && toast.tone === "error"
            ? "×"
            : toast.tone
              ? "!"
              : "✓"}
        </span>
        <div className="mf-automation-success-content">
          <p role="status">{toast.message}</p>
        </div>
        {toast.variant !== "save" && toast.variant !== "lifecycle" && (
          <button
            type="button"
            className="mf-automation-success-close"
            aria-label="关闭提示"
            onClick={onClose}
          >
            ×
          </button>
        )}
      </div>
    </div>
  );
}
