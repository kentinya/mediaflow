/**
 * Bounded Notification reads, checked Webhook commands, and delivery recovery
 * bound to the selected delivery's observed state.
 */

import {
  NOTIFICATION_URI_SAFE_SEGMENT,
  normalizeNotificationDeliveriesPage,
  normalizeNotificationDeliveryDetail,
  normalizeNotificationDefinitionDetail,
  normalizeNotificationDefinitionsPage,
  normalizeNotificationRecoveryResult,
  normalizeWebhookDefinition,
  normalizeWebhookDefinitionMutation,
  normalizeWebhookTestResult,
  type NotificationDeliveriesPage,
  type NotificationDeliveryDetailModel,
  type NotificationDefinitionDetailModel,
  type NotificationDefinitionsPage,
  type NotificationRecoveryResultModel,
  type WebhookDefinitionModel,
  type WebhookDefinitionMutationModel,
  type WebhookTestResultModel,
} from "../../entities/operations/notification";
import { OperationsApiError } from "./api-errors";
import { submitApiMutation, type ApiMutationResult } from "./api-mutation";
import {
  isSafeIdentifier,
  operationsHeaders,
  type FetchLike,
} from "./api-request";
import { operationsFailure, type OperationsFailure } from "./operations-read";

export type NotificationDefinitionsRead =
  | { readonly ok: true; readonly model: NotificationDefinitionsPage }
  | { readonly ok: false; readonly failure: OperationsFailure };

export interface NotificationDefinitionsQuery {
  readonly after?: string | null;
  readonly limit?: number;
}

export async function fetchNotificationDefinitions(
  _sessionIdentity: string | null,
  options: NotificationDefinitionsQuery = {},
  fetchImpl: FetchLike = fetch,
): Promise<NotificationDefinitionsRead> {
  const params = new URLSearchParams();
  if (
    options.after !== undefined &&
    options.after !== null &&
    options.after !== ""
  ) {
    params.set("after", options.after);
  }
  if (options.limit !== undefined) {
    params.set("limit", String(Math.max(1, Math.min(100, options.limit))));
  }
  const encoded = params.toString();
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/notifications/webhooks${encoded === "" ? "" : `?${encoded}`}`,
      {
        method: "GET",
        headers: operationsHeaders(),
      },
    );
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  if (response.status === 401) {
    throw new OperationsApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new OperationsApiError("forbidden");
  }
  if (!response.ok) {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return { ok: true, model: normalizeNotificationDefinitionsPage(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export type NotificationDefinitionRead =
  | { readonly ok: true; readonly model: WebhookDefinitionModel }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchNotificationDefinition(
  _sessionIdentity: string | null,
  webhookId: string,
  fetchImpl: FetchLike = fetch,
): Promise<NotificationDefinitionRead> {
  if (!isSafeIdentifier(webhookId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/notifications/webhooks/${encodeURIComponent(webhookId)}`,
      { method: "GET", headers: operationsHeaders() },
    );
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  if (response.status === 401) {
    throw new OperationsApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new OperationsApiError("forbidden");
  }
  if (response.status === 404) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  if (!response.ok) {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    const source = payload as { webhook?: unknown };
    return {
      ok: true,
      model: normalizeWebhookDefinition(source?.webhook, "webhook"),
    };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export type NotificationDefinitionDetailRead =
  | { readonly ok: true; readonly model: NotificationDefinitionDetailModel }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchNotificationDefinitionDetail(
  _sessionIdentity: string | null,
  webhookId: string,
  fetchImpl: FetchLike = fetch,
): Promise<NotificationDefinitionDetailRead> {
  if (!isSafeIdentifier(webhookId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/notifications/webhooks/${encodeURIComponent(webhookId)}`,
      { method: "GET", headers: operationsHeaders() },
    );
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  if (response.status === 401) {
    throw new OperationsApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new OperationsApiError("forbidden");
  }
  if (response.status === 404) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  if (!response.ok) {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return {
      ok: true,
      model: normalizeNotificationDefinitionDetail(payload),
    };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export interface NotificationDeliveriesQuery {
  readonly limit?: number;
  readonly cursor?: string | null;
}

export type NotificationDeliveriesRead =
  | { readonly ok: true; readonly model: NotificationDeliveriesPage }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchNotificationDeliveries(
  _sessionIdentity: string | null,
  options: NotificationDeliveriesQuery = {},
  fetchImpl: FetchLike = fetch,
): Promise<NotificationDeliveriesRead> {
  const params = new URLSearchParams();
  params.set("limit", String(options.limit ?? 20));
  if (options.cursor !== null && options.cursor !== undefined) {
    params.set("cursor", options.cursor);
  }
  let response: Response;
  try {
    response = await fetchImpl(`/api/notifications?${params.toString()}`, {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  if (response.status === 401) {
    throw new OperationsApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new OperationsApiError("forbidden");
  }
  if (!response.ok) {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return { ok: true, model: normalizeNotificationDeliveriesPage(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export type NotificationDeliveryDetailRead =
  | { readonly ok: true; readonly model: NotificationDeliveryDetailModel }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchNotificationDeliveryDetail(
  _sessionIdentity: string | null,
  deliveryId: string,
  fetchImpl: FetchLike = fetch,
): Promise<NotificationDeliveryDetailRead> {
  if (!isSafeIdentifier(deliveryId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/notifications/deliveries/${encodeURIComponent(deliveryId)}`,
      { method: "GET", headers: operationsHeaders() },
    );
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  if (response.status === 401) {
    throw new OperationsApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new OperationsApiError("forbidden");
  }
  if (response.status === 404) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  if (!response.ok) {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return { ok: true, model: normalizeNotificationDeliveryDetail(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export interface CreateWebhookDefinitionOptions {
  readonly revisionId: string;
  readonly expectedVersion: number;
  readonly object: Record<string, unknown>;
  /** The operator request identity a lost response is reconciled by. */
  readonly submissionId?: string;
}

export async function createWebhookDefinition(
  token: string | null,
  options: CreateWebhookDefinitionOptions,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<WebhookDefinitionMutationModel>> {
  const created = options.object["id"];
  if (
    !isSafeIdentifier(options.revisionId) ||
    typeof created !== "string" ||
    !NOTIFICATION_URI_SAFE_SEGMENT.test(created)
  ) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "POST",
    `/api/configuration/revisions/${encodeURIComponent(options.revisionId)}/objects/webhooks`,
    {
      object: options.object,
      expectedVersion: options.expectedVersion,
      ...(options.submissionId === undefined
        ? {}
        : { submissionId: options.submissionId }),
    },
    (payload) =>
      normalizeWebhookDefinitionMutation(payload, {
        revisionId: options.revisionId,
        expectedVersion: options.expectedVersion,
        documentField: "webhook",
        expectedId: created,
        copySourceId: null,
        copyNewId: null,
        expectedEnabled: null,
        expectedRemoved: false,
      }),
    fetchImpl,
  );
}

export interface SaveWebhookDefinitionOptions {
  readonly revisionId: string;
  readonly webhookId: string;
  readonly expectedVersion: number;
  readonly object: Record<string, unknown>;
  /** The operator request identity a lost response is reconciled by. */
  readonly submissionId?: string;
}

export async function saveWebhookDefinition(
  token: string | null,
  options: SaveWebhookDefinitionOptions,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<WebhookDefinitionMutationModel>> {
  if (
    !isSafeIdentifier(options.revisionId) ||
    !isSafeIdentifier(options.webhookId)
  ) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "PUT",
    `/api/configuration/revisions/${encodeURIComponent(options.revisionId)}/objects/webhooks/${encodeURIComponent(options.webhookId)}`,
    {
      object: options.object,
      expectedVersion: options.expectedVersion,
      ...(options.submissionId === undefined
        ? {}
        : { submissionId: options.submissionId }),
    },
    (payload) =>
      normalizeWebhookDefinitionMutation(payload, {
        revisionId: options.revisionId,
        expectedVersion: options.expectedVersion,
        documentField: "webhook",
        expectedId: options.webhookId,
        copySourceId: null,
        copyNewId: null,
        expectedEnabled: null,
        expectedRemoved: false,
      }),
    fetchImpl,
  );
}

export interface CopyWebhookDefinitionOptions {
  readonly revisionId: string;
  readonly webhookId: string;
  readonly expectedVersion: number;
  readonly newId?: string;
  /**
   * The reviewed copy settings. The editable copy card sends the exact values
   * it displayed; omitting the object keeps the historical server-assembled
   * copy request compatible.
   */
  readonly object?: Record<string, unknown>;
  /** The operator request identity a lost response is reconciled by. */
  readonly submissionId?: string;
}

/**
 * Pin the copy identity before submission so the response can be bound to
 * this exact mutation. This mirrors the managed configuration allocator:
 * "{source}-copy", truncated to leave room for the suffix when necessary.
 */
export function webhookCopyId(webhookId: string): string {
  const base = `${webhookId}-copy`;
  return base.length > 64 ? `${webhookId.slice(0, 58)}-copy` : base;
}

export async function copyWebhookDefinition(
  token: string | null,
  options: CopyWebhookDefinitionOptions,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<WebhookDefinitionMutationModel>> {
  if (
    !isSafeIdentifier(options.revisionId) ||
    !isSafeIdentifier(options.webhookId)
  ) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  if (options.newId !== undefined && !isSafeIdentifier(options.newId)) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  const requestedNewId =
    options.newId ??
    (typeof options.object?.["id"] === "string"
      ? options.object["id"]
      : webhookCopyId(options.webhookId));
  const body: Record<string, unknown> = {
    expectedVersion: options.expectedVersion,
    newId: requestedNewId,
    ...(options.object === undefined ? {} : { object: options.object }),
    ...(options.submissionId === undefined
      ? {}
      : { submissionId: options.submissionId }),
  };
  return submitApiMutation(
    token,
    "POST",
    `/api/configuration/revisions/${encodeURIComponent(options.revisionId)}/objects/webhooks/${encodeURIComponent(options.webhookId)}/copy`,
    body,
    (payload) =>
      normalizeWebhookDefinitionMutation(payload, {
        revisionId: options.revisionId,
        expectedVersion: options.expectedVersion,
        documentField: "object",
        expectedId: null,
        copySourceId: options.webhookId,
        copyNewId: requestedNewId,
        // The managed copy stores and publishes a new, disabled definition.
        expectedEnabled: false,
        expectedRemoved: false,
      }),
    fetchImpl,
  );
}

export interface SetWebhookDefinitionEnabledOptions {
  readonly revisionId: string;
  readonly webhookId: string;
  readonly expectedVersion: number;
  readonly enabled: boolean;
  /** The operator request identity a lost response is reconciled by. */
  readonly submissionId?: string;
}

export async function setWebhookDefinitionEnabled(
  token: string | null,
  options: SetWebhookDefinitionEnabledOptions,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<WebhookDefinitionMutationModel>> {
  if (
    !isSafeIdentifier(options.revisionId) ||
    !isSafeIdentifier(options.webhookId)
  ) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "POST",
    `/api/configuration/revisions/${encodeURIComponent(options.revisionId)}/objects/webhooks/${encodeURIComponent(options.webhookId)}/${options.enabled ? "enable" : "disable"}`,
    {
      expectedVersion: options.expectedVersion,
      ...(options.submissionId === undefined
        ? {}
        : { submissionId: options.submissionId }),
    },
    (payload) =>
      normalizeWebhookDefinitionMutation(payload, {
        revisionId: options.revisionId,
        expectedVersion: options.expectedVersion,
        documentField: "object",
        expectedId: options.webhookId,
        copySourceId: null,
        copyNewId: null,
        expectedEnabled: options.enabled,
        expectedRemoved: false,
      }),
    fetchImpl,
  );
}

export interface DeleteWebhookDefinitionOptions {
  readonly revisionId: string;
  readonly webhookId: string;
  readonly expectedVersion: number;
  /** The operator request identity a lost response is reconciled by. */
  readonly submissionId?: string;
}

/**
 * Remove one Webhook definition from the published configuration.
 *
 * The command publishes the remaining document as the new immutable Active;
 * it never touches a stored delivery, its receiver identity or its recorded
 * effects, and it creates no notification and no media work.
 */
export async function deleteWebhookDefinition(
  token: string | null,
  options: DeleteWebhookDefinitionOptions,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<WebhookDefinitionMutationModel>> {
  if (
    !isSafeIdentifier(options.revisionId) ||
    !isSafeIdentifier(options.webhookId)
  ) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "DELETE",
    `/api/configuration/revisions/${encodeURIComponent(options.revisionId)}/objects/webhooks/${encodeURIComponent(options.webhookId)}`,
    {
      expectedVersion: options.expectedVersion,
      ...(options.submissionId === undefined
        ? {}
        : { submissionId: options.submissionId }),
    },
    (payload) =>
      normalizeWebhookDefinitionMutation(payload, {
        revisionId: options.revisionId,
        expectedVersion: options.expectedVersion,
        documentField: "object",
        expectedId: options.webhookId,
        copySourceId: null,
        copyNewId: null,
        expectedEnabled: null,
        expectedRemoved: true,
      }),
    fetchImpl,
  );
}

export interface TestWebhookDefinitionOptions {
  readonly webhookId: string;
  readonly expectedRevisionId: string;
  readonly expectedVersion: number;
}

export async function testWebhookDefinition(
  token: string | null,
  options: TestWebhookDefinitionOptions,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<WebhookTestResultModel>> {
  if (
    !isSafeIdentifier(options.webhookId) ||
    !isSafeIdentifier(options.expectedRevisionId)
  ) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "POST",
    `/api/operations/notifications/webhooks/${encodeURIComponent(options.webhookId)}/test`,
    {
      expectedRevisionId: options.expectedRevisionId,
      expectedVersion: options.expectedVersion,
    },
    (payload) =>
      normalizeWebhookTestResult(payload, {
        webhookId: options.webhookId,
        revisionId: options.expectedRevisionId,
        version: options.expectedVersion,
      }),
    fetchImpl,
  );
}

export interface TestWebhookDefinitionFormOptions {
  readonly webhookId: string;
  readonly webhook: Record<string, unknown>;
  /** The exact Active baseline this form is edited against. */
  readonly expectedRevisionId: string;
  readonly expectedVersion: number;
}

export async function testWebhookDefinitionForm(
  token: string | null,
  options: TestWebhookDefinitionFormOptions,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<WebhookTestResultModel>> {
  if (!isSafeIdentifier(options.webhookId)) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "POST",
    `/api/operations/notifications/webhooks/${encodeURIComponent(options.webhookId)}/test`,
    {
      webhook: options.webhook,
      expectedRevisionId: options.expectedRevisionId,
      expectedVersion: options.expectedVersion,
    },
    (payload) =>
      normalizeWebhookTestResult(payload, {
        webhookId: options.webhookId,
        revisionId: options.expectedRevisionId,
        version: options.expectedVersion,
      }),
    fetchImpl,
  );
}

export interface RecoverDeliveryOptions {
  readonly deliveryId: string;
  readonly expectedStatus: string;
  readonly expectedUpdatedAt: string;
}

export async function requeueDeadLetterDelivery(
  token: string | null,
  options: RecoverDeliveryOptions,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<NotificationRecoveryResultModel>> {
  if (!isSafeIdentifier(options.deliveryId)) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "POST",
    `/api/notifications/${encodeURIComponent(options.deliveryId)}/requeue`,
    {
      expectedStatus: options.expectedStatus,
      expectedUpdatedAt: options.expectedUpdatedAt,
    },
    (payload) =>
      normalizeNotificationRecoveryResult(payload, {
        deliveryId: options.deliveryId,
        action: "requeue-dead-letter",
        previousStatus: "dead-letter",
      }),
    fetchImpl,
  );
}

export async function resolveStaleDelivery(
  token: string | null,
  options: RecoverDeliveryOptions,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<NotificationRecoveryResultModel>> {
  if (!isSafeIdentifier(options.deliveryId)) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "POST",
    `/api/notifications/${encodeURIComponent(options.deliveryId)}/resolve-stale`,
    {
      expectedStatus: options.expectedStatus,
      expectedUpdatedAt: options.expectedUpdatedAt,
    },
    (payload) =>
      normalizeNotificationRecoveryResult(payload, {
        deliveryId: options.deliveryId,
        action: "resolve-stale",
        previousStatus: "delivering",
      }),
    fetchImpl,
  );
}
