import { useContext, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import {
  isFreshSidebarRead,
  sidebarReadId,
} from "../../shared/navigation/sidebar-entry-read";
import { useReadReveal } from "../../shared/ui/read-reveal";
import { WorkspaceReloadContext } from "../../shared/ui/workspace-reload";
import { useWorkspaceSwitchWait } from "../../shared/ui/use-workspace-tab-switch";
import { directoryReadBoundary } from "./files-directory-query";
import type { LibrarySortState } from "./LibraryFileList";
import { isSafeRelativePath } from "./library-relative-path";
import {
  readInitialBrowseState,
  syncFilesDirectory,
} from "./resource-files-location";
import { storageFilesQueryOptions } from "./storage-files-query";
import { systemStatusQueryOptions } from "./system-status-query";
import { useLibraryDirectory } from "./use-library-directory";

export function useResourceFilesBrowse(
  token: string | null,
  generation: number,
) {
  const queryClient = useQueryClient();
  const entryRead = useLocation({
    select: ({ pathname, state }) => sidebarReadId(state, pathname, generation),
  });
  const reloadPresentation = useContext(WorkspaceReloadContext);
  const [reloadSettled, setReloadSettled] = useState(false);
  const initialBrowse = useMemo(() => readInitialBrowseState(), []);

  const [selectedLibraryId, setSelectedLibraryId] = useState(
    initialBrowse.requestedLibraryId,
  );
  const [path, setPath] = useState(initialBrowse.path);
  const [invalidPath, setInvalidPath] = useState(initialBrowse.invalidPath);
  const [selectedFiles, setSelectedFiles] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [filesSort, setFilesSort] = useState<LibrarySortState | null>(null);

  const statusOptions = systemStatusQueryOptions(token);
  const [preparedStatus] = useState(
    () =>
      entryRead !== null &&
      isFreshSidebarRead(queryClient.getQueryState(statusOptions.queryKey)),
  );
  const statusQuery = useQuery({
    ...statusOptions,
    refetchOnMount: !preparedStatus,
    retryOnMount: !preparedStatus,
  });
  const status = statusQuery.data;
  const libraries = useMemo(
    () => status?.resourceLibraries.filter((item) => item.enabled) ?? [],
    [status?.resourceLibraries],
  );
  const eligibleStorages = useMemo(
    () => status?.storages.filter((item) => item.enabled) ?? [],
    [status?.storages],
  );
  // Deterministic fallback: the URL-requested library when still enabled,
  // otherwise the first eligible library; never a hard-coded default id.
  const effectiveLibraryId = libraries.some(
    (item) => item.id === selectedLibraryId,
  )
    ? selectedLibraryId
    : (libraries[0]?.id ?? "");
  const activeLibrary =
    libraries.find((item) => item.id === effectiveLibraryId) ?? null;
  const activeLibraryId = activeLibrary?.id ?? "";
  const requestedUnavailable =
    activeLibraryId !== "" &&
    selectedLibraryId !== "" &&
    activeLibraryId !== selectedLibraryId;
  const effectivePath = invalidPath || requestedUnavailable ? "" : path;
  const statusReady = Boolean(
    status?.configurationActive && activeLibraryId && !invalidPath,
  );
  const directoryOptions = (id: string, path: string, ready: boolean) =>
    storageFilesQueryOptions(token, { resourceLibraryId: id, path }, ready);
  const [preparedRoot] = useState(() =>
    entryRead !== null &&
    effectivePath === "" &&
    statusReady &&
    isFreshSidebarRead(
      queryClient.getQueryState(
        directoryOptions(activeLibraryId, "", true).queryKey,
      ),
    )
      ? activeLibraryId
      : null,
  );
  const directorySwitch = useLibraryDirectory(
    activeLibraryId,
    effectivePath,
    invalidPath,
    token !== null,
    preparedRoot === activeLibraryId && effectivePath === "",
    directoryOptions,
    statusReady,
  );
  const filesQuery = directorySwitch.query;
  const filesReadQuery = directoryReadBoundary(filesQuery);
  const statusAwaiting = statusQuery.data === undefined && !statusQuery.isError;
  const filesAwaiting =
    statusReady && filesQuery.data === undefined && !filesQuery.isError;
  const reloading =
    reloadPresentation === "page" && token !== null && !reloadSettled;
  const reloadPending = reloading && (statusAwaiting || filesAwaiting);
  if (reloading && !reloadPending) setReloadSettled(true);
  const showReloadWait = useWorkspaceSwitchWait(reloadPending ? "files" : null);
  const showStatusWait = useReadReveal(!reloadPending && statusAwaiting);
  const showFilesWait = useReadReveal(!reloadPending && filesAwaiting);

  const entries = filesQuery.data?.ok
    ? filesQuery.data.model.entries
    : undefined;
  const selectionLocation = JSON.stringify([activeLibraryId, effectivePath]);
  const [previousLocation, setPreviousLocation] = useState(selectionLocation);
  const [previousEntries, setPreviousEntries] = useState(entries);
  if (selectionLocation !== previousLocation) {
    setPreviousLocation(selectionLocation);
    setPreviousEntries(entries);
    if (selectedFiles.size > 0) setSelectedFiles(new Set());
  } else if (entries !== previousEntries) {
    setPreviousEntries(entries);
    if (entries !== undefined && selectedFiles.size > 0) {
      const retained = new Set(
        entries
          .filter((entry) => selectedFiles.has(entry.path))
          .map((entry) => entry.path),
      );
      if (retained.size < selectedFiles.size) setSelectedFiles(retained);
    }
  }

  const resetBrowseState = () => {
    setSelectedFiles(new Set());
  };

  // The refresh boundary.  A refresh drops the selection and repeats only the
  // bounded live read: the refreshed read is the sole authority for the visible
  // entries.  The selected ResourceLibrary and current directory path are
  // deliberately preserved, so a still-valid context stays where the operator
  // was.
  const refreshBrowse = (refetch: () => void) => {
    setSelectedFiles(new Set());
    refetch();
  };

  // A requested selection that no longer resolves is explained and
  // deterministically re-pointed at a current eligible library entirely by
  // render-time derivation; no lifecycle effect mutates the selection.
  const libraryNotice = useMemo(() => {
    if (
      status?.configurationActive !== true ||
      initialBrowse.requestedLibraryId === "" ||
      libraries.length === 0 ||
      libraries.some((item) => item.id === initialBrowse.requestedLibraryId)
    ) {
      return null;
    }
    return `资源库“${initialBrowse.requestedLibraryId}”不可用或已停用，已切换到“${libraries[0]?.name ?? libraries[0]?.id ?? ""}”。`;
  }, [
    status?.configurationActive,
    initialBrowse.requestedLibraryId,
    libraries,
  ]);

  const switchDirectory = (
    id: string,
    nextPath: string,
    onDirectoryChange: () => void,
  ) => {
    directorySwitch.open(id, nextPath, () => {
      setSelectedLibraryId(id);
      setInvalidPath(false);
      setPath(nextPath);
      resetBrowseState();
      onDirectoryChange();
      syncFilesDirectory(id, nextPath);
    });
  };
  const openPath = (nextPath: string, onDirectoryChange: () => void) => {
    if (!isSafeRelativePath(nextPath)) {
      directorySwitch.cancel();
      setInvalidPath(true);
      setPath("");
      resetBrowseState();
      onDirectoryChange();
      return;
    }
    switchDirectory(activeLibraryId, nextPath, onDirectoryChange);
  };
  const changeLibrary = (id: string, onDirectoryChange: () => void) =>
    switchDirectory(id, "", onDirectoryChange);

  const recoverInvalidPath = (onDirectoryChange: () => void) => {
    setInvalidPath(false);
    openPath("", onDirectoryChange);
  };

  const showPublishedLibrary = (libraryId: string, bindingChanged: boolean) => {
    directorySwitch.cancel();
    directorySwitch.clearPreparedRead();
    setSelectedLibraryId(libraryId);
    setInvalidPath(false);
    const nextPath = libraryId !== "" && !bindingChanged ? path : "";
    setPath(nextPath);
    resetBrowseState();
    syncFilesDirectory(libraryId, nextPath);
  };

  const showLibraryAfterRemoval = () => {
    setSelectedLibraryId("");
    setInvalidPath(false);
    setPath("");
    resetBrowseState();
    directorySwitch.cancel();
    directorySwitch.clearPreparedRead();
    syncFilesDirectory("", "");
  };

  const toggleSelection = (entryPath: string) => {
    setSelectedFiles((current) => {
      const next = new Set(current);
      if (next.has(entryPath)) next.delete(entryPath);
      else next.add(entryPath);
      return next;
    });
  };

  const toggleAll = (selectablePaths: readonly string[]) => {
    setSelectedFiles((current) => {
      const every = selectablePaths.every((entryPath) =>
        current.has(entryPath),
      );
      return every ? new Set() : new Set(selectablePaths);
    });
  };

  return {
    statusQuery,
    status,
    eligibleStorages,
    activeLibraryId,
    effectivePath,
    filesQuery,
    filesReadQuery,
    directorySwitch,
    reloadPending,
    showReloadWait,
    showStatusWait,
    showFilesWait,
    invalidPath,
    libraryNotice,
    selectedFiles,
    filesSort,
    setFilesSort,
    refreshBrowse,
    openPath,
    changeLibrary,
    recoverInvalidPath,
    toggleSelection,
    toggleAll,
    showPublishedLibrary,
    showLibraryAfterRemoval,
  };
}

export type ResourceFilesBrowse = ReturnType<typeof useResourceFilesBrowse>;
