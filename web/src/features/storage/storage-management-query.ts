import { queryOptions } from "@tanstack/react-query";
import {
  fetchStorageInventory,
  type StorageInventoryQuery,
} from "../../shared/api/api-client";
/** Query key for the bounded exact-Active Storage inventory read. */
export const STORAGE_INVENTORY_QUERY_KEY =
  "storage-management-inventory" as const;

/**
 * The operator-visible inventory selection.
 *
 * The Web workspace browses the complete Active object set page by page; the
 * provider `family` filter stays an API-only contract and is never sent from
 * this surface. Only the stable ID cursor selects a bounded continuation.
 */
export interface StorageInventorySelection {
  /** Stable ID cursor for explicit continuation to the next bounded page. */
  readonly after: string | null;
}

export function storageInventoryQueryOptions(
  token: string | null,
  selection: StorageInventorySelection,
) {
  const request: StorageInventoryQuery = {
    after: selection.after,
  };
  return queryOptions({
    // The principal is part of the cache identity, so one account's retained
    // page can never be presented as another account's current inventory.
    queryKey: [STORAGE_INVENTORY_QUERY_KEY, token, selection] as const,
    queryFn: () => fetchStorageInventory(token, request),
    enabled: token !== null,
    retry: false,
    // The same account's previous page stays visible while a continuation
    // resolves, so paging never flashes an empty table. A cache entry from a
    // different principal is never adopted as placeholder data.
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[1] === token && token !== null
        ? previousData
        : undefined,
  });
}
