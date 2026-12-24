import { useMutation, type UseQueryResult } from "@tanstack/react-query";
import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type RefObject,
} from "react";
import type { OrganizeDiscoveryModel } from "../../../entities/operations/discovery";
import type { OrganizeIntentModel } from "../../../entities/operations/organize";
import type { ManualPreviewItemModel } from "../../../entities/operations/preview";
import {
  requestOrganizeDiscoveryAnalysis,
  type OrganizeDiscoveryReadResult,
} from "../../../shared/api/files-organize-api";
import {
  updateOrganizeChoice,
  type OrganizeIntentRead,
} from "../../../shared/api/organize-api";
import { metadataKey } from "./manual-organize-review-text";

export interface FileDraft {
  readonly recognitionTypeId: string;
  readonly metadataKey: string;
}

export interface SaveNotice {
  readonly kind: "success" | "warning" | "error";
  readonly text: string;
  /** A saved choice whose analysis may simply be retried, without saving again. */
  readonly retryAnalysis: boolean;
  readonly acceptedAnalysis?: {
    readonly previewId: string | null;
    readonly savedChoice: string | null;
  };
}

/**
 * The exact per-file decision response a host is waiting for. The baseline
 * signature and preview identity are captured when analysis is accepted, so
 * only a different read-back for this same item may complete it. The Files
 * host returns to its overview; the in-place Task Center host resolves the
 * result on the same file it acted on.
 */
export interface DecisionReturn {
  readonly itemId: string;
  readonly filename: string;
  readonly source: string;
  readonly pageLabel: string;
  readonly pagePosition: number;
  readonly pageItemIds: readonly string[];
  readonly analysisPhase?:
    "starting" | "checking" | "waiting" | "refused" | "unknown" | null;
  readonly savedChoice?: string;
  readonly previewId: string;
  readonly signature: string;
  readonly problem: string | null;
  readonly displayProblem: string | null;
  readonly draftRevision: number;
}
interface ManualOrganizeCorrectionOptions {
  readonly token: string | null;
  readonly filesHost: boolean;
  readonly preparation: OrganizeDiscoveryModel | undefined;
  readonly intent: OrganizeIntentModel | undefined;
  readonly items: readonly ManualPreviewItemModel[];
  readonly hasRetainedConfirmation: boolean;
  readonly preparationQuery: Pick<
    UseQueryResult<OrganizeDiscoveryReadResult>,
    "refetch"
  >;
  readonly intentQuery: Pick<UseQueryResult<OrganizeIntentRead>, "refetch">;
  readonly setResult: (result: string | null) => void;
  readonly clearRangeReanalysis: () => void;
  readonly clearOverviewNotice: () => void;
  readonly decisionBaselineFor: (
    item: ManualPreviewItemModel,
  ) => DecisionReturn | null;
  readonly setFilesDecisionReturn: Dispatch<
    SetStateAction<DecisionReturn | null>
  >;
  readonly setContinuationDecisionReturn: Dispatch<
    SetStateAction<DecisionReturn | null>
  >;
  readonly continuationDecisionBaselineRef: RefObject<DecisionReturn | null>;
  readonly resolvedContinuationBaselineRef: RefObject<DecisionReturn | null>;
}

export function useManualOrganizeCorrection({
  token,
  filesHost,
  preparation,
  intent,
  items,
  hasRetainedConfirmation,
  preparationQuery,
  intentQuery,
  setResult,
  clearRangeReanalysis,
  clearOverviewNotice,
  decisionBaselineFor,
  setFilesDecisionReturn,
  setContinuationDecisionReturn,
  continuationDecisionBaselineRef,
  resolvedContinuationBaselineRef,
}: ManualOrganizeCorrectionOptions) {
  const [drafts, setDrafts] = useState<Readonly<Record<string, FileDraft>>>({});
  const [notices, setNotices] = useState<Readonly<Record<string, SaveNotice>>>(
    {},
  );
  /**
   * The preparation's own analysis action has no TaskItem: its in-flight,
   * accepted or rejected fact belongs to this one durable preparation, never
   * to an invented empty item or a confirmation page that cannot be reached.
   */
  const [preparationNotice, setPreparationNotice] = useState<SaveNotice | null>(
    null,
  );
  const [filesCorrectionRequest, setFilesCorrectionRequest] = useState<{
    readonly itemId: string;
    readonly savedChoice: string | null;
  } | null>(null);
  /**
   * The exact same-preparation reconciliation of an unknown per-file analysis
   * response. `reading` keeps the saved choice and the submit control locked;
   * `awaiting` means the read proved admission and the next plan is pending;
   * `unreadable` keeps the lock and offers only another read of this
   * preparation, never a second analysis request.
   */
  interface AnalysisReadback {
    readonly itemId: string;
    readonly filename: string;
    readonly previewId: string | null;
    readonly preparationVersion: number;
    readonly preparationStatus: string;
    readonly phase: "reading" | "awaiting" | "unreadable";
  }
  const [analysisReadback, setAnalysisReadback] =
    useState<AnalysisReadback | null>(null);
  const analysisReadbackVersion = useRef(0);
  const clearAnalysisReadback = useCallback(() => {
    analysisReadbackVersion.current += 1;
    setAnalysisReadback(null);
  }, []);
  type AnalysisReadOutcome = "accepted" | "refused" | "unreadable" | "stale";
  /**
   * Read this exact preparation once and decide what its durable facts prove
   * about the analysis request whose response was lost. A still-running
   * analysis, a linked new plan or a version change proves admission. An
   * unchanged completed preparation is an explicit non-admission. Anything
   * else is unread, so the original submit stays locked.
   */
  const readAnalysisOutcome = async (baseline: {
    readonly itemId: string;
    readonly filename: string;
    readonly previewId: string | null;
    readonly preparationVersion: number;
    readonly preparationStatus: string;
  }): Promise<AnalysisReadOutcome> => {
    const readVersion = analysisReadbackVersion.current + 1;
    analysisReadbackVersion.current = readVersion;
    setAnalysisReadback({ ...baseline, phase: "reading" });
    const [preparationRead] = await Promise.all([
      preparationQuery.refetch({ cancelRefetch: false }),
      intentQuery.refetch({ cancelRefetch: false }),
    ]);
    if (analysisReadbackVersion.current !== readVersion) return "stale";
    const latest =
      preparationRead.data?.ok === true
        ? preparationRead.data.model
        : undefined;
    if (latest === undefined) return "unreadable";
    const analysisActive = [
      "queued",
      "running",
      "waiting_stability",
      "analyzing",
    ].includes(latest.status);
    if (
      analysisActive ||
      latest.previewId !== baseline.previewId ||
      latest.version !== baseline.preparationVersion
    ) {
      return "accepted";
    }
    if (latest.status === baseline.preparationStatus) return "refused";
    return "unreadable";
  };

  const applyAnalysisOutcome = (
    baseline: {
      readonly itemId: string;
      readonly filename: string;
      readonly previewId: string | null;
      readonly preparationVersion: number;
      readonly preparationStatus: string;
    },
    outcome: Exclude<AnalysisReadOutcome, "stale">,
  ) => {
    if (outcome === "accepted") {
      const resolved = resolvedContinuationBaselineRef.current;
      if (
        !filesHost &&
        resolved !== null &&
        resolved.itemId === baseline.itemId &&
        resolved.previewId === baseline.previewId
      ) {
        // The in-place result for this exact baseline is already stated; the
        // late admission proof must not replace it with a wait.
        return;
      }
      if (filesHost) {
        setFilesDecisionReturn((previous) =>
          previous?.itemId === baseline.itemId
            ? { ...previous, analysisPhase: "waiting" }
            : previous,
        );
      }
      setAnalysisReadback({ ...baseline, phase: "awaiting" });
      setNotices((previous) => ({
        ...previous,
        [baseline.itemId]: {
          kind: "success",
          text: filesHost
            ? `选择已保存；已读取同一准备，本次分析已受理。正在等待新的零变更方案，方案就绪后会自动回到概览。`
            : `选择已保存；已读取同一准备，本次分析已受理。正在等待新的零变更方案；方案就绪后会在当前文件显示新的可核对结果。`,
          retryAnalysis: false,
        },
      }));
      return;
    }
    setAnalysisReadback(
      outcome === "unreadable" ? { ...baseline, phase: "unreadable" } : null,
    );
    if (filesHost) {
      setFilesDecisionReturn((previous) =>
        previous?.itemId === baseline.itemId
          ? {
              ...previous,
              analysisPhase: outcome === "refused" ? "refused" : "unknown",
            }
          : previous,
      );
    }
    if (!filesHost && outcome === "refused") {
      // An explicit non-admission leaves no result to read back in place; the
      // next explicit action arms its own baseline.
      setContinuationDecisionReturn(null);
    }
    setNotices((previous) => ({
      ...previous,
      [baseline.itemId]: {
        kind: "warning",
        text:
          outcome === "refused"
            ? "选择已保存；已读取同一准备，本次分析明确未受理。可再次点击“保存并重新分析”只补做分析（不会重复保存）。"
            : "选择已保存；暂时无法确认本次分析是否受理。已保持请求锁定；请重新读取同一准备后再继续，不会自动重发分析。",
        retryAnalysis: outcome === "refused",
      },
    }));
  };

  const retryAnalysisReadback = async () => {
    const current = analysisReadback;
    if (current === null) return;
    const prepared = {
      itemId: current.itemId,
      filename: current.filename,
      previewId: current.previewId,
      preparationVersion: current.preparationVersion,
      preparationStatus: current.preparationStatus,
    };
    setFilesDecisionReturn((previous) =>
      previous?.itemId === prepared.itemId
        ? { ...previous, analysisPhase: "checking" }
        : previous,
    );
    const outcome = await readAnalysisOutcome(prepared);
    if (outcome === "stale") return;
    applyAnalysisOutcome(prepared, outcome);
  };

  // ---- mutations -----------------------------------------------------
  /**
   * One explicit `保存并重新分析` action: the legal decision is saved first
   * (durable, zero media mutation), then the existing shared analysis stage is
   * requested. A failure names exactly which stage failed and what remains.
   */
  const saveMutation = useMutation({
    mutationFn: async (options: {
      readonly itemId: string;
      readonly onlyAnalysis: boolean;
    }): Promise<{
      readonly saved: boolean;
      readonly analyzed: boolean;
      readonly savedChoice?: string | null;
      readonly analysisFailure?: {
        readonly code: string;
        readonly nextAction: string | null;
        readonly status: number;
      };
      /** The exact preparation/item facts this request started from. */
      readonly analysisBaseline: {
        readonly itemId: string;
        readonly filename: string;
        readonly previewId: string | null;
        readonly preparationVersion: number;
        readonly preparationStatus: string;
      } | null;
    }> => {
      if (preparation === undefined) throw { stage: "save", code: "not_ready" };
      const item = intent?.items.find((row) => row.itemId === options.itemId);
      const previewItem = items.find((row) => row.itemId === options.itemId);
      const analysisBaseline =
        options.itemId === ""
          ? null
          : {
              itemId: options.itemId,
              filename: previewItem?.sourceFilename ?? options.itemId,
              previewId: preparation.previewId,
              preparationVersion: preparation.version,
              preparationStatus: preparation.status,
            };
      let savedChoice: string | null = null;
      if (!options.onlyAnalysis) {
        if (item === undefined || intent === undefined) {
          throw { stage: "save", code: "item_unavailable" };
        }
        const draft = drafts[options.itemId];
        const recognitionTypeId =
          draft?.recognitionTypeId ?? item.choice.recognitionTypeId ?? "";
        const recognitionOption = intent.options.recognitionTypes.find(
          (value) => value.id === recognitionTypeId,
        );
        if (
          recognitionOption === undefined ||
          !recognitionOption.enabled ||
          recognitionOption.namingPolicyId === null ||
          recognitionOption.classificationPolicyId === null ||
          recognitionOption.organizePolicyId === null
        ) {
          throw { stage: "save", code: "missing_policy_mapping" };
        }
        const draftMetadata =
          draft === undefined || draft.metadataKey === ""
            ? undefined
            : item.allowedMetadataIdentities.find(
                (value) => metadataKey(value) === draft.metadataKey,
              );
        if (
          draft !== undefined &&
          draft.metadataKey !== "" &&
          draftMetadata === undefined
        ) {
          throw { stage: "save", code: "invalid_metadata_identity" };
        }
        // Changing only the RecognitionType leaves the saved identity in
        // place; an empty selection is not an invented identity to reject.
        const metadata =
          draftMetadata === undefined ? item.choice.metadata : draftMetadata;
        savedChoice = draftMetadata?.title
          ? [draftMetadata.title, draftMetadata.year]
              .filter(Boolean)
              .join(" · ")
          : recognitionOption.name;
        const saved = await updateOrganizeChoice(token, {
          intentId: intent.intentId,
          itemId: options.itemId,
          expectedVersion: intent.version,
          expectedItemVersion: item.version,
          recognitionTypeId,
          namingPolicyId: recognitionOption.namingPolicyId,
          classificationPolicyId: recognitionOption.classificationPolicyId,
          organizePolicyId: recognitionOption.organizePolicyId,
          ...(metadata === null || metadata === undefined ? {} : { metadata }),
        });
        if (!saved.ok) throw { stage: "save", code: saved.code };
      }
      if (filesHost && options.itemId !== "") {
        setFilesCorrectionRequest({ itemId: options.itemId, savedChoice });
        setFilesDecisionReturn((previous) =>
          previous?.itemId === options.itemId
            ? {
                ...previous,
                analysisPhase: "starting",
                savedChoice: savedChoice ?? previous.savedChoice,
              }
            : previous,
        );
      }
      const analyzed = await requestOrganizeDiscoveryAnalysis(token, {
        discoveryId: preparation.discoveryId,
        expectedVersion: preparation.version,
      });
      if (!analyzed.ok) {
        return {
          saved: !options.onlyAnalysis,
          analyzed: false,
          analysisFailure: {
            code: analyzed.code,
            nextAction: analyzed.nextAction,
            status: analyzed.status,
          },
          analysisBaseline,
          savedChoice,
        };
      }
      if (
        analysisBaseline !== null &&
        hasRetainedConfirmation &&
        analyzed.model.status === preparation.status &&
        analyzed.model.version === preparation.version &&
        analyzed.model.previewId === preparation.previewId
      ) {
        // The engine may still own the earlier submitted subset. An unchanged
        // 200 is a read of that work, not proof of a new analysis admission.
        return {
          saved: true,
          analyzed: false,
          analysisFailure: {
            code: "analysis_not_admitted",
            nextAction: null,
            status: 409,
          },
          analysisBaseline,
          savedChoice,
        };
      }
      return { saved: true, analyzed: true, analysisBaseline, savedChoice };
    },
    retry: false,
    onMutate: (variables) => {
      setResult(null);
      setFilesDecisionReturn(null);
      clearOverviewNotice();
      // The pre-action baseline belongs to this exact item and the file facts
      // the operator can see now. Capturing it before the request is what
      // makes an accepted response and a lost response complete the same way
      // in whichever host made the request.
      if (variables.itemId !== "") {
        const item = items.find((value) => value.itemId === variables.itemId);
        const baseline = item === undefined ? null : decisionBaselineFor(item);
        if (filesHost) {
          if (baseline !== null) setFilesDecisionReturn(baseline);
        } else {
          // The in-place host arms the same baseline only for an unknown
          // analysis result; its ordinary success keeps Base presentation.
          continuationDecisionBaselineRef.current = baseline;
        }
      }
      // A fresh explicit action supersedes the last preparation-level
      // request fact; the refetch (or rejection) below reports this one.
      setPreparationNotice(null);
    },
    onSuccess: async (value, variables) => {
      setFilesCorrectionRequest(null);
      if (filesHost) {
        setFilesDecisionReturn((previous) =>
          previous?.itemId === variables.itemId
            ? {
                ...previous,
                analysisPhase: value.analyzed
                  ? "waiting"
                  : value.analysisBaseline !== null && value.analysisFailure
                    ? "checking"
                    : null,
                savedChoice: value.savedChoice ?? previous.savedChoice,
              }
            : previous,
        );
      }
      if (variables.onlyAnalysis && variables.itemId === "") {
        if (value.analyzed) {
          setPreparationNotice({
            kind: "success",
            text: "分析请求已受理;零变更分析正在运行,新的精确方案就绪后会在本弹窗自动显示。查看与保存不会修改任何文件。",
            retryAnalysis: false,
          });
          void preparationQuery.refetch();
          void intentQuery.refetch();
          return;
        }
        const failure = value.analysisFailure;
        clearRangeReanalysis();
        setPreparationNotice({
          kind: "error",
          text: `分析请求未获受理(${failure?.code ?? "analysis_rejected"});没有执行任何整理,已保存的选择保持不变。${
            failure?.nextAction ?? "请重新读取同一准备,按当前状态继续。"
          }`,
          retryAnalysis: true,
        });
        // The refusal may mean this page's version is already superseded by
        // the plan the Worker just linked.  Re-read the same preparation; a
        // current summary replaces the stale walk view instead of asking the
        // operator to submit the same analysis again.
        void preparationQuery.refetch();
        void intentQuery.refetch();
        return;
      }
      const baseline = value.analysisBaseline;
      const analysisFailure = value.analysisFailure;
      if (
        !value.analyzed &&
        baseline !== null &&
        analysisFailure !== undefined
      ) {
        // The saved choice is durable, but a lost or unreadable analysis
        // response is not admission proof. Keep this file and its saved
        // selection; the same preparation read below is the only authority
        // that can prove acceptance or an explicit non-admission.
        if (!variables.onlyAnalysis) {
          setDrafts((previous) => {
            const next = { ...previous };
            delete next[variables.itemId];
            return next;
          });
        }
        setAnalysisReadback({ ...baseline, phase: "reading" });
        if (!filesHost) {
          const armed = continuationDecisionBaselineRef.current;
          continuationDecisionBaselineRef.current = null;
          setContinuationDecisionReturn(armed);
        }
        setNotices((previous) => ({
          ...previous,
          [variables.itemId]: {
            kind: "warning",
            text: `选择已保存；分析结果未确认(${analysisFailure.code})，正在核对同一准备是否已受理…`,
            retryAnalysis: false,
          },
        }));
        const outcome = await readAnalysisOutcome(baseline);
        if (outcome === "stale") return;
        applyAnalysisOutcome(baseline, outcome);
        return;
      }
      if (variables.onlyAnalysis) {
        if (value.analyzed) {
          setNotices((previous) => ({
            ...previous,
            [variables.itemId]: {
              kind: "success",
              text: "已请求重新分析;新的精确方案就绪后会自动显示。",
              retryAnalysis: false,
              acceptedAnalysis: {
                previewId: baseline?.previewId ?? null,
                savedChoice:
                  value.savedChoice ??
                  previous[variables.itemId]?.acceptedAnalysis?.savedChoice ??
                  null,
              },
            },
          }));
          void preparationQuery.refetch();
          void intentQuery.refetch();
          return;
        }
        const failure = value.analysisFailure;
        setNotices((previous) => ({
          ...previous,
          [variables.itemId]: {
            kind: "warning",
            text: `重新分析暂未完成${failure ? `(${failure.code})` : ""};尚未获得可确认的新摘要;没有重复保存,也没有执行任何整理。可再次点击“保存并重新分析”只补做分析（不会重复保存）。`,
            retryAnalysis: true,
          },
        }));
        // An unknown or refused answer may coincide with a plan the Worker
        // already linked; re-read the same preparation so only its own newer
        // plan can prove this analysis and return the item to the overview.
        void preparationQuery.refetch();
        void intentQuery.refetch();
        return;
      }
      // The decision is durable now: the local draft is replaced by the saved
      // choice, so a repeated action never saves the same decision twice.
      setDrafts((previous) => {
        const next = { ...previous };
        delete next[variables.itemId];
        return next;
      });
      void intentQuery.refetch();
      if (value.analyzed) {
        setNotices((previous) => ({
          ...previous,
          [variables.itemId]: {
            kind: "success",
            text: "选择已保存,正在按固定配置重新分析;保存不会执行任何整理。",
            retryAnalysis: false,
            acceptedAnalysis: {
              previewId: baseline?.previewId ?? null,
              savedChoice:
                value.savedChoice ??
                previous[variables.itemId]?.acceptedAnalysis?.savedChoice ??
                null,
            },
          },
        }));
        void preparationQuery.refetch();
      } else {
        setNotices((previous) => ({
          ...previous,
          [variables.itemId]: {
            kind: "warning",
            text: "候选选择已保存,但重新分析暂未完成:尚未获得可确认的新摘要,没有执行任何整理。可再次点击“保存并重新分析”只补做分析（不会重复保存）。",
            retryAnalysis: true,
          },
        }));
        // An unknown or refused answer may still have been accepted; the same
        // preparation is re-read so only its own new plan can complete the
        // return.
        void preparationQuery.refetch();
      }
    },
    onError: (error, variables) => {
      setFilesCorrectionRequest(null);
      if (filesHost) setFilesDecisionReturn(null);
      const stage = isSaveStageError(error) ? error.stage : "save";
      const code = isSaveStageError(error) ? error.code : "unknown";
      const message =
        stage === "save"
          ? `选择未保存(${code}),分析未请求;文件未被修改。请检查选择后重试。`
          : `分析请求未完成(${code});没有执行任何整理,已保存的选择保持不变。`;
      if (variables.onlyAnalysis && variables.itemId === "") {
        clearRangeReanalysis();
        setPreparationNotice({
          kind: "error",
          text: message,
          retryAnalysis: true,
        });
        void preparationQuery.refetch();
        return;
      }
      // The current file owns this failure: name the stage, the durable state
      // and the safe next action next to the control the operator just used.
      setNotices((previous) => ({
        ...previous,
        [variables.itemId]: {
          kind: "error",
          text: message,
          retryAnalysis: stage === "analysis",
        },
      }));
    },
  });

  return {
    drafts,
    setDrafts,
    notices,
    setNotices,
    preparationNotice,
    setPreparationNotice,
    filesCorrectionRequest,
    analysisReadback,
    clearAnalysisReadback,
    retryAnalysisReadback,
    saveMutation,
  };
}

function isSaveStageError(
  value: unknown,
): value is { stage: "save" | "analysis"; code: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "stage" in value &&
    "code" in value
  );
}
