/**
 * Editable saved-definition Copy card.
 *
 * The backend's copy candidate supplies the source values, fresh identity,
 * disabled state and exact Active revision in one read. This card shares the
 * ordinary definition fields and validators with create/edit, but its single
 * Save calls the compatible checked Copy command with the actual edited
 * candidate. A lost response stays tied to the same principal/source/revision
 * and generated candidate ID for read-only reconciliation.
 */

import { readOpeningCard } from "../../../shared/ui/card-opening-read";
import { rememberDirectCard } from "../../../shared/navigation/direct-card";
import { useSilentOpeningEscape } from "../../../shared/ui/opening-escape";
import {
  automationOpeningFailureDetail,
  automationOpeningUnauthorized,
  useAutomationQueryOpening,
  useAutomationUnauthorizedRecovery,
} from "./automation-opening";
import { CardOpeningSurface } from "../../../shared/ui/CardOpening";
import {
  COMMAND_TIMEOUT_MESSAGE,
  readAutomationCopy,
  startAutomationSaveSubmission,
  type AutomationSaveOutcome,
} from "./automation-receipt";
import { useNotificationFormSignIn } from "../../../shared/auth/form-sign-in";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthToken } from "../../../shared/api/auth-context";
import {
  automationRejectionResult,
  copyAutomationDefinitionFocused,
  fetchAutomationCopyCandidate,
  fetchAutomationFormAuthority,
} from "../../../shared/api/automation-api";
import type {
  AutomationCopyCandidateModel,
  AutomationCopyIntentModel,
  AutomationDefinitionFormAuthorityModel,
  AutomationPublicationModel,
} from "../../../entities/operations/automation-lifecycle";
import {
  normalizeAutomationDefinitionDocument,
  type AutomationDefinitionDocumentModel,
} from "../../../entities/operations/automation";
import { Button } from "../../../shared/ui/Button";
import { ScrollRegion } from "../../../shared/ui/scroll-area";
import { usePrincipalIdentity } from "../principal-identity-query";
import {
  AutomationCardShell,
  useAutomationCardExit,
} from "./automation-card-shell";
import { FormDiscardConfirmation } from "../../../shared/ui/form-exit";
import { AutomationDefinitionFormFields } from "./AutomationDefinitionFormFields";
import {
  AUTOMATION_REVIEW_COPY,
  AutomationFormMessage,
  type AutomationReviewState,
} from "./automation-form-message";
import {
  buildCreateCandidate,
  browserTimeZone,
  editFormFromDefinition,
  sameAutomationDraft,
  scheduleKindPatch,
  validateCreateForm,
  type AutomationCreateForm,
  type CreateScheduleKind,
} from "./automation-create-form";
import { automationListQueryKey } from "./automation-query";
import {
  beginCopyIntent,
  clearCopyIntent,
  newCopyRequestId,
  readCopySession,
  type PendingCopyIntent,
} from "./automation-copy-session";
import {
  readAutomationFormDraft,
  restoreAutomationFormDraft,
  writeAutomationFormDraft,
} from "./automation-form-draft";
import { authStore } from "../../../shared/api/auth-store";

type CopyCommandError =
  | { readonly kind: "unavailable"; readonly reason: string }
  | {
      readonly kind: "rejected";
      readonly reason: string;
      readonly next: string;
      /** The source may still be current; one read-only review is required. */
      readonly review?: boolean;
    };

function sameActive(
  candidate: AutomationCopyCandidateModel | null,
  authority: AutomationDefinitionFormAuthorityModel | null,
): boolean {
  if (candidate === null || authority === null) return false;
  return (
    candidate.active.revisionId === authority.active.revisionId &&
    candidate.active.revisionSequence === authority.active.revisionSequence &&
    candidate.active.digest === authority.active.digest
  );
}

function rejectedCopy(status: number, code: string | null): CopyCommandError {
  if (status === 401) {
    return {
      kind: "rejected",
      reason: "登录身份已失效，本次复制未提交。",
      next: "重新连接并确认当前任务后，再打开复制卡。",
    };
  }
  if (status === 403) {
    return {
      kind: "rejected",
      reason: "当前身份没有复制权限，本次复制未提交。",
      next: "请使用具备配置管理和配置激活权限的身份。",
    };
  }
  if (code === "automation_definition_capacity") {
    return {
      kind: "rejected",
      reason: "已达到自动化任务上限，副本未保存。",
      next: "请先移除不用的任务。",
    };
  }
  if (
    status === 409 ||
    code === "configuration_version_conflict" ||
    code === "active_changed"
  ) {
    return {
      kind: "rejected",
      reason: "当前配置已被其他操作更新，本次复制未生效。",
      next: "核对当前配置；只要复制源未变，输入会原样保留，再明确保存。",
      review: true,
    };
  }
  if (code === "automation_definition_duplicate") {
    return {
      kind: "rejected",
      reason: "副本身份已被占用，本次复制未生效。",
      next: "关闭后重新打开复制卡，使用重新读取的候选身份。",
    };
  }
  if (status === 400 || code === "automation_definition_invalid_field") {
    return {
      kind: "rejected",
      reason: "复制内容未通过后端校验，当前配置没有被改写。",
      next: "修正标出的任务字段或时间计划后再保存。",
    };
  }
  return {
    kind: "rejected",
    reason: "复制服务拒绝了这次保存，当前配置没有被改写。",
    next: "关闭后重新打开复制卡，确认最新保存内容再保存。",
  };
}

export function AutomationCopyDialog({
  sourceId,
  onClose,
  onFeedback,
  onSubjectRemoved,
  onSaveConfirmed,
  onReceiptPending,
  onTimeoutRead,
  onTimeout,
  onCopied,
  onSaveResult,
}: {
  readonly sourceId: string;
  readonly onClose: () => void;
  readonly onFeedback?: (message: string, tone?: "error" | "warning") => void;
  /** The compact lifecycle refusal for a copy source that is already gone. */
  readonly onSubjectRemoved?: () => void;
  /** The first confirmed reply started the list's required readback. */
  readonly onSaveConfirmed?: () => void;
  readonly onReceiptPending?: () => void;
  /** The eight second window closed; read the current inventory immediately. */
  readonly onTimeoutRead?: () => void;
  /** The timeout card has finished exiting; announce the timeout then. */
  readonly onTimeout?: () => void;
  readonly onCopied: (
    definition: AutomationCopyIntentModel["currentDefinition"],
  ) => void;
  /** Announce the same Copy as the card begins its exit. */
  readonly onSaveResult?: (
    definition: AutomationDefinitionDocumentModel | null,
  ) => void;
}) {
  const token = useAuthToken();
  const queryClient = useQueryClient();
  const returnToSignIn = useNotificationFormSignIn();
  const titleId = useId();
  const principalIdentity = usePrincipalIdentity();
  const principalId = principalIdentity.resolved
    ? principalIdentity.principalId
    : null;
  const browserZone = useMemo(() => browserTimeZone(), []);
  const submittingRef = useRef(false);
  const initializedRef = useRef(false);
  const baselineRef = useRef<AutomationCreateForm | null>(null);

  const candidateQuery = useQuery({
    queryKey: ["operations.automation-copy-candidate", token, sourceId],
    queryFn: ({ signal }) =>
      readOpeningCard(
        (read) => fetchAutomationCopyCandidate(token, sourceId, read),
        signal,
      ),
    enabled: token !== null,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnMount: "always",
  });
  const authorityQuery = useQuery({
    queryKey: ["operations.automation-lifecycle-authority", token],
    queryFn: ({ signal }) =>
      readOpeningCard(
        (read) => fetchAutomationFormAuthority(token, read),
        signal,
      ),
    enabled: token !== null,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnMount: "always",
  });

  const candidateResult = candidateQuery.data;
  const authorityResult = authorityQuery.data;
  const candidate =
    candidateResult !== undefined && candidateResult.ok
      ? candidateResult.model
      : null;
  const authority =
    authorityResult !== undefined && authorityResult.ok
      ? authorityResult.model
      : null;
  const failed =
    (candidateResult !== undefined &&
      !candidateResult.ok &&
      !candidateQuery.isFetching) ||
    (authorityResult !== undefined &&
      !authorityResult.ok &&
      !authorityQuery.isFetching) ||
    (candidateQuery.isError && !candidateQuery.isFetching) ||
    (authorityQuery.isError && !authorityQuery.isFetching);
  const activeMismatch =
    candidate !== null &&
    authority !== null &&
    !candidateQuery.isFetching &&
    !authorityQuery.isFetching &&
    !sameActive(candidate, authority);
  const copyAvailable =
    authority !== null && authority.actions.copy && candidate !== null;

  const [form, setForm] = useState<AutomationCreateForm | null>(null);
  const [dirty, setDirty] = useState(false);
  const [showIssues, setShowIssues] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // The main button's own progress mark: silent for the first half second,
  // then at least two seconds before the real outcome takes over.
  const [savingProgress, setSavingProgress] = useState(false);
  // Copy publishes one immutable command from the exact submitted form: later
  // keystrokes are refused instead of being accepted and then discarded when
  // the response closes the card.
  const [submissionLocked, setSubmissionLocked] = useState(false);
  const [commandError, setCommandError] = useState<CopyCommandError | null>(
    null,
  );
  const [needsReview, setNeedsReview] = useState(false);
  const [reviewChecking, setReviewChecking] = useState(false);
  const reviewRunRef = useRef(0);
  const [restoredChange, setRestoredChange] = useState(false);
  const [reviewState, setReviewState] = useState<AutomationReviewState | null>(
    null,
  );
  const sourceFingerprintRef = useRef<string | null>(null);

  const [pendingOverride, setPendingOverride] = useState<{
    readonly owner: string | null;
    readonly intent: PendingCopyIntent | null;
  } | null>(null);
  const pending =
    pendingOverride?.owner === principalId
      ? pendingOverride.intent
      : (readCopySession(principalId).pending.find(
          (item) => item.sourceId === sourceId,
        ) ?? null);
  const setPending = (intent: PendingCopyIntent | null) => {
    setPendingOverride({ owner: principalId, intent });
  };

  const [initialPreviewReady, setInitialPreviewReady] = useState(false);
  const completeInitialPreview = useCallback(
    () => setInitialPreviewReady(true),
    [setInitialPreviewReady],
  );
  const openError =
    form === null &&
    (failed ||
      activeMismatch ||
      (!principalIdentity.resolved &&
        principalIdentity.reason === "unavailable"));
  const queryErrors = [
    authorityQuery.error,
    authorityQuery.data,
    candidateQuery.error,
    candidateQuery.data,
  ];
  const unauthorized = automationOpeningUnauthorized(queryErrors);
  useAutomationUnauthorizedRecovery(queryErrors);
  const opening = useAutomationQueryOpening({
    subject: `automation:copy:${sourceId}`,
    ready: form !== null && authority !== null,
    failed: openError,
    unauthorized,
  });
  useSilentOpeningEscape(opening.phase, () => {
    opening.cancel();
    onClose();
  });
  const openingDetail = automationOpeningFailureDetail(queryErrors);
  const card = useAutomationCardExit({
    onClose,
    ready: opening.phase !== "reading",
    shouldBlockLeave: () => submittingRef.current,
    isSubmitting: () => submittingRef.current,
    hasUnsavedInput: () => dirty && pending === null,
    onDiscardCommitted: () => {
      setDirty(false);
      writeAutomationFormDraft(principalId, "copy", sourceId, null);
    },
    focusReturnId: `automation-copy-entry-${sourceId}`,
  });
  const { beginExit } = card;

  useEffect(() => {
    if (initializedRef.current) return;
    if (
      !principalIdentity.resolved ||
      !candidateQuery.isFetchedAfterMount ||
      !authorityQuery.isFetchedAfterMount ||
      candidate === null ||
      authority === null ||
      !sameActive(candidate, authority)
    ) {
      return;
    }
    initializedRef.current = true;
    const retained = readAutomationFormDraft(principalId, "copy", sourceId);
    const loadedForm = editFormFromDefinition(
      candidate.definition,
      browserZone.timeZone,
    );
    const restored =
      retained === null
        ? null
        : restoreAutomationFormDraft(retained, loadedForm);
    const initial = restored?.form ?? loadedForm;
    baselineRef.current = loadedForm;
    sourceFingerprintRef.current = candidate.sourceFingerprint;
    queueMicrotask(() => {
      setForm(initial);
      setDirty(!sameAutomationDraft(initial, loadedForm));
      setNeedsReview(retained !== null);
      if (restored?.definitionChanged) {
        setRestoredChange(true);
        setReviewState("changed");
      }
      setPendingOverride({
        owner: principalId,
        intent:
          readCopySession(principalId).pending.find(
            (item) => item.sourceId === sourceId,
          ) ?? null,
      });
    });
  }, [
    authority,
    authorityQuery.isFetchedAfterMount,
    browserZone.timeZone,
    candidate,
    candidateQuery.isFetchedAfterMount,
    principalId,
    principalIdentity.resolved,
    sourceId,
  ]);

  const hasForm = form !== null;
  useEffect(() => {
    if (opening.phase === "reading" || !hasForm) return;
    card.layerRef.current
      ?.querySelector<HTMLElement>(".mf-automation-create-close")
      ?.focus({ preventScroll: true });
  }, [card.layerRef, hasForm, opening.phase]);

  const issues = useMemo(
    () =>
      form !== null && authority !== null
        ? validateCreateForm(form, authority)
        : [],
    [authority, form],
  );

  function updateFields(patch: Partial<AutomationCreateForm>) {
    if (form === null) return;
    const next = { ...form, ...patch };
    setForm(next);
    setDirty(!sameAutomationDraft(next, baselineRef.current));
    setCommandError(null);
  }

  async function reviewCurrentConfiguration() {
    const run = ++reviewRunRef.current;
    setReviewChecking(true);
    try {
      const [candidateRead, authorityRead] = await Promise.all([
        readOpeningCard((read) =>
          fetchAutomationCopyCandidate(token, sourceId, read),
        ).catch(() => null),
        readOpeningCard((read) =>
          fetchAutomationFormAuthority(token, read),
        ).catch(() => null),
      ]);
      if (run !== reviewRunRef.current) return;
      if (
        candidateRead === null ||
        !candidateRead.ok ||
        authorityRead === null ||
        !authorityRead.ok ||
        !sameActive(candidateRead.model, authorityRead.model)
      ) {
        setNeedsReview(true);
        setReviewState("failed");
        setCommandError(null);
        return;
      }
      const fresh = candidateRead.model;
      // Bind the reviewed pair to the queries the next explicit Save reads.
      queryClient.setQueryData(
        ["operations.automation-copy-candidate", token, sourceId],
        candidateRead,
      );
      queryClient.setQueryData(
        ["operations.automation-lifecycle-authority", token],
        authorityRead,
      );
      const current = editFormFromDefinition(
        fresh.definition,
        browserZone.timeZone,
      );
      // Compare the source definition itself, not the copy candidate (which
      // is always disabled and would hide a source enablement change).
      if (
        fresh.sourceFingerprint === null ||
        sourceFingerprintRef.current === null ||
        fresh.sourceFingerprint !== sourceFingerprintRef.current
      ) {
        setNeedsReview(false);
        setRestoredChange(true);
        setReviewState("changed");
        setCommandError(null);
        return;
      }
      baselineRef.current = current;
      sourceFingerprintRef.current = fresh.sourceFingerprint;
      setNeedsReview(false);
      setRestoredChange(false);
      setReviewState(null);
      setCommandError(null);
      onFeedback?.("已核对当前配置。");
      window.requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>('[data-automation-copy-primary="true"]')
          ?.focus({ preventScroll: true }),
      );
    } finally {
      if (run === reviewRunRef.current) setReviewChecking(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      form === null ||
      candidate === null ||
      authority === null ||
      pending !== null ||
      submittingRef.current ||
      card.closing ||
      needsReview ||
      restoredChange ||
      !copyAvailable ||
      activeMismatch
    ) {
      return;
    }
    setShowIssues(true);
    if (issues.length > 0) {
      const first = issues[0];
      if (first !== undefined) {
        window.requestAnimationFrame(() => {
          document.getElementById(first.fieldId)?.focus();
        });
      }
      return;
    }
    const object = buildCreateCandidate({ ...form, enabled: false });
    if (object === null) return;
    if (principalId === null || token === null) {
      setCommandError({
        kind: "unavailable",
        reason: "当前登录身份不可用，本次复制未提交。",
      });
      return;
    }
    const authorityFence = {
      revisionId: candidate.active.revisionId,
      version: candidate.active.revisionSequence,
      digest: candidate.active.digest,
    };
    const requestId = newCopyRequestId();
    if (requestId === null) {
      setCommandError({
        kind: "unavailable",
        reason: "浏览器无法生成这次复制的请求身份，本次复制未提交。",
      });
      return;
    }
    const begin = beginCopyIntent(
      principalId,
      sourceId,
      authorityFence,
      String(object.id),
      requestId,
    );
    if (!begin.ok) {
      setCommandError({
        kind: "unavailable",
        reason:
          begin.reason === "storage-unavailable"
            ? "浏览器无法保存这次复制的核对信息，本次复制未提交。"
            : begin.reason === "already-pending"
              ? "这个任务已有待核对的复制结果，本次未再次提交。"
              : "当前复制身份或配置版本不可用，本次复制未提交。",
      });
      setPending(
        readCopySession(principalId).pending.find(
          (item) => item.sourceId === sourceId,
        ) ?? null,
      );
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setSavingProgress(false);
    setSubmissionLocked(true);
    setPending(begin.intent);
    const generation = authStore.getGeneration();
    try {
      const submitted = form;
      const outcome = await new Promise<
        AutomationSaveOutcome<
          AutomationPublicationModel,
          AutomationCopyIntentModel
        >
      >((resolve) => {
        startAutomationSaveSubmission({
          send: () =>
            copyAutomationDefinitionFocused(token, {
              definitionId: sourceId,
              object,
              authority: {
                expectedRevisionId: authorityFence.revisionId,
                expectedVersion: authorityFence.version,
                expectedDigest: authorityFence.digest,
              },
              requestId,
            }),
          verify: (signal) => readAutomationCopy(token, begin.intent, signal),
          accept: (model) => model.definition !== null,
          rejection: (proof) =>
            proof.rejection !== null
              ? automationRejectionResult(proof.rejection)
              : null,
          onConfirmed: (confirmed) => {
            if (confirmed.success) onSaveConfirmed?.();
          },
          onProgress: () => setSavingProgress(true),
          onOutcome: resolve,
        });
      });
      if (
        authStore.getGeneration() !== generation ||
        outcome.kind === "abandoned"
      ) {
        setSavingProgress(false);
        return;
      }
      if (outcome.kind === "timeout") {
        // The window closed without a provable outcome. Only the timeout
        // statement and the current inventory are offered; this request is
        // never read again and never resent.
        clearCopyIntent(principalId, sourceId);
        setPending(null);
        writeAutomationFormDraft(principalId, "copy", sourceId, null);
        onTimeoutRead?.();
        beginExit(() => {
          if (onTimeout !== undefined) onTimeout();
          else onFeedback?.(COMMAND_TIMEOUT_MESSAGE, "warning");
          onClose();
        });
        return;
      }
      if (outcome.kind === "verified") {
        const copy = outcome.proof;
        if (copy.committedDefinitionId === null) {
          onReceiptPending?.();
          beginExit(onClose);
          return;
        }
        clearCopyIntent(principalId, sourceId);
        writeAutomationFormDraft(principalId, "copy", sourceId, null);
        // The list compares its one current readback against the complete
        // copy content frozen for this request, never a later current value.
        // Normalizing to the list's document shape makes root and subdirectory
        // candidates compare field-for-field with the readback.
        let frozenCopy: AutomationDefinitionDocumentModel | null = null;
        if (copy.committedDefinitionId !== null) {
          try {
            frozenCopy = normalizeAutomationDefinitionDocument({
              ...object,
              id: copy.committedDefinitionId,
            });
          } catch {
            frozenCopy = null;
          }
        }
        onSaveResult?.(frozenCopy);
        beginExit(() => onCopied(frozenCopy));
        return;
      }
      const { result } = outcome;
      if (!result.ok) {
        setSavingProgress(false);
        clearCopyIntent(principalId, sourceId);
        setPending(null);
        setSubmissionLocked(false);
        if (result.status === 401) {
          // The write was definitively refused before publication. The
          // submitted input and the copy source values it was measured against
          // are retained for this confirmed principal only.
          if (submitted !== null)
            writeAutomationFormDraft(principalId, "copy", sourceId, {
              form: submitted,
              baseline: baselineRef.current ?? submitted,
            });
          rememberDirectCard("automation", {
            kind: "copy",
            sourceId,
            owner: token,
          });
          returnToSignIn();
          return;
        }
        if (result.status === 404) {
          // The exact copy source left the current Active while this card was
          // open. Nothing was written; the list is read again from truth and
          // the removed source row disappears.
          writeAutomationFormDraft(principalId, "copy", sourceId, null);
          card.bypassBlockerRef.current = true;
          onSubjectRemoved?.();
          void queryClient.invalidateQueries({
            queryKey: [automationListQueryKey],
          });
          beginExit(onClose);
          return;
        }
        const rejected = rejectedCopy(result.status, result.code ?? null);
        setCommandError(rejected);
        if (rejected.kind === "rejected" && rejected.review === true) {
          setNeedsReview(true);
          setReviewState("conflict");
        }
        return;
      }
      const copied = result.model.definition;
      if (copied === null) {
        setSavingProgress(false);
        onReceiptPending?.();
        beginExit(onClose);
        return;
      }
      clearCopyIntent(principalId, sourceId);
      writeAutomationFormDraft(principalId, "copy", sourceId, null);
      setPending(null);
      setDirty(false);
      // The confirmed Copy returns through the shared card exit exactly like
      // Cancel: the submitted form stays mounted and the list handoff happens
      // after the exit. Match the full published copy before highlighting it.
      onSaveResult?.(copied);
      beginExit(() => onCopied(copied));
    } finally {
      if (authStore.getGeneration() === generation) {
        submittingRef.current = false;
        setSubmitting(false);
      }
    }
  }

  const compact = opening.phase !== "ready";

  if (
    opening.phase === "reading" ||
    (opening.phase === "failed" && unauthorized)
  )
    return null;
  if (compact) {
    return (
      <>
        <AutomationCardShell
          key="automation-copy-shell"
          layerRef={card.layerRef}
          closing={card.closing || card.formExiting}
          hidden={card.formHidden}
          inert={card.formInert}
          busy={opening.phase === "loading"}
          compact
          openingShown={opening.shown}
          answered={opening.phase !== "loading"}
          title={opening.phase !== "loading" ? "读取失败" : "复制自动化任务"}
          titleId={titleId}
          description="保存后会发布一个停用副本；来源任务和定时授权都不变。"
          closeLabel="关闭复制自动化任务"
          closeDisabled={card.closing}
          onRequestClose={card.attemptClose}
        >
          <CardOpeningSurface
            phase={opening.phase as "loading" | "failed" | "timeout"}
            shown={opening.shown}
            detail={opening.phase === "failed" ? openingDetail : null}
          >
            <></>
          </CardOpeningSurface>
          <footer className="mf-automation-create-footer">
            <div className="mf-actions">
              <Button type="button" variant="primary" onClick={onClose}>
                关闭
              </Button>
            </div>
          </footer>
        </AutomationCardShell>
      </>
    );
  }
  if (form === null || authority === null) return null;
  return (
    <>
      <AutomationCardShell
        key="automation-copy-shell"
        layerRef={card.layerRef}
        closing={card.closing || card.formExiting}
        hidden={card.formHidden}
        inert={card.formInert}
        busy={submitting}
        openingShown={opening.shown}
        title="复制自动化任务"
        titleId={titleId}
        description="保存后会发布一个停用副本；来源任务和定时授权都不变。"
        closeLabel="关闭复制自动化任务"
        closeDisabled={submitting || card.closing}
        onRequestClose={card.attemptClose}
      >
        <CardOpeningSurface phase="ready" shown={opening.shown}>
          {form !== null && authority !== null && (
            <form
              id="automation-copy-form"
              className="mf-automation-create-form"
              onSubmit={(event) => void submit(event)}
              noValidate
            >
              <ScrollRegion className="mf-automation-create-scroll" axis="y">
                <AutomationDefinitionFormFields
                  mode="copy"
                  onInitialPreviewReady={
                    initialPreviewReady ? undefined : completeInitialPreview
                  }
                  locked={submissionLocked || pending !== null}
                  form={form}
                  authority={authority}
                  issues={issues}
                  showIssues={showIssues}
                  scheduleRejected={false}
                  onPatch={updateFields}
                  onScheduleKind={(kind: CreateScheduleKind) =>
                    updateFields(scheduleKindPatch(form, kind))
                  }
                />
              </ScrollRegion>

              <AutomationFormMessage
                messageKey={
                  reviewState !== null
                    ? `review:${reviewState}`
                    : commandError === null
                      ? "none"
                      : `copy:${commandError.kind}:${commandError.reason}`
                }
                tone={
                  reviewState === "failed"
                    ? "warning"
                    : reviewState !== null
                      ? "error"
                      : "error"
                }
                title={
                  reviewState === null
                    ? "复制未生效"
                    : AUTOMATION_REVIEW_COPY[reviewState].title
                }
                reopenable={reviewState !== null}
                autoFocus={reviewState !== null || commandError !== null}
              >
                {reviewState !== null ? (
                  <p>{AUTOMATION_REVIEW_COPY[reviewState].body}</p>
                ) : (
                  commandError !== null && (
                    <>
                      <p>{commandError.reason}</p>
                      {commandError.kind === "rejected" && (
                        <p>{commandError.next}</p>
                      )}
                    </>
                  )
                )}
              </AutomationFormMessage>

              <footer
                className="mf-automation-create-footer"
                data-reviewing={
                  reviewState !== null || needsReview ? "true" : undefined
                }
              >
                <div className="mf-automation-create-footer-note">
                  副本固定停用，不继承运行授权。
                </div>
                <div className="mf-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    aria-disabled={submitting || card.closing || undefined}
                    onClick={card.attemptClose}
                  >
                    取消
                  </Button>
                  {(needsReview ||
                    restoredChange ||
                    reviewState !== null ||
                    (commandError?.kind === "rejected" &&
                      commandError.review === true)) && (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={submitting || card.closing}
                      aria-busy={reviewChecking || undefined}
                      onClick={() => void reviewCurrentConfiguration()}
                    >
                      重新读取
                    </Button>
                  )}
                  <Button
                    type="submit"
                    variant="primary"
                    data-automation-copy-primary="true"
                    aria-disabled={submitting || card.closing || undefined}
                    disabled={
                      !submitting &&
                      !card.closing &&
                      (pending !== null ||
                        needsReview ||
                        restoredChange ||
                        reviewState !== null ||
                        !copyAvailable ||
                        activeMismatch)
                    }
                    progress={{
                      shown: savingProgress,
                      label: "正在保存",
                      idleLabel: "保存",
                    }}
                  >
                    保存
                  </Button>
                </div>
              </footer>
            </form>
          )}
        </CardOpeningSurface>
      </AutomationCardShell>
      {card.confirmVisible && (
        <FormDiscardConfirmation
          workspaceExit
          active={card.confirmActive}
          exiting={card.confirmExiting}
          continueLabel={card.continueLabel}
          discardLabel={card.discardLabel}
          onContinue={card.cancelDiscard}
          onDiscard={card.commitClose}
        />
      )}
    </>
  );
}
