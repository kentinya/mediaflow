import { useSyncExternalStore, type ReactNode } from "react";
import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import {
  RUN_PROBLEM_LABELS,
  RUN_TRIGGER_LABELS,
  type PrimaryRunView,
  type RunInventoryPage,
  type RunSummary,
} from "../../../entities/operations/run";
import type { RunInventoryRead } from "../../../shared/api/run-api";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { ScrollRegion } from "../../../shared/ui/scroll-area";
import { WorkspaceReadRegion } from "../../../shared/ui/workspace-read-region";
import { TaskCenterListTail } from "./TaskCenterListTail";
import { TaskRefreshControl as RefreshControl } from "./TaskRefreshControl";
import {
  commandLabelOf,
  openRunProgressLabel,
  runStatusLabel,
} from "./run-labels";
import { formatRunDateTime } from "./run-time";

export function RunInventoryList({
  query,
  tabWaiting,
  readScope,
  view,
  selectedId,
  direction,
  manualPaging,
  paused,
  onSelect,
  onPage,
}: {
  readonly query: UseInfiniteQueryResult<RunInventoryRead, Error>;
  readonly tabWaiting: boolean;
  readonly readScope: string;
  readonly view: PrimaryRunView;
  readonly selectedId: string;
  readonly direction: "forward" | "backward";
  readonly manualPaging: boolean;
  readonly paused: boolean;
  readonly onSelect: (runId: string) => void;
  readonly onPage: (cursor: string, direction: "forward" | "backward") => void;
}) {
  const page = query.data?.ok === true ? query.data.model : null;
  return (
    <WorkspaceReadRegion
      tabWaiting={tabWaiting}
      pending={query.data === undefined && !query.isError}
      scope={readScope}
      title="正在加载运行清单"
      description="正在从 MediaFlow API 读取运行清单。"
    >
      {(waitStatus) => (
        <>
          {query.data?.ok !== false && (
            <RunInventoryRows
              page={page}
              pending={query.data === undefined && !query.isError}
              waitStatus={waitStatus}
              selectedId={selectedId}
              direction={direction}
              manualPaging={manualPaging}
              onSelect={onSelect}
              onForward={() => {
                if (page?.nextCursor) {
                  onPage(page.nextCursor, "forward");
                }
              }}
              onBackward={() => {
                if (page?.previousCursor) {
                  onPage(page.previousCursor, "backward");
                }
              }}
            />
          )}
          {page !== null && !manualPaging && (
            <TaskCenterListTail
              query={query}
              scope={page.nextCursor}
              paused={paused}
            />
          )}
          {query.data === undefined ? null : !query.data.ok ? (
            <StatusBanner variant="error" title={query.data.failure.title}>
              <p>{query.data.failure.nextAction}</p>
              <div className="mf-actions">
                <RefreshControl
                  onRefresh={() => query.refetch({ cancelRefetch: false })}
                />
              </div>
            </StatusBanner>
          ) : page?.items.length === 0 ? (
            <StatusBanner variant="info" title="当前视图没有任务">
              {view === "all" && <p>可从资源库文件页选择文件开始整理。</p>}
            </StatusBanner>
          ) : null}
        </>
      )}
    </WorkspaceReadRegion>
  );
}

const COMPACT_RUN_INVENTORY = "(max-width: 760px)";

function subscribeRunInventoryLayout(onChange: () => void) {
  const query = window.matchMedia?.(COMPACT_RUN_INVENTORY);
  query?.addEventListener?.("change", onChange);
  return () => query?.removeEventListener?.("change", onChange);
}

function isCompactRunInventory() {
  return window.matchMedia?.(COMPACT_RUN_INVENTORY)?.matches ?? false;
}

export function runInventoryEntryId(runId: string) {
  return `mf-task-center-run-${encodeURIComponent(runId)}`;
}

function RunInventoryProgress({ run }: { readonly run: RunSummary }) {
  const progress = run.fileProgress;
  if (progress === null) {
    return <span className="mf-run-list-progress">不可用</span>;
  }
  const { settled, total } = progress;
  const openLabel =
    total === null ? openRunProgressLabel(settled, run.status) : undefined;
  return (
    <span className="mf-run-list-progress" title={openLabel}>
      {total === null && settled === 0 && run.status === "pending" ? (
        <>
          <span aria-hidden="true">—</span>
          <span className="mf-visually-hidden">{openLabel}</span>
        </>
      ) : (
        <>
          <span className="mf-run-list-progress-count">{settled}</span>
          {total === null ? " 项" : ` / ${total} 项`}
        </>
      )}
    </span>
  );
}

function RunInventoryRows({
  page,
  pending,
  waitStatus,
  selectedId,
  direction,
  manualPaging,
  onSelect,
  onForward,
  onBackward,
}: {
  readonly page: RunInventoryPage | null;
  readonly pending: boolean;
  readonly waitStatus: ReactNode;
  readonly selectedId: string;
  readonly manualPaging: boolean;
  readonly direction: "forward" | "backward";
  readonly onSelect: (runId: string) => void;
  readonly onForward: () => void;
  readonly onBackward: () => void;
}) {
  const compact = useSyncExternalStore(
    subscribeRunInventoryLayout,
    isCompactRunInventory,
    () => false,
  );
  const hasRows = page !== null && page.items.length > 0;
  const entries = page?.items.map((run, index) => {
    const operation = commandLabelOf(run);
    const taskName = run.sourceScope ?? operation;
    const showOperation = taskName !== operation;
    const selected = run.runId === selectedId;
    const identity = (
      <>
        <button
          type="button"
          id={runInventoryEntryId(run.runId)}
          className="mf-run-select"
          title={taskName}
          aria-label={
            showOperation ? `${taskName}，${operation}详情` : `${taskName}详情`
          }
          onClick={() => onSelect(run.runId)}
        >
          {taskName}
        </button>
        {showOperation && <span className="mf-run-kind">{operation}</span>}
        {!run.recognizedCommand && (
          <span className="mf-run-kind">（未识别的历史命令）</span>
        )}
        {run.taskId === null && (
          <span className="mf-run-kind">（无原生详情）</span>
        )}
      </>
    );
    const status = (
      <>
        <span className={run.attention ? "mf-run-attention" : undefined}>
          {run.recoveredCompletion ? "已完成（恢复成功）" : runStatusLabel(run)}
        </span>
        {run.status === "unknown" && "（证据不足）"}
        {run.problemTypes.length > 0 && (
          <span className="mf-run-kind">
            {" "}
            {run.problemTypes
              .map((problem) => RUN_PROBLEM_LABELS[problem])
              .join("、")}
          </span>
        )}
      </>
    );
    const result = <RunInventoryProgress run={run} />;
    const time = `${RUN_TRIGGER_LABELS[run.trigger]} · ${formatRunDateTime(run.createdAt)}`;
    if (compact) {
      return (
        <li
          key={run.runId}
          className={
            selected
              ? "mf-run-compact-card mf-run-selected"
              : "mf-run-compact-card"
          }
        >
          {index === 0 && waitStatus}
          <div className="mf-run-compact-head">
            <div className="mf-run-compact-identity">{identity}</div>
            <div className="mf-run-compact-status">{status}</div>
          </div>
          <dl className="mf-run-compact-facts">
            <div>
              <dt>处理进度</dt>
              <dd>{result}</dd>
            </div>
            <div>
              <dt>创建时间</dt>
              <dd>{time}</dd>
            </div>
          </dl>
        </li>
      );
    }
    return (
      <tr
        key={run.runId}
        className={selected ? "mf-run-selected" : undefined}
        aria-selected={selected}
      >
        <td className="mf-run-name-cell">
          {index === 0 && waitStatus}
          {identity}
        </td>
        <td className="mf-run-progress-cell">{result}</td>
        <td className="mf-run-status-cell">{status}</td>
        <td className="mf-run-time-cell">{time}</td>
      </tr>
    );
  });

  return (
    <>
      {compact ? (
        (pending || hasRows) && (
          <ul
            className={
              pending
                ? "mf-run-compact-list"
                : "mf-run-compact-list mf-workspace-list-surface"
            }
            aria-label="运行清单"
            role="list"
          >
            {pending ? (
              <li
                className="mf-run-compact-card mf-run-compact-pending"
                role="presentation"
              >
                {waitStatus}
              </li>
            ) : (
              entries
            )}
          </ul>
        )
      ) : (
        <ScrollRegion
          className="mf-run-table-wrap"
          frameClassName={
            hasRows
              ? "mf-run-inventory-frame mf-workspace-list-surface"
              : "mf-run-inventory-frame"
          }
          label="运行清单，可横向滚动"
          focusable
        >
          <table className="mf-run-table" aria-busy={pending || undefined}>
            <caption className="mf-visually-hidden">运行清单</caption>
            <thead>
              <tr>
                <th className="mf-run-col-name">任务</th>
                <th className="mf-run-col-progress">处理进度</th>
                <th className="mf-run-col-status">状态</th>
                <th className="mf-run-col-time">触发方式 / 创建时间</th>
              </tr>
            </thead>
            {pending && (
              <tbody className="mf-run-table-wait">
                <tr>
                  <td colSpan={4}>
                    <div className="mf-run-table-pending-space">
                      {waitStatus}
                    </div>
                  </td>
                </tr>
              </tbody>
            )}
            <tbody className="mf-run-table-entries">{entries}</tbody>
          </table>
        </ScrollRegion>
      )}
      {hasRows && (
        <div className="mf-actions">
          {manualPaging && (
            <>
              <button
                type="button"
                className="mf-button mf-button-secondary"
                disabled={!page.previousCursor}
                onClick={onBackward}
              >
                上一页
              </button>
              <button
                type="button"
                className="mf-button mf-button-secondary"
                disabled={
                  direction === "forward" ? !page.truncated : !page.nextCursor
                }
                onClick={onForward}
              >
                下一页
              </button>
            </>
          )}
          <span className="mf-dashboard-meta" data-task-center-run-total>
            共 {page.total} 条
          </span>
        </div>
      )}
    </>
  );
}
