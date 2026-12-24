import { readRecord } from "../shared/normalize";
import {
  type AutomationActiveConfigurationModel,
  type AutomationDefinitionModel,
  type AutomationOccurrenceModel,
  normalizeAutomationActiveConfiguration,
  normalizeAutomationDefinition,
  normalizeAutomationOccurrence,
} from "./automation-definitions";
import {
  type AutomationActionModel,
  normalizeAutomationAction,
} from "./automation-actions";
import {
  count,
  enumOrFail,
  optionalFiniteNumber,
  optionalFlag,
  flag,
  optionalCount,
  fail,
  optionalText,
  text,
} from "./automation-normalize";

export interface AutomationResourceLibraryOptionModel {
  readonly id: string;
  readonly name: string | null;
  readonly enabled: boolean;
}

function normalizeResourceLibraryOption(
  value: unknown,
  field: string,
): AutomationResourceLibraryOptionModel {
  const source = readRecord(value, field);
  return {
    id: text(source, "id"),
    name: optionalText(source, "name"),
    enabled: flag(source, "enabled"),
  };
}

/**
 * The full-population definition aggregates the inventory cards publish.
 *
 * They are computed by the backend over the exact current Active configuration,
 * never from the current page or the submitted filters.
 */
export interface AutomationInventoryCountsModel {
  readonly published: number;
  readonly enabled: number;
  readonly total: number;
  readonly basis: string;
  readonly scope: string;
}

export function normalizeInventoryCounts(
  value: unknown,
  field = "inventoryCounts",
): AutomationInventoryCountsModel | null {
  if (value === null || value === undefined) {
    return null;
  }
  const source = readRecord(value, field);
  return {
    published: count(source, "published"),
    enabled: count(source, "enabled"),
    total: count(source, "total"),
    basis: text(source, "basis"),
    scope: text(source, "scope"),
  };
}

/** One definition's newest original admitted run, from durable evidence. */
export interface AutomationLatestRunModel {
  readonly definitionId: string;
  readonly runId: string | null;
  readonly taskId: string | null;
  readonly admittedAt: string | null;
  readonly status: string | null;
  readonly trigger: string | null;
  readonly organized: boolean | null;
  readonly noWork: boolean | null;
  readonly successItems: number | null;
  readonly uncertainSuccessItems: number | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly definitionName: string | null;
  readonly unavailable: boolean;
  readonly nextAction: string | null;
}

function normalizeLatestRun(
  value: unknown,
  field: string,
): AutomationLatestRunModel {
  const source = readRecord(value, field);
  const unavailable = source["unavailable"] === true;
  return {
    definitionId: text(source, "definitionId"),
    runId: optionalText(source, "runId"),
    taskId: optionalText(source, "taskId"),
    admittedAt: optionalText(source, "admittedAt"),
    status: optionalText(source, "status"),
    trigger: optionalText(source, "trigger"),
    organized: unavailable ? null : optionalFlag(source, "organized"),
    noWork: unavailable ? null : optionalFlag(source, "noWork"),
    successItems: optionalCount(source, "successItems"),
    uncertainSuccessItems: optionalCount(source, "uncertainSuccessItems"),
    startedAt: unavailable ? null : optionalText(source, "startedAt"),
    finishedAt: unavailable ? null : optionalText(source, "finishedAt"),
    definitionName: optionalText(source, "definitionName"),
    unavailable,
    nextAction: optionalText(source, "nextAction"),
  };
}

/** One full-population Automation metric card set (RO-1 metric contract). */
export interface AutomationMetricsModel {
  readonly available: boolean;
  readonly scope: string;
  readonly basis: string;
  readonly timezone: string;
  readonly cronTimezoneNote: string;
  readonly evaluatedAt: string;
  readonly monthToDateAdmitted: number | null;
  readonly previousPeriodAdmitted: number | null;
  readonly comparisonAvailable: boolean;
  readonly denominatorStatement: string;
  readonly successRate: number | null;
  readonly completedCount: number | null;
  /** The completed+failed Task-flow denominator behind `successRate`. */
  readonly evaluatedCount: number | null;
  readonly monthToDateTerminal: number | null;
  readonly monthToDateActive: number | null;
  readonly monthToDateUnavailable: number | null;
  readonly monthToDateNoWork: number | null;
  readonly monthToDateFailed: number | null;
  readonly monthToDateCancelled: number | null;
  readonly monthToDateUncertain: number | null;
  /** The linked inventory aggregates, independent of the page/filters. */
  readonly inventory: AutomationInventoryCountsModel | null;
  readonly noWorkStatement: string;
  readonly nextAction: string | null;
  readonly windows: {
    readonly current: AutomationMetricWindowModel;
    readonly previous: AutomationMetricWindowModel;
  } | null;
}

export interface AutomationMetricWindowModel {
  readonly start: string;
  readonly end: string;
  readonly startLocal: string;
  readonly endLocal: string;
  readonly nextPeriodStartLocal: string | null;
}

function normalizeMetricWindow(
  value: unknown,
  field: string,
): AutomationMetricWindowModel {
  const source = readRecord(value, field);
  return {
    start: text(source, "start"),
    end: text(source, "end"),
    startLocal: text(source, "startLocal"),
    endLocal: text(source, "endLocal"),
    nextPeriodStartLocal: optionalText(source, "nextPeriodStartLocal"),
  };
}

/**
 * The metrics document, normalized fail-closed.
 *
 * An unavailable read keeps its truthful "no number" shape: a missing
 * denominator or an unusable query is never coerced into a fabricated zero or
 * a percentage. A success rate is only accepted while its evaluated
 * completed-plus-failed denominator exists, matches the published counts and
 * is not the all-ended count.
 */
export function normalizeAutomationMetrics(
  value: unknown,
  field = "metrics",
): AutomationMetricsModel {
  const source = readRecord(value, field);
  const available = flag(source, "available");
  const successRate = optionalFiniteNumber(source, "successRate");
  const terminal = optionalCount(source, "monthToDateTerminal");
  const completed = optionalCount(source, "completedCount");
  const evaluated = optionalCount(source, "evaluatedCount");
  const failed = optionalCount(source, "monthToDateFailed");
  const cancelled = optionalCount(source, "monthToDateCancelled");
  const noWork = optionalCount(source, "monthToDateNoWork");
  if (successRate !== null && (successRate < 0 || successRate > 1)) {
    return fail(`${field}.successRate`);
  }
  if (!available && successRate !== null) {
    return fail(`${field}.successRate`);
  }
  if (available) {
    // A complete available document must publish the evaluated denominator,
    // its completed+failed parts and the separate all-ended count.  Missing or
    // contradictory values are a malformed read, never a reason to fall back
    // to the cancelled-inclusive ended count or a fabricated rate.
    if (
      completed === null ||
      evaluated === null ||
      failed === null ||
      cancelled === null ||
      terminal === null
    ) {
      return fail(`${field}.evaluatedCount`);
    }
    if (completed + failed !== evaluated) {
      return fail(`${field}.evaluatedCount`);
    }
    if (completed + failed + cancelled !== terminal) {
      return fail(`${field}.monthToDateTerminal`);
    }
    if (noWork !== null && noWork > completed) {
      return fail(`${field}.monthToDateNoWork`);
    }
    if (evaluated === 0) {
      if (successRate !== null) {
        return fail(`${field}.successRate`);
      }
    } else if (successRate === null) {
      return fail(`${field}.successRate`);
    } else if (Math.abs(successRate - completed / evaluated) > 1e-9) {
      return fail(`${field}.successRate`);
    }
  }
  const rawWindows = source["windows"];
  let windows: AutomationMetricsModel["windows"] = null;
  if (rawWindows !== null && rawWindows !== undefined) {
    const windowSource = readRecord(rawWindows, `${field}.windows`);
    windows = {
      current: normalizeMetricWindow(
        windowSource["current"],
        `${field}.windows.current`,
      ),
      previous: normalizeMetricWindow(
        windowSource["previous"],
        `${field}.windows.previous`,
      ),
    };
  }
  return {
    available,
    scope: text(source, "scope"),
    basis: text(source, "basis"),
    timezone: text(source, "timezone"),
    cronTimezoneNote: text(source, "cronTimezoneNote"),
    evaluatedAt: text(source, "evaluatedAt"),
    monthToDateAdmitted: optionalCount(source, "monthToDateAdmitted"),
    previousPeriodAdmitted: optionalCount(source, "previousPeriodAdmitted"),
    comparisonAvailable: flag(source, "comparisonAvailable"),
    denominatorStatement: text(source, "denominatorStatement"),
    successRate,
    completedCount: completed,
    evaluatedCount: evaluated,
    monthToDateTerminal: terminal,
    monthToDateActive: optionalCount(source, "monthToDateActive"),
    monthToDateUnavailable: optionalCount(source, "monthToDateUnavailable"),
    monthToDateNoWork: noWork,
    monthToDateFailed: optionalCount(source, "monthToDateFailed"),
    monthToDateCancelled: optionalCount(source, "monthToDateCancelled"),
    monthToDateUncertain: optionalCount(source, "monthToDateUncertain"),
    inventory: normalizeInventoryCounts(
      source["inventory"],
      `${field}.inventory`,
    ),
    noWorkStatement: text(source, "noWorkStatement"),
    nextAction: optionalText(source, "nextAction"),
    windows,
  };
}

/** The exact submitted inventory read basis the backend echoes back. */
export interface AutomationInventoryQueryModel {
  readonly q: string | null;
  readonly enabled: boolean | null;
  readonly library: string | null;
  readonly sort: string;
  readonly direction: string;
  readonly limit: number;
  readonly scope: string;
}

function normalizeInventoryQuery(
  value: unknown,
  field = "query",
): AutomationInventoryQueryModel {
  const source = readRecord(value, field);
  const rawEnabled = source["enabled"];
  let enabled: boolean | null;
  if (rawEnabled === null || rawEnabled === undefined) {
    enabled = null;
  } else {
    enabled = flag(source, "enabled");
  }
  return {
    q: optionalText(source, "q"),
    enabled,
    library: optionalText(source, "library"),
    sort: text(source, "sort"),
    direction: text(source, "direction"),
    limit: count(source, "limit"),
    scope: text(source, "scope"),
  };
}

export interface AutomationDefinitionsPage {
  readonly activeConfiguration: AutomationActiveConfigurationModel | null;
  readonly items: readonly AutomationDefinitionModel[];
  readonly total: number;
  readonly truncated: boolean;
  readonly metrics: AutomationMetricsModel;
  /** Full-population published/enabled/Draft aggregates (page-independent). */
  readonly inventoryCounts: AutomationInventoryCountsModel;
  readonly capacityReached: boolean;
  /** Newest original admitted run per definition, keyed by definition ID. */
  readonly latestAdmittedRuns: Readonly<
    Record<string, AutomationLatestRunModel>
  >;
  readonly query: AutomationInventoryQueryModel;
  readonly itemsTruncatedByCap: boolean;
  readonly nextCursor: string | null;
  readonly previousCursor: string | null;
  readonly resourceLibraryOptions: readonly AutomationResourceLibraryOptionModel[];
  readonly actions: {
    readonly create: AutomationActionModel;
  };
}

export function normalizeAutomationDefinitionsPage(
  payload: unknown,
): AutomationDefinitionsPage {
  const source = readRecord(payload, "automation_definitions");
  const rawItems = source["items"];
  if (!Array.isArray(rawItems) || rawItems.length > 100) {
    return fail("items");
  }
  const rawOptions = source["resourceLibraryOptions"] ?? [];
  if (!Array.isArray(rawOptions) || rawOptions.length > 100) {
    return fail("resourceLibraryOptions");
  }
  const actions = readRecord(source["actions"], "actions");
  return {
    activeConfiguration: normalizeAutomationActiveConfiguration(
      source["activeConfiguration"],
    ),
    items: rawItems.map((item) =>
      normalizeAutomationDefinition(item, "items[]", {
        withReadiness: false,
      }),
    ),
    total: count(source, "total"),
    truncated: flag(source, "truncated"),
    metrics: normalizeAutomationMetrics(source["metrics"]),
    capacityReached: source["capacityReached"] === true,
    inventoryCounts:
      normalizeInventoryCounts(source["inventoryCounts"]) ??
      normalizeInventoryCounts(
        readRecord(source["metrics"] ?? {}, "metrics")["inventory"],
        "metrics.inventory",
      ) ??
      fail("inventoryCounts"),
    latestAdmittedRuns: normalizeLatestRuns(source["latestAdmittedRuns"]),
    query: normalizeInventoryQuery(source["query"]),
    itemsTruncatedByCap: flag(source, "itemsTruncatedByCap"),
    nextCursor: optionalText(source, "next_cursor"),
    previousCursor: optionalText(source, "previous_cursor"),
    resourceLibraryOptions: rawOptions.map((option, index) =>
      normalizeResourceLibraryOption(
        option,
        `resourceLibraryOptions[${index}]`,
      ),
    ),
    actions: {
      create: normalizeAutomationAction(
        actions["create"],
        "actions.create",
        "list-create",
      ),
    },
  };
}

function normalizeLatestRuns(
  value: unknown,
): Readonly<Record<string, AutomationLatestRunModel>> {
  if (value === null || value === undefined) {
    return {};
  }
  const source = readRecord(value, "latestAdmittedRuns");
  const entries = Object.entries(source);
  if (entries.length > 10000) {
    return fail("latestAdmittedRuns");
  }
  const runs: Record<string, AutomationLatestRunModel> = {};
  for (const [key, entry] of entries) {
    if (entry === null || entry === undefined) continue;
    runs[key] = normalizeLatestRun(entry, `latestAdmittedRuns.${key}`);
  }
  return runs;
}

export interface AutomationOccurrencesPage {
  readonly manualRuns: readonly {
    readonly runId: string;
    readonly status: string;
    readonly taskId: string | null;
    readonly kind: "organizing" | "analysis";
  }[];
  readonly definitionId: string;
  readonly activeConfiguration: AutomationActiveConfigurationModel | null;
  readonly items: readonly AutomationOccurrenceModel[];
  readonly limit: number;
  readonly truncated: boolean;
  readonly nextCursor: string | null;
  readonly previousCursor: string | null;
}

export function normalizeAutomationOccurrencesPage(
  payload: unknown,
): AutomationOccurrencesPage {
  const source = readRecord(payload, "automation_occurrences");
  const rawItems = source["items"];
  if (!Array.isArray(rawItems) || rawItems.length > 100) {
    return fail("items");
  }
  const manual = source["manualRuns"] ?? [];
  if (!Array.isArray(manual) || manual.length > 50) return fail("manualRuns");
  return {
    manualRuns: manual.map((value) => {
      const item = readRecord(value, "manualRuns[]");
      return {
        runId: text(item, "runId"),
        status: text(item, "status"),
        taskId: optionalText(item, "taskId"),
        kind: enumOrFail(item["kind"], "manualRuns.kind", [
          "organizing",
          "analysis",
        ] as const),
      };
    }),
    definitionId: text(source, "definitionId"),
    activeConfiguration: normalizeAutomationActiveConfiguration(
      source["activeConfiguration"],
    ),
    items: rawItems.map((item) =>
      normalizeAutomationOccurrence(item, "items[]", { withActions: true }),
    ),
    limit: count(source, "limit"),
    truncated: flag(source, "truncated"),
    nextCursor: optionalText(source, "next_cursor"),
    previousCursor: optionalText(source, "previous_cursor"),
  };
}
