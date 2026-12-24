import type {
  MetadataSearchModel,
  TaskItemDecisionKind,
} from "../../../entities/operations/task-item-recovery";

/** Operator inputs for one live decision form, kept per exact TaskItem. */
export interface TaskItemDecisionDraft {
  /** The exact checkpoint/decision identity these inputs belong to. */
  readonly decisionKey: string;
  /**
   * True only while these inputs differ from the exact saved decision this
   * checkpoint already exposes. The manual-organize card uses it to protect
   * real unsaved work without pinning a close prompt for an untouched form,
   * a saved decision or a draft from a superseded checkpoint.
   */
  readonly dirty: boolean;
  readonly selectedChoice: string;
  readonly searchText: string;
  readonly correctedYear: string;
  readonly mediaType: string;
  readonly selectedProviderId: string;
  readonly keepSearchConditions?: boolean;
  readonly metadataResult: MetadataSearchModel | null;
  readonly conflictStrategy: string;
  readonly confirmOverwrite: boolean;
}

/** One primary per-file decision/analysis state for the dialog's own copy. */
export type TaskItemRecoveryDecisionStatus =
  | "decision_required"
  | "analysis_waiting"
  | "analysis_refused"
  | "analysis_unknown"
  | "analysis_read_pending";

/**
 * A saved decision that ended this exact item without a follow-up analysis.
 * The Files host shows this durable result on the original overview row; it is
 * never used to infer execution or a file effect.
 */
export interface TaskItemDecisionSettled {
  readonly status: "skipped" | "ignored";
}

export interface TaskItemRecoveryPanelProps {
  readonly taskId: string;
  readonly itemId: string;
  readonly runId: string;
  readonly active: boolean;
  /**
   * `full` is the Task Center panel. `decision` is the same typed decision and
   * analysis session rendered compactly inside the manual-organize card; it
   * deliberately hides the recovery-summary/execution sections so the card
   * keeps its single final confirmation.
   */
  readonly mode?: "full" | "decision";
  /**
   * The Files dialog's fixed footer action slot. In decision mode the one
   * legal save action is portaled there so the same submit handler,
   * validation and busy state stay authoritative while the body scrolls.
   */
  readonly actionBarTargetId?: string;
  /**
   * Called before this exact item's analysis continuation is sent. The Files
   * card captures the item facts that existed when the operator acted, so an
   * accepted response, an explicit refusal and a lost response all keep the
   * same pre-request read-back baseline.
   */
  readonly onAnalysisStarted?: (
    savedChoice?: string,
    kind?: TaskItemDecisionKind,
  ) => void;
  /** Called after this exact item's analysis continuation was accepted. */
  readonly onAnalysisRequested?: () => void;
  /** The response was rejected or unknown; expose the existing recovery action. */
  readonly onAnalysisFailed?: (unknown: boolean) => void;
  /**
   * Called before this exact item's decision or ignore command is sent. The
   * Files host captures the visible file and edit position here so a late
   * result can update that item without moving an operator who left.
   */
  readonly onDecisionStarted?: () => void;
  /**
   * Called after the exact decision response (or the same-item read-back of an
   * acknowledged ignore) proves this item ended as `skipped`/`ignored` with no
   * analysis to await. Nothing here is inferred from a page event.
   */
  readonly onDecisionSettled?: (result: TaskItemDecisionSettled) => void;
  /**
   * Decision-mode inputs keyed by the caller's exact TaskItem. The manual
   * organize card stores this draft outside the paged panel so moving to
   * another file and back keeps the operator's unsaved title/year/type and
   * search result. Task Center omits it and keeps the panel's local state.
   */
  readonly decisionDraft?: TaskItemDecisionDraft;
  readonly onDecisionDraftChange?: (draft: TaskItemDecisionDraft) => void;
  /**
   * Decision-mode hosts use this single state for their own nearby copy; it
   * never replaces the panel's own status/action or grants authority.
   */
  readonly onDecisionStatusChange?: (
    status: TaskItemRecoveryDecisionStatus,
  ) => void;
  /**
   * The Task Center file-evidence host owns the single unified technical
   * diagnostics entry for this exact item (entry/checkpoint facts included)
   * and its readable body already carries the outcome, target and basis
   * facts. With `hostedDiagnostics` the panel therefore hides its own
   * duplicate diagnostics shell, and when nothing is actually pending — no
   * four-type action, durable summary, lineage link, completed analysis
   * continuation or unresolved session feedback — it renders nothing at all
   * instead of a no-op conclusion. The recovery read still happens and the
   * session state stays intact; nested/standalone consumers keep their own
   * facts and diagnostics.
   */
  readonly hostedDiagnostics?: boolean;
  /** Whether the host's evidence already reports an actionable item. */
  readonly recoveryExpected?: boolean;
  readonly evidenceFile?: {
    readonly name: string;
    readonly sourceStorageId: string;
    readonly sourcePath: string;
    readonly position?: { readonly index: number; readonly total: number };
    readonly blockerKind: string | null;
  };
}
