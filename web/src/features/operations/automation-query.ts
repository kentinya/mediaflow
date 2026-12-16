/**
 * TanStack Query boundaries for the V2 Automation journey.
 *
 * Reads are ordinary bounded queries; mutations are owned by the pages that
 * submit them. Every query and mutation disables automatic retry so an
 * ambiguous admission, rejection or 401/403 is never replayed silently: the
 * operator reads the current durable state and decides.
 */

import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  fetchAutomationDefinitions,
  fetchAutomationMetrics,
  fetchAutomationOccurrences,
  fetchAutomationRecords,
  type AutomationInventoryQueryOptions,
  type AutomationRecordsQueryOptions,
  type AutomationRecordsRead,
} from "../../shared/api/api-client";
import type { OperationsFailure } from "../../shared/api/api-client";

export const automationListQueryKey = "operations.automation-list" as const;

/**
 * The bounded Automation inventory read.
 *
 * The submitted filters and page cursor are part of the query key, so a page
 * can never be rendered from a different filter state's rows: changing any
 * filter is a new server read, and a cursor is only ever taken from the
 * response to the identical state.
 */
export function automationListQueryOptions(
  token: string | null,
  options: AutomationInventoryQueryOptions = {},
  enabled = true,
) {
  const submitted = {
    ...options,
    sort: options.sort ?? "id",
    limit: options.limit ?? 20,
  };
  return queryOptions({
    // The key names each submitted value explicitly: an object identity would
    // mint a new key on every render and turn the page into an endless
    // refetch loop.
    queryKey: [
      automationListQueryKey,
      submitted.q ?? null,
      submitted.enabled ?? null,
      submitted.library ?? null,
      submitted.sort ?? null,
      submitted.direction ?? null,
      submitted.limit ?? null,
      submitted.cursor ?? null,
    ],
    queryFn: () => fetchAutomationDefinitions(token, submitted),
    enabled: token !== null && enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 5_000,
  });
}

export const automationMetricsQueryKey =
  "operations.automation-metrics" as const;

export function automationMetricsQueryOptions(
  token: string | null,
  enabled = true,
) {
  return queryOptions({
    queryKey: [automationMetricsQueryKey],
    queryFn: () => fetchAutomationMetrics(token),
    enabled: token !== null && enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 5_000,
  });
}

export const automationRecordsQueryKey =
  "operations.automation-records" as const;

/**
 * The records request failed after a readable range was already available.
 * The bounded failure travels with the error so a continuation can distinguish
 * an unusable cursor (rebuild from the first batch) from a temporary failure
 * (retry only the failed batch).
 */
export class AutomationRecordsReadError extends Error {
  constructor(readonly failure: OperationsFailure) {
    super(failure.title);
    this.name = "AutomationRecordsReadError";
  }
}

export function automationRecordsInfiniteQueryKey(
  token: string | null,
  options: AutomationRecordsQueryOptions = {},
  scope: string | number = "default",
) {
  return [
    automationRecordsQueryKey,
    token,
    options.definition ?? null,
    options.trigger ?? null,
    options.outcome ?? null,
    options.from ?? null,
    options.to ?? null,
    options.limit ?? 20,
    scope,
  ] as const;
}

export function automationRecordsQueryOptions(
  token: string | null,
  options: AutomationRecordsQueryOptions = {},
  enabled = true,
  scope: string | number = "default",
) {
  const queryKey = automationRecordsInfiniteQueryKey(token, options, scope);
  return infiniteQueryOptions({
    queryKey,
    initialPageParam: null as string | null,
    queryFn: async ({ client, pageParam }) => {
      const result = await fetchAutomationRecords(token, {
        ...options,
        direction: "next",
        limit: 20,
        cursor: pageParam,
      });
      if (!result.ok) {
        const previous = client.getQueryData<{
          readonly pages?: readonly AutomationRecordsRead[];
        }>(queryKey);
        const hasSnapshot = previous?.pages?.some((page) => page.ok) === true;
        // A continuation or a same-condition background reread keeps its
        // readable range and reports the bounded failure on that read.
        if (pageParam !== null || hasSnapshot) {
          throw new AutomationRecordsReadError(result.failure);
        }
      }
      return result;
    },
    getNextPageParam: (last) =>
      last.ok ? (last.model.nextCursor ?? undefined) : undefined,
    enabled: token !== null && enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 5_000,
  });
}

export const automationOccurrencesQueryKey =
  "operations.automation-occurrences" as const;

export function automationOccurrencesQueryOptions(
  token: string | null,
  definitionId: string,
  cursor: string | null,
  direction: "previous" | "next",
  enabled = true,
) {
  return queryOptions({
    queryKey: [automationOccurrencesQueryKey, definitionId, direction, cursor],
    queryFn: () =>
      fetchAutomationOccurrences(token, definitionId, {
        limit: 20,
        cursor,
        direction,
      }),
    enabled: token !== null && definitionId.length > 0 && enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 5_000,
  });
}
