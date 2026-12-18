/** Only navigation identity crosses a route boundary, never read data. */
export function readPreparedEntry(
  state: unknown,
  key: string,
  path: string,
  generation: number,
): Readonly<Record<string, unknown>> | null {
  if (typeof state !== "object" || state === null || !(key in state))
    return null;
  const marker = (state as Record<string, unknown>)[key];
  if (typeof marker !== "object" || marker === null) return null;
  const read = marker as Record<string, unknown>;
  return read.path === path && read.generation === generation ? read : null;
}

export type PrepareWorkspaceDestination = (path: string) =>
  | {
      readonly read: () => Promise<unknown>;
      readonly entryState?: Record<string, unknown>;
    }
  | undefined;
