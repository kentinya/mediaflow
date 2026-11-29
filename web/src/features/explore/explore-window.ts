import type {
  ExplorePageModel,
  ExploreWorkSummary,
} from "../../entities/explore/explore";

export const EXPLORE_WINDOW_PAGES = 4;
export type ExploreDirection = "earlier" | "later";

export function posterIdentity(item: ExploreWorkSummary): string {
  return `${item.provider}-${item.mediaType}-${item.providerId}`;
}

export interface ExploreWindow {
  readonly pages: readonly ExplorePageModel[];
  readonly paused: ExploreDirection | null;
}

export const EMPTY_EXPLORE_WINDOW: ExploreWindow = { pages: [], paused: null };

export function windowItems(
  pages: readonly ExplorePageModel[],
): ExploreWorkSummary[] {
  const seen = new Set<string>();
  return pages.flatMap(({ items }) =>
    items.filter((item) => {
      const identity = posterIdentity(item);
      if (seen.has(identity)) return false;
      seen.add(identity);
      return true;
    }),
  );
}

export function extendExploreWindow(
  current: ExploreWindow,
  incoming: ExplorePageModel,
): ExploreWindow {
  const first = current.pages[0];
  const last = current.pages.at(-1);
  if (!first || !last) {
    return { pages: [incoming], paused: null };
  }
  if (incoming.page >= first.page && incoming.page <= last.page) {
    // A re-read after a search may refresh a retained batch without extending it.
    return {
      ...current,
      pages: current.pages.map((page) =>
        page.page === incoming.page ? incoming : page,
      ),
    };
  }
  const direction = incoming.page < first.page ? "earlier" : "later";
  if (
    incoming.page !== (direction === "earlier" ? first.page - 1 : last.page + 1)
  ) {
    return current;
  }
  const existing = new Set(windowItems(current.pages).map(posterIdentity));
  const progressed = incoming.items.some(
    (item) => !existing.has(posterIdentity(item)),
  );
  const pages =
    direction === "earlier"
      ? [incoming, ...current.pages].slice(0, EXPLORE_WINDOW_PAGES)
      : [...current.pages, incoming].slice(-EXPLORE_WINDOW_PAGES);
  return { pages, paused: progressed ? null : direction };
}
