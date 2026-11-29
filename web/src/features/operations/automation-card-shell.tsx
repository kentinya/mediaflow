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

import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { useBlocker } from "@tanstack/react-router";
import { Button } from "../../shared/ui/Button";
import {
  useBodyScrollLock,
  useModalCardExit,
} from "../../shared/ui/modal-card";
import { useFormExitHandoff } from "../../shared/ui/form-exit";

export const AUTOMATION_CARD_EXIT_MS = 160;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export interface AutomationCardExitOptions {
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
  /** The exact draft this form would discard. */
  readonly discardDetail: string;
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
  readonly discardDetail: string;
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
  const layerRef = useRef<HTMLDivElement | null>(null);
  const invokerRef = useRef<Element | null>(
    typeof document === "undefined" ? null : document.activeElement,
  );
  const bypassBlockerRef = useRef(false);
  const blockersResetRef = useRef<(() => void) | null>(null);
  const retainedNavigationRef = useRef(false);
  const exit = useModalCardExit();

  const blocker = useBlocker({
    shouldBlockFn: () => !bypassBlockerRef.current && shouldBlockLeave(),
    withResolver: true,
  });
  useEffect(() => {
    blockersResetRef.current =
      blocker.status === "blocked" ? blocker.reset : null;
  }, [blocker]);
  const blockerRef = useRef(blocker);
  useEffect(() => {
    blockerRef.current = blocker;
  });

  const handoff = useFormExitHandoff({
    isDirty: hasUnsavedInput,
    isBusy: isSubmitting,
    formRef: layerRef,
    onDiscard: () => {
      // Discarding is the one explicit decision; release the held navigation
      // with the same one-shot bypass before the retained intent runs.
      bypassBlockerRef.current = true;
      options.onDiscardCommitted?.();
    },
    onContinue: () => {
      retainedNavigationRef.current = false;
      const current = blockerRef.current;
      if (current.status === "blocked") current.reset();
    },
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
    const blocked = blocker.status === "blocked";
    retainedNavigationRef.current = blocked;
    handoff.requestExit(
      blocked ? () => blocker.proceed() : onClose,
      blocked ? "navigate" : "close",
    );
  };
  const attemptCloseRef = useRef(attemptClose);
  useEffect(() => {
    attemptCloseRef.current = attemptClose;
  });

  // Browser Back / route navigation is the same close gesture: it opens the
  // independent confirmation and only the explicit discard releases it.
  useEffect(() => {
    if (blocker.status !== "blocked" || !handoff.formActive) return;
    retainedNavigationRef.current = true;
    handoff.requestExit(() => blocker.proceed(), "navigate");
  }, [blocker, handoff, handoff.formActive, handoff.requestExit]);

  // A later Back while the confirmation is already open is the same single
  // decision, not a second navigation: drop it unless it is the navigation
  // this confirmation is holding.
  useEffect(() => {
    if (
      handoff.confirmVisible &&
      blocker.status === "blocked" &&
      !retainedNavigationRef.current
    ) {
      blocker.reset();
    }
  }, [blocker, handoff.confirmVisible]);

  function releaseBlockedNavigation() {
    const reset = blockersResetRef.current;
    blockersResetRef.current = null;
    if (reset !== null) reset();
  }

  // Escape, Tab trapping and the first focus belong to the card. The
  // independent confirmation owns them while the form is suspended. The
  // invoker is captured at mount; focus returns to it when the card unmounts,
  // or to the fallback list entry after a route-level open/close.
  useEffect(() => {
    const layer = layerRef.current;
    const focusables = () =>
      Array.from(
        layer?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.offsetParent !== null);
    const handleKey = (event: KeyboardEvent) => {
      if (!interactiveRef.current) return;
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
  }, []);

  // The card owns the viewport while open: background scrolling and
  // interaction stop, and the sibling list surface is inert. The shared lock
  // also reserves the measured scrollbar gutter, so hiding the scrollbar never
  // widens/reflows the background list. Cleanup restores exactly the previous
  // state so an interrupted close cannot leave a lock or padding behind. The
  // suspended form stays mounted behind the confirmation, so this lock spans
  // both cards and releases only when the journey really ends.
  useBodyScrollLock();

  useEffect(() => {
    const layer = layerRef.current;
    const parent = layer?.parentElement;
    if (layer === null || parent === null || parent === undefined) return;
    const siblings = Array.from(parent.children).filter(
      (child): child is HTMLElement =>
        child !== layer && child instanceof HTMLElement,
    );
    const previous = siblings.map((child) => child.hasAttribute("inert"));
    for (const sibling of siblings) sibling.setAttribute("inert", "");
    return () => {
      siblings.forEach((sibling, index) => {
        if (!previous[index]) sibling.removeAttribute("inert");
      });
    };
  }, []);

  useEffect(
    () => () => {
      const invoker = invokerRef.current;
      if (invoker instanceof HTMLElement && document.contains(invoker)) {
        // Never scroll while handing focus back: the list's preserved scroll
        // position is part of the close contract.
        invoker.focus({ preventScroll: true });
      } else {
        window.setTimeout(() => {
          document
            .getElementById(options.focusReturnId)
            ?.focus({ preventScroll: true });
        }, 0);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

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
    discardDetail: options.discardDetail,
    routeBlocked: blocker.status === "blocked",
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
  readonly children: ReactNode;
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
        className="mf-automation-create-dialog"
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
            disabled={closeDisabled}
            onClick={onRequestClose}
          >
            ×
          </button>
        </header>
        <div className="mf-automation-create-body">{children}</div>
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
