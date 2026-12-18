import { useContext, useState, type ReactNode } from "react";
import { READ_REVEAL_LIST_DELAY_MS, useReadHint } from "./read-reveal";
import { WorkspaceReloadContext } from "./workspace-reload";
import { WorkspaceTabWait } from "./workspace-tab-wait";
import "./workspace-read-frame.css";
import "./workspace-card-list.css";

/** Presentation for a workspace list; only the caller decides what is usable. */
export function WorkspaceReadRegion({
  pending,
  scope,
  title,
  description,
  cardList,
  tabWaiting = false,
  children,
}: {
  readonly pending: boolean;
  readonly scope: string;
  readonly title: string;
  readonly description?: string;
  readonly tabWaiting?: boolean;
  readonly cardList?: "placeholder" | "frame";
  readonly children?: ReactNode | ((waitStatus: ReactNode) => ReactNode);
}) {
  const inline = typeof children === "function";
  const reload = useContext(WorkspaceReloadContext);
  const hint = useReadHint(pending, READ_REVEAL_LIST_DELAY_MS, 0, scope);
  const [firstReadSettled, setFirstReadSettled] = useState(!pending);
  if (reload === "page" && !pending && !firstReadSettled)
    setFirstReadSettled(true);
  const pageReloadPending = reload === "page" && pending && !firstReadSettled;
  const waitStatus =
    !reload && hint.visible ? (
      <>
        {pending && (
          <span className="mf-visually-hidden" role="status">
            {title} {description}
          </span>
        )}
        <div
          className={
            pending
              ? "mf-workspace-read-skeleton"
              : "mf-workspace-read-skeleton mf-wait-reveal-leaving"
          }
          aria-hidden="true"
        >
          <span />
        </div>
      </>
    ) : null;
  return (
    <div
      className={
        cardList === "frame"
          ? "mf-workspace-read-region mf-workspace-card-read-frame"
          : "mf-workspace-read-region"
      }
      data-initial-read={pending ? "pending" : undefined}
      data-page-reload={
        pageReloadPending ? (hint.visible ? "waiting" : "pending") : undefined
      }
      data-inline-wait={inline || undefined}
      data-card-list={cardList === "placeholder" || undefined}
    >
      {inline ? (
        children(waitStatus)
      ) : (
        <>
          {children}
          {waitStatus}
        </>
      )}
      {(tabWaiting || (reload === "tab" && pending && hint.visible)) && (
        <WorkspaceTabWait />
      )}
    </div>
  );
}
