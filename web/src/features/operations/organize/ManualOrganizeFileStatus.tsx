import type { ReactElement } from "react";
import type { ManualPreviewItemModel } from "../../../entities/operations/preview";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { describeHistoryStep, displayEnum } from "./organize-summary";

interface ManualOrganizeFileStatusProps {
  readonly item: ManualPreviewItemModel;
  readonly filesHost: boolean;
  readonly filesReanalysisView: boolean;
  readonly settledDecision: {
    readonly status: "skipped" | "ignored";
    readonly reason: string;
  } | null;
  readonly metadataFailure: {
    readonly reason: string;
    readonly nextStep: string;
  } | null;
  readonly recoveryPanel: ReactElement | null;
}

/** The known destination-conflict kinds, in the operator's own words. */
function conflictTypeLabel(value: string | null): string {
  const labels: Readonly<Record<string, string>> = {
    DESTINATION_EXISTS: "目标已有文件",
    TARGET_COLLISION: "目标与另一整理目标冲突",
    DUPLICATE_MEDIA: "目标已有相同媒体",
    INVALID_DESTINATION: "目标路径不可用",
    UNKNOWN: "未知冲突",
  };
  if (value === null || value === "") return "未知冲突";
  return labels[value.toUpperCase()] ?? displayEnum(value);
}

export function ManualOrganizeFileStatus({
  item,
  filesHost,
  filesReanalysisView,
  settledDecision,
  metadataFailure,
  recoveryPanel,
}: ManualOrganizeFileStatusProps) {
  if (
    settledDecision === null &&
    item.conflicts.length === 0 &&
    item.failure === null &&
    metadataFailure === null &&
    item.history === null &&
    item.warnings.length === 0 &&
    recoveryPanel === null
  ) {
    return null;
  }

  /**
   * The Files journey owns the approved file → problem → options body: the
   * decision card is the whole primary content and the footer carries the
   * action. The in-place Task Center continuation keeps its Slice53 body.
   */
  const filesDecisionLayout = filesHost && recoveryPanel !== null;
  const firstConflict = item.conflicts[0] ?? null;

  return (
    <section
      className={
        filesDecisionLayout
          ? "mf-organize-section mf-organize-section-plain"
          : "mf-organize-section mf-organize-section-primary"
      }
      aria-label="当前状态"
    >
      {filesDecisionLayout ? null : (
        <div className="mf-organize-section-head">
          <h4>当前状态</h4>
          <span className="mf-organize-section-note">
            {settledDecision !== null
              ? "已读取该文件的决定结果"
              : item.conflicts.length > 0
                ? "需要当前文件的冲突决定"
                : metadataFailure !== null
                  ? "元数据阶段技术失败"
                  : "已记录的核对信息"}
          </span>
        </div>
      )}
      {settledDecision !== null ? (
        <StatusBanner
          variant="info"
          title={
            settledDecision.status === "skipped"
              ? "此文件已跳过"
              : "此文件已忽略"
          }
        >
          <p role="status">{settledDecision.reason}</p>
        </StatusBanner>
      ) : item.conflicts.length > 0 && !filesDecisionLayout ? (
        <>
          <p role="status" className="mf-organize-problem-line">
            <strong>
              {item.conflicts
                .map((value) => conflictTypeLabel(value.type))
                .join("、")}
            </strong>
            ：来源{" "}
            <span className="mf-exact-identity">
              {item.sourceStorageId ?? "—"}:
              {firstConflict?.source ?? item.sourcePath ?? "—"}
            </span>{" "}
            的目标{" "}
            <span className="mf-exact-identity">
              {item.targetStorageId ?? "—"}:
              {firstConflict?.destination ??
                item.targetPath ??
                item.destination?.storageRelativePath ??
                "—"}
            </span>{" "}
            已存在。
          </p>
          <p className="mf-organize-section-note">
            当前文件在冲突决定被保存并由真实分析取代前不能纳入确认；
            这里不会自动覆盖、跳过或移动任何文件。
          </p>
        </>
      ) : metadataFailure !== null ? (
        <StatusBanner variant="warning" title="元数据服务查询失败">
          <p role="status">{metadataFailure.reason}</p>
          <p className="mf-dashboard-meta">
            已知影响：当前文件未生成可确认方案，不能纳入本次整理；其他文件仍按各自事实独立核对。
          </p>
          <p className="mf-dashboard-meta">
            下一步：
            {metadataFailure.nextStep}
          </p>
        </StatusBanner>
      ) : item.failure !== null && recoveryPanel === null ? (
        <StatusBanner variant="error" title="条目未就绪">
          <p>{item.failure.message}</p>
          <p className="mf-dashboard-meta">{item.failure.nextAction}</p>
        </StatusBanner>
      ) : null}
      {recoveryPanel !== null ? (
        recoveryPanel
      ) : item.conflicts.length > 0 ? (
        <StatusBanner variant="error" title="无法打开当前文件的冲突决定">
          <p role="status">
            尚未证明当前文件与本整理任务的审核条目关联；没有保存决定，
            也没有修改任何文件。请重新读取当前摘要，或关闭后从任务中心
            对应任务的冲突处理入口核对同一文件。
          </p>
        </StatusBanner>
      ) : null}
      {!filesReanalysisView && item.warnings.length > 0 ? (
        <p className="mf-organize-section-note">
          提示：{item.warnings.join("；")}
        </p>
      ) : null}
      {!filesReanalysisView && item.history !== null ? (
        <StatusBanner variant="warning" title="上次整理记录（同一文件版本）">
          <p>
            {item.history.status === "partial"
              ? "上次整理部分成功"
              : "上次整理失败"}
            {item.history.uncertainEffects.length > 0
              ? ` · 未确认效果:${item.history.uncertainEffects
                  .map(describeHistoryStep)
                  .join("、")}(未知≠已核验)`
              : ""}
          </p>
          <p>{item.history.warning}</p>
        </StatusBanner>
      ) : null}
    </section>
  );
}
