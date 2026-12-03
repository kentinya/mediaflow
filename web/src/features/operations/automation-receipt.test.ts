import { afterEach, describe, expect, it, vi } from "vitest";
import type { AutomationMutationResult } from "../../shared/api/api-client";
import { awaitAutomationReceipt } from "./automation-receipt";

afterEach(() => vi.useRealTimers());

describe("Automation receipt deadline", () => {
  it("checks without replay and settles as unknown at exactly two seconds", async () => {
    vi.useFakeTimers();
    const verify = vi.fn(async () => null);
    const settled = vi.fn();
    const write = new Promise<AutomationMutationResult<never>>(() => {});
    void awaitAutomationReceipt(write, verify).then(settled);

    await vi.advanceTimersByTimeAsync(1_999);
    expect(verify).toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledOnce();
    expect(settled).toHaveBeenCalledWith({ kind: "pending" });
  });

  it("uses a proved receipt when the original response is lost", async () => {
    const write = Promise.resolve({
      ok: false as const,
      status: 503,
      code: "service_unavailable",
    });
    await expect(
      awaitAutomationReceipt(write, async () => "original"),
    ).resolves.toEqual({
      kind: "verified",
      proof: "original",
    });
  });

  it("settles a definitive rejection without querying for a receipt", async () => {
    const result = { ok: false as const, status: 409, code: "queue_full" };
    const verify = vi.fn(async () => null);
    await expect(
      awaitAutomationReceipt(Promise.resolve(result), verify),
    ).resolves.toEqual({
      kind: "reply",
      result,
    });
    expect(verify).not.toHaveBeenCalled();
  });
});
