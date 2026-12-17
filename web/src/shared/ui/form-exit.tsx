/**
 * Shared form exit handoff for the V2 form cards.
 *
 * A form owns its draft for as long as a close decision is pending. When the
 * operator asks to leave a changed form, the original card first plays the
 * shared exit, becomes hidden and inert, and only then does an independent
 * confirmation card appear in the same layer position. Continuing reverses
 * that handoff and restores the exact field, selection and scroll; discarding
 * clears the form-owned draft once and runs the retained exit intent once.
 *
 * The hook owns presentation state only. The draft, route blocker, command
 * state and navigation intent stay with each form entry.
 */

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useBlocker, useRouter } from "@tanstack/react-router";
import { Button } from "./Button";
import {
  MODAL_CARD_EXIT_MS,
  ModalCardShell,
  prefersReducedMotion,
  useModalLayer,
} from "./modal-card";

export const FORM_EXIT_HANDOFF_MS = MODAL_CARD_EXIT_MS;

/** One retained in-app/browser navigation waiting for the explicit decision. */
export type RetainedFormNavigationAction =
  "PUSH" | "REPLACE" | "BACK" | "FORWARD" | "GO";

export interface RetainedFormNavigation {
  /** A route/browser navigation is currently held by the resolver. */
  readonly blocked: boolean;
  /** The first destination is held for the open confirmation. */
  readonly hasRetained: boolean;
  /** A command in flight dropped a navigation; keep the protection visible. */
  readonly busyBlocked: boolean;
  /**
   * Capture the first blocked destination and send the browser back to the
   * form address. Returns whether this started a new hold.
   */
  readonly retain: () => boolean;
  /** Withdraw the hold without navigating anywhere. */
  readonly clear: () => void;
  /** Cancel the current blocked navigation only. */
  readonly resetBlocked: () => void;
  /** Clear the in-flight leave protection after the real command outcome. */
  readonly clearBusyBlocked: () => void;
  /** Allow and perform the retained destination exactly once. */
  readonly release: () => void;
}

interface RetainedNavigationTarget {
  readonly action: RetainedFormNavigationAction;
  readonly fullPath: string;
  readonly params: Readonly<Record<string, string>>;
  readonly search: Readonly<Record<string, unknown>>;
  readonly indexDelta: number | null;
}

interface UseRetainedFormNavigationOptions {
  readonly shouldBlock: () => boolean;
  readonly enableBeforeUnload?: () => boolean;
  /** A command in flight always wins; its navigation is dropped, not held. */
  readonly isBusy?: () => boolean;
}

/**
 * The one navigation decision shared by the form cards.
 *
 * A blocked browser Back already moved the document URL. The first attempt is
 * captured, then resolved as a block so history returns to the form address;
 * later Back/Forward attempts while the confirmation is open are simply
 * cancelled. Only an explicit discard performs the captured destination, so a
 * second browser gesture can never replace the first one.
 *
 * The route/entry still owns its draft, address and command state. This hook
 * only holds the navigation and restores the form's history position.
 */
export function useRetainedFormNavigation(
  options: UseRetainedFormNavigationOptions,
): RetainedFormNavigation {
  const router = useRouter();
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const shouldBlock = useCallback(() => optionsRef.current.shouldBlock(), []);
  const enableBeforeUnload = useCallback(
    () => optionsRef.current.enableBeforeUnload?.() ?? true,
    [],
  );
  const blocker = useBlocker({
    shouldBlockFn: shouldBlock,
    enableBeforeUnload,
    withResolver: true,
  });
  const blockerRef = useRef(blocker);
  useEffect(() => {
    blockerRef.current = blocker;
  });

  const targetRef = useRef<RetainedNavigationTarget | null>(null);
  const [hasRetained, setHasRetained] = useState(false);
  const [busyBlocked, setBusyBlocked] = useState(false);

  const resetBlocked = useCallback(() => {
    const current = blockerRef.current;
    if (current.status === "blocked") current.reset();
  }, []);

  const retain = useCallback((): boolean => {
    const current = blockerRef.current;
    if (current.status !== "blocked") return false;
    if (optionsRef.current.isBusy?.() === true) {
      // The command's outcome decides when leaving can be offered again. The
      // attempt itself is dropped instead of becoming a stale later exit.
      setBusyBlocked(true);
      current.reset();
      return false;
    }

    let opened = false;
    if (targetRef.current === null) {
      const next = current.next;
      const action = current.action as RetainedFormNavigationAction;
      let indexDelta: number | null = null;
      if (action === "BACK" || action === "FORWARD" || action === "GO") {
        // A blocked history traversal has already moved the document to the
        // next entry; its state still names that exact index until the block
        // resolves and the address returns to the form.
        const currentIndex = router.history.location.state?.__TSR_index;
        const state = window.history.state as {
          readonly __TSR_index?: unknown;
        } | null;
        const targetIndex = state?.__TSR_index;
        if (
          typeof currentIndex === "number" &&
          typeof targetIndex === "number" &&
          targetIndex !== currentIndex &&
          window.location.pathname === next.pathname
        ) {
          indexDelta = targetIndex - currentIndex;
        }
      }
      targetRef.current = {
        action,
        fullPath: next.fullPath,
        params: next.params as Readonly<Record<string, string>>,
        search: next.search as Readonly<Record<string, unknown>>,
        indexDelta,
      };
      setHasRetained(true);
      opened = true;
    }
    // Return the document to the form address while the decision is open. A
    // later Back/Forward is resolved and rolled back the same way and never
    // changes the destination captured above.
    current.reset();
    return opened;
  }, [router]);

  const clear = useCallback(() => {
    targetRef.current = null;
    setHasRetained(false);
    resetBlocked();
  }, [resetBlocked]);

  const clearBusyBlocked = useCallback(() => setBusyBlocked(false), []);

  const release = useCallback(() => {
    const target = targetRef.current;
    targetRef.current = null;
    setHasRetained(false);
    if (target === null) return;
    if (target.indexDelta !== null) {
      // The entry still exists at the form's own position; move to it rather
      // than pushing a duplicate route. The explicit decision owns this one
      // navigation, so the now-discarded draft cannot block it again.
      router.history.go(target.indexDelta, { ignoreBlocker: true });
      return;
    }
    void router.navigate({
      to: target.fullPath,
      params: target.params,
      search: target.search,
      replace: target.action === "REPLACE",
      ignoreBlocker: true,
    } as never);
  }, [router]);

  return {
    blocked: blocker.status === "blocked",
    hasRetained,
    busyBlocked,
    retain,
    clear,
    resetBlocked,
    clearBusyBlocked,
    release,
  };
}

export type FormExitPhase =
  | "form"
  | "form-exiting"
  | "confirming"
  | "confirm-exiting-return"
  | "confirm-exiting-discard"
  | "closed";

/**
 * The ordinary close keeps the form's own vocabulary; a held route/browser
 * navigation names the leave it would release instead.
 */
export type FormExitIntentKind = "close" | "navigate";

export interface FormExitHandoffOptions {
  /** Fresh "this form still owns changed input" decision. */
  readonly isDirty: () => boolean;
  /** A command in flight always wins over the draft decision. */
  readonly isBusy?: () => boolean;
  /** The form layer used to capture and restore field, selection and scroll. */
  readonly formRef?: RefObject<HTMLElement | null>;
  /** This form's coordinated exit duration; defaults to the shared card exit. */
  readonly exitDurationMs?: number;
  /** Clear form-owned input after the explicit discard decision. */
  readonly onDiscard: () => void;
  /** Restore form-owned navigation/prompt state after continuing. */
  readonly onContinue?: () => void;
  /**
   * Finish a legal exit. A clean close keeps the owner's existing coordinated
   * exit animation; a discarded form already played that exit, so the owner
   * only releases its retained route/navigation intent.
   */
  readonly exit: (intent: () => void, kind: "clean" | "discarded") => void;
}

export interface FormExitHandoff {
  readonly phase: FormExitPhase;
  readonly formActive: boolean;
  readonly formExiting: boolean;
  readonly formHidden: boolean;
  readonly formInert: boolean;
  readonly confirmVisible: boolean;
  readonly confirmActive: boolean;
  readonly confirmExiting: boolean;
  readonly requestExit: (intent: () => void, kind?: FormExitIntentKind) => void;
  /** Labels for the decision card that matches the retained intent. */
  readonly continueLabel: string;
  readonly discardLabel: string;
  readonly continueEditing: () => void;
  readonly discardAndExit: () => void;
  /** A new subject in the same card instance must not inherit an old exit. */
  readonly reset: () => void;
}

interface FieldSelection {
  readonly start: number;
  readonly end: number;
  readonly direction: "forward" | "backward" | "none";
}

interface CapturedFormState {
  readonly element: HTMLElement | null;
  readonly selection: FieldSelection | null;
  readonly scroll: readonly (readonly [HTMLElement, number, number])[];
}

function isEditableField(element: Element): element is HTMLElement {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLSelectElement ||
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLElement && element.isContentEditable)
  );
}

function fieldSelection(element: HTMLElement): FieldSelection | null {
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
  ) {
    const start = element.selectionStart;
    const end = element.selectionEnd;
    if (start === null || end === null) return null;
    return {
      start,
      end,
      direction: element.selectionDirection ?? "none",
    };
  }
  return null;
}

function restoreSelection(
  element: HTMLElement,
  selection: FieldSelection,
): void {
  if (
    !(element instanceof HTMLInputElement) &&
    !(element instanceof HTMLTextAreaElement)
  ) {
    return;
  }
  try {
    element.setSelectionRange(
      selection.start,
      selection.end,
      selection.direction,
    );
  } catch {
    // Search/number inputs can reject selection restoration; focus still
    // returns to the same field.
  }
}

/**
 * One explicit close decision, with the original form and the confirmation
 * card replacing each other instead of ever being visible together.
 */
export function useFormExitHandoff(
  options: FormExitHandoffOptions,
): FormExitHandoff {
  const [phase, setPhase] = useState<FormExitPhase>("form");
  const [intentKind, setIntentKind] = useState<FormExitIntentKind>("close");
  const phaseRef = useRef<FormExitPhase>("form");
  const timerRef = useRef<number | null>(null);
  const intentRef = useRef<(() => void) | null>(null);
  const capturedRef = useRef<CapturedFormState | null>(null);
  const lastFieldRef = useRef<HTMLElement | null>(null);
  const restorePendingRef = useRef(false);
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const setPhaseValue = (next: FormExitPhase) => {
    phaseRef.current = next;
    setPhase(next);
  };

  const clearTimer = () => {
    if (timerRef.current === null) return;
    window.clearTimeout(timerRef.current);
    timerRef.current = null;
  };

  const afterTransition = (run: () => void) => {
    clearTimer();
    if (prefersReducedMotion()) {
      run();
      return;
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      run();
    }, optionsRef.current.exitDurationMs ?? FORM_EXIT_HANDOFF_MS);
  };

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    },
    [],
  );

  // Track the field that owns the operator's editing position. Closing from a
  // header button must still return to that field, not to the close control.
  // The layer ref is attached by the host's own effect, so filtering with the
  // freshest ref value avoids depending on this effect's mount order.
  useEffect(() => {
    const handleFocusIn = (event: FocusEvent) => {
      const form = options.formRef?.current;
      const target = event.target;
      if (
        form !== null &&
        form !== undefined &&
        target instanceof Node &&
        form.contains(target) &&
        target instanceof Element &&
        isEditableField(target)
      ) {
        lastFieldRef.current = target;
      }
    };
    document.addEventListener("focusin", handleFocusIn);
    return () => document.removeEventListener("focusin", handleFocusIn);
  }, [options.formRef]);

  const captureFormState = () => {
    const form = options.formRef?.current ?? null;
    const active = document.activeElement;
    const activeField =
      active instanceof HTMLElement && isEditableField(active) ? active : null;
    const element = activeField ?? lastFieldRef.current;
    const scroll: [HTMLElement, number, number][] = [];
    if (form !== null) {
      const candidates = [form, ...form.querySelectorAll<HTMLElement>("*")];
      for (const candidate of candidates) {
        if (candidate.scrollTop !== 0 || candidate.scrollLeft !== 0) {
          scroll.push([candidate, candidate.scrollTop, candidate.scrollLeft]);
        }
      }
    }
    capturedRef.current = {
      element: element !== null && form?.contains(element) ? element : null,
      selection: element === null ? null : fieldSelection(element),
      scroll,
    };
  };

  const restoreFormState = useCallback(() => {
    const captured = capturedRef.current;
    if (captured === null) return;
    for (const [element, top, left] of captured.scroll) {
      element.scrollTop = top;
      element.scrollLeft = left;
    }
    const target =
      captured.element !== null && document.contains(captured.element)
        ? captured.element
        : lastFieldRef.current;
    if (target === null || !document.contains(target)) return;
    target.focus({ preventScroll: true });
    if (captured.selection !== null) {
      restoreSelection(target, captured.selection);
    }
  }, []);

  // Restore only after the form has been committed back out of its hidden and
  // inert confirmation state. Focusing during the state callback can land
  // while the form layer still rejects focus and leaves the field unfocused.
  useEffect(() => {
    if (phase !== "form" || !restorePendingRef.current) return;
    restorePendingRef.current = false;
    restoreFormState();
  }, [phase, restoreFormState]);

  // While either card plays its short exit it still owns the layer's keyboard
  // trap and background isolation. Input is frozen for that transition so a
  // keystroke cannot reach a form that is already leaving. Tab and Escape stay
  // available to the card that owns the trap.
  const transitionActive =
    phase === "form-exiting" ||
    phase === "confirm-exiting-return" ||
    phase === "confirm-exiting-discard";
  useEffect(() => {
    if (!transitionActive) return undefined;
    const freezeInput = (event: KeyboardEvent) => {
      if (event.key === "Tab" || event.key === "Escape") return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("keydown", freezeInput, true);
    document.addEventListener("keyup", freezeInput, true);
    return () => {
      document.removeEventListener("keydown", freezeInput, true);
      document.removeEventListener("keyup", freezeInput, true);
    };
  }, [transitionActive]);

  const requestExit = (
    intent: () => void,
    kind: FormExitIntentKind = "close",
  ) => {
    if (phaseRef.current !== "form") return;
    const current = optionsRef.current;
    if (current.isBusy?.() === true) return;
    if (!current.isDirty()) {
      current.exit(intent, "clean");
      return;
    }
    restorePendingRef.current = false;
    captureFormState();
    intentRef.current = intent;
    setIntentKind(kind);
    setPhaseValue("form-exiting");
    afterTransition(() => setPhaseValue("confirming"));
  };

  const continueEditing = () => {
    if (phaseRef.current !== "confirming") return;
    restorePendingRef.current = true;
    setPhaseValue("confirm-exiting-return");
    afterTransition(() => {
      setPhaseValue("form");
      optionsRef.current.onContinue?.();
    });
  };

  const discardAndExit = () => {
    if (phaseRef.current !== "confirming") return;
    restorePendingRef.current = false;
    setPhaseValue("confirm-exiting-discard");
    afterTransition(() => {
      const intent = intentRef.current;
      intentRef.current = null;
      optionsRef.current.onDiscard();
      setPhaseValue("closed");
      if (intent !== null) optionsRef.current.exit(intent, "discarded");
    });
  };

  const reset = () => {
    clearTimer();
    restorePendingRef.current = false;
    intentRef.current = null;
    capturedRef.current = null;
    setIntentKind("close");
    setPhaseValue("form");
  };

  return {
    phase,
    // The original card keeps the layer while its own exit plays; the
    // confirmation then takes over until it is fully gone. There is always
    // exactly one card owning the trap, background and focus.
    formActive: phase === "form" || phase === "form-exiting",
    formExiting: phase === "form-exiting",
    formHidden:
      phase === "confirming" ||
      phase === "confirm-exiting-return" ||
      phase === "confirm-exiting-discard" ||
      phase === "closed",
    formInert:
      phase === "confirming" ||
      phase === "confirm-exiting-return" ||
      phase === "confirm-exiting-discard" ||
      phase === "closed",
    confirmVisible:
      phase === "confirming" ||
      phase === "confirm-exiting-return" ||
      phase === "confirm-exiting-discard",
    confirmActive:
      phase === "confirming" ||
      phase === "confirm-exiting-return" ||
      phase === "confirm-exiting-discard",
    confirmExiting:
      phase === "confirm-exiting-return" || phase === "confirm-exiting-discard",
    continueLabel: "继续编辑",
    discardLabel: intentKind === "navigate" ? "放弃并离开" : "放弃并关闭",
    requestExit,
    continueEditing,
    discardAndExit,
    reset,
  };
}

export interface FormDiscardConfirmationProps {
  /** The visible confirmation card is still the topmost active layer. */
  readonly active: boolean;
  readonly exiting: boolean;
  readonly workspaceExit?: boolean;
  readonly continueLabel?: string;
  readonly discardLabel?: string;
  readonly onContinue: () => void;
  readonly onDiscard: () => void;
}

/**
 * The independent discard confirmation. Its close control, backdrop and
 * Escape all mean "continue editing"; only the destructive button discards.
 */
export function FormDiscardConfirmation({
  active,
  exiting,
  workspaceExit,
  continueLabel = "继续编辑",
  discardLabel = "放弃并关闭",
  onContinue,
  onDiscard,
}: FormDiscardConfirmationProps) {
  const titleId = useId();
  const continueId = useId();
  const discardId = useId();
  const layer = useModalLayer({
    onEscape: onContinue,
    active,
    returnFocus: false,
  });

  useEffect(() => {
    if (!active) return undefined;
    const timer = window.requestAnimationFrame(() => {
      document.getElementById(continueId)?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(timer);
  }, [active, continueId]);

  return (
    <ModalCardShell
      layerRef={layer.layerRef}
      closing={exiting}
      workspaceExit={workspaceExit}
      busy={false}
      role="alertdialog"
      title="放弃未保存的修改？"
      titleId={titleId}
      description={null}
      closeLabel="关闭提示并继续编辑"
      closeDisabled={false}
      onRequestClose={onContinue}
      size="detail"
      cardClassName="mf-form-exit-confirmation"
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            id={continueId}
            autoFocus
            onClick={onContinue}
          >
            {continueLabel}
          </Button>
          <button
            type="button"
            className="mf-button mf-button-danger"
            id={discardId}
            onClick={onDiscard}
          >
            {discardLabel}
          </button>
        </>
      }
    />
  );
}
