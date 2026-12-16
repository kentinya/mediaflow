/**
 * Stable identity of one browser history entry for in-memory return state.
 *
 * TanStack Router stores its own `__TSR_key` on every parsed history state
 * (and keeps it in memory history too). A component unmounted by a push to
 * Settings can therefore recognize the restored entry on Back without putting
 * scope data in the URL. A full page load starts with empty module stores, and
 * account/session generations are included by each feature's snapshot key.
 */
export function historyEntryKeyFromState(state: unknown): string | null {
  if (state === null || typeof state !== "object") return null;
  const record = state as {
    readonly __TSR_key?: unknown;
    readonly key?: unknown;
  };
  if (typeof record.__TSR_key === "string" && record.__TSR_key !== "") {
    return record.__TSR_key;
  }
  if (typeof record.key === "string" && record.key !== "") {
    return record.key;
  }
  return null;
}

/** Current history entry identity outside a router location projection. */
export function currentHistoryEntryKey(): string | null {
  if (typeof window === "undefined") return null;
  return historyEntryKeyFromState(window.history.state);
}
