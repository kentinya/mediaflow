/**
 * The shared Automation definition card container.
 *
 * Creation and saved-definition editing open the same card over the Automation
 * list: one layer, backdrop, Chinese header, exit animation, discard choice,
 * focus trap and route/browser-back protection (V2-AUTO-013/014, Slice49
 * RO-3). The shell owns no form model and no command; each entry supplies its
 * own fields, submit path and command outcomes. Leaving is blocked only while
 * an in-flight command or unsaved input would be silently abandoned; a
 * submitted-but-unconfirmed command stays reconcilable after a deliberate
 * leave and reopen.
 */

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { Button } from "../../../shared/ui/Button";
import {
  useBodyScrollLock,
  useModalCardExit,
  WORKSPACE_CARD_EXIT_MS,
} from "../../../shared/ui/modal-card";
import {
  useFormExitHandoff,
  useRetainedFormNavigation,
} from "../../../shared/ui/form-exit";

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export interface AutomationCardExitOptions {
  readonly ready?: boolean;
  readonly onClose: () => void;
  /**
   * Whether leaving now would abandon an in-flight command or unsaved input.
   * Read through the freshest closure on every render, so the newest dialog
   * state decides.
   */
  readonly shouldBlockLeave: () => boolean;
  /** Whether a command is currently in flight; commits wait for its outcome. */
  readonly isSubmitting: () => boolean;
  /**
   * Whether there is unsaved input to discard. A retained unknown command is
   * deliberately not input: its owner may leave and reopen to reconcile.
   */
  readonly hasUnsavedInput: () => boolean;
  /** The operator committed the discard choice: clear dialog-owned input. */
  readonly onDiscardCommitted?: () => void;
  /** Where focus returns when the original invoker is gone (list entry). */
  readonly focusReturnId: string;
}

export interface AutomationCardExit {
  readonly layerRef: RefObject<HTMLDivElement | null>;
  readonly closing: boolean;
  /** Alias kept for hosts that name the confirmation by its old prompt role. */
  readonly discardPromptOpen: boolean;
  readonly confirmVisible: boolean;
  readonly confirmActive: boolean;
  readonly confirmExiting: boolean;
  readonly formExiting: boolean;
  readonly formHidden: boolean;
  readonly formInert: boolean;
  readonly formActive: boolean;
  readonly continueLabel: string;
  readonly discardLabel: string;
  /** The route/browser-back blocker is currently holding a navigation. */
  readonly routeBlocked: boolean;
  readonly attemptClose: () => void;
  readonly commitClose: () => void;
  readonly cancelDiscard: () => void;
  readonly beginExit: (after: (() => void) | null) => void;
  /**
   * Clear an in-progress exit when the same card instance continues with a
   * new route context (a Copy navigation keeps the card mounted): the exit
   * animation belongs to the abandoned context, never to the next one.
   */
  readonly resetExit: () => void;
  /** Release a route-level block together with the command's real outcome. */
  readonly releaseBlockedNavigation: () => void;
  readonly bypassBlockerRef: RefObject<boolean>;
}

/**
 * Exit, discard-choice and navigation protection shared by both card entries.
 * The blocked route/browser-back navigation opens the same independent
 * confirmation as the close button; a confirmed discard releases the block
 * with the result, while continuing withdraws it.
 */
export function useAutomationCardExit(
  options: AutomationCardExitOptions,
): AutomationCardExit {
  const { onClose, shouldBlockLeave, hasUnsavedInput, isSubmitting } = options;
  const ready = options.ready ?? true;
  const layerRef = useRef<HTMLDivElement | null>(null);
  const invokerRef = useRef<Element | null>(
    typeof document === "undefined" ? null : document.activeElement,
  );
  const bypassBlockerRef = useRef(false);
  const exit = useModalCardExit(WORKSPACE_CARD_EXIT_MS);

  const navigation = useRetainedFormNavigation({
    shouldBlock: () => !bypassBlockerRef.current && shouldBlockLeave(),
    isBusy: isSubmitting,
  });

  const handoff = useFormExitHandoff({
    exitDurationMs: WORKSPACE_CARD_EXIT_MS,
    isDirty: hasUnsavedInput,
    isBusy: isSubmitting,
    formRef: layerRef,
    onDiscard: () => {
      // Discarding is the one explicit decision; the retained destination is
      // released by the exit intent under a one-shot bypass.
      bypassBlockerRef.current = true;
      options.onDiscardCommitted?.();
    },
    onContinue: navigation.clear,
    exit: (intent, kind) => {
      bypassBlockerRef.current = true;
      if (kind === "clean") {
        exit.beginClose(intent);
        return;
      }
      // The form already played the shared exit before the confirmation.
      intent();
    },
  });
  const interactiveRef = useRef(handoff.formActive);
  useEffect(() => {
    interactiveRef.current = handoff.formActive;
  }, [handoff.formActive]);

  const beginExit = (after: (() => void) | null) => {
    exit.beginClose(after ?? onClose);
  };

  const commitClose = () => {
    if (isSubmitting()) return;
    handoff.discardAndExit();
  };

  const attemptClose = () => {
    if (isSubmitting() || exit.closing || !handoff.formActive) return;
    handoff.requestExit(onClose, "close");
  };
  const attemptCloseRef = useRef(attemptClose);
  useEffect(() => {
    attemptCloseRef.current = attemptClose;
  });

  // The first blocked route/browser navigation becomes the confirmation's
  // retained exit. It is captured once, the browser returns to the form
  // address, and later Back/Forward attempts are cancelled without replacing
  // that first destination. A command in flight drops the attempt and keeps
  // the existing leave protection visible until its real outcome arrives.
  useEffect(() => {
    if (!navigation.blocked) return;
    if (!handoff.formActive) {
      navigation.resetBlocked();
      return;
    }
    if (navigation.retain()) {
      handoff.requestExit(() => navigation.release(), "navigate");
    }
  }, [handoff, navigation]);

  function releaseBlockedNavigation() {
    navigation.resetBlocked();
    navigation.clearBusyBlocked();
  }

  // Escape, Tab trapping and the first focus belong to the card. The
  // independent confirmation owns them while the form is suspended. The
  // invoker is captured at mount; focus returns to it when the card unmounts,
  // or to the fallback list entry after a route-level open/close.
  useEffect(() => {
    if (!ready) return;
    const layer = layerRef.current;
    const focusables = () =>
      Array.from(
        layer?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.offsetParent !== null);
    const handleKey = (event: KeyboardEvent) => {
      // The directory picker is a sibling of the form inside this layer.
      if (
        !interactiveRef.current ||
        layer?.querySelector(":scope > [data-modal-card]")
      )
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        attemptCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !layer?.contains(active))) {
        event.preventDefault();
        last.focus();
        return;
      }
      if (!event.shiftKey && (active === last || !layer?.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKey, true);
    return () => {
      document.removeEventListener("keydown", handleKey, true);
    };
  }, [ready]);

  // The card owns the viewport while open: background scrolling and
  // interaction stop, and the sibling list surface is inert. The shared lock
  // also reserves the measured scrollbar gutter, so hiding the scrollbar never
  // widens/reflows the background list. Cleanup restores exactly the previous
  // state so an interrupted close cannot leave a lock or padding behind. The
  // suspended form stays mounted behind the confirmation, so this lock spans
  // both cards and releases only when the journey really ends.
  useBodyScrollLock(ready);

  useEffect(() => {
    if (!ready) return;
    const layer = layerRef.current;
    const parent = layer?.parentElement;
    if (layer === null || parent === null || parent === undefined) return;
    const siblings = Array.from(parent.children).filter(
      (child): child is HTMLElement =>
        child !== layer && child instanceof HTMLElement,
    );
    const previous = siblings.map((child) => child.hasAttribute("inert"));
    for (const sibling of siblings) sibling.setAttribute("inert", "");
    if (layer && !layer.contains(document.activeElement)) {
      layer
        .querySelector<HTMLElement>(".mf-automation-create-close")
        ?.focus({ preventScroll: true });
    }
    return () => {
      siblings.forEach((sibling, index) => {
        if (!previous[index]) sibling.removeAttribute("inert");
      });
    };
  }, [ready]);

  useEffect(() => {
    if (!ready) return;
    const invoker = invokerRef.current;
    return () => {
      if (
        invoker instanceof HTMLElement &&
        invoker !== document.body &&
        document.contains(invoker)
      ) {
        // Never scroll while handing focus back: the list's preserved scroll
        // position is part of the close contract.
        invoker.focus({ preventScroll: true });
      } else {
        window.setTimeout(() => {
          const entry =
            document.getElementById(options.focusReturnId) ??
            document.getElementById("automation-create-entry");
          entry?.focus({ preventScroll: true });
        }, 0);
      }
    };
  }, [ready, options.focusReturnId]);

  const resetExit = () => {
    exit.reset();
    handoff.reset();
  };

  return {
    layerRef,
    closing: exit.closing,
    discardPromptOpen: handoff.confirmVisible,
    confirmVisible: handoff.confirmVisible,
    confirmActive: handoff.confirmActive,
    confirmExiting: handoff.confirmExiting,
    formExiting: handoff.formExiting,
    formHidden: handoff.formHidden,
    formInert: handoff.formInert,
    formActive: handoff.formActive,
    routeBlocked: navigation.busyBlocked || navigation.hasRetained,
    continueLabel: handoff.continueLabel,
    discardLabel: handoff.discardLabel,
    attemptClose,
    commitClose,
    cancelDiscard: handoff.continueEditing,
    beginExit,
    resetExit,
    releaseBlockedNavigation,
    bypassBlockerRef,
  };
}

export interface AutomationCardShellProps {
  readonly layerRef: RefObject<HTMLDivElement | null>;
  readonly closing: boolean;
  readonly busy: boolean;
  readonly title: string;
  readonly titleId: string;
  readonly description: string;
  readonly closeLabel: string;
  readonly closeDisabled: boolean;
  readonly onRequestClose: () => void;
  readonly hidden?: boolean;
  readonly inert?: boolean;
  /** The compact opening shell, before the settled form is shown. */
  readonly compact?: boolean;
  /** The compact card has already been painted for this opening. */
  readonly openingShown?: boolean;
  /** A failed or timed-out compact card takes the height its reason needs. */
  readonly answered?: boolean;
  readonly children: ReactNode;
}

const AutomationCardLayerContext = createContext<{
  readonly layerRef: RefObject<HTMLDivElement | null>;
  readonly active: boolean;
} | null>(null);

export function useAutomationCardLayer() {
  const layer = useContext(AutomationCardLayerContext);
  if (layer === null) throw new Error("Automation fields require a card layer");
  return layer;
}

/** The card layer, backdrop, dialog section and Chinese header. */
export function AutomationCardShell({
  layerRef,
  closing,
  busy,
  title,
  titleId,
  description,
  closeLabel,
  closeDisabled,
  onRequestClose,
  hidden = false,
  inert = false,
  compact = false,
  openingShown = false,
  answered = false,
  children,
}: AutomationCardShellProps) {
  return (
    <div
      ref={layerRef}
      hidden={hidden}
      inert={inert ? true : undefined}
      className={
        closing
          ? "mf-automation-create-layer mf-automation-create-layer-exiting"
          : "mf-automation-create-layer"
      }
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onRequestClose();
      }}
      data-automation-create-dialog="true"
      data-workspace-card-exit="true"
    >
      <div
        className="mf-automation-create-backdrop"
        aria-hidden="true"
        onMouseDown={(event) => {
          event.stopPropagation();
          onRequestClose();
        }}
      />
      <section
        className={[
          "mf-automation-create-dialog",
          compact ? "mf-automation-create-dialog-compact" : "",
          answered ? "mf-automation-create-dialog-answered" : "",
          openingShown ? "mf-automation-create-dialog-transition" : "",
          openingShown && !compact ? "mf-automation-create-dialog-handoff" : "",
        ]
          .filter((value) => value !== "")
          .join(" ")}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy}
      >
        <header className="mf-automation-create-header">
          <div>
            <h2 id={titleId}>{title}</h2>
            <p>{description}</p>
          </div>
          <button
            type="button"
            className="mf-automation-create-close"
            aria-label={closeLabel}
            aria-disabled={closeDisabled || undefined}
            onClick={() => {
              if (!closeDisabled) onRequestClose();
            }}
          >
            ×
          </button>
        </header>
        <div className="mf-automation-create-body">
          <AutomationCardLayerContext.Provider
            value={{ layerRef, active: !closing && !hidden && !inert }}
          >
            {children}
          </AutomationCardLayerContext.Provider>
        </div>
      </section>
    </div>
  );
}

export interface AutomationCardDiscardPromptProps {
  readonly questionId: string;
  readonly detailId: string;
  readonly continueId: string;
  readonly question: string;
  readonly detail: string;
  readonly continueLabel?: string;
  readonly discardLabel?: string;
  readonly onContinue: () => void;
  readonly onDiscard: () => void;
}

/** The pinned continue-edit/discard decision shown above the fields. */
export function AutomationCardDiscardPrompt({
  questionId,
  detailId,
  continueId,
  question,
  detail,
  continueLabel = "继续编辑",
  discardLabel = "放弃并关闭",
  onContinue,
  onDiscard,
}: AutomationCardDiscardPromptProps) {
  return (
    <div
      className="mf-automation-create-discard"
      role="alertdialog"
      aria-labelledby={questionId}
      aria-describedby={detailId}
    >
      <p id={questionId}>{question}</p>
      <p className="mf-automation-create-hint" id={detailId}>
        {detail}
      </p>
      <div className="mf-actions">
        <Button
          type="button"
          variant="secondary"
          id={continueId}
          onClick={onContinue}
        >
          {continueLabel}
        </Button>
        <Button type="button" onClick={onDiscard}>
          {discardLabel}
        </Button>
      </div>
    </div>
  );
}
