import { RefreshControl } from "../../../shared/ui/RefreshControl";

/**
 * One non-layout notice for a retained Automation read.
 *
 * A failed same-condition refresh keeps the last readable table and its
 * statistics. The notice floats above the page so the row the operator is
 * reading does not move; its retry repeats only the same read.
 */
export function AutomationReadbackNotice({
  title,
  message,
  retryLabel,
  refreshing,
  onRetry,
}: {
  readonly title: string;
  readonly message: string;
  readonly retryLabel: string;
  readonly refreshing: boolean;
  readonly onRetry: () => void;
}) {
  return (
    <div className="mf-automation-readback-feedback">
      <div className="mf-automation-readback-notice">
        <div>
          <strong role="status">{title}</strong>
          <p>{message}</p>
        </div>
        <RefreshControl
          label={retryLabel}
          refreshingLabel="重新读取中…"
          onRefresh={onRetry}
          refreshing={refreshing}
        />
      </div>
    </div>
  );
}
