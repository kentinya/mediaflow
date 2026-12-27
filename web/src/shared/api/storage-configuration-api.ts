/**
 * Storage form reads, checked configuration commands and original-submission
 * receipts. Form authority comes from the Active revision read by the caller.
 */

import {
  STORAGE_ID,
  normalizeStorageEditProjection,
  normalizeStorageSave,
  type StorageFormModel,
  type StorageProviderType,
  type StorageSaveCandidate,
  type StorageSaveModel,
} from "../../entities/storage/storage-form";

import { readRecord } from "../../entities/shared/normalize";
import {
  failureDetailsSpread,
  submitApiMutation,
  type ApiMutationResult,
} from "./api-mutation";
import {
  isSafeIdentifier,
  operationsHeaders,
  operationsMutationHeaders,
  readErrorEnvelope,
  type FetchLike,
} from "./api-request";
import { isRequestId } from "./request-id";
import { STORAGE_MANAGEMENT_BASE } from "./storage-management-api";

const STORAGE_COMMAND_BASE = "/api/storages";

function storageOptionFields(
  options: StorageSaveCandidate["options"],
): boolean {
  return (
    typeof options === "object" && options !== null && !Array.isArray(options)
  );
}

function validateStorageCandidate(
  candidate: StorageSaveCandidate,
  editing: boolean,
): boolean {
  return (
    // On Add the ID must satisfy the backend identifier rule; on Edit it is
    // the already-validated immutable identity.
    (editing || STORAGE_ID.test(candidate.storageId)) &&
    candidate.name.trim().length > 0 &&
    candidate.name.length <= 120 &&
    candidate.rootPath.length <= 4096 &&
    typeof candidate.readOnly === "boolean" &&
    typeof candidate.enabled === "boolean" &&
    storageOptionFields(candidate.options)
  );
}

/** Read the edit-safe typed projection of one exact Active Storage. */
export async function fetchStorageEdit(
  _sessionIdentity: string | null,
  storageId: string,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<StorageFormModel>> {
  if (!isSafeIdentifier(storageId)) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `${STORAGE_COMMAND_BASE}/${encodeURIComponent(storageId)}/edit`,
      { method: "GET", headers: operationsHeaders() },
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
      ...failureDetailsSpread(envelope.details),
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
      model: normalizeStorageEditProjection(payload),
    };
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
}

export interface StorageSaveAuthority {
  readonly expectedRevisionId: string;
  readonly expectedVersion: number;
  readonly expectedDigest: string;
}

/** Capture the exact Active for Add or explicit Save-outcome verification. */
export async function fetchStorageAuthority(
  _sessionIdentity: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<StorageSaveAuthority>> {
  let response: Response;
  try {
    response = await fetchImpl(STORAGE_COMMAND_BASE, {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    return { ok: false, status: 0, code: "transport_unavailable" };
  }
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      code: "configuration_unavailable",
    };
  }
  try {
    const payload = await response.json();
    const active = payload.active;
    if (
      payload.sideEffects !== "none" ||
      active.status !== "active" ||
      !isSafeIdentifier(active.revisionId) ||
      !isSafeIdentifier(active.digest) ||
      !Number.isSafeInteger(active.revisionSequence) ||
      active.revisionSequence < 1
    ) {
      throw new Error("invalid Active identity");
    }
    return {
      ok: true,
      status: response.status,
      model: {
        expectedRevisionId: active.revisionId,
        expectedVersion: active.revisionSequence,
        expectedDigest: active.digest,
      },
    };
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
}

/** Publish one new Storage through the checked successor boundary. */
export async function saveStorage(
  token: string | null,
  candidate: StorageSaveCandidate,
  expected: StorageSaveAuthority,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<StorageSaveModel>> {
  if (
    !validateStorageCandidate(candidate, false) ||
    !isSafeIdentifier(expected.expectedRevisionId) ||
    !isSafeIdentifier(expected.expectedDigest) ||
    !Number.isSafeInteger(expected.expectedVersion) ||
    expected.expectedVersion < 1
  ) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "POST",
    STORAGE_COMMAND_BASE,
    {
      storageId: candidate.storageId,
      name: candidate.name,
      type: candidate.type as StorageProviderType,
      rootPath: candidate.rootPath,
      readOnly: candidate.readOnly,
      enabled: candidate.enabled,
      options: candidate.options,
      ...expected,
    },
    normalizeStorageSave,
    fetchImpl,
  );
}

/** Edit one existing Storage; the ID is immutable and the Active identity fences. */
export async function editStorage(
  token: string | null,
  candidate: StorageSaveCandidate,
  expected: {
    readonly expectedRevisionId: string;
    readonly expectedVersion: number;
    readonly expectedDigest: string;
  },
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<StorageSaveModel>> {
  if (
    !isSafeIdentifier(candidate.storageId) ||
    !STORAGE_ID.test(candidate.storageId) ||
    !validateStorageCandidate(candidate, true) ||
    !isSafeIdentifier(expected.expectedRevisionId) ||
    !Number.isSafeInteger(expected.expectedVersion) ||
    expected.expectedVersion < 0 ||
    !isSafeIdentifier(expected.expectedDigest)
  ) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "PUT",
    `${STORAGE_COMMAND_BASE}/${encodeURIComponent(candidate.storageId)}`,
    {
      storageId: candidate.storageId,
      name: candidate.name,
      type: candidate.type as StorageProviderType,
      rootPath: candidate.rootPath,
      readOnly: candidate.readOnly,
      enabled: candidate.enabled,
      options: candidate.options,
      expectedRevisionId: expected.expectedRevisionId,
      expectedVersion: expected.expectedVersion,
      expectedDigest: expected.expectedDigest,
    },
    normalizeStorageSave,
    fetchImpl,
  );
}

export interface StorageLifecycleCommandOptions {
  readonly storageId: string;
  readonly authority: StorageSaveAuthority;
}

export async function copyStorage(
  token: string | null,
  options: StorageLifecycleCommandOptions &
    (
      | {
          readonly candidate: StorageSaveCandidate;
        }
      | {
          readonly newStorageId: string;
          readonly name: string;
        }
    ),
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<StorageSaveModel>> {
  const legacy =
    "newStorageId" in options && "name" in options ? options : null;
  const typed = "candidate" in options ? options : null;
  if (!isSafeIdentifier(options.storageId)) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  if (legacy !== null) {
    if (!STORAGE_ID.test(legacy.newStorageId) || legacy.name.trim() === "") {
      return { ok: false, status: 400, code: "invalid_request" };
    }
  } else if (
    typed === null ||
    !STORAGE_ID.test(typed.candidate.storageId) ||
    !validateStorageCandidate(typed.candidate, false)
  ) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "POST",
    `${STORAGE_COMMAND_BASE}/${encodeURIComponent(options.storageId)}/copy`,
    typed !== null
      ? { candidate: typed.candidate, ...options.authority }
      : {
          newStorageId: legacy!.newStorageId,
          name: legacy!.name,
          ...options.authority,
        },
    normalizeStorageSave,
    fetchImpl,
  );
}

export type StorageFormSubmission = {
  readonly submissionId: string;
  readonly candidate: StorageSaveCandidate;
  readonly authority: StorageSaveAuthority;
  readonly operation: "add" | "edit" | "copy";
  readonly sourceId: string | null;
};

export type StorageSubmissionReceipt =
  | { readonly state: "UNRESOLVED" }
  | { readonly state: "MISMATCH" }
  | {
      readonly state: "COMMITTED";
      readonly revisionId: string;
      readonly revisionSequence: number | null;
      readonly currentChanged: boolean;
    }
  | {
      readonly state: "NOT_COMMITTED";
      readonly code: string;
      readonly reason?: string;
      readonly nextAction?: string;
    };

function storageSubmissionReceipt(
  payload: unknown,
  submissionId: string,
  status: number,
  writing: boolean,
): StorageSubmissionReceipt {
  const value = readRecord(payload, "storage submission");
  if (value.submissionId === submissionId) {
    if (
      status === 200 &&
      value.state === "COMMITTED" &&
      typeof value.revisionId === "string" &&
      isSafeIdentifier(value.revisionId)
    ) {
      const revisionSequence =
        typeof value.revisionSequence === "number" &&
        Number.isSafeInteger(value.revisionSequence) &&
        value.revisionSequence >= 0
          ? value.revisionSequence
          : null;
      return {
        state: "COMMITTED",
        revisionId: value.revisionId,
        revisionSequence,
        currentChanged: value.currentChanged === true,
      };
    }
    if (writing && status === 409 && value.state === "MISMATCH")
      return { state: "MISMATCH" };
    if (value.state === "NOT_COMMITTED") {
      const failure = readRecord(value.failure, "storage refusal");
      if (
        !(writing ? failure.status === status : status === 200) ||
        typeof failure.code !== "string" ||
        !isSafeIdentifier(failure.code)
      )
        return { state: "UNRESOLVED" };
      return {
        state: "NOT_COMMITTED",
        code: failure.code,
        ...(typeof failure.reason === "string" &&
        isSafeIdentifier(failure.reason)
          ? { reason: failure.reason }
          : {}),
        ...(failure.code === "storage_disable_referenced" &&
        typeof failure.nextAction === "string" &&
        failure.nextAction.length <= 120
          ? { nextAction: failure.nextAction }
          : {}),
      };
    }
  }
  return { state: "UNRESOLVED" };
}

export async function submitStorageForm(
  token: string | null,
  command: StorageFormSubmission,
  fetchImpl: FetchLike = fetch,
): Promise<StorageSubmissionReceipt> {
  const { submissionId, candidate, authority, operation, sourceId } = command;
  const edit = operation === "edit";
  const copy = operation === "copy";
  if (
    !isRequestId(submissionId) ||
    !validateStorageCandidate(candidate, edit) ||
    (copy && (sourceId === null || !isSafeIdentifier(sourceId)))
  ) {
    return { state: "NOT_COMMITTED", code: "invalid_request" };
  }
  const url = copy
    ? `${STORAGE_COMMAND_BASE}/${encodeURIComponent(sourceId!)}/copy`
    : edit
      ? `${STORAGE_COMMAND_BASE}/${encodeURIComponent(candidate.storageId)}`
      : STORAGE_COMMAND_BASE;
  return writeStorageSubmission(
    token,
    submissionId,
    url,
    edit ? "PUT" : "POST",
    { ...(copy ? { candidate } : candidate), ...authority },
    fetchImpl,
  );
}

export type StorageLifecycleSubmission = StorageLifecycleCommandOptions & {
  readonly submissionId: string;
  readonly operation: "enable" | "disable" | "remove";
};

export async function submitStorageLifecycle(
  token: string | null,
  command: StorageLifecycleSubmission,
  fetchImpl: FetchLike = fetch,
): Promise<StorageSubmissionReceipt> {
  const { submissionId, storageId, authority, operation } = command;
  if (!isRequestId(submissionId) || !isSafeIdentifier(storageId))
    return { state: "NOT_COMMITTED", code: "invalid_request" };
  const url = `${STORAGE_COMMAND_BASE}/${encodeURIComponent(storageId)}`;
  return writeStorageSubmission(
    token,
    submissionId,
    operation === "remove" ? url : `${url}/${operation}`,
    operation === "remove" ? "DELETE" : "POST",
    operation === "remove"
      ? { ...authority }
      : { ...authority, enabled: operation === "enable" },
    fetchImpl,
  );
}

async function writeStorageSubmission(
  _sessionIdentity: string | null,
  submissionId: string,
  url: string,
  method: "PUT" | "POST" | "DELETE",
  body: object,
  fetchImpl: FetchLike,
): Promise<StorageSubmissionReceipt> {
  try {
    const response = await fetchImpl(url, {
      method,
      headers: operationsMutationHeaders(),
      body: JSON.stringify({ ...body, submissionId }),
    });
    if (response.status === 401 || response.status === 403)
      return {
        state: "NOT_COMMITTED",
        code: response.status === 401 ? "unauthorized" : "forbidden",
      };
    return storageSubmissionReceipt(
      await response.json(),
      submissionId,
      response.status,
      true,
    );
  } catch {
    return { state: "UNRESOLVED" };
  }
}

export async function readStorageFormSubmission(
  _sessionIdentity: string | null,
  submissionId: string,
  signal: AbortSignal,
  fetchImpl: FetchLike = fetch,
): Promise<StorageSubmissionReceipt> {
  try {
    const response = await fetchImpl(
      `${STORAGE_MANAGEMENT_BASE}/submission?submissionId=${encodeURIComponent(submissionId)}`,
      { headers: operationsHeaders(), cache: "no-store", signal },
    );
    if (response.ok)
      return storageSubmissionReceipt(
        await response.json(),
        submissionId,
        response.status,
        false,
      );
  } catch {
    // No original-request evidence was read.
  }
  return { state: "UNRESOLVED" };
}

export async function setStorageEnabled(
  token: string | null,
  options: StorageLifecycleCommandOptions & { readonly enabled: boolean },
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<StorageSaveModel>> {
  if (
    !isSafeIdentifier(options.storageId) ||
    typeof options.enabled !== "boolean"
  ) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "POST",
    `${STORAGE_COMMAND_BASE}/${encodeURIComponent(options.storageId)}/${options.enabled ? "enable" : "disable"}`,
    {
      enabled: options.enabled,
      ...options.authority,
    },
    normalizeStorageSave,
    fetchImpl,
  );
}

export async function removeStorage(
  token: string | null,
  options: StorageLifecycleCommandOptions,
  fetchImpl: FetchLike = fetch,
): Promise<ApiMutationResult<{ readonly removed: { readonly id: string } }>> {
  if (!isSafeIdentifier(options.storageId))
    return { ok: false, status: 400, code: "invalid_request" };
  return submitApiMutation(
    token,
    "DELETE",
    `${STORAGE_COMMAND_BASE}/${encodeURIComponent(options.storageId)}`,
    { ...options.authority },
    (payload) => {
      const id = (payload as { removed?: { id?: unknown } }).removed?.id;
      if (id !== options.storageId)
        throw new Error("Invalid Storage removal receipt");
      return { removed: { id } };
    },
    fetchImpl,
  );
}
