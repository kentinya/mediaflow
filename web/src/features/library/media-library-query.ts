import { queryOptions } from "@tanstack/react-query";
import {
  fetchMediaLibraryFiles,
  fetchMediaLibraryList,
  type MediaLibraryFilesQueryOptions,
} from "../../shared/api/api-client";
import { filesDirectoryQueryOptions } from "./files-directory-query";

/**
 * Query key for one MediaLibrary-relative live Storage read. The key is fully
 * independent of the ResourceLibrary Files cache: equal IDs, roots or paths on
 * the two kinds never share cache entries.
 */
export const MEDIA_LIBRARY_FILES_QUERY_KEY = "media-library-files" as const;
const MEDIA_LIBRARY_REFRESH_MS = 30_000;

export function mediaLibraryFilesQueryOptions(
  token: string | null,
  options: Omit<MediaLibraryFilesQueryOptions, "cursor">,
  statusReady = false,
) {
  return {
    ...filesDirectoryQueryOptions(
      [MEDIA_LIBRARY_FILES_QUERY_KEY, options],
      (cursor, signal) =>
        fetchMediaLibraryFiles(token, { ...options, cursor }, (input, init) =>
          fetch(input, { ...init, signal }),
        ),
      token !== null && options.mediaLibraryId !== "" && statusReady,
    ),
    refetchInterval: MEDIA_LIBRARY_REFRESH_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  };
}

/** Read-only list of enabled MediaLibraries in the Active runtime. */
export const MEDIA_LIBRARY_LIST_QUERY_KEY = ["media-libraries"] as const;

export function mediaLibraryListQueryOptions(token: string | null) {
  return queryOptions({
    queryKey: MEDIA_LIBRARY_LIST_QUERY_KEY,
    queryFn: () => fetchMediaLibraryList(token),
    enabled: token !== null,
    retry: false,
  });
}
