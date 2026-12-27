import {
  normalizeAutomationSettings,
  normalizePublishedTarget,
  type AutomationSettingsModel,
  type EngineSubmissionState,
  type PublishedTargetView,
} from "../../entities/operations/automation-settings";

import {
  normalizeMutationFailureDetails,
  type ApiMutationFailureDetails,
} from "./api-mutation";
import {
  operationsHeaders,
  operationsMutationHeaders,
  readErrorEnvelope,
  type FetchLike,
} from "./api-request";
import { operationsFailure, type OperationsFailure } from "./operations-read";

/** The one shared engine-settings read/command URL. */
export const automationSettingsUrl = "/api/operations/automation/settings";

export type AutomationSettingsRead =
  | { readonly ok: true; readonly model: AutomationSettingsModel }
  | { readonly ok: false; readonly failure: OperationsFailure };

export type AutomationSettingsSave =
  | {
      readonly ok: true;
      readonly status: number;
      readonly published: boolean;
      readonly unchanged: boolean;
      readonly revisionId: string | null;
      readonly readback: AutomationSettingsModel;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly unknownOutcome: boolean;
      readonly details?: ApiMutationFailureDetails;
    };

export type AutomationSettingsReconcile =
  | {
      readonly ok: true;
      /**
       * The exact submission's durable outcome. `committed` is true for both
       * `committed` and `superseded`; only `unresolved` may block resubmission.
       */
      readonly state: EngineSubmissionState;
      readonly committed: boolean;
      readonly nextAction: string | null;
      readonly evidenceRevisionId: string | null;
      /**
       * For a submission refused by settings input validation: the bounded
       * rejection code and the offending field, so the form can state a readable
       * error and let the operator correct that value. It is never a licence to
       * publish the rejected value.
       */
      readonly rejectionCode: string | null;
      readonly rejectionField: string | null;
      readonly rejectionMessage: string | null;
      /**
       * The current published target stated by the reconcile answer itself, or
       * `null` when that document was absent/malformed. A per-field merge
       * decided after reconcile is bound to *this* identity; the pre-request
       * value may already have been overtaken.
       */
      readonly readback: PublishedTargetView | null;
    }
  | { readonly ok: false; readonly status: number; readonly code: string };

/**
 * Read the published target plus each live consumer's own adoption.
 *
 * A read never mutates: it creates no Draft, admits no work and grants no
 * authority, which is why the page can poll it freely.
 */
export async function fetchAutomationSettings(
  _sessionIdentity: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<AutomationSettingsRead> {
  let response: Response;
  try {
    response = await fetchImpl(automationSettingsUrl, {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  if (response.status === 401) {
    return { ok: false, failure: operationsFailure("unauthorized") };
  }
  if (response.status === 403) {
    return { ok: false, failure: operationsFailure("forbidden") };
  }
  if (!response.ok) {
    return {
      ok: false,
      failure: operationsFailure(
        response.status >= 500 ? "unavailable" : "rejected",
      ),
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, failure: operationsFailure("malformed") };
  }
  try {
    return { ok: true, model: normalizeAutomationSettings(payload) };
  } catch {
    return { ok: false, failure: operationsFailure("malformed") };
  }
}

/**
 * Publish exactly the four engine fields through one checked Save.
 *
 * A transport failure or an unexplained 5xx is reported as an *unknown*
 * outcome: the browser must reconcile from durable evidence instead of
 * re-submitting, and this function never retries on its own.
 */
export async function saveAutomationSettings(
  _sessionIdentity: string | null,
  body: Record<string, unknown>,
  fetchImpl: FetchLike = fetch,
): Promise<AutomationSettingsSave> {
  let response: Response;
  try {
    response = await fetchImpl(automationSettingsUrl, {
      method: "PUT",
      headers: operationsMutationHeaders(),
      body: JSON.stringify(body),
    });
  } catch {
    return {
      ok: false,
      status: 0,
      code: "transport_unavailable",
      unknownOutcome: true,
    };
  }
  if (response.ok) {
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return {
        ok: false,
        status: response.status,
        code: "malformed_response",
        unknownOutcome: true,
      };
    }
    const record =
      typeof payload === "object" && payload !== null && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : null;
    if (record === null) {
      return {
        ok: false,
        status: response.status,
        code: "malformed_response",
        unknownOutcome: true,
      };
    }
    let readback: AutomationSettingsModel;
    try {
      readback = normalizeAutomationSettings(record["readback"] ?? payload);
    } catch {
      return {
        ok: false,
        status: response.status,
        code: "malformed_response",
        unknownOutcome: true,
      };
    }
    return {
      ok: true,
      status: response.status,
      published: record["published"] === true,
      unchanged: record["unchanged"] === true,
      revisionId:
        typeof record["revisionId"] === "string" ? record["revisionId"] : null,
      readback,
    };
  }
  const envelope = await readErrorEnvelope(response);
  const code =
    typeof envelope.code === "string" && envelope.code.length > 0
      ? envelope.code
      : "request_rejected";
  const details = normalizeMutationFailureDetails(envelope.details);
  // Only an explicit durable-state statement makes a 5xx a *known* failure. An
  // internal error may have failed before or after committing, so it stays
  // unknown and blocks an automatic retry.
  const unknownOutcome =
    response.status >= 500 &&
    (details?.durableState === undefined || code === "internal_error");
  return {
    ok: false,
    status: response.status,
    code,
    unknownOutcome,
    ...(details === undefined ? {} : { details }),
  };
}

/** Read back whether one lost submission actually published. */
/**
 * A published target from a reconcile answer, or `null` when it is absent or
 * malformed. The outcome itself is never lost because the target was unreadable.
 */
function readPublishedTarget(value: unknown): PublishedTargetView | null {
  if (value === null || value === undefined) return null;
  try {
    return normalizePublishedTarget(value);
  } catch {
    return null;
  }
}

export async function reconcileAutomationSettings(
  _sessionIdentity: string | null,
  body: Record<string, unknown>,
  fetchImpl: FetchLike = fetch,
): Promise<AutomationSettingsReconcile> {
  let response: Response;
  try {
    response = await fetchImpl(automationSettingsUrl, {
      method: "PUT",
      headers: operationsMutationHeaders(),
      body: JSON.stringify(body),
    });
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
  const record =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  if (record === null) {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
  const evidence =
    typeof record["evidence"] === "object" &&
    record["evidence"] !== null &&
    !Array.isArray(record["evidence"])
      ? (record["evidence"] as Record<string, unknown>)
      : null;
  // The state is the real answer. `committed` is derived from it only when the
  // backend states a known terminal outcome; an unstated or unknown state is
  // reported as unresolved so the page never clears a resubmission block on a
  // guess.
  const rawState = record["state"];
  const state: EngineSubmissionState =
    rawState === "committed" ||
    rawState === "superseded" ||
    rawState === "not_committed"
      ? rawState
      : "unresolved";
  const rejection =
    typeof record["rejection"] === "object" &&
    record["rejection"] !== null &&
    !Array.isArray(record["rejection"])
      ? (record["rejection"] as Record<string, unknown>)
      : null;
  // The current target stated by this answer. A malformed target must not lose
  // the outcome itself, so it degrades to `null`; the caller then relies on an
  // awaited successful refetch before judging any current value.
  const readback: PublishedTargetView | null = readPublishedTarget(
    record["target"],
  );
  return {
    ok: true,
    state,
    committed: state === "committed" || state === "superseded",
    nextAction:
      typeof record["nextAction"] === "string" ? record["nextAction"] : null,
    evidenceRevisionId:
      evidence !== null && typeof evidence["revisionId"] === "string"
        ? evidence["revisionId"]
        : null,
    rejectionCode:
      typeof rejection?.["code"] === "string" ? rejection["code"] : null,
    rejectionField:
      typeof rejection?.["field"] === "string" ? rejection["field"] : null,
    rejectionMessage:
      typeof rejection?.["message"] === "string" ? rejection["message"] : null,
    readback,
  };
}
