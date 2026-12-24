/**
 * In-memory return snapshot for the Automation task inventory of one browser
 * history entry. Execution records always restart from their first cursorless
 * batch; only the task-definition pages (which also supply header metrics and
 * the create entry) are restored for the same account and history entry.
 */
import { registerPrincipalSessionDataCleaner } from "../../../shared/auth/principal-session-data";
import type { AutomationDefinitionsRead } from "../../../shared/api/automation-api";
import type { ScrollAnchor } from "../../../shared/navigation/scroll-anchor";

export interface AutomationListSnapshot {
  readonly tab: "definitions" | "records";
  readonly listKey: string;
  readonly pages: readonly AutomationDefinitionsRead[];
  readonly scrollY: number;
  readonly anchor: ScrollAnchor | null;
}

const snapshots = new Map<string, AutomationListSnapshot>();
registerPrincipalSessionDataCleaner(() => snapshots.clear());

function keyOf(
  token: string | null,
  generation: number,
  historyEntryKey: string | null,
): string | null {
  if (token === null || historyEntryKey === null) return null;
  return `${token}|${generation}|${historyEntryKey}`;
}

export function readAutomationListSnapshot(
  token: string | null,
  generation: number,
  historyEntryKey: string | null,
): AutomationListSnapshot | null {
  const key = keyOf(token, generation, historyEntryKey);
  return key === null ? null : (snapshots.get(key) ?? null);
}

export function writeAutomationListSnapshot(
  token: string | null,
  generation: number,
  historyEntryKey: string | null,
  snapshot: AutomationListSnapshot,
): void {
  const key = keyOf(token, generation, historyEntryKey);
  if (key === null || snapshot.pages.length === 0) return;
  snapshots.set(key, snapshot);
}
