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

/** Whether one keydown moves focus and may scroll the focused row into view. */
export function isFocusNavigationKeyboardEvent(event: KeyboardEvent): boolean {
  return event.key === "Tab" && !event.defaultPrevented;
}

export interface UserScrollIntentState {
  baseline: number;
  at: number;
  movedAt: number | null;
}

const USER_SCROLL_INTENT_WINDOW_MS = 1_500;
const USER_SCROLL_ACTIVE_WINDOW_MS = 180;
const PROGRAMMATIC_SCROLL_WINDOW_MS = 120;

let programmaticScroll: { target: number; at: number } | null = null;

/** Remember the scroll offset before one operator scroll gesture. */
export function beginUserScrollIntent(
  stateRef: { current: UserScrollIntentState | null },
  baseline: number = window.scrollY,
): void {
  const now = Date.now();
  const previous = stateRef.current;
  const active =
    previous !== null && now - previous.at <= USER_SCROLL_INTENT_WINDOW_MS;
  programmaticScroll = null;
  stateRef.current = {
    baseline: active ? previous.baseline : baseline,
    at: now,
    movedAt: previous?.movedAt ?? null,
  };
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
  const now = Date.now();
  if (programmaticScroll !== null) {
    const elapsed = now - programmaticScroll.at;
    if (elapsed >= 0 && elapsed <= PROGRAMMATIC_SCROLL_WINDOW_MS) {
      if (Math.abs(currentScrollY - programmaticScroll.target) <= 1) {
        programmaticScroll = null;
        return false;
      }
      programmaticScroll = null;
    } else {
      programmaticScroll = null;
    }
  }
  const state = stateRef.current;
  if (state === null || now - state.at > USER_SCROLL_INTENT_WINDOW_MS) {
    return false;
  }
  if (Math.abs(currentScrollY - state.baseline) <= 1) return false;
  state.baseline = currentScrollY;
  state.at = now;
  state.movedAt = state.at;
  return true;
}

/** Whether a recent operator gesture still moves the document. */
export function userScrollIsActive(
  stateRef: { current: UserScrollIntentState | null },
  now: number = Date.now(),
): boolean {
  const state = stateRef.current;
  return (
    state !== null &&
    state.movedAt !== null &&
    now - state.movedAt <= USER_SCROLL_ACTIVE_WINDOW_MS
  );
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
  const top =
    element === null
      ? anchor.scrollY
      : Math.max(
          0,
          window.scrollY + element.getBoundingClientRect().top - anchor.top,
        );
  if (element !== null || top > 0) {
    programmaticScroll = { target: top, at: Date.now() };
    window.scrollTo({ top, left: 0, behavior: "instant" });
  }
  return element !== null;
}

export interface ScrollAnchorRestoreOptions {
  readonly isUserScrollActive?: () => boolean;
}

/**
 * Restore the anchor after the browser has finished its own history entry
 * commit. Browser scroll restoration can run after a layout effect and put
 * the raw window offset back; temporarily owning it keeps the visual anchor
 * stable, then releases it for ordinary navigation again. An operator scroll
 * gesture takes ownership back immediately, and a restore that starts while
 * operator movement continues waits instead of interrupting it.
 */
export function scheduleScrollAnchorRestore(
  anchor: ScrollAnchor,
  find: (id: string) => HTMLElement | null,
  options: ScrollAnchorRestoreOptions = {},
): () => void {
  if (typeof window === "undefined" || typeof window.scrollTo !== "function") {
    return () => undefined;
  }
  if (options.isUserScrollActive?.() === true) {
    return () => undefined;
  }
  let previous: ScrollRestoration | null = null;
  try {
    previous = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
  } catch {
    previous = null;
  }
  let frame: number | null = null;
  let timer: number | null = null;
  let finished = false;
  const stop = () => {
    if (finished) return;
    finished = true;
    if (frame !== null) {
      window.cancelAnimationFrame(frame);
      frame = null;
    }
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    window.removeEventListener("wheel", onUserGesture);
    window.removeEventListener("touchmove", onUserGesture);
    window.removeEventListener("keydown", onKeyDown);
    if (previous === null) return;
    try {
      window.history.scrollRestoration = previous;
    } catch {
      // Navigation still owns the restored anchor if History is unavailable.
    }
  };
  const onUserGesture = () => stop();
  const onKeyDown = (event: KeyboardEvent) => {
    if (isDocumentScrollKeyboardEvent(event)) stop();
  };
  let attempts = 0;
  const apply = () => {
    if (finished) return;
    restoreScrollAnchor(anchor, find);
    attempts += 1;
    if (attempts < 4) {
      frame = window.requestAnimationFrame(apply);
    } else {
      frame = null;
    }
  };
  window.addEventListener("wheel", onUserGesture, { passive: true });
  window.addEventListener("touchmove", onUserGesture, { passive: true });
  window.addEventListener("keydown", onKeyDown);
  apply();
  timer = window.setTimeout(() => {
    timer = null;
    if (finished) return;
    if (frame !== null) {
      window.cancelAnimationFrame(frame);
      frame = null;
    }
    restoreScrollAnchor(anchor, find);
    stop();
  }, 140);
  return stop;
}
