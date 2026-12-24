import { readRecord } from "../shared/normalize";
import {
  count,
  enumOrFail,
  fail,
  flag,
  optionalCount,
  optionalFlag,
  optionalRecord,
  optionalText,
  text,
} from "./automation-normalize";

/**
 * The recovery destination for the original execution. Records never offer
 * their own execution or retry; the backend provides the exact handoff.
 */
export type AutomationRecordOwnership =
  "task_center" | "prestart_repair" | "reconcile";

export const AUTOMATION_RECORD_OWNERSHIPS: readonly AutomationRecordOwnership[] =
  ["task_center", "prestart_repair", "reconcile"];

/** The separately linked follow-up handling state of one original record. */
export const AUTOMATION_HANDLING_STATES = [
  "unhandled",
  "handling",
  "recovery_failed",
  "resolved",
  "investigation",
  "unavailable",
] as const;
export type AutomationHandlingState =
  (typeof AUTOMATION_HANDLING_STATES)[number];

/** One bounded next action a read-only record may point at. */
export interface AutomationRecordNextActionModel {
  readonly kind: string;
  readonly statement: string;
  readonly runId: string | null;
  readonly definitionId: string | null;
  readonly category: string | null;
}

/** The original outcome plus the durable item evidence behind it. */
export interface AutomationRecordResultModel {
  readonly organized: boolean;
  readonly noWork: boolean;
  readonly successItems: number;
  readonly uncertainSuccessItems: number;
  /**
   * The durable admitted item bound, or `null` when this run carries no
   * containment bound (a discovery, a legacy row, a definition Run once whose
   * persisted limit is the selected count).
   */
  readonly admittedItemBound: number | null;
  /** Reaching the bound is never an exhaustion claim. */
  readonly reachedItemBound: boolean;
  readonly statement: string;
}

/** One affected item's bounded failure evidence. */
export interface AutomationRecordFailureItemModel {
  readonly itemId: string | null;
  readonly status: string | null;
  readonly stage: string | null;
  readonly destination: string | null;
  readonly category: string | null;
  readonly message: string | null;
  readonly durableState: string | null;
  readonly sideEffects: string | null;
  readonly retrySafe: boolean | null;
  readonly nextAction: string | null;
  readonly effectCertainty: string | null;
  /**
   * `"result"` when this entry is the durable failed/partial Result (its own
   * status and effect certainty) or `"task_item"` for the current TaskItem
   * fallback, which exists only because no such Result does.
   */
  readonly statusSource: string | null;
}

/** The bounded failure stage/reason of one record, when there is one. */
export interface AutomationRecordFailureStageModel {
  readonly stage: string;
  readonly category: string | null;
  readonly nextAction: string | null;
  readonly statement: string;
  readonly items: readonly AutomationRecordFailureItemModel[];
  readonly effects: {
    readonly none: number;
    readonly known: number;
    readonly uncertain: number;
    readonly partial: number;
  };
  readonly itemsTruncated: boolean;
  readonly unavailable: boolean;
}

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

/** Records-only original result; shared status and recovery evidence are unchanged. */
export interface AutomationRecordOutcomeModel {
  readonly status: (typeof AUTOMATION_RECORD_OUTCOMES)[number];
  readonly noWork: boolean;
  readonly successItems: number;
  readonly statement: string;
  readonly failureReason: string | null;
  readonly nextStep: string;
}

// Older records can omit item evidence while still reporting the failure stage.
function normalizeFailureItems(
  value: unknown,
): readonly AutomationRecordFailureItemModel[] {
  if (value === null || value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.length > 32) {
    return fail("failureStage.items");
  }
  return value.map((entry, index) => {
    const source = readRecord(entry, `failureStage.items[${index}]`);
    return {
      itemId: optionalText(source, "itemId"),
      status: optionalText(source, "status"),
      stage: optionalText(source, "stage"),
      destination: optionalText(source, "destination"),
      category: optionalText(source, "category"),
      message: optionalText(source, "message"),
      durableState: optionalText(source, "durableState"),
      sideEffects: optionalText(source, "sideEffects"),
      retrySafe: optionalFlag(source, "retrySafe"),
      nextAction: optionalText(source, "nextAction"),
      effectCertainty: optionalText(source, "effectCertainty"),
      statusSource: optionalText(source, "statusSource"),
    };
  });
}

// Older records can omit the effect partition; a malformed one still fails.
function normalizeFailureEffects(value: unknown): {
  readonly none: number;
  readonly known: number;
  readonly uncertain: number;
  readonly partial: number;
} {
  if (value === null || value === undefined) {
    return { none: 0, known: 0, uncertain: 0, partial: 0 };
  }
  const source = readRecord(value, "failureStage.effects");
  return {
    none: count(source, "none"),
    known: count(source, "known"),
    uncertain: count(source, "uncertain"),
    partial: count(source, "partial"),
  };
}

function normalizeRecordOutcome(value: unknown): AutomationRecordOutcomeModel {
  const source = optionalRecord(value, "recordOutcome");
  if (source === null) return fail("recordOutcome");
  const status = enumOrFail(
    source["status"],
    "recordOutcome.status",
    AUTOMATION_RECORD_OUTCOMES,
  );
  const noWork = flag(source, "noWork");
  const successItems = count(source, "successItems");
  const failureReason = optionalText(source, "failureReason");
  // Slice 48 RO-4: a completed record with zero successful files is legal —
  // the files may have failed, partially succeeded or been skipped/ignored;
  // it is only "no work" when the backend says so (an empty admitted scope).
  if (
    (status === "failed") !== (failureReason !== null) ||
    (noWork && (status !== "completed" || successItems !== 0))
  ) {
    return fail("recordOutcome");
  }
  return {
    status,
    noWork,
    successItems,
    failureReason,
    statement: text(source, "statement"),
    nextStep: text(source, "nextStep"),
  };
}

export interface AutomationRecordModel {
  readonly recordId: string;
  readonly recordOutcome: AutomationRecordOutcomeModel;
  readonly runKind: string;
  readonly status: string;
  readonly trigger: string;
  readonly commandLabel: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** The real execution window; `null` while that stage was not reached. */
  readonly executionStartedAt: string | null;
  readonly executionFinishedAt: string | null;
  readonly taskId: string | null;
  readonly definitionId: string | null;
  readonly sourceScope: string | null;
  readonly targetScope: string | null;
  readonly totalItems: number | null;
  readonly completedItems: number | null;
  readonly failedItems: number | null;
  readonly definitionName: string | null;
  readonly result: AutomationRecordResultModel;
  readonly failureStage: AutomationRecordFailureStageModel | null;
  readonly nextAction: AutomationRecordNextActionModel | null;
  readonly handling: {
    readonly state: AutomationHandlingState;
    readonly attempts: number;
    readonly latestKind: string | null;
    readonly latestStatus: string | null;
    /**
     * The record's own original affected-item population and how many of those
     * items carry independent durable resolution proof. `null` means the read
     * could not prove coverage at all — never a fabricated zero.
     */
    readonly affectedItems: number | null;
    readonly resolvedItems: number | null;
    readonly unresolvedItems: number | null;
    readonly nextAction: string | null;
  };
  readonly handoff: {
    readonly ownership: AutomationRecordOwnership;
    readonly formalExecution: boolean;
    readonly durableState: string;
    readonly explanation: string;
    readonly taskCenterRunId: string | null;
    readonly definitionSettings: string | null;
    readonly supportedCommand: string | null;
    readonly startAgainAllowed: boolean;
    readonly retryExplanation: string;
  };
}

function normalizeAutomationRecord(
  value: unknown,
  field: string,
): AutomationRecordModel {
  const source = readRecord(value, field);
  const origin = optionalRecord(source["origin"], `${field}.origin`);
  const history = readRecord(
    source["historyContext"],
    `${field}.historyContext`,
  );
  const handoff = readRecord(source["handoff"], `${field}.handoff`);
  const taskCenter = optionalRecord(
    handoff["taskCenter"],
    `${field}.handoff.taskCenter`,
  );
  const startAgainAllowed = flag(handoff, "startAgainAllowed");
  if (startAgainAllowed) {
    // Records never offer a start-again retry: recovery lives in Task Center
    // or in the existing supported definition command, never in the record.
    return fail(`${field}.handoff.startAgainAllowed`);
  }
  const result = readRecord(source["result"], `${field}.result`);
  const failureStage = optionalRecord(
    source["failureStage"],
    `${field}.failureStage`,
  );
  const nextAction = optionalRecord(
    source["nextAction"],
    `${field}.nextAction`,
  );
  const handling = readRecord(source["handling"], `${field}.handling`);
  return {
    recordId: text(source, "recordId"),
    recordOutcome: normalizeRecordOutcome(source["recordOutcome"]),
    runKind: text(source, "run_kind"),
    status: text(source, "status"),
    trigger: text(source, "trigger"),
    commandLabel: optionalText(source, "command_label"),
    createdAt: text(source, "created_at"),
    updatedAt: text(source, "updated_at"),
    executionStartedAt: optionalText(source, "executionStartedAt"),
    executionFinishedAt: optionalText(source, "executionFinishedAt"),
    taskId: optionalText(source, "task_id"),
    definitionId: optionalText(history, "definitionId"),
    sourceScope: optionalText(source, "source_scope"),
    targetScope: optionalText(source, "target_scope"),
    totalItems: optionalCount(source, "total_items"),
    completedItems: optionalCount(source, "completed_items"),
    failedItems: optionalCount(source, "failed_items"),
    result: {
      organized: flag(result, "organized"),
      noWork: flag(result, "noWork"),
      successItems: count(result, "successItems"),
      uncertainSuccessItems: count(result, "uncertainSuccessItems"),
      admittedItemBound: optionalCount(result, "admittedItemBound"),
      reachedItemBound: flag(result, "reachedItemBound"),
      statement: text(result, "statement"),
    },
    failureStage:
      failureStage === null
        ? null
        : {
            stage: text(failureStage, "stage"),
            category: optionalText(failureStage, "category"),
            nextAction: optionalText(failureStage, "nextAction"),
            statement: text(failureStage, "statement"),
            items: normalizeFailureItems(failureStage["items"]),
            effects: normalizeFailureEffects(failureStage["effects"]),
            itemsTruncated: flag(failureStage, "itemsTruncated"),
            unavailable: flag(failureStage, "unavailable"),
          },
    nextAction:
      nextAction === null
        ? null
        : {
            kind: text(nextAction, "kind"),
            statement: text(nextAction, "statement"),
            runId: optionalText(nextAction, "runId"),
            definitionId: optionalText(nextAction, "definitionId"),
            category: optionalText(nextAction, "category"),
          },
    handling: {
      state: enumOrFail(
        handling["state"],
        `${field}.handling.state`,
        AUTOMATION_HANDLING_STATES,
      ),
      attempts: count(handling, "attempts"),
      latestKind: optionalText(handling, "latestKind"),
      latestStatus: optionalText(handling, "latestStatus"),
      affectedItems: optionalCount(handling, "affectedItems"),
      resolvedItems: optionalCount(handling, "resolvedItems"),
      unresolvedItems: optionalCount(handling, "unresolvedItems"),
      nextAction: optionalText(handling, "nextAction"),
    },
    definitionName:
      optionalText(history, "definitionName") ??
      optionalText(origin ?? {}, "definitionName"),
    handoff: {
      ownership: enumOrFail(
        handoff["ownership"],
        `${field}.handoff.ownership`,
        AUTOMATION_RECORD_OWNERSHIPS,
      ),
      formalExecution: flag(handoff, "formalExecution"),
      durableState: text(handoff, "durableState"),
      explanation: text(handoff, "explanation"),
      taskCenterRunId: optionalText(taskCenter ?? {}, "runId"),
      definitionSettings: optionalText(handoff, "definitionSettings"),
      supportedCommand: optionalText(handoff, "supportedCommand"),
      startAgainAllowed,
      retryExplanation: text(handoff, "retryExplanation"),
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
    items: rawItems.map((item) => normalizeAutomationRecord(item, "items[]")),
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
