import { useEffect, useState, type ComponentProps } from "react";
import type {
  TaskItemDecision,
  TaskItemDecisionKind,
} from "../../../entities/operations/task-item-recovery";
import {
  ignoreTaskItemReview,
  searchTaskItemMetadata,
  submitTaskItemRecoveryDecision,
} from "../../../shared/api/task-item-recovery-api";
import { useWorkspaceToast } from "../../../shared/ui/workspace-toast";
import {
  classificationChoiceLabel,
  recoveryConflictStrategyTitle,
  type RecoveryDecisionForm,
} from "./RecoveryDecisionForm";
import { taskItemRecoveryQueryKey } from "./run-detail-query";
import type {
  TaskItemDecisionDraft,
  TaskItemRecoveryPanelProps,
} from "./task-item-recovery-panel-types";
import {
  isUnknownRecoveryOutcome,
  type useTaskItemRecovery,
} from "./use-task-item-recovery";
import type { useTaskItemRecoveryAnalysis } from "./use-task-item-recovery-analysis";

const EMPTY_DECISION_KEY = JSON.stringify([null, null]);

function decisionDraftFrom(
  decision: TaskItemDecision | null,
  decisionKey: string,
  inlineRecovery: boolean,
): TaskItemDecisionDraft {
  if (decision === null) {
    return {
      decisionKey,
      dirty: false,
      selectedChoice: "",
      searchText: "",
      correctedYear: "",
      mediaType: "movie",
      selectedProviderId: "",
      metadataResult: null,
      conflictStrategy: "",
      confirmOverwrite: false,
    };
  }
  return {
    decisionKey,
    dirty: false,
    selectedChoice: "",
    searchText: decision.query ?? "",
    correctedYear: decision.year === null ? "" : String(decision.year),
    mediaType: decision.mediaType ?? "movie",
    selectedProviderId: "",
    metadataResult: null,
    conflictStrategy: inlineRecovery
      ? ""
      : (decision.allowedStrategies[0] ?? ""),
    confirmOverwrite: false,
  };
}

/** Compare operator inputs only; identity and the derived dirty flag differ. */
function sameDecisionInputs(
  left: TaskItemDecisionDraft,
  right: TaskItemDecisionDraft,
): boolean {
  return (
    left.selectedChoice === right.selectedChoice &&
    left.searchText === right.searchText &&
    left.correctedYear === right.correctedYear &&
    left.mediaType === right.mediaType &&
    left.selectedProviderId === right.selectedProviderId &&
    Boolean(left.keepSearchConditions) ===
      Boolean(right.keepSearchConditions) &&
    left.metadataResult === right.metadataResult &&
    left.conflictStrategy === right.conflictStrategy &&
    (left.conflictStrategy !== "overwrite" ||
      left.confirmOverwrite === right.confirmOverwrite)
  );
}

export function useTaskItemRecoveryDecision(
  recovery: ReturnType<typeof useTaskItemRecovery>,
  {
    continueAt,
  }: Pick<ReturnType<typeof useTaskItemRecoveryAnalysis>, "continueAt">,
  {
    decisionDraft,
    onDecisionDraftChange,
    onDecisionStarted,
    onDecisionSettled,
    hostedDiagnostics,
    decisionMode,
    filesDecision,
    actionBarTarget,
  }: Pick<
    TaskItemRecoveryPanelProps,
    | "decisionDraft"
    | "onDecisionDraftChange"
    | "onDecisionStarted"
    | "onDecisionSettled"
  > & {
    readonly hostedDiagnostics: boolean;
    readonly decisionMode: boolean;
    readonly filesDecision: boolean;
    readonly actionBarTarget: HTMLElement | null;
  },
) {
  const explicitConflictChoice = hostedDiagnostics || filesDecision;
  const {
    token,
    taskId,
    itemId,
    checkpoint,
    decision,
    queryClient,
    query,
    permitted,
    updateRecoverySession,
    beginAction,
    finishAction,
    reportUnknown,
    refreshLinkedReads,
    state: { busy, repeatLocked },
  } = recovery;
  const decisionKey = JSON.stringify([
    checkpoint?.checkpointVersion ?? null,
    decision?.kind ?? null,
  ]);
  const { toast, showToast, clearToast } = useWorkspaceToast();
  // The first render already owns the exact checkpoint/decision identity
  // above. When the recovery read is already cached — the Files organize
  // dialog read the same TaskItem before the Task Center opened it — the
  // internal form must start from that saved decision, so the Task Center's
  // first render shows the saved query/year/type instead of an empty movie
  // form that the equal `resetDecisionKey` below would never replace. A still
  // pending read (the empty identity) starts empty and the reset below fills
  // the form once the real identity arrives.
  const [internalDecisionDraft, setInternalDecisionDraft] =
    useState<TaskItemDecisionDraft>(() =>
      decisionDraftFrom(decision, decisionKey, explicitConflictChoice),
    );
  const [resetDecisionKey, setResetDecisionKey] = useState(decisionKey);
  if (resetDecisionKey !== decisionKey) {
    setResetDecisionKey(decisionKey);
    setInternalDecisionDraft(
      decisionDraftFrom(decision, decisionKey, explicitConflictChoice),
    );
  }
  // A draft belongs to one exact checkpoint/decision.  While the first model
  // read is still pending (the empty identity) the caller's draft is shown so
  // returning to a file never flashes an empty form; once the real identity is
  // known, only its own draft can replace the current server decision.
  const callerDraftMatches =
    decisionDraft !== undefined &&
    (decisionKey === EMPTY_DECISION_KEY ||
      decisionDraft.decisionKey === decisionKey);
  const effectiveDecisionDraft = callerDraftMatches
    ? decisionDraft
    : internalDecisionDraft;
  const updateDecisionDraft = (patch: Partial<TaskItemDecisionDraft>) => {
    const inputs = {
      ...effectiveDecisionDraft,
      ...patch,
      decisionKey,
    };
    const next = {
      ...inputs,
      dirty: !sameDecisionInputs(
        inputs,
        decisionDraftFrom(decision, decisionKey, explicitConflictChoice),
      ),
    };
    if (!callerDraftMatches) setInternalDecisionDraft(next);
    onDecisionDraftChange?.(next);
  };
  /**
   * One explicit search belongs to the exact title/year/type it was run
   * with. Editing any condition invalidates that read-only result and any
   * candidate chosen from it, so a later save can never carry a stale
   * Provider ID from an older query. Selecting a candidate from the current
   * result keeps its own path (onSelectProvider) untouched.
   */
  const updateSearchCondition = (
    patch: Partial<
      Pick<TaskItemDecisionDraft, "searchText" | "correctedYear" | "mediaType">
    >,
  ) => {
    clearToast();
    updateDecisionDraft({
      ...patch,
      metadataResult: null,
      selectedProviderId: "",
      keepSearchConditions: false,
    });
  };
  // A stored draft belongs to one exact checkpoint/decision identity.  Once
  // that identity is superseded its inputs can no longer be saved, so the
  // caller must not keep them as unsaved work or pin a close prompt for them.
  // The first model read (the empty identity) deliberately keeps the caller's
  // draft so returning to a file never flashes an empty form.
  useEffect(() => {
    if (decisionDraft === undefined || decisionKey === EMPTY_DECISION_KEY) {
      return;
    }
    if (decisionDraft.decisionKey === decisionKey) return;
    onDecisionDraftChange?.(
      decisionDraftFrom(decision, decisionKey, explicitConflictChoice),
    );
  }, [
    decision,
    decisionDraft,
    decisionKey,
    explicitConflictChoice,
    onDecisionDraftChange,
  ]);

  // Build the receipt from the submitted choice, before the accepted save
  // removes the available options from the recovery read.
  const submittedDecisionLabel = (kind: TaskItemDecisionKind): string => {
    const draft = effectiveDecisionDraft;
    if (kind === "conflict") {
      return recoveryConflictStrategyTitle(draft.conflictStrategy);
    }
    if (kind === "metadata_correction") {
      const candidate = draft.metadataResult?.candidates.find(
        (value) =>
          value.providerId === draft.selectedProviderId &&
          value.mediaType === draft.mediaType,
      );
      return candidate
        ? [candidate.title, candidate.year].filter(Boolean).join(" · ")
        : [draft.searchText, draft.correctedYear || "不限年份"].join(" · ");
    }
    const choice = decision?.choices.find((value) =>
      kind === "recognition"
        ? value.id === draft.selectedChoice
        : String(value.rank) === draft.selectedChoice,
    );
    if (kind === "classification" && choice !== undefined) {
      return classificationChoiceLabel(choice, filesDecision);
    }
    return choice?.name ?? "";
  };

  const saveDecision = async (
    kind: TaskItemDecisionKind,
    fields: Record<string, unknown>,
  ) => {
    if (checkpoint === null || busy || repeatLocked) return;
    // This explicit save starts a new decision/analysis attempt for the exact
    // current checkpoint; an older analysis observation cannot describe it.
    const label = submittedDecisionLabel(kind);
    updateRecoverySession({ analysis: null, decisionReceipt: null });
    onDecisionStarted?.();
    beginAction("decision");
    try {
      const result = await submitTaskItemRecoveryDecision(
        token,
        taskId,
        itemId,
        {
          kind,
          expectedCheckpointVersion: checkpoint.checkpointVersion,
          ...fields,
        },
      );
      if (!result.ok) {
        if (isUnknownRecoveryOutcome(result.status, result.code)) {
          await reportUnknown(result.code, result.status);
        } else {
          updateRecoverySession({
            repeatLocked: false,
            message: "决定未保存，未请求分析",
          });
        }
        refreshLinkedReads();
        return;
      }
      const updated = result.model;
      updateRecoverySession({
        decisionReceipt: {
          checkpointVersion: updated.checkpoint.checkpointVersion,
          kind,
          label,
        },
      });
      const queryKey = [taskItemRecoveryQueryKey, taskId, itemId];
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData(queryKey, {
        ok: true as const,
        model: updated,
      });
      // The exact inputs were durably saved (analysis may still fail on its
      // own).  Replace the caller's draft with the updated decision baseline,
      // so closing after this explicit save never claims the saved inputs are
      // lost or asks the operator to discard work that already exists.
      onDecisionDraftChange?.(
        decisionDraftFrom(
          updated.decision,
          JSON.stringify([
            updated.checkpoint.checkpointVersion,
            updated.decision?.kind ?? null,
          ]),
          explicitConflictChoice,
        ),
      );
      if (updated.checkpoint.permittedActionIds.includes("retry")) {
        await continueAt(
          updated.checkpoint.checkpointVersion,
          false,
          label,
          kind,
        );
      } else {
        // A skip/ignore decision ends this exact item; there is no analysis to
        // wait for. The response's own checkpoint is the durable result.
        const status = updated.checkpoint.status;
        const decisionSettled = status === "skipped" || status === "ignored";
        if (decisionSettled) {
          onDecisionSettled?.({ status });
        }
        updateRecoverySession({
          message:
            hostedDiagnostics && decisionSettled
              ? null
              : "决策已保存。此操作没有创建文件执行授权；请检查更新后的条目状态。 ",
        });
        refreshLinkedReads();
      }
    } finally {
      finishAction();
    }
  };

  const ignoreDecision = async () => {
    if (checkpoint === null || busy || repeatLocked) return;
    onDecisionStarted?.();
    beginAction("ignore");
    try {
      const result = await ignoreTaskItemReview(token, taskId, itemId, {
        expectedCheckpointVersion: checkpoint.checkpointVersion,
      });
      if (result.ok) {
        updateRecoverySession({
          message: hostedDiagnostics
            ? null
            : "条目已忽略并保留审核记录；没有执行文件操作。 ",
          repeatLocked: false,
        });
        // The acknowledgement contains no terminal checkpoint. Keep this
        // form locked for the exact read-back so it cannot flash back to an
        // enabled decision while the verified outcome is on its way.
        if (hostedDiagnostics || onDecisionSettled !== undefined) {
          const readBack = await query.refetch({ cancelRefetch: false });
          if (
            readBack.data?.ok === true &&
            readBack.data.model.taskId === taskId &&
            readBack.data.model.itemId === itemId &&
            readBack.data.model.checkpoint.status === "ignored"
          ) {
            onDecisionSettled?.({ status: "ignored" });
          }
          refreshLinkedReads(false);
        } else {
          refreshLinkedReads();
        }
      } else {
        await reportUnknown(result.code, result.status);
        refreshLinkedReads();
      }
    } finally {
      finishAction();
    }
  };

  const searchMetadata = async () => {
    if (checkpoint === null || busy || repeatLocked) return;
    clearToast();
    beginAction("search");
    try {
      const result = await searchTaskItemMetadata(token, taskId, itemId, {
        expectedCheckpointVersion: checkpoint.checkpointVersion,
        query: effectiveDecisionDraft.searchText,
        mediaType: effectiveDecisionDraft.mediaType,
        // The search always submits this exact input: an edited year is
        // queried as typed, a cleared year is an explicit unbounded search —
        // never a silent fallback to the parsed original year.
        year:
          effectiveDecisionDraft.correctedYear === ""
            ? null
            : Number(effectiveDecisionDraft.correctedYear),
      });
      if (result.ok) {
        updateDecisionDraft({
          metadataResult: result.model,
          selectedProviderId: "",
          keepSearchConditions: false,
        });
        updateRecoverySession({ message: null });
        if (result.model.candidates.length === 0) {
          showToast("未找到匹配作品", true);
        }
      } else if (result.code === "invalid_year") {
        // The API refused the year before calling any Provider and saved
        // nothing. The operator must see the exact year rule and the
        // correction instead of the generic refusal line; the typed input
        // stays so the same card can search again directly.
        updateRecoverySession({
          message:
            "本次搜索没有完成，也没有保存任何决定：搜索年份需为 1870–2100 的整数，或清空年份不限制。请修改或清空年份后重新搜索。",
          repeatLocked: false,
        });
      } else {
        // Search is a deliberate Provider read with no durable mutation. A lost
        // result can be searched again after checking that this item is current.
        await reportUnknown(result.code, result.status);
        if (!isUnknownRecoveryOutcome(result.status, result.code)) {
          updateRecoverySession({ repeatLocked: false });
        }
      }
    } finally {
      finishAction();
    }
  };

  function saveCurrentDecision(decision: TaskItemDecision) {
    const draft = effectiveDecisionDraft;
    if (decision.kind === "recognition") {
      void saveDecision("recognition", {
        recognitionTypeId: draft.selectedChoice,
      });
    } else if (decision.kind === "metadata") {
      void saveDecision("metadata", {
        candidateRank: Number(draft.selectedChoice),
      });
    } else if (decision.kind === "metadata_correction") {
      void saveDecision("metadata_correction", {
        query: draft.searchText,
        year: draft.correctedYear === "" ? null : Number(draft.correctedYear),
        mediaType: draft.mediaType,
        ...(draft.selectedProviderId === ""
          ? {}
          : {
              providerId: draft.selectedProviderId,
            }),
      });
    } else if (decision.kind === "classification") {
      void saveDecision("classification", {
        choiceRank: Number(draft.selectedChoice),
      });
    } else {
      void saveDecision("conflict", {
        strategy: draft.conflictStrategy,
        confirmOverwrite:
          draft.conflictStrategy === "overwrite" && draft.confirmOverwrite,
      });
    }
  }

  const draft = effectiveDecisionDraft;
  const formProps: ComponentProps<typeof RecoveryDecisionForm> | null =
    decision === null
      ? null
      : {
          decision,
          selectedChoice: draft.selectedChoice,
          onSelectChoice: (selectedChoice) =>
            updateDecisionDraft({ selectedChoice }),
          searchText: draft.searchText,
          onSearchText: (searchText) => updateSearchCondition({ searchText }),
          correctedYear: draft.correctedYear,
          onCorrectedYear: (correctedYear) =>
            updateSearchCondition({ correctedYear }),
          mediaType: draft.mediaType,
          onMediaType: (mediaType) => updateSearchCondition({ mediaType }),
          selectedProviderId: draft.selectedProviderId,
          keepSearchConditions: decisionMode
            ? undefined
            : draft.keepSearchConditions,
          onKeepSearchConditions: decisionMode
            ? undefined
            : () =>
                updateDecisionDraft({
                  selectedProviderId: "",
                  keepSearchConditions: true,
                }),
          onSelectProvider: (selectedProviderId, mediaType) =>
            updateDecisionDraft({
              selectedProviderId,
              ...(decisionMode ? {} : { keepSearchConditions: false }),
              mediaType,
            }),
          metadataResult: draft.metadataResult,
          searchToast:
            draft.metadataResult?.candidates.length === 0 ? toast : null,
          conflictStrategy: draft.conflictStrategy,
          onConflictStrategy: (conflictStrategy) =>
            updateDecisionDraft({ conflictStrategy }),
          confirmOverwrite: draft.confirmOverwrite,
          onConfirmOverwrite: (confirmOverwrite) =>
            updateDecisionDraft({ confirmOverwrite }),
          disabled: busy || repeatLocked,
          onSearch: searchMetadata,
          onSave: () => saveCurrentDecision(decision),
          onIgnore: ignoreDecision,
          canIgnore: permitted.has("ignore"),
          permitted,
          busy,
          presentation: decisionMode
            ? filesDecision
              ? "files"
              : "dialog"
            : hostedDiagnostics
              ? "recovery"
              : undefined,
          actionsTarget: decisionMode ? actionBarTarget : undefined,
        };
  return { formProps, conflictStrategy: draft.conflictStrategy };
}
