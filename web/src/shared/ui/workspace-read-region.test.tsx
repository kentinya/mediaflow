import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READ_REVEAL_FADE_MS, READ_REVEAL_LIST_DELAY_MS } from "./read-reveal";
import { WorkspaceReadRegion } from "./workspace-read-region";

function List({ pending = false, scope = "inventory", rows = 1 } = {}) {
  return (
    <WorkspaceReadRegion
      pending={pending}
      scope={scope}
      title="正在读取清单"
      description="读取当前清单。"
    >
      {!pending && rows > 0 && <p>当前清单：{rows} 项</p>}
    </WorkspaceReadRegion>
  );
}

const skeleton = () => document.querySelector(".mf-workspace-read-skeleton");
const advanceReveal = () =>
  act(() => vi.advanceTimersByTime(READ_REVEAL_LIST_DELAY_MS));
const finishExit = () => {
  act(() => vi.advanceTimersByTime(0));
  act(() => vi.advanceTimersByTime(READ_REVEAL_FADE_MS));
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("workspace list read", () => {
  it("uses the static frame for a fast read without ever showing a skeleton", () => {
    const { container, rerender } = render(<List pending />);
    const frame = container.firstElementChild;
    expect(frame).toHaveAttribute("data-initial-read", "pending");
    expect(skeleton()).toBeNull();
    rerender(<List />);
    advanceReveal();
    expect(screen.getByText("当前清单：1 项")).toBeVisible();
    expect(container.firstElementChild).toBe(frame);
    expect(frame).not.toHaveAttribute("data-initial-read");
    expect(skeleton()).toBeNull();
  });

  it("shows a slow skeleton in the same frame and fades it as soon as the result appears", () => {
    const { container, rerender } = render(<List pending />);
    const frame = container.firstElementChild;
    advanceReveal();
    expect(frame).toContainElement(skeleton() as HTMLElement);
    expect(skeleton()).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByRole("status")).toHaveClass("mf-visually-hidden");
    rerender(<List rows={2} />);
    expect(screen.getByText("当前清单：2 项")).toBeVisible();
    expect(frame).toContainElement(skeleton() as HTMLElement);
    expect(skeleton()).toHaveClass("mf-wait-reveal-leaving");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    finishExit();
    expect(skeleton()).toBeNull();
    rerender(<List rows={3} />);
    advanceReveal();
    expect(skeleton()).toBeNull();
  });

  it("does not carry the last scope's skeleton into a new read or an empty result", () => {
    const { rerender } = render(<List pending />);
    advanceReveal();
    expect(skeleton()).not.toBeNull();
    rerender(<List pending scope="other" />);
    expect(skeleton()).toBeNull();
    advanceReveal();
    expect(skeleton()).not.toBeNull();
    rerender(<List scope="other" rows={0} />);
    expect(skeleton()).toHaveClass("mf-wait-reveal-leaving");
    finishExit();
    expect(skeleton()).toBeNull();
  });
});
