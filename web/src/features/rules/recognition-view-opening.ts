/**
 * The bounded opening of one read-only recognition card (Slice61 RO-5).
 *
 * From the moment the operator asks for the card, the first half second shows
 * no process at all: a read that finishes inside that window opens the complete
 * card directly. A slower read shows one compact loading card, which stays on
 * screen for at least two seconds, and only then hands the same card over to
 * the real content. A read that has not finished within eight seconds is
 * reported as a timeout.
 *
 * One opening delivers exactly one outcome. Closing cancels it, and an answer
 * that arrives after the cancel, the timeout or another subject is dropped
 * instead of opening a stale card.
 */

export const RECOGNITION_OPENING_REVEAL_MS = 500;
export const RECOGNITION_OPENING_MINIMUM_MS = 2_000;
export const RECOGNITION_OPENING_DEADLINE_MS = 8_000;
/** One frame of allowance keeps the painted indicator visible for its minimum. */
export const RECOGNITION_OPENING_PAINT_ALLOWANCE_MS = 20;

export type RecognitionOpeningOutcome<T> =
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

export interface RecognitionOpening {
  /** Stop the opening; no further loading or outcome is delivered. */
  cancel(): void;
}

type Timer = ReturnType<typeof setTimeout>;

export function startRecognitionOpening<T>(
  read: () => Promise<T>,
  onLoading: () => void,
  onOutcome: (outcome: RecognitionOpeningOutcome<T>) => void,
): RecognitionOpening {
  const timers: Timer[] = [];
  let settled = false;
  let shown = false;
  let minimumElapsed = false;
  let waitingOutcome: (() => void) | null = null;

  const stopTimers = () => {
    for (const timer of timers) clearTimeout(timer);
    timers.length = 0;
  };

  const deliver = (outcome: RecognitionOpeningOutcome<T>) => {
    settled = true;
    stopTimers();
    onOutcome(outcome);
  };

  timers.push(
    setTimeout(() => {
      shown = true;
      onLoading();
      // The painted indicator keeps its own minimum time even when the answer
      // already arrived: the handoff waits for this one timer.
      timers.push(
        setTimeout(() => {
          minimumElapsed = true;
          const pending = waitingOutcome;
          waitingOutcome = null;
          pending?.();
        }, RECOGNITION_OPENING_MINIMUM_MS + RECOGNITION_OPENING_PAINT_ALLOWANCE_MS),
      );
    }, RECOGNITION_OPENING_REVEAL_MS),
  );

  timers.push(
    setTimeout(() => {
      if (settled) return;
      deliver({ kind: "timeout" });
    }, RECOGNITION_OPENING_DEADLINE_MS),
  );

  const settle = (outcome: RecognitionOpeningOutcome<T>) => {
    if (settled) return;
    if (!shown || minimumElapsed) {
      deliver(outcome);
      return;
    }
    waitingOutcome = () => deliver(outcome);
  };

  void Promise.resolve()
    .then(read)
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
    },
  };
}
