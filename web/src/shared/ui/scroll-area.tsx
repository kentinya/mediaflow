/**
 * One presentation-only scroll affordance for every real scroll container.
 *
 * Native scrollbars are hidden by the owning stylesheet so a classic
 * scrollbar can never change the layout width. These rails are drawn over the
 * real viewport from measured overflow and scroll offset:
 *
 * - a vertical rail appears only while the content is actually moving;
 * - a horizontal rail stays before the first effective horizontal gesture,
 *   then behaves like the vertical rail.
 *
 * Wheel, touch, trackpad, keyboard and programmatic scrolling remain native.
 * Under forced colours the stylesheet restores the system scrollbar and hides
 * these rails.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type AriaRole,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";

const CUE_HIDE_DELAY_MS = 640;
const CUE_TRACK_INSET = 6;
const CUE_MIN_LENGTH = 20;

interface HorizontalMemory {
  readonly offset: number;
  /**
   * A real horizontal move happened in this list context. Reloading the same
   * context restores both the offset and the settled rail state, so a rail
   * that already faded never returns as the first-use resident rail.
   */
  readonly used: boolean;
}

/**
 * Remount-safe horizontal position for tables whose opening card lives on a
 * sibling route. Presentation only: no offset ever leaves this browser tab.
 */
const horizontalMemory = new Map<string, HorizontalMemory>();

export type ScrollAxis = "x" | "y" | "both";

interface CueMetrics {
  readonly available: boolean;
  readonly visible: boolean;
  readonly size: number;
  readonly offset: number;
}

interface ScrollMetrics {
  readonly x: CueMetrics;
  readonly y: CueMetrics;
}

const EMPTY_CUE: CueMetrics = {
  available: false,
  visible: false,
  size: 0,
  offset: 0,
};

const EMPTY_METRICS: ScrollMetrics = {
  x: EMPTY_CUE,
  y: EMPTY_CUE,
};

function scrollElement(
  target: RefObject<HTMLElement | null> | "document",
): HTMLElement | null {
  if (target === "document") {
    return document.scrollingElement instanceof HTMLElement
      ? document.scrollingElement
      : (document.documentElement ?? document.body ?? null);
  }
  return target.current;
}

function maximumOffset(element: HTMLElement, axis: "x" | "y"): number {
  return Math.max(
    0,
    axis === "x"
      ? element.scrollWidth - element.clientWidth
      : element.scrollHeight - element.clientHeight,
  );
}

function currentOffset(element: HTMLElement, axis: "x" | "y"): number {
  return axis === "x" ? element.scrollLeft : element.scrollTop;
}

function cueMetrics(
  max: number,
  viewport: number,
  offset: number,
  visible: boolean,
): CueMetrics {
  if (max <= 0 || viewport <= 0) return EMPTY_CUE;
  const track = Math.max(CUE_MIN_LENGTH, viewport - CUE_TRACK_INSET);
  const size = Math.min(
    track,
    Math.max(CUE_MIN_LENGTH, track * (viewport / (viewport + max))),
  );
  const position = Math.max(0, Math.min(offset, max)) / max;
  return {
    available: true,
    visible,
    size: Math.round(size),
    offset: Math.round(3 + (track - size) * position),
  };
}

function sameMetrics(left: ScrollMetrics, right: ScrollMetrics): boolean {
  return (
    left.x.available === right.x.available &&
    left.x.visible === right.x.visible &&
    left.x.size === right.x.size &&
    left.x.offset === right.x.offset &&
    left.y.available === right.y.available &&
    left.y.visible === right.y.visible &&
    left.y.size === right.y.size &&
    left.y.offset === right.y.offset
  );
}

/**
 * Measure one element (or the document) as its content, viewport and offset
 * change. `mode` keeps the rail rules separate from navigation or business
 * state, so no page needs its own scroll model.
 */
export function useScrollMetrics(
  target: RefObject<HTMLElement | null> | "document",
  axis: ScrollAxis,
  initialHorizontalUsed = false,
  /**
   * The next programmatic horizontal offset, if any. A scroll event at that
   * exact offset is an automatic reveal, not an operator gesture, so it must
   * not consume the first-use horizontal rail.
   */
  programmaticHorizontal?: RefObject<number | null>,
): ScrollMetrics {
  const [metrics, setMetrics] = useState<ScrollMetrics>(EMPTY_METRICS);
  const previousOffset = useRef({ x: 0, y: 0 });
  const usedHorizontal = useRef(initialHorizontalUsed);
  const moving = useRef({ x: false, y: false });
  const timers = useRef<{ x: number | null; y: number | null }>({
    x: null,
    y: null,
  });

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const element = scrollElement(target);
    if (element === null) return undefined;
    let disposed = false;

    const measure = () => {
      if (disposed) return;
      const current = scrollElement(target);
      if (current === null) return;
      const maxX = axis === "y" ? 0 : maximumOffset(current, "x");
      const maxY = axis === "x" ? 0 : maximumOffset(current, "y");
      const offsetX = currentOffset(current, "x");
      const offsetY = currentOffset(current, "y");
      if (offsetX !== previousOffset.current.x)
        previousOffset.current.x = offsetX;
      if (offsetY !== previousOffset.current.y)
        previousOffset.current.y = offsetY;
      const next: ScrollMetrics = {
        x: cueMetrics(
          maxX,
          current.clientWidth,
          offsetX,
          axis !== "y" && (moving.current.x || !usedHorizontal.current),
        ),
        y: cueMetrics(
          maxY,
          current.clientHeight,
          offsetY,
          axis !== "x" && moving.current.y,
        ),
      };
      setMetrics((previous) => (sameMetrics(previous, next) ? previous : next));
    };

    const stopMoving = (rail: "x" | "y") => {
      moving.current[rail] = false;
      timers.current[rail] = null;
      measure();
    };

    const handleScroll = () => {
      const current = scrollElement(target);
      if (current === null) return;
      const offsetX = currentOffset(current, "x");
      const offsetY = currentOffset(current, "y");
      const programmatic = programmaticHorizontal?.current ?? null;
      if (programmaticHorizontal !== undefined && programmatic !== null) {
        programmaticHorizontal.current = null;
        if (offsetX === programmatic) {
          // An automatic reveal moved the viewport; it is not the first
          // effective horizontal gesture.
          previousOffset.current.x = offsetX;
          measure();
          return;
        }
      }
      if (axis !== "y" && offsetX !== previousOffset.current.x) {
        previousOffset.current.x = offsetX;
        usedHorizontal.current = true;
        moving.current.x = true;
        if (timers.current.x !== null) window.clearTimeout(timers.current.x);
        timers.current.x = window.setTimeout(
          () => stopMoving("x"),
          CUE_HIDE_DELAY_MS,
        );
      }
      if (axis !== "x" && offsetY !== previousOffset.current.y) {
        previousOffset.current.y = offsetY;
        moving.current.y = true;
        if (timers.current.y !== null) window.clearTimeout(timers.current.y);
        timers.current.y = window.setTimeout(
          () => stopMoving("y"),
          CUE_HIDE_DELAY_MS,
        );
      }
      measure();
    };

    // The horizontal rail stays before the first effective move. A gesture
    // that begins and ends at the same offset never reaches this handler with
    // a changed value, so it cannot consume the initial persistent rail.
    window.addEventListener("scroll", handleScroll, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", measure);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(measure);
      observer.observe(element);
      const firstChild = element.firstElementChild;
      if (firstChild instanceof HTMLElement) observer.observe(firstChild);
    }

    // An async read can replace the content without changing the element's
    // box. Observe the child subtree shape as well as its box.
    const mutationObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(measure)
        : null;
    mutationObserver?.observe(element, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "colspan", "rowspan"],
    });

    previousOffset.current = {
      x: axis === "y" ? 0 : currentOffset(element, "x"),
      y: axis === "x" ? 0 : currentOffset(element, "y"),
    };
    measure();

    return () => {
      disposed = true;
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", measure);
      observer?.disconnect();
      mutationObserver?.disconnect();
      if (timers.current.x !== null) window.clearTimeout(timers.current.x);
      if (timers.current.y !== null) window.clearTimeout(timers.current.y);
      timers.current = { x: null, y: null };
    };
  }, [axis, target, programmaticHorizontal]);

  return metrics;
}

function cueStyle(metrics: CueMetrics): CSSProperties {
  return {
    "--mf-cue-size": `${metrics.size}px`,
    "--mf-cue-offset": `${metrics.offset}px`,
    opacity: metrics.visible ? 1 : 0,
  } as CSSProperties;
}

/** One measured rail for a viewport that already renders its own element. */
export function ScrollCue({
  metrics,
  axis,
}: {
  readonly metrics: CueMetrics;
  readonly axis: "x" | "y";
}) {
  return (
    <span
      aria-hidden="true"
      className={`mf-scroll-cue mf-scroll-cue-${axis}`}
      data-available={metrics.available}
      data-visible={metrics.visible}
      style={cueStyle(metrics)}
    />
  );
}

export interface ScrollRegionProps {
  readonly children: ReactNode;
  /** Class names that already own the real scroll element. */
  readonly className?: string;
  readonly frameClassName?: string;
  readonly axis?: ScrollAxis;
  /** Accessible name when the region should be a keyboard reachable stop. */
  readonly label?: string;
  readonly focusable?: boolean;
  /** Semantic role for a named group such as an Explore filter row. */
  readonly role?: AriaRole;
  /**
   * Adopt an owner's ref for the real scrolling viewport, so the owner can
   * move keyboard focus to its reading column without querying the DOM.
   */
  readonly viewportRef?: RefObject<HTMLDivElement | null>;
  /** Expose a read that is still loading on the scrolling group itself. */
  readonly busy?: boolean;
  /**
   * Preserve the real horizontal offset and first-use state when a route
   * remount recreates this viewport for the same list context. Omit it for
   * ordinary cards.
   */
  readonly scrollMemoryKey?: string;
}

/**
 * A measured scroll viewport with an overlaid rail. The element carrying the
 * caller's class remains the native scroll owner, so existing layout, sticky
 * headers and programmatic scrolling keep working unchanged.
 */
function ScrollRegionViewport({
  children,
  className,
  frameClassName,
  axis = "both",
  label,
  focusable = false,
  role,
  viewportRef: ownerViewportRef,
  busy,
  scrollMemoryKey,
}: ScrollRegionProps) {
  const ownViewportRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = ownerViewportRef ?? ownViewportRef;
  const remembered =
    scrollMemoryKey === undefined
      ? undefined
      : horizontalMemory.get(scrollMemoryKey);
  const metrics = useScrollMetrics(
    viewportRef,
    axis,
    remembered?.used ?? false,
  );

  useLayoutEffect(() => {
    if (scrollMemoryKey === undefined) return undefined;
    const element = viewportRef.current;
    if (element === null) return undefined;
    const saved = horizontalMemory.get(scrollMemoryKey);
    if (saved !== undefined && saved.offset > 0) {
      element.scrollLeft = saved.offset;
    }
    let lastOffset = element.scrollLeft;
    const remember = () => {
      const offset = element.scrollLeft;
      const previous = horizontalMemory.get(scrollMemoryKey);
      horizontalMemory.set(scrollMemoryKey, {
        offset,
        used:
          (previous?.used ?? false) ||
          (saved?.used ?? false) ||
          offset !== lastOffset,
      });
      lastOffset = offset;
    };
    element.addEventListener("scroll", remember, { passive: true });
    return () => element.removeEventListener("scroll", remember);
  }, [scrollMemoryKey, viewportRef]);
  const classes = ["mf-scroll-frame", frameClassName ?? ""]
    .filter((value) => value !== "")
    .join(" ");
  const viewportClasses = [className ?? "", "mf-scroll-native-hidden"]
    .filter((value) => value !== "")
    .join(" ");

  return (
    <div className={classes} data-scroll-axis={axis}>
      <div
        ref={viewportRef}
        className={viewportClasses}
        tabIndex={focusable ? 0 : undefined}
        role={role ?? (focusable && label !== undefined ? "region" : undefined)}
        aria-label={label}
        aria-busy={busy === undefined ? undefined : busy}
      >
        {children}
      </div>
      {axis !== "y" ? (
        <span
          aria-hidden="true"
          className="mf-scroll-cue mf-scroll-cue-x"
          data-available={metrics.x.available}
          data-visible={metrics.x.visible}
          style={cueStyle(metrics.x)}
        />
      ) : null}
      {axis !== "x" ? (
        <span
          aria-hidden="true"
          className="mf-scroll-cue mf-scroll-cue-y"
          data-available={metrics.y.available}
          data-visible={metrics.y.visible}
          style={cueStyle(metrics.y)}
        />
      ) : null}
    </div>
  );
}

/**
 * Keep the measured viewport mounted for an ordinary card, but replace it
 * when the list context changes so a fresh table gets its own first-use rail
 * instead of inheriting the previous filter's settled state.
 */
export function ScrollRegion(props: ScrollRegionProps) {
  const contextKey =
    props.scrollMemoryKey === undefined
      ? "unkeyed"
      : `keyed:${props.scrollMemoryKey}`;
  return <ScrollRegionViewport key={contextKey} {...props} />;
}

/**
 * The document's own vertical viewport. It is rendered once by the shell so
 * every main page, including the root entry, shares the same rail and the
 * page width never changes when scrolling starts or stops.
 */
export function DocumentScrollCue() {
  const metrics = useScrollMetrics("document", "y");
  return (
    <span
      aria-hidden="true"
      className="mf-scroll-cue mf-scroll-cue-y mf-scroll-cue-doc"
      data-available={metrics.y.available}
      data-visible={metrics.y.visible}
      style={cueStyle(metrics.y)}
    />
  );
}
