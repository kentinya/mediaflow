import { describe, expect, it } from "vitest";
import {
  nextFilesSort,
  sortFilesRows,
  type FilesSortableRow,
} from "./files-browse-presentation";

const ROWS: readonly FilesSortableRow[] = [
  {
    name: "Zeta Folder",
    path: "Zeta Folder",
    size: 0,
    isDirectory: true,
  },
  { name: "page-2.mkv", path: "page-2.mkv", size: 0, isDirectory: false },
  { name: "page-10.mkv", path: "page-10.mkv", size: 0, isDirectory: false },
  { name: "页.mkv", path: "页.mkv", size: 10, isDirectory: false },
  { name: " padded .mkv", path: " padded .mkv", size: 100, isDirectory: false },
  { name: "same.mkv", path: "same-a.mkv", size: 50, isDirectory: false },
  { name: "same.mkv", path: "same-b.mkv", size: 50, isDirectory: false },
  { name: "alpha.mkv", path: "alpha.mkv", size: 1024, isDirectory: false },
];

function pathsOf(rows: readonly FilesSortableRow[]): string[] {
  return rows.map((row) => row.path);
}

describe("Files current-page ordering", () => {
  it("keeps server order until a field is selected and never mutates the read rows", () => {
    expect(sortFilesRows(ROWS, null)).toBe(ROWS);
    const ascending = sortFilesRows(ROWS, { field: "name", direction: "asc" });
    expect(pathsOf(ROWS)).toEqual([
      "Zeta Folder",
      "page-2.mkv",
      "page-10.mkv",
      "页.mkv",
      " padded .mkv",
      "same-a.mkv",
      "same-b.mkv",
      "alpha.mkv",
    ]);
    expect(ascending).not.toBe(ROWS);
    expect(pathsOf(ascending)).not.toEqual(pathsOf(ROWS));
  });

  it("orders original names numerically, keeps boundary whitespace and stabilises equal names by exact path", () => {
    const ascending = sortFilesRows(ROWS, { field: "name", direction: "asc" });
    const paths = pathsOf(ascending);
    expect(paths.indexOf("page-2.mkv")).toBeLessThan(
      paths.indexOf("page-10.mkv"),
    );
    expect(paths.indexOf("same-a.mkv")).toBeLessThan(
      paths.indexOf("same-b.mkv"),
    );
    expect(ascending.map((row) => row.name)).toContain(" padded .mkv");
    expect(ascending.map((row) => row.name)).toContain("same.mkv");

    const descending = sortFilesRows(ROWS, {
      field: "name",
      direction: "desc",
    });
    const descendingPaths = pathsOf(descending);
    expect(descendingPaths.at(-1)).toBe(" padded .mkv");
    expect(descendingPaths.indexOf("same-a.mkv")).toBeLessThan(
      descendingPaths.indexOf("same-b.mkv"),
    );
  });

  it("sorts byte sizes with directories after real files in both directions", () => {
    const ascending = sortFilesRows(ROWS, { field: "size", direction: "asc" });
    expect(pathsOf(ascending).slice(0, 6)).toEqual([
      "page-10.mkv",
      "page-2.mkv",
      "页.mkv",
      "same-a.mkv",
      "same-b.mkv",
      " padded .mkv",
    ]);
    expect(pathsOf(ascending).at(-2)).toBe("alpha.mkv");
    expect(pathsOf(ascending).at(-1)).toBe("Zeta Folder");

    const descending = sortFilesRows(ROWS, {
      field: "size",
      direction: "desc",
    });
    expect(pathsOf(descending)[0]).toBe("alpha.mkv");
    expect(pathsOf(descending).at(-1)).toBe("Zeta Folder");
    // A zero-byte file is a real size, not an unavailable directory size.
    expect(pathsOf(descending).indexOf("page-2.mkv")).toBeGreaterThan(0);
    expect(pathsOf(descending).indexOf("page-2.mkv")).toBeLessThan(
      pathsOf(descending).length - 1,
    );
  });

  it("selects ascending first, reverses on the same field and restores the original order", () => {
    const first = nextFilesSort(null, "name");
    expect(first).toEqual({ field: "name", direction: "asc" });
    const second = nextFilesSort(first, "name");
    expect(second).toEqual({ field: "name", direction: "desc" });
    expect(nextFilesSort(second, "size")).toEqual({
      field: "size",
      direction: "asc",
    });
    expect(nextFilesSort(second, "name")).toBeNull();
  });
});
