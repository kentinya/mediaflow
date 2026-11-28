/**
 * Pixel-level readability proof for themed page text (Slice 60 Task 60.3).
 *
 * The appearance layer paints the scene wall behind the routed content and
 * gives page-level text a shared carrier. A DOM-only background walk cannot
 * see that fixed layer, so this helper hides the text for one screenshot and
 * samples the pixels actually painted behind its layout box — scene image,
 * scrim and carrier included.
 */

import { expect, type Locator, type Page } from "@playwright/test";
import { PNG } from "playwright-core/lib/utilsBundle";

export interface TextCarrierMeasurement {
  readonly contrast: number;
  readonly largeText: boolean;
  readonly color: string;
  readonly backdrop: string;
  readonly opacity: number;
  readonly outlineStyle: string;
  readonly outlineWidth: string;
  readonly outlineColor: string;
  readonly disabled: boolean;
  readonly ariaBusy: string | null;
  readonly width: number;
  readonly height: number;
  readonly text: string;
}

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function parseRgb(value: string): Rgb {
  const parts = (value.match(/[\d.]+/g) ?? []).map(Number);
  return { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0 };
}

function wcagChannel(value: number): number {
  const channel = value / 255;
  return channel <= 0.03928
    ? channel / 12.92
    : Math.pow((channel + 0.055) / 1.055, 2.4);
}

function wcagLuminance(color: Rgb): number {
  return (
    0.2126 * wcagChannel(color.r) +
    0.7152 * wcagChannel(color.g) +
    0.0722 * wcagChannel(color.b)
  );
}

function wcagContrast(first: Rgb, second: Rgb): number {
  const lighter = Math.max(wcagLuminance(first), wcagLuminance(second));
  const darker = Math.min(wcagLuminance(first), wcagLuminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Wait for the product's own entry transitions to reach their rest state.
 *
 * The page surface eases from 0.5, a bounded read region from 0.7 and a card
 * layer from 0; contrast measured during any of those fades composites a frame
 * no operator ever sees at rest. This waits for the same opacity those
 * transitions end at, so it neither disables nor shortens the animations and
 * is not a fixed delay.
 */
export async function expectSettledSurface(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const surfaces = [
            document.querySelector(".mf-page-surface"),
            ...document.querySelectorAll(".mf-content-settle, [role='dialog']"),
          ].filter((node): node is Element => node !== null);
          return surfaces.reduce((lowest, node) => {
            const opacity = Number.parseFloat(
              window.getComputedStyle(node).opacity,
            );
            return Number.isFinite(opacity)
              ? Math.min(lowest, opacity)
              : lowest;
          }, 1);
        }),
      {
        message:
          "the page entry, content settle and card transitions reached rest",
      },
    )
    .toBe(1);
}

/**
 * Measure one text run against the pixels actually painted behind it.
 *
 * The text glyphs are hidden for the screenshot only, so the sampled pixels
 * include the scene image, its scrim and the themed carrier exactly as the
 * operator sees them; a DOM-only background walk would miss the fixed scene
 * layer. The element keeps its layout box and carrier, and is restored
 * immediately.
 */
export async function measureTextCarrier(
  page: Page,
  target: Locator,
  label: string,
): Promise<TextCarrierMeasurement> {
  await expectSettledSurface(page);
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  expect(box, `${label} has no painted text box`).not.toBeNull();
  if (box === null) throw new Error(`${label} has no painted text box`);
  const style = await target.evaluate((element) => {
    const computed = window.getComputedStyle(element);
    return {
      color: computed.color,
      fontSize: Number.parseFloat(computed.fontSize),
      fontWeight: Number(computed.fontWeight) || 400,
    };
  });
  const textColor = parseRgb(style.color);
  await target.evaluate((element) => {
    // A role-based locator leaves the accessibility tree while hidden, so the
    // restore path below uses plain attributes rather than resolving it again.
    // Hiding the element would also hide a carrier pseudo-element painted by
    // that same element; an inserted CSSOM rule keeps only those pseudo layers
    // visible. Production serves `style-src 'self'`, so this modifies a loaded
    // same-origin sheet instead of injecting a new inline <style> element.
    element.setAttribute("data-task60-carrier", "");
    element.setAttribute(
      "data-task60-carrier-style",
      element.getAttribute("style") ?? "",
    );
    const sheet = [...document.styleSheets].find((candidate) => {
      try {
        return candidate.cssRules !== null;
      } catch {
        return false;
      }
    });
    if (sheet !== undefined) {
      const index = sheet.insertRule(
        "[data-task60-carrier]::before, [data-task60-carrier]::after { visibility: visible !important; }",
        sheet.cssRules.length,
      );
      (
        window as unknown as {
          __task60CarrierRule?: { sheet: CSSStyleSheet; index: number };
        }
      ).__task60CarrierRule = { sheet, index };
    }
    (element as HTMLElement).style.visibility = "hidden";
  });
  let image: {
    readonly width: number;
    readonly height: number;
    readonly data: Buffer;
  };
  try {
    image = PNG.sync.read(
      await page.screenshot({ animations: "disabled" }),
    ) as typeof image;
  } finally {
    await page.evaluate(() => {
      const rule = (
        window as unknown as {
          __task60CarrierRule?: { sheet: CSSStyleSheet; index: number };
        }
      ).__task60CarrierRule;
      if (rule !== undefined) {
        try {
          rule.sheet.deleteRule(rule.index);
        } catch {
          // A navigation during the screenshot already discarded the sheet.
        }
        delete (window as unknown as { __task60CarrierRule?: unknown })
          .__task60CarrierRule;
      }
      const element = document.querySelector<HTMLElement>(
        "[data-task60-carrier]",
      );
      if (element !== null) {
        const previous = element.getAttribute("data-task60-carrier-style");
        if (previous === null || previous === "") {
          element.removeAttribute("style");
        } else {
          element.setAttribute("style", previous);
        }
        element.removeAttribute("data-task60-carrier");
        element.removeAttribute("data-task60-carrier-style");
      }
    });
  }
  const left = Math.max(0, Math.floor(box.x));
  const top = Math.max(0, Math.floor(box.y));
  const right = Math.min(image.width, Math.ceil(box.x + box.width));
  const bottom = Math.min(image.height, Math.ceil(box.y + box.height));
  expect(right, `${label} has no sampled width`).toBeGreaterThan(left);
  expect(bottom, `${label} has no sampled height`).toBeGreaterThan(top);
  let minimum = Number.POSITIVE_INFINITY;
  let worst: Rgb = { r: 0, g: 0, b: 0 };
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const index = (y * image.width + x) * 4;
      const background = {
        r: image.data[index] ?? 0,
        g: image.data[index + 1] ?? 0,
        b: image.data[index + 2] ?? 0,
      };
      const ratio = wcagContrast(textColor, background);
      if (ratio < minimum) {
        minimum = ratio;
        worst = background;
      }
    }
  }
  return {
    contrast: Math.round(minimum * 100) / 100,
    largeText:
      style.fontSize >= 24 ||
      (style.fontSize >= 18.66 && style.fontWeight >= 700),
    color: style.color,
    backdrop: `rgb(${worst.r},${worst.g},${worst.b})`,
    opacity: 1,
    outlineStyle: "none",
    outlineWidth: "0px",
    outlineColor: "",
    disabled: false,
    ariaBusy: null,
    width: Math.round(box.width),
    height: Math.round(box.height),
    text: label,
  };
}
