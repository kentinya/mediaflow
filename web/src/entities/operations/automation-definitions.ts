import { readRecord } from "../shared/normalize";
import {
  type AutomationActionModel,
  normalizeAutomationAction,
} from "./automation-actions";
import {
  count,
  enumOrFail,
  flag,
  optionalCount,
  fail,
  optionalFiniteNumber,
  optionalRecord,
  optionalText,
  text,
} from "./automation-normalize";

/**
 * The single retained Automation definition mode. It is the only value any
 * form may select or submit.
 */
export const AUTOMATION_AUTOMATIC_ORGANIZATION_MODE = "automatic-organization";

export const AUTOMATION_RUN_MODES = [
  AUTOMATION_AUTOMATIC_ORGANIZATION_MODE,
] as const;
export type AutomationRunMode = (typeof AUTOMATION_RUN_MODES)[number];

export type AutomationDocumentRunMode = AutomationRunMode;

export function describeAutomationRunMode(value: string): string {
  return value;
}

/**
 * Where the definition durably lives: in the immutable Active configuration,
 * or in retained published history after removal. A document without this
 * exact state marker is malformed so retained history can never be rendered as
 * a live definition.
 */
export const AUTOMATION_DEFINITION_STATES = ["active", "historical"] as const;

export const AUTOMATION_OCCURRENCE_OUTCOMES = [
  "emitted",
  "completed",
  "partial_success",
  "failed",
  "blocked",
  "disabled",
  "cancelled",
] as const;

export const AUTOMATION_SCHEDULE_TYPES = ["interval", "cron"] as const;
export type AutomationScheduleType = (typeof AUTOMATION_SCHEDULE_TYPES)[number];

export interface AutomationActiveConfigurationModel {
  readonly revisionId: string;
  readonly version: number;
  readonly revisionSequence: number;
  readonly status: string;
}

function runModeOrFail(
  value: unknown,
  field: string,
): AutomationDocumentRunMode {
  return enumOrFail(value, field, AUTOMATION_RUN_MODES);
}

export function normalizeAutomationActiveConfiguration(
  value: unknown,
  field = "activeConfiguration",
): AutomationActiveConfigurationModel | null {
  if (value === null || value === undefined) {
    return null;
  }
  const source = readRecord(value, field);
  return {
    revisionId: text(source, "revisionId"),
    version: count(source, "version"),
    revisionSequence: count(source, "revisionSequence"),
    status: text(source, "status"),
  };
}

export interface AutomationOutcomeAttentionModel {
  readonly taskId: string;
  readonly itemId: string;
  readonly status: string;
  readonly stage: string | null;
  readonly blockerKind: string | null;
  readonly nextAction: string;
}

export interface AutomationOutcomeSummaryModel {
  readonly taskId: string | null;
  readonly totalItems: number;
  readonly statusCounts: Readonly<Record<string, number>>;
  readonly boundStatement: string;
  readonly attention: readonly AutomationOutcomeAttentionModel[];
  readonly attentionTruncated: boolean;
}

function normalizeOutcomeSummary(
  value: unknown,
  field: string,
): AutomationOutcomeSummaryModel | null {
  const source = optionalRecord(value, field);
  if (source === null) {
    return null;
  }
  // The current occurrence summary publishes `statusCounts` only. A response
  // without it is not re-read from another field: the count set is the
  // backend's own status partition, and a guessed one could misstate outcomes.
  const countsSource = readRecord(
    source["statusCounts"],
    `${field}.statusCounts`,
  );
  const counts: Record<string, number> = {};
  for (const [key, value] of Object.entries(countsSource)) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      counts[key] = value;
    } else {
      return fail(`${field}.statusCounts`);
    }
  }
  const rawAttention = source["attention"];
  const attention: AutomationOutcomeAttentionModel[] = [];
  if (rawAttention !== null && rawAttention !== undefined) {
    if (!Array.isArray(rawAttention) || rawAttention.length > 32) {
      return fail(`${field}.attention`);
    }
    for (const [index, item] of rawAttention.entries()) {
      const attentionSource = readRecord(item, `${field}.attention[${index}]`);
      attention.push({
        taskId: text(attentionSource, "taskId"),
        itemId: text(attentionSource, "itemId"),
        status: text(attentionSource, "status"),
        stage: optionalText(attentionSource, "stage"),
        blockerKind: optionalText(attentionSource, "blockerKind"),
        nextAction: optionalText(attentionSource, "nextAction") ?? "",
      });
    }
  }
  const bound = readRecord(source["bound"], `${field}.bound`);
  return {
    taskId: optionalText(source, "taskId"),
    totalItems: count(source, "totalItems"),
    statusCounts: counts,
    boundStatement: text(bound, "statement"),
    attention,
    attentionTruncated: flag(source, "attentionTruncated"),
  };
}

export interface AutomationOccurrenceModel {
  readonly occurrenceId: string;
  readonly definitionId: string;
  readonly occurrenceAt: string;
  readonly emittedAt: string;
  readonly definitionVersion: number;
  readonly configurationRevisionId: string;
  readonly configurationRevisionVersion: number;
  readonly runMode: AutomationDocumentRunMode;
  readonly resourceLibraryId: string;
  readonly sourceScope: string | null;
  readonly itemLimit: number | null;
  readonly outcome: string;
  readonly reason: string | null;
  readonly nextAction: string | null;
  readonly taskId: string | null;
  readonly failureCategory: string | null;
  readonly outcomeSummary: AutomationOutcomeSummaryModel | null;
  readonly actions: {
    readonly task: AutomationActionModel | null;
  };
}

export function normalizeAutomationOccurrence(
  value: unknown,
  field = "occurrence",
  { withActions = true }: { withActions?: boolean } = {},
): AutomationOccurrenceModel {
  const source = readRecord(value, field);
  const taskId = optionalText(source, "taskId");
  let task: AutomationActionModel | null = null;
  if (withActions) {
    const actions = readRecord(source["actions"], `${field}.actions`);
    task =
      actions["task"] === undefined || actions["task"] === null
        ? null
        : normalizeAutomationAction(
            actions["task"],
            `${field}.actions.task`,
            "occurrence-task",
            taskId,
          );
  }
  return {
    occurrenceId: text(source, "occurrenceId"),
    definitionId: text(source, "definitionId"),
    occurrenceAt: text(source, "occurrenceAt"),
    emittedAt: text(source, "emittedAt"),
    definitionVersion: count(source, "definitionVersion"),
    configurationRevisionId: text(source, "configurationRevisionId"),
    configurationRevisionVersion: count(source, "configurationRevisionVersion"),
    runMode: runModeOrFail(source["runMode"], `${field}.runMode`),
    resourceLibraryId: text(source, "resourceLibraryId"),
    sourceScope: optionalText(source, "sourceScope"),
    itemLimit: optionalCount(source, "itemLimit"),
    outcome: enumOrFail(
      source["outcome"],
      `${field}.outcome`,
      AUTOMATION_OCCURRENCE_OUTCOMES,
    ),
    reason: optionalText(source, "reason"),
    nextAction: optionalText(source, "nextAction"),
    taskId,
    failureCategory: optionalText(source, "failureCategory"),
    outcomeSummary: normalizeOutcomeSummary(
      source["outcomeSummary"],
      `${field}.outcomeSummary`,
    ),
    actions: { task },
  };
}

/** The bounded definition form document: the exact fields an operator edits. */
export interface AutomationDefinitionDocumentModel {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly resourceLibraryId: string;
  readonly mode: AutomationDocumentRunMode;
  readonly itemLimit: number;
  readonly sourceScope: string | null;
  readonly scheduleType: AutomationScheduleType;
  readonly intervalSeconds: number | null;
  readonly cron: string | null;
  readonly timezone: string | null;
}

export function normalizeAutomationDefinitionDocument(
  value: unknown,
  field = "definition",
): AutomationDefinitionDocumentModel {
  const source = readRecord(value, field);
  // Interval durations are finite positive numbers on the backend; an
  // integer-only guard would reject a supported value such as 1.5 as
  // malformed and hide the definition from its operator.
  const intervalSeconds = optionalFiniteNumber(source, "intervalSeconds");
  const cron = optionalText(source, "cron");
  if ((intervalSeconds === null) === (cron === null)) {
    // Exactly one schedule form is canonical; anything else is malformed.
    return fail(`${field}.intervalSeconds`);
  }
  return {
    id: text(source, "id"),
    name: text(source, "name"),
    enabled: flag(source, "enabled"),
    resourceLibraryId: text(source, "resourceLibraryId"),
    mode: runModeOrFail(source["mode"], `${field}.mode`),
    itemLimit: count(source, "itemLimit"),
    sourceScope: optionalText(source, "sourceScope"),
    scheduleType: intervalSeconds !== null ? "interval" : "cron",
    intervalSeconds,
    cron,
    timezone: cron === null ? null : text(source, "timezone"),
  };
}

export interface AutomationDefinitionModel {
  readonly document: AutomationDefinitionDocumentModel;
  readonly definitionState: (typeof AUTOMATION_DEFINITION_STATES)[number];
  readonly nextRunAt: string | null;
  readonly lastOccurrenceAt: string | null;
  readonly lastTaskId: string | null;
  readonly lastOutcome: string | null;
  readonly lastReason: string | null;
  readonly nextAction: string | null;
  readonly lastFailureCategory: string | null;
  readonly outcomeSummary: AutomationOutcomeSummaryModel | null;
  readonly executionReadiness: {
    readonly state: "enabled" | "disabled" | "unavailable" | "historical";
    readonly explanation: string;
    readonly nextAction: string;
  } | null;
  readonly activeConfiguration: AutomationActiveConfigurationModel | null;
  readonly actions: {
    readonly detail: AutomationActionModel;
    readonly occurrences: AutomationActionModel;
    readonly runOnce: AutomationActionModel;
    readonly copy: AutomationActionModel;
  };
}

export function normalizeAutomationDefinition(
  value: unknown,
  field = "definition",
  { withReadiness = false }: { withReadiness?: boolean } = {},
): AutomationDefinitionModel {
  const source = readRecord(value, field);
  withReadiness = withReadiness || source["executionReadiness"] !== undefined;
  const document = normalizeAutomationDefinitionDocument(source, field);
  // The current definition projection publishes its occurrence state under
  // `occurrenceState` only; the duplicated early field is not re-read.
  const occurrence = readRecord(
    source["occurrenceState"],
    `${field}.occurrenceState`,
  );
  const actions = readRecord(source["actions"], `${field}.actions`);
  const identity = document.id;
  return {
    document,
    definitionState: enumOrFail(
      source["definitionState"],
      `${field}.definitionState`,
      AUTOMATION_DEFINITION_STATES,
    ),
    nextRunAt: optionalText(occurrence, "nextRunAt"),
    lastOccurrenceAt: optionalText(occurrence, "lastOccurrenceAt"),
    lastTaskId: optionalText(occurrence, "lastTaskId"),
    lastOutcome: optionalText(occurrence, "lastOutcome"),
    lastReason: optionalText(occurrence, "lastReason"),
    nextAction: optionalText(occurrence, "nextAction"),
    lastFailureCategory: optionalText(occurrence, "lastFailureCategory"),
    outcomeSummary: normalizeOutcomeSummary(
      occurrence["outcomeSummary"],
      `${field}.occurrenceState.outcomeSummary`,
    ),
    activeConfiguration: normalizeAutomationActiveConfiguration(
      source["activeConfiguration"],
      `${field}.activeConfiguration`,
    ),
    executionReadiness: withReadiness
      ? (() => {
          const readiness = readRecord(
            source["executionReadiness"],
            `${field}.executionReadiness`,
          );
          return {
            state: enumOrFail(readiness["state"], "executionReadiness.state", [
              "enabled",
              "disabled",
              "unavailable",
              "historical",
            ] as const),
            explanation: text(readiness, "explanation"),
            nextAction: text(readiness, "nextAction"),
          };
        })()
      : null,
    actions: {
      detail: normalizeAutomationAction(
        actions["detail"],
        `${field}.actions.detail`,
        "definition-detail",
        identity,
      ),
      occurrences: normalizeAutomationAction(
        actions["occurrences"],
        `${field}.actions.occurrences`,
        "definition-occurrences",
        identity,
      ),
      runOnce: normalizeAutomationAction(
        actions["runOnce"],
        `${field}.actions.runOnce`,
        "definition-run-once",
        identity,
      ),
      copy: normalizeAutomationAction(
        actions["copy"],
        `${field}.actions.copy`,
        "definition-copy",
        identity,
      ),
    },
  };
}
