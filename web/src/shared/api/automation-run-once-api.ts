import {
  normalizeAutomationRunOnce,
  type AutomationRunOnceModel,
} from "../../entities/operations/run-once";

import { readRecord } from "../../entities/shared/normalize";
import {
  failureDetailsSpread,
  type ApiMutationFailureDetails,
} from "./api-mutation";
import {
  isSafeIdentifier,
  operationsHeaders,
  operationsMutationHeaders,
  type FetchLike,
} from "./api-request";
import { AUTOMATION_DEFINITIONS_BASE } from "./automation-api";
import { discoveryErrorResult, optionalRecord } from "./discovery-error";

const AUTOMATION_RUN_ONCE_BASE = "/api/operations/automation/run-once";

export interface AutomationRunOnceReadResult {
  readonly ok: boolean;
  readonly status: number;
  readonly code: string | null;
  readonly model?: AutomationRunOnceModel;
  readonly nextAction?: string | null;
  readonly details?: ApiMutationFailureDetails;
}

function runOnceFailure(
  status: number,
  payload: unknown,
): AutomationRunOnceReadResult {
  const failure = discoveryErrorResult(status, payload);
  const error = optionalRecord(optionalRecord(payload)?.["error"]);
  return {
    ok: false,
    status,
    code: failure.code,
    nextAction: failure.nextAction,
    ...failureDetailsSpread(error?.["details"]),
  };
}

/**
 * Admit one definition-bound Run once.
 *
 * The published definition itself supplies the ResourceLibrary and source
 * sub-scope, so no file picker and no hand-selected subset is sent. The
 * response is the prompt durable discovery identity; the bounded walk happens
 * in the resident Processing Worker. A caller-supplied `admissionRequestId`
 * lets a lost response reconcile to the actual admission instead of starting a
 * duplicate run.
 */
export async function admitAutomationRunOnce(
  _sessionIdentity: string | null,
  options: {
    readonly definitionId: string;
    readonly admissionRequestId?: string | null;
    /**
     * The exact published definition/configuration the operator observed. The
     * backend treats these as a fence: a changed definition fingerprint or a
     * repinned Active revision refuses the stale request instead of silently
     * binding today's Active to an intent the operator never saw.
     */
    readonly expectedDefinitionFingerprint?: string | null;
    readonly expectedRevisionId?: string | null;
    readonly expectedRevisionVersion?: number | null;
    readonly expectedRevisionDigest?: string | null;
  },
  fetchImpl: FetchLike = fetch,
): Promise<AutomationRunOnceReadResult> {
  if (!isSafeIdentifier(options.definitionId))
    return { ok: false, status: 400, code: "invalid_request" };
  const body: Record<string, unknown> = {};
  if (options.admissionRequestId) {
    body.admissionRequestId = options.admissionRequestId;
  }
  if (options.expectedDefinitionFingerprint) {
    body.expectedDefinitionFingerprint = options.expectedDefinitionFingerprint;
  }
  if (options.expectedRevisionId) {
    body.expectedRevisionId = options.expectedRevisionId;
    // The server treats every fence field as optional. Omit fields the caller
    // did not actually observe instead of fabricating a version/digest that
    // would refuse or mis-bind an otherwise valid saved definition.
    if (
      options.expectedRevisionVersion !== null &&
      options.expectedRevisionVersion !== undefined
    ) {
      body.expectedRevisionVersion = options.expectedRevisionVersion;
    }
    if (options.expectedRevisionDigest) {
      body.expectedRevisionDigest = options.expectedRevisionDigest;
    }
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `${AUTOMATION_DEFINITIONS_BASE}/${encodeURIComponent(options.definitionId)}/run-once`,
      {
        method: "POST",
        headers: { ...operationsMutationHeaders() },
        body: JSON.stringify(body),
      },
    );
  } catch {
    return { ok: false, status: 0, code: "transport_unavailable" };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
  if (!response.ok) return runOnceFailure(response.status, payload);
  try {
    return {
      ok: true,
      status: response.status,
      code: null,
      model: normalizeAutomationRunOnce(payload),
    };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
    };
  }
}

/** Read one durable Run once by its discovery identity. */
export async function fetchAutomationRunOnce(
  _sessionIdentity: string | null,
  discoveryId: string,
  fetchImpl: FetchLike = fetch,
): Promise<AutomationRunOnceReadResult> {
  if (!isSafeIdentifier(discoveryId))
    return { ok: false, status: 400, code: "invalid_request" };
  let response: Response;
  try {
    response = await fetchImpl(
      `${AUTOMATION_RUN_ONCE_BASE}/${encodeURIComponent(discoveryId)}`,
      { headers: { ...operationsHeaders() } },
    );
  } catch {
    return { ok: false, status: 0, code: "transport_unavailable" };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
  if (!response.ok) return runOnceFailure(response.status, payload);
  try {
    return {
      ok: true,
      status: response.status,
      code: null,
      model: normalizeAutomationRunOnce(payload),
    };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
    };
  }
}

/**
 * Reconcile one lost Run-once admission response by the client's own request
 * identity.
 *
 * The request id is generated before the POST, so it proves the *actual*
 * admission however the Active pin changed while the response was in flight.
 * A proved absence is a bounded `run_once_request_not_found`, never a guessed
 * latest run.
 */
export async function reconcileAutomationRunOnce(
  _sessionIdentity: string | null,
  options: {
    readonly definitionId: string;
    readonly admissionRequestId: string;
    /** Stop the read when the page's eight-second reconciliation window ends. */
    readonly signal?: AbortSignal;
  },
  fetchImpl: FetchLike = fetch,
): Promise<AutomationRunOnceReadResult> {
  if (
    !isSafeIdentifier(options.definitionId) ||
    !isSafeIdentifier(options.admissionRequestId)
  )
    return { ok: false, status: 400, code: "invalid_request" };
  let response: Response;
  try {
    response = await fetchImpl(
      `${AUTOMATION_DEFINITIONS_BASE}/${encodeURIComponent(options.definitionId)}/run-once` +
        `?admissionRequestId=${encodeURIComponent(options.admissionRequestId)}`,
      {
        headers: { ...operationsHeaders() },
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
    );
  } catch {
    return { ok: false, status: 0, code: "transport_unavailable" };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
  if (!response.ok) return runOnceFailure(response.status, payload);
  try {
    return {
      ok: true,
      status: response.status,
      code: null,
      model: normalizeAutomationRunOnce(payload),
    };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
    };
  }
}

/**
 * Control or freeze one durable Run once.
 *
 * Pause/cancel/resume only record a cooperative request the resident Worker
 * honours at its next safe boundary. Finalize freezes the complete bounded
 * manifest and creates its exact zero-mutation Preview; a budget/safety-limited
 * walk is refused instead of being frozen as a truncated prefix.
 */
export async function controlAutomationRunOnce(
  _sessionIdentity: string | null,
  options: {
    readonly discoveryId: string;
    readonly action: "cancel" | "finalize";
    readonly expectedVersion: number;
  },
  fetchImpl: FetchLike = fetch,
): Promise<
  AutomationRunOnceReadResult & {
    readonly previewId?: string | null;
    readonly analysisId?: string | null;
  }
> {
  if (!isSafeIdentifier(options.discoveryId))
    return { ok: false, status: 400, code: "invalid_request" };
  let response: Response;
  try {
    response = await fetchImpl(
      `${AUTOMATION_RUN_ONCE_BASE}/${encodeURIComponent(options.discoveryId)}/${options.action}`,
      {
        method: "POST",
        headers: { ...operationsMutationHeaders() },
        body: JSON.stringify({ expectedVersion: options.expectedVersion }),
      },
    );
  } catch {
    return { ok: false, status: 0, code: "transport_unavailable" };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
  if (!response.ok) return runOnceFailure(response.status, payload);
  try {
    const model = normalizeAutomationRunOnce(payload);
    const record = readRecord(payload, "runOnce");
    const previewId =
      typeof record["previewId"] === "string" ? record["previewId"] : null;
    // A finalize whose exact analysis was deferred to the resident Worker
    // returns a durable analysis identity instead of a completed Preview.
    const analysisId =
      typeof record["analysisId"] === "string" ? record["analysisId"] : null;
    return {
      ok: true,
      status: response.status,
      code: null,
      model,
      previewId,
      analysisId,
    };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
    };
  }
}
