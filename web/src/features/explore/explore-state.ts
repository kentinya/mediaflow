import type {
  ExploreMediaType,
  ExplorePageModel,
  ExploreSort,
} from "../../entities/explore/explore";

export const EXPLORE_MEDIA_TYPE_LABELS: Readonly<
  Record<ExploreMediaType, string>
> = {
  movie: "电影",
  tv: "剧集",
};

export const EXPLORE_SORT_LABELS: Readonly<Record<ExploreSort, string>> = {
  popular: "热度优先",
  rating: "评分优先",
  date: "上映/首播日期",
};

/** Honest empty/boundary copy for one loaded (or failed) result window. */
export function exploreResultNote(
  lastPage: ExplorePageModel | undefined,
  renderedCount: number,
  currentPage: number,
):
  | { kind: "empty" }
  | { kind: "beyond-range"; page: number; totalResults: number }
  | { kind: "page-limit"; totalResults: number; pageLimit: number }
  | { kind: "end"; totalResults: number }
  | null {
  if (lastPage === undefined) return null;
  if (renderedCount === 0 && lastPage.totalResults === 0)
    return { kind: "empty" };
  if (renderedCount === 0 && lastPage.totalResults > 0) {
    return {
      kind: "beyond-range",
      page: currentPage,
      totalResults: lastPage.totalResults,
    };
  }
  if (lastPage.hasMore) return null;
  if (lastPage.totalPages > lastPage.pageLimit) {
    return {
      kind: "page-limit",
      totalResults: lastPage.totalResults,
      pageLimit: lastPage.pageLimit,
    };
  }
  return { kind: "end", totalResults: lastPage.totalResults };
}

/** The highest page the operator may really visit: real end vs service cap. */
export function exploreBrowsableLastPage(lastPage: ExplorePageModel): number {
  return Math.max(1, Math.min(lastPage.totalPages, lastPage.pageLimit));
}
