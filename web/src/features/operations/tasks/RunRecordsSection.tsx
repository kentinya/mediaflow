import {
  type RunRecord,
  type RunRecordKind,
  RUN_RECORD_KINDS,
  RUN_RECORD_KIND_LABELS,
  type RunRecordsPage,
} from "../../../entities/operations/run-detail";
import type { RunDetailState } from "./run-detail-state";
import { useAuthToken } from "../../../shared/api/auth-context";
import { useInfiniteQuery } from "@tanstack/react-query";
import { runRecordsRangeOptions } from "./run-detail-query";
import { canShowRetainedRange } from "./task-center-range";
import { useEffect } from "react";
import { RunDetailListWait, DetailPager } from "./RunDetailListControls";
import { AuthorizedReadBoundary } from "../../../shared/auth/AuthorizedReadBoundary";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { formatRunDateTime } from "./run-time";
import { TaskCenterListTail } from "./TaskCenterListTail";

/** Chinese labels for the bounded audit actions of the records stream. */
const RUN_AUDIT_ACTION_LABELS: Readonly<Record<string, string>> = {
  task_retry: "失败重试决策",
  ignore_decision: "忽略决策",
  recovery_request: "恢复请求",
  recognition_retry: "识别重试决策",
  recognition_decision: "识别决策",
  metadata_decision: "元数据决策",
  metadata_correction_decision: "元数据修正决策",
  classification_decision: "分类决策",
  conflict_decision: "冲突处理决策",
};

function recordSummary(record: RunRecord): string {
  if (record.kind === "result" && record.result !== null) {
    const result = record.result;
    return [
      result.operation ?? "无操作",
      result.status,
      result.destinationPath ?? "",
      result.failure ? `${result.failure.category}` : "",
    ]
      .filter((value) => value.length > 0)
      .join(" · ");
  }
  if (record.kind === "evidence" && record.evidence !== null) {
    return `${record.evidence.outcome} · 第 ${record.evidence.attempts} 次尝试`;
  }
  if (record.kind === "log") {
    return [
      record.level ?? "级别未知",
      record.event ?? "",
      record.status ? `[${record.status}]` : "",
      record.component ?? "",
    ]
      .filter((value) => value.length > 0)
      .join(" · ");
  }
  return [
    RUN_AUDIT_ACTION_LABELS[record.action ?? ""] ?? record.action ?? "控制记录",
    record.state ?? "",
    record.actor ?? "",
  ]
    .filter((value) => value.length > 0)
    .join(" · ");
}

export function RunRecordsSection({
  runId,
  state,
  onKindChange,
  onStateChange,
  active,
}: {
  readonly runId: string;
  readonly state: RunDetailState;
  readonly onKindChange: (kind: RunRecordKind | null) => void;
  readonly onStateChange: (next: Partial<RunDetailState>) => void;
  readonly active: boolean;
}) {
  const token = useAuthToken();
  const query = useInfiniteQuery(
    runRecordsRangeOptions(token, {
      runId,
      kind: state.recordKind,
      cursor: state.recordCursor,
      active,
    }),
  );
  const manualPaging = typeof IntersectionObserver !== "function";
  const visibleRead = {
    ...query,
    isError: query.isError && !canShowRetainedRange(query),
  };
  const { refetch } = query;
  const temporarilyUnavailable =
    visibleRead.isError ||
    (query.data?.ok === false && query.data.failure.kind === "unavailable");
  // Record reads recover automatically without resubmitting any task action.
  // Scope the retry budget to the current page/filter and stop when it is
  // left, when the read succeeds, or when permission changes.
  useEffect(() => {
    if (!temporarilyUnavailable) return;
    let cancelled = false;
    let timer: number | undefined;
    let attempts = 0;
    function schedule() {
      if (cancelled || attempts >= 3) return;
      timer = window.setTimeout(
        async () => {
          attempts += 1;
          const result = await refetch({ cancelRefetch: false });
          if (
            result.isError ||
            (result.data?.ok === false &&
              result.data.failure.kind === "unavailable")
          ) {
            schedule();
          }
        },
        1000 * 2 ** attempts,
      );
    }
    schedule();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    refetch,
    runId,
    state.recordCursor,
    state.recordKind,
    temporarilyUnavailable,
  ]);
  return (
    <section className="mf-count-section" aria-label="操作记录">
      <div className="mf-run-items-head">
        <label htmlFor="run-record-kind">类型筛选</label>
        <select
          id="run-record-kind"
          value={state.recordKind ?? "all"}
          onChange={(event) => {
            const value = event.target.value;
            onKindChange(value === "all" ? null : (value as RunRecordKind));
          }}
        >
          <option value="all">全部类型</option>
          {RUN_RECORD_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {RUN_RECORD_KIND_LABELS[kind]}
            </option>
          ))}
        </select>
      </div>
      <RunDetailListWait
        key={JSON.stringify([runId, state.recordKind, state.recordCursor])}
        pending={token !== null && query.isPending}
      />
      <AuthorizedReadBoundary
        query={visibleRead}
        unavailableTitle="操作记录暂不可用"
      >
        {({ data }) => {
          if (data === undefined) return null;
          if (!data.ok) {
            return (
              <StatusBanner variant="error" title={data.failure.title}>
                <p>{data.failure.nextAction}</p>
              </StatusBanner>
            );
          }
          const page: RunRecordsPage = data.model;
          return (
            <>
              {page.records.length === 0 ? (
                <p className="mf-run-records-empty">当前筛选没有记录。</p>
              ) : (
                <ul className="mf-run-record-list" aria-label="操作记录条目">
                  {page.records.map((record) => (
                    <li key={record.recordId} className="mf-run-record">
                      <div className="mf-run-record-head">
                        <span className="mf-run-record-time">
                          {formatRunDateTime(record.occurredAt)}
                        </span>
                        <span className="mf-run-record-kind">
                          {record.kindLabel}
                        </span>
                      </div>
                      <p className="mf-run-record-summary">
                        {recordSummary(record)}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              {manualPaging &&
                (page.previousCursor !== null ||
                  page.nextCursor !== null ||
                  page.truncated) && (
                  <DetailPager
                    previousCursor={page.previousCursor}
                    nextCursor={page.nextCursor}
                    truncated={page.truncated}
                    direction={state.recordDirection}
                    onCursor={(cursor, next) =>
                      onStateChange({
                        recordCursor: cursor,
                        recordDirection: next,
                      })
                    }
                    label="记录"
                  />
                )}
              {!manualPaging && (
                <TaskCenterListTail
                  query={query}
                  scope={page.nextCursor}
                  card
                />
              )}
              <p className="mf-dashboard-meta">
                {page.kindFilter === null
                  ? `共 ${page.matchingTotal} 条记录 · 结果 ${page.kindCounts.result} · 证据 ${page.kindCounts.evidence} · 日志 ${page.kindCounts.log} · 审计 ${page.kindCounts.audit}`
                  : `匹配 ${page.matchingTotal} 条记录`}
              </p>
            </>
          );
        }}
      </AuthorizedReadBoundary>
    </section>
  );
}
