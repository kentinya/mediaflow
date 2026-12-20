/**
 * Feature-independent modal presentation used by the V2 Storage cards
 * (V2-UX-007, Slice50 RO-2).
 *
 * The Automation create/edit card is the visual baseline. This module keeps
 * the reusable, business-free pieces: viewport scroll locking with a stable
 * scrollbar gutter, background inertness, a keyboard focus trap, focus return
 * and the centered card/backdrop/header shell. It owns no form model, no
 * command and no Storage or Automation business rule.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ScrollRegion } from "./scroll-area";
import { CARD_OPENING_EASING, CARD_OPENING_HANDOFF_MS } from "./card-opening";

let bodyLockCount = 0;
let savedBodyStyle: {
  readonly overflow: string;
  readonly paddingRight: string;
} | null = null;

/**
 * Lock background scrolling once per active layer stack.
 *
 * Removing the viewport scrollbar normally widens the page by its width. The
 * lock reserves the measured gutter instead, so the list behind the card does
 * not reflow horizontally. A nested layer only increments a counter: the
 * gutter is measured once and restored once, never compensated twice. An
 * overlay-style scrollbar measures zero and receives no padding.
 */
export function useBodyScrollLock(enabled = true): void {
  useEffect(() => {
    if (
      !enabled ||
      typeof document === "undefined" ||
      typeof window === "undefined"
    ) {
      return;
    }
    const body = document.body;
    if (bodyLockCount === 0) {
      // Depending on the shell's overflow propagation the classic scrollbar
      // may live on the document element or on <body>. Measure both positive
      // differences; an overlay scrollbar yields zero and receives no padding.
      // A zero-width body (for example a DOM test environment) is ignored.
      const htmlGutter =
        window.innerWidth - document.documentElement.clientWidth;
      const bodyGutter =
        document.body.clientWidth > 0
          ? window.innerWidth - document.body.clientWidth
          : 0;
      const scrollbarWidth = Math.max(0, htmlGutter, bodyGutter);
      const inlinePadding = Number.parseFloat(body.style.paddingRight) || 0;
      savedBodyStyle = {
        overflow: body.style.overflow,
        paddingRight: body.style.paddingRight,
      };
      body.style.overflow = "hidden";
      if (scrollbarWidth > 0) {
        body.style.paddingRight = `${inlinePadding + scrollbarWidth}px`;
      }
    }
    bodyLockCount += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      bodyLockCount = Math.max(0, bodyLockCount - 1);
      if (bodyLockCount === 0 && savedBodyStyle !== null) {
        body.style.overflow = savedBodyStyle.overflow;
        body.style.paddingRight = savedBodyStyle.paddingRight;
        savedBodyStyle = null;
      }
    };
  }, [enabled]);
}

/**
 * Coordinated exit duration for the shared card/backdrop exit CSS below
 * (`.mf-modal-layer-exiting`), matching the Automation baseline's 160ms.
 */
export const MODAL_CARD_EXIT_MS = 160;
export const WORKSPACE_CARD_EXIT_MS = 200;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export interface ModalCardExit {
  /** True between a close request and the coordinated exit finishing. */
  readonly closing: boolean;
  /**
   * Begin the shared card/backdrop exit; `close` runs when it finishes
   * (immediately under reduced motion). A request while an exit is already
   * running is ignored, so repeated close gestures cannot schedule a second
   * completion.
   */
  readonly beginClose: (close: () => void) => void;
  /** Withdraw an exit that belongs to an abandoned card context. */
  readonly reset: () => void;
}

/**
 * The shared exit lifecycle for owners of one modal card.
 *
 * A legal close request first plays the shared exit presentation and only
 * then hands control back to the owner, whose state change unmounts the card
 * and releases the layer's scroll lock, inert background and focus return.
 * The pending timer never outlives the owner: unmounting clears it, so a
 * navigation away mid-exit cannot fire the completion into a dead component.
 */
export function useModalCardExit(
  durationMs: number = MODAL_CARD_EXIT_MS,
): ModalCardExit {
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );
  const reset = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    closingRef.current = false;
    setClosing(false);
  }, []);
  const beginClose = useCallback(
    (close: () => void) => {
      if (closingRef.current) return;
      closingRef.current = true;
      setClosing(true);
      const finish = () => {
        timerRef.current = null;
        closingRef.current = false;
        setClosing(false);
        close();
      };
      if (prefersReducedMotion()) {
        finish();
        return;
      }
      timerRef.current = window.setTimeout(finish, durationMs);
    },
    [durationMs],
  );
  return { closing, beginClose, reset };
}

export interface ModalLayerOptions {
  /** Escape asks the owner to close; owners apply their own in-flight rules. */
  readonly onEscape: () => void;
  /** The owner's freshest "a command is in flight" decision. */
  readonly escapeDisabled?: () => boolean;
  /**
   * The control this layer was opened from.
   *
   * A card that mounts some time after the invoking gesture (a bounded opening
   * that waits for its read) cannot capture the invoking control from the
   * document's focus at mount time. Naming the entry here makes closing return
   * focus to the real control rather than to whatever the operator had focused
   * in between.
   */
  readonly invokerId?: string;
  /** Focus target when the invoking control no longer exists. */
  readonly fallbackFocusId?: string;
  /**
   * A nearer still-mounted return target for owners whose live list can drop
   * the invoking row. It is consulted before `fallbackFocusId`.
   */
  readonly fallbackFocus?: () => HTMLElement | null;
  /**
   * Whether this layer currently owns keyboard trapping and background
   * inertness. A lower layer suspends itself while a stacked card above it is
   * open, so only the topmost card handles Tab/Escape and Escape can never
   * close two cards at once. Scroll lock stays reference-counted independently.
   */
  readonly active?: boolean;
  /**
   * Whether unmount returns focus to the control that opened the layer. The
   * independent discard confirmation disables this: its owner decides whether
   * focus returns to the form or to the invoking list entry.
   */
  readonly returnFocus?: boolean;
  readonly scrollLock?: boolean;
}

export interface ModalLayer {
  readonly layerRef: RefObject<HTMLDivElement | null>;
}

/** The focused control and its stable id at the layer's first render. */
interface InvokingEntry {
  readonly element: Element;
  readonly id: string | null;
}

function captureInvokingEntry(element: Element | null): InvokingEntry | null {
  if (element === null) return null;
  return {
    element,
    id: element instanceof HTMLElement && element.id !== "" ? element.id : null,
  };
}

/**
 * The shared keyboard/focus/background lifecycle of one modal layer.
 *
 * - Tab stays inside the visible card.
 * - Escape is delegated to the owner, which may refuse while saving.
 * - The sibling page surface is inert while the card is open.
 * - Focus returns to the invoker (or the declared fallback) with
 *   `preventScroll`, so closing never moves the preserved background.
 */
export function useModalLayer(options: ModalLayerOptions): ModalLayer {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const invokerRef = useRef<InvokingEntry | null>(
    typeof document === "undefined"
      ? null
      : captureInvokingEntry(document.activeElement),
  );
  const escapeRef = useRef(options.onEscape);
  const escapeDisabledRef = useRef(options.escapeDisabled);
  const fallbackFocusRef = useRef(options.fallbackFocus);
  const invokerIdRef = useRef(options.invokerId);
  const active = options.active ?? true;
  // The unmount cleanup below reads the latest owner state instead of the
  // value captured when the focus-return lifetime started.
  const activeRef = useRef(active);
  useEffect(() => {
    escapeRef.current = options.onEscape;
    escapeDisabledRef.current = options.escapeDisabled;
    fallbackFocusRef.current = options.fallbackFocus;
    invokerIdRef.current = options.invokerId;
    activeRef.current = active;
  });

  useBodyScrollLock(options.scrollLock ?? true);

  useEffect(() => {
    if (!active) return;
    const layer = layerRef.current;
    const focusables = () =>
      Array.from(
        layer?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.offsetParent !== null);
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // Let an open select picker close before Escape can dismiss the card.
        if (
          event.target instanceof Element &&
          globalThis.CSS?.supports?.("selector(:open)") &&
          event.target.closest("select:open")
        )
          return;
        if (escapeDisabledRef.current?.() === true) return;
        event.preventDefault();
        event.stopPropagation();
        escapeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !layer?.contains(active))) {
        event.preventDefault();
        last.focus();
        return;
      }
      if (!event.shiftKey && (active === last || !layer?.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKey, true);
    return () => document.removeEventListener("keydown", handleKey, true);
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const layer = layerRef.current;
    const parent = layer?.parentElement;
    if (!layer || !parent) {
      return;
    }
    const siblings = Array.from(parent.children).filter(
      (child): child is HTMLElement =>
        child !== layer && child instanceof HTMLElement,
    );
    const previous = siblings.map((child) => child.hasAttribute("inert"));
    for (const sibling of siblings) sibling.setAttribute("inert", "");
    return () => {
      siblings.forEach((sibling, index) => {
        if (!previous[index]) sibling.removeAttribute("inert");
      });
    };
  }, [active]);

  useEffect(
    () => {
      const restoreFocus = () => {
        // A named entry is the control this card was invoked from, so it wins
        // over whatever the document happened to focus while the card opened.
        const named =
          invokerIdRef.current === undefined
            ? null
            : document.getElementById(invokerIdRef.current);
        if (named !== null && named.closest("[inert]") === null) {
          named.focus({ preventScroll: true });
          return;
        }
        const invoker = invokerRef.current;
        if (
          invoker !== null &&
          invoker.element instanceof HTMLElement &&
          invoker.element !== document.body &&
          document.contains(invoker.element) &&
          invoker.element.closest("[inert]") === null
        ) {
          invoker.element.focus({ preventScroll: true });
          return;
        }
        // A background re-render can replace the invoking control while this
        // layer stays open: a temporarily failed then recovered detail read
        // recreates its exact entry. The captured stable id still names that
        // same control, so the return lands on it instead of the generic
        // fallback.
        const replacement =
          invoker?.id == null ? null : document.getElementById(invoker.id);
        if (
          replacement instanceof HTMLElement &&
          replacement.closest("[inert]") === null
        ) {
          replacement.focus({ preventScroll: true });
          return;
        }
        // The owner's live list may have replaced or removed the invoking row.
        // Use its nearest still-mounted control before the generic fallback.
        const nearby = fallbackFocusRef.current?.();
        if (
          nearby !== null &&
          nearby !== undefined &&
          nearby.isConnected &&
          nearby.closest("[inert]") === null
        ) {
          nearby.focus({ preventScroll: true });
          return;
        }
        if (options.fallbackFocusId !== undefined) {
          document
            .getElementById(options.fallbackFocusId)
            ?.focus({ preventScroll: true });
        }
      };
      return () => {
        if (options.returnFocus === false) return;
        if (activeRef.current) {
          restoreFocus();
          return;
        }
        // A suspended lower layer must not steal focus from the stacked card
        // that is still open when its own owner is replaced. The exit frame
        // decides after the commit: a discard confirmation that is also leaving
        // is gone by then, while a genuinely stacked card still owns focus.
        window.requestAnimationFrame(() => {
          const focused = document.activeElement;
          const stackedLayer =
            focused instanceof Element
              ? focused.closest<HTMLElement>("[data-modal-card]")
              : null;
          if (stackedLayer !== null && stackedLayer.isConnected) {
            return;
          }
          restoreFocus();
        });
      };
    },
    // The layer's own mount/unmount is the focus-return lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  return { layerRef };
}

export interface ModalCardBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The painted border box one modal card hands over from. */
export function measureModalCardBox(
  element: Element | null,
): ModalCardBox | null {
  if (!(element instanceof HTMLElement)) return null;
  const rect = element.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

export interface ModalCardShellProps {
  readonly layerRef: RefObject<HTMLDivElement | null>;
  readonly closing: boolean;
  readonly workspaceExit?: boolean;
  /** A destination card replacing a visible card can enter fully opaque. */
  readonly skipEntrance?: boolean;
  /**
   * The visible card this one directly replaces. The new card keeps the shared
   * 280ms box handoff from that exact box to its own settled box; reduced
   * motion presents it directly.
   */
  readonly handoffFrom?: ModalCardBox | null;
  readonly busy: boolean;
  readonly title: string;
  readonly titleId: string;
  /** Stable accessible name when the visible heading alone is ambiguous. */
  readonly accessibleName?: string;
  readonly description: ReactNode;
  readonly closeLabel: string | null;
  /** Stable id for the shared close control when a stacked card returns focus. */
  readonly closeButtonId?: string;
  readonly closeDisabled: boolean;
  readonly keepCloseStyle?: boolean;
  readonly onRequestClose: () => void;
  /** Shell role; a destructive confirmation is an alert dialog. */
  readonly role?: "dialog" | "alertdialog";
  /**
   * A form suspended under the independent discard confirmation stays mounted
   * to own its draft, but is removed from sight and the accessibility tree.
   */
  readonly hidden?: boolean;
  readonly inert?: boolean;
  /** `form` matches the Automation create/edit geometry; `detail` is calmer. */
  readonly size?: "form" | "detail";
  readonly cardClassName?: string;
  readonly bodyClassName?: string;
  /** Accessible name for the card's real scrolling body. */
  readonly bodyLabel?: string;
  /**
   * The card's own body is the scrolling reading column even when its class
   * does not opt into the shared `.mf-modal-body-scroll` geometry. This keeps
   * feature-specific classes out of the shell's scroll decision.
   */
  readonly bodyScroll?: boolean;
  /**
   * An optional decorative layer rendered behind the header/body as the
   * first child of the card. It must position itself and stay non-interactive;
   * no other card supplies one, so their geometry and lifecycle are unchanged.
   */
  readonly layerBackground?: ReactNode;
  readonly children?: ReactNode;
  readonly footer?: ReactNode;
  /** Extra footer classes for hosts that group their own footer actions. */
  readonly footerClassName?: string;
}

/** The centered backdrop, dialog card, header and scrollable body. */
export function ModalCardShell({
  layerRef,
  closing,
  workspaceExit,
  skipEntrance,
  handoffFrom,
  busy,
  title,
  titleId,
  accessibleName,
  description,
  closeLabel,
  closeButtonId,
  closeDisabled,
  keepCloseStyle = false,
  onRequestClose,
  role = "dialog",
  hidden = false,
  inert = false,
  size = "form",
  cardClassName,
  bodyClassName,
  bodyLabel,
  bodyScroll = false,
  layerBackground,
  children,
  footer,
  footerClassName,
}: ModalCardShellProps) {
  const scrollBody =
    bodyScroll || bodyClassName?.split(" ").includes("mf-modal-body-scroll");
  // A detail card that switches to its own confirmation keeps the same
  // centred layer and backdrop; only this card shrinks from the box the
  // operator was reading to the confirmation's own box.
  useLayoutEffect(() => {
    if (handoffFrom === null || handoffFrom === undefined) return undefined;
    const card = layerRef.current?.querySelector<HTMLElement>(".mf-modal-card");
    if (!card || prefersReducedMotion()) return undefined;
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    if (
      Math.abs(width - handoffFrom.width) <= 1 &&
      Math.abs(height - handoffFrom.height) <= 1
    ) {
      return undefined;
    }
    const animation = card.animate(
      [
        { width: `${handoffFrom.width}px`, height: `${handoffFrom.height}px` },
        { width: `${width}px`, height: `${height}px` },
      ],
      {
        duration: CARD_OPENING_HANDOFF_MS,
        easing: CARD_OPENING_EASING,
        fill: "backwards",
      },
    );
    return () => animation.cancel();
  }, [handoffFrom, layerRef]);
  return (
    <div
      ref={layerRef}
      className={`mf-modal-layer${closing ? " mf-modal-layer-exiting" : skipEntrance ? " mf-modal-layer-handoff" : ""}`}
      hidden={hidden}
      inert={inert ? true : undefined}
      onMouseDown={(event) => {
        // The owner decides whether leaving is allowed right now (for example
        // a Storage command already in flight). Backdrop and layer-edge
        // dismissal obey that same permission as the close button. The press
        // itself must not focus the page body before a returning form can put
        // the field back; the owner still restores that field after mounting.
        if (closeDisabled) return;
        if (event.target === event.currentTarget) {
          event.preventDefault();
          onRequestClose();
        }
      }}
      data-modal-card="true"
      data-workspace-card-exit={workspaceExit || undefined}
    >
      <div
        className="mf-modal-backdrop"
        aria-hidden="true"
        onMouseDown={(event) => {
          event.stopPropagation();
          if (closeDisabled) return;
          event.preventDefault();
          onRequestClose();
        }}
      />
      <section
        className={[
          "mf-modal-card",
          size === "detail" ? "mf-modal-card-detail" : "",
          handoffFrom === null || handoffFrom === undefined
            ? ""
            : "mf-card-handoff-enter",
          cardClassName ?? "",
        ]
          .filter((value) => value !== "")
          .join(" ")}
        role={role}
        aria-modal="true"
        aria-label={accessibleName}
        aria-labelledby={accessibleName === undefined ? titleId : undefined}
        aria-busy={busy}
        tabIndex={-1}
      >
        {layerBackground}
        <header className="mf-modal-header">
          <div>
            <h2 id={titleId}>{title}</h2>
            {description === null ||
            description === undefined ||
            description === "" ? null : (
              <p>{description}</p>
            )}
          </div>
          {closeLabel !== null && (
            <button
              type="button"
              className="mf-modal-close"
              id={closeButtonId}
              aria-label={closeLabel}
              disabled={!keepCloseStyle && closeDisabled}
              aria-disabled={keepCloseStyle && closeDisabled ? true : undefined}
              onClick={() => {
                if (closeDisabled) return;
                onRequestClose();
              }}
            >
              ×
            </button>
          )}
        </header>
        {children === undefined ? null : scrollBody ? (
          <ScrollRegion
            className={`mf-modal-body ${bodyClassName}`}
            frameClassName="mf-modal-body-frame"
            axis="y"
            label={bodyLabel}
            focusable={bodyLabel !== undefined}
            role={bodyLabel === undefined ? undefined : "region"}
          >
            {children}
          </ScrollRegion>
        ) : (
          <div
            className={
              bodyClassName === undefined
                ? "mf-modal-body"
                : `mf-modal-body ${bodyClassName}`
            }
          >
            {children}
          </div>
        )}
        {footer !== undefined && (
          <footer
            className={
              footerClassName === undefined
                ? "mf-modal-footer"
                : `mf-modal-footer ${footerClassName}`
            }
          >
            {footer}
          </footer>
        )}
      </section>
    </div>
  );
}
