import { useEffect, useEffectEvent, type RefObject } from "react";

interface NearListEndOptions {
  readonly marker: RefObject<HTMLElement | null>;
  readonly enabled: boolean;
  /** Changing to a new continuation scope re-arms the observation. */
  readonly scope?: string | number | null;
  readonly rootMargin: string;
  /** Omitted for the document viewport. A missing custom root cannot observe. */
  readonly findRoot?: (marker: HTMLElement) => HTMLElement | null;
  /** Optional document scroll/resize fallback for browsers without an observer. */
  readonly documentFallbackDistance?: number;
  readonly onNearEnd: () => void;
}

/** Observe the end of a list. The consumer owns requests and continuation state. */
export function useNearListEnd({
  marker,
  enabled,
  scope,
  rootMargin,
  findRoot,
  documentFallbackDistance,
  onNearEnd,
}: NearListEndOptions): void {
  const notify = useEffectEvent(() => {
    if (enabled) onNearEnd();
  });

  useEffect(() => {
    if (!enabled) return;
    const node = marker.current;
    let stopped = false;
    const trigger = () => {
      if (!stopped) notify();
    };
    const root = node === null ? null : (findRoot?.(node) ?? null);
    if (findRoot !== undefined && root === null) return;
    if (node !== null && typeof IntersectionObserver === "function") {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) trigger();
        },
        { root, rootMargin },
      );
      observer.observe(node);
      return () => {
        stopped = true;
        observer.disconnect();
      };
    }

    if (documentFallbackDistance === undefined || findRoot !== undefined)
      return;
    const onScroll = () => {
      const element = document.scrollingElement ?? document.documentElement;
      if (
        element.scrollHeight - element.scrollTop - element.clientHeight <=
        documentFallbackDistance
      ) {
        trigger();
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    onScroll();
    return () => {
      stopped = true;
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [documentFallbackDistance, enabled, findRoot, marker, rootMargin, scope]);
}
