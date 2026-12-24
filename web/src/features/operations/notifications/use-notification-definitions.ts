import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import type { NotificationDefinitionsRead } from "../../../shared/api/notification-api";
import type { NotificationDefinitionsPage } from "../../../entities/operations/notification";
import { ApiReadError } from "../../../shared/api/api-errors";
import { authStore } from "../../../shared/api/auth-store";
import {
  mergeNotificationDefinitionReads,
  notificationDefinitionPagesShareActive,
  notificationListQueryKey,
  notificationListQueryOptions,
} from "./notification-query";
import { notificationTabRead } from "./notification-tab-entry";
import { useLastSuccessfulRead } from "./notification-card";

/** Load and rebuild the browsed definition range from one Active. */
export function useNotificationDefinitions(token: string | null) {
  const location = useLocation();
  const queryClient = useQueryClient();
  const definitionsOptions = notificationListQueryOptions(token);
  const [prepared] = useState(
    () =>
      notificationTabRead(
        location.state,
        location.pathname,
        authStore.getGeneration(),
      )?.epoch === null &&
      queryClient.getQueryState(definitionsOptions.queryKey) !== undefined,
  );
  const query = useInfiniteQuery({
    ...definitionsOptions,
    refetchOnMount: prepared ? false : definitionsOptions.refetchOnMount,
    retryOnMount: !prepared,
  });
  const readPages: readonly NotificationDefinitionsRead[] = useMemo(
    () => query.data?.pages ?? [],
    [query.data],
  );
  const firstRead = readPages[0];
  const pageModels = useMemo(
    () => readPages.flatMap((read) => (read.ok ? [read.model] : [])),
    [readPages],
  );
  const pagesConsistent = useMemo(
    () => notificationDefinitionPagesShareActive(pageModels),
    [pageModels],
  );
  const queryReadFailed = query.isError && !query.isFetchNextPageError;
  const livePage: NotificationDefinitionsPage | null = useMemo(
    () =>
      !queryReadFailed && pagesConsistent
        ? mergeNotificationDefinitionReads(readPages)
        : null,
    [pagesConsistent, queryReadFailed, readPages],
  );
  const retainedPage = useLastSuccessfulRead(livePage);
  const [settledPage, setSettledPage] =
    useState<NotificationDefinitionsPage | null>(null);
  const [rebuildingPages, setRebuildingPages] = useState(false);
  const [rebuildFailed, setRebuildFailed] = useState(false);
  const rebuildTarget = useRef(0);
  const rebuildRun = useRef(0);
  const rebuildInventory = useCallback(async () => {
    const target = Math.max(1, rebuildTarget.current);
    const run = ++rebuildRun.current;
    setRebuildingPages(true);
    setRebuildFailed(false);
    const queryKey = [notificationListQueryKey, token];
    await queryClient.resetQueries({ queryKey, exact: true });
    if (rebuildRun.current !== run) return;
    let pages =
      queryClient.getQueryData<{
        readonly pages?: readonly NotificationDefinitionsRead[];
      }>(queryKey)?.pages ?? [];
    if (pages.length === 0) {
      setRebuildFailed(true);
      return;
    }
    while (pages.length < target) {
      if (rebuildRun.current !== run) return;
      const result = await query.fetchNextPage();
      if (rebuildRun.current !== run) return;
      if (result.isError === true) {
        setRebuildFailed(true);
        return;
      }
      const next = result.data?.pages ?? [];
      if (next.length <= pages.length) {
        setRebuildFailed(true);
        return;
      }
      pages = next;
      if (result.hasNextPage !== true) break;
    }
  }, [query, queryClient, token]);
  useEffect(() => {
    if (readPages.length === 0 || queryReadFailed) return;
    if (!pagesConsistent) {
      rebuildTarget.current = Math.max(
        rebuildTarget.current,
        Math.max(1, readPages.length),
      );
      // eslint-disable-next-line react-hooks/set-state-in-effect -- The changed Active starts the bounded rebuild handoff.
      if (!rebuildingPages) void rebuildInventory();
      return;
    }
    if (rebuildingPages) {
      if (rebuildFailed) return;
      if (
        readPages.length >= rebuildTarget.current ||
        livePage?.hasMore !== true
      ) {
        setSettledPage(livePage);
        setRebuildingPages(false);
        rebuildTarget.current = 0;
      }
      return;
    }
    if (livePage !== null) {
      setSettledPage(livePage);
    }
  }, [
    livePage,
    pagesConsistent,
    queryReadFailed,
    readPages.length,
    rebuildingPages,
    rebuildFailed,
    rebuildInventory,
  ]);
  const rebuildingActive =
    rebuildingPages || (readPages.length > 0 && !pagesConsistent);
  const authorityError =
    query.error instanceof ApiReadError &&
    (query.error.category === "unauthorized" ||
      query.error.category === "forbidden");

  const { refetch } = query;
  const readInventory = useCallback(async () => {
    try {
      const refreshed = await refetch();
      if (refreshed.isError === true) return null;
      return mergeNotificationDefinitionReads(refreshed.data?.pages ?? []);
    } catch {
      return null;
    }
  }, [refetch]);

  const continueInventory = () => {
    if (rebuildFailed) {
      void rebuildInventory();
      return;
    }
    if (query.isFetchingNextPage) return;
    void query.fetchNextPage();
  };

  return {
    query,
    firstRead,
    displayedPage: retainedPage ?? settledPage,
    livePage,
    settledPage,
    rebuildingActive,
    rebuildFailed,
    authorityError,
    readInventory,
    continueInventory,
  };
}
