import { useReadHint } from "../../../shared/ui/read-reveal";
import { WorkspaceTabWait } from "../../../shared/ui/workspace-tab-wait";

export function DetailPager({
  previousCursor,
  nextCursor,
  truncated,
  direction,
  onCursor,
  label,
}: {
  readonly previousCursor: string | null;
  readonly nextCursor: string | null;
  readonly truncated: boolean;
  readonly direction: "forward" | "backward";
  readonly onCursor: (cursor: string, next: "forward" | "backward") => void;
  readonly label: string;
}) {
  return (
    <div className="mf-actions">
      <button
        type="button"
        className="mf-button mf-button-secondary"
        disabled={previousCursor === null}
        onClick={() =>
          previousCursor !== null && onCursor(previousCursor, "backward")
        }
      >
        上一页{label}
      </button>
      <button
        type="button"
        className="mf-button mf-button-secondary"
        disabled={direction === "forward" ? !truncated : nextCursor === null}
        onClick={() => nextCursor !== null && onCursor(nextCursor, "forward")}
      >
        下一页{label}
      </button>
    </div>
  );
}

export function RunDetailListWait({ pending }: { readonly pending: boolean }) {
  const hint = useReadHint(pending, undefined, 0);
  if (!hint.visible) return null;
  return (
    <div className="mf-run-list-wait" aria-hidden={!pending || undefined}>
      <div className={`mf-run-list-wait-line ${hint.className ?? ""}`}>
        <WorkspaceTabWait />
      </div>
    </div>
  );
}
