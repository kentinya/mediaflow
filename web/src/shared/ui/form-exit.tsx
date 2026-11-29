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
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Button } from "./Button";
import {
  MODAL_CARD_EXIT_MS,
  ModalCardShell,
  prefersReducedMotion,
  useModalLayer,
} from "./modal-card";

export const FORM_EXIT_HANDOFF_MS = MODAL_CARD_EXIT_MS;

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
    }, FORM_EXIT_HANDOFF_MS);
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

  const restoreFormState = () => {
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
  };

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
    captureFormState();
    intentRef.current = intent;
    setIntentKind(kind);
    setPhaseValue("form-exiting");
    afterTransition(() => setPhaseValue("confirming"));
  };

  const continueEditing = () => {
    if (phaseRef.current !== "confirming") return;
    setPhaseValue("confirm-exiting-return");
    afterTransition(() => {
      setPhaseValue("form");
      optionsRef.current.onContinue?.();
      window.requestAnimationFrame(restoreFormState);
    });
  };

  const discardAndExit = () => {
    if (phaseRef.current !== "confirming") return;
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
  /** One form-specific sentence naming the draft that will be lost. */
  readonly detail: ReactNode;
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
  detail,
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
      busy={false}
      role="alertdialog"
      title="放弃未保存的修改？"
      titleId={titleId}
      accessibleName="放弃未保存的修改？"
      description={detail}
      closeLabel="关闭提示并继续编辑"
      closeDisabled={false}
      onRequestClose={onContinue}
      size="detail"
      cardClassName="mf-form-exit-confirmation"
      bodyClassName="mf-form-exit-confirmation-body"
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
    >
      <p className="mf-form-exit-confirmation-effect">
        卡片会在你作出选择后继续;打开、继续和放弃都不会提交保存、发布、签名测试或任务命令。
      </p>
    </ModalCardShell>
  );
}
