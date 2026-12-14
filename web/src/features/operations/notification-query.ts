/**
 * TanStack Query boundaries for the V2 Notification journey.
 *
 * Reads are ordinary bounded queries; mutations are owned by the pages that
 * submit them. Every query and mutation disables automatic retry so an
 * ambiguous test, recovery or 401/403 is never replayed silently: the
 * operator reads the current durable state and decides.
 */

import { queryOptions } from "@tanstack/react-query";
import type { FetchLike } from "../../shared/api/api-client";
import {
  fetchNotificationDefinition,
  fetchNotificationDefinitionDetail,
  fetchNotificationDefinitions,
  fetchNotificationDeliveries,
  fetchNotificationDeliveryDetail,
} from "../../shared/api/api-client";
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
  return queryOptions({
    queryKey: [notificationListQueryKey],
    queryFn: () => fetchNotificationDefinitions(token),
    enabled: token !== null && enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: "always",
    staleTime: 5_000,
  });
}

export const notificationDefinitionQueryKey =
  "operations.notification-definition" as const;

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
