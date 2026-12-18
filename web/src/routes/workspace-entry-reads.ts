import type { QueryClient } from "@tanstack/react-query";
import type { PrepareWorkspaceDestination } from "../shared/navigation/prepared-entry";
import { notificationTabEntryState } from "../features/operations/notification-tab-entry";
import {
  RUN_PAGE_LIMIT,
  runInventoryRangeOptions,
} from "../features/operations/run-query";
import { notificationListQueryOptions } from "../features/operations/notification-query";
import { nextSidebarReadId } from "../shared/navigation/sidebar-entry-read";
import { rulesSidebarReadOptions } from "../features/rules/rules-inventory-data";
import { automationDefinitionRangeOptions } from "../features/operations/automation-query";
import { storageInventoryQueryOptions } from "../features/storage/storage-management-query";

/** Choose the existing destination query; the shell only runs the handoff. */
export function workspaceEntryRead(
  client: QueryClient,
  token: string | null,
  generation: number,
  path: string,
): ReturnType<PrepareWorkspaceDestination> {
  if (token === null) return undefined;
  if (
    path === "/rules" ||
    path === "/operations/automation" ||
    path === "/storage"
  ) {
    const id = nextSidebarReadId();
    const entryState = { sidebarRead: { path, generation, id } };
    if (path === "/rules") {
      return {
        entryState,
        read: () => client.fetchQuery(rulesSidebarReadOptions(token, id)),
      };
    }
    if (path === "/operations/automation") {
      return {
        entryState,
        read: () =>
          client.fetchInfiniteQuery(
            automationDefinitionRangeOptions(token, id),
          ),
      };
    }
    const options = storageInventoryQueryOptions(token);
    return client.getQueryData(options.queryKey) !== undefined
      ? undefined
      : { entryState, read: () => client.fetchInfiniteQuery(options) };
  }
  if (path === "/operations") {
    const options = runInventoryRangeOptions(token, {
      view: null,
      limit: RUN_PAGE_LIMIT,
      cursor: null,
    });
    return client.getQueryData(options.queryKey) !== undefined
      ? undefined
      : { read: () => client.fetchInfiniteQuery(options) };
  }
  if (path === "/operations/notifications") {
    const options = notificationListQueryOptions(token);
    return client.getQueryData(options.queryKey) !== undefined
      ? undefined
      : {
          read: () => client.fetchInfiniteQuery(options),
          entryState: notificationTabEntryState(path, generation, null),
        };
  }
  return undefined;
}
