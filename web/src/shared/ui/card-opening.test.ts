import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CARD_OPENING_DEADLINE_MS,
  CARD_OPENING_MINIMUM_MS,
  CARD_OPENING_REVEAL_MS,
  startCardOpening,
  type CardOpeningOutcome,
} from "./card-opening";

afterEach(() => {
  vi.useRealTimers();
});

interface Recorder {
  readonly loading: number;
  readonly outcomes: CardOpeningOutcome<string>[];
  readonly signals: AbortSignal[];
}

function start(read: (signal: AbortSignal) => Promise<string>): {
  readonly opening: ReturnType<typeof startCardOpening<string>>;
  readonly recorded: Recorder;
} {
  const recorded: Recorder = { loading: 0, outcomes: [], signals: [] };
  const opening = startCardOpening<string>(
    (signal) => {
      recorded.signals.push(signal);
      return read(signal);
    },
    () => {
      (recorded as { loading: number }).loading += 1;
    },
    (outcome) => {
      recorded.outcomes.push(outcome);
    },
  );
  return { opening, recorded };
}

describe("shared card opening", () => {
  it("opens a fast read directly without ever painting a loading card", async () => {
    vi.useFakeTimers();
    let resolveRead!: (value: string) => void;
    const { recorded } = start(
      () =>
        new Promise<string>((resolve) => {
          resolveRead = resolve;
        }),
    );
    await vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS - 1);
    expect(recorded.loading).toBe(0);
    expect(recorded.outcomes).toEqual([]);

    resolveRead("object");
    await vi.advanceTimersByTimeAsync(0);
    expect(recorded.outcomes).toEqual([
      { kind: "ready", value: "object", shown: false },
    ]);
    await vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS);
    expect(recorded.loading).toBe(0);
    expect(recorded.outcomes).toHaveLength(1);
  });

  it("keeps the slow loading card at least half a second before the handoff", async () => {
    vi.useFakeTimers();
    let resolveRead!: (value: string) => void;
    const { recorded } = start(
      () =>
        new Promise<string>((resolve) => {
          resolveRead = resolve;
        }),
    );
    await vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 1);
    expect(recorded.loading).toBe(1);
    expect(recorded.outcomes).toEqual([]);

    resolveRead("object");
    await vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS - 300);
    expect(recorded.outcomes).toEqual([]);
    await vi.advanceTimersByTimeAsync(400);
    expect(recorded.outcomes).toEqual([
      { kind: "ready", value: "object", shown: true },
    ]);
    expect(recorded.loading).toBe(1);
  });

  it("reports a timeout at eight seconds and drops the late answer", async () => {
    vi.useFakeTimers();
    let resolveRead!: (value: string) => void;
    const { recorded } = start(
      () =>
        new Promise<string>((resolve) => {
          resolveRead = resolve;
        }),
    );
    await vi.advanceTimersByTimeAsync(CARD_OPENING_DEADLINE_MS - 1);
    expect(recorded.outcomes).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    expect(recorded.outcomes).toEqual([{ kind: "timeout" }]);
    expect(recorded.signals[0]?.aborted).toBe(true);

    resolveRead("object");
    await vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS);
    expect(recorded.outcomes).toEqual([{ kind: "timeout" }]);
  });

  it("aborts the shared read and drops every answer after a cancel", async () => {
    vi.useFakeTimers();
    const { opening, recorded } = start(
      (signal) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("late")));
        }),
    );
    await vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 1);
    expect(recorded.loading).toBe(1);
    opening.cancel();
    expect(recorded.signals[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(CARD_OPENING_DEADLINE_MS * 2);
    expect(recorded.loading).toBe(1);
    expect(recorded.outcomes).toEqual([]);
  });

  it("reports a real failure after the same minimum loading time", async () => {
    vi.useFakeTimers();
    let rejectRead!: (error: Error) => void;
    const { recorded } = start(
      () =>
        new Promise<string>((_resolve, reject) => {
          rejectRead = reject;
        }),
    );
    await vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 1);
    rejectRead(new Error("unavailable"));
    await vi.advanceTimersByTimeAsync(0);
    expect(recorded.outcomes).toEqual([]);
    await vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS + 30);
    expect(recorded.outcomes).toHaveLength(1);
    expect(recorded.outcomes[0]).toMatchObject({ kind: "failed", shown: true });
  });
});
