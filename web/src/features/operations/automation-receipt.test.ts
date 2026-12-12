import { afterEach, describe, expect, it, vi } from "vitest";
import type { AutomationMutationResult } from "../../shared/api/api-client";
import {
  awaitAutomationReceipt,
  startAutomationSaveSubmission,
} from "./automation-receipt";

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

describe("Automation save submission deadline", () => {
  afterEach(() => vi.useRealTimers());

  it("answers a fast save without a progress mark inside the silent half second", async () => {
    vi.useFakeTimers();
    let progress = 0;
    const settled = vi.fn();
    startAutomationSaveSubmission({
      send: () => Promise.resolve({ ok: true, status: 200, model: "saved" }),
      verify: async () => null,
      accept: () => true,
      onProgress: () => {
        progress += 1;
      },
      onOutcome: settled,
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(progress).toBe(0);
    expect(settled).toHaveBeenCalledWith({
      kind: "reply",
      result: { ok: true, status: 200, model: "saved" },
      progressShown: false,
    });
  });

  it("stops receipt reads as soon as the direct reply fixes the result", async () => {
    vi.useFakeTimers();
    let reads = 0;
    let resolve!: (value: { ok: true; status: number; model: string }) => void;
    const settled = vi.fn();
    startAutomationSaveSubmission({
      send: () =>
        new Promise<{ ok: true; status: number; model: string }>((value) => {
          resolve = value;
        }),
      verify: async () => {
        reads += 1;
        return null;
      },
      accept: () => true,
      onProgress: () => {},
      onOutcome: settled,
    });
    await vi.advanceTimersByTimeAsync(501);
    expect(reads).toBe(1);
    resolve({ ok: true, status: 200, model: "saved" });
    await vi.advanceTimersByTimeAsync(10);
    const readsAtReply = reads;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reads).toBe(readsAtReply);
    expect(settled).toHaveBeenCalledWith({
      kind: "reply",
      result: { ok: true, status: 200, model: "saved" },
      progressShown: true,
    });
  });

  it("keeps the painted save progress for its own two seconds", async () => {
    vi.useFakeTimers();
    let progress = 0;
    let resolve!: (value: { ok: true; status: number; model: string }) => void;
    const settled = vi.fn();
    startAutomationSaveSubmission({
      send: () =>
        new Promise<{ ok: true; status: number; model: string }>((value) => {
          resolve = value;
        }),
      verify: async () => null,
      accept: () => true,
      onProgress: () => {
        progress += 1;
      },
      onOutcome: settled,
    });
    await vi.advanceTimersByTimeAsync(501);
    expect(progress).toBe(1);
    resolve({ ok: true, status: 200, model: "saved" });
    await vi.advanceTimersByTimeAsync(10);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(settled).toHaveBeenCalledWith({
      kind: "reply",
      result: { ok: true, status: 200, model: "saved" },
      progressShown: true,
    });
  });

  it("proves the original save from its own evidence when the reply is unknown", async () => {
    vi.useFakeTimers();
    let reads = 0;
    const settled = vi.fn();
    startAutomationSaveSubmission({
      send: () =>
        Promise.resolve({ ok: false, status: 503, code: "transport_lost" }),
      verify: async () => {
        reads += 1;
        return reads < 2 ? null : "COMMITTED";
      },
      accept: () => true,
      onProgress: () => {},
      onOutcome: settled,
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(reads).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(settled).toHaveBeenCalledWith({
      kind: "verified",
      proof: "COMMITTED",
      progressShown: true,
    });
  });

  it("releases an unconfirmed save at exactly eight seconds and reads no more", async () => {
    vi.useFakeTimers();
    let reads = 0;
    const settled = vi.fn();
    startAutomationSaveSubmission({
      send: () => new Promise(() => {}),
      verify: async () => {
        reads += 1;
        return null;
      },
      accept: () => true,
      onProgress: () => {},
      onOutcome: settled,
    });
    await vi.advanceTimersByTimeAsync(7_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(settled).toHaveBeenCalledWith({
      kind: "timeout",
      progressShown: true,
    });
    const readsAtTimeout = reads;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reads).toBe(readsAtTimeout);
  });
});
