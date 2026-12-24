import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const CSS_IMPORT = /^@import\s+["']([^"']+)["'];\s*$/gm;

export function readStylesheet(entryPath: string): string {
  const source = readFileSync(entryPath, "utf8");
  return source.replace(CSS_IMPORT, (_statement, importedPath: string) =>
    readStylesheet(resolve(dirname(entryPath), importedPath)),
  );
}
