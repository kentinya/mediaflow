import { readPreparedEntry } from "./prepared-entry";

export const SIDEBAR_READ_FRESH_MS = 5_000;

/** The URL history carries only the identity of a prepared read, never its data. */
export function sidebarReadId(
  state: unknown,
  path: string,
  generation: number,
): string | null {
  const read = readPreparedEntry(state, "sidebarRead", path, generation);
  return typeof read?.id === "string" ? read.id : null;
}

let nextId = 0;
export function nextSidebarReadId(): string {
  return `sidebar:${++nextId}`;
}

/** A prepared read bridges the immediate navigation, not a later history visit. */
export function isFreshSidebarRead(
  state:
    | {
        readonly dataUpdatedAt: number;
        readonly errorUpdatedAt: number;
      }
    | undefined,
): boolean {
  return (
    state !== undefined &&
    Date.now() - Math.max(state.dataUpdatedAt, state.errorUpdatedAt) <
      SIDEBAR_READ_FRESH_MS
  );
}
