import { useEffect, useMemo } from "react";
import { useAuthToken } from "../../shared/api/auth-context";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import {
  useExpiredSignIn,
  useNotificationFormSignIn,
} from "../../shared/auth/form-sign-in";
import { StorageDetailCard, useStorageDetailCard } from "./StorageDetailCard";
import { StorageEditCard } from "./StorageEditDrawer";
import {
  StorageInventoryHeader,
  StorageInventoryList,
} from "./StorageInventoryList";
import { StorageLifecycleCard } from "./StorageLifecycleCard";
import {
  WorkspaceToast,
  useWorkspaceToast,
} from "../../shared/ui/workspace-toast";
import { useMissingStorageOpening } from "./use-missing-storage-opening";
import { useStorageDrawer } from "./use-storage-drawer";
import { useStorageInventory } from "./use-storage-inventory";
import { useStorageInventoryReadback } from "./use-storage-inventory-readback";
import { useStorageLifecycle } from "./use-storage-lifecycle";

export function StorageManagementPage() {
  const token = useAuthToken();
  const inventory = useStorageInventory(token);
  const {
    toast,
    showToast: showStorageToast,
    clearToast: clearStorageToast,
  } = useWorkspaceToast();
  const readback = useStorageInventoryReadback(
    token,
    inventory,
    showStorageToast,
  );
  const signIn = {
    returnToSignIn: useNotificationFormSignIn(),
    expiredSignIn: useExpiredSignIn(),
  };
  const lifecycle = useStorageLifecycle(
    token,
    inventory,
    readback,
    showStorageToast,
    signIn,
  );
  const drawer = useStorageDrawer(
    token,
    inventory,
    readback,
    showStorageToast,
    signIn,
  );
  const view = useStorageDetailCard(token, inventory.refreshInventoryAuthority);
  const { heldInventory, shownInventory } = useMissingStorageOpening(
    token,
    inventory.retainedInventory,
    lifecycle.heldLifecyclePage?.inventory ??
      drawer.heldSavePage?.inventory ??
      null,
    view,
    drawer,
    inventory.refetchInventory,
  );
  const { inventoryRows } = readback;
  const rows = useMemo(
    () => inventoryRows(shownInventory),
    [inventoryRows, shownInventory],
  );
  const showInventoryReadFailure =
    inventory.readFailed && heldInventory === null && !inventory.rebuilding;

  const { abandonDrawerPreflight } = drawer;
  const { abandonLifecyclePreflight } = lifecycle;
  useEffect(() => {
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      abandonDrawerPreflight();
      abandonLifecyclePreflight();
    };
    document.addEventListener("keydown", cancelOnEscape);
    return () => document.removeEventListener("keydown", cancelOnEscape);
  }, [abandonDrawerPreflight, abandonLifecyclePreflight]);

  const beforeOpenDrawer = () => {
    abandonLifecyclePreflight();
    view.discard();
    clearStorageToast();
  };
  const beforeOpenLifecycle = () => {
    abandonDrawerPreflight();
    view.discard();
    clearStorageToast();
  };

  const storageReadbackBlocking = readback.blockInteractions;
  return (
    <div
      className="mf-files-page mf-storage-page"
      onClickCapture={
        storageReadbackBlocking
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
            }
          : undefined
      }
      onKeyDownCapture={
        storageReadbackBlocking
          ? (event) => {
              if (
                event.key === "Enter" ||
                event.key === " " ||
                event.key === "Spacebar"
              ) {
                event.preventDefault();
                event.stopPropagation();
              }
            }
          : undefined
      }
    >
      <AuthorizedReadBoundary
        query={inventory.boundaryQuery}
        unavailableTitle="存储管理不可用"
      >
        {({ isFetching, refresh }) => (
          <>
            <StorageInventoryHeader
              canManage={shownInventory?.canManage ?? false}
              available={shownInventory?.available ?? false}
              hideAdd={shownInventory === null && !showInventoryReadFailure}
              addDisabledReason={
                shownInventory === null && showInventoryReadFailure
                  ? "暂时无法读取存储清单，暂不能添加存储。"
                  : undefined
              }
              onAdd={() => drawer.openDrawer({ kind: "add" }, beforeOpenDrawer)}
            />
            {shownInventory?.available && lifecycle.cardProps !== null && (
              <StorageLifecycleCard {...lifecycle.cardProps} />
            )}
            <StorageInventoryList
              data={shownInventory}
              rows={rows}
              inventory={inventory}
              readback={readback}
              refreshing={isFetching}
              refresh={refresh}
              showInventoryReadFailure={showInventoryReadFailure}
              onView={(id) => {
                if (
                  shownInventory?.active == null ||
                  token === null ||
                  view.storageId === id
                )
                  return;
                clearStorageToast();
                abandonDrawerPreflight();
                abandonLifecyclePreflight();
                view.open(token, id, shownInventory.active);
              }}
              onEdit={(id) =>
                drawer.openDrawer(
                  { kind: "edit", storageId: id },
                  beforeOpenDrawer,
                )
              }
              onAction={(action, item, invoker) => {
                if (action === "copy") {
                  drawer.openDrawer({ kind: "copy", item }, beforeOpenDrawer);
                  return;
                }
                lifecycle.openLifecycleConfirmation(
                  action,
                  item,
                  invoker,
                  beforeOpenLifecycle,
                );
              }}
            />
            {shownInventory?.available && view.cardProps !== null && (
              <StorageDetailCard {...view.cardProps} />
            )}
            {shownInventory?.available && drawer.cardProps !== null && (
              <StorageEditCard {...drawer.cardProps} />
            )}
          </>
        )}
      </AuthorizedReadBoundary>
      {token !== null && <WorkspaceToast toast={toast} />}
    </div>
  );
}
