import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import {
  tmdbImageUrl,
  type ExploreWorkSummary,
} from "../../entities/explore/explore";
import { Button } from "../../shared/ui/Button";
import { useReadReveal } from "../../shared/ui/read-reveal";
import { posterIdentity, type ExploreDirection } from "./explore-window";
import "./explore-poster-loading.css";

interface ExplorePosterGridProps {
  readonly resultsRef: RefObject<HTMLDivElement | null>;
  readonly loadedPosters: Set<string>;
  readonly items: readonly ExploreWorkSummary[];
  readonly loading: boolean;
  readonly sweep: boolean;
  readonly animateQuickArrival: boolean;
  readonly busy: boolean;
  readonly hold: boolean;
  readonly paused: ExploreDirection | null;
  readonly failed: ExploreDirection | null;
  readonly reading: ExploreDirection;
  readonly hasEarlier: boolean;
  readonly hasLater: boolean;
  readonly onRead: (direction: ExploreDirection) => void;
  readonly onRetry: () => void;
  readonly onOpen: (item: ExploreWorkSummary, invoker: HTMLElement) => void;
  readonly note: ReactNode;
  readonly firstError: ReactNode;
}

const EDGE_MARGIN = 600;

export function ExplorePosterGrid({
  resultsRef,
  loadedPosters,
  items,
  loading,
  sweep,
  animateQuickArrival,
  busy,
  hold,
  paused,
  failed,
  reading,
  hasEarlier,
  hasLater,
  onRead,
  onRetry,
  onOpen,
  note,
  firstError,
}: ExplorePosterGridProps) {
  const topEdge = useRef<HTMLDivElement | null>(null);
  const bottomEdge = useRef<HTMLDivElement | null>(null);
  const scrollDirection = useRef<ExploreDirection>("later");
  const focusedEdge = useRef<ExploreDirection | null>(null);
  const showWait = useReadReveal(busy && items.length > 0);
  // The grid is keyed by the list visit. A slow read or failure consumes its
  // quick-arrival motion; appended or cached rows never start it.
  const [quickArrival, setQuickArrival] = useState(animateQuickArrival);
  if (quickArrival && (sweep || firstError != null)) setQuickArrival(false);

  useLayoutEffect(() => {
    const direction = focusedEdge.current;
    if (
      direction === null ||
      failed === direction ||
      (direction === "earlier" ? hasEarlier : hasLater)
    )
      return;
    focusedEdge.current = null;
    if (document.activeElement !== document.body) return;
    const selector = direction === "earlier" ? ":first-child" : ":last-child";
    resultsRef.current
      ?.querySelector<HTMLButtonElement>(
        `.mf-explore-grid > li${selector} button`,
      )
      ?.focus({ preventScroll: true });
  }, [failed, hasEarlier, hasLater, resultsRef]);

  useEffect(() => {
    let y = window.scrollY;
    const track = () => {
      const next = window.scrollY;
      if (Math.abs(next - y) > 1) {
        scrollDirection.current = next < y ? "earlier" : "later";
        y = next;
      }
    };
    // Synchronize our baseline when window recycling compensates the viewport.
    const sync = () => {
      y = window.scrollY;
    };
    window.addEventListener("scroll", track, { passive: true });
    window.addEventListener("mf-explore-position-adjusted", sync);
    return () => {
      window.removeEventListener("scroll", track);
      window.removeEventListener("mf-explore-position-adjusted", sync);
    };
  }, []);

  useEffect(() => {
    if (busy || hold || failed || typeof IntersectionObserver !== "function")
      return;
    const top = topEdge.current;
    const bottom = bottomEdge.current;
    let triggered = false;
    const check = (direction: ExploreDirection) => {
      if (triggered || paused === direction) return;
      if (direction === "earlier" && scrollDirection.current !== "earlier")
        return;
      if (
        direction === "later" &&
        hasEarlier &&
        scrollDirection.current === "earlier"
      ) {
        const rect = top?.getBoundingClientRect();
        if (rect && rect.bottom >= 0 && rect.top <= window.innerHeight) return;
      }
      triggered = true;
      onRead(direction);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        const earlier = entries.some(
          (entry) => entry.isIntersecting && entry.target === top,
        );
        const later = entries.some(
          (entry) => entry.isIntersecting && entry.target === bottom,
        );
        if (earlier) check("earlier");
        if (later) check("later");
      },
      { rootMargin: `0px 0px ${EDGE_MARGIN}px 0px` },
    );
    if (hasEarlier && top) observer.observe(top);
    if (hasLater && bottom) observer.observe(bottom);
    const checkEarlier = () => {
      if (!hasEarlier || !top) return;
      const rect = top.getBoundingClientRect();
      if (rect.bottom >= 0 && rect.top < window.innerHeight) check("earlier");
    };
    window.addEventListener("scroll", checkEarlier, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", checkEarlier);
    };
  }, [busy, failed, hasEarlier, hasLater, hold, onRead, paused]);

  const edge = (direction: ExploreDirection) => {
    const earlier = direction === "earlier";
    const error = failed === direction;
    const stalled = paused === direction;
    const wait = showWait && reading === direction && !error;
    const available = earlier ? hasEarlier : hasLater;
    const fallback = typeof IntersectionObserver !== "function";
    const disabled = busy || hold || (failed !== null && !error);
    return (
      <div
        className="mf-explore-feed-edge"
        ref={earlier ? topEdge : bottomEdge}
      >
        {error ? (
          <p className="mf-explore-page-error" role="alert">
            {earlier ? "较早的作品" : "更多作品"}
            读取失败，已加载的作品仍可浏览。可重试本批。
          </p>
        ) : wait ? (
          <p className="mf-explore-boundary" role="status">
            {earlier ? "正在恢复较早的作品…" : "正在加载更多作品…"}
          </p>
        ) : stalled ? (
          <p className="mf-explore-boundary" role="status">
            本批没有新增作品，可继续读取。
          </p>
        ) : null}
        {available || error ? (
          <Button
            type="button"
            className={
              stalled || fallback || error
                ? undefined
                : "mf-button mf-button-secondary mf-explore-feed-fallback"
            }
            variant="secondary"
            onClick={() => {
              if (disabled) return;
              if (error) onRetry();
              else onRead(direction);
            }}
            data-explore-edge={direction}
            aria-disabled={disabled}
          >
            {error ? "重试加载" : earlier ? "加载较早作品" : "加载更多"}
          </Button>
        ) : null}
      </div>
    );
  };

  if (firstError != null)
    return <div className="mf-explore-center">{firstError}</div>;
  if (loading) {
    return (
      <>
        <p className="mf-visually-hidden" role="status">
          {sweep ? "正在读取作品列表..." : null}
        </p>
        <div aria-busy="true">
          <ul
            className={`mf-explore-grid${sweep ? " mf-explore-skeleton-sweeping" : ""}`}
            aria-hidden="true"
          >
            {Array.from({ length: 20 }, (_, index) => (
              <li
                className="mf-explore-card-shell mf-explore-card is-skeleton"
                key={index}
              >
                <span className="mf-explore-poster mf-explore-poster-skeleton" />
                <span className="mf-explore-card-title-block">
                  <span className="mf-explore-card-title-skeleton" />
                </span>
              </li>
            ))}
          </ul>
        </div>
      </>
    );
  }
  return (
    <div
      className="mf-explore-results"
      aria-busy={busy}
      ref={resultsRef}
      onFocus={(event) => {
        const direction = event.target.dataset.exploreEdge;
        focusedEdge.current =
          direction === "earlier" || direction === "later" ? direction : null;
      }}
      onBlur={(event) => {
        if (event.relatedTarget !== null) focusedEdge.current = null;
      }}
    >
      {hasEarlier || failed === "earlier" ? edge("earlier") : null}
      <ul
        className={`mf-explore-grid${quickArrival && items.length > 0 ? " mf-explore-results-arriving" : ""}`}
      >
        {items.map((item) => (
          <li
            className="mf-explore-card-shell"
            key={posterIdentity(item)}
            data-explore-work={posterIdentity(item)}
          >
            <ExplorePosterCard
              key={item.posterPath}
              item={item}
              onOpen={onOpen}
              loadedPosters={loadedPosters}
            />
          </li>
        ))}
      </ul>
      {note}
      {hasLater || failed === "later" ? edge("later") : null}
    </div>
  );
}

function ExplorePosterCard({
  item,
  onOpen,
  loadedPosters,
}: {
  readonly loadedPosters: Set<string>;
  readonly item: ExploreWorkSummary;
  readonly onOpen: (item: ExploreWorkSummary, invoker: HTMLElement) => void;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [animate, setAnimate] = useState(false);
  const posterUrl = tmdbImageUrl(item.posterPath, "w342");
  const ready = posterUrl !== null && loadedUrl === posterUrl;
  const yearText =
    item.year !== null
      ? `${item.year}`
      : item.releaseDate !== null && item.releaseDate.length >= 4
        ? item.releaseDate.slice(0, 4)
        : "年份未知";
  const label =
    item.year !== null ? `${item.title} (${item.year})` : item.title;
  return (
    <button
      type="button"
      className="mf-explore-card"
      onClick={(event) => onOpen(item, event.currentTarget)}
      aria-label={label}
    >
      <span className="mf-explore-poster">
        {posterUrl !== null && !imageFailed ? (
          <img
            src={posterUrl}
            alt=""
            className={
              ready ? (animate ? "is-ready is-new" : "is-ready") : undefined
            }
            onLoad={() => {
              const seen = loadedPosters.has(posterUrl);
              // Keep revisit state bounded even in a long session.
              if (!seen && loadedPosters.size >= 500 * 20) {
                const oldest = loadedPosters.values().next().value;
                if (oldest !== undefined) loadedPosters.delete(oldest);
              }
              loadedPosters.add(posterUrl);
              setAnimate(!seen);
              setLoadedUrl(posterUrl);
            }}
            loading="lazy"
            decoding="async"
            onError={() => setImageFailed(true)}
          />
        ) : (
          <span className="mf-explore-poster-placeholder" aria-hidden="true">
            {item.title.slice(0, 1)}
          </span>
        )}
        {posterUrl !== null && !imageFailed && !ready ? (
          <span className="mf-explore-image-skeleton" aria-hidden="true" />
        ) : null}
      </span>
      <span className="mf-explore-card-title" title={item.title}>
        {item.title}
      </span>
      <span className="mf-explore-card-meta">
        <span className="mf-explore-card-year">{yearText}</span>
        {item.voteAverage !== null && item.voteCount > 0 ? (
          <span
            className="mf-explore-card-rating"
            aria-label={`TMDB 评分 ${item.voteAverage.toFixed(1)}`}
          >
            ★ {item.voteAverage.toFixed(1)}
          </span>
        ) : (
          <span className="mf-explore-card-unrated">暂无评分</span>
        )}
      </span>
    </button>
  );
}
