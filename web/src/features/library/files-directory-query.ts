import { infiniteQueryOptions } from "@tanstack/react-query";
import { ApiReadError } from "../../shared/api/api-errors";
import type { AuthorizedReadQuery } from "../../shared/auth/AuthorizedReadBoundary";

type DirectoryPage = {
  readonly entries: readonly { readonly path: string }[];
  readonly hasNext: boolean;
  readonly nextCursor: string | null;
};

export type PageRead =
  | { readonly ok: true; readonly model: DirectoryPage }
  | { readonly ok: false; readonly failure: { readonly kind: string } };

export class FilesContinuationError extends Error {
  constructor(readonly needsRefresh = false) {
    super("Directory continuation failed");
  }
}

export const DIRECTORY_REFRESH_MS = 30_000;

export function filesDirectoryQueryOptions<T extends PageRead>(
  queryKey: readonly unknown[],
  read: (cursor: string | null, signal: AbortSignal) => Promise<T>,
  enabled: boolean,
) {
  return infiniteQueryOptions({
    queryKey,
    enabled,
    initialPageParam: null as string | null,
    retry: false,
    refetchInterval: DIRECTORY_REFRESH_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    queryFn: async ({ pageParam, signal }) => {
      try {
        const result = await read(pageParam, signal);
        if (pageParam !== null && !result.ok) {
          throw new FilesContinuationError(
            result.failure.kind === "invalid_cursor",
          );
        }
        return result;
      } catch (error) {
        if (
          pageParam === null ||
          error instanceof FilesContinuationError ||
          (error instanceof ApiReadError &&
            (error.category === "unauthorized" ||
              error.category === "forbidden"))
        ) {
          throw error;
        }
        throw new FilesContinuationError();
      }
    },
    getNextPageParam: (last, _pages, _cursor, usedCursors) => {
      if (
        !last.ok ||
        !last.model.hasNext ||
        usedCursors.includes(last.model.nextCursor)
      ) {
        return null;
      }
      return last.model.nextCursor;
    },
    select: ({ pages }): T => {
      const [first] = pages;
      if (!first.ok || pages.length === 1) return first;
      const entries = new Map(
        first.model.entries.map((entry) => [entry.path, entry]),
      );
      for (const page of pages.slice(1)) {
        if (!page.ok) continue;
        for (const entry of page.model.entries) entries.set(entry.path, entry);
      }
      return {
        ...first,
        model: { ...first.model, entries: [...entries.values()] },
      };
    },
  });
}

export function directoryReadBoundary<T>(
  query: AuthorizedReadQuery<T>,
): AuthorizedReadQuery<T> {
  return {
    ...query,
    isError:
      query.isError &&
      !(
        query.data !== undefined &&
        query.error instanceof FilesContinuationError
      ),
  };
}
