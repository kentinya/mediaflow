import {
  type RunItemEvidence,
  RUN_ITEM_STATUS_LABELS,
  type RunItemsPage,
} from "../../../entities/operations/run-detail";

/** A settled processing attempt that owes a durable Result row. */
export const RESULT_OWING_ITEM_STATUSES = new Set([
  "success",
  "partial",
  "failed",
]);

export function evidenceMissingResult(evidence: RunItemEvidence): boolean {
  return (
    RESULT_OWING_ITEM_STATUSES.has(evidence.item.status) &&
    (evidence.item.stage === "technical_stop" ||
      evidence.results[0]?.status.toLowerCase() !== evidence.item.status)
  );
}

/** A terminal status whose replay restriction is technical, not a current task. */
const NO_REPLAY_ITEM_STATUSES = new Set([
  "success",
  "skipped",
  "ignored",
  "cancelled",
  "dry_run",
]);

/** A persisted effect that still cannot be treated as a confirmed result. */
export function effectUnconfirmed(
  certainty: string | null | undefined,
): boolean {
  return certainty === "attempted_unverified" || certainty === "unknown";
}

/** The last path segment an operator recognises as the processed file. */
export function fileNameOf(path: string): string {
  const segments = path.split(/[\\/]/).filter((segment) => segment !== "");
  return segments.at(-1) ?? path;
}

/**
 * One file's readable outcome, derived only from its durable status and
 * Result rows. An ended attempt without a Result is never presented as a
 * success, and an attempted-but-unverified effect is never presented as a
 * confirmed result. The sentence is the concrete state of this file, not a
 * standing tutorial about the statistics.
 */
export function itemOutcome(
  evidence: RunItemEvidence,
  status: string,
  missingResult: boolean,
): {
  readonly text: string;
  readonly tone: "normal" | "warning" | "error";
} {
  if (evidence.checkpoint.confirmationExpired) {
    return { text: "未执行", tone: "normal" };
  }
  const certainty = evidence.checkpoint.effectCertainty;
  const resultOwing = RESULT_OWING_ITEM_STATUSES.has(status);
  if (missingResult) {
    return { text: "文件结果缺失", tone: "warning" };
  }
  if (
    resultOwing &&
    (effectUnconfirmed(certainty) ||
      (status === "success" && certainty !== "verified_complete"))
  ) {
    return { text: "目标文件结果尚未确认", tone: "warning" };
  }
  if (status === "success") {
    return { text: "文件已整理", tone: "normal" };
  }
  if (status === "partial") {
    return { text: "部分文件已完成", tone: "warning" };
  }
  if (status === "failed") {
    return { text: "处理失败", tone: "error" };
  }
  if (status === "cancelled") {
    return { text: "已取消", tone: "normal" };
  }
  if (status === "skipped") {
    return { text: "已跳过", tone: "normal" };
  }
  if (status === "ignored") {
    return { text: "已忽略", tone: "normal" };
  }
  if (status === "dry_run") {
    return { text: "分析完成（未执行整理）", tone: "normal" };
  }
  return { text: RUN_ITEM_STATUS_LABELS[status] ?? status, tone: "normal" };
}

export function itemRowReading(
  item: RunItemsPage["items"][number],
  remainingFilesReady: boolean,
): {
  readonly disposition: string;
  readonly tone: "normal" | "warning" | "error" | "muted";
} {
  if (item.checkpoint?.confirmationExpired) {
    return { disposition: "未执行", tone: "muted" };
  }
  const status = item.status;
  const certainty = item.checkpoint?.effectCertainty ?? null;
  const publication = item.failure?.resultPublication;
  if (publication !== undefined) {
    return {
      disposition:
        !publication.primaryCompleted && effectUnconfirmed(certainty)
          ? "文件效果待核对"
          : "结果写入失败",
      tone: "warning",
    };
  }
  if (item.missingResult === true && RESULT_OWING_ITEM_STATUSES.has(status)) {
    return {
      disposition: "文件结果缺失",
      tone: "warning",
    };
  }
  const unconfirmed =
    effectUnconfirmed(certainty) ||
    (status === "success" && certainty === "none");
  const disposition =
    RUN_ITEM_STATUS_LABELS[status] ??
    (status === "dry_run" ? "分析完成" : status);
  const blocker = item.checkpoint?.blockerKind ?? null;
  if (blocker !== null) {
    return {
      disposition,
      tone: "warning",
    };
  }
  if (item.failure !== null) {
    // Keep effect uncertainty visible beside the failure status.
    return {
      disposition: unconfirmed ? `${disposition}（效果未确认）` : disposition,
      tone: unconfirmed ? "warning" : "error",
    };
  }
  if (status === "success") {
    if (certainty === "verified_complete") {
      return { disposition: "已验证成功", tone: "normal" };
    }
    if (unconfirmed) {
      return {
        disposition: "效果未确认",
        tone: "warning",
      };
    }
    return { disposition, tone: "normal" };
  }
  if (status === "partial") {
    return {
      disposition: unconfirmed ? "部分完成（效果未确认）" : "部分完成",
      tone: "warning",
    };
  }
  if (status === "failed") {
    if (unconfirmed) {
      return {
        disposition: "失败（效果未确认）",
        tone: "warning",
      };
    }
    return { disposition: "失败", tone: "error" };
  }
  if (status === "skipped") {
    return { disposition: "已跳过", tone: "muted" };
  }
  if (status === "ignored") {
    return { disposition: "已忽略", tone: "muted" };
  }
  if (status === "cancelled") {
    return { disposition: "已取消", tone: "muted" };
  }
  if (status === "dry_run") {
    return { disposition: "分析完成", tone: "muted" };
  }
  if (
    !NO_REPLAY_ITEM_STATUSES.has(status) &&
    item.checkpoint?.refusalReason != null
  ) {
    return {
      disposition,
      tone: "warning",
    };
  }
  if (status === "waiting_confirm" && remainingFilesReady) {
    return {
      disposition: "可确认",
      tone: "warning",
    };
  }
  if (status.startsWith("waiting")) {
    return { disposition, tone: "warning" };
  }
  return {
    disposition,
    tone: status === "pending" || status === "processing" ? "muted" : "normal",
  };
}
