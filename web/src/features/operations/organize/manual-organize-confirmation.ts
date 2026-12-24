import type { OrganizeDiscoveryAction } from "../../../entities/operations/discovery";
import type { OrganizePreviewModel } from "../../../entities/operations/organize";

interface ConfirmationBlocker {
  readonly reason: string;
  readonly nextAction: string;
  readonly backgroundRead?: boolean;
}

interface ManualOrganizeConfirmationOptions {
  readonly preview: OrganizePreviewModel | undefined;
  readonly preparation: {
    readonly ended: boolean;
    readonly running: boolean;
    readonly action: OrganizeDiscoveryAction | undefined;
  };
  readonly summary: {
    readonly reading: boolean;
    readonly superseded: boolean;
    readonly staleItemCount: number;
    readonly historyAvailable: boolean;
    readonly historyReading: boolean;
    readonly files: {
      readonly livePending: number;
      readonly settledStale: number;
    } | null;
  };
  readonly subset: {
    readonly pending: boolean;
    readonly refreshing: boolean;
    readonly copy: string;
    readonly selectedCount: number | null;
  };
  readonly submitting: boolean;
  readonly hasRetainedConfirmation: boolean;
  readonly selection: {
    readonly itemIds: readonly string[];
    readonly authorizationKey: string | null;
    readonly allowOverwrite: boolean;
    readonly allowSourceCleanup: boolean;
  };
  readonly filesReadyCount: number;
}

/**
 * A blocker owned by this summary itself, independent of which ready files
 * the operator has currently selected. A selection-specific blocker narrows
 * what one confirmation submits but never makes unselected siblings
 * ineligible by itself.
 */
function getSummaryBlocker(
  {
    preview,
    preparation,
    summary,
    subset,
    submitting,
    hasRetainedConfirmation,
  }: ManualOrganizeConfirmationOptions,
  confirmationBlockedByHistory: boolean,
): ConfirmationBlocker | null {
  if (preview === undefined) return null;
  if (preparation.ended) {
    return {
      reason: "本次整理工作已结束。",
      nextAction: "关闭后从资源库文件页重新选择发起。",
    };
  }
  if (subset.pending) {
    return { reason: subset.copy, nextAction: "" };
  }
  if (preparation.running) {
    return {
      reason: "后台 Worker 仍在准备或分析同一方案。",
      nextAction: "等待当前阶段完成并自动更新后确认。",
    };
  }
  if (!preview.current) {
    if (summary.superseded) {
      return {
        reason: "此计划摘要已被更新取代，当前摘要不能确认。",
        nextAction: "返回逐项复核，保存修正后重新分析生成当前方案。",
      };
    }
    if (summary.files !== null) {
      const { livePending, settledStale } = summary.files;
      if (livePending === 0 && settledStale > 0) {
        const prepare = preparation.action;
        return {
          reason: `本次方案因 ${settledStale} 个已结束文件需要更新。`,
          nextAction:
            prepare?.available === true
              ? "重新分析同一准备生成当前方案后，再确认其余就绪项；已结束项不会重放。"
              : (prepare?.nextAction ??
                "关闭后从资源库文件页重新选择发起新的整理；已结束项不会重放。"),
        };
      }
      if (livePending > 0) {
        return {
          reason: `本次方案有 ${livePending} 个文件未就绪或已失效${
            settledStale > 0 ? `，另有 ${settledStale} 个已结束` : ""
          }。`,
          nextAction:
            "先返回逐项复核处理这些文件，再重新分析生成当前方案；已结束项不会重放。",
        };
      }
    }
    return {
      reason:
        summary.staleItemCount > 0
          ? `本次方案有 ${summary.staleItemCount} 个文件未就绪或已失效。`
          : "本次方案当前不可确认。",
      nextAction:
        summary.staleItemCount > 0
          ? "先返回逐项复核处理这些文件，再重新分析。"
          : "返回逐项复核核对后重新分析。",
    };
  }
  if (preview.truncated) {
    return {
      reason: "本次计划摘要不完整，不能作为执行依据。",
      nextAction: "请缩小范围后重新准备。",
    };
  }
  if (preview.executeAction.available !== true) {
    return {
      reason: preview.executeAction.reason ?? "后端未提供执行操作。",
      nextAction: preview.executeAction.nextAction ?? "",
    };
  }
  if (hasRetainedConfirmation && !submitting) {
    return {
      reason: "原整理提交仍在校对，当前不会重发。",
      nextAction: "等待核对结果，或恢复连接后继续。",
    };
  }
  if (summary.reading || summary.historyReading) {
    return {
      reason: summary.reading
        ? "正在读取决定后的当前方案状态。"
        : "正在读取本方案的受理历史。",
      nextAction: "读取完成后再确认。",
      backgroundRead: summary.historyAvailable,
    };
  }
  if (confirmationBlockedByHistory) {
    return {
      reason: "当前摘要或受理历史尚未读取完成。",
      nextAction: "重新读取摘要后再确认。",
    };
  }
  return null;
}

interface SelectedConfirmation {
  readonly preview: OrganizePreviewModel | undefined;
  readonly submitting: boolean;
  readonly summaryConfirmationBlocker: ConfirmationBlocker | null;
  readonly subsetSelectedCount: number | null;
  readonly selectedCount: number;
  readonly requiresOverwrite: boolean;
  readonly effectiveAllowOverwrite: boolean;
  readonly requiresCleanup: boolean;
  readonly effectiveAllowSourceCleanup: boolean;
}

/** The current selection's blocker, after any summary-wide blocker. */
function getSelectionBlocker({
  preview,
  submitting,
  summaryConfirmationBlocker,
  subsetSelectedCount,
  selectedCount,
  requiresOverwrite,
  effectiveAllowOverwrite,
  requiresCleanup,
  effectiveAllowSourceCleanup,
}: SelectedConfirmation): ConfirmationBlocker | null {
  if (preview === undefined || submitting) return null;
  if (summaryConfirmationBlocker !== null) {
    return summaryConfirmationBlocker;
  }
  if (subsetSelectedCount !== null && selectedCount !== subsetSelectedCount) {
    return {
      reason: "新方案的可确认范围有变化。",
      nextAction: "返回逐项复核，核对各文件后再选择。",
    };
  }
  if (selectedCount === 0) {
    return {
      reason: "当前没有选中任何就绪文件。",
      nextAction: "返回逐项复核并至少纳入一个文件。",
    };
  }
  if (requiresOverwrite && !effectiveAllowOverwrite) {
    return {
      reason: "替换已有目标文件需要明确授权。",
      nextAction: "勾选上方覆盖授权后确认。",
    };
  }
  if (requiresCleanup && !effectiveAllowSourceCleanup) {
    return {
      reason: "删除整理后为空的来源目录需要明确授权。",
      nextAction: "勾选上方清理授权后确认。",
    };
  }
  return null;
}

export function getManualOrganizeConfirmation(
  options: ManualOrganizeConfirmationOptions,
) {
  const {
    preview,
    preparation,
    summary,
    subset,
    submitting,
    hasRetainedConfirmation,
    selection,
    filesReadyCount,
  } = options;
  const {
    itemIds: activeSelection,
    allowOverwrite,
    allowSourceCleanup,
  } = selection;
  const confirmationBlockedByHistory =
    !summary.historyAvailable || preview === undefined || !preview.current;
  const selectionKey = JSON.stringify({
    previewId: preview?.previewId ?? null,
    items: activeSelection,
  });
  const confirmationIsBoundToSelection =
    selection.authorizationKey === selectionKey;
  const effectiveAllowOverwrite =
    confirmationIsBoundToSelection && allowOverwrite;
  const effectiveAllowSourceCleanup =
    confirmationIsBoundToSelection && allowSourceCleanup;
  // The entered selection is recomputed from the same durable reads on every
  // render; these two facts are cheap boolean scans of the current summary.
  const requiresOverwrite = (preview?.items ?? []).some(
    (item) =>
      activeSelection.includes(item.itemId) &&
      item.destructiveImplications?.overwriteRequired === true,
  );
  const requiresCleanup = (preview?.items ?? []).some(
    (item) =>
      activeSelection.includes(item.itemId) &&
      item.destructiveImplications?.sourceCleanupRequired === true,
  );
  const executeDisabled =
    preview === undefined ||
    preview.executeAction.available !== true ||
    preparation.ended ||
    preparation.running ||
    confirmationBlockedByHistory ||
    subset.pending ||
    subset.refreshing ||
    summary.historyReading ||
    submitting ||
    hasRetainedConfirmation ||
    activeSelection.length === 0 ||
    (requiresOverwrite && !effectiveAllowOverwrite) ||
    (requiresCleanup && !effectiveAllowSourceCleanup);

  const summaryConfirmationBlocker = getSummaryBlocker(
    options,
    confirmationBlockedByHistory,
  );
  const confirmationBlocker = getSelectionBlocker({
    preview,
    submitting,
    summaryConfirmationBlocker,
    subsetSelectedCount: subset.selectedCount,
    selectedCount: activeSelection.length,
    requiresOverwrite,
    effectiveAllowOverwrite,
    requiresCleanup,
    effectiveAllowSourceCleanup,
  });
  /**
   * Keep the verified overview counts steady during a read of this same
   * summary. The actual submit still waits for the read above to finish.
   */
  const filesConfirmableCount =
    summaryConfirmationBlocker === null ||
    summaryConfirmationBlocker.backgroundRead === true
      ? filesReadyCount
      : 0;

  return {
    selectionKey,
    effectiveAllowOverwrite,
    effectiveAllowSourceCleanup,
    requiresOverwrite,
    requiresCleanup,
    executeDisabled,
    summaryConfirmationBlocker,
    confirmationBlocker,
    filesConfirmableCount,
  };
}
