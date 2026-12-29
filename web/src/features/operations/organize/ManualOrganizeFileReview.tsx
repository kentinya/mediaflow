import { Button } from "../../../shared/ui/Button";
import type { ReactElement } from "react";
import type { MediaLibraryListItem } from "../../../entities/library/media-library-files";
import type { SystemResourceLibrary } from "../../../entities/library/system-status";
import type {
  OrganizeIntentItemModel,
  OrganizeIntentModel,
} from "../../../entities/operations/organize";
import type { ManualPreviewItemModel } from "../../../entities/operations/preview";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { ItemFindings } from "./organize-summary";
import {
  filesSourceLocation,
  metadataTechnicalFailureReason,
  metadataTechnicalFailureNextStep,
  previewItemTechnicalStage,
} from "./manual-organize-review-text";
import {
  previewItemProblemKind,
  settledDecisionReason,
} from "./manual-organize-item-review";
import { ManualOrganizeFilePlan } from "./ManualOrganizeFilePlan";
import { ManualOrganizeFileStatus } from "./ManualOrganizeFileStatus";
import {
  ManualOrganizeContinuationHeader,
  ManualOrganizeReviewHeader,
} from "./ManualOrganizeReviewHeader";
import {
  ManualOrganizeCorrection,
  ManualOrganizeInclusion,
} from "./ManualOrganizeReviewControls";
import { ManualOrganizeDecisionRecord } from "./ManualOrganizeFileRecord";
import { OrganizeReanalysis } from "./OrganizeReanalysis";
import type { TaskItemRecoveryDecisionStatus } from "../tasks/TaskItemRecoveryPanel";
import type {
  DecisionReturn,
  FileDraft,
  SaveNotice,
} from "./use-manual-organize-correction";
import type { FilesSettledDecision } from "./use-manual-organize-file-records";

export const FILES_REANALYSIS_DETAIL =
  "决定已保存。新方案就绪后可继续复核，期间不会修改文件。";

interface ManualOrganizeFileReviewProps {
  readonly item: ManualPreviewItemModel | undefined;
  readonly pageInfo: number;
  readonly itemCount: number;
  readonly filesHost: boolean;
  readonly organizeFlowEnded: boolean;
  readonly organizeTaskId: string | null;
  readonly settledDecision: FilesSettledDecision | null;
  readonly filesDecisionReturn: DecisionReturn | null;
  readonly filesReanalysisView: boolean;
  readonly filesCorrectionWaiting: boolean;
  readonly filesCorrectionStarting: {
    readonly savedChoice: string | null;
  } | null;
  readonly resourceLibraries: readonly SystemResourceLibrary[];
  readonly mediaLibraries: readonly MediaLibraryListItem[];
  readonly currentIntentItem: OrganizeIntentItemModel | undefined;
  readonly recognitionTypes:
    OrganizeIntentModel["options"]["recognitionTypes"] | undefined;
  readonly draft: FileDraft & {
    readonly dirty: boolean;
    readonly nativeDirty: boolean;
    readonly notice: SaveNotice | undefined;
    readonly itemAnalysisReadback: {
      readonly phase: "reading" | "awaiting" | "unreadable";
    } | null;
    readonly saving: boolean;
    readonly saveDisabled: boolean;
    readonly mappingComplete: boolean;
    readonly recognitionOptions: OrganizeIntentModel["options"]["recognitionTypes"];
    readonly onChange: (patch: Partial<FileDraft>) => void;
    readonly onSave: (itemId: string) => void;
    readonly onRead: () => Promise<void>;
  };
  readonly inclusion: {
    readonly admitted: boolean;
    readonly executableCandidate: boolean;
    readonly included: boolean;
    readonly executable: boolean;
    readonly continuingSubset: boolean;
    readonly decisionStatus: TaskItemRecoveryDecisionStatus | null;
    readonly onChange: (itemId: string, included: boolean) => void;
  };
  readonly renderRecovery: (
    item: ManualPreviewItemModel,
    organizeTaskId: string,
    problemTaskItemId: string,
  ) => ReactElement;
}

export function ManualOrganizeFileReview({
  item,
  pageInfo,
  itemCount,
  filesHost,
  organizeFlowEnded,
  organizeTaskId,
  settledDecision,
  filesDecisionReturn,
  filesReanalysisView,
  filesCorrectionWaiting,
  filesCorrectionStarting,
  resourceLibraries,
  mediaLibraries,
  currentIntentItem,
  recognitionTypes,
  draft,
  inclusion,
  renderRecovery,
}: ManualOrganizeFileReviewProps) {
  if (item === undefined) {
    return (
      <StatusBanner variant="warning" title="没有可复核的主文件">
        <p role="status">
          当前摘要没有可逐项复核的主文件;没有执行任何整理。请等待分析完成,
          或关闭后在任务中心查看本次整理任务的阶段与结果。
        </p>
      </StatusBanner>
    );
  }
  const filename = item.sourceFilename ?? item.itemId;
  const {
    notice,
    itemAnalysisReadback,
    dirty: draftDirty,
    nativeDirty: currentDecisionDraftDirty,
    saving,
  } = draft;
  const {
    admitted,
    executableCandidate,
    included: isIncluded,
    executable: isExecutable,
    continuingSubset,
    decisionStatus,
  } = inclusion;
  const problemTaskItemId = item.problemTaskItemId;
  const hasNativeProblem =
    settledDecision === null &&
    !organizeFlowEnded &&
    organizeTaskId !== null &&
    problemTaskItemId !== null;
  const metadataTechnicalFailure =
    filesHost && previewItemTechnicalStage(item) === "metadata";
  const recognitionTypeName =
    recognitionTypes?.find(
      (value) =>
        value.id ===
        (item.recognitionType ?? currentIntentItem?.choice.recognitionTypeId),
    )?.name ?? null;
  const targetRelativePath =
    item.targetPath ?? item.destination?.storageRelativePath ?? null;
  const hasGeneratedTarget =
    targetRelativePath !== null && targetRelativePath !== "";
  const hasGeneratedScheme = hasGeneratedTarget || item.operation !== null;
  const reviewHeader = () =>
    filesHost ? (
      <ManualOrganizeReviewHeader
        filename={filename}
        pageLabel={`第 ${pageInfo + 1} / ${itemCount} 个文件`}
        problem={previewItemProblemKind(item)}
        source={
          isExecutable
            ? ""
            : filesSourceLocation(item, resourceLibraries).text.replace(
                /^来源 /,
                "",
              )
        }
        showDraft={
          (draftDirty || currentDecisionDraftDirty) && !filesReanalysisView
        }
      />
    ) : (
      <ManualOrganizeContinuationHeader
        filename={filename}
        pageLabel={`第 ${pageInfo + 1} / ${itemCount} 个`}
        status={
          settledDecision !== null
            ? settledDecision.status === "skipped"
              ? "已跳过"
              : "已忽略"
            : admitted
              ? "已受理执行"
              : !executableCandidate
                ? "未就绪"
                : isIncluded
                  ? "纳入本次整理"
                  : "暂不纳入"
        }
        libraryName={
          (continuingSubset
            ? resourceLibraries.find(
                (library) => library.id === item.resourceLibraryId,
              )?.name
            : null) ??
          item.resourceLibraryId ??
          "—"
        }
        sourcePath={hasGeneratedScheme ? null : (item.sourcePath ?? "—")}
      />
    );

  if (filesCorrectionWaiting) {
    return (
      <>
        {filesDecisionReturn !== null ? (
          <ManualOrganizeReviewHeader {...filesDecisionReturn} />
        ) : (
          reviewHeader()
        )}
        <OrganizeReanalysis
          phase={filesCorrectionStarting === null ? "waiting" : "starting"}
          detail={FILES_REANALYSIS_DETAIL}
          savedChoice={
            filesCorrectionStarting?.savedChoice ??
            notice?.acceptedAnalysis?.savedChoice
          }
        />
      </>
    );
  }

  if (settledDecision !== null && filesHost) {
    // A skip/ignore ended this exact item without another plan. Its body
    // states the same result as its overview row and the batch omission:
    // no stale move/target is presented as the current scheme.
    return (
      <>
        {reviewHeader()}
        <ManualOrganizeDecisionRecord
          status={settledDecision.status}
          source={filesSourceLocation(item, resourceLibraries).text.replace(
            /^来源 /,
            "",
          )}
          taskItemId={settledDecision.taskItemId}
        />
      </>
    );
  }
  if (
    filesHost &&
    (item.capabilities?.verdict === "capability_gap" ||
      metadataTechnicalFailure)
  ) {
    return (
      <>
        {reviewHeader()}
        <section
          className="mf-organize-section mf-organize-files-plan"
          aria-label="文件记录"
        >
          <span className="mf-organize-overview-status mf-organize-overview-status-failed">
            失败 · 未变更
          </span>
          <div className="mf-organize-section-head">
            <h4>文件记录</h4>
          </div>
          <dl className="mf-organize-facts">
            <div>
              <dt>来源</dt>
              <dd className="mf-exact-identity">
                {filesSourceLocation(item, resourceLibraries).text.replace(
                  /^来源 /,
                  "",
                )}
              </dd>
            </div>
            <div>
              <dt>原因与效果</dt>
              <dd>
                {metadataTechnicalFailure
                  ? metadataTechnicalFailureReason(item)
                  : "存储不支持计划操作。该文件未进入执行，原文件未变更。"}
              </dd>
            </div>
          </dl>
          <details className="mf-organize-diagnostics">
            <summary>查看处理历史</summary>
            {metadataTechnicalFailure && (
              <p>
                {metadataTechnicalFailureNextStep(item, organizeTaskId, false)}
              </p>
            )}
            <ItemFindings item={item} />
          </details>
        </section>
      </>
    );
  }
  const correctionControl =
    !organizeFlowEnded &&
    !hasNativeProblem &&
    !metadataTechnicalFailure &&
    currentIntentItem !== undefined &&
    recognitionTypes !== undefined ? (
      <ManualOrganizeCorrection
        filename={filename}
        open={
          draftDirty ||
          notice?.retryAnalysis === true ||
          itemAnalysisReadback !== null
        }
        draftDirty={draftDirty}
        inputDisabled={saving || itemAnalysisReadback !== null}
        recognition={{
          value: draft.recognitionTypeId,
          options: draft.recognitionOptions,
          mappingComplete: draft.mappingComplete,
          onChange: (recognitionTypeId) =>
            draft.onChange({ recognitionTypeId }),
        }}
        metadata={{
          value: draft.metadataKey,
          options: currentIntentItem.allowedMetadataIdentities,
          onChange: (metadataKey) => draft.onChange({ metadataKey }),
        }}
        actions={
          filesHost
            ? undefined
            : {
                analysisPhase: itemAnalysisReadback?.phase,
                saveDisabled: draft.saveDisabled,
                saving: saving,
                onSave: () => draft.onSave(item.itemId),
                onRead: () => void draft.onRead(),
              }
        }
      />
    ) : null;
  const selectionControl =
    hasGeneratedScheme || !filesHost ? (
      <ManualOrganizeInclusion
        filename={filename}
        included={isIncluded}
        disabled={!isExecutable || saving || itemAnalysisReadback !== null}
        unavailableReason={
          !isExecutable && !organizeFlowEnded
            ? admitted
              ? "该文件已受理执行,不能再纳入本次确认;已在任务中心保持独立进度与结果。"
              : metadataTechnicalFailure
                ? "该文件因元数据阶段技术失败没有生成可确认方案，不能纳入本次确认；请按当前状态核对 Metadata Provider 与原任务结果。"
                : decisionStatus === "analysis_waiting"
                  ? "该文件当前未就绪；分析完成并生成新方案后可在此选择。"
                  : decisionStatus === "analysis_refused"
                    ? "该文件当前未就绪；先补做分析并生成新方案，再决定是否纳入。"
                    : decisionStatus === "analysis_unknown"
                      ? "该文件当前未就绪；分析结果未确认前不会纳入本次确认。"
                      : "该文件当前未就绪，不能纳入本次确认；完成上方当前状态后可再生方案。"
            : null
        }
        onChange={(included) => inclusion.onChange(item.itemId, included)}
      />
    ) : null;

  const recoveryPanel =
    hasNativeProblem && problemTaskItemId !== null
      ? renderRecovery(item, organizeTaskId, problemTaskItemId)
      : null;

  return (
    <>
      {reviewHeader()}

      <ManualOrganizeFileStatus
        item={item}
        filesHost={filesHost}
        filesReanalysisView={filesReanalysisView}
        settledDecision={
          settledDecision === null
            ? null
            : {
                status: settledDecision.status,
                reason: settledDecisionReason(settledDecision.status),
              }
        }
        metadataFailure={
          metadataTechnicalFailure
            ? {
                reason: metadataTechnicalFailureReason(item),
                nextStep: metadataTechnicalFailureNextStep(
                  item,
                  organizeTaskId,
                  false,
                ),
              }
            : null
        }
        recoveryPanel={recoveryPanel}
      />

      <ManualOrganizeFilePlan
        item={item}
        currentIntentItem={currentIntentItem}
        recognitionTypeName={recognitionTypeName}
        targetRelativePath={targetRelativePath}
        filesHost={filesHost}
        hasNativeProblem={hasNativeProblem}
        isExecutable={isExecutable}
        continuingSubset={continuingSubset}
        filesReanalysisView={filesReanalysisView}
        resourceLibraries={resourceLibraries}
        mediaLibraries={mediaLibraries}
        metadataFailureNextStep={
          metadataTechnicalFailure
            ? metadataTechnicalFailureNextStep(item, organizeTaskId, false)
            : null
        }
        decisionStatus={decisionStatus}
        notice={notice}
        draftDirty={draftDirty}
        correctionControl={correctionControl}
        selectionControl={selectionControl}
      />
    </>
  );
}

interface ManualOrganizeAnalysisReadbackProps {
  readonly file: DecisionReturn;
  readonly summaryReadFailed: boolean;
  readonly summaryReading: boolean;
  readonly readUnavailable: boolean;
  readonly savedChoice: string | null | undefined;
  readonly onReadSummary: () => void;
}

export function ManualOrganizeAnalysisReadback({
  file,
  summaryReadFailed,
  summaryReading,
  readUnavailable,
  savedChoice,
  onReadSummary,
}: ManualOrganizeAnalysisReadbackProps) {
  return (
    <>
      <ManualOrganizeReviewHeader {...file} problem={file.displayProblem} />
      {summaryReadFailed ? (
        <StatusBanner variant="warning" title="新方案暂时无法读取">
          <p>当前文件的新方案尚未读回，整理尚未提交。</p>
          <Button
            type="button"
            variant="secondary"
            onClick={onReadSummary}
            disabled={summaryReading}
          >
            重新读取方案
          </Button>
        </StatusBanner>
      ) : (
        <OrganizeReanalysis
          phase={file.analysisPhase ?? "waiting"}
          detail={
            file.analysisPhase === "unknown" && readUnavailable
              ? "这次读取失败。原决定保留，分析是否受理仍待核对。"
              : file.analysisPhase == null ||
                  file.analysisPhase === "starting" ||
                  file.analysisPhase === "waiting"
                ? FILES_REANALYSIS_DETAIL
                : undefined
          }
          savedChoice={savedChoice}
        />
      )}
    </>
  );
}
