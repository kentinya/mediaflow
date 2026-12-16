import {
  useEffect,
  useLayoutEffect,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";

/**
 * How long a busy presentation must persist before it is allowed on screen.
 *
 * A fast read or a valid cache return finishes inside this window, so its
 * waiting feedback never appears at all; a genuinely slow read crosses it and
 * gets one stable, perceivable state. The delay only postpones the
 * *presentation*: the request, error handling, authorization judgment and any
 * already-ready content are never held back.
 */
export const READ_REVEAL_DELAY_MS = 400;
export const READ_REVEAL_MINIMUM_MS = 400;
export const PROGRESS_REVEAL_MS = 500;
export const PROGRESS_MINIMUM_MS = 500;

/**
 * Gate one bounded read's waiting feedback by its actual duration
 * (Slice52 RO-3 / V2-UX-015).
 *
 * Returns `false` while `pending` is first asserted, `true` only after the
 * pending state has survived `delayMs`, and re-arms the moment the read
 * settles so the next read starts closed again. A quick refresh therefore
 * never flashes a busy line, while a slow one stays visibly busy; callers keep
 * their existing request enablement, cache identity and error branches
 * untouched.
 */
export function useReadReveal(
  pending: boolean,
  delayMs: number = READ_REVEAL_DELAY_MS,
  minimumMs: number = 0,
  resetKey: string = "",
): boolean {
  const [revealed, setRevealed] = useState(false);
  const [wasPending, setWasPending] = useState(pending);
  const [wasResetKey, setWasResetKey] = useState(resetKey);
  const [shownAt, setShownAt] = useState<number | null>(null);
  // A new read or a new scope starts closed: an old lingering hint is never
  // inherited by a fast read. With an explicit minimum, a settled read keeps
  // only the already revealed hint until its own minimum elapses; the ready
  // content itself is never held back.
  if (wasResetKey !== resetKey) {
    setWasResetKey(resetKey);
    setShownAt(null);
    setRevealed(false);
  }
  if (wasPending !== pending) {
    setWasPending(pending);
    if (pending) {
      setShownAt(null);
      setRevealed(false);
    } else if (minimumMs <= 0) {
      setShownAt(null);
      setRevealed(false);
    }
  }
  useEffect(() => {
    if (!pending || revealed) return undefined;
    const timer = window.setTimeout(() => {
      setShownAt(performance.now());
      setRevealed(true);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs, pending, revealed, resetKey]);
  useEffect(() => {
    if (minimumMs <= 0 || pending || !revealed) return undefined;
    const elapsed = performance.now() - (shownAt ?? 0);
    const remaining = Math.max(0, minimumMs - elapsed);
    const timer = window.setTimeout(() => {
      setShownAt(null);
      setRevealed(false);
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [minimumMs, pending, revealed, shownAt]);
  if (minimumMs <= 0) return pending && revealed;
  return revealed;
}

/**
 * Reserve the hint's measured layout slot once a slow read revealed it. Ready
 * content appears immediately; the old hint exits without moving the header,
 * tabs, rows or actions. A fast read in a new scope never creates a slot and
 * the hidden placeholder carries no old hint text.
 */
export interface ReadWaitReservation {
  readonly visible: boolean;
  readonly reserved: boolean;
  readonly present: boolean;
  readonly placeholderStyle: CSSProperties | undefined;
}

export function useReservedReadWait<T extends HTMLElement = HTMLElement>(
  visible: boolean,
  scopeKey: string,
  elementRef: RefObject<T | null>,
): ReadWaitReservation {
  const [reservation, setReservation] = useState<{
    readonly scope: string;
    readonly height: number;
  } | null>(null);
  useLayoutEffect(() => {
    if (visible) {
      const element = elementRef.current;
      if (element === null) return;
      const height = element.getBoundingClientRect().height;
      if (
        height > 0 &&
        (reservation?.scope !== scopeKey ||
          Math.abs(reservation.height - height) > 0.5)
      ) {
        setReservation({ scope: scopeKey, height });
      }
      return;
    }
    if (reservation !== null && reservation.scope !== scopeKey) {
      setReservation(null);
    }
  }, [elementRef, reservation, scopeKey, visible]);
  const reserved = reservation?.scope === scopeKey;
  return {
    visible,
    reserved,
    present: visible || reserved,
    placeholderStyle:
      reserved && !visible
        ? {
            blockSize: reservation.height,
            boxSizing: "border-box",
          }
        : undefined,
  };
}

/**
 * Keep an already visible button progress on screen for its shared minimum
 * before its result takes over. A request that already exceeded the minimum
 * never waits. Non-command rules checks reuse this timing without changing
 * their own result or expiry judgment.
 */
export function holdProgressMinimum(
  startedAt: number,
  minimumMs: number = PROGRESS_MINIMUM_MS,
): Promise<void> {
  const remaining = Math.max(0, startedAt + minimumMs - performance.now());
  return new Promise((resolve) => {
    if (remaining <= 0) {
      resolve();
      return;
    }
    window.setTimeout(resolve, remaining);
  });
}
