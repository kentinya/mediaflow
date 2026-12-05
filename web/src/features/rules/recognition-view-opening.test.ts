import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RECOGNITION_OPENING_DEADLINE_MS,
  RECOGNITION_OPENING_MINIMUM_MS,
  RECOGNITION_OPENING_REVEAL_MS,
  startRecognitionOpening,
  type RecognitionOpeningOutcome,
} from "./recognition-view-opening";

afterEach(() => {
  vi.useRealTimers();
});

interface Recorder {
  readonly loading: number;
  readonly outcomes: RecognitionOpeningOutcome<string>[];
}

function start(read: () => Promise<string>): {
  readonly opening: ReturnType<typeof startRecognitionOpening<string>>;
  readonly recorded: Recorder;
} {
  const recorded: Recorder = { loading: 0, outcomes: [] };
  const opening = startRecognitionOpening<string>(
    read,
    () => {
      (recorded as { loading: number }).loading += 1;
    },
    (outcome) => {
      recorded.outcomes.push(outcome);
    },
  );
  return { opening, recorded };
}

describe("recognition view opening", () => {
  it("holds the first half second, then opens a fast read directly without a loading card", async () => {
    vi.useFakeTimers();
    let resolveRead!: (value: string) => void;
    const read = () =>
      new Promise<string>((resolveDone) => {
        resolveRead = resolveDone;
      });
    const { recorded } = start(read);
    await vi.advanceTimersByTimeAsync(RECOGNITION_OPENING_REVEAL_MS - 1);
    expect(recorded.loading).toBe(0);
    expect(recorded.outcomes).toEqual([]);

    // The read settles before the reveal window elapses: the complete card is
    // the first thing the operator sees.
    resolveRead("object");
    await vi.advanceTimersByTimeAsync(0);
    expect(recorded.outcomes).toEqual([
      { kind: "ready", value: "object", shown: false },
    ]);
    // The reveal timer that was still scheduled never opens a loading card.
    await vi.advanceTimersByTimeAsync(RECOGNITION_OPENING_MINIMUM_MS);
    expect(recorded.loading).toBe(0);
    expect(recorded.outcomes).toHaveLength(1);
  });

  it("shows one loading card for a slow read and keeps it for at least two seconds", async () => {
    vi.useFakeTimers();
    let resolveRead!: (value: string) => void;
    const read = () =>
      new Promise<string>((resolveDone) => {
        resolveRead = resolveDone;
      });
    const { recorded } = start(read);
    // Just past the reveal window the compact card appears exactly once.
    await vi.advanceTimersByTimeAsync(RECOGNITION_OPENING_REVEAL_MS + 1);
    expect(recorded.loading).toBe(1);
    expect(recorded.outcomes).toEqual([]);

    // A fast answer after the reveal still waits for the two seconds.
    resolveRead("object");
    await vi.advanceTimersByTimeAsync(RECOGNITION_OPENING_MINIMUM_MS - 300);
    expect(recorded.outcomes).toEqual([]);
    await vi.advanceTimersByTimeAsync(400);
    expect(recorded.outcomes).toEqual([
      { kind: "ready", value: "object", shown: true },
    ]);
  });

  it("reports a timeout at eight seconds and drops the answer that arrives later", async () => {
    vi.useFakeTimers();
    let resolveRead!: (value: string) => void;
    const read = () =>
      new Promise<string>((resolveDone) => {
        resolveRead = resolveDone;
      });
    const { recorded } = start(read);
    await vi.advanceTimersByTimeAsync(RECOGNITION_OPENING_DEADLINE_MS - 1);
    expect(recorded.outcomes).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    expect(recorded.outcomes).toEqual([{ kind: "timeout" }]);

    // The late answer is not a second outcome.
    resolveRead("object");
    await vi.advanceTimersByTimeAsync(RECOGNITION_OPENING_MINIMUM_MS);
    expect(recorded.outcomes).toEqual([{ kind: "timeout" }]);
  });

  it("drops every answer after a cancel", async () => {
    vi.useFakeTimers();
    let rejectRead!: (error: Error) => void;
    const read = () =>
      new Promise<string>((_resolveDone, reject) => {
        rejectRead = reject;
      });
    const { opening, recorded } = start(read);
    await vi.advanceTimersByTimeAsync(RECOGNITION_OPENING_REVEAL_MS + 1);
    expect(recorded.loading).toBe(1);
    opening.cancel();
    rejectRead(new Error("late"));
    await vi.advanceTimersByTimeAsync(RECOGNITION_OPENING_DEADLINE_MS * 2);
    expect(recorded.loading).toBe(1);
    expect(recorded.outcomes).toEqual([]);
  });

  it("reports a real failure after the same minimum loading time", async () => {
    vi.useFakeTimers();
    let rejectRead!: (error: Error) => void;
    const read = () =>
      new Promise<string>((_resolveDone, reject) => {
        rejectRead = reject;
      });
    const { recorded } = start(read);
    await vi.advanceTimersByTimeAsync(RECOGNITION_OPENING_REVEAL_MS + 1);
    rejectRead(new Error("unavailable"));
    await vi.advanceTimersByTimeAsync(0);
    expect(recorded.outcomes).toEqual([]);
    await vi.advanceTimersByTimeAsync(RECOGNITION_OPENING_MINIMUM_MS + 30);
    expect(recorded.outcomes).toHaveLength(1);
    expect(recorded.outcomes[0]).toMatchObject({ kind: "failed", shown: true });
  });
});
