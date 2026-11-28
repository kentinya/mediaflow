import { useEffect, useRef } from "react";
import type { AppearanceState } from "./appearance-store";

/**
 * The shared scene wall behind the entry, the shell chrome and the themed
 * settings surface.
 *
 * Built-in scenes are same-origin build assets referenced only through the
 * existing CSP `'self'` image source. A retained local image is painted onto a
 * canvas from decoded bytes, so no `data:` or `blob:` image URL is ever loaded
 * and the current Content Security Policy stays unchanged. While a retained
 * image is still being decoded the wall keeps the scheme's base colour, so
 * signing in and navigation never wait for it.
 */
export function SceneWall({ state }: { readonly state: AppearanceState }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scene = state.scene;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    if (scene !== "local" || state.image === null) {
      canvas.width = 1;
      canvas.height = 1;
      return;
    }
    const context = canvas.getContext("2d");
    if (context === null) return;
    const image = state.image;
    const paint = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.round(window.innerWidth * ratio));
      const height = Math.max(1, Math.round(window.innerHeight * ratio));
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
    };
    paint();
    window.addEventListener("resize", paint);
    return () => window.removeEventListener("resize", paint);
  }, [scene, state.image]);

  return (
    <div
      className="mf-scene-wall"
      data-scene={scene}
      data-scheme={state.scheme}
      aria-hidden="true"
    >
      <div className="mf-scene-image" />
      <canvas className="mf-scene-canvas" ref={canvasRef} />
      <div className="mf-scene-scrim" />
    </div>
  );
}
