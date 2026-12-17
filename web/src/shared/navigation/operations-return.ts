/**
 * Bounded return-to-Operations context for one task-center-originated Organize
 * journey (Slice 42 RO-4/RO-7).
 *
 * `新建整理任务` records the task center's submitted list state (view, the
 * server cursor page, the previously selected run and its detail view) as one
 * serialized search string in the journey URL. Files/intent/Preview/execution
 * pages carry it forward unchanged, offer one explicit `返回任务中心` action,
 * and after a known admission return to that exact list context with the
 * admitted run selected.
 *
 * The value is never replayed blindly: it is re-parsed and every key is
 * re-validated through the same bounded grammars the task center itself
 * publishes, so anything malformed, oversized, credential-like, path-shaped or
 * authority-bearing degrades to the default list view. No secret, host root
 * or authority material can enter an Operations URL through this module.
 */

import {
  PRIMARY_RUN_VIEWS,
  RUN_PROBLEM_TYPES,
} from "../../entities/operations/run";

import {
  RUN_DETAIL_ITEM_TOKEN,
  RUN_DISPOSITIONS,
  RUN_RECORD_KINDS,
} from "../../entities/operations/run-detail";

export const OPERATIONS_RETURN_KEY = "returnOps" as const;

const CURSOR_TOKEN = /^[A-Za-z0-9._=-]{1,512}$/;
const IDENTIFIER_TOKEN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const RETIRED_LIST_KEYS = [
  "q",
  "status",
  "command",
  "source",
  "attention",
  "problem",
  "from",
  "to",
] as const;

/**
 * Retire old list scopes before reading any page. An exact file link can
 * carry its problem type as evidence context, never as a list predicate.
 * The detail read still validates the task/item relation and permissions.
 */
export function canonicalOperationsListSearch<T>(
  search: Record<string, T>,
): Record<string, T | string> {
  const view = search["view"];
  const primaryView = PRIMARY_RUN_VIEWS.some((candidate) => candidate === view);
  const retiredView = view !== undefined && !primaryView;
  const retiredDates = "from" in search || "to" in search;
  const retiredScope =
    retiredView || RETIRED_LIST_KEYS.some((key) => key in search);
  const type = RUN_PROBLEM_TYPES.find(
    (candidate) =>
      candidate === search["problemType"] ||
      (search["problemType"] === undefined && candidate === view),
  );
  const run = search["run"];
  const item = search["item"];
  const exactType =
    type !== undefined &&
    typeof run === "string" &&
    IDENTIFIER_TOKEN.test(run) &&
    typeof item === "string" &&
    RUN_DETAIL_ITEM_TOKEN.test(item) &&
    (search["problemRun"] === undefined || search["problemRun"] === run)
      ? type
      : undefined;
  const retiredProblemScope =
    "problemRun" in search ||
    ("problemType" in search &&
      (exactType === undefined || "problemCursor" in search));

  if (!retiredScope && !retiredProblemScope) return search;
  const result: Record<string, T | string> = { ...search };
  for (const key of RETIRED_LIST_KEYS) delete result[key];
  delete result["problemRun"];
  delete result["problemType"];
  if (exactType !== undefined) result["problemType"] = exactType;
  if (retiredView || retiredDates) delete result["view"];
  if (retiredScope) {
    delete result["cursor"];
    delete result["dir"];
  }
  delete result["problemCursor"];
  delete result["problemDir"];
  return result;
}

/** The closed serialization alphabet URLSearchParams itself can produce.
 * The bound covers the worst-case legal landing state (two 512-char server
 * cursors plus bounded filters) so a legitimate context is never truncated;
 * inner keys are still re-validated individually. */
const SERIALIZED_TOKEN = /^[A-Za-z0-9%&=._:+-]{1,4096}$/;

/**
 * Read the raw bounded return context from a route search projection.
 * Anything absent or out of contract means "not Operations-originated"; the
 * value's own inner keys are only ever admitted after re-validation.
 */
export function readOperationsReturnContext(
  search: Record<string, unknown> | null | undefined,
): string | null {
  if (!search) return null;
  const raw = search[OPERATIONS_RETURN_KEY];
  if (typeof raw !== "string") return null;
  if (raw === "") return "";
  if (!SERIALIZED_TOKEN.test(raw)) return null;
  return raw;
}

/**
 * The journey search record carrying (or clearing) the return context.
 *
 * An empty-but-present context still marks the journey as
 * Operations-originated (the task center view had the default view when the
 * journey started), so the marker survives and only the parsed keys are the
 * defaults.
 */
export function operationsReturnSearch(
  context: string | null,
): Record<string, string> {
  if (context === null) return {};
  return { [OPERATIONS_RETURN_KEY]: context };
}

/**
 * Serialize one submitted task-center list state into the bounded return
 * context the journey carries. Boolean facets become the literal `true` so a
 * reconnect and this module's re-validation treat the URL identically; the
 * context key never nests itself.
 */
export function operationsReturnContextFromSearch(
  search: Record<string, string | boolean | undefined>,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (key === OPERATIONS_RETURN_KEY || value === undefined) continue;
    if (typeof value === "boolean") {
      if (value) params.set(key, "true");
      continue;
    }
    if (value !== "") params.set(key, value);
  }
  return params.toString();
}

/**
 * Rebuild the landing's own search record from the preserved context.
 *
 * Only keys matching the task center's published grammars survive; every
 * other key (including an out-of-grammar or oversized value, a repeated key
 * or anything credential-shaped) is dropped, so a tampered return URL
 * degrades to the default list view instead of addressing another page,
 * principal or population.
 */
export function parseOperationsReturnContext(
  context: string | null,
): Record<string, string | boolean> {
  if (context === null || context === "") return {};
  let parsed: URLSearchParams;
  try {
    parsed = new URLSearchParams(context);
  } catch {
    return {};
  }
  const record: Record<string, string> = {};
  for (const [key, value] of parsed) {
    if (Object.prototype.hasOwnProperty.call(record, key)) continue;
    switch (key) {
      case "cursor":
      case "problemCursor":
      case "icur":
      case "rcur":
        if (CURSOR_TOKEN.test(value)) record[key] = value;
        break;
      case "dir":
      case "problemDir":
      case "idir":
      case "rdir":
        if (value === "forward" || value === "backward") record[key] = value;
        break;
      case "run":
      case "problemRun":
        if (IDENTIFIER_TOKEN.test(value)) record[key] = value;
        break;
      case "item":
        if (RUN_DETAIL_ITEM_TOKEN.test(value)) record[key] = value;
        break;
      case "tab":
        if (value === "records") record[key] = value;
        break;
      case "istat":
        if (RUN_DISPOSITIONS.some((candidate) => candidate === value))
          record[key] = value;
        break;
      case "rkind":
        if (RUN_RECORD_KINDS.some((candidate) => candidate === value))
          record[key] = value;
        break;
      case "view":
      case "problemType":
        record[key] = value;
        break;
      default:
        // Retired keys are recognized only to invalidate scoped cursors.
        if (RETIRED_LIST_KEYS.some((candidate) => candidate === key))
          record[key] = value;
    }
  }
  return canonicalOperationsListSearch(record);
}

/**
 * The landing's own search record restored from the preserved context.
 *
 * `runId === null` means a plain back/cancel return: the exact previous
 * selection and its detail view are restored unchanged. A supplied `runId`
 * means the journey admitted a run: the preserved view and page survive,
 * the stale prior selection and *its* detail keys are dropped together (they
 * addressed different work), and the admitted run becomes the selection.
 */
export function operationsLandingSearch(
  context: string | null,
  runId: string | null,
): Record<string, string | boolean> {
  const record = parseOperationsReturnContext(context);
  if (runId === null || runId === "") {
    return record;
  }
  if (!IDENTIFIER_TOKEN.test(runId)) {
    // An out-of-grammar run identity never addresses other work; fall back
    // to the preserved view instead of inventing a selection.
    return record;
  }
  for (const key of [
    "tab",
    "istat",
    "rkind",
    "item",
    "problemType",
    "icur",
    "idir",
    "rcur",
    "rdir",
  ]) {
    delete record[key];
  }
  record["run"] = runId;
  return record;
}
