/**
 * The one submission rhythm every explicit Web command shares.
 *
 * The final click locks the caller's own input and sends exactly one write. No
 * progress is painted for the silent first half second; after that the main
 * button alone carries the spinner and its progress words, and once painted it
 * stays for its own two seconds before the real outcome takes over. A write
 * whose own reply has not settled is checked only by its retained request
 * identity: at once after an unknown or failed transport answer, otherwise from
 * the visible rhythm onwards. Either the direct reply or this exact evidence
 * settles it. At eight seconds the caller closes with the timeout statement and
 * every receipt read stops; the already sent write is not cancelled.
 */

export const COMMAND_SUBMISSION_REVEAL_MS = 500;
export const COMMAND_SUBMISSION_MINIMUM_MS = 2_000;
export const COMMAND_SUBMISSION_DEADLINE_MS = 8_000;
/** A slow confirmed success keeps its painted progress this long before exit. */
export const COMMAND_SUCCESS_HOLD_MS = 500;
export const COMMAND_TIMEOUT_MESSAGE = "操作超时，请以实际页面为准";

/** What one submission established about the exact request it sent. */
export type CommandSubmissionOutcome<T> =
  /** The request's own HTTP answer arrived. */
  | { readonly kind: "reply"; readonly value: T }
  /** Nothing about this request could be confirmed before the deadline. */
  | { readonly kind: "timeout" }
  /** Another account replaced the submitting one; the answer is dropped. */
  | { readonly kind: "abandoned" };

export interface CommandSubmissionTiming {
  /** The main button's progress mark was painted for this submission. */
  readonly progressShown: boolean;
}

/** The first settled answer or evidence this submission accepted. */
export type CommandSubmissionSettlement<T, E = never> =
  | { readonly kind: "reply"; readonly value: T }
  | { readonly kind: "evidence"; readonly value: E };

export interface CommandSubmissionOptions<T, E = never> {
  /** Perform the one write this submission consists of. */
  readonly send: () => Promise<T>;
  /**
   * Read this exact request's evidence. Returning `null` means the evidence
   * does not settle the request yet; a thrown read is the same as `null`.
   */
  readonly reconcile?: (signal: AbortSignal) => Promise<E | null>;
  /** Whether the reply really answers this request rather than being unknown. */
  readonly answered?: (value: T) => boolean;
  /**
   * A confirmed outcome keeps the already painted progress for this long after
   * confirmation. Fast commands that never painted progress exit immediately,
   * and an unconfirmed result is not held.
   */
  readonly successHoldMs?: number;
  /**
   * The painted progress minimum measured from its first paint. The shared
   * default keeps the Automation baseline two seconds; a page whose confirmed
   * handoff owns the post-confirmation hold passes zero.
   */
  readonly minimumProgressMs?: number;
  /** Still the same authenticated operator and page that submitted. */
  readonly isCurrent?: () => boolean;
  /**
   * The first accepted answer or evidence, before the visible handoff. The
   * caller starts required readback here when that settlement proves success;
   * a late reply after the deadline never reaches this callback.
   */
  readonly onConfirmed?: (outcome: CommandSubmissionSettlement<T, E>) => void;
  /** The silent half second passed; paint the main button's progress. */
  readonly onProgress: () => void;
  readonly onOutcome: (
    outcome:
      | CommandSubmissionOutcome<T>
      | { readonly kind: "evidence"; readonly value: E },
    timing: CommandSubmissionTiming,
  ) => void;
}

export interface CommandSubmission {
  /** Stop the progress and every remaining receipt read. */
  stop(): void;
}

const RECEIPT_READ_INTERVAL_MS = 1_000;

export function startCommandSubmission<T, E = never>(
  options: CommandSubmissionOptions<T, E>,
): CommandSubmission {
  const isCurrent = options.isCurrent ?? (() => true);
  const answered = options.answered ?? (() => true);
  const startedAt = performance.now();
  let progressShownAt: number | null = null;
  let settled = false;
  let stopped = false;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const receipt = new AbortController();
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
  let receiptTimer: ReturnType<typeof setTimeout> | null = null;
  let receiptClosed = false;

  const stopTimers = () => {
    for (const timer of timers) clearTimeout(timer);
    timers.length = 0;
  };
  /** Fixed result: no receipt read or result-deadline wait remains. */
  const closeReceipt = () => {
    if (receiptClosed) return;
    receiptClosed = true;
    if (receiptTimer !== null) {
      clearTimeout(receiptTimer);
      receiptTimer = null;
    }
    if (deadlineTimer !== null) {
      clearTimeout(deadlineTimer);
      deadlineTimer = null;
    }
    receipt.abort();
  };
  const timing = (): CommandSubmissionTiming => ({
    progressShown: progressShownAt !== null,
  });
  let confirmedAt: number | null = null;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    closeReceipt();
    stopTimers();
  };
  type Outcome =
    CommandSubmissionOutcome<T> | CommandSubmissionSettlement<T, E>;
  const deliver = (outcome: Outcome) => {
    if (settled) return;
    settled = true;
    stop();
    options.onOutcome(outcome, timing());
  };
  /** Deliver now, or after the painted progress mark has had its minimum. */
  let confirmed = false;
  const settle = (outcome: CommandSubmissionSettlement<T, E>) => {
    if (settled) return;
    if (!confirmed) {
      confirmed = true;
      confirmedAt = performance.now();
      // The first clear reply or trusted evidence fixes this request's
      // outcome: stop every receipt read and its deadline immediately. The
      // already painted progress still completes its own minimum below.
      closeReceipt();
      options.onConfirmed?.(outcome);
    }
    if (progressShownAt === null) {
      deliver(outcome);
      return;
    }
    const minimum =
      progressShownAt +
      (options.minimumProgressMs ?? COMMAND_SUBMISSION_MINIMUM_MS) -
      performance.now();
    const successHold =
      confirmedAt !== null
        ? confirmedAt + (options.successHoldMs ?? 0) - performance.now()
        : 0;
    const remaining = Math.max(minimum, successHold);
    if (remaining <= 0) {
      deliver(outcome);
      return;
    }
    timers.push(setTimeout(() => deliver(outcome), remaining));
  };

  timers.push(
    setTimeout(
      () => {
        if (settled) return;
        progressShownAt = performance.now();
        options.onProgress();
      },
      Math.max(
        0,
        COMMAND_SUBMISSION_REVEAL_MS - (performance.now() - startedAt),
      ),
    ),
  );
  deadlineTimer = setTimeout(
    () => deliver({ kind: "timeout" }),
    COMMAND_SUBMISSION_DEADLINE_MS,
  );
  timers.push(deadlineTimer);

  let reading = false;
  const scheduleReceipt = (delay: number) => {
    if (
      options.reconcile === undefined ||
      settled ||
      stopped ||
      receiptClosed ||
      reading
    ) {
      return;
    }
    if (receiptTimer !== null) clearTimeout(receiptTimer);
    receiptTimer = setTimeout(() => {
      receiptTimer = null;
      void readReceipt();
    }, delay);
    timers.push(receiptTimer);
  };

  const readReceipt = async () => {
    if (settled || stopped || receiptClosed) return;
    if (!isCurrent()) {
      deliver({ kind: "abandoned" });
      return;
    }
    reading = true;
    let evidence: E | null;
    try {
      evidence = (await options.reconcile?.(receipt.signal)) ?? null;
    } catch {
      evidence = null;
    }
    reading = false;
    if (settled || stopped || receiptClosed) return;
    if (!isCurrent()) {
      deliver({ kind: "abandoned" });
      return;
    }
    if (evidence !== null) {
      settle({ kind: "evidence", value: evidence });
      return;
    }
    scheduleReceipt(RECEIPT_READ_INTERVAL_MS);
  };

  // A reply that never arrives must not delay the request's own evidence. The
  // first read follows the visible rhythm; an unknown or failed transport
  // answer starts it at once. Every read stays inside the eight second window.
  scheduleReceipt(COMMAND_SUBMISSION_REVEAL_MS);

  void options.send().then(
    (value) => {
      if (settled || stopped) return;
      if (!isCurrent()) {
        deliver({ kind: "abandoned" });
        return;
      }
      if (!answered(value)) {
        // The answer is not this request's confirmed outcome; read this exact
        // request's evidence now, without waiting out the visible rhythm.
        scheduleReceipt(0);
        return;
      }
      settle({ kind: "reply", value });
    },
    () => {
      // The transport gave no answer; the receipt reads may still prove the
      // request's own outcome, otherwise the deadline applies.
      scheduleReceipt(0);
    },
  );

  return { stop };
}
