import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiMutationResult as AutomationMutationResult } from "../../../shared/api/api-mutation";
import {
  startAutomationLifecycleSubmission,
  startAutomationSaveSubmission,
} from "./automation-receipt";

afterEach(() => vi.useRealTimers());

describe("Automation lifecycle submission", () => {
  it("answers a fast refusal without a progress mark or a receipt read", async () => {
    vi.useFakeTimers();
    let progress = 0;
    let reads = 0;
    const settled = vi.fn();
    startAutomationLifecycleSubmission<string, string>({
      send: () =>
        Promise.resolve({ ok: false as const, status: 409, code: "conflict" }),
      verify: async () => {
        reads += 1;
        return null;
      },
      onProgress: () => {
        progress += 1;
      },
      onOutcome: settled,
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(progress).toBe(0);
    expect(reads).toBe(0);
    expect(settled).toHaveBeenCalledWith({
      kind: "reply",
      result: { ok: false, status: 409, code: "conflict" },
      progressShown: false,
    });
  });

  it("paints the main progress after half a second and keeps its half a second", async () => {
    vi.useFakeTimers();
    let progress = 0;
    let resolve!: (value: AutomationMutationResult<string>) => void;
    const settled = vi.fn();
    startAutomationLifecycleSubmission<string, string>({
      send: () =>
        new Promise<AutomationMutationResult<string>>((done) => {
          resolve = done;
        }),
      verify: async () => null,
      onProgress: () => {
        progress += 1;
      },
      onOutcome: settled,
    });
    await vi.advanceTimersByTimeAsync(501);
    expect(progress).toBe(1);
    resolve({ ok: true, status: 200, model: "admitted" });
    await vi.advanceTimersByTimeAsync(10);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(settled).toHaveBeenCalledWith({
      kind: "reply",
      result: { ok: true, status: 200, model: "admitted" },
      progressShown: true,
    });
  });

  it("starts the confirmed readback before the progress minimum ends", async () => {
    vi.useFakeTimers();
    let resolve!: (value: AutomationMutationResult<string>) => void;
    const confirmed = vi.fn();
    const settled = vi.fn();
    startAutomationLifecycleSubmission<string, string>({
      send: () =>
        new Promise<AutomationMutationResult<string>>((done) => {
          resolve = done;
        }),
      verify: async () => null,
      onConfirmed: confirmed,
      onProgress: () => {},
      onOutcome: settled,
    });
    await vi.advanceTimersByTimeAsync(501);
    resolve({ ok: true, status: 200, model: "admitted" });
    await vi.advanceTimersByTimeAsync(10);
    expect(confirmed).toHaveBeenCalledOnce();
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(settled).toHaveBeenCalledOnce();
    expect(confirmed).toHaveBeenCalledOnce();
  });

  it("forwards a verified refusal for the caller's own classification", async () => {
    vi.useFakeTimers();
    const confirmed = vi.fn();
    const settled = vi.fn();
    startAutomationLifecycleSubmission<string, { rejected: boolean }>({
      send: () =>
        Promise.resolve({ ok: false as const, status: 503, code: "lost" }),
      verify: async () => ({ rejected: true }),
      onConfirmed: confirmed,
      onProgress: () => {},
      onOutcome: settled,
    });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(confirmed).toHaveBeenCalledWith({
      kind: "verified",
      proof: { rejected: true },
    });
    expect(settled).toHaveBeenCalledWith({
      kind: "verified",
      proof: { rejected: true },
      progressShown: false,
    });
  });

  it("ignores a success that arrives after the deadline without a readback", async () => {
    vi.useFakeTimers();
    let resolve!: (value: AutomationMutationResult<string>) => void;
    const confirmed = vi.fn();
    const settled = vi.fn();
    let reads = 0;
    startAutomationLifecycleSubmission<string, string>({
      send: () =>
        new Promise<AutomationMutationResult<string>>((done) => {
          resolve = done;
        }),
      verify: async () => {
        reads += 1;
        return null;
      },
      onConfirmed: confirmed,
      onProgress: () => {},
      onOutcome: settled,
    });
    await vi.advanceTimersByTimeAsync(8_001);
    expect(settled).toHaveBeenCalledWith({
      kind: "timeout",
      progressShown: true,
    });
    const readsAtTimeout = reads;
    resolve({ ok: true, status: 200, model: "late" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(confirmed).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledOnce();
    expect(reads).toBe(readsAtTimeout);
  });

  it("settles the exact lifecycle request by its own evidence after an unknown reply", async () => {
    vi.useFakeTimers();
    let reads = 0;
    const settled = vi.fn();
    startAutomationLifecycleSubmission<string, string>({
      send: () =>
        Promise.resolve({ ok: false as const, status: 503, code: "lost" }),
      verify: async () => {
        reads += 1;
        return reads < 2 ? null : "PROVED";
      },
      onProgress: () => {},
      onOutcome: settled,
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(reads).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(settled).toHaveBeenCalledWith({
      kind: "verified",
      proof: "PROVED",
      progressShown: true,
    });
  });

  it("releases an unconfirmed lifecycle command at exactly eight seconds and reads no more", async () => {
    vi.useFakeTimers();
    let reads = 0;
    const settled = vi.fn();
    startAutomationLifecycleSubmission<string, string>({
      send: () => new Promise(() => {}),
      verify: async () => {
        reads += 1;
        return null;
      },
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

  it("keeps the painted save progress for its own half a second", async () => {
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
