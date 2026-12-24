import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AutomationActiveConfigurationModel,
  AutomationDefinitionsPage,
} from "../../../entities/operations/automation";
import { ApiReadError } from "../../../shared/api/api-errors";
import {
  fetchAutomationDefinitions,
  type AutomationDefinitionsRead,
} from "../../../shared/api/automation-api";
import { authStore } from "../../../shared/api/auth-store";
import { useAuthorizedReadAuthorityRecovery } from "../../../shared/auth/AuthorizedReadBoundary";
import { historyEntryKeyFromState } from "../../../shared/navigation/history-entry";
import {
  beginUserScrollIntent,
  captureScrollAnchor,
  isDocumentScrollKeyboardEvent,
  isFocusNavigationKeyboardEvent,
  scheduleScrollAnchorRestore,
  userScrollHasMoved,
  userScrollIsActive,
  type ScrollAnchor,
  type UserScrollIntentState,
} from "../../../shared/navigation/scroll-anchor";
import {
  isFreshSidebarRead,
  sidebarReadId,
} from "../../../shared/navigation/sidebar-entry-read";
import { useNearListEnd } from "../../../shared/ui/use-near-list-end";
import type { AutomationTab } from "./AutomationInventory";
import { sameActiveConfiguration } from "./automation-active-configuration";
import {
  readAutomationListSnapshot as readStoredAutomationListSnapshot,
  writeAutomationListSnapshot,
} from "./automation-list-return";
import {
  automationListQueryKey,
  automationDefinitionRangeOptions,
} from "./automation-query";

let automationListVisitCounter = 0;
function nextAutomationListVisit(): string {
  return `automation-list-${(automationListVisitCounter += 1)}`;
}

function findAutomationDefinitionRow(id: string): HTMLElement | null {
  return (
    Array.from(
      document.querySelectorAll<HTMLTableRowElement>(
        "[data-automation-definition-row]",
      ),
    ).find((row) => row.dataset.automationDefinitionRow === id) ?? null
  );
}

export function useAutomationDefinitions({
  token,
  authGeneration,
  tab,
  listKey,
  location,
}: {
  readonly token: string | null;
  readonly authGeneration: number;
  readonly tab: AutomationTab;
  readonly listKey: string;
  readonly location: {
    readonly pathname: string;
    readonly state: Parameters<typeof historyEntryKeyFromState>[0];
  };
}) {
  const queryClient = useQueryClient();
  const historyEntryKey = historyEntryKeyFromState(location.state);
  const historyEntryKeyRef = useRef(historyEntryKey);
  const [listVisit] = useState(() => {
    const prepared = sidebarReadId(
      location.state,
      "/operations/automation",
      authGeneration,
    );
    const keyFor = (id: string) =>
      [automationListQueryKey, "id", token, id] as const;
    const preparedState =
      prepared === null
        ? undefined
        : queryClient.getQueryState(keyFor(prepared));
    const reusePrepared =
      prepared !== null && isFreshSidebarRead(preparedState);
    const id = reusePrepared ? prepared : nextAutomationListVisit();
    const stored =
      token === null
        ? null
        : readStoredAutomationListSnapshot(
            token,
            authGeneration,
            historyEntryKey,
          );
    const usable =
      stored !== null && stored.tab === tab && stored.listKey === listKey
        ? stored
        : null;
    const key = [automationListQueryKey, "id", token, id] as const;
    if (usable !== null && queryClient.getQueryData(key) === undefined) {
      queryClient.setQueryData(key, {
        pages: usable.pages,
        pageParams: usable.pages.map((_, index) => {
          if (index === 0) return null;
          const previous = usable.pages[index - 1];
          return previous !== undefined && previous.ok
            ? previous.model.nextCursor
            : null;
        }),
      });
    }
    return { id, snapshot: usable, prepared: reusePrepared };
  });
  const definitionsQueryKey = useMemo(
    () => [automationListQueryKey, "id", token, listVisit.id] as const,
    [listVisit.id, token],
  );
  const [definitionRebuilding, setDefinitionRebuilding] = useState(false);
  const [definitionRebuildFailed, setDefinitionRebuildFailed] = useState(false);
  const definitionRebuildRunRef = useRef(0);
  const [definitionRefreshFailure, setDefinitionRefreshFailure] =
    useState(false);
  const [definitionRefreshRunning, setDefinitionRefreshRunning] =
    useState(false);
  const definitionRefreshFailureRef = useRef(false);
  const definitionRefreshRunRef = useRef(0);
  const definitionsPagesRef = useRef<readonly AutomationDefinitionsRead[]>([]);
  const tokenRef = useRef(token);
  const generationRef = useRef(authGeneration);
  const tabRef = useRef(tab);
  const listKeyRef = useRef(listKey);
  useLayoutEffect(() => {
    definitionRefreshFailureRef.current = definitionRefreshFailure;
    tokenRef.current = token;
    generationRef.current = authGeneration;
    if (location.pathname.startsWith("/operations/automation")) {
      historyEntryKeyRef.current = historyEntryKey;
      tabRef.current = tab;
      listKeyRef.current = listKey;
    }
  }, [
    authGeneration,
    definitionRefreshFailure,
    historyEntryKey,
    listKey,
    location.pathname,
    tab,
    token,
  ]);
  const scrollYRef = useRef(
    listVisit.snapshot?.scrollY ??
      (typeof window === "undefined" ? 0 : window.scrollY),
  );
  const initialScrollAnchor =
    listVisit.snapshot?.tab === "definitions"
      ? (listVisit.snapshot.anchor ?? {
          id: "",
          top: 0,
          scrollY: listVisit.snapshot.scrollY,
        })
      : null;
  const scrollRestoreRef = useRef<ScrollAnchor | null>(initialScrollAnchor);
  const scrollAnchorRef = useRef<ScrollAnchor | null>(null);
  const scrollRestoreCancelRef = useRef<(() => void) | null>(null);
  const pendingAnchorApplyRef = useRef(initialScrollAnchor !== null);
  const awaitingRebuildRef = useRef(initialScrollAnchor !== null);
  const userScrollIntentRef = useRef<UserScrollIntentState | null>(null);
  const restoringAnchorRef = useRef(false);
  const restoreTimerRef = useRef<number | null>(null);
  const [anchorTick, setAnchorTick] = useState(0);
  const definitionsQuery = useInfiniteQuery({
    ...automationDefinitionRangeOptions(token, listVisit.id),
    retryOnMount: !listVisit.prepared,
  });
  const definitionsReadSettled =
    definitionsQuery.data !== undefined || definitionsQuery.isError;
  const applyDefinitionPages = useCallback(
    (pages: readonly AutomationDefinitionsRead[]) => {
      queryClient.setQueryData(definitionsQueryKey, {
        pages,
        pageParams: pages.map((_, index) => {
          if (index === 0) return null;
          const previous = pages[index - 1];
          return previous !== undefined && previous.ok
            ? previous.model.nextCursor
            : null;
        }),
      });
    },
    [definitionsQueryKey, queryClient],
  );

  const rebuildDefinitionRange = useCallback(
    async (targetPages: number) => {
      if (token === null) return;
      const run = ++definitionRebuildRunRef.current;
      const ownerToken = token;
      const ownerGeneration = authStore.getGeneration();
      setDefinitionRebuilding(true);
      setDefinitionRebuildFailed(false);
      try {
        let required = Math.max(1, targetPages);
        for (let attempt = 0; attempt < 6; attempt += 1) {
          const pages: AutomationDefinitionsRead[] = [];
          let cursor: string | null = null;
          let active: AutomationActiveConfigurationModel | null = null;
          let restart = false;
          while (pages.length < required) {
            const page = await fetchAutomationDefinitions(ownerToken, {
              sort: "id",
              limit: 20,
              cursor,
            });
            if (definitionRebuildRunRef.current !== run) return;
            if (
              authStore.getToken() !== ownerToken ||
              authStore.getGeneration() !== ownerGeneration
            ) {
              return;
            }
            if (!page.ok) {
              if (cursor !== null || page.failure.code === "stale_page") {
                restart = true;
                break;
              }
              throw new Error(page.failure.title);
            }
            const config = page.model.activeConfiguration;
            if (active === null) {
              active = config;
            } else if (!sameActiveConfiguration(config, active)) {
              required = Math.max(required, pages.length + 1);
              restart = true;
              break;
            }
            pages.push(page);
            cursor = page.model.nextCursor;
            if (cursor === null) break;
          }
          if (restart) continue;
          applyDefinitionPages(pages);
          return;
        }
        throw new Error("automation definitions rebuild did not settle");
      } catch {
        if (definitionRebuildRunRef.current !== run) return;
        setDefinitionRebuildFailed(true);
      } finally {
        if (definitionRebuildRunRef.current === run) {
          setDefinitionRebuilding(false);
        }
      }
    },
    [applyDefinitionPages, token],
  );

  const refreshDefinitionRange = useCallback(
    async (targetPages: number) => {
      if (token === null) return false;
      const run = ++definitionRefreshRunRef.current;
      const ownerToken = token;
      const ownerGeneration = authStore.getGeneration();
      const ownerKey = definitionsQueryKey;
      setDefinitionRefreshRunning(true);
      try {
        const required = Math.max(1, targetPages);
        for (let attempt = 0; attempt < 6; attempt += 1) {
          const pages: AutomationDefinitionsRead[] = [];
          let cursor: string | null = null;
          let active: AutomationActiveConfigurationModel | null = null;
          let restart = false;
          while (pages.length < required) {
            const page = await fetchAutomationDefinitions(ownerToken, {
              sort: "id",
              limit: 20,
              cursor,
            });
            if (definitionRefreshRunRef.current !== run) return false;
            if (
              authStore.getToken() !== ownerToken ||
              authStore.getGeneration() !== ownerGeneration
            ) {
              return false;
            }
            if (!page.ok) {
              if (
                cursor !== null &&
                (page.failure.code === "stale_page" ||
                  page.failure.kind === "rejected")
              ) {
                restart = true;
                break;
              }
              throw new Error(page.failure.title);
            }
            const config = page.model.activeConfiguration;
            if (active === null) {
              active = config;
            } else if (!sameActiveConfiguration(config, active)) {
              restart = true;
              break;
            }
            pages.push(page);
            cursor = page.model.nextCursor;
            if (cursor === null) break;
          }
          if (restart) continue;
          if (definitionRefreshRunRef.current !== run) return false;
          if (
            authStore.getToken() !== ownerToken ||
            authStore.getGeneration() !== ownerGeneration
          ) {
            return false;
          }
          queryClient.setQueryData(ownerKey, {
            pages,
            pageParams: pages.map((_, index) => {
              if (index === 0) return null;
              const previous = pages[index - 1];
              return previous !== undefined && previous.ok
                ? previous.model.nextCursor
                : null;
            }),
          });
          setDefinitionRefreshFailure(false);
          if (awaitingRebuildRef.current) {
            awaitingRebuildRef.current = false;
            pendingAnchorApplyRef.current = true;
            setAnchorTick((value) => value + 1);
          }
          return true;
        }
        throw new Error("automation definitions refresh did not settle");
      } catch {
        if (definitionRefreshRunRef.current !== run) return false;
        setDefinitionRefreshFailure(true);
        return false;
      } finally {
        if (definitionRefreshRunRef.current === run) {
          setDefinitionRefreshRunning(false);
        }
      }
    },
    [definitionsQueryKey, queryClient, token],
  );

  const returnSnapshotRef = useRef(listVisit.snapshot);
  useEffect(() => {
    const snapshot = returnSnapshotRef.current;
    if (snapshot === null || token === null) return;
    returnSnapshotRef.current = null;
    void refreshDefinitionRange(Math.max(1, snapshot.pages.length));
  }, [refreshDefinitionRange, token]);

  useEffect(() => {
    definitionsPagesRef.current = definitionsQuery.data?.pages ?? [];
  });

  const captureListAnchor = useCallback(() => {
    if (
      typeof document === "undefined" ||
      !window.location.pathname.startsWith("/operations/automation")
    ) {
      return null;
    }
    scrollYRef.current = window.scrollY;
    const anchor = captureScrollAnchor(
      "[data-automation-definition-row]",
      (element) =>
        (element as HTMLTableRowElement).dataset.automationDefinitionRow ??
        null,
    );
    if (anchor !== null) {
      scrollAnchorRef.current = anchor;
    }
    return anchor;
  }, []);

  const applyReturnAnchor = useCallback(() => {
    const target = scrollRestoreRef.current;
    if (
      target === null ||
      typeof window === "undefined" ||
      typeof window.scrollTo !== "function" ||
      (target.id === "" && target.scrollY <= 0)
    ) {
      return;
    }
    scrollRestoreCancelRef.current?.();
    restoringAnchorRef.current = true;
    if (restoreTimerRef.current !== null) {
      window.clearTimeout(restoreTimerRef.current);
    }
    restoreTimerRef.current = window.setTimeout(() => {
      restoringAnchorRef.current = false;
      restoreTimerRef.current = null;
    }, 220);
    scrollRestoreCancelRef.current = scheduleScrollAnchorRestore(
      target,
      findAutomationDefinitionRow,
      { isUserScrollActive: () => userScrollIsActive(userScrollIntentRef) },
    );
  }, []);

  useEffect(() => {
    captureListAnchor();
  });

  useEffect(() => {
    return () => {
      scrollRestoreCancelRef.current?.();
      scrollRestoreCancelRef.current = null;
      if (restoreTimerRef.current !== null) {
        window.clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
      restoringAnchorRef.current = false;
    };
  }, []);

  useEffect(() => {
    const persist = () => {
      const pages = definitionsPagesRef.current;
      if (
        pages.length === 0 ||
        definitionRefreshFailureRef.current ||
        !pages.every((page) => page.ok)
      ) {
        return;
      }
      writeAutomationListSnapshot(
        tokenRef.current,
        generationRef.current,
        historyEntryKeyRef.current,
        {
          tab: tabRef.current,
          listKey: listKeyRef.current,
          pages,
          scrollY: scrollYRef.current,
          anchor: scrollAnchorRef.current,
        },
      );
    };
    const updateUserScrollAnchor = () => {
      const anchor = captureListAnchor();
      if (anchor !== null && scrollRestoreRef.current !== null) {
        scrollRestoreRef.current = anchor;
      }
    };
    const markUserScrollGesture = () => {
      beginUserScrollIntent(userScrollIntentRef);
      updateUserScrollAnchor();
    };
    const markKeyScrollIntent = () => {
      beginUserScrollIntent(userScrollIntentRef);
    };
    const onScroll = () => {
      const anchor = captureListAnchor();
      if (
        anchor !== null &&
        userScrollHasMoved(userScrollIntentRef, window.scrollY)
      ) {
        scrollRestoreCancelRef.current?.();
        scrollRestoreCancelRef.current = null;
        if (scrollRestoreRef.current !== null) {
          scrollRestoreRef.current = anchor;
        }
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        isDocumentScrollKeyboardEvent(event) ||
        isFocusNavigationKeyboardEvent(event)
      ) {
        markKeyScrollIntent();
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("wheel", markUserScrollGesture, { passive: true });
    window.addEventListener("touchmove", markUserScrollGesture, {
      passive: true,
    });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("wheel", markUserScrollGesture);
      window.removeEventListener("touchmove", markUserScrollGesture);
      window.removeEventListener("keydown", onKeyDown);
      persist();
    };
  }, [captureListAnchor]);

  const definitionPages = definitionsQuery.data?.pages ?? [];
  const firstDefinitionPage = definitionPages[0];
  const definitionPagesBaseActive =
    firstDefinitionPage?.ok === true
      ? firstDefinitionPage.model.activeConfiguration
      : null;
  const definitionPagesMismatch =
    definitionPages.length > 1 &&
    definitionPages.some(
      (page) =>
        !page.ok ||
        !sameActiveConfiguration(
          page.model.activeConfiguration,
          definitionPagesBaseActive,
        ),
    );

  useEffect(() => {
    if (!definitionPagesMismatch || definitionRebuilding || token === null) {
      return;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- A cross-version page rebuild starts from the first batch.
    void rebuildDefinitionRange(definitionPages.length);
  }, [
    definitionPages.length,
    definitionPagesMismatch,
    definitionRebuilding,
    rebuildDefinitionRange,
    token,
  ]);

  useEffect(() => {
    if (
      !definitionsQuery.isFetchNextPageError ||
      definitionRebuilding ||
      token === null
    ) {
      return;
    }
    const error = definitionsQuery.error;
    if (
      error instanceof Error &&
      (error.name === "stale_page" || error.name === "rejected")
    ) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- A stale cursor starts a bounded rebuild from the first batch.
      void rebuildDefinitionRange(
        Math.max(1, definitionsQuery.data?.pages?.length ?? 1),
      );
    }
  }, [
    definitionRebuilding,
    definitionsQuery.data?.pages?.length,
    definitionsQuery.error,
    definitionsQuery.isFetchNextPageError,
    rebuildDefinitionRange,
    token,
  ]);

  const listQuery = useMemo((): Omit<typeof definitionsQuery, "data"> & {
    data: AutomationDefinitionsRead | undefined;
  } => {
    const first = definitionsQuery.data?.pages[0];
    if (!first?.ok) return { ...definitionsQuery, data: first };
    const rawPages = definitionsQuery.data!.pages;
    const baseActive =
      rawPages[0]?.ok === true ? rawPages[0].model.activeConfiguration : null;
    const consistentPages = rawPages.filter(
      (page): page is Extract<AutomationDefinitionsRead, { ok: true }> =>
        page.ok &&
        (page === rawPages[0] ||
          sameActiveConfiguration(page.model.activeConfiguration, baseActive)),
    );
    const pages = consistentPages.map((page) => page.model);
    const items = new Map(
      pages.flatMap((page) =>
        page.items.map((item) => [item.document.id, item] as const),
      ),
    );
    return {
      ...definitionsQuery,
      isError:
        definitionsQuery.isError && !definitionsQuery.isFetchNextPageError,
      data: {
        ok: true as const,
        model: {
          ...first.model,
          items: [...items.values()],
          nextCursor: pages.at(-1)?.nextCursor ?? null,
          previousCursor: null,
        },
      },
    };
  }, [definitionsQuery]);
  useAuthorizedReadAuthorityRecovery(listQuery);
  // A same-condition background re-read does not discard the last readable
  // list: a temporary failure marks the retained snapshot as needing
  // verification and offers the same read again. Authority rejection never
  // retains content.
  const authorityRejected =
    listQuery.isError &&
    listQuery.error instanceof ApiReadError &&
    (listQuery.error.category === "unauthorized" ||
      listQuery.error.category === "forbidden");
  const listReadbackPending =
    listQuery.isError && listQuery.data?.ok === true && !authorityRejected;
  const displayedListQuery = listReadbackPending
    ? { ...listQuery, isError: false, error: null }
    : listQuery;
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const {
    fetchNextPage,
    hasNextPage,
    isFetching: fetchingDefinitions,
    isFetchNextPageError,
  } = definitionsQuery;
  useNearListEnd({
    marker: loadMoreRef,
    enabled:
      definitionsReadSettled &&
      tab === "definitions" &&
      hasNextPage &&
      !fetchingDefinitions &&
      !isFetchNextPageError &&
      !definitionRefreshRunning,
    scope: definitionsQuery.data?.pages.length,
    rootMargin: "160px",
    onNearEnd: () => {
      void fetchNextPage({ cancelRefetch: false });
    },
  });

  const restoreDefinitionAnchor = useCallback(
    (definitionsPage: AutomationDefinitionsPage | null) => {
      if (!pendingAnchorApplyRef.current) return undefined;
      if (token === null || definitionsPage === null || tab !== "definitions") {
        return undefined;
      }
      pendingAnchorApplyRef.current = false;
      applyReturnAnchor();
      if (!awaitingRebuildRef.current) scrollRestoreRef.current = null;
      return undefined;
    },
    [applyReturnAnchor, tab, token],
  );
  const headerFailure =
    tab !== "records"
      ? null
      : definitionRefreshFailure
        ? {
            title: "统计与新建入口暂不可用",
            nextAction:
              "重新读取只重复这次只读查询；执行记录仍按当前筛选独立读取。",
          }
        : listQuery.data?.ok === false
          ? listQuery.data.failure
          : listQuery.isError
            ? {
                title: "统计与新建入口暂不可用",
                nextAction:
                  "重新读取只重复这次只读查询；执行记录仍按当前筛选独立读取。",
              }
            : null;
  const definitionsInitialReadFailed =
    definitionsQuery.data?.pages[0]?.ok === false ||
    (listQuery.isError &&
      !listQuery.isFetchNextPageError &&
      !listReadbackPending);
  const retryDefinitionRefresh = () => {
    if (definitionRefreshRunning) return;
    void refreshDefinitionRange(
      Math.max(1, definitionsQuery.data?.pages?.length ?? 1),
    );
  };

  const retryDefinitionTail = () =>
    void rebuildDefinitionRange(
      Math.max(1, definitionsQuery.data?.pages?.length ?? 1) + 1,
    );
  const retryDefinitionRebuild = () =>
    void rebuildDefinitionRange(
      Math.max(1, definitionsQuery.data?.pages?.length ?? 1),
    );

  return {
    listQuery,
    displayedListQuery,
    definitionsQueryKey,
    definitionsReadSettled,
    definitionsInitialReadFailed,
    definitionRefreshFailure,
    definitionRefreshRunning,
    definitionRebuilding,
    definitionRebuildFailed,
    headerFailure,
    loadMoreRef,
    retryDefinitionTail: isFetchNextPageError ? retryDefinitionTail : undefined,
    retryDefinitionRebuild,
    retryDefinitionRefresh,
    restoreDefinitionAnchor,
    anchorTick,
  };
}
