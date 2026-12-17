import { useRef, type ReactNode } from "react";
import {
  READ_REVEAL_LIST_DELAY_MS,
  READ_REVEAL_MINIMUM_MS,
  useReadHint,
  useReservedReadWait,
} from "./read-reveal";
import { ReadWaitStatus } from "./read-wait-status";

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
  readonly children?: ReactNode;
}) {
  const hint = useReadHint(
    pending,
    READ_REVEAL_LIST_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
    scope,
  );
  const elementRef = useRef<HTMLElement | null>(null);
  const slot = useReservedReadWait(hint.visible, scope, elementRef);
  return (
    <div
      className="mf-workspace-read-region"
      data-initial-read={pending ? "pending" : undefined}
    >
      <ReadWaitStatus
        hint={hint}
        slot={slot}
        elementRef={elementRef}
        title={title}
        className={hintClassName}
      >
        <p>{description}</p>
      </ReadWaitStatus>
      {children}
    </div>
  );
}
