import {
  normalizeRunInventoryPage,
  normalizeRunOverview,
  RUN_STATUSES,
  type RunInventoryPage,
  type RunProblemType,
  type RunStatus,
  type RunSummary,
  type RunView,
} from "../../entities/operations/run";
import {
  normalizeRunProblemFilesPage,
  type RunProblemFilesPage,
} from "../../entities/operations/problem-files";
import {
  normalizeRunItemsPage,
  normalizeRunRecordsPage,
  normalizeRunItemEvidence,
  normalizeRunProblemItemsPage,
  normalizeRunExportPackage,
  type RunExportPackage,
  type RunItemEvidence,
  type RunItemsPage,
  type RunProblemItemsPage,
  type RunRecordsPage,
} from "../../entities/operations/run-detail";
import { OperationsApiError } from "./api-errors";
import {
  isSafeIdentifier,
  operationsHeaders,
  type FetchLike,
} from "./api-request";
import {
  operationsFailure,
  parseOperationsReadResponse,
  type OperationsRead,
  type OperationsFailure,
} from "./operations-read";

// --- Unified run inventory (Slice 42 RO-1/RO-2) ---

export interface RunInventoryQueryOptions {
  readonly status?: RunStatus | null;
  readonly command?: string | null;
  readonly q?: string | null;
  readonly from?: string | null;
  readonly to?: string | null;
  /** Exact bounded historical source scope; cursor-bound with all filters. */
  readonly source?: string | null;
  /** Submit the overlapping attention facet (`attention=true`); a null or
   * absent value reads the unfiltered population. */
  readonly attention?: boolean | null;
  /** One of the nine sibling views; null/absent reads the full population. */
  readonly view?: RunView | null;
  /** One cross-Task recovery problem type; null/absent applies no problem
   * filter beyond the selected view's own predicate. */
  readonly problem?: RunProblemType | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export function runInventoryUrl(options: RunInventoryQueryOptions): string {
  const params = new URLSearchParams();
  if (options.status) params.set("status", options.status);
  if (options.command) params.set("command", options.command);
  if (options.q) params.set("q", options.q);
  if (options.from) params.set("from", options.from);
  if (options.to) params.set("to", options.to);
  if (options.source) params.set("source", options.source);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.cursor) params.set("cursor", options.cursor);
  // The facet is a boolean server parameter: only `attention=true` restricts
  // the population, so an unfiltered read keeps its exact original URL.
  if (options.attention) params.set("attention", "true");
  if (options.view) params.set("view", options.view);
  if (options.problem) params.set("problem", options.problem);
  const qs = params.toString();
  return `/api/operations/runs${qs ? `?${qs}` : ""}`;
}

export type RunInventoryRead =
  | { readonly ok: true; readonly model: RunInventoryPage }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchRunInventory(
  _sessionIdentity: string | null,
  options: RunInventoryQueryOptions = {},
  fetchImpl: FetchLike = fetch,
): Promise<RunInventoryRead> {
  let response: Response;
  try {
    response = await fetchImpl(runInventoryUrl(options), {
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
    return { ok: true, model: normalizeRunInventoryPage(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

// --- Aggregate Attention problem files (Slice 59 / V2-OPS-022) ---

export interface RunProblemFilesQueryOptions {
  /** One of the four current problem types, or null for all problems. */
  readonly problem?: RunProblemType | null;
  readonly from?: string | null;
  readonly to?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export function runProblemFilesUrl(
  options: RunProblemFilesQueryOptions = {},
): string {
  const params = new URLSearchParams();
  if (options.problem) params.set("problem", options.problem);
  if (options.from) params.set("from", options.from);
  if (options.to) params.set("to", options.to);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.cursor) params.set("cursor", options.cursor);
  const qs = params.toString();
  return `/api/operations/problem-items${qs ? `?${qs}` : ""}`;
}

export type RunProblemFilesRead = OperationsRead<RunProblemFilesPage>;

export async function fetchRunProblemFiles(
  _sessionIdentity: string | null,
  options: RunProblemFilesQueryOptions = {},
  fetchImpl: FetchLike = fetch,
): Promise<RunProblemFilesRead> {
  let response: Response;
  try {
    response = await fetchImpl(runProblemFilesUrl(options), {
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
    return { ok: true, model: normalizeRunProblemFilesPage(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export type RunOverviewRead =
  | { readonly ok: true; readonly model: RunSummary }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchRunOverview(
  _sessionIdentity: string | null,
  runId: string,
  fetchImpl: FetchLike = fetch,
): Promise<RunOverviewRead> {
  if (!isSafeIdentifier(runId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/runs/${encodeURIComponent(runId)}`,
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
    return { ok: true, model: normalizeRunOverview(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

// --- Selected-run detail reads (Slice 42 RO-3) ---

export interface RunItemsQueryOptions {
  readonly runId: string;
  /** One modelled disposition filter, or null for the whole population. */
  readonly status?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface RunRecordsQueryOptions {
  readonly runId: string;
  /** One modelled record-kind filter, or null for the whole stream. */
  readonly kind?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

function runDetailBase(runId: string): string {
  return `/api/operations/runs/${encodeURIComponent(runId)}`;
}

export function runItemsUrl(options: RunItemsQueryOptions): string {
  const params = new URLSearchParams();
  if (options.status) params.set("status", options.status);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.cursor) params.set("cursor", options.cursor);
  const qs = params.toString();
  return `${runDetailBase(options.runId)}/items${qs ? `?${qs}` : ""}`;
}

export function runRecordsUrl(options: RunRecordsQueryOptions): string {
  const params = new URLSearchParams();
  if (options.kind) params.set("kind", options.kind);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.cursor) params.set("cursor", options.cursor);
  const qs = params.toString();
  return `${runDetailBase(options.runId)}/records${qs ? `?${qs}` : ""}`;
}

export function runItemEvidenceUrl(runId: string, itemId: string): string {
  return `${runDetailBase(runId)}/items/${encodeURIComponent(itemId)}`;
}

/**
 * One problem-type file page of a recovery list entry (Slice 45 RO-3).
 *
 * The problem type is a closed backend token; the page is server-filtered and
 * server-paged on the same durable predicate the recovery list uses.
 */
export interface RunProblemItemsQueryOptions {
  readonly runId: string;
  readonly problem: RunProblemType;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export function runProblemItemsUrl(
  options: RunProblemItemsQueryOptions,
): string {
  const params = new URLSearchParams();
  params.set("problem", options.problem);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.cursor) params.set("cursor", options.cursor);
  return `${runDetailBase(options.runId)}/problem-items?${params.toString()}`;
}

export function runExportUrl(runId: string, limit: number): string {
  return `${runDetailBase(runId)}/export?limit=${String(limit)}`;
}

export type RunItemsRead = OperationsRead<RunItemsPage>;

export type RunProblemItemsRead = OperationsRead<RunProblemItemsPage>;

export async function fetchRunProblemItems(
  _sessionIdentity: string | null,
  options: RunProblemItemsQueryOptions,
  fetchImpl: FetchLike = fetch,
): Promise<RunProblemItemsRead> {
  if (!isSafeIdentifier(options.runId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(runProblemItemsUrl(options), {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  return parseOperationsReadResponse(response, normalizeRunProblemItemsPage);
}

export async function fetchRunItems(
  _sessionIdentity: string | null,
  options: RunItemsQueryOptions,
  fetchImpl: FetchLike = fetch,
): Promise<RunItemsRead> {
  if (!isSafeIdentifier(options.runId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(runItemsUrl(options), {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  return parseOperationsReadResponse(response, normalizeRunItemsPage);
}

export type RunRecordsRead = OperationsRead<RunRecordsPage>;

export async function fetchRunRecords(
  _sessionIdentity: string | null,
  options: RunRecordsQueryOptions,
  fetchImpl: FetchLike = fetch,
): Promise<RunRecordsRead> {
  if (!isSafeIdentifier(options.runId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(runRecordsUrl(options), {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  return parseOperationsReadResponse(response, normalizeRunRecordsPage);
}

export type RunItemEvidenceRead = OperationsRead<RunItemEvidence>;

export async function fetchRunItemEvidence(
  _sessionIdentity: string | null,
  runId: string,
  itemId: string,
  fetchImpl: FetchLike = fetch,
): Promise<RunItemEvidenceRead> {
  if (!isSafeIdentifier(runId) || !isSafeIdentifier(itemId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(runItemEvidenceUrl(runId, itemId), {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  return parseOperationsReadResponse(response, normalizeRunItemEvidence);
}

/**
 * The run-scoped result package download read.  The backend's bounded error
 * code travels with the failure so the UI can distinguish "no linked Task
 * yet" (409) from a rejected limit (422) or an unavailable export (503)
 * instead of offering an empty download.
 */
export type RunExportRead =
  | {
      readonly ok: true;
      readonly model: RunExportPackage;
      /** The validated raw package exactly as received, kept for the
       * browser-side file download (the normalized model alone would drop
       * the result rows the file must contain). */
      readonly payload: unknown;
    }
  | {
      readonly ok: false;
      readonly failure: OperationsFailure;
      readonly code: string | null;
    };

const EXPORT_CODE_TOKEN = /^[a-z][a-z0-9_]{0,47}$/;

async function exportErrorCode(response: Response): Promise<string | null> {
  try {
    const payload = (await response.json()) as { error?: { code?: unknown } };
    const code = payload?.error?.code;
    return typeof code === "string" && EXPORT_CODE_TOKEN.test(code)
      ? code
      : null;
  } catch {
    return null;
  }
}

export async function fetchRunExportPackage(
  _sessionIdentity: string | null,
  runId: string,
  limit = 100,
  fetchImpl: FetchLike = fetch,
): Promise<RunExportRead> {
  if (!isSafeIdentifier(runId)) {
    return {
      ok: false,
      failure: operationsFailure("not_found"),
      code: null,
    };
  }
  let response: Response;
  try {
    response = await fetchImpl(runExportUrl(runId, limit), {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    return {
      ok: false,
      failure: operationsFailure("unavailable"),
      code: null,
    };
  }
  if (response.status === 401) {
    throw new OperationsApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new OperationsApiError("forbidden");
  }
  if (response.status >= 500) {
    return {
      ok: false,
      failure: operationsFailure("unavailable"),
      code: await exportErrorCode(response),
    };
  }
  if (!response.ok) {
    return {
      ok: false,
      failure: operationsFailure(
        response.status === 404 ? "not_found" : "rejected",
      ),
      code: await exportErrorCode(response),
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return { ok: true, model: normalizeRunExportPackage(payload), payload };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

/** The bounded run-inventory status filter values the backend accepts. */
export const RUN_FILTER_VALUES = {
  statuses: RUN_STATUSES,
} as const;
