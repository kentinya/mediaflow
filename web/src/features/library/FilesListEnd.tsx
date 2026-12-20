import { useRef } from "react";
import { useNearListEnd } from "../../shared/ui/use-near-list-end";
import { useReadReveal } from "../../shared/ui/read-reveal";
import { FilesContinuationError } from "./files-directory-query";

interface ContinuationQuery {
  readonly hasNextPage: boolean;
  readonly isFetching: boolean;
  readonly isFetchingNextPage: boolean;
  readonly isFetchNextPageError: boolean;
  readonly error: unknown;
  readonly fetchNextPage: (options: {
    cancelRefetch: false;
  }) => Promise<unknown>;
}

export interface FilesListEndProps {
  readonly query: ContinuationQuery;
  readonly onRefresh: () => void;
  readonly paused?: boolean;
}

export function FilesListEnd({
  query,
  onRefresh,
  paused = false,
}: FilesListEndProps) {
  const {
    hasNextPage,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
    error,
    fetchNextPage,
  } = query;
  const marker = useRef<HTMLDivElement | null>(null);
  const failure = error instanceof FilesContinuationError ? error : null;
  const showLoading = useReadReveal(isFetchingNextPage);
  const append = () => {
    if (!paused && !isFetching && hasNextPage) {
      void fetchNextPage({ cancelRefetch: false });
    }
  };
  useNearListEnd({
    marker,
    enabled: !paused && !isFetching && hasNextPage && failure === null,
    rootMargin: "0px",
    onNearEnd: append,
  });

  if (failure !== null) {
    const needsRefresh = failure.needsRefresh || !isFetchNextPageError;
    return (
      <div className="mf-files-list-end">
        <span role="status">
          {failure.needsRefresh
            ? "目录已变化，刷新后可继续浏览。"
            : needsRefresh
              ? "暂时无法刷新目录。"
              : "暂时无法读取后续文件。"}
        </span>
        <button
          type="button"
          className="mf-button mf-button-secondary"
          disabled={isFetching || paused}
          onClick={needsRefresh ? onRefresh : append}
        >
          {needsRefresh ? "重新读取目录" : "重试加载"}
        </button>
      </div>
    );
  }
  if (!hasNextPage) return null;
  return (
    <div ref={marker} className="mf-files-list-end" data-files-list-end>
      {showLoading && <span role="status">正在加载更多文件…</span>}
      {typeof IntersectionObserver !== "function" && (
        <button
          type="button"
          className="mf-button mf-button-secondary"
          disabled={isFetching || paused}
          onClick={append}
        >
          加载更多
        </button>
      )}
    </div>
  );
}
