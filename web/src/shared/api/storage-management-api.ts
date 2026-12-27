/**
 * Bounded Storage inventory and detail reads, plus the explicit read-only check
 * bound to the Active revision inspected by the operator.
 */

import { ApiReadError, type ApiReadErrorCategory } from "./api-errors";
import {
  isSafeIdentifier,
  operationsHeaders,
  operationsMutationHeaders,
  readErrorEnvelope,
  type FetchLike,
} from "./api-request";
import {
  normalizeStorageCheckResult,
  normalizeStorageDetail,
  normalizeStorageInventory,
  type StorageCheckResultModel,
  type StorageDetailModel,
  type StorageFamily,
  type StorageInventoryModel,
} from "../../entities/storage/storage-management";

const STORAGE_API_ERROR_MESSAGES: Readonly<
  Record<ApiReadErrorCategory, string>
> = {
  unauthorized:
    "The API token is missing, invalid or expired. Enter a valid API principal token to continue.",
  forbidden:
    "The connected API principal does not have permission to view Storage management.",
  unavailable:
    "The MediaFlow API is currently unavailable. Check that the application is running, then refresh.",
  rejected:
    "The Storage management request was rejected by the API as invalid.",
  malformed:
    "The Storage management response could not be understood as the expected read-only contract.",
};

/** Typed boundary error for the Storage management reads. */
export class StorageManagementApiError extends ApiReadError {
  constructor(category: ApiReadErrorCategory) {
    super(category, STORAGE_API_ERROR_MESSAGES[category]);
    this.name = "StorageManagementApiError";
  }
}

export const STORAGE_MANAGEMENT_BASE = "/api/operations/storage-management";

/** The bounded, server-applied Storage inventory search/filter/page request. */
export interface StorageInventoryQuery {
  readonly query?: string;
  readonly family?: StorageFamily | null;
  readonly limit?: number;
  readonly after?: string | null;
}

/** Build the bounded inventory query string; unset fields are simply absent. */
function storageInventoryPath(options: StorageInventoryQuery): string {
  const params = new URLSearchParams();
  const query = options.query?.trim() ?? "";
  if (query !== "") {
    params.set("q", query.slice(0, 256));
  }
  if (options.family !== undefined && options.family !== null) {
    params.set("family", options.family);
  }
  if (options.limit !== undefined) {
    const limit = Math.max(1, Math.min(Math.trunc(options.limit), 100));
    params.set("limit", String(limit));
  }
  if (
    options.after !== undefined &&
    options.after !== null &&
    options.after !== ""
  ) {
    params.set("after", options.after);
  }
  const encoded = params.toString();
  return encoded === ""
    ? `${STORAGE_MANAGEMENT_BASE}/inventory`
    : `${STORAGE_MANAGEMENT_BASE}/inventory?${encoded}`;
}

/**
 * Read one bounded page of the exact-Active Storage inventory.
 *
 * Search and provider filtering are applied by the backend over the complete
 * Active object set, so a configuration with more Storage objects than one
 * page never hides a configured Storage from the operator's search.
 */
export async function fetchStorageInventory(
  _sessionIdentity: string | null,
  options: StorageInventoryQuery = {},
  fetchImpl: FetchLike = fetch,
): Promise<StorageInventoryModel> {
  let response: Response;
  try {
    response = await fetchImpl(storageInventoryPath(options), {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    throw new StorageManagementApiError("unavailable");
  }
  if (response.status === 401) {
    throw new StorageManagementApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new StorageManagementApiError("forbidden");
  }
  if (!response.ok) {
    throw new StorageManagementApiError("unavailable");
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new StorageManagementApiError("malformed");
  }
  try {
    return normalizeStorageInventory(payload);
  } catch {
    throw new StorageManagementApiError("malformed");
  }
}

export async function fetchStorageDetail(
  _sessionIdentity: string | null,
  storageId: string,
  fetchImpl: FetchLike = fetch,
): Promise<StorageDetailModel> {
  if (!isSafeIdentifier(storageId)) {
    throw new StorageManagementApiError("rejected");
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `${STORAGE_MANAGEMENT_BASE}/storage/${encodeURIComponent(storageId)}`,
      { method: "GET", headers: operationsHeaders() },
    );
  } catch {
    throw new StorageManagementApiError("unavailable");
  }
  if (response.status === 401) {
    throw new StorageManagementApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new StorageManagementApiError("forbidden");
  }
  if (response.status === 404) {
    throw new StorageManagementApiError("rejected");
  }
  if (!response.ok) {
    throw new StorageManagementApiError("unavailable");
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new StorageManagementApiError("malformed");
  }
  try {
    return normalizeStorageDetail(payload);
  } catch {
    throw new StorageManagementApiError("malformed");
  }
}

export interface StorageCheckRunOptions {
  readonly storageId: string;
  readonly expectedRevisionId: string;
  readonly expectedVersion: number;
}

/**
 * Explicitly runs one bounded zero-mutation Connection/Read check against the
 * exact Active revision the operator inspected. The body carries only the
 * advertised revision identity and optimistic version; no digest, secret or
 * write probe travels from or to the browser.
 */
export async function fetchStorageCheckRun(
  _sessionIdentity: string | null,
  options: StorageCheckRunOptions,
  fetchImpl: FetchLike = fetch,
): Promise<
  | {
      readonly ok: true;
      readonly status: number;
      readonly model: StorageCheckResultModel;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
    }
> {
  if (
    !isSafeIdentifier(options.storageId) ||
    !isSafeIdentifier(options.expectedRevisionId) ||
    !Number.isSafeInteger(options.expectedVersion) ||
    options.expectedVersion < 0
  ) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `${STORAGE_MANAGEMENT_BASE}/storage/${encodeURIComponent(options.storageId)}/check`,
      {
        method: "POST",
        headers: operationsMutationHeaders(),
        body: JSON.stringify({
          expectedRevisionId: options.expectedRevisionId,
          expectedVersion: options.expectedVersion,
        }),
      },
    );
  } catch {
    return { ok: false, status: 0, code: "transport_unavailable" };
  }
  if (!response.ok) {
    const envelope = await readErrorEnvelope(response);
    return {
      ok: false,
      status: response.status,
      code:
        typeof envelope.code === "string" && envelope.code.length > 0
          ? envelope.code
          : "request_rejected",
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
  try {
    return {
      ok: true,
      status: response.status,
      model: normalizeStorageCheckResult(payload),
    };
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
}
