/**
 * V2 Webhook definition create card.
 *
 * The card opens over the Notification definition list. It composes the
 * existing managed configuration object route: the bounded document is
 * validated and published as the new immutable Active at its advertised
 * optimistic version. Only canonical Webhook fields are submitted; the
 * server's canonical validator rejects unknown fields, literal secrets, unsafe
 * schemes and credential-bearing endpoint components, so the client mirrors
 * those bounds for friction-free input but never becomes the authority.
 *
 * One Save sends exactly one checked create command against the exact Active
 * this card read:
 *
 * - field refusals and a used identifier keep the input and expand the block;
 * - a changed Active holds the card behind one explicit read-only check;
 * - a lost receipt is settled only by that request's own durable evidence
 *   inside the shared eight second window, never by matching values or a later
 *   publication;
 * - a settled save closes the card, states one short notice and reads the real
 *   Active inventory; the published row is the row the server read back.
 *
 * Without an Active baseline the card renders no fillable form: it explains
 * the exact next action and never lets pointer or keyboard reach an invalid
 * submission.
 */

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useAuthGeneration, useAuthToken } from "../../shared/api/auth-context";
import {
  createWebhookDefinition,
  fetchAuthenticatedPrincipal,
  testWebhookDefinitionForm,
} from "../../shared/api/api-client";
import {
  notificationListQueryOptions,
  readNotificationIdentifierTaken,
} from "./notification-query";
import { useAuthorizedReadAuthorityRecovery } from "../../shared/auth/AuthorizedReadBoundary";
import { useNotificationFormSignIn } from "./notification-form-sign-in";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { Button } from "../../shared/ui/Button";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  buildWebhookObject,
  notificationReasonLabel,
  sameWebhookForm,
  webhookFormIssueFor,
  webhookFormIssues,
  webhookIdentifierIssue,
  type WebhookFormValues,
  isUnknownCommandResult,
  unknownTestMessage,
} from "./notification-presentation";
import {
  NotificationCard,
  NotificationCardStatus,
  NotificationDiscardConfirmation,
  NotificationSaveReview,
  NotificationSaveChecked,
  NOTIFICATION_SAVE_REVIEW_CHECK_ID,
  notificationSaveConflictFeedback,
  notificationSavePreflightFailure,
  notificationSaveSignInFeedback,
  type NotificationSaveReviewState,
  useLastSuccessfulRead,
  useNotificationCardGuard,
  useNotificationSaveFailure,
} from "./notification-card";
import { useNotificationQueryOpening } from "./notification-opening";
import {
  NotificationWebhookFormFields,
  webhookFormFieldId,
} from "./NotificationWebhookFormFields";
import {
  startNotificationSubmission,
  type NotificationSubmission,
} from "./notification-submission";
import {
  newNotificationSubmissionId,
  notificationApplyScope,
  notificationPublicationAnswered,
  notificationPublicationFailure,
  notificationPublicationFieldIssue,
  readNotificationApply,
  retainNotificationApply,
  type PendingNotificationApply,
} from "./notification-publication";
import {
  clearNotificationFormDraft,
  readNotificationFormDraft,
  writeNotificationFormDraft,
} from "./notification-form-draft";
import {
  notificationFormOutcomeState,
  type NotificationFormOutcome,
} from "./notification-form-result";
import { authStore } from "../../shared/api/auth-store";

const INITIAL_FORM: WebhookFormValues = {
  url: "",
  secretEnv: "",
  events: [],
  enabled: true,
  timeoutSeconds: "10",
  maxAttempts: "5",
  baseRetrySeconds: "5",
  maxRetrySeconds: "300",
};

const ALL_FORM_FIELDS = [
  "url",
  "secretEnv",
  "events",
  "timeoutSeconds",
  "maxAttempts",
  "baseRetrySeconds",
  "maxRetrySeconds",
] as const;

const NUMBER_FIELDS: ReadonlySet<string> = new Set([
  "timeoutSeconds",
  "maxAttempts",
  "baseRetrySeconds",
  "maxRetrySeconds",
]);

export function NotificationNewPage() {
  const token = useAuthToken();
  const returnToSignIn = useNotificationFormSignIn();
  const navigate = useNavigate();
  const [webhookId, setWebhookId] = useState("");
  const [idRefusal, setIdRefusal] = useState<{
    readonly id: string;
    readonly revisionId: string;
  } | null>(null);
  const [form, setForm] = useState<WebhookFormValues>(INITIAL_FORM);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [showIssues, setShowIssues] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{
    readonly context: string;
    readonly success: boolean;
    readonly message: string;
  } | null>(null);
  const [refusalStage, setRefusalStage] = useState<"create" | "test" | null>(
    null,
  );
  const [checkRequired, setCheckRequired] = useState(false);
  const [saveReview, setSaveReview] =
    useState<NotificationSaveReviewState>(null);
  const {
    feedback: saveFailure,
    fieldIssue: saveFieldIssue,
    setFeedback: setSaveFailure,
    refuseField: refuseSaveField,
    changeFields: changeSaveFields,
  } = useNotificationSaveFailure();
  const [saveChecked, setSaveChecked] = useState(false);
  const [checkAfterSignIn, setCheckAfterSignIn] = useState(false);
  const [checking, setChecking] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [locked, setLocked] = useState(false);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [filledDraft, setFilledDraft] = useState(false);
  /** This request settled the card: its input is never retained after it. */
  const sealed = useRef(false);

  const submissionRef = useRef<NotificationSubmission | null>(null);
  const authGeneration = useAuthGeneration();
  const generationRef = useRef(authGeneration);
  useEffect(() => {
    generationRef.current = authGeneration;
  }, [authGeneration]);
  useEffect(
    () => () => {
      submissionRef.current?.stop();
      submissionRef.current = null;
    },
    [],
  );

  const principalQuery = useQuery({
    queryKey: ["authenticated-principal", authGeneration],
    queryFn: () => fetchAuthenticatedPrincipal(token),
    enabled: token !== null,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 60_000,
  });
  const principalId = principalQuery.data?.principalId ?? null;

  const query = useQuery(notificationListQueryOptions(token));
  useAuthorizedReadAuthorityRecovery(query);
  // The create card opens with the same half second / two seconds / eight
  // seconds rules as every other read card; a settled re-read never replays it.
  // Both a thrown read and the bounded failure document the API publishes for
  // an unavailable service are one settled failure of this opening; only a real
  // inventory opens the create form.
  const inventoryReadFailed = query.isError || query.data?.ok === false;
  const opening = useNotificationQueryOpening({
    subject: token === null ? "anonymous" : "create",
    pending: query.data === undefined && !query.isError,
    failed: inventoryReadFailed,
  });

  const livePage = query.data?.ok === true ? query.data.model : null;
  const page = useLastSuccessfulRead(livePage);
  const readDegraded = livePage === null && page !== null;
  const create = page?.actions.create ?? null;
  const activeConfiguration = page?.activeConfiguration ?? null;
  const createReady =
    page !== null && create?.available === true && activeConfiguration !== null;
  const [reviewed, setReviewed] = useState<{
    revisionId: string;
    version: number;
  } | null>(null);
  const revisionId = (reviewed ?? activeConfiguration)?.revisionId ?? null;
  const revisionVersion = (reviewed ?? activeConfiguration)?.version ?? null;

  const createMutation = useMutation({
    mutationFn: (input: {
      revisionId: string;
      expectedVersion: number;
      object: Record<string, unknown>;
      submissionId: string;
    }) =>
      createWebhookDefinition(token, {
        revisionId: input.revisionId,
        expectedVersion: input.expectedVersion,
        object: input.object,
        submissionId: input.submissionId,
      }),
    retry: false,
    onMutate: () => {
      setError(null);
    },
  });

  const testMutation = useMutation({
    mutationFn: (input: {
      context: string;
      webhook: Record<string, unknown>;
      revisionId: string;
      revisionVersion: number;
    }) =>
      testWebhookDefinitionForm(token, {
        webhookId: webhookId.trim(),
        webhook: input.webhook,
        expectedRevisionId: input.revisionId,
        expectedVersion: input.revisionVersion,
      }),
    retry: false,
    onMutate: () => {
      setError(null);
      setTestResult(null);
    },
    onSuccess: (result, input) => {
      if (result.ok) {
        setRefusalStage(null);
        setCheckRequired(false);
        setTestResult({
          context: input.context,
          success: result.model.outcome === "success",
          message:
            result.model.outcome === "success"
              ? `签名测试成功。${result.model.message} 下一步：${result.model.nextAction}`
              : `签名测试失败。${result.model.message} 下一步：${result.model.nextAction}`,
        });
        return;
      }
      if (result.code === "configuration_version_conflict") {
        setTestResult(null);
        setRefusalStage("test");
        setCheckRequired(true);
        setError("生效配置已更新，测试请求未发往接收方。请先核对当前配置。");
        return;
      }
      setRefusalStage(null);
      setCheckRequired(false);
      if (isUnknownCommandResult(result.status, result.code)) {
        setTestResult({
          context: input.context,
          success: false,
          message: unknownTestMessage(),
        });
        return;
      }
      if (result.status === 401) {
        setError(
          "登录已过期，本次签名测试未发送。重新登录后回到本卡核对输入。",
        );
        return;
      }
      if (result.status === 403) {
        setError("当前账号没有发送签名测试的权限；本次没有发出测试。");
        return;
      }
      setError(`测试没有执行（${result.code}）。`);
    },
  });

  const closeCard = () => {
    submissionRef.current?.stop();
    submissionRef.current = null;
    void navigate({ to: "/operations/notifications" });
  };
  const dirty =
    webhookId.trim().length > 0 || !sameWebhookForm(form, INITIAL_FORM);
  const busy = locked || testMutation.isPending;
  const guard = useNotificationCardGuard({
    busy,
    dirty,
    onClose: closeCard,
    onDiscard: () => {
      clearNotificationFormDraft(
        principalId,
        notificationApplyScope("create", ""),
      );
      setWebhookId("");
      setIdRefusal(null);
      setForm(INITIAL_FORM);
      setTouched(new Set());
      setShowIssues(false);
      setError(null);
      setRefusalStage(null);
      setCheckRequired(false);
      setDraftNotice(null);
    },
    firstFieldId: "notification-new-id",
    fallbackFocusId: "notification-definitions-background",
    painted: opening.phase !== "reading",
  });

  /* eslint-disable react-hooks/set-state-in-effect */
  // A retained draft is input only: it restores exactly what was reviewed with
  // the baseline it was reviewed against, and it never writes. When the current
  // Active has moved, the input stays and this card asks for one explicit
  // current-configuration check before it may save.
  useEffect(() => {
    if (
      sealed.current ||
      filledDraft ||
      principalId === null ||
      activeConfiguration === null
    )
      return;
    const draft = readNotificationFormDraft(
      principalId,
      notificationApplyScope("create", ""),
    );
    setFilledDraft(true);
    setReviewed(
      draft === null
        ? activeConfiguration
        : { revisionId: draft.revisionId, version: draft.version },
    );
    if (draft === null) return;
    setCheckAfterSignIn(draft.checkAfterSignIn === true);
    setWebhookId(draft.subject);
    setForm(draft.form);
    const matches =
      activeConfiguration !== null &&
      activeConfiguration.revisionId === draft.revisionId &&
      activeConfiguration.version === draft.version;
    setCheckRequired(!matches || draft.checkAfterSignIn === true);
    if (draft.checkAfterSignIn) {
      setSaveReview(notificationSaveSignInFeedback);
    } else {
      setDraftNotice(
        matches
          ? "已恢复未保存的输入。"
          : "已恢复未保存的输入。请先核对当前配置。",
      );
    }
  }, [activeConfiguration, filledDraft, principalId]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Every reviewed change is retained as input for this exact card, so a
  // reload or a formal sign-in continuation returns the operator's own form.
  useEffect(() => {
    if (sealed.current) return;
    if (
      principalId === null ||
      revisionId === null ||
      revisionVersion === null ||
      locked
    ) {
      return;
    }
    if (webhookId.trim().length === 0 && sameWebhookForm(form, INITIAL_FORM)) {
      return;
    }
    writeNotificationFormDraft(
      principalId,
      notificationApplyScope("create", ""),
      {
        kind: "create",
        subject: webhookId.trim(),
        revisionId,
        version: revisionVersion,
        form,
        checkAfterSignIn,
      },
    );
  }, [
    checkAfterSignIn,
    form,
    locked,
    principalId,
    revisionId,
    revisionVersion,
    webhookId,
  ]);

  const issues = webhookFormIssues(form);
  const fieldIssue = (field: string): string | null =>
    saveFieldIssue?.field === field
      ? saveFieldIssue.message
      : showIssues || touched.has(field)
        ? webhookFormIssueFor(issues, field as (typeof ALL_FORM_FIELDS)[number])
        : null;
  const markTouched = (field: string) =>
    setTouched((previous) => new Set(previous).add(field));

  const identifier = webhookId.trim();
  const invalidIdentifier = webhookIdentifierIssue(identifier) !== null;
  const identifierInUse =
    (idRefusal?.id === identifier && idRefusal.revisionId === revisionId) ||
    livePage?.items.some((item) => item.document.id === identifier) === true;
  const identifierIssue = identifierInUse
    ? "标识符已被占用。请更换标识符，再保存。"
    : (showIssues || touched.has("id")) && invalidIdentifier
      ? webhookIdentifierIssue(identifier)
      : null;
  const testContext = JSON.stringify([
    revisionId,
    revisionVersion,
    webhookId.trim(),
    form.url,
    form.secretEnv,
  ]);

  const checkCurrent = async () => {
    if (checking || busy) return;
    const report = (title: string, message: string) => {
      if (saveReview === null) setError(message);
      else setSaveReview({ title, message });
    };
    setChecking(true);
    try {
      const refreshed = await query.refetch();
      const latest =
        refreshed.status === "success" && refreshed.data?.ok === true
          ? refreshed.data.model
          : null;
      if (latest === null) {
        report(
          "暂无法核对",
          "核对没有完成：读取当前配置失败，输入仍保留。恢复读取后再核对。",
        );
        return;
      }
      if (
        latest.actions.create.available !== true ||
        latest.activeConfiguration === null
      ) {
        report(
          "当前配置不可用",
          "当前没有可发布 Webhook 的生效配置；本次没有保存。请先处理配置状态，输入仍保留。",
        );
        return;
      }
      if (saveReview !== null) {
        const taken =
          latest.items.some((item) => item.document.id === identifier) ||
          (latest.truncated &&
            !invalidIdentifier &&
            (await readNotificationIdentifierTaken(token, identifier)));
        setIdRefusal(
          taken
            ? {
                id: identifier,
                revisionId: latest.activeConfiguration.revisionId,
              }
            : null,
        );
        setSaveChecked(true);
      } else {
        setDraftNotice(
          `已核对当前配置（版本 ${latest.activeConfiguration.version}）。确认后再明确保存。`,
        );
      }
      setReviewed(latest.activeConfiguration);
      setCheckAfterSignIn(false);
      setCheckRequired(false);
      setSaveReview(null);
      setError(null);
    } catch {
      report(
        "暂无法核对",
        "核对没有完成：读取当前配置失败，输入仍保留。恢复读取后再核对。",
      );
    } finally {
      setChecking(false);
    }
  };

  const finish = (outcome: NotificationFormOutcome) => {
    // This card is settled: nothing of it may be retained or restored again.
    sealed.current = true;
    guard.closeAfterCommand(() => {
      void navigate({
        to: "/operations/notifications",
        state: notificationFormOutcomeState(outcome) as never,
      });
    });
  };

  const submit = () => {
    if (
      busy ||
      readDegraded ||
      saveFieldIssue !== null ||
      !createReady ||
      revisionId === null ||
      revisionVersion === null ||
      identifierInUse ||
      principalId === null
    ) {
      return;
    }
    if (checkRequired) {
      setError(
        refusalStage === "test"
          ? "本次签名测试没有发出。请先核对当前配置，再明确测试或保存。"
          : "当前配置已变化。请先核对当前配置，再明确保存。",
      );
      return;
    }
    setSaveChecked(false);
    setSaveFailure(null);
    setShowIssues(true);
    setTouched((previous) => new Set([...previous, ...ALL_FORM_FIELDS, "id"]));
    if (issues.length > 0 || invalidIdentifier || identifier.length === 0) {
      setAdvancedOpen(issues.some((issue) => NUMBER_FIELDS.has(issue.field)));
      setError(
        identifier.length === 0
          ? "请先填写标识符和标有说明的字段。"
          : "请修正标有说明的字段后再保存。",
      );
      return;
    }
    setError(null);
    const submissionId = newNotificationSubmissionId();
    if (submissionId === null) {
      setSaveFailure(notificationSavePreflightFailure("identity"));
      return;
    }
    const pending: PendingNotificationApply = {
      submissionId,
      webhookId: identifier,
      baselineRevisionId: revisionId,
      baselineVersion: revisionVersion,
      action: "create",
      sourceWebhookId: null,
    };
    if (
      !retainNotificationApply(
        principalId,
        notificationApplyScope("create", identifier),
        pending,
      )
    ) {
      // A request whose receipt could never be reconciled is not sent at all.
      setSaveFailure(notificationSavePreflightFailure("storage"));
      return;
    }
    const generation = authStore.getGeneration();
    setSaving(false);
    setLocked(true);
    submissionRef.current = startNotificationSubmission({
      send: () =>
        createMutation.mutateAsync({
          revisionId,
          expectedVersion: revisionVersion,
          object: buildWebhookObject(identifier, form),
          submissionId,
        }),
      reconcile: (signal) => readNotificationApply(token, pending, signal),
      answered: (result) =>
        result.ok ||
        notificationPublicationAnswered(result.status, result.code),
      isCurrent: () => generationRef.current === generation,
      onProgress: () => setSaving(true),
      onOutcome: (outcome) => {
        submissionRef.current = null;
        if (outcome.kind === "abandoned") {
          setSaving(false);
          setLocked(false);
          return;
        }
        const scope = notificationApplyScope("create", identifier);
        if (outcome.kind === "timeout") {
          // The card closes with the timeout statement and every read of this
          // receipt stops; the sent write is not cancelled and no notice is
          // restored on the next page.
          clearNotificationFormDraft(principalId, scope);
          finish({ kind: "timeout" });
          return;
        }
        const result = outcome.value;
        if (result.ok) {
          clearNotificationFormDraft(principalId, scope);
          finish({ kind: "created", webhookId: identifier });
          return;
        }
        setSaving(false);
        setLocked(false);
        if (result.status === 401) {
          sealed.current = true;
          writeNotificationFormDraft(principalId, scope, {
            kind: "create",
            subject: identifier,
            revisionId,
            version: revisionVersion,
            form,
            checkAfterSignIn: true,
          });
          authStore.setEntryNotice({
            kind: "warning",
            title: "登录已过期",
            message: "本次新建未提交。",
            nextAction: "请重新登录后回到本卡核对已保留的输入，再明确保存。",
          });
          returnToSignIn();
          return;
        }
        if (result.status === 403) {
          setError(
            "当前账号没有创建 Webhook 的权限，本次没有提交。请改用具备配置管理权限的账号。",
          );
          return;
        }
        if (result.code === "webhook_id_already_exists") {
          setIdRefusal({ id: identifier, revisionId });
          setError("此标识符已存在，请换一个后保存。输入已保留。");
          return;
        }
        if (result.status === 409) {
          setTestResult(null);
          setRefusalStage(null);
          setCheckRequired(true);
          setSaveReview(notificationSaveConflictFeedback);
          return;
        }
        const refusedField = notificationPublicationFieldIssue(result);
        if (refusedField !== null) {
          if (NUMBER_FIELDS.has(refusedField.field)) setAdvancedOpen(true);
          refuseSaveField(refusedField);
          return;
        }
        const failure = notificationPublicationFailure(result.code);
        if (failure !== null) {
          setSaveFailure({ title: "本次未保存", message: failure });
          return;
        }
        setError("定义没有发布，输入已保留。请修正后重新保存。");
      },
    });
  };

  const title = "新建 Webhook";
  const titleId = "notification-new-title";
  const failureDetail =
    opening.phase === "failed"
      ? query.data !== undefined && query.data.ok === false
        ? query.data.failure.title
        : "本次读取没有完成"
      : null;

  return (
    <>
      <NotificationCard
        layerRef={guard.layerRef}
        closing={guard.closing || guard.formExiting}
        hidden={guard.formHidden}
        inert={guard.formInert}
        busy={busy}
        title={title}
        titleId={titleId}
        closeDisabled={busy}
        onRequestClose={guard.attemptClose}
        opening={opening}
        openingDetail={failureDetail}
        size="form"
        footer={
          <>
            {createReady && (
              <div className="mf-notification-form-test">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={
                    busy ||
                    locked ||
                    checkRequired ||
                    saveFieldIssue !== null ||
                    issues.length > 0 ||
                    identifier.length === 0 ||
                    revisionId === null ||
                    revisionVersion === null
                  }
                  onClick={() => {
                    if (revisionId === null || revisionVersion === null) return;
                    testMutation.mutate({
                      context: testContext,
                      webhook: buildWebhookObject(identifier, form),
                      revisionId,
                      revisionVersion,
                    });
                  }}
                >
                  {testMutation.isPending
                    ? "正在发送签名测试…"
                    : "发送签名测试"}
                </Button>
              </div>
            )}
            <div className="mf-notification-form-actions">
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={guard.attemptClose}
              >
                {createReady ? "取消" : "关闭"}
              </Button>
              {createReady && checkRequired && (
                <Button
                  type="button"
                  variant="secondary"
                  id={NOTIFICATION_SAVE_REVIEW_CHECK_ID}
                  disabled={checking || busy}
                  onClick={() => void checkCurrent()}
                >
                  {checking ? "核对中…" : "核对当前配置"}
                </Button>
              )}
              {createReady && (
                <Button
                  type="submit"
                  form="notification-new-form"
                  id="notification-new-save"
                  disabled={
                    saveFieldIssue !== null ||
                    busy ||
                    readDegraded ||
                    checkRequired ||
                    identifier.length === 0 ||
                    identifierInUse
                  }
                  progress={{
                    shown: saving,
                    label: "正在保存",
                    idleLabel: "保存",
                  }}
                >
                  保存
                </Button>
              )}
            </div>
          </>
        }
      >
        {query.isError && page === null && (
          <NotificationCardStatus variant="error" title="配置状态读取失败">
            <p>没有读取到当前生效配置，因此不能安全创建定义。</p>
            <div className="mf-actions">
              <Button
                type="button"
                variant="secondary"
                onClick={() => void query.refetch()}
                disabled={query.isFetching}
              >
                {query.isFetching ? "正在重试…" : "重试读取"}
              </Button>
            </div>
          </NotificationCardStatus>
        )}
        {query.data === undefined && !query.isError && (
          <NotificationCardStatus title="正在读取配置状态">
            <p>读取当前生效的 Webhook 定义与配置身份。</p>
          </NotificationCardStatus>
        )}
        {query.data !== undefined &&
          query.data.ok === false &&
          page === null && (
            <NotificationCardStatus
              variant="error"
              title={query.data.failure.title}
            >
              <p>{query.data.failure.nextAction}</p>
              <div className="mf-actions">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void query.refetch()}
                  disabled={query.isFetching}
                >
                  {query.isFetching ? "正在重试…" : "重试读取"}
                </Button>
              </div>
            </NotificationCardStatus>
          )}
        {page !== null && !createReady && (
          <ScrollRegion className="mf-notification-card-scroll" axis="y">
            <StatusBanner variant="info" title="当前不能新建 Webhook">
              <p>
                {notificationReasonLabel(
                  create?.reason ?? null,
                  "需要当前生效配置才能发布 Webhook 定义。",
                )}
              </p>
              <p>
                当前没有可安全采用的配置身份；页面不会渲染可填写的表单，也不会提交任何内容。
              </p>
            </StatusBanner>
            <div className="mf-notification-actions">
              <Button type="button" variant="secondary" onClick={closeCard}>
                返回通知列表
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={busy || query.isFetching}
                onClick={() => void query.refetch()}
              >
                {query.isFetching ? "正在读取…" : "读取当前配置状态"}
              </Button>
            </div>
            {error !== null && (
              <StatusBanner variant="error" title="操作没有完成">
                <p>{error}</p>
              </StatusBanner>
            )}
          </ScrollRegion>
        )}
        {createReady && (
          <ScrollRegion
            className="mf-notification-card-scroll mf-notification-form-scroll"
            axis="y"
          >
            <form
              id="notification-new-form"
              className="mf-notification-seamless-form"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                submit();
              }}
            >
              {readDegraded && (
                <StatusBanner variant="warning" title="最新读取失败">
                  <p>
                    显示的是上次成功读取的配置状态，已知命令结果仍然有效。恢复读取后再提交新的内容。
                  </p>
                  <div className="mf-actions">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => void query.refetch()}
                      disabled={query.isFetching}
                    >
                      {query.isFetching ? "正在重试…" : "重试读取"}
                    </Button>
                  </div>
                </StatusBanner>
              )}
              {draftNotice !== null && error === null && (
                <StatusBanner variant="info" title="保留的表单输入">
                  <p>{draftNotice}</p>
                </StatusBanner>
              )}
              {error !== null && (
                <div className="mf-notification-save-feedback">
                  <StatusBanner
                    variant={checkRequired ? "warning" : "error"}
                    title={
                      checkRequired
                        ? "配置已更新，未保存"
                        : refusalStage === "test"
                          ? "签名测试没有发出"
                          : "本次未保存"
                    }
                  >
                    <p>{error}</p>
                  </StatusBanner>
                </div>
              )}

              {testResult !== null && testResult.context === testContext && (
                <StatusBanner
                  variant={testResult.success ? "success" : "error"}
                  title="签名测试结果"
                >
                  <p>{testResult.message}</p>
                </StatusBanner>
              )}
              <NotificationWebhookFormFields
                idPrefix="notification-new"
                form={form}
                events={page.supportedEvents}
                locked={locked}
                fieldIssue={fieldIssue}
                identifier={{
                  kind: "editable",
                  value: webhookId,
                  issue: identifierIssue,
                }}
                onChange={(patch) => {
                  changeSaveFields(patch);
                  setForm({ ...form, ...patch });
                  if (
                    patch.url !== undefined ||
                    patch.secretEnv !== undefined
                  ) {
                    setTestResult(null);
                  }
                }}
                onIdentifier={(value) => {
                  setWebhookId(value);
                  setIdRefusal(null);
                  setTestResult(null);
                  setError(null);
                }}
                onTouched={(field) => markTouched(field)}
                advancedOpen={advancedOpen}
                onAdvanced={setAdvancedOpen}
              />
            </form>
          </ScrollRegion>
        )}
        {createReady && (
          <NotificationSaveReview
            feedback={saveReview ?? saveFailure}
            checking={checking}
            returnFocusId={
              saveReview !== null
                ? undefined
                : saveFieldIssue !== null
                  ? webhookFormFieldId("notification-new", saveFieldIssue.field)
                  : "notification-new-save"
            }
            revealReturnFocus={saveReview === null && saveFieldIssue !== null}
            onDismiss={() => {
              if (saveReview === null) setSaveFailure(null);
              else setSaveReview("dismissed");
            }}
          />
        )}
        {saveChecked && (
          <NotificationSaveChecked
            saveButtonId="notification-new-save"
            identifierId="notification-new-id"
          />
        )}
      </NotificationCard>
      <NotificationDiscardConfirmation guard={guard} />
    </>
  );
}
