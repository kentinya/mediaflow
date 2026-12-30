import { type ReactNode, useRef, useLayoutEffect } from "react";
import { prefersReducedMotion } from "../../../shared/ui/modal-card";
import {
  CARD_OPENING_HANDOFF_MS,
  CARD_OPENING_EASING,
} from "../../../shared/ui/card-opening";
import type { RunItemEvidence } from "../../../entities/operations/run-detail";
import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import type { RunItemEvidenceRead } from "../../../shared/api/run-api";
import {
  type TaskItemDecisionDraft,
  TaskItemRecoveryPanel,
} from "./TaskItemRecoveryPanel";
import { useAuthToken } from "../../../shared/api/auth-context";
import { useReadReveal } from "../../../shared/ui/read-reveal";
import { taskItemRecoveryQueryOptions } from "./run-detail-query";
import { AuthorizedReadBoundary } from "../../../shared/auth/AuthorizedReadBoundary";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { TaskRefreshControl as RefreshControl } from "./TaskRefreshControl";
import { isRecoveryActionKind } from "../../../entities/operations/task-item-recovery";
import {
  evidenceMissingResult,
  itemOutcome,
  RESULT_OWING_ITEM_STATUSES,
  effectUnconfirmed,
  fileNameOf,
} from "./run-item-outcome";
import {
  storageStepName,
  RUN_EFFECT_CERTAINTY_LABELS,
  storageStepLabel,
} from "./run-execution-labels";
import { taskFailureReason } from "./task-failure-reason";
import { AttachmentResults } from "./AttachmentResults";
import { RunItemProcessingBasis } from "./RunItemPlanEvidence";
import { RunItemDiagnostics } from "./RunItemDiagnostics";

function RunEvidenceBody({
  recoveryActionable,
  executionVisible,
  children,
}: {
  readonly recoveryActionable: boolean;
  readonly executionVisible: boolean;
  readonly children: ReactNode;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const summaryHeight = useRef<number | null>(null);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body === null || prefersReducedMotion()) return;
    if (recoveryActionable) {
      const measure = () => {
        summaryHeight.current = body.querySelector(".mf-recovery-plan")
          ? body.offsetHeight
          : null;
      };
      measure();
      if (typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(measure);
      observer.observe(body);
      return () => observer.disconnect();
    }
    const previousHeight = summaryHeight.current;
    summaryHeight.current = null;
    const height = body.offsetHeight;
    if (
      !executionVisible ||
      previousHeight === null ||
      Math.abs(previousHeight - height) < 1
    ) {
      return;
    }
    // The exact outcome is already readable while the old plan's space eases away.
    const animation = body.animate(
      [
        { height: `${previousHeight}px`, overflow: "clip" },
        { height: `${height}px`, overflow: "clip" },
      ],
      {
        id: "task-item-confirmation-handoff",
        duration: CARD_OPENING_HANDOFF_MS,
        easing: CARD_OPENING_EASING,
      },
    );
    return () => animation.cancel();
  }, [executionVisible, recoveryActionable]);
  return (
    <div className="mf-run-evidence-body" ref={bodyRef}>
      {children}
    </div>
  );
}

function missingResultCopy(active: boolean) {
  const subject = active ? "此文件已处理结束" : "任务流程已结束";
  return `${subject}，此文件没有正式执行结果。可查看已知阶段与日志，文件效果暂不可判断。`;
}

/**
 * A settled file outcome that stays read-only even when the item still carries
 * a historical recovery lineage.  Only an open problem/decision or a prepared
 * summary turns the expanded evidence into an actionable body.
 */
const READ_ONLY_OUTCOME_ITEM_STATUSES = new Set([
  "success",
  "partial",
  "failed",
  "skipped",
  "ignored",
  "cancelled",
]);

export function RunItemEvidenceSection({
  id,
  runId,
  itemId,
  active,
  query,
  inline,
  filePosition,
  decisionDraft,
  onDecisionDraftChange,
}: {
  readonly id: string;
  readonly runId: string;
  readonly itemId: string;
  readonly active: boolean;
  readonly query: UseQueryResult<RunItemEvidenceRead>;
  readonly inline: boolean;
  readonly filePosition?: { readonly index: number; readonly total: number };
  /** The same file's unsaved decision inputs, owned outside the paged list. */
  readonly decisionDraft?: TaskItemDecisionDraft;
  readonly onDecisionDraftChange?: (draft: TaskItemDecisionDraft) => void;
}) {
  const token = useAuthToken();
  const pending = token !== null && query.isPending;
  const showWait = useReadReveal(pending && !inline);
  // The recovery form already reads the same TaskItem. Observe that read
  // without making another request: a durable skip/ignore can be displayed
  // before the separate evidence document has caught up.
  const taskId = query.data?.ok ? query.data.model.taskId : "";
  const { data: recoveryRead } = useQuery({
    ...taskItemRecoveryQueryOptions(token, { taskId, itemId, runId, active }),
    enabled: false,
  });
  return (
    <section
      id={id}
      className="mf-run-evidence"
      aria-label="条目证据"
      hidden={pending && !showWait}
    >
      <AuthorizedReadBoundary query={query} unavailableTitle="条目证据暂不可用">
        {({ data }) => {
          if (data === undefined) {
            return inline ? null : (
              <p className="mf-dashboard-meta" role="status">
                正在加载条目证据…
              </p>
            );
          }
          if (!data.ok) {
            return (
              <StatusBanner variant="warning" title={data.failure.title}>
                <p>{data.failure.nextAction}</p>
                <RefreshControl
                  onRefresh={() => query.refetch({ cancelRefetch: false })}
                />
              </StatusBanner>
            );
          }
          const evidence: RunItemEvidence = data.model;
          const item = evidence.item;
          const checkpoint = evidence.checkpoint;
          const admittedFile =
            evidence.planEvidence.executionId !== null &&
            ((item.status === "pending" && item.stage === "admitted") ||
              (item.status === "processing" && item.stage === "organizing"));
          const awaitingDecisionEvidence =
            !admittedFile &&
            !checkpoint.confirmationExpired &&
            !READ_ONLY_OUTCOME_ITEM_STATUSES.has(item.status) &&
            (isRecoveryActionKind(evidence.recoveryKind) ||
              checkpoint.blockerKind !== null);
          const recovery = recoveryRead?.ok ? recoveryRead.model : null;
          const decisionSettlement =
            awaitingDecisionEvidence &&
            recovery?.taskId === evidence.taskId &&
            recovery.itemId === itemId &&
            (recovery.checkpoint.status === "skipped" ||
              recovery.checkpoint.status === "ignored")
              ? recovery.checkpoint
              : null;
          const status = decisionSettlement?.status ?? item.status;
          // Results are served newest-first. A record for a different outcome
          // is history, not evidence of the current operation or effect.
          const lastAttempt = evidence.results[0] ?? null;
          const missingResult = evidenceMissingResult(evidence);
          const outcome = itemOutcome(evidence, status, missingResult);
          const latestResult = missingResult ? null : lastAttempt;
          const priorResults = evidence.results.slice(missingResult ? 0 : 1);
          const noExecution =
            status === "skipped" ||
            status === "ignored" ||
            status === "cancelled";
          const target = noExecution
            ? null
            : (latestResult?.destinationPath ?? item.destinationPath);
          const targetStorage =
            latestResult?.destinationPath != null
              ? latestResult.destinationStorageId
              : item.destinationStorageId;
          const operation =
            noExecution || missingResult
              ? null
              : (latestResult?.operation ??
                evidence.planEvidence.plan?.operation);
          const certainty =
            decisionSettlement?.effectCertainty ?? checkpoint.effectCertainty;
          const operationName =
            operation == null ? null : storageStepName(operation);
          const removesSource = operation?.toUpperCase() === "MOVE";
          const preservesSource = [
            "COPY",
            "HARD_LINK",
            "SOFT_LINK",
            "LINK",
          ].includes(operation?.toUpperCase() ?? "");
          const verifiedFile =
            item.status === "success" &&
            certainty === "verified_complete" &&
            latestResult?.effectCertainty === "verified_complete" &&
            latestResult.destinationPath !== null &&
            operationName !== null &&
            operationName !== undefined &&
            (removesSource || preservesSource);
          const fileResult = admittedFile
            ? item.status === "processing"
              ? "已进入执行阶段，正在等待实际文件结果。"
              : "执行请求已受理，正在等待后台安排。"
            : verifiedFile
              ? `${operationName}已验证，目标文件可用。${removesSource ? "原位置已移除。" : "原文件仍保留。"}`
              : status === "skipped" && certainty === "none"
                ? "已记录跳过决定，来源和原有目标均保留。"
                : status === "ignored"
                  ? certainty === "none"
                    ? "已按允许的决定忽略，来源文件未变更。"
                    : "已按允许的决定忽略。此次决定未执行文件操作。"
                  : null;
          const sourceEffect =
            admittedFile || verifiedFile
              ? removesSource
                ? "成功后原位置移除"
                : preservesSource
                  ? "原文件保留"
                  : null
              : null;
          const failure = decisionSettlement === null ? item.failure : null;
          const publication = failure?.resultPublication;
          const missingEpisodeFields =
            failure?.category === "missing_episode_fields";
          const failureReason =
            failure === null
              ? null
              : (taskFailureReason(failure.category) ?? "处理未完成");
          const unconfirmedEffect =
            RESULT_OWING_ITEM_STATUSES.has(item.status) &&
            !missingResult &&
            (latestResult !== null ||
              checkpoint.completedOperations.length > 0) &&
            effectUnconfirmed(checkpoint.effectCertainty);
          // A live four-type problem or an admitted recovery step owns this
          // file's body: its real problem and current decision/new summary
          // lead, while generic outcome/path blocks follow only when they
          // carry actual facts.  A read-only item keeps the established
          // result -> source/target -> execution -> evidence order.
          const recoveryActionable =
            awaitingDecisionEvidence && decisionSettlement === null;
          const showTechnicalDiagnostics =
            !awaitingDecisionEvidence ||
            latestResult !== null ||
            failure !== null ||
            checkpoint.uncertainEffects.length > 0 ||
            certainty === "attempted_unverified" ||
            (certainty === "unknown" &&
              !isRecoveryActionKind(evidence.recoveryKind));
          return (
            <RunEvidenceBody
              recoveryActionable={recoveryActionable}
              executionVisible={evidence.planEvidence.executionId !== null}
            >
              <h4 className="mf-visually-hidden">
                文件证据：{fileNameOf(item.sourcePath)}
              </h4>
              {!recoveryActionable && (
                <>
                  <dl className="mf-run-evidence-facts">
                    <div>
                      <dt>当前结果</dt>
                      <dd>
                        <span
                          className={`mf-run-outcome mf-run-outcome-${outcome.tone}`}
                        >
                          {missingEpisodeFields
                            ? "未生成可执行方案"
                            : publication !== undefined
                              ? "整理结果写入失败"
                              : (fileResult ?? outcome.text)}
                        </span>
                        {checkpoint.confirmationExpired && (
                          <p>任务已结束，原计划不可再确认。</p>
                        )}
                        {missingEpisodeFields ? (
                          <>
                            <p>{failure.message} 本次未执行文件操作。</p>
                            <p>{failure.nextAction}</p>
                          </>
                        ) : publication !== undefined ? (
                          <p>
                            {publication.primaryCompleted
                              ? checkpoint.completedOperations.includes("MOVE")
                                ? "主文件已移动。"
                                : "主文件操作已确认。"
                              : ""}
                            {effectUnconfirmed(certainty)
                              ? publication.primaryCompleted
                                ? "其余文件效果待核对。"
                                : "文件效果待核对。"
                              : certainty === "none"
                                ? "未留下文件变更。"
                                : ""}
                            请核对来源和目标，不要重跑。
                          </p>
                        ) : (
                          failureReason !== null && <p>{failureReason}。</p>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>来源</dt>
                      <dd className="mf-exact-identity">
                        {item.storageId}:{item.sourcePath}
                      </dd>
                    </div>
                    {target !== null && (
                      <div>
                        <dt>
                          {checkpoint.confirmationExpired
                            ? "原计划目标"
                            : "目标"}
                        </dt>
                        <dd className="mf-exact-identity">
                          {targetStorage === null
                            ? target
                            : `${targetStorage}:${target}`}
                        </dd>
                      </div>
                    )}
                    {operation != null && !checkpoint.confirmationExpired && (
                      <div>
                        <dt>操作与影响</dt>
                        <dd>
                          {operationName ?? operation} ·{" "}
                          {sourceEffect ??
                            RUN_EFFECT_CERTAINTY_LABELS[certainty] ??
                            certainty}
                        </dd>
                      </div>
                    )}
                    {(latestResult?.attachmentResults?.length ?? 0) > 0 && (
                      <div>
                        <dt>附件记录</dt>
                        <dd>
                          <AttachmentResults
                            primaryCompleted={latestResult?.primaryCompleted}
                            results={latestResult?.attachmentResults ?? []}
                          />
                        </dd>
                      </div>
                    )}
                    {(unconfirmedEffect ||
                      checkpoint.uncertainEffects.length > 0) && (
                      <div>
                        <dt>执行记录</dt>
                        <dd>
                          {unconfirmedEffect && (
                            <p>
                              执行已尝试，目标文件结果尚未确认；请先核对，不要直接重放。
                            </p>
                          )}
                          {checkpoint.uncertainEffects.length > 0 && (
                            <p>
                              未确认效果：
                              {checkpoint.uncertainEffects
                                .map(storageStepLabel)
                                .join("、")}
                            </p>
                          )}
                        </dd>
                      </div>
                    )}
                    {missingResult &&
                      !missingEpisodeFields &&
                      publication === undefined && (
                        <div>
                          <dt>最后已知状态</dt>
                          <dd>{missingResultCopy(active)}</dd>
                        </div>
                      )}
                  </dl>
                  <RunItemProcessingBasis evidence={evidence.planEvidence} />
                </>
              )}
              <TaskItemRecoveryPanel
                key={`${evidence.taskId}:${itemId}:${token ?? "disconnected"}`}
                taskId={evidence.taskId}
                itemId={itemId}
                runId={runId}
                active={active}
                hostedDiagnostics
                recoveryExpected={recoveryActionable}
                evidenceFile={{
                  name: fileNameOf(item.sourcePath),
                  sourceStorageId: item.storageId,
                  sourcePath: item.sourcePath,
                  position: filePosition,
                  blockerKind: checkpoint.blockerKind,
                }}
                decisionDraft={decisionDraft}
                onDecisionDraftChange={onDecisionDraftChange}
              />
              <RunItemDiagnostics
                evidence={evidence}
                failure={failure}
                latestResult={latestResult}
                priorResults={priorResults}
                recoveryActionable={recoveryActionable}
                hidden={!showTechnicalDiagnostics}
              />
            </RunEvidenceBody>
          );
        }}
      </AuthorizedReadBoundary>
    </section>
  );
}
