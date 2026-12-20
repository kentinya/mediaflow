import { useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { SIDEBAR_READ_FRESH_MS } from "../../shared/navigation/sidebar-entry-read";
import { useWorkspaceTabSwitch } from "../../shared/ui/use-workspace-tab-switch";
import type {
  filesDirectoryQueryOptions,
  PageRead,
} from "./files-directory-query";

export function useLibraryDirectory<T extends PageRead>(
  libraryId: string,
  path: string,
  invalidPath: boolean,
  enabled: boolean,
  sidebarPrepared: boolean,
  directoryOptions: (
    libraryId: string,
    path: string,
    ready: boolean,
  ) => ReturnType<typeof filesDirectoryQueryOptions<T>>,
  ready: boolean,
) {
  const client = useQueryClient();
  const transition = useWorkspaceTabSwitch(enabled);
  const [preparedLocation, setPreparedLocation] = useState<{
    key: string;
    error: Error | null;
  } | null>(null);
  const location = JSON.stringify([libraryId, path]);
  const prepared = preparedLocation?.key === location ? preparedLocation : null;
  const options = directoryOptions(libraryId, path, ready);
  const query = useInfiniteQuery({
    ...options,
    // A key change can refetch even when refetchOnMount is false.
    staleTime: prepared === null ? undefined : SIDEBAR_READ_FRESH_MS,
    enabled:
      options.enabled === true &&
      ((query: { state: { error: Error | null } }) =>
        prepared?.error == null || query.state.error !== prepared.error),
    refetchOnMount: !sidebarPrepared && prepared === null,
    retryOnMount: !sidebarPrepared && prepared === null,
  });

  function open(id: string, nextPath: string, commit: () => void) {
    const target = JSON.stringify([id, nextPath]);
    const targetOptions = directoryOptions(id, nextPath, true);
    const cached = client.getQueryState(targetOptions.queryKey);
    const needsRead =
      enabled &&
      id !== "" &&
      (invalidPath || target !== location) &&
      (cached?.status !== "success" ||
        cached.isInvalidated ||
        !cached.data?.pages[0]?.ok);
    transition.switchTo(
      target,
      needsRead ? () => client.fetchInfiniteQuery(targetOptions) : undefined,
      async () => {
        setPreparedLocation(
          needsRead
            ? {
                key: target,
                error:
                  client.getQueryState(targetOptions.queryKey)?.error ?? null,
              }
            : null,
        );
        commit();
      },
    );
  }

  return {
    query,
    open,
    cancel: transition.cancel,
    clearPreparedRead: () => setPreparedLocation(null),
    pending: transition.pending,
    waiting: transition.waiting,
  };
}
