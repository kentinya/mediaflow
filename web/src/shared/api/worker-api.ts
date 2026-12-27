import {
  normalizeWorkerReadiness,
  normalizeWorkerList,
  type WorkerReadinessModel,
  type WorkerListModel,
} from "../../entities/operations/worker";
import { OperationsApiError } from "./api-errors";
import { operationsHeaders, type FetchLike } from "./api-request";

// --- Worker readiness ---

export async function fetchWorkerReadiness(
  _sessionIdentity: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<WorkerReadinessModel> {
  let response: Response;
  try {
    response = await fetchImpl("/api/operations/workers/readiness", {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    throw new OperationsApiError("unavailable");
  }
  if (response.status === 401) {
    throw new OperationsApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new OperationsApiError("forbidden");
  }
  if (response.status >= 500) {
    throw new OperationsApiError("unavailable");
  }
  if (!response.ok) {
    throw new OperationsApiError("rejected");
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return normalizeWorkerReadiness(payload);
  } catch {
    throw new OperationsApiError("malformed");
  }
}

// --- Worker list ---

export async function fetchWorkerList(
  _sessionIdentity: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<WorkerListModel> {
  let response: Response;
  try {
    response = await fetchImpl("/api/operations/workers", {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    throw new OperationsApiError("unavailable");
  }
  if (response.status === 401) {
    throw new OperationsApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new OperationsApiError("forbidden");
  }
  if (response.status >= 500) {
    throw new OperationsApiError("unavailable");
  }
  if (!response.ok) {
    throw new OperationsApiError("rejected");
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return normalizeWorkerList(payload);
  } catch {
    throw new OperationsApiError("malformed");
  }
}
