import {
  infiniteQueryOptions,
  type InfiniteData,
  type QueryKey,
} from "@tanstack/react-query";
import type {
  OperationsFailure,
  OperationsRead,
} from "../../../shared/api/operations-read";
import { ApiReadError } from "../../../shared/api/api-errors";

type CursorPage = { readonly nextCursor: string | null };

class RangeReadError extends Error {
  constructor(readonly failure: OperationsFailure) {
    super(failure.title);
  }
}

/** Keep a successful range intact if a subsequent read fails. */
export function taskCenterRangeOptions<P extends CursorPage>({
  queryKey,
  cursor,
  enabled,
  read,
  merge,
  poll,
}: {
  readonly queryKey: QueryKey;
  readonly cursor: string | null;
  readonly enabled: boolean;
  readonly read: (
    cursor: string | null,
    context: { readonly signal: AbortSignal },
  ) => Promise<OperationsRead<P>>;
  readonly merge: (first: P, pages: readonly P[]) => P;
  readonly poll: (first: OperationsRead<P> | undefined) => number | false;
}) {
  return infiniteQueryOptions({
    queryKey,
    initialPageParam: cursor,
    enabled,
    retry: false,
    retryOnMount: false,
    staleTime: 10_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchIntervalInBackground: false,
    queryFn: async (context) => {
      const { pageParam, client } = context;
      const result = await read(pageParam, context);
      const previous =
        client.getQueryData<InfiniteData<OperationsRead<P>>>(queryKey);
      if (
        !result.ok &&
        (pageParam !== cursor || (previous?.pages.length ?? 0) > 1)
      ) {
        throw new RangeReadError(result.failure);
      }
      return result;
    },
    getNextPageParam: (last, _pages, _cursor, cursors) =>
      last.ok &&
      last.model.nextCursor !== null &&
      !cursors.includes(last.model.nextCursor)
        ? last.model.nextCursor
        : undefined,
    select: ({ pages }: InfiniteData<OperationsRead<P>, string | null>) => {
      const first = pages[0]!;
      if (!first.ok || pages.length === 1) return first;
      return {
        ok: true as const,
        model: merge(
          first.model,
          pages.flatMap((page) => (page.ok ? [page.model] : [])),
        ),
      };
    },
    refetchInterval: (query) =>
      query.state.error === null ? poll(query.state.data?.pages[0]) : false,
  });
}

/** Stable identity is supplied by each list; its original order wins. */
export function uniqueRangeRows<T>(
  rows: readonly T[],
  identity: (row: T) => string,
): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const id = identity(row);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

export function canShowRetainedRange(query: {
  readonly data: { readonly ok: boolean } | undefined;
  readonly error: unknown;
}): boolean {
  return (
    query.data?.ok === true &&
    !(
      query.error instanceof ApiReadError &&
      (query.error.category === "unauthorized" ||
        query.error.category === "forbidden")
    )
  );
}

export function rangeNeedsRebuild(error: unknown): boolean {
  return (
    error instanceof RangeReadError &&
    (error.failure.kind === "rejected" || error.failure.kind === "stale_page")
  );
}
