/**
 * Shared Notification card lifecycle.
 *
 * Every Notification surface opens one card over its own list. The card uses
 * the shared `ModalCardShell` presentation (V2-UX-007) and adds only the
 * Notification-specific leaving rules:
 *
 * - Escape, the close control, the backdrop and browser back share one guard;
 * - an in-flight command refuses every conflicting exit;
 * - unsaved input offers an explicit continue/discard choice instead of a
 *   second gesture;
 * - a hard reload is protected while input or a command is still open;
 * - a deliberate navigation after a known command result bypasses the guard.
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ModalCardShell,
  useModalCardExit,
  WORKSPACE_CARD_EXIT_MS,
  useModalLayer,
} from "../../../shared/ui/modal-card";
import { CardOpeningSurface } from "../../../shared/ui/CardOpening";
import type { NotificationOpenPhase } from "./notification-opening";
import {
  FormDiscardConfirmation,
  useFormExitHandoff,
  useRetainedFormNavigation,
} from "../../../shared/ui/form-exit";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { useAuthToken } from "../../../shared/api/auth-context";
import { beginMissingDefinitionReadback } from "./notification-inventory-readback";
import type {
  WebhookFormIssue,
  WebhookFormValues,
} from "./notification-presentation";

export const NOTIFICATION_DISCARD_CONTINUE_ID =
  "notification-card-discard-continue";
export const NOTIFICATION_SAVE_REVIEW_CHECK_ID =
  "notification-save-review-check";

export interface NotificationSaveReviewFeedback {
  readonly title: string;
  readonly message: string;
}

export type NotificationSaveReviewState =
  NotificationSaveReviewFeedback | "dismissed" | null;

export const notificationSaveConflictFeedback: NotificationSaveReviewFeedback =
  {
    title: "配置已更新，未保存",
    message: "输入已保留。请先核对当前配置。",
  };

export const notificationSaveSignInFeedback: NotificationSaveReviewFeedback = {
  title: "已重新登录",
  message: "输入已保留，未重发。核对后可再次保存。",
};

export function notificationSavePreflightFailure(
  reason: "identity" | "storage",
): NotificationSaveReviewFeedback {
  return {
    title: "本次未提交，没有写入",
    message:
      reason === "identity"
        ? "浏览器无法生成请求身份。请更新浏览器后，再保存。"
        : "浏览器无法保存核对信息。请恢复此站点的会话存储后，再保存。",
  };
}

export function useNotificationSaveFailure() {
  const [feedback, setFeedback] =
    useState<NotificationSaveReviewFeedback | null>(null);
  const [fieldIssue, setFieldIssue] = useState<WebhookFormIssue | null>(null);

  return {
    feedback,
    fieldIssue,
    setFeedback,
    refuseField: (issue: WebhookFormIssue) => {
      setFieldIssue(issue);
      setFeedback({
        title: "本次未保存",
        message: `${issue.message} 输入已保留。`,
      });
    },
    changeFields: (patch: Partial<WebhookFormValues>) => {
      if (fieldIssue !== null && fieldIssue.field in patch) {
        setFieldIssue(null);
        setFeedback(null);
      }
    },
  };
}

export function NotificationSaveReview({
  feedback,
  checking,
  returnFocusId = NOTIFICATION_SAVE_REVIEW_CHECK_ID,
  revealReturnFocus = false,
  onRecheck,
  onDismiss,
}: {
  readonly feedback: NotificationSaveReviewState;
  readonly checking: boolean;
  readonly returnFocusId?: string;
  readonly revealReturnFocus?: boolean;
  readonly onRecheck?: () => void;
  readonly onDismiss: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
  }, [feedback]);

  if (feedback === null || feedback === "dismissed") return null;
  return (
    <div className="mf-notification-save-review" role="alert">
      <span className="mf-notification-save-review-mark" aria-hidden="true">
        !
      </span>
      <div>
        <strong>{feedback.title}</strong>
        <p>{feedback.message}</p>
        {onRecheck !== undefined && (
          <button
            type="button"
            className="mf-button mf-button-secondary mf-notification-save-review-recheck"
            aria-busy={checking || undefined}
            onClick={onRecheck}
          >
            重新读取
          </button>
        )}
      </div>
      <button
        ref={closeRef}
        type="button"
        className="mf-modal-close"
        aria-label="关闭提示"
        disabled={checking}
        onClick={() => {
          onDismiss();
          window.setTimeout(() => {
            document
              .getElementById(returnFocusId)
              ?.focus({ preventScroll: !revealReturnFocus });
          }, 0);
        }}
      >
        ×
      </button>
    </div>
  );
}

export function NotificationSaveChecked({
  saveButtonId,
  identifierId,
}: {
  readonly saveButtonId: string;
  readonly identifierId?: string;
}) {
  const [visible, setVisible] = useState(true);
  useLayoutEffect(() => {
    const save = document.getElementById(saveButtonId);
    if (save instanceof HTMLButtonElement && !save.disabled) {
      save.focus({ preventScroll: true });
    } else if (identifierId !== undefined) {
      document.getElementById(identifierId)?.focus();
    }
  }, [saveButtonId, identifierId]);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(false), 4_000);
    return () => window.clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return createPortal(
    <div className="mf-storage-success-feedback mf-notification-outcome">
      <div className="mf-storage-success-toast" role="status">
        <span aria-hidden="true">✓</span>
        <span>已核对当前配置</span>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Start the one list reread when an explicit missing-object failure card
 * appears. The card's unmount after its exit releases the held list and
 * presents the read result.
 */
export function useMissingObjectReadback(
  missing: boolean,
  scope: string,
): void {
  const token = useAuthToken();
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!missing || token === null) return undefined;
    if (cleanupRef.current === null) {
      cleanupRef.current = beginMissingDefinitionReadback(token, scope);
    }
    return () => {
      const current = cleanupRef.current;
      cleanupRef.current = null;
      current?.();
    };
  }, [missing, scope, token]);
}

export interface NotificationCardGuardOptions {
  /** A command is in flight; no exit may abandon or repeat it. */
  readonly busy: boolean;
  /** The card currently owns input that differs from its saved baseline. */
  readonly dirty: boolean;
  /** The final navigation for a legal close/discard. */
  readonly onClose: () => void;
  /** Clear page-owned input after the operator explicitly discards it. */
  readonly onDiscard: () => void;
  readonly firstFieldId: string;
  readonly fallbackFocusId?: string;
  /**
   * The card exists on screen. While the opening is still inside its silent
   * first half second nothing is painted, so this layer owns no scroll lock,
   * no background inertness and no focus trap.
   */
  readonly painted?: boolean;
}

export type NotificationLeavePromptMode = "busy" | "discard" | "clean";

export interface NotificationCardGuard {
  readonly layerRef: ReturnType<typeof useModalLayer>["layerRef"];
  readonly closing: boolean;
  readonly discardPromptOpen: boolean;
  readonly promptMode: NotificationLeavePromptMode;
  readonly confirmActive: boolean;
  readonly confirmExiting: boolean;
  readonly formHidden: boolean;
  readonly formInert: boolean;
  readonly formExiting: boolean;
  readonly continueLabel: string;
  readonly discardLabel: string;
  readonly attemptClose: () => void;
  readonly commitDiscard: () => void;
  readonly cancelDiscard: () => void;
  /**
   * Run a deliberate transition to another route without an exit prompt.
   */
  readonly guardNavigation: (navigate: () => void) => void;
  /** Play the settled command's exit before handing off to the list. */
  readonly closeAfterCommand: (navigate: () => void) => void;
}

export function useNotificationCardGuard(
  options: NotificationCardGuardOptions,
): NotificationCardGuard {
  const { busy, dirty, onClose, onDiscard } = options;
  const painted = options.painted ?? true;
  const stateRef = useRef({ busy, dirty });
  useEffect(() => {
    stateRef.current = { busy, dirty };
  }, [busy, dirty]);
  const bypassRef = useRef(false);
  const exit = useModalCardExit(WORKSPACE_CARD_EXIT_MS);
  const formLayerRef = useRef<HTMLDivElement | null>(null);

  const navigation = useRetainedFormNavigation({
    // An idle form lets the browser leave directly: the unsaved input is
    // dropped with the card and nothing is replayed. Only the one command in
    // flight holds the in-app Back until its own result is shown.
    shouldBlock: () => !bypassRef.current && stateRef.current.busy,
    enableBeforeUnload: () => false,
    isBusy: () => stateRef.current.busy,
  });

  const handoff = useFormExitHandoff({
    isDirty: () => stateRef.current.dirty,
    isBusy: () => stateRef.current.busy,
    formRef: formLayerRef,
    exitDurationMs: WORKSPACE_CARD_EXIT_MS,
    onDiscard: () => {
      bypassRef.current = true;
      onDiscard();
    },
    onContinue: navigation.clear,
    exit: (intent, kind) => {
      bypassRef.current = true;
      if (kind === "clean") {
        exit.beginClose(intent);
        return;
      }
      intent();
    },
  });

  const attemptCloseRef = useRef<() => void>(() => {});
  const { layerRef } = useModalLayer({
    onEscape: () => attemptCloseRef.current(),
    escapeDisabled: () => stateRef.current.busy || !handoff.formActive,
    active: handoff.formActive && painted,
    scrollLock: painted,
    fallbackFocusId: options.fallbackFocusId,
  });
  useEffect(() => {
    formLayerRef.current = layerRef.current;
  });

  const attemptClose = () => {
    if (stateRef.current.busy || exit.closing || !handoff.formActive) return;
    handoff.requestExit(onClose, "close");
  };
  useEffect(() => {
    attemptCloseRef.current = attemptClose;
  });

  // The first blocked navigation owns the confirmation's exact destination;
  // any later Back/Forward while it is open is cancelled, never substituted.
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

  const guardNavigation = (navigate: () => void) => {
    bypassRef.current = true;
    navigation.clear();
    navigate();
  };

  const promptOpen = handoff.confirmVisible;
  const promptMode: NotificationLeavePromptMode = busy
    ? "busy"
    : dirty
      ? "discard"
      : "clean";

  return {
    layerRef,
    closing: exit.closing,
    discardPromptOpen: promptOpen,
    promptMode,
    confirmActive: handoff.confirmActive,
    confirmExiting: handoff.confirmExiting,
    formHidden: handoff.formHidden,
    formInert: handoff.formInert,
    formExiting: handoff.formExiting,
    continueLabel: handoff.continueLabel,
    discardLabel: handoff.discardLabel,
    attemptClose,
    commitDiscard: handoff.discardAndExit,
    cancelDiscard: handoff.continueEditing,
    guardNavigation,
    closeAfterCommand: (navigate) =>
      exit.beginClose(() => guardNavigation(navigate)),
  };
}

/**
 * The independent discard confirmation shared by the Webhook editor pages.
 * A card that is not dirty never mounts it.
 */
export function NotificationDiscardConfirmation({
  guard,
}: {
  readonly guard: NotificationCardGuard;
}) {
  if (!guard.discardPromptOpen) return null;
  return (
    <FormDiscardConfirmation
      workspaceExit
      active={guard.confirmActive}
      exiting={guard.confirmExiting}
      continueLabel={guard.continueLabel}
      discardLabel={guard.discardLabel}
      onContinue={guard.cancelDiscard}
      onDiscard={guard.commitDiscard}
    />
  );
}

/**
 * The opening stage of one Notification read card.
 *
 * The silent half second renders nothing at all, so the list keeps its focus,
 * scroll and keyboard. Every later stage is the same card: the compact loading
 * mark, its failure or timeout mark and the settled content share one body, and
 * the settled content grows this card from its own measured compact box.
 */
export type NotificationOpeningPresentation = {
  readonly phase: NotificationOpenPhase;
  readonly shown: boolean;
};

export interface NotificationCardProps {
  readonly layerRef: ReturnType<typeof useModalLayer>["layerRef"];
  readonly closing: boolean;
  readonly busy: boolean;
  readonly savePending?: boolean;
  readonly title: string;
  readonly titleId: string;
  readonly accessibleName?: string;
  readonly description?: ReactNode;
  readonly closeDisabled: boolean;
  readonly closeButtonId?: string;
  readonly closeLabel?: string;
  readonly onRequestClose: () => void;
  readonly role?: "dialog" | "alertdialog";
  readonly hidden?: boolean;
  readonly inert?: boolean;
  readonly size?: "form" | "detail";
  readonly footer?: ReactNode;
  readonly children: ReactNode;
  /** A bounded opening: compact mark, settled content and close-only recovery. */
  readonly opening?: NotificationOpeningPresentation;
  /** One bounded reason line under the opening's failure mark. */
  readonly openingDetail?: ReactNode;
  /** Extra classes for a card whose settled shell differs from the baseline. */
  readonly cardClassName?: string;
  /** Extra classes for the settled card body. */
  readonly bodyClassName?: string;
}

/** The one compact read card's only action: close and return to the entry. */
function NotificationOpeningDismiss({
  onRequestClose,
  onFocus,
}: {
  readonly onRequestClose: () => void;
  readonly onFocus?: () => void;
}) {
  return (
    <button
      type="button"
      className="mf-button mf-button-primary mf-card-opening-dismiss"
      onFocus={onFocus}
      onClick={onRequestClose}
    >
      关闭
    </button>
  );
}

/**
 * The card takes the operator's focus when its compact stage is painted.
 * Nothing was mounted before that, so the background list keeps the keyboard
 * for the silent first half second. The compact stage's only control is the
 * dismiss button; once the settled stage replaces it that button is gone, so
 * focus moves to this card's own close control instead of falling back to the
 * page body.
 */
function useNotificationOpeningFocus(
  layerRef: ReturnType<typeof useModalLayer>["layerRef"],
  phase: NotificationOpenPhase,
  dismissFocusedRef: { current: boolean },
) {
  const previousPhase = useRef<NotificationOpenPhase>("reading");
  useLayoutEffect(() => {
    const layer = layerRef.current;
    const previous = previousPhase.current;
    previousPhase.current = phase;
    if (layer === null) return;
    if (
      previous === "loading" &&
      phase === "ready" &&
      dismissFocusedRef.current
    ) {
      dismissFocusedRef.current = false;
      const footerClose = Array.from(
        layer.querySelectorAll<HTMLElement>(
          ".mf-modal-footer button:not(:disabled)",
        ),
      ).find((button) => button.textContent?.trim() === "关闭");
      if (footerClose !== undefined) {
        footerClose.focus({ preventScroll: true });
        return;
      }
      layer
        .querySelector<HTMLElement>(".mf-modal-close")
        ?.focus({ preventScroll: true });
      return;
    }
    if (layer.contains(document.activeElement)) return;
    const target =
      layer.querySelector<HTMLElement>(".mf-modal-close") ??
      layer.querySelector<HTMLElement>(".mf-card-opening-dismiss") ??
      layer.querySelector<HTMLElement>("button:not(:disabled)");
    target?.focus({ preventScroll: true });
  }, [dismissFocusedRef, layerRef, phase]);
}

/**
 * While the opening is still silent, nothing owns the keyboard, so the card's
 * own layer cannot hear Escape. This listener ends the opening in place: the
 * list keeps its focus, scroll and keyboard, no layer is mounted, and a later
 * stage mounts the untouched card for a new entry only.
 */
function useSilentOpeningEscape(
  phase: NotificationOpenPhase,
  onRequestClose: () => void,
) {
  const closeRef = useRef(onRequestClose);
  useEffect(() => {
    closeRef.current = onRequestClose;
  });
  useEffect(() => {
    if (phase !== "reading") return undefined;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      closeRef.current();
    };
    document.addEventListener("keydown", handleKey, true);
    return () => document.removeEventListener("keydown", handleKey, true);
  }, [phase]);
}

/** One card shell for the six Notification surfaces. */
export function NotificationCard({
  layerRef,
  closing,
  busy,
  savePending = false,
  title,
  titleId,
  accessibleName,
  description,
  closeDisabled,
  closeButtonId,
  closeLabel = "关闭通知卡片",
  onRequestClose,
  role,
  hidden = false,
  inert = false,
  size = "detail",
  footer,
  children,
  opening,
  openingDetail,
  cardClassName,
  bodyClassName,
}: NotificationCardProps) {
  const phase = opening?.phase ?? "ready";
  const dismissFocusedRef = useRef(false);
  useNotificationOpeningFocus(layerRef, phase, dismissFocusedRef);
  useSilentOpeningEscape(phase, onRequestClose);
  useLayoutEffect(() => {
    if (!savePending) return;
    const holdTab = (event: KeyboardEvent) => {
      if (
        event.key === "Tab" &&
        event.target instanceof Node &&
        layerRef.current?.contains(event.target)
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    // Run before the shared modal's document-level Tab loop.
    window.addEventListener("keydown", holdTab, true);
    return () => window.removeEventListener("keydown", holdTab, true);
  }, [layerRef, savePending]);
  if (phase === "reading") return null;
  const compact = phase !== "ready";
  const answered = phase === "failed" || phase === "timeout";
  const classes = [
    cardClassName ?? "",
    size === "form"
      ? "mf-notification-form-card"
      : "mf-notification-detail-card",
    compact ? "mf-card-opening-compact" : "",
    answered ? "mf-card-opening-answered" : "",
  ]
    .filter((value) => value !== "")
    .join(" ");
  return (
    <ModalCardShell
      workspaceExit
      layerRef={layerRef}
      closing={closing}
      busy={compact ? phase === "loading" : busy}
      title={title}
      titleId={titleId}
      accessibleName={accessibleName}
      description={compact ? null : description}
      closeLabel={closeLabel}
      closeButtonId={closeButtonId}
      closeDisabled={closeDisabled}
      onRequestClose={onRequestClose}
      role={role}
      hidden={hidden}
      inert={inert}
      size={size}
      cardClassName={classes}
      bodyClassName={
        compact
          ? "mf-card-opening-body"
          : (bodyClassName ?? "mf-notification-card-body")
      }
      footerClassName={
        opening !== undefined && opening.shown && phase === "ready"
          ? "mf-card-opening-footer-in"
          : undefined
      }
      footer={
        compact ? (
          <NotificationOpeningDismiss
            onRequestClose={onRequestClose}
            onFocus={() => {
              dismissFocusedRef.current = true;
            }}
          />
        ) : (
          footer
        )
      }
    >
      {opening === undefined ? (
        children
      ) : (
        // One surface instance for every stage of this opening: the compact
        // box it measured is the box the settled card grows from, and the
        // leaving loading mark fades out inside the same card instead of a
        // second card replacing it.
        <CardOpeningSurface
          phase={
            phase === "timeout"
              ? "timeout"
              : phase === "failed"
                ? "failed"
                : phase === "ready"
                  ? "ready"
                  : "loading"
          }
          shown={opening.shown}
          detail={openingDetail ?? null}
        >
          {phase === "ready" ? children : null}
        </CardOpeningSurface>
      )}
    </ModalCardShell>
  );
}

/** The stable inside-card status state used while a read or command runs. */
export function NotificationCardStatus({
  variant = "info",
  title,
  children,
}: {
  readonly variant?: "info" | "error" | "success" | "warning";
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="mf-notification-card-status">
      <StatusBanner variant={variant} title={title}>
        {children}
      </StatusBanner>
    </div>
  );
}

/**
 * A previously addressable Webhook card now lives over the Webhook list.
 *
 * The old card address still resolves through its existing permission checks,
 * but the browser address becomes the Webhook list immediately. Closing the
 * card then stays on that list instead of leaving a stale card address.
 */
export function useNotificationListCardAddress(): void {
  useEffect(() => {
    if (window.location.pathname === "/operations/notifications") return;
    window.history.replaceState(
      window.history.state,
      "",
      "/operations/notifications",
    );
  }, []);
}

/**
 * Retain the last successful read while a later refresh fails.
 *
 * The API returns a bounded read-failure document for a 5xx/transport
 * problem. Replacing a card that just completed a known command with a bare
 * failure would erase that command result, so the card keeps the last
 * successfully read durable snapshot and labels it as stale until the read
 * recovers. The retained snapshot is never presented as current truth.
 */
export function useLastSuccessfulRead<T>(value: T | null): T | null {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    if (value !== null) ref.current = value;
  }, [value]);
  // Reading the latest successful snapshot is the hook's presentation
  // contract; the ref is written in an effect, never during render.
  // eslint-disable-next-line react-hooks/refs
  return value ?? ref.current;
}
