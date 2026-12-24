import { useContext, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import type { SystemStorage } from "../../entities/library/system-status";
import {
  isFreshSidebarRead,
  sidebarReadId,
} from "../../shared/navigation/sidebar-entry-read";
import { useReadReveal } from "../../shared/ui/read-reveal";
import { useWorkspaceSwitchWait } from "../../shared/ui/use-workspace-tab-switch";
import { WorkspaceReloadContext } from "../../shared/ui/workspace-reload";
import type { LibrarySortState } from "./LibraryFileList";
import { directoryReadBoundary } from "./files-directory-query";
import { isSafeRelativePath } from "./library-relative-path";
import {
  readInitialBrowseState,
  syncLibraryRouteState,
} from "./media-library-location";
import {
  MEDIA_LIBRARY_FILES_QUERY_KEY,
  MEDIA_LIBRARY_LIST_QUERY_KEY,
  mediaLibraryFilesQueryOptions,
  mediaLibraryListQueryOptions,
} from "./media-library-query";
import { systemStatusQueryOptions } from "./system-status-query";
import { useLibraryDirectory } from "./use-library-directory";

export function useMediaLibraryBrowse(
  token: string | null,
  generation: number,
) {
  const entryRead = useLocation({
    select: ({ pathname, state }) => sidebarReadId(state, pathname, generation),
  });
  const reloadPresentation = useContext(WorkspaceReloadContext);
  const [reloadSettled, setReloadSettled] = useState(false);
  const queryClient = useQueryClient();
  const initialBrowse = useMemo(() => readInitialBrowseState(), []);
  const [selectedLibraryId, setSelectedLibraryId] = useState(
    initialBrowse.requestedLibraryId,
  );
  const [path, setPath] = useState(initialBrowse.path);
  const [invalidPath, setInvalidPath] = useState(initialBrowse.invalidPath);
  // Presentation state lives above the directory read: a first uncached read
  // unmounts the browse body, but the sort stays for the page session.
  const [filesSort, setFilesSort] = useState<LibrarySortState | null>(null);
  // Auxiliary to the browse boundary: the Add prerequisites (an Active
  // configuration and at least one enabled Storage) come from system status,
  // never from the MediaLibrary list, so a status hiccup only disables Add.
  const statusQuery = useQuery(systemStatusQueryOptions(token));
  const status = statusQuery.data;
  const eligibleStorages: readonly SystemStorage[] = useMemo(
    () => status?.storages.filter((item) => item.enabled) ?? [],
    [status?.storages],
  );
  const canAddMediaLibrary =
    Boolean(status?.configurationActive) && eligibleStorages.length > 0;
  // While the parallel system-status read is still outstanding, the Add entry
  // states that wait instead of claiming “no Active configuration” for a
  // status that simply has not arrived yet.
  const statusAwaiting = statusQuery.data === undefined && !statusQuery.isError;
  const addDisabledReason = statusAwaiting
    ? "正在读取系统状态,完成后即可判断能否添加媒体库"
    : status?.configurationActive
      ? eligibleStorages.length > 0
        ? null
        : "当前 Active 配置没有可用的已启用 Storage,请先启用 Storage"
      : "当前没有 Active 配置,请先激活配置";
  const listOptions = mediaLibraryListQueryOptions(token);
  const [preparedList] = useState(
    () =>
      entryRead !== null &&
      isFreshSidebarRead(queryClient.getQueryState(listOptions.queryKey)),
  );
  const listQuery = useQuery({
    ...listOptions,
    refetchOnMount: !preparedList,
    retryOnMount: !preparedList,
  });
  const libraries = useMemo(
    () => listQuery.data?.items ?? [],
    [listQuery.data],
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
  const effectivePath = invalidPath ? "" : path;
  const statusReady = libraries.length > 0 && !invalidPath;
  const filesOptions = mediaLibraryFilesQueryOptions(
    token,
    { mediaLibraryId: activeLibraryId, path: effectivePath },
    statusReady,
  );
  const [preparedRoot] = useState(() =>
    entryRead !== null &&
    effectivePath === "" &&
    statusReady &&
    isFreshSidebarRead(queryClient.getQueryState(filesOptions.queryKey))
      ? activeLibraryId
      : null,
  );
  const preparedSidebarDirectory =
    preparedRoot === activeLibraryId && effectivePath === "";
  const directorySwitch = useLibraryDirectory(
    activeLibraryId,
    effectivePath,
    invalidPath,
    token !== null,
    preparedSidebarDirectory,
    (id, path, ready) =>
      mediaLibraryFilesQueryOptions(token, { mediaLibraryId: id, path }, ready),
    statusReady,
  );
  const filesQuery = directorySwitch.query;
  const filesReadQuery = directoryReadBoundary(filesQuery);
  // Slice52 RO-3: the first MediaLibrary-list wait and the first directory
  // wait are revealed only when that exact read is genuinely slow; a fast or
  // cached return shows its ready content directly, and an error branch is
  // never held behind the reveal window.
  const librariesAwaiting = listQuery.data === undefined && !listQuery.isError;
  const filesAwaiting =
    statusReady && filesQuery.data === undefined && !filesQuery.isError;
  const reloading =
    reloadPresentation === "page" && token !== null && !reloadSettled;
  const reloadPending = reloading && (librariesAwaiting || filesAwaiting);
  if (reloading && !reloadPending) setReloadSettled(true);
  const showReloadWait = useWorkspaceSwitchWait(
    reloadPending ? "media-library" : null,
  );
  const showLibrariesWait = useReadReveal(!reloadPending && librariesAwaiting);
  const showFilesWait = useReadReveal(!reloadPending && filesAwaiting);

  const libraryNotice = useMemo(() => {
    if (
      initialBrowse.requestedLibraryId === "" ||
      libraries.length === 0 ||
      libraries.some((item) => item.id === initialBrowse.requestedLibraryId)
    ) {
      return null;
    }
    return `媒体库“${initialBrowse.requestedLibraryId}”不可用或已停用，已切换到“${libraries[0]?.name ?? libraries[0]?.id ?? ""}”。`;
  }, [initialBrowse.requestedLibraryId, libraries]);

  /**
   * True while the address still names a MediaLibrary that is not enabled in
   * the Active runtime. The live read then belongs to a different library, so
   * the address must not keep the stale request next to a foreign directory.
   */
  const requestedLibraryUnavailable =
    libraries.length > 0 &&
    selectedLibraryId !== "" &&
    activeLibraryId !== "" &&
    selectedLibraryId !== activeLibraryId;

  const switchDirectory = (libraryId: string, nextPath: string) => {
    directorySwitch.open(libraryId, nextPath, () => {
      setSelectedLibraryId(libraryId);
      setInvalidPath(false);
      setPath(nextPath);
    });
  };

  const openPath = (nextPath: string) => {
    if (!isSafeRelativePath(nextPath)) {
      directorySwitch.cancel();
      setInvalidPath(true);
      setPath("");
      return;
    }
    switchDirectory(activeLibraryId, nextPath);
  };

  const changeLibrary = (id: string) => switchDirectory(id, "");

  const recoverInvalidPath = () => {
    setInvalidPath(false);
    openPath("");
  };

  const showPublishedLibrary = (savedId: string, bindingChanged: boolean) => {
    directorySwitch.cancel();
    directorySwitch.clearPreparedRead();
    setSelectedLibraryId(savedId);
    setInvalidPath(false);
    const nextPath = savedId !== "" && !bindingChanged ? path : "";
    setPath(nextPath);
    syncLibraryRouteState(savedId, nextPath);
    if (bindingChanged && savedId !== "") {
      const rootQueryKey = mediaLibraryFilesQueryOptions(token, {
        mediaLibraryId: savedId,
        path: "",
      }).queryKey;
      const rootQuery = queryClient
        .getQueryCache()
        .find({ queryKey: rootQueryKey });
      // The library ID survives a rebind; its cached directories and cursors do not.
      queryClient.removeQueries({
        queryKey: [MEDIA_LIBRARY_FILES_QUERY_KEY, { mediaLibraryId: savedId }],
        predicate: (query) => query !== rootQuery,
      });
      void queryClient.resetQueries({ queryKey: rootQueryKey, exact: true });
    }
  };

  const showLibraryAfterRemoval = () => {
    directorySwitch.cancel();
    directorySwitch.clearPreparedRead();
    setSelectedLibraryId("");
    setInvalidPath(false);
    setPath("");
    syncLibraryRouteState("", "");
  };

  const refreshListAfterReadFailure = () => {
    void queryClient.invalidateQueries({
      queryKey: MEDIA_LIBRARY_LIST_QUERY_KEY,
    });
  };

  const refreshAuthority = () => {
    void listQuery.refetch();
    void statusQuery.refetch();
  };

  /**
   * One writer keeps the address equal to the location actually being browsed:
   * the enabled MediaLibrary the live read resolved, plus the library-relative
   * directory browsed inside that library. Writing both values from one
   * resolved location is what makes navigation, return-to-root and library
   * switching recoverable:
   *
   * - entering a directory records it, so refresh and authentication
   *   reconnect restore that directory instead of the library root;
   * - switching library records the new library at its own root, so the
   *   previous library's directory can never remain in the address;
   * - a library the Active runtime does not enable is replaced by the one
   *   actually browsed, at the root, so no stale request and no foreign
   *   directory survive a reload.
   *
   * A path this page rejected locally is deliberately left in the address: the
   * truthful invalid-path state must not be silently rewritten into a
   * fabricated root location; its explicit root recovery clears the path and
   * this same writer then records the root. The write is skipped while the
   * address already describes the browsed location, so it never fights the
   * operator's own navigation or churns history.
   */
  useEffect(() => {
    if (activeLibraryId === "" || invalidPath || reloadPending) {
      return;
    }
    syncLibraryRouteState(
      activeLibraryId,
      requestedLibraryUnavailable ? "" : path,
    );
  }, [
    activeLibraryId,
    invalidPath,
    path,
    reloadPending,
    requestedLibraryUnavailable,
  ]);

  return {
    eligibleStorages,
    canAddMediaLibrary,
    addDisabledReason,
    listQuery,
    libraries,
    activeLibrary,
    activeLibraryId,
    effectivePath,
    invalidPath,
    reloadPending,
    showReloadWait,
    showLibrariesWait,
    showFilesWait,
    libraryNotice,
    directorySwitch,
    filesQuery,
    filesReadQuery,
    filesSort,
    setFilesSort,
    openPath,
    changeLibrary,
    recoverInvalidPath,
    showPublishedLibrary,
    showLibraryAfterRemoval,
    refreshListAfterReadFailure,
    refreshAuthority,
  };
}

export type MediaLibraryBrowse = ReturnType<typeof useMediaLibraryBrowse>;
