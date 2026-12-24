import type { ComponentProps, ReactNode } from "react";
import type { OrganizeDiscoveryModel } from "../../../entities/operations/discovery";
import type { ManualPreviewItemModel } from "../../../entities/operations/preview";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { FilesStatusCard } from "./FilesStatusCard";
import { ManualOrganizeRecordDetail } from "./ManualOrganizeFileRecord";
import { ManualOrganizeAnalysisReadback } from "./ManualOrganizeFileReview";
import { OrganizeHistoryReminder } from "./organize-summary";
import {
  PREPARATION_STATUS_LABELS,
  REASON_LABELS,
  label,
} from "./organize-status-labels";

interface ManualOrganizeDialogBodyProps {
  readonly step: "review" | "confirm";
  readonly items: readonly ManualPreviewItemModel[];
  readonly preparation: {
    readonly content: ReactNode;
    readonly notice: ReactNode;
    readonly status: OrganizeDiscoveryModel["status"] | undefined;
    readonly showingSubmission: boolean;
    readonly missing: boolean;
    readonly firstPlan: boolean;
    readonly running: boolean;
    readonly ended: boolean;
  };
  readonly plan: {
    readonly available: boolean;
    readonly confirming: boolean;
    readonly subsetActive: boolean;
    readonly subsetEntryPending: boolean;
    readonly subsetPending: boolean;
    readonly admittedSiblingCount: number;
  };
  readonly files: {
    readonly overview: ReactNode;
    readonly showOverview: boolean;
    readonly canShowPlanOverview: boolean;
    readonly settledOverview: boolean;
    readonly record:
      ComponentProps<typeof ManualOrganizeRecordDetail>["record"] | null;
    readonly reanalysis: boolean;
    readonly rangeReanalysisPending: boolean;
  };
  readonly analysisReadback: ComponentProps<
    typeof ManualOrganizeAnalysisReadback
  > | null;
  readonly review: ReactNode;
  readonly confirmation: ReactNode;
}

export function ManualOrganizeDialogBody({
  step,
  items,
  preparation,
  plan,
  files,
  analysisReadback,
  review,
  confirmation,
}: ManualOrganizeDialogBodyProps) {
  if (plan.confirming && plan.available) return confirmation;
  if (
    preparation.showingSubmission ||
    (!plan.subsetActive && analysisReadback === null && preparation.missing)
  ) {
    return preparation.content;
  }
  const record =
    files.record === null ? null : (
      <ManualOrganizeRecordDetail record={files.record} />
    );
  if (files.settledOverview)
    return record ?? (files.showOverview ? files.overview : review);
  if (preparation.ended) return preparation.content;
  if (record !== null) return record;
  if (analysisReadback !== null)
    return <ManualOrganizeAnalysisReadback {...analysisReadback} />;
  if (plan.subsetEntryPending && !preparation.firstPlan) {
    return (
      <FilesStatusCard
        tag="正在读取方案"
        title="正在读取已生成的方案"
        copy="正在核对同一任务中哪些文件仍未提交。"
        busy
      />
    );
  }
  if (preparation.firstPlan || !plan.available) return preparation.content;

  const showingOverview =
    files.canShowPlanOverview && files.showOverview && items.length > 0;
  return (
    <>
      {!files.rangeReanalysisPending && preparation.notice}
      {preparation.running &&
        !showingOverview &&
        !files.reanalysis &&
        !files.rangeReanalysisPending &&
        !plan.subsetPending && (
          <StatusBanner variant="info" title="正在重新分析,当前方案不可确认">
            <p role="status">
              {label(PREPARATION_STATUS_LABELS, preparation.status ?? "")};
              新的精确方案就绪前,下面的内容只供核对,不能确认执行。
              翻页与查看不会保存决定,也不会修改文件。
            </p>
          </StatusBanner>
        )}
      {plan.admittedSiblingCount > 0 && (
        <StatusBanner variant="info" title="已有受理的兄弟项">
          <p>
            本准备中已有 {plan.admittedSiblingCount}
            项被明确确认并进入执行;它们保留各自独立的进度与结果,不纳入本次确认,
            也不会被重放。
          </p>
        </StatusBanner>
      )}
      <OrganizeHistoryReminder items={items} />
      {showingOverview
        ? files.overview
        : step === "review"
          ? review
          : confirmation}
    </>
  );
}

export function ManualOrganizeSourceReadFindings({
  labelText,
  progress,
}: {
  readonly labelText: string;
  readonly progress: OrganizeDiscoveryModel["progress"];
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
      <p>未能读取来源，该范围未进入计划。其余已核对的文件仍可确认。</p>
    </details>
  );
}
