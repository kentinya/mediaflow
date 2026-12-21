/**
 * Browser-only image preparation and decoding for the one retained local
 * background.
 *
 * The current CSP keeps `img-src` at `'self'`, so neither a `data:` nor a
 * `blob:` image URL may be loaded through the DOM, an `<img>` or a CSS
 * `background-image`. The retained image is therefore decoded from its bytes
 * with `createImageBitmap` and painted onto a canvas; the style rules never
 * receive a local image URL. The encoded `data:` string is only stored and
 * converted back to bytes — it is never assigned to a URL-bearing property.
 */

import {
  LOCAL_IMAGE_MEDIA_TYPES,
  MAX_LOCAL_IMAGE_BYTES,
  MAX_LOCAL_IMAGE_DATA_LENGTH,
  MAX_LOCAL_IMAGE_EDGE,
  MAX_LOCAL_IMAGE_PIXELS,
} from "./appearance-model";

export type LocalImageFailure =
  "type" | "size" | "unavailable" | "decode" | "resolution" | "encode";

export interface PreparedLocalImage {
  /** The bounded JPEG data string kept in the one stored appearance record. */
  readonly data: string;
  /** The bounded visual source the scene wall paints without a URL. */
  readonly source: CanvasImageSource;
  readonly name: string;
}

export type PrepareLocalImageResult =
  | { readonly ok: true; readonly value: PreparedLocalImage }
  | { readonly ok: false; readonly reason: LocalImageFailure };

type BitmapDecoder = (blob: Blob) => Promise<ImageBitmap>;

function decoder(): BitmapDecoder | null {
  if (typeof createImageBitmap !== "function") return null;
  return (blob) => createImageBitmap(blob);
}

function base64Bytes(data: string): Uint8Array<ArrayBuffer> | null {
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(data);
  if (match === null) return null;
  let binary: string;
  try {
    binary = atob(match[1]);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * Decode one retained JPEG data string into a paint source. Returning `null`
 * means the browser could not decode these exact bytes; nothing is guessed.
 */
export async function decodeRetainedImage(
  data: string,
): Promise<ImageBitmap | null> {
  const decode = decoder();
  const bytes = base64Bytes(data);
  if (decode === null || bytes === null || bytes.length === 0) return null;
  try {
    return await decode(new Blob([bytes], { type: "image/jpeg" }));
  } catch {
    return null;
  }
}

/**
 * Validate, decode and bound one selected file.
 *
 * The file's declared type and size are checked first so an SVG, an arbitrary
 * URL or an oversized file is rejected without reading it. The actual bytes
 * must then decode; the decoded bounds are checked before the image is scaled
 * into the retained (single) JPEG representation.
 */
export async function prepareLocalImage(
  file: File,
  squareSize?: number,
): Promise<PrepareLocalImageResult> {
  if (!LOCAL_IMAGE_MEDIA_TYPES.includes(file.type)) {
    return { ok: false, reason: "type" };
  }
  if (file.size > MAX_LOCAL_IMAGE_BYTES) {
    return { ok: false, reason: "size" };
  }
  const decode = decoder();
  if (decode === null) return { ok: false, reason: "unavailable" };
  let bitmap: ImageBitmap;
  try {
    bitmap = await decode(file);
  } catch {
    return { ok: false, reason: "decode" };
  }
  try {
    const width = bitmap.width;
    const height = bitmap.height;
    if (width <= 0 || height <= 0 || width * height > MAX_LOCAL_IMAGE_PIXELS) {
      return { ok: false, reason: "resolution" };
    }
    const cropWidth =
      squareSize === undefined ? width : Math.min(width, height);
    const cropHeight = squareSize === undefined ? height : cropWidth;
    const scale = Math.min(
      1,
      (squareSize ?? MAX_LOCAL_IMAGE_EDGE) / Math.max(cropWidth, cropHeight),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(cropWidth * scale));
    canvas.height = Math.max(1, Math.round(cropHeight * scale));
    const context = canvas.getContext("2d");
    if (context === null) return { ok: false, reason: "unavailable" };
    // Flatten a transparent PNG/WebP onto the scene base so the retained JPEG
    // never turns transparency into an arbitrary black rectangle.
    context.fillStyle = "#15182e";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(
      bitmap,
      (width - cropWidth) / 2,
      (height - cropHeight) / 2,
      cropWidth,
      cropHeight,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    let data = canvas.toDataURL("image/jpeg", 0.82);
    if (data.length > MAX_LOCAL_IMAGE_DATA_LENGTH) {
      data = canvas.toDataURL("image/jpeg", 0.62);
    }
    if (!/^data:image\/jpeg;base64,/.test(data)) {
      return { ok: false, reason: "encode" };
    }
    if (data.length > MAX_LOCAL_IMAGE_DATA_LENGTH) {
      return { ok: false, reason: "encode" };
    }
    return {
      ok: true,
      value: {
        data,
        source: canvas,
        name: file.name.slice(0, 100),
      },
    };
  } finally {
    bitmap.close?.();
  }
}
