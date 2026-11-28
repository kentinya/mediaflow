import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScrollRegion } from "./scroll-area";

function setBox(
  element: HTMLElement,
  box: {
    readonly clientWidth: number;
    readonly clientHeight: number;
    readonly scrollWidth: number;
    readonly scrollHeight: number;
  },
): void {
  for (const [key, value] of Object.entries(box)) {
    Object.defineProperty(element, key, { configurable: true, value });
  }
}

function scrollTo(
  element: HTMLElement,
  values: { readonly left?: number; readonly top?: number },
): void {
  if (values.left !== undefined) element.scrollLeft = values.left;
  if (values.top !== undefined) element.scrollTop = values.top;
  act(() => {
    window.dispatchEvent(new Event("scroll"));
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ScrollRegion", () => {
  it("shows a rail only for real overflow and never adds horizontal copy", () => {
    vi.useFakeTimers();
    render(
      <ScrollRegion className="test-scroll" axis="both">
        <div>content</div>
      </ScrollRegion>,
    );
    const viewport = document.querySelector<HTMLElement>(".test-scroll");
    expect(viewport).not.toBeNull();
    setBox(viewport as HTMLElement, {
      clientWidth: 300,
      clientHeight: 100,
      scrollWidth: 600,
      scrollHeight: 300,
    });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    const x = document.querySelector(".mf-scroll-cue-x");
    const y = document.querySelector(".mf-scroll-cue-y");
    expect(x).toHaveAttribute("data-available", "true");
    expect(x).toHaveAttribute("data-visible", "true");
    expect(y).toHaveAttribute("data-available", "true");
    expect(y).toHaveAttribute("data-visible", "false");
    // Wide tables show the rail only; no horizontal copy or arrow is drawn.
    expect(document.querySelector(".mf-scroll-hint")).toBeNull();

    // A gesture that does not change the offset keeps the first-use rail.
    scrollTo(viewport as HTMLElement, { left: 0 });
    expect(x).toHaveAttribute("data-visible", "true");

    // One effective horizontal move is the first use: the rail stays while
    // moving, then fades at rest.
    scrollTo(viewport as HTMLElement, { left: 120 });
    expect(x).toHaveAttribute("data-visible", "true");
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(x).toHaveAttribute("data-visible", "false");
    expect(document.querySelector(".mf-scroll-hint")).toBeNull();

    // At the real right edge the next valid horizontal move shows the rail
    // again briefly; no horizontal copy is introduced at either end.
    scrollTo(viewport as HTMLElement, { left: 300 });
    expect(document.querySelector(".mf-scroll-hint")).toBeNull();
    expect(x).toHaveAttribute("data-visible", "true");
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(x).toHaveAttribute("data-visible", "false");

    // The vertical rail appears for a changed vertical offset and fades on
    // the same settle timer.
    scrollTo(viewport as HTMLElement, { top: 80 });
    expect(y).toHaveAttribute("data-visible", "true");
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(y).toHaveAttribute("data-visible", "false");
  });

  it("does not draw a horizontal rail when the content fits", () => {
    render(
      <ScrollRegion className="fit-scroll">
        <div>content</div>
      </ScrollRegion>,
    );
    const viewport = document.querySelector<HTMLElement>(".fit-scroll");
    expect(viewport).not.toBeNull();
    setBox(viewport as HTMLElement, {
      clientWidth: 600,
      clientHeight: 100,
      scrollWidth: 600,
      scrollHeight: 100,
    });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(document.querySelector(".mf-scroll-cue-x")).toHaveAttribute(
      "data-available",
      "false",
    );
    expect(document.querySelector(".mf-scroll-hint")).toBeNull();
  });
});
