import { useEffect, useRef, useState, type ReactNode } from "react";
import { ModalCardShell, prefersReducedMotion } from "./modal-card";
import { CARD_OPENING_CROSSFADE_MS } from "./card-opening";

export type CardOpeningViewPhase = "loading" | "failed" | "timeout";
export type CardOpeningViewState = CardOpeningViewPhase | "ready";

/** The centred spinner or error mark of the compact opening card. */
export function CardOpeningState({
  kind,
  leaving = false,
}: {
  readonly kind: CardOpeningViewPhase;
  readonly leaving?: boolean;
}) {
  const loading = kind === "loading";
  return (
    <div
      className={`mf-card-opening-status${leaving ? " is-leaving" : ""}`}
      role={leaving ? undefined : loading ? "status" : "alert"}
      aria-hidden={leaving ? true : undefined}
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
  );
}

/**
 * The reading surface shared by every bounded card opening.
 *
 * A settled ready state renders `children`; a compact loading/failed/timeout
 * stage keeps the same card body, so the card grows in place when the real
 * content arrives instead of a second card entering. `shown` records that the
 * compact loading card was already painted, which is what selects the
 * cross-fade between the leaving mark and the entering content.
 */
export function CardOpeningSurface({
  phase,
  shown,
  children,
}: {
  readonly phase: CardOpeningViewState;
  /** The compact loading card was already on screen for this outcome. */
  readonly shown: boolean;
  readonly children: ReactNode;
}) {
  const [spinnerExited, setSpinnerExited] = useState(false);
  const crossfade = shown && phase !== "loading";
  useEffect(() => {
    if (!crossfade) return undefined;
    const timer = setTimeout(
      () => setSpinnerExited(true),
      CARD_OPENING_CROSSFADE_MS,
    );
    return () => clearTimeout(timer);
  }, [crossfade]);
  const loadingLeaving = crossfade && !spinnerExited && !prefersReducedMotion();
  return (
    <div className="mf-card-opening-surface">
      {phase === "loading" ? <CardOpeningState kind="loading" /> : null}
      {loadingLeaving ? <CardOpeningState kind="loading" leaving /> : null}
      {phase !== "loading" ? (
        <div
          className={`mf-card-opening-content${crossfade ? " is-entering" : ""}`}
        >
          {phase === "ready" ? (
            children
          ) : (
            <CardOpeningState
              kind={phase === "timeout" ? "timeout" : "failed"}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * One compact card for a slow, failed or timed-out opening.
 *
 * It keeps the shared layer lifecycle: closing returns focus to the invoking
 * control, and the shell stays at 424x194 for all three outcomes.
 */
export function CompactOpeningCard({
  layerRef,
  closing,
  title,
  description,
  phase,
  onClose,
}: {
  readonly layerRef: React.RefObject<HTMLDivElement | null>;
  readonly closing: boolean;
  readonly title: string;
  readonly description: string | null;
  readonly phase: CardOpeningViewPhase;
  readonly onClose: () => void;
}) {
  const closeButton = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
  }, []);
  return (
    <ModalCardShell
      layerRef={layerRef}
      closing={closing}
      busy={phase === "loading"}
      title={title}
      titleId="mf-card-opening-title"
      accessibleName={title}
      description={description}
      closeLabel={`关闭${title}`}
      closeDisabled={closing}
      keepCloseStyle
      onRequestClose={onClose}
      size="detail"
      cardClassName="mf-card-opening-compact"
      bodyClassName="mf-card-opening-body"
      footer={
        <button
          ref={closeButton}
          type="button"
          className="mf-button mf-button-primary"
          aria-disabled={closing || undefined}
          onClick={() => {
            if (!closing) onClose();
          }}
        >
          关闭
        </button>
      }
    >
      <CardOpeningSurface phase={phase} shown={false}>
        {null}
      </CardOpeningSurface>
    </ModalCardShell>
  );
}
