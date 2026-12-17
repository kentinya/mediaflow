import { render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useNearListEnd } from "./use-near-list-end";

afterEach(() => vi.unstubAllGlobals());

const findRoot = (marker: HTMLElement) => marker.parentElement;

function List({
  onNearEnd,
  enabled,
  scope,
  card = false,
}: {
  onNearEnd: () => void;
  enabled: boolean;
  scope?: string;
  card?: boolean;
}) {
  const marker = useRef<HTMLDivElement>(null);
  useNearListEnd({
    marker,
    enabled,
    scope,
    rootMargin: "0px 0px 240px 0px",
    findRoot: card ? findRoot : undefined,
    documentFallbackDistance: card ? undefined : 240,
    onNearEnd,
  });
  return (
    <section aria-label="滚动区">
      <div data-testid="tail" ref={marker} />
    </section>
  );
}

it("observes the actual card root and ignores callbacks after disabling or leaving", () => {
  const callbacks: IntersectionObserverCallback[] = [];
  const observe = vi.fn();
  const disconnect = vi.fn();
  const observers = vi.fn(function (callback: IntersectionObserverCallback) {
    callbacks.push(callback);
    return { observe, disconnect };
  });
  vi.stubGlobal("IntersectionObserver", observers);
  const load = vi.fn();
  const nextLoad = vi.fn();
  const view = render(<List enabled card onNearEnd={load} scope="first" />);
  const tail = view.getByTestId("tail");
  expect(observe).toHaveBeenCalledWith(tail);
  expect(observers).toHaveBeenCalledWith(expect.any(Function), {
    root: tail.parentElement,
    rootMargin: "0px 0px 240px 0px",
  });
  const emit = (index: number, isIntersecting: boolean) =>
    callbacks[index]?.(
      [{ isIntersecting } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
  emit(0, false);
  expect(load).not.toHaveBeenCalled();
  emit(0, true);
  expect(load).toHaveBeenCalledOnce();

  view.rerender(<List enabled card onNearEnd={nextLoad} scope="first" />);
  expect(observers).toHaveBeenCalledTimes(1);
  emit(0, true);
  expect(nextLoad).toHaveBeenCalledOnce();
  view.rerender(
    <List enabled={false} card onNearEnd={nextLoad} scope="first" />,
  );
  expect(disconnect).toHaveBeenCalledOnce();
  emit(0, true);
  expect(nextLoad).toHaveBeenCalledOnce();

  view.rerender(<List enabled onNearEnd={nextLoad} scope="second" />);
  expect(observers).toHaveBeenLastCalledWith(expect.any(Function), {
    root: null,
    rootMargin: "0px 0px 240px 0px",
  });
  view.unmount();
  emit(1, true);
  expect(nextLoad).toHaveBeenCalledOnce();
});

it("keeps the opted-in document fallback and removes its listeners", () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const load = vi.fn();
  const view = render(<List enabled onNearEnd={load} />);
  expect(load).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event("scroll"));
  window.dispatchEvent(new Event("resize"));
  expect(load).toHaveBeenCalledTimes(3);
  view.unmount();
  window.dispatchEvent(new Event("scroll"));
  expect(load).toHaveBeenCalledTimes(3);
});
