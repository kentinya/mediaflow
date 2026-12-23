import type { SystemStorage } from "../../entities/library/system-status";
import {
  normalizeResourceLibrarySave,
  type ResourceLibrarySaveModel,
} from "../../entities/library/resource-library";
import {
  MEDIA_LIBRARY_ID,
  normalizeMediaLibraryRemoval,
  normalizeMediaLibraryRemovalPreview,
  normalizeMediaLibrarySave,
  type MediaLibraryRemovalModel,
  type MediaLibraryRemovalPreviewModel,
  type MediaLibrarySaveModel,
} from "../../entities/library/media-library";
import {
  normalizeRemovalPreview,
  normalizeResourceLibraryRemoval,
  type RemovalPreviewModel,
  type ResourceLibraryRemovalModel,
} from "../../entities/library/resource-library-removal";
import { readErrorEnvelope, type FetchLike } from "./api-request";
import {
  failureDetailsSpread,
  submitApiMutation,
  type ApiMutationFailureDetails as AutomationMutationFailureDetails,
  type ApiMutationResult as AutomationMutationResult,
} from "./api-mutation";

/**
 * The supported ResourceLibrary include/exclude/stability policy.
 *
 * A rule is either a bounded glob/path string or an explicit
 * `{kind, pattern}` object, exactly the shape the backend validates and the
 * production runtime loader consumes. Omitting the whole policy preserves the
 * exact legacy defaults and every unexposed field of an existing object.
 */
export interface ResourceLibraryScanRule {
  readonly kind?: string;
  readonly pattern: string;
}

export interface ResourceLibraryStabilityPolicy {
  readonly minimumAgeSeconds?: number;
  readonly modifiedThresholdSeconds?: number;
  readonly stableSizeDurationSeconds?: number;
}

export interface SaveResourceLibraryOptions {
  readonly resourceLibraryId: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly storageId: string;
  readonly storagePath: string;
  readonly includeRules?: readonly (string | ResourceLibraryScanRule)[];
  readonly excludeRules?: readonly (string | ResourceLibraryScanRule)[];
  readonly stability?: ResourceLibraryStabilityPolicy;
}

const RESOURCE_LIBRARY_SAVE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

export async function saveResourceLibrary(
  token: string | null,
  options: SaveResourceLibraryOptions,
  fetchImpl: FetchLike = fetch,
): Promise<AutomationMutationResult<ResourceLibrarySaveModel>> {
  if (
    !RESOURCE_LIBRARY_SAVE_ID.test(options.resourceLibraryId) ||
    options.name.trim().length === 0 ||
    options.name.length > 120 ||
    typeof options.enabled !== "boolean" ||
    options.storageId.trim().length === 0 ||
    options.storageId.length > 64 ||
    options.storageId.includes("/") ||
    options.storageId.includes("\\") ||
    options.storagePath.length > 4096 ||
    options.name.includes("\u0000") ||
    options.storagePath.includes("\u0000")
  ) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "POST",
    "/api/resource-libraries",
    {
      resourceLibraryId: options.resourceLibraryId,
      name: options.name,
      enabled: options.enabled,
      storageId: options.storageId,
      storagePath: options.storagePath,
      ...resourceLibraryPolicyBody(options),
    },
    normalizeResourceLibrarySave,
    fetchImpl,
  );
}

/**
 * The optional policy fields of one Save/edit body.
 *
 * Only fields the caller actually supplied are sent, so a legacy caller keeps
 * its exact current request body and an edit never rewrites policy it did not
 * intend to change.
 */
function resourceLibraryPolicyBody(
  options: SaveResourceLibraryOptions,
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (options.includeRules !== undefined) {
    body["includeRules"] = [...options.includeRules];
  }
  if (options.excludeRules !== undefined) {
    body["excludeRules"] = [...options.excludeRules];
  }
  if (options.stability !== undefined) {
    body["stability"] = { ...options.stability };
  }
  return body;
}

export interface LibraryEditProjection<T> {
  readonly library: T;
  readonly storages: readonly SystemStorage[];
  readonly activeRevisionId: string;
  readonly activeVersion: number;
  readonly activeDigest: string;
}

async function fetchLibraryEditProjection<T>(
  token: string | null,
  path: string,
  fetchImpl: FetchLike,
  key: string,
  normalize: (value: unknown) => T,
): Promise<AutomationMutationResult<LibraryEditProjection<T>>> {
  let response: Response;
  try {
    response = await fetchImpl(path, {
      headers: directFilesReadHeaders(token),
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
        typeof envelope.code === "string" ? envelope.code : "request_rejected",
    };
  }
  try {
    const source = (await response.json()) as Record<string, unknown>;
    const active = source.active as Record<string, unknown>;
    if (!Array.isArray(source.storages)) {
      throw new Error("missing edit Storage projection");
    }
    const storages = source.storages.map((value) => {
      const storage = value as Record<string, unknown>;
      // A Storage name is optional in a legal Active document.  The edit
      // projection returns the stored value (possibly null/empty), so the
      // display label falls back to the stable Storage ID exactly like the
      // other Storage projections; the exact ID remains the submitted value.
      if (
        typeof storage.id !== "string" ||
        !(
          storage.name === null ||
          storage.name === undefined ||
          typeof storage.name === "string"
        ) ||
        typeof storage.type !== "string" ||
        typeof storage.readOnly !== "boolean" ||
        storage.enabled !== true
      ) {
        throw new Error("invalid edit Storage projection");
      }
      const name =
        typeof storage.name === "string" && storage.name.length > 0
          ? storage.name
          : storage.id;
      return {
        id: storage.id,
        name,
        type: storage.type,
        readOnly: storage.readOnly,
        enabled: true,
      } satisfies SystemStorage;
    });
    return {
      ok: true,
      status: response.status,
      model: {
        library: normalize(source[key]),
        storages,
        activeRevisionId: String(active.revisionId),
        activeVersion: Number(active.revisionSequence),
        activeDigest: String(active.digest),
      },
    };
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
}

export function fetchResourceLibraryEdit(
  token: string | null,
  id: string,
  fetchImpl: FetchLike = fetch,
) {
  return fetchLibraryEditProjection(
    token,
    `/api/resource-libraries/${encodeURIComponent(id)}/edit`,
    fetchImpl,
    "resourceLibrary",
    (value) => {
      const item = value as Record<string, unknown>;
      return {
        resourceLibraryId: String(item.id),
        name: String(item.name),
        // A legal Active may omit `enabled`; the runtime and Save contract
        // both treat that as the enabled default, so an edit must not silently
        // disable the library the operator only renamed.
        enabled: item.enabled !== false,
        storageId: String(item.storageId),
        storagePath:
          typeof item.storagePath === "string" ? item.storagePath : "",
        ...(Array.isArray(item.includeRules)
          ? {
              includeRules: item.includeRules as readonly (
                string | ResourceLibraryScanRule
              )[],
            }
          : {}),
        ...(Array.isArray(item.excludeRules)
          ? {
              excludeRules: item.excludeRules as readonly (
                string | ResourceLibraryScanRule
              )[],
            }
          : {}),
        ...(typeof item.stability === "object" && item.stability !== null
          ? { stability: item.stability as ResourceLibraryStabilityPolicy }
          : {}),
      } satisfies SaveResourceLibraryOptions;
    },
  );
}

export function editResourceLibrary(
  token: string | null,
  options: SaveResourceLibraryOptions & {
    readonly expectedRevisionId: string;
    readonly expectedVersion: number;
    readonly expectedDigest: string;
  },
  fetchImpl: FetchLike = fetch,
) {
  return submitApiMutation(
    token,
    "PUT",
    `/api/resource-libraries/${encodeURIComponent(options.resourceLibraryId)}`,
    { ...options },
    normalizeResourceLibrarySave,
    fetchImpl,
  );
}

function directFilesReadHeaders(token: string | null): HeadersInit {
  void token;
  // The HttpOnly session cookie is attached by the browser; JavaScript never
  // handles the credential.
  return { Accept: "application/json" };
}

/** Bounded secret-free removal preview from the current Active snapshot. */
export async function fetchResourceLibraryRemovalPreview(
  token: string | null,
  resourceLibraryId: string,
  fetchImpl: FetchLike = fetch,
): Promise<
  | { readonly ok: true; readonly model: RemovalPreviewModel }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly details?: AutomationMutationFailureDetails;
    }
> {
  if (resourceLibraryId.trim().length === 0) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/resource-libraries/${encodeURIComponent(resourceLibraryId)}/removal-preview`,
      { headers: directFilesReadHeaders(token) },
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
  try {
    return { ok: true, model: normalizeRemovalPreview(await response.json()) };
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
}

/**
 * Removes one unreferenced ResourceLibrary from managed configuration.  The
 * request binds the exact previewed Active revision and selected library
 * identity; the backend rejects stale, mismatched or disabled confirmations
 * and publishes the validated successor atomically, never touching Storage
 * content.
 */
export async function removeResourceLibrary(
  token: string | null,
  resourceLibraryId: string,
  expected: {
    readonly revisionId: string;
    readonly version: number;
    readonly digest: string;
    readonly libraryId: string;
  },
  fetchImpl: FetchLike = fetch,
): Promise<AutomationMutationResult<ResourceLibraryRemovalModel>> {
  if (
    resourceLibraryId.trim().length === 0 ||
    resourceLibraryId.length > 128 ||
    expected.libraryId !== resourceLibraryId ||
    expected.revisionId.trim().length === 0 ||
    expected.revisionId.length > 128 ||
    expected.digest.trim().length === 0 ||
    expected.digest.length > 128 ||
    !Number.isSafeInteger(expected.version) ||
    expected.version < 0
  ) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "DELETE",
    `/api/resource-libraries/${encodeURIComponent(resourceLibraryId)}`,
    {
      expectedRevisionId: expected.revisionId,
      expectedVersion: expected.version,
      expectedDigest: expected.digest,
      expectedLibraryId: expected.libraryId,
    },
    normalizeResourceLibraryRemoval,
    fetchImpl,
  );
}

export interface SaveMediaLibraryOptions {
  readonly mediaLibraryId: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly storageId: string;
  readonly rootPath: string;
}

/**
 * Saves one MediaLibrary-page candidate through the exact checked Active
 * boundary.  Client-side validation mirrors the backend admission contract so
 * an obviously invalid candidate never reaches the mutation, and the strict
 * response normalizer fails a malformed or split-identity success closed.
 */
export async function saveMediaLibrary(
  token: string | null,
  options: SaveMediaLibraryOptions,
  fetchImpl: FetchLike = fetch,
): Promise<AutomationMutationResult<MediaLibrarySaveModel>> {
  if (
    !MEDIA_LIBRARY_ID.test(options.mediaLibraryId) ||
    options.name.trim().length === 0 ||
    options.name.length > 120 ||
    typeof options.enabled !== "boolean" ||
    options.storageId.trim().length === 0 ||
    options.storageId.length > 64 ||
    options.storageId.includes("/") ||
    options.storageId.includes("\\") ||
    options.rootPath.length > 4096 ||
    options.name.includes("\u0000") ||
    options.rootPath.includes("\u0000")
  ) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "POST",
    "/api/media-libraries",
    {
      mediaLibraryId: options.mediaLibraryId,
      name: options.name,
      enabled: options.enabled,
      storageId: options.storageId,
      rootPath: options.rootPath,
    },
    normalizeMediaLibrarySave,
    fetchImpl,
  );
}

export function fetchMediaLibraryEdit(
  token: string | null,
  id: string,
  fetchImpl: FetchLike = fetch,
) {
  return fetchLibraryEditProjection(
    token,
    `/api/media-libraries/${encodeURIComponent(id)}/edit`,
    fetchImpl,
    "mediaLibrary",
    (value) => {
      const item = value as Record<string, unknown>;
      return {
        mediaLibraryId: String(item.id),
        name: String(item.name),
        // A legal Active may omit `enabled`; the runtime and Save contract
        // both treat that as the enabled default, so an edit must not silently
        // disable the library the operator only renamed.
        enabled: item.enabled !== false,
        storageId: String(item.storageId),
        rootPath: typeof item.rootPath === "string" ? item.rootPath : "",
      } satisfies SaveMediaLibraryOptions;
    },
  );
}

export function editMediaLibrary(
  token: string | null,
  options: SaveMediaLibraryOptions & {
    readonly expectedRevisionId: string;
    readonly expectedVersion: number;
    readonly expectedDigest: string;
  },
  fetchImpl: FetchLike = fetch,
) {
  return submitApiMutation(
    token,
    "PUT",
    `/api/media-libraries/${encodeURIComponent(options.mediaLibraryId)}`,
    { ...options },
    normalizeMediaLibrarySave,
    fetchImpl,
  );
}

export async function fetchMediaLibraryRemovalPreview(
  token: string | null,
  mediaLibraryId: string,
  fetchImpl: FetchLike = fetch,
): Promise<
  | { readonly ok: true; readonly model: MediaLibraryRemovalPreviewModel }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly details?: AutomationMutationFailureDetails;
    }
> {
  if (!MEDIA_LIBRARY_ID.test(mediaLibraryId)) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/media-libraries/${encodeURIComponent(mediaLibraryId)}/removal-preview`,
      { headers: directFilesReadHeaders(token) },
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
  try {
    return {
      ok: true,
      model: normalizeMediaLibraryRemovalPreview(await response.json()),
    };
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
}

/**
 * Removes one unreferenced MediaLibrary from managed configuration.  The
 * request binds the exact previewed Active revision and selected library
 * identity; the backend rejects stale, mismatched, disabled or referenced
 * confirmations and publishes the validated successor atomically, never
 * deleting the MediaLibrary root or any Storage content.
 */
export async function removeMediaLibrary(
  token: string | null,
  mediaLibraryId: string,
  expected: {
    readonly revisionId: string;
    readonly version: number;
    readonly digest: string;
    readonly libraryId: string;
  },
  fetchImpl: FetchLike = fetch,
): Promise<AutomationMutationResult<MediaLibraryRemovalModel>> {
  if (
    !MEDIA_LIBRARY_ID.test(mediaLibraryId) ||
    expected.libraryId !== mediaLibraryId ||
    expected.revisionId.trim().length === 0 ||
    expected.revisionId.length > 128 ||
    expected.digest.trim().length === 0 ||
    expected.digest.length > 128 ||
    !Number.isSafeInteger(expected.version) ||
    expected.version < 0
  ) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  return submitApiMutation(
    token,
    "DELETE",
    `/api/media-libraries/${encodeURIComponent(mediaLibraryId)}`,
    {
      expectedRevisionId: expected.revisionId,
      expectedVersion: expected.version,
      expectedDigest: expected.digest,
      expectedLibraryId: expected.libraryId,
    },
    normalizeMediaLibraryRemoval,
    fetchImpl,
  );
}
