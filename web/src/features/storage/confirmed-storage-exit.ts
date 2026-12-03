import { useLayoutEffect, type RefObject } from "react";

/** Keep a successful Storage command's layer mounted until its CSS exit ends. */
export function useConfirmedStorageExit(
  layerRef: RefObject<HTMLDivElement | null>,
  onFinished: (() => void) | null,
): void {
  useLayoutEffect(() => {
    if (onFinished === null) return;
    const parts = layerRef.current!.querySelectorAll(
      ":scope > .mf-modal-backdrop, :scope > .mf-modal-card",
    );
    const animations = Array.from(parts).flatMap(
      (part) => part.getAnimations?.() ?? [],
    );
    if (animations.length === 0) {
      onFinished();
      return;
    }
    // Measure from the committed CSS exit. Reduced motion has no animations,
    // and switching to it cancels animations that were already playing.
    let mounted = true;
    void Promise.allSettled(
      animations.map((animation) => animation.finished),
    ).then(() => {
      if (mounted) onFinished();
    });
    return () => {
      mounted = false;
    };
  }, [layerRef, onFinished]);
}
