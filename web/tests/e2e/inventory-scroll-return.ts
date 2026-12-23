import { expect, type Locator, type Page } from "@playwright/test";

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

export interface FocusedRowControl {
  readonly rowId: string;
  readonly label: string;
  readonly rowTop: number;
  readonly top: number;
  readonly bottom: number;
  readonly inViewport: boolean;
  readonly fullyVisible: boolean;
}

export interface KeyboardInventoryState {
  readonly visible: VisibleInventoryRows;
  readonly focus: FocusedRowControl | null;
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
  const menu = page.getByRole("button", { name: "打开菜单" });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name: "Configuration", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "系统设置", exact: true }),
  ).toBeVisible();
}

export async function waitForReturnedInventoryRows(
  page: Page,
  rows: Locator,
  count: number,
): Promise<void> {
  await expect(rows).toHaveCount(count);
  // Compare gestures at the same resting anchor while the list read is held.
  await expect(page.locator(".mf-page-surface")).toHaveCSS(
    "inset-block-start",
    "0px",
  );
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

export async function focusRowControlByTab(
  page: Page,
  rowSelector: string,
  idAttribute: string,
  maxTabs = 40,
): Promise<FocusedRowControl> {
  let last: FocusedRowControl | null = null;
  for (let count = 0; count < maxTabs; count += 1) {
    await page.keyboard.press("Tab");
    const focused = await readFocusedRowControl(page, rowSelector, idAttribute);
    if (focused === null) continue;
    last = focused;
    if (focused.fullyVisible) return focused;
  }
  if (last !== null) return last;
  throw new Error("Tab did not reach an inventory row control");
}

export async function readFocusedRowControl(
  page: Page,
  rowSelector: string,
  idAttribute: string,
): Promise<FocusedRowControl | null> {
  return page.evaluate(
    ({ rowSelector, idAttribute }) => {
      const active = document.activeElement;
      if (!(active instanceof HTMLElement)) return null;
      const row = active.closest<HTMLElement>(rowSelector);
      if (row === null) return null;
      const rowRect = row.getBoundingClientRect();
      const rect = active.getBoundingClientRect();
      const round = (value: number) => Math.round(value * 10) / 10;
      return {
        rowId: row.getAttribute(idAttribute) ?? "",
        label: (active.innerText || active.getAttribute("aria-label") || "")
          .trim()
          .slice(0, 80),
        rowTop: round(rowRect.top),
        top: round(rect.top),
        bottom: round(rect.bottom),
        inViewport: rect.bottom > 0 && rect.top < innerHeight,
        fullyVisible: rect.top >= 0 && rect.bottom <= innerHeight,
      };
    },
    { rowSelector, idAttribute },
  );
}

export async function captureKeyboardInventoryState(
  page: Page,
  rowSelector: string,
  idAttribute: string,
): Promise<KeyboardInventoryState> {
  return {
    visible: await captureVisibleInventoryRows(page, rowSelector, idAttribute),
    focus: await readFocusedRowControl(page, rowSelector, idAttribute),
  };
}

export function expectSameKeyboardInventoryState(
  actual: KeyboardInventoryState,
  expected: KeyboardInventoryState,
  tolerance = 3,
): void {
  expect(actual.focus).not.toBeNull();
  expect(expected.focus).not.toBeNull();
  expect(actual.focus!.rowId).toBe(expected.focus!.rowId);
  expect(actual.focus!.label).toBe(expected.focus!.label);
  expect(actual.focus!.inViewport).toBe(true);
  expect(actual.focus!.fullyVisible).toBe(true);
  expect(
    Math.abs(actual.focus!.rowTop - expected.focus!.rowTop),
  ).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(actual.focus!.top - expected.focus!.top)).toBeLessThanOrEqual(
    tolerance,
  );
  expectSameVisibleInventoryRows(actual.visible, expected.visible, tolerance);
}
