import type { ReactNode } from "react";
import { CardOpeningSurface } from "../../shared/ui/CardOpening";
import type { AutomationOpeningPhase } from "./automation-opening";

/**
 * The compact content of one Automation opening.
 *
 * The loading mark, the clear failure and the timeout all live in the same
 * card body; the settled form replaces this body after the shared handoff.
 */
export function AutomationOpeningStatus({
  phase,
  shown,
  detail = null,
}: {
  readonly phase: Exclude<AutomationOpeningPhase, "reading" | "ready">;
  readonly shown: boolean;
  readonly detail?: ReactNode;
}) {
  return (
    <CardOpeningSurface phase={phase} shown={shown} detail={detail}>
      <></>
    </CardOpeningSurface>
  );
}
