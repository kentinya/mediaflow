import { afterEach, describe, expect, it, vi } from "vitest";
import {
  beginUserScrollIntent,
  isDocumentScrollKeyboardEvent,
  userScrollHasMoved,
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
});
