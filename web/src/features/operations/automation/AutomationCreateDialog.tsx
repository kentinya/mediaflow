/**
 * The Automation creation dialog.
 *
 * It opens over the existing Automation list and renders the shared Chinese
 * definition card (V2-AUTO-013/014): one form submission carries the explicit
 * optional enablement choice — default off — and submits the existing checked
 * create command against the exact Active authority read for this dialog. It
 * never creates a Draft, runs work or mutates Storage. A lost create response
 * is retained as an unknown command identity and may only be reconciled from
 * durable evidence; it is never replayed.
 *
 * A proved reconciliation proves what the create command did at its own
 * revision; it never proves what the definition looks like now. The durable
 * current-state evidence read from the current Active decides whether the
 * feedback says "still current", "succeeded but later modified",
 * "no longer present" or "current state unconfirmable".
 */

import { readOpeningCard } from "../../../shared/ui/card-opening-read";
import { rememberDirectCard } from "../../../shared/navigation/direct-card";
import { useSilentOpeningEscape } from "../../../shared/ui/opening-escape";
import { useNotificationFormSignIn } from "../../../shared/auth/form-sign-in";
import {
  automationOpeningFailureDetail,
  automationOpeningUnauthorized,
  useAutomationQueryOpening,
  useAutomationUnauthorizedRecovery,
} from "./automation-opening";
import { CardOpeningSurface } from "../../../shared/ui/CardOpening";
import {
  COMMAND_TIMEOUT_MESSAGE,
  readAutomationPublication,
  startAutomationSaveSubmission,
} from "./automation-receipt";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthToken } from "../../../shared/api/auth-context";
import {
  automationRejectionResult,
  createAutomationDefinitionFocused,
  fetchAutomationFormAuthority,
} from "../../../shared/api/automation-api";
import type { ApiMutationFailureDetails as AutomationMutationFailureDetails } from "../../../shared/api/api-mutation";
import type { AutomationDefinitionDocumentModel } from "../../../entities/operations/automation";
import type { AutomationDefinitionFormAuthorityModel } from "../../../entities/operations/automation-lifecycle";
import { Button } from "../../../shared/ui/Button";
import { ScrollRegion } from "../../../shared/ui/scroll-area";
import { usePrincipalIdentity } from "../principal-identity-query";
import { newRequestId } from "../../../shared/api/request-id";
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
  initialCreateForm,
  newAutomationDefinitionId,
  sameAutomationDraft,
  publicationFormFromCreateForm,
  scheduleKindPatch,
  validateCreateForm,
  type AutomationCreateForm,
  type CreateFormIssue,
  type CreateScheduleKind,
} from "./automation-create-form";
import {
  readPendingAutomationPublication,
  writePendingAutomationPublication,
  type AutomationPublicationAuthority,
  type PendingAutomationPublication,
} from "./automation-publication-session";
import {
  readAutomationFormDraft,
  writeAutomationFormDraft,
} from "./automation-form-draft";

export interface AutomationCreateDialogProps {
  readonly onClose: () => void;
  readonly onFeedback?: (message: string, tone?: "error" | "warning") => void;
  /** The first confirmed reply started the list's required readback. */
  readonly onSaveConfirmed?: () => void;
  readonly onReceiptPending?: () => void;
  /** The eight second window closed; read the current inventory immediately. */
  readonly onTimeoutRead?: () => void;
  /** The timeout card has finished exiting; announce the timeout then. */
  readonly onTimeout?: () => void;
  /** One confirmed create for the list's current-readback handoff. */
  readonly onCreated: (
    definition: AutomationDefinitionDocumentModel | null,
  ) => void;
  /** The same confirmed create, announced as the card begins its exit. */
  readonly onSaveResult?: (
    definition: AutomationDefinitionDocumentModel,
  ) => void;
}

type CommandError =
  | { readonly kind: "local"; readonly message: string }
  | { readonly kind: "conflict"; readonly code: string }
  | {
      readonly kind: "rejected";
      readonly code: string;
      readonly details: AutomationMutationFailureDetails | undefined;
    };

const COMMAND_ERROR_ID = "automation-create-command-error";

/** The one field that owns the current schedule choice when it is rejected. */
function scheduleFieldId(schedule: CreateScheduleKind): string {
  switch (schedule) {
    case "interval":
      return "automation-create-interval";
    case "daily":
      return "automation-create-daily-time";
    case "weekly":
      return "automation-create-weekly-time";
    case "cron":
      return "automation-create-cron";
  }
}

function activeAuthority(
  authority: AutomationDefinitionFormAuthorityModel,
): AutomationPublicationAuthority {
  return {
    revisionId: authority.active.revisionId,
    version: authority.active.revisionSequence,
    digest: authority.active.digest,
  };
}

function failureStageLabel(stage: string | undefined): string | null {
  switch (stage) {
    case "read":
      return "读取当前配置";
    case "compose":
      return "组合候选";
    case "validate":
      return "校验输入";
    case "persist":
      return "保存配置";
    case "prepare":
      return "准备发布";
    case "activate":
      return "激活配置";
    default:
      return null;
  }
}

function commandErrorMessage(error: CommandError): {
  readonly title: string;
  readonly body: string;
} {
  switch (error.kind) {
    case "local":
      return { title: "无法创建", body: error.message };
    case "conflict":
      return {
        title: "创建未生效",
        body:
          error.code === "automation_definition_capacity"
            ? "已达到自动化任务上限，请先移除不用的任务。"
            : error.code === "automation_definition_duplicate"
              ? "内部 ID 已存在，配置没有被修改。输入已保留；请在诊断信息中重新生成 ID 后再创建。"
              : "当前配置已被其他操作更新，创建命令没有生效。输入、创建 ID 和启用选择已保留；请先重新核对当前配置，再明确创建。",
      };
    case "rejected": {
      const stage = failureStageLabel(error.details?.stage);
      const body =
        error.code === "automation_definition_invalid_field"
          ? "后端在组合候选时拒绝了这次输入，当前 Active 没有被改写。请先检查“运行时间”中的 Cron 表达式与 IANA 时区；如果仍然失败，再检查名称、来源范围与处理上限。输入和内部 ID 已保留；修正后可再次明确创建。"
          : error.code === "automation_execution_permission_required"
            ? "当前身份没有定时执行权限，创建并启用没有生效，当前 Active 没有被这次命令改写。输入、内部 ID 和启用选择已保留；可以先创建为停用，或改用有定时执行权限的身份提交。"
            : `${
                stage === null ? "后端拒绝了这次创建" : `在“${stage}”阶段被拒绝`
              }，当前 Active 没有被这次命令改写。输入和内部 ID 已保留，请按提示修正后再次明确创建。`;
      return { title: "创建未生效", body };
    }
  }
}

export function AutomationCreateDialog({
  onClose,
  onFeedback,
  onSaveConfirmed,
  onReceiptPending,
  onTimeoutRead,
  onTimeout,
  onCreated,
  onSaveResult,
}: AutomationCreateDialogProps) {
  const token = useAuthToken();
  const queryClient = useQueryClient();
  const returnToSignIn = useNotificationFormSignIn();
  const principalIdentity = usePrincipalIdentity();
  const principalId = principalIdentity.resolved
    ? principalIdentity.principalId
    : null;
  const browserZone = useMemo(() => browserTimeZone(), []);
  const diagnosticsRef = useRef<HTMLDetailsElement | null>(null);
  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  const initializedRef = useRef(false);
  const baselineFormRef = useRef<AutomationCreateForm | null>(null);

  const [form, setForm] = useState<AutomationCreateForm | null>(null);
  const [observedAuthority, setObservedAuthority] =
    useState<AutomationPublicationAuthority | null>(null);
  const [idGenerationFailed, setIdGenerationFailed] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [showIssues, setShowIssues] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // The main button's own progress mark. It starts only after the silent half
  // second and stays for its minimum even when the answer was already there.
  const [savingProgress, setSavingProgress] = useState(false);
  // Creation and Copy submit one immutable command: the fields are frozen from
  // the submit until the command's real outcome, and stay frozen through the
  // success exit, so later typing can never be silently discarded.
  const [submissionLocked, setSubmissionLocked] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [commandError, setCommandError] = useState<CommandError | null>(null);

  const [rechecking, setRechecking] = useState(false);
  const recheckRunRef = useRef(0);
  // A restored input or an explicit conflict needs one read-only review before
  // the next Save is enabled. The review never writes and never replaces input.
  const [needsReview, setNeedsReview] = useState(false);
  const [reviewState, setReviewState] = useState<AutomationReviewState | null>(
    null,
  );

  // Retain the exact submission for automatic readback, not a second create.
  const [pendingOverride, setPendingOverride] = useState<{
    readonly owner: string | null;
    readonly value: PendingAutomationPublication | null;
  } | null>(null);
  const pendingPublication =
    pendingOverride?.owner === principalId
      ? pendingOverride.value
      : readPendingAutomationPublication(principalId, "create");
  const setPendingPublication = (
    value: PendingAutomationPublication | null,
  ): boolean => {
    const recorded = writePendingAutomationPublication(
      principalId,
      "create",
      value,
    );
    setPendingOverride({ owner: principalId, value });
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
  const authorityResult = authorityQuery.data;
  const authorityModel =
    authorityResult !== undefined && authorityResult.ok
      ? authorityResult.model
      : null;
  const authorityFailed =
    authorityResult !== undefined && !authorityResult.ok
      ? authorityResult
      : null;

  const openError =
    form === null &&
    ((!authorityQuery.isFetching &&
      (authorityFailed !== null || authorityQuery.isError)) ||
      (authorityQuery.isError && !authorityQuery.isFetching) ||
      (!principalIdentity.resolved &&
        principalIdentity.reason === "unavailable"));
  const queryValues = [authorityQuery.error, authorityQuery.data];
  const unauthorized = automationOpeningUnauthorized(queryValues);
  useAutomationUnauthorizedRecovery(queryValues);
  const opening = useAutomationQueryOpening({
    subject: "automation:create",
    ready: form !== null,
    failed: openError,
    unauthorized,
  });
  useSilentOpeningEscape(opening.phase, () => {
    opening.cancel();
    onClose();
  });
  const openingDetail = automationOpeningFailureDetail(queryValues);
  const card = useAutomationCardExit({
    onClose,
    ready: opening.phase !== "reading",
    shouldBlockLeave: () => submittingRef.current,
    isSubmitting: () => submittingRef.current,
    hasUnsavedInput: () => dirty && pendingPublication === null,
    onDiscardCommitted: () => {
      setDirty(false);
      writeAutomationFormDraft(principalId, "create", "", null);
    },
    focusReturnId: "automation-create-entry",
  });

  // Initialize only once the authority and principal have been read.
  useEffect(() => {
    if (initializedRef.current) return;
    if (
      !authorityQuery.isFetchedAfterMount ||
      pendingPublication !== null ||
      authorityModel === null ||
      !principalIdentity.resolved
    ) {
      return;
    }
    initializedRef.current = true;
    queueMicrotask(() => {
      if (!mountedRef.current) return;
      const retained = readAutomationFormDraft(principalId, "create", "");
      const id = retained?.form.id ?? newAutomationDefinitionId();
      if (retained === null && id === null) {
        setIdGenerationFailed(true);
      }
      const baseline = initialCreateForm({
        id: retained?.form.id ?? id ?? "",
        timeZone: browserZone.timeZone,
      });
      baselineFormRef.current = retained?.baseline ?? baseline;
      setForm(retained?.form ?? baseline);
      setDirty(retained !== null);
      setNeedsReview(retained !== null);
      setObservedAuthority(activeAuthority(authorityModel));
    });
  }, [
    authorityModel,
    authorityQuery.isFetchedAfterMount,
    browserZone.timeZone,
    pendingPublication,
    principalId,
    principalIdentity.resolved,
  ]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const validationIssues: readonly CreateFormIssue[] = useMemo(
    () =>
      form !== null && authorityModel !== null
        ? validateCreateForm(form, authorityModel)
        : [],
    [form, authorityModel],
  );

  function focusCommandError() {
    window.requestAnimationFrame(() => {
      const message = document.getElementById(COMMAND_ERROR_ID);
      const close =
        message?.querySelector<HTMLElement>(".mf-modal-close") ?? null;
      (close ?? message)?.focus({ preventScroll: true });
    });
  }

  const { attemptClose, beginExit } = card;

  const hasForm = form !== null;
  useEffect(() => {
    if (opening.phase === "reading" || !hasForm) return;
    card.layerRef.current
      ?.querySelector<HTMLElement>(".mf-automation-create-close")
      ?.focus({ preventScroll: true });
  }, [card.layerRef, hasForm, opening.phase]);

  function updateFields(patch: Partial<AutomationCreateForm>) {
    if (form === null || submissionLocked || card.closing) return;
    const next = { ...form, ...patch };
    setForm(next);
    setDirty(!sameAutomationDraft(next, baselineFormRef.current));
    setCommandError((current) =>
      current !== null &&
      (current.kind === "conflict" ||
        current.kind === "rejected" ||
        current.kind === "local")
        ? null
        : current,
    );
  }

  function updateSchedule(schedule: CreateScheduleKind) {
    if (form === null) return;
    updateFields(scheduleKindPatch(form, schedule));
  }

  function regenerateId() {
    if (pendingPublication !== null || submissionLocked || card.closing) return;
    const id = newAutomationDefinitionId();
    if (id === null) {
      setIdGenerationFailed(true);
      setCommandError({
        kind: "local",
        message:
          "当前浏览器无法提供安全的随机源，因此不能生成内部 ID。系统不会使用弱随机或时间戳代替；请刷新页面后重试。",
      });
      focusCommandError();
      return;
    }
    setIdGenerationFailed(false);
    setForm((current) => (current === null ? current : { ...current, id }));
    setCommandError(null);
    setNotice("已生成新的内部 ID。");
  }

  async function recheckAuthority() {
    const run = ++recheckRunRef.current;
    setRechecking(true);
    setCommandError(null);
    // Read this review's own configuration. Query cache may still hold the
    // values this card opened with when a refetch is interrupted.
    const result = await readOpeningCard((read) =>
      fetchAutomationFormAuthority(token, read),
    ).catch(() => null);
    if (!mountedRef.current || run !== recheckRunRef.current) return;
    setRechecking(false);
    if (result !== null && result.ok) {
      // The fields, validation and next Save all use this same reviewed
      // configuration, exactly like the Copy card's successful review.
      queryClient.setQueryData(
        ["operations.automation-lifecycle-authority", token],
        result,
      );
      setObservedAuthority(activeAuthority(result.model));
      setNeedsReview(false);
      setReviewState(null);
      setCommandError(null);
      setNotice(null);
      onFeedback?.("已核对当前配置。");
      window.requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>('[data-automation-create-primary="true"]')
          ?.focus({ preventScroll: true }),
      );
    } else {
      setNeedsReview(true);
      setReviewState("failed");
      setCommandError(null);
      setNotice(null);
      focusCommandError();
    }
  }

  function focusFirstIssue(issues: readonly CreateFormIssue[]) {
    const first = issues[0];
    if (first === undefined) return;
    if (first.fieldId === "automation-create-id") {
      if (diagnosticsRef.current !== null) diagnosticsRef.current.open = true;
    }
    window.requestAnimationFrame(() => {
      document.getElementById(first.fieldId)?.focus();
    });
  }

  function raiseLocalError(message: string) {
    setCommandError({ kind: "local", message });
    focusCommandError();
  }

  function submit() {
    if (
      form === null ||
      authorityModel === null ||
      submittingRef.current ||
      card.closing ||
      pendingPublication !== null
    ) {
      return;
    }
    setShowIssues(true);
    if (validationIssues.length > 0) {
      setCommandError(null);
      focusFirstIssue(validationIssues);
      return;
    }
    if (!principalIdentity.resolved) {
      raiseLocalError(
        principalIdentity.reason === "loading"
          ? "正在确认当前登录身份；确认后才能安全保留未决创建命令。请稍后重试。"
          : "当前登录身份暂不可用，暂时不能创建。请稍后刷新重试；输入已保留。",
      );
      return;
    }
    if (!authorityModel.actions.create) {
      raiseLocalError(
        "当前登录身份没有创建自动化任务的权限。没有提交任何配置修改；请使用有权限的身份重试。",
      );
      return;
    }
    if (form.enabled && !authorityModel.actions.createEnabled) {
      raiseLocalError(
        authorityModel.actionReasons?.createEnabled ??
          "当前身份没有定时执行权限，不能创建并启用。没有提交任何配置修改；可以先创建为停用。",
      );
      return;
    }
    if (observedAuthority === null) {
      raiseLocalError("当前 Active 配置尚未读取完成，不能创建。请刷新后重试。");
      return;
    }
    const candidate = buildCreateCandidate(form);
    if (candidate === null) {
      raiseLocalError("时间计划无法转换为现有字段，请检查后重试。");
      return;
    }
    const requestId = newRequestId();
    if (requestId === null) {
      raiseLocalError(
        "当前浏览器无法生成这次保存的请求身份，本次保存未提交。请刷新页面后重试；输入和内部 ID 已保留。",
      );
      return;
    }
    const submittedForm = publicationFormFromCreateForm(form);
    const submittedAuthority = observedAuthority;
    const intent = {
      definitionId: form.id.trim(),
      action: "create" as const,
      form: submittedForm,
      authority: submittedAuthority,
      requestId,
    };
    if (!setPendingPublication(intent)) {
      raiseLocalError(
        "浏览器无法保存这次创建的核对信息，本次创建未提交。请释放浏览器存储空间后重新打开本卡；输入和内部 ID 已保留。",
      );
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setSavingProgress(false);
    setSubmissionLocked(true);
    setCommandError(null);
    setNotice(null);
    startAutomationSaveSubmission({
      send: () =>
        createAutomationDefinitionFocused(token, {
          object: candidate,
          authority: {
            expectedRevisionId: submittedAuthority.revisionId,
            expectedVersion: submittedAuthority.version,
            expectedDigest: submittedAuthority.digest,
          },
          // The explicit enablement choice rides beside the candidate;
          // omitting it keeps a disabled create, and only a true selection is
          // ever sent.
          enabled: form.enabled === true ? true : undefined,
          requestId,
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
      onOutcome: (outcome) => {
        if (!mountedRef.current || outcome.kind === "abandoned") return;
        submittingRef.current = false;
        setSubmitting(false);
        // A leave attempted while the command was still in flight is released
        // together with the result, so the operator sees the real outcome first.
        card.releaseBlockedNavigation();
        if (outcome.kind === "timeout") {
          // The retained command reached its deadline without a provable
          // outcome. The operator gets only the timeout statement and the
          // current inventory; this request is never read or resent again.
          setPendingPublication(null);
          writeAutomationFormDraft(principalId, "create", "", null);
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
          const published = outcome.proof.publication?.definition ?? null;
          setPendingPublication(null);
          writeAutomationFormDraft(principalId, "create", "", null);
          card.bypassBlockerRef.current = true;
          // The list compares its one current readback against the proved
          // publication, exactly as it does for an ordinary reply.
          if (published !== null) onSaveResult?.(published);
          beginExit(published === null ? onClose : () => onCreated(published));
          return;
        }
        const { result } = outcome;
        if (result.ok) {
          const definition = result.model.definition;
          setPendingPublication(null);
          writeAutomationFormDraft(principalId, "create", "", null);
          // The list's top-right toast carries the confirmed-save/current
          // readback feedback. The card keeps the exact submitted presentation
          // through its exit.
          setDirty(false);
          card.bypassBlockerRef.current = true;
          if (definition !== null) onSaveResult?.(definition);
          beginExit(() => onCreated(definition));
          return;
        }
        setSavingProgress(false);
        if (result.status === 401) {
          // The write was definitively refused before publication. The
          // submitted input, the values it was measured against and the
          // internal ID are ordinary unsaved input, retained for this
          // confirmed principal only; the next save is another explicit click
          // after the formal sign-in returns here.
          setPendingPublication(null);
          rememberDirectCard("automation", { kind: "new", owner: token });
          if (principalId !== null)
            writeAutomationFormDraft(principalId, "create", "", {
              form,
              baseline: baselineFormRef.current ?? form,
            });
          returnToSignIn();
          return;
        }
        // A proved rejection releases the retained command; the input and ID
        // stay exactly as submitted so a correction never masquerades as a
        // retry.
        setPendingPublication(null);
        setSubmissionLocked(false);
        if (result.status === 409) {
          setCommandError({ kind: "conflict", code: result.code });
          setNeedsReview(true);
          if (
            result.code !== "automation_definition_duplicate" &&
            result.code !== "automation_definition_capacity"
          ) {
            setReviewState("conflict");
          }
          focusCommandError();
          return;
        }
        if (result.status === 403) {
          setCommandError({
            kind: "local",
            message:
              "本次未保存：当前账号没有创建自动化任务的权限。输入和内部 ID 已保留；请改用具备配置管理与激活权限的账号。",
          });
          focusCommandError();
          return;
        }
        setCommandError({
          kind: "rejected",
          code: result.code,
          details: result.details,
        });
        if (result.code === "automation_definition_invalid_field") {
          // The time plan is the only candidate part the ordinary controls do
          // not fully validate for the backend, so the correction is located
          // there.
          const fieldId = scheduleFieldId(form.schedule);
          window.requestAnimationFrame(() => {
            const field = document.getElementById(fieldId);
            const message = document.getElementById(COMMAND_ERROR_ID);
            const close =
              message?.querySelector<HTMLElement>(".mf-modal-close") ?? null;
            (field ?? close ?? message)?.focus({ preventScroll: true });
          });
          return;
        }
        focusCommandError();
      },
    });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submit();
  }

  const libraryOptions =
    authorityModel === null
      ? []
      : authorityModel.resourceLibraries.filter((item) => item.enabled);
  const inFlight = submitting;
  const createDisabledReason = !authorityModel?.actions.create
    ? "当前登录身份没有创建自动化任务的权限。"
    : idGenerationFailed
      ? "无法生成内部 ID，请刷新后重试。"
      : libraryOptions.length === 0
        ? "没有已启用的资源库。请先在资源库设置中启用一个资源库。"
        : null;
  const footerNote =
    createDisabledReason ??
    (form?.enabled
      ? "将创建并启用：保存后按计划定时运行；运行一次请在任务列表发起。"
      : "创建后未启用，可在列表中启用或运行一次。");
  const scheduleRejected =
    commandError !== null &&
    commandError.kind === "rejected" &&
    commandError.code === "automation_definition_invalid_field";
  const commandErrorCopy =
    commandError === null ? null : commandErrorMessage(commandError);
  // An in-flight create keeps the card exactly as submitted: a retained
  // command is not yet an unknown result and must not be presented as one.
  const commandErrorCode =
    commandError === null || commandError.kind === "local"
      ? null
      : commandError.code;
  const commandErrorActions =
    commandError === null ? null : (
      <>
        {scheduleRejected && form !== null && (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              window.requestAnimationFrame(() => {
                document
                  .getElementById(scheduleFieldId(form.schedule))
                  ?.focus();
              });
            }}
          >
            检查时间计划
          </Button>
        )}
        {commandError.kind === "conflict" &&
          commandError.code === "automation_definition_duplicate" && (
            <Button type="button" variant="secondary" onClick={regenerateId}>
              重新生成内部 ID
            </Button>
          )}
      </>
    );
  const validationMessage =
    showIssues && validationIssues.length > 0 ? (
      <ul>
        {validationIssues.map((issue) => (
          <li key={`${issue.fieldId}:${issue.message}`}>
            {issue.label}：{issue.message}
          </li>
        ))}
      </ul>
    ) : null;
  // Feedback floats over the form without moving the fields or footer.
  const messageState: {
    readonly key: string;
    readonly tone: "error" | "warning" | "info";
    readonly title: string;
    readonly body: string;
    readonly details: ReactNode;
    readonly actions: ReactNode;
    readonly reopenable: boolean;
    readonly autoFocus: boolean;
  } =
    reviewState !== null
      ? {
          key: `review:${reviewState}`,
          tone: reviewState === "failed" ? "warning" : "error",
          title: AUTOMATION_REVIEW_COPY[reviewState].title,
          body: AUTOMATION_REVIEW_COPY[reviewState].body,
          details: null,
          actions: null,
          reopenable: true,
          autoFocus: true,
        }
      : commandError !== null && commandErrorCopy !== null
        ? {
            key: `error:${commandError.kind}:${commandErrorCode ?? ""}`,
            tone: "error",
            title: commandErrorCopy.title,
            body: commandErrorCopy.body,
            details: null,
            actions: commandErrorActions,
            reopenable: false,
            autoFocus: !scheduleRejected,
          }
        : notice !== null
          ? {
              key: notice,
              tone: "info",
              title: "创建状态",
              body: notice,
              details: null,
              actions: null,
              reopenable: false,
              autoFocus: false,
            }
          : showIssues && validationIssues.length > 0
            ? {
                key: `issues:${validationIssues.length}:${validationIssues[0]?.fieldId ?? ""}`,
                tone: "error",
                title: `有 ${validationIssues.length} 处输入需要修正`,
                body: "",
                details: validationMessage,
                actions: null,
                reopenable: false,
                autoFocus: false,
              }
            : {
                key: "none",
                tone: "info",
                title: "",
                body: "",
                details: null,
                actions: null,
                reopenable: false,
                autoFocus: false,
              };
  // The message layer needs a mounted form to float above; without one (the
  // permission read, the loading shell) its own alert stays inline.
  const hasMessage = messageState.key !== "none";

  useEffect(() => {
    if (form === null && pendingPublication !== null) {
      onReceiptPending?.();
      onClose();
    }
  }, [form, pendingPublication, onReceiptPending, onClose]);

  const compact = opening.phase !== "ready";
  useEffect(() => {
    if (compact && opening.phase !== "reading") {
      card.layerRef.current
        ?.querySelector<HTMLElement>(".mf-automation-create-close")
        ?.focus({ preventScroll: true });
    }
  }, [card.layerRef, compact, opening.phase]);
  if (
    opening.phase === "reading" ||
    (opening.phase === "failed" && unauthorized)
  )
    return null;
  return (
    <>
      <AutomationCardShell
        layerRef={card.layerRef}
        closing={card.closing || card.formExiting}
        hidden={card.formHidden}
        inert={card.formInert}
        busy={submitting || opening.phase === "loading"}
        compact={compact}
        openingShown={opening.shown}
        answered={compact && opening.phase !== "loading"}
        title={
          compact && opening.phase !== "loading" ? "读取失败" : "新建自动化任务"
        }
        titleId="automation-create-title"
        description="设置来源、运行时间与启用状态；创建本身不会扫描、整理或运行媒体文件。"
        closeLabel="关闭新建自动化任务"
        closeDisabled={submitting || card.closing}
        onRequestClose={attemptClose}
      >
        <CardOpeningSurface
          phase={
            compact
              ? (opening.phase as "loading" | "failed" | "timeout")
              : "ready"
          }
          shown={opening.shown}
          detail={opening.phase === "failed" ? openingDetail : null}
        >
          {!compact && form !== null && authorityModel !== null && (
            <form
              className="mf-automation-create-form"
              onSubmit={handleSubmit}
              noValidate
            >
              <ScrollRegion className="mf-automation-create-scroll" axis="y">
                <AutomationDefinitionFormFields
                  mode="create"
                  locked={submissionLocked}
                  form={form}
                  authority={authorityModel}
                  issues={validationIssues}
                  showIssues={showIssues}
                  scheduleRejected={scheduleRejected}
                  onPatch={updateFields}
                  onScheduleKind={updateSchedule}
                />

                <details
                  className="mf-automation-create-diagnostics"
                  ref={diagnosticsRef}
                >
                  <summary>诊断信息（内部 ID 与发布机制）</summary>
                  <dl>
                    <dt>内部 ID</dt>
                    <dd>
                      <code id="automation-create-id" tabIndex={-1}>
                        {form.id.length > 0 ? form.id : "未生成"}
                      </code>{" "}
                      {
                        <Button
                          type="button"
                          variant="secondary"
                          aria-disabled={
                            submissionLocked || card.closing || undefined
                          }
                          onClick={regenerateId}
                        >
                          重新生成 ID
                        </Button>
                      }
                    </dd>
                    <dt>创建依据的 Active</dt>
                    <dd>
                      <code>{observedAuthority?.revisionId ?? "尚未读取"}</code>
                      {observedAuthority !== null && (
                        <>
                          {" "}
                          · 版本 {observedAuthority.version} · digest{" "}
                          <code className="mf-automation-create-digest">
                            {observedAuthority.digest}
                          </code>
                        </>
                      )}
                    </dd>
                    <dt>发布机制</dt>
                    <dd>
                      一次明确创建直接提交经过后端校验的候选并原子发布；不创建
                      Draft，不运行任务。选择“启用定时计划”后，同一次创建会按共享的发布链路完成启用。
                    </dd>
                  </dl>
                </details>
              </ScrollRegion>

              <AutomationFormMessage
                messageKey={hasMessage ? messageState.key : "none"}
                tone={messageState.tone}
                title={messageState.title}
                reopenable={messageState.reopenable}
                autoFocus={messageState.autoFocus}
                id={COMMAND_ERROR_ID}
                attentionAttribute="create"
                actions={messageState.actions}
              >
                {messageState.body.length > 0 && <p>{messageState.body}</p>}
                {messageState.details}
              </AutomationFormMessage>

              <footer
                className="mf-automation-create-footer"
                data-reviewing={
                  reviewState !== null || needsReview ? "true" : undefined
                }
              >
                <div className="mf-automation-create-footer-note">
                  <span>{footerNote}</span>
                </div>
                <div className="mf-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    aria-disabled={inFlight || card.closing || undefined}
                    onClick={attemptClose}
                  >
                    取消
                  </Button>
                  {(needsReview ||
                    reviewState !== null ||
                    (commandError?.kind === "conflict" &&
                      commandError.code !== "automation_definition_duplicate" &&
                      commandError.code !==
                        "automation_definition_capacity")) && (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={card.closing}
                      aria-busy={rechecking || undefined}
                      onClick={() => void recheckAuthority()}
                    >
                      重新读取
                    </Button>
                  )}
                  <Button
                    type="submit"
                    data-automation-create-primary="true"
                    aria-disabled={inFlight || card.closing || undefined}
                    disabled={
                      !inFlight &&
                      !card.closing &&
                      (createDisabledReason !== null ||
                        needsReview ||
                        reviewState !== null)
                    }
                    progress={{
                      shown: savingProgress,
                      label: "正在保存",
                      idleLabel: form.enabled ? "创建并启用" : "创建任务",
                    }}
                  >
                    {form.enabled ? "创建并启用" : "创建任务"}
                  </Button>
                </div>
              </footer>
            </form>
          )}
        </CardOpeningSurface>
        {compact && (
          <footer className="mf-automation-create-footer">
            <div className="mf-actions">
              <Button type="button" variant="primary" onClick={onClose}>
                关闭
              </Button>
            </div>
          </footer>
        )}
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
