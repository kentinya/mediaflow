import {
  useEffect,
  useLayoutEffect,
  useRef,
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
 * With a delay, returns `true` only after the pending state has survived
 * `delayMs`. A zero delay with a minimum reveals on the first render.
 * The hook re-arms the moment the read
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
  const immediate = delayMs === 0 && minimumMs > 0;
  const [revealed, setRevealed] = useState(immediate && pending);
  const [wasPending, setWasPending] = useState(pending);
  const [wasResetKey, setWasResetKey] = useState(resetKey);
  const [shownAt, setShownAt] = useState<number | null>(null);
  const immediateShownAt = useRef<number | null>(null);
  // A new read or scope resets the hint. With an explicit minimum, a settled read keeps
  // only the already revealed hint until its own minimum elapses; the ready
  // content itself is never held back.
  if (wasResetKey !== resetKey) {
    setWasResetKey(resetKey);
    setShownAt(null);
    setRevealed(immediate && pending);
  }
  if (wasPending !== pending) {
    setWasPending(pending);
    if (pending) {
      setShownAt(null);
      setRevealed(immediate);
    } else if (minimumMs <= 0) {
      setShownAt(null);
      setRevealed(false);
    }
  }
  useLayoutEffect(() => {
    if (!immediate || !pending) return undefined;
    immediateShownAt.current = null;
    // A commit may precede the feedback's first frame by several milliseconds.
    const frame = window.requestAnimationFrame(() => {
      immediateShownAt.current = performance.now();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [immediate, pending, resetKey]);
  useEffect(() => {
    if (!pending || revealed || immediate) return undefined;
    const timer = window.setTimeout(() => {
      setShownAt(performance.now());
      setRevealed(true);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs, immediate, pending, revealed, resetKey]);
  useEffect(() => {
    if (minimumMs <= 0 || pending || !revealed) return undefined;
    const hideAfterMinimum = (startedAt: number) => {
      const remaining = Math.max(
        0,
        Math.ceil(startedAt + minimumMs - performance.now()),
      );
      return window.setTimeout(() => {
        setShownAt(null);
        setRevealed(false);
      }, remaining);
    };
    const startedAt = immediate ? immediateShownAt.current : shownAt;
    if (immediate && startedAt === null) {
      // The request settled before the first frame. Start the minimum on it.
      let timer: number | undefined;
      const frame = window.requestAnimationFrame(() => {
        timer = hideAfterMinimum(performance.now());
      });
      return () => {
        window.cancelAnimationFrame(frame);
        window.clearTimeout(timer);
      };
    }
    const timer = hideAfterMinimum(startedAt ?? 0);
    return () => window.clearTimeout(timer);
  }, [immediate, minimumMs, pending, revealed, shownAt]);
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

/** Keep the first appearance of a progress stage visible through its minimum. */
export function useFirstProgressMinimum(
  visible: boolean,
  minimumMs: number,
): boolean {
  const [elapsed, setElapsed] = useState(false);

  useEffect(() => {
    if (!visible || elapsed) return undefined;
    let timer: number | undefined;
    const frame = window.requestAnimationFrame(() => {
      timer = window.setTimeout(() => setElapsed(true), minimumMs);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [elapsed, minimumMs, visible]);

  return visible && !elapsed;
}

/**
 * The shared workspace list-hint timing.
 *
 * First reads show after 200 ms, fade in for 180 ms, stay visible for at
 * least 400 ms counted from their first visible frame, and then leave on
 * their own for 180 ms after ready content has already appeared. A fast read
 * in a new scope starts closed and never inherits an earlier hint.
 */
export const READ_REVEAL_LIST_DELAY_MS = 200;
export const READ_REVEAL_FADE_MS = 180;

export interface ReadHint {
  readonly visible: boolean;
  readonly leaving: boolean;
  readonly className: string | undefined;
}

type ReadHintPhase = "hidden" | "shown" | "leaving";

interface ReadHintState {
  readonly phase: ReadHintPhase;
  readonly shownAt: number;
  readonly leavingAt: number;
}

const HIDDEN_HINT: ReadHintState = {
  phase: "hidden",
  shownAt: 0,
  leavingAt: 0,
};

function prefersReducedReadMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function useReadHint(
  pending: boolean,
  delayMs: number = READ_REVEAL_LIST_DELAY_MS,
  minimumMs: number = READ_REVEAL_MINIMUM_MS,
  resetKey: string = "",
): ReadHint {
  const [state, setState] = useState<ReadHintState>(HIDDEN_HINT);
  const [wasPending, setWasPending] = useState(pending);
  const [wasResetKey, setWasResetKey] = useState(resetKey);

  if (wasResetKey !== resetKey) {
    setWasResetKey(resetKey);
    setWasPending(pending);
    setState(HIDDEN_HINT);
  }
  if (wasPending !== pending) {
    setWasPending(pending);
    if (pending) setState(HIDDEN_HINT);
  }

  useEffect(() => {
    if (!pending || state.phase !== "hidden") return undefined;
    const timer = window.setTimeout(() => {
      setState((previous) =>
        previous.phase === "hidden"
          ? {
              phase: "shown",
              shownAt: performance.now(),
              leavingAt: 0,
            }
          : previous,
      );
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs, pending, resetKey, state.phase]);

  useEffect(() => {
    if (pending) return undefined;
    if (state.phase === "shown") {
      const remaining = Math.max(
        0,
        state.shownAt + minimumMs - performance.now(),
      );
      const timer = window.setTimeout(() => {
        setState((previous) => {
          if (previous.phase !== "shown") return previous;
          return prefersReducedReadMotion()
            ? HIDDEN_HINT
            : {
                phase: "leaving",
                shownAt: previous.shownAt,
                leavingAt: performance.now(),
              };
        });
      }, remaining);
      return () => window.clearTimeout(timer);
    }
    if (state.phase === "leaving") {
      const remaining = Math.max(
        0,
        state.leavingAt + READ_REVEAL_FADE_MS - performance.now(),
      );
      const timer = window.setTimeout(() => {
        setState((previous) =>
          previous.phase === "leaving" ? HIDDEN_HINT : previous,
        );
      }, remaining);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [minimumMs, pending, state]);

  if (state.phase === "hidden") {
    return { visible: false, leaving: false, className: undefined };
  }
  return {
    visible: true,
    leaving: state.phase === "leaving",
    className:
      state.phase === "leaving"
        ? "mf-wait-reveal mf-wait-reveal-leaving"
        : "mf-wait-reveal",
  };
}
