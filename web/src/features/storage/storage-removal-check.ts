import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  fetchStorageAuthority,
  fetchStorageEdit,
  type StorageSaveAuthority,
} from "../../shared/api/api-client";
import { authStore } from "../../shared/api/auth-store";
import { STORAGE_INVENTORY_QUERY_KEY } from "./storage-management-query";

export function sameSaveAuthority(
  left: StorageSaveAuthority,
  right: StorageSaveAuthority,
): boolean {
  return (
    left.expectedRevisionId === right.expectedRevisionId &&
    left.expectedVersion === right.expectedVersion &&
    left.expectedDigest === right.expectedDigest
  );
}

interface RemovalIntent {
  readonly principalId: string;
  readonly storageId: string;
  readonly name: string;
  readonly submittedAuthority: StorageSaveAuthority;
}

function removalKey(principalId: string, storageId: string): string {
  return `${principalId}:remove:${storageId}`;
}

async function confirmRemoval(
  intent: RemovalIntent,
  stillAuthorized: () => boolean,
): Promise<boolean> {
  const before = await fetchStorageAuthority(intent.principalId);
  if (!before.ok || !stillAuthorized()) return false;
  const target = await fetchStorageEdit(intent.principalId, intent.storageId);
  if (!stillAuthorized()) return false;
  const after = await fetchStorageAuthority(intent.principalId);
  return (
    !target.ok &&
    target.code === "storage_not_found" &&
    after.ok &&
    sameSaveAuthority(before.model, after.model) &&
    !sameSaveAuthority(intent.submittedAuthority, after.model)
  );
}

export function useStorageRemovalCheck(
  principalId: string | null,
  refreshInventory: () => Promise<void>,
  onVerified: (name: string) => void,
) {
  const queryClient = useQueryClient();
  const pending = useRef(new Map<string, RemovalIntent>());
  const inFlight = useRef(new Set<string>());
  const [entries, setEntries] = useState<
    readonly { readonly intent: RemovalIntent; readonly unresolved: boolean }[]
  >([]);

  const verify = useCallback(
    async (
      intent: RemovalIntent,
      initial?: (confirmed: boolean) => Promise<void>,
    ) => {
      const key = removalKey(intent.principalId, intent.storageId);
      if (inFlight.current.has(key)) return;
      const generation = authStore.getGeneration();
      const stillAuthorized = () =>
        authStore.getToken() === intent.principalId &&
        authStore.getGeneration() === generation;
      if (!stillAuthorized()) return;

      inFlight.current.add(key);
      try {
        const confirmed = await confirmRemoval(intent, stillAuthorized);
        if (!stillAuthorized()) return;
        if (confirmed) {
          pending.current.delete(key);
          setEntries((entries) =>
            entries.filter((entry) => entry.intent !== intent),
          );
        } else if (initial !== undefined) {
          setEntries((entries) =>
            entries.map((entry) =>
              entry.intent === intent ? { intent, unresolved: true } : entry,
            ),
          );
        }
        if (initial !== undefined) {
          // The operation's own list readback isn't a new recovery trigger.
          await initial(confirmed);
        } else if (confirmed) {
          onVerified(intent.name);
          await refreshInventory();
        }
      } finally {
        inFlight.current.delete(key);
      }
    },
    [onVerified, refreshInventory],
  );

  useEffect(() => {
    if (principalId === null) return;
    const retry = () => {
      for (const intent of pending.current.values()) {
        if (intent.principalId === principalId) void verify(intent);
      }
    };
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "success" &&
        !event.action.manual &&
        event.query.queryKey[0] === STORAGE_INVENTORY_QUERY_KEY &&
        event.query.queryKey[1] === principalId &&
        event.query.getObserversCount() > 0
      ) {
        retry();
      }
    });
    window.addEventListener("online", retry);
    return () => {
      unsubscribe();
      window.removeEventListener("online", retry);
    };
  }, [principalId, queryClient, verify]);

  const startRemovalCheck = useCallback(
    (
      intent: RemovalIntent,
      onSettled: (confirmed: boolean) => Promise<void>,
    ) => {
      pending.current.set(
        removalKey(intent.principalId, intent.storageId),
        intent,
      );
      setEntries((entries) => [...entries, { intent, unresolved: false }]);
      void verify(intent, onSettled);
    },
    [verify],
  );
  const hasPendingRemoval = useCallback(
    (account: string, storageId: string) =>
      pending.current.has(removalKey(account, storageId)),
    [],
  );

  return { entries, startRemovalCheck, hasPendingRemoval };
}
