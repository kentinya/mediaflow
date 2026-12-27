import { useRef, useState } from "react";
import { Button } from "../../../shared/ui/Button";
import "./task-refresh-control.css";

/** Busy belongs to this explicit read, never to background polling. */
export function TaskRefreshControl({
  onRefresh,
}: {
  readonly onRefresh: () => Promise<unknown>;
}) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await onRefresh();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <Button
      variant="secondary"
      onClick={() => void refresh()}
      disabled={busy}
      aria-busy={busy}
    >
      <span className="mf-task-refresh-label">
        <span aria-hidden="true">刷新中…</span>
        <span>{busy ? "刷新中…" : "刷新"}</span>
      </span>
    </Button>
  );
}
