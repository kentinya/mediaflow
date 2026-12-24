import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import {
  RUN_PROBLEM_LABELS,
  RUN_TRIGGER_LABELS,
  type RunProblemType,
} from "../../../entities/operations/run";
import { RUN_ITEM_STATUS_LABELS } from "../../../entities/operations/run-detail";
import { ApiReadError } from "../../../shared/api/api-errors";
import type { RunProblemFilesRead } from "../../../shared/api/run-api";
import { AuthorizedReadBoundary } from "../../../shared/auth/AuthorizedReadBoundary";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { WorkspaceReadRegion } from "../../../shared/ui/workspace-read-region";
import { TaskCenterListTail } from "./TaskCenterListTail";
import { TaskRefreshControl as RefreshControl } from "./TaskRefreshControl";
import { commandLabelOf, runStatusLabel } from "./run-labels";
import { canShowRetainedRange } from "./task-center-range";
import { taskFailureReason } from "./task-failure-reason";

const PROBLEM_REASON_LABELS: Readonly<Record<RunProblemType, string>> = {
  recognition: "识别类型需要确认",
  metadata: "元数据候选或搜索需要修正",
  classification: "分类目标需要确认",
  conflict: "目标位置存在冲突",
};

function fileNameOf(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

const INBOX_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: "待处理",
  processing: "进行中",
  waiting_confirm: "待确认",
  waiting_recognition: "待决定",
  waiting_metadata: "待决定",
  waiting_metadata_correction: "待修正",
  waiting_classification: "待决定",
  failed: "待核对",
  partial: "部分完成",
  success: "已完成",
  skipped: "已跳过",
  ignored: "已忽略",
  cancelled: "已取消",
  dry_run: "分析完成",
};

/** One file's durable, operator-readable short reason and problem type. */
function problemReason(entry: {
  readonly problemTypes: readonly RunProblemType[];
  readonly item: { readonly failure: { readonly category: string } | null };
}): string {
  const category =
    entry.item.failure === null ? null : entry.item.failure.category;
  const fromFailure = category === null ? null : taskFailureReason(category);
  if (fromFailure !== null) return fromFailure;
  return (
    PROBLEM_REASON_LABELS[entry.problemTypes[0] ?? "recognition"] ??
    "当前文件需要处理"
  );
}

export function ProblemInbox({
  query,
  tabWaiting,
  paused,
  manualPaging,
  readScope,
  onOpenTask,
  onOpenItem,
  onPage,
  hasCursor,
  onResetPage,
}: {
  readonly query: UseInfiniteQueryResult<RunProblemFilesRead, Error>;
  readonly paused: boolean;
  readonly manualPaging: boolean;
  readonly tabWaiting: boolean;
  readonly readScope: string;
  readonly onOpenTask: (runId: string) => void;
  readonly onOpenItem: (
    taskId: string,
    itemId: string,
    trigger: HTMLElement,
  ) => void;
  readonly onPage: (cursor: string, direction: "forward" | "backward") => void;
  readonly hasCursor: boolean;
  readonly onResetPage: () => void;
}) {
  const page = query.data?.ok === true ? query.data.model : null;
  const readFailed =
    (query.isError && !canShowRetainedRange(query)) ||
    (query.data !== undefined && !query.data.ok);
  const authorityFailure =
    query.isError &&
    query.error instanceof ApiReadError &&
    (query.error.category === "unauthorized" ||
      query.error.category === "forbidden");
  const resetPageAction =
    hasCursor && (readFailed || page?.items.length === 0) ? (
      <button
        type="button"
        className="mf-button mf-button-secondary"
        onClick={onResetPage}
      >
        回到第一页
      </button>
    ) : null;
  const groups =
    page === null
      ? []
      : page.items.reduce<
          {
            readonly runId: string;
            readonly run: (typeof page.items)[number]["run"];
            readonly items: (typeof page.items)[number][];
          }[]
        >((all, entry) => {
          const group = all.find(
            (candidate) => candidate.runId === entry.run.runId,
          );
          if (group === undefined) {
            all.push({
              runId: entry.run.runId,
              run: entry.run,
              items: [entry],
            });
          } else {
            group.items.push(entry);
          }
          return all;
        }, []);
  return (
    <AuthorizedReadBoundary
      query={{ ...query, isError: authorityFailure }}
      unavailableTitle="问题文件暂不可用"
    >
      {() => (
        <section
          id="mf-problem-inbox"
          className="mf-problem-inbox"
          aria-label="问题文件"
          tabIndex={-1}
        >
          <WorkspaceReadRegion
            tabWaiting={tabWaiting}
            pending={query.data === undefined && !query.isError}
            scope={readScope}
            title="正在加载问题文件"
            description="正在从 MediaFlow API 读取当前问题文件。"
          >
            {query.isError && !canShowRetainedRange(query) ? (
              <StatusBanner variant="error" title="问题文件暂时不可用">
                <p>
                  本次读取未完成。请重新读取；重读不会创建任务或修改媒体文件。
                </p>
                <div className="mf-actions">
                  <RefreshControl
                    onRefresh={() => query.refetch({ cancelRefetch: false })}
                  />
                  {resetPageAction}
                </div>
              </StatusBanner>
            ) : query.data === undefined ? null : !query.data.ok ? (
              <StatusBanner variant="error" title="问题文件暂时不可用">
                <p>{query.data.failure.nextAction}</p>
                <div className="mf-actions">
                  <RefreshControl
                    onRefresh={() => query.refetch({ cancelRefetch: false })}
                  />
                  {resetPageAction}
                </div>
              </StatusBanner>
            ) : page === null ? null : page.items.length === 0 ? (
              <StatusBanner variant="info" title="当前没有问题文件">
                <p>当前没有识别、元数据、分类或冲突问题需要处理。</p>
                {resetPageAction ? (
                  <div className="mf-actions">{resetPageAction}</div>
                ) : null}
              </StatusBanner>
            ) : (
              <>
                <div className="mf-problem-groups mf-workspace-list-surface">
                  {groups.map((group) => (
                    <section
                      className="mf-problem-group"
                      key={group.runId}
                      aria-labelledby={`mf-problem-group-${group.runId}`}
                    >
                      <header className="mf-problem-group-head">
                        <div>
                          <h4 id={`mf-problem-group-${group.runId}`}>
                            {group.run.sourceScope ?? commandLabelOf(group.run)}
                          </h4>
                          <p>
                            {commandLabelOf(group.run)} ·{" "}
                            {RUN_TRIGGER_LABELS[group.run.trigger]} ·{" "}
                            {runStatusLabel(group.run)}
                          </p>
                        </div>
                        <button
                          type="button"
                          className="mf-link-button"
                          onClick={() => onOpenTask(group.run.runId)}
                        >
                          查看任务详情
                        </button>
                      </header>
                      <ul className="mf-problem-file-list">
                        {group.items.map((entry) => (
                          <li key={`${entry.run.runId}:${entry.item.itemId}`}>
                            <button
                              type="button"
                              className="mf-problem-file-row"
                              data-problem-file-row="true"
                              onClick={(event) =>
                                onOpenItem(
                                  entry.run.runId,
                                  entry.item.itemId,
                                  event.currentTarget,
                                )
                              }
                              aria-label={`${fileNameOf(entry.item.sourcePath)}，${entry.problemTypes
                                .map((type) => RUN_PROBLEM_LABELS[type])
                                .join("、")}；打开任务详情并展开文件证据`}
                            >
                              <span className="mf-problem-file-copy">
                                <span className="mf-problem-file-name">
                                  {fileNameOf(entry.item.sourcePath)}
                                </span>
                                <span className="mf-problem-file-reason">
                                  {entry.problemTypes
                                    .map((type) => RUN_PROBLEM_LABELS[type])
                                    .join("、")}
                                  {" · "}
                                  {problemReason(entry)}
                                </span>
                              </span>
                              <span
                                className="mf-problem-file-status"
                                data-status={entry.item.status}
                              >
                                {INBOX_STATUS_LABELS[entry.item.status] ??
                                  RUN_ITEM_STATUS_LABELS[entry.item.status] ??
                                  entry.item.status}
                              </span>
                              <span
                                className="mf-problem-file-arrow"
                                aria-hidden="true"
                              >
                                ›
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ))}
                </div>
                {manualPaging ? (
                  <div className="mf-actions" aria-label="问题文件分页">
                    <button
                      type="button"
                      className="mf-button mf-button-secondary"
                      disabled={page.previousCursor === null}
                      onClick={() =>
                        page.previousCursor &&
                        onPage(page.previousCursor, "backward")
                      }
                    >
                      上一页
                    </button>
                    <button
                      type="button"
                      className="mf-button mf-button-secondary"
                      disabled={page.nextCursor === null}
                      onClick={() =>
                        page.nextCursor && onPage(page.nextCursor, "forward")
                      }
                    >
                      下一页
                    </button>
                  </div>
                ) : (
                  <TaskCenterListTail
                    query={query}
                    scope={page.nextCursor}
                    paused={paused}
                  />
                )}
              </>
            )}
          </WorkspaceReadRegion>
        </section>
      )}
    </AuthorizedReadBoundary>
  );
}
