import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import {
  exploreWorkIdentity,
  parseExploreDetailToken,
  type ExploreMediaType,
  type ExploreSort,
  type ExploreWorkSummary,
} from "../../entities/explore/explore";
import {
  useAuthGeneration,
  useAuthToken,
  useRejected,
  useSessionStatus,
} from "../../shared/api/auth-context";
import { ExploreApiError } from "../../shared/api/explore-api";
import { useAuthorizedReadAuthorityRecovery } from "../../shared/auth/AuthorizedReadBoundary";
import {
  AuthStateBanner,
  UnavailableBanner,
} from "../../shared/auth/AuthStateBanner";
import { Button } from "../../shared/ui/Button";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { TextField } from "../../shared/ui/TextField";
import {
  READ_REVEAL_DELAY_MS,
  useReadReveal,
} from "../../shared/ui/read-reveal";
import { ExploreDetailCard } from "./ExploreDetailCard";
import { ExplorePosterGrid } from "./ExplorePosterGrid";
import {
  ExploreCompactRating,
  MOVIEPILOT_LANGUAGES,
} from "./ExploreCompactRating";
import { windowItems, type ExploreDirection } from "./explore-window";
import {
  captureExplorePosition,
  restoreExplorePosition,
  useExploreWindow,
  type ExplorePosition,
} from "./use-explore-window";
import {
  EXPLORE_DETAIL_CONTEXT,
  browseContextId,
  exploreOptionsQuery,
  explorePageQuery,
  exploreSearchQuery,
  optionsContextId,
  retainExploreContext,
  retainExplorePage,
  searchContextId,
  type ExploreBrowseFilters,
} from "./explore-query";
import {
  EXPLORE_MEDIA_TYPE_LABELS,
  EXPLORE_SORT_LABELS,
  exploreBrowsableLastPage,
  exploreResultNote,
} from "./explore-state";

import "./explore-filter-loading.css";

function ExploreFilterPlaceholder() {
  return (
    <span className="mf-explore-filter-wait-slot" aria-hidden="true">
      <span className="mf-explore-filter-placeholder" />
      <span className="mf-explore-filter-placeholder" />
      <span className="mf-explore-filter-placeholder" />
      <span className="mf-explore-filter-placeholder" />
    </span>
  );
}

type ExploreMode = "browse" | "search";
interface PendingExplorePosition {
  readonly mode: ExploreMode;
  readonly position: ExplorePosition;
}

export function ExplorePage() {
  const generation = useAuthGeneration();
  const sessionStatus = useSessionStatus();
  if (sessionStatus === "restoring") return null;
  return <ExploreWorkspace key={generation} />;
}

function ExploreWorkspace() {
  const token = useAuthToken();
  const rejected = useRejected();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const exploreSearch = useSearch({ from: "/explore" });

  /** The browse anchor: only browse-mode actions may change it, so exiting
   * a search always lands on the exact conditions and page the operator left. */
  const [mediaType, setMediaType] = useState<ExploreMediaType>("movie");
  /** Search owns its own type: switching it inside search mode never edits
   * the browse context behind it. */
  const [searchMediaType, setSearchMediaType] =
    useState<ExploreMediaType>("movie");
  const [sort, setSort] = useState<ExploreSort>("popular");
  const [genreId, setGenreId] = useState<number | null>(null);
  const [originalLanguage, setOriginalLanguage] = useState<string | null>(null);
  const [minRating, setMinRating] = useState<number | null>(null);
  const [keyword, setKeyword] = useState("");
  const [activeKeyword, setActiveKeyword] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [browsePage, setBrowsePage] = useState(1);
  const [searchPage, setSearchPage] = useState(1);
  const [searchGeneration, restartSearch] = useState(0);
  const [
    { generation: browseGeneration, filterChange, scrollFloor },
    restartBrowse,
  ] = useState({ generation: 0, filterChange: false, scrollFloor: 0 });
  const [loadedPosters] = useState(() => new Set<string>());

  const detailTarget = parseExploreDetailToken(exploreSearch.detail ?? null);
  const invokerRef = useRef<HTMLElement | null>(null);
  const openedByNavRef = useRef(false);
  const hadDetailRef = useRef(false);
  const savedBrowsePosition = useRef<ExplorePosition>({ top: 0, anchor: null });
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const resultSlotRef = useRef<HTMLDivElement | null>(null);
  const exploreRegionRef = useRef<HTMLElement | null>(null);
  const pendingPositionRef = useRef<PendingExplorePosition | null>(null);
  const requestedEdge = useRef<{ context: string; page: number } | null>(null);

  const browseFilters: ExploreBrowseFilters = useMemo(
    () => ({
      mediaType,
      sort,
      genreId,
      originalLanguage,
      year: null,
      minRating,
      minVotes: null,
    }),
    [mediaType, sort, genreId, originalLanguage, minRating],
  );
  const browseContext = browseContextId(browseFilters);
  const mode: ExploreMode = activeKeyword === null ? "browse" : "search";
  const activeListContext =
    activeKeyword === null
      ? browseContext
      : searchContextId(searchMediaType, activeKeyword);
  const targetPage = activeKeyword === null ? browsePage : searchPage;
  /** The type the toolbar shows/switches: browse context vs search context. */
  const visibleType = activeKeyword === null ? mediaType : searchMediaType;
  const browseEnabled = token !== null && activeKeyword === null;
  const searchEnabled = token !== null && activeKeyword !== null;

  const browseQuery = useQuery({
    ...explorePageQuery(token, browseFilters, browsePage),
    enabled: browseEnabled,
  });
  const searchQuery = useQuery({
    ...exploreSearchQuery(
      token,
      searchMediaType,
      activeKeyword ?? "",
      searchPage,
    ),
    enabled: searchEnabled,
  });
  const optionsQuery = useQuery(exploreOptionsQuery(token, mediaType));
  const activeQuery = activeKeyword === null ? browseQuery : searchQuery;
  useAuthorizedReadAuthorityRecovery(activeQuery);
  // A rejected identity reaches the filter catalog through the shared
  // authority recovery as well; an upstream credential failure does not.
  useAuthorizedReadAuthorityRecovery(optionsQuery);

  const windowContext =
    activeKeyword === null
      ? `${browseContext}|${browseGeneration}`
      : `${activeListContext}|${searchGeneration}`;
  const browseWindow = useExploreWindow(
    `${browseContext}|${browseGeneration}`,
    browseQuery.data,
    browseEnabled,
    detailTarget !== null,
    resultsRef,
  );
  const searchWindow = useExploreWindow(
    `${searchContextId(searchMediaType, activeKeyword ?? "")}|${searchGeneration}`,
    searchQuery.data,
    searchEnabled,
    detailTarget !== null,
    resultsRef,
  );
  const shown = mode === "browse" ? browseWindow : searchWindow;
  const hasResults = shown.pages.length > 0;
  const awaitingAdoption =
    activeQuery.data !== undefined && activeQuery.data !== shown.adopted;

  // Bounded Explore caches: the active list context/page is always the
  // freshest retained entry; idle entries outlive only five minutes (query
  // gcTime), contexts stay ≤16 and list pages stay ≤16 in total. A completed
  // edge read that the viewport cannot adopt yet is the operator's next batch
  // in that direction, so it stays bounded but retained too.
  useEffect(() => {
    retainExploreContext(queryClient, activeListContext);
    if (awaitingAdoption && activeQuery.data !== undefined) {
      retainExplorePage(queryClient, activeListContext, activeQuery.data.page);
    }
    retainExplorePage(queryClient, activeListContext, targetPage);
    if (optionsQuery.data !== undefined) {
      retainExploreContext(queryClient, optionsContextId(mediaType));
    }
    if (detailTarget !== null) {
      retainExploreContext(queryClient, EXPLORE_DETAIL_CONTEXT);
    }
  }, [
    queryClient,
    activeListContext,
    activeQuery.data,
    awaitingAdoption,
    targetPage,
    optionsQuery.data,
    mediaType,
    detailTarget,
  ]);

  useLayoutEffect(() => {
    const pending = pendingPositionRef.current;
    if (pending?.mode !== mode || detailTarget !== null || !hasResults) return;
    pendingPositionRef.current = null;
    restoreExplorePosition(resultsRef.current, pending.position);
    if (mode === "browse") {
      document
        .getElementById("explore-keyword")
        ?.focus({ preventScroll: true });
    }
  }, [mode, hasResults, detailTarget]);

  // Return focus to the poster that opened the detail after any close path;
  // a deep link or a vanished invoker falls back to the labelled workspace.
  useEffect(() => {
    if (hadDetailRef.current && detailTarget === null) {
      const invoker = invokerRef.current;
      if (invoker instanceof HTMLElement && document.contains(invoker)) {
        invoker.focus({ preventScroll: true });
      } else {
        exploreRegionRef.current?.focus({ preventScroll: true });
      }
    }
    hadDetailRef.current = detailTarget !== null;
  }, [detailTarget]);

  const options = optionsQuery.data;
  const optionsFailed = optionsQuery.isError && options === undefined;
  const optionsLoading =
    optionsQuery.isPending ||
    (options === undefined && optionsQuery.isFetching);
  const optionsError: unknown = optionsFailed ? optionsQuery.error : null;
  const optionsErrorText =
    optionsError instanceof ExploreApiError
      ? optionsError.nextAction === null
        ? optionsError.message
        : `${optionsError.message} 下一步:${optionsError.nextAction}`
      : "筛选选项读取未能完成,作品列表不受影响,本次读取没有产生任何媒体或任务效果。可重新读取当前类型的筛选选项。";
  const firstPage = shown.pages[0];
  const lastBatch = shown.pages.at(-1);
  const items = useMemo(() => windowItems(shown.pages), [shown.pages]);
  const detailSummary =
    detailTarget === null
      ? undefined
      : items.find(
          (item) =>
            item.mediaType === detailTarget.mediaType &&
            item.providerId === detailTarget.providerId,
        );
  const targetInFlight = activeQuery.isFetching || activeQuery.isPending;
  const firstLoadError =
    activeQuery.isError && !hasResults ? activeQuery.error : null;
  const targetReadFailed = activeQuery.isError && hasResults;
  const failedDirection = targetReadFailed
    ? targetPage < (firstPage?.page ?? 1)
      ? "earlier"
      : "later"
    : null;
  const hasEarlier = (firstPage?.page ?? 1) > 1;
  const hasLater =
    lastBatch !== undefined &&
    lastBatch.hasMore &&
    lastBatch.page < exploreBrowsableLastPage(lastBatch);
  const loadEdge = (direction: ExploreDirection) => {
    if (
      detailTarget !== null ||
      targetInFlight ||
      targetReadFailed ||
      (direction === "earlier" ? !hasEarlier : !hasLater)
    )
      return;
    // The window, not the last requested target, decides the adjacent batch:
    // after a completed later read waits in the cache while the reader moves
    // up, the earlier edge must still be able to choose the batch above the
    // current window. The same target is already in flight, failed, or ready
    // to adopt, so it is never requested twice.
    const page =
      direction === "earlier"
        ? (firstPage?.page ?? 1) - 1
        : (lastBatch?.page ?? 0) + 1;
    if (page === targetPage) return;
    if (
      requestedEdge.current?.context === windowContext &&
      requestedEdge.current.page === page
    )
      return;
    requestedEdge.current = { context: windowContext, page };
    if (mode === "browse") setBrowsePage(page);
    else setSearchPage(page);
  };

  const authCategory =
    activeQuery.error instanceof ExploreApiError
      ? activeQuery.error.category
      : null;
  const optionsAuthCategory =
    optionsError instanceof ExploreApiError ? optionsError.category : null;
  const showUnauthorized =
    authCategory === "unauthorized" || optionsAuthCategory === "unauthorized";
  const showForbidden =
    authCategory === "forbidden" || optionsAuthCategory === "forbidden";

  // Genre/language selections are catalog-bound; a new type carries its own
  // catalog, so the applied pair is re-derived from the new type's options and
  // a stale selection can never reach the backend as an illegal combination.
  // In search mode the type buttons switch only the search: the browse
  // anchor (type, conditions, page, position) stays untouched so exit
  // restores exactly what the operator left.
  const resetBrowseWindow = () => {
    const slot = resultSlotRef.current;
    // Keep enough document height for the current scroll position while the
    // next grid mounts. Once it has rows, the browser can clamp to its real end.
    const floor =
      slot === null || window.scrollY === 0
        ? 0
        : Math.max(
            0,
            Math.ceil(window.innerHeight - slot.getBoundingClientRect().top),
          );
    setBrowsePage(1);
    restartBrowse(({ generation }) => ({
      generation: generation + 1,
      filterChange: true,
      scrollFloor: floor,
    }));
  };
  const switchType = (next: ExploreMediaType) => {
    if (activeKeyword !== null) {
      if (next !== searchMediaType) {
        setSearchMediaType(next);
        setSearchPage(1);
        restartSearch((value) => value + 1);
      }
      return;
    }
    if (next === mediaType) return;
    setMediaType(next);
    setGenreId(null);
    setOriginalLanguage(null);
    resetBrowseWindow();
  };

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = keyword.trim();
    if (trimmed.length === 0) {
      setSearchError("请输入作品名后再搜索。");
      return;
    }
    // The browse anchor is captured only on the browse → search transition;
    // later search submissions never overwrite it, and the search starts
    // from page 1 of its own result set.
    if (activeKeyword === null) {
      savedBrowsePosition.current = captureExplorePosition(resultsRef.current);
      setSearchMediaType(mediaType);
      // Exiting search restores this browse visit rather than starting a new filter change.
      restartBrowse((browse) =>
        browse.filterChange
          ? { ...browse, filterChange: false, scrollFloor: 0 }
          : browse,
      );
    }
    setSearchError(null);
    setSearchPage(1);
    restartSearch((value) => value + 1);
    setActiveKeyword(trimmed);
    pendingPositionRef.current = {
      mode: "search",
      position: { top: 0, anchor: null },
    };
    window.scrollTo({ top: 0, behavior: "instant" });
  };

  const exitSearch = () => {
    pendingPositionRef.current = {
      mode: "browse",
      position: savedBrowsePosition.current,
    };
    setActiveKeyword(null);
  };

  const clearBrowseConditions = () => {
    setSort("popular");
    setGenreId(null);
    setOriginalLanguage(null);
    setMinRating(null);
    resetBrowseWindow();
  };

  const restartCurrentList = () => {
    if (mode === "browse") {
      setBrowsePage(1);
      restartBrowse(({ generation }) => ({
        generation: generation + 1,
        filterChange: false,
        scrollFloor: 0,
      }));
    } else {
      setSearchPage(1);
      restartSearch((value) => value + 1);
    }
    window.scrollTo({ top: 0, behavior: "instant" });
    void queryClient.resetQueries({ queryKey: ["explore", activeListContext] });
  };

  const openDetail = (item: ExploreWorkSummary, invoker: HTMLElement) => {
    invokerRef.current = invoker;
    openedByNavRef.current = true;
    const detail = exploreWorkIdentity(item.mediaType, item.providerId);
    // Opening a same-page detail is not a page change: the list behind the
    // card keeps the exact position the operator was reading when they
    // clicked, including any non-zero scroll or scrollbar geometry.
    void navigate({
      to: "/explore",
      search: (previous) => ({ ...previous, detail }),
      resetScroll: false,
    });
  };
  const closeDetail = () => {
    if (openedByNavRef.current) {
      openedByNavRef.current = false;
      router.history.back();
      return;
    }
    // A detail opened from a deep link has no list entry to restore through
    // history; closing it must leave the same list position untouched too.
    void navigate({
      to: "/explore",
      search: {},
      replace: true,
      resetScroll: false,
    });
  };

  const loadingFirstPage = !hasResults && targetInFlight;
  const showFirstRead = useReadReveal(
    loadingFirstPage,
    READ_REVEAL_DELAY_MS,
    0,
    windowContext,
  );
  const isBrowseFilterChange = mode === "browse" && filterChange;
  const coldFilterChange = isBrowseFilterChange && browseQuery.isPending;
  const showOptionsWait = useReadReveal(
    options === undefined && optionsLoading,
    READ_REVEAL_DELAY_MS,
    0,
    mediaType,
  );
  if (token === null) {
    return rejected ? (
      <AuthStateBanner
        variant="unauthorized"
        title="身份被拒绝"
        message="API 令牌被拒绝。重新输入有效的 API 主令牌后可继续探索。"
      />
    ) : null;
  }

  const loading = loadingFirstPage && (coldFilterChange || showFirstRead);
  const resultNote =
    targetReadFailed ||
    !lastBatch ||
    (items.length > 0 && lastBatch.items.length === 0 && lastBatch.hasMore)
      ? null
      : exploreResultNote(lastBatch, lastBatch.items.length, lastBatch.page);

  const firstErrorPanel: ReactNode =
    firstLoadError !== null && !showUnauthorized && !showForbidden
      ? firstLoadErrorPanel(
          firstLoadError,
          () => void activeQuery.refetch(),
          activeQuery.isFetching,
        )
      : null;

  const noteNode =
    resultNote === null ? null : (
      <ExploreResultNote
        note={resultNote}
        mode={activeKeyword === null ? "browse" : "search"}
        onClearConditions={clearBrowseConditions}
        onRestart={restartCurrentList}
      />
    );

  return (
    <section
      id="explore-workspace"
      className="mf-explore"
      aria-label="探索"
      tabIndex={-1}
      ref={exploreRegionRef}
    >
      <div className="mf-explore-toolbar">
        <form
          className="mf-explore-search"
          role="search"
          onSubmit={submitSearch}
        >
          <TextField
            id="explore-keyword"
            label="作品名搜索"
            placeholder="输入作品名,例如:银翼杀手"
            value={keyword}
            aria-invalid={searchError !== null}
            onChange={(event) => {
              setKeyword(event.target.value);
              if (searchError !== null) setSearchError(null);
            }}
            hint={searchError ?? undefined}
          />
          <Button type="submit">搜索</Button>
          {activeKeyword !== null ? (
            <Button variant="secondary" type="button" onClick={exitSearch}>
              退出搜索
            </Button>
          ) : null}
        </form>
      </div>

      {activeKeyword !== null ? (
        <>
          <div
            className="mf-explore-filter-board"
            role="group"
            aria-label="搜索类型筛选"
          >
            <div className="mf-explore-filter-row">
              <span className="mf-explore-filter-label">类型</span>
              <div
                className="mf-explore-chip-group"
                role="group"
                aria-label="作品类型"
              >
                {(["movie", "tv"] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={`mf-explore-chip${
                      visibleType === value ? " is-active" : ""
                    }`}
                    aria-pressed={visibleType === value}
                    onClick={() => switchType(value)}
                  >
                    {EXPLORE_MEDIA_TYPE_LABELS[value]}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <p className="mf-explore-mode-note" role="status">
            搜索模式:仅按作品名与当前类型搜索,浏览筛选暂不适用;退出搜索后将恢复此前的条件、
            当前页与位置。当前关键词「{activeKeyword}」。
          </p>
        </>
      ) : (
        <>
          <span className="mf-visually-hidden" role="status">
            {showOptionsWait ? "正在读取筛选选项" : null}
          </span>
          <div className="mf-explore-filter-board mf-explore-browse-filter-board">
            <div className="mf-explore-filter-row">
              <span className="mf-explore-filter-label">类型</span>
              <div
                className="mf-explore-chip-group"
                role="group"
                aria-label="作品类型"
              >
                {(["movie", "tv"] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={`mf-explore-chip${
                      visibleType === value ? " is-active" : ""
                    }`}
                    aria-pressed={visibleType === value}
                    onClick={() => switchType(value)}
                  >
                    {EXPLORE_MEDIA_TYPE_LABELS[value]}
                  </button>
                ))}
              </div>
            </div>

            <div className="mf-explore-filter-row">
              <span className="mf-explore-filter-label">排序</span>
              <div
                className="mf-explore-chip-group"
                role="group"
                aria-label="排序"
              >
                {(
                  [
                    ["popular", EXPLORE_SORT_LABELS.popular],
                    ["rating", EXPLORE_SORT_LABELS.rating],
                    ["date", EXPLORE_SORT_LABELS.date],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={`mf-explore-chip${
                      sort === value ? " is-active" : ""
                    }`}
                    aria-pressed={sort === value}
                    onClick={() => {
                      if (sort === value) return;
                      setSort(value);
                      resetBrowseWindow();
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mf-explore-filter-row">
              <span className="mf-explore-filter-label">题材</span>
              <div
                className="mf-explore-chip-group mf-explore-catalog-chips mf-explore-genre-chips"
                role="group"
                aria-label="题材"
                aria-busy={optionsLoading}
              >
                {options === undefined ? (
                  optionsFailed ? (
                    <button type="button" className="mf-explore-chip" disabled>
                      筛选选项读取失败
                    </button>
                  ) : showOptionsWait ? (
                    <ExploreFilterPlaceholder />
                  ) : null
                ) : (
                  <>
                    <button
                      type="button"
                      className={`mf-explore-chip${
                        genreId === null ? " is-active" : ""
                      }`}
                      aria-pressed={genreId === null}
                      onClick={() => {
                        if (genreId === null) return;
                        setGenreId(null);
                        resetBrowseWindow();
                      }}
                    >
                      全部
                    </button>
                    {options.genres.map((genre) => (
                      <button
                        key={genre.id}
                        type="button"
                        className={`mf-explore-chip${
                          genreId === genre.id ? " is-active" : ""
                        }`}
                        aria-pressed={genreId === genre.id}
                        onClick={() => {
                          if (genreId === genre.id) return;
                          setGenreId(genre.id);
                          resetBrowseWindow();
                        }}
                      >
                        {genre.name}
                      </button>
                    ))}
                  </>
                )}
              </div>
            </div>

            <div className="mf-explore-filter-row mf-explore-language-row">
              <span className="mf-explore-filter-label">原始语言</span>
              <div
                className="mf-explore-chip-group mf-explore-catalog-chips mf-explore-language-pills"
                role="group"
                aria-label="原始语言"
                aria-busy={optionsLoading}
              >
                {options === undefined ? (
                  optionsFailed ? (
                    <span className="mf-explore-hint">语言暂不可用</span>
                  ) : showOptionsWait ? (
                    <ExploreFilterPlaceholder />
                  ) : null
                ) : (
                  MOVIEPILOT_LANGUAGES.map(([code, label]) => {
                    if (
                      !options.languages.some(
                        (language) => language.code === code,
                      )
                    )
                      return null;
                    const selected = originalLanguage === code;
                    return (
                      <button
                        type="button"
                        key={code}
                        className={`mf-explore-chip${selected ? " is-active" : ""}`}
                        aria-pressed={selected}
                        onClick={() => {
                          setOriginalLanguage(selected ? null : code);
                          resetBrowseWindow();
                        }}
                      >
                        <span>{label}</span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
            <ExploreCompactRating
              rating={minRating}
              onRating={(rating) => {
                if (rating === minRating) return;
                setMinRating(rating);
                resetBrowseWindow();
              }}
            />
          </div>

          {optionsError !== null ? (
            <div className="mf-explore-options-error" role="alert">
              <p className="mf-explore-options-error-title">筛选选项读取失败</p>
              <p>{optionsErrorText}</p>
              <div className="mf-actions">
                <Button
                  variant="secondary"
                  type="button"
                  onClick={() => void optionsQuery.refetch()}
                  disabled={optionsQuery.isFetching}
                >
                  {optionsQuery.isFetching
                    ? "正在重新读取..."
                    : "重新读取筛选选项"}
                </Button>
              </div>
            </div>
          ) : null}
        </>
      )}

      {showUnauthorized ? (
        <AuthStateBanner
          variant="unauthorized"
          title="身份被拒绝"
          message="API 令牌被拒绝。重新输入有效的 API 主令牌后可继续探索。"
        />
      ) : showForbidden ? (
        <AuthStateBanner
          variant="forbidden"
          title="没有读取权限"
          message="当前 API 主令牌没有读取探索的权限。"
        />
      ) : (
        <div
          ref={resultSlotRef}
          style={
            isBrowseFilterChange &&
            !hasResults &&
            firstLoadError === null &&
            scrollFloor > 0
              ? { minBlockSize: scrollFloor }
              : undefined
          }
        >
          <ExplorePosterGrid
            key={windowContext}
            resultsRef={resultsRef}
            loadedPosters={loadedPosters}
            items={items}
            loading={loading}
            sweep={loading && showFirstRead}
            animateQuickArrival={isBrowseFilterChange}
            busy={targetInFlight}
            hold={detailTarget !== null}
            paused={shown.paused}
            failed={failedDirection}
            hasEarlier={hasEarlier}
            hasLater={hasLater}
            reading={targetPage < (firstPage?.page ?? 1) ? "earlier" : "later"}
            onRead={loadEdge}
            onRetry={() => void activeQuery.refetch()}
            onOpen={openDetail}
            note={noteNode}
            firstError={firstErrorPanel}
          />
        </div>
      )}

      {detailTarget !== null ? (
        <ExploreDetailCard
          key={exploreSearch.detail}
          summary={detailSummary}
          mediaType={detailTarget.mediaType}
          providerId={detailTarget.providerId}
          onClose={closeDetail}
        />
      ) : null}
    </section>
  );
}

function firstLoadErrorPanel(
  error: unknown,
  retry: () => void,
  retrying: boolean,
): ReactNode {
  if (error instanceof ExploreApiError) {
    const description =
      error.nextAction === null
        ? error.message
        : `${error.message} 下一步:${error.nextAction}`;
    return (
      <UnavailableBanner
        title="探索读取失败"
        description={`${description}(本次读取没有产生任何媒体或任务效果。)`}
        onRetry={retry}
        retrying={retrying}
      />
    );
  }
  return (
    <UnavailableBanner
      title="探索读取失败"
      description="读取未能完成,没有产生任何媒体或任务效果,可重试同一次读取。"
      onRetry={retry}
      retrying={retrying}
    />
  );
}

type ResultNote =
  | { kind: "empty" }
  | { kind: "beyond-range"; page: number; totalResults: number }
  | { kind: "page-limit"; totalResults: number; pageLimit: number }
  | { kind: "end"; totalResults: number };

function ExploreResultNote({
  note,
  mode,
  onClearConditions,
  onRestart,
}: {
  readonly note: ResultNote;
  readonly mode: "browse" | "search";
  readonly onClearConditions: () => void;
  readonly onRestart: () => void;
}) {
  if (note.kind === "empty") {
    return (
      <StatusBanner variant="info" title="没有符合条件的作品">
        <p>
          {mode === "browse"
            ? "数据源在当前条件下确实没有可展示的结果。可清除条件或调整筛选后重试。"
            : "数据源没有匹配该作品名的结果。可修改关键词后再搜索。"}
        </p>
        <div className="mf-actions">
          {mode === "browse" ? (
            <Button variant="secondary" onClick={onClearConditions}>
              清除条件
            </Button>
          ) : null}
        </div>
      </StatusBanner>
    );
  }
  if (note.kind === "beyond-range") {
    return (
      <StatusBanner variant="warning" title="超出可浏览范围">
        <p>数据源共有 {note.totalResults} 个结果，当前范围没有可展示的作品。</p>
        <div className="mf-actions">
          <Button variant="secondary" onClick={onRestart}>
            重新读取结果
          </Button>
        </div>
      </StatusBanner>
    );
  }
  if (note.kind === "page-limit") {
    return (
      <p className="mf-explore-boundary">
        已到服务可浏览上限，数据源共有 {note.totalResults} 个结果。
      </p>
    );
  }
  return (
    <p className="mf-explore-boundary">
      已浏览全部 {note.totalResults} 个结果。
    </p>
  );
}
