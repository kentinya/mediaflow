/**
 * In-memory return snapshot for the delivery inventory of one browser history
 * entry. A full page load naturally starts with an empty map; account/session
 * generation and the history entry identity keep other visits isolated.
 */
import { registerPrincipalSessionDataCleaner } from "../../shared/auth/principal-session-data";
import type { NotificationDeliveryModel } from "../../entities/operations/notification";
import type { ScrollAnchor } from "../../shared/navigation/scroll-anchor";

export interface DeliveryReturnCollection {
  readonly items: readonly NotificationDeliveryModel[];
  readonly nextCursor: string | null;
  readonly batches: number;
}

export interface DeliveryReturnSnapshot {
  readonly subject: string;
  readonly items: readonly NotificationDeliveryModel[];
  readonly nextCursor: string | null;
  readonly batches: number;
  readonly scrollY: number;
  readonly anchor: ScrollAnchor | null;
}

const snapshots = new Map<string, DeliveryReturnSnapshot>();
registerPrincipalSessionDataCleaner(() => snapshots.clear());

function keyOf(
  token: string | null,
  generation: number,
  historyEntryKey: string | null,
): string | null {
  if (token === null || historyEntryKey === null) return null;
  return `${token}|${generation}|${historyEntryKey}`;
}

export function readDeliveryReturnSnapshot(
  token: string | null,
  generation: number,
  historyEntryKey: string | null,
): DeliveryReturnSnapshot | null {
  const key = keyOf(token, generation, historyEntryKey);
  return key === null ? null : (snapshots.get(key) ?? null);
}

export function writeDeliveryReturnSnapshot(
  token: string | null,
  generation: number,
  historyEntryKey: string | null,
  collection: DeliveryReturnCollection,
  subject: string,
  scrollY: number,
  anchor: ScrollAnchor | null = null,
): void {
  const key = keyOf(token, generation, historyEntryKey);
  if (key === null || collection.batches <= 0) return;
  snapshots.set(key, {
    subject,
    items: collection.items,
    nextCursor: collection.nextCursor,
    batches: collection.batches,
    scrollY,
    anchor,
  });
}
