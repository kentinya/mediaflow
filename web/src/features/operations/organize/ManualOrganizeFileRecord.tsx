import { settledDecisionReason } from "./manual-organize-item-review";
import type {
  FilesSettledDecision,
  FilesSettledRecord,
} from "./use-manual-organize-file-records";

export function ManualOrganizeDecisionRecord({
  status,
  source,
  taskItemId,
}: {
  readonly status: FilesSettledDecision["status"];
  readonly source: string;
  readonly taskItemId: string;
}) {
  return (
    <>
      <section
        className="mf-organize-section mf-organize-files-plan"
        aria-label="文件记录"
      >
        <span className="mf-organize-overview-status mf-organize-overview-status-recorded">
          {status === "skipped" ? "已跳过" : "已忽略"}
        </span>
        <div className="mf-organize-section-head">
          <h4>文件记录</h4>
        </div>
        <dl className="mf-organize-facts">
          <div>
            <dt>来源</dt>
            <dd className="mf-exact-identity">{source}</dd>
          </div>
          <div>
            <dt>原因与效果</dt>
            <dd>{settledDecisionReason(status)}</dd>
          </div>
        </dl>
      </section>
      <details className="mf-organize-diagnostics">
        <summary>查看处理历史</summary>
        <dl>
          <dt>任务条目</dt>
          <dd>{taskItemId}</dd>
          <dt>任务记录</dt>
          <dd>原整理任务保留该决定结果。本页不会重放分析或执行。</dd>
        </dl>
      </details>
    </>
  );
}

/**
 * One durable skipped/ignored file that no current summary lists. The page
 * is the same read-only result an in-plan settled row shows; it offers no
 * decision, analysis or execution control.
 */

export function ManualOrganizeRecordDetail({
  record,
}: {
  readonly record: FilesSettledRecord;
}) {
  return (
    <>
      <header className="mf-organize-file-head mf-organize-files-file-head">
        <div className="mf-organize-file-title">
          <h3>
            <span className="mf-organize-file-eyebrow">文件记录</span>
            <span className="mf-organize-file-name mf-exact-identity">
              {record.filename}
            </span>
          </h3>
          <p className="mf-organize-file-path mf-dashboard-meta">
            {record.storageId}:{record.sourcePath}
          </p>
        </div>
      </header>
      <ManualOrganizeDecisionRecord
        status={record.status}
        source={`${record.storageId}:${record.sourcePath}`}
        taskItemId={record.taskItemId}
      />
    </>
  );
}
