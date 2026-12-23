/**
 * Typed API client for the V2 frontend and entry point for existing imports.
 *
 * Requests carry the same-origin HttpOnly account session cookie. Responses are
 * strictly normalized into frontend-owned models, and every failure becomes
 * one bounded, secret-free error category.
 */

import {
  normalizeManualRecoveryPreparation,
  normalizeMetadataSearch,
  normalizeTaskItemRecovery,
  type ManualRecoveryPreparationModel,
  type MetadataSearchModel,
  type TaskItemRecoveryModel,
} from "../../entities/operations/task-item-recovery";

import {
  isSafeIdentifier,
  operationsHeaders,
  operationsMutationHeaders,
  type FetchLike,
} from "./api-request";
import {
  operationsFailure,
  type OperationsFailure,
  type OperationsRead,
} from "./operations-read";

import { discoveryErrorResult } from "./discovery-error";

export {
  type AutomationDefinitionsRead,
  type AutomationInventoryQueryOptions,
  automationDefinitionsUrl,
  fetchAutomationDefinitions,
  type AutomationTaskDefinitionRowRead,
  fetchAutomationTaskDefinitionRow,
  type AutomationMetricsRead,
  fetchAutomationMetrics,
  type AutomationRecordsQueryOptions,
  automationRecordsUrl,
  type AutomationRecordsRead,
  fetchAutomationRecords,
  type AutomationPreviewRead,
  fetchAutomationPreview,
  type AutomationPreviewItemsRead,
  fetchAutomationPreviewItems,
  type AutomationOccurrencesRead,
  fetchAutomationOccurrences,
  type CreateAutomationDefinitionOptions,
  createAutomationDefinition,
  type ValidateAutomationDraftOptions,
  validateAutomationDraft,
  type CreateAutomationPreviewOptions,
  createAutomationPreview,
  automationRejectionResult,
  type AutomationDefinitionAuthority,
  fetchAutomationFormAuthority,
  fetchAutomationEditProjection,
  fetchAutomationCopyCandidate,
  fetchAutomationCopyIntent,
  fetchAutomationRemovalIntent,
  reconcileAutomationPublicationFocused,
  fetchAutomationRemovalImpact,
  previewAutomationSchedule,
  createAutomationDefinitionFocused,
  saveAutomationDefinitionFocused,
  copyAutomationDefinitionFocused,
  setAutomationDefinitionEnabledFocused,
  removeAutomationDefinitionFocused,
} from "./automation-api";
export {
  automationSettingsUrl,
  type AutomationSettingsRead,
  type AutomationSettingsSave,
  type AutomationSettingsReconcile,
  fetchAutomationSettings,
  saveAutomationSettings,
  reconcileAutomationSettings,
} from "./automation-settings-api";
export {
  type AutomationRunOnceReadResult,
  admitAutomationRunOnce,
  fetchAutomationRunOnce,
  reconcileAutomationRunOnce,
  controlAutomationRunOnce,
} from "./automation-run-once-api";
export type { FetchLike } from "./api-request";
export type {
  OperationsFailure,
  OperationsRead,
  OperationsReadErrorCategory,
} from "./operations-read";
export {
  type NotificationDefinitionsRead,
  type NotificationDefinitionsQuery,
  fetchNotificationDefinitions,
  type NotificationDefinitionRead,
  fetchNotificationDefinition,
  type NotificationDefinitionDetailRead,
  fetchNotificationDefinitionDetail,
  type NotificationDeliveriesQuery,
  type NotificationDeliveriesRead,
  fetchNotificationDeliveries,
  type NotificationDeliveryDetailRead,
  fetchNotificationDeliveryDetail,
  type CreateWebhookDefinitionOptions,
  createWebhookDefinition,
  type SaveWebhookDefinitionOptions,
  saveWebhookDefinition,
  type CopyWebhookDefinitionOptions,
  webhookCopyId,
  copyWebhookDefinition,
  type SetWebhookDefinitionEnabledOptions,
  setWebhookDefinitionEnabled,
  type DeleteWebhookDefinitionOptions,
  deleteWebhookDefinition,
  type TestWebhookDefinitionOptions,
  testWebhookDefinition,
  type TestWebhookDefinitionFormOptions,
  testWebhookDefinitionForm,
  type RecoverDeliveryOptions,
  requeueDeadLetterDelivery,
  resolveStaleDelivery,
} from "./notification-api";
export type {
  ApiMutationFailureDetails as AutomationMutationFailureDetails,
  ApiMutationResult as AutomationMutationResult,
} from "./api-mutation";
export {
  fetchStorageEdit,
  type StorageSaveAuthority,
  fetchStorageAuthority,
  saveStorage,
  editStorage,
  type StorageLifecycleCommandOptions,
  copyStorage,
  type StorageFormSubmission,
  type StorageSubmissionReceipt,
  submitStorageForm,
  type StorageLifecycleSubmission,
  submitStorageLifecycle,
  readStorageFormSubmission,
  setStorageEnabled,
  removeStorage,
} from "./storage-configuration-api";
export {
  fetchStorageCheckRun,
  fetchStorageDetail,
  fetchStorageInventory,
  StorageManagementApiError,
  type StorageCheckRunOptions,
  type StorageInventoryQuery,
} from "./storage-management-api";

export { type RulesFailureDetails, type RulesRead } from "./rules-api-request";
export {
  type RulesPreviewKind,
  type RulesPreviewModel,
  runRulesPreview,
  type RulesAnalysisOutcome,
  type RulesAnalysisBlocker,
  type RulesAnalysisModel,
  runRulesObjectAnalysis,
  runRulesCompleteFlow,
} from "./rules-analysis-api";
export {
  type RecognitionConfigurationsQuery,
  fetchRecognitionConfigurations,
  fetchRecognitionConfiguration,
  fetchRecognitionEditor,
  submitRecognitionCommand,
  reconcileRecognitionCommand,
} from "./recognition-configuration-api";
export {
  RulesWorkspaceApiError,
  type RulesInventoryQuery,
  rulesInventoryPath,
  fetchRulesInventory,
  submitRulePolicyCommand,
  reconcileRulePolicyCommand,
  fetchRuleDisableImpact,
  fetchRuleFormAuthority,
  fetchRuleEdit,
  fetchRuleCopy,
  fetchRuleImpact,
  fetchRuleActiveAuthority,
  type RulesCommandResult,
  saveRuleObject,
  editRuleObject,
  setRuleObjectEnabled,
  removeRuleObject,
} from "./rules-workspace-api";
export type { ActiveAuthorityIdentity } from "../../entities/rules/rules-form";
export { isRulesObjectId } from "../../entities/rules/recognition-configuration";

export {
  fetchSystemStatus,
  type StorageFilesFailureKind,
  type StorageFilesFailure,
  type StorageFilesRead,
  type StorageFilesQueryOptions,
  storageFilesUrl,
  fetchStorageFiles,
  type MediaLibraryFilesFailureKind,
  type MediaLibraryFilesFailure,
  type MediaLibraryFilesRead,
  type MediaLibraryFilesQueryOptions,
  mediaLibraryFilesUrl,
  fetchMediaLibraryFiles,
  fetchMediaLibraryList,
} from "./library-browse-api";
export {
  type ResourceLibraryScanRule,
  type ResourceLibraryStabilityPolicy,
  type SaveResourceLibraryOptions,
  saveResourceLibrary,
  type LibraryEditProjection,
  fetchResourceLibraryEdit,
  editResourceLibrary,
  fetchResourceLibraryRemovalPreview,
  removeResourceLibrary,
  type SaveMediaLibraryOptions,
  saveMediaLibrary,
  fetchMediaLibraryEdit,
  editMediaLibrary,
  fetchMediaLibraryRemovalPreview,
  removeMediaLibrary,
} from "./library-configuration-api";

// ---------------------------------------------------------------------------
// Operations workspace API functions
// ---------------------------------------------------------------------------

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
  normalizeWorkerReadiness,
  normalizeWorkerList,
  type WorkerReadinessModel,
  type WorkerListModel,
} from "../../entities/operations/worker";
import {
  normalizeRunInventoryPage,
  normalizeRunOverview,
  RUN_STATUSES,
  type RunInventoryPage,
  type RunProblemType,
  type RunStatus,
  type RunSummary,
  type RunView,
} from "../../entities/operations/run";
import {
  normalizeRunProblemFilesPage,
  type RunProblemFilesPage,
} from "../../entities/operations/problem-files";
import {
  normalizeRunItemsPage,
  normalizeRunRecordsPage,
  normalizeRunItemEvidence,
  normalizeRunProblemItemsPage,
  normalizeRunExportPackage,
  type RunExportPackage,
  type RunItemEvidence,
  type RunItemsPage,
  type RunProblemItemsPage,
  type RunRecordsPage,
} from "../../entities/operations/run-detail";
import {
  normalizeLifecycleProjection,
  type LifecycleActionName,
  type LifecycleProjection,
} from "../../entities/operations/lifecycle";
import { OperationsApiError } from "./api-errors";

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
  token: string | null,
  options: TaskListQueryOptions = {},
  fetchImpl: FetchLike = fetch,
): Promise<OperationsRead<TaskListPage>> {
  let response: Response;
  try {
    response = await fetchImpl(taskListUrl(options), {
      method: "GET",
      headers: operationsHeaders(token),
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
  token: string | null,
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
      headers: operationsHeaders(token),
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
  token: string | null,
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
      headers: operationsMutationHeaders(token),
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

// --- Worker readiness ---

export async function fetchWorkerReadiness(
  token: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<WorkerReadinessModel> {
  let response: Response;
  try {
    response = await fetchImpl("/api/operations/workers/readiness", {
      method: "GET",
      headers: operationsHeaders(token),
    });
  } catch {
    throw new OperationsApiError("unavailable");
  }
  if (response.status === 401) {
    throw new OperationsApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new OperationsApiError("forbidden");
  }
  if (response.status >= 500) {
    throw new OperationsApiError("unavailable");
  }
  if (!response.ok) {
    throw new OperationsApiError("rejected");
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return normalizeWorkerReadiness(payload);
  } catch {
    throw new OperationsApiError("malformed");
  }
}

// --- Unified run inventory (Slice 42 RO-1/RO-2) ---

export interface RunInventoryQueryOptions {
  readonly status?: RunStatus | null;
  readonly command?: string | null;
  readonly q?: string | null;
  readonly from?: string | null;
  readonly to?: string | null;
  /** Exact bounded historical source scope; cursor-bound with all filters. */
  readonly source?: string | null;
  /** Submit the overlapping attention facet (`attention=true`); a null or
   * absent value reads the unfiltered population. */
  readonly attention?: boolean | null;
  /** One of the nine sibling views; null/absent reads the full population. */
  readonly view?: RunView | null;
  /** One cross-Task recovery problem type; null/absent applies no problem
   * filter beyond the selected view's own predicate. */
  readonly problem?: RunProblemType | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export function runInventoryUrl(options: RunInventoryQueryOptions): string {
  const params = new URLSearchParams();
  if (options.status) params.set("status", options.status);
  if (options.command) params.set("command", options.command);
  if (options.q) params.set("q", options.q);
  if (options.from) params.set("from", options.from);
  if (options.to) params.set("to", options.to);
  if (options.source) params.set("source", options.source);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.cursor) params.set("cursor", options.cursor);
  // The facet is a boolean server parameter: only `attention=true` restricts
  // the population, so an unfiltered read keeps its exact original URL.
  if (options.attention) params.set("attention", "true");
  if (options.view) params.set("view", options.view);
  if (options.problem) params.set("problem", options.problem);
  const qs = params.toString();
  return `/api/operations/runs${qs ? `?${qs}` : ""}`;
}

export type RunInventoryRead =
  | { readonly ok: true; readonly model: RunInventoryPage }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchRunInventory(
  token: string | null,
  options: RunInventoryQueryOptions = {},
  fetchImpl: FetchLike = fetch,
): Promise<RunInventoryRead> {
  let response: Response;
  try {
    response = await fetchImpl(runInventoryUrl(options), {
      method: "GET",
      headers: operationsHeaders(token),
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
    return { ok: true, model: normalizeRunInventoryPage(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

// --- Aggregate Attention problem files (Slice 59 / V2-OPS-022) ---

export interface RunProblemFilesQueryOptions {
  /** One of the four current problem types, or null for all problems. */
  readonly problem?: RunProblemType | null;
  readonly from?: string | null;
  readonly to?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export function runProblemFilesUrl(
  options: RunProblemFilesQueryOptions = {},
): string {
  const params = new URLSearchParams();
  if (options.problem) params.set("problem", options.problem);
  if (options.from) params.set("from", options.from);
  if (options.to) params.set("to", options.to);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.cursor) params.set("cursor", options.cursor);
  const qs = params.toString();
  return `/api/operations/problem-items${qs ? `?${qs}` : ""}`;
}

export type RunProblemFilesRead = OperationsRead<RunProblemFilesPage>;

export async function fetchRunProblemFiles(
  token: string | null,
  options: RunProblemFilesQueryOptions = {},
  fetchImpl: FetchLike = fetch,
): Promise<RunProblemFilesRead> {
  let response: Response;
  try {
    response = await fetchImpl(runProblemFilesUrl(options), {
      method: "GET",
      headers: operationsHeaders(token),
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
    return { ok: true, model: normalizeRunProblemFilesPage(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export type RunOverviewRead =
  | { readonly ok: true; readonly model: RunSummary }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchRunOverview(
  token: string | null,
  runId: string,
  fetchImpl: FetchLike = fetch,
): Promise<RunOverviewRead> {
  if (!isSafeIdentifier(runId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/runs/${encodeURIComponent(runId)}`,
      { method: "GET", headers: operationsHeaders(token) },
    );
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
    return { ok: true, model: normalizeRunOverview(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

// --- Selected-run detail reads (Slice 42 RO-3) ---

export interface RunItemsQueryOptions {
  readonly runId: string;
  /** One modelled disposition filter, or null for the whole population. */
  readonly status?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface RunRecordsQueryOptions {
  readonly runId: string;
  /** One modelled record-kind filter, or null for the whole stream. */
  readonly kind?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

function runDetailBase(runId: string): string {
  return `/api/operations/runs/${encodeURIComponent(runId)}`;
}

export function runItemsUrl(options: RunItemsQueryOptions): string {
  const params = new URLSearchParams();
  if (options.status) params.set("status", options.status);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.cursor) params.set("cursor", options.cursor);
  const qs = params.toString();
  return `${runDetailBase(options.runId)}/items${qs ? `?${qs}` : ""}`;
}

export function runRecordsUrl(options: RunRecordsQueryOptions): string {
  const params = new URLSearchParams();
  if (options.kind) params.set("kind", options.kind);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.cursor) params.set("cursor", options.cursor);
  const qs = params.toString();
  return `${runDetailBase(options.runId)}/records${qs ? `?${qs}` : ""}`;
}

export function runItemEvidenceUrl(runId: string, itemId: string): string {
  return `${runDetailBase(runId)}/items/${encodeURIComponent(itemId)}`;
}

/**
 * One problem-type file page of a recovery list entry (Slice 45 RO-3).
 *
 * The problem type is a closed backend token; the page is server-filtered and
 * server-paged on the same durable predicate the recovery list uses.
 */
export interface RunProblemItemsQueryOptions {
  readonly runId: string;
  readonly problem: RunProblemType;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export function runProblemItemsUrl(
  options: RunProblemItemsQueryOptions,
): string {
  const params = new URLSearchParams();
  params.set("problem", options.problem);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.cursor) params.set("cursor", options.cursor);
  return `${runDetailBase(options.runId)}/problem-items?${params.toString()}`;
}

export function runExportUrl(runId: string, limit: number): string {
  return `${runDetailBase(runId)}/export?limit=${String(limit)}`;
}

/** One generic bounded parse of a selected-run detail sub-resource response. */
async function parseRunDetailResponse<T>(
  response: Response,
  normalize: (payload: unknown) => T,
): Promise<OperationsRead<T>> {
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
    return { ok: true, model: normalize(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export type RunItemsRead = OperationsRead<RunItemsPage>;

export type RunProblemItemsRead = OperationsRead<RunProblemItemsPage>;

export async function fetchRunProblemItems(
  token: string | null,
  options: RunProblemItemsQueryOptions,
  fetchImpl: FetchLike = fetch,
): Promise<RunProblemItemsRead> {
  if (!isSafeIdentifier(options.runId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(runProblemItemsUrl(options), {
      method: "GET",
      headers: operationsHeaders(token),
    });
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  return parseRunDetailResponse(response, normalizeRunProblemItemsPage);
}

export async function fetchRunItems(
  token: string | null,
  options: RunItemsQueryOptions,
  fetchImpl: FetchLike = fetch,
): Promise<RunItemsRead> {
  if (!isSafeIdentifier(options.runId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(runItemsUrl(options), {
      method: "GET",
      headers: operationsHeaders(token),
    });
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  return parseRunDetailResponse(response, normalizeRunItemsPage);
}

export type RunRecordsRead = OperationsRead<RunRecordsPage>;

export async function fetchRunRecords(
  token: string | null,
  options: RunRecordsQueryOptions,
  fetchImpl: FetchLike = fetch,
): Promise<RunRecordsRead> {
  if (!isSafeIdentifier(options.runId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(runRecordsUrl(options), {
      method: "GET",
      headers: operationsHeaders(token),
    });
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  return parseRunDetailResponse(response, normalizeRunRecordsPage);
}

export type RunItemEvidenceRead = OperationsRead<RunItemEvidence>;

export async function fetchRunItemEvidence(
  token: string | null,
  runId: string,
  itemId: string,
  fetchImpl: FetchLike = fetch,
): Promise<RunItemEvidenceRead> {
  if (!isSafeIdentifier(runId) || !isSafeIdentifier(itemId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(runItemEvidenceUrl(runId, itemId), {
      method: "GET",
      headers: operationsHeaders(token),
    });
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  return parseRunDetailResponse(response, normalizeRunItemEvidence);
}

export async function fetchTaskItemRecovery(
  token: string | null,
  taskId: string,
  itemId: string,
  fetchImpl: FetchLike = fetch,
): Promise<OperationsRead<TaskItemRecoveryModel>> {
  if (!isSafeIdentifier(taskId) || !isSafeIdentifier(itemId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/tasks/${encodeURIComponent(taskId)}/items/${encodeURIComponent(itemId)}/recovery`,
      { method: "GET", headers: operationsHeaders(token) },
    );
  } catch {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  return parseRunDetailResponse(response, normalizeTaskItemRecovery);
}

export interface AuthenticatedPrincipalModel {
  readonly principalId: string;
}

/** Read the principal identity confirmed by the current backend token. */
export async function fetchAuthenticatedPrincipal(
  token: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<AuthenticatedPrincipalModel> {
  if (token === null) throw new OperationsApiError("unauthorized");
  let response: Response;
  try {
    response = await fetchImpl("/api/auth/principal", {
      method: "GET",
      headers: operationsHeaders(token),
    });
  } catch {
    throw new OperationsApiError("unavailable");
  }
  const result = await parseRunDetailResponse(response, (payload) => {
    if (
      typeof payload !== "object" ||
      payload === null ||
      Array.isArray(payload)
    ) {
      throw new Error("authenticated principal response is malformed");
    }
    const principalId = (payload as Record<string, unknown>)["principal_id"];
    const validatedPrincipalId = normalizePrincipalId(principalId);
    return { principalId: validatedPrincipalId };
  });
  if (!result.ok) {
    throw new OperationsApiError(
      result.failure.kind === "unavailable" ? "unavailable" : "rejected",
    );
  }
  return result.model;
}

/**
 * The run-scoped result package download read.  The backend's bounded error
 * code travels with the failure so the UI can distinguish "no linked Task
 * yet" (409) from a rejected limit (422) or an unavailable export (503)
 * instead of offering an empty download.
 */
export type RunExportRead =
  | {
      readonly ok: true;
      readonly model: RunExportPackage;
      /** The validated raw package exactly as received, kept for the
       * browser-side file download (the normalized model alone would drop
       * the result rows the file must contain). */
      readonly payload: unknown;
    }
  | {
      readonly ok: false;
      readonly failure: OperationsFailure;
      readonly code: string | null;
    };

const EXPORT_CODE_TOKEN = /^[a-z][a-z0-9_]{0,47}$/;

async function exportErrorCode(response: Response): Promise<string | null> {
  try {
    const payload = (await response.json()) as { error?: { code?: unknown } };
    const code = payload?.error?.code;
    return typeof code === "string" && EXPORT_CODE_TOKEN.test(code)
      ? code
      : null;
  } catch {
    return null;
  }
}

export async function fetchRunExportPackage(
  token: string | null,
  runId: string,
  limit = 100,
  fetchImpl: FetchLike = fetch,
): Promise<RunExportRead> {
  if (!isSafeIdentifier(runId)) {
    return {
      ok: false,
      failure: operationsFailure("not_found"),
      code: null,
    };
  }
  let response: Response;
  try {
    response = await fetchImpl(runExportUrl(runId, limit), {
      method: "GET",
      headers: operationsHeaders(token),
    });
  } catch {
    return {
      ok: false,
      failure: operationsFailure("unavailable"),
      code: null,
    };
  }
  if (response.status === 401) {
    throw new OperationsApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new OperationsApiError("forbidden");
  }
  if (response.status >= 500) {
    return {
      ok: false,
      failure: operationsFailure("unavailable"),
      code: await exportErrorCode(response),
    };
  }
  if (!response.ok) {
    return {
      ok: false,
      failure: operationsFailure(
        response.status === 404 ? "not_found" : "rejected",
      ),
      code: await exportErrorCode(response),
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return { ok: true, model: normalizeRunExportPackage(payload), payload };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

/** The bounded run-inventory status filter values the backend accepts. */
export const RUN_FILTER_VALUES = {
  statuses: RUN_STATUSES,
} as const;

// --- Worker list ---

export async function fetchWorkerList(
  token: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<WorkerListModel> {
  let response: Response;
  try {
    response = await fetchImpl("/api/operations/workers", {
      method: "GET",
      headers: operationsHeaders(token),
    });
  } catch {
    throw new OperationsApiError("unavailable");
  }
  if (response.status === 401) {
    throw new OperationsApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new OperationsApiError("forbidden");
  }
  if (response.status >= 500) {
    throw new OperationsApiError("unavailable");
  }
  if (!response.ok) {
    throw new OperationsApiError("rejected");
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return normalizeWorkerList(payload);
  } catch {
    throw new OperationsApiError("malformed");
  }
}

// ---------------------------------------------------------------------------
// Manual Scan / Preview API functions
// ---------------------------------------------------------------------------

import {
  normalizeOrganizeAdmissionOutcome,
  normalizeOrganizeExecution,
  normalizeOrganizeExecutionList,
  normalizeOrganizeIntent,
  normalizeOrganizePreview,
  type OrganizeAdmissionOutcomeModel,
  type OrganizeExecutionListPage,
  type OrganizeExecutionModel,
  type OrganizeIntentModel,
  type OrganizePreviewModel,
} from "../../entities/operations/organize";
import {
  normalizeOrganizeDiscovery,
  type OrganizeDiscoveryModel,
  type OrganizeDiscoveryScope,
} from "../../entities/operations/discovery";
import {
  normalizeBoundedText,
  readRecord,
} from "../../entities/shared/normalize";
import { normalizePrincipalId } from "../auth/principal-identity";

// ---------------------------------------------------------------------------
// Manual Organize: durable intent, exact Preview, one Execute action, outcome
// ---------------------------------------------------------------------------

/**
 * Bounded mutation outcome. Every mutation in this journey returns the exact
 * status and the backend `error.code` so the page can render a truthful
 * recovery action; nothing is retried automatically.
 */
export type OrganizeMutationResult<T> =
  | { readonly ok: true; readonly status: number; readonly model: T }
  | { readonly ok: false; readonly status: number; readonly code: string };

async function readErrorCode(response: Response): Promise<string> {
  try {
    const body = (await response.clone().json()) as {
      error?: { code?: unknown };
    };
    const code = body?.error?.code;
    return typeof code === "string" && code.length > 0
      ? code
      : "request_rejected";
  } catch {
    return "request_rejected";
  }
}

async function submitOrganizeMutation<T>(
  token: string | null,
  url: string,
  body: Record<string, unknown>,
  normalize: (payload: unknown) => T,
  fetchImpl: FetchLike,
): Promise<OrganizeMutationResult<T>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: operationsMutationHeaders(token),
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0, code: "transport_unavailable" };
  }
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      code: await readErrorCode(response),
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
  try {
    return { ok: true, status: response.status, model: normalize(payload) };
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
}

export interface RecoveryCommandAck {
  readonly identity: string;
  readonly sideEffects: "none";
  readonly nextAction: string;
  /**
   * True when the continuation runs on the same admitted Task (its own linked
   * analysis) instead of a legacy recovery Job.  The identity is then that
   * analysis' durable preparation, never a Job or child Task.
   */
  readonly nativeAnalysis: boolean;
}

function normalizeRecoveryCommandAck(payload: unknown): RecoveryCommandAck {
  const source = readRecord(payload, "recoveryCommand");
  if (source["sideEffects"] !== "none") {
    throw new Error("recovery command side effects did not match the contract");
  }
  // A Task-engine continuation names the same Task's durable analysis as its
  // identity.  A Files Task names its linked discovery; an automatic Task
  // (Scheduler due / Run once / remote or direct organize) names the same Task
  // and TaskItem its zero-mutation analysis re-entered.  Neither publishes a
  // Job or a child Task, so the caller must not be given a fabricated
  // continuation identity.  The two current answers are exact: an Ignore
  // admission returns `requestId`, and a Continue returns `nativeAnalysis`.
  const nativeAnalysis = source["nativeAnalysis"];
  const nativeIdentitySource =
    typeof nativeAnalysis === "object" &&
    nativeAnalysis !== null &&
    !Array.isArray(nativeAnalysis)
      ? (nativeAnalysis as Record<string, unknown>)
      : undefined;
  const nativeIdentity =
    typeof nativeIdentitySource?.["discoveryId"] === "string" &&
    nativeIdentitySource["discoveryId"]
      ? nativeIdentitySource["discoveryId"]
      : typeof nativeIdentitySource?.["taskId"] === "string"
        ? nativeIdentitySource["taskId"]
        : undefined;
  const identity = source["requestId"] ?? nativeIdentity;
  return {
    identity: normalizeBoundedText(identity, "recovery identity"),
    sideEffects: "none",
    nextAction: normalizeBoundedText(
      source["next_action"] ?? source["nextAction"],
      "next_action",
    ),
    nativeAnalysis: nativeIdentity !== undefined,
  };
}

function taskItemRecoveryBase(taskId: string, itemId: string): string {
  return `/api/tasks/${encodeURIComponent(taskId)}/items/${encodeURIComponent(itemId)}/recovery`;
}

export async function submitTaskItemRecoveryDecision(
  token: string | null,
  taskId: string,
  itemId: string,
  body: Record<string, unknown>,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<TaskItemRecoveryModel>> {
  if (!isSafeIdentifier(taskId) || !isSafeIdentifier(itemId)) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  return submitOrganizeMutation(
    token,
    `${taskItemRecoveryBase(taskId, itemId)}/decision`,
    body,
    normalizeTaskItemRecovery,
    fetchImpl,
  );
}

export async function searchTaskItemMetadata(
  token: string | null,
  taskId: string,
  itemId: string,
  body: {
    readonly expectedCheckpointVersion: string;
    readonly query: string;
    readonly mediaType: string;
    /**
     * The operator's current year input: an integer for a bounded search,
     * `null` for an explicitly cleared year. The same value the saved
     * correction decision later analyzes with, so one search cannot silently
     * fall back to the parsed original year.
     */
    readonly year: number | null;
  },
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<MetadataSearchModel>> {
  if (!isSafeIdentifier(taskId) || !isSafeIdentifier(itemId)) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  return submitOrganizeMutation(
    token,
    `${taskItemRecoveryBase(taskId, itemId)}/metadata-search`,
    body,
    normalizeMetadataSearch,
    fetchImpl,
  );
}

export async function ignoreTaskItemReview(
  token: string | null,
  taskId: string,
  itemId: string,
  body: { readonly expectedCheckpointVersion: string; readonly note?: string },
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<RecoveryCommandAck>> {
  if (!isSafeIdentifier(taskId) || !isSafeIdentifier(itemId)) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  return submitOrganizeMutation(
    token,
    taskItemRecoveryBase(taskId, itemId),
    { actionId: "ignore", ...body },
    normalizeRecoveryCommandAck,
    fetchImpl,
  );
}

export async function continueTaskItemAnalysis(
  token: string | null,
  taskId: string,
  itemId: string,
  expectedCheckpointVersion: string,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<RecoveryCommandAck>> {
  if (!isSafeIdentifier(taskId) || !isSafeIdentifier(itemId)) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  return submitOrganizeMutation(
    token,
    `${taskItemRecoveryBase(taskId, itemId)}/continue`,
    { expectedCheckpointVersion },
    normalizeRecoveryCommandAck,
    fetchImpl,
  );
}

/**
 * Publish one non-authorizing plan summary of a recovery source item.
 *
 * This is a read/prepare action: it creates no execution authority and
 * performs no Storage mutation.  The operator still has to explicitly confirm
 * a ready subset through the current Execute action.
 */
export async function prepareTaskItemRecoverySummary(
  token: string | null,
  taskId: string,
  itemId: string,
  expectedCheckpointVersion: string,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<ManualRecoveryPreparationModel>> {
  if (!isSafeIdentifier(taskId) || !isSafeIdentifier(itemId)) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  return submitOrganizeMutation(
    token,
    `${taskItemRecoveryBase(taskId, itemId)}/prepare-summary`,
    { expectedCheckpointVersion },
    normalizeManualRecoveryPreparation,
    fetchImpl,
  );
}

export interface SubmitOrganizeIntentOptions {
  readonly scopeKind: "file" | "resourceLibrary";
  readonly fileId?: string | null;
  readonly resourceLibraryId?: string | null;
  /** Current FileIndex identities for a ResourceLibrary-scoped selection. */
  readonly itemIds?: readonly string[] | null;
}

export async function submitOrganizeIntent(
  token: string | null,
  options: SubmitOrganizeIntentOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<OrganizeIntentModel>> {
  const body: Record<string, unknown> = { scopeKind: options.scopeKind };
  if (options.fileId) {
    body.fileId = options.fileId;
  }
  if (options.resourceLibraryId) {
    body.resourceLibraryId = options.resourceLibraryId;
  }
  if (options.itemIds && options.itemIds.length > 0) {
    body.itemIds = [...options.itemIds];
  }
  return submitOrganizeMutation(
    token,
    "/api/operations/organize/intents",
    body,
    normalizeOrganizeIntent,
    fetchImpl,
  );
}

export type OrganizeIntentRead =
  | { readonly ok: true; readonly model: OrganizeIntentModel }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchOrganizeIntent(
  token: string | null,
  intentId: string,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeIntentRead> {
  if (!isSafeIdentifier(intentId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/intents/${encodeURIComponent(intentId)}`,
      { method: "GET", headers: operationsHeaders(token) },
    );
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
    return { ok: true, model: normalizeOrganizeIntent(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export interface UpdateOrganizeChoiceOptions {
  readonly intentId: string;
  readonly itemId: string;
  readonly expectedVersion: number;
  readonly expectedItemVersion: number;
  readonly recognitionTypeId?: string;
  readonly namingPolicyId?: string;
  readonly classificationPolicyId?: string;
  readonly organizePolicyId?: string;
  /**
   * The pinned metadata identity already carried by the intent item.  The
   * backend validates it against durable source-linked evidence; it is not a
   * free-form provider payload.
   */
  readonly metadata?: {
    readonly provider: string | null;
    readonly providerId: string | null;
    readonly mediaType: string | null;
    readonly title: string | null;
    readonly year: number | null;
  } | null;
}

export async function updateOrganizeChoice(
  token: string | null,
  options: UpdateOrganizeChoiceOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<OrganizeIntentModel>> {
  if (
    !isSafeIdentifier(options.intentId) ||
    !isSafeIdentifier(options.itemId)
  ) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  const body: Record<string, unknown> = {
    expectedVersion: options.expectedVersion,
    expectedItemVersion: options.expectedItemVersion,
  };
  for (const field of [
    "recognitionTypeId",
    "namingPolicyId",
    "classificationPolicyId",
    "organizePolicyId",
  ] as const) {
    const value = options[field];
    if (value !== undefined) {
      body[field] = value;
    }
  }
  if (options.metadata !== undefined) {
    body["metadata"] =
      options.metadata === null
        ? null
        : {
            provider: options.metadata.provider,
            providerId: options.metadata.providerId,
            mediaType: options.metadata.mediaType,
            title: options.metadata.title,
            year: options.metadata.year,
          };
  }
  return submitOrganizeMutation(
    token,
    `/api/operations/organize/intents/${encodeURIComponent(options.intentId)}/items/${encodeURIComponent(options.itemId)}/choice`,
    body,
    normalizeOrganizeIntent,
    fetchImpl,
  );
}

export interface SubmitOrganizePreviewOptions {
  readonly intentId: string;
  readonly expectedVersion: number;
}

/**
 * Request the durable organize analysis of one intent's own organize run.
 *
 * The request only records one versioned durable stage: the resident Worker
 * runs the complete zero-mutation analysis and links the exact plan on the
 * same run.  The response is the refreshed durable intent document, whose
 * `analysis` projection carries the real stage and whose `latestPlan` names
 * the plan once the Worker has linked it.
 */
export async function submitOrganizePreview(
  token: string | null,
  options: SubmitOrganizePreviewOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<OrganizeIntentModel>> {
  if (!isSafeIdentifier(options.intentId)) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  return submitOrganizeMutation(
    token,
    `/api/operations/organize/intents/${encodeURIComponent(options.intentId)}/previews`,
    { expectedVersion: options.expectedVersion },
    normalizeOrganizeIntent,
    fetchImpl,
  );
}

export type OrganizePreviewRead =
  | { readonly ok: true; readonly model: OrganizePreviewModel }
  | { readonly ok: false; readonly failure: OperationsFailure };

export async function fetchOrganizePreviewDetail(
  token: string | null,
  previewId: string,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizePreviewRead> {
  if (!isSafeIdentifier(previewId)) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/previews/${encodeURIComponent(previewId)}`,
      { method: "GET", headers: operationsHeaders(token) },
    );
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
    return { ok: true, model: normalizeOrganizePreview(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export interface ExecuteOrganizePreviewOptions {
  readonly previewId: string;
  readonly itemIds: readonly string[];
  readonly expectedIntentVersion: number;
  readonly allowOverwrite?: boolean;
  readonly allowSourceCleanup?: boolean;
  /**
   * The exact Task-owned plan summary this confirmation reviewed.
   *
   * A recovery confirmation names the durable preparation so admission can
   * preserve the actor, checkpoint and preparation-to-execution link.  A normal
   * intent Execute leaves it unset.
   */
  readonly preparationId?: string | null;
}

/**
 * The one meaningful Web Execute action.
 *
 * The browser sends only the reviewed selection, its optimistic intent
 * version, the explicit confirmation and the destructive choices the operator
 * actually made. Everything else (short-lived one-shot authority, digests,
 * tokens and plans) stays on the server.
 */
export async function executeOrganizePreview(
  token: string | null,
  options: ExecuteOrganizePreviewOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeMutationResult<OrganizeExecutionModel>> {
  if (
    !isSafeIdentifier(options.previewId) ||
    (options.preparationId != null && !isSafeIdentifier(options.preparationId))
  ) {
    return { ok: false, status: 0, code: "invalid_request" };
  }
  const body: Record<string, unknown> = {
    confirmation: true,
    itemIds: [...options.itemIds],
    expectedIntentVersion: options.expectedIntentVersion,
    // Keep both effect decisions explicit in the bounded request. `false` is
    // meaningful evidence that this exact selection did not request that
    // authority; omission would make it impossible for a caller/test to prove
    // the submitted selection was not broader than the reviewed effects.
    allowOverwrite: options.allowOverwrite === true,
    allowSourceCleanup: options.allowSourceCleanup === true,
  };
  if (options.preparationId != null) {
    body.preparationId = options.preparationId;
  }
  return submitOrganizeMutation(
    token,
    `/api/operations/organize/previews/${encodeURIComponent(options.previewId)}/execute`,
    body,
    normalizeOrganizeExecution,
    fetchImpl,
  );
}

export interface OrganizeAdmissionReconciliationOptions {
  readonly previewId: string;
  readonly itemIds: readonly string[];
  readonly expectedIntentVersion: number;
  readonly allowOverwrite: boolean;
  readonly allowSourceCleanup: boolean;
}

export type OrganizeAdmissionOutcomeRead =
  | { readonly ok: true; readonly model: OrganizeAdmissionOutcomeModel }
  | { readonly ok: false; readonly failure: OperationsFailure };

/**
 * The one bounded admission-outcome reconciliation read for a submitted
 * Execute whose response was lost, malformed or never arrived.
 *
 * The browser re-submits only the reviewed selection it already submitted
 * (never authority material), and the server answers strictly from durable
 * admission records bound to the reading principal. This read admits no work,
 * mints or reissues no authority and never replays a mutation: it exists so a
 * transport failure is never answered with an unproven "nothing was
 * submitted" claim or an automatic second Execute.
 */
export async function fetchOrganizeAdmissionOutcome(
  token: string | null,
  options: OrganizeAdmissionReconciliationOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeAdmissionOutcomeRead> {
  if (
    !isSafeIdentifier(options.previewId) ||
    options.itemIds.length === 0 ||
    options.itemIds.length > 100 ||
    options.itemIds.some((itemId) => !isSafeIdentifier(itemId)) ||
    !Number.isInteger(options.expectedIntentVersion) ||
    options.expectedIntentVersion < 1
  ) {
    return { ok: false, failure: operationsFailure("rejected") };
  }
  const params = new URLSearchParams();
  params.set("itemIds", [...options.itemIds].join(","));
  params.set("expectedIntentVersion", String(options.expectedIntentVersion));
  params.set("allowOverwrite", options.allowOverwrite ? "true" : "false");
  params.set(
    "allowSourceCleanup",
    options.allowSourceCleanup ? "true" : "false",
  );
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/previews/${encodeURIComponent(
        options.previewId,
      )}/admission?${params.toString()}`,
      { method: "GET", headers: operationsHeaders(token) },
    );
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
    return { ok: true, model: normalizeOrganizeAdmissionOutcome(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export interface OrganizeExecutionListQueryOptions {
  readonly previewId?: string | null;
  readonly intentId?: string | null;
  readonly limit?: number;
}

export async function fetchOrganizeExecutions(
  token: string | null,
  options: OrganizeExecutionListQueryOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OperationsRead<OrganizeExecutionListPage>> {
  const params = new URLSearchParams();
  if (options.previewId) {
    params.set("previewId", options.previewId);
  }
  if (options.intentId) {
    params.set("intentId", options.intentId);
  }
  if (options.limit !== undefined) {
    params.set("limit", String(options.limit));
  }
  if (params.toString().length === 0) {
    return { ok: false, failure: operationsFailure("rejected") };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/executions?${params.toString()}`,
      { method: "GET", headers: operationsHeaders(token) },
    );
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
    return { ok: true, model: normalizeOrganizeExecutionList(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

export interface FilesOrganizeAdmissionOptions {
  readonly resourceLibraryId: string;
  readonly paths: readonly string[];
  /**
   * The caller's own identity for this exact admission request.  The backend
   * resolves the immutable Active pin at admission time, so this value — not a
   * rendered pin — is the proof a lost response reconciles against.  Omitted
   * when the runtime has no cryptographic random source.
   */
  readonly requestId?: string;
  /**
   * Whether this admission is a full same-page preparation (RO-2): after the
   * bounded walk the resident Worker freezes the reviewed sources and links
   * one exact zero-mutation plan summary.  Omitted (false) keeps the explicit
   * Finalize discovery contract.
   */
  readonly autoPrepare?: boolean;
}

export type FilesDiscoveryAdmissionResult =
  | {
      readonly ok: true;
      readonly discoveryId: string;
      readonly scopeCount: number;
      /** The admission request identity the backend durably recorded. */
      readonly admissionRequestId: string | null;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly nextAction: string | null;
      /**
       * The backend's bounded refusal reason from `error.details.reason`, when
       * it published one.  A refusal of a whole selection (nothing was
       * admissible) is explained by its own reason instead of the generic code
       * copy: a directory-rule or depth refusal is not a temporary/download or
       * extension exclusion.
       */
      readonly reason?: string | null;
    };

/**
 * Admit one bounded folder/mixed selection as a durable discovery (Slice 44
 * RO-6).  The browser submits only the ResourceLibrary identity and exact
 * ResourceLibrary-relative folder/file paths; the backend resolves real entry
 * types, the pinned immutable Active revision and every concrete budget, and
 * returns promptly.  No directory is enumerated and nothing is mutated here.
 */
export async function submitFilesDiscovery(
  token: string | null,
  options: FilesOrganizeAdmissionOptions,
  fetchImpl: FetchLike = fetch,
): Promise<FilesDiscoveryAdmissionResult> {
  if (
    options.resourceLibraryId.trim().length === 0 ||
    options.paths.length === 0
  ) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      nextAction: null,
    };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/resource-libraries/${encodeURIComponent(options.resourceLibraryId)}/files/discoveries`,
      {
        method: "POST",
        headers: {
          ...operationsMutationHeaders(token),
        },
        body: JSON.stringify({
          paths: [...options.paths],
          ...(options.autoPrepare === true ? { autoPrepare: true } : {}),
          ...(options.requestId === undefined
            ? {}
            : { requestId: options.requestId }),
        }),
      },
    );
  } catch {
    return {
      ok: false,
      status: 0,
      code: "transport_unavailable",
      nextAction: null,
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
  if (!response.ok) {
    const record = readRecord(payload, "discoveryError");
    const error = readRecord(record["error"], "discoveryError.error");
    const detailRecord = error["details"];
    const reason =
      detailRecord !== null && typeof detailRecord === "object"
        ? (detailRecord as Record<string, unknown>)["reason"]
        : null;
    return {
      ok: false,
      status: response.status,
      code:
        typeof error["code"] === "string"
          ? error["code"]
          : "discovery_rejected",
      nextAction:
        typeof error["nextAction"] === "string" ? error["nextAction"] : null,
      reason: typeof reason === "string" && reason.length > 0 ? reason : null,
    };
  }
  const record = readRecord(payload, "discovery");
  const discoveryId = record["discoveryId"];
  if (typeof discoveryId !== "string" || discoveryId.length === 0) {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
  const selection = readRecord(record["selection"], "discovery.selection");
  const echoed = record["admissionRequestId"];
  return {
    ok: true,
    discoveryId,
    scopeCount:
      typeof selection["scopeCount"] === "number" ? selection["scopeCount"] : 0,
    admissionRequestId: typeof echoed === "string" ? echoed : null,
  };
}

export type OrganizeDiscoveryReadResult =
  | { readonly ok: true; readonly model: OrganizeDiscoveryModel }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly nextAction: string | null;
    };

export interface OrganizeDiscoveryListResult {
  readonly ok: boolean;
  readonly status: number;
  readonly code: string | null;
  readonly items: readonly OrganizeDiscoveryModel[];
}

/**
 * Read this principal's bounded recent discovery list.
 *
 * The unknown-admission reconciliation uses this read: when a discovery
 * admission response was lost, the durable record is located here instead of
 * being re-admitted, so no duplicate walk is created.
 */
export async function fetchOrganizeDiscoveries(
  token: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeDiscoveryListResult> {
  let response: Response;
  try {
    response = await fetchImpl("/api/operations/organize/discoveries", {
      headers: { ...operationsHeaders(token) },
    });
  } catch {
    return { ok: false, status: 0, code: "transport_unavailable", items: [] };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      items: [],
    };
  }
  if (!response.ok) {
    const failure = discoveryErrorResult(response.status, payload);
    return {
      ok: false,
      status: response.status,
      code: failure.code,
      items: [],
    };
  }
  try {
    const record = readRecord(payload, "discoveryList");
    const items = record["items"];
    if (!Array.isArray(items)) {
      return {
        ok: false,
        status: response.status,
        code: "malformed_response",
        items: [],
      };
    }
    return {
      ok: true,
      status: response.status,
      code: null,
      items: items.map((item) => normalizeOrganizeDiscovery(item)),
    };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      items: [],
    };
  }
}

/** One durable Files organizing-work row (identity and real stage only). */
export interface FilesOrganizeWorkItem {
  readonly discoveryId: string;
  readonly resourceLibraryId: string;
  /** The real durable organizing Task this selection admitted, or `null`. */
  readonly organizeTaskId: string | null;
  readonly intentId: string | null;
  readonly previewId: string | null;
  readonly status: string;
  readonly phase: string;
  readonly autoPrepare: boolean;
  readonly prepared: boolean;
  readonly scopeCount: number;
  readonly scopes: readonly OrganizeDiscoveryScope[];
  readonly selection: OrganizeDiscoveryModel["selection"];
  readonly admissionRequestId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly nextAction: string;
  readonly failure: string | null;
}

export interface FilesOrganizeWorkResult {
  readonly ok: boolean;
  readonly status: number;
  readonly code: string | null;
  readonly items: readonly FilesOrganizeWorkItem[];
  readonly nextBefore: string | null;
}

/**
 * Read this principal's durable organizing work for one ResourceLibrary.
 *
 * This is the Files page's own readback after the Task Center discovery section
 * was removed: it reopens several known runs after a reload, a re-login or a
 * service restart, and `requestId` proves the exact admission a lost response
 * created.  Nothing here creates, resumes or re-submits work.
 */
export async function fetchFilesOrganizeWork(
  token: string | null,
  options: {
    readonly resourceLibraryId: string;
    readonly requestId?: string;
    readonly before?: string;
    readonly limit?: number;
  },
  fetchImpl: FetchLike = fetch,
): Promise<FilesOrganizeWorkResult> {
  const query = new URLSearchParams();
  if (options.requestId !== undefined)
    query.set("requestId", options.requestId);
  if (options.before !== undefined) query.set("before", options.before);
  if (options.limit !== undefined) query.set("limit", String(options.limit));
  const suffix = query.toString();
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/resource-libraries/${encodeURIComponent(options.resourceLibraryId)}/files/organize-work${
        suffix === "" ? "" : `?${suffix}`
      }`,
      { headers: { ...operationsHeaders(token) } },
    );
  } catch {
    return {
      ok: false,
      status: 0,
      code: "transport_unavailable",
      items: [],
      nextBefore: null,
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      items: [],
      nextBefore: null,
    };
  }
  if (!response.ok) {
    const failure = discoveryErrorResult(response.status, payload);
    return {
      ok: false,
      status: response.status,
      code: failure.code,
      items: [],
      nextBefore: null,
    };
  }
  try {
    const record = readRecord(payload, "filesOrganizeWork");
    const rawItems = record["items"];
    if (!Array.isArray(rawItems)) {
      return {
        ok: false,
        status: response.status,
        code: "malformed_response",
        items: [],
        nextBefore: null,
      };
    }
    const nextBefore = record["nextBefore"];
    return {
      ok: true,
      status: response.status,
      code: null,
      items: rawItems.map((item, index) =>
        normalizeFilesOrganizeWorkItem(item, index),
      ),
      nextBefore: typeof nextBefore === "string" ? nextBefore : null,
    };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      items: [],
      nextBefore: null,
    };
  }
}

/**
 * Normalize one compact Files work row.
 *
 * The row is deliberately smaller than a full discovery projection (it carries no
 * budgets, worker or action advertisement), so it is validated on exactly the facts
 * it publishes: identities, stage, scope and this request's own selection outcome.
 */
function normalizeFilesOrganizeWorkItem(
  payload: unknown,
  index: number,
): FilesOrganizeWorkItem {
  const where = `filesOrganizeWork.items[${index}]`;
  const row = readRecord(payload, where);
  const selectionRecord = readRecord(row["selection"], `${where}.selection`);
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const optional = (value: unknown) =>
    typeof value === "string" && value !== "" ? value : null;
  const scopeList = (
    value: unknown,
    field: string,
  ): OrganizeDiscoveryScope[] => {
    if (!Array.isArray(value)) return [];
    return value.map((entry, position) => {
      const scope = readRecord(entry, `${field}[${position}]`);
      const kind: "file" | "directory" =
        scope["kind"] === "directory" ? "directory" : "file";
      return { path: text(scope["path"]), kind };
    });
  };
  const scopes = scopeList(row["scopes"], `${where}.scopes`);
  const refusedSource = Array.isArray(selectionRecord["refused"])
    ? (selectionRecord["refused"] as unknown[])
    : [];
  const refused = refusedSource.map((item, position) => {
    const field = `${where}.selection.refused[${position}]`;
    const entry = readRecord(item, field);
    return {
      path: text(entry["path"]),
      kind: (entry["kind"] === "directory" ? "directory" : "file") as
        "file" | "directory",
      code: text(entry["code"]),
      reason: text(entry["reason"]),
      message: text(entry["message"]),
      nextAction: text(entry["nextAction"]),
      organizing: false as const,
      prunedAncestor: optional(entry["prunedAncestor"]),
      existingWorkId: optional(entry["existingWorkId"]),
      existingWorkKind: optional(entry["existingWorkKind"]),
    };
  });
  return {
    discoveryId: text(row["discoveryId"]),
    resourceLibraryId: text(row["resourceLibraryId"]),
    organizeTaskId: optional(row["organizeTaskId"]),
    intentId: optional(row["intentId"]),
    previewId: optional(row["previewId"]),
    status: text(row["status"]),
    phase: text(row["phase"]),
    autoPrepare: row["autoPrepare"] === true,
    prepared: row["prepared"] === true,
    scopeCount:
      typeof row["scopeCount"] === "number" ? row["scopeCount"] : scopes.length,
    scopes,
    selection: {
      scopeCount:
        typeof selectionRecord["scopeCount"] === "number"
          ? selectionRecord["scopeCount"]
          : scopes.length,
      scopes: scopeList(selectionRecord["scopes"], `${where}.selection.scopes`),
      existing: scopeList(
        selectionRecord["existing"],
        `${where}.selection.existing`,
      ),
      refused,
    },
    admissionRequestId: optional(row["admissionRequestId"]),
    createdAt: text(row["createdAt"]),
    updatedAt: text(row["updatedAt"]),
    nextAction: text(row["nextAction"]),
    failure: optional(row["failure"]),
  };
}

/** Read one bounded discovery projection. */
export async function fetchOrganizeDiscovery(
  token: string | null,
  discoveryId: string,
  fetchImpl: FetchLike = fetch,
  requestId?: string,
): Promise<OrganizeDiscoveryReadResult> {
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/discoveries/${encodeURIComponent(discoveryId)}${
        requestId === undefined
          ? ""
          : `?requestId=${encodeURIComponent(requestId)}`
      }`,
      { headers: { ...operationsHeaders(token) } },
    );
  } catch {
    return {
      ok: false,
      status: 0,
      code: "transport_unavailable",
      nextAction: null,
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
  if (!response.ok) {
    return discoveryErrorResult(response.status, payload);
  }
  try {
    return { ok: true, model: normalizeOrganizeDiscovery(payload) };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
}

export interface OrganizeDiscoveryControlOptions {
  readonly discoveryId: string;
  readonly action: "cancel";
  readonly expectedVersion: number;
}

export type OrganizeDiscoveryControlResult =
  | { readonly ok: true; readonly model: OrganizeDiscoveryModel }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly nextAction: string | null;
    };

/**
 * Submit one cooperative, versioned discovery control.  Pause and cancel only
 * record a request the resident Worker honours at its next safe boundary; they
 * never grant execution authority.
 */
export async function controlOrganizeDiscovery(
  token: string | null,
  options: OrganizeDiscoveryControlOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeDiscoveryControlResult> {
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/discoveries/${encodeURIComponent(
        options.discoveryId,
      )}/${options.action}`,
      {
        method: "POST",
        headers: { ...operationsMutationHeaders(token) },
        body: JSON.stringify({ expectedVersion: options.expectedVersion }),
      },
    );
  } catch {
    return {
      ok: false,
      status: 0,
      code: "transport_unavailable",
      nextAction: null,
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
  if (!response.ok) {
    return discoveryErrorResult(response.status, payload);
  }
  try {
    return { ok: true, model: normalizeOrganizeDiscovery(payload) };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
}

export interface OrganizeDiscoveryFinalizeOptions {
  readonly discoveryId: string;
  readonly expectedVersion: number;
}

export type OrganizeDiscoveryFinalizeResult =
  | { readonly ok: true; readonly intentId: string | null }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly nextAction: string | null;
    };

export interface OrganizeDiscoveryAnalysisOptions {
  readonly discoveryId: string;
  readonly expectedVersion: number;
}

/**
 * Re-enter the durable analysis stage of a full preparation after the operator
 * saved a legal correction on its linked intent.
 *
 * This records one versioned request only: the resident Worker re-runs the
 * complete zero-mutation analysis under the same pinned configuration and
 * links a new exact Preview.  It grants no execution authority.
 */
export async function requestOrganizeDiscoveryAnalysis(
  token: string | null,
  options: OrganizeDiscoveryAnalysisOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeDiscoveryControlResult> {
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/discoveries/${encodeURIComponent(
        options.discoveryId,
      )}/analyze`,
      {
        method: "POST",
        headers: { ...operationsMutationHeaders(token) },
        body: JSON.stringify({ expectedVersion: options.expectedVersion }),
      },
    );
  } catch {
    return {
      ok: false,
      status: 0,
      code: "transport_unavailable",
      nextAction: null,
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
  if (!response.ok) {
    return discoveryErrorResult(response.status, payload);
  }
  try {
    return { ok: true, model: normalizeOrganizeDiscovery(payload) };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
}

/**
 * Freeze the discovered source list and link the existing durable manual
 * intent.  It grants no execution authority: a separate exact Preview and a
 * confirmed execution remain required.
 */
export async function finalizeOrganizeDiscovery(
  token: string | null,
  options: OrganizeDiscoveryFinalizeOptions,
  fetchImpl: FetchLike = fetch,
): Promise<OrganizeDiscoveryFinalizeResult> {
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/operations/organize/discoveries/${encodeURIComponent(
        options.discoveryId,
      )}/finalize`,
      {
        method: "POST",
        headers: { ...operationsMutationHeaders(token) },
        body: JSON.stringify({ expectedVersion: options.expectedVersion }),
      },
    );
  } catch {
    return {
      ok: false,
      status: 0,
      code: "transport_unavailable",
      nextAction: null,
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
  if (!response.ok) {
    return discoveryErrorResult(response.status, payload);
  }
  try {
    const model = normalizeOrganizeDiscovery(payload);
    return { ok: true, intentId: model.intentId };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
}

export type FilesOrganizeAdmissionResult =
  | {
      readonly ok: true;
      readonly intentId: string;
      readonly itemCount: number;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly nextAction: string | null;
    };

/**
 * Admit one bounded Files selection as the existing durable manual Organize
 * intent.  The browser submits only the ResourceLibrary identity and
 * ResourceLibrary-relative paths; every source identity is derived
 * server-side from the pinned Active Storage.
 */
export async function submitFilesOrganizeIntent(
  token: string | null,
  options: FilesOrganizeAdmissionOptions,
  fetchImpl: FetchLike = fetch,
): Promise<FilesOrganizeAdmissionResult> {
  if (
    options.resourceLibraryId.trim().length === 0 ||
    options.paths.length === 0
  ) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      nextAction: null,
    };
  }
  let response: Response;
  try {
    response = await fetchImpl(
      `/api/resource-libraries/${encodeURIComponent(options.resourceLibraryId)}/files/organize`,
      {
        method: "POST",
        headers: {
          ...operationsMutationHeaders(token),
        },
        body: JSON.stringify({ paths: [...options.paths] }),
      },
    );
  } catch {
    return {
      ok: false,
      status: 0,
      code: "transport_unavailable",
      nextAction: null,
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const record =
      payload !== null && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {};
    const error = record.error;
    const envelope =
      error !== null && typeof error === "object" && !Array.isArray(error)
        ? (error as Record<string, unknown>)
        : {};
    const details =
      envelope.details !== null &&
      typeof envelope.details === "object" &&
      !Array.isArray(envelope.details)
        ? (envelope.details as Record<string, unknown>)
        : {};
    return {
      ok: false,
      status: response.status,
      code:
        typeof envelope.code === "string" ? envelope.code : "request_rejected",
      nextAction:
        typeof details.nextAction === "string" ? details.nextAction : null,
    };
  }
  const document =
    payload !== null && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  const intentId = document?.intentId;
  if (typeof intentId !== "string" || intentId.length === 0) {
    return {
      ok: false,
      status: response.status,
      code: "malformed_response",
      nextAction: null,
    };
  }
  const items = Array.isArray(document?.items) ? document.items : [];
  return { ok: true, intentId, itemCount: items.length };
}
