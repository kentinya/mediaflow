import type { ComponentProps } from "react";
import { Button } from "../../../shared/ui/Button";
import {
  ManualOrganizeConfirmFooter,
  ManualOrganizeRetainedFooter,
  ManualOrganizeSourceChangedFooter,
} from "./ManualOrganizeConfirmFooter";
import {
  ManualOrganizeContinuationReviewFooter,
  ManualOrganizeFilesReviewFooter,
  ManualOrganizePreparationFooter,
} from "./ManualOrganizeReviewFooter";

type ReviewFooter =
  | {
      readonly kind: "files";
      readonly props: ComponentProps<typeof ManualOrganizeFilesReviewFooter>;
    }
  | {
      readonly kind: "continuation";
      readonly props: Omit<
        ComponentProps<typeof ManualOrganizeContinuationReviewFooter>,
        "closeLocked" | "onClose" | "onReview" | "selectedCount"
      >;
    };

type ConfirmationFooter = Omit<
  ComponentProps<typeof ManualOrganizeConfirmFooter>,
  "filesHost"
>;
type PreparationRecovery = ComponentProps<
  typeof ManualOrganizePreparationFooter
>["recovery"];

interface ManualOrganizeDialogFooterProps {
  readonly filesHost: boolean;
  readonly onClose: () => void;
  readonly closeLocked: boolean;
  readonly preparation: {
    readonly only: boolean;
    readonly terminalFirstScreen: boolean;
    readonly ended: boolean;
    readonly recovery: PreparationRecovery;
  };
  readonly navigation: {
    readonly showOverview: boolean;
    readonly overviewReady: boolean;
    readonly hasSettlement: boolean;
    readonly settledOverview: boolean;
    readonly scopeSummary: string;
    readonly onOverview: () => void;
    readonly onReturnFromRecord: (() => void) | null;
    readonly onBatchReview: () => void;
    readonly onViewTask: (() => void) | null;
    readonly openingTaskDetail: boolean;
  };
  readonly batch: {
    readonly selectionCount: number;
    readonly reanalysisPending: boolean;
    readonly reviewDisabled: boolean;
    readonly confirmation: ConfirmationFooter;
    readonly retained: Omit<
      ComponentProps<typeof ManualOrganizeRetainedFooter>,
      "filesHost" | "onClose"
    > | null;
    readonly sourceChanged: Omit<
      ComponentProps<typeof ManualOrganizeSourceChangedFooter>,
      "filesHost"
    > | null;
  };
  readonly review: ReviewFooter | null;
}

export function ManualOrganizeDialogFooter({
  filesHost,
  onClose,
  closeLocked,
  preparation,
  navigation,
  batch,
  review,
}: ManualOrganizeDialogFooterProps) {
  if (batch.confirmation.submitting) {
    return (
      <ManualOrganizeConfirmFooter
        filesHost={filesHost}
        {...batch.confirmation}
      />
    );
  }
  if (preparation.recovery !== undefined) {
    return (
      <ManualOrganizePreparationFooter
        filesHost={filesHost}
        onClose={onClose}
        recovery={preparation.recovery}
      />
    );
  }
  if (preparation.terminalFirstScreen) {
    return (
      <ManualOrganizePreparationFooter
        filesHost={filesHost}
        onClose={onClose}
        closeLocked={closeLocked}
        terminal
      />
    );
  }
  if (preparation.ended && !navigation.settledOverview) {
    return (
      <>
        <span className="mf-modal-footer-spacer" />
        <Button type="button" variant="secondary" onClick={onClose}>
          {filesHost ? "返回文件页" : "关闭"}
        </Button>
        {filesHost && navigation.onViewTask !== null && (
          <Button
            type="button"
            disabled={navigation.openingTaskDetail}
            onClick={navigation.onViewTask}
          >
            查看任务结果
          </Button>
        )}
      </>
    );
  }
  if (navigation.hasSettlement) {
    return (
      <>
        {!navigation.showOverview && (
          <Button
            type="button"
            variant="secondary"
            onClick={navigation.onOverview}
          >
            返回整理概览
          </Button>
        )}
        <span className="mf-modal-footer-spacer" />
        <Button type="button" variant="secondary" onClick={onClose}>
          关闭
        </Button>
        {navigation.showOverview && navigation.onViewTask !== null && (
          <Button
            type="button"
            disabled={navigation.openingTaskDetail}
            onClick={navigation.onViewTask}
          >
            查看任务结果
          </Button>
        )}
      </>
    );
  }
  if (preparation.only) {
    return (
      <ManualOrganizePreparationFooter
        filesHost={filesHost}
        onClose={onClose}
        closeLocked={closeLocked}
      />
    );
  }
  if (navigation.overviewReady) {
    return (
      <>
        <span className="mf-dashboard-meta mf-organize-overview-scope">
          {navigation.scopeSummary}
        </span>
        <span className="mf-modal-footer-spacer" />
        <Button
          type="button"
          variant="secondary"
          disabled={closeLocked}
          onClick={onClose}
        >
          关闭
        </Button>
        <Button
          type="button"
          disabled={batch.reviewDisabled}
          onClick={navigation.onBatchReview}
        >
          {batch.retained === null
            ? `整批复核 · ${batch.reanalysisPending ? 0 : batch.selectionCount} 项`
            : "整批复核 · 核对原批次"}
        </Button>
      </>
    );
  }
  if (navigation.onReturnFromRecord !== null) {
    return (
      <Button
        type="button"
        className="mf-organize-return-overview"
        variant="secondary"
        onClick={navigation.onReturnFromRecord}
      >
        {filesHost ? "返回整理概览" : "返回整批复核"}
      </Button>
    );
  }
  if (review?.kind === "files")
    return <ManualOrganizeFilesReviewFooter {...review.props} />;
  if (review?.kind === "continuation") {
    return (
      <ManualOrganizeContinuationReviewFooter
        {...review.props}
        selectedCount={batch.selectionCount}
        closeLocked={closeLocked}
        onClose={onClose}
        onReview={navigation.onBatchReview}
      />
    );
  }
  if (batch.retained !== null)
    return (
      <ManualOrganizeRetainedFooter
        filesHost={filesHost}
        onClose={onClose}
        {...batch.retained}
      />
    );
  if (batch.sourceChanged !== null)
    return (
      <ManualOrganizeSourceChangedFooter
        filesHost={filesHost}
        {...batch.sourceChanged}
      />
    );
  return (
    <ManualOrganizeConfirmFooter
      filesHost={filesHost}
      {...batch.confirmation}
    />
  );
}
