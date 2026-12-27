import {
  normalizeTaskListPage,
  normalizeTaskDetailPage,
  normalizeTaskRecord,
  TASK_COMMAND_FILTERS,
  TASK_STATUSES,
  type TaskListPage,
  type TaskDetailPage,
  type TaskStatus,
} from "../../entities/operations/task";
import {
  normalizeLifecycleProjection,
  type LifecycleActionName,
  type LifecycleProjection,
} from "../../entities/operations/lifecycle";
import { OperationsApiError } from "./api-errors";
import {
  isSafeIdentifier,
  operationsHeaders,
  operationsMutationHeaders,
  type FetchLike,
} from "./api-request";
import {
  operationsFailure,
  type OperationsRead,
  type OperationsFailure,
} from "./operations-read";

// --- Task list ---

export interface TaskListQueryOptions {
  readonly status?: TaskStatus | null;
  readonly command?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export function taskListUrl(options: TaskListQueryOptions): string {
  const params = new URLSearchParams();
  if (options.status) params.set("status", options.status);
  if (options.command) params.set("command", options.command);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.cursor) params.set("cursor", options.cursor);
  const qs = params.toString();
  return `/api/operations/tasks${qs ? `?${qs}` : ""}`;
}

export async function fetchTaskList(
  _sessionIdentity: string | null,
  options: TaskListQueryOptions = {},
  fetchImpl: FetchLike = fetch,
): Promise<OperationsRead<TaskListPage>> {
  let response: Response;
  try {
    response = await fetchImpl(taskListUrl(options), {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  if (response.status === 401) {
    throw new OperationsApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new OperationsApiError("forbidden");
  }
  if (response.status >= 500) {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  if (!response.ok) {
    return { ok: false, failure: operationsFailure("rejected") };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return { ok: true, model: normalizeTaskListPage(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

/** The bounded Task status and command filter values the backend accepts. */
export const TASK_FILTER_VALUES = {
  statuses: TASK_STATUSES,
  commands: TASK_COMMAND_FILTERS,
} as const;

// --- Task detail ---

export interface TaskDetailQueryOptions {
  readonly taskId: string;
  readonly itemLimit?: number;
  readonly resultLimit?: number;
  readonly itemCursor?: string | null;
  readonly resultCursor?: string | null;
}

export function taskDetailUrl(options: TaskDetailQueryOptions): string {
  const params = new URLSearchParams();
  if (options.itemLimit !== undefined)
    params.set("itemLimit", String(options.itemLimit));
  if (options.resultLimit !== undefined)
    params.set("resultLimit", String(options.resultLimit));
  if (options.itemCursor) params.set("itemCursor", options.itemCursor);
  if (options.resultCursor) params.set("resultCursor", options.resultCursor);
  const qs = params.toString();
  return `/api/operations/tasks/${encodeURIComponent(options.taskId)}${qs ? `?${qs}` : ""}`;
}

export type TaskDetailRead =
  | { readonly ok: true; readonly model: TaskDetailPage }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchTaskDetail(
  _sessionIdentity: string | null,
  options: TaskDetailQueryOptions,
  fetchImpl: FetchLike = fetch,
): Promise<TaskDetailRead> {
  if (!isSafeIdentifier(options.taskId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(taskDetailUrl(options), {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  if (response.status === 401) {
    throw new OperationsApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new OperationsApiError("forbidden");
  }
  if (response.status === 404) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  if (response.status >= 500) {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  if (!response.ok) {
    return { ok: false, failure: operationsFailure("rejected") };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return { ok: true, model: normalizeTaskDetailPage(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

// --- Operations lifecycle mutations ---

/**
 * Bounded outcome of one deliberate lifecycle control.
 *
 * A failure carries only the backend's normalized reason token and HTTP status:
 * raw response bodies, exception text and protocol detail never reach the DOM,
 * console or a retry decision. Nothing here is ever replayed automatically.
 */
export interface LifecycleSuccess {
  readonly ok: true;
  readonly status: number;
  readonly action: LifecycleActionName;
  readonly objectId: string;
  readonly state: string;
  readonly version: string;
  readonly lifecycle: LifecycleProjection;
  readonly durableOutcome: string | null;
  readonly nextAction: string | null;
}

export interface LifecycleFailure {
  readonly ok: false;
  readonly status: number;
  readonly code: string;
}

export type LifecycleMutationResult = LifecycleSuccess | LifecycleFailure;

const SAFE_REASON = /^[a-z][a-z0-9_]{0,63}$/;

function readSafeReason(value: unknown): string | null {
  return typeof value === "string" && SAFE_REASON.test(value) ? value : null;
}

function lifecycleFailure(status: number, body: unknown): LifecycleFailure {
  let code = status === 0 ? "transport_unavailable" : "request_rejected";
  if (typeof body === "object" && body !== null && !Array.isArray(body)) {
    const error = (body as Record<string, unknown>)["error"];
    if (typeof error === "object" && error !== null && !Array.isArray(error)) {
      const detail = error as Record<string, unknown>;
      // The backend distinguishes a stale/duplicate refusal from a state
      // refusal through its own normalized reason token, so the operator copy
      // can name the real cause without receiving free-form server text.
      const details = detail["details"];
      const reason =
        typeof details === "object" &&
        details !== null &&
        !Array.isArray(details)
          ? readSafeReason((details as Record<string, unknown>)["reason"])
          : null;
      code = reason ?? readSafeReason(detail["code"]) ?? code;
    }
  }
  return { ok: false, status, code };
}

/**
 * The single mutation boundary for every Operations lifecycle control.
 *
 * It always sends exactly one authenticated POST with exactly the version the
 * operator saw; a rejected, stale, 401 or 403 response is returned as a bounded
 * failure and is never retried by this client or by TanStack Query.
 */
export async function mutateLifecycle(
  _sessionIdentity: string | null,
  options: {
    readonly objectType: "task";
    readonly objectId: string;
    readonly action: LifecycleActionName;
    readonly expectedVersion: string;
  },
  fetchImpl: FetchLike = fetch,
): Promise<LifecycleMutationResult> {
  if (
    !isSafeIdentifier(options.objectId) ||
    options.expectedVersion.length > 128
  ) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  const url = `/api/tasks/${encodeURIComponent(options.objectId)}/${options.action}`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: operationsMutationHeaders(),
      body: JSON.stringify({ expectedUpdatedAt: options.expectedVersion }),
    });
  } catch {
    return { ok: false, status: 0, code: "transport_unavailable" };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    return lifecycleFailure(response.status, body);
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
  const document = body as Record<string, unknown>;
  try {
    const task = normalizeTaskRecord(document["task"]);
    const lifecycle = normalizeLifecycleProjection(document["lifecycle"], {
      objectType: "task",
      objectId: task.taskId,
      state: task.status,
    });
    if (task.taskId !== options.objectId) {
      return { ok: false, status: response.status, code: "malformed_response" };
    }
    const durableOutcome = document["durableOutcome"];
    return {
      ok: true,
      status: response.status,
      action: options.action,
      objectId: task.taskId,
      state: task.status,
      version: lifecycle.version,
      lifecycle,
      durableOutcome:
        typeof durableOutcome === "string" && durableOutcome.length <= 1024
          ? durableOutcome
          : null,
      nextAction: lifecycle.nextAction,
    };
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
}
