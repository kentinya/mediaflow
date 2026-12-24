import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { principalIdStorageSegment } from "../../../shared/auth/principal-identity";
import { clearPrincipalSessionData } from "../../../shared/auth/principal-session-data";
import {
  beginRunOnceSubmission,
  clearRunOnceIntent,
} from "./automation-run-once-session";

const PRINCIPAL = "operator-1";
const PRINCIPAL_SEGMENT = principalIdStorageSegment(PRINCIPAL);
const LIST_PREFIX = "mediaflow.operations.automation-run-once-intents:";
const REQUEST = "11111111-1111-4111-8111-111111111111";

function listKey(definitionId: string): string {
  return `${LIST_PREFIX}${PRINCIPAL_SEGMENT}:${encodeURIComponent(definitionId)}`;
}

function storedRequest(definitionId: string): string | null {
  const raw = window.sessionStorage.getItem(listKey(definitionId));
  if (raw === null) return null;
  return (JSON.parse(raw) as { requestId: string }).requestId;
}

function stubRequestId(value: string | null) {
  vi.stubGlobal("crypto", {
    randomUUID: () => {
      if (value === null) throw new Error("no entropy");
      return value;
    },
  });
}

beforeEach(() => {
  window.sessionStorage.clear();
  stubRequestId(REQUEST);
});

afterEach(() => {
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("automation Run-once session", () => {
  it("creates independent request identities per definition", () => {
    const first = beginRunOnceSubmission(PRINCIPAL, "nightly");
    expect(first).toEqual({
      ok: true,
      intent: { definitionId: "nightly", requestId: REQUEST },
    });
    stubRequestId("22222222-2222-4222-8222-222222222222");
    const second = beginRunOnceSubmission(PRINCIPAL, "weekly");
    expect(second.ok).toBe(true);
    expect(storedRequest("nightly")).toBe(REQUEST);
    expect(storedRequest("weekly")).toBe(
      "22222222-2222-4222-8222-222222222222",
    );
  });

  it("replaces an earlier identity for the same row instead of blocking a new action", () => {
    expect(beginRunOnceSubmission(PRINCIPAL, "nightly").ok).toBe(true);
    stubRequestId("33333333-3333-4333-8333-333333333333");
    expect(beginRunOnceSubmission(PRINCIPAL, "nightly")).toEqual({
      ok: true,
      intent: {
        definitionId: "nightly",
        requestId: "33333333-3333-4333-8333-333333333333",
      },
    });
    expect(storedRequest("nightly")).toBe(
      "33333333-3333-4333-8333-333333333333",
    );
  });

  it("does not read a retired edit-page entry as a pending run", () => {
    // The retired edit-card writer is gone from every current button. Its old
    // whole-principal key is not a current record, so a new explicit action
    // writes only its own per-definition identity.
    window.sessionStorage.setItem(
      "mediaflow.operations.automation-run-once-intent:operator-1",
      JSON.stringify({ definitionId: "nightly", requestId: "legacy-request" }),
    );
    expect(beginRunOnceSubmission(PRINCIPAL, "nightly").ok).toBe(true);
    expect(storedRequest("nightly")).toBe(REQUEST);
  });

  it("does not send work when no random request identity exists", () => {
    stubRequestId(null);
    vi.stubGlobal("crypto", {});
    const result = beginRunOnceSubmission(PRINCIPAL, "nightly");
    expect(result).toEqual({ ok: false, reason: "request-id-unavailable" });
    expect(window.sessionStorage.getItem(listKey("nightly"))).toBeNull();
  });

  it("does not send work when the request identity cannot be stored", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(beginRunOnceSubmission(PRINCIPAL, "nightly")).toEqual({
      ok: false,
      reason: "storage-unavailable",
    });
  });

  it("clears only the exact request for one definition", () => {
    beginRunOnceSubmission(PRINCIPAL, "nightly");
    stubRequestId("22222222-2222-4222-8222-222222222222");
    beginRunOnceSubmission(PRINCIPAL, "weekly");

    clearRunOnceIntent(PRINCIPAL, "nightly");
    expect(storedRequest("nightly")).toBeNull();
    expect(storedRequest("weekly")).toBe(
      "22222222-2222-4222-8222-222222222222",
    );

    clearRunOnceIntent(PRINCIPAL, "weekly", "different-request");
    expect(storedRequest("weekly")).toBe(
      "22222222-2222-4222-8222-222222222222",
    );

    clearRunOnceIntent(PRINCIPAL, "weekly");
    expect(storedRequest("weekly")).toBeNull();
  });

  it("drops every run-once session key when the principal changes", () => {
    beginRunOnceSubmission(PRINCIPAL, "nightly");
    window.sessionStorage.setItem(
      "mediaflow.operations.automation-run-once-intent:operator-1",
      JSON.stringify({ definitionId: "old", requestId: "old-request" }),
    );
    window.sessionStorage.setItem("unrelated", "keep");
    clearPrincipalSessionData();
    const remaining: string[] = [];
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index);
      if (key !== null && key.startsWith(LIST_PREFIX)) {
        remaining.push(key);
      }
    }
    expect(remaining).toEqual([]);
    expect(window.sessionStorage.getItem("unrelated")).toBe("keep");
  });
});
