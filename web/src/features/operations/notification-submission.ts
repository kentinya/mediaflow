/**
 * The one submission rhythm of the Notification form cards.
 *
 * Saving a Webhook form sends one explicit write against the exact Active the
 * card read. From the final click the form locks its input and submission
 * intent, shows no progress for the first half second, and after that shows
 * progress only on the main button for at least two seconds. A write whose
 * own reply has not settled yet is checked by its retained request identity:
 * at once after an unknown or failed transport answer, otherwise from the
 * visible rhythm onwards. Either the direct reply or this exact evidence
 * settles it, so a hung response cannot end as an unverified timeout while its
 * receipt is readable. Within eight seconds only that request's own confirmed
 * answer counts: a lost receipt is never inferred from "the current values
 * already match", a missing record or a later publication. At eight seconds
 * the card closes with the timeout statement and every receipt read stops; the
 * already sent write is not cancelled.
 */

export const NOTIFICATION_SUBMISSION_REVEAL_MS = 500;
export const NOTIFICATION_SUBMISSION_MINIMUM_MS = 2_000;
export const NOTIFICATION_SUBMISSION_DEADLINE_MS = 8_000;
export const NOTIFICATION_TIMEOUT_MESSAGE = "操作超时，请以实际页面为准";

/** What one submission established about the exact request it sent. */
export type NotificationSubmissionOutcome<T> =
  /** The request's own HTTP answer arrived. */
  | { readonly kind: "reply"; readonly value: T }
  /** Nothing about this request could be confirmed before the deadline. */
  | { readonly kind: "timeout" }
  /** Another account replaced the submitting one; the answer is dropped. */
  | { readonly kind: "abandoned" };

export interface NotificationSubmissionTiming {
  /** The main button's progress mark was painted for this submission. */
  readonly progressShown: boolean;
}

export interface NotificationSubmissionOptions<T, E = never> {
  /** Perform the one write this submission consists of. */
  readonly send: () => Promise<T>;
  /**
   * Read this exact request's evidence. Returning `null` means the evidence
   * does not settle the request yet; a thrown read is the same as `null`.
   */
  readonly reconcile?: (signal: AbortSignal) => Promise<E | null>;
  /** Whether the reply really answers this request rather than being unknown. */
  readonly answered?: (value: T) => boolean;
  /** Still the same authenticated operator and page that submitted. */
  readonly isCurrent?: () => boolean;
  /** The silent half second passed; paint the main button's progress. */
  readonly onProgress: () => void;
  readonly onOutcome: (
    outcome:
      | NotificationSubmissionOutcome<T>
      | { readonly kind: "evidence"; readonly value: E },
    timing: NotificationSubmissionTiming,
  ) => void;
}

export interface NotificationSubmission {
  /** Stop the progress and the receipt reads without cancelling the write. */
  stop(): void;
}

const RECEIPT_READ_INTERVAL_MS = 1_000;

export function startNotificationSubmission<T, E = never>(
  options: NotificationSubmissionOptions<T, E>,
): NotificationSubmission {
  const isCurrent = options.isCurrent ?? (() => true);
  const answered = options.answered ?? (() => true);
  const startedAt = performance.now();
  let progressShownAt: number | null = null;
  let settled = false;
  let stopped = false;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const receipt = new AbortController();

  const stopTimers = () => {
    for (const timer of timers) clearTimeout(timer);
    timers.length = 0;
  };
  const timing = (): NotificationSubmissionTiming => ({
    progressShown: progressShownAt !== null,
  });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stopTimers();
    receipt.abort();
  };
  type Outcome =
    | NotificationSubmissionOutcome<T>
    | { readonly kind: "evidence"; readonly value: E };
  const deliver = (outcome: Outcome) => {
    if (settled) return;
    settled = true;
    stop();
    options.onOutcome(outcome, timing());
  };
  /** Deliver now, or after the painted progress mark has had its minimum. */
  const settle = (outcome: Outcome) => {
    if (settled) return;
    if (progressShownAt === null) {
      deliver(outcome);
      return;
    }
    const remaining =
      progressShownAt + NOTIFICATION_SUBMISSION_MINIMUM_MS - performance.now();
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
        NOTIFICATION_SUBMISSION_REVEAL_MS - (performance.now() - startedAt),
      ),
    ),
  );
  timers.push(
    setTimeout(
      () => deliver({ kind: "timeout" }),
      NOTIFICATION_SUBMISSION_DEADLINE_MS,
    ),
  );

  let reading = false;
  let receiptTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleReceipt = (delay: number) => {
    if (options.reconcile === undefined || settled || stopped || reading) {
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
    if (settled || stopped) return;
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
    if (settled || stopped) return;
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
  scheduleReceipt(NOTIFICATION_SUBMISSION_REVEAL_MS);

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
