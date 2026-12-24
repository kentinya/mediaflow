import { Link } from "@tanstack/react-router";
import type { AutomationDefinitionsPage } from "../../../entities/operations/automation";
import { PageHeader } from "../../../shared/ui/PageHeader";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import {
  AutomationMetricCards,
  type AutomationTab,
} from "./AutomationInventory";

export function AutomationWorkspaceHeader({
  tab,
  definitionsPage,
  definitionsReadSettled,
  definitionsLookupFailed,
  headerFailure,
  headerRefreshing,
  onCreate,
  onRetryHeader,
  onOpenDefinitions,
}: {
  readonly tab: AutomationTab;
  readonly definitionsPage: AutomationDefinitionsPage | null;
  readonly definitionsReadSettled: boolean;
  readonly definitionsLookupFailed: boolean;
  readonly headerFailure: {
    readonly title: string;
    readonly nextAction: string;
  } | null;
  readonly headerRefreshing: boolean;
  readonly onCreate: () => void;
  readonly onRetryHeader: () => void;
  readonly onOpenDefinitions: () => void;
}) {
  // Creation requires a current read of the principal's backend eligibility.
  const createAvailable =
    definitionsPage !== null &&
    definitionsPage.actions.create.available &&
    !definitionsLookupFailed &&
    !(tab === "records" && headerFailure !== null);
  return (
    <>
      <PageHeader
        className="mf-dashboard-head"
        title="自动化"
        headingLevel={1}
        description="配置和管理自动化任务，定时扫描、识别并整理媒体文件。"
        actionsClassName="mf-actions"
        actions={
          createAvailable ? (
            <button
              id="automation-create-entry"
              type="button"
              className="mf-button mf-button-primary mf-card-opening-invoker"
              onClick={onCreate}
            >
              新建自动化任务
            </button>
          ) : definitionsLookupFailed ? (
            <button
              id="automation-create-entry"
              type="button"
              className="mf-button mf-button-primary mf-card-opening-invoker"
              disabled
              title="无法确认创建资格，请重新读取当前清单。"
            >
              新建自动化任务
            </button>
          ) : undefined
        }
      />

      {tab === "records" && headerFailure !== null && (
        <StatusBanner variant="error" title={headerFailure.title}>
          <p>{headerFailure.nextAction}</p>
          <div className="mf-actions">
            <button
              type="button"
              className="mf-button mf-button-secondary"
              disabled={headerRefreshing}
              onClick={onRetryHeader}
            >
              重新读取统计
            </button>
          </div>
        </StatusBanner>
      )}
      {tab === "records" &&
        definitionsPage !== null &&
        definitionsPage.activeConfiguration === null && (
          <StatusBanner variant="info" title="尚未初始化配置">
            <p>
              执行记录仍可读取；创建自动化任务需要先前往
              <Link to="/configuration">系统设置</Link>
              完成初始化。
            </p>
          </StatusBanner>
        )}
      {(definitionsPage !== null || !definitionsReadSettled) && (
        <section className="mf-automation-metrics" aria-label="自动化统计">
          <AutomationMetricCards
            metrics={definitionsPage?.metrics ?? null}
            inventoryCounts={definitionsPage?.inventoryCounts ?? null}
            onOpenDefinitions={onOpenDefinitions}
          />
          {definitionsPage !== null && !definitionsPage.metrics.available && (
            <p className="mf-dashboard-meta" role="status">
              指标暂不可用：
              {definitionsPage.metrics.nextAction ?? "请刷新后核对"}
            </p>
          )}
        </section>
      )}
    </>
  );
}
