import {
  normalizeBoundedCount,
  normalizeBoundedText,
  normalizeEnum,
  readRecord,
} from "../shared/normalize";
import {
  fail,
  flag,
  normalizeProblemCounts,
  optionalText,
  text,
} from "./run-normalize";
import { RUN_PROBLEM_TYPES, type RunProblemType } from "./run-problems";
import {
  RUN_STATUSES,
  normalizeRunSummary,
  type RunStatus,
  type RunSummary,
} from "./run-summary";

/**
 * The eight sibling task-center views (Slice46 RO-4). The first four are
 * lifecycle partitions of the organizing population; the last four are
 * cross-Task recovery lists keyed by a current *business* problem type. The
 * former fifth Failure Recovery view is retired: a technical failure is
 * read-only history in All/Ended, never a problem type or a recovery list.
 */
export const RUN_VIEWS = [
  "all",
  "running",
  "attention",
  "ended",
  "recognition",
  "metadata",
  "classification",
  "conflict",
] as const;
export type RunView = (typeof RUN_VIEWS)[number];

/** The first-level Web views; management API query tokens remain separate. */
export const PRIMARY_RUN_VIEWS = ["all", "attention"] as const;
export type PrimaryRunView = (typeof PRIMARY_RUN_VIEWS)[number];

/** Chinese labels for the eight views, in the reference navigation order. */
export const RUN_VIEW_LABELS: Readonly<Record<RunView, string>> = {
  all: "全部任务",
  running: "进行中",
  attention: "需要处理",
  ended: "已结束",
  recognition: "识别恢复",
  metadata: "元数据恢复",
  classification: "分类恢复",
  conflict: "冲突处理",
};

/** Chinese labels for the four recovery problem types. */
export const RUN_PROBLEM_LABELS: Readonly<Record<RunProblemType, string>> = {
  recognition: "识别问题",
  metadata: "元数据问题",
  classification: "分类问题",
  conflict: "冲突问题",
};

/** True for one of the four cross-Task recovery views. */
export function isRecoveryView(view: RunView): view is RunProblemType {
  return (RUN_PROBLEM_TYPES as readonly string[]).includes(view);
}

export interface RunInventoryPage {
  readonly items: readonly RunSummary[];
  readonly limit: number;
  readonly status: RunStatus | null;
  readonly command: string | null;
  readonly q: string | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly source: string | null;
  /** True only when the submitted `attention=true` facet restricted this
   * page's population to the overlapping attention statuses. */
  readonly attention: boolean;
  readonly total: number;
  readonly truncated: boolean;
  readonly statusCounts: Readonly<Record<string, number>>;
  readonly attentionCount: number;
  /** The selected view and problem predicate, echoed by the server. */
  readonly view: RunView | null;
  readonly problem: RunProblemType | null;
  /** The complete-authorized-population summary, or an explicit unavailable
   * shape when the runtime cannot serve it. */
  readonly summary: RunInventorySummary;
  readonly population: string;
  readonly previousCursor: string | null;
  readonly nextCursor: string | null;
}

/** The complete-authorized-population summary of the nine views. */
export interface RunInventorySummary {
  readonly available: boolean;
  readonly total: number | null;
  readonly running: number | null;
  readonly attention: number | null;
  readonly ended: number | null;
  readonly problemTasks: Readonly<Record<RunProblemType, number>>;
  readonly problemFiles: Readonly<Record<RunProblemType, number>>;
  /** Whether totals describe the submitted filters or the full population. */
  readonly scope: "current_filters" | "authorized_population" | null;
  /** Source choices stay available across filter changes from this population. */
  readonly sourceOptionsScope: "authorized_population" | null;
  /** Distinct durable historical source scopes of the population. */
  readonly sources: readonly {
    readonly value: string;
    readonly label: string;
  }[];
  readonly sourcesTruncated: boolean;
}

function normalizeRunFilterEcho(
  source: Record<string, unknown>,
  field: string,
): string | null {
  const raw = source[field];
  if (raw === null || raw === undefined) {
    return null;
  }
  return text(source, field);
}

function normalizeRunStatusCounts(
  source: Record<string, unknown>,
): Readonly<Record<string, number>> {
  const raw = source["status_counts"];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return fail();
  }
  const counts: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    try {
      counts[key] = normalizeBoundedCount(value, "status_counts");
    } catch {
      return fail();
    }
  }
  return counts;
}

export function normalizeRunInventoryPage(payload: unknown): RunInventoryPage {
  const source = readRecord(payload, "run_list");
  const items = source["items"];
  if (!Array.isArray(items)) {
    fail();
  }
  const rawStatus = normalizeRunFilterEcho(source, "status");
  let status: RunStatus | null = null;
  if (rawStatus !== null) {
    try {
      status = normalizeEnum(rawStatus, "status", RUN_STATUSES);
    } catch {
      return fail();
    }
  }
  const statusCounts = normalizeRunStatusCounts(source);
  // The submitted attention facet echo is a required boolean: an omitted or
  // coerced flag is malformed data, never an implicit "no filter".
  const attention = flag(source, "attention");
  const view = normalizeRunViewEcho(source["view"]);
  const problem = normalizeRunProblemEcho(source["problem"]);
  if (view !== null && isRecoveryView(view) && problem !== view) {
    // A recovery view owns its problem predicate; the echoed problem must
    // match it or the population the page describes is ambiguous.
    fail();
  }
  const summary = normalizeRunSummarySummary(source["summary"]);
  // The attention count is the population-scoped current-problem facet. When
  // the facet is applied the whole filtered total IS that population; when it
  // is not, the count may legitimately exceed the returned page.
  const reportedAttentionCount = (() => {
    try {
      return normalizeBoundedCount(
        source["attention_count"],
        "attention_count",
      );
    } catch {
      return fail();
    }
  })();
  const boundedTotal = (() => {
    try {
      return normalizeBoundedCount(source["total"], "total");
    } catch {
      return fail();
    }
  })();
  if (attention && reportedAttentionCount !== boundedTotal) {
    // A server that echoes the applied facet must really have applied it: the
    // whole filtered total IS the overlapping attention population.
    fail();
  }
  if (reportedAttentionCount > boundedTotal) {
    // The attention facet is a subset of the filtered population, so its
    // count can never exceed the total it is drawn from.
    fail();
  }
  const pageItems = items.map((item) => normalizeRunSummary(item));
  if (attention && pageItems.some((item) => !item.attention)) {
    // Every returned item must really carry the applied facet.
    fail();
  }
  // The filtered total is at least the current page size, never below it.
  if (boundedTotal < pageItems.length) {
    fail();
  }
  return {
    items: pageItems,
    limit: (() => {
      try {
        return normalizeBoundedCount(source["limit"], "limit");
      } catch {
        return fail();
      }
    })(),
    status,
    command: normalizeRunFilterEcho(source, "command"),
    q: normalizeRunFilterEcho(source, "q"),
    from: normalizeRunFilterEcho(source, "from"),
    to: normalizeRunFilterEcho(source, "to"),
    source: normalizeRunFilterEcho(source, "source"),
    attention,
    total: boundedTotal,
    truncated: flag(source, "truncated"),
    statusCounts,
    attentionCount: reportedAttentionCount,
    view,
    problem,
    summary,
    population: text(source, "population"),
    previousCursor: optionalText(source, "previous_cursor"),
    nextCursor: optionalText(source, "next_cursor"),
  };
}

function normalizeRunViewEcho(value: unknown): RunView | null {
  if (value === null || value === undefined) {
    return null;
  }
  try {
    return normalizeEnum(value, "view", RUN_VIEWS);
  } catch {
    return fail();
  }
}

function normalizeRunProblemEcho(value: unknown): RunProblemType | null {
  if (value === null || value === undefined) {
    return null;
  }
  try {
    return normalizeEnum(value, "problem", RUN_PROBLEM_TYPES);
  } catch {
    return fail();
  }
}

function normalizeRunSummarySummary(value: unknown): RunInventorySummary {
  if (value === undefined || value === null) {
    return {
      available: false,
      total: null,
      running: null,
      attention: null,
      ended: null,
      problemTasks: emptyProblemCounts(),
      problemFiles: emptyProblemCounts(),
      sources: [],
      sourcesTruncated: false,
      scope: null,
      sourceOptionsScope: null,
    };
  }
  const source = readRecord(value, "summary");
  const available = flag(source, "available");
  if (!available) {
    return {
      available: false,
      total: null,
      running: null,
      attention: null,
      ended: null,
      problemTasks: emptyProblemCounts(),
      problemFiles: emptyProblemCounts(),
      sources: [],
      sourcesTruncated: false,
      scope: null,
      sourceOptionsScope: null,
    };
  }
  const count = (field: string): number => {
    try {
      return normalizeBoundedCount(source[field], `summary.${field}`);
    } catch {
      return fail();
    }
  };
  return {
    available: true,
    total: count("total"),
    running: count("running"),
    attention: count("attention"),
    ended: count("ended"),
    problemTasks: normalizeProblemCounts(
      source["problem_tasks"],
      "problem_tasks",
    ),
    problemFiles: normalizeProblemCounts(
      source["problem_files"],
      "problem_files",
    ),
    scope:
      source["scope"] === "current_filters"
        ? "current_filters"
        : source["scope"] === "authorized_population" ||
            source["scope"] === undefined
          ? "authorized_population"
          : fail(),
    sourceOptionsScope:
      source["source_options_scope"] === "authorized_population" ||
      source["source_options_scope"] === undefined
        ? "authorized_population"
        : fail(),
    sources: normalizeSourceOptions(source["sources"]),
    sourcesTruncated: flag(source, "sources_truncated"),
  };
}

function normalizeSourceOptions(
  value: unknown,
): readonly { readonly value: string; readonly label: string }[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value) || value.length > 50) {
    return fail();
  }
  return value.map((entry) => {
    const source = readRecord(entry, "summary.sources");
    return {
      value: normalizeBoundedText(
        source["value"],
        "summary.sources.value",
        512,
      ),
      label: normalizeBoundedText(
        source["label"],
        "summary.sources.label",
        512,
      ),
    };
  });
}

function emptyProblemCounts(): Readonly<Record<RunProblemType, number>> {
  return {
    recognition: 0,
    metadata: 0,
    classification: 0,
    conflict: 0,
  };
}
