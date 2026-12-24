import type {
  RunFileResultCounts,
  RunStatus,
} from "../../../entities/operations/run";
import {
  type RunProgress,
  RUN_DISPOSITION_LABELS,
  type RunProgressAvailable,
} from "../../../entities/operations/run-detail";

/**
 * The independent file outcomes of one run, published beside the flow status
 * and the processed range. Every number is its own durable facet: a partial
 * file is never counted as a success or as a plain failure, an uncertain
 * effect is not a success, and an ended attempt without a Result is not zero.
 */
export interface RunFileResults {
  readonly success: number | null;
  readonly partial: number | null;
  readonly failed: number | null;
  readonly uncertain: number | null;
  readonly missingResult: number | null;
  readonly fileResultCounts?: RunFileResultCounts | null;
}

/**
 * The pre-execution stage that owns the processed range.
 *
 * `preparing` is this Task's own Files preparation before a plan exists;
 * `confirming` is the current plan's still-unconfirmed candidate range.
 * Neither stage has executed the waiting files, so the count must name that
 * basis instead of borrowing the execution's own accounting.
 */
export type RunProgressPhase = "preparing" | "confirming";

/**
 * The processed range of the flow. It states how far processing got, not a
 * success rate; the independent per-file outcomes live in the next block.
 * Only a pending/active/waiting remainder is mentioned here, because those
 * are flow states rather than file results.
 */
export function RunProgressCard({
  progress,
  status,
  confirmableWaiting,
  phase,
  compactProgress,
}: {
  readonly progress: RunProgress | null;
  readonly status?: RunStatus;
  readonly confirmableWaiting: number | null;
  readonly compactProgress: boolean;
  readonly phase: RunProgressPhase | null;
}) {
  if (progress === null || !progress.available) {
    return (
      <section className="mf-run-progress" aria-label="处理进度">
        <p className="mf-run-progress-line">
          <strong>处理进度</strong>
          <span>进度证据不可用</span>
        </p>
        <p className="mf-dashboard-meta">
          {progress !== null && !progress.available
            ? progress.reason
            : "该运行没有可发布的持久进度证据。"}
        </p>
      </section>
    );
  }
  if (
    compactProgress &&
    !progress.indeterminate &&
    progress.knownTotal !== null &&
    progress.processed !== null &&
    (progress.scanErrors ?? 0) === 0
  ) {
    // The published processed range includes waiting items. Only settled
    // dispositions count toward the main-file result progress here.
    const settled = Math.max(
      0,
      progress.processed - progress.dispositions.waiting,
    );
    return (
      <section className="mf-run-progress" aria-label="处理进度">
        <p className="mf-run-progress-line">
          <strong>处理进度</strong>
          <span>
            {settled} / {progress.knownTotal} 个主文件
          </span>
        </p>
      </section>
    );
  }
  // The waiting disposition already counts as processed. Only an organize
  // read with a live continuation and no current business problem names those
  // waiters as the exact Files confirmation; every other wait stays a general
  // pending decision. The flow status never turns the range into a success
  // rate, and a published execution range stays the backend's own progress.
  const waiting = progress.dispositions.waiting;
  const active = progress.dispositions.active + progress.dispositions.pending;
  const confirmable =
    confirmableWaiting !== null &&
    confirmableWaiting > 0 &&
    status !== "completed" &&
    status !== "failed" &&
    status !== "cancelled"
      ? Math.min(confirmableWaiting, waiting)
      : null;
  const remainingWait = waiting - (confirmable ?? 0);
  // The count is pre-execution while this Task's own Files preparation has
  // no plan yet or while the current plan's files still wait for the
  // operator's explicit confirmation. The waiting disposition is already
  // part of `processed`, so the number itself is the backend's; only its
  // basis is named from the stage instead of being called organize execution.
  const preExecution = phase !== null;
  const waitingNote =
    waiting > 0
      ? confirmable !== null
        ? remainingWait > 0
          ? `，含 ${confirmable} 个等待确认、${remainingWait} 个等待处理`
          : `，含 ${waiting} 个等待确认`
        : `，含 ${waiting} 个等待处理`
      : "";
  const basisEnd = preExecution
    ? active > 0
      ? "；其余尚未结束"
      : ""
    : active > 0
      ? "；其余正在处理"
      : confirmable !== null && remainingWait === 0
        ? "，确认前不执行文件操作"
        : "；尚未结束";
  const basisNote = preExecution
    ? waiting > 0
      ? `（准备与分析计数${waitingNote}${basisEnd}）`
      : active > 0
        ? "（准备与分析计数；其余尚未结束）"
        : "（准备与分析计数，尚未进入执行）"
    : waiting > 0
      ? progress.kind === "organize"
        ? `（整理计数${waitingNote}${basisEnd}）`
        : progress.kind === "analysis"
          ? `（分析计数${waitingNote}）`
          : `（已处理范围${waitingNote}）`
      : "";
  // A formal Result row proves execution; a preparation/analysis failure can
  // settle as failed/partial without one. A skipped or pre-mutation result has
  // no file operation, so only the latest mutation-attempt effect facets name
  // the executed files. The remaining confirmation is named separately so one
  // full bar can never imply that those waiters were executed.
  const executedFiles = Object.entries(progress.effectCounts)
    .filter(([certainty]) => certainty !== "none")
    .reduce((sum, [, count]) => sum + count, 0);
  const recordedResults = progress.resultsTotal;
  const pendingConfirmation =
    phase === "confirming" && confirmable !== null && confirmable > 0
      ? confirmable
      : null;
  return (
    <section className="mf-run-progress" aria-label="处理进度">
      <p className="mf-run-progress-line">
        <strong>处理进度</strong>
        {progress.indeterminate || progress.knownTotal === null ? (
          <span>
            总数未知
            {progress.scanDiscoveryComplete === false
              ? "（文件发现仍在进行）"
              : "（该任务尚无可知的总数）"}
          </span>
        ) : (
          <span>
            {preExecution ? "已进入准备与分析" : "已处理"} {progress.processed}{" "}
            / {progress.knownTotal} 个{progress.unit}
            {basisNote}
          </span>
        )}
      </p>
      {!progress.indeterminate && progress.knownTotal !== null && (
        <>
          {pendingConfirmation !== null && (
            <p className="mf-dashboard-meta">
              {executedFiles > 0
                ? `已执行 ${executedFiles} 个文件；`
                : recordedResults > 0
                  ? "已有文件结果，本次未执行文件操作；"
                  : "尚未执行文件操作，暂无文件结果；"}
              {pendingConfirmation} 个文件等待确认，确认前不执行文件操作。
            </p>
          )}
          {progress.dispositions.active > 0 && (
            <p className="mf-dashboard-meta">
              {RUN_DISPOSITION_LABELS.active} {progress.dispositions.active}
            </p>
          )}
        </>
      )}
      {progress.scanErrors !== null && progress.scanErrors > 0 && (
        <p className="mf-run-outcome mf-run-outcome-warning">
          扫描错误 {progress.scanErrors}
        </p>
      )}
    </section>
  );
}

/**
 * The success cell names the accounting basis of the published count: only an
 * organize/transfer/direct read model proves a verified Storage effect, while
 * an analysis completion or a disposition-only run never borrows that claim.
 */
function confirmedSuccessLabel(progress: RunProgressAvailable): string {
  switch (progress.kind) {
    case "analysis":
      return "分析完成";
    case "organize":
      return "成功";
    case "transfer":
      return "已验证传输";
    case "direct":
      return "已验证操作";
    default:
      return "已记录成功";
  }
}

/**
 * The file result distribution that follows the processed range (V2-UX-006).
 *
 * Success, partial success and failure are independent durable facets of the
 * same run; an uncertain effect and an ended attempt without a Result stay
 * their own caveats instead of being folded into any of the three. Nothing is
 * derived from the latest status label, and unknown counts are not printed as
 * zero.
 */
export function RunFileResultsCard({
  results,
  progress,
  active,
  taskFailed,
  revealInPlace,
}: {
  readonly results: RunFileResults | null | undefined;
  readonly progress: RunProgress | null;
  readonly active: boolean;
  readonly taskFailed: boolean;
  readonly revealInPlace: boolean;
}) {
  // A published progress read splits success into confirmed and uncertain
  // facts. The run-row `success_items` count is only the durable recorded
  // status, so it is labelled as such when no progress model exists.
  const published = progress !== null && progress.available ? progress : null;
  const counts = results?.fileResultCounts;
  const extras =
    published !== null
      ? (["skipped", "ignored", "cancelled"] as const)
          .map((disposition) => ({
            disposition,
            count: published.dispositions[disposition],
          }))
          .filter((entry) => entry.count > 0)
      : [];
  const success =
    counts?.success ??
    (published !== null
      ? published.confirmedSuccess
      : (results?.success ?? null));
  const successLabel =
    counts != null
      ? "成功"
      : published !== null
        ? confirmedSuccessLabel(published)
        : "成功（已记录状态）";
  const partial =
    counts?.partial ??
    (results?.partial == null
      ? null
      : Math.max(
          0,
          results.partial - (published?.missingResultStatuses["partial"] ?? 0),
        ));
  const failed =
    counts?.failed ??
    (results?.failed == null
      ? null
      : Math.max(
          0,
          results.failed - (published?.missingResultStatuses["failed"] ?? 0),
        ));
  const known = success !== null || partial !== null || failed !== null;
  const uncertain = counts?.uncertain ?? results?.uncertain ?? 0;
  const missingResult = counts?.missing ?? results?.missingResult ?? 0;
  const otherResults =
    extras.reduce((sum, entry) => sum + entry.count, 0) + missingResult;
  if (
    active &&
    (success ?? 0) === 0 &&
    (partial ?? 0) === 0 &&
    (failed ?? 0) === 0 &&
    extras.length === 0 &&
    uncertain === 0 &&
    missingResult === 0
  ) {
    return null;
  }
  // An unknown effect or a settled attempt without a Result is a real file
  // outcome. It stays visible even when the three primary counts are not
  // published, instead of leaving a run with no result summary at all.
  if (!known && extras.length === 0 && uncertain === 0 && missingResult === 0) {
    return null;
  }
  return (
    <section
      className={
        revealInPlace
          ? "mf-run-results mf-run-results-reveal"
          : "mf-run-results"
      }
      aria-label="文件结果"
    >
      <h4>文件结果</h4>
      {known && (
        <ul className="mf-file-result-grid">
          {success !== null && (
            <li>
              <span className="mf-file-result-label">{successLabel}</span>
              <span className="mf-file-result-value">{success}</span>
            </li>
          )}
          {partial !== null && (
            <li>
              <span className="mf-file-result-label">部分成功</span>
              <span className="mf-file-result-value">{partial}</span>
            </li>
          )}
          {failed !== null && (
            <li>
              <span className="mf-file-result-label">失败</span>
              <span className="mf-file-result-value">{failed}</span>
            </li>
          )}
        </ul>
      )}
      {!taskFailed && otherResults > 0 && (
        <p className="mf-run-result-note">
          其他结果 {otherResults} 项，可在对应文件中核对。
        </p>
      )}
      {!taskFailed && uncertain > 0 && (
        <p className="mf-run-outcome mf-run-outcome-warning">
          目标文件结果尚未确认 {uncertain} 个
        </p>
      )}
    </section>
  );
}
