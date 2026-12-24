import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AutomationRecordsPage,
  AutomationRecordModel,
} from "../../../entities/operations/automation";
import { ApiReadError } from "../../../shared/api/api-errors";
import {
  fetchAutomationRecords,
  type AutomationRecordsRead,
} from "../../../shared/api/automation-api";
import { authStore } from "../../../shared/api/auth-store";
import { AuthorizedReadBoundary } from "../../../shared/auth/AuthorizedReadBoundary";
import {
  READ_REVEAL_DELAY_MS,
  READ_REVEAL_MINIMUM_MS,
  useReadReveal,
} from "../../../shared/ui/read-reveal";
import { ScrollRegion } from "../../../shared/ui/scroll-area";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { useNearListEnd } from "../../../shared/ui/use-near-list-end";
import { AutomationRecordRow, type AutomationTab } from "./AutomationInventory";
import { AutomationReadbackNotice } from "./AutomationReadbackNotice";
import {
  AutomationRecordsReadError,
  automationRecordsInfiniteQueryKey,
  automationRecordsQueryOptions,
} from "./automation-query";

const EMPTY_RECORD_IDS: ReadonlySet<string> = new Set<string>();

let automationRecordsEpochCounter = 0;
function nextAutomationRecordsEpoch(): number {
  return (automationRecordsEpochCounter += 1);
}

export function useAutomationRecordsTab({
  token,
  tab,
  pendingTab,
  listKey,
  cancelSwitch,
}: {
  readonly token: string | null;
  readonly tab: AutomationTab;
  readonly pendingTab: AutomationTab | null;
  readonly listKey: string;
  readonly cancelSwitch: () => void;
}) {
  const queryClient = useQueryClient();
  const recordsReadbackFocusRef = useRef(false);
  const [recordExpansion, setRecordExpansion] = useState<{
    readonly ids: ReadonlySet<string>;
    readonly last: string | null;
  } | null>(null);
  const expandedRecordIds = recordExpansion?.ids ?? EMPTY_RECORD_IDS;
  const lastExpandedRecordId = recordExpansion?.last ?? null;
  const [retainedRecords, setRetainedRecords] = useState<{
    readonly model: AutomationRecordsPage;
    readonly pages: number;
  } | null>(null);

  const [recordRange, setRecordRange] = useState<{
    readonly key: string;
    readonly rebuilding: boolean;
    readonly failed: boolean;
  } | null>(null);
  const recordRebuildRunRef = useRef(0);
  const rebuiltRecordFailureRef = useRef<unknown>(null);
  // The prepared records read becomes the active tab's read without changing
  // its epoch or asking for the same first batch again.
  const recordsScopeTab =
    tab === "records" || pendingTab === "records" ? "records" : "definitions";
  const [recordsScope, setRecordsScope] = useState<{
    readonly tab: AutomationTab;
    readonly epoch: number;
    readonly retained: {
      readonly model: AutomationRecordsPage;
      readonly pages: number;
    } | null;
  }>(() => ({
    tab: recordsScopeTab,
    epoch: nextAutomationRecordsEpoch(),
    retained: null,
  }));
  const [recordsRestore, setRecordsRestore] = useState<{
    readonly targetPages: number;
    readonly mode: "restoring" | "failed";
  } | null>(null);
  if (recordsScope.tab !== recordsScopeTab) {
    const nextRetained = recordsScopeTab === "records" ? retainedRecords : null;
    setRecordsScope({
      tab: recordsScopeTab,
      epoch: nextAutomationRecordsEpoch(),
      retained: nextRetained,
    });
    setRecordsRestore(
      nextRetained === null
        ? null
        : {
            targetPages: Math.max(1, nextRetained.pages),
            mode: "restoring",
          },
    );
    setRecordRange(null);
  }
  const recordsScopeKey = `${recordsScope.tab}|${recordsScope.epoch}`;
  const recordsScopeRef = useRef(recordsScope.epoch);
  useLayoutEffect(() => {
    if (recordsScopeRef.current === recordsScope.epoch) return;
    recordsScopeRef.current = recordsScope.epoch;
    rebuiltRecordFailureRef.current = null;
  }, [recordsScope.epoch]);
  const recordsQueryKey = automationRecordsInfiniteQueryKey(
    token,
    recordsScope.epoch,
  );
  const recordsQuery = useInfiniteQuery(
    automationRecordsQueryOptions(
      token,
      recordsScopeTab === "records",
      recordsScope.epoch,
    ),
  );
  const recordsPages = useMemo(
    () => recordsQuery.data?.pages ?? [],
    [recordsQuery.data?.pages],
  );
  const recordsFirst = recordsPages[0];
  const recordsModel = useMemo(() => {
    const pages = recordsPages.filter(
      (page): page is Extract<AutomationRecordsRead, { ok: true }> => page.ok,
    );
    const first = pages[0];
    if (first === undefined) return null;
    const deduped = new Map<string, (typeof first.model.items)[number]>();
    for (const page of pages) {
      for (const item of page.model.items) {
        if (!deduped.has(item.recordId)) deduped.set(item.recordId, item);
      }
    }
    return {
      ...first.model,
      items: [...deduped.values()],
      nextCursor: pages.at(-1)?.model.nextCursor ?? null,
    };
  }, [recordsPages]);
  const recordsRestoreActive = recordsRestore !== null && tab === "records";
  const recordsAuthorityRejected =
    recordsQuery.isError &&
    recordsQuery.error instanceof ApiReadError &&
    (recordsQuery.error.category === "unauthorized" ||
      recordsQuery.error.category === "forbidden");
  const recordsFetchNextError = recordsQuery.isFetchNextPageError;
  const recordsRestoreFailure =
    recordsRestoreActive &&
    !recordsAuthorityRejected &&
    (recordsRestore.mode === "failed" ||
      recordsFetchNextError ||
      (recordsQuery.data !== undefined &&
        recordsQuery.data.pages[0]?.ok === false));
  const recordsSameConditionFailure =
    !recordsRestoreActive &&
    recordsQuery.isError &&
    !recordsQuery.isFetchNextPageError &&
    recordsModel !== null &&
    !recordsAuthorityRejected;
  const recordsReadbackPending =
    !recordsAuthorityRejected &&
    (recordsRestoreFailure || recordsSameConditionFailure);
  const retainedModel =
    recordsRestoreActive && recordsScope.retained !== null
      ? recordsScope.retained.model
      : null;
  const recordsDisplayModel = recordsAuthorityRejected
    ? null
    : (retainedModel ??
      (recordsRestoreFailure
        ? (recordsScope.retained?.model ?? null)
        : recordsModel));
  if (
    tab === "records" &&
    recordsModel !== null &&
    !recordsRestoreActive &&
    !recordsAuthorityRejected &&
    recordsQuery.data !== undefined &&
    recordsQuery.data.pages.every((page) => page.ok) &&
    (retainedRecords?.model !== recordsModel ||
      retainedRecords.pages !== recordsPages.length)
  ) {
    setRetainedRecords({
      model: recordsModel,
      pages: recordsPages.length,
    });
  }
  const displayedRecordsQuery = {
    data: recordsAuthorityRejected
      ? undefined
      : recordsDisplayModel !== null
        ? { ok: true as const, model: recordsDisplayModel }
        : recordsFirst,
    isPending: recordsQuery.isPending,
    isError: recordsAuthorityRejected,
    error: recordsAuthorityRejected ? recordsQuery.error : null,
    isFetching: recordsQuery.isFetching,
    refetch: async () => {
      await recordsQuery.refetch();
    },
  };
  const recordsLoadMoreRef = useRef<HTMLDivElement | null>(null);
  const recordsFetchNextPage = recordsQuery.fetchNextPage;
  const recordsHasNextPage = recordsQuery.hasNextPage;
  const recordsFetchingNextPage = recordsQuery.isFetchingNextPage;
  const recordsFailure = recordsQuery.error;

  const recordWaitScope = JSON.stringify([tab, token, recordsScope.epoch]);
  const recordsInlinePending =
    tab === "records" &&
    recordsDisplayModel === null &&
    !recordsAuthorityRejected &&
    !recordsRestoreActive &&
    recordsQuery.data === undefined &&
    !recordsQuery.isError &&
    !recordsReadbackPending;
  useEffect(() => {
    if (
      !recordsRestoreActive ||
      recordsRestore === null ||
      recordsQuery.data === undefined
    ) {
      return;
    }
    const first = recordsQuery.data.pages[0];
    if (first === undefined) return;
    if (!first.ok || recordsQuery.isFetchNextPageError) {
      if (recordsRestore.mode !== "failed") {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- The settled query turns the active restore into its bounded recovery mark.
        setRecordsRestore({ ...recordsRestore, mode: "failed" });
      }
      return;
    }
    if (recordsQuery.isFetching) return;
    if (
      recordsPages.length < recordsRestore.targetPages &&
      recordsQuery.hasNextPage
    ) {
      void recordsQuery.fetchNextPage({ cancelRefetch: false });
      return;
    }
    setRecordsRestore(null);
    setRecordsScope((previous) =>
      previous.epoch === recordsScope.epoch && previous.retained !== null
        ? { ...previous, retained: null }
        : previous,
    );
    // The normalized pages array is the effect's input; query identity alone
    // changes every render in React Query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    recordsFetchNextError,
    recordsHasNextPage,
    recordsPages.length,
    recordsQuery.data,
    recordsQuery.isFetching,
    recordsRestore,
    recordsRestoreActive,
    recordsScope.epoch,
  ]);

  useNearListEnd({
    marker: recordsLoadMoreRef,
    enabled:
      tab === "records" &&
      recordsHasNextPage &&
      !recordsFetchingNextPage &&
      !recordsFetchNextError &&
      !recordsRestoreActive &&
      !(
        recordRange?.key === recordsScopeKey &&
        (recordRange.rebuilding || recordRange.failed)
      ),
    scope: JSON.stringify([recordsScopeKey, recordsPages.length]),
    rootMargin: "240px 0px",
    onNearEnd: () => {
      void recordsFetchNextPage({ cancelRefetch: false });
    },
  });

  const rebuildRecordRange = useCallback(
    async (targetPages: number) => {
      if (token === null) return;
      const run = ++recordRebuildRunRef.current;
      const ownerToken = token;
      const ownerGeneration = authStore.getGeneration();
      const ownerEpoch = recordsScope.epoch;
      const key = recordsQueryKey;
      setRecordRange({
        key: recordsScopeKey,
        rebuilding: true,
        failed: false,
      });
      try {
        const required = Math.max(1, targetPages);
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const pages: AutomationRecordsRead[] = [];
          let cursor: string | null = null;
          let restart = false;
          while (pages.length < required) {
            const result = await fetchAutomationRecords(ownerToken, {
              direction: "next",
              limit: 20,
              cursor,
            });
            if (
              recordRebuildRunRef.current !== run ||
              recordsScopeRef.current !== ownerEpoch
            ) {
              return;
            }
            if (
              authStore.getToken() !== ownerToken ||
              authStore.getGeneration() !== ownerGeneration
            ) {
              return;
            }
            if (!result.ok) {
              if (
                cursor !== null &&
                (result.failure.kind === "rejected" ||
                  result.failure.code === "stale_page")
              ) {
                restart = true;
                break;
              }
              throw new Error(result.failure.title);
            }
            pages.push(result);
            cursor = result.model.nextCursor;
            if (cursor === null) break;
          }
          if (restart) continue;
          if (
            recordRebuildRunRef.current !== run ||
            recordsScopeRef.current !== ownerEpoch
          ) {
            return;
          }
          queryClient.setQueryData(key, {
            pages,
            pageParams: pages.map((_, index) => {
              if (index === 0) return null;
              const previous = pages[index - 1];
              return previous?.ok ? previous.model.nextCursor : null;
            }),
          });
          setRecordRange({
            key: recordsScopeKey,
            rebuilding: false,
            failed: false,
          });
          return;
        }
        throw new Error("automation record range did not settle");
      } catch {
        if (
          recordRebuildRunRef.current !== run ||
          recordsScopeRef.current !== ownerEpoch
        ) {
          return;
        }
        setRecordRange({
          key: recordsScopeKey,
          rebuilding: false,
          failed: true,
        });
      }
    },
    [queryClient, recordsQueryKey, recordsScope.epoch, recordsScopeKey, token],
  );
  useEffect(() => {
    if (
      tab !== "records" ||
      !recordsFetchNextError ||
      recordsFailure === rebuiltRecordFailureRef.current
    ) {
      return;
    }
    if (
      recordsFailure instanceof AutomationRecordsReadError &&
      (recordsFailure.failure.kind === "rejected" ||
        recordsFailure.failure.code === "stale_page")
    ) {
      rebuiltRecordFailureRef.current = recordsFailure;
      const target = Math.max(1, recordsPages.length + 1);
      queueMicrotask(() => {
        void rebuildRecordRange(target);
      });
    }
  }, [
    rebuildRecordRange,
    recordsFailure,
    recordsFetchNextError,
    recordsPages.length,
    tab,
  ]);
  const retryRecordTail = () => {
    const range = recordRange;
    if (range?.key === recordsScopeKey && range.failed) {
      void rebuildRecordRange(Math.max(1, recordsPages.length + 1));
      return;
    }
    void recordsFetchNextPage({ cancelRefetch: false });
  };
  const retryRecordsReadback = () => {
    recordsReadbackFocusRef.current = true;
    recordRebuildRunRef.current += 1;
    setRecordRange(null);
    rebuiltRecordFailureRef.current = null;
    const retained =
      recordsScope.retained ??
      (recordsModel !== null
        ? {
            model: recordsModel,
            pages: Math.max(1, recordsPages.length),
          }
        : null);
    setRecordsRestore({
      targetPages: Math.max(1, retained?.pages ?? 1),
      mode: "failed",
    });
    setRecordsScope((previous) => ({
      ...previous,
      epoch:
        previous.tab === "records"
          ? nextAutomationRecordsEpoch()
          : previous.epoch,
      retained: retained ?? previous.retained,
    }));
  };
  const recordTailWait = useReadReveal(
    tab === "records" &&
      recordsFetchingNextPage &&
      !recordsRestoreActive &&
      recordsReadbackPending === false,
    READ_REVEAL_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
    recordWaitScope,
  );

  const recordsReadSettled =
    recordsQuery.data !== undefined || recordsQuery.isError;
  useEffect(() => {
    if (
      !recordsReadbackFocusRef.current ||
      recordsReadbackPending ||
      recordsQuery.isFetching
    )
      return;
    recordsReadbackFocusRef.current = false;
    window.requestAnimationFrame(() => {
      const named =
        lastExpandedRecordId === null
          ? null
          : document.querySelector<HTMLElement>(
              `[data-automation-record-row="${lastExpandedRecordId}"] .mf-automation-record-expand`,
            );
      const expanded = document.querySelector<HTMLElement>(
        '[aria-label="自动化执行记录"] .mf-automation-record-expand[aria-expanded="true"]',
      );
      (
        named ??
        expanded ??
        document.querySelector<HTMLElement>(
          '[aria-label="自动化执行记录"] .mf-automation-record-expand',
        )
      )?.focus({ preventScroll: true });
    });
  }, [lastExpandedRecordId, recordsQuery.isFetching, recordsReadbackPending]);

  const content = (
    <AuthorizedReadBoundary
      query={displayedRecordsQuery}
      unavailableTitle="执行记录不可用"
    >
      {({ data, isFetching, refresh }) => {
        if (data === undefined) return null;
        if (!data.ok) {
          return (
            <StatusBanner variant="error" title={data.failure.title}>
              <p>{data.failure.nextAction}</p>
              <div className="mf-actions">
                <button
                  type="button"
                  className="mf-button mf-button-secondary"
                  disabled={isFetching}
                  onClick={refresh}
                >
                  重新读取
                </button>
              </div>
            </StatusBanner>
          );
        }
        return (
          <RecordsTab
            page={data.model}
            scrollMemoryKey={listKey}
            expandedRecordIds={expandedRecordIds}
            onToggleRecord={(recordId) => {
              cancelSwitch();
              setRecordExpansion((current) => {
                const ids = new Set(current?.ids);
                let last = current?.last ?? null;
                if (ids.has(recordId)) {
                  ids.delete(recordId);
                  if (last === recordId) last = null;
                } else {
                  ids.add(recordId);
                  last = recordId;
                }
                return { ids, last };
              });
            }}
            loadMoreRef={recordsLoadMoreRef}
            hasMore={recordsHasNextPage}
            loadingMore={
              recordTailWait ||
              (recordRange?.key === recordsScopeKey && recordRange.rebuilding)
            }
            rebuilding={
              recordRange?.key === recordsScopeKey && recordRange.rebuilding
            }
            tailError={
              recordRange?.key === recordsScopeKey && recordRange.failed
                ? "执行记录读取失败，已读取的记录仍可查看。"
                : recordsFetchNextError
                  ? "加载更多执行记录失败，已读取的记录仍可查看。"
                  : null
            }
            onRetryTail={retryRecordTail}
          />
        );
      }}
    </AuthorizedReadBoundary>
  );
  const notice = recordsReadbackPending ? (
    <AutomationReadbackNotice
      title="执行记录读回待核对"
      message="当前显示上次成功读取的执行记录；请重新读取后核对。"
      retryLabel="重新读取执行记录"
      refreshing={
        recordsQuery.isFetching ||
        (recordsRestoreActive && recordsQuery.data === undefined)
      }
      onRetry={retryRecordsReadback}
    />
  ) : null;

  return {
    content,
    notice,
    waitScope: recordWaitScope,
    inlinePending: recordsInlinePending,
    needsRead: retainedRecords === null,
    pendingSwitch: !recordsReadSettled && recordsScope.retained === null,
  };
}

function RecordsTab({
  page,
  scrollMemoryKey,
  expandedRecordIds,
  onToggleRecord,
  loadMoreRef,
  hasMore,
  loadingMore,
  rebuilding,
  tailError,
  onRetryTail,
}: {
  readonly scrollMemoryKey: string;
  readonly expandedRecordIds: ReadonlySet<string>;
  readonly onToggleRecord: (recordId: string) => void;
  readonly page: {
    readonly items: readonly AutomationRecordModel[];
  } | null;
  readonly loadMoreRef: React.RefObject<HTMLDivElement | null>;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly rebuilding: boolean;
  readonly tailError: string | null;
  readonly onRetryTail: () => void;
}) {
  if (page === null) {
    return null;
  }
  return (
    <section className="mf-count-section" aria-label="自动化执行记录">
      {page.items.length === 0 ? (
        <StatusBanner variant="info" title="还没有执行记录">
          <p>
            定时任务尚未到达执行时间，也没有手动运行一次；执行后会在这里显示原始结果。
          </p>
        </StatusBanner>
      ) : (
        <>
          <ScrollRegion
            className="mf-run-table-wrap"
            frameClassName="mf-workspace-list-surface"
            label="自动化执行记录表格，可横向滚动"
            focusable
            scrollMemoryKey={`automation-records:${scrollMemoryKey}`}
          >
            <table className="mf-automation-table" aria-label="自动化执行记录">
              <thead>
                <tr>
                  <th scope="col">定义</th>
                  <th scope="col">结果</th>
                  <th scope="col">开始（本地时间）</th>
                  <th scope="col">结束（本地时间）</th>
                  <th scope="col">条目</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((record) => (
                  <AutomationRecordRow
                    key={record.recordId}
                    record={record}
                    expanded={expandedRecordIds.has(record.recordId)}
                    onToggle={onToggleRecord}
                  />
                ))}
              </tbody>
            </table>
          </ScrollRegion>
          {tailError !== null && (
            <div className="mf-actions mf-automation-records-tail">
              <p className="mf-dashboard-meta">{tailError}</p>
              <button
                type="button"
                className="mf-button mf-button-secondary"
                onClick={onRetryTail}
              >
                重新加载
              </button>
            </div>
          )}
          {tailError === null && loadingMore && (
            <p className="mf-dashboard-meta mf-wait-reveal">
              {rebuilding ? "正在重新读取执行记录…" : "正在读取更多执行记录…"}
            </p>
          )}
          {hasMore && tailError === null && (
            <div
              ref={loadMoreRef}
              className="mf-automation-load-sentinel"
              aria-hidden="true"
            />
          )}
        </>
      )}
    </section>
  );
}
