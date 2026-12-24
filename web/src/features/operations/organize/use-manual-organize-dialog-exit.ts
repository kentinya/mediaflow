import { useBlocker } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useFormExitHandoff } from "../../../shared/ui/form-exit";
import {
  useModalCardExit,
  WORKSPACE_CARD_EXIT_MS,
  useModalLayer,
} from "../../../shared/ui/modal-card";

interface ManualOrganizeDialogExitOptions {
  readonly filesHost: boolean;
  readonly closeLocked: boolean;
  readonly hasUnsavedDrafts: boolean;
  readonly fallbackFocusId: string;
  readonly onClose: () => void;
  readonly discardDrafts: () => void;
}

export function useManualOrganizeDialogExit({
  filesHost,
  closeLocked,
  hasUnsavedDrafts,
  fallbackFocusId,
  onClose,
  discardDrafts,
}: ManualOrganizeDialogExitOptions) {
  const { closing, beginClose } = useModalCardExit(
    filesHost ? undefined : WORKSPACE_CARD_EXIT_MS,
  );
  const formLayerRef = useRef<HTMLDivElement | null>(null);
  const handoffBypassRef = useRef(false);
  const allowNavigation = () => {
    handoffBypassRef.current = true;
  };
  const confirmingRef = useRef(false);
  const retainedNavigationRef = useRef(false);
  const dirtyRef = useRef(hasUnsavedDrafts);
  const closeLockedRef = useRef(closeLocked);
  useEffect(() => {
    dirtyRef.current = hasUnsavedDrafts;
    closeLockedRef.current = closeLocked;
  });

  const blocker = useBlocker({
    shouldBlockFn: () =>
      !handoffBypassRef.current &&
      (closeLockedRef.current || dirtyRef.current || confirmingRef.current),
    withResolver: true,
  });
  const blockerRef = useRef(blocker);
  useEffect(() => {
    blockerRef.current = blocker;
  });

  const handoff = useFormExitHandoff({
    exitDurationMs: filesHost ? undefined : WORKSPACE_CARD_EXIT_MS,
    isDirty: () => dirtyRef.current,
    isBusy: () => closeLockedRef.current,
    formRef: formLayerRef,
    onDiscard: () => {
      // Discard is one explicit decision for these local correction drafts.
      // Saved choices, the Task pin, admitted work and results stay untouched.
      discardDrafts();
      allowNavigation();
    },
    onContinue: () => {
      const current = blockerRef.current;
      if (current.status === "blocked") current.reset();
      retainedNavigationRef.current = false;
    },
    exit: (intent, kind) => {
      allowNavigation();
      if (kind === "clean") {
        beginClose(intent);
        return;
      }
      // The form already played the shared exit before the confirmation.
      intent();
    },
  });
  useEffect(() => {
    confirmingRef.current = handoff.confirmVisible;
  }, [handoff.confirmVisible]);

  // A route/browser Back that the blocker holds pins the same independent
  // confirmation; only its explicit discard releases the retained navigation.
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

  // The unknown-response reconciliation and an in-flight commit are durable
  // facts the operator must keep: drop the blocked navigation, never the
  // reconciliation. Once the journey is safe again the block releases without
  // navigating away on its own.
  useEffect(() => {
    if (
      blocker.status === "blocked" &&
      !handoff.confirmVisible &&
      !closeLocked &&
      !hasUnsavedDrafts
    ) {
      blocker.reset();
    }
  }, [blocker, closeLocked, hasUnsavedDrafts, handoff.confirmVisible]);

  const attemptClose = () => {
    if (closeLocked || closing || !handoff.formActive) return;
    const current = blockerRef.current;
    retainedNavigationRef.current = current.status === "blocked";
    handoff.requestExit(
      current.status === "blocked" ? () => current.proceed() : onClose,
      current.status === "blocked" ? "navigate" : "close",
    );
  };
  /** Close after an accepted command without prompting for a draft decision. */
  const commitClose = () => {
    allowNavigation();
    beginClose(onClose);
  };
  const layer = useModalLayer({
    onEscape: attemptClose,
    escapeDisabled: () => closeLocked || !handoff.formActive,
    active: handoff.formActive,
    fallbackFocusId,
  });
  useEffect(() => {
    formLayerRef.current = layer.layerRef.current;
  });

  return {
    layerRef: layer.layerRef,
    closing,
    handoff,
    attemptClose,
    commitClose,
    allowNavigation,
  };
}

export function useManualOrganizeStage(
  filesHost: boolean,
  stageTransitionKey: string,
) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const renderedStageKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    const previous = renderedStageKey.current;
    renderedStageKey.current = stageTransitionKey;
    const stage = stageRef.current;
    if (previous === null || previous === stageTransitionKey || stage === null)
      return;
    stage.removeAttribute("data-organize-arrival");
    if (
      filesHost &&
      previous.startsWith("preparation:") &&
      stageTransitionKey.startsWith("preparation:")
    ) {
      return;
    }
    // Commit the new content and its actions together. Animate just this live
    // stage in the stable card, without retaining a second copy of the form.
    const scroller = stage.closest<HTMLElement>(".mf-organize-dialog-body");
    if (scroller !== null) scroller.scrollTop = 0;
    if (document.activeElement === document.body)
      stage.focus({ preventScroll: true });
    // The analysis panel animates independently of the file header.
    if (
      stageTransitionKey === "handoff" ||
      (previous === "handoff" && stageTransitionKey === "confirm") ||
      stageTransitionKey.endsWith(":analysis")
    )
      return;
    stage.getBoundingClientRect();
    stage.setAttribute(
      "data-organize-arrival",
      previous.endsWith(":analysis") &&
        (stageTransitionKey === "overview" ||
          stageTransitionKey === previous.slice(0, -":analysis".length))
        ? "analysis-result"
        : "",
    );
  }, [filesHost, stageTransitionKey]);

  return stageRef;
}
