/**
 * Shared presentational pieces of the V2 Automation inventory.
 *
 * Composition only: every value is a backend projection the caller already
 * read (definitions page, metrics document or execution-record page). Nothing
 * here filters, counts or derives authority on the client, and nothing here
 * renders a control whose action the backend did not advertise.
 */

import type {
  AutomationDefinitionModel,
  AutomationInventoryCountsModel,
  AutomationMetricsModel,
  AutomationRecordModel,
} from "../../../entities/operations/automation";
import { rowHighlightClass } from "../../../shared/ui/inventory-row-feedback";

/** The two sibling Automation tabs.  Runtime settings live in System Settings. */
export const AUTOMATION_TABS = ["definitions", "records"] as const;
export type AutomationTab = (typeof AUTOMATION_TABS)[number];

export const AUTOMATION_TAB_LABELS: Readonly<Record<AutomationTab, string>> = {
  definitions: "任务列表",
  records: "执行记录",
};

/** The documented no-comparable-data marker (never a fabricated 0%). */
export const NO_COMPARABLE_DATA = "暂无可比数据";
export const NO_STATISTIC = "暂无统计";

function metricNumber(value: number | null): string {
  return value === null ? NO_STATISTIC : String(value);
}

/**
 * One full-population metric card value.
 *
 * An unavailable read publishes `暂无统计`, not zero: absence of a query result
 * is a different fact from a truthful zero count.
 */
export function metricValue(
  metrics: AutomationMetricsModel | null,
  key: "definitions" | "admitted" | "success" | "comparison",
  totalDefinitions: number | null,
): string {
  if (metrics === null) return "—";
  if (!metrics.available) {
    return NO_STATISTIC;
  }
  switch (key) {
    case "definitions":
      return totalDefinitions === null
        ? NO_STATISTIC
        : String(totalDefinitions);
    case "admitted":
      return metricNumber(metrics.monthToDateAdmitted);
    case "success":
      return metrics.successRate === null
        ? NO_STATISTIC
        : `${Math.round(metrics.successRate * 100)}%`;
    default:
      return metrics.comparisonAvailable
        ? metricNumber(metrics.previousPeriodAdmitted)
        : NO_COMPARABLE_DATA;
  }
}

export function AutomationMetricCards({
  metrics,
  inventoryCounts,
  onOpenDefinitions,
}: {
  readonly metrics: AutomationMetricsModel | null;
  /** The full-population aggregates; never derived from the current page. */
  readonly inventoryCounts: AutomationInventoryCountsModel | null;
  readonly onOpenDefinitions: () => void;
}) {
  return (
    <ul className="mf-count-grid mf-automation-metric-grid">
      <li className="mf-count-card">
        <span className="mf-count-label">自动化任务数</span>
        <button
          type="button"
          className="mf-card-button"
          disabled={metrics === null}
          onClick={onOpenDefinitions}
        >
          <span className="mf-count-value">
            {metricValue(
              metrics,
              "definitions",
              inventoryCounts?.published ?? null,
            )}
          </span>
        </button>
        <span className="mf-count-label">
          {metrics === null
            ? ""
            : inventoryCounts === null
              ? "已启用数量不可用"
              : `已启用 ${inventoryCounts.enabled}`}
        </span>
      </li>
      <li className="mf-count-card">
        <span className="mf-count-label">本月执行次数</span>
        <span className="mf-count-value">
          {metricValue(metrics, "admitted", null)}
        </span>
        <span className="mf-count-label">
          {metrics === null || metrics.monthToDateActive === null
            ? ""
            : `进行中 ${metrics.monthToDateActive}`}
        </span>
      </li>
      <li className="mf-count-card">
        <span className="mf-count-label">成功率</span>
        <span className="mf-count-value">
          {metricValue(metrics, "success", null)}
        </span>
        <span className="mf-count-label">
          {metrics === null ||
          metrics.evaluatedCount === null ||
          metrics.monthToDateTerminal === null
            ? ""
            : `评估 ${metrics.evaluatedCount} 次 · 已结束 ${metrics.monthToDateTerminal} 次`}
          {metrics === null ||
          metrics.monthToDateNoWork === null ||
          metrics.monthToDateNoWork === 0
            ? ""
            : ` · 其中无工作完成 ${metrics.monthToDateNoWork}`}
        </span>
      </li>
      <li className="mf-count-card">
        <span className="mf-count-label">较上月</span>
        <span className="mf-count-value">
          {metricValue(metrics, "comparison", null)}
        </span>
        <span className="mf-count-label">
          {metrics?.comparisonAvailable ? "上一日历同期已计入的执行次数" : ""}
        </span>
      </li>
    </ul>
  );
}

function scheduleText(definition: AutomationDefinitionModel): string {
  const { document } = definition;
  if (document.scheduleType === "interval") {
    return `每隔 ${document.intervalSeconds} 秒`;
  }
  return `${document.cron} (${document.timezone})`;
}

function resultBadgeClass(status: string | null): string {
  switch (status) {
    case "completed":
      return "mf-status-badge mf-status-ok";
    case "partial_success":
      return "mf-status-badge mf-status-warn";
    case "failed":
    case "blocked":
      return "mf-status-badge mf-status-bad";
    default:
      return "mf-status-badge";
  }
}

/** One definition row of the reference-style task table. */
export function AutomationDefinitionRow({
  definition,
  onEdit,
  onCopy,
  onRunOnce,
  onRemove,
  highlighted = false,
}: {
  readonly definition: AutomationDefinitionModel;
  readonly onEdit: (() => void) | null;
  readonly onCopy: (() => void) | null;
  readonly onRunOnce: (() => void) | null;
  /**
   * The host receives the exact control that opened the card, so a settled list
   * can continue from the row that took its place without guessing.
   */
  readonly onRemove: ((entry: HTMLElement) => void) | null;
  /** Briefly mark the row just created, saved or copied by this operator. */
  readonly highlighted?: boolean;
}) {
  return (
    <tr
      className={rowHighlightClass(undefined, highlighted)}
      data-updated={highlighted ? "true" : undefined}
      data-automation-definition-row={definition.document.id}
    >
      <td>
        <span>{definition.document.name}</span>
        <p className="mf-dashboard-meta">
          {definition.document.sourceScope ?? "资源库根目录"}
        </p>
      </td>
      <td className="mf-automation-state-cell">
        <span className="mf-status-badge">
          {definition.document.enabled ? "启用" : "停用"}
        </span>
      </td>
      <td>自动整理</td>
      <td>{definition.document.resourceLibraryId}</td>
      <td>{scheduleText(definition)}</td>
      <td className="mf-automation-time">
        {definition.document.enabled ? (
          <AutomationTime value={definition.nextRunAt} />
        ) : (
          <span title="计划已停用，当前没有下一次定时执行">—</span>
        )}
      </td>
      <td>
        <div className="mf-actions">
          {onEdit !== null && (
            <button
              type="button"
              className="mf-button mf-button-secondary mf-card-opening-invoker"
              id={`automation-edit-entry-${definition.document.id}`}
              data-automation-edit-entry={definition.document.id}
              onClick={onEdit}
            >
              编辑
            </button>
          )}
          {onCopy !== null && (
            <button
              type="button"
              id={`automation-copy-entry-${definition.document.id}`}
              className="mf-button mf-button-secondary mf-card-opening-invoker"
              data-automation-copy-entry={definition.document.id}
              onClick={onCopy}
            >
              复制
            </button>
          )}
          {onRunOnce !== null && (
            <button
              type="button"
              id={`automation-run-once-entry-${definition.document.id}`}
              className="mf-button mf-button-secondary mf-card-opening-invoker"
              onClick={onRunOnce}
            >
              运行一次
            </button>
          )}
          {onRemove !== null && (
            <button
              type="button"
              id={`automation-remove-entry-${definition.document.id}`}
              className="mf-button mf-button-secondary mf-card-opening-invoker"
              data-automation-remove-entry={definition.document.id}
              onClick={(event) => onRemove(event.currentTarget)}
            >
              移除
            </button>
          )}
        </div>
        {!definition.actions.runOnce.available &&
          definition.actions.runOnce.reason && (
            <p className="mf-dashboard-meta">
              {definition.actions.runOnce.reason}
            </p>
          )}
      </td>
    </tr>
  );
}

const RECORD_RESULT_LABELS: Readonly<Record<string, string>> = {
  // Slice 48 RO-4: a record's outcome is the Task flow status — "已完成"
  // says the flow ended, never that every file succeeded.
  completed: "已完成",
  partial_success: "部分成功",
  failed: "失败",
  cancelled: "已取消",
  pending: "等待中",
  running: "进行中",
  waiting: "等待中",
  unknown: "状态未知",
};

/** One read-only Automation execution record; file counts are not flow status. */
export function AutomationRecordRow({
  record,
}: {
  readonly record: AutomationRecordModel;
}) {
  const outcome = record.recordOutcome;
  return (
    <tr data-automation-record-row={record.recordId}>
      <td>
        <span>{record.definitionName ?? record.definitionId}</span>
        <p className="mf-dashboard-meta">
          {record.trigger === "scheduled" ? "定时触发" : "手动运行一次"}
        </p>
      </td>
      <td>
        <span className={resultBadgeClass(outcome.status)}>
          {RECORD_RESULT_LABELS[outcome.status]}
        </span>
        {outcome.noWork && <p className="mf-dashboard-meta">无工作完成</p>}
      </td>
      <td className="mf-automation-time">
        <AutomationTime value={record.executionStartedAt} />
      </td>
      <td className="mf-automation-time">
        <AutomationTime value={record.executionFinishedAt} />
      </td>
      <td>
        {record.totalItems === null
          ? "—"
          : `${outcome.successItems}/${record.totalItems}`}
      </td>
    </tr>
  );
}

/** Human-readable local time; the exact persisted timestamp remains available. */
export function AutomationTime({ value }: { readonly value: string | null }) {
  if (value === null) return <>—</>;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()))
    return <span title={value}>时间不可用</span>;
  return (
    <time dateTime={value} title={value}>
      {new Intl.DateTimeFormat("zh-CN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(date)}
    </time>
  );
}
