import type { TaskItemRecoveryModel } from "../../../entities/operations/task-item-recovery";
import {
  filesProblemBadge,
  overviewPendingReason,
  previewItemProblemKind,
  settledDecisionReason,
} from "./manual-organize-item-review";
import {
  operationLabel,
  previewItemTechnicalStage,
} from "./manual-organize-review-text";
import type { ReactNode, RefObject } from "react";
import type { OrganizeDiscoveryModel } from "../../../entities/operations/discovery";
import type { OrganizePreviewModel } from "../../../entities/operations/organize";
import { Button } from "../../../shared/ui/Button";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { FilesStatusCard } from "./FilesStatusCard";
import type {
  FilesOverviewRow,
  OrganizeOverviewStatus,
} from "./manual-organize-overview-rows";
import { REASON_LABELS, label } from "./organize-status-labels";

export interface FilesOverviewNotice {
  readonly kind: "success" | "warning" | "error";
  /** A specific result name; omitted falls back to the analysis read-back. */
  readonly title?: string;
  /** A newer confirmable plan was read back for this file. */
  readonly planUpdated?: boolean;
  readonly text: string;
}

export type OverviewRowPhase = "saved-decision" | "awaiting-confirmation";

interface ManualOrganizeOverviewProps {
  readonly preview: Pick<OrganizePreviewModel, "current" | "truncated">;
  readonly rows: readonly FilesOverviewRow[];
  readonly confirmableCount: number;
  readonly renderRow: (
    row: FilesOverviewRow,
    phase: OverviewRowPhase | undefined,
  ) => ReactNode;
  readonly taskFacts: ReadonlyMap<string, TaskItemRecoveryModel>;
  readonly selection: OrganizeDiscoveryModel["selection"] | undefined;
  readonly reachedFileLimit: boolean;
  readonly notice: FilesOverviewNotice | null;
  readonly blocker: {
    readonly reason: string;
    readonly nextAction: string;
  } | null;
  readonly rangeReanalysisPending: boolean;
  readonly preparationStatusRunning: boolean;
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
  taskFacts,
  selection,
  reachedFileLimit,
  notice,
  blocker,
  rangeReanalysisPending,
  preparationStatusRunning,
  previewReadFailed,
  readingPreview,
  onReadPreview,
  records,
  overviewHeadingRef,
  overviewListRef,
  sourceReadFindings,
  reanalysisAction,
}: ManualOrganizeOverviewProps) {
  const analyzing = rangeReanalysisPending || preparationStatusRunning;
  const displayRows = rows.map((row) => {
    let phase: OverviewRowPhase | undefined;
    if (row.item !== null && row.status !== "recorded") {
      const fact = taskFacts.get(row.item.itemId);
      if (
        row.status === "pending" &&
        fact?.checkpoint.status === "pending" &&
        fact.checkpoint.rawStage.endsWith("_resolved") &&
        fact.decision === null
      ) {
        phase = "saved-decision";
      } else if (
        analyzing &&
        (row.status === "ready" ||
          row.status === "included" ||
          (row.item.status === "stale" &&
            !row.item.truncated &&
            row.item.executionState === "ready_for_explicit_authorization"))
      ) {
        phase = "awaiting-confirmation";
      }
    }
    return { row, phase, group: phase ?? row.status };
  });
  const pendingCount = displayRows.filter(
    ({ group }) => group === "pending",
  ).length;
  const includedCount = rows.filter((row) => row.status === "included").length;
  const recordedCount = rows.filter((row) => row.status === "recorded").length;
  const readyCopy =
    includedCount > 0
      ? "核对逐项去向后，统一确认本次要整理的文件。"
      : "打开任一就绪文件并选择纳入，才可以确认整理。";
  const staleSummary = !analyzing && !preview.current && blocker !== null;
  const tag = analyzing
    ? "分析中"
    : staleSummary
      ? "暂不能确认"
      : pendingCount > 0
        ? "复核中"
        : confirmableCount > 0
          ? "准备就绪"
          : "复核结果";
  const copy = analyzing
    ? "新方案就绪后可确认整理。"
    : staleSummary
      ? `${blocker.reason} ${blocker.nextAction}`
      : pendingCount > 0
        ? "可先处理下列文件，也可以只确认已就绪且已纳入的文件。"
        : confirmableCount > 0
          ? readyCopy
          : "本次没有可确认的文件，仍可查看每项的当前状态。";
  const renderGroup = (
    title: string,
    statuses: readonly (OrganizeOverviewStatus | OverviewRowPhase)[],
  ) => {
    const groupRows = displayRows.filter(({ group }) =>
      statuses.includes(group),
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
          {title !== "待处理文件" ? <span>{groupRows.length} 项</span> : null}
        </div>
        <ul className="mf-organize-overview-list">
          {groupRows.map(({ row, phase }) => renderRow(row, phase))}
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
        busy={analyzing && !previewReadFailed}
        headingId="mf-organize-overview-title"
        headingRef={overviewHeadingRef}
      />
      {reachedFileLimit && (
        <p className="mf-dashboard-meta">
          本次已达到整理文件上限，其余文件留在原处。
        </p>
      )}
      {rangeReanalysisPending && previewReadFailed ? (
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
      <div ref={overviewListRef} className="mf-organize-overview-groups">
        {renderGroup("待处理文件", ["pending"])}
        {renderGroup("已保存决定的文件", ["saved-decision"])}
        {renderGroup("就绪文件", [
          "ready",
          "included",
          "awaiting-confirmation",
        ])}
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
  onOpen,
}: {
  readonly rowKey: string;
  readonly filename: string;
  readonly status: OrganizeOverviewStatus;
  readonly statusText: string;
  readonly description: string;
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
            className={`mf-organize-overview-status mf-organize-overview-status-${status === "included" ? "ready" : status}`}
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

/** One Files overview row, derived only from the current exact summary. */
const OVERVIEW_STATUS_LABELS: Readonly<Record<OrganizeOverviewStatus, string>> =
  {
    pending: "待处理",
    ready: "可确认",
    included: "已纳入",
    recorded: "已有记录",
  };

export function ManualOrganizeFilesOverviewRow({
  row: { item, record, settled, status, key },
  omitted,
  phase,
  taskFact,
  organizeTaskId,
  organizeFlowEnded,
  onOpenItem,
  onOpenRecord,
}: {
  readonly row: FilesOverviewRow;
  readonly omitted: boolean;
  readonly phase?: OverviewRowPhase;
  readonly taskFact: TaskItemRecoveryModel | undefined;
  readonly organizeTaskId: string | null;
  readonly organizeFlowEnded: boolean;
  readonly onOpenItem: (itemId: string) => void;
  readonly onOpenRecord: (taskItemId: string) => void;
}) {
  const filename = item?.sourceFilename ?? record?.filename ?? key;
  const problem =
    item?.problemTaskItemId == null ? null : previewItemProblemKind(item);
  const choicePending =
    item !== null &&
    status === "pending" &&
    item.problemTaskItemId !== null &&
    problem !== null;
  const ready =
    item !== null &&
    (status === "ready" ||
      status === "included" ||
      phase === "awaiting-confirmation");
  const statusText =
    phase === "saved-decision"
      ? "待分析"
      : phase === "awaiting-confirmation"
        ? "待确认"
        : settled !== null
          ? settled.status === "skipped"
            ? "已跳过"
            : "已忽略"
          : ready
            ? "可确认"
            : OVERVIEW_STATUS_LABELS[status];
  const description =
    phase === "saved-decision"
      ? "决定已保存"
      : settled !== null
        ? settledDecisionReason(settled.status)
        : ready
          ? omitted
            ? "暂不纳入"
            : [
                operationLabel(item.operation),
                item.title,
                item.mediaIdentity?.year,
              ]
                .filter(Boolean)
                .join(" · ")
          : choicePending
            ? `${filesProblemBadge(problem)} · 待处理`
            : item !== null
              ? status === "pending" ||
                item.capabilities?.verdict === "capability_gap" ||
                previewItemTechnicalStage(item) === "metadata"
                ? overviewPendingReason(
                    item,
                    organizeTaskId,
                    taskFact,
                    organizeFlowEnded,
                  )
                : "已受理执行 · 实际结果见原任务"
              : "";
  return (
    <ManualOrganizeOverviewRow
      rowKey={key}
      filename={filename}
      status={phase === "awaiting-confirmation" ? "ready" : status}
      statusText={statusText}
      description={description}
      onOpen={() => {
        if (item !== null) onOpenItem(item.itemId);
        else if (record !== null) onOpenRecord(record.taskItemId);
      }}
    />
  );
}
