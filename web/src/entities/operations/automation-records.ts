import { readRecord } from "../shared/normalize";
import {
  count,
  enumOrFail,
  fail,
  flag,
  optionalCount,
  optionalRecord,
  optionalText,
  text,
} from "./automation-normalize";

export const AUTOMATION_RECORD_OUTCOMES = [
  // The record outcome is the exact current durable Task flow status the Task
  // Center reads; `cancelled` is its own flow outcome.
  "completed",
  "failed",
  "pending",
  "running",
  "waiting",
  "cancelled",
  "unknown",
] as const;

export interface AutomationRecordModel {
  readonly recordId: string;
  readonly definitionId: string;
  readonly definitionName: string | null;
  readonly trigger: "scheduled" | "manual";
  readonly executionStartedAt: string | null;
  readonly executionFinishedAt: string | null;
  readonly totalItems: number | null;
  readonly recordOutcome: {
    readonly status: (typeof AUTOMATION_RECORD_OUTCOMES)[number];
    readonly noWork: boolean;
    readonly successItems: number;
  };
}

function normalizeAutomationRecord(value: unknown): AutomationRecordModel {
  const source = readRecord(value, "items[]");
  const outcome = optionalRecord(source["recordOutcome"], "recordOutcome");
  if (outcome === null) return fail("recordOutcome");
  const status = enumOrFail(
    outcome["status"],
    "recordOutcome.status",
    AUTOMATION_RECORD_OUTCOMES,
  );
  const noWork = flag(outcome, "noWork");
  if (noWork && status !== "completed") return fail("recordOutcome");
  return {
    recordId: text(source, "recordId"),
    definitionId: text(source, "definitionId"),
    definitionName: optionalText(source, "definitionName"),
    trigger: enumOrFail(source["trigger"], "trigger", [
      "scheduled",
      "manual",
    ] as const),
    executionStartedAt: optionalText(source, "executionStartedAt"),
    executionFinishedAt: optionalText(source, "executionFinishedAt"),
    totalItems: optionalCount(source, "totalItems"),
    recordOutcome: {
      status,
      noWork,
      successItems: count(outcome, "successItems"),
    },
  };
}

export interface AutomationRecordsPage {
  readonly items: readonly AutomationRecordModel[];
  readonly limit: number;
  readonly definition: string | null;
  readonly trigger: string | null;
  readonly status: string | null;
  readonly outcome: string | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly total: number;
  readonly truncated: boolean;
  readonly population: string;
  readonly historyBasis: string;
  readonly nextCursor: string | null;
  readonly previousCursor: string | null;
}

export function normalizeAutomationRecordsPage(
  payload: unknown,
): AutomationRecordsPage {
  const source = readRecord(payload, "automation_records");
  const rawItems = source["items"];
  if (!Array.isArray(rawItems) || rawItems.length > 100) {
    return fail("items");
  }
  return {
    items: rawItems.map(normalizeAutomationRecord),
    limit: count(source, "limit"),
    definition: optionalText(source, "definition"),
    trigger: optionalText(source, "trigger"),
    status: optionalText(source, "status"),
    outcome: optionalText(source, "outcome"),
    from: optionalText(source, "from"),
    to: optionalText(source, "to"),
    total: count(source, "total"),
    truncated: flag(source, "truncated"),
    population: text(source, "population"),
    historyBasis: text(source, "historyBasis"),
    nextCursor: optionalText(source, "next_cursor"),
    previousCursor: optionalText(source, "previous_cursor"),
  };
}
