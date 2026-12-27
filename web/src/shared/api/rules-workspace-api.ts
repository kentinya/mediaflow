import {
  normalizeRecognitionReceipt,
  type RecognitionReceipt,
} from "../../entities/rules/recognition-editor";
import { isRulesObjectId } from "../../entities/rules/recognition-configuration";
import {
  authorityIdentity,
  normalizeRuleFormAuthority,
  normalizeRuleObjectProjection,
  RULE_FORM_FAMILIES,
  type ActiveAuthorityIdentity,
  type RuleFormAuthority,
  type RuleFormFamily,
  type RuleFormValue,
  type RuleObjectProjection,
} from "../../entities/rules/rules-form";
import {
  normalizeRulesWorkspace,
  type RuleFamily,
  type RulesWorkspaceModel,
} from "../../entities/rules/rules-workspace";
import { ApiReadError, type ApiReadErrorCategory } from "./api-errors";
import {
  operationsHeaders,
  operationsMutationHeaders,
  readErrorEnvelope,
  type FetchLike,
} from "./api-request";
import {
  bounded,
  normalizeRulesFailureDetails,
  readRulesDocument,
  RULES_BASE,
  type RulesFailureDetails,
  type RulesRead,
} from "./rules-api-request";

export class RulesWorkspaceApiError extends ApiReadError {
  constructor(category: ApiReadErrorCategory) {
    super(category);
    this.name = "RulesWorkspaceApiError";
  }
}

export interface RulesInventoryQuery {
  readonly family?: RuleFamily | null;
  readonly query?: string;
  readonly enabled?: boolean | null;
  readonly limit?: number;
  readonly after?: string | null;
  readonly id?: string | null;
}

export function rulesInventoryPath(options: RulesInventoryQuery = {}): string {
  const params = new URLSearchParams();
  if (options.family) params.set("family", options.family);
  const query = options.query?.trim() ?? "";
  if (query) params.set("q", query.slice(0, 256));
  if (typeof options.enabled === "boolean")
    params.set("enabled", String(options.enabled));
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.after !== undefined && options.after !== null)
    params.set("after", options.after);
  if (options.id !== undefined && options.id !== null)
    params.set("id", options.id);
  const encoded = params.toString();
  return `/api/operations/rules/inventory${encoded ? `?${encoded}` : ""}`;
}

export async function fetchRulesInventory(
  _sessionIdentity: string | null,
  options: RulesInventoryQuery = {},
  fetchImpl: FetchLike = fetch,
): Promise<RulesWorkspaceModel> {
  let response: Response;
  try {
    response = await fetchImpl(rulesInventoryPath(options), {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    throw new RulesWorkspaceApiError("unavailable");
  }
  if (response.status === 401) throw new RulesWorkspaceApiError("unauthorized");
  if (response.status === 403) throw new RulesWorkspaceApiError("forbidden");
  if (!response.ok)
    throw new RulesWorkspaceApiError(
      response.status >= 500 ? "unavailable" : "rejected",
    );
  try {
    return normalizeRulesWorkspace(await response.json());
  } catch {
    throw new RulesWorkspaceApiError("malformed");
  }
}

const RULE_FORM_FAMILIES_SET: ReadonlySet<string> = new Set(RULE_FORM_FAMILIES);

function isRuleFormFamily(value: string): value is RuleFormFamily {
  return RULE_FORM_FAMILIES_SET.has(value);
}

/** The existing policy write routes, with one exact publication receipt. */
export async function submitRulePolicyCommand(
  _sessionIdentity: string | null,
  submissionId: string,
  command: {
    family: RuleFormFamily;
    action: "create" | "edit" | "copy" | "enable" | "disable" | "remove";
    id?: string;
    object?: Readonly<Record<string, RuleFormValue>>;
    active: ActiveAuthorityIdentity;
  },
  fetchImpl: FetchLike = fetch,
): Promise<RecognitionReceipt> {
  const { family, action, id, object, active } = command;
  const collection = `${RULES_BASE}/objects/${encodeURIComponent(family)}`;
  const address = `${collection}/${encodeURIComponent(id ?? "")}`;
  const toggle = action === "enable" || action === "disable";
  const url = toggle
    ? `${address}/state/${action}`
    : action === "edit" || action === "remove"
      ? address
      : collection;
  try {
    const response = await fetchImpl(url, {
      method:
        action === "edit" ? "PUT" : action === "remove" ? "DELETE" : "POST",
      headers: operationsMutationHeaders(),
      body: JSON.stringify({
        ...active,
        submissionId,
        ...(object === undefined ? {} : { object }),
        ...(action === "copy" ? { sourceId: id } : {}),
        ...(toggle ? { enabled: action === "enable" } : {}),
      }),
    });
    if (response.status === 401 || response.status === 403)
      return {
        state: "NOT_COMMITTED",
        code: response.status === 401 ? "unauthorized" : "forbidden",
      };
    return normalizeRecognitionReceipt(await response.json(), submissionId);
  } catch {
    return { state: "UNRESOLVED" };
  }
}

export async function reconcileRulePolicyCommand(
  _sessionIdentity: string | null,
  submissionId: string,
  signal: AbortSignal,
  fetchImpl: FetchLike = fetch,
): Promise<RecognitionReceipt> {
  try {
    const response = await fetchImpl(
      `${RULES_BASE}/objects/submission?submissionId=${encodeURIComponent(submissionId)}`,
      {
        method: "GET",
        headers: operationsHeaders(),
        cache: "no-store",
        signal,
      },
    );
    if (response.ok)
      return normalizeRecognitionReceipt(await response.json(), submissionId);
  } catch {
    // No receipt was obtained.
  }
  return { state: "UNRESOLVED" };
}

export function fetchRuleDisableImpact(
  token: string | null,
  family: RuleFormFamily,
  id: string,
  fetchImpl: FetchLike = fetch,
): Promise<RulesRead<RuleObjectProjection>> {
  return readRulesDocument(
    `${RULES_BASE}/objects/${encodeURIComponent(family)}/${encodeURIComponent(id)}/disable-impact`,
    token,
    normalizeRuleObjectProjection,
    fetchImpl,
  );
}

/** The typed form authority: real fields, enums, references and secret readiness. */
export async function fetchRuleFormAuthority(
  token: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<RulesRead<RuleFormAuthority>> {
  return readRulesDocument(
    `${RULES_BASE}/form-authority`,
    token,
    normalizeRuleFormAuthority,
    fetchImpl,
  );
}

/** One object's typed edit prefill with its real reference impact. */
export async function fetchRuleEdit(
  token: string | null,
  family: string,
  objectId: string,
  fetchImpl: FetchLike = fetch,
): Promise<RulesRead<RuleObjectProjection>> {
  if (!isRuleFormFamily(family) || !isRulesObjectId(objectId))
    return { ok: false, status: 400, code: "invalid_request" };
  return readRulesDocument(
    `${RULES_BASE}/objects/${encodeURIComponent(family)}/${encodeURIComponent(objectId)}`,
    token,
    (payload) => {
      const model = normalizeRuleObjectProjection(payload);
      if (model.family !== family || model.value.id !== objectId)
        throw new Error("rules edit subject mismatch");
      return model;
    },
    fetchImpl,
  );
}

/** One new-ID copy candidate computed from the backend field authority. */
export async function fetchRuleCopy(
  token: string | null,
  family: string,
  objectId: string,
  fetchImpl: FetchLike = fetch,
): Promise<RulesRead<RuleObjectProjection>> {
  if (!isRuleFormFamily(family) || !isRulesObjectId(objectId))
    return { ok: false, status: 400, code: "invalid_request" };
  return readRulesDocument(
    `${RULES_BASE}/objects/${encodeURIComponent(family)}/${encodeURIComponent(objectId)}/copy`,
    token,
    normalizeRuleObjectProjection,
    fetchImpl,
  );
}

/** Actual reference impact that decides whether a removal is safe. */
export async function fetchRuleImpact(
  token: string | null,
  family: string,
  objectId: string,
  fetchImpl: FetchLike = fetch,
): Promise<RulesRead<RuleObjectProjection>> {
  if (!isRuleFormFamily(family) || !isRulesObjectId(objectId))
    return { ok: false, status: 400, code: "invalid_request" };
  return readRulesDocument(
    `${RULES_BASE}/objects/${encodeURIComponent(family)}/${encodeURIComponent(objectId)}/impact`,
    token,
    normalizeRuleObjectProjection,
    fetchImpl,
  );
}

/**
 * Re-read the current Active identity. This is the safe first step after an
 * unknown Save outcome: it proves what is durable now, before any manual retry.
 */
export async function fetchRuleActiveAuthority(
  token: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<RulesRead<ActiveAuthorityIdentity>> {
  return readRulesDocument(
    `${RULES_BASE}/form-authority`,
    token,
    (payload) => authorityIdentity(normalizeRuleFormAuthority(payload).active),
    fetchImpl,
  );
}

/** One typed rules command outcome. */
export type RulesCommandResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly model: RuleObjectProjection;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly details?: RulesFailureDetails;
    };

async function submitRuleCommand(
  _sessionIdentity: string | null,
  method: "POST" | "PUT" | "DELETE",
  url: string,
  body: Record<string, unknown>,
  fetchImpl: FetchLike,
): Promise<RulesCommandResult> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: operationsMutationHeaders(),
      body: JSON.stringify(body),
    });
  } catch {
    // The browser cannot tell whether the command reached the backend: this is
    // a state-verification problem, never an automatic replay.
    return { ok: false, status: 0, code: "transport_unavailable" };
  }
  if (!response.ok) {
    const envelope = await readErrorEnvelope(response);
    const details = normalizeRulesFailureDetails(envelope.details);
    return {
      ok: false,
      status: response.status,
      code: bounded(envelope.code, 128) ?? "request_rejected",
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
    return {
      ok: true,
      status: response.status,
      model: normalizeRuleObjectProjection(payload),
    };
  } catch {
    // A success body the client cannot parse is an UNKNOWN outcome: publishing
    // may have happened. Never assume failure and re-send.
    return { ok: false, status: response.status, code: "malformed_response" };
  }
}

/** One explicit `保存` for a new object: validate + activate atomically. */
export async function saveRuleObject(
  token: string | null,
  family: string,
  value: Readonly<Record<string, RuleFormValue>>,
  authority: ActiveAuthorityIdentity,
  fetchImpl: FetchLike = fetch,
): Promise<RulesCommandResult> {
  if (!isRuleFormFamily(family))
    return { ok: false, status: 400, code: "invalid_request" };
  return submitRuleCommand(
    token,
    "POST",
    `${RULES_BASE}/objects/${encodeURIComponent(family)}`,
    { object: value, ...authority },
    fetchImpl,
  );
}

/** One explicit `保存` for an existing object; its ID stays immutable. */
export async function editRuleObject(
  token: string | null,
  family: string,
  objectId: string,
  value: Readonly<Record<string, RuleFormValue>>,
  authority: ActiveAuthorityIdentity,
  fetchImpl: FetchLike = fetch,
): Promise<RulesCommandResult> {
  if (
    !isRuleFormFamily(family) ||
    !isRulesObjectId(objectId) ||
    value.id !== objectId
  )
    return { ok: false, status: 400, code: "invalid_request" };
  return submitRuleCommand(
    token,
    "PUT",
    `${RULES_BASE}/objects/${encodeURIComponent(family)}/${encodeURIComponent(objectId)}`,
    { object: value, ...authority },
    fetchImpl,
  );
}

/** List-level enable/disable: one explicit final intent, one successor. */
export async function setRuleObjectEnabled(
  token: string | null,
  family: string,
  objectId: string,
  enabled: boolean,
  authority: ActiveAuthorityIdentity,
  fetchImpl: FetchLike = fetch,
): Promise<RulesCommandResult> {
  if (
    !isRuleFormFamily(family) ||
    !isRulesObjectId(objectId) ||
    typeof enabled !== "boolean"
  )
    return { ok: false, status: 400, code: "invalid_request" };
  return submitRuleCommand(
    token,
    "POST",
    `${RULES_BASE}/objects/${encodeURIComponent(family)}/${encodeURIComponent(objectId)}/state/${enabled ? "enable" : "disable"}`,
    { enabled, ...authority },
    fetchImpl,
  );
}

/** Reference-safe removal; the backend refuses a still-referenced object. */
export async function removeRuleObject(
  token: string | null,
  family: string,
  objectId: string,
  authority: ActiveAuthorityIdentity,
  fetchImpl: FetchLike = fetch,
): Promise<RulesCommandResult> {
  if (!isRuleFormFamily(family) || !isRulesObjectId(objectId))
    return { ok: false, status: 400, code: "invalid_request" };
  return submitRuleCommand(
    token,
    "DELETE",
    `${RULES_BASE}/objects/${encodeURIComponent(family)}/${encodeURIComponent(objectId)}`,
    { ...authority },
    fetchImpl,
  );
}
