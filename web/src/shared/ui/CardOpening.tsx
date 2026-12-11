import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { prefersReducedMotion } from "./modal-card";
import {
  CARD_OPENING_EASING,
  CARD_OPENING_HANDOFF_MS,
  CARD_OPENING_LEAVING_MS,
} from "./card-opening";

/** The painted compact box one handoff grows from. */
interface CompactBox {
  readonly width: number;
  readonly height: number;
}

export type CardOpeningViewPhase = "loading" | "failed" | "timeout";
export type CardOpeningViewState = CardOpeningViewPhase | "ready";

/** The centred spinner or error mark of the compact opening card. */
export function CardOpeningState({
  kind,
  leaving = false,
  detail = null,
  style,
}: {
  readonly kind: CardOpeningViewPhase;
  readonly leaving?: boolean;
  /** One bounded line naming why the read failed, never a raw exception. */
  readonly detail?: ReactNode;
  /** A pinned handoff keeps the leaving mark in its original painted band. */
  readonly style?: CSSProperties;
}) {
  const loading = kind === "loading";
  return (
    <div
      className={`mf-card-opening-status${leaving ? " is-leaving" : ""}`}
      style={style}
      aria-hidden={leaving ? true : undefined}
    >
      <div
        className="mf-card-opening-mark"
        role={leaving ? undefined : loading ? "status" : "alert"}
      >
        {loading ? (
          <span className="mf-card-opening-spinner" aria-hidden="true" />
        ) : (
          <svg
            className="mf-card-opening-error"
            viewBox="0 0 48 48"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M16 16l16 16M32 16 16 32"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
            />
          </svg>
        )}
        <span className="mf-card-opening-label">
          {loading ? "加载中" : kind === "timeout" ? "加载超时" : "加载失败"}
        </span>
      </div>
      {!loading && detail !== null && detail !== undefined && (
        <span className="mf-card-opening-detail">{detail}</span>
      )}
    </div>
  );
}

/**
 * The reading surface shared by every bounded card opening.
 *
 * One card carries every stage: the compact loading mark, the settled content,
 * the failure mark and the timeout mark are all painted in this one body, so a
 * slow opening never swaps one card for another. The compact box is measured
 * while the loading mark is painted; the settled card then grows from exactly
 * that box (280ms, shared easing) while the leaving mark fades out and the real
 * content fades in. Under reduced motion there is no growth and no cross-fade,
 * only the settled stage.
 */
export function CardOpeningSurface({
  phase,
  shown,
  grow = "measured",
  detail = null,
  children,
}: {
  readonly phase: CardOpeningViewState;
  /** The compact loading card was already on screen for this outcome. */
  readonly shown: boolean;
  /**
   * How the one card reaches its settled box. `measured` grows it from its own
   * painted compact box (detail and lifecycle cards). `styles` leaves the box
   * to the card's own width/height transition, so a card whose settled shell
   * already declares those sizes — the four-step form — grows by its real
   * style change instead of a second, independent animation.
   */
  readonly grow?: "measured" | "styles";
  /** One bounded line under the failed mark, matching that same card. */
  readonly detail?: ReactNode;
  readonly children: ReactNode;
}) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const compactBoxRef = useRef<CompactBox | null>(null);
  const [compactBodyHeight, setCompactBodyHeight] = useState<number | null>(
    null,
  );
  const [leavingStyle, setLeavingStyle] = useState<CSSProperties | null>(null);
  const compactSurfaceRect = useRef<{
    readonly top: number;
    readonly left: number;
    readonly width: number;
    readonly height: number;
  } | null>(null);
  const [markGone, setMarkGone] = useState(false);
  const handoff = shown && phase !== "loading";
  // A failed or timed-out card takes its final content height at once. Only a
  // settled card grows from the compact box: growing the failure card through
  // an intermediate height would clip the reason and then jump back.
  const boxHandoff = handoff && phase === "ready";
  const measured = grow === "measured";

  // Read the layout border box, not the painted rect: the entrance transform
  // can still scale the card when the observer first records its size.
  useLayoutEffect(() => {
    if (!measured || phase !== "loading") return undefined;
    const card = surfaceRef.current?.closest<HTMLElement>(".mf-modal-card");
    const body = surfaceRef.current?.closest<HTMLElement>(".mf-modal-body");
    const custom = surfaceRef.current?.closest<HTMLElement>(
      ".mf-automation-create-dialog",
    );
    if (!card && !custom) return undefined;
    const measure = () => {
      if (card) {
        compactBoxRef.current = {
          width: card.offsetWidth,
          height: card.offsetHeight,
        };
      }
      if (body !== null && body !== undefined) {
        setCompactBodyHeight(body.offsetHeight);
      }
      // The Automation form's compact mark sits in its own body band. Keep
      // that painted band fixed while the full header, body and footer enter,
      // so the leaving mark never travels into the settled layout.
      if (custom && surfaceRef.current !== null) {
        const cardRect = custom.getBoundingClientRect();
        const surfaceRect = surfaceRef.current.getBoundingClientRect();
        compactSurfaceRect.current = {
          top: surfaceRect.top - cardRect.top,
          left: surfaceRect.left - cardRect.left,
          width: surfaceRect.width,
          height: surfaceRect.height,
        };
      }
    };
    measure();
    // The entrance animation is still scaling the card when this effect first
    // runs; keep reading the painted band until the compact stage ends.
    const settled = custom ? window.setInterval(measure, 50) : undefined;
    if (typeof ResizeObserver === "undefined" || custom !== null) {
      return () => {
        if (settled !== undefined) window.clearInterval(settled);
      };
    }
    const observer = new ResizeObserver(measure);
    observer.observe(card!);
    return () => {
      if (settled !== undefined) window.clearInterval(settled);
      observer.disconnect();
    };
  }, [phase, measured]);

  // Keep the leaving Automation mark in the compact body band it painted.
  // The rect is expressed against the settled surface so the card's own
  // entrance transform cannot shift a viewport-fixed mark.
  useLayoutEffect(() => {
    if (!measured || !handoff || phase !== "ready") return;
    const surface = surfaceRef.current;
    const compact = compactSurfaceRect.current;
    const card = surface?.closest<HTMLElement>(".mf-automation-create-dialog");
    if (
      surface === null ||
      compact === null ||
      card === undefined ||
      card === null
    )
      return;
    const cardRect = card.getBoundingClientRect();
    const surfaceRect = surface.getBoundingClientRect();
    setLeavingStyle({
      position: "absolute",
      top: compact.top - (surfaceRect.top - cardRect.top),
      left: compact.left - (surfaceRect.left - cardRect.left),
      right: "auto",
      bottom: "auto",
      width: compact.width,
      height: compact.height,
    });
  }, [handoff, measured, phase]);

  // The settled handoff grows the one card from that box to its final size.
  useLayoutEffect(() => {
    if (!measured || !boxHandoff || prefersReducedMotion()) return undefined;
    const card = surfaceRef.current?.closest<HTMLElement>(".mf-modal-card");
    const box = compactBoxRef.current;
    if (!card || box === null) return undefined;
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    if (
      Math.abs(width - box.width) <= 1 &&
      Math.abs(height - box.height) <= 1
    ) {
      return undefined;
    }
    const animation = card.animate(
      [
        { width: `${box.width}px`, height: `${box.height}px` },
        { width: `${width}px`, height: `${height}px` },
      ],
      {
        duration: CARD_OPENING_HANDOFF_MS,
        easing: CARD_OPENING_EASING,
        fill: "backwards",
      },
    );
    return () => animation.cancel();
  }, [boxHandoff, measured]);

  // The leaving mark keeps its own exit before it leaves the surface.
  useEffect(() => {
    if (!handoff) return undefined;
    const timer = setTimeout(() => setMarkGone(true), CARD_OPENING_LEAVING_MS);
    return () => clearTimeout(timer);
  }, [handoff]);

  const leaving = handoff && !markGone && !prefersReducedMotion();
  return (
    <div
      className={`mf-card-opening-surface${leaving ? " mf-card-opening-expanding" : ""}`}
      ref={surfaceRef}
      style={
        compactBodyHeight === null
          ? undefined
          : ({
              "--mf-card-opening-compact-body": `${compactBodyHeight}px`,
            } as CSSProperties)
      }
    >
      {phase === "loading" ? <CardOpeningState kind="loading" /> : null}
      {leaving ? (
        <CardOpeningState
          kind="loading"
          leaving
          style={leavingStyle ?? undefined}
        />
      ) : null}
      {phase !== "loading" ? (
        <div
          className={`mf-card-opening-content${handoff ? " is-entering" : ""}`}
        >
          {phase === "ready" ? (
            children
          ) : (
            <CardOpeningState
              kind={phase === "timeout" ? "timeout" : "failed"}
              detail={phase === "failed" ? detail : null}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}
