import {
  normalizeSystemStatus,
  type SystemStatusModel,
} from "../../entities/library/system-status";
import {
  normalizeStorageFiles,
  type StorageFilesModel,
} from "../../entities/library/storage-files";
import {
  normalizeMediaLibraryFiles,
  normalizeMediaLibraryList,
  type MediaLibraryFilesModel,
  type MediaLibraryListModel,
} from "../../entities/library/media-library-files";
import {
  MediaLibraryFilesApiError,
  StorageFilesApiError,
  SystemStatusApiError,
} from "./api-errors";
import {
  readErrorEnvelope,
  type ErrorEnvelope,
  type FetchLike,
} from "./api-request";

export async function fetchSystemStatus(
  _token: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<SystemStatusModel> {
  const headers: Record<string, string> = { Accept: "application/json" };
  let response: Response;
  try {
    response = await fetchImpl("/api/system/status", {
      method: "GET",
      headers,
    });
  } catch {
    throw new SystemStatusApiError("unavailable");
  }
  if (response.status === 401) {
    throw new SystemStatusApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new SystemStatusApiError("forbidden");
  }
  if (response.status >= 500) {
    const envelope = await readErrorEnvelope(response);
    if (envelope.code === "configuration_unavailable") {
      throw new SystemStatusApiError("rejected");
    }
    throw new SystemStatusApiError("unavailable");
  }
  if (!response.ok) {
    throw new SystemStatusApiError("rejected");
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new SystemStatusApiError("malformed");
  }
  try {
    return normalizeSystemStatus(payload);
  } catch {
    throw new SystemStatusApiError("malformed");
  }
}

/**
 * Bounded, secret-free reason a Files read did not return a document.
 *
 * A Storage-provider read/permission failure is explicitly NOT an account
 * RBAC denial: the operator is still authorized, only the provider read
 * failed. Returning it as a result instead of an error keeps the shared
 * boundary from clearing a valid authority, and lets the feature render the
 * backend-supplied bounded next action.
 */
export type StorageFilesFailureKind =
  | "storage_unavailable"
  | "configuration_unavailable"
  | "storage_not_found"
  | "storage_disabled"
  | "invalid_path"
  | "not_found"
  | "not_directory"
  | "invalid_cursor"
  | "resource_library_not_found"
  | "resource_library_mismatch"
  | "rejected";

export interface StorageFilesFailure {
  readonly kind: StorageFilesFailureKind;
  readonly title: string;
  readonly nextAction: string;
}

export type StorageFilesRead =
  | { readonly ok: true; readonly model: StorageFilesModel }
  | { readonly ok: false; readonly failure: StorageFilesFailure };

const STORAGE_FILES_FAILURE_TITLES: Readonly<
  Record<StorageFilesFailureKind, string>
> = {
  storage_unavailable: "Storage read failed",
  configuration_unavailable: "No Active runtime",
  storage_not_found: "Storage not found",
  storage_disabled: "Storage disabled",
  invalid_path: "Invalid Storage-relative path",
  not_found: "Directory not found",
  not_directory: "Not a directory",
  invalid_cursor: "Page continuation no longer valid",
  resource_library_not_found: "ResourceLibrary not available",
  resource_library_mismatch: "ResourceLibrary does not use this Storage",
  rejected: "Request rejected",
};

const PROVIDER_FAILURE_CATEGORIES: readonly string[] = [
  "permission_denied",
  "authentication_failed",
  "connection_failed",
  "timeout",
  "rate_limited",
  "missing_secret",
  "invalid_configuration",
  "symlink_not_traversable",
  "symlink_not_selectable",
  "malformed_response",
  "unknown",
];

const DEFAULT_NEXT_ACTION =
  "Reload the current Active runtime and retry the same browse.";

function envelopeHasKnownStorageFailure(envelope: ErrorEnvelope): boolean {
  if (envelope.code === "configuration_unavailable") {
    return true;
  }
  if (
    typeof envelope.code === "string" &&
    envelope.code.startsWith("storage_browser_")
  ) {
    return true;
  }
  const details =
    envelope.details !== null &&
    typeof envelope.details === "object" &&
    !Array.isArray(envelope.details)
      ? (envelope.details as Record<string, unknown>)
      : {};
  return (
    typeof details.category === "string" &&
    PROVIDER_FAILURE_CATEGORIES.includes(details.category)
  );
}

function failureFromErrorEnvelope(
  code: string | undefined,
  details: unknown,
): StorageFilesFailure {
  const record =
    details !== null && typeof details === "object"
      ? (details as Record<string, unknown>)
      : {};
  const category =
    typeof record.category === "string" ? record.category : undefined;
  const nextAction =
    typeof record.nextAction === "string" && record.nextAction.length > 0
      ? record.nextAction
      : DEFAULT_NEXT_ACTION;
  let kind: StorageFilesFailureKind = "rejected";
  if (category !== undefined) {
    if (PROVIDER_FAILURE_CATEGORIES.includes(category)) {
      kind = "storage_unavailable";
    } else if (category === "storage_not_found") {
      kind = "storage_not_found";
    } else if (category === "disabled") {
      kind = "storage_disabled";
    } else if (category === "invalid_path") {
      kind = "invalid_path";
    } else if (category === "not_found") {
      kind = "not_found";
    } else if (category === "not_directory") {
      kind = "not_directory";
    } else if (category === "cursor_invalid" || category === "cursor_expired") {
      kind = "invalid_cursor";
    } else if (category === "resource_library_not_found") {
      kind = "resource_library_not_found";
    } else if (category === "resource_library_mismatch") {
      kind = "resource_library_mismatch";
    }
  } else if (code === "configuration_unavailable") {
    kind = "configuration_unavailable";
  }
  return { kind, title: STORAGE_FILES_FAILURE_TITLES[kind], nextAction };
}

function isSafeScopedIdentifier(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 1024 &&
    !value.includes("/") &&
    !value.includes("\\") &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

export type StorageFilesQueryOptions = {
  readonly resourceLibraryId: string;
  readonly path?: string;
  readonly cursor?: string | null;
};

export function storageFilesUrl(options: StorageFilesQueryOptions): string {
  const params = new URLSearchParams();
  if (options.path !== undefined && options.path !== "") {
    params.set("path", options.path);
  }
  if (options.cursor !== undefined && options.cursor !== null) {
    params.set("cursor", options.cursor);
  }
  const qs = params.toString();
  return `/api/resource-libraries/${encodeURIComponent(options.resourceLibraryId)}/files${qs ? `?${qs}` : ""}`;
}

export async function fetchStorageFiles(
  _token: string | null,
  options: StorageFilesQueryOptions,
  fetchImpl: FetchLike = fetch,
): Promise<StorageFilesRead> {
  if (!isSafeScopedIdentifier(options.resourceLibraryId)) {
    return {
      ok: false,
      failure: failureFromErrorEnvelope(
        "storage_browser_resource_library_not_found",
        {
          category: "resource_library_not_found",
        },
      ),
    };
  }
  const headers: Record<string, string> = { Accept: "application/json" };
  let response: Response;
  try {
    response = await fetchImpl(storageFilesUrl(options), {
      method: "GET",
      headers,
    });
  } catch {
    throw new StorageFilesApiError("unavailable");
  }
  // Authentication rejection is owned by the shared authorized-read boundary,
  // which clears the rejected authority and cache exactly once.
  if (response.status === 401) {
    throw new StorageFilesApiError("unauthorized");
  }
  // A 403 is either an account RBAC denial (stable code "forbidden") or
  // a Storage-provider permission failure (stable code
  // "storage_browser_permission_denied"). Only the former may clear a valid
  // authority; the latter is a bounded read failure with Storage-specific
  // recovery.
  if (response.status === 403) {
    const envelope = await readErrorEnvelope(response);
    if (envelope.code === "forbidden") {
      throw new StorageFilesApiError("forbidden");
    }
    return {
      ok: false,
      failure: failureFromErrorEnvelope(envelope.code, envelope.details),
    };
  }
  if (response.status >= 500) {
    const envelope = await readErrorEnvelope(response);
    if (envelopeHasKnownStorageFailure(envelope)) {
      return {
        ok: false,
        failure: failureFromErrorEnvelope(envelope.code, envelope.details),
      };
    }
    throw new StorageFilesApiError("unavailable");
  }
  if (!response.ok) {
    const envelope = await readErrorEnvelope(response);
    return {
      ok: false,
      failure: failureFromErrorEnvelope(envelope.code, envelope.details),
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new StorageFilesApiError("malformed");
  }
  try {
    return { ok: true, model: normalizeStorageFiles(payload) };
  } catch {
    throw new StorageFilesApiError("malformed");
  }
}

// ---------------------------------------------------------------------------
// MediaLibrary read-only browse API (Slice 38)
// ---------------------------------------------------------------------------

export type MediaLibraryFilesFailureKind =
  | "storage_unavailable"
  | "configuration_unavailable"
  | "storage_not_found"
  | "storage_disabled"
  | "invalid_path"
  | "not_found"
  | "not_directory"
  | "invalid_cursor"
  | "media_library_not_found"
  | "rejected";

export interface MediaLibraryFilesFailure {
  readonly kind: MediaLibraryFilesFailureKind;
  readonly title: string;
  readonly nextAction: string;
}

export type MediaLibraryFilesRead =
  | { readonly ok: true; readonly model: MediaLibraryFilesModel }
  | { readonly ok: false; readonly failure: MediaLibraryFilesFailure };

const MEDIA_LIBRARY_FILES_FAILURE_TITLES: Readonly<
  Record<MediaLibraryFilesFailureKind, string>
> = {
  storage_unavailable: "Storage read failed",
  configuration_unavailable: "No Active runtime",
  storage_not_found: "Storage not found",
  storage_disabled: "Storage disabled",
  invalid_path: "Invalid MediaLibrary-relative path",
  not_found: "Directory not found",
  not_directory: "Not a directory",
  invalid_cursor: "Page continuation no longer valid",
  media_library_not_found: "MediaLibrary not available",
  rejected: "Request rejected",
};

const DEFAULT_MEDIA_NEXT_ACTION =
  "Reload the current Active runtime and retry the same browse.";

function mediaFailureFromErrorEnvelope(
  code: string | undefined,
  details: unknown,
): MediaLibraryFilesFailure {
  const record =
    details !== null && typeof details === "object"
      ? (details as Record<string, unknown>)
      : {};
  const category =
    typeof record.category === "string" ? record.category : undefined;
  const nextAction =
    typeof record.nextAction === "string" && record.nextAction.length > 0
      ? record.nextAction
      : DEFAULT_MEDIA_NEXT_ACTION;
  let kind: MediaLibraryFilesFailureKind = "rejected";
  if (category !== undefined) {
    if (PROVIDER_FAILURE_CATEGORIES.includes(category)) {
      kind = "storage_unavailable";
    } else if (category === "storage_not_found") {
      kind = "storage_not_found";
    } else if (category === "disabled") {
      kind = "storage_disabled";
    } else if (category === "invalid_path") {
      kind = "invalid_path";
    } else if (category === "not_found") {
      kind = "not_found";
    } else if (category === "not_directory") {
      kind = "not_directory";
    } else if (category === "cursor_invalid" || category === "cursor_expired") {
      kind = "invalid_cursor";
    } else if (category === "media_library_not_found") {
      kind = "media_library_not_found";
    }
  } else if (code === "configuration_unavailable") {
    kind = "configuration_unavailable";
  }
  return {
    kind,
    title: MEDIA_LIBRARY_FILES_FAILURE_TITLES[kind],
    nextAction,
  };
}

export type MediaLibraryFilesQueryOptions = {
  readonly mediaLibraryId: string;
  readonly path?: string;
  readonly cursor?: string | null;
};

export function mediaLibraryFilesUrl(
  options: MediaLibraryFilesQueryOptions,
): string {
  const params = new URLSearchParams();
  if (options.path !== undefined && options.path !== "") {
    params.set("path", options.path);
  }
  if (options.cursor !== undefined && options.cursor !== null) {
    params.set("cursor", options.cursor);
  }
  const qs = params.toString();
  return `/api/media-libraries/${encodeURIComponent(options.mediaLibraryId)}/files${qs ? `?${qs}` : ""}`;
}

export async function fetchMediaLibraryFiles(
  _token: string | null,
  options: MediaLibraryFilesQueryOptions,
  fetchImpl: FetchLike = fetch,
): Promise<MediaLibraryFilesRead> {
  if (!isSafeScopedIdentifier(options.mediaLibraryId)) {
    return {
      ok: false,
      failure: mediaFailureFromErrorEnvelope(
        "storage_browser_media_library_not_found",
        {
          category: "media_library_not_found",
        },
      ),
    };
  }
  const headers: Record<string, string> = { Accept: "application/json" };
  let response: Response;
  try {
    response = await fetchImpl(mediaLibraryFilesUrl(options), {
      method: "GET",
      headers,
    });
  } catch {
    throw new MediaLibraryFilesApiError("unavailable");
  }
  // Authentication rejection is owned by the shared authorized-read boundary,
  // which clears the rejected authority and cache exactly once.
  if (response.status === 401) {
    throw new MediaLibraryFilesApiError("unauthorized");
  }
  // A 403 is either an account RBAC denial (stable code "forbidden") or
  // a Storage-provider permission failure; only the former may clear a valid
  // authority.
  if (response.status === 403) {
    const envelope = await readErrorEnvelope(response);
    if (envelope.code === "forbidden") {
      throw new MediaLibraryFilesApiError("forbidden");
    }
    return {
      ok: false,
      failure: mediaFailureFromErrorEnvelope(envelope.code, envelope.details),
    };
  }
  if (response.status >= 500) {
    const envelope = await readErrorEnvelope(response);
    if (envelopeHasKnownStorageFailure(envelope)) {
      return {
        ok: false,
        failure: mediaFailureFromErrorEnvelope(envelope.code, envelope.details),
      };
    }
    throw new MediaLibraryFilesApiError("unavailable");
  }
  if (!response.ok) {
    const envelope = await readErrorEnvelope(response);
    return {
      ok: false,
      failure: mediaFailureFromErrorEnvelope(envelope.code, envelope.details),
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new MediaLibraryFilesApiError("malformed");
  }
  try {
    return { ok: true, model: normalizeMediaLibraryFiles(payload) };
  } catch {
    throw new MediaLibraryFilesApiError("malformed");
  }
}

export async function fetchMediaLibraryList(
  _token: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<MediaLibraryListModel> {
  const headers: Record<string, string> = { Accept: "application/json" };
  let response: Response;
  try {
    response = await fetchImpl("/api/media-libraries", {
      method: "GET",
      headers,
    });
  } catch {
    throw new MediaLibraryFilesApiError("unavailable");
  }
  if (response.status === 401) {
    throw new MediaLibraryFilesApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new MediaLibraryFilesApiError("forbidden");
  }
  if (response.status >= 500) {
    throw new MediaLibraryFilesApiError("unavailable");
  }
  if (!response.ok) {
    throw new MediaLibraryFilesApiError("rejected");
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new MediaLibraryFilesApiError("malformed");
  }
  try {
    return normalizeMediaLibraryList(payload);
  } catch {
    throw new MediaLibraryFilesApiError("malformed");
  }
}
