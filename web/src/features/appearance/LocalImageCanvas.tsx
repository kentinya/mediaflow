import { useEffect, useRef } from "react";

/**
 * Paint one decoded local image into a fixed-size canvas.
 *
 * Used for the retained-image thumbnail and the appearance preview so the
 * panel never assigns a `data:`/`blob:` URL to a style or an image element
 * under the current CSP.
 */
export function LocalImageCanvas({
  image,
  className,
}: {
  readonly image: CanvasImageSource | null;
  readonly className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    if (image === null) {
      canvas.width = 1;
      canvas.height = 1;
      return;
    }
    const context = canvas.getContext("2d");
    if (context === null) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round((canvas.clientWidth || 160) * ratio));
    const height = Math.max(1, Math.round((canvas.clientHeight || 90) * ratio));
    canvas.width = width;
    canvas.height = height;
    const source = image as unknown as {
      readonly width: number;
      readonly height: number;
    };
    const sourceWidth = Math.max(1, source.width);
    const sourceHeight = Math.max(1, source.height);
    const scale = Math.max(width / sourceWidth, height / sourceHeight);
    const drawWidth = sourceWidth * scale;
    const drawHeight = sourceHeight * scale;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.clearRect(0, 0, width, height);
    context.drawImage(
      image,
      (width - drawWidth) / 2,
      (height - drawHeight) / 2,
      drawWidth,
      drawHeight,
    );
  }, [image]);
  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}
