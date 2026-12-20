import {
  useCallback,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Icon } from "../../shared/ui/Icons";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  FilesBreadcrumbs,
  IdentityLabel,
  identityAccessibleName,
} from "../../shared/ui/files-path";
import type { MediaLibraryFilesEntry } from "../../entities/library/media-library-files";
import type { StorageFilesEntry } from "../../entities/library/storage-files";
import { RowActionMenu } from "./RowActionMenu";
import { FilesListEnd, type FilesListEndProps } from "./FilesListEnd";
import {
  FILES_COLUMN_LABEL,
  FilesSortButton,
  nextFilesSort,
  sortFilesRows,
  type FilesSortState,
} from "./files-browse-presentation";
import "./media-library-files.css";

type LibraryFileEntry = Pick<
  MediaLibraryFilesEntry,
  | "name"
  | "path"
  | "size"
  | "isDirectory"
  | "traversable"
  | "modifiedAt"
  | "isSymlink"
  | "type"
> &
  Partial<Pick<StorageFilesEntry, "organizeEligible" | "organizeKind">>;

interface EntryMenuState {
  readonly path: string;
  readonly point?: { readonly x: number; readonly y: number };
}

interface LibraryFileRow {
  readonly name: string;
  readonly path: string;
  readonly size: number;
  readonly isDirectory: boolean;
  readonly traversable: boolean;
  readonly typeLabel: string;
  readonly sizeLabel: string;
  readonly modifiedLabel: string;
  readonly modifiedTime: number;
  readonly organizeKind: "file" | "directory" | null;
}

const sortFields = ["name", "type", "size", "modified"] as const;
type LibrarySortField = (typeof sortFields)[number];
export type LibrarySortState = FilesSortState<LibrarySortField>;
const mediaTypeCollator = new Intl.Collator("zh-CN");

function formatBytes(value: number): string {
  const render = (bytes: number, unit: string, divisor: number) => {
    const rendered = (bytes / divisor).toFixed(1);
    return (
      (rendered.endsWith(".0") ? rendered.slice(0, -2) : rendered) + " " + unit
    );
  };
  if (value < 1024) return value + " B";
  if (value < 1024 * 1024) return render(value, "KB", 1024);
  if (value < 1024 * 1024 * 1024) {
    return render(value, "MB", 1024 * 1024);
  }
  return render(value, "GB", 1024 * 1024 * 1024);
}

function formatModified(parsed: Date): string {
  const pad = (part: number) => String(part).padStart(2, "0");
  return (
    parsed.getUTCFullYear() +
    "-" +
    pad(parsed.getUTCMonth() + 1) +
    "-" +
    pad(parsed.getUTCDate()) +
    " " +
    pad(parsed.getUTCHours()) +
    ":" +
    pad(parsed.getUTCMinutes())
  );
}

function mediaTypeLabel(name: string): string {
  const lower = name.toLowerCase();
  if (/\.(mp4|mkv|avi|mov|wmv|flv|ts|m2ts)$/.test(lower)) return "视频";
  if (/\.(mp3|flac|m4a|wav|aac|ogg)$/.test(lower)) return "音频";
  if (/\.(jpg|jpeg|png|gif|webp|bmp)$/.test(lower)) return "图片";
  if (/\.(srt|ass|ssa|vtt|sub|sup)$/.test(lower)) return "字幕";
  if (/\.(nfo|txt|md|json|xml)$/.test(lower)) return "文本";
  return "其他";
}

function entryTypeLabel(entry: LibraryFileEntry): string {
  if (entry.isDirectory) return "文件夹";
  if (entry.isSymlink || entry.type === "symlink") return "链接";
  return mediaTypeLabel(entry.name);
}

function buildRows(
  entries: readonly LibraryFileEntry[],
): readonly LibraryFileRow[] {
  return entries.map((entry) => {
    const modified = new Date(entry.modifiedAt);
    const modifiedTime = modified.getTime();
    return {
      name: entry.name,
      path: entry.path,
      size: entry.size,
      isDirectory: entry.isDirectory,
      traversable: entry.traversable,
      typeLabel: entryTypeLabel(entry),
      sizeLabel: entry.isDirectory ? "-" : formatBytes(entry.size),
      modifiedLabel: Number.isNaN(modifiedTime)
        ? entry.modifiedAt
        : formatModified(modified),
      modifiedTime,
      organizeKind: entry.organizeEligible
        ? (entry.organizeKind ?? null)
        : null,
    };
  });
}

function sortLibraryRows(
  rows: readonly LibraryFileRow[],
  sort: LibrarySortState | null,
): readonly LibraryFileRow[] {
  if (sort === null) return rows;
  const { field, direction } = sort;
  if (field === "name" || field === "size") {
    return sortFilesRows(rows, { field, direction });
  }
  const order = direction === "asc" ? 1 : -1;
  if (field === "type") {
    return [...rows].sort(
      (left, right) =>
        order * mediaTypeCollator.compare(left.typeLabel, right.typeLabel),
    );
  }
  return [...rows].sort((left, right) => {
    const leftUnknown = Number.isNaN(left.modifiedTime);
    const rightUnknown = Number.isNaN(right.modifiedTime);
    if (leftUnknown || rightUnknown)
      return Number(leftUnknown) - Number(rightUnknown);
    return order * (left.modifiedTime - right.modifiedTime);
  });
}

function FileRowIcon({ row }: { readonly row: LibraryFileRow }) {
  if (row.isDirectory) {
    return (
      <span className="mf-file-icon mf-file-icon-folder" aria-hidden="true">
        <Icon name="folder" />
      </span>
    );
  }
  if (row.typeLabel === "视频") {
    return (
      <span className="mf-file-icon" aria-hidden="true">
        <Icon name="video" />
      </span>
    );
  }
  if (row.typeLabel === "图片") {
    return (
      <span className="mf-file-icon" aria-hidden="true">
        <Icon name="image" />
      </span>
    );
  }
  return (
    <span className="mf-file-icon mf-file-icon-document" aria-hidden="true">
      <Icon name="file" />
    </span>
  );
}

export function LibraryFileList({
  model,
  label,
  libraryId,
  selection,
  organize,
  sort,
  onSortChange,
  onOpenPath,
  listEnd,
  onReturnRoot,
  beforeList,
  afterList,
}: {
  readonly model: {
    readonly entries: readonly LibraryFileEntry[];
    readonly breadcrumbs: ComponentProps<typeof FilesBreadcrumbs>["crumbs"];
    readonly path: string;
  };
  readonly label: string;
  readonly beforeList?: ReactNode;
  readonly afterList?: ReactNode;
  readonly libraryId: string;
  readonly selection?: {
    readonly paths: ReadonlySet<string>;
    readonly onToggle: (path: string) => void;
    readonly onToggleAll: () => void;
  };
  readonly organize?: {
    readonly pending: boolean;
    readonly onOpen: (path: string, directory: boolean) => void;
  };
  readonly sort: LibrarySortState | null;
  readonly onSortChange: (sort: LibrarySortState | null) => void;
  readonly onOpenPath: (path: string) => void;
  readonly listEnd: FilesListEndProps;
  readonly onReturnRoot: () => void;
}) {
  const [rowMenu, setRowMenu] = useState<EntryMenuState | null>(null);
  const toggleSort = (field: LibrarySortField) =>
    onSortChange(nextFilesSort(sort, field));
  const rows = useMemo(
    () => sortLibraryRows(buildRows(model.entries), sort),
    [model, sort],
  );
  const selectAll = selection && (
    <input
      type="checkbox"
      aria-label="选择全部"
      checked={rows.every((row) => selection.paths.has(row.path))}
      onChange={selection.onToggleAll}
    />
  );
  const openEntryMenu = useCallback(
    (row: LibraryFileRow, event: ReactMouseEvent | ReactKeyboardEvent) => {
      if (
        !(row.isDirectory && row.traversable) &&
        !(organize && row.organizeKind)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      const point =
        "clientX" in event && event.clientX > 0
          ? { x: event.clientX, y: event.clientY }
          : undefined;
      setRowMenu({ path: row.path, point });
    },
    [organize],
  );
  const renderEntryMenu = (row: LibraryFileRow) =>
    rowMenu?.path === row.path &&
    ((row.isDirectory && row.traversable) || (organize && row.organizeKind)) ? (
      <RowActionMenu
        path={row.path}
        label={`条目操作 ${identityAccessibleName(row.name)}`}
        anchorPoint={rowMenu.point}
        onClose={() => setRowMenu(null)}
      >
        {row.isDirectory && row.traversable && (
          <button
            type="button"
            role="menuitem"
            className="mf-card-menu-item"
            onClick={() => {
              setRowMenu(null);
              onOpenPath(row.path);
            }}
          >
            打开
          </button>
        )}
        {organize && row.organizeKind && (
          <button
            type="button"
            role="menuitem"
            className="mf-card-menu-item"
            disabled={organize.pending}
            onClick={() => {
              setRowMenu(null);
              organize.onOpen(row.path, row.organizeKind === "directory");
            }}
          >
            整理
          </button>
        )}
      </RowActionMenu>
    ) : null;
  return (
    <section
      className="mf-files mf-content-settle"
      aria-label={label === "资源库" ? "文件浏览" : label + "文件浏览"}
    >
      {beforeList}
      <div className="mf-files-workarea">
        <div className="mf-files-pane">
          <div className="mf-files-toolbar">
            <FilesBreadcrumbs
              key={JSON.stringify([libraryId, model.path])}
              compact
              label={label + "面包屑"}
              homeLabel={`返回${label}根目录`}
              crumbs={model.breadcrumbs}
              currentPath={model.path}
              onReturnRoot={onReturnRoot}
              onOpenPath={onOpenPath}
            />
          </div>
          {rows.length === 0 ? (
            listEnd.query.hasNextPage ? (
              <FilesListEnd {...listEnd} />
            ) : (
              <p className="mf-files-state">此目录为空。可以返回上一级目录。</p>
            )
          ) : (
            <ScrollRegion
              key={JSON.stringify([libraryId, model.path])}
              className="mf-files-table-scroll mf-media-files-scroll"
              axis="y"
              label={label + "文件列表"}
              focusable
            >
              <div
                className="mf-media-files-sort"
                role="group"
                aria-label="文件排序"
              >
                {selection && (
                  <span className="mf-files-mobile-check">{selectAll}</span>
                )}
                {sortFields.map((field) => (
                  <FilesSortButton
                    key={field}
                    field={field}
                    label={FILES_COLUMN_LABEL[field]}
                    sort={sort}
                    onSort={toggleSort}
                  />
                ))}
                <span className="mf-visually-hidden" role="status">
                  {sort === null
                    ? "默认顺序"
                    : `${FILES_COLUMN_LABEL[sort.field]}${sort.direction === "asc" ? "升序" : "降序"}`}
                </span>
              </div>
              <table className="mf-files-table mf-media-files-table">
                <thead>
                  <tr>
                    {selection && (
                      <th scope="col" className="mf-col-check">
                        {selectAll}
                      </th>
                    )}
                    {sortFields.map((field) => (
                      <th
                        key={field}
                        scope="col"
                        aria-sort={
                          sort?.field === field
                            ? sort.direction === "asc"
                              ? "ascending"
                              : "descending"
                            : undefined
                        }
                      >
                        <FilesSortButton
                          field={field}
                          label={FILES_COLUMN_LABEL[field]}
                          sort={sort}
                          onSort={toggleSort}
                        />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.path}
                      className={
                        selection?.paths.has(row.path)
                          ? "is-selected"
                          : undefined
                      }
                      tabIndex={0}
                      data-row-menu={row.path}
                      aria-label={`文件条目 ${identityAccessibleName(row.name)}`}
                      onClick={(event) => {
                        if (
                          row.isDirectory &&
                          row.traversable &&
                          !(event.target as Element).closest("input, button, a")
                        ) {
                          onOpenPath(row.path);
                        }
                      }}
                      onContextMenu={(event) => openEntryMenu(row, event)}
                      onKeyDown={(event) => {
                        if (
                          event.key === "ContextMenu" ||
                          (event.shiftKey && event.key === "F10") ||
                          (event.key === "Enter" &&
                            event.target === event.currentTarget)
                        ) {
                          openEntryMenu(row, event);
                        }
                      }}
                    >
                      {selection && (
                        <td className="mf-col-check">
                          <input
                            type="checkbox"
                            aria-label={
                              "选择 " + identityAccessibleName(row.name)
                            }
                            checked={selection.paths.has(row.path)}
                            onChange={() => selection.onToggle(row.path)}
                          />
                        </td>
                      )}
                      <td className="mf-cell-name">
                        <div className="mf-media-file">
                          <FileRowIcon row={row} />
                          <div className="mf-media-file-text">
                            {row.isDirectory && row.traversable ? (
                              <button
                                type="button"
                                className="mf-link-button mf-media-file-link"
                                onClick={() => onOpenPath(row.path)}
                              >
                                <span
                                  className="mf-media-file-name"
                                  title={row.name}
                                >
                                  <IdentityLabel value={row.name} />
                                </span>
                                <Icon name="chevron-right" />
                              </button>
                            ) : (
                              <span
                                className="mf-media-file-name"
                                title={row.name}
                              >
                                <IdentityLabel value={row.name} />
                              </span>
                            )}
                            <span className="mf-media-file-details">
                              {row.typeLabel}
                              {row.isDirectory ? "" : ` · ${row.sizeLabel}`}
                              {` · ${row.modifiedLabel}`}
                            </span>
                          </div>
                        </div>
                        {renderEntryMenu(row)}
                      </td>
                      <td>{row.typeLabel}</td>
                      <td>{row.sizeLabel}</td>
                      <td>{row.modifiedLabel}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <FilesListEnd {...listEnd} />
            </ScrollRegion>
          )}
        </div>
      </div>
      {afterList}
    </section>
  );
}
