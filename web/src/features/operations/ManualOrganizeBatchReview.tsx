import type { ReactNode } from "react";
import type { MediaLibraryListItem } from "../../entities/library/media-library-files";
import type { SystemResourceLibrary } from "../../entities/library/system-status";
import type { OrganizeDiscoveryRefusedEntry } from "../../entities/operations/discovery";
import type { OrganizePreviewModel } from "../../entities/operations/organize";
import type { ManualPreviewItemModel } from "../../entities/operations/preview";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { FilesStatusCard } from "./FilesStatusCard";
import {
  attachmentBrief,
  filesSourceLocation,
  filesTargetLocation,
  operationImpactLabel,
  operationLabel,
} from "./manual-organize-review-text";
import { REASON_LABELS, label } from "./organize-status-labels";

interface EffectAuthorization {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}

interface ManualOrganizeBatchReviewProps {
  readonly preview: OrganizePreviewModel;
  readonly status: {
    readonly tag: string;
    readonly copy: string;
    readonly tone: "amber" | "blue";
    readonly busy: boolean;
  };
  readonly subsetRefreshPending: boolean;
  readonly hasReviewBlocker: boolean;
  readonly stalePreview: {
    readonly superseded: boolean;
    readonly itemCount: number;
    readonly files: {
      readonly pendingCount: number;
      readonly settledCount: number;
    } | null;
  };
  readonly batch: {
    readonly selectionCount: number;
    readonly selectedItems: readonly ManualPreviewItemModel[];
    readonly reviewingRetained: boolean;
    readonly retainedPlanMissing: boolean;
    readonly omittedCount: number;
    readonly omittedOverviewRows: ReactNode;
    readonly completedOmitted: readonly ManualPreviewItemModel[];
  };
  readonly filesResourceLibraries: readonly SystemResourceLibrary[];
  readonly filesMediaLibraries: readonly MediaLibraryListItem[];
  readonly sourceReadFindings: ReactNode;
  readonly refusedEntries: readonly OrganizeDiscoveryRefusedEntry[];
  readonly reanalysisAction: ReactNode;
  readonly notice: {
    readonly variant: "error" | "warning";
    readonly title: string;
    readonly copy: string;
  } | null;
  readonly warnOverlappingSelection: boolean;
  readonly authorization: {
    readonly overwrite:
      (EffectAuthorization & { readonly count: number }) | null;
    readonly cleanup: EffectAuthorization | null;
    readonly locked: boolean;
    readonly needed: boolean;
  };
  readonly result: string | null;
}

export function ManualOrganizeBatchReview({
  preview,
  status,
  subsetRefreshPending,
  hasReviewBlocker,
  stalePreview,
  batch,
  filesResourceLibraries,
  filesMediaLibraries,
  sourceReadFindings,
  refusedEntries,
  reanalysisAction,
  notice,
  warnOverlappingSelection,
  authorization,
  result,
}: ManualOrganizeBatchReviewProps) {
  const {
    selectionCount,
    selectedItems,
    reviewingRetained,
    retainedPlanMissing,
    omittedCount,
    omittedOverviewRows,
    completedOmitted,
  } = batch;
  const { overwrite, cleanup, locked, needed } = authorization;
  const attachmentCount = selectedItems.reduce(
    (total, item) => total + item.attachments.length,
    0,
  );
  const batchAttachments = (item: ManualPreviewItemModel) =>
    item.attachments.length === 0 ? null : (
      <details className="mf-organize-batch-attachments-details">
        <summary>
          附件 {item.attachments.length} 个 · 展开核对来源、目标、操作与原因
        </summary>
        <ul className="mf-preview-attachments">
          {item.attachments.map((attachment, position) => (
            <li key={`selected-attachment-${item.itemId}-${position}`}>
              {attachment.type ?? "附件"}
              {attachment.language != null
                ? `(${attachment.language})`
                : ""} · {operationLabel(attachment.operation)}
              {attachment.source !== null || attachment.destination !== null ? (
                <span className="mf-exact-identity">
                  {" "}
                  {attachment.source?.storageId ?? "—"}:
                  {attachment.source?.path ?? "—"} →{" "}
                  {attachment.destination?.storageId ?? "—"}:
                  {attachment.destination?.path ?? "—"}
                </span>
              ) : null}
              {attachment.blockedReason ? (
                <span role="status"> 排除原因：{attachment.blockedReason}</span>
              ) : null}
              {attachment.nextAction ? (
                <span role="status"> 异常/下一步：{attachment.nextAction}</span>
              ) : null}
            </li>
          ))}
        </ul>
      </details>
    );
  const planDiagnostics = (
    <details className="mf-organize-diagnostics mf-organize-plan-diagnostics">
      <summary>方案标识与诊断</summary>
      <p className="mf-dashboard-meta">
        方案 {preview.previewId}
        {preview.intentVersion !== null
          ? ` · 版本 ${preview.intentVersion}`
          : ""}
      </p>
    </details>
  );
  return (
    <>
      <section aria-label="整批复核" className="mf-organize-batch-review">
        <FilesStatusCard
          tag={status.tag}
          title="整批复核"
          copy={status.copy}
          tone={status.tone}
          busy={status.busy}
          icon="≡"
        />
        <dl
          className="mf-organize-batch-summary mf-organize-files-batch-summary"
          aria-label="整批复核计数与范围"
        >
          <div>
            <dt>本次确认</dt>
            <dd>{selectionCount}</dd>
          </div>
          <div>
            <dt>未纳入</dt>
            <dd>{omittedCount}</dd>
          </div>
          <div>
            <dt>关联附件</dt>
            <dd>{attachmentCount}</dd>
          </div>
        </dl>
      </section>

      {sourceReadFindings}
      {notice !== null && (
        <StatusBanner
          variant={notice.variant}
          title={notice.title}
          className="mf-operations-inline-notice"
        >
          <p>{notice.copy}</p>
        </StatusBanner>
      )}
      <section
        className="mf-organize-section mf-organize-batch-list-section mf-organize-files-batch-section"
        aria-label="来源与目标"
      >
        <div className="mf-organize-section-head">
          <h4>来源与目标</h4>
          <span className="mf-organize-section-note">
            {!reviewingRetained ? "按当前方案" : "按原批次方案"}
          </span>
        </div>
        <ul className="mf-organize-review-list mf-organize-batch-list mf-organize-files-batch-list">
          {selectedItems.map((item) => {
            const fileName = item.sourceFilename ?? item.itemId;
            const sourceLocation = filesSourceLocation(
              item,
              filesResourceLibraries,
            );
            const targetLocation = filesTargetLocation(
              item,
              filesMediaLibraries,
            );
            const attachmentSummary = attachmentBrief(item.attachments);
            return (
              <li key={`selected-${item.itemId}`}>
                <span
                  className="mf-organize-overview-file-icon mf-organize-batch-file-icon"
                  aria-hidden="true"
                >
                  ▷
                </span>
                <div className="mf-organize-files-batch-main">
                  <span className="mf-organize-batch-file">{fileName}</span>
                  <span
                    className={`mf-organize-batch-source${
                      sourceLocation.exact ? " mf-exact-identity" : ""
                    }`}
                  >
                    {sourceLocation.text}
                  </span>
                  <span
                    className={`mf-organize-batch-target${
                      targetLocation.exact ? " mf-exact-identity" : ""
                    }`}
                  >
                    {targetLocation.text}
                  </span>
                  <span className="mf-organize-batch-effect">
                    {operationImpactLabel(item.operation) ??
                      "按当前操作核对，尚未生成"}
                    {attachmentSummary !== null
                      ? ` · ${attachmentSummary}`
                      : ""}
                  </span>
                  {batchAttachments(item)}
                </div>
                <span className="mf-organize-batch-operation">
                  {operationLabel(item.operation)}
                </span>
              </li>
            );
          })}
        </ul>
        {retainedPlanMissing && (
          <p role="status">
            原方案暂不可读，已保留本次提交的文件范围与授权选项。
          </p>
        )}
      </section>

      {omittedCount > 0 && !reviewingRetained ? (
        <details className="mf-organize-skipped mf-organize-overview-group">
          <summary>未纳入本次确认的文件 · {omittedCount} 项</summary>
          <ul className="mf-organize-overview-list">
            {omittedOverviewRows}
            {completedOmitted.map((item) => (
              <li key={item.itemId} className="mf-organize-overview-item">
                <div className="mf-organize-overview-row">
                  <span className="mf-organize-overview-file-copy">
                    <strong>{item.sourceFilename ?? item.sourcePath}</strong>
                    <span className="mf-organize-overview-summary">
                      已受理执行 · 实际结果见原任务
                    </span>
                  </span>
                  <span className="mf-organize-overview-status mf-organize-overview-status-recorded">
                    已有记录
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {refusedEntries.length > 0 ? (
        <details>
          <summary>未受理的所选条目({refusedEntries.length} 项)</summary>
          <ul>
            {refusedEntries.map((refused) => (
              <li key={`refused-${refused.kind}:${refused.path}`}>
                <span className="mf-exact-identity">{refused.path}</span> —{" "}
                {label(REASON_LABELS, refused.reason)};{refused.nextAction}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {reanalysisAction}
      {hasReviewBlocker &&
        !subsetRefreshPending &&
        notice === null &&
        planDiagnostics}

      {!preview.current && !subsetRefreshPending && notice === null ? (
        <StatusBanner
          variant="warning"
          title={
            stalePreview.superseded
              ? "摘要已不是当前方案"
              : "本次方案暂不能整体确认"
          }
        >
          {stalePreview.superseded ? (
            <p>
              此计划摘要已被更新的分析取代;失效摘要不能确认。请回到逐项复核,
              保存修正后重新分析生成当前方案。
            </p>
          ) : stalePreview.files !== null ? (
            <p>
              {stalePreview.files.pendingCount > 0
                ? `本次分析有 ${stalePreview.files.pendingCount} 个文件未就绪或已失效，方案整体暂不能确认。${
                    stalePreview.files.settledCount > 0
                      ? `另有 ${stalePreview.files.settledCount} 个已结束项保留自己的结果，不会重放。`
                      : ""
                  }`
                : stalePreview.files.settledCount > 0
                  ? `本次方案因 ${stalePreview.files.settledCount} 个已结束文件需要更新；已结束项保留自己的结果，不会重放。`
                  : `本次分析有 ${stalePreview.itemCount} 个文件未就绪或已失效，方案整体暂不能确认。`}{" "}
              请在下方「未纳入本次确认的文件」查看原因。
            </p>
          ) : (
            <p>
              本次分析有 {stalePreview.itemCount}{" "}
              个文件未就绪或已失效，方案整体暂不能确认。请在下方
              「未纳入本次确认的文件」查看原因，返回逐项复核处理后再重新分析生成当前方案。
            </p>
          )}
        </StatusBanner>
      ) : null}
      {preview.truncated && notice === null ? (
        <StatusBanner variant="warning" title="摘要被截断">
          <p>本次计划摘要不完整,不能作为执行依据;请缩小范围后重新准备。</p>
        </StatusBanner>
      ) : null}
      {preview.executeAction.available !== true &&
      !subsetRefreshPending &&
      notice === null ? (
        <StatusBanner variant="warning" title="暂不能确认整理">
          <p>
            {preview.executeAction.reason ?? "后端未提供执行操作。"}
            {preview.executeAction.nextAction != null
              ? ` ${preview.executeAction.nextAction}`
              : ""}
          </p>
        </StatusBanner>
      ) : null}
      {warnOverlappingSelection && notice === null ? (
        <StatusBanner variant="warning" title="所选范围包含已受理条目">
          <p>
            已受理项不会重复执行。请取消选择已受理项(或在逐项复核中将其标为暂不纳入)
            后确认剩余就绪项。
          </p>
        </StatusBanner>
      ) : null}
      {selectionCount === 0 ? (
        <p className="mf-dashboard-meta" role="status">
          当前没有选中任何就绪文件;请返回逐项复核并至少纳入一个文件。
        </p>
      ) : null}
      {overwrite !== null ? (
        <label className="mf-organize-confirm-authorization">
          <input
            type="checkbox"
            aria-label="我确认允许按已审阅方案替换现有目标文件"
            disabled={locked}
            checked={overwrite.checked}
            onChange={(event) => overwrite.onChange(event.target.checked)}
          />{" "}
          {overwrite.count > 0
            ? `按已审阅的方案替换 ${overwrite.count} 个已有目标`
            : "按已审阅的方案替换原批次的已有目标"}
        </label>
      ) : null}
      {cleanup !== null ? (
        <label className="mf-organize-confirm-authorization">
          <input
            type="checkbox"
            aria-label="我确认允许删除整理后为空的来源目录"
            disabled={locked}
            checked={cleanup.checked}
            onChange={(event) => cleanup.onChange(event.target.checked)}
          />{" "}
          允许清理整理后为空的来源目录
        </label>
      ) : null}
      {!locked && needed && (
        <p className="mf-dashboard-meta">
          勾选上方对应的授权后，才能提交这份方案。
        </p>
      )}

      {result !== null ? (
        <StatusBanner variant="warning" title="提交未完成">
          <p role="status">{result}</p>
        </StatusBanner>
      ) : null}
    </>
  );
}
