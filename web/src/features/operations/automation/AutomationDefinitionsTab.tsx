import { Link } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import type {
  AutomationDefinitionModel,
  AutomationLatestRunModel,
} from "../../../entities/operations/automation";
import type { AutomationDefinitionsRead } from "../../../shared/api/automation-api";
import { AuthorizedReadBoundary } from "../../../shared/auth/AuthorizedReadBoundary";
import { ScrollRegion } from "../../../shared/ui/scroll-area";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { AutomationDefinitionRow } from "./AutomationInventory";
import type { useAutomationDefinitionReadback } from "./use-automation-definition-readback";
import type { useAutomationDefinitions } from "./use-automation-definitions";

export function AutomationDefinitionsTab({
  definitions,
  viewListQuery,
  readback,
  listKey,
  displayedDefinitionItems,
  latestRuns,
  copyAvailable,
  copyUnavailableReason,
  onReadFirstPage,
  onEdit,
  onCopy,
  onRemove,
  onRunOnce,
}: Pick<
  ComponentProps<typeof DefinitionsTab>,
  "onEdit" | "onCopy" | "onRemove" | "onRunOnce" | "latestRuns"
> & {
  readonly definitions: ReturnType<typeof useAutomationDefinitions>;
  readonly viewListQuery: ReturnType<
    typeof useAutomationDefinitions
  >["displayedListQuery"];
  readonly readback: Pick<
    ReturnType<typeof useAutomationDefinitionReadback>,
    "listReadbackVisible" | "region" | "highlightedDefinitionId"
  >;
  readonly listKey: string;
  readonly displayedDefinitionItems: readonly AutomationDefinitionModel[];
  readonly copyAvailable: boolean;
  readonly copyUnavailableReason: string | null;
  readonly onReadFirstPage: () => void;
}) {
  const {
    definitionRefreshFailure,
    definitionRefreshRunning,
    retryDefinitionRefresh,
    loadMoreRef,
  } = definitions;
  const { listReadbackVisible, highlightedDefinitionId } = readback;
  return (
    <>
      {listReadbackVisible ? (
        readback.region
      ) : definitionRefreshFailure ? (
        <div className="mf-count-section" aria-label="自动化任务列表">
          <div className="mf-rules-state" role="status">
            <StatusBanner variant="error" title="清单读取失败">
              <p>暂时无法读取当前自动化任务清单。</p>
              <div className="mf-actions">
                <button
                  type="button"
                  className="mf-button mf-button-secondary"
                  disabled={definitionRefreshRunning}
                  onClick={retryDefinitionRefresh}
                >
                  重新读取
                </button>
              </div>
            </StatusBanner>
          </div>
        </div>
      ) : (
        <AuthorizedReadBoundary<AutomationDefinitionsRead>
          query={viewListQuery}
          unavailableTitle="自动化不可用"
        >
          {({ data, isFetching, refresh }) => {
            if (data === undefined) return null;
            if (!data.ok) {
              return (
                <StatusBanner variant="error" title={data.failure.title}>
                  <p>{data.failure.nextAction}</p>
                  <div className="mf-actions">
                    {data.failure.code === "stale_page" && (
                      // Retrying the same cursor would be refused again, so
                      // the recovery the operator is offered is the one the
                      // backend named: the first readable page.
                      <button
                        type="button"
                        className="mf-button mf-button-secondary"
                        onClick={onReadFirstPage}
                      >
                        读取当前可读页
                      </button>
                    )}
                    <button
                      type="button"
                      className="mf-button mf-button-secondary"
                      disabled={isFetching || definitionRefreshRunning}
                      onClick={refresh}
                    >
                      重新读取
                    </button>
                  </div>
                </StatusBanner>
              );
            }
            return (
              <div>
                <DefinitionsTab
                  page={{
                    ...data.model,
                    items: displayedDefinitionItems,
                  }}
                  scrollMemoryKey={listKey}
                  initialized={data.model.activeConfiguration !== null}
                  latestRuns={latestRuns}
                  highlightedDefinitionId={highlightedDefinitionId}
                  onEdit={onEdit}
                  copyAllowed={copyAvailable && !data.model.capacityReached}
                  copyUnavailableReason={
                    data.model.capacityReached
                      ? "已达到自动化任务上限，请先移除不用的任务。"
                      : copyUnavailableReason
                  }
                  onCopy={onCopy}
                  onRemove={onRemove}
                  onRunOnce={onRunOnce}
                  loadMoreRef={loadMoreRef}
                  retryLoadMore={definitions.retryDefinitionTail}
                />
              </div>
            );
          }}
        </AuthorizedReadBoundary>
      )}
    </>
  );
}

function DefinitionsTab({
  page,
  scrollMemoryKey,
  initialized,
  latestRuns,
  highlightedDefinitionId,
  onEdit,
  copyAllowed,
  copyUnavailableReason,
  onCopy,
  onRemove,
  onRunOnce,
  loadMoreRef,
  retryLoadMore,
}: {
  readonly scrollMemoryKey: string;
  readonly page: {
    readonly items: readonly AutomationDefinitionModel[];
    readonly total: number;
    readonly itemsTruncatedByCap: boolean;
    readonly nextCursor: string | null;
    readonly previousCursor: string | null;
  } | null;
  readonly initialized: boolean;
  readonly latestRuns: Readonly<Record<string, AutomationLatestRunModel>>;
  readonly highlightedDefinitionId: string | null;
  readonly copyAllowed: boolean;
  readonly copyUnavailableReason: string | null;
  readonly onEdit: (definitionId: string) => void;
  readonly onCopy: (definition: AutomationDefinitionModel) => void;
  readonly onRemove: (
    definition: AutomationDefinitionModel,
    entry: HTMLElement,
  ) => void;
  readonly onRunOnce: (definition: AutomationDefinitionModel) => void;
  readonly loadMoreRef: React.RefObject<HTMLDivElement | null>;
  readonly retryLoadMore?: () => void;
}) {
  if (page === null) {
    return null;
  }
  return (
    <section className="mf-count-section" aria-label="自动化任务列表">
      {copyUnavailableReason !== null && (
        <p className="mf-dashboard-meta">{copyUnavailableReason}</p>
      )}

      {page.items.length === 0 ? (
        <StatusBanner variant="info" title="还没有自动化任务">
          <p>
            创建后任务默认停用；可在编辑中启用，或从列表运行一次。创建本身不会扫描或整理媒体文件。
          </p>
          {!initialized && (
            <p>
              尚未初始化配置。请先前往
              <Link to="/configuration">系统设置</Link>
              完成初始化，再创建自动化任务。
            </p>
          )}
        </StatusBanner>
      ) : (
        <>
          <ScrollRegion
            className="mf-run-table-wrap"
            frameClassName="mf-workspace-list-surface"
            label="自动化任务表格，可横向滚动"
            focusable
            scrollMemoryKey={`automation-definitions:${scrollMemoryKey}`}
          >
            <table
              className="mf-automation-table mf-automation-definitions-table"
              aria-label="自动化任务"
            >
              <thead>
                <tr>
                  <th scope="col">名称</th>
                  <th scope="col" className="mf-automation-col-state">
                    状态
                  </th>
                  <th scope="col" className="mf-automation-col-mode">
                    运行模式
                  </th>
                  <th scope="col" className="mf-automation-col-library">
                    资源库
                  </th>
                  <th scope="col" className="mf-automation-col-schedule">
                    调度
                  </th>
                  <th scope="col" className="mf-automation-col-limit">
                    单次上限
                  </th>
                  <th scope="col" className="mf-automation-col-next">
                    下次运行
                  </th>
                  <th scope="col" className="mf-automation-col-result">
                    最近结果
                  </th>
                  <th scope="col" className="mf-automation-col-actions">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((definition) => {
                  return (
                    <AutomationDefinitionRow
                      key={definition.document.id}
                      definition={definition}
                      latestRun={latestRuns[definition.document.id] ?? null}
                      onEdit={() => onEdit(definition.document.id)}
                      onCopy={copyAllowed ? () => onCopy(definition) : null}
                      onRemove={(entry) => onRemove(definition, entry)}
                      onRunOnce={
                        definition.actions.runOnce.available
                          ? () => onRunOnce(definition)
                          : null
                      }
                      highlighted={
                        highlightedDefinitionId === definition.document.id
                      }
                    />
                  );
                })}
              </tbody>
            </table>
          </ScrollRegion>
          {page.nextCursor !== null && (
            <div ref={loadMoreRef} className="mf-automation-load-sentinel" />
          )}
          {retryLoadMore !== undefined && (
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={retryLoadMore}
            >
              无法加载更多，重新读取
            </button>
          )}
        </>
      )}
    </section>
  );
}
