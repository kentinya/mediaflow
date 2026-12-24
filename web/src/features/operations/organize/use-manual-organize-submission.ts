import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OrganizePreviewModel } from "../../../entities/operations/organize";
import { fetchAuthStatus } from "../../../shared/api/auth-api";
import {
  executeOrganizePreview,
  type OrganizeAdmissionOutcomeRead,
  type OrganizePreviewRead,
} from "../../../shared/api/organize-api";
import {
  useOrganizeAdmissionWatchGroup,
  type OrganizeAdmissionWatchEntry,
  type OrganizeAdmissionWatchState,
} from "./organize-admission-watch";
import {
  beginOrganizeConfirmationRetention,
  clearOrganizeConfirmation,
  organizeConfirmationKey,
  readOrganizeConfirmations,
  type OrganizeConfirmationSubmission,
  type OrganizeConfirmationWork,
  type RetainedOrganizeConfirmation,
} from "./organize-confirmation-session";
import {
  organizeExecutionListQueryKey,
  organizePreviewQueryOptions,
} from "./organize-query";
import { holdManualOrganizeSubmitFeedback } from "./use-manual-organize-task-handoff";

/**
 * The immutable identity of one confirmed Execute request (A53-01): captured
 * once when the operator confirms, it is the only input that request and its
 * later reconciliation ever read. A newer summary, a changed selection or a
 * re-read cannot rewrite any of its values.
 */
type OrganizeSubmissionIdentity = OrganizeConfirmationSubmission;

/** A refusal that can still coincide with an earlier durable admission. */
const AMBIGUOUS_ADMISSION_FAILURE_CODES = new Set([
  "admission_changed",
  "concurrent_execution",
  "duplicate_execution",
  "item_stale",
  "intent_stale",
  "scope_changed",
  "source_superseded",
]);

interface ManualOrganizeSubmissionOptions {
  readonly token: string | null;
  readonly principalId: string | null;
  readonly discoveryId: string;
  readonly filesHost: boolean;
  readonly preview: OrganizePreviewModel | undefined;
  readonly previewQuery: Pick<UseQueryResult<OrganizePreviewRead>, "refetch">;
  readonly summaryPreviewId: string;
  readonly organizeFlowEnded: boolean;
  readonly setResult: (result: string | null) => void;
  readonly clearAuthorization: () => void;
  readonly onTaskHandoff: (
    taskId: string,
    clearConfirmation: () => void,
    progressMinimum?: Promise<void>,
  ) => void | Promise<void>;
}

export function useManualOrganizeSubmission({
  token,
  principalId,
  discoveryId,
  filesHost,
  preview,
  previewQuery,
  summaryPreviewId,
  organizeFlowEnded,
  setResult,
  clearAuthorization,
  onTaskHandoff,
}: ManualOrganizeSubmissionOptions) {
  const queryClient = useQueryClient();
  const confirmationWork: OrganizeConfirmationWork = {
    kind: "files",
    discoveryId,
  };
  const [confirmationRejection, setConfirmationRejection] = useState<
    "stale" | "source" | "permission" | null
  >(null);
  const [permissionReadResult, setPermissionReadResult] = useState<
    "denied" | "unavailable" | null
  >(null);
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);
  /**
   * The exact confirmations saved before their POST. Reading them here is
   * what makes a refresh, a reopen of the same preparation or a same-principal
   * re-authentication resume the bounded, read-only admission check instead of
   * offering a fresh confirmation that could duplicate admitted work.
   */
  const [retained, setRetained] = useState<
    readonly RetainedOrganizeConfirmation[]
  >([]);
  /**
   * One explicit refusal that may still coincide with an earlier admission
   * (duplicate/concurrent/stale). The exact retained request stays readable
   * until the admission query proves whether it was admitted.
   */
  const [ambiguousRefusal, setAmbiguousRefusal] = useState<{
    readonly key: string;
    readonly message: string;
    readonly stale: boolean;
  } | null>(null);
  const refreshRetained = useCallback(() => {
    if (principalId === null || discoveryId === "") {
      setRetained([]);
      return;
    }
    setRetained(
      readOrganizeConfirmations(principalId, { kind: "files", discoveryId }),
    );
  }, [principalId, discoveryId]);
  useEffect(() => {
    // Reading the browser-retained request is synchronizing this component
    // with external storage after the exact principal/work context changed.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refreshRetained();
  }, [refreshRetained]);

  const watchEntries: readonly OrganizeAdmissionWatchEntry[] = useMemo(
    () =>
      retained
        .map((entry) => ({
          key: organizeConfirmationKey(entry.work, entry.submission),
          submission: entry.submission,
          workId: discoveryId,
        }))
        .filter((entry) => entry.key !== submittingKey),
    [retained, discoveryId, submittingKey],
  );
  const handleRetainedOutcome = (
    entry: OrganizeAdmissionWatchEntry,
    outcome: OrganizeAdmissionOutcomeRead,
    attempt: number,
  ) => {
    if (principalId === null || discoveryId === "") return;
    if (!outcome.ok) return;
    const model = outcome.model;
    if (model.outcome === "known") {
      if (model.taskId === null || model.taskId === "") {
        // The durable admission is proven but this answer cannot name the
        // exact Task. Keep the retained request and never guess a run.
        return;
      }
      void onTaskHandoff(model.taskId, () => {
        clearOrganizeConfirmation(
          principalId,
          confirmationWork,
          entry.submission,
        );
      });
      return;
    }
    if (model.outcome === "not_admitted") {
      if (ambiguousRefusal?.key === entry.key && attempt >= 2) {
        // A second successful no-record read, after the submit itself
        // settled, proves the refused request admitted nothing. The original
        // input stays available in the reviewed plan; no second request is
        // sent automatically.
        clearOrganizeConfirmation(
          principalId,
          confirmationWork,
          entry.submission,
        );
        refreshRetained();
        if (ambiguousRefusal.stale) setConfirmationRejection("stale");
        else setResult(ambiguousRefusal.message);
        setAmbiguousRefusal(null);
      }
      return;
    }
    // not_equivalent keeps the retained request and the request lock. The
    // operator must inspect the durable records; no action is offered.
  };
  const watch = useOrganizeAdmissionWatchGroup({
    enabled: principalId !== null && watchEntries.length > 0,
    token,
    principalId,
    entries: watchEntries,
    explicitReviewRecovery: true,
    confirmAbsenceManually: ambiguousRefusal === null,
    onOutcome: handleRetainedOutcome,
  });
  const permissionRead = useMutation({
    mutationFn: async () => {
      const status = await fetchAuthStatus();
      if (status.account === null || status.account.principalId !== principalId)
        return "unavailable";
      if (
        !status.account.permissions.includes("submit_dry_run") ||
        !status.account.permissions.includes("execute_manual_organize")
      )
        return "denied";
      const read = await previewQuery.refetch({ cancelRefetch: false });
      if (read.data?.ok !== true)
        return read.data?.failure.kind === "forbidden"
          ? "denied"
          : "unavailable";
      return read.data.model.current ? "read" : "stale";
    },
    retry: false,
    onSuccess: (outcome) => {
      if (outcome === "read" || outcome === "stale") {
        setConfirmationRejection(outcome === "stale" ? "stale" : null);
        setPermissionReadResult(null);
      } else {
        setPermissionReadResult(outcome);
      }
    },
    onError: () => setPermissionReadResult("unavailable"),
  });

  const executeLockedRef = useRef(false);
  const executeMutation = useMutation({
    mutationFn: async (submission: OrganizeSubmissionIdentity) => {
      // A second gesture (double click, Enter repeat) arriving before React
      // commits the pending state must never become a second Execute.
      if (executeLockedRef.current) {
        return { kind: "duplicate" as const };
      }
      executeLockedRef.current = true;
      const progressMinimum = filesHost
        ? holdManualOrganizeSubmitFeedback()
        : undefined;
      try {
        const value = await executeOrganizePreview(token, {
          previewId: submission.previewId,
          itemIds: submission.itemIds,
          expectedIntentVersion: submission.expectedIntentVersion,
          allowOverwrite: submission.allowOverwrite,
          allowSourceCleanup: submission.allowSourceCleanup,
        });
        return { kind: "result" as const, value, progressMinimum };
      } finally {
        executeLockedRef.current = false;
      }
    },
    retry: false,
    onMutate: () => {
      setResult(null);
      setConfirmationRejection(null);
      setPermissionReadResult(null);
      setAmbiguousRefusal(null);
    },
    onSettled: (outcome) => {
      if (outcome?.kind !== "duplicate") setSubmittingKey(null);
    },
    onSuccess: (outcome, submission) => {
      if (outcome.kind === "duplicate") return;
      const value = outcome.value;
      if (value.ok) {
        void queryClient.invalidateQueries({
          queryKey: [organizeExecutionListQueryKey],
        });
        const taskId = value.model.taskId;
        if (taskId !== "") {
          return onTaskHandoff(
            taskId,
            () => {
              if (principalId !== null) {
                clearOrganizeConfirmation(
                  principalId,
                  confirmationWork,
                  submission,
                );
              }
            },
            outcome.progressMinimum,
          );
        }
        // The execution was admitted but its task identity is not provable
        // from this response. Keep the exact submission and let the bounded
        // admission read supply the Task instead of guessing a run.
        return;
      }
      const requestKey = organizeConfirmationKey(confirmationWork, submission);
      const transportUnknown =
        value.status === 0 ||
        value.status >= 500 ||
        value.code === "malformed_response";
      if (AMBIGUOUS_ADMISSION_FAILURE_CODES.has(value.code)) {
        // A duplicate/concurrent/stale answer can mean the earlier request is
        // already admitted. Re-read the exact durable evidence instead of
        // claiming a refusal; the retained request stays locked meanwhile.
        setAmbiguousRefusal({
          key: requestKey,
          stale: value.code === "preview_stale",
          message: `服务端拒绝了本次请求(${value.code})。原请求是否已被受理仍不确定;系统会按原摘要、版本、选择和效果设置继续只读核对,不会自动重发。`,
        });
        return;
      }
      if (transportUnknown) {
        // A transport failure is not a refusal. Keep the exact retained
        // request and let the automatic admission read resolve it.
        return;
      }
      if (principalId !== null) {
        clearOrganizeConfirmation(principalId, confirmationWork, submission);
        refreshRetained();
      }
      if (
        ["source_changed", "source_missing", "source_stale"].includes(
          value.code,
        ) ||
        value.status === 403
      ) {
        setConfirmationRejection(
          value.status === 403 ? "permission" : "source",
        );
        clearAuthorization();
        return;
      }
      if (value.code === "preview_stale") {
        setConfirmationRejection("stale");
        clearAuthorization();
        return;
      }
      setResult(
        `这次执行被明确拒绝(${value.code})。拒绝发生在受理之前:没有创建执行,Storage 未被修改。请核对原因后重新确认——不会自动重试。`,
      );
    },
  });

  const latestRetained =
    retained.length === 0 ? null : (retained[retained.length - 1] ?? null);
  const retainedPlanId = latestRetained?.submission.previewId ?? "";
  const retainedPlanQuery = useQuery(
    organizePreviewQueryOptions(
      token,
      retainedPlanId,
      !organizeFlowEnded &&
        retainedPlanId !== "" &&
        retainedPlanId !== summaryPreviewId,
    ),
  );
  const retainedPlan =
    retainedPlanId === preview?.previewId
      ? preview
      : retainedPlanQuery.data?.ok === true
        ? retainedPlanQuery.data.model
        : undefined;
  const latestWatchState: OrganizeAdmissionWatchState | null =
    latestRetained === null
      ? null
      : (watch.states.get(
          organizeConfirmationKey(
            latestRetained.work,
            latestRetained.submission,
          ),
        ) ?? null);
  const retainedSummaryPreviewMatches =
    latestRetained !== null &&
    preview !== undefined &&
    preview.current &&
    preview.previewId === latestRetained.submission.previewId &&
    preview.intentVersion === latestRetained.submission.expectedIntentVersion &&
    latestRetained.submission.itemIds.every((itemId) =>
      preview.executionCandidateItemIds.includes(itemId),
    );
  const canResubmitRetained =
    latestRetained !== null &&
    latestWatchState !== null &&
    latestWatchState.phase === "not_admitted" &&
    !latestWatchState.reading &&
    latestWatchState.attempt >= 2 &&
    preview?.executeAction.available === true &&
    !executeMutation.isPending &&
    !organizeFlowEnded &&
    retainedSummaryPreviewMatches;

  /**
   * One explicit confirmation of the exact retained batch. It is offered only
   * after a successful no-record read and only while the original summary and
   * selection are still current; the backend's atomic admission still owns
   * deduplication if the delayed original POST and this confirmation race.
   */
  const resubmitRetained = () => {
    if (!canResubmitRetained || latestRetained === null) return;
    if (principalId === null) {
      setResult(
        "当前账号身份尚未读取完成，本次确认没有提交；已保存的原请求仍会继续只读核对。",
      );
      return;
    }
    const retention = beginOrganizeConfirmationRetention(
      principalId,
      confirmationWork,
      latestRetained.submission,
    );
    if (!retention.ok) {
      setResult(
        "本次确认无法保存可核对的请求身份，已取消提交；没有发出整理请求，也没有修改任何文件。请重新打开本次整理后再试。",
      );
      return;
    }
    setSubmittingKey(
      organizeConfirmationKey(confirmationWork, latestRetained.submission),
    );
    refreshRetained();
    executeMutation.mutate(latestRetained.submission);
  };

  const submitCurrentConfirmation = (
    itemIds: readonly string[],
    allowOverwrite: boolean,
    allowSourceCleanup: boolean,
  ) => {
    if (preview === undefined) return;
    if (preview.intentVersion === null) {
      setResult(
        "当前方案缺少可核对的版本，本次确认没有提交；没有修改任何文件。请重新读取摘要后再确认。",
      );
      return;
    }
    if (principalId === null) {
      setResult(
        "当前账号身份尚未读取完成，本次确认没有提交；也没有修改任何文件。身份读取完成后再确认，响应丢失时才能核对原请求。",
      );
      return;
    }
    // One identity captured here serves both the request and any later
    // reconciliation of this exact confirmation.
    const submission: OrganizeSubmissionIdentity = {
      previewId: preview.previewId,
      itemIds: [...itemIds],
      expectedIntentVersion: preview.intentVersion,
      allowOverwrite: allowOverwrite,
      allowSourceCleanup: allowSourceCleanup,
    };
    const retention = beginOrganizeConfirmationRetention(
      principalId,
      confirmationWork,
      submission,
    );
    if (!retention.ok) {
      setResult(
        "本次确认无法保存可核对的请求身份，已取消提交；没有发出整理请求，也没有修改任何文件。请重新打开本次整理后再试。",
      );
      return;
    }
    setSubmittingKey(organizeConfirmationKey(confirmationWork, submission));
    refreshRetained();
    executeMutation.mutate(submission);
  };

  return {
    hasRetainedConfirmation: retained.length > 0,
    latestRetained,
    retainedPlan,
    latestWatchState,
    canResubmitRetained,
    resubmitRetained,
    refreshRetained,
    executePending: executeMutation.isPending,
    pendingSelection: executeMutation.variables?.itemIds,
    confirmationRejection,
    permissionReadResult,
    permissionReadPending: permissionRead.isPending,
    readPermission: () => permissionRead.mutate(),
    resetConfirmationRejection: () => {
      setConfirmationRejection(null);
      setPermissionReadResult(null);
    },
    retryRetainedRead: () => watch.retry(),
    submitCurrentConfirmation,
  };
}
