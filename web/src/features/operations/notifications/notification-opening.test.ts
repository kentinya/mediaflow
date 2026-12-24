import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  CARD_OPENING_DEADLINE_MS,
  CARD_OPENING_MINIMUM_MS,
  CARD_OPENING_REVEAL_MS,
} from "../../../shared/ui/card-opening";
import {
  useNotificationOpening,
  useNotificationQueryOpening,
  useNotificationReadback,
} from "./notification-opening";
import { authStore } from "../../../shared/api/auth-store";

afterEach(() => {
  authStore.clearToken();
  vi.useRealTimers();
});

/** One controllable read: the test settles exactly when it decides to. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function readOf<T>(pending: ReturnType<typeof deferred<T>>) {
  return () => pending.promise;
}

describe("[Task65.1] Notification card opening", () => {
  it("keeps the silent half second, the two second compact card and the eight second deadline", async () => {
    vi.useFakeTimers();
    authStore.setToken("opening-token");
    const pending = deferred<string>();
    const { result } = renderHook(() =>
      useNotificationOpening({
        subject: "webhook:ops",
        read: readOf(pending),
      }),
    );

    expect(result.current.phase).toBe("reading");
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS - 1));
    // Nothing is mounted for the first half second; the list keeps its state.
    expect(result.current.phase).toBe("reading");
    expect(result.current.shown).toBe(false);

    await act(() => vi.advanceTimersByTimeAsync(2));
    expect(result.current.phase).toBe("loading");
    expect(result.current.shown).toBe(true);

    pending.resolve("definition");
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS - 300));
    expect(result.current.phase).toBe("loading");
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(result.current.phase).toBe("ready");
    expect(result.current.value).toBe("definition");
  });

  it("opens a fast read directly without ever painting the compact card", async () => {
    vi.useFakeTimers();
    authStore.setToken("opening-token");
    const pending = deferred<string>();
    const { result } = renderHook(() =>
      useNotificationOpening({
        subject: "delivery:one",
        read: readOf(pending),
      }),
    );
    pending.resolve("delivery");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.phase).toBe("ready");
    expect(result.current.shown).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS * 2));
    expect(result.current.phase).toBe("ready");
  });

  it("reports the eight second timeout and drops the late answer", async () => {
    vi.useFakeTimers();
    authStore.setToken("opening-token");
    const pending = deferred<string>();
    const signals: AbortSignal[] = [];
    const { result } = renderHook(() =>
      useNotificationOpening({
        subject: "webhook:slow",
        read: (fetchImpl) => {
          void fetchImpl;
          return pending.promise;
        },
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_DEADLINE_MS + 1));
    expect(result.current.phase).toBe("timeout");
    expect(result.current.value).toBeNull();
    pending.resolve("late");
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS * 2));
    // The late answer never opens a card.
    expect(result.current.phase).toBe("timeout");
    expect(result.current.value).toBeNull();
    expect(signals).toHaveLength(0);
  });

  it("reports a real failure after the same minimum compact card", async () => {
    vi.useFakeTimers();
    authStore.setToken("opening-token");
    const pending = deferred<string>();
    const { result } = renderHook(() =>
      useNotificationOpening({
        subject: "webhook:broken",
        read: readOf(pending),
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 1));
    expect(result.current.phase).toBe("loading");
    pending.reject(new Error("unavailable"));
    await act(() => vi.advanceTimersByTimeAsync(10));
    // The compact card keeps its own minimum before it turns into the mark.
    expect(result.current.phase).toBe("loading");
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS + 40));
    expect(result.current.phase).toBe("failed");
    expect(result.current.value).toBeNull();
  });

  it("drops a late answer from a replaced subject and owns only the newest one", async () => {
    vi.useFakeTimers();
    authStore.setToken("opening-token");
    const first = deferred<string>();
    const second = deferred<string>();
    const { result, rerender } = renderHook(
      ({ subject }: { readonly subject: string }) =>
        useNotificationOpening({
          subject,
          read: () =>
            subject === "webhook:one" ? first.promise : second.promise,
        }),
      { initialProps: { subject: "webhook:one" } },
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 1));
    expect(result.current.phase).toBe("loading");

    rerender({ subject: "webhook:two" });
    // The new subject starts a fresh opening at its own silent stage.
    expect(result.current.phase).toBe("reading");
    expect(result.current.value).toBeNull();
    first.resolve("stale-one");
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS * 2));
    // The replaced subject's answer is dropped, so only its own opening can
    // settle this card.
    expect(result.current.value).toBeNull();

    second.resolve("current-two");
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS));
    expect(result.current.phase).toBe("ready");
    expect(result.current.value).toBe("current-two");
  });

  it("drops an answer that arrives after the authority changed", async () => {
    vi.useFakeTimers();
    authStore.setToken("first-account");
    const pending = deferred<string>();
    const { result } = renderHook(() =>
      useNotificationOpening({
        subject: "webhook:session",
        read: readOf(pending),
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 1));
    expect(result.current.phase).toBe("loading");
    authStore.clearToken();
    pending.resolve("other-account-definition");
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS * 2));
    // The answer of the ended session never opens the card.
    expect(result.current.phase).toBe("loading");
    expect(result.current.value).toBeNull();
  });
});

describe("[Task65.1] Notification form opening", () => {
  it("presents a fast query directly and a slow one only after half a second", async () => {
    vi.useFakeTimers();
    const fast = renderHook(() =>
      useNotificationQueryOpening({
        subject: "create",
        pending: false,
        failed: false,
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fast.result.current.phase).toBe("ready");
    expect(fast.result.current.shown).toBe(false);
    fast.unmount();

    const slow = renderHook(() =>
      useNotificationQueryOpening({
        subject: "create",
        pending: true,
        failed: false,
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS - 1));
    expect(slow.result.current.phase).toBe("reading");
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS));
    expect(slow.result.current.phase).toBe("loading");
    expect(slow.result.current.shown).toBe(true);
    slow.unmount();
  });

  it("keeps the compact card for its minimum and reports a timeout at eight seconds", async () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ pending }: { readonly pending: boolean }) =>
        useNotificationQueryOpening({
          subject: "edit:ops",
          pending,
          failed: false,
        }),
      { initialProps: { pending: true } },
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 1));
    expect(result.current.phase).toBe("loading");
    rerender({ pending: false });
    await act(() => vi.advanceTimersByTimeAsync(300));
    // The compact card is still inside its own minimum.
    expect(result.current.phase).toBe("loading");
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS));
    expect(result.current.phase).toBe("ready");

    const deadline = renderHook(() =>
      useNotificationQueryOpening({
        subject: "edit:slow",
        pending: true,
        failed: false,
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_DEADLINE_MS + 1));
    expect(deadline.result.current.phase).toBe("timeout");
    deadline.unmount();
  });

  it("keeps the painted compact card's handoff state for a settled slow read", async () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ pending }: { readonly pending: boolean }) =>
        useNotificationQueryOpening({
          subject: "edit:slow-handoff",
          pending,
          failed: false,
        }),
      { initialProps: { pending: true } },
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 1));
    expect(result.current.phase).toBe("loading");
    expect(result.current.shown).toBe(true);
    rerender({ pending: false });
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS + 60));
    // A slow read settles after its compact card, so the settled stage keeps
    // reporting the painted compact box: the one card grows from it rather
    // than being painted at its settled size.
    expect(result.current.phase).toBe("ready");
    expect(result.current.shown).toBe(true);
  });

  it("reports a query failure once the compact card has shown itself", async () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({
        pending,
        failed,
      }: {
        readonly pending: boolean;
        readonly failed: boolean;
      }) =>
        useNotificationQueryOpening({
          subject: "edit:denied",
          pending,
          failed,
        }),
      { initialProps: { pending: true, failed: false } },
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 1));
    rerender({ pending: false, failed: true });
    expect(result.current.phase).toBe("loading");
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS + 40));
    expect(result.current.phase).toBe("failed");
  });
});

describe("[Task65.1] Notification settled re-read", () => {
  it("keeps the opening answer until its own re-read settles, then lets the re-read decide", async () => {
    vi.useFakeTimers();
    authStore.setToken("opening-token");
    const pending = deferred<string>();
    const { result } = renderHook(() =>
      useNotificationReadback({
        subject: "webhook:ops",
        read: () => pending.promise,
      }),
    );
    // Nothing was re-read yet, so the opening's own answer still stands.
    expect(result.current.attempted).toBe(false);
    expect(result.current.value).toBeNull();

    let read!: () => void;
    act(() => {
      result.current.read();
      read = result.current.read;
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.attempted).toBe(true);
    expect(result.current.fetching).toBe(true);
    expect(result.current.value).toBeNull();

    pending.resolve("current");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.fetching).toBe(false);
    expect(result.current.failed).toBe(false);
    expect(result.current.value).toBe("current");
    void read;
  });
});
