import {
  RUN_STATUS_LABELS,
  type RunStatus,
  type RunSummary,
} from "../../../entities/operations/run";

export function openRunProgressLabel(
  settled: number,
  status?: RunStatus,
): string {
  return settled === 0 && status === "pending"
    ? "等待开始"
    : `已处理 ${settled} 个文件`;
}

/** The durable status label, including the bounded preparation refusal fact. */
export function runStatusLabel(run: RunSummary): string {
  if (run.status === "failed" && run.filesPreparationPrimaryLimit) {
    return "失败／准备阶段超限";
  }
  return RUN_STATUS_LABELS[run.status];
}

/** Chinese business label of one run's operation kind. */
export function commandLabelOf(run: RunSummary): string {
  if (run.commandLabel !== null) {
    return run.commandLabel;
  }
  // An unknown legacy command stays honest: show the recorded identity
  // bounded, never a guessed business meaning.
  return run.command ?? "未知操作";
}
