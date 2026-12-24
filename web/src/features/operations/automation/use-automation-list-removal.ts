import { useCallback, useRef, useState, type ComponentProps } from "react";
import type { AutomationDefinitionModel } from "../../../entities/operations/automation";
import type { AutomationDefinitionsRead } from "../../../shared/api/automation-api";
import {
  captureRowRemoval,
  focusAvailableEntry,
} from "../../../shared/ui/inventory-row-feedback";
import type { AutomationTab } from "./AutomationInventory";
import type {
  AutomationRemovalDialog,
  RemovalOutcomeMeta,
} from "./AutomationRemovalDialog";
import type { useAutomationDefinitionReadback } from "./use-automation-definition-readback";

function removalContinuationEntry(index: number): HTMLElement | null {
  const rows = Array.from(
    document.querySelectorAll<HTMLTableRowElement>(
      '[aria-label="自动化任务"] tbody tr',
    ),
  );
  if (rows.length === 0) return null;
  const order = [
    ...rows.slice(Math.max(0, index)),
    ...rows.slice(0, Math.max(0, index)).reverse(),
  ];
  for (const row of order) {
    const entry = row.querySelector<HTMLElement>(
      "[data-automation-remove-entry]",
    );
    if (entry !== null) return entry;
  }
  return null;
}

export function useAutomationListRemoval({
  token,
  tab,
  listData,
  startListReadEarly,
  startAutomationReadback,
  showLifecycleFeedback,
}: {
  readonly token: string | null;
  readonly tab: AutomationTab;
  readonly listData: AutomationDefinitionsRead | undefined;
  readonly startListReadEarly: () => void;
  readonly startAutomationReadback: ReturnType<
    typeof useAutomationDefinitionReadback
  >["startAutomationReadback"];
  readonly showLifecycleFeedback: ComponentProps<
    typeof AutomationRemovalDialog
  >["onFeedback"];
}) {
  const [removalSource, setRemovalSource] = useState<{
    readonly id: string;
    readonly name: string;
  } | null>(null);
  // A confirmed removal starts its list read while the card still holds the
  // progress minimum. The readable snapshot it was confirmed over stays on
  // screen until that exit, so the row change is presented afterwards.
  const [removalHold, setRemovalHold] =
    useState<AutomationDefinitionsRead | null>(null);
  const removalReadStarted = useRef(false);
  const removalFocusPending = useRef(false);
  const removalFocusTarget = useRef<"same" | "continuation">("continuation");
  const removalFocusId = useRef("");
  // The row position the operator just removed, captured before its command so
  // the settled list can continue from the row that took its place.
  const removedRowIndexRef = useRef(0);
  const rowMotion = useRef<(() => void) | null>(null);

  const abandonRemoval = useCallback(() => setRemovalSource(null), []);

  function requestRemoval(
    definition: AutomationDefinitionModel,
    entry: HTMLElement,
    beforeOpen: () => void,
  ) {
    if (removalSource?.id === definition.document.id) return;
    beforeOpen();
    const row = entry.closest("tr");
    removedRowIndexRef.current =
      row === null
        ? 0
        : Array.from(row.parentElement?.children ?? []).indexOf(row);
    removalReadStarted.current = false;
    removalFocusPending.current = false;
    removalFocusTarget.current = "continuation";
    removalFocusId.current = definition.document.id;
    setRemovalHold(null);
    setRemovalSource({
      id: definition.document.id,
      name: definition.document.name,
    });
  }

  /** The first settled removal result; start its one current-list read. */
  function handleRemovalConfirmed(target: "same" | "continuation") {
    if (removalReadStarted.current) return;
    removalReadStarted.current = true;
    removalFocusTarget.current = target;
    removalFocusId.current = removalSource?.id ?? "";
    captureRemovalMotion(removalSource?.id ?? "");
    if (listData !== undefined) {
      setRemovalHold(listData);
    }
    startListReadEarly();
  }

  function captureRemovalMotion(removedId: string) {
    const removed =
      Array.from(
        document.querySelectorAll<HTMLTableRowElement>(
          "[data-automation-definition-row]",
        ),
      ).find((row) => row.dataset.automationDefinitionRow === removedId) ??
      null;
    rowMotion.current = captureRowRemoval(removed);
  }

  function handleRemovedElsewhere() {
    handleRemoved("", null, {
      reconciled: true,
      currentDefinitionState: "absent",
    });
  }

  function handleRemovedPresent() {
    setRemovalSource(null);
    setRemovalHold(null);
    removalFocusPending.current = true;
    rowMotion.current = null;
    if (!removalReadStarted.current) {
      startListReadEarly();
    }
    removalReadStarted.current = false;
    startAutomationReadback({ kind: "remove", removalFocus: true });
  }

  function handleRemoved(
    removedId: string,
    _name: string | null,
    meta: RemovalOutcomeMeta,
  ) {
    setRemovalSource(null);
    setRemovalHold(null);
    if (meta.currentDefinitionState === "absent") {
      removalFocusPending.current = true;
      if (rowMotion.current === null) captureRemovalMotion(removedId);
    }
    if (!removalReadStarted.current) startListReadEarly();
    removalReadStarted.current = false;
    startAutomationReadback({ kind: "remove" });
  }

  function focusAfterRemovalReadback() {
    if (tab !== "definitions") {
      rowMotion.current = null;
      removalFocusPending.current = false;
      return;
    }
    const animate = rowMotion.current;
    rowMotion.current = null;
    animate?.();
    const applyFocus = () => {
      // A removed confirmation whose layer has already left the document may
      // finish after the list read; release that stale background inertness
      // before placing focus on the rebuilt list.
      const background = document.querySelector<HTMLElement>(
        ".mf-automation-create-background",
      );
      if (
        background?.hasAttribute("inert") === true &&
        document.querySelector("[data-modal-card]") === null
      ) {
        background.removeAttribute("inert");
      }
      const active = document.activeElement;
      const released =
        active === null || active === document.body || !active.isConnected;
      // The closing removal card may restore focus to its generic create
      // fallback. A successful removal hands that return to this rendered list,
      // but never over an operator-chosen control or another open card.
      const restoredFallback =
        active === document.getElementById("automation-create-entry") &&
        document.querySelector("[data-modal-card]") === null;
      const target = removalFocusTarget.current;
      const sameTarget =
        target === "same" && removalFocusId.current !== ""
          ? document.getElementById(
              `automation-remove-entry-${removalFocusId.current}`,
            )
          : null;
      const restoredSame = sameTarget !== null && active === sameTarget;
      const pending = removalFocusPending.current;
      removalFocusPending.current = false;
      removalFocusTarget.current = "continuation";
      removalFocusId.current = "";
      if (!released && !(pending && (restoredFallback || restoredSame))) return;
      const firstEdit = document.querySelector<HTMLElement>(
        '[aria-label="自动化任务"] [data-automation-edit-entry]',
      );
      focusAvailableEntry([
        sameTarget?.id,
        removalContinuationEntry(removedRowIndexRef.current)?.id,
        firstEdit?.id,
        "automation-create-entry",
      ]);
    };
    // The confirmation's own exit may still own the layer when the list read
    // settles. Wait for that layer, then place focus on the rebuilt list.
    if (document.querySelector("[data-modal-card]") !== null) {
      window.setTimeout(applyFocus, 250);
      return;
    }
    applyFocus();
  }

  const removalCardProps: ComponentProps<
    typeof AutomationRemovalDialog
  > | null =
    removalSource === null
      ? null
      : {
          sourceId: removalSource.id,
          sourceName: removalSource.name,
          onFeedback: showLifecycleFeedback,
          onClose: () => {
            setRemovalSource(null);
            setRemovalHold(null);
            removalFocusPending.current = false;
          },
          onConfirmed: handleRemovalConfirmed,
          onRemoved: handleRemoved,
          onRemovedElsewhere: handleRemovedElsewhere,
          onRemovedPresent: handleRemovedPresent,
        };

  return {
    removalHold,
    removalCardProps,
    removalCardKey: `${token ?? "no-session"}:${removalSource?.id ?? ""}`,
    abandonRemoval,
    requestRemoval,
    focusAfterRemovalReadback,
  };
}
