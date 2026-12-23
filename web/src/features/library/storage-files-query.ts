import {
  fetchStorageFiles,
  type StorageFilesQueryOptions,
} from "../../shared/api/library-browse-api";
import { filesDirectoryQueryOptions } from "./files-directory-query";

/** Query key for one ResourceLibrary-relative live Storage read. */
export const STORAGE_FILES_QUERY_KEY = "storage-files" as const;

export function storageFilesQueryOptions(
  token: string | null,
  options: Omit<StorageFilesQueryOptions, "cursor">,
  statusReady = false,
) {
  return filesDirectoryQueryOptions(
    [STORAGE_FILES_QUERY_KEY, options],
    (cursor, signal) =>
      fetchStorageFiles(token, { ...options, cursor }, (input, init) =>
        fetch(input, { ...init, signal }),
      ),
    token !== null && options.resourceLibraryId !== "" && statusReady,
  );
}
