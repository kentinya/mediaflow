import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  CARD_OPENING_DEADLINE_MS,
  CARD_OPENING_MINIMUM_MS,
  CARD_OPENING_REVEAL_MS,
} from "../../../shared/ui/card-opening";
import { ApiReadError } from "../../../shared/api/api-errors";
import {
  automationOpeningFailureDetail,
  automationOpeningUnauthorized,
  useAutomationQueryOpening,
} from "./automation-opening";

afterEach(() => {
  vi.useRealTimers();
});

describe("[Task66.1] Automation card opening", () => {
  it("opens a fast read directly without painting the compact card", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() =>
      useAutomationQueryOpening({
        subject: "create",
        ready: true,
        failed: false,
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.phase).toBe("ready");
    expect(result.current.shown).toBe(false);
  });

  it("keeps the compact card for half a second after the half-second reveal", async () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ ready }: { readonly ready: boolean }) =>
        useAutomationQueryOpening({
          subject: "edit",
          ready,
          failed: false,
        }),
      { initialProps: { ready: false } },
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS - 1));
    expect(result.current.phase).toBe("reading");
    await act(() => vi.advanceTimersByTimeAsync(2));
    expect(result.current.phase).toBe("loading");
    expect(result.current.shown).toBe(true);

    rerender({ ready: true });
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS - 300));
    expect(result.current.phase).toBe("loading");
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(result.current.phase).toBe("ready");
    expect(result.current.shown).toBe(true);
  });

  it("reports the eight second timeout and drops a late readiness", async () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ ready }: { readonly ready: boolean }) =>
        useAutomationQueryOpening({
          subject: "copy",
          ready,
          failed: false,
        }),
      { initialProps: { ready: false } },
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_DEADLINE_MS - 1));
    expect(result.current.phase).toBe("loading");
    await act(() => vi.advanceTimersByTimeAsync(2));
    expect(result.current.phase).toBe("timeout");
    rerender({ ready: true });
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS * 2));
    expect(result.current.phase).toBe("timeout");
  });

  it("keeps the compact card's minimum before a clear failure", async () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ failed }: { readonly failed: boolean }) =>
        useAutomationQueryOpening({
          subject: "remove",
          ready: false,
          failed,
        }),
      { initialProps: { failed: false } },
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 1));
    expect(result.current.phase).toBe("loading");
    rerender({ failed: true });
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(result.current.phase).toBe("loading");
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS + 40));
    expect(result.current.phase).toBe("failed");
  });

  it("cancels a pending opening without painting a late result", async () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ ready }: { readonly ready: boolean }) =>
        useAutomationQueryOpening({
          subject: "directory",
          ready,
          failed: false,
        }),
      { initialProps: { ready: false } },
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 1));
    expect(result.current.phase).toBe("loading");
    act(() => result.current.cancel());
    rerender({ ready: true });
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS * 2));
    expect(result.current.phase).toBe("loading");
  });

  it("starts a fresh silent opening when the subject changes", async () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ subject }: { readonly subject: string }) =>
        useAutomationQueryOpening({
          subject,
          ready: false,
          failed: false,
        }),
      { initialProps: { subject: "definition:one" } },
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 1));
    expect(result.current.phase).toBe("loading");
    rerender({ subject: "definition:two" });
    expect(result.current.phase).toBe("reading");
  });

  it("separates permission denial from an ordinary read failure", () => {
    const forbidden = new ApiReadError("forbidden");
    const unavailable = new ApiReadError("unavailable");
    expect(automationOpeningFailureDetail([forbidden])).toBe(
      "当前身份没有读取这张卡的权限。",
    );
    expect(automationOpeningFailureDetail([unavailable])).toBe(
      "无法读取当前配置；关闭后从原入口重新打开。",
    );
    expect(automationOpeningUnauthorized([forbidden])).toBe(false);
    expect(
      automationOpeningUnauthorized([new ApiReadError("unauthorized")]),
    ).toBe(true);
  });
});
