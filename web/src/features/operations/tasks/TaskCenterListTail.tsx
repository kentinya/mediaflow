import { useRef } from "react";
import { Button } from "../../../shared/ui/Button";
import { useNearListEnd } from "../../../shared/ui/use-near-list-end";
import { rangeNeedsRebuild } from "./task-center-range";

function findCardScrollRoot(marker: HTMLElement): HTMLElement | null {
  return marker.closest<HTMLElement>(".mf-modal-body-scroll");
}

/** Task Center supplies the read; this control only places and triggers it. */
export function TaskCenterListTail({
  query,
  scope,
  card = false,
  paused = false,
}: {
  readonly query: {
    readonly hasNextPage: boolean;
    readonly isFetching: boolean;
    readonly isFetchNextPageError: boolean;
    readonly isError: boolean;
    readonly error: unknown;
    readonly fetchNextPage: (options: {
      cancelRefetch: false;
    }) => Promise<unknown>;
    readonly refetch: (options: { cancelRefetch: false }) => Promise<unknown>;
  };
  readonly scope: string | null;
  readonly card?: boolean;
  readonly paused?: boolean;
}) {
  const marker = useRef<HTMLDivElement | null>(null);
  const append = () => {
    if (query.hasNextPage && !query.isFetching && !paused) {
      void query.fetchNextPage({ cancelRefetch: false });
    }
  };
  useNearListEnd({
    marker,
    scope,
    enabled:
      query.hasNextPage && !query.isFetching && !query.isError && !paused,
    rootMargin: "0px 0px 240px 0px",
    findRoot: card ? findCardScrollRoot : undefined,
    onNearEnd: append,
  });

  if (query.isError) {
    const rebuild =
      !query.isFetchNextPageError || rangeNeedsRebuild(query.error);
    return (
      <div className="mf-actions">
        <span role="status">
          {rebuild ? "清单暂时无法更新。" : "后续内容暂时无法读取。"}
        </span>
        <Button
          variant="secondary"
          disabled={query.isFetching || paused}
          onClick={
            rebuild
              ? () => {
                  void query.refetch({ cancelRefetch: false });
                }
              : append
          }
        >
          {rebuild ? "重新读取清单" : "重试加载"}
        </Button>
      </div>
    );
  }
  return query.hasNextPage ? (
    <div ref={marker} data-task-center-list-end aria-hidden="true" />
  ) : null;
}
