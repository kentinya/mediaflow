import {
  TERMINAL_RUN_STATUSES,
  type RunSummary,
} from "../../../entities/operations/run";
import type { RunPreparationStage } from "./use-run-detail-preparation";

/** The visual tone of the one status-and-progress card. */
type RunStatusTone =
  "pending" | "running" | "attention" | "success" | "failure" | "neutral";

/**
 * The card tone comes only from the durable flow status and its independent
 * file facts. A completed flow with mixed or unconfirmed files is not painted
 * as an all-success card; a failed/cancelled flow never turns green.
 */
export function runStatusTone(run: RunSummary): RunStatusTone {
  if (run.status === "failed") return "failure";
  if (run.status === "cancelled") return "attention";
  if (run.status === "running") return "running";
  if (run.status === "waiting" || run.attention) return "attention";
  if (run.status === "pending") return "pending";
  if (run.status === "completed") {
    if (run.recoveredCompletion) return "success";
    if (
      (run.fileResultCounts?.partial ?? run.partialItems ?? 0) > 0 ||
      (run.fileResultCounts?.failed ?? run.failedOnlyItems ?? 0) > 0 ||
      (run.fileResultCounts?.uncertain ?? run.uncertainEffectItems ?? 0) > 0 ||
      (run.fileResultCounts?.missing ?? run.missingResultItems ?? 0) > 0 ||
      run.problemTypes.length > 0
    ) {
      return "attention";
    }
    if ((run.fileResultCounts?.success ?? run.successItems ?? 0) > 0)
      return "success";
  }
  return "neutral";
}

/** How many durable items are in the waiting disposition, if published. */
function waitingItemCount(run: RunSummary): number | null {
  if (run.progress?.available !== true) return null;
  return run.progress.dispositions.waiting;
}

/**
 * Whether the waiting disposition is the exact Files confirmation the shared
 * "继续整理" action opens. The plan read supplies the current candidate range;
 * before that read settles, only an organize-kind progress model with an open
 * continuation and no current business problem can name the waiters as the
 * same Files confirmation. A recognition/metadata/classification wait is not
 * a plan to confirm.
 */
export function waitingConfirmationOpen(run: RunSummary): boolean {
  return (
    run.filesPreparation?.continuable === true &&
    run.progress?.available === true &&
    run.progress.kind === "organize" &&
    run.progress.dispositions.waiting > 0 &&
    run.problemTypes.length === 0
  );
}

/** The actual preparation stage, never an execution claim it has not reached. */
function preparationHeadline(stage: RunPreparationStage): {
  readonly title: string;
  readonly copy: string;
} {
  switch (stage) {
    case "reading":
      return {
        title: "正在读取准备状态",
        copy: "任务状态与文件结果以下方持久记录为准。",
      };
    case "unreadable":
      return {
        title: "准备状态暂时无法读取",
        copy: "任务状态与文件结果以下方持久记录为准。",
      };
    case "queued":
      return {
        title: "准备已受理，正在排队",
        copy: "后台尚未开始检查所选文件；确认前不会执行整理。",
      };
    case "discovering":
      return {
        title: "正在检查所选文件",
        copy: "检查完成后继续分析与生成方案；确认前不会执行整理。",
      };
    case "waiting-stability":
      return {
        title: "正在等待来源文件稳定",
        copy: "文件稳定后继续检查所选范围；确认前不会执行整理。",
      };
    case "analyzing":
      return {
        title: "正在分析并生成方案",
        copy: "方案生成后可核对并确认整理；确认前不会执行整理。",
      };
    case "plan-pending":
      return {
        title: "准备已完成，等待生成方案",
        copy: "后台生成方案后才能确认整理；确认前不会执行整理。",
      };
    case "plan-frozen":
      return {
        title: "正在生成整理方案",
        copy: "来源已冻结，方案生成后在本页核对；确认前不会执行整理。",
      };
    case "stopped":
      return {
        title: "准备未完成",
        copy: "本次没有生成可确认方案。可展开对应文件的证据查看原因。",
      };
  }
}

export interface RunHeadline {
  readonly compactProgress?: boolean;
  readonly remainingFilesReady?: boolean;
  readonly title: string;
  readonly copy: string;
  readonly tone?: RunStatusTone;
  readonly showContinue?: boolean;
}

const FILE_RECOVERY_HEADLINE: RunHeadline = {
  title: "等待处理",
  copy: "在下方展开对应文件的证据，查看原因和可用操作。",
  tone: "attention",
  compactProgress: true,
};

/** The waiting title and its exact range, never a whole-Task running guess. */
function waitingHeadline(
  run: RunSummary,
  waiting: number,
  mixed: boolean,
  planCandidateCount: number | null,
  preparationStage: RunPreparationStage | null,
  canConfirmOrganize: boolean,
): RunHeadline {
  if (
    run.progress?.available === true &&
    run.progress.filesRecoveryConfirmationPending
  ) {
    return {
      title: mixed ? "部分文件等待确认" : "等待确认",
      copy: "在下方展开对应文件的证据，核对新方案并确认继续整理。",
      tone: "attention",
      compactProgress: true,
    };
  }
  // The current plan is the exact confirmable range once it is readable. A
  // pending/failed plan read never guesses: the durable waiting count and the
  // existing continuation remain the verifiable facts.
  const confirmableRange =
    planCandidateCount ?? (waitingConfirmationOpen(run) ? waiting : 0);
  const remaining = Math.max(waiting - confirmableRange, 0);
  const confirmed = run.manualOrganizeSubmissions.length;
  const prefix = confirmed > 0 ? `已有 ${confirmed} 次确认记录被受理；` : "";
  if (mixed) {
    if (confirmableRange > 0) {
      return {
        title: "部分文件等待确认",
        copy: `${prefix}${confirmableRange} 个文件等待确认${remaining > 0 ? `，另有 ${remaining} 个等待处理` : ""}，其余文件正在处理或排队；已执行文件的结果保留在下方。`,
      };
    }
    return {
      title: "部分文件等待处理",
      copy: `${prefix}${waiting} 个文件等待处理，其余文件正在处理或排队；已执行文件的结果保留在下方。`,
      compactProgress: run.problemTypes.length > 0,
      tone: "attention",
    };
  }
  if (confirmableRange > 0) {
    const showContinue =
      canConfirmOrganize &&
      run.filesPreparation?.continuable === true &&
      run.lifecycle?.cancellationRequested !== true;
    const nextStep = showContinue
      ? `点击右上角「继续整理」，核对 ${confirmableRange} 个文件的方案。`
      : "在下方展开对应文件的证据，核对方案。";
    const settledSubset =
      confirmed > 0 &&
      remaining === 0 &&
      run.problemTypes.length === 0 &&
      run.progress?.available === true &&
      run.progress.processed !== null &&
      run.progress.processed > waiting;
    return {
      title: "等待确认",
      remainingFilesReady: settledSubset,
      compactProgress:
        settledSubset ||
        (preparationStage === null &&
          confirmed === 0 &&
          remaining === 0 &&
          run.problemTypes.length === 0),
      copy: `${settledSubset ? "" : prefix}${remaining > 0 ? `${confirmableRange} 个文件可确认，另有 ${remaining} 个等待处理。` : ""}${nextStep}`,
      tone: "attention",
      showContinue,
    };
  }
  if (run.problemTypes.length > 0) {
    return FILE_RECOVERY_HEADLINE;
  }
  return {
    title: "等待处理",
    copy: `${prefix}${waiting} 个文件尚未结束。可展开对应文件的证据查看当前状态。`,
  };
}

/** The card title and its one-sentence truthful explanation. */
export function runStatusHeadline(
  run: RunSummary,
  planCandidateCount: number | null,
  preparationStage: RunPreparationStage | null,
  canConfirmOrganize: boolean,
): RunHeadline {
  const success = run.fileResultCounts?.success ?? run.successItems ?? 0;
  const partial = run.fileResultCounts?.partial ?? run.partialItems ?? 0;
  const failed = run.fileResultCounts?.failed ?? run.failedOnlyItems ?? 0;
  const uncertain =
    run.fileResultCounts?.uncertain ?? run.uncertainEffectItems ?? 0;
  const missing = run.fileResultCounts?.missing ?? run.missingResultItems ?? 0;
  const waiting = waitingItemCount(run);
  // A known pre-plan stage (queued/discovering/analyzing/..., including a
  // stopped preparation) is the durable proof that no plan exists yet, so it
  // wins over a fallback confirmation guess. A reading/unreadable preparation
  // proves nothing and falls through to the accepted waiting evidence instead
  // of inventing a stage.
  const knownPreparation =
    preparationStage !== null &&
    preparationStage !== "reading" &&
    preparationStage !== "unreadable";
  const progress = run.progress?.available === true ? run.progress : null;
  const queued =
    progress !== null &&
    progress.dispositions.active === 0 &&
    progress.dispositions.pending > 0;
  const organizeQueued: RunHeadline = {
    title: "已受理，等待执行",
    copy: "",
    compactProgress: true,
  };
  // While a saved decision is being analyzed its item can move out of the
  // waiting disposition. The durable problem still belongs to this file,
  // and its analysis stage is shown in the expanded evidence.
  if (
    !TERMINAL_RUN_STATUSES.includes(run.status) &&
    run.problemTypes.length > 0 &&
    (preparationStage === "analyzing" || (!knownPreparation && waiting === 0))
  ) {
    return FILE_RECOVERY_HEADLINE;
  }
  switch (run.status) {
    case "completed":
      if (run.recoveredCompletion) {
        return {
          title: "流程已完成（恢复成功）",
          copy: "必要文件效果均已验证，原处理记录仍可查阅。",
        };
      }
      if (uncertain > 0) {
        return {
          title: "流程已完成，文件效果待核对",
          copy: "执行已尝试但目标效果尚未确认；展开文件证据核对，不要直接重放。",
        };
      }
      if (missing > 0) {
        return {
          title: "流程已完成，有文件结果缺失",
          copy: "展开文件证据，查看最后已知状态。",
        };
      }
      if (partial > 0 || (failed > 0 && success > 0)) {
        return {
          title: "流程已完成，文件结果不一",
          copy: "展开对应文件的证据，核对失败原因或附件结果。",
        };
      }
      if (failed > 0) {
        return {
          title: "流程已完成，有文件失败",
          copy: "展开失败文件的证据，查看失败阶段和已知影响。",
        };
      }
      if (success > 0) {
        return { title: "流程已完成", copy: "" };
      }
      if (run.problemTypes.length > 0) {
        return {
          title: "流程已完成，仍有待处理项",
          copy: "同一任务的问题保留在对应文件中，可逐项处理。",
        };
      }
      if (run.progress?.available === true) {
        const control =
          run.progress.dispositions.skipped +
          run.progress.dispositions.ignored +
          run.progress.dispositions.cancelled;
        if (control > 0) {
          return {
            title: "流程已完成，没有执行文件操作",
            copy: "跳过与忽略决定保留在原任务。",
          };
        }
      }
      return {
        title: "流程已完成",
        copy:
          run.totalItems === 0
            ? "该任务没有需要处理的文件。"
            : "该任务没有记录成功的文件操作。",
      };
    case "failed":
      return run.filesPreparationPrimaryLimit
        ? {
            title: "准备阶段超限，本次未执行整理",
            copy: "最多支持 100 个主文件，请缩小选择范围后重新发起。",
          }
        : {
            title: "任务流程失败",
            copy: "流程在结束前失败；各文件已验证的效果仍可查阅。",
          };
    case "cancelled":
      return {
        title: "任务已取消",
        copy: "未开始的操作已停止，已完成的文件效果继续保留。",
      };
    case "running": {
      if (knownPreparation) {
        return preparationHeadline(preparationStage);
      }
      if (run.progress?.available === true && waiting !== null && waiting > 0) {
        const active =
          run.progress.dispositions.active + run.progress.dispositions.pending;
        return waitingHeadline(
          run,
          waiting,
          active > 0,
          planCandidateCount,
          preparationStage,
          canConfirmOrganize,
        );
      }
      // Only a reading/unreadable preparation remains here; a published
      // waiting range above is the stronger verifiable fact.
      if (preparationStage !== null) {
        return preparationHeadline(preparationStage);
      }
      if (queued) {
        return progress?.kind === "organize"
          ? organizeQueued
          : {
              title: "已受理，等待执行",
              copy: "后台尚未开始处理这些文件；文件结果将在执行后独立记录。",
            };
      }
      if (run.currentStage === "organizing") {
        return {
          title: "正在整理文件",
          copy: "",
          compactProgress: progress?.kind === "organize",
        };
      }
      if (run.currentStage === "scanning") {
        return {
          title: "正在扫描文件",
          copy: "扫描完成后继续分析与整理；文件结果以后端记录为准。",
        };
      }
      if (run.currentStage === "processing") {
        return {
          title: "正在分析文件",
          copy: "分析完成后继续整理；文件结果以后端记录为准。",
        };
      }
      if (run.currentStage === "multiple") {
        return {
          title: "正在处理多个阶段",
          copy: "文件结果与后续阶段以后端记录为准。",
        };
      }
      return {
        title: "正在处理",
        copy: "文件结果与当前阶段以后端记录为准。",
      };
    }
    case "waiting":
    case "pending":
      if (knownPreparation) {
        return preparationHeadline(preparationStage);
      }
      if (waiting !== null && waiting > 0) {
        const mixed =
          run.progress?.available === true &&
          run.progress.dispositions.active + run.progress.dispositions.pending >
            0;
        return waitingHeadline(
          run,
          waiting,
          mixed,
          planCandidateCount,
          preparationStage,
          canConfirmOrganize,
        );
      }
      if (preparationStage !== null) {
        return preparationHeadline(preparationStage);
      }
      if (run.status === "pending" && queued && progress?.kind === "organize") {
        return organizeQueued;
      }
      return run.status === "waiting"
        ? {
            title: "等待处理",
            copy: "同一任务仍有文件需要决定或确认。",
          }
        : {
            title: "已受理，等待执行",
            copy: "后台尚未开始处理；文件结果将在执行后独立记录。",
          };
    default:
      return {
        title: "任务状态证据不足",
        copy: "当前读取没有足够的流程证据，已记录的文件结果仍可查阅。",
      };
  }
}
