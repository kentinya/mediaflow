/** Automation inventory, execution records, and checked definition commands. */

import {
  normalizeAutomationActiveConfiguration,
  normalizeAutomationDefinition,
  normalizeAutomationDefinitionsPage,
  normalizeAutomationMetrics,
  normalizeAutomationOccurrencesPage,
  normalizeAutomationPreview,
  normalizeAutomationRecordsPage,
  normalizeAutomationPreviewItemsPage,
  type AutomationActiveConfigurationModel,
  type AutomationDefinitionModel,
  type AutomationDefinitionsPage,
  type AutomationMetricsModel,
  type AutomationOccurrencesPage,
  type AutomationRecordsPage,
  type AutomationPreviewItemsPage,
  type AutomationPreviewModel,
} from "../../entities/operations/automation";
import {
  normalizeAutomationFormAuthority,
  normalizeAutomationCopyCandidate,
  normalizeAutomationCopyIntent,
  normalizeAutomationEditProjection,
  normalizeAutomationPublication,
  normalizeAutomationPublicationReconciliation,
  normalizeAutomationRemovalImpact,
  normalizeAutomationRemovalIntent,
  normalizeAutomationSchedulePreview,
  type AutomationDefinitionFormAuthorityModel,
  type AutomationCopyCandidateModel,
  type AutomationCopyIntentModel,
  type AutomationEditProjectionModel,
  type AutomationPublicationModel,
  type AutomationPublicationReconciliationModel,
  type AutomationRemovalImpactModel,
  type AutomationRemovalIntentModel,
  type AutomationSchedulePreviewModel,
} from "../../entities/operations/automation-lifecycle";

import { readRecord } from "../../entities/shared/normalize";
import { OperationsApiError } from "./api-errors";
import {
  normalizeMutationFailureDetails,
  submitApiMutation,
  type ApiMutationResult,
} from "./api-mutation";
import {
  isSafeIdentifier,
  operationsHeaders,
  readErrorEnvelope,
  type FetchLike,
} from "./api-request";
import { operationsFailure, type OperationsFailure } from "./operations-read";

export type AutomationDefinitionsRead =
  | { readonly ok: true; readonly model: AutomationDefinitionsPage }
  | { readonly ok: false; readonly failure: OperationsFailure };

/**
 * The submitted Automation inventory read basis.
 *
 * Every filter is a server-side query parameter: the page never filters a
 * partial list in the browser and never derives a total or a metric from the
 * rows it happens to hold. The cursor is only ever taken from the response to
 * the identical filter state.
 */
export interface AutomationInventoryQueryOptions {
  readonly q?: string | null;
  readonly enabled?: boolean | null;
  readonly library?: string | null;
  readonly sort?: string | null;
  readonly direction?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export function automationDefinitionsUrl(
  options: AutomationInventoryQueryOptions = {},
): string {
  const params = new URLSearchParams();
  if (options.q) params.set("q", options.q);
  if (options.enabled !== null && options.enabled !== undefined) {
    params.set("enabled", options.enabled ? "true" : "false");
  }
  if (options.library) params.set("library", options.library);
  if (options.sort) params.set("sort", options.sort);
  if (options.direction) params.set("direction", options.direction);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.cursor) params.set("cursor", options.cursor);
  const qs = params.toString();
  return `/api/operations/automation/task-definitions${qs ? `?${qs}` : ""}`;
}

export async function fetchAutomationDefinitions(
  _sessionIdentity: string | null,
  options: AutomationInventoryQueryOptions = {},
  fetchImpl: FetchLike = fetch,
): Promise<AutomationDefinitionsRead> {
  let response: Response;
  try {
    response = await fetchImpl(automationDefinitionsUrl(options), {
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
    // A stale page cursor is a bounded, recoverable read condition of its own:
    // the submitted cursor names a boundary definition that is no longer part
    // of this population. Reporting it as a generic unavailable runtime would
    // send the operator to reload the runtime instead of these same filters.
    return {
      ok: false,
      failure: (await isStalePageResponse(response))
        ? operationsFailure("stale_page")
        : operationsFailure("unavailable"),
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return { ok: true, model: normalizeAutomationDefinitionsPage(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

/** One same-version operator row read by exact definition ID. */
export type AutomationTaskDefinitionRowRead =
  | {
      readonly ok: true;
      readonly model: {
        readonly definition: AutomationDefinitionModel;
        readonly activeConfiguration: AutomationActiveConfigurationModel | null;
      };
    }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchAutomationTaskDefinitionRow(
  _sessionIdentity: string | null,
  definitionId: string,
  fetchImpl: FetchLike = fetch,
): Promise<AutomationTaskDefinitionRowRead> {
  if (!isSafeIdentifier(definitionId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/automation/task-definitions/${encodeURIComponent(definitionId)}`,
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
    const source = payload as Record<string, unknown>;
    return {
      ok: true,
      model: {
        definition: normalizeAutomationDefinition(
          source["definition"],
          "definition",
          { withReadiness: false },
        ),
        activeConfiguration: normalizeAutomationActiveConfiguration(
          source["activeConfiguration"],
        ),
      },
    };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export type AutomationMetricsRead =
  | { readonly ok: true; readonly model: AutomationMetricsModel }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchAutomationMetrics(
  _sessionIdentity: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<AutomationMetricsRead> {
  let response: Response;
  try {
    response = await fetchImpl("/api/operations/automation/metrics", {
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
    return { ok: true, model: normalizeAutomationMetrics(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export interface AutomationRecordsQueryOptions {
  readonly definition?: string | null;
  readonly trigger?: string | null;
  readonly status?: string | null;
  /** Records-only result filter; status retains the raw API contract. */
  readonly outcome?: string | null;
  readonly from?: string | null;
  readonly to?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
  /**
   * The paging direction of the submitted cursor.
   *
   * The backend refuses a cursor whose direction does not match, so the client
   * must carry it: a "previous" turn that submitted only the cursor was
   * rejected, and backwards paging through the real UI never worked.
   */
  readonly direction?: "next" | "previous" | null;
}

export function automationRecordsUrl(
  options: AutomationRecordsQueryOptions = {},
): string {
  const params = new URLSearchParams();
  if (options.definition) params.set("definition", options.definition);
  if (options.trigger) params.set("trigger", options.trigger);
  if (options.status) params.set("status", options.status);
  if (options.outcome) params.set("outcome", options.outcome);
  if (options.from) params.set("from", options.from);
  if (options.to) params.set("to", options.to);
  if (options.direction) params.set("direction", options.direction);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.cursor) params.set("cursor", options.cursor);
  const qs = params.toString();
  return `/api/operations/automation/records${qs ? `?${qs}` : ""}`;
}

export type AutomationRecordsRead =
  | { readonly ok: true; readonly model: AutomationRecordsPage }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchAutomationRecords(
  _sessionIdentity: string | null,
  options: AutomationRecordsQueryOptions = {},
  fetchImpl: FetchLike = fetch,
): Promise<AutomationRecordsRead> {
  let response: Response;
  try {
    response = await fetchImpl(automationRecordsUrl(options), {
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
    return {
      ok: false,
      failure: operationsFailure(
        response.status === 400 || response.status === 409
          ? "rejected"
          : "unavailable",
      ),
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return { ok: true, model: normalizeAutomationRecordsPage(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export type AutomationPreviewRead =
  | { readonly ok: true; readonly model: AutomationPreviewModel }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchAutomationPreview(
  _sessionIdentity: string | null,
  definitionId: string,
  previewId: string,
  fetchImpl: FetchLike = fetch,
): Promise<AutomationPreviewRead> {
  if (!isSafeIdentifier(definitionId) || !isSafeIdentifier(previewId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/automation/task-definitions/${encodeURIComponent(definitionId)}/previews/${encodeURIComponent(previewId)}`,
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
    return { ok: true, model: normalizeAutomationPreview(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export type AutomationPreviewItemsRead =
  | { readonly ok: true; readonly model: AutomationPreviewItemsPage }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchAutomationPreviewItems(
  _sessionIdentity: string | null,
  definitionId: string,
  previewId: string,
  options: { readonly limit?: number; readonly after?: number | null } = {},
  fetchImpl: FetchLike = fetch,
): Promise<AutomationPreviewItemsRead> {
  if (!isSafeIdentifier(definitionId) || !isSafeIdentifier(previewId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  const params = new URLSearchParams();
  params.set("limit", String(options.limit ?? 100));
  if (options.after !== null && options.after !== undefined) {
    params.set("after", String(options.after));
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/automation/task-definitions/${encodeURIComponent(definitionId)}/previews/${encodeURIComponent(previewId)}/items?${params.toString()}`,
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
    return { ok: true, model: normalizeAutomationPreviewItemsPage(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export type AutomationOccurrencesRead =
  | { readonly ok: true; readonly model: AutomationOccurrencesPage }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchAutomationOccurrences(
  _sessionIdentity: string | null,
  definitionId: string,
  options: {
    readonly limit?: number;
    readonly cursor?: string | null;
    readonly direction?: "previous" | "next";
  } = {},
  fetchImpl: FetchLike = fetch,
): Promise<AutomationOccurrencesRead> {
  if (!isSafeIdentifier(definitionId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  const params = new URLSearchParams();
  params.set("limit", String(options.limit ?? 20));
  const cursor = options.cursor ?? null;
  if (cursor !== null) {
    if (options.direction === "previous") {
      params.set("before", cursor);
    } else {
      params.set("after", cursor);
    }
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/automation/task-definitions/${encodeURIComponent(definitionId)}/occurrences?${params.toString()}`,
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
    return { ok: true, model: normalizeAutomationOccurrencesPage(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export interface CreateAutomationDefinitionOptions {
  readonly revisionId: string;
  readonly expectedVersion: number;
  readonly object: Record<string, unknown>;
}

export async function createAutomationDefinition(
  token: string | null,
  options: CreateAutomationDefinitionOptions,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<{ readonly id: string | null }>> {
  if (!isSafeIdentifier(options.revisionId)) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "POST",
    "/api/automation/task-definitions",
    {
      revisionId: options.revisionId,
      expectedVersion: options.expectedVersion,
      object: options.object,
    },
    (payload) => {
      const source = readRecord(payload, "automation_definition_mutation");
      const value = source["automationTaskDefinition"];
      const id =
        value !== null && typeof value === "object" && !Array.isArray(value)
          ? (value as Record<string, unknown>)["id"]
          : null;
      return { id: typeof id === "string" ? id : null };
    },
    fetchImpl,
  );
}

export interface ValidateAutomationDraftOptions {
  readonly revisionId: string;
}

export async function validateAutomationDraft(
  token: string | null,
  options: ValidateAutomationDraftOptions,
  fetchImpl: FetchLike = fetch,
): Promise<
  ApiMutationResult<{ readonly validationErrors: readonly string[] }>
> {
  if (!isSafeIdentifier(options.revisionId)) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "POST",
    `/api/configuration/revisions/${encodeURIComponent(options.revisionId)}/validate`,
    {},
    (payload) => {
      const source = readRecord(payload, "automation_draft_validation");
      const errors = source["validationErrors"];
      const list = Array.isArray(errors)
        ? errors.filter((item): item is string => typeof item === "string")
        : [];
      return { validationErrors: list };
    },
    fetchImpl,
  );
}

export interface CreateAutomationPreviewOptions {
  readonly definitionId: string;
}

export async function createAutomationPreview(
  token: string | null,
  options: CreateAutomationPreviewOptions,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<{ readonly previewId: string }>> {
  if (!isSafeIdentifier(options.definitionId)) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "POST",
    `/api/automation/task-definitions/${encodeURIComponent(options.definitionId)}/preview`,
    {},
    (payload) => {
      const source = readRecord(payload, "automation_preview_created");
      return { previewId: String(source["previewId"] ?? "") };
    },
    fetchImpl,
  );
}

/**
 * Whether this response is the backend's bounded stale-page refusal.
 *
 * The code alone is not enough: the same route answers other refusals, so the
 * status is checked too. A body that cannot be read stays a generic read
 * failure instead of asserting a recoverable page condition it never proved.
 */
async function isStalePageResponse(response: Response): Promise<boolean> {
  if (response.status !== 409) return false;
  try {
    const payload = (await response.clone().json()) as {
      error?: { code?: unknown };
    };
    return payload?.error?.code === "stale_page";
  } catch {
    return false;
  }
}

/** Convert one reconciled durable rejection into the ordinary refusal shape. */
export function automationRejectionResult(rejection: {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown> | null;
}): ApiMutationResult<never> {
  const details = normalizeMutationFailureDetails(rejection.details);
  return {
    ok: false,
    status: rejection.status,
    code: rejection.code,
    ...(details === undefined ? {} : { details }),
  };
}

async function fetchAutomationDocument<T>(
  _sessionIdentity: string | null,
  url: string,
  normalize: (payload: unknown) => T,
  fetchImpl: FetchLike,
): Promise<ApiMutationResult<T>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    return { ok: false, status: 0, code: "transport_unavailable" };
  }
  if (response.status === 401) {
    return { ok: false, status: 401, code: "unauthorized" };
  }
  if (response.status === 403) {
    return { ok: false, status: 403, code: "forbidden" };
  }
  if (!response.ok) {
    const envelope = await readErrorEnvelope(response);
    const code =
      typeof envelope.code === "string" && envelope.code.length > 0
        ? envelope.code
        : "request_rejected";
    const details = normalizeMutationFailureDetails(envelope.details);
    return {
      ok: false,
      status: response.status,
      code,
      ...(details === undefined ? {} : { details }),
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
  try {
    return { ok: true, status: response.status, model: normalize(payload) };
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
}

// --- Focused Automation definition lifecycle -----------------------------

export const AUTOMATION_DEFINITIONS_BASE =
  "/api/operations/automation/definitions";

export interface AutomationDefinitionAuthority {
  readonly expectedRevisionId: string;
  readonly expectedVersion: number;
  readonly expectedDigest: string;
}

async function submitAutomationDefinitionCommand<T>(
  token: string | null,
  method: "POST" | "PUT" | "DELETE",
  url: string,
  body: Record<string, unknown>,
  normalize: (payload: unknown) => T,
  fetchImpl: FetchLike,
): Promise<ApiMutationResult<T>> {
  return submitApiMutation(token, method, url, body, normalize, fetchImpl);
}

export async function fetchAutomationFormAuthority(
  token: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<AutomationDefinitionFormAuthorityModel>> {
  return fetchAutomationDocument(
    token,
    AUTOMATION_DEFINITIONS_BASE,
    normalizeAutomationFormAuthority,
    fetchImpl,
  );
}

export async function fetchAutomationEditProjection(
  token: string | null,
  definitionId: string,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<AutomationEditProjectionModel>> {
  if (!isSafeIdentifier(definitionId))
    return { ok: false, status: 400, code: "invalid_request" };
  return fetchAutomationDocument(
    token,
    `${AUTOMATION_DEFINITIONS_BASE}/${encodeURIComponent(definitionId)}`,
    normalizeAutomationEditProjection,
    fetchImpl,
  );
}

export async function fetchAutomationCopyCandidate(
  token: string | null,
  definitionId: string,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<AutomationCopyCandidateModel>> {
  if (!isSafeIdentifier(definitionId))
    return { ok: false, status: 400, code: "invalid_request" };
  return fetchAutomationDocument(
    token,
    `${AUTOMATION_DEFINITIONS_BASE}/${encodeURIComponent(definitionId)}/copy-candidate`,
    normalizeAutomationCopyCandidate,
    fetchImpl,
  );
}

/**
 * Reconcile one submitted-but-unconfirmed Copy command from durable truth.
 * A transport-lost Copy response is an unknown outcome, not a rejection; this
 * read resolves whether the command actually published before any deliberate
 * resubmission is allowed.
 */
export async function fetchAutomationCopyIntent(
  token: string | null,
  definitionId: string,
  fetchImpl: FetchLike = fetch,
  query = "",
): Promise<ApiMutationResult<AutomationCopyIntentModel>> {
  if (!isSafeIdentifier(definitionId))
    return { ok: false, status: 400, code: "invalid_request" };
  // The optional query binds the reconciliation to the exact submitted intent:
  // the observed Active identity the lost Copy command was submitted against.
  // Without it the read still resolves durable evidence, but a later
  // submission's copy is never named as this intent's result.
  return fetchAutomationDocument(
    token,
    `${AUTOMATION_DEFINITIONS_BASE}/${encodeURIComponent(definitionId)}/copy-intent${query}`,
    normalizeAutomationCopyIntent,
    fetchImpl,
  );
}

/** Read the exact durable outcome of one lost Automation removal command. */
export async function fetchAutomationRemovalIntent(
  token: string | null,
  definitionId: string,
  fetchImpl: FetchLike = fetch,
  query = "",
): Promise<ApiMutationResult<AutomationRemovalIntentModel>> {
  if (!isSafeIdentifier(definitionId))
    return { ok: false, status: 400, code: "invalid_request" };
  return fetchAutomationDocument(
    token,
    `${AUTOMATION_DEFINITIONS_BASE}/${encodeURIComponent(definitionId)}/removal-intent${query}`,
    normalizeAutomationRemovalIntent,
    fetchImpl,
  );
}

export async function reconcileAutomationPublicationFocused(
  token: string | null,
  definitionId: string,
  command: Record<string, unknown>,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<AutomationPublicationReconciliationModel>> {
  if (!isSafeIdentifier(definitionId))
    return { ok: false, status: 400, code: "invalid_request" };
  return submitAutomationDefinitionCommand(
    token,
    "POST",
    `${AUTOMATION_DEFINITIONS_BASE}/${encodeURIComponent(definitionId)}/publication-intent`,
    command,
    normalizeAutomationPublicationReconciliation,
    fetchImpl,
  );
}

export async function fetchAutomationRemovalImpact(
  token: string | null,
  definitionId: string,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<AutomationRemovalImpactModel>> {
  if (!isSafeIdentifier(definitionId))
    return { ok: false, status: 400, code: "invalid_request" };
  return fetchAutomationDocument(
    token,
    `${AUTOMATION_DEFINITIONS_BASE}/${encodeURIComponent(definitionId)}/removal-impact`,
    normalizeAutomationRemovalImpact,
    fetchImpl,
  );
}

/** Zero-mutation upcoming-run calculation; it persists nothing. */
export async function previewAutomationSchedule(
  token: string | null,
  options: {
    readonly candidate: Record<string, unknown>;
    readonly objectId: string | null;
  },
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<AutomationSchedulePreviewModel>> {
  return submitAutomationDefinitionCommand(
    token,
    "POST",
    `${AUTOMATION_DEFINITIONS_BASE}/schedule-preview`,
    { candidate: options.candidate, objectId: options.objectId },
    normalizeAutomationSchedulePreview,
    fetchImpl,
  );
}

/**
 * One checked create Save; the backend validates and activates atomically.
 *
 * ``enabled`` is the explicit optional enablement choice (V2-AUTO-013): it is
 * sent only when the operator actually selected enablement, so an omitted
 * field stays a disabled create and a forged value can never be introduced by
 * this client.
 */
export async function createAutomationDefinitionFocused(
  token: string | null,
  options: {
    readonly object: Record<string, unknown>;
    readonly authority: AutomationDefinitionAuthority;
    readonly enabled?: boolean;
    readonly requestId?: string | null;
  },
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<AutomationPublicationModel>> {
  const body: Record<string, unknown> = {
    object: options.object,
    ...options.authority,
  };
  if (options.enabled === true) {
    body.enabled = true;
  }
  if (options.requestId !== undefined && options.requestId !== null) {
    body.requestId = options.requestId;
  }
  return submitAutomationDefinitionCommand(
    token,
    "POST",
    AUTOMATION_DEFINITIONS_BASE,
    body,
    normalizeAutomationPublication,
    fetchImpl,
  );
}

/** One checked edit Save for the definition the route opened. */
export async function saveAutomationDefinitionFocused(
  token: string | null,
  options: {
    readonly definitionId: string;
    readonly object: Record<string, unknown>;
    readonly authority: AutomationDefinitionAuthority;
    readonly requestId?: string | null;
  },
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<AutomationPublicationModel>> {
  if (!isSafeIdentifier(options.definitionId))
    return { ok: false, status: 400, code: "invalid_request" };
  return submitAutomationDefinitionCommand(
    token,
    "PUT",
    `${AUTOMATION_DEFINITIONS_BASE}/${encodeURIComponent(options.definitionId)}`,
    {
      object: options.object,
      ...options.authority,
      ...(options.requestId === undefined || options.requestId === null
        ? {}
        : { requestId: options.requestId }),
    },
    normalizeAutomationPublication,
    fetchImpl,
  );
}

export async function copyAutomationDefinitionFocused(
  token: string | null,
  options: {
    readonly definitionId: string;
    readonly authority: AutomationDefinitionAuthority;
    readonly object?: Record<string, unknown>;
    readonly requestId?: string;
  },
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<AutomationPublicationModel>> {
  if (!isSafeIdentifier(options.definitionId))
    return { ok: false, status: 400, code: "invalid_request" };
  return submitAutomationDefinitionCommand(
    token,
    "POST",
    `${AUTOMATION_DEFINITIONS_BASE}/${encodeURIComponent(options.definitionId)}/copy`,
    {
      ...options.authority,
      ...(options.object === undefined ? {} : { object: options.object }),
      ...(options.requestId === undefined
        ? {}
        : { requestId: options.requestId }),
    },
    normalizeAutomationPublication,
    fetchImpl,
  );
}

export async function setAutomationDefinitionEnabledFocused(
  token: string | null,
  options: {
    readonly definitionId: string;
    readonly enabled: boolean;
    readonly authority: AutomationDefinitionAuthority;
  },
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<AutomationPublicationModel>> {
  if (
    !isSafeIdentifier(options.definitionId) ||
    typeof options.enabled !== "boolean"
  )
    return { ok: false, status: 400, code: "invalid_request" };
  return submitAutomationDefinitionCommand(
    token,
    "POST",
    `${AUTOMATION_DEFINITIONS_BASE}/${encodeURIComponent(options.definitionId)}/${options.enabled ? "enable" : "disable"}`,
    { ...options.authority },
    normalizeAutomationPublication,
    fetchImpl,
  );
}

/** One checked removal; future unattended authority is revoked first. */
export async function removeAutomationDefinitionFocused(
  token: string | null,
  options: {
    readonly definitionId: string;
    readonly authority: AutomationDefinitionAuthority;
    readonly reason?: string | null;
    readonly requestId?: string;
  },
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<AutomationPublicationModel>> {
  if (!isSafeIdentifier(options.definitionId))
    return { ok: false, status: 400, code: "invalid_request" };
  const body: Record<string, unknown> = { ...options.authority };
  if (options.reason) {
    body.reason = options.reason;
  }
  if (options.requestId !== undefined) {
    body.requestId = options.requestId;
  }
  return submitAutomationDefinitionCommand(
    token,
    "DELETE",
    `${AUTOMATION_DEFINITIONS_BASE}/${encodeURIComponent(options.definitionId)}`,
    body,
    normalizeAutomationPublication,
    fetchImpl,
  );
}
