import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeRetainedImage, prepareLocalImage } from "./appearance-image";

interface FakeBitmap {
  readonly width: number;
  readonly height: number;
  close: () => void;
}

function stubCanvas(options: {
  readonly encoded: (quality: number) => string;
}) {
  const context = {
    fillStyle: "",
    fillRect: vi.fn(),
    drawImage: vi.fn(),
  };
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => context,
  });
  Object.defineProperty(HTMLCanvasElement.prototype, "toDataURL", {
    configurable: true,
    value: (_type?: string, quality?: number) =>
      options.encoded(quality ?? 0.92),
  });
  return context;
}

function fileOf(bytes: number, type = "image/jpeg", name = "wall.jpg"): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete (HTMLCanvasElement.prototype as { getContext?: unknown }).getContext;
  delete (HTMLCanvasElement.prototype as { toDataURL?: unknown }).toDataURL;
});

describe("appearance image preparation", () => {
  it("rejects a forbidden declared type and an oversized file before decoding", async () => {
    const decode = vi.fn();
    vi.stubGlobal("createImageBitmap", decode);
    expect(
      await prepareLocalImage(fileOf(10, "image/svg+xml", "scene.svg")),
    ).toEqual({ ok: false, reason: "type" });
    expect(await prepareLocalImage(fileOf(15 * 1024 * 1024 + 1))).toEqual({
      ok: false,
      reason: "size",
    });
    expect(decode).not.toHaveBeenCalled();
  });

  it("reports an undecodable file and an over-large decoded image", async () => {
    vi.stubGlobal("createImageBitmap", async () => {
      throw new Error("bad bytes");
    });
    expect(await prepareLocalImage(fileOf(10))).toEqual({
      ok: false,
      reason: "decode",
    });
    vi.stubGlobal("createImageBitmap", async (): Promise<FakeBitmap> => ({
      width: 20_000,
      height: 20_000,
      close: vi.fn(),
    }));
    expect(await prepareLocalImage(fileOf(10))).toEqual({
      ok: false,
      reason: "resolution",
    });
  });

  it("scales one decoded image into a bounded retained JPEG", async () => {
    const bitmap: FakeBitmap = {
      width: 4000,
      height: 3000,
      close: vi.fn(),
    };
    vi.stubGlobal("createImageBitmap", async () => bitmap);
    const context = stubCanvas({
      encoded: () => "data:image/jpeg;base64,/9j/RETAINED=",
    });
    const prepared = await prepareLocalImage(fileOf(1200));
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.value.data).toBe("data:image/jpeg;base64,/9j/RETAINED=");
    expect(prepared.value.name).toBe("wall.jpg");
    expect(prepared.value.source).toBeInstanceOf(HTMLCanvasElement);
    expect(context.drawImage).toHaveBeenCalled();
    expect(bitmap.close).toHaveBeenCalled();
  });

  it("reports an encoding result that stays too large", async () => {
    vi.stubGlobal("createImageBitmap", async (): Promise<FakeBitmap> => ({
      width: 1920,
      height: 1080,
      close: vi.fn(),
    }));
    stubCanvas({
      encoded: () => `data:image/jpeg;base64,${"A".repeat(1_300_000)}`,
    });
    expect(await prepareLocalImage(fileOf(10))).toEqual({
      ok: false,
      reason: "encode",
    });
  });

  it("decodes only the retained JPEG bytes", async () => {
    const decode = vi.fn(async () => ({ width: 10, height: 10 }));
    vi.stubGlobal("createImageBitmap", decode);
    expect(
      await decodeRetainedImage("data:image/jpeg;base64,/9j/4AAQSkZJRg=="),
    ).not.toBeNull();
    expect(decode).toHaveBeenCalledTimes(1);
    const blob = (decode.mock.calls[0] as unknown as [Blob])[0];
    expect(blob.type).toBe("image/jpeg");
    expect(
      await decodeRetainedImage("data:image/svg+xml;base64,PHN2Zz4="),
    ).toBeNull();
    expect(
      await decodeRetainedImage("data:image/jpeg;base64,not base64!"),
    ).toBeNull();
  });
});
