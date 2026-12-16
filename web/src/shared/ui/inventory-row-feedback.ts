/**
 * Shared row placement, highlight and removal compaction for the four
 * configuration inventories. Timing and animation live here so every page
 * uses the same 560 ms highlight and 180 ms gap closure.
 */

import { prefersReducedMotion } from "./modal-card";

export const INVENTORY_HIGHLIGHT_MS = 560;
export const INVENTORY_REMOVAL_MS = 180;

/** Capture the rows below one card so removal closes the gap exactly once. */
export function captureRowRemoval(
  row: Element | null | undefined,
): (() => void) | null {
  if (!row || !(row instanceof HTMLElement) || prefersReducedMotion()) {
    return null;
  }
  const parent = row.parentElement;
  if (parent === null) return null;
  const rows = Array.from(parent.children);
  const index = rows.indexOf(row);
  if (index < 0) return null;
  const following = rows
    .slice(index + 1)
    .filter((node): node is HTMLElement => node instanceof HTMLElement)
    .map((element) => ({ element, top: element.offsetTop }));
  return () => {
    if (row.isConnected) return;
    if (prefersReducedMotion()) return;
    const shifts = following
      .filter(({ element }) => element.isConnected)
      .map(({ element, top }) => ({
        element,
        delta: top - element.offsetTop,
      }));
    for (const { element, delta } of shifts) {
      if (delta !== 0) {
        element.animate?.(
          [{ transform: `translateY(${delta}px)` }, { transform: "none" }],
          { duration: INVENTORY_REMOVAL_MS, easing: "ease-out" },
        );
      }
    }
  };
}

export function rowHighlightClass(
  base: string | undefined,
  highlighted: boolean,
): string | undefined {
  if (!highlighted) return base;
  return `${base ?? ""} mf-storage-row-updated mf-inventory-row-updated`.trim();
}

/** Focus one available entry in order, skipping disabled controls. */
export function focusAvailableEntry(
  entries: readonly (string | HTMLElement | null | undefined)[],
): HTMLElement | null {
  for (const entry of entries) {
    if (entry === null || entry === undefined) continue;
    const element =
      typeof entry === "string" ? document.getElementById(entry) : entry;
    if (
      element !== null &&
      element.isConnected &&
      !element.matches(":disabled, [aria-disabled='true']")
    ) {
      element.focus({ preventScroll: true });
      return element;
    }
  }
  return null;
}

/** Locate one read-back row by its stable entry id and return focus to it. */
export function locateInventoryRow(
  row: Element | null,
  entry: HTMLElement | null,
): void {
  row?.scrollIntoView?.({ block: "nearest" });
  (entry ?? (row instanceof HTMLElement ? row : null))?.focus({
    preventScroll: true,
  });
}

/** The next or previous row's matching entry after a removed row. */
export function neighboringRowEntryIds(
  row: Element | null | undefined,
  entrySelector: string,
): readonly string[] {
  if (!row || row.parentElement === null) return [];
  const rows = Array.from(row.parentElement.children);
  const index = rows.indexOf(row);
  if (index < 0) return [];
  return [rows[index + 1], rows[index - 1]]
    .filter((node): node is Element => node !== undefined)
    .flatMap((neighbor) => {
      const entry = neighbor.querySelector<HTMLElement>(entrySelector);
      return entry?.id ? [entry.id] : [];
    });
}
