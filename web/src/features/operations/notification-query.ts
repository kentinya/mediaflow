/**
 * TanStack Query boundaries for the V2 Notification journey.
 *
 * Reads are ordinary bounded queries; mutations are owned by the pages that
 * submit them. Every query and mutation disables automatic retry so an
 * ambiguous test, recovery or 401/403 is never replayed silently: the
 * operator reads the current durable state and decides.
 */

import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import type { FetchLike } from "../../shared/api/api-client";
import type { NotificationDefinitionsRead } from "../../shared/api/api-client";
import {
  fetchNotificationDefinition,
  fetchNotificationDefinitionDetail,
  fetchNotificationDefinitions,
  fetchNotificationDeliveries,
  fetchNotificationDeliveryDetail,
} from "../../shared/api/api-client";
import type { NotificationDefinitionsPage } from "../../entities/operations/notification";
import { OperationsApiError } from "../../shared/api/api-errors";

export const notificationListQueryKey = "operations.notification-list" as const;

/**
 * The read transport of one query: the query's own cancellation signal is
 * carried into the request, so closing or replacing an opening really stops
 * the read it started instead of leaving it in flight.
 */
function readFetch(signal?: AbortSignal): FetchLike {
  return (url, init) => fetch(url, { ...init, signal });
}

export function notificationListQueryOptions(
  token: string | null,
  enabled = true,
) {
  return infiniteQueryOptions({
    queryKey: [notificationListQueryKey, token],
    queryFn: async ({ pageParam }) => {
      const read = await fetchNotificationDefinitions(token, {
        after: pageParam,
      });
      // A failed continuation stays out of the stored pages so the already
      // read rows remain intact and retrying repeats this exact cursor. A
      // failed first page still returns its bounded failure document.
      if (pageParam !== null && !read.ok) {
        throw new Error(read.failure.kind);
      }
      return read;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) =>
      last.ok && last.model.hasMore && last.model.nextAfter !== null
        ? last.model.nextAfter
        : null,
    enabled: token !== null && enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: "always",
    staleTime: 5_000,
  });
}

/** Merge one settled read of every loaded batch, or nothing on failure. */
export function mergeNotificationDefinitionReads(
  pages: readonly NotificationDefinitionsRead[],
): NotificationDefinitionsPage | null {
  if (pages.length === 0) return null;
  if (pages.some((page) => !page.ok)) return null;
  return mergeNotificationDefinitionPages(
    pages.map((page) => (page.ok ? page.model : (undefined as never))),
  );
}

/**
 * Merge the batches already read into one definition view for the exact same
 * Active. Rows keep the server order and an ID appears once, even when a
 * concurrent publish made a boundary overlap. The first batch owns the
 * inventory authority and action facts; the last owns continuation.
 */
export function mergeNotificationDefinitionPages(
  pages: readonly NotificationDefinitionsPage[],
): NotificationDefinitionsPage | null {
  const first = pages[0];
  if (first === undefined) return null;
  const seen = new Set<string>();
  const items = pages
    .flatMap((page) => page.items)
    .filter((item) => {
      if (seen.has(item.document.id)) return false;
      seen.add(item.document.id);
      return true;
    });
  const last = pages[pages.length - 1] ?? first;
  return {
    ...first,
    items,
    returned: items.length,
    truncated: false,
    hasMore: last.hasMore,
    nextAfter: last.nextAfter,
  };
}

/** Every read batch still belongs to the same immutable Active. */
export function notificationDefinitionPagesShareActive(
  pages: readonly NotificationDefinitionsPage[],
): boolean {
  const first = pages[0];
  if (first === undefined) return true;
  return pages.every(
    (page) =>
      page.activeConfiguration?.revisionId ===
      first.activeConfiguration?.revisionId,
  );
}

export const notificationDefinitionQueryKey =
  "operations.notification-definition" as const;

/** Whether a bounded read of the current list proves the same Active remains. */
export async function readNotificationSameActive(
  token: string | null,
  expected: {
    readonly revisionId: string;
  },
): Promise<boolean | null> {
  try {
    const read = await fetchNotificationDefinitions(token);
    if (!read.ok || read.model.activeConfiguration === null) return null;
    return read.model.activeConfiguration.revisionId === expected.revisionId;
  } catch {
    return null;
  }
}

export async function readNotificationIdentifierTaken(
  token: string | null,
  identifier: string,
): Promise<boolean> {
  const result = await fetchNotificationDefinition(token, identifier);
  if (result.ok) return true;
  if (result.failure.kind === "not_found") return false;
  throw new OperationsApiError("unavailable");
}

export function notificationDefinitionQueryOptions(
  token: string | null,
  webhookId: string,
  enabled = true,
) {
  return queryOptions({
    queryKey: [notificationDefinitionQueryKey, webhookId],
    queryFn: () => fetchNotificationDefinition(token, webhookId),
    enabled: token !== null && webhookId.length > 0 && enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 5_000,
  });
}

export const notificationDefinitionDetailQueryKey =
  "operations.notification-definition-detail" as const;

export function notificationDefinitionDetailQueryOptions(
  token: string | null,
  webhookId: string,
  enabled = true,
) {
  return queryOptions({
    queryKey: [notificationDefinitionDetailQueryKey, webhookId],
    queryFn: ({ signal }) =>
      fetchNotificationDefinitionDetail(token, webhookId, readFetch(signal)),
    enabled: token !== null && webhookId.length > 0 && enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // Entering the edit card is an explicit read of this exact definition, so
    // every (re)entry reads it again instead of presenting an earlier answer,
    // including an earlier failure, as this opening's result.
    refetchOnMount: "always",
    staleTime: 0,
  });
}

export const notificationDeliveriesQueryKey =
  "operations.notification-deliveries" as const;

export function notificationDeliveriesQueryOptions(
  token: string | null,
  status: string | null,
  cursor: string | null,
  enabled = true,
  /** A fresh read identity for the same condition and cursor. */
  epoch = 0,
) {
  return queryOptions({
    queryKey: [notificationDeliveriesQueryKey, status ?? "all", cursor, epoch],
    queryFn: () =>
      fetchNotificationDeliveries(token, {
        limit: 20,
        status,
        cursor,
      }),
    enabled: token !== null && enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 5_000,
  });
}

export const notificationDeliveryQueryKey =
  "operations.notification-delivery" as const;

export function notificationDeliveryQueryOptions(
  token: string | null,
  deliveryId: string,
  enabled = true,
) {
  return queryOptions({
    queryKey: [notificationDeliveryQueryKey, deliveryId],
    queryFn: () => fetchNotificationDeliveryDetail(token, deliveryId),
    enabled: token !== null && deliveryId.length > 0 && enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 5_000,
  });
}
