import { Icon } from "../../shared/ui/Icons";

export type FilesSortField = "name" | "size";
export type FilesSortDirection = "asc" | "desc";

export interface FilesSortState<Field extends FilesColumnKey = FilesSortField> {
  readonly field: Field;
  readonly direction: FilesSortDirection;
}

export interface FilesSortableRow {
  readonly name: string;
  readonly path: string;
  readonly size: number;
  readonly isDirectory: boolean;
}

export type FilesColumnKey = "name" | "type" | "size" | "modified";

export const FILES_COLUMN_LABEL: Readonly<Record<FilesColumnKey, string>> = {
  name: "名称",
  type: "类型",
  size: "大小",
  modified: "修改时间",
};

const nameCollator = new Intl.Collator("zh-CN", {
  numeric: true,
  sensitivity: "variant",
});

/** A codepoint comparison, so equal visible names never swap on a re-render. */
function compareExactPath(
  left: FilesSortableRow,
  right: FilesSortableRow,
): number {
  if (left.path === right.path) return 0;
  return left.path < right.path ? -1 : 1;
}

function compareName(
  left: FilesSortableRow,
  right: FilesSortableRow,
  direction: FilesSortDirection,
): number {
  const byName = nameCollator.compare(left.name, right.name);
  if (byName === 0) return compareExactPath(left, right);
  return direction === "asc" ? byName : -byName;
}

function compareSize(
  left: FilesSortableRow,
  right: FilesSortableRow,
  direction: FilesSortDirection,
): number {
  // A directory size is not a known byte count. It stays after real files in
  // both directions and is never presented as zero bytes.
  if (left.isDirectory !== right.isDirectory) {
    return left.isDirectory ? 1 : -1;
  }
  if (left.isDirectory) return compareExactPath(left, right);
  const bytes = left.size - right.size;
  if (bytes !== 0) return direction === "asc" ? bytes : -bytes;
  return compareExactPath(left, right);
}

/** Order only the rows of the loaded list, leaving the input intact. */
export function sortFilesRows<T extends FilesSortableRow>(
  rows: readonly T[],
  sort: FilesSortState | null,
): readonly T[] {
  if (sort === null) return rows;
  return [...rows].sort((left, right) =>
    sort.field === "name"
      ? compareName(left, right, sort.direction)
      : compareSize(left, right, sort.direction),
  );
}

/** Cycle a field through ascending, descending and the original listing. */
export function nextFilesSort<Field extends FilesColumnKey>(
  current: FilesSortState<Field> | null,
  field: Field,
): FilesSortState<Field> | null {
  if (current?.field !== field) return { field, direction: "asc" };
  return current.direction === "asc" ? { field, direction: "desc" } : null;
}

export function FilesSortButton<Field extends FilesColumnKey>({
  field,
  label,
  sort,
  onSort,
}: {
  readonly field: Field;
  readonly label: string;
  readonly sort: FilesSortState<Field> | null;
  readonly onSort: (field: Field) => void;
}) {
  const active = sort !== null && sort.field === field;
  const indicator =
    active && sort.direction === "asc"
      ? "sort-asc"
      : active
        ? "sort-desc"
        : "sort";
  return (
    <button
      type="button"
      className={active ? "mf-sort-button is-active" : "mf-sort-button"}
      title={`按${label}排序（已加载项目）`}
      onClick={() => onSort(field)}
    >
      <span>{label}</span>
      <span className="mf-sort-indicator" aria-hidden="true">
        <Icon name={indicator} />
      </span>
    </button>
  );
}
