import { useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { ExplorePageModel } from "../../entities/explore/explore";
import {
  EMPTY_EXPLORE_WINDOW,
  extendExploreWindow,
  posterIdentity,
  windowItems,
  type ExploreWindow,
} from "./explore-window";

interface ScrollAnchor {
  readonly identity: string;
  readonly top: number;
  readonly restoreFocus: boolean;
}

export interface ExplorePosition {
  readonly top: number;
  readonly anchor: ScrollAnchor | null;
}

function cards(grid: HTMLDivElement) {
  return Array.from(grid.querySelectorAll<HTMLElement>("[data-explore-work]"));
}

function measureAnchor(
  grid: HTMLDivElement,
  surviving?: ReadonlySet<string>,
): ScrollAnchor | null {
  const visible = cards(grid).filter((card) => {
    const rect = card.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < window.innerHeight;
  });
  const card = visible.find(
    (candidate) => surviving?.has(candidate.dataset.exploreWork!) ?? true,
  );
  if (!card) return null;
  const focused = document.activeElement?.closest<HTMLElement>(
    "[data-explore-work]",
  );
  return {
    identity: card.dataset.exploreWork!,
    top: card.getBoundingClientRect().top,
    restoreFocus:
      focused != null && surviving?.has(focused.dataset.exploreWork!) === false,
  };
}

export function captureExplorePosition(
  grid: HTMLDivElement | null,
): ExplorePosition {
  return { top: window.scrollY, anchor: grid ? measureAnchor(grid) : null };
}

export function restoreExplorePosition(
  grid: HTMLDivElement | null,
  position: ExplorePosition,
) {
  const { anchor } = position;
  const card =
    anchor && grid
      ? cards(grid).find(
          (entry) => entry.dataset.exploreWork === anchor.identity,
        )
      : undefined;
  if (card && anchor) {
    const offset = card.getBoundingClientRect().top - anchor.top;
    if (Math.abs(offset) >= 1) {
      window.scrollBy({ top: offset, behavior: "instant" });
      window.dispatchEvent(new Event("mf-explore-position-adjusted"));
    }
    if (anchor.restoreFocus)
      card.querySelector("button")?.focus({ preventScroll: true });
  } else {
    window.scrollTo({ top: position.top, left: 0, behavior: "instant" });
    window.dispatchEvent(new Event("mf-explore-position-adjusted"));
  }
}

interface WindowSnapshot {
  readonly context: string;
  readonly window: ExploreWindow;
  readonly adopted: ExplorePageModel | undefined;
}

/** A fixed sliding window. Only adopt a remote edge while its opposite edge
 * can be recycled outside the viewport. The successful response may wait in
 * the existing query cache if the reader scrolled away while it was in flight. */
export function useExploreWindow(
  context: string,
  incoming: ExplorePageModel | undefined,
  active: boolean,
  frozen: boolean,
  grid: RefObject<HTMLDivElement | null>,
) {
  const [snapshot, setSnapshot] = useState<WindowSnapshot | null>(null);
  const adjustment = useRef<{
    context: string;
    position: ExplorePosition;
  } | null>(null);
  const current = snapshot?.context === context ? snapshot : null;
  const shown = current?.window ?? EMPTY_EXPLORE_WINDOW;

  // Restore before observers run, including when a prepend crosses a row boundary.
  useLayoutEffect(() => {
    const pending = adjustment.current;
    if (!active || frozen || pending?.context !== context) return;
    adjustment.current = null;
    restoreExplorePosition(grid.current, pending.position);
  }, [active, context, frozen, grid, current]);

  useLayoutEffect(() => {
    if (
      !active ||
      (frozen && shown.pages.length > 0) ||
      !incoming ||
      incoming === current?.adopted
    )
      return;
    const next = extendExploreWindow(shown, incoming);
    const apply = () => {
      const node = grid.current;
      if (node && shown.pages.length > 0) {
        const surviving = new Set(windowItems(next.pages).map(posterIdentity));
        const shouldWait = cards(node).some((card) => {
          if (surviving.has(card.dataset.exploreWork!)) return false;
          const rect = card.getBoundingClientRect();
          return rect.bottom > 0 && rect.top < window.innerHeight;
        });
        if (shouldWait) return false;
        const anchor = measureAnchor(node, surviving);
        if (anchor) {
          adjustment.current = {
            context,
            position: { top: window.scrollY, anchor },
          };
        }
      }
      setSnapshot({ context, window: next, adopted: incoming });
      return true;
    };

    if (apply()) return;
    const onMove = () => {
      if (!apply()) return;
      window.removeEventListener("scroll", onMove);
      window.removeEventListener("resize", onMove);
    };
    window.addEventListener("scroll", onMove, { passive: true });
    window.addEventListener("resize", onMove);
    return () => {
      window.removeEventListener("scroll", onMove);
      window.removeEventListener("resize", onMove);
    };
  }, [active, context, current, frozen, grid, incoming, shown]);

  return { ...shown, adopted: current?.adopted };
}
