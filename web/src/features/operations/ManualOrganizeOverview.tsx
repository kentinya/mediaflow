import type { ReactNode, RefObject } from "react";
import type { OrganizeDiscoveryModel } from "../../entities/operations/discovery";
import type { OrganizePreviewModel } from "../../entities/operations/organize";
import type { ManualPreviewItemModel } from "../../entities/operations/preview";
import { Button } from "../../shared/ui/Button";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { FilesStatusCard } from "./FilesStatusCard";
import { REASON_LABELS, label } from "./organize-status-labels";

export type OrganizeOverviewStatus =
  "pending" | "ready" | "included" | "recorded";

/** One exact decision result already read back for a Files overview row. */
export interface FilesSettledDecision {
  readonly taskItemId: string;
  readonly status: "skipped" | "ignored";
}

/**
 * One durable skipped/ignored TaskItem of this exact organize Task. A newer
 * exact summary may stop publishing a settled file, so this read is the only
 * evidence that keeps its result readable on the original overview.
 */
export interface FilesSettledRecord extends FilesSettledDecision {
  readonly storageId: string;
  readonly sourcePath: string;
  readonly resourceLibraryId: string | null;
  readonly filename: string;
}

/** One overview row, backed by the current plan, its record, or both. */
export interface FilesOverviewRow {
  readonly item: ManualPreviewItemModel | null;
  readonly record: FilesSettledRecord | null;
  readonly settled: FilesSettledDecision | null;
  readonly status: OrganizeOverviewStatus;
  /** The stable row identity used for focus and merge checks. */
  readonly key: string;
}
export interface FilesOverviewNotice {
  readonly kind: "success" | "warning" | "error";
  /** A specific result name; omitted falls back to the analysis read-back. */
  readonly title?: string;
  /** A newer confirmable plan was read back for this file. */
  readonly planUpdated?: boolean;
  readonly text: string;
}

interface ManualOrganizeOverviewProps {
  readonly preview: Pick<OrganizePreviewModel, "current" | "truncated">;
  readonly rows: readonly FilesOverviewRow[];
  readonly confirmableCount: number;
  readonly renderRow: (
    row: FilesOverviewRow,
    reanalyzing: boolean,
  ) => ReactNode;
  readonly selection: OrganizeDiscoveryModel["selection"] | undefined;
  readonly notice: FilesOverviewNotice | null;
  readonly blocker: {
    readonly reason: string;
    readonly nextAction: string;
  } | null;
  readonly rangeReanalysisPending: boolean;
  readonly preparationStatusRunning: boolean;
  readonly previewSupersededByNewerPlan: boolean;
  readonly previewReadFailed: boolean;
  readonly readingPreview: boolean;
  readonly onReadPreview: () => void;
  readonly records: {
    readonly taskId: string | null;
    readonly unreadable: boolean;
    readonly truncated: boolean;
    readonly reading: boolean;
    readonly onRead: () => void;
  };
  readonly overviewHeadingRef: RefObject<HTMLHeadingElement | null>;
  readonly overviewListRef: RefObject<HTMLDivElement | null>;
  readonly sourceReadFindings: ReactNode;
  readonly reanalysisAction: ReactNode;
}

export function ManualOrganizeOverview({
  preview,
  rows,
  confirmableCount,
  renderRow,
  selection,
  notice,
  blocker,
  rangeReanalysisPending,
  preparationStatusRunning,
  previewSupersededByNewerPlan,
  previewReadFailed,
  readingPreview,
  onReadPreview,
  records,
  overviewHeadingRef,
  overviewListRef,
  sourceReadFindings,
  reanalysisAction,
}: ManualOrganizeOverviewProps) {
  const reanalyzes = (row: FilesOverviewRow) =>
    rangeReanalysisPending &&
    (row.status === "ready" || row.status === "included");
  const reanalyzingCount = rows.filter(reanalyzes).length;
  const pendingCount =
    rows.filter((row) => row.status === "pending").length + reanalyzingCount;
  const includedCount = rangeReanalysisPending
    ? 0
    : rows.filter((row) => row.status === "included").length;
  const recordedCount = rows.filter((row) => row.status === "recorded").length;
  const decisionSettled = rows.some((row) => row.settled !== null);
  const readyCopy =
    includedCount > 0
      ? "核对逐项去向后，统一确认本次要整理的文件。"
      : "打开任一就绪文件并选择纳入，才可以确认整理。";
  const staleSummary =
    !rangeReanalysisPending && !preview.current && blocker !== null;
  const tag = rangeReanalysisPending
    ? "复核中"
    : preparationStatusRunning
      ? "分析中"
      : staleSummary
        ? "暂不能确认"
        : pendingCount > 0
          ? "复核中"
          : confirmableCount > 0
            ? "准备就绪"
            : "复核结果";
  const copy = rangeReanalysisPending
    ? "可先处理下列文件，也可以只确认已就绪且已纳入的文件。"
    : preparationStatusRunning
      ? "后台正在重新分析同一准备；新的当前方案就绪前，以下内容只供核对，不能确认。"
      : staleSummary
        ? `${blocker.reason} ${blocker.nextAction}`
        : pendingCount > 0
          ? "可先处理下列文件，也可以只确认已就绪且已纳入的文件。"
          : confirmableCount > 0
            ? readyCopy
            : "本次没有可确认的文件，仍可查看每项的当前状态。";
  const renderGroup = (
    title: string,
    statuses: readonly OrganizeOverviewStatus[],
  ) => {
    const groupRows = rows.filter((row) =>
      statuses.includes(reanalyzes(row) ? "pending" : row.status),
    );
    if (groupRows.length === 0) return null;
    return (
      <section
        className="mf-organize-overview-group"
        aria-label={title}
        key={title}
      >
        <div className="mf-organize-overview-group-head">
          <h4>{title}</h4>
          {title !== "待处理文件" ? (
            <span>{groupRows.length} 项</span>
          ) : reanalyzingCount > 0 ? (
            <span>{reanalyzingCount} 项正在分析</span>
          ) : null}
        </div>
        <ul className="mf-organize-overview-list">
          {groupRows.map((row) => renderRow(row, reanalyzes(row)))}
        </ul>
      </section>
    );
  };
  return (
    <section aria-label="本次整理概览" className="mf-organize-overview">
      <FilesStatusCard
        tag={tag}
        title={notice?.planUpdated === true ? "整理方案已更新" : "本次整理概览"}
        copy={copy}
        tone={
          staleSummary
            ? "amber"
            : pendingCount === 0 && confirmableCount > 0
              ? "green"
              : "blue"
        }
        icon={pendingCount === 0 && confirmableCount > 0 ? "✓" : "≡"}
        busy={preparationStatusRunning && !rangeReanalysisPending}
        headingId="mf-organize-overview-title"
        headingRef={overviewHeadingRef}
      />
      {rangeReanalysisPending ? (
        previewReadFailed ? (
          <StatusBanner variant="warning" title="新方案暂时无法读取">
            <Button
              type="button"
              variant="secondary"
              disabled={readingPreview}
              onClick={onReadPreview}
            >
              重新读取方案
            </Button>
          </StatusBanner>
        ) : (
          <div className="mf-organize-range-analysis" role="status">
            <strong>正在重新分析</strong>
            <p>使用原任务范围生成新摘要，完成后可重新复核。</p>
          </div>
        )
      ) : null}
      {notice?.kind === "warning" ? (
        <div className="mf-organize-overview-warning" role="status">
          <strong>{notice.title ?? "出现新的待处理问题"}</strong>
          <p>{notice.text}</p>
        </div>
      ) : notice !== null && notice.planUpdated !== true ? (
        <StatusBanner
          variant={notice.kind}
          title={
            notice.title ??
            (notice.kind === "success" ? "已重新分析" : "出现新的待处理问题")
          }
        >
          <p role="status">{notice.text}</p>
        </StatusBanner>
      ) : null}
      {records.unreadable ? (
        <StatusBanner variant="warning" title="暂时无法读取原任务的已结算记录">
          <p role="status">
            原任务 {records.taskId}{" "}
            的跳过与忽略记录读取失败；当前只显示可读的方案行。已结算文件不会因此重新可确认，也不会重放分析或执行。
          </p>
          <div className="mf-actions">
            <Button
              type="button"
              variant="secondary"
              disabled={records.reading}
              onClick={records.onRead}
            >
              {records.reading ? "正在重新读取…" : "重新读取已结算记录"}
            </Button>
          </div>
        </StatusBanner>
      ) : null}
      {records.truncated ? (
        <p className="mf-organize-overview-note" role="status">
          原任务的已结算记录超出本次有界读取范围；以下仅显示已读取的跳过与忽略记录，重新读取不会改变任何文件状态。
        </p>
      ) : null}
      <dl className="mf-organize-overview-counts" aria-label="本次整理概览计数">
        <div>
          <dt>已选 / 可确认</dt>
          <dd>
            {includedCount} / {rangeReanalysisPending ? 0 : confirmableCount}
          </dd>
        </div>
        <div>
          <dt>需要处理</dt>
          <dd>{pendingCount}</dd>
        </div>
        <div>
          <dt>已有记录</dt>
          <dd>{recordedCount}</dd>
        </div>
      </dl>
      {reanalysisAction}
      {preview.truncated ? (
        <p className="mf-organize-overview-note" role="status">
          该方案摘要曾被截断，不能作为执行依据；请缩小范围后重新准备。
        </p>
      ) : null}
      {!rangeReanalysisPending &&
      blocker !== null &&
      !preview.current &&
      !decisionSettled &&
      (previewSupersededByNewerPlan || pendingCount === 0) ? (
        <p className="mf-organize-overview-note" role="status">
          {blocker.reason} {blocker.nextAction}
        </p>
      ) : null}
      <div ref={overviewListRef} className="mf-organize-overview-groups">
        {renderGroup("待处理文件", ["pending"])}
        {renderGroup("就绪文件", ["ready", "included"])}
        {renderGroup("其余文件", ["recorded"])}
      </div>
      {selection !== undefined && selection.scopes.length > 0 ? (
        <details className="mf-organize-overview-refused">
          <summary>查看受理范围</summary>
          <ul>
            {selection.scopes.map((scope) => (
              <li
                key={`${scope.kind}:${scope.path}`}
                className="mf-exact-identity"
              >
                {scope.path}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {sourceReadFindings}
      {selection !== undefined && selection.refused.length > 0 ? (
        <details className="mf-organize-overview-refused">
          <summary>未受理的所选条目({selection.refused.length} 项)</summary>
          <ul>
            {selection.refused.map((refused) => (
              <li key={`overview-refused-${refused.kind}:${refused.path}`}>
                <span className="mf-exact-identity">{refused.path}</span> —{" "}
                {label(REASON_LABELS, refused.reason)}
                {refused.nextAction === "" ? "" : `；${refused.nextAction}`}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

export function ManualOrganizeOverviewRow({
  rowKey,
  filename,
  status,
  statusText,
  description,
  reanalyzing,
  onOpen,
}: {
  readonly rowKey: string;
  readonly filename: string;
  readonly status: OrganizeOverviewStatus;
  readonly statusText: string;
  readonly description: string;
  readonly reanalyzing: boolean;
  readonly onOpen: () => void;
}) {
  return (
    <li
      className={`mf-organize-overview-item mf-organize-overview-item-${status}`}
    >
      <button
        type="button"
        className="mf-organize-overview-row mf-organize-overview-file"
        data-organize-overview-item={rowKey}
        aria-label={`查看 ${filename}`}
        disabled={reanalyzing}
        onClick={onOpen}
      >
        <span className="mf-organize-overview-file-icon" aria-hidden="true">
          ▷
        </span>
        <span className="mf-organize-overview-file-copy">
          <strong>{filename}</strong>
          <span className="mf-organize-overview-summary">{description}</span>
        </span>
        <span className="mf-organize-overview-side">
          <span
            className={`mf-organize-overview-status mf-organize-overview-status-${reanalyzing ? "analyzing" : status === "included" ? "ready" : status}`}
          >
            {statusText}
          </span>
          <span className="mf-organize-overview-enter" aria-hidden="true">
            ›
          </span>
        </span>
      </button>
    </li>
  );
}
