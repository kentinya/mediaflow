/**
 * A visual scroll anchor for an in-memory return to the same inventory.
 *
 * Restoring only window.scrollY would move the same row when the page around
 * the list gains or loses a reserved hint slot. The first still-visible row
 * and its viewport top keep the operator's reading position instead.
 */
export interface ScrollAnchor {
  readonly id: string;
  readonly top: number;
  readonly scrollY: number;
}

const DOCUMENT_SCROLL_KEYS = new Set([
  "ArrowDown",
  "ArrowUp",
  "PageDown",
  "PageUp",
  "Home",
  "End",
  " ",
  "Spacebar",
]);

const EDITABLE_TARGET_SELECTOR =
  "input, textarea, select, [contenteditable]:not([contenteditable='false'])";
const ACTIVATION_TARGET_SELECTOR =
  "button, summary, [role='button'], [role='menuitem'], [role='tab'], [role='checkbox'], [role='radio'], [role='switch'], input, select, textarea";

/**
 * Whether one keydown is an operator gesture that scrolls the document itself.
 *
 * Space on a focused button or other activatable control activates that
 * control instead of scrolling; a native link activates only with Enter, so
 * Space there still scrolls the document. Editable controls consume cursor,
 * selection and page navigation keys. Other scroll keys still belong to the
 * document.
 */
export function isDocumentScrollKeyboardEvent(event: KeyboardEvent): boolean {
  if (!DOCUMENT_SCROLL_KEYS.has(event.key) || event.defaultPrevented) {
    return false;
  }
  const target = event.target;
  if (!(target instanceof Element)) return true;
  if (target.closest(EDITABLE_TARGET_SELECTOR) !== null) return false;
  if (
    (event.key === " " || event.key === "Spacebar") &&
    target.closest(ACTIVATION_TARGET_SELECTOR) !== null
  ) {
    return false;
  }
  return true;
}

export interface UserScrollIntentState {
  baseline: number;
  at: number;
}

const USER_SCROLL_INTENT_WINDOW_MS = 1_500;

/** Remember the scroll offset before one operator scroll gesture. */
export function beginUserScrollIntent(
  stateRef: { current: UserScrollIntentState | null },
  baseline: number = window.scrollY,
): void {
  stateRef.current = { baseline, at: Date.now() };
}

/**
 * Whether this scroll event follows a recent operator gesture and really moved
 * the document. Re-arming on every moved frame keeps wheel momentum and
 * repeated key scrolling in the same gesture while a failure-page clamp or a
 * programmatic anchor restore has no matching gesture.
 */
export function userScrollHasMoved(
  stateRef: { current: UserScrollIntentState | null },
  currentScrollY: number,
): boolean {
  const state = stateRef.current;
  if (state === null || Date.now() - state.at > USER_SCROLL_INTENT_WINDOW_MS) {
    return false;
  }
  if (Math.abs(currentScrollY - state.baseline) <= 1) return false;
  state.baseline = currentScrollY;
  state.at = Date.now();
  return true;
}

export function captureScrollAnchor(
  selector: string,
  idOf: (element: HTMLElement) => string | null,
): ScrollAnchor | null {
  const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector));
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    if (rect.height <= 0 || rect.bottom <= 0) continue;
    const id = idOf(node);
    if (id === null || id === "") continue;
    return { id, top: rect.top, scrollY: window.scrollY };
  }
  return null;
}

export function restoreScrollAnchor(
  anchor: ScrollAnchor,
  find: (id: string) => HTMLElement | null,
): boolean {
  const element = find(anchor.id);
  if (element !== null) {
    const rect = element.getBoundingClientRect();
    const top = Math.max(0, window.scrollY + rect.top - anchor.top);
    window.scrollTo({ top, left: 0, behavior: "instant" });
    return true;
  }
  if (anchor.scrollY > 0) {
    window.scrollTo({ top: anchor.scrollY, left: 0, behavior: "instant" });
  }
  return false;
}

/**
 * Restore the anchor after the browser has finished its own history entry
 * commit. Browser scroll restoration can run after a layout effect and put
 * the raw window offset back; temporarily owning it keeps the visual anchor
 * stable, then releases it for ordinary navigation again.
 */
export function scheduleScrollAnchorRestore(
  anchor: ScrollAnchor,
  find: (id: string) => HTMLElement | null,
): () => void {
  if (typeof window === "undefined" || typeof window.scrollTo !== "function") {
    return () => undefined;
  }
  let previous: ScrollRestoration | null = null;
  try {
    previous = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
  } catch {
    previous = null;
  }
  const release = () => {
    if (previous === null) return;
    try {
      window.history.scrollRestoration = previous;
    } catch {
      // Navigation still owns the restored anchor if History is unavailable.
    }
  };
  let frame = 0;
  let attempts = 0;
  const apply = () => {
    restoreScrollAnchor(anchor, find);
    attempts += 1;
    if (attempts < 4) frame = window.requestAnimationFrame(apply);
  };
  apply();
  const timer = window.setTimeout(() => {
    if (frame !== 0) window.cancelAnimationFrame(frame);
    restoreScrollAnchor(anchor, find);
    release();
  }, 140);
  return () => {
    if (frame !== 0) window.cancelAnimationFrame(frame);
    window.clearTimeout(timer);
    release();
  };
}
