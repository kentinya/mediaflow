import { expect, type Page } from "@playwright/test";

export interface InventoryScrollViewport {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly reducedMotion: "no-preference" | "reduce";
}

export const inventoryScrollViewports: readonly InventoryScrollViewport[] = [
  { name: "desktop", width: 1440, height: 620, reducedMotion: "no-preference" },
  {
    name: "narrow-reduced",
    width: 390,
    height: 520,
    reducedMotion: "reduce",
  },
];

export interface VisibleInventoryRows {
  readonly scrollY: number;
  readonly rows: ReadonlyArray<{ readonly id: string; readonly top: number }>;
}

export async function applyInventoryScrollViewport(
  page: Page,
  viewport: InventoryScrollViewport,
): Promise<void> {
  await page.setViewportSize({
    width: viewport.width,
    height: viewport.height,
  });
  await page.emulateMedia({ reducedMotion: viewport.reducedMotion });
}

export async function enterSettingsFromInventory(page: Page): Promise<void> {
  const menu = page.getByRole("button", { name: "Open menu" });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name: "Configuration", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "系统设置", exact: true }),
  ).toBeVisible();
}

export async function captureVisibleInventoryRows(
  page: Page,
  selector: string,
  idAttribute: string,
): Promise<VisibleInventoryRows> {
  return page.evaluate(
    ({ selector, idAttribute }) => {
      const rows = Array.from(
        document.querySelectorAll<HTMLElement>(selector),
      ).flatMap((node) => {
        const rect = node.getBoundingClientRect();
        if (rect.height <= 0 || rect.bottom <= 0 || rect.top >= innerHeight) {
          return [];
        }
        const id = node.getAttribute(idAttribute) ?? "";
        if (id === "") return [];
        return [{ id, top: Math.round(rect.top * 10) / 10 }];
      });
      return {
        scrollY: Math.round(window.scrollY * 10) / 10,
        rows,
      };
    },
    { selector, idAttribute },
  );
}

export function expectSameVisibleInventoryRows(
  actual: VisibleInventoryRows,
  expected: VisibleInventoryRows,
  tolerance = 3,
): void {
  expect(actual.rows.length).toBeGreaterThan(0);
  expect(actual.rows.map((row) => row.id)).toEqual(
    expected.rows.map((row) => row.id),
  );
  expect(actual.rows.length).toBe(expected.rows.length);
  for (let index = 0; index < actual.rows.length; index += 1) {
    expect(
      Math.abs(actual.rows[index]!.top - expected.rows[index]!.top),
    ).toBeLessThanOrEqual(tolerance);
  }
}
