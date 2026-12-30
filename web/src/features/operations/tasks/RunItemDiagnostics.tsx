import {
  type RunEvidenceSection,
  RUN_PLAN_EVIDENCE_UNAVAILABLE_LABELS,
  type RunItemEvidence,
  UNAVAILABLE_PLAN_REASON,
} from "../../../entities/operations/run-detail";
import {
  storageStepLabel,
  RUN_EFFECT_CERTAINTY_LABELS,
} from "./run-execution-labels";
import { Fragment } from "react";
import { formatRunDateTime } from "./run-time";
import { taskFailureReason } from "./task-failure-reason";
import { AttachmentResults } from "./AttachmentResults";
import { RunItemReviewedPlan } from "./RunItemPlanEvidence";

/** Chinese labels for the durable source-directory-cleanup outcome. */
const RUN_CLEANUP_STATUS_LABELS: Readonly<Record<string, string>> = {
  disabled: "未启用(本次执行没有获得源目录清理授权)",
  not_applicable: "不适用(该操作不产生可清理的源目录)",
  success: "已清理(空源目录已删除)",
  stopped: "已停止(达到配置的清理上限)",
  refused: "已拒绝(策略或安全检查阻止清理)",
  partial: "部分清理",
  failed: "清理失败",
};

function cleanupStatusLabel(value: string | null): string {
  if (value === null || value === "") {
    return "—";
  }
  return RUN_CLEANUP_STATUS_LABELS[value] ?? value;
}

/** A captured durable list renders its bounded entries, never the whole DOM. */
const MAX_EVIDENCE_LIST_ITEMS = 32;

/**
 * Render one captured evidence field.
 *
 * Strings, numbers and booleans are the simple case.  A list is *captured
 * durable evidence* too — the executor's completed steps, the directories it
 * created, unconfirmed effects, errors — so it renders its bounded entries
 * joined for reading instead of collapsing to "—", which previously hid real
 * persisted operations from the native 查看证据 view (Task 42.2 P1).  A truly
 * absent or malformed value still renders as nothing rather than a guess.
 */
function evidenceFieldValue(value: unknown): string | null {
  if (typeof value === "string") {
    return value === "" ? null : value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    const entries = value
      .slice(0, MAX_EVIDENCE_LIST_ITEMS)
      .map((item) => evidenceFieldValue(item) ?? "—");
    if (entries.length === 0) {
      return "无";
    }
    return (
      entries.join("、") +
      (value.length > MAX_EVIDENCE_LIST_ITEMS ? "(仅显示前 32 项)" : "")
    );
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .slice(0, MAX_EVIDENCE_LIST_ITEMS)
      .map(([key, item]) => `${key}=${evidenceFieldValue(item) ?? "—"}`);
    return entries.length === 0 ? "无" : entries.join(", ");
  }
  return null;
}

/** One captured pipeline section's bounded detail, not just its name. */
function EvidenceSectionDetails({
  sections,
}: {
  readonly sections: readonly RunEvidenceSection[];
}) {
  const available = sections.filter((section) => section.available);
  const missing = sections.filter((section) => !section.available);
  return (
    <dl className="mf-dashboard-facts">
      {available.map((section) => (
        <div key={section.name}>
          <dt>{section.name}</dt>
          <dd>
            {section.value === null && section.items.length === 0
              ? "已捕获(无展示字段)"
              : [
                  ...Object.entries(section.value ?? {}).map(
                    ([key, value]) =>
                      `${key}=${evidenceFieldValue(value) ?? "—"}`,
                  ),
                  ...section.items.map(
                    (item, index) =>
                      `条目${index + 1}: ${
                        Object.entries(item)
                          .map(
                            ([key, value]) =>
                              `${key}=${evidenceFieldValue(value) ?? "—"}`,
                          )
                          .join(", ") || "无字段"
                      }`,
                  ),
                ].join(" · ") || "—"}
            {section.truncated ? "(已截断)" : ""}
            {section.warnings.length > 0
              ? ` 警告: ${section.warnings.join("; ")}`
              : ""}
          </dd>
        </div>
      ))}
      {missing.length > 0 && (
        <div>
          <dt>不可用段</dt>
          <dd>
            {missing
              .map(
                (section) =>
                  `${section.name}(${
                    RUN_PLAN_EVIDENCE_UNAVAILABLE_LABELS[
                      section.unavailableReason ?? ""
                    ] ??
                    section.unavailableReason ??
                    "未捕获"
                  })`,
              )
              .join("、")}
          </dd>
        </div>
      )}
    </dl>
  );
}

/**
 * The durable execution steps of an item that has no reviewed Manual plan.
 *
 * A standalone `organize --execute` (the coordinator → MediaOrganizerService
 * → OrganizerExecutor chain), a scheduled job or a recovery attempt persists
 * its completed steps, unconfirmed effects and cleanup outcome on the
 * checkpoint and its Result rows — the same AC-T4 promise the reviewed-plan
 * block makes for manual work.  This block reads only those already-durable,
 * bounded, secret-free fields: it never re-runs the Provider, planner or
 * Storage, and an item that truly recorded no steps says so instead of
 * showing a fabricated empty explanation.
 */
function DurableExecutionSteps({
  evidence,
}: {
  readonly evidence: RunItemEvidence;
}) {
  const completed = evidence.checkpoint.completedOperations;
  const uncertain = evidence.checkpoint.uncertainEffects;
  const cleanupResults = evidence.results.filter(
    (result) => result.cleanupStatus !== null,
  );
  const hasSteps =
    completed.length > 0 ||
    uncertain.length > 0 ||
    evidence.results.length > 0 ||
    cleanupResults.length > 0;
  if (!hasSteps) {
    return (
      <>
        <h6>持久执行步骤(无审核计划来源)</h6>
        <p className="mf-dashboard-meta">
          该条目尚无持久记录的执行步骤、结果或清理事实(条目未执行、仍在处理或为
          历史记录);不会从当前配置或其他条目推断。
        </p>
      </>
    );
  }
  return (
    <>
      <h6>持久执行步骤(检查点与结果聚合)</h6>
      <dl className="mf-dashboard-facts">
        <div>
          <dt>已完成操作</dt>
          <dd>
            {completed.length === 0
              ? "无(最新持久结果未记录已完成步骤)"
              : completed.map(storageStepLabel).join("、")}
          </dd>
        </div>
        <div>
          <dt>效果确定性</dt>
          <dd>
            {RUN_EFFECT_CERTAINTY_LABELS[evidence.checkpoint.effectCertainty] ??
              evidence.checkpoint.effectCertainty}
          </dd>
        </div>
        <div>
          <dt>未确认效果</dt>
          <dd>
            {uncertain.length === 0
              ? "无"
              : uncertain.map(storageStepLabel).join("、") +
                "(效果不确定,仅供核查,不自动重放)"}
          </dd>
        </div>
        <div>
          <dt>清理结果</dt>
          <dd>
            {cleanupResults.length === 0
              ? "无持久清理事实"
              : cleanupResults
                  .map(
                    (result) =>
                      `${result.resultId}: ${cleanupStatusLabel(result.cleanupStatus)}`,
                  )
                  .join(" · ")}
          </dd>
        </div>
      </dl>
    </>
  );
}

/**
 * Render one technical snake_case token (e.g. a pipeline stage) with a break
 * opportunity after each underscore. Overflow-wrap alone cuts the token at an
 * arbitrary character on narrow cards; the underscore breaks keep each wrapped
 * line a complete readable segment (B50.2-03) without changing the text
 * content other reads depend on.
 */
function TechnicalToken({ value }: { readonly value: string }) {
  const segments = value.split("_");
  if (segments.length === 1) {
    return <>{value}</>;
  }
  return (
    <>
      {segments.map((segment, index) => (
        <Fragment key={`${segment}-${index}`}>
          {segment}
          {index < segments.length - 1 && (
            <>
              {"_"}
              <wbr />
            </>
          )}
        </Fragment>
      ))}
    </>
  );
}

/** Chinese labels for the persisted Result row status values. */
const RESULT_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: "待处理",
  processing: "进行中",
  completed: "已完成",
  success: "成功",
  partial: "部分完成",
  partial_success: "部分成功",
  failed: "失败",
  skipped: "已跳过",
  cancelled: "已取消",
  not_executed: "未执行",
};

function refusalReasonLabel(reason: string): string {
  const token = reason.split(":", 1)[0] ?? reason;
  return (
    REFUSAL_REASON_LABELS[reason] ??
    REFUSAL_REASON_LABELS[token] ??
    "未识别原因"
  );
}

function resultStatusLabel(status: string): string {
  return (
    RESULT_STATUS_LABELS[status] ??
    RESULT_STATUS_LABELS[status.toLowerCase()] ??
    status
  );
}

/** Business names for known durable refusal tokens; unknown tokens stay exact. */
const REFUSAL_REASON_LABELS: Readonly<Record<string, string>> = {
  waiting_for_decision: "等待处理决定",
  blocked: "等待处理决定",
  authority_required: "需要重新明确执行授权",
  storage_unavailable: "目标存储当前不可用",
  replay_not_offered: "已结束的条目不再提供重放",
  task_flow_ended: "任务已结束，原计划不可再确认",
};

function ResultAttemptDetails({
  result,
  index,
  showAttachments = true,
}: {
  readonly result: RunItemEvidence["results"][number];
  readonly index: number;
  readonly showAttachments?: boolean;
}) {
  return (
    <>
      <p>
        <strong>
          执行记录 {index + 1}（{formatRunDateTime(result.createdAt)}）：
          {resultStatusLabel(result.status)}
        </strong>
        {result.operation !== null &&
          ` · ${storageStepLabel(result.operation)}`}
      </p>
      {result.failure !== null && (
        <p>
          失败原因：
          {taskFailureReason(result.failure.category) ?? "处理未完成"}
        </p>
      )}
      <p>
        效果：
        {RUN_EFFECT_CERTAINTY_LABELS[result.effectCertainty] ??
          result.effectCertainty}
      </p>
      <p>
        {result.completedOperations.length === 0
          ? "没有已完成的存储步骤"
          : `已完成：${result.completedOperations
              .map(storageStepLabel)
              .join("、")}`}
      </p>
      {result.cleanupStatus !== null && (
        <p>源目录：{cleanupStatusLabel(result.cleanupStatus)}</p>
      )}
      {result.uncertainEffects.length > 0 && (
        <p>
          未确认效果：
          {result.uncertainEffects.map(storageStepLabel).join("、")}
        </p>
      )}
      {showAttachments && (
        <AttachmentResults
          primaryCompleted={result.primaryCompleted}
          results={result.attachmentResults ?? []}
        />
      )}
    </>
  );
}

export function RunItemDiagnostics({
  evidence,
  failure,
  latestResult,
  priorResults,
  recoveryActionable,
  hidden,
}: {
  readonly evidence: RunItemEvidence;
  readonly failure: RunItemEvidence["item"]["failure"];
  readonly latestResult: RunItemEvidence["results"][number] | null;
  readonly priorResults: RunItemEvidence["results"];
  readonly recoveryActionable: boolean;
  readonly hidden: boolean;
}) {
  const { item, checkpoint } = evidence;
  // The checkpoint projects the same durable failure's next action.
  // Keep one row only when the two sources agree; otherwise each
  // source stays visibly attributed to its own record.
  const sharedNextAction =
    failure !== null &&
    checkpoint.nextAction !== null &&
    failure.nextAction === checkpoint.nextAction
      ? failure.nextAction
      : null;
  return (
    <details className="mf-run-evidence-fold" hidden={hidden}>
      <summary>技术诊断</summary>
      {latestResult !== null && (
        <section className="mf-run-current-result" aria-label="最近一次执行">
          <ResultAttemptDetails
            result={latestResult}
            index={0}
            showAttachments={recoveryActionable}
          />
        </section>
      )}
      {priorResults.length > 0 && (
        <details className="mf-run-fact-diagnostics mf-run-history">
          <summary>此前尝试（{priorResults.length} 次）</summary>
          <ul className="mf-run-result-list" aria-label="此前执行记录">
            {priorResults.map((result, index) => (
              <li key={result.resultId}>
                <ResultAttemptDetails result={result} index={index + 1} />
              </li>
            ))}
          </ul>
        </details>
      )}
      <h6>条目与恢复检查点</h6>
      <dl className="mf-dashboard-facts">
        <div>
          <dt>条目 ID</dt>
          <dd>{item.itemId}</dd>
        </div>
        <div>
          <dt>状态</dt>
          <dd>{item.status}</dd>
        </div>
        <div>
          <dt>尝试</dt>
          <dd>{item.attempts} 次</dd>
        </div>
        <div>
          <dt>阶段</dt>
          <dd>
            <TechnicalToken value={checkpoint.rawStage} />
          </dd>
        </div>
        <div>
          <dt>效果确定性</dt>
          <dd>{checkpoint.effectCertainty}</dd>
        </div>
        <div>
          <dt>计划 ID</dt>
          <dd>{checkpoint.planId ?? "不可用"}</dd>
        </div>
        <div>
          <dt>固定配置</dt>
          <dd>{checkpoint.snapshotId ?? "无固定配置快照"}</dd>
        </div>
        <div>
          <dt>重试安全性</dt>
          <dd>{checkpoint.retrySafety}</dd>
        </div>
        <div>
          <dt>可用操作标识</dt>
          <dd>
            {checkpoint.permittedActionIds.length === 0
              ? "无"
              : checkpoint.permittedActionIds.join("、")}
          </dd>
        </div>
        {checkpoint.refusalReason !== null && (
          <div>
            <dt>拒绝原因</dt>
            <dd>
              {refusalReasonLabel(checkpoint.refusalReason)}
              （
              <TechnicalToken value={checkpoint.refusalReason} />）
            </dd>
          </div>
        )}
        {failure !== null && (
          <>
            <div>
              <dt>失败分类</dt>
              <dd>{failure.category}</dd>
            </div>
            {failure.resultPublication !== undefined && (
              <div>
                <dt>错误码</dt>
                <dd>{failure.resultPublication.code}</dd>
              </div>
            )}
            <div>
              <dt>持久状态</dt>
              <dd>{failure.durableState}</dd>
            </div>
            <div>
              <dt>已知影响</dt>
              <dd>{failure.sideEffects}</dd>
            </div>
          </>
        )}
        {sharedNextAction !== null ? (
          <div>
            <dt>服务下一步（失败记录与检查点一致）</dt>
            <dd>{sharedNextAction}</dd>
          </div>
        ) : (
          <>
            {failure !== null && (
              <div>
                <dt>服务下一步（失败记录）</dt>
                <dd>{failure.nextAction}</dd>
              </div>
            )}
            {checkpoint.nextAction !== null && (
              <div>
                <dt>服务下一步（检查点）</dt>
                <dd>{checkpoint.nextAction}</dd>
              </div>
            )}
          </>
        )}
      </dl>
      <h6>
        持久审核计划(
        {evidence.planEvidence.available ? "已捕获" : "不可用"})
      </h6>
      {evidence.planEvidence.available ? (
        <RunItemReviewedPlan plan={evidence.planEvidence} />
      ) : (
        <>
          <p className="mf-dashboard-meta">
            {
              RUN_PLAN_EVIDENCE_UNAVAILABLE_LABELS[
                evidence.planEvidence.reason ?? UNAVAILABLE_PLAN_REASON
              ]
            }
          </p>
          <DurableExecutionSteps evidence={evidence} />
        </>
      )}
      <h6>计划与分析证据({evidence.evidence.length})</h6>
      {evidence.evidence.length === 0 ? (
        <p className="mf-dashboard-meta">
          该条目没有流水线阶段的分析证据(历史记录或未捕获,不会现算);上方
          持久审核计划独立显示其已捕获的解释。
        </p>
      ) : (
        <ul className="mf-dashboard-meta">
          {evidence.evidence.map((value) => (
            <li key={value.evidenceId}>
              {formatRunDateTime(value.capturedAt)} — {value.outcome}
              (第 {value.attempts} 次尝试
              {value.truncated ? ",证据已截断" : ""})
              <EvidenceSectionDetails sections={value.sections} />
            </li>
          ))}
        </ul>
      )}
      <h6>精确关联日志({evidence.logs.length})</h6>
      {evidence.logs.length === 0 ? (
        <p className="mf-dashboard-meta">
          没有与该条目计划精确关联的运行日志;缺失日志不会抹去任何执行结果。
        </p>
      ) : (
        <ul className="mf-dashboard-meta">
          {evidence.logs.map((log) => (
            <li key={log.recordId}>
              {formatRunDateTime(log.occurredAt)} — {log.level ?? "级别未知"}{" "}
              {log.event ?? ""} {log.status ? `[${log.status}]` : ""}
            </li>
          ))}
        </ul>
      )}
      <h6>控制与恢复审计({checkpoint.audits.length})</h6>
      {checkpoint.audits.length === 0 ? (
        <p className="mf-dashboard-meta">尚无与该条目关联的审计证据。</p>
      ) : (
        <ul className="mf-dashboard-meta">
          {checkpoint.audits.map((audit) => (
            <li key={audit.auditId}>
              {formatRunDateTime(audit.occurredAt)} — {audit.kind}
              {audit.actor !== null ? `(${audit.actor})` : ""}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
