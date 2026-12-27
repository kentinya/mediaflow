import {
  operationsHeaders,
  readErrorEnvelope,
  type FetchLike,
} from "./api-request";

export const RULES_BASE = "/api/operations/rules";

/**
 * The bounded, secret-free recovery projection of one rules command failure.
 * Only stable state fields cross this boundary; raw server prose is discarded
 * and the page presents its own fixed copy plus these safe fields.
 */
export interface RulesFailureDetails {
  readonly objectKind?: string;
  readonly objectId?: string;
  readonly stage?: string;
  readonly durableState?: string;
  readonly candidateState?: string;
  readonly sideEffects?: string;
  readonly retrySafe?: boolean;
  readonly nextAction?: string;
  readonly currentRevisionId?: string;
  readonly referenceItems?: readonly {
    readonly section: string;
    readonly id: string;
    readonly label: string;
  }[];
}

export function bounded(value: unknown, maximum: number): string | undefined {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximum
    ? value
    : undefined;
}

export function normalizeRulesFailureDetails(
  value: unknown,
): RulesFailureDetails | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const details: RulesFailureDetails = {
    ...(bounded(record.objectKind, 64) !== undefined
      ? { objectKind: bounded(record.objectKind, 64) }
      : {}),
    ...(bounded(record.objectId, 128) !== undefined
      ? { objectId: bounded(record.objectId, 128) }
      : {}),
    ...(bounded(record.stage, 64) !== undefined
      ? { stage: bounded(record.stage, 64) }
      : {}),
    ...(bounded(record.durableState, 128) !== undefined
      ? { durableState: bounded(record.durableState, 128) }
      : {}),
    ...(bounded(record.candidateState, 128) !== undefined
      ? { candidateState: bounded(record.candidateState, 128) }
      : {}),
    ...(bounded(record.sideEffects, 256) !== undefined
      ? { sideEffects: bounded(record.sideEffects, 256) }
      : {}),
    ...(typeof record.retrySafe === "boolean"
      ? { retrySafe: record.retrySafe }
      : {}),
    ...(bounded(record.nextAction, 512) !== undefined
      ? { nextAction: bounded(record.nextAction, 512) }
      : {}),
    ...(bounded(record.currentRevisionId, 128) !== undefined
      ? { currentRevisionId: bounded(record.currentRevisionId, 128) }
      : {}),
    ...(Array.isArray(record.referenceItems)
      ? {
          referenceItems: (
            record.referenceItems as readonly Record<string, unknown>[]
          )
            .slice(0, 32)
            .map((item) => ({
              section: bounded(item.section, 128) ?? "",
              id: bounded(item.id, 128) ?? "",
              label: bounded(item.label, 128) ?? "",
            })),
        }
      : {}),
  };
  return Object.keys(details).length > 0 ? details : undefined;
}

/** A typed rules read result: bounded data, or one safe failure category. */
export type RulesRead<T> =
  | { readonly ok: true; readonly status: number; readonly model: T }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly details?: RulesFailureDetails;
    };

export async function rulesReadFailure(
  response: Response,
): Promise<RulesRead<never>> {
  const envelope = await readErrorEnvelope(response);
  const details = normalizeRulesFailureDetails(envelope.details);
  return {
    ok: false,
    status: response.status,
    code: bounded(envelope.code, 128) ?? "request_rejected",
    ...(details === undefined ? {} : { details }),
  };
}

export async function readRulesDocument<T>(
  url: string,
  _sessionIdentity: string | null,
  normalize: (payload: unknown) => T,
  fetchImpl: FetchLike,
): Promise<RulesRead<T>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    return { ok: false, status: 0, code: "transport_unavailable" };
  }
  if (!response.ok) return rulesReadFailure(response);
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
