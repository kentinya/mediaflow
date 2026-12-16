import type { ReactNode, RefObject } from "react";
import { StatusBanner } from "./StatusBanner";
import type { ReadHint, ReadWaitReservation } from "./read-reveal";

/**
 * One stable shared read-hint presentation for the four workspaces.
 *
 * The StatusBanner element stays in the same tree position while the read is
 * pending, while ready content appears beside it, and while the hint fades
 * out on its own. Once faded, the measured slot stays behind as an empty
 * hidden banner so headers, tabs, rows and actions never move.
 */
export function ReadWaitStatus({
  hint,
  slot,
  elementRef,
  title,
  children,
  variant = "info",
  className,
}: {
  readonly hint: ReadHint;
  readonly slot: ReadWaitReservation;
  readonly elementRef: RefObject<HTMLElement | null>;
  readonly title: string;
  readonly children?: ReactNode;
  readonly variant?: "info" | "success" | "warning" | "error";
  readonly className?: string;
}) {
  if (!slot.present) return null;
  if (!slot.visible) {
    return (
      <StatusBanner
        variant={variant}
        title={title}
        className={className}
        elementRef={elementRef}
        placeholderStyle={slot.placeholderStyle}
      />
    );
  }
  return (
    <StatusBanner
      variant={variant}
      title={title}
      className={[className, hint.className].filter(Boolean).join(" ")}
      elementRef={elementRef}
    >
      {children}
    </StatusBanner>
  );
}
