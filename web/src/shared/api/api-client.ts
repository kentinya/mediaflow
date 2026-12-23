/**
 * Typed API client for the V2 frontend and entry point for existing imports.
 *
 * Requests carry the same-origin HttpOnly account session cookie. Responses are
 * strictly normalized into frontend-owned models, and every failure becomes
 * one bounded, secret-free error category.
 */

import {
  normalizeBoundedText,
  readRecord,
} from "../../entities/shared/normalize";
import { normalizePrincipalId } from "../auth/principal-identity";
import {
  normalizeManualRecoveryPreparation,
  normalizeMetadataSearch,
  normalizeTaskItemRecovery,
  type ManualRecoveryPreparationModel,
  type MetadataSearchModel,
  type TaskItemRecoveryModel,
} from "../../entities/operations/task-item-recovery";

import { OperationsApiError } from "./api-errors";
import {
  isSafeIdentifier,
  operationsHeaders,
  type FetchLike,
} from "./api-request";
import {
  operationsFailure,
  parseOperationsReadResponse,
  type OperationsRead,
} from "./operations-read";

import {
  submitOrganizeMutation,
  type OrganizeMutationResult,
} from "./organize-mutation";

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

export {
  type TaskListQueryOptions,
  taskListUrl,
  fetchTaskList,
  TASK_FILTER_VALUES,
  type TaskDetailQueryOptions,
  taskDetailUrl,
  type TaskDetailRead,
  fetchTaskDetail,
  type LifecycleSuccess,
  type LifecycleFailure,
  type LifecycleMutationResult,
  mutateLifecycle,
} from "./task-api";
export {
  type RunInventoryQueryOptions,
  runInventoryUrl,
  type RunInventoryRead,
  fetchRunInventory,
  type RunProblemFilesQueryOptions,
  runProblemFilesUrl,
  type RunProblemFilesRead,
  fetchRunProblemFiles,
  type RunOverviewRead,
  fetchRunOverview,
  type RunItemsQueryOptions,
  type RunRecordsQueryOptions,
  runItemsUrl,
  runRecordsUrl,
  runItemEvidenceUrl,
  type RunProblemItemsQueryOptions,
  runProblemItemsUrl,
  runExportUrl,
  type RunItemsRead,
  type RunProblemItemsRead,
  fetchRunProblemItems,
  fetchRunItems,
  type RunRecordsRead,
  fetchRunRecords,
  type RunItemEvidenceRead,
  fetchRunItemEvidence,
  type RunExportRead,
  fetchRunExportPackage,
  RUN_FILTER_VALUES,
} from "./run-api";
export { fetchWorkerReadiness, fetchWorkerList } from "./worker-api";

export { type OrganizeMutationResult } from "./organize-mutation";
export {
  type SubmitOrganizeIntentOptions,
  submitOrganizeIntent,
  type OrganizeIntentRead,
  fetchOrganizeIntent,
  type UpdateOrganizeChoiceOptions,
  updateOrganizeChoice,
  type SubmitOrganizePreviewOptions,
  submitOrganizePreview,
  type OrganizePreviewRead,
  fetchOrganizePreviewDetail,
  type ExecuteOrganizePreviewOptions,
  executeOrganizePreview,
  type OrganizeAdmissionReconciliationOptions,
  type OrganizeAdmissionOutcomeRead,
  fetchOrganizeAdmissionOutcome,
  type OrganizeExecutionListQueryOptions,
  fetchOrganizeExecutions,
} from "./organize-api";
export {
  type FilesOrganizeAdmissionOptions,
  type FilesDiscoveryAdmissionResult,
  submitFilesDiscovery,
  type OrganizeDiscoveryReadResult,
  type OrganizeDiscoveryListResult,
  fetchOrganizeDiscoveries,
  type FilesOrganizeWorkItem,
  type FilesOrganizeWorkResult,
  fetchFilesOrganizeWork,
  fetchOrganizeDiscovery,
  type OrganizeDiscoveryControlOptions,
  type OrganizeDiscoveryControlResult,
  controlOrganizeDiscovery,
  type OrganizeDiscoveryFinalizeOptions,
  type OrganizeDiscoveryFinalizeResult,
  type OrganizeDiscoveryAnalysisOptions,
  requestOrganizeDiscoveryAnalysis,
  finalizeOrganizeDiscovery,
  type FilesOrganizeAdmissionResult,
  submitFilesOrganizeIntent,
} from "./files-organize-api";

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
  return parseOperationsReadResponse(response, normalizeTaskItemRecovery);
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
  const result = await parseOperationsReadResponse(response, (payload) => {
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
