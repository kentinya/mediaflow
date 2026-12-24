import type { ManualOrganizeDialogSession } from "../operations/ManualOrganizeDialog";
import {
  readRunDetailState,
  RUN_DETAIL_SEARCH_KEYS,
  runDetailStateSearch,
  type RunDetailState,
} from "../operations/run-detail-state";

interface InitialBrowseState {
  readonly path: string;
  readonly invalidPath: boolean;
  readonly requestedLibraryId: string;
}

/** One Task identifier usable as a local selection hint, or nothing. */
function readOrganizeRunHint(value: string | null): string | null {
  if (value === null || value.length === 0 || value.length > 128) return null;
  return /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value) ? value : null;
}

export function isSafeRelativePath(value: string): boolean {
  if (value === "") return true;
  if (
    value.length > 4096 ||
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

export function readInitialBrowseState(): InitialBrowseState {
  if (typeof window === "undefined") {
    return {
      path: "",
      invalidPath: false,
      requestedLibraryId: "",
    };
  }
  const search = new URLSearchParams(window.location.search);
  const value = search.get("path") ?? "";
  const requestedLibraryId = search.get("resourceLibraryId") ?? "";
  return {
    path: isSafeRelativePath(value) ? value : "",
    invalidPath: value !== "" && !isSafeRelativePath(value),
    requestedLibraryId,
  };
}

/**
 * Files-owned route state changes only the bounded view keys of the current
 * Files address.  The router owns this browser-history entry, so the write
 * must carry its existing history state (`__TSR_index`/key) instead of
 * replacing it: the router uses that index to classify a later Back/Forward.
 * Dropping it made a Back from an open preparation look like an unknown
 * traversal, so a cancelled Back restored a different address and a reload
 * lost the admitted `organizeDiscovery` card.  A write that changes nothing is
 * skipped so repeated renders do not rewrite the same entry.
 */
function replaceFilesRouteSearch(
  update: (search: URLSearchParams) => void,
): void {
  if (typeof window === "undefined") return;
  const search = new URLSearchParams(window.location.search);
  update(search);
  const query = search.toString();
  const next = window.location.pathname + (query === "" ? "" : `?${query}`);
  if (next === `${window.location.pathname}${window.location.search}`) return;
  window.history.replaceState(window.history.state, "", next);
}

export function syncFilesDirectory(libraryId: string, path: string): void {
  replaceFilesRouteSearch((search) => {
    if (libraryId === "") search.delete("resourceLibraryId");
    else search.set("resourceLibraryId", libraryId);
    if (path === "") search.delete("path");
    else search.set("path", path);
  });
}

/**
 * Slice53 RO-1: the admitted preparation identity the Files URL carries so a
 * reload or an authentication reconnect reopens the same durable card instead
 * of re-submitting an admission.  Only a bounded identifier matches; anything
 * else simply never restores a session.
 */
export function readOrganizeSessionSearch(): ManualOrganizeDialogSession | null {
  if (typeof window === "undefined") return null;
  const value =
    new URLSearchParams(window.location.search).get("organizeDiscovery") ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) return null;
  return { phase: "admitted", discoveryId: value };
}

export function updateOrganizeRouteState(discoveryId: string | null): void {
  replaceFilesRouteSearch((search) => {
    if (discoveryId === null) search.delete("organizeDiscovery");
    else search.set("organizeDiscovery", discoveryId);
  });
}

export function readFilesRun() {
  if (typeof window === "undefined") return null;
  const search = new URLSearchParams(window.location.search);
  // An exact organizing preparation takes precedence over Task detail.
  if (readOrganizeSessionSearch() !== null) {
    return null;
  }
  const id = readOrganizeRunHint(search.get("run"));
  return id === null
    ? null
    : {
        id,
        detail: readRunDetailState(Object.fromEntries(search)),
        handoff: false,
      };
}

export function updateFilesRunRoute(
  id: string | null,
  detail?: RunDetailState,
) {
  replaceFilesRouteSearch((search) => {
    search.delete("organizeDiscovery");
    for (const key of RUN_DETAIL_SEARCH_KEYS) search.delete(key);
    if (id === null) search.delete("run");
    else search.set("run", id);
    if (id !== null && detail !== undefined) {
      for (const [key, value] of Object.entries(runDetailStateSearch(detail))) {
        search.set(key, value);
      }
    }
  });
}
