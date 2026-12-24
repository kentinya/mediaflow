import { useEffect, useRef, useState } from "react";
import type { StorageInventoryModel } from "../../entities/storage/storage-management";

interface StorageOpeningStatus {
  readonly openingKey: string | null;
  readonly openingMissing: boolean;
}

export function useMissingStorageOpening(
  token: string | null,
  retainedInventory: StorageInventoryModel | null,
  commandHeldInventory: StorageInventoryModel | null,
  {
    openingKey: viewOpeningKey,
    openingMissing: viewOpeningMissing,
  }: StorageOpeningStatus,
  {
    openingKey: drawerOpeningKey,
    openingMissing: drawerOpeningMissing,
  }: StorageOpeningStatus,
  refetchInventory: () => Promise<unknown>,
) {
  const [missingOpeningHold, setMissingOpeningHold] = useState<{
    readonly principalId: string;
    readonly key: string;
    readonly inventory: StorageInventoryModel;
  } | null>(null);
  const missingOpeningStartedRef = useRef<string | null>(null);
  const shownInventoryRef = useRef<StorageInventoryModel | null>(null);

  const heldInventory =
    commandHeldInventory ??
    (missingOpeningHold?.principalId === token
      ? missingOpeningHold.inventory
      : null);
  const shownInventory = heldInventory ?? retainedInventory;

  useEffect(() => {
    shownInventoryRef.current = shownInventory;
  }, [shownInventory]);
  // The missing View/Edit/Copy failure mark starts one list reread at its
  // appearance; the old list stays held until that card finishes leaving.
  useEffect(() => {
    const drawerKey = drawerOpeningMissing ? drawerOpeningKey : null;
    const key = (viewOpeningMissing ? viewOpeningKey : null) ?? drawerKey;
    if (
      token === null ||
      key === null ||
      missingOpeningStartedRef.current === key
    )
      return;
    missingOpeningStartedRef.current = key;
    const snapshot = shownInventoryRef.current;
    if (snapshot !== null) {
      setMissingOpeningHold({
        principalId: token,
        key,
        inventory: snapshot,
      });
    }
    void refetchInventory();
  }, [
    drawerOpeningKey,
    drawerOpeningMissing,
    refetchInventory,
    token,
    viewOpeningKey,
    viewOpeningMissing,
  ]);
  // Release the held list only after the failed card has finished exiting.
  useEffect(() => {
    if (missingOpeningHold === null) return;
    if (missingOpeningHold.key.startsWith("view:")) {
      if (viewOpeningKey !== missingOpeningHold.key) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- The View exit completion releases its held list.
        setMissingOpeningHold(null);
      }
      return;
    }
    if (drawerOpeningKey !== missingOpeningHold.key) {
      setMissingOpeningHold(null);
    }
  }, [drawerOpeningKey, missingOpeningHold, viewOpeningKey]);

  return { heldInventory, shownInventory };
}
