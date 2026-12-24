import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "@tanstack/react-router";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthGeneration } from "../../shared/api/auth-context";
import { ApiReadError } from "../../shared/api/api-errors";
import type {
  StorageInventoryModel,
  StorageLocation,
} from "../../entities/storage/storage-management";
import {
  isFreshSidebarRead,
  sidebarReadId,
} from "../../shared/navigation/sidebar-entry-read";
import {
  STORAGE_INVENTORY_QUERY_KEY,
  mergeStorageInventoryPages,
  storageInventoryPagesShareActive,
  storageInventoryQueryOptions,
} from "./storage-management-query";

export interface StorageRowItem {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly enabled: boolean;
  readonly readOnly: boolean;
  readonly location: StorageLocation;
}

export function toRowItem(
  inventory: StorageInventoryModel,
): readonly StorageRowItem[] {
  return inventory.items.map((item) => ({
    id: item.id,
    name: item.name,
    type: item.type,
    enabled: item.enabled,
    readOnly: item.readOnly,
    location: item.location,
  }));
}

export interface RetainedStoragePage {
  readonly principalId: string;
  readonly inventory: StorageInventoryModel;
}

export function useStorageInventory(token: string | null) {
  const queryClient = useQueryClient();
  // A stable explicit reread entry for callbacks created before the inventory
  // query itself; it always calls the current query's own refetch.
  const inventoryRefetchRef = useRef<
    () => Promise<{
      readonly data?: {
        readonly pages: readonly StorageInventoryModel[];
      };
      readonly isError: boolean;
    }>
  >(() => Promise.resolve({ isError: false }));
  const refetchInventory = useCallback(() => inventoryRefetchRef.current(), []);
  // The Web workspace appends the complete Active object set one bounded batch
  // at a time. The principal is the only cache identity; each batch continues
  // from the stable cursor its predecessor returned.
  const generation = useAuthGeneration();
  const entryRead = useLocation({
    select: ({ pathname, state }) => sidebarReadId(state, pathname, generation),
  });
  const options = storageInventoryQueryOptions(token);
  const [prepared] = useState(
    () =>
      entryRead !== null &&
      isFreshSidebarRead(queryClient.getQueryState(options.queryKey)),
  );
  const inventoryQuery = useInfiniteQuery({
    ...options,
    refetchOnMount: !prepared,
    retryOnMount: !prepared,
  });
  const inventoryPages = useMemo(
    () => inventoryQuery.data?.pages ?? [],
    [inventoryQuery.data],
  );
  const inventory = useMemo(
    () => mergeStorageInventoryPages(inventoryPages),
    [inventoryPages],
  );
  const inventoryFetchNextPage = inventoryQuery.fetchNextPage;
  const inventoryFetchNextRef = useRef(inventoryFetchNextPage);
  const inventoryRefetch = inventoryQuery.refetch;
  useEffect(() => {
    inventoryFetchNextRef.current = inventoryFetchNextPage;
    inventoryRefetchRef.current = () =>
      inventoryRefetch({ cancelRefetch: true });
  });
  // Slice52 RO-3: the content-shaped panel is mounted only when the inventory
  // read is genuinely slow; a fast or cached return presents the workspace
  // directly without the panel flashing in and out.
  const inventoryWaitScope = `storage:${token ?? ""}`;
  // The main list read is the page's authority read; a batch this page is
  // already appending has its own continuation recovery. Both stay in the
  // list area instead of taking over the page, and one main-read retry that
  // starts without retained data keeps its failure and button until the read
  // settles. Authentication and permission failures still go to the shared
  // authority boundary.
  const inventoryQueryError = inventoryQuery.isError
    ? inventoryQuery.error
    : null;
  const inventoryAuthorityError =
    inventoryQueryError instanceof ApiReadError &&
    (inventoryQueryError.category === "unauthorized" ||
      inventoryQueryError.category === "forbidden");
  const liveInventoryReadFailure =
    inventoryQueryError !== null &&
    !inventoryQuery.isFetchNextPageError &&
    !inventoryAuthorityError;
  const [heldInventoryReadFailure, setHeldInventoryReadFailure] = useState<
    string | null
  >(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- The read result is the external transition that keeps or clears the list failure state.
    if (token === null) setHeldInventoryReadFailure(null);
    else if (liveInventoryReadFailure) setHeldInventoryReadFailure(token);
    else if (inventoryQuery.isSuccess) setHeldInventoryReadFailure(null);
  }, [inventoryQuery.isSuccess, liveInventoryReadFailure, token]);
  const inventoryPending =
    inventoryQuery.data === undefined &&
    !inventoryQuery.isError &&
    !liveInventoryReadFailure &&
    !(token !== null && heldInventoryReadFailure === token);
  const boundaryQuery =
    inventoryQueryError !== null && !inventoryAuthorityError
      ? { ...inventoryQuery, isError: false }
      : inventoryQuery;
  // A publish between two batch reads changes the immutable Active identity.
  // Those rows must never be stitched into one list: keep the last settled
  // list visible while restarting from the first cursor and rebuilding the
  // browsed range. The whole list is replaced only once every rebuilt batch
  // belongs to one Active again. A change during the rebuild restarts it.
  const inventoryPagesConsistent =
    inventoryPages.length === 0 ||
    storageInventoryPagesShareActive(inventoryPages);
  const [settledInventory, setSettledInventory] =
    useState<StorageInventoryModel | null>(null);
  const [rebuildingInventory, setRebuildingInventory] = useState(false);
  const [rebuildFailed, setRebuildFailed] = useState(false);
  const inventoryRebuildTargetRef = useRef(0);
  const inventoryRebuildRunRef = useRef(0);
  const rebuildInventory = useCallback(async () => {
    if (token === null) return;
    const target = inventoryRebuildTargetRef.current;
    const run = ++inventoryRebuildRunRef.current;
    setRebuildingInventory(true);
    setRebuildFailed(false);
    const queryKey = [STORAGE_INVENTORY_QUERY_KEY, token];
    await queryClient.resetQueries({ queryKey, exact: true });
    if (inventoryRebuildRunRef.current !== run) return;
    const currentPages = () =>
      queryClient.getQueryData<{
        readonly pages?: readonly StorageInventoryModel[];
      }>(queryKey)?.pages ?? [];
    let pages = currentPages();
    if (pages.length === 0) {
      setRebuildFailed(true);
      return;
    }
    while (pages.length < target) {
      if (inventoryRebuildRunRef.current !== run) return;
      const result = await inventoryFetchNextRef.current();
      if (inventoryRebuildRunRef.current !== run) return;
      if (result.isError === true) {
        setRebuildFailed(true);
        return;
      }
      const nextPages = result.data?.pages ?? [];
      // Advance only a successful, real batch. A repeated cursor or a failed
      // read ends this attempt and exposes the retry entry for this stage.
      if (nextPages.length <= pages.length) break;
      pages = nextPages;
      if (result.hasNextPage !== true) break;
    }
  }, [queryClient, token]);
  useEffect(() => {
    if (token === null || inventoryPages.length === 0) return;
    if (!inventoryPagesConsistent) {
      inventoryRebuildTargetRef.current = Math.max(
        inventoryRebuildTargetRef.current,
        inventoryPages.length,
      );
      // eslint-disable-next-line react-hooks/set-state-in-effect -- A changed Active starts the visible rebuild handoff.
      void rebuildInventory();
      return;
    }
    if (rebuildingInventory) {
      if (rebuildFailed) return;
      if (
        inventoryPages.length >= inventoryRebuildTargetRef.current ||
        inventory?.hasMore !== true
      ) {
        setSettledInventory(inventory);
        setRebuildingInventory(false);
        inventoryRebuildTargetRef.current = 0;
      }
      return;
    }
    setSettledInventory(inventory);
  }, [
    inventory,
    inventoryPages.length,
    inventoryPagesConsistent,
    queryClient,
    rebuildFailed,
    rebuildInventory,
    rebuildingInventory,
    token,
  ]);
  const liveInventory = inventoryPagesConsistent ? inventory : null;
  const retainedInventory =
    rebuildingInventory || liveInventory === null
      ? settledInventory
      : liveInventory;
  const captureInventoryPage = useCallback(
    (principalId: string) =>
      retainedInventory === null
        ? null
        : { principalId, inventory: retainedInventory },
    [retainedInventory],
  );
  const refreshInventoryAuthority = useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: [STORAGE_INVENTORY_QUERY_KEY],
      }),
    [queryClient],
  );

  const continueInventory = () => {
    if (rebuildFailed) {
      void rebuildInventory();
      return;
    }
    if (inventoryQuery.isFetchingNextPage) return;
    void inventoryFetchNextRef.current();
  };

  return {
    inventory,
    retainedInventory,
    boundaryQuery,
    pending: inventoryPending,
    waitScope: inventoryWaitScope,
    readFailed:
      liveInventoryReadFailure ||
      (token !== null && heldInventoryReadFailure === token),
    rebuilding: rebuildingInventory,
    rebuildFailed,
    pagesLoaded: inventoryPages.length,
    isFetching: inventoryQuery.isFetching,
    isError: inventoryQuery.isError,
    isFetchingNextPage: inventoryQuery.isFetchingNextPage,
    isFetchNextPageError: inventoryQuery.isFetchNextPageError,
    refetchInventory,
    refreshInventoryAuthority,
    captureInventoryPage,
    continueInventory,
    setSettledInventory,
  };
}
