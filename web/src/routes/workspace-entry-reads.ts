import type { QueryClient } from "@tanstack/react-query";
import { isRulesPolicyFamily } from "../entities/rules/rules-workspace";
import type { WorkspaceReloadPresentation } from "../shared/ui/workspace-reload";
import type { PrepareWorkspaceDestination } from "../shared/navigation/prepared-entry";
import { notificationTabEntryState } from "../features/operations/notifications/notification-tab-entry";
import {
  RUN_PAGE_LIMIT,
  runInventoryRangeOptions,
} from "../features/operations/tasks/run-query";
import { notificationListQueryOptions } from "../features/operations/notifications/notification-query";
import {
  nextSidebarReadId,
  SIDEBAR_READ_FRESH_MS,
} from "../shared/navigation/sidebar-entry-read";
import { authStore } from "../shared/api/auth-store";
import {
  mediaLibraryFilesQueryOptions,
  mediaLibraryListQueryOptions,
} from "../features/library/media-library-query";
import { systemStatusQueryOptions } from "../features/library/system-status-query";
import { storageFilesQueryOptions } from "../features/library/storage-files-query";
import { rulesSidebarReadOptions } from "../features/rules/rules-inventory-data";
import { automationDefinitionRangeOptions } from "../features/operations/automation/automation-query";
import { storageInventoryQueryOptions } from "../features/storage/storage-management-query";
import {
  configurationStatusOptions,
  engineSettingsOptions,
  hasHealthyConfiguration,
} from "../features/configuration/settings-queries";

/** Choose the existing destination query; the shell only runs the handoff. */
export function workspaceEntryRead(
  client: QueryClient,
  token: string | null,
  generation: number,
  path: string,
): ReturnType<PrepareWorkspaceDestination> {
  if (token === null) return undefined;
  if (path === "/medialib/files") {
    return {
      entryState: {
        sidebarRead: { path, generation, id: nextSidebarReadId() },
      },
      read: async () => {
        const { items } = await client.fetchQuery({
          ...mediaLibraryListQueryOptions(token),
          staleTime: SIDEBAR_READ_FRESH_MS,
        });
        const firstLibrary = items[0];
        if (
          firstLibrary === undefined ||
          authStore.getGeneration() !== generation
        )
          return;
        await client.fetchInfiniteQuery({
          ...mediaLibraryFilesQueryOptions(
            token,
            { mediaLibraryId: firstLibrary.id, path: "" },
            true,
          ),
          staleTime: SIDEBAR_READ_FRESH_MS,
        });
      },
    };
  }
  if (path === "/resourcelib/files") {
    return {
      entryState: {
        sidebarRead: { path, generation, id: nextSidebarReadId() },
      },
      read: async () => {
        const status = await client.fetchQuery({
          ...systemStatusQueryOptions(token),
          staleTime: SIDEBAR_READ_FRESH_MS,
        });
        const firstLibrary = status.resourceLibraries.find(
          (library) => library.enabled,
        );
        if (
          !status.configurationActive ||
          firstLibrary === undefined ||
          authStore.getGeneration() !== generation
        )
          return;
        await client.fetchInfiniteQuery({
          ...storageFilesQueryOptions(
            token,
            { resourceLibraryId: firstLibrary.id, path: "" },
            true,
          ),
          staleTime: SIDEBAR_READ_FRESH_MS,
        });
      },
    };
  }
  if (path === "/configuration") {
    const status = configurationStatusOptions(token);
    const engine = engineSettingsOptions(token);
    const cached = client.getQueryData(status.queryKey);
    if (
      cached !== undefined &&
      (!hasHealthyConfiguration(cached) ||
        client.getQueryData(engine.queryKey) !== undefined)
    ) {
      return undefined;
    }
    return {
      read: async () => {
        if (hasHealthyConfiguration(await client.ensureQueryData(status))) {
          await client.ensureQueryData(engine);
        }
      },
    };
  }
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

/** Show the default workspace as one arrival; keep the frame for a deep view. */
export function workspaceReloadPresentation(
  pathname: string,
  search: Record<string, unknown>,
): WorkspaceReloadPresentation {
  const path = pathname.replace(/\/$/, "");
  if (path === "/rules")
    return isRulesPolicyFamily(search.section) ||
      search.recognitionEdit !== undefined ||
      search.view !== undefined
      ? "tab"
      : "page";
  if (path === "/operations/automation")
    return search.tab === "records" ? "tab" : "page";
  if (path === "/operations")
    return search.view === "attention" || search.run !== undefined
      ? "tab"
      : "page";
  if (path === "/configuration")
    return search.panel === undefined ? "page" : "tab";
  if (path === "/resourcelib/files")
    return search.organizeDiscovery !== undefined || search.run !== undefined
      ? "tab"
      : "page";
  return path === "/storage" ||
    path === "/operations/notifications" ||
    path === "/medialib/files"
    ? "page"
    : "tab";
}
