import {
  operationsMutationHeaders,
  readErrorEnvelope,
  type FetchLike,
} from "./api-request";

export type ApiMutationResult<T> =
  | { readonly ok: true; readonly status: number; readonly model: T }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly details?: ApiMutationFailureDetails;
    };

/**
 * The small, secret-free recovery projection shared by authenticated mutation
 * responses.  Only stable state fields cross the API client boundary; raw
 * server messages are deliberately discarded.
 */
export interface ApiMutationFailureDetails {
  /** Which bounded publication stage failed (read/compose/persist/validate/prepare/activate). */
  readonly stage?: string;
  readonly durableState?: string;
  readonly candidateState?: string;
  readonly sideEffects?: string;
  readonly retrySafe?: boolean;
  readonly nextAction?: string;
  readonly reason?: string;
  readonly failureCategory?: string;
  readonly affectedStorageId?: string;
  readonly affectedStorageName?: string;
  readonly currentRevisionId?: string;
  readonly currentVersion?: number;
  readonly field?: string;
}

export function normalizeMutationFailureDetails(
  value: unknown,
): ApiMutationFailureDetails | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const details: ApiMutationFailureDetails = {
    ...(typeof record.stage === "string" && record.stage.length <= 32
      ? { stage: record.stage }
      : {}),
    ...(typeof record.durableState === "string" &&
    record.durableState.length <= 128
      ? { durableState: record.durableState }
      : {}),
    ...(typeof record.candidateState === "string" &&
    record.candidateState.length <= 128
      ? { candidateState: record.candidateState }
      : {}),
    ...(typeof record.sideEffects === "string" &&
    record.sideEffects.length <= 256
      ? { sideEffects: record.sideEffects }
      : {}),
    ...(typeof record.retrySafe === "boolean"
      ? { retrySafe: record.retrySafe }
      : {}),
    ...(typeof record.nextAction === "string" && record.nextAction.length <= 256
      ? { nextAction: record.nextAction }
      : {}),
    ...(typeof record.reason === "string" && record.reason.length <= 128
      ? { reason: record.reason }
      : {}),
    ...(typeof record.failureCategory === "string" &&
    record.failureCategory.length <= 128
      ? { failureCategory: record.failureCategory }
      : {}),
    ...(typeof record.affectedStorageId === "string" &&
    record.affectedStorageId.length <= 128
      ? { affectedStorageId: record.affectedStorageId }
      : {}),
    ...(typeof record.affectedStorageName === "string" &&
    record.affectedStorageName.length <= 120
      ? { affectedStorageName: record.affectedStorageName }
      : {}),
    ...(typeof record.currentRevisionId === "string" &&
    record.currentRevisionId.length <= 128
      ? { currentRevisionId: record.currentRevisionId }
      : {}),
    ...(typeof record.currentVersion === "number" &&
    Number.isSafeInteger(record.currentVersion)
      ? { currentVersion: record.currentVersion }
      : {}),
    // The runtime settings boundary reports which field it refused, so the
    // form can point at it instead of showing a generic rejection.
    ...(typeof record.field === "string" && record.field.length <= 128
      ? { field: record.field }
      : {}),
  };
  return Object.keys(details).length > 0 ? details : undefined;
}

export function failureDetailsSpread(value: unknown): {
  details?: ApiMutationFailureDetails;
} {
  const details = normalizeMutationFailureDetails(value);
  return details === undefined ? {} : { details };
}

export async function submitApiMutation<T>(
  _sessionIdentity: string | null,
  method: "POST" | "PUT" | "DELETE",
  url: string,
  body: Record<string, unknown>,
  normalize: (payload: unknown) => T,
  fetchImpl: FetchLike,
): Promise<ApiMutationResult<T>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: operationsMutationHeaders(),
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0, code: "transport_unavailable" };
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
