/**
 * The one short corner notice of a Notification command.
 *
 * The list and the form cards share the same bounded statement and rhythm: a
 * success or a stated refusal appears for four seconds and never takes focus
 * from what the operator is editing.
 */

import { createPortal } from "react-dom";

export type NotificationNoticeTone = "status" | "error" | "warning";

export function NotificationShortNotice({
  message,
  tone,
  corner = false,
}: {
  readonly message: string;
  readonly tone: NotificationNoticeTone;
  readonly corner?: boolean;
}) {
  return createPortal(
    <div
      className={`mf-storage-success-feedback mf-notification-outcome${corner ? " is-corner" : ""}`}
    >
      <div
        className={`mf-storage-success-toast mf-notification-outcome-${tone}`}
        role={tone === "error" ? "alert" : "status"}
      >
        {tone !== "warning" && (
          <span aria-hidden="true">{tone === "status" ? "✓" : "×"}</span>
        )}
        <span>{message}</span>
      </div>
    </div>,
    document.body,
  );
}
