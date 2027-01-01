import type { ReactNode } from "react";
import type { MediaLibraryListItem } from "../../../entities/library/media-library-files";
import type { SystemResourceLibrary } from "../../../entities/library/system-status";
import type { OrganizeIntentItemModel } from "../../../entities/operations/organize";
import type { ManualPreviewItemModel } from "../../../entities/operations/preview";
import { sourceCatalogLabel } from "../../../entities/shared/metadata-catalogs";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import {
  filesSourceLocation,
  filesTargetLocation,
  mediaTypeLabel,
  operationLabel,
  operationRetentionLabel,
} from "./manual-organize-review-text";
import { ItemFindings, destructiveStatement } from "./organize-summary";
import type { TaskItemRecoveryDecisionStatus } from "../tasks/TaskItemRecoveryPanel";

interface ManualOrganizeFilePlanProps {
  readonly item: ManualPreviewItemModel;
  readonly currentIntentItem: OrganizeIntentItemModel | undefined;
  readonly recognitionTypeName: string | null;
  readonly targetRelativePath: string | null;
  readonly filesHost: boolean;
  readonly hasNativeProblem: boolean;
  readonly isExecutable: boolean;
  readonly continuingSubset: boolean;
  readonly filesReanalysisView: boolean;
  readonly resourceLibraries: readonly SystemResourceLibrary[];
  readonly mediaLibraries: readonly MediaLibraryListItem[];
  readonly metadataFailureNextStep: string | null;
  readonly decisionStatus: TaskItemRecoveryDecisionStatus | null;
  readonly notice:
    | {
        readonly kind: "success" | "warning" | "error";
        readonly text: string;
        readonly retryAnalysis: boolean;
      }
    | undefined;
  readonly draftDirty: boolean;
  readonly correctionControl: ReactNode;
  readonly selectionControl: ReactNode;
}

export function ManualOrganizeFilePlan({
  item,
  currentIntentItem,
  recognitionTypeName,
  targetRelativePath,
  filesHost,
  hasNativeProblem,
  isExecutable,
  continuingSubset,
  filesReanalysisView,
  resourceLibraries,
  mediaLibraries,
  metadataFailureNextStep,
  decisionStatus,
  notice,
  draftDirty,
  correctionControl,
  selectionControl,
}: ManualOrganizeFilePlanProps) {
  const filesDecisionLayout = filesHost && hasNativeProblem;
  const metadataTechnicalFailure = metadataFailureNextStep !== null;
  const hasGeneratedTarget =
    targetRelativePath !== null && targetRelativePath !== "";
  const hasGeneratedScheme = hasGeneratedTarget || item.operation !== null;
  const compactHostedPlan = !filesHost && isExecutable && !hasNativeProblem;
  const compactFilesPlan = filesHost && isExecutable && !hasNativeProblem;
  const compactSubsetPlan = compactHostedPlan && continuingSubset;
  const compactPlan = compactHostedPlan || compactFilesPlan;
  const attachmentWarnings = item.attachments.filter(
    (attachment) => attachment.nextAction !== null,
  );
  const visibleNotice =
    notice !== undefined &&
    !(notice.kind === "success" && hasNativeProblem && decisionStatus !== null)
      ? notice
      : undefined;

  return (
    <>
      {filesDecisionLayout ? (
        visibleNotice !== undefined ? (
          <StatusBanner
            variant={
              visibleNotice.kind === "success"
                ? "success"
                : visibleNotice.kind === "warning"
                  ? "warning"
                  : "error"
            }
            title={
              visibleNotice.kind === "success" ? "已保存" : "保存/分析未完成"
            }
          >
            <p role="status">{visibleNotice.text}</p>
          </StatusBanner>
        ) : null
      ) : (
        <section
          className={
            compactFilesPlan
              ? "mf-organize-section mf-organize-files-plan"
              : "mf-organize-section"
          }
          aria-label={
            filesHost
              ? hasGeneratedScheme
                ? "整理方案"
                : "当前决定"
              : "当前方案"
          }
        >
          {compactFilesPlan && (
            <span className="mf-organize-overview-status mf-organize-overview-status-ready">
              可确认
            </span>
          )}
          <div className="mf-organize-section-head">
            <h4>
              {filesHost
                ? hasGeneratedScheme
                  ? "整理方案"
                  : "当前决定"
                : "当前方案"}
            </h4>
            {!hasGeneratedScheme ? (
              <span className="mf-organize-section-note">
                {metadataTechnicalFailure
                  ? "元数据阶段未生成方案"
                  : "等待零变更分析"}
              </span>
            ) : null}
          </div>
          {hasGeneratedScheme ? (
            <dl
              className={
                compactHostedPlan
                  ? "mf-dashboard-facts mf-organize-hosted-facts"
                  : "mf-organize-facts"
              }
            >
              <div>
                <dt>{compactFilesPlan ? "识别与作品" : "作品"}</dt>
                <dd>
                  {compactFilesPlan && recognitionTypeName !== null
                    ? `${recognitionTypeName} · `
                    : ""}
                  {item.title ?? "尚未匹配作品"}
                  {item.mediaIdentity?.year != null
                    ? ` (${item.mediaIdentity.year})`
                    : ""}
                  {item.mediaIdentity?.mediaType != null
                    ? ` · ${mediaTypeLabel(item.mediaIdentity.mediaType)}`
                    : ""}
                  {item.mediaIdentity?.sourceCatalog
                    ? ` · 片库：${sourceCatalogLabel(item.mediaIdentity.sourceCatalog)}`
                    : ""}
                </dd>
              </div>
              {!compactPlan && (
                <div>
                  <dt>识别类型</dt>
                  <dd>
                    {recognitionTypeName ??
                      item.recognitionType ??
                      "识别类型尚未生成"}
                  </dd>
                </div>
              )}
              {hasGeneratedScheme ? (
                <>
                  <div className="mf-organize-source-fact">
                    <dt>来源</dt>
                    <dd className="mf-exact-identity">
                      {compactFilesPlan || compactSubsetPlan
                        ? filesSourceLocation(
                            item,
                            resourceLibraries,
                          ).text.replace(/^来源 /, "")
                        : `${item.sourceStorageId ?? "—"}:${item.sourcePath ?? "—"}`}
                    </dd>
                  </div>
                  {hasGeneratedTarget ? (
                    <div className="mf-organize-target-fact">
                      <dt>目标</dt>
                      <dd className="mf-exact-identity">
                        {compactFilesPlan || compactSubsetPlan
                          ? filesTargetLocation(
                              item,
                              mediaLibraries,
                            ).text.replace(/^目标 /, "")
                          : `${item.targetStorageId ?? "—"}:${targetRelativePath}`}
                      </dd>
                    </div>
                  ) : null}
                  {!compactPlan &&
                  item.analysis?.classification?.mediaLibraryId != null ? (
                    <div>
                      <dt>目标媒体库</dt>
                      <dd>
                        {item.analysis.classification.mediaLibraryId}
                        {item.analysis.classification.matchedRuleName
                          ? ` · 规则：${item.analysis.classification.matchedRuleName}`
                          : ""}
                      </dd>
                    </div>
                  ) : null}
                  <div>
                    <dt>操作</dt>
                    <dd>
                      {operationLabel(item.operation)}
                      {operationRetentionLabel(item.operation) !== null
                        ? ` · ${operationRetentionLabel(item.operation)}`
                        : ""}
                    </dd>
                  </div>
                  <div>
                    <dt>附件</dt>
                    <dd>
                      {item.attachments.length === 0
                        ? "无关联附件"
                        : `${item.attachments.length} 个关联附件${
                            attachmentWarnings.length > 0
                              ? ` · ${attachmentWarnings.length} 个需核对下一步`
                              : ""
                          }`}
                    </dd>
                  </div>
                </>
              ) : null}
            </dl>
          ) : null}
          {!hasGeneratedScheme ? (
            <p className="mf-organize-section-note" role="status">
              {metadataTechnicalFailure
                ? "元数据阶段技术失败，当前文件没有生成来源、目标、操作或附件；请按当前状态核对 Metadata Provider 与原任务结果。"
                : decisionStatus === "analysis_waiting"
                  ? "新的零变更方案生成后，这里会显示来源、目标、操作与附件。"
                  : decisionStatus === "analysis_refused"
                    ? "补做同一零变更分析并生成新方案后，这里会显示来源、目标、操作与附件。"
                    : decisionStatus === "analysis_unknown"
                      ? "核对分析结果并生成可确认的新方案后，这里会显示来源、目标、操作与附件。"
                      : decisionStatus === "analysis_read_pending"
                        ? "正在确认当前分析状态；确认后会显示可核对的新方案。"
                        : "零变更方案尚未生成：完成上方当前选择并重新分析后，这里会显示来源、目标、操作与附件。"}
            </p>
          ) : !hasGeneratedTarget ? (
            <p className="mf-organize-section-note" role="status">
              操作已经记录，但目标路径尚未生成；完成当前状态中的步骤并重新分析后即可核对完整来源与目标。
            </p>
          ) : item.destructiveImplications !== null &&
            (item.destructiveImplications.overwriteRequired ||
              item.destructiveImplications.sourceCleanupRequired) ? (
            <p className="mf-organize-section-note" role="status">
              危险影响：
              {destructiveStatement(
                item.destructiveImplications,
                item.operation,
              )}
              仅在最后的整批复核中明确授权后才可能执行。
            </p>
          ) : null}
          {visibleNotice !== undefined ? (
            <StatusBanner
              variant={
                visibleNotice.kind === "success"
                  ? "success"
                  : visibleNotice.kind === "warning"
                    ? "warning"
                    : "error"
              }
              title={
                visibleNotice.kind === "success"
                  ? "已保存"
                  : visibleNotice.text.startsWith("选择未保存")
                    ? "决定未保存，未请求分析"
                    : "保存/分析未完成"
              }
            >
              <p role="status">{visibleNotice.text}</p>
            </StatusBanner>
          ) : null}
          {compactPlan ? null : correctionControl}
          {compactPlan ? null : selectionControl}
        </section>
      )}

      {compactHostedPlan ? (
        <>
          <div className="mf-organize-hosted-selection">{selectionControl}</div>
          {!compactSubsetPlan && correctionControl}
        </>
      ) : null}

      {compactFilesPlan && (
        <div className="mf-organize-hosted-selection">{selectionControl}</div>
      )}

      {!filesDecisionLayout &&
      !compactFilesPlan &&
      item.attachments.length > 0 ? (
        <section
          className="mf-organize-section mf-organize-attachments"
          aria-label="附件"
        >
          <div className="mf-organize-section-head">
            <h4>附件</h4>
            <span className="mf-organize-section-note">
              {item.attachments.length} 个
            </span>
          </div>
          {attachmentWarnings.length > 0 ? (
            <p className="mf-organize-section-note" role="status">
              有 {attachmentWarnings.length}{" "}
              个附件需要核对下一步；展开后逐项查看。
            </p>
          ) : null}
          <details>
            <summary>展开每项附件的来源、目标与操作</summary>
            <ul className="mf-preview-attachments">
              {item.attachments.map((attachment, position) => (
                <li key={`attachment-${position}`}>
                  {attachment.type ?? "附件"}
                  {attachment.language != null
                    ? `(${attachment.language})`
                    : ""}{" "}
                  · {operationLabel(attachment.operation)}
                  {attachment.source !== null ||
                  attachment.destination !== null ? (
                    <span className="mf-exact-identity">
                      {" "}
                      {attachment.source?.storageId ?? "—"}:
                      {attachment.source?.path ?? "—"} →{" "}
                      {attachment.destination?.storageId ?? "—"}:
                      {attachment.destination?.path ?? "—"}
                    </span>
                  ) : null}
                  {attachment.nextAction ? (
                    <span role="status"> {attachment.nextAction}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        </section>
      ) : null}

      <details
        className="mf-organize-diagnostics"
        hidden={filesReanalysisView || filesDecisionLayout}
        open={
          (compactFilesPlan || compactSubsetPlan) &&
          (draftDirty || !!notice?.retryAnalysis)
            ? true
            : undefined
        }
      >
        <summary>
          {compactFilesPlan || compactSubsetPlan
            ? "规则与方案证据"
            : "查看匹配与方案依据"}
        </summary>
        {(compactFilesPlan || compactSubsetPlan) && correctionControl}
        {compactFilesPlan && item.attachments.length > 0 && (
          <ItemFindings item={item} />
        )}
        {item.analysis?.metadata?.match != null &&
        item.analysis.metadata.match.candidates.length > 0 ? (
          <details className="mf-organize-subdetails">
            <summary>
              可读候选（{item.analysis.metadata.match.candidates.length} 个）
            </summary>
            <ul className="mf-preview-attachments">
              {item.analysis.metadata.match.candidates.map(
                (candidate, position) => (
                  <li key={`candidate-${position}`}>
                    {candidate.title ?? candidate.providerId}
                    {candidate.year !== null ? ` (${candidate.year})` : ""}
                    {candidate.mediaType !== null
                      ? ` · ${mediaTypeLabel(candidate.mediaType)}`
                      : ""}
                    {candidate.exactTitle ? " · 标题精确" : ""}
                    {candidate.exactYear ? " · 年份精确" : ""}
                    {candidate.provider !== null ||
                    candidate.providerId !== null ? (
                      <span className="mf-dashboard-meta">
                        {" "}
                        身份 {candidate.provider ?? "—"}/
                        {candidate.providerId ?? "—"}
                        {candidate.score !== null
                          ? ` · 评分 ${candidate.score}`
                          : ""}
                      </span>
                    ) : null}
                  </li>
                ),
              )}
            </ul>
            {item.analysis.metadata.match.reasons.length > 0 ? (
              <p className="mf-dashboard-meta">
                {item.analysis.metadata.match.reasons.join(";")}
              </p>
            ) : null}
          </details>
        ) : null}
        <ItemFindings item={item} />
        <dl>
          <dt>元数据身份</dt>
          <dd>
            {item.provider ?? "—"} / {item.providerId ?? "—"}
          </dd>
          <dt>匹配依据</dt>
          <dd>{item.mediaIdentity?.matchedBy ?? "—"}</dd>
        </dl>
        {item.failure !== null ? (
          metadataTechnicalFailure ? (
            <dl>
              <dt>技术阶段</dt>
              <dd>元数据分析</dd>
              <dt>元数据服务</dt>
              <dd>
                {item.analysis?.metadata?.identity != null
                  ? item.failure.message
                  : "Metadata Provider 请求未完成，未返回可用候选。"}
              </dd>
              <dt>已知影响</dt>
              <dd>
                当前文件未生成可确认方案，不能纳入本次整理；没有修改任何文件。
              </dd>
              <dt>下一步</dt>
              <dd>{metadataFailureNextStep}</dd>
            </dl>
          ) : (
            <dl>
              <dt>后端失败分类</dt>
              <dd>{item.failure.category}</dd>
              <dt>后端失败说明</dt>
              <dd>{item.failure.message}</dd>
              <dt>后端下一步</dt>
              <dd>{item.failure.nextAction}</dd>
            </dl>
          )
        ) : null}
        {currentIntentItem !== undefined ? (
          <dl>
            <dt>意图条目版本</dt>
            <dd>
              {currentIntentItem.version} · 状态 {currentIntentItem.status}
            </dd>
            <dt>允许的元数据身份</dt>
            <dd>
              {currentIntentItem.allowedMetadataIdentities.length === 0
                ? "—"
                : currentIntentItem.allowedMetadataIdentities
                    .map((value) => `${value.provider}/${value.providerId}`)
                    .join("、")}
            </dd>
          </dl>
        ) : null}
      </details>
    </>
  );
}
