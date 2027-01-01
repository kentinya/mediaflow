import type { OrganizeDiscoveryModel } from "../../../entities/operations/discovery";
import type { OriginalRequestReadState } from "./use-manual-organize-plan";

interface PreparationStopReasons {
  readonly primaryLimitStopped: boolean;
  readonly preparationSummaryReadFailed: boolean;
  readonly preparationNoPrimarySources: boolean;
  readonly preparationManualAnalysisAvailable: boolean;
}

export interface PreparationStatusView {
  readonly title: string;
  readonly copy: string;
  readonly tone: "amber" | "blue" | "red";
  readonly busy: boolean;
  readonly icon?: string;
}

interface ManualOrganizePreparationPresentationOptions extends PreparationStopReasons {
  readonly preparation: OrganizeDiscoveryModel | undefined;
  readonly preparationStoppedTitle: string | null;
  readonly primaryLimitAwaitingSettlement: boolean;
  readonly preparationTwoStep: boolean;
  readonly originalRequestState: OriginalRequestReadState | null;
  readonly submitting: boolean;
  readonly showSubmittingFeedback: boolean;
  readonly preparationWorkerBlocking: boolean;
  readonly workerReadFailed: boolean;
  readonly preparationHandoffReadFailed: boolean;
  readonly preparationSourceReadIncomplete: boolean;
}

export function getPreparationStoppedTitle(
  preparation: OrganizeDiscoveryModel | undefined,
  {
    primaryLimitStopped,
    preparationSummaryReadFailed,
    preparationNoPrimarySources,
    preparationManualAnalysisAvailable,
  }: PreparationStopReasons,
): string | null {
  if (preparation === undefined) return null;
  if (primaryLimitStopped) return "超出主文件上限";
  if (preparation.status === "cancelled") return "整理准备已取消";
  if (preparation.progress.materialRefusal !== null) {
    return "未能完整检查所选目录";
  }
  if (
    preparation.status === "failed" &&
    preparation.progress.incompleteReason === "read_failure"
  ) {
    return "未能读取所选来源";
  }
  if (preparation.status === "failed") return "准备失败";
  if (preparationSummaryReadFailed) return "暂时无法读取计划";
  if (preparationNoPrimarySources) {
    return preparation.progress.incomplete
      ? "准备未完成"
      : "未找到可整理的主文件";
  }
  if (preparationManualAnalysisAvailable) return "等待重新运行分析";
  return null;
}

export function describePreparationScope(
  preparationSelection: OrganizeDiscoveryModel["selection"] | undefined,
  submittedCount: number | null,
  showingOriginalScope: boolean,
): string {
  if (preparationSelection !== undefined) {
    const folders = preparationSelection.scopes.filter(
      (scope) => scope.kind === "directory",
    ).length;
    const files = preparationSelection.scopes.length - folders;
    const parts: string[] = [];
    if (folders > 0) parts.push(`${folders} 个文件夹`);
    if (files > 0) parts.push(`${files} 个文件`);
    return parts.length === 0 ? "没有已受理条目" : parts.join("、");
  }
  if (submittedCount !== null) {
    return showingOriginalScope
      ? `${submittedCount} 个所选条目`
      : `${submittedCount} 项待受理`;
  }
  return "—";
}

function preparationStepFor({
  preparation,
  preparationTwoStep,
  originalRequestState,
  preparationWorkerBlocking,
  preparationStoppedTitle,
  preparationSummaryReadFailed,
  preparationSourceReadIncomplete,
  showSubmittingFeedback,
  submitting,
}: ManualOrganizePreparationPresentationOptions): 1 | 2 | null {
  if (!preparationTwoStep || originalRequestState !== null) return null;
  if (
    preparationWorkerBlocking ||
    preparationStoppedTitle !== null ||
    preparationSummaryReadFailed ||
    preparationSourceReadIncomplete
  ) {
    return null;
  }
  if (showSubmittingFeedback || submitting) return 1;
  if (preparation === undefined) return 1;
  switch (preparation.status) {
    case "queued":
    case "running":
    case "waiting_stability":
      return 1;
    case "analyzing":
    case "completed":
    case "partial_success":
      return 2;
    default:
      return null;
  }
}

function preparationStatusFor({
  preparation,
  preparationHandoffReadFailed,
  preparationWorkerBlocking,
  workerReadFailed,
  preparationStoppedTitle,
  primaryLimitStopped,
  primaryLimitAwaitingSettlement,
  preparationSummaryReadFailed,
  preparationManualAnalysisAvailable,
  preparationNoPrimarySources,
  originalRequestState,
  showSubmittingFeedback,
  submitting,
  preparationSourceReadIncomplete,
}: ManualOrganizePreparationPresentationOptions): PreparationStatusView | null {
  if (preparationHandoffReadFailed) {
    return {
      title: "暂时无法核对准备状态",
      copy: "原计划摘要已读取；未能通过同一读口确认同一准备和关联任务当前是否仍可继续，暂不进入复核。",
      tone: "amber",
      busy: false,
      icon: "!",
    };
  }
  if (preparationWorkerBlocking) {
    return {
      title: "后台暂不可用",
      copy: workerReadFailed
        ? "暂时无法读取原请求。已保存的范围保持不变，请再次核对。"
        : "原请求已保存，当前没有可用的后台。联系管理员恢复后，可以继续读取这次准备。",
      tone: "amber",
      busy: false,
      icon: "!",
    };
  }
  if (preparationStoppedTitle !== null) {
    const copy = primaryLimitStopped
      ? primaryLimitAwaitingSettlement
        ? "检查已在主文件数量上限处停止；正在结束关联任务，结束后请缩小选择范围重新发起。"
        : "找到第 101 个主文件后已停止检查，整批未进入执行。任务已结束，可以缩小原选择后重新发起。"
      : preparationSummaryReadFailed
        ? "计划已经生成，已保存的范围与选择仍在。重新读取原计划即可继续核对。"
        : preparationManualAnalysisAvailable
          ? "后台当前没有继续生成方案；无需重新提交，可重新运行同一零变更分析。"
          : preparationNoPrimarySources
            ? "检查完成，所选范围内没有可整理的主文件。本次未生成方案，文件仍在原处。"
            : preparation?.status === "cancelled"
              ? preparation.previewId === null
                ? "后台已停止检查。本次未生成可确认方案，原文件仍在。"
                : "后台已停止检查，原文件仍在。可在任务详情查看结果。"
              : preparation?.progress.incompleteReason === "read_failure"
                ? "本次未生成整理方案，文件未变更。请恢复来源读取后，从文件页重新发起。"
                : preparation?.progress.incomplete
                  ? "遍历达到范围限制，本次未产生可确认方案，也未变更媒体。回到文件页缩小范围。"
                  : "后台检查未完成，没有产生可确认方案，也未修改文件；请重新读取或从文件页重新发起。";
    return {
      title: preparationStoppedTitle,
      copy,
      tone:
        preparation?.status === "cancelled" ||
        preparationNoPrimarySources ||
        preparationManualAnalysisAvailable ||
        preparationSummaryReadFailed
          ? "amber"
          : "red",
      busy: false,
      icon: preparation?.status === "cancelled" ? "■" : "!",
    };
  }
  if (originalRequestState === "checking") {
    return {
      title: "正在核对原整理请求",
      copy: "系统正在读取原提交的受理结果。核对期间保留原选择。",
      tone: "amber",
      busy: true,
    };
  }
  if (originalRequestState !== null) {
    return {
      title:
        originalRequestState === "unavailable"
          ? "暂时无法核对原整理请求"
          : "未查到原整理请求的受理记录",
      copy: "原选择已保留。可以再次核对，也可以关闭后到任务中心查看。",
      tone: "amber",
      busy: false,
    };
  }
  if (showSubmittingFeedback || submitting) {
    return {
      title: "正在提交整理申请",
      copy: "提交后读取持久准备状态；此阶段不会修改任何文件。",
      tone: "blue",
      busy: true,
    };
  }
  if (preparation === undefined) {
    return {
      title: "正在读取准备状态",
      copy: "读取同一整理准备的持久状态，不会重新提交申请。",
      tone: "blue",
      busy: true,
    };
  }
  if (preparationSourceReadIncomplete) {
    return {
      title:
        preparation.progress.errorEntries === 1
          ? "有一个来源暂时无法读取"
          : "部分来源暂时无法读取",
      copy: "该文件不可纳入本批。已完成检查的其他文件仍可继续生成方案。",
      tone: "amber",
      busy: true,
    };
  }
  switch (preparation.status) {
    case "queued":
      return {
        title: "已受理，等待后台处理",
        copy: "请求已保存，后台开始处理后会更新这里的进度。",
        tone: "blue",
        busy: true,
      };
    case "running":
      return {
        title: "检查所选范围",
        copy: "正在核对主文件与关联附件。方案生成后，可以逐项确认整理方式。",
        tone: "blue",
        busy: true,
      };
    case "waiting_stability":
      return {
        title: "正在等待来源文件稳定",
        copy: "来源仍在写入或等待稳定条件。后台会在文件稳定后继续核对。",
        tone: "blue",
        busy: true,
      };
    case "analyzing":
      return {
        title: "生成整理方案",
        copy: "范围已核对。正在根据此任务的规则确定来源、目标和操作。",
        tone: "blue",
        busy: true,
      };
    case "completed":
    case "partial_success":
      return preparation.previewId === null
        ? preparation.frozen
          ? {
              title: "生成整理方案",
              copy: "范围已核对。正在根据此任务的规则确定来源、目标和操作。",
              tone: "blue",
              busy: true,
            }
          : {
              title: "准备已完成，等待生成方案",
              copy: "所选范围已检查；后台开始分析后会继续读取同一准备，无需重复提交。",
              tone: "blue",
              busy: true,
            }
        : {
            title: "正在读取整理方案",
            copy: "后台已生成方案。读取完成后可以核对逐项结果。",
            tone: "blue",
            busy: true,
          };
    default:
      return null;
  }
}

function preparationProgressFor({
  preparation,
  showSubmittingFeedback,
  preparationWorkerBlocking,
  originalRequestState,
  submitting,
  preparationStoppedTitle,
  primaryLimitStopped,
  preparationSummaryReadFailed,
  preparationNoPrimarySources,
  preparationSourceReadIncomplete,
  preparationHandoffReadFailed,
}: ManualOrganizePreparationPresentationOptions): string {
  if (showSubmittingFeedback) return "等待受理结果";
  if (preparationWorkerBlocking) return "当前等待后台恢复";
  if (preparation === undefined) {
    if (originalRequestState === "checking") return "原请求结果待核对";
    if (originalRequestState !== null) return "受理结果未确认";
    return submitting ? "等待受理结果" : "正在读取";
  }
  if (preparationStoppedTitle !== null) {
    return primaryLimitStopped
      ? "上限 100 个 · 找到至少 101 个"
      : preparation?.status === "cancelled"
        ? "在准备阶段停止"
        : preparationSummaryReadFailed
          ? "原计划已生成"
          : preparationNoPrimarySources
            ? "找到 0 个主文件"
            : preparation?.progress.incompleteReason === "read_failure"
              ? "读取来源时停止"
              : preparation?.progress.materialRefusal !== null
                ? "发现范围不完整"
                : "准备已停止";
  }
  const preparationPrimarySourceCount = preparation.progress.primarySources;
  const found =
    preparationPrimarySourceCount > 0
      ? `已找到 ${preparationPrimarySourceCount} 个主文件`
      : "尚未产生主文件数量";
  const unstable =
    preparation.progress.unstableEntries > 0
      ? ` · ${preparation.progress.unstableEntries} 个仍在等待稳定`
      : "";
  const readFailures =
    preparation.progress.errorEntries > 0
      ? ` · ${preparation.progress.errorEntries} 个读取失败`
      : "";
  const counts = `${found}${unstable}${readFailures}`;
  if (preparationSourceReadIncomplete) {
    return `${preparationPrimarySourceCount} 个主文件检查完成${readFailures}`;
  }
  if (preparation.previewId !== null)
    return preparationHandoffReadFailed
      ? "计划已生成 · 准备状态待重新核对"
      : "计划已生成 · 正在读取";
  if (preparation.frozen) return `${counts} · 来源已冻结，正在分析`;
  switch (preparation.status) {
    case "queued":
      return `${counts} · 等待开始检查`;
    case "running":
      return `${counts} · 正在检查所选范围`;
    case "waiting_stability":
      return `${counts} · 等待来源文件稳定`;
    case "analyzing":
      return `${counts} · 正在分析并生成方案`;
    case "completed":
    case "partial_success":
      return `${counts} · 准备已完成`;
    default:
      return counts;
  }
}

/**
 * The one preparation status region shared by the Files and Task Center
 * hosts. Both read the same admission, walk, plan association and summary
 * readback; only the later handoff differs (overview vs. managed review).
 * An unknown primary count stays an actual stage instead of a fabricated
 * zero or percentage.
 */
export function presentManualOrganizePreparation(
  options: ManualOrganizePreparationPresentationOptions,
) {
  return {
    preparationStep: preparationStepFor(options),
    preparationStatusView: preparationStatusFor(options),
    preparationProgressText: preparationProgressFor(options),
  };
}
