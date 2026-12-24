import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { StorageInventoryModel } from "../../entities/storage/storage-management";
import type { StorageSaveCandidate } from "../../entities/storage/storage-form";
import { authStore } from "../../shared/api/auth-store";
import {
  fetchStorageEdit,
  type StorageSubmissionReceipt,
} from "../../shared/api/storage-configuration-api";
import { fetchStorageInventory } from "../../shared/api/storage-management-api";
import { useInventoryReadback } from "../../shared/ui/inventory-readback";
import {
  INVENTORY_HIGHLIGHT_MS,
  focusAvailableEntry,
  locateInventoryRow,
} from "../../shared/ui/inventory-row-feedback";
import {
  STORAGE_INVENTORY_QUERY_KEY,
  mergeStorageInventoryPages,
} from "./storage-management-query";
import {
  toRowItem,
  type StorageRowItem,
  type useStorageInventory,
} from "./use-storage-inventory";
import type { ShowWorkspaceToast as ShowStorageToast } from "../../shared/ui/workspace-toast";

interface StorageReadbackRequest {
  readonly message: string;
  readonly previousRevisionId: string | null;
  readonly action: "add" | "edit" | "copy" | "lifecycle";
  readonly storageId: string | null;
  readonly sourceId: string | null;
  readonly candidate: StorageSaveCandidate | null;
}

interface StorageReadbackPlan extends StorageReadbackRequest {
  readonly id: number;
  readonly principalId: string;
  readonly loadedPages: number;
}

interface StorageReadbackResult {
  readonly pages: readonly StorageInventoryModel[];
  readonly merged: StorageInventoryModel;
  readonly sourceRemoved: boolean | null;
}

function storageRowMatchesCandidate(
  row: StorageRowItem,
  candidate: StorageSaveCandidate,
): boolean {
  return (
    row.id === candidate.storageId &&
    row.name.trimEnd() === candidate.name.trim() &&
    row.type === candidate.type &&
    row.enabled === candidate.enabled &&
    row.readOnly === candidate.readOnly &&
    row.location.rootPath === candidate.rootPath
  );
}

export function useStorageInventoryReadback(
  token: string | null,
  {
    pagesLoaded,
    setSettledInventory,
  }: Pick<
    ReturnType<typeof useStorageInventory>,
    "pagesLoaded" | "setSettledInventory"
  >,
  showStorageToast: ShowStorageToast,
) {
  const queryClient = useQueryClient();
  // The one displayed row this save's matching read-back highlights once.
  const [updatedRow, setUpdatedRow] = useState<{
    readonly storageId: string;
    readonly principalId: string | null;
  } | null>(null);
  // The list position this save produced: a new Storage is first, a copy sits
  // directly under its visible source, and an edit stays where it was.
  const [savedPlacement, setSavedPlacement] = useState<{
    readonly storageId: string;
    readonly operation: "add" | "edit" | "copy";
    readonly sourceId: string | null;
    readonly revisionId: string;
    readonly revisionSequence: number | null;
    readonly principalId: string | null;
    readonly sourceRemoved?: boolean;
  } | null>(null);
  const savedPlacementRef = useRef<typeof savedPlacement>(null);
  useEffect(() => {
    savedPlacementRef.current = savedPlacement;
  }, [savedPlacement]);

  // One confirmed command starts the shared list read at once. The card exit
  // decides when the retained list hands over; a failed read keeps its result
  // and offers one silent retry plus manual takeover.
  const [readbackPlan, setReadbackPlan] = useState<StorageReadbackPlan | null>(
    null,
  );
  const readbackPlanRef = useRef<StorageReadbackPlan | null>(null);
  const readbackPlanSequenceRef = useRef(0);
  const announcedReadbackRef = useRef<number | null>(null);
  const appliedReadbackRef = useRef<StorageReadbackResult | null>(null);
  const inventoryPagesCountRef = useRef(pagesLoaded);
  useEffect(() => {
    inventoryPagesCountRef.current = pagesLoaded;
  }, [pagesLoaded]);

  const readStorageReadback =
    useCallback(async (): Promise<StorageReadbackResult> => {
      const plan = readbackPlanRef.current;
      if (plan === null || plan.principalId !== token) {
        throw new Error("storage readback unavailable");
      }
      const targetPages = Math.max(1, plan.loadedPages);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const pages: StorageInventoryModel[] = [];
        let cursor: string | null = null;
        let active: StorageInventoryModel["active"] = null;
        let restart = false;
        while (pages.length < targetPages) {
          const page = await fetchStorageInventory(
            token,
            cursor === null ? {} : { after: cursor },
          );
          if (!page.available || page.active === null) {
            throw new Error("storage readback unavailable");
          }
          if (active === null) active = page.active;
          else if (
            page.active.revisionId !== active.revisionId ||
            page.active.version !== active.version ||
            page.active.revisionSequence !== active.revisionSequence
          ) {
            restart = true;
            break;
          }
          pages.push(page);
          if (!page.hasMore || page.nextAfter === null) break;
          cursor = page.nextAfter;
        }
        if (restart) continue;
        const merged = mergeStorageInventoryPages(pages);
        if (merged === null || merged.active === null) {
          throw new Error("storage readback unavailable");
        }
        let sourceRemoved: boolean | null = null;
        if (
          plan.action === "copy" &&
          plan.sourceId !== null &&
          !merged.items.some((item) => item.id === plan.sourceId) &&
          token !== null
        ) {
          sourceRemoved = !merged.hasMore;
          if (!sourceRemoved) {
            try {
              const source = await fetchStorageEdit(token, plan.sourceId);
              sourceRemoved =
                !source.ok &&
                (source.status === 404 ||
                  source.code === "storage_not_found" ||
                  source.code === "not_found");
            } catch {
              sourceRemoved = false;
            }
          }
        }
        return { pages, merged, sourceRemoved };
      }
      throw new Error("storage readback unavailable");
    }, [token]);

  const inventoryReadback = useInventoryReadback<StorageReadbackResult>({
    scopeKey: `${token ?? ""}|${authStore.getGeneration()}|storage`,
    read: readStorageReadback,
    accept: (result) => {
      const plan = readbackPlanRef.current;
      return (
        plan !== null &&
        result.merged.active !== null &&
        (plan.previousRevisionId === null ||
          result.merged.active.revisionId !== plan.previousRevisionId)
      );
    },
  });
  const readbackStart = inventoryReadback.start;
  const readbackExitCompleteMark = inventoryReadback.exitCompleteMark;
  const readbackRetry = inventoryReadback.retry;
  const readbackReset = inventoryReadback.reset;

  const beginStorageReadback = useCallback(
    (
      options: StorageReadbackRequest,
      publication?: Extract<StorageSubmissionReceipt, { state: "COMMITTED" }>,
    ) => {
      if (token === null) return;
      const { action, candidate, sourceId } = options;
      if (
        publication !== undefined &&
        candidate !== null &&
        action !== "lifecycle"
      ) {
        setSavedPlacement((previous) => {
          const revision = {
            revisionId: publication.revisionId,
            revisionSequence: publication.revisionSequence,
          };
          if (
            action === "edit" &&
            previous?.operation === "copy" &&
            previous.storageId === candidate.storageId &&
            previous.principalId === token
          ) {
            return { ...previous, ...revision };
          }
          return {
            storageId: candidate.storageId,
            operation: action,
            sourceId,
            principalId: token,
            ...revision,
          };
        });
      }
      const plan: StorageReadbackPlan = {
        id: ++readbackPlanSequenceRef.current,
        message: options.message,
        previousRevisionId: options.previousRevisionId,
        principalId: token,
        loadedPages: Math.max(1, inventoryPagesCountRef.current),
        action: options.action,
        storageId: options.storageId,
        sourceId: options.sourceId,
        candidate: options.candidate,
      };
      readbackPlanRef.current = plan;
      appliedReadbackRef.current = null;
      announcedReadbackRef.current = null;
      setReadbackPlan(plan);
      readbackStart();
    },
    [readbackStart, token],
  );

  const markReadbackExitComplete = useCallback(() => {
    readbackExitCompleteMark();
  }, [readbackExitCompleteMark]);

  const resetReadbackState = useCallback(() => {
    setReadbackPlan(null);
    readbackPlanRef.current = null;
    announcedReadbackRef.current = null;
    appliedReadbackRef.current = null;
    setSavedPlacement(null);
    setUpdatedRow(null);
    readbackReset();
  }, [readbackReset]);
  useEffect(() => resetReadbackState, [resetReadbackState, token]);

  const readbackActive =
    inventoryReadback.exitComplete &&
    (inventoryReadback.phase === "reading" ||
      inventoryReadback.phase === "failed") &&
    readbackPlan !== null;
  const readbackFailed = readbackActive && inventoryReadback.phase === "failed";
  const revealWaiting = readbackActive && inventoryReadback.showWaiting;

  useEffect(() => {
    if (!inventoryReadback.exitComplete || readbackPlan === null) return;
    if (announcedReadbackRef.current === readbackPlan.id) return;
    announcedReadbackRef.current = readbackPlan.id;
    showStorageToast(readbackPlan.message);
  }, [inventoryReadback.exitComplete, readbackPlan, showStorageToast]);

  useLayoutEffect(() => {
    if (
      !inventoryReadback.exitComplete ||
      inventoryReadback.phase !== "done" ||
      inventoryReadback.result === null ||
      readbackPlan === null
    ) {
      return;
    }
    const result = inventoryReadback.result;
    if (appliedReadbackRef.current === result) return;
    appliedReadbackRef.current = result;
    queryClient.setQueryData([STORAGE_INVENTORY_QUERY_KEY, token], {
      pages: result.pages,
      pageParams: result.pages.map((_, index) =>
        index === 0 ? null : (result.pages[index - 1]?.nextAfter ?? null),
      ),
    });
    setSettledInventory(result.merged);
    const plan = readbackPlan;
    const placement = savedPlacementRef.current;
    if (
      plan.action === "copy" &&
      result.sourceRemoved === true &&
      placement?.operation === "copy"
    ) {
      setSavedPlacement({ ...placement, sourceRemoved: true });
    }
    const row =
      plan.storageId === null
        ? undefined
        : toRowItem(result.merged).find((item) => item.id === plan.storageId);
    const matches =
      row !== undefined &&
      plan.candidate !== null &&
      storageRowMatchesCandidate(row, plan.candidate);
    if (!inventoryReadback.recovered && matches && plan.storageId !== null) {
      setUpdatedRow({ storageId: plan.storageId, principalId: token });
    } else {
      setUpdatedRow(null);
      if (!matches && plan.storageId !== null) {
        setSavedPlacement((previous) =>
          previous?.storageId === plan.storageId ? null : previous,
        );
      }
    }
    if (plan.storageId !== null && plan.action !== "lifecycle") {
      const targetId = plan.storageId;
      window.requestAnimationFrame(() => {
        const target = document.getElementById(`mf-view-storage-${targetId}`);
        if (target !== null) {
          locateInventoryRow(target.closest("[data-storage-row]"), target);
        } else {
          const first = document.querySelector<HTMLElement>(
            "[id^='mf-view-storage-']",
          );
          focusAvailableEntry([first?.id, "mf-add-storage-button"]);
        }
      });
    }
  }, [
    inventoryReadback.exitComplete,
    inventoryReadback.phase,
    inventoryReadback.recovered,
    inventoryReadback.result,
    queryClient,
    readbackPlan,
    setSettledInventory,
    token,
  ]);

  useEffect(() => {
    const revealedRowId =
      updatedRow !== null && updatedRow.principalId === token
        ? updatedRow.storageId
        : null;
    if (revealedRowId === null) return undefined;
    const timer = window.setTimeout(
      () => setUpdatedRow(null),
      INVENTORY_HIGHLIGHT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [token, updatedRow]);

  const revealedRowId =
    updatedRow !== null && updatedRow.principalId === token
      ? updatedRow.storageId
      : null;
  const inventoryRows = useCallback(
    (shownInventory: StorageInventoryModel | null) => {
      if (shownInventory === null) return [];
      const base = toRowItem(shownInventory);
      const placement =
        savedPlacement !== null &&
        savedPlacement.principalId === token &&
        shownInventory.active !== null &&
        (savedPlacement.revisionSequence !== null &&
        shownInventory.active.revisionSequence !== null
          ? shownInventory.active.revisionSequence >=
            savedPlacement.revisionSequence
          : shownInventory.active.revisionId === savedPlacement.revisionId)
          ? savedPlacement
          : null;
      if (placement === null || placement.operation === "edit") return base;
      const target = base.find((item) => item.id === placement.storageId);
      if (target === undefined) return base;
      const rest = base.filter((item) => item !== target);
      if (placement.operation === "add") return [target, ...rest];
      const sourceIndex = rest.findIndex(
        (item) => item.id === placement.sourceId,
      );
      if (sourceIndex < 0) {
        if (placement.sourceRemoved === true) return base;
        return [...rest, target];
      }
      return [
        ...rest.slice(0, sourceIndex + 1),
        target,
        ...rest.slice(sourceIndex + 1),
      ];
    },
    [savedPlacement, token],
  );

  return {
    beginStorageReadback,
    markReadbackExitComplete,
    readbackRetry,
    readbackActive,
    readbackFailed,
    revealWaiting,
    blockInteractions: inventoryReadback.blockInteractions,
    revealedRowId,
    inventoryRows,
  };
}

export type StorageCommandReadback = Pick<
  ReturnType<typeof useStorageInventoryReadback>,
  "beginStorageReadback" | "markReadbackExitComplete"
>;
