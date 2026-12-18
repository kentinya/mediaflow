import { type ReactNode } from "react";
import { READ_REVEAL_LIST_DELAY_MS, useReadReveal } from "./read-reveal";
import "./workspace-read-frame.css";
import "./workspace-card-list.css";

/** Presentation for a workspace list; only the caller decides what is usable. */
export function WorkspaceReadRegion({
  pending,
  scope,
  title,
  description,
  cardList = false,
  children,
}: {
  readonly pending: boolean;
  readonly scope: string;
  readonly title: string;
  readonly description: string;
  readonly cardList?: boolean;
  readonly children?: ReactNode | ((waitStatus: ReactNode) => ReactNode);
}) {
  const inline = typeof children === "function";
  const showSkeleton = useReadReveal(
    pending,
    READ_REVEAL_LIST_DELAY_MS,
    0,
    scope,
  );
  const waitStatus = showSkeleton ? (
    <>
      <span className="mf-visually-hidden" role="status">
        {title} {description}
      </span>
      <div className="mf-workspace-read-skeleton" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </>
  ) : null;
  return (
    <div
      className="mf-workspace-read-region"
      data-initial-read={pending ? "pending" : undefined}
      data-inline-wait={inline || undefined}
      data-card-list={cardList || undefined}
    >
      {inline ? (
        children(waitStatus)
      ) : (
        <>
          {waitStatus}
          {children}
        </>
      )}
    </div>
  );
}
