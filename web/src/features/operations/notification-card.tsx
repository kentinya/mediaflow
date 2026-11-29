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

import { useEffect, useRef, type ReactNode } from "react";
import { useBlocker } from "@tanstack/react-router";
import {
  ModalCardShell,
  useModalCardExit,
  useModalLayer,
} from "../../shared/ui/modal-card";
import {
  FormDiscardConfirmation,
  useFormExitHandoff,
} from "../../shared/ui/form-exit";
import { StatusBanner } from "../../shared/ui/StatusBanner";

export const NOTIFICATION_DISCARD_CONTINUE_ID =
  "notification-card-discard-continue";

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
  /** The exact Webhook draft this form would discard. */
  readonly discardDetail?: string;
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
  readonly discardDetail: string;
  readonly attemptClose: () => void;
  readonly commitDiscard: () => void;
  readonly cancelDiscard: () => void;
  /**
   * Run a deliberate navigation after a known command result. The guard is
   * bypassed once; the resulting destination owns its own card/read state.
   */
  readonly guardNavigation: (navigate: () => void) => void;
}

export function useNotificationCardGuard(
  options: NotificationCardGuardOptions,
): NotificationCardGuard {
  const { busy, dirty, onClose, onDiscard } = options;
  const stateRef = useRef({ busy, dirty });
  useEffect(() => {
    stateRef.current = { busy, dirty };
  }, [busy, dirty]);
  const bypassRef = useRef(false);
  const retainedNavigationRef = useRef(false);
  const exit = useModalCardExit();
  const formLayerRef = useRef<HTMLDivElement | null>(null);

  const blocker = useBlocker({
    shouldBlockFn: () =>
      !bypassRef.current && (stateRef.current.busy || stateRef.current.dirty),
    withResolver: true,
  });
  const blockerRef = useRef(blocker);
  useEffect(() => {
    blockerRef.current = blocker;
  });

  const handoff = useFormExitHandoff({
    isDirty: () => stateRef.current.dirty,
    isBusy: () => stateRef.current.busy,
    formRef: formLayerRef,
    onDiscard: () => {
      bypassRef.current = true;
      onDiscard();
    },
    onContinue: () => {
      retainedNavigationRef.current = false;
      const current = blockerRef.current;
      if (current.status === "blocked") current.reset();
    },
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
    active: handoff.formActive,
    fallbackFocusId: options.fallbackFocusId,
  });
  useEffect(() => {
    formLayerRef.current = layerRef.current;
  });

  const attemptClose = () => {
    if (stateRef.current.busy || exit.closing || !handoff.formActive) return;
    const current = blockerRef.current;
    retainedNavigationRef.current = current.status === "blocked";
    handoff.requestExit(
      current.status === "blocked" ? () => current.proceed() : onClose,
      current.status === "blocked" ? "navigate" : "close",
    );
  };
  useEffect(() => {
    attemptCloseRef.current = attemptClose;
  });

  // A held route/browser Back reaches the same independent confirmation.
  useEffect(() => {
    if (blocker.status !== "blocked" || !handoff.formActive) return;
    retainedNavigationRef.current = true;
    handoff.requestExit(() => blocker.proceed(), "navigate");
  }, [blocker, handoff, handoff.formActive, handoff.requestExit]);

  useEffect(() => {
    if (
      handoff.confirmVisible &&
      blocker.status === "blocked" &&
      !retainedNavigationRef.current
    ) {
      blocker.reset();
    }
  }, [blocker, handoff.confirmVisible]);

  const guardNavigation = (navigate: () => void) => {
    bypassRef.current = true;
    navigate();
  };

  const promptOpen = handoff.confirmVisible;
  const promptMode: NotificationLeavePromptMode = busy
    ? "busy"
    : dirty
      ? "discard"
      : "clean";

  useEffect(() => {
    if (!busy && !dirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [busy, dirty]);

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
    discardDetail:
      options.discardDetail ??
      "将丢弃本次未保存的 Webhook 输入；当前生效配置不会被修改。",
    attemptClose,
    commitDiscard: handoff.discardAndExit,
    cancelDiscard: handoff.continueEditing,
    guardNavigation,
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
      active={guard.confirmActive}
      exiting={guard.confirmExiting}
      detail={guard.discardDetail}
      continueLabel={guard.continueLabel}
      discardLabel={guard.discardLabel}
      onContinue={guard.cancelDiscard}
      onDiscard={guard.commitDiscard}
    />
  );
}

export interface NotificationCardProps {
  readonly layerRef: ReturnType<typeof useModalLayer>["layerRef"];
  readonly closing: boolean;
  readonly busy: boolean;
  readonly title: string;
  readonly titleId: string;
  readonly description?: ReactNode;
  readonly closeDisabled: boolean;
  readonly onRequestClose: () => void;
  readonly hidden?: boolean;
  readonly inert?: boolean;
  readonly size?: "form" | "detail";
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}

/** One card shell for the six Notification surfaces. */
export function NotificationCard({
  layerRef,
  closing,
  busy,
  title,
  titleId,
  description,
  closeDisabled,
  onRequestClose,
  hidden = false,
  inert = false,
  size = "detail",
  footer,
  children,
}: NotificationCardProps) {
  return (
    <ModalCardShell
      layerRef={layerRef}
      closing={closing}
      busy={busy}
      title={title}
      titleId={titleId}
      description={description}
      closeLabel="关闭通知卡片"
      closeDisabled={closeDisabled}
      onRequestClose={onRequestClose}
      hidden={hidden}
      inert={inert}
      size={size}
      bodyClassName="mf-notification-card-body"
      footer={footer}
    >
      {children}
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
