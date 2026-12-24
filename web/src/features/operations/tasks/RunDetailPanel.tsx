import { useEffect, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  RUN_TRIGGER_LABELS,
  TERMINAL_RUN_STATUSES,
  type RunSummary,
} from "../../../entities/operations/run";
import { useAuthAccount, useAuthToken } from "../../../shared/api/auth-context";
import type { RunOverviewRead } from "../../../shared/api/run-api";
import { AuthorizedReadBoundary } from "../../../shared/auth/AuthorizedReadBoundary";
import { Button } from "../../../shared/ui/Button";
import { CardOpeningSurface } from "../../../shared/ui/CardOpening";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import {
  ModalCardShell,
  useModalCardExit,
  useModalLayer,
  WORKSPACE_CARD_EXIT_MS,
} from "../../../shared/ui/modal-card";
import {
  RunDetailTabs,
  RunDetailToolbar,
  type RunProgressPhase,
} from "./RunDetailTabs";
import {
  RunLifecycleControls,
  hasRunLifecycleContent,
} from "./RunLifecycleControls";
import { RunRetainedSubmissionNotice } from "./RunRetainedSubmissionNotice";
import { TaskRefreshControl as RefreshControl } from "./TaskRefreshControl";
import {
  runStatusHeadline,
  runStatusTone,
  waitingConfirmationOpen,
  type RunHeadline,
} from "./run-detail-headline";
import type { RunDetailState } from "./run-detail-state";
import { commandLabelOf } from "./run-labels";
import { formatRunDateTime } from "./run-time";
import {
  useRunDetailLifecycle,
  type RunControlSession,
} from "./use-run-detail-lifecycle";
import { useRunDetailPreparation } from "./use-run-detail-preparation";
import { useTaskCenterDetailOpening } from "./use-task-center-detail-opening";

/**
 * The explicitly selected run overview. It renders only bounded durable
 * facts; unknown or missing evidence is stated as such, and deeper evidence
 * stays on the exact existing Task detail route. The query itself is
 * owned by the host, so selection and refresh reach this panel.
 *
 * Opening the panel focuses the close button; closing it (the close
 * control or Escape) returns focus to the element that opened it — the
 * selecting row button — so keyboard and screen-reader users keep the list
 * context they came from.
 */
export function RunDetailPanel({
  openingRunId,
  fromOrganizeHandoff,
  query,
  onClose,
  detailState,
  onDetailStateChange,
  controlSession,
  onControlSession,
  preparationLinkSearch,
  fallbackFocusId,
  fallbackFocus,
  suspended,
}: {
  readonly openingRunId?: string;
  readonly fromOrganizeHandoff: boolean;
  readonly query: UseQueryResult<RunOverviewRead, Error>;
  readonly onClose: () => void;
  readonly detailState: RunDetailState;
  readonly onDetailStateChange: (
    next: Partial<RunDetailState>,
  ) => void | Promise<void>;
  /** This exact run's preserved lifecycle-control session. */
  readonly controlSession: RunControlSession;
  /** Persist one control-session change (submission outcome, lock) in the
   * host so it survives this card closing and reopening. */
  readonly onControlSession: (patch: Partial<RunControlSession>) => void;
  /** The same-route continue search: exact Task plus the hosted marker. */
  readonly preparationLinkSearch: Record<string, string | boolean>;
  /** The nearest still-present list control when the invoking row resolved. */
  readonly fallbackFocusId: string;
  /** A nearer mounted row/control when the invoking file row left the page. */
  readonly fallbackFocus?: () => HTMLElement | null;
  /**
   * Whether a stacked card above owns interaction. The detail keeps its
   * content, scroll and state, but yields the focus trap and background
   * inertness so two cards never handle Tab/Escape at once.
   */
  readonly suspended: boolean;
}) {
  const token = useAuthToken();
  const account = useAuthAccount();
  // Manual organize preparation shares the published DryRun permission.
  const canConfirmOrganize =
    account?.permissions.includes("submit_dry_run") === true &&
    account.permissions.includes("execute_manual_organize");
  // Search edits inside this mounted card (including opening evidence)
  // replace history state. The entrance mode belongs to the card's mount.
  const [handoffEntrance] = useState(fromOrganizeHandoff);
  const { opening, cancel, retry } = useTaskCenterDetailOpening(
    token,
    openingRunId,
    detailState,
  );
  const useOpening = openingRunId !== undefined;
  const visible = !useOpening || opening.phase !== "pending";
  const compact = useOpening && opening.phase !== "ready";
  const timedOut = opening.phase === "timeout" || opening.phase === "retrying";
  const overview = query.data?.ok === true ? query.data.model : null;
  const { preparationStage, linkedPreview, planCandidateCount } =
    useRunDetailPreparation(token, overview, suspended);
  // The shared centered-card presentation: backdrop, scroll lock, inert
  // background, focus trap, Escape/exit coordination and focus return. The
  // invoking row button stays mounted, so closing returns focus to it; a
  // deep link without an opener falls back to the page heading.
  const { pendingAction, result: controlResult, locked } = controlSession;
  const exit = useModalCardExit(WORKSPACE_CARD_EXIT_MS);
  const requestClose = () => {
    cancel();
    exit.beginClose(onClose);
  };
  const modal = useModalLayer({
    onEscape: requestClose,
    fallbackFocusId,
    fallbackFocus,
    active: visible && !suspended,
    scrollLock: visible,
  });

  useEffect(() => {
    if (!visible) return;
    // Move keyboard focus into the card on open, matching the V2 Storage and
    // Automation cards' stable first focus target.
    modal.layerRef.current
      ?.querySelector<HTMLElement>(".mf-modal-close")
      ?.focus({ preventScroll: true });
  }, [modal.layerRef, visible]);

  const { invokeLifecycle, reconcile, reconciling } = useRunDetailLifecycle(
    token,
    query,
    overview?.lifecycle?.objectId ?? overview?.runId ?? "",
    controlSession,
    onControlSession,
  );

  const renderRunReadUnavailable = (retry: () => void, retrying: boolean) => (
    <section className="mf-run-detail-tabs" aria-label="任务详情与操作记录">
      <RunDetailToolbar
        tab={detailState.tab}
        onTabChange={(tab) => onDetailStateChange({ tab })}
        actions={
          <Button type="button" variant="secondary" disabled>
            导出结果 JSON
          </Button>
        }
      />
      <div className="mf-run-tab-panel">
        <StatusBanner
          variant="warning"
          className="mf-operations-inline-notice"
          title="运行详情暂不可用"
        >
          <p>原任务身份已保留。重新读取此任务可核对进度与结果。</p>
        </StatusBanner>
        <div className="mf-actions mf-run-read-retry">
          <Button type="button" onClick={retry} disabled={retrying}>
            {retrying ? "正在重新读取…" : "重新读取任务"}
          </Button>
        </div>
      </div>
    </section>
  );
  if (!visible) return null;

  const content = (
    <AuthorizedReadBoundary
      query={query}
      unavailableTitle="运行详情暂不可用"
      renderUnavailable={renderRunReadUnavailable}
    >
      {({ data, refresh, isFetching }) => {
        if (data === undefined) {
          return (
            <StatusBanner variant="info" title="正在加载运行详情">
              <p>正在读取该运行的概览。</p>
            </StatusBanner>
          );
        }
        if (!data.ok) {
          if (data.failure.kind === "unavailable")
            return renderRunReadUnavailable(refresh, isFetching);
          return (
            <StatusBanner variant="warning" title={data.failure.title}>
              <p>{data.failure.nextAction}</p>
              <div className="mf-actions">
                <RefreshControl
                  onRefresh={() => query.refetch({ cancelRefetch: false })}
                />
              </div>
            </StatusBanner>
          );
        }
        const run = data.model;
        const admitted = new Set(
          run.manualOrganizeSubmissions.flatMap(
            (entry) => entry.selectedItemIds,
          ),
        );
        const waitingItems =
          run.progress?.available === true
            ? run.progress.dispositions.waiting
            : 0;
        const remainingPlanCount =
          planCandidateCount !== null &&
          linkedPreview !== null &&
          admitted.size > 0
            ? Math.min(
                waitingItems,
                linkedPreview.executionCandidateItemIds.filter(
                  (id) => !admitted.has(id),
                ).length,
              )
            : planCandidateCount;
        const lifecycleVisible =
          run.lifecycle !== null &&
          hasRunLifecycleContent({
            projection: run.lifecycle,
            pendingAction,
            result: controlResult,
            locked,
          });
        const headline = runStatusHeadline(
          run,
          remainingPlanCount,
          preparationStage,
          canConfirmOrganize,
        );
        const confirmableWaiting =
          remainingPlanCount !== null
            ? remainingPlanCount
            : waitingConfirmationOpen(run)
              ? run.progress?.available === true
                ? run.progress.dispositions.waiting
                : null
              : null;
        // The count's real stage: preparation/analysis while this Task's
        // own Files plan does not exist yet, and the confirmation boundary
        // while the current plan's candidates are still unconfirmed. Every
        // other reading keeps the backend's own accounting basis.
        const progressPhase: RunProgressPhase | null =
          preparationStage !== null &&
          preparationStage !== "reading" &&
          preparationStage !== "unreadable"
            ? "preparing"
            : (confirmableWaiting ?? 0) > 0 && waitingItems > 0
              ? "confirming"
              : null;
        return (
          <>
            <RunDetailTabs
              runId={run.runId}
              progress={run.progress}
              status={run.status}
              confirmableWaiting={confirmableWaiting}
              remainingFilesReady={headline.remainingFilesReady}
              progressPhase={progressPhase}
              compactProgress={
                headline.compactProgress === true ||
                (TERMINAL_RUN_STATUSES.includes(run.status) &&
                  run.progress?.available === true &&
                  run.progress.kind === "organize")
              }
              state={detailState}
              onStateChange={onDetailStateChange}
              tabSwitchEnabled={!exit.closing && !suspended}
              active={!TERMINAL_RUN_STATUSES.includes(run.status)}
              statusTone={headline.tone ?? runStatusTone(run)}
              flow={
                <>
                  <RunFlowSummary headline={headline} />
                  {!suspended && <RunRetainedSubmissionNotice run={run} />}
                </>
              }
              results={{
                success: run.successItems,
                partial: run.partialItems,
                failed: run.failedOnlyItems,
                uncertain: run.uncertainEffectItems,
                missingResult: run.missingResultItems,
                fileResultCounts: run.fileResultCounts,
              }}
              facts={<RunDetailFacts run={run} />}
              taskActions={
                <>
                  {headline.showContinue && (
                    <Link
                      // The exact Task names this entry, so a focus return
                      // can find the same continuation after the detail body
                      // was rebuilt by a failed then recovered read.
                      id={`mf-run-continue-${run.runId}`}
                      className="mf-button mf-button-primary"
                      to="/operations"
                      search={preparationLinkSearch}
                      // Opening the card is not a list visit: the task
                      // center background stays at its exact scroll
                      // position behind it.
                      resetScroll={false}
                    >
                      继续整理
                    </Link>
                  )}
                  {lifecycleVisible && run.lifecycle !== null && (
                    <RunLifecycleControls
                      projection={run.lifecycle}
                      pendingAction={pendingAction}
                      result={controlResult}
                      locked={locked}
                      reconciling={reconciling}
                      onReconcile={reconcile}
                      onInvoke={(action, expectedVersion) =>
                        void invokeLifecycle(action, expectedVersion)
                      }
                    />
                  )}
                </>
              }
            />
          </>
        );
      }}
    </AuthorizedReadBoundary>
  );
  return (
    <ModalCardShell
      workspaceExit
      layerRef={modal.layerRef}
      closing={exit.closing}
      skipEntrance={handoffEntrance}
      busy={compact ? opening.phase === "loading" : query.isPending}
      title={
        compact || overview === null
          ? "运行详情"
          : (overview.sourceScope ?? commandLabelOf(overview))
      }
      titleId="mf-run-detail-title"
      accessibleName="运行详情"
      description={
        compact ? undefined : "该运行的流程状态、逐文件结果与操作记录。"
      }
      closeLabel="关闭详情"
      closeDisabled={exit.closing}
      closeButtonId="mf-run-detail-close"
      onRequestClose={requestClose}
      cardClassName={`mf-run-detail-card${compact ? " mf-card-opening-compact" : ""}${timedOut ? " mf-card-opening-answered" : ""}`}
      bodyClassName="mf-modal-body-scroll"
      footer={
        timedOut ? (
          <Button
            type="button"
            variant="secondary"
            onClick={retry}
            disabled={opening.phase === "retrying" || exit.closing}
          >
            重新读取任务
          </Button>
        ) : undefined
      }
    >
      {useOpening ? (
        <CardOpeningSurface
          phase={timedOut ? "timeout" : compact ? "loading" : "ready"}
          shown={opening.shown}
        >
          {content}
        </CardOpeningSurface>
      ) : (
        content
      )}
    </ModalCardShell>
  );
}

/**
 * The selected run's readable status card (Slice50 RO-1 / V2-UX-006,
 * Slice59 AC-06).
 *
 * The first block answers "流程到哪一步、有什么要处理": the durable flow status
 * and the next action. The corresponding file evidence carries its type and
 * reasons. Progress and actions are rendered separately by `RunDetailTabs`.
 */
function RunFlowSummary({ headline }: { readonly headline: RunHeadline }) {
  return (
    <div className="mf-run-fact-flow">
      <h3 className="mf-run-status-title">{headline.title}</h3>
      {headline.copy !== "" && (
        <p className="mf-run-status-copy">{headline.copy}</p>
      )}
    </div>
  );
}

function RunDetailFacts({ run }: { readonly run: RunSummary }) {
  const hasDiagnostics =
    run.workerId !== null || run.configurationSnapshotId !== null;
  return (
    <details className="mf-run-fact-diagnostics">
      <summary>任务信息与技术诊断</summary>
      <section className="mf-run-fact-meta" aria-label="任务信息">
        <dl className="mf-dashboard-facts">
          <div>
            <dt>触发方式</dt>
            <dd>{RUN_TRIGGER_LABELS[run.trigger]}</dd>
          </div>
          <div>
            <dt>目标范围</dt>
            <dd>{run.targetScope ?? "历史目标范围证据不可用"}</dd>
          </div>
          <div>
            <dt>创建时间</dt>
            <dd>{formatRunDateTime(run.createdAt)}</dd>
          </div>
          <div>
            <dt>更新时间</dt>
            <dd>{formatRunDateTime(run.updatedAt)}</dd>
          </div>
        </dl>
      </section>
      {hasDiagnostics && (
        <dl className="mf-dashboard-facts">
          {run.workerId !== null && (
            <div>
              <dt>Worker</dt>
              <dd>{run.workerId}</dd>
            </div>
          )}
          {run.configurationSnapshotId !== null && (
            <div>
              <dt>固定配置</dt>
              <dd>{run.configurationSnapshotId}</dd>
            </div>
          )}
        </dl>
      )}
    </details>
  );
}
