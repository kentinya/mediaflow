import { useLayoutEffect, useRef, type ReactNode } from "react";
import { prefersReducedMotion } from "./modal-card";
import {
  READ_REVEAL_LIST_DELAY_MS,
  READ_REVEAL_MINIMUM_MS,
  useReadHint,
  useReservedReadWait,
} from "./read-reveal";
import { ReadWaitStatus } from "./read-wait-status";
import "./workspace-read-frame.css";

const LIST_SURFACE = ".mf-workspace-list-surface";

/** Only the first pending-to-rendered handoff in this list scope can slide. */
function useWorkspaceListEntrance(pending: boolean, scope: string) {
  const regionRef = useRef<HTMLDivElement>(null);
  const firstRead = useRef<{ scope: string; pending: boolean } | null>(null);
  const animationRef = useRef<Animation | null>(null);
  useLayoutEffect(
    () => () => {
      animationRef.current?.cancel();
      animationRef.current = null;
    },
    [scope],
  );
  useLayoutEffect(() => {
    const first = firstRead.current;
    if (first === null || first.scope !== scope) {
      firstRead.current = { scope, pending };
      return;
    }
    if (!first.pending || pending) return;
    first.pending = false;

    const list = regionRef.current?.querySelector(LIST_SURFACE);
    if (!list || prefersReducedMotion()) return;

    const page = list.closest(".mf-page-surface");
    if (page?.getAttribute("data-page-transition") === "slide") {
      const offset = Number.parseFloat(getComputedStyle(page).insetBlockStart);
      if (offset > 0) return;
    }

    const animation = list.animate?.(
      [{ insetBlockStart: "8px" }, { insetBlockStart: "0px" }],
      { duration: 150, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    if (animation) {
      animation.id = "mf-workspace-list-enter";
      animationRef.current = animation;
    }
  }, [pending, scope]);
  return regionRef;
}

/** Presentation for a workspace list; only the caller decides what is usable. */
export function WorkspaceReadRegion({
  pending,
  scope,
  title,
  description,
  hintClassName,
  children,
}: {
  readonly pending: boolean;
  readonly scope: string;
  readonly title: string;
  readonly description: string;
  readonly hintClassName?: string;
  readonly children?: ReactNode | ((waitStatus: ReactNode) => ReactNode);
}) {
  const regionRef = useWorkspaceListEntrance(pending, scope);
  const hint = useReadHint(
    pending,
    READ_REVEAL_LIST_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
    scope,
  );
  const elementRef = useRef<HTMLElement | null>(null);
  const slot = useReservedReadWait(hint.visible, scope, elementRef);
  const waitStatus = slot.present ? (
    <ReadWaitStatus
      hint={hint}
      slot={slot}
      elementRef={elementRef}
      title={title}
      className={hintClassName}
    >
      <p>{description}</p>
    </ReadWaitStatus>
  ) : null;
  return (
    <div
      ref={regionRef}
      className="mf-workspace-read-region"
      data-initial-read={pending ? "pending" : undefined}
    >
      {typeof children === "function" ? (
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
