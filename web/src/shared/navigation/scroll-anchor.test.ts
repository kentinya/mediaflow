import { afterEach, describe, expect, it, vi } from "vitest";
import {
  beginUserScrollIntent,
  isDocumentScrollKeyboardEvent,
  isFocusNavigationKeyboardEvent,
  restoreScrollAnchor,
  scheduleScrollAnchorRestore,
  userScrollHasMoved,
  userScrollIsActive,
  type UserScrollIntentState,
} from "./scroll-anchor";

function keyEvent(
  target: EventTarget,
  key: string,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  let captured: KeyboardEvent | null = null;
  const listener = (event: Event) => {
    captured = event as KeyboardEvent;
  };
  document.addEventListener("keydown", listener, true);
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  document.removeEventListener("keydown", listener, true);
  if (captured === null) throw new Error("keydown event was not dispatched");
  return captured;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("isDocumentScrollKeyboardEvent", () => {
  it("accepts document scroll keys on ordinary content and controls", () => {
    const button = document.createElement("button");
    const div = document.createElement("div");
    document.body.append(button, div);
    for (const key of [
      "ArrowDown",
      "ArrowUp",
      "PageDown",
      "PageUp",
      "Home",
      "End",
    ]) {
      expect(isDocumentScrollKeyboardEvent(keyEvent(document.body, key))).toBe(
        true,
      );
      expect(isDocumentScrollKeyboardEvent(keyEvent(div, key))).toBe(true);
      expect(isDocumentScrollKeyboardEvent(keyEvent(button, key))).toBe(true);
    }
    expect(isDocumentScrollKeyboardEvent(keyEvent(document.body, " "))).toBe(
      true,
    );
    expect(isDocumentScrollKeyboardEvent(keyEvent(div, "Spacebar"))).toBe(true);
  });

  it("rejects Enter and keys consumed by editable controls", () => {
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const select = document.createElement("select");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    document.body.append(input, textarea, select, editable);
    for (const target of [input, textarea, select, editable]) {
      for (const key of [
        " ",
        "ArrowDown",
        "ArrowUp",
        "PageDown",
        "PageUp",
        "Home",
        "End",
      ]) {
        expect(isDocumentScrollKeyboardEvent(keyEvent(target, key))).toBe(
          false,
        );
      }
    }
    expect(
      isDocumentScrollKeyboardEvent(keyEvent(document.body, "Enter")),
    ).toBe(false);
  });

  it("recognizes Tab and Shift+Tab as focus navigation", () => {
    const button = document.createElement("button");
    const input = document.createElement("input");
    document.body.append(button, input);
    for (const target of [document.body, button, input]) {
      expect(isFocusNavigationKeyboardEvent(keyEvent(target, "Tab"))).toBe(
        true,
      );
      expect(
        isFocusNavigationKeyboardEvent(
          keyEvent(target, "Tab", { shiftKey: true }),
        ),
      ).toBe(true);
    }
    expect(
      isFocusNavigationKeyboardEvent(keyEvent(document.body, "Enter")),
    ).toBe(false);
    const prevent = (event: Event) => {
      (event as KeyboardEvent).preventDefault();
    };
    document.body.addEventListener("keydown", prevent, { once: true });
    const prevented = keyEvent(document.body, "Tab");
    document.body.removeEventListener("keydown", prevent);
    expect(isFocusNavigationKeyboardEvent(prevented)).toBe(false);
  });

  it("rejects Space that activates a control and already-handled keys", () => {
    const button = document.createElement("button");
    const link = document.createElement("a");
    link.href = "/next";
    const roleButton = document.createElement("div");
    roleButton.setAttribute("role", "button");
    const roleLink = document.createElement("div");
    roleLink.setAttribute("role", "link");
    const summary = document.createElement("summary");
    document.body.append(button, link, roleButton, roleLink, summary);
    for (const target of [button, roleButton, summary]) {
      expect(isDocumentScrollKeyboardEvent(keyEvent(target, " "))).toBe(false);
      expect(isDocumentScrollKeyboardEvent(keyEvent(target, "Spacebar"))).toBe(
        false,
      );
    }
    for (const target of [link, roleLink]) {
      expect(isDocumentScrollKeyboardEvent(keyEvent(target, " "))).toBe(true);
      expect(isDocumentScrollKeyboardEvent(keyEvent(target, "Spacebar"))).toBe(
        true,
      );
    }
    expect(
      isDocumentScrollKeyboardEvent(
        keyEvent(document.body, "PageDown", { ctrlKey: true }),
      ),
    ).toBe(true);
    const prevent = (event: Event) => {
      (event as KeyboardEvent).preventDefault();
    };
    document.body.addEventListener("keydown", prevent, { once: true });
    const prevented = keyEvent(document.body, "ArrowDown");
    document.body.removeEventListener("keydown", prevent);
    expect(prevented.defaultPrevented).toBe(true);
    expect(isDocumentScrollKeyboardEvent(prevented)).toBe(false);
  });
});

describe("user scroll intent", () => {
  it("updates only after a recent operator gesture actually moves the document", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const state = { current: null };

    expect(userScrollHasMoved(state, 700)).toBe(false);
    beginUserScrollIntent(state, 640);
    expect(userScrollHasMoved(state, 641)).toBe(false);
    expect(userScrollHasMoved(state, 700)).toBe(true);

    now.mockReturnValue(3_000);
    expect(userScrollHasMoved(state, 760)).toBe(false);
  });

  it("re-arms on each moved frame so continuous wheel scrolling stays in one gesture", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const state = { current: null };
    beginUserScrollIntent(state, 600);

    now.mockReturnValue(1_200);
    expect(userScrollHasMoved(state, 660)).toBe(true);
    now.mockReturnValue(1_450);
    expect(userScrollHasMoved(state, 720)).toBe(true);
    now.mockReturnValue(1_600);
    expect(userScrollHasMoved(state, 720)).toBe(false);
  });

  it("keeps one gesture baseline across repeated keys before the scroll event", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const state: { current: UserScrollIntentState | null } = { current: null };
    beginUserScrollIntent(state, 1_000);
    now.mockReturnValue(1_004);
    // The browser already moved focus and scrolled before dispatching scroll.
    beginUserScrollIntent(state, 500);
    expect(userScrollHasMoved(state, 500)).toBe(true);
    expect(state.current?.baseline).toBe(500);

    now.mockReturnValue(2_600);
    beginUserScrollIntent(state, 800);
    expect(state.current?.baseline).toBe(800);
  });

  it("does not take a programmatic anchor restore as operator movement", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    Object.defineProperty(window, "scrollTo", {
      value: vi.fn(),
      configurable: true,
    });
    const state: { current: UserScrollIntentState | null } = { current: null };
    beginUserScrollIntent(state, 0);
    restoreScrollAnchor({ id: "row", top: 10, scrollY: 500 }, () => null);
    expect(userScrollHasMoved(state, 500)).toBe(false);
    expect(state.current?.baseline).toBe(0);

    beginUserScrollIntent(state, 500);
    expect(userScrollHasMoved(state, 620)).toBe(true);

    const later: { current: UserScrollIntentState | null } = { current: null };
    beginUserScrollIntent(later, 0);
    restoreScrollAnchor({ id: "row", top: 10, scrollY: 700 }, () => null);
    now.mockReturnValue(1_121);
    expect(userScrollHasMoved(later, 700)).toBe(true);
  });

  it("marks active movement only after a real scroll and lets it settle", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const state = { current: null };
    beginUserScrollIntent(state, 600);
    expect(userScrollIsActive(state)).toBe(false);
    expect(userScrollHasMoved(state, 600)).toBe(false);
    expect(userScrollIsActive(state)).toBe(false);

    expect(userScrollHasMoved(state, 660)).toBe(true);
    expect(userScrollIsActive(state, 1_180)).toBe(true);
    expect(userScrollIsActive(state, 1_181)).toBe(false);

    now.mockReturnValue(1_100);
    expect(userScrollHasMoved(state, 720)).toBe(true);
    expect(userScrollIsActive(state, 1_280)).toBe(true);
    expect(userScrollIsActive(state, 1_281)).toBe(false);
  });
});

describe("scheduled scroll anchor restore", () => {
  function setup() {
    const scrollTo = vi.fn();
    Object.defineProperty(window, "scrollTo", {
      value: scrollTo,
      configurable: true,
    });
    window.history.scrollRestoration = "auto";
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {
      frames.length = 0;
    });
    const runFrames = () => {
      while (frames.length > 0) frames.shift()?.(16);
    };
    return { scrollTo, runFrames };
  }

  afterEach(() => {
    vi.useRealTimers();
    window.history.scrollRestoration = "auto";
  });

  it("restores the anchor across frames and releases history after its timer", () => {
    vi.useFakeTimers();
    const { scrollTo, runFrames } = setup();
    const find = vi.fn(() => null);
    const cancel = scheduleScrollAnchorRestore(
      { id: "row-2", top: 100, scrollY: 320 },
      find,
    );
    expect(window.history.scrollRestoration).toBe("manual");
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenLastCalledWith({
      top: 320,
      left: 0,
      behavior: "instant",
    });
    runFrames();
    expect(scrollTo).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(139);
    expect(scrollTo).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(1);
    expect(scrollTo).toHaveBeenCalledTimes(5);
    expect(window.history.scrollRestoration).toBe("auto");
    cancel();
  });

  it("hands scrolling back on a wheel or document scroll key", () => {
    vi.useFakeTimers();
    const { scrollTo, runFrames } = setup();
    const anchor = { id: "row-2", top: 100, scrollY: 320 };
    const find = () => null;
    const cancelWheel = scheduleScrollAnchorRestore(anchor, find);
    expect(window.history.scrollRestoration).toBe("manual");
    window.dispatchEvent(new Event("wheel"));
    runFrames();
    vi.advanceTimersByTime(140);
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(window.history.scrollRestoration).toBe("auto");
    cancelWheel();

    scrollTo.mockClear();
    const cancelKey = scheduleScrollAnchorRestore(anchor, find);
    expect(window.history.scrollRestoration).toBe("manual");
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "PageUp",
        bubbles: true,
        cancelable: true,
      }),
    );
    vi.advanceTimersByTime(140);
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(window.history.scrollRestoration).toBe("auto");
    cancelKey();
  });

  it("leaves control activation keys and active operator movement alone", () => {
    vi.useFakeTimers();
    const { scrollTo, runFrames } = setup();
    const anchor = { id: "row-2", top: 100, scrollY: 320 };
    const button = document.createElement("button");
    document.body.append(button);
    button.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: " ",
        bubbles: true,
        cancelable: true,
      }),
    );
    const cancelButton = scheduleScrollAnchorRestore(anchor, () => null);
    button.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: " ",
        bubbles: true,
        cancelable: true,
      }),
    );
    runFrames();
    vi.advanceTimersByTime(140);
    expect(scrollTo).toHaveBeenCalledTimes(5);
    expect(window.history.scrollRestoration).toBe("auto");
    cancelButton();

    scrollTo.mockClear();
    const intent = { current: null };
    vi.spyOn(Date, "now").mockReturnValue(2_000);
    beginUserScrollIntent(intent, 600);
    userScrollHasMoved(intent, 660);
    const cancelActive = scheduleScrollAnchorRestore(anchor, () => null, {
      isUserScrollActive: () => userScrollIsActive(intent),
    });
    expect(scrollTo).not.toHaveBeenCalled();
    expect(window.history.scrollRestoration).toBe("auto");
    cancelActive();
  });
});
