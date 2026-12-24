import {
  COMMAND_TIMEOUT_MESSAGE,
  readAutomationPublication,
  startAutomationSaveSubmission,
  type AutomationSaveOutcome,
} from "./automation-receipt";
import { useSilentOpeningEscape } from "../../../shared/ui/opening-escape";
import { rememberDirectCard } from "../../../shared/navigation/direct-card";
/**
 * The Automation saved-definition edit dialog.
 *
 * Row 编辑 and the ordinary saved-definition edit deep link open the same
 * shared Chinese card over the Automation list (Slice49 RO-3): one typed
 * `AutomationCreateForm`, one validator, one checked `保存` that publishes the
 * intended successor and returns to the list. The backend composes it from the
 * exact observed Active, validates the whole document and atomically activates
 * it. The definition's ID is immutable and the exact saved values — including
 * arbitrary legal Cron and fractional intervals — are backfilled without being
 * rewritten into a convenience default. The enablement choice is part of the
 * same card: saving publishes the selected state through the same checked
 * publication boundary. Copy and reference-safe removal have their own list
 * cards; this card edits only the saved definition and its enabled state.
 *
 * Form state, retained input and the command target are all bound to the
 * current definition route context, and the candidate carries its own observed
 * authority: switching between definitions never applies one definition's
 * unsaved input or observed authority fence to another. Refresh never silently
 * repins a retained candidate onto a newer Active identity. A proved
 * reconciliation proves what the command did at its own revision; the durable
 * current-state evidence decides whether the merged outcome is still current,
 * was later modified, or cannot be confirmed — a proved publication never
 * poses as the present saved state and never receives a new baseline.
 */

import { readOpeningCard } from "../../../shared/ui/card-opening-read";
import { useNotificationFormSignIn } from "../../../shared/auth/form-sign-in";
import {
  automationOpeningFailureDetail,
  automationOpeningUnauthorized,
  useAutomationQueryOpening,
  useAutomationUnauthorizedRecovery,
} from "./automation-opening";
import { CardOpeningSurface } from "../../../shared/ui/CardOpening";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthToken } from "../../../shared/api/auth-context";
import { newRequestId } from "../../../shared/api/request-id";
import { usePrincipalIdentity } from "../principal-identity-query";
import {
  automationRejectionResult,
  fetchAutomationEditProjection,
  fetchAutomationFormAuthority,
  saveAutomationDefinitionFocused,
} from "../../../shared/api/automation-api";
import { automationListQueryKey } from "./automation-query";
import type {
  AutomationPublicationModel,
  AutomationPublicationReconciliationModel,
} from "../../../entities/operations/automation-lifecycle";
import type { AutomationDefinitionDocumentModel } from "../../../entities/operations/automation";
import { Button } from "../../../shared/ui/Button";
import { ScrollRegion } from "../../../shared/ui/scroll-area";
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
  publicationFormFromCreateForm,
  sameAutomationDraft,
  scheduleKindPatch,
  validateCreateForm,
  type AutomationCreateForm,
  type CreateScheduleKind,
} from "./automation-create-form";
import {
  readPendingAutomationPublication,
  writePendingAutomationPublication,
  type PendingAutomationPublication,
} from "./automation-publication-session";
import {
  readAutomationFormDraft,
  restoreAutomationFormDraft,
  writeAutomationFormDraft,
} from "./automation-form-draft";

type FormState = AutomationCreateForm;

/**
 * The route context a form instance belongs to. Form state never outlives its
 * context: switching from editing one definition to another (including Copy
 * navigation) discards the previous context's unsaved input instead of
 * letting a Save publish it against the new definition.
 */
type FormContextKey = string;

/**
 * The exact Active identity the retained candidate was composed against. The
 * command fence always comes from this snapshot, never from the latest
 * authority query: a refresh that observed a newer Active must not silently
 * give the old candidate a newer publication fence.
 */
interface CandidateAuthority {
  readonly revisionId: string;
  readonly version: number;
  readonly digest: string;
}

interface FormEntry {
  readonly key: FormContextKey;
  readonly form: FormState;
  /** The saved/loaded fields this editable draft is measured against. */
  readonly baseline: FormState;
  readonly authority: CandidateAuthority;
}

/**
 * The exact publication fence one Active identity offers. An identity that
 * cannot name its revision or digest offers no fence at all, so no command is
 * ever composed against a half-read Active.
 */
function candidateAuthorityOf(
  active: {
    readonly revisionId: string;
    readonly revisionSequence: number;
    readonly digest: string;
  } | null,
): CandidateAuthority | null {
  if (active === null) return null;
  if (active.revisionId.length === 0 || active.digest.length === 0) return null;
  return {
    revisionId: active.revisionId,
    version: active.revisionSequence,
    digest: active.digest,
  };
}

export interface AutomationEditDialogProps {
  readonly definitionId: string;
  readonly onClose: () => void;
  readonly onReceiptPending?: () => void;
  readonly onFeedback?: (message: string, tone?: "error" | "warning") => void;
  /** The compact lifecycle refusal for an edit target that is already gone. */
  readonly onSubjectRemoved?: () => void;
  /** The first confirmed reply started the list's required readback. */
  readonly onSaveConfirmed?: () => void;
  /** The eight second window closed; read the current inventory immediately. */
  readonly onTimeoutRead?: () => void;
  /** The timeout card has finished exiting; announce the timeout then. */
  readonly onTimeout?: () => void;
  /** Return the confirmed Save to the list after the card exits. */
  readonly onSaved: (
    definition: AutomationDefinitionDocumentModel,
    meta?: { readonly matchedMessage?: string },
  ) => void;
  /** Announce the same Save as the card begins its exit. */
  readonly onSaveResult?: (
    definition: AutomationDefinitionDocumentModel,
    meta?: { readonly matchedMessage?: string },
  ) => void;
}

export function AutomationEditDialog({
  definitionId,
  onClose,
  onSaved,
  onReceiptPending,
  onFeedback,
  onSubjectRemoved,
  onSaveConfirmed,
  onSaveResult,
  onTimeoutRead,
  onTimeout,
}: AutomationEditDialogProps) {
  const token = useAuthToken();
  const returnToSignIn = useNotificationFormSignIn();
  const browserZone = useMemo(() => browserTimeZone(), []);
  const principalIdentity = usePrincipalIdentity();
  const principalId = principalIdentity.resolved
    ? principalIdentity.principalId
    : null;
  const queryClient = useQueryClient();
  const editing = definitionId.length > 0;
  // The exact route context this page's form and commands belong to.
  const formContextKey: FormContextKey = definitionId;

  const [publicationOverride, setPublicationOverride] = useState<{
    owner: string | null;
    value: PendingAutomationPublication | null;
  } | null>(null);
  const pendingPublication =
    publicationOverride?.owner === principalId
      ? publicationOverride.value
      : readPendingAutomationPublication(principalId, "definition");
  const setPendingPublication = (
    value: PendingAutomationPublication | null,
  ): boolean => {
    const recorded = writePendingAutomationPublication(
      principalId,
      "definition",
      value,
    );
    setPublicationOverride({ owner: principalId, value });
    return recorded;
  };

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
  const editQuery = useQuery({
    queryKey: ["operations.automation-lifecycle-edit", token, definitionId],
    queryFn: ({ signal }) =>
      readOpeningCard(
        (read) => fetchAutomationEditProjection(token, definitionId, read),
        signal,
      ),
    enabled: token !== null && editing,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnMount: "always",
  });

  // Form state carries its context key AND the authority snapshot its candidate
  // was composed against. A retained form whose key does not match the current
  // route context is invisible stale input, never the candidate a Save would
  // publish, and its command fence is always its own snapshot.
  const [formEntry, setFormEntry] = useState<FormEntry | null>(null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showIssues, setShowIssues] = useState(false);
  const [savingProgress, setSavingProgress] = useState(false);
  // A restored input, a stale candidate or an explicit 409 asks for one
  // read-only review. The review never replaces the operator's fields.
  const [needsReview, setNeedsReview] = useState(false);
  const [reviewChecking, setReviewChecking] = useState(false);
  const reviewRunRef = useRef(0);
  const [restoredChange, setRestoredChange] = useState(false);
  const [reviewState, setReviewState] = useState<AutomationReviewState | null>(
    null,
  );
  // The latest field state, including input typed while a review read is in
  // flight. The review result must bind that input, never a stale render.
  const latestFormRef = useRef<FormState | null>(null);
  const authority = authorityQuery.data;
  const editQueryResult = editQuery.data;
  const authorityModel =
    authority !== undefined && authority.ok ? authority.model : null;
  const editFailed = editQueryResult !== undefined && !editQueryResult.ok;
  const loaded =
    editQueryResult !== undefined && editQueryResult.ok
      ? editQueryResult.model.definition
      : null;
  // A loaded edit projection belongs to this route only when its definition
  // matches the route identity. The backfill is exact: the saved values —
  // including arbitrary legal Cron and fractional intervals — are restored
  // without being rewritten into a convenience default, and the ID stays
  // immutable.
  const loadedForRoute =
    loaded !== null && loaded.id === definitionId ? loaded : null;

  const retainedForm: FormState | null =
    formEntry !== null && formEntry.key === formContextKey
      ? formEntry.form
      : null;

  // Unsaved input retained for this principal after a rejected 401 save. It is
  // ordinary input only: every edited field survives, while fields this draft
  // never touched take the values read now. The next save still requires an
  // explicit click and one read-only review.
  const restoredDraft =
    formEntry === null
      ? readAutomationFormDraft(principalId, "edit", definitionId)
      : null;
  const loadedForm =
    loadedForRoute !== null
      ? editFormFromDefinition(loadedForRoute, browserZone.timeZone)
      : null;
  const restored =
    restoredDraft !== null && loadedForm !== null
      ? restoreAutomationFormDraft(restoredDraft, loadedForm)
      : null;

  const currentForm: FormState | null =
    retainedForm !== null ? retainedForm : (restored?.form ?? loadedForm);

  // A restored draft is unsaved input measured against the values this route
  // just read. The card states that fact instead of presenting it as saved.
  useEffect(() => {
    if (currentForm !== null) latestFormRef.current = currentForm;
  }, [currentForm]);

  const seededDraftRef = useRef(false);
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (
      seededDraftRef.current ||
      formEntry !== null ||
      loadedForRoute === null ||
      restoredDraft === null ||
      loadedForm === null
    )
      return;
    seededDraftRef.current = true;
    const restoredInput = restoreAutomationFormDraft(restoredDraft, loadedForm);
    setDirty(!sameAutomationDraft(restoredInput.form, loadedForm));
    setNeedsReview(true);
    if (restoredInput.definitionChanged) {
      setRestoredChange(true);
      setError(
        "当前配置已被其他操作更新。你的输入已保留，未修改的字段已显示当前值；请关闭后从清单重新打开核对。",
      );
    } else {
      setNotice("已恢复未保存的输入；核对当前配置后可再次明确保存。");
    }
  }, [formEntry, loadedForRoute, loadedForm, restoredDraft]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const activeIdentity = authorityModel?.active ?? null;
  // The newest Active any read reported. It only decides whether a retained
  // candidate is stale; it is never the fence of values it was not read with.
  const latestAuthority = candidateAuthorityOf(activeIdentity);
  // The exact Active the loaded definition was read with. The edit projection
  // resolves both in one request, so this — never the separately read authority
  // — is the only fence those values may be published against. The authority
  // read can legitimately be newer (a peer published in between); pairing it
  // with these values would publish the older fields onto the newer revision and
  // silently undo the peer's change.
  const loadedAuthority: CandidateAuthority | null =
    loadedForRoute !== null &&
    editQueryResult !== undefined &&
    editQueryResult.ok
      ? candidateAuthorityOf(editQueryResult.model.active)
      : null;
  // The command fence: exactly the authority snapshot the candidate was
  // composed against. A loaded definition carries its own read's Active; once
  // input is retained, the snapshot is pinned to that retained input — a
  // refresh must never silently repin it.
  const candidateAuthority: CandidateAuthority | null =
    formEntry !== null && formEntry.key === formContextKey
      ? formEntry.authority
      : loadedAuthority;
  // The retained candidate is stale when a read observed an Active newer than
  // the one this input was composed against. It is surfaced truthfully instead
  // of silently repinned: the operator reviews the current values and re-adopts
  // them deliberately. A read that is *older* than the retained fence (the
  // dialog's authority query can lag behind a definition re-read) is not
  // evidence of a concurrent change, so it never disables a current candidate.
  const newestObservedActiveVersion = Math.max(
    latestAuthority?.version ?? -1,
    loadedAuthority?.version ?? -1,
  );
  const candidateIsStale =
    formEntry !== null &&
    formEntry.key === formContextKey &&
    newestObservedActiveVersion > formEntry.authority.version;
  const displayReviewState: AutomationReviewState | null =
    reviewState ??
    (restoredChange ? "changed" : candidateIsStale ? "conflict" : null);
  const reviewCopy =
    displayReviewState === null
      ? null
      : AUTOMATION_REVIEW_COPY[displayReviewState];
  // Refresh after a refused stale Save. The retained form keeps the fence
  // it was composed with until the operator explicitly adopts fresh values.
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: [automationListQueryKey] });
    void queryClient.invalidateQueries({
      queryKey: ["operations.automation-lifecycle-authority", token],
    });
    void queryClient.invalidateQueries({
      queryKey: ["operations.automation-lifecycle-edit", token, definitionId],
    });
  };

  const submittingRef = useRef(false);
  const submittedFormRef = useRef<FormState | null>(null);
  const matchedSaveMessage = (saved: AutomationDefinitionDocumentModel) =>
    saved.enabled && loadedForRoute?.enabled === false
      ? `已保存并启用「${saved.name}」。`
      : `已保存「${saved.name}」，当前${saved.enabled ? "启用" : "停用"}。`;
  const saveMutation = useMutation({
    mutationFn: (input: {
      readonly form: FormState;
      readonly authority: CandidateAuthority;
      readonly targetId: string;
      readonly requestId: string;
    }) =>
      new Promise<
        AutomationSaveOutcome<
          AutomationPublicationModel,
          AutomationPublicationReconciliationModel
        >
      >((resolve) => {
        const intent: PendingAutomationPublication = {
          definitionId: input.targetId,
          action: "edit",
          form: publicationFormFromCreateForm({
            ...input.form,
            id: input.targetId,
          }),
          authority: input.authority,
          requestId: input.requestId,
        };
        startAutomationSaveSubmission({
          send: () =>
            saveAutomationDefinitionFocused(token, {
              // The route's definition identity is the command target. A
              // retained form can never retarget a Save at another definition,
              // even after Copy navigation changed the route.
              definitionId: input.targetId,
              object: buildCreateCandidate({
                ...input.form,
                id: input.targetId,
              }) as Record<string, unknown>,
              authority: {
                expectedRevisionId: input.authority.revisionId,
                expectedVersion: input.authority.version,
                expectedDigest: input.authority.digest,
              },
              requestId: input.requestId,
            }),
          verify: (signal) => readAutomationPublication(token, intent, signal),
          accept: (model) => model.definition !== null,
          rejection: (proof) =>
            proof.state === "rejected" && proof.rejection !== null
              ? automationRejectionResult(proof.rejection)
              : null,
          onConfirmed: (confirmed) => {
            if (confirmed.success) onSaveConfirmed?.();
          },
          onProgress: () => setSavingProgress(true),
          onOutcome: resolve,
        });
      }),
    retry: false,
    onMutate: (input) => {
      submittedFormRef.current = input.form;
      setError(null);
      setNotice(null);
    },
    onSuccess: (outcome) => {
      submittingRef.current = false;
      if (outcome.kind === "abandoned") {
        setSavingProgress(false);
        return;
      }
      card.releaseBlockedNavigation();
      if (outcome.kind === "timeout") {
        // The window closed without a provable outcome. Only the timeout
        // statement and the current inventory are offered; this request is
        // never read again and never resent.
        setPendingPublication(null);
        writeAutomationFormDraft(principalId, "edit", definitionId, null);
        card.bypassBlockerRef.current = true;
        onTimeoutRead?.();
        beginExit(() => {
          if (onTimeout !== undefined) onTimeout();
          else onFeedback?.(COMMAND_TIMEOUT_MESSAGE, "warning");
          onClose();
        });
        return;
      }
      if (outcome.kind === "verified") {
        setPendingPublication(null);
        writeAutomationFormDraft(principalId, "edit", definitionId, null);
        card.bypassBlockerRef.current = true;
        const saved = outcome.proof.publication?.definition ?? null;
        // The list compares its one current readback against what this
        // request published, exactly as for an ordinary reply.
        if (saved !== null)
          onSaveResult?.(saved, { matchedMessage: matchedSaveMessage(saved) });
        beginExit(
          saved === null
            ? onClose
            : () =>
                onSaved(saved, { matchedMessage: matchedSaveMessage(saved) }),
        );
        return;
      }
      const { result } = outcome;
      if (result.ok) {
        const saved = result.model.definition;
        setPendingPublication(null);
        writeAutomationFormDraft(principalId, "edit", definitionId, null);
        if (saved === null) {
          setError("保存结果缺少定义内容；请刷新核对当前持久状态。");
          return;
        }
        card.bypassBlockerRef.current = true;
        card.releaseBlockedNavigation();
        onSaveResult?.(saved, { matchedMessage: matchedSaveMessage(saved) });
        beginExit(() =>
          onSaved(saved, { matchedMessage: matchedSaveMessage(saved) }),
        );
        return;
      }
      setSavingProgress(false);
      if (result.status === 401) {
        // The pushed write was definitively refused before publication. The
        // submitted input is ordinary unsaved input: retain it for this
        // confirmed principal and return through the formal sign-in flow.
        setPendingPublication(null);
        const submitted = submittedFormRef.current;
        const baseline =
          formEntry?.baseline ??
          restoredDraft?.baseline ??
          loadedForm ??
          submitted;
        if (principalId !== null && submitted !== null)
          writeAutomationFormDraft(principalId, "edit", definitionId, {
            form: { ...submitted, id: definitionId },
            baseline: baseline ?? submitted,
          });
        rememberDirectCard("automation", {
          kind: "edit",
          definitionId,
          owner: token,
        });
        returnToSignIn();
        return;
      }
      setPendingPublication(null);
      if (result.status === 409) {
        setError(
          "当前配置已被其他操作更新，保存命令没有生效。请核对当前配置；核对只读，输入已保留，不会自动重试。",
        );
        setNeedsReview(true);
        setReviewState("conflict");
        // Re-read the current durable state so the retained input is
        // truthfully reported as stale and the explicit review entry is
        // reachable. This is a read: nothing is rebound or republished.
        invalidate();
        return;
      }
      if (result.status === 404) {
        // The exact definition left the current Active while this card was
        // open. Nothing was written; the list is read again from truth.
        writeAutomationFormDraft(principalId, "edit", definitionId, null);
        card.bypassBlockerRef.current = true;
        onSubjectRemoved?.();
        invalidate();
        beginExit(onClose);
        return;
      }
      if (result.status === 403) {
        setError(
          "当前账号没有保存权限，输入已保留。请改用具备配置管理权限的账号；系统没有自动重试。",
        );
        return;
      }
      setError(
        result.code === "automation_definition_invalid_field"
          ? "任务设置未通过校验，请检查来源范围、运行时间和上限后再保存。"
          : "本次未保存，输入已保留。请检查当前配置后再试。",
      );
    },
  });

  const opened =
    currentForm !== null &&
    authorityModel !== null &&
    principalIdentity.resolved &&
    (pendingPublication === null || publicationOverride !== null) &&
    authorityQuery.isFetchedAfterMount &&
    editQuery.isFetchedAfterMount;
  const [initialPreviewReady, setInitialPreviewReady] = useState(false);
  const completeInitialPreview = useCallback(
    () => setInitialPreviewReady(true),
    [setInitialPreviewReady],
  );
  const openError =
    !opened &&
    ((editFailed && !editQuery.isFetching) ||
      (editQuery.isError && !editQuery.isFetching) ||
      (authorityQuery.isError && !authorityQuery.isFetching) ||
      (authority !== undefined &&
        !authority.ok &&
        !authorityQuery.isFetching) ||
      (!principalIdentity.resolved &&
        principalIdentity.reason === "unavailable"));
  const queryErrors = [
    authorityQuery.error,
    authorityQuery.data,
    editQuery.error,
    editQuery.data,
  ];
  const unauthorized = automationOpeningUnauthorized(queryErrors);
  useAutomationUnauthorizedRecovery(queryErrors);
  const opening = useAutomationQueryOpening({
    subject: `automation:edit:${definitionId}`,
    ready: opened,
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
    hasUnsavedInput: () => dirty && pendingPublication === null,
    onDiscardCommitted: () => {
      setDirty(false);
      setFormEntry(null);
      writeAutomationFormDraft(principalId, "edit", definitionId, null);
    },
    focusReturnId: `automation-edit-entry-${definitionId}`,
  });
  const { attemptClose, beginExit } = card;
  const confirmation: ReactNode = card.confirmVisible ? (
    <FormDiscardConfirmation
      workspaceExit
      active={card.confirmActive}
      exiting={card.confirmExiting}
      continueLabel={card.continueLabel}
      discardLabel={card.discardLabel}
      onContinue={card.cancelDiscard}
      onDiscard={card.commitClose}
    />
  ) : null;
  const withConfirmation = (shell: ReactNode): ReactNode => (
    <>
      {shell}
      {confirmation}
    </>
  );

  // A definition navigation keeps this card instance mounted under a new
  // context: the exit state of the abandoned context must not disable the
  // next one.
  useEffect(() => {
    card.resetExit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formContextKey]);

  // The command target for this route's definition-bound commands.
  const routeTargetId = definitionId;
  const busy = saveMutation.isPending;
  // The exact authority this form may compose from. A retained command keeps
  // Save closed without pretending the Active authorization is unreadable.
  const authorityAvailable =
    principalId !== null &&
    authorityModel !== null &&
    activeIdentity !== null &&
    activeIdentity.digest.length > 0 &&
    // The route's form must also carry the fence its own values were read
    // with: without that pair no command may be composed at all.
    candidateAuthority !== null;
  const canManage = pendingPublication === null && authorityAvailable;

  useEffect(() => {
    if (publicationOverride === null && pendingPublication !== null) {
      onReceiptPending?.();
      onClose();
    }
  }, [publicationOverride, pendingPublication, onReceiptPending, onClose]);

  const compact = opening.phase !== "ready";
  useEffect(() => {
    if (opening.phase === "reading") return;
    card.layerRef.current
      ?.querySelector<HTMLElement>(".mf-automation-create-close")
      ?.focus({ preventScroll: true });
  }, [card.layerRef, opening.phase, compact]);
  if (
    opening.phase === "reading" ||
    (opening.phase === "failed" && unauthorized)
  )
    return null;
  if (compact) {
    return withConfirmation(
      <AutomationCardShell
        key="automation-edit-shell"
        layerRef={card.layerRef}
        closing={card.closing || card.formExiting}
        hidden={card.formHidden}
        inert={card.formInert}
        busy={opening.phase === "loading"}
        compact
        openingShown={opening.shown}
        answered={opening.phase !== "loading"}
        title={opening.phase !== "loading" ? "读取失败" : "编辑自动化任务"}
        titleId="automation-edit-title"
        description="修改来源、运行时间与启用状态；保存发布一次经过校验的后继配置，不会扫描或运行媒体文件。运行一次请在任务列表发起。"
        closeLabel="关闭编辑自动化任务"
        closeDisabled={card.closing}
        onRequestClose={attemptClose}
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
      </AutomationCardShell>,
    );
  }
  if (!opened || currentForm === null || authorityModel === null)
    return withConfirmation(null);
  {
    const validationIssues = validateCreateForm(currentForm, authorityModel);
    const valid = validationIssues.length === 0;
    const candidate = buildCreateCandidate(currentForm);
    const scheduleRejected =
      error !== null && error.includes("automation_definition_invalid_field");
    const update = (patch: Partial<FormState>) => {
      const next = { ...currentForm, ...patch };
      const baseline =
        formEntry !== null && formEntry.key === formContextKey
          ? formEntry.baseline
          : currentForm;
      setFormEntry({
        key: formContextKey,
        form: next,
        baseline,
        authority:
          candidateAuthority ??
          ({
            revisionId: "",
            version: 0,
            digest: "",
          } as CandidateAuthority),
      });
      latestFormRef.current = next;
      setDirty(!sameAutomationDraft(next, baseline));
      setNotice(null);
    };
    /**
     * One read-only review of the current definition. The operator's fields
     * stay exactly as typed. When this card's opened values are unchanged the
     * latest Active fence is bound without publishing; a changed definition
     * keeps the input and directs a fresh open instead of silently repinning.
     */
    const reviewCurrentConfiguration = async () => {
      const run = ++reviewRunRef.current;
      setReviewChecking(true);
      try {
        // These are this review's own reads. Neither an interrupted request nor
        // a cached opening projection may be reported as freshly reviewed.
        const [authorityRead, editRead] = await Promise.all([
          readOpeningCard((read) =>
            fetchAutomationFormAuthority(token, read),
          ).catch(() => null),
          readOpeningCard((read) =>
            fetchAutomationEditProjection(token, definitionId, read),
          ).catch(() => null),
        ]);
        if (run !== reviewRunRef.current) return;
        if (
          authorityRead === null ||
          !authorityRead.ok ||
          editRead === null ||
          !editRead.ok ||
          editRead.model.definition.id !== definitionId ||
          authorityRead.model.active.revisionId !==
            editRead.model.active.revisionId ||
          authorityRead.model.active.revisionSequence !==
            editRead.model.active.revisionSequence ||
          authorityRead.model.active.digest !== editRead.model.active.digest
        ) {
          setReviewState("failed");
          setNeedsReview(true);
          setError(null);
          setNotice(null);
          return;
        }
        // The fields, validation, actions and next Save use the same reviewed
        // authority the Copy card binds after its successful review.
        queryClient.setQueryData(
          ["operations.automation-lifecycle-authority", token],
          authorityRead,
        );
        const projection = editRead.model;
        const current = editFormFromDefinition(
          projection.definition,
          browserZone.timeZone,
        );
        const openedBaseline =
          formEntry?.baseline ??
          restoredDraft?.baseline ??
          loadedForm ??
          current;
        if (!sameAutomationDraft(openedBaseline, current)) {
          setNeedsReview(false);
          setRestoredChange(true);
          setReviewState("changed");
          setError(null);
          setNotice(null);
          return;
        }
        // The check is read-only: bind the latest typed input and the exact
        // values/authority read together, so text typed during the read stays.
        const input = latestFormRef.current ?? currentForm ?? current;
        setFormEntry({
          key: formContextKey,
          form: input,
          baseline: current,
          authority: {
            revisionId: projection.active.revisionId,
            version: projection.active.revisionSequence,
            digest: projection.active.digest,
          },
        });
        latestFormRef.current = input;
        setDirty(!sameAutomationDraft(input, current));
        setNeedsReview(false);
        setRestoredChange(false);
        setReviewState(null);
        setError(null);
        setNotice(null);
        onFeedback?.("已核对当前配置。");
        window.requestAnimationFrame(() =>
          document
            .querySelector<HTMLElement>('[data-automation-edit-primary="true"]')
            ?.focus({ preventScroll: true }),
        );
      } finally {
        if (run === reviewRunRef.current) setReviewChecking(false);
      }
    };
    return withConfirmation(
      <AutomationCardShell
        key="automation-edit-shell"
        layerRef={card.layerRef}
        closing={card.closing || card.formExiting}
        hidden={card.formHidden}
        inert={card.formInert}
        busy={busy}
        openingShown={opening.shown}
        title="编辑自动化任务"
        titleId="automation-edit-title"
        description="修改来源、运行时间与启用状态；保存发布一次经过校验的后继配置，不会扫描或运行媒体文件。运行一次请在任务列表发起。"
        closeLabel="关闭编辑自动化任务"
        closeDisabled={busy || card.closing}
        onRequestClose={attemptClose}
      >
        <CardOpeningSurface phase="ready" shown={opening.shown}>
          <form
            className="mf-automation-create-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (submittingRef.current || card.closing) return;
              setShowIssues(true);
              if (
                !valid ||
                candidate === null ||
                !canManage ||
                needsReview ||
                restoredChange ||
                candidateIsStale ||
                candidateAuthority === null
              ) {
                if (!valid) {
                  const first = validationIssues[0];
                  if (first !== undefined) {
                    window.requestAnimationFrame(() => {
                      document.getElementById(first.fieldId)?.focus();
                    });
                  }
                }
                return;
              }
              submittingRef.current = true;
              setSavingProgress(false);
              const requestId = newRequestId();
              if (requestId === null) {
                submittingRef.current = false;
                setError(
                  "当前浏览器无法生成这次保存的请求身份，本次保存未提交。请刷新页面后重试；输入已保留。",
                );
                return;
              }
              const intent: PendingAutomationPublication = {
                definitionId: routeTargetId,
                action: "edit",
                form: publicationFormFromCreateForm({
                  ...currentForm,
                  id: routeTargetId,
                }),
                authority: candidateAuthority,
                requestId,
              };
              if (!setPendingPublication(intent)) {
                submittingRef.current = false;
                setError(
                  "浏览器无法保存这次保存的核对信息，本次保存未提交。请释放浏览器存储空间后重新打开本卡；输入已保留。",
                );
                return;
              }
              saveMutation.mutate({
                form: currentForm,
                authority: candidateAuthority,
                targetId: routeTargetId,
                requestId,
              });
            }}
            noValidate
          >
            <ScrollRegion className="mf-automation-create-scroll" axis="y">
              <AutomationDefinitionFormFields
                mode="edit"
                onInitialPreviewReady={
                  initialPreviewReady ? undefined : completeInitialPreview
                }
                locked={busy || card.closing}
                form={currentForm}
                authority={authorityModel}
                issues={validationIssues}
                showIssues={showIssues}
                scheduleRejected={scheduleRejected}
                onPatch={update}
                onScheduleKind={(kind: CreateScheduleKind) =>
                  update(scheduleKindPatch(currentForm, kind))
                }
              />

              <details className="mf-automation-create-diagnostics">
                <summary>诊断信息（内部 ID 与发布机制）</summary>
                <dl>
                  <dt>内部 ID</dt>
                  <dd>
                    <code id="automation-edit-id" tabIndex={-1}>
                      {currentForm.id}
                    </code>{" "}
                    （固定不变）
                  </dd>
                  <dt>保存依据的 Active</dt>
                  <dd>
                    <code>{candidateAuthority?.revisionId ?? "尚未读取"}</code>
                    {candidateAuthority !== null && (
                      <>
                        {" "}
                        · 版本 {candidateAuthority.version} · digest{" "}
                        <code className="mf-automation-create-digest">
                          {candidateAuthority.digest}
                        </code>
                      </>
                    )}
                  </dd>
                  <dt>发布机制</dt>
                  <dd>
                    一次「保存」从当前读取的 Active
                    组合出精确后继并原子发布，无需单独的
                    Draft/验证/激活步骤，无关修改也不会捎带发布。
                  </dd>
                  {authorityModel.executionEffects && (
                    <>
                      <dt>已保存策略的可用效果</dt>
                      <dd>
                        {authorityModel.executionEffects.operations.join("、")}
                        。
                        {authorityModel.executionEffects.overwrite
                          ? "策略允许的覆盖仍需已有明确许可。"
                          : "不允许覆盖现有目标。"}
                        {authorityModel.executionEffects.sourceCleanup
                          ? "包含策略明确允许的源目录清理。"
                          : "不清理源目录。"}
                      </dd>
                    </>
                  )}
                </dl>
              </details>
            </ScrollRegion>

            <AutomationFormMessage
              messageKey={
                reviewCopy !== null
                  ? `review:${displayReviewState}`
                  : error !== null
                    ? `error:${error}`
                    : !authorityAvailable
                      ? "unavailable"
                      : notice !== null
                        ? `notice:${notice}`
                        : showIssues && validationIssues.length > 0
                          ? `issues:${validationIssues.length}:${validationIssues[0]?.fieldId ?? ""}`
                          : "none"
              }
              tone={
                reviewCopy !== null
                  ? displayReviewState === "failed"
                    ? "warning"
                    : "error"
                  : !authorityAvailable
                    ? "warning"
                    : error !== null
                      ? "error"
                      : notice !== null
                        ? "info"
                        : "error"
              }
              title={
                reviewCopy !== null
                  ? reviewCopy.title
                  : error !== null
                    ? "命令未完成"
                    : !authorityAvailable
                      ? "保存暂不可用"
                      : notice !== null
                        ? "保存状态"
                        : showIssues && validationIssues.length > 0
                          ? `有 ${validationIssues.length} 处输入需要修正`
                          : ""
              }
              reopenable={reviewCopy !== null}
              autoFocus={reviewCopy !== null || error !== null}
              attentionAttribute="edit"
              actions={null}
            >
              {reviewCopy !== null ? (
                <p>{reviewCopy.body}</p>
              ) : (
                <>
                  {error !== null && <p>{error}</p>}
                  {error === null && !authorityAvailable && (
                    <p>
                      无法读取确切的 Active 授权，因此暂不提供保存。请在 Active
                      配置可用后刷新。
                    </p>
                  )}
                  {error === null && authorityAvailable && notice !== null && (
                    <p>{notice}</p>
                  )}
                  {error === null &&
                    notice === null &&
                    showIssues &&
                    validationIssues.length > 0 && (
                      <ul>
                        {validationIssues.map((issue) => (
                          <li key={`${issue.fieldId}:${issue.message}`}>
                            {issue.label}：{issue.message}
                          </li>
                        ))}
                      </ul>
                    )}
                </>
              )}
            </AutomationFormMessage>

            <footer
              className="mf-automation-create-footer"
              data-reviewing={
                reviewCopy !== null || needsReview ? "true" : undefined
              }
            >
              <div className="mf-automation-create-footer-note">
                <span>
                  保存发布后返回自动化列表；运行一次请在任务列表对已保存的定义发起。
                </span>
              </div>
              <div className="mf-actions">
                <Button
                  type="button"
                  variant="secondary"
                  aria-disabled={busy || card.closing || undefined}
                  onClick={attemptClose}
                >
                  取消
                </Button>
                {(reviewCopy !== null || needsReview) && (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy || card.closing}
                    aria-busy={reviewChecking || undefined}
                    onClick={() => void reviewCurrentConfiguration()}
                  >
                    重新读取
                  </Button>
                )}
                <Button
                  type="submit"
                  data-automation-edit-primary="true"
                  aria-disabled={busy || card.closing || undefined}
                  disabled={
                    !busy &&
                    !card.closing &&
                    (candidate === null ||
                      !canManage ||
                      needsReview ||
                      restoredChange ||
                      candidateIsStale ||
                      reviewState !== null)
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
        </CardOpeningSurface>
      </AutomationCardShell>,
    );
  }
}
