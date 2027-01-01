import { useState, type ReactNode } from "react";
import type { OrganizeDiscoveryModel } from "../../../entities/operations/discovery";
import { Button } from "../../../shared/ui/Button";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import type { PreparationStatusView } from "./manual-organize-preparation-presentation";
import { REASON_LABELS, label } from "./organize-status-labels";

function PreparationText({
  text,
  note,
}: {
  readonly text: string;
  readonly note?: string;
}) {
  const value = text + (note ?? "");
  const [transition, setTransition] = useState({
    current: value,
    outgoing: "",
  });
  if (transition.current !== value) {
    setTransition({ current: value, outgoing: transition.current });
  }
  return (
    <span className="mf-organize-preparation-text">
      <span
        key={value}
        className="mf-organize-preparation-text-track"
        data-outgoing-text={transition.outgoing || undefined}
      >
        <span className="mf-organize-preparation-text-current">
          {text}
          {note ? (
            <span className="mf-organize-preparation-scope-note">{note}</span>
          ) : null}
        </span>
      </span>
    </span>
  );
}

/** The analysis request is reported where it was made. */
export function ManualOrganizePreparationNotice({
  notice,
  reading,
  onRead,
}: {
  readonly notice: {
    readonly kind: "success" | "warning" | "error";
    readonly text: string;
    readonly retryAnalysis: boolean;
  } | null;
  readonly reading: boolean;
  readonly onRead: () => void;
}) {
  return notice === null ? null : (
    <StatusBanner
      variant={
        notice.kind === "success"
          ? "success"
          : notice.kind === "warning"
            ? "warning"
            : "error"
      }
      title={notice.kind === "success" ? "分析请求已受理" : "分析请求未完成"}
    >
      <p role="status">{notice.text}</p>
      {notice.retryAnalysis ? (
        <div className="mf-actions">
          <Button
            type="button"
            variant="secondary"
            disabled={reading}
            onClick={onRead}
          >
            {reading ? "正在重新读取..." : "重新读取准备状态"}
          </Button>
        </div>
      ) : null}
    </StatusBanner>
  );
}

interface ManualOrganizePreparationProps {
  readonly mode: "progress" | "unavailable" | "ended";
  readonly statusView: PreparationStatusView | null;
  readonly preparationStep: 1 | 2 | null;
  readonly canProgress: boolean;
  readonly showRecovery: boolean;
  readonly slideText: boolean;
  readonly libraryName: string;
  readonly scope: {
    readonly originalRequest: boolean;
    readonly showingOriginalScope: boolean;
    readonly preparationScopeSummary: string;
    readonly submittingPaths: readonly string[];
    readonly selection: OrganizeDiscoveryModel["selection"] | undefined;
  };
  readonly preparationProgressText: string;
  readonly preparationExclusions: OrganizeDiscoveryModel["progress"]["reasons"];
  readonly analysis: {
    readonly pending: boolean;
    readonly requesting: boolean;
    readonly onRun: () => void;
  } | null;
  readonly notice: ReactNode;
  readonly failureDetails?: ReactNode;
  readonly onRetryPreparation: () => void;
  readonly onRetryHandoff?: () => void;
}

export function ManualOrganizePreparation({
  mode,
  statusView,
  preparationStep,
  canProgress,
  showRecovery,
  slideText,
  libraryName,
  scope,
  preparationProgressText,
  preparationExclusions,
  analysis,
  notice,
  failureDetails,
  onRetryPreparation,
  onRetryHandoff,
}: ManualOrganizePreparationProps) {
  if (mode === "unavailable") {
    return (
      <StatusBanner variant="error" title="无法读取准备状态">
        <p role="status">
          无法读取持久准备状态;没有重新提交任何整理申请,也没有修改文件。
          可重新读取,或关闭后由任务中心的对应任务继续。
        </p>
        <div className="mf-actions">
          <Button
            type="button"
            variant="secondary"
            onClick={onRetryPreparation}
          >
            重新读取准备状态
          </Button>
        </div>
      </StatusBanner>
    );
  }
  if (mode === "ended") {
    return (
      <StatusBanner variant="warning" title="本次整理工作已结束">
        <p>可在任务详情查看流程和文件结果。</p>
      </StatusBanner>
    );
  }

  const {
    showingOriginalScope,
    preparationScopeSummary,
    submittingPaths,
    selection: preparationSelection,
  } = scope;
  const preparationScopeDetailCount =
    preparationSelection === undefined
      ? submittingPaths.length
      : preparationSelection.scopes.length +
        preparationSelection.existing.length +
        preparationSelection.refused.length;

  return (
    <div
      className={
        "mf-organize-preparation mf-organize-files-preparation" +
        (showRecovery ? " mf-organize-preparation-recovery" : "")
      }
      data-slide-text={slideText ? "" : undefined}
    >
      {statusView !== null ? (
        <div
          className={[
            "mf-organize-preparation-state",
            statusView.tone === "amber"
              ? "mf-organize-preparation-state-warning"
              : statusView.tone === "red"
                ? "mf-organize-preparation-state-error"
                : "",
          ]
            .filter(Boolean)
            .join(" ")}
          role="status"
          aria-busy={statusView.busy || undefined}
        >
          {statusView.busy && canProgress ? (
            <span
              className="mf-organize-preparation-spinner"
              aria-hidden="true"
            />
          ) : (
            <span className="mf-organize-preparation-icon" aria-hidden="true">
              {statusView.icon ?? "!"}
            </span>
          )}
          <div className="mf-organize-preparation-caption">
            {preparationStep !== null ? (
              <p className="mf-organize-preparation-step">
                <PreparationText text={`第 ${preparationStep} 步，共 2 步`} />
              </p>
            ) : null}
            <h3 className="mf-organize-preparation-title">
              <PreparationText text={statusView.title} />
            </h3>
            <p className="mf-organize-preparation-copy">
              <PreparationText text={statusView.copy} />
            </p>
          </div>
        </div>
      ) : null}
      <dl className="mf-organize-preparation-facts">
        <div>
          <dt>来源资源库</dt>
          <dd>{libraryName}</dd>
        </div>
        <div>
          <dt>{showingOriginalScope ? "所选范围" : "受理范围"}</dt>
          <dd>
            <PreparationText
              text={preparationScopeSummary}
              note={
                preparationSelection && preparationSelection.refused.length > 0
                  ? ` · 未受理 ${preparationSelection.refused.length} 项`
                  : undefined
              }
            />
            {preparationScopeDetailCount > 0 ? (
              <details className="mf-organize-scope-details">
                <summary>
                  {scope.originalRequest
                    ? "查看原选择"
                    : showRecovery
                      ? "查看受理范围"
                      : `查看确切路径（${preparationScopeDetailCount} 项）`}
                </summary>
                <ul>
                  {preparationSelection === undefined ? (
                    submittingPaths.map((path) => (
                      <li key={`submitting:${path}`}>
                        所选 <span className="mf-exact-identity">{path}</span>
                      </li>
                    ))
                  ) : (
                    <>
                      {preparationSelection.scopes.map((scope) => (
                        <li key={`admitted:${scope.kind}:${scope.path}`}>
                          {scope.kind === "directory" ? "文件夹" : "文件"}{" "}
                          <span className="mf-exact-identity">
                            {scope.path}
                          </span>
                        </li>
                      ))}
                      {preparationSelection.existing.map((scope) => (
                        <li key={`existing:${scope.kind}:${scope.path}`}>
                          已由同一整理工作受理 ·{" "}
                          {scope.kind === "directory" ? "文件夹" : "文件"}{" "}
                          <span className="mf-exact-identity">
                            {scope.path}
                          </span>
                        </li>
                      ))}
                      {preparationSelection.refused.map((refused) => (
                        <li key={`refused:${refused.kind}:${refused.path}`}>
                          未受理 ·{" "}
                          {refused.kind === "directory" ? "文件夹" : "文件"}{" "}
                          <span className="mf-exact-identity">
                            {refused.path}
                          </span>
                          {" — "}
                          {label(REASON_LABELS, refused.reason)}
                          {refused.nextAction === ""
                            ? null
                            : `；${refused.nextAction}`}
                        </li>
                      ))}
                    </>
                  )}
                </ul>
              </details>
            ) : null}
          </dd>
        </div>
        <div>
          <dt>准备进度</dt>
          <dd>
            <PreparationText text={preparationProgressText} />
          </dd>
        </div>
      </dl>
      {onRetryHandoff !== undefined ? (
        <div className="mf-organize-preparation-note" role="status">
          <p>
            原计划摘要已读取，但无法确认同一准备和关联任务当前是否仍可继续；
            暂不进入复核，没有重新提交整理申请，也没有修改文件。
          </p>
          <p>重新读取同一准备，读取成功后即可继续核对原方案。</p>
          <div className="mf-actions">
            <Button type="button" variant="secondary" onClick={onRetryHandoff}>
              重新核对准备状态
            </Button>
          </div>
        </div>
      ) : null}
      {failureDetails}
      {preparationExclusions.length > 0 ? (
        <div className="mf-organize-preparation-note" role="status">
          <p>
            已排除{" "}
            {preparationExclusions.reduce(
              (total, item) => total + item.count,
              0,
            )}{" "}
            个条目：
            {preparationExclusions
              .map(
                (item) =>
                  `${label(REASON_LABELS, item.reason)} × ${item.count}`,
              )
              .join("、")}
            。
          </p>
          {canProgress ? (
            <p>未受影响的已受理条目会继续准备，无需重新提交。</p>
          ) : null}
        </div>
      ) : null}
      {preparationSelection !== undefined &&
      preparationSelection.refused.length > 0 ? (
        <div className="mf-organize-preparation-note" role="status">
          <p>
            未受理 {preparationSelection.refused.length}{" "}
            项；其余已受理的文件会继续准备，其方案可照常复核。
          </p>
          <p>展开「受理范围」可核对每项原因和下一步。</p>
        </div>
      ) : null}
      {analysis !== null ? (
        <div className="mf-organize-preparation-note" role="status">
          <p>
            后台当前没有继续生成方案；无需重新提交，可重新运行同一零变更分析。
          </p>
        </div>
      ) : null}
      {analysis !== null ? (
        <div className="mf-organize-preparation-action">
          <Button
            type="button"
            variant="secondary"
            disabled={analysis.pending}
            onClick={analysis.onRun}
          >
            {analysis.requesting ? "正在请求分析..." : "运行分析并生成计划摘要"}
          </Button>
          <span className="mf-dashboard-meta">
            只重新运行零变更分析;不执行任何整理。
          </span>
        </div>
      ) : null}
      {notice}
    </div>
  );
}

export function ManualOrganizeSourceReadFindings({
  labelText,
  progress,
  allowSubset = true,
}: {
  readonly labelText: string;
  readonly progress: OrganizeDiscoveryModel["progress"];
  readonly allowSubset?: boolean;
}) {
  return (
    <details className="mf-organize-overview-refused">
      <summary>
        {labelText} · {progress.errorEntries} 项
      </summary>
      {progress.findings
        .filter((finding) => finding.kind === "error")
        .map((finding) => (
          <p key={finding.path} className="mf-exact-identity">
            {finding.path} · {label(REASON_LABELS, finding.reason)}
          </p>
        ))}
      {allowSubset ? (
        <p>未能读取来源，该范围未进入计划。其余已核对的文件仍可确认。</p>
      ) : null}
    </details>
  );
}
