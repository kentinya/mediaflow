import { useEffect, useRef, useState } from "react";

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
  minimumMs: number = READ_REVEAL_MINIMUM_MS,
): boolean {
  const [revealed, setRevealed] = useState(false);
  const shownAt = useRef<number | null>(null);
  // A new read starts closed. The settled content is never held back by this
  // presentation gate: only the waiting hint has a reveal delay and its own
  // minimum visible time.
  useEffect(() => {
    if (!pending || revealed) return undefined;
    const timer = window.setTimeout(() => {
      shownAt.current = performance.now();
      setRevealed(true);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs, pending, revealed]);
  useEffect(() => {
    if (pending || !revealed) return undefined;
    const elapsed = performance.now() - (shownAt.current ?? 0);
    const remaining = Math.max(0, minimumMs - elapsed);
    const timer = window.setTimeout(() => {
      shownAt.current = null;
      setRevealed(false);
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [minimumMs, pending, revealed]);
  return revealed;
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
