import { infiniteQueryOptions } from "@tanstack/react-query";
import { fetchStorageInventory } from "../../shared/api/storage-management-api";
import type { StorageInventoryModel } from "../../entities/storage/storage-management";
/** Query key for the bounded exact-Active Storage inventory read. */
export const STORAGE_INVENTORY_QUERY_KEY =
  "storage-management-inventory" as const;

/**
 * The workspace reads the complete Active object set one bounded batch at a
 * time. The first batch starts at the first stable ID; each following batch
 * continues from the cursor the server returned, and a last batch ends the
 * walk. No provider `family` filter is ever sent from this surface.
 */
export function storageInventoryQueryOptions(token: string | null) {
  return infiniteQueryOptions({
    // The principal is part of the cache identity, so one account's retained
    // batches can never be presented as another account's current inventory.
    queryKey: [STORAGE_INVENTORY_QUERY_KEY, token] as const,
    queryFn: ({ pageParam }) =>
      fetchStorageInventory(token, { after: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) =>
      last.available && last.hasMore && last.nextAfter !== null
        ? last.nextAfter
        : null,
    enabled: token !== null,
    retry: false,
  });
}

/**
 * Merge the batches already read into one inventory view for the exact same
 * Active. Rows keep the server order and an ID appears once, even if a
 * concurrent publish made a boundary overlap. The first batch owns the
 * inventory's authority and setup facts; the last batch owns continuation.
 */
export function mergeStorageInventoryPages(
  pages: readonly StorageInventoryModel[],
): StorageInventoryModel | null {
  const first = pages[0];
  if (first === undefined) return null;
  const seen = new Set<string>();
  const items = pages
    .flatMap((page) => page.items)
    .filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  const last = pages[pages.length - 1] ?? first;
  return {
    ...first,
    items,
    returned: items.length,
    truncated: false,
    hasMore: last.hasMore,
    nextAfter: last.nextAfter,
  };
}

/**
 * Whether every read batch still belongs to the same immutable Active. A
 * publish between two batch reads changes the revision identity, and those
 * rows must not be stitched into one list.
 */
export function storageInventoryPagesShareActive(
  pages: readonly StorageInventoryModel[],
): boolean {
  const first = pages[0];
  if (first === undefined) return true;
  return pages.every(
    (page) => page.active?.revisionId === first.active?.revisionId,
  );
}
