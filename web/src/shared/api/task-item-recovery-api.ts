import {
  normalizeManualRecoveryPreparation,
  normalizeMetadataSearch,
  normalizeTaskItemRecovery,
  type ManualRecoveryPreparationModel,
  type MetadataSearchModel,
  type TaskItemRecoveryModel,
} from "../../entities/operations/task-item-recovery";
import {
  normalizeBoundedText,
  readRecord,
} from "../../entities/shared/normalize";
import {
  isSafeIdentifier,
  operationsHeaders,
  type FetchLike,
} from "./api-request";
import {
  operationsFailure,
  parseOperationsReadResponse,
  type OperationsRead,
} from "./operations-read";
import {
  submitOrganizeMutation,
  type OrganizeMutationResult,
} from "./organize-mutation";

export async function fetchTaskItemRecovery(
  _sessionIdentity: string | null,
  taskId: string,
  itemId: string,
  fetchImpl: FetchLike = fetch,
): Promise<OperationsRead<TaskItemRecoveryModel>> {
  if (!isSafeIdentifier(taskId) || !isSafeIdentifier(itemId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(taskItemRecoveryBase(taskId, itemId), {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  return parseOperationsReadResponse(response, normalizeTaskItemRecovery);
}

export interface RecoveryCommandAck {
  readonly identity: string;
  readonly sideEffects: "none";
  readonly nextAction: string;
  /**
   * True when the continuation runs on the same admitted Task (its own linked
   * analysis) instead of a legacy recovery Job.  The identity is then that
   * analysis' durable preparation, never a Job or child Task.
   */
  readonly nativeAnalysis: boolean;
}

function normalizeRecoveryCommandAck(payload: unknown): RecoveryCommandAck {
  const source = readRecord(payload, "recoveryCommand");
  if (source["sideEffects"] !== "none") {
    throw new Error("recovery command side effects did not match the contract");
  }
  // A Task-engine continuation names the same Task's durable analysis as its
  // identity.  A Files Task names its linked discovery; an automatic Task
  // (Scheduler due / Run once / remote or direct organize) names the same Task
  // and TaskItem its zero-mutation analysis re-entered.  Neither publishes a
  // Job or a child Task, so the caller must not be given a fabricated
  // continuation identity.  The two current answers are exact: an Ignore
  // admission returns `requestId`, and a Continue returns `nativeAnalysis`.
  const nativeAnalysis = source["nativeAnalysis"];
  const nativeIdentitySource =
    typeof nativeAnalysis === "object" &&
    nativeAnalysis !== null &&
    !Array.isArray(nativeAnalysis)
      ? (nativeAnalysis as Record<string, unknown>)
      : undefined;
  const nativeIdentity =
    typeof nativeIdentitySource?.["discoveryId"] === "string" &&
    nativeIdentitySource["discoveryId"]
      ? nativeIdentitySource["discoveryId"]
      : typeof nativeIdentitySource?.["taskId"] === "string"
        ? nativeIdentitySource["taskId"]
        : undefined;
  const identity = source["requestId"] ?? nativeIdentity;
  return {
    identity: normalizeBoundedText(identity, "recovery identity"),
    sideEffects: "none",
    nextAction: normalizeBoundedText(
      source["next_action"] ?? source["nextAction"],
      "next_action",
    ),
    nativeAnalysis: nativeIdentity !== undefined,
  };
}

function taskItemRecoveryBase(taskId: string, itemId: string): string {
  return `/api/tasks/${encodeURIComponent(taskId)}/items/${encodeURIComponent(itemId)}/recovery`;
}

export async function submitTaskItemRecoveryDecision(
  token: string | null,
  taskId: string,
  itemId: string,
  body: Record<string, unknown>,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<TaskItemRecoveryModel>> {
  if (!isSafeIdentifier(taskId) || !isSafeIdentifier(itemId)) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  return submitOrganizeMutation(
    token,
    `${taskItemRecoveryBase(taskId, itemId)}/decision`,
    body,
    normalizeTaskItemRecovery,
    fetchImpl,
  );
}

export async function searchTaskItemMetadata(
  token: string | null,
  taskId: string,
  itemId: string,
  body: {
    readonly expectedCheckpointVersion: string;
    readonly query: string;
    readonly mediaType: string;
    /**
     * The operator's current year input: an integer for a bounded search,
     * `null` for an explicitly cleared year. The same value the saved
     * correction decision later analyzes with, so one search cannot silently
     * fall back to the parsed original year.
     */
    readonly year: number | null;
  },
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<MetadataSearchModel>> {
  if (!isSafeIdentifier(taskId) || !isSafeIdentifier(itemId)) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  return submitOrganizeMutation(
    token,
    `${taskItemRecoveryBase(taskId, itemId)}/metadata-search`,
    body,
    normalizeMetadataSearch,
    fetchImpl,
  );
}

export async function ignoreTaskItemReview(
  token: string | null,
  taskId: string,
  itemId: string,
  body: { readonly expectedCheckpointVersion: string; readonly note?: string },
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<RecoveryCommandAck>> {
  if (!isSafeIdentifier(taskId) || !isSafeIdentifier(itemId)) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  return submitOrganizeMutation(
    token,
    taskItemRecoveryBase(taskId, itemId),
    { actionId: "ignore", ...body },
    normalizeRecoveryCommandAck,
    fetchImpl,
  );
}

export async function continueTaskItemAnalysis(
  token: string | null,
  taskId: string,
  itemId: string,
  expectedCheckpointVersion: string,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<RecoveryCommandAck>> {
  if (!isSafeIdentifier(taskId) || !isSafeIdentifier(itemId)) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  return submitOrganizeMutation(
    token,
    `${taskItemRecoveryBase(taskId, itemId)}/continue`,
    { expectedCheckpointVersion },
    normalizeRecoveryCommandAck,
    fetchImpl,
  );
}

/**
 * Publish one non-authorizing plan summary of a recovery source item.
 *
 * This is a read/prepare action: it creates no execution authority and
 * performs no Storage mutation.  The operator still has to explicitly confirm
 * a ready subset through the current Execute action.
 */
export async function prepareTaskItemRecoverySummary(
  token: string | null,
  taskId: string,
  itemId: string,
  expectedCheckpointVersion: string,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<ManualRecoveryPreparationModel>> {
  if (!isSafeIdentifier(taskId) || !isSafeIdentifier(itemId)) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  return submitOrganizeMutation(
    token,
    `${taskItemRecoveryBase(taskId, itemId)}/prepare-summary`,
    { expectedCheckpointVersion },
    normalizeManualRecoveryPreparation,
    fetchImpl,
  );
}
