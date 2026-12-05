/**
 * Bounded, same-application return context for native V2 Settings.
 *
 * Only allowlisted product destinations and their own bounded view state travel
 * here: Storage and the two Files pages. The Rules workspace owns its own
 * navigation, so no rules-specific handoff parameter exists: the operator
 * enters Settings through the ordinary path and the browser's own history
 * returns to the Rules address it came from.
 */

export type SettingsReturnTarget = "storage" | "resource-files" | "media-files";

export interface SettingsReturnContext {
  readonly target: SettingsReturnTarget;
  readonly libraryId?: string;
  readonly path?: string;
}

const TARGET_PATHS: Readonly<Record<SettingsReturnTarget, string>> = {
  storage: "/storage",
  "resource-files": "/resourcelib/files",
  "media-files": "/medialib/files",
};

const RETURN_TARGETS: readonly SettingsReturnTarget[] = [
  "storage",
  "resource-files",
  "media-files",
];
const MAX_ID_LENGTH = 1024;
const MAX_PATH_LENGTH = 4096;

function safeId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    !value.includes("/") &&
    !value.includes("\\") &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

function safePath(value: unknown): value is string {
  if (value === "") return true;
  if (
    typeof value !== "string" ||
    value.length > MAX_PATH_LENGTH ||
    value.startsWith("/") ||
    value.includes("\\") ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    return false;
  }
  return value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");
}

/**
 * The retired Rules handoff parameter. A Rules URL is not a Settings origin any
 * more, so a context carrying it is refused instead of being reinterpreted.
 */
const RETIRED_RULES_SECTION_KEY = "returnSection";

/** One allowlisted return target; any other value is not a Settings handoff. */
export function isSettingsReturnTarget(
  value: unknown,
): value is SettingsReturnTarget {
  return (
    typeof value === "string" &&
    (RETURN_TARGETS as readonly string[]).includes(value)
  );
}

export function settingsReturnSearch(
  context: SettingsReturnContext,
): Record<string, string> {
  const search: Record<string, string> = { returnTo: context.target };
  if (context.libraryId && safeId(context.libraryId)) {
    search["returnLibraryId"] = context.libraryId;
  }
  if (context.path && safePath(context.path)) {
    search["returnPath"] = context.path;
  }
  return search;
}

export function readSettingsReturnContext(
  search: Record<string, unknown> | null | undefined,
): SettingsReturnContext | null {
  if (!search) return null;
  const target = search["returnTo"];
  if (!isSettingsReturnTarget(target)) return null;
  const libraryId = search["returnLibraryId"];
  const path = search["returnPath"];
  // The Rules handoff is retired with its family parameter: a URL still
  // carrying it is not a Settings return context.
  if (search[RETIRED_RULES_SECTION_KEY] !== undefined) return null;
  if (libraryId !== undefined && !safeId(libraryId)) return null;
  if (path !== undefined && !safePath(path)) return null;
  if (target === "storage" && (libraryId !== undefined || path !== undefined)) {
    return null;
  }
  return {
    target,
    ...(typeof libraryId === "string" ? { libraryId } : {}),
    ...(typeof path === "string" ? { path } : {}),
  };
}

export function settingsReturnDestination(context: SettingsReturnContext): {
  readonly to: string;
  readonly search: Record<string, string>;
} {
  const search: Record<string, string> = {};
  if (context.libraryId) {
    search[
      context.target === "media-files" ? "mediaLibraryId" : "resourceLibraryId"
    ] = context.libraryId;
  }
  if (context.path) search["path"] = context.path;
  return { to: TARGET_PATHS[context.target], search };
}
