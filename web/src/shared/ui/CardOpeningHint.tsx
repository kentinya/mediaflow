import { createPortal } from "react-dom";
import { useReadReveal } from "./read-reveal";

const CARD_OPEN_HINT_DELAY_MS = 1_000;

/** Attach a delayed, non-layout status to the control that opened the card. */
export function CardOpeningHint({
  entryId,
  pending = true,
  placement = "above",
}: {
  readonly entryId: string;
  readonly pending?: boolean;
  readonly placement?: "above" | "right";
}) {
  const reveal = useReadReveal(pending, CARD_OPEN_HINT_DELAY_MS);
  if (!pending) return null;
  const entry = reveal ? document.getElementById(entryId) : null;
  return (
    <>
      {entry !== null &&
        createPortal(
          <span
            className="mf-card-opening-hint"
            data-placement={placement}
            aria-hidden="true"
          >
            读取中…
          </span>,
          entry,
        )}
      <span className="mf-sr-only" role="status">
        {entry === null ? "" : "正在读取弹窗内容"}
      </span>
    </>
  );
}
