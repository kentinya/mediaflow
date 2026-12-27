import {
  normalizeOrganizeAdmissionOutcome,
  normalizeOrganizeExecution,
  normalizeOrganizeExecutionList,
  normalizeOrganizeIntent,
  normalizeOrganizePreview,
  type OrganizeAdmissionOutcomeModel,
  type OrganizeExecutionListPage,
  type OrganizeExecutionModel,
  type OrganizeIntentModel,
  type OrganizePreviewModel,
} from "../../entities/operations/organize";
import { OperationsApiError } from "./api-errors";
import {
  isSafeIdentifier,
  operationsHeaders,
  type FetchLike,
} from "./api-request";
import {
  operationsFailure,
  type OperationsFailure,
  type OperationsRead,
} from "./operations-read";
import {
  submitOrganizeMutation,
  type OrganizeMutationResult,
} from "./organize-mutation";

export interface SubmitOrganizeIntentOptions {
  readonly scopeKind: "file" | "resourceLibrary";
  readonly fileId?: string | null;
  readonly resourceLibraryId?: string | null;
  /** Current FileIndex identities for a ResourceLibrary-scoped selection. */
  readonly itemIds?: readonly string[] | null;
}

export async function submitOrganizeIntent(
  token: string | null,
  options: SubmitOrganizeIntentOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<OrganizeIntentModel>> {
  const body: Record<string, unknown> = { scopeKind: options.scopeKind };
  if (options.fileId) {
    body.fileId = options.fileId;
  }
  if (options.resourceLibraryId) {
    body.resourceLibraryId = options.resourceLibraryId;
  }
  if (options.itemIds && options.itemIds.length > 0) {
    body.itemIds = [...options.itemIds];
  }
  return submitOrganizeMutation(
    token,
    "/api/operations/organize/intents",
    body,
    normalizeOrganizeIntent,
    fetchImpl,
  );
}

export type OrganizeIntentRead =
  | { readonly ok: true; readonly model: OrganizeIntentModel }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchOrganizeIntent(
  _sessionIdentity: string | null,
  intentId: string,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeIntentRead> {
  if (!isSafeIdentifier(intentId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/intents/${encodeURIComponent(intentId)}`,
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
  if (response.status >= 500) {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  if (!response.ok) {
    return { ok: false, failure: operationsFailure("rejected") };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return { ok: true, model: normalizeOrganizeIntent(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export interface UpdateOrganizeChoiceOptions {
  readonly intentId: string;
  readonly itemId: string;
  readonly expectedVersion: number;
  readonly expectedItemVersion: number;
  readonly recognitionTypeId?: string;
  readonly namingPolicyId?: string;
  readonly classificationPolicyId?: string;
  readonly organizePolicyId?: string;
  /**
   * The pinned metadata identity already carried by the intent item.  The
   * backend validates it against durable source-linked evidence; it is not a
   * free-form provider payload.
   */
  readonly metadata?: {
    readonly provider: string | null;
    readonly providerId: string | null;
    readonly mediaType: string | null;
    readonly title: string | null;
    readonly year: number | null;
  } | null;
}

export async function updateOrganizeChoice(
  token: string | null,
  options: UpdateOrganizeChoiceOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<OrganizeIntentModel>> {
  if (
    !isSafeIdentifier(options.intentId) ||
    !isSafeIdentifier(options.itemId)
  ) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  const body: Record<string, unknown> = {
    expectedVersion: options.expectedVersion,
    expectedItemVersion: options.expectedItemVersion,
  };
  for (const field of [
    "recognitionTypeId",
    "namingPolicyId",
    "classificationPolicyId",
    "organizePolicyId",
  ] as const) {
    const value = options[field];
    if (value !== undefined) {
      body[field] = value;
    }
  }
  if (options.metadata !== undefined) {
    body["metadata"] =
      options.metadata === null
        ? null
        : {
            provider: options.metadata.provider,
            providerId: options.metadata.providerId,
            mediaType: options.metadata.mediaType,
            title: options.metadata.title,
            year: options.metadata.year,
          };
  }
  return submitOrganizeMutation(
    token,
    `/api/operations/organize/intents/${encodeURIComponent(options.intentId)}/items/${encodeURIComponent(options.itemId)}/choice`,
    body,
    normalizeOrganizeIntent,
    fetchImpl,
  );
}

export interface SubmitOrganizePreviewOptions {
  readonly intentId: string;
  readonly expectedVersion: number;
}

/**
 * Request the durable organize analysis of one intent's own organize run.
 *
 * The request only records one versioned durable stage: the resident Worker
 * runs the complete zero-mutation analysis and links the exact plan on the
 * same run.  The response is the refreshed durable intent document, whose
 * `analysis` projection carries the real stage and whose `latestPlan` names
 * the plan once the Worker has linked it.
 */
export async function submitOrganizePreview(
  token: string | null,
  options: SubmitOrganizePreviewOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<OrganizeIntentModel>> {
  if (!isSafeIdentifier(options.intentId)) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  return submitOrganizeMutation(
    token,
    `/api/operations/organize/intents/${encodeURIComponent(options.intentId)}/previews`,
    { expectedVersion: options.expectedVersion },
    normalizeOrganizeIntent,
    fetchImpl,
  );
}

export type OrganizePreviewRead =
  | { readonly ok: true; readonly model: OrganizePreviewModel }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchOrganizePreviewDetail(
  _sessionIdentity: string | null,
  previewId: string,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizePreviewRead> {
  if (!isSafeIdentifier(previewId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/previews/${encodeURIComponent(previewId)}`,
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
  if (response.status >= 500) {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  if (!response.ok) {
    return { ok: false, failure: operationsFailure("rejected") };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return { ok: true, model: normalizeOrganizePreview(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export interface ExecuteOrganizePreviewOptions {
  readonly previewId: string;
  readonly itemIds: readonly string[];
  readonly expectedIntentVersion: number;
  readonly allowOverwrite?: boolean;
  readonly allowSourceCleanup?: boolean;
  /**
   * The exact Task-owned plan summary this confirmation reviewed.
   *
   * A recovery confirmation names the durable preparation so admission can
   * preserve the actor, checkpoint and preparation-to-execution link.  A normal
   * intent Execute leaves it unset.
   */
  readonly preparationId?: string | null;
}

/**
 * The one meaningful Web Execute action.
 *
 * The browser sends only the reviewed selection, its optimistic intent
 * version, the explicit confirmation and the destructive choices the operator
 * actually made. Everything else (short-lived one-shot authority, digests,
 * tokens and plans) stays on the server.
 */
export async function executeOrganizePreview(
  token: string | null,
  options: ExecuteOrganizePreviewOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<OrganizeExecutionModel>> {
  if (
    !isSafeIdentifier(options.previewId) ||
    (options.preparationId != null && !isSafeIdentifier(options.preparationId))
  ) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  const body: Record<string, unknown> = {
    confirmation: true,
    itemIds: [...options.itemIds],
    expectedIntentVersion: options.expectedIntentVersion,
    // Keep both effect decisions explicit in the bounded request. `false` is
    // meaningful evidence that this exact selection did not request that
    // authority; omission would make it impossible for a caller/test to prove
    // the submitted selection was not broader than the reviewed effects.
    allowOverwrite: options.allowOverwrite === true,
    allowSourceCleanup: options.allowSourceCleanup === true,
  };
  if (options.preparationId != null) {
    body.preparationId = options.preparationId;
  }
  return submitOrganizeMutation(
    token,
    `/api/operations/organize/previews/${encodeURIComponent(options.previewId)}/execute`,
    body,
    normalizeOrganizeExecution,
    fetchImpl,
  );
}

export interface OrganizeAdmissionReconciliationOptions {
  readonly previewId: string;
  readonly itemIds: readonly string[];
  readonly expectedIntentVersion: number;
  readonly allowOverwrite: boolean;
  readonly allowSourceCleanup: boolean;
}

export type OrganizeAdmissionOutcomeRead =
  | { readonly ok: true; readonly model: OrganizeAdmissionOutcomeModel }
  | { readonly ok: false; readonly failure: OperationsFailure };

/**
 * The one bounded admission-outcome reconciliation read for a submitted
 * Execute whose response was lost, malformed or never arrived.
 *
 * The browser re-submits only the reviewed selection it already submitted
 * (never authority material), and the server answers strictly from durable
 * admission records bound to the reading principal. This read admits no work,
 * mints or reissues no authority and never replays a mutation: it exists so a
 * transport failure is never answered with an unproven "nothing was
 * submitted" claim or an automatic second Execute.
 */
export async function fetchOrganizeAdmissionOutcome(
  _sessionIdentity: string | null,
  options: OrganizeAdmissionReconciliationOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeAdmissionOutcomeRead> {
  if (
    !isSafeIdentifier(options.previewId) ||
    options.itemIds.length === 0 ||
    options.itemIds.length > 100 ||
    options.itemIds.some((itemId) => !isSafeIdentifier(itemId)) ||
    !Number.isInteger(options.expectedIntentVersion) ||
    options.expectedIntentVersion < 1
  ) {
    return { ok: false, failure: operationsFailure("rejected") };
  }
  const params = new URLSearchParams();
  params.set("itemIds", [...options.itemIds].join(","));
  params.set("expectedIntentVersion", String(options.expectedIntentVersion));
  params.set("allowOverwrite", options.allowOverwrite ? "true" : "false");
  params.set(
    "allowSourceCleanup",
    options.allowSourceCleanup ? "true" : "false",
  );
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/previews/${encodeURIComponent(
        options.previewId,
      )}/admission?${params.toString()}`,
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
  if (response.status >= 500) {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  if (!response.ok) {
    return { ok: false, failure: operationsFailure("rejected") };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return { ok: true, model: normalizeOrganizeAdmissionOutcome(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export interface OrganizeExecutionListQueryOptions {
  readonly previewId?: string | null;
  readonly intentId?: string | null;
  readonly limit?: number;
}

export async function fetchOrganizeExecutions(
  _sessionIdentity: string | null,
  options: OrganizeExecutionListQueryOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OperationsRead<OrganizeExecutionListPage>> {
  const params = new URLSearchParams();
  if (options.previewId) {
    params.set("previewId", options.previewId);
  }
  if (options.intentId) {
    params.set("intentId", options.intentId);
  }
  if (options.limit !== undefined) {
    params.set("limit", String(options.limit));
  }
  if (params.toString().length === 0) {
    return { ok: false, failure: operationsFailure("rejected") };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/executions?${params.toString()}`,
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
  if (response.status >= 500) {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  if (!response.ok) {
    return { ok: false, failure: operationsFailure("rejected") };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return { ok: true, model: normalizeOrganizeExecutionList(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}
