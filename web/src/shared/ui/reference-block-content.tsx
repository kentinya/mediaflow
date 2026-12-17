import type { ReactNode } from "react";
import { ScrollRegion } from "./scroll-area";

/** Read-only evidence and recovery guidance inside a reference-block card. */
export function ReferenceBlockContent({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <ScrollRegion
      className="mf-modal-body mf-modal-body-scroll"
      frameClassName="mf-modal-body-frame"
      axis="y"
      label={label}
      focusable
      role="region"
    >
      {children}
    </ScrollRegion>
  );
}
