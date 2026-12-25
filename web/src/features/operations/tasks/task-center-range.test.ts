import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import type { OperationsRead } from "../../../shared/api/operations-read";
import {
  rangeNeedsRebuild,
  taskCenterRangeOptions,
  uniqueRangeRows,
} from "./task-center-range";

interface Batch {
  readonly ids: readonly string[];
  readonly nextCursor: string | null;
}

it("keeps read rows after a rejected cursor and continues from the rebuilt range", async () => {
  let firstReads = 0;
  const read = vi.fn(
    async (cursor: string | null): Promise<OperationsRead<Batch>> => {
      if (cursor === "stale")
        return {
          ok: false,
          failure: {
            kind: "stale_page",
            title: "Cursor expired",
            nextAction: "Reread the list",
          },
        };
      if (cursor === null)
        return {
          ok: true,
          model: {
            ids: ["one", "two"],
            nextCursor: ++firstReads === 1 ? "stale" : "fresh",
          },
        };
      return { ok: true, model: { ids: ["two", "three"], nextCursor: null } };
    },
  );
  const client = new QueryClient();
  const options = taskCenterRangeOptions({
    queryKey: ["run-list"],
    cursor: null,
    enabled: true,
    read,
    poll: () => false,
    merge: (first, pages) => ({
      ...first,
      ids: uniqueRangeRows(
        pages.flatMap((page) => page.ids),
        (id) => id,
      ),
      nextCursor: pages.at(-1)!.nextCursor,
    }),
  });
  const observer = new InfiniteQueryObserver(client, options);
  try {
    await observer.refetch();
    const failed = await observer.fetchNextPage();
    expect(failed.isFetchNextPageError).toBe(true);
    expect(rangeNeedsRebuild(failed.error)).toBe(true);
    expect(failed.data?.ok && failed.data.model.ids).toEqual(["one", "two"]);

    await observer.refetch();
    const complete = await observer.fetchNextPage();
    expect(complete.data?.ok && complete.data.model.ids).toEqual([
      "one",
      "two",
      "three",
    ]);
    expect(complete.hasNextPage).toBe(false);
    expect(read.mock.calls.map(([cursor]) => cursor)).toEqual([
      null,
      "stale",
      null,
      "fresh",
    ]);
  } finally {
    observer.destroy();
    client.clear();
  }
});
