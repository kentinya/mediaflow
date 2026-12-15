import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NOTIFICATION_SUBMISSION_DEADLINE_MS,
  NOTIFICATION_SUBMISSION_MINIMUM_MS,
  NOTIFICATION_SUBMISSION_REVEAL_MS,
  startNotificationSubmission,
  type NotificationSubmissionOutcome,
  type NotificationSubmissionTiming,
} from "./notification-submission";

/**
 * The one submission rhythm shared by every Notification form card: a silent
 * first half second, a main-button progress mark that keeps half a second
 * after confirmation, one write, and only the request's own answer inside
 * eight seconds.
 */
describe("Notification submission rhythm", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function record() {
    const outcomes: {
      readonly outcome:
        | NotificationSubmissionOutcome<string>
        | { readonly kind: "evidence"; readonly value: string };
      readonly timing: NotificationSubmissionTiming;
    }[] = [];
    let progressCount = 0;
    return {
      outcomes,
      progress: () => progressCount,
      options: {
        onProgress: () => {
          progressCount += 1;
        },
        onOutcome: (
          outcome:
            | NotificationSubmissionOutcome<string>
            | { readonly kind: "evidence"; readonly value: string },
          timing: NotificationSubmissionTiming,
        ) => {
          outcomes.push({ outcome, timing });
        },
      },
    };
  }

  it("delivers a reply inside the silent half second with no progress mark", async () => {
    const spy = record();
    let resolve!: (value: string) => void;
    startNotificationSubmission({
      send: () =>
        new Promise<string>((settle) => {
          resolve = settle;
        }),
      ...spy.options,
    });
    resolve("ok");
    await vi.advanceTimersByTimeAsync(0);
    expect(spy.progress()).toBe(0);
    expect(spy.outcomes).toHaveLength(1);
    expect(spy.outcomes[0].outcome).toEqual({ kind: "reply", value: "ok" });
    expect(spy.outcomes[0].timing.progressShown).toBe(false);
  });

  it("keeps a painted progress mark for half a second after confirmation", async () => {
    const spy = record();
    let resolve!: (value: string) => void;
    startNotificationSubmission({
      send: () =>
        new Promise<string>((settle) => {
          resolve = settle;
        }),
      ...spy.options,
    });
    await vi.advanceTimersByTimeAsync(NOTIFICATION_SUBMISSION_REVEAL_MS + 1);
    expect(spy.progress()).toBe(1);
    resolve("late");
    await vi.advanceTimersByTimeAsync(0);
    expect(spy.outcomes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(NOTIFICATION_SUBMISSION_MINIMUM_MS - 2);
    expect(spy.outcomes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(4);
    expect(spy.outcomes).toHaveLength(1);
    expect(spy.outcomes[0].timing.progressShown).toBe(true);
  });

  it("reads the request's own evidence when the reply cannot settle it", async () => {
    const spy = record();
    let reads = 0;
    startNotificationSubmission<string, string>({
      send: () => Promise.resolve("unknown"),
      answered: () => false,
      reconcile: () => {
        reads += 1;
        return Promise.resolve(reads < 2 ? null : "COMMITTED");
      },
      ...spy.options,
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(spy.outcomes).toHaveLength(0);
    // The progress mark was painted at 500ms and confirmed at 1000ms, so its
    // half second hold still applies to the reconciled answer.
    await vi.advanceTimersByTimeAsync(
      1_000 + NOTIFICATION_SUBMISSION_MINIMUM_MS,
    );
    expect(spy.outcomes).toHaveLength(1);
    expect(spy.outcomes[0].outcome).toEqual({
      kind: "evidence",
      value: "COMMITTED",
    });
    expect(spy.outcomes[0].timing.progressShown).toBe(true);
  });

  it("reads the request's own evidence while the write reply is still outstanding", async () => {
    const spy = record();
    let reads = 0;
    startNotificationSubmission<string, string>({
      send: () => new Promise<string>(() => {}),
      reconcile: () => {
        reads += 1;
        return Promise.resolve(reads < 2 ? null : "COMMITTED");
      },
      ...spy.options,
    });
    // A write whose response is still outstanding is checked by its own
    // retained identity instead of waiting for an answer that may never come.
    await vi.advanceTimersByTimeAsync(NOTIFICATION_SUBMISSION_REVEAL_MS + 1);
    expect(reads).toBe(1);
    expect(spy.outcomes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(
      1_000 + NOTIFICATION_SUBMISSION_MINIMUM_MS,
    );
    expect(spy.outcomes).toHaveLength(1);
    expect(spy.outcomes[0].outcome).toEqual({
      kind: "evidence",
      value: "COMMITTED",
    });
  });

  it("reads no receipt when the request's own reply arrives first", async () => {
    const spy = record();
    let reads = 0;
    startNotificationSubmission<string, string>({
      send: () => Promise.resolve("ok"),
      reconcile: () => {
        reads += 1;
        return Promise.resolve("COMMITTED");
      },
      ...spy.options,
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(spy.outcomes).toHaveLength(1);
    expect(spy.outcomes[0].outcome).toEqual({ kind: "reply", value: "ok" });
    await vi.advanceTimersByTimeAsync(NOTIFICATION_SUBMISSION_DEADLINE_MS);
    expect(reads).toBe(0);
  });

  it("times out at eight seconds and stops reading the old receipt", async () => {
    const spy = record();
    let reads = 0;
    const submission = startNotificationSubmission<string, string>({
      send: () => new Promise<string>(() => {}),
      reconcile: () => {
        reads += 1;
        return Promise.resolve(null);
      },
      ...spy.options,
    });
    expect(submission).toBeDefined();
    await vi.advanceTimersByTimeAsync(NOTIFICATION_SUBMISSION_DEADLINE_MS - 1);
    expect(spy.outcomes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2);
    expect(spy.outcomes).toHaveLength(1);
    expect(spy.outcomes[0].outcome).toEqual({ kind: "timeout" });
    const readsAtTimeout = reads;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reads).toBe(readsAtTimeout);
  });

  it("stops every read and progress mark when the card closes", async () => {
    const spy = record();
    let reads = 0;
    const submission = startNotificationSubmission<string, string>({
      send: () => new Promise<string>(() => {}),
      reconcile: () => {
        reads += 1;
        return Promise.resolve(null);
      },
      ...spy.options,
    });
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(1_100);
    const before = reads;
    submission.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads).toBe(before);
    expect(spy.outcomes).toHaveLength(0);
  });

  it("drops an answer that arrives after another account replaced this one", async () => {
    const spy = record();
    let current = true;
    let resolve!: (value: string) => void;
    startNotificationSubmission({
      send: () =>
        new Promise<string>((settle) => {
          resolve = settle;
        }),
      isCurrent: () => current,
      ...spy.options,
    });
    current = false;
    // The submitting account changed: the transport still answers, but this
    // answer no longer belongs to the card's authenticated operator.
    await vi.advanceTimersByTimeAsync(1_100);
    resolve("ok");
    await vi.advanceTimersByTimeAsync(10);
    expect(spy.outcomes).toHaveLength(1);
    expect(spy.outcomes[0].outcome).toEqual({ kind: "abandoned" });
  });
});
