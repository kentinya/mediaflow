import {
  normalizeOrganizeDiscovery,
  type OrganizeDiscoveryModel,
  type OrganizeDiscoveryScope,
} from "../../entities/operations/discovery";
import { readRecord } from "../../entities/shared/normalize";
import {
  operationsHeaders,
  operationsMutationHeaders,
  type FetchLike,
} from "./api-request";
import { discoveryErrorResult, optionalRecord } from "./discovery-error";

export interface FilesOrganizeAdmissionOptions {
  readonly resourceLibraryId: string;
  readonly paths: readonly string[];
  /**
   * The caller's own identity for this exact admission request.  The backend
   * resolves the immutable Active pin at admission time, so this value — not a
   * rendered pin — is the proof a lost response reconciles against.  Omitted
   * when the runtime has no cryptographic random source.
   */
  readonly requestId?: string;
  /**
   * Whether this admission is a full same-page preparation (RO-2): after the
   * bounded walk the resident Worker freezes the reviewed sources and links
   * one exact zero-mutation plan summary.  Omitted (false) keeps the explicit
   * Finalize discovery contract.
   */
  readonly autoPrepare?: boolean;
}

export type FilesDiscoveryAdmissionResult =
  | {
      readonly ok: true;
      readonly discoveryId: string;
      readonly scopeCount: number;
      /** The admission request identity the backend durably recorded. */
      readonly admissionRequestId: string | null;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly nextAction: string | null;
      /** The admission endpoint explicitly refused before creating work. */
      readonly notAdmitted?: true;
      /**
       * The backend's bounded refusal reason from `error.details.reason`, when
       * it published one.  A refusal of a whole selection (nothing was
       * admissible) is explained by its own reason instead of the generic code
       * copy: a directory-rule or depth refusal is not a temporary/download or
       * extension exclusion.
       */
      readonly reason?: string | null;
    };

/**
 * Admit one bounded folder/mixed selection as a durable discovery (Slice 44
 * RO-6).  The browser submits only the ResourceLibrary identity and exact
 * ResourceLibrary-relative folder/file paths; the backend resolves real entry
 * types, the pinned immutable Active revision and every concrete budget, and
 * returns promptly.  No directory is enumerated and nothing is mutated here.
 */
export async function submitFilesDiscovery(
  _sessionIdentity: string | null,
  options: FilesOrganizeAdmissionOptions,
  fetchImpl: FetchLike = fetch,
): Promise<FilesDiscoveryAdmissionResult> {
  if (
    options.resourceLibraryId.trim().length === 0 ||
    options.paths.length === 0
  ) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      nextAction: null,
    };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/resource-libraries/${encodeURIComponent(options.resourceLibraryId)}/files/discoveries`,
      {
        method: "POST",
        headers: {
          ...operationsMutationHeaders(),
        },
        body: JSON.stringify({
          paths: [...options.paths],
          ...(options.autoPrepare === true ? { autoPrepare: true } : {}),
          ...(options.requestId === undefined
            ? {}
            : { requestId: options.requestId }),
        }),
      },
    );
  } catch {
    return {
      ok: false,
      status: 0,
      code: "transport_unavailable",
      nextAction: null,
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
  if (!response.ok) {
    const error = optionalRecord(optionalRecord(payload)?.["error"]);
    const details = optionalRecord(error?.["details"]);
    const reason = details?.["reason"];
    const notAdmitted =
      response.status === 503 &&
      details?.["retrySafe"] === true &&
      details["sideEffects"] === "none" &&
      ((error?.["code"] === "service_unavailable" &&
        details["durableState"] === "no_discovery_created") ||
        (error?.["code"] === "runtime_not_configured" &&
          details["durableState"] === "no_workflow_work_created"));
    return {
      ...discoveryErrorResult(response.status, payload),
      reason: typeof reason === "string" && reason.length > 0 ? reason : null,
      ...(notAdmitted ? { notAdmitted: true } : {}),
    };
  }
  const record = optionalRecord(payload);
  const discoveryId = record?.["discoveryId"];
  if (typeof discoveryId !== "string" || discoveryId.length === 0) {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
  const selection = optionalRecord(record?.["selection"]);
  const echoed = record?.["admissionRequestId"];
  return {
    ok: true,
    discoveryId,
    scopeCount:
      typeof selection?.["scopeCount"] === "number"
        ? selection["scopeCount"]
        : 0,
    admissionRequestId: typeof echoed === "string" ? echoed : null,
  };
}

export type OrganizeDiscoveryReadResult =
  | { readonly ok: true; readonly model: OrganizeDiscoveryModel }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly nextAction: string | null;
    };

export interface OrganizeDiscoveryListResult {
  readonly ok: boolean;
  readonly status: number;
  readonly code: string | null;
  readonly items: readonly OrganizeDiscoveryModel[];
}

/**
 * Read this principal's bounded recent discovery list.
 *
 * The unknown-admission reconciliation uses this read: when a discovery
 * admission response was lost, the durable record is located here instead of
 * being re-admitted, so no duplicate walk is created.
 */
export async function fetchOrganizeDiscoveries(
  _sessionIdentity: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeDiscoveryListResult> {
  let response: Response;
  try {
    response = await fetchImpl("/api/operations/organize/discoveries", {
      headers: { ...operationsHeaders() },
    });
  } catch {
    return { ok: false, status: 0, code: "transport_unavailable", items: [] };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      items: [],
    };
  }
  if (!response.ok) {
    const failure = discoveryErrorResult(response.status, payload);
    return {
      ok: false,
      status: response.status,
      code: failure.code,
      items: [],
    };
  }
  try {
    const record = readRecord(payload, "discoveryList");
    const items = record["items"];
    if (!Array.isArray(items)) {
      return {
        ok: false,
        status: response.status,
        code: "malformed_response",
        items: [],
      };
    }
    return {
      ok: true,
      status: response.status,
      code: null,
      items: items.map((item) => normalizeOrganizeDiscovery(item)),
    };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      items: [],
    };
  }
}

/** One durable Files organizing-work row (identity and real stage only). */
export interface FilesOrganizeWorkItem {
  readonly discoveryId: string;
  readonly resourceLibraryId: string;
  /** The real durable organizing Task this selection admitted, or `null`. */
  readonly organizeTaskId: string | null;
  readonly intentId: string | null;
  readonly previewId: string | null;
  readonly status: string;
  readonly phase: string;
  readonly autoPrepare: boolean;
  readonly prepared: boolean;
  readonly scopeCount: number;
  readonly scopes: readonly OrganizeDiscoveryScope[];
  readonly selection: OrganizeDiscoveryModel["selection"];
  readonly admissionRequestId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly nextAction: string;
  readonly failure: string | null;
}

export interface FilesOrganizeWorkResult {
  readonly ok: boolean;
  readonly status: number;
  readonly code: string | null;
  readonly items: readonly FilesOrganizeWorkItem[];
  readonly nextBefore: string | null;
}

/**
 * Read this principal's durable organizing work for one ResourceLibrary.
 *
 * This is the Files page's own readback after the Task Center discovery section
 * was removed: it reopens several known runs after a reload, a re-login or a
 * service restart, and `requestId` proves the exact admission a lost response
 * created.  Nothing here creates, resumes or re-submits work.
 */
export async function fetchFilesOrganizeWork(
  _sessionIdentity: string | null,
  options: {
    readonly resourceLibraryId: string;
    readonly requestId?: string;
    readonly before?: string;
    readonly limit?: number;
  },
  fetchImpl: FetchLike = fetch,
): Promise<FilesOrganizeWorkResult> {
  const query = new URLSearchParams();
  if (options.requestId !== undefined)
    query.set("requestId", options.requestId);
  if (options.before !== undefined) query.set("before", options.before);
  if (options.limit !== undefined) query.set("limit", String(options.limit));
  const suffix = query.toString();
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/resource-libraries/${encodeURIComponent(options.resourceLibraryId)}/files/organize-work${
        suffix === "" ? "" : `?${suffix}`
      }`,
      { headers: { ...operationsHeaders() } },
    );
  } catch {
    return {
      ok: false,
      status: 0,
      code: "transport_unavailable",
      items: [],
      nextBefore: null,
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      items: [],
      nextBefore: null,
    };
  }
  if (!response.ok) {
    const failure = discoveryErrorResult(response.status, payload);
    return {
      ok: false,
      status: response.status,
      code: failure.code,
      items: [],
      nextBefore: null,
    };
  }
  try {
    const record = readRecord(payload, "filesOrganizeWork");
    const rawItems = record["items"];
    if (!Array.isArray(rawItems)) {
      return {
        ok: false,
        status: response.status,
        code: "malformed_response",
        items: [],
        nextBefore: null,
      };
    }
    const nextBefore = record["nextBefore"];
    return {
      ok: true,
      status: response.status,
      code: null,
      items: rawItems.map((item, index) =>
        normalizeFilesOrganizeWorkItem(item, index),
      ),
      nextBefore: typeof nextBefore === "string" ? nextBefore : null,
    };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      items: [],
      nextBefore: null,
    };
  }
}

/**
 * Normalize one compact Files work row.
 *
 * The row is deliberately smaller than a full discovery projection (it carries no
 * budgets, worker or action advertisement), so it is validated on exactly the facts
 * it publishes: identities, stage, scope and this request's own selection outcome.
 */
function normalizeFilesOrganizeWorkItem(
  payload: unknown,
  index: number,
): FilesOrganizeWorkItem {
  const where = `filesOrganizeWork.items[${index}]`;
  const row = readRecord(payload, where);
  const selectionRecord = readRecord(row["selection"], `${where}.selection`);
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const optional = (value: unknown) =>
    typeof value === "string" && value !== "" ? value : null;
  const scopeList = (
    value: unknown,
    field: string,
  ): OrganizeDiscoveryScope[] => {
    if (!Array.isArray(value)) return [];
    return value.map((entry, position) => {
      const scope = readRecord(entry, `${field}[${position}]`);
      const kind: "file" | "directory" =
        scope["kind"] === "directory" ? "directory" : "file";
      return { path: text(scope["path"]), kind };
    });
  };
  const scopes = scopeList(row["scopes"], `${where}.scopes`);
  const refusedSource = Array.isArray(selectionRecord["refused"])
    ? (selectionRecord["refused"] as unknown[])
    : [];
  const refused = refusedSource.map((item, position) => {
    const field = `${where}.selection.refused[${position}]`;
    const entry = readRecord(item, field);
    return {
      path: text(entry["path"]),
      kind: (entry["kind"] === "directory" ? "directory" : "file") as
        "file" | "directory",
      code: text(entry["code"]),
      reason: text(entry["reason"]),
      message: text(entry["message"]),
      nextAction: text(entry["nextAction"]),
      organizing: false as const,
      prunedAncestor: optional(entry["prunedAncestor"]),
      existingWorkId: optional(entry["existingWorkId"]),
      existingWorkKind: optional(entry["existingWorkKind"]),
    };
  });
  return {
    discoveryId: text(row["discoveryId"]),
    resourceLibraryId: text(row["resourceLibraryId"]),
    organizeTaskId: optional(row["organizeTaskId"]),
    intentId: optional(row["intentId"]),
    previewId: optional(row["previewId"]),
    status: text(row["status"]),
    phase: text(row["phase"]),
    autoPrepare: row["autoPrepare"] === true,
    prepared: row["prepared"] === true,
    scopeCount:
      typeof row["scopeCount"] === "number" ? row["scopeCount"] : scopes.length,
    scopes,
    selection: {
      scopeCount:
        typeof selectionRecord["scopeCount"] === "number"
          ? selectionRecord["scopeCount"]
          : scopes.length,
      scopes: scopeList(selectionRecord["scopes"], `${where}.selection.scopes`),
      existing: scopeList(
        selectionRecord["existing"],
        `${where}.selection.existing`,
      ),
      refused,
    },
    admissionRequestId: optional(row["admissionRequestId"]),
    createdAt: text(row["createdAt"]),
    updatedAt: text(row["updatedAt"]),
    nextAction: text(row["nextAction"]),
    failure: optional(row["failure"]),
  };
}

/** Read one bounded discovery projection. */
export async function fetchOrganizeDiscovery(
  _sessionIdentity: string | null,
  discoveryId: string,
  fetchImpl: FetchLike = fetch,
  requestId?: string,
): Promise<OrganizeDiscoveryReadResult> {
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/discoveries/${encodeURIComponent(discoveryId)}${
        requestId === undefined
          ? ""
          : `?requestId=${encodeURIComponent(requestId)}`
      }`,
      { headers: { ...operationsHeaders() } },
    );
  } catch {
    return {
      ok: false,
      status: 0,
      code: "transport_unavailable",
      nextAction: null,
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
  if (!response.ok) {
    return discoveryErrorResult(response.status, payload);
  }
  try {
    return { ok: true, model: normalizeOrganizeDiscovery(payload) };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
}

export interface OrganizeDiscoveryControlOptions {
  readonly discoveryId: string;
  readonly action: "cancel";
  readonly expectedVersion: number;
}

export type OrganizeDiscoveryControlResult =
  | { readonly ok: true; readonly model: OrganizeDiscoveryModel }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly nextAction: string | null;
    };

/**
 * Submit one cooperative, versioned discovery control.  Pause and cancel only
 * record a request the resident Worker honours at its next safe boundary; they
 * never grant execution authority.
 */
export async function controlOrganizeDiscovery(
  _sessionIdentity: string | null,
  options: OrganizeDiscoveryControlOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeDiscoveryControlResult> {
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/discoveries/${encodeURIComponent(
        options.discoveryId,
      )}/${options.action}`,
      {
        method: "POST",
        headers: { ...operationsMutationHeaders() },
        body: JSON.stringify({ expectedVersion: options.expectedVersion }),
      },
    );
  } catch {
    return {
      ok: false,
      status: 0,
      code: "transport_unavailable",
      nextAction: null,
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
  if (!response.ok) {
    return discoveryErrorResult(response.status, payload);
  }
  try {
    return { ok: true, model: normalizeOrganizeDiscovery(payload) };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
}

export interface OrganizeDiscoveryFinalizeOptions {
  readonly discoveryId: string;
  readonly expectedVersion: number;
}

export type OrganizeDiscoveryFinalizeResult =
  | { readonly ok: true; readonly intentId: string | null }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly nextAction: string | null;
    };

export interface OrganizeDiscoveryAnalysisOptions {
  readonly discoveryId: string;
  readonly expectedVersion: number;
}

/**
 * Re-enter the durable analysis stage of a full preparation after the operator
 * saved a legal correction on its linked intent.
 *
 * This records one versioned request only: the resident Worker re-runs the
 * complete zero-mutation analysis under the same pinned configuration and
 * links a new exact Preview.  It grants no execution authority.
 */
export async function requestOrganizeDiscoveryAnalysis(
  _sessionIdentity: string | null,
  options: OrganizeDiscoveryAnalysisOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeDiscoveryControlResult> {
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/discoveries/${encodeURIComponent(
        options.discoveryId,
      )}/analyze`,
      {
        method: "POST",
        headers: { ...operationsMutationHeaders() },
        body: JSON.stringify({ expectedVersion: options.expectedVersion }),
      },
    );
  } catch {
    return {
      ok: false,
      status: 0,
      code: "transport_unavailable",
      nextAction: null,
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
  if (!response.ok) {
    return discoveryErrorResult(response.status, payload);
  }
  try {
    return { ok: true, model: normalizeOrganizeDiscovery(payload) };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
}

/**
 * Freeze the discovered source list and link the existing durable manual
 * intent.  It grants no execution authority: a separate exact Preview and a
 * confirmed execution remain required.
 */
export async function finalizeOrganizeDiscovery(
  _sessionIdentity: string | null,
  options: OrganizeDiscoveryFinalizeOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeDiscoveryFinalizeResult> {
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/discoveries/${encodeURIComponent(
        options.discoveryId,
      )}/finalize`,
      {
        method: "POST",
        headers: { ...operationsMutationHeaders() },
        body: JSON.stringify({ expectedVersion: options.expectedVersion }),
      },
    );
  } catch {
    return {
      ok: false,
      status: 0,
      code: "transport_unavailable",
      nextAction: null,
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
  if (!response.ok) {
    return discoveryErrorResult(response.status, payload);
  }
  try {
    const model = normalizeOrganizeDiscovery(payload);
    return { ok: true, intentId: model.intentId };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
}

export type FilesOrganizeAdmissionResult =
  | {
      readonly ok: true;
      readonly intentId: string;
      readonly itemCount: number;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly nextAction: string | null;
    };

/**
 * Admit one bounded Files selection as the existing durable manual Organize
 * intent.  The browser submits only the ResourceLibrary identity and
 * ResourceLibrary-relative paths; every source identity is derived
 * server-side from the pinned Active Storage.
 */
export async function submitFilesOrganizeIntent(
  _sessionIdentity: string | null,
  options: FilesOrganizeAdmissionOptions,
  fetchImpl: FetchLike = fetch,
): Promise<FilesOrganizeAdmissionResult> {
  if (
    options.resourceLibraryId.trim().length === 0 ||
    options.paths.length === 0
  ) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      nextAction: null,
    };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/resource-libraries/${encodeURIComponent(options.resourceLibraryId)}/files/organize`,
      {
        method: "POST",
        headers: {
          ...operationsMutationHeaders(),
        },
        body: JSON.stringify({ paths: [...options.paths] }),
      },
    );
  } catch {
    return {
      ok: false,
      status: 0,
      code: "transport_unavailable",
      nextAction: null,
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const record =
      payload !== null && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {};
    const error = record.error;
    const envelope =
      error !== null && typeof error === "object" && !Array.isArray(error)
        ? (error as Record<string, unknown>)
        : {};
    const details =
      envelope.details !== null &&
      typeof envelope.details === "object" &&
      !Array.isArray(envelope.details)
        ? (envelope.details as Record<string, unknown>)
        : {};
    return {
      ok: false,
      status: response.status,
      code:
        typeof envelope.code === "string" ? envelope.code : "request_rejected",
      nextAction:
        typeof details.nextAction === "string" ? details.nextAction : null,
    };
  }
  const document =
    payload !== null && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  const intentId = document?.intentId;
  if (typeof intentId !== "string" || intentId.length === 0) {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
  const items = Array.isArray(document?.items) ? document.items : [];
  return { ok: true, intentId, itemCount: items.length };
}
