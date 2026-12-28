import type { RunDetailState } from "./run-detail-state";
import {
  type RunDisposition,
  RUN_DISPOSITIONS,
  RUN_DISPOSITION_LABELS,
  type RunItemsPage,
} from "../../../entities/operations/run-detail";
import type { TaskItemDecisionDraft } from "./TaskItemRecoveryPanel";
import { useAuthToken } from "../../../shared/api/auth-context";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  runItemsRangeOptions,
  runItemEvidenceQueryOptions,
} from "./run-detail-query";
import { canShowRetainedRange } from "./task-center-range";
import { type ReactNode, useId, useState } from "react";
import {
  useModalCardExit,
  WORKSPACE_CARD_EXIT_MS,
} from "../../../shared/ui/modal-card";
import { useReadHint } from "../../../shared/ui/read-reveal";
import { RunDetailListWait, DetailPager } from "./RunDetailListControls";
import { RunItemEvidenceSection } from "./RunItemEvidenceSection";
import { AuthorizedReadBoundary } from "../../../shared/auth/AuthorizedReadBoundary";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { TaskRefreshControl as RefreshControl } from "./TaskRefreshControl";
import {
  evidenceMissingResult,
  itemRowReading,
  RESULT_OWING_ITEM_STATUSES,
  fileNameOf,
} from "./run-item-outcome";
import { WorkspaceTabWait } from "../../../shared/ui/workspace-tab-wait";
import { TaskCenterListTail } from "./TaskCenterListTail";

export function RunItemsSection({
  runId,
  state,
  onStatusChange,
  onStateChange,
  onInspectItem,
  active,
  remainingFilesReady,
  evidenceDecisionDrafts,
  onEvidenceDecisionDraftChange,
}: {
  readonly runId: string;
  readonly state: RunDetailState;
  readonly onStatusChange: (status: RunDisposition | null) => void;
  readonly onStateChange: (next: Partial<RunDetailState>) => void;
  readonly onInspectItem: (itemId: string | null) => void;
  readonly active: boolean;
  readonly remainingFilesReady: boolean;
  readonly evidenceDecisionDrafts: Readonly<
    Record<string, TaskItemDecisionDraft>
  >;
  readonly onEvidenceDecisionDraftChange: (
    itemId: string,
    draft: TaskItemDecisionDraft,
  ) => void;
}) {
  const token = useAuthToken();
  const query = useInfiniteQuery(
    runItemsRangeOptions(token, {
      runId,
      status: state.itemStatus,
      cursor: state.itemCursor,
      active,
    }),
  );
  const manualPaging = typeof IntersectionObserver !== "function";
  const visibleRead = {
    ...query,
    isError: query.isError && !canShowRetainedRange(query),
  };
  const evidenceItem = state.evidenceItem;
  const evidenceQuery = useQuery(
    runItemEvidenceQueryOptions(token, {
      runId,
      itemId: evidenceItem ?? "",
      active,
    }),
  );
  const evidencePanelId = useId();
  const evidenceExit = useModalCardExit(WORKSPACE_CARD_EXIT_MS);
  const [leavingEvidence, setLeavingEvidence] = useState<{
    readonly itemId: string;
    readonly content: ReactNode;
  } | null>(null);
  const itemsPage =
    query.data !== undefined && query.data.ok ? query.data.model : null;
  // The evidence belongs under its own row only when this exact server page
  // really contains that item.  A filtered-out, off-page or not-yet-readable
  // item keeps the same independent run+item read before the table instead of
  // being invented into the page or searched for across pages.
  const evidenceOnCurrentPage =
    evidenceItem !== null &&
    !visibleRead.isError &&
    itemsPage !== null &&
    itemsPage.unavailable === null &&
    itemsPage.items.some((item) => item.itemId === evidenceItem);
  const showStandaloneEvidence =
    evidenceItem !== null && !evidenceOnCurrentPage;
  const evidencePending =
    token !== null && evidenceOnCurrentPage && evidenceQuery.isPending;
  const evidenceWait = useReadHint(
    evidencePending,
    undefined,
    0,
    evidenceOnCurrentPage ? (evidenceItem ?? "") : "",
  );
  // The cursor and filter do not expose an ordinal in the whole task.
  const evidencePosition =
    evidenceOnCurrentPage &&
    itemsPage !== null &&
    state.itemCursor === null &&
    state.itemStatus === null
      ? {
          index:
            itemsPage.items.findIndex((item) => item.itemId === evidenceItem) +
            1,
          total: itemsPage.total,
        }
      : undefined;
  const standaloneEvidenceNotice: {
    readonly variant: "info" | "warning";
    readonly title: string;
    readonly body: string;
  } =
    query.isPending || query.data === undefined
      ? {
          variant: "info",
          title: "条目列表正在加载",
          body: "下方仍按该运行的精确文件身份读取所选条目的证据；列表加载不会改变这次读取。",
        }
      : query.isError || query.data.ok === false
        ? {
            variant: "warning",
            title: "条目列表暂不可用",
            body: "下方仍按该运行的精确文件身份读取所选条目的证据；列表读取失败不会阻止这一独立读取。",
          }
        : itemsPage !== null && itemsPage.unavailable !== null
          ? {
              variant: "info",
              title: "此运行暂无条目列表",
              body: "主条目列表没有可发布的证据；下方文件证据仍按该运行的精确文件身份独立读取。",
            }
          : {
              variant: "info",
              title: "所选条目不在当前列表页",
              body: "该文件可能被状态筛选隐藏或位于其他服务器页。列表计数、筛选和分页保持不变；下方证据仍按该运行的精确文件身份读取。",
            };
  const evidence =
    evidenceItem !== null ? (
      <RunItemEvidenceSection
        key={evidenceItem}
        id={evidencePanelId}
        runId={runId}
        itemId={evidenceItem}
        query={evidenceQuery}
        inline={evidenceOnCurrentPage}
        filePosition={evidencePosition}
        active={active}
        decisionDraft={evidenceDecisionDrafts[evidenceItem]}
        onDecisionDraftChange={(draft) =>
          onEvidenceDecisionDraftChange(evidenceItem, draft)
        }
      />
    ) : null;
  const toggleInlineEvidence = (itemId: string) => {
    const expanded = evidenceItem === itemId;
    if (expanded && token !== null && !evidencePending) {
      // Update the selection immediately; only the inert view eases out.
      setLeavingEvidence({ itemId, content: evidence });
      evidenceExit.beginClose(() => setLeavingEvidence(null));
    } else {
      evidenceExit.reset();
      setLeavingEvidence(null);
    }
    onInspectItem(expanded ? null : itemId);
  };
  return (
    <section className="mf-count-section" aria-label="主条目">
      <div className="mf-run-items-head">
        <h4>条目</h4>
        <label htmlFor="run-item-status">状态筛选</label>
        <select
          id="run-item-status"
          value={state.itemStatus ?? "all"}
          onChange={(event) => {
            const value = event.target.value;
            onStatusChange(value === "all" ? null : (value as RunDisposition));
          }}
        >
          <option value="all">全部状态</option>
          {RUN_DISPOSITIONS.map((disposition) => (
            <option key={disposition} value={disposition}>
              {RUN_DISPOSITION_LABELS[disposition]}
            </option>
          ))}
        </select>
      </div>
      {showStandaloneEvidence && (
        <div className="mf-run-evidence-standalone">
          <p
            className={`mf-run-evidence-context mf-run-evidence-context-${standaloneEvidenceNotice.variant}`}
            role="status"
          >
            <strong>{standaloneEvidenceNotice.title}。</strong>
            {standaloneEvidenceNotice.body}
          </p>
          <button
            type="button"
            className="mf-button mf-button-secondary"
            aria-controls={evidencePanelId}
            aria-expanded={true}
            onClick={() => onInspectItem(null)}
          >
            收起所选文件证据
          </button>
          {evidence}
        </div>
      )}
      <RunDetailListWait pending={token !== null && query.isPending} />
      <AuthorizedReadBoundary
        query={visibleRead}
        unavailableTitle="条目列表暂不可用"
      >
        {({ data }) => {
          if (data === undefined) return null;
          if (!data.ok) {
            return (
              <StatusBanner variant="error" title={data.failure.title}>
                <p>{data.failure.nextAction}</p>
                <div className="mf-actions">
                  <RefreshControl
                    onRefresh={() => query.refetch({ cancelRefetch: false })}
                  />
                </div>
              </StatusBanner>
            );
          }
          const page: RunItemsPage = data.model;
          if (page.unavailable !== null) {
            return (
              <StatusBanner variant="warning" title="此运行暂无条目证据">
                <p>{page.unavailable}</p>
              </StatusBanner>
            );
          }
          return (
            <>
              {page.items.length === 0 ? (
                <p className="mf-run-items-empty">当前筛选没有条目。</p>
              ) : (
                <ul className="mf-run-item-list" aria-label="任务条目">
                  {page.items.map((item) => {
                    const expanded = evidenceItem === item.itemId;
                    const leaving =
                      evidenceItem === null &&
                      leavingEvidence?.itemId === item.itemId;
                    const inlineEvidence = expanded
                      ? evidence
                      : leaving
                        ? leavingEvidence.content
                        : null;
                    // Use the same reading for the open row and its evidence.
                    // Page/filter membership remains owned by the list read.
                    const evidenceRead = evidenceQuery.data;
                    const rowItem =
                      expanded &&
                      state.itemStatus === null &&
                      !evidenceQuery.isError &&
                      evidenceRead?.ok === true &&
                      evidenceRead.model.itemId === item.itemId
                        ? {
                            ...evidenceRead.model.item,
                            checkpoint: evidenceRead.model.checkpoint,
                            missingResult: evidenceMissingResult(
                              evidenceRead.model,
                            ),
                          }
                        : item;
                    const reading = itemRowReading(
                      rowItem,
                      remainingFilesReady,
                    );
                    const missingResult =
                      rowItem.missingResult === true &&
                      RESULT_OWING_ITEM_STATUSES.has(rowItem.status);
                    return (
                      <li
                        key={item.itemId}
                        className={`mf-run-item-row mf-run-item-row-${reading.tone}${missingResult ? " mf-run-item-row-missing-result" : ""}${expanded ? " mf-run-item-row-open" : ""}`}
                        data-run-item={item.itemId}
                      >
                        <div className="mf-run-item-trigger">
                          <button
                            type="button"
                            className="mf-run-item-row-button"
                            data-evidence-item={item.itemId}
                            aria-expanded={expanded}
                            aria-controls={
                              expanded ? evidencePanelId : undefined
                            }
                            aria-label={`${fileNameOf(item.sourcePath)}，${reading.disposition}；查看证据`}
                            title={`${item.storageId}:${item.sourcePath} · ${item.itemId}`}
                            onClick={() => toggleInlineEvidence(item.itemId)}
                          >
                            <span
                              className="mf-run-item-tile"
                              aria-hidden="true"
                            >
                              ▷
                            </span>
                            <span className="mf-run-item-name">
                              {fileNameOf(item.sourcePath)}
                            </span>
                            <span
                              className={
                                reading.tone === "normal"
                                  ? "mf-run-item-status"
                                  : `mf-run-item-status mf-run-outcome-${reading.tone}`
                              }
                            >
                              {reading.disposition}
                            </span>
                          </button>
                          {expanded && evidenceWait.visible && (
                            <div
                              className={`mf-run-item-wait ${evidenceWait.className ?? ""}`}
                              aria-hidden={!evidencePending || undefined}
                            >
                              <WorkspaceTabWait />
                            </div>
                          )}
                        </div>
                        {inlineEvidence !== null && (
                          <div className="mf-run-item-evidence" inert={leaving}>
                            <div className="mf-run-item-evidence-content">
                              {inlineEvidence}
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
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
                    direction={state.itemDirection}
                    onCursor={(cursor, next) =>
                      onStateChange({
                        itemCursor: cursor,
                        itemDirection: next,
                      })
                    }
                    label="条目"
                  />
                )}
              {!manualPaging && (
                <TaskCenterListTail
                  query={query}
                  scope={page.nextCursor}
                  card
                />
              )}
              <p className="mf-run-result-note">
                {page.statusFilter === null
                  ? `共 ${page.total} 条`
                  : `匹配 ${page.matchingTotal} / 共 ${page.total} 条`}
              </p>
            </>
          );
        }}
      </AuthorizedReadBoundary>
    </section>
  );
}
