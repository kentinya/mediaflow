import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useReadHint, useReadReveal } from "./read-reveal";

function Probe({
  pending,
  label,
  delayMs = 400,
  minimumMs = 0,
}: {
  readonly pending: boolean;
  readonly label: string;
  readonly delayMs?: number;
  readonly minimumMs?: number;
}) {
  const revealed = useReadReveal(pending, delayMs, minimumMs);
  return revealed ? (
    <p role="status">{label}</p>
  ) : (
    <p data-testid="idle">idle</p>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useReadReveal", () => {
  it("holds immediate feedback for 200 ms even when the request settles at once", () => {
    vi.useFakeTimers();
    const view = render(
      <Probe pending label="submitting" delayMs={0} minimumMs={200} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("submitting");
    view.rerender(
      <Probe pending={false} label="submitting" delayMs={0} minimumMs={200} />,
    );
    act(() => vi.advanceTimersToNextFrame());
    act(() => vi.advanceTimersByTime(199));
    expect(screen.getByRole("status")).toHaveTextContent("submitting");
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("never reveals the waiting feedback when the read settles first", () => {
    vi.useFakeTimers();
    const view = render(<Probe pending label="slow read" />);

    // A read that finishes inside the window is over before the gate opens.
    act(() => {
      vi.advanceTimersByTime(100);
    });
    view.rerender(<Probe pending={false} label="slow read" />);
    // Even far past the original deadline the settled read shows no waiting
    // feedback: the gate re-arms only for a new pending state.
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("reveals one stable busy state only after the read is genuinely slow", () => {
    vi.useFakeTimers();
    render(<Probe pending label="slow read" />);
    expect(screen.queryByRole("status")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByRole("status")).toHaveTextContent("slow read");

    // It stays visible while the read is still outstanding: one stable state,
    // not a repeating flash.
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByRole("status")).toHaveTextContent("slow read");
  });

  it("hides a settled default read immediately and re-arms for the next one", () => {
    vi.useFakeTimers();
    const view = render(<Probe pending label="read one" />);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByRole("status")).toHaveTextContent("read one");

    view.rerender(<Probe pending={false} label="read one" />);
    expect(screen.queryByRole("status")).toBeNull();

    view.rerender(<Probe pending label="read two" />);
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(screen.queryByRole("status")).toBeNull();
    view.rerender(<Probe pending={false} label="read two" />);
    view.rerender(<Probe pending label="read two" />);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByRole("status")).toHaveTextContent("read two");
  });

  it("keeps an explicitly slow hint for its minimum and never lets a fast read inherit it", () => {
    vi.useFakeTimers();
    const view = render(<Probe pending label="read one" minimumMs={400} />);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByRole("status")).toHaveTextContent("read one");

    view.rerender(<Probe pending={false} label="read one" minimumMs={400} />);
    act(() => {
      vi.advanceTimersByTime(399);
    });
    expect(screen.getByRole("status")).toHaveTextContent("read one");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole("status")).toBeNull();

    // A new read starts closed even if asserted before the old minimum ended.
    view.rerender(<Probe pending label="read two" minimumMs={400} />);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByRole("status")).toHaveTextContent("read two");
    view.rerender(<Probe pending={false} label="read two" minimumMs={400} />);
    view.rerender(<Probe pending label="read three" minimumMs={400} />);
    expect(screen.queryByRole("status")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(screen.queryByRole("status")).toBeNull();
    view.rerender(<Probe pending={false} label="read three" minimumMs={400} />);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.queryByRole("status")).toBeNull();
  });
});

function HintProbe({
  pending,
  resetKey = "scope-one",
}: {
  readonly pending: boolean;
  readonly resetKey?: string;
}) {
  const hint = useReadHint(pending, 200, 400, resetKey);
  return (
    <div
      data-testid="hint"
      data-visible={hint.visible ? "true" : "false"}
      data-leaving={hint.leaving ? "true" : "false"}
      data-class={hint.className ?? ""}
    />
  );
}

describe("useReadHint", () => {
  it("shows after 200 ms, fades in, keeps 400 ms including the fade, then leaves independently", () => {
    vi.useFakeTimers();
    const view = render(<HintProbe pending />);
    const hint = () => screen.getByTestId("hint");
    act(() => vi.advanceTimersByTime(199));
    expect(hint().dataset.visible).toBe("false");
    act(() => vi.advanceTimersByTime(1));
    expect(hint().dataset.visible).toBe("true");
    expect(hint().dataset.class).toBe("mf-wait-reveal");
    // Data arrives at 475 ms: content is immediate, the hint holds until its
    // own 400 ms minimum (from first visible at 200 -> 600) and then fades out.
    act(() => vi.advanceTimersByTime(275));
    view.rerender(<HintProbe pending={false} />);
    expect(hint().dataset.visible).toBe("true");
    expect(hint().dataset.leaving).toBe("false");
    act(() => vi.advanceTimersByTime(124));
    expect(hint().dataset.visible).toBe("true");
    expect(hint().dataset.leaving).toBe("false");
    act(() => vi.advanceTimersByTime(1));
    expect(hint().dataset.visible).toBe("true");
    expect(hint().dataset.leaving).toBe("true");
    expect(hint().dataset.class).toBe("mf-wait-reveal mf-wait-reveal-leaving");
    act(() => vi.advanceTimersByTime(179));
    expect(hint().dataset.leaving).toBe("true");
    act(() => vi.advanceTimersByTime(1));
    expect(hint().dataset.visible).toBe("false");
  });

  it("starts the independent exit immediately when the minimum already elapsed", () => {
    vi.useFakeTimers();
    const view = render(<HintProbe pending />);
    act(() => vi.advanceTimersByTime(700));
    view.rerender(<HintProbe pending={false} />);
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByTestId("hint").dataset.leaving).toBe("true");
  });

  it("never inherits an earlier hint in a fast reset scope or under reduced motion", () => {
    vi.useFakeTimers();
    const view = render(<HintProbe pending />);
    act(() => vi.advanceTimersByTime(700));
    expect(screen.getByTestId("hint").dataset.visible).toBe("true");
    // A new scope starts closed and a fast read stays without feedback.
    view.rerender(<HintProbe pending resetKey="scope-two" />);
    expect(screen.getByTestId("hint").dataset.visible).toBe("false");
    act(() => vi.advanceTimersByTime(100));
    view.rerender(<HintProbe pending={false} resetKey="scope-two" />);
    act(() => vi.advanceTimersByTime(1_000));
    expect(screen.getByTestId("hint").dataset.visible).toBe("false");

    const original = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({
        matches: true,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
    try {
      view.rerender(<HintProbe pending resetKey="scope-three" />);
      act(() => vi.advanceTimersByTime(600));
      expect(screen.getByTestId("hint").dataset.visible).toBe("true");
      view.rerender(<HintProbe pending={false} resetKey="scope-three" />);
      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByTestId("hint").dataset.visible).toBe("false");
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: original,
      });
    }
  });
});
