import { isSafeRelativePath } from "./library-relative-path";

interface InitialBrowseState {
  readonly path: string;
  readonly invalidPath: boolean;
  readonly requestedLibraryId: string;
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
  const requestedLibraryId = search.get("mediaLibraryId") ?? "";
  return {
    path: isSafeRelativePath(value) ? value : "",
    invalidPath: value !== "" && !isSafeRelativePath(value),
    requestedLibraryId,
  };
}

/**
 * MediaLibrary-owned route state: the selected MediaLibrary together with its
 * exact library-relative directory stays in the URL, so an in-app revisit, a
 * deep link or a reload followed by authentication recovery restores only the
 * location that is currently valid. Both values are always written together,
 * so the route can never name a directory that belongs to another library, and
 * a library change never leaves the previous library's directory behind.
 * This state is fully independent of the ResourceLibrary Files route state.
 *
 * The write is a no-op when the URL already describes the same location, so
 * repeated navigation to the current directory does not rewrite history.
 */
export function syncLibraryRouteState(
  libraryId: string,
  relativePath: string,
): void {
  if (typeof window === "undefined") return;
  const search = new URLSearchParams(window.location.search);
  if (libraryId === "") search.delete("mediaLibraryId");
  else search.set("mediaLibraryId", libraryId);
  if (relativePath === "") search.delete("path");
  else search.set("path", relativePath);
  const query = search.toString();
  const current = window.location.search.replace(/^\?/, "");
  if (query === current) return;
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + (query === "" ? "" : `?${query}`),
  );
}
