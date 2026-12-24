import { useCallback, useRef, type RefObject } from "react";
import {
  captureRowRemoval,
  focusAvailableEntry,
  locateInventoryRow,
} from "../../shared/ui/inventory-row-feedback";
import type {
  RulesCatalogScope,
  RulesReadbackResult,
  RulesSection,
} from "./rules-inventory-model";

export function rowElementFor(
  section: RulesSection,
  id: string,
): HTMLElement | null {
  const entries = document.querySelectorAll<HTMLElement>(
    "[data-rules-list-entry]",
  );
  for (const entry of entries) {
    const value = entry.dataset.rulesListEntry;
    if (value === undefined) continue;
    if (section === "recognition" && value === `view:${id}`) {
      const row = entry.closest<HTMLElement>("li, tr");
      if (row !== null) return row;
    }
    if (section !== "recognition" && value === `edit:${id}`) {
      const row = entry.closest<HTMLElement>("li, tr");
      if (row !== null) return row;
    }
  }
  return null;
}

function rowIdFor(row: Element): string | null {
  const edit = row.querySelector<HTMLElement>("[data-edit-entry]");
  if (edit?.dataset.editEntry !== undefined) return edit.dataset.editEntry;
  const entries = row.querySelectorAll<HTMLElement>("[data-rules-list-entry]");
  for (const entry of entries) {
    const value = entry.dataset.rulesListEntry ?? "";
    for (const prefix of ["view:", "edit:", "copy:", "toggle:", "remove:"]) {
      if (value.startsWith(prefix)) return value.slice(prefix.length);
    }
  }
  return null;
}

export function captureRemovalInfo(
  section: RulesSection,
  id: string,
): { motion: (() => void) | null; neighbors: string[] } {
  const row = rowElementFor(section, id);
  if (row === null) return { motion: null, neighbors: [] };
  const parent = row.parentElement;
  const rows = parent === null ? [] : Array.from(parent.children);
  const index = rows.indexOf(row);
  const neighbors =
    index < 0
      ? []
      : [rows[index + 1], rows[index - 1]]
          .filter((node): node is Element => node !== undefined)
          .map((node) => rowIdFor(node))
          .filter((value): value is string => value !== null);
  return { motion: captureRowRemoval(row), neighbors };
}

export function rulesRowEntrySelector(
  section: RulesSection,
  id: string,
): string {
  return section === "recognition" ? `view:${id}` : `edit:${id}`;
}

export function useRulesReadbackFocus(
  { mountedRef, tokenRef, generationRef, readbackOwnerRef }: RulesCatalogScope,
  sectionRef: RefObject<RulesSection>,
) {
  const pendingReadbackFocusRef = useRef<{
    readonly owner: number;
    readonly token: string | null;
    readonly generation: number;
    readonly section: RulesSection;
    readonly result: RulesReadbackResult;
  } | null>(null);
  const readbackFocusFrameRef = useRef<number | null>(null);

  const cancelReadbackFocus = useCallback(() => {
    pendingReadbackFocusRef.current = null;
    if (readbackFocusFrameRef.current !== null) {
      window.cancelAnimationFrame(readbackFocusFrameRef.current);
      readbackFocusFrameRef.current = null;
    }
  }, []);

  const focusPendingReadbackResult = useCallback(
    function focusPendingReadbackResult() {
      readbackFocusFrameRef.current = null;
      const pending = pendingReadbackFocusRef.current;
      if (pending === null) return;
      if (
        !mountedRef.current ||
        tokenRef.current !== pending.token ||
        generationRef.current !== pending.generation ||
        sectionRef.current !== pending.section ||
        readbackOwnerRef.current !== pending.owner ||
        (typeof window !== "undefined" &&
          (window.location.pathname !== "/rules" ||
            document.querySelector("[role='dialog'], [role='alertdialog']") !==
              null))
      ) {
        pendingReadbackFocusRef.current = null;
        return;
      }
      const { result } = pending;
      const target = result.target;
      const sectionTarget = result.section;
      if (target.action === "remove") {
        if (rowElementFor(sectionTarget, target.id) !== null) {
          readbackFocusFrameRef.current = window.requestAnimationFrame(
            focusPendingReadbackResult,
          );
          return;
        }
        result.removalMotion?.();
        const nextEntries = result.removalRows.flatMap((id) => {
          const row = rowElementFor(sectionTarget, id);
          if (row === null) return [];
          const entry = row.querySelector<HTMLElement>(
            sectionTarget === "recognition"
              ? "[data-rules-list-entry^='view:']"
              : "[data-rules-list-entry^='edit:']",
          );
          return entry === null ? [] : [entry];
        });
        const focused = focusAvailableEntry(nextEntries);
        if (focused === null) {
          const add =
            document.querySelector<HTMLElement>(
              sectionTarget === "recognition"
                ? ".mf-rules-add"
                : "[data-rules-list-entry='add'], [data-rules-list-entry='add:empty']",
            ) ?? document.getElementById("rules-family-title");
          add?.focus({ preventScroll: true });
        }
        pendingReadbackFocusRef.current = null;
        return;
      }
      if (!result.found) {
        (
          document.querySelector<HTMLElement>(".mf-rules-add") ??
          document.getElementById("rules-family-title")
        )?.focus({ preventScroll: true });
        pendingReadbackFocusRef.current = null;
        return;
      }
      const row = rowElementFor(sectionTarget, target.id);
      if (row === null) {
        readbackFocusFrameRef.current = window.requestAnimationFrame(
          focusPendingReadbackResult,
        );
        return;
      }
      const entry =
        row.querySelector<HTMLElement>(
          sectionTarget === "recognition"
            ? "[data-rules-list-entry^='view:']"
            : "[data-rules-list-entry^='edit:']",
        ) ??
        row.querySelector<HTMLElement>(
          "button:not(:disabled), [data-rules-list-entry]",
        );
      locateInventoryRow(row, entry);
      pendingReadbackFocusRef.current = null;
    },
    [generationRef, mountedRef, readbackOwnerRef, sectionRef, tokenRef],
  );

  const focusReadbackResult = useCallback(
    (result: RulesReadbackResult) => {
      cancelReadbackFocus();
      pendingReadbackFocusRef.current = {
        owner: readbackOwnerRef.current,
        token: tokenRef.current,
        generation: generationRef.current,
        section: result.section,
        result,
      };
      readbackFocusFrameRef.current = window.requestAnimationFrame(
        focusPendingReadbackResult,
      );
    },
    [
      cancelReadbackFocus,
      focusPendingReadbackResult,
      generationRef,
      readbackOwnerRef,
      tokenRef,
    ],
  );

  return { cancelReadbackFocus, focusReadbackResult };
}
