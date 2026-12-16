/**
 * One bounded opening for an operator-invoked read-only card.
 *
 * From the moment the operator asks for the card, the first half second shows
 * no process at all: a read that finishes inside that window opens the
 * complete card directly. A slower read shows one compact loading card, which
 * stays on screen for at least half a second, and only then hands the same card
 * over to the real content. A read that has not finished within eight seconds
 * is reported as a timeout, and one that fails is reported as a failure.
 *
 * One opening delivers exactly one outcome. Closing, leaving the page or
 * switching to another subject cancels it and aborts its transport, and an
 * answer that arrives after the cancel, the timeout or another subject is
 * dropped instead of opening a stale card. Every read of one opening shares
 * the same deadline and signal.
 */

export const CARD_OPENING_REVEAL_MS = 500;
export const CARD_OPENING_MINIMUM_MS = 500;
export const CARD_OPENING_DEADLINE_MS = 8_000;
/** One frame of allowance keeps the painted indicator visible for its minimum. */
export const CARD_OPENING_PAINT_ALLOWANCE_MS = 20;
/** How long the leaving loading mark keeps its own exit. */
export const CARD_OPENING_CROSSFADE_MS = 240;
/** The leaving mark survives its own exit before it unmounts. */
export const CARD_OPENING_LEAVING_MS = 260;
/** The same card grows from its measured compact box to the settled one. */
export const CARD_OPENING_HANDOFF_MS = 280;
/** Shared easing of the card box and of its exiting/entering marks. */
export const CARD_OPENING_EASING = "cubic-bezier(0.24, 0.65, 0.35, 1)";

/**
 * Whether a failed opening read is the server's explicit authentication
 * refusal. Such an opening ends at once for the shared sign-in continuation;
 * it never waits for the compact card's minimum or paints a failure card.
 */
export function isUnauthorizedCardOpeningError(error: unknown): boolean {
  if (typeof error === "number") return error === 401;
  if (error === null || typeof error !== "object") return false;
  const value = error as {
    readonly category?: unknown;
    readonly status?: unknown;
    readonly code?: unknown;
    readonly failure?: unknown;
  };
  if (value.category === "unauthorized") return true;
  if (value.status === 401 || value.code === "unauthorized") return true;
  if (value.failure !== null && typeof value.failure === "object") {
    const failure = value.failure as { readonly kind?: unknown };
    if (failure.kind === "unauthorized") return true;
  }
  return false;
}

export type CardOpeningOutcome<T> =
  | {
      readonly kind: "ready";
      readonly value: T;
      /** The compact loading card was already on screen for this outcome. */
      readonly shown: boolean;
    }
  | {
      readonly kind: "failed";
      readonly error: unknown;
      readonly shown: boolean;
    }
  | { readonly kind: "timeout" };

export interface CardOpening {
  /** Stop the opening; no further loading or outcome is delivered. */
  cancel(): void;
}

type Timer = ReturnType<typeof setTimeout>;

export function startCardOpening<T>(
  read: (signal: AbortSignal) => Promise<T>,
  onLoading: () => void,
  onOutcome: (outcome: CardOpeningOutcome<T>) => void,
  options: {
    /**
     * Observe the settled outcome immediately, before the loading minimum
     * finishes. Business follow-up such as a required reread can start at
     * once while the progress presentation keeps its own minimum.
     */
    readonly onSettled?: (outcome: CardOpeningOutcome<T>) => void;
    /**
     * Deliver the settled outcome immediately; the loading minimum then
     * governs presentation only. A confirmed command starts its exit here.
     */
    readonly deliverImmediately?: boolean;
  } = {},
): CardOpening {
  const started = performance.now();
  const timers: Timer[] = [];
  const controller = new AbortController();
  let settled = false;
  let shown = false;
  let minimumElapsed = false;
  let waitingOutcome: (() => void) | null = null;

  const stopTimers = () => {
    for (const timer of timers) clearTimeout(timer);
    timers.length = 0;
  };

  const deliver = (outcome: CardOpeningOutcome<T>) => {
    settled = true;
    stopTimers();
    if (outcome.kind !== "ready") controller.abort();
    onOutcome(outcome);
  };

  timers.push(
    setTimeout(
      () => {
        shown = true;
        onLoading();
        // The painted indicator keeps its own minimum time even when the
        // answer already arrived: the handoff waits for this one timer.
        timers.push(
          setTimeout(() => {
            minimumElapsed = true;
            const pending = waitingOutcome;
            waitingOutcome = null;
            pending?.();
          }, CARD_OPENING_MINIMUM_MS + CARD_OPENING_PAINT_ALLOWANCE_MS),
        );
      },
      Math.max(0, CARD_OPENING_REVEAL_MS - (performance.now() - started)),
    ),
  );

  timers.push(
    setTimeout(
      () => {
        if (settled) return;
        deliver({ kind: "timeout" });
      },
      Math.max(0, CARD_OPENING_DEADLINE_MS - (performance.now() - started)),
    ),
  );

  const settle = (outcome: CardOpeningOutcome<T>) => {
    if (settled) return;
    const unauthorized =
      outcome.kind === "failed" &&
      isUnauthorizedCardOpeningError(outcome.error);
    options.onSettled?.(outcome);
    if (
      unauthorized ||
      options.deliverImmediately === true ||
      !shown ||
      minimumElapsed
    ) {
      deliver(outcome);
      return;
    }
    waitingOutcome = () => deliver(outcome);
  };

  void Promise.resolve()
    .then(() => read(controller.signal))
    .then(
      (value) => settle({ kind: "ready", value, shown }),
      (error: unknown) => settle({ kind: "failed", error, shown }),
    );

  return {
    cancel: () => {
      if (settled) return;
      settled = true;
      stopTimers();
      waitingOutcome = null;
      controller.abort();
    },
  };
}
