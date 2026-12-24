import { useCallback, useEffect, useRef, useState } from "react";
import { AUTOMATION_RECEIPT_PENDING } from "./automation-receipt";

export interface AutomationSuccessToastModel {
  readonly sequence: number;
  readonly message: string;
  readonly tone?: "error" | "warning";
  /** Confirmed save or lifecycle result presentation from the fixed draft. */
  readonly variant?: "save" | "lifecycle";
  /** This result replaces a card that still exits; wait for that exit. */
  readonly afterCardExit?: boolean;
  /**
   * The display window counts from the moment this result is actually shown.
   * The entry waits out the card exit above it, so a window that began at
   * mount would end before it was ever visible for its full length.
   */
  readonly startAtEntry?: boolean;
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
  const [entered, setEntered] = useState(toast.startAtEntry !== true);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Every new result gets its own full display window; a tone change between
  // an error and an ordinary result also changes that window.
  useEffect(() => {
    remainingRef.current = duration;
  }, [duration, toast.sequence]);

  // A result that counts from its entry starts its window when its own entry
  // begins, so the exit delay above the notice is never spent already hidden.
  useEffect(() => {
    if (entered) return undefined;
    const node = rootRef.current;
    if (node === null) return undefined;
    const begin = () => setEntered(true);
    // Reduced motion, or a result with no entry animation at all, is already
    // displayed: there is no entry to wait for.
    const reduced = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    )?.matches;
    if (
      reduced === true ||
      (typeof node.getAnimations === "function" &&
        node.getAnimations().length === 0)
    ) {
      begin();
      return undefined;
    }
    node.addEventListener("animationstart", begin);
    return () => node.removeEventListener("animationstart", begin);
  }, [entered]);

  useEffect(() => {
    if (paused || !entered) return undefined;
    deadlineRef.current = Date.now() + remainingRef.current;
    const timer = window.setTimeout(() => {
      onCloseRef.current();
    }, remainingRef.current);
    return () => window.clearTimeout(timer);
  }, [entered, paused, toast.sequence]);

  function syncPaused() {
    const nextPaused = pointerInsideRef.current || focusInsideRef.current;
    if (nextPaused === pausedRef.current) return;
    if (nextPaused && deadlineRef.current !== 0) {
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

export function useAutomationWorkspaceFeedback() {
  const toastSequence = useRef(0);
  const [successToast, setSuccessToast] =
    useState<AutomationSuccessToastModel | null>(null);
  const showFeedback = useCallback(
    (message: string, tone?: "error" | "warning", afterCardExit?: boolean) => {
      setSuccessToast((current) =>
        current !== null &&
        current.message === message &&
        current.tone === tone &&
        current.afterCardExit === afterCardExit
          ? current
          : {
              message,
              tone,
              sequence: ++toastSequence.current,
              ...(afterCardExit === true ? { afterCardExit } : {}),
            },
      );
    },
    [setSuccessToast],
  );
  const showLifecycleFeedback = useCallback(
    (message: string, tone?: "error" | "warning", startAtEntry?: boolean) => {
      setSuccessToast((current) =>
        current !== null &&
        current.message === message &&
        current.tone === tone &&
        current.variant === "lifecycle" &&
        current.startAtEntry === startAtEntry
          ? current
          : {
              message,
              tone,
              variant: "lifecycle",
              sequence: ++toastSequence.current,
              ...(startAtEntry === true ? { startAtEntry } : {}),
            },
      );
    },
    [setSuccessToast],
  );
  const showSaveFeedback = useCallback(
    (message: string, tone?: "error" | "warning") => {
      setSuccessToast((current) =>
        current !== null &&
        current.message === message &&
        current.tone === tone &&
        current.variant === "save"
          ? current
          : {
              message,
              tone,
              variant: "save",
              sequence: ++toastSequence.current,
            },
      );
    },
    [setSuccessToast],
  );
  const onReceiptPending = useCallback(
    () => showFeedback(AUTOMATION_RECEIPT_PENDING, "warning"),
    [showFeedback],
  );

  return {
    successToast,
    closeToast: () => setSuccessToast(null),
    showFeedback,
    showLifecycleFeedback,
    showSaveFeedback,
    onReceiptPending,
  };
}
