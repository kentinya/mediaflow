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
 * Without an Active baseline the card renders no fillable form: it explains
 * the exact next action and never lets pointer or keyboard reach an invalid
 * submission.
 */

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useAuthGeneration, useAuthToken } from "../../shared/api/auth-context";
import {
  createWebhookDefinition,
  fetchAuthenticatedPrincipal,
  testWebhookDefinitionForm,
} from "../../shared/api/api-client";
import { reconcileSystemSettings } from "../../shared/api/configuration-api";
import {
  notificationListQueryKey,
  notificationListQueryOptions,
} from "./notification-query";
import { useAuthorizedReadAuthorityRecovery } from "../../shared/auth/AuthorizedReadBoundary";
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
  useLastSuccessfulRead,
  useNotificationCardGuard,
} from "./notification-card";
import { useNotificationQueryOpening } from "./notification-opening";
import { NotificationWebhookFormFields } from "./NotificationWebhookFormFields";
import {
  startNotificationSubmission,
  type NotificationSubmission,
} from "./notification-submission";
import { authStore } from "../../shared/api/auth-store";
import {
  newNotificationSubmissionId,
  notificationApplyScope,
  readPendingNotificationApply,
  retainNotificationApply,
  writePendingNotificationApply,
  type PendingNotificationApply,
} from "./notification-publication";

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

export function NotificationNewPage() {
  const token = useAuthToken();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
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
  const [pendingApply, setPendingApply] =
    useState<PendingNotificationApply | null>(null);
  const [awaitingVerification, setAwaitingVerification] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [reconciliation, setReconciliation] = useState<string | null>(null);
  const [reconciledVersion, setReconciledVersion] = useState<number | null>(
    null,
  );
  const [refusalStage, setRefusalStage] = useState<"create" | "test" | null>(
    null,
  );
  const [readLatestRequired, setReadLatestRequired] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [saveProgress, setSaveProgress] = useState(false);
  const [saveLocked, setSaveLocked] = useState(false);
  const submissionRef = useRef<NotificationSubmission | null>(null);
  const verifiedSubmissionRef = useRef<string | null>(null);
  const verificationInFlightRef = useRef(false);
  const verifyOutcomeRef = useRef<(pending: PendingNotificationApply) => void>(
    () => {},
  );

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
  // inventory opens the create form. An inventory the list already read is a
  // valid answer here: it is the same Active this form composes against.
  const inventoryReadFailed = query.isError || query.data?.ok === false;
  const opening = useNotificationQueryOpening({
    subject: token === null ? "anonymous" : "create",
    pending: query.data === undefined && !query.isError,
    failed: inventoryReadFailed,
  });

  const createMutation = useMutation({
    mutationFn: (input: {
      revisionId: string;
      expectedVersion: number;
      object: Record<string, unknown>;
      webhookId: string;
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
      setReconciliation(null);
    },
    onSuccess: (result, input) => {
      if (result.ok) {
        setRefusalStage(null);
        setReadLatestRequired(false);
        setPendingApply(null);
        setAwaitingVerification(false);
        writePendingNotificationApply(
          principalId,
          notificationApplyScope("create", input.webhookId),
          null,
        );
        verifiedSubmissionRef.current = input.submissionId;
        void queryClient.invalidateQueries({
          queryKey: [notificationListQueryKey],
        });
        const createdId = result.model.id;
        // The bound model is the exact created identity; the known result is
        // delivered to the detail card even if its follow-up read is slow.
        guard.guardNavigation(() =>
          navigate({
            to: "/operations/notifications/webhooks/$webhookId",
            params: { webhookId: createdId },
            state: {
              notificationCreateOutcome: {
                webhookId: createdId,
                revisionId: input.revisionId,
                version: result.model.version,
              },
            } as never,
          }),
        );
        return;
      }
      if (isUnknownCommandResult(result.status, result.code)) {
        const pending: PendingNotificationApply = {
          submissionId: input.submissionId,
          webhookId: input.webhookId,
          baselineRevisionId: input.revisionId,
          baselineVersion: input.expectedVersion,
          action: "create",
          sourceWebhookId: null,
        };
        setPendingApply(pending);
        setAwaitingVerification(true);
        writePendingNotificationApply(
          principalId,
          notificationApplyScope("create", input.webhookId),
          pending,
        );
        setError(
          "应用结果待核实：本次请求没有收到可确认的回包。系统不会重复发布；正在用同一请求身份只读核对本次结果和当前生效配置。",
        );
        return;
      }
      setPendingApply(null);
      setAwaitingVerification(false);
      setShowIssues(true);
      if (result.code === "webhook_id_already_exists") {
        setIdRefusal({ id: input.webhookId, revisionId: input.revisionId });
        setRefusalStage(null);
        setError(null);
        return;
      }
      if (result.status === 409) {
        setTestResult(null);
        setRefusalStage("create");
        setReadLatestRequired(true);
        setError(
          "配置在你填写期间已更新，本次没有创建。请读取最新配置，再保存保留的输入。",
        );
        return;
      }
      setRefusalStage(null);
      setReadLatestRequired(false);
      setError(
        result.code === "configuration_credential_missing" &&
          result.details?.nextAction
          ? result.details.nextAction
          : `定义没有发布（${result.code}）。修正表单后重试。`,
      );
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
        setReadLatestRequired(true);
        setError("生效配置已更新，测试请求未发往接收方。请先读取最新配置。");
        return;
      }
      setRefusalStage(null);
      setReadLatestRequired(false);
      if (isUnknownCommandResult(result.status, result.code)) {
        setTestResult({
          context: input.context,
          success: false,
          message: unknownTestMessage(),
        });
        return;
      }
      setError(`测试没有执行（${result.code}）。`);
    },
  });

  const busy =
    createMutation.isPending ||
    testMutation.isPending ||
    verifying ||
    saveLocked;
  const closeCard = () => {
    void navigate({ to: "/operations/notifications" });
  };
  const dirty =
    webhookId.trim().length > 0 || !sameWebhookForm(form, INITIAL_FORM);
  const createInFlight = createMutation.isPending;
  const guard = useNotificationCardGuard({
    busy,
    dirty,
    onClose: closeCard,
    onDiscard: () => {
      setWebhookId("");
      setIdRefusal(null);
      setForm(INITIAL_FORM);
      setTouched(new Set());
      setShowIssues(false);
      setError(null);
      setRefusalStage(null);
      setReadLatestRequired(false);
    },
    firstFieldId: "notification-new-id",
    fallbackFocusId: "notification-definitions-background",
    painted: opening.phase !== "reading",
  });

  const verifyApplicationOutcome = async (
    pending: PendingNotificationApply,
  ) => {
    if (verificationInFlightRef.current) return;
    verificationInFlightRef.current = true;
    verifiedSubmissionRef.current = pending.submissionId;
    setVerifying(true);
    setAwaitingVerification(true);
    setError(null);
    try {
      const result = await reconcileSystemSettings(token, pending.submissionId);
      const refreshed = await query.refetch();
      const model = refreshed.data?.ok === true ? refreshed.data.model : null;
      const currentVersion =
        typeof model?.activeConfiguration?.version === "number"
          ? model.activeConfiguration.version
          : null;
      const state =
        typeof result.state === "string" ? result.state : "UNRESOLVED";
      const committedVersion =
        typeof result.committedRevisionVersion === "number"
          ? result.committedRevisionVersion
          : null;
      const readShowsCommitted =
        currentVersion !== null && currentVersion !== pending.baselineVersion;
      setReconciledVersion(
        state === "COMMITTED" &&
          !readShowsCommitted &&
          committedVersion !== null
          ? committedVersion
          : currentVersion,
      );
      if (state === "UNRESOLVED") {
        setReconciliation("待核实");
        setError(
          "无法证明本次请求的持久结果；应用保持阻止，系统没有重新发布。恢复连接后可再次自动核实。",
        );
        return;
      }
      setAwaitingVerification(false);
      setPendingApply(null);
      writePendingNotificationApply(
        principalId,
        notificationApplyScope("create", pending.webhookId),
        null,
      );
      if (state === "COMMITTED" || state === "SUPERSEDED") {
        setReconciliation(
          state === "COMMITTED"
            ? "本次创建已确认发布"
            : "本次创建已确认发布，之后的发布已成为当前生效值",
        );
        void queryClient.invalidateQueries({
          queryKey: [notificationListQueryKey],
        });
        guard.guardNavigation(() =>
          navigate({
            to: "/operations/notifications/webhooks/$webhookId",
            params: { webhookId: pending.webhookId },
            state: {
              notificationCreateOutcome: {
                webhookId: pending.webhookId,
                revisionId: pending.baselineRevisionId,
                version: currentVersion,
              },
            } as never,
          }),
        );
      } else {
        setReconciliation("本次创建未发布");
        setError(
          `已通过同一请求身份的持久证据确认本次没有发布；当前生效配置版本为 ${currentVersion ?? "未知"}，表单输入仍保留。`,
        );
      }
    } catch {
      setError(
        "无法完成只读核实；应用保持阻止。请确认服务可用后再次核实，系统不会自动重发发布请求。",
      );
    } finally {
      verificationInFlightRef.current = false;
      setVerifying(false);
    }
  };

  useEffect(() => {
    verifyOutcomeRef.current = (pending) => {
      void verifyApplicationOutcome(pending);
    };
  });

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (principalId === null) return;
    const scope = notificationApplyScope("create", "");
    const stored = readPendingNotificationApply(principalId, scope);
    if (stored === null) return;
    setWebhookId(stored.webhookId);
    setPendingApply((previous) => previous ?? stored);
    setAwaitingVerification(true);
    setReconciliation(null);
  }, [principalId]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    if (!awaitingVerification || pendingApply === null || busy) return;
    if (verifiedSubmissionRef.current === pendingApply.submissionId) return;
    void verifyApplicationOutcome(pendingApply);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitingVerification, pendingApply, busy]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      if (awaitingVerification && pendingApply !== null) {
        verifyOutcomeRef.current(pendingApply);
        return;
      }
      void query.refetch();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitingVerification, pendingApply, query.refetch]);

  const readLatestConfiguration = async () => {
    if (query.isFetching || busy) return;
    const refusedTest = refusalStage === "test";
    const readFailed = refusedTest
      ? "签名测试没有发出：读取最新配置失败，表单输入仍保留。恢复读取后重试。"
      : "定义没有创建：读取最新配置失败，表单输入仍保留。恢复读取后重试。";
    try {
      const refreshed = await query.refetch();
      // A failed refetch keeps the last successful data, so the read outcome
      // must come from the refetch status rather than the retained model.
      const latest =
        refreshed.status === "success" && refreshed.data?.ok === true
          ? refreshed.data.model
          : null;
      if (latest === null) {
        setError(readFailed);
        return;
      }
      setReadLatestRequired(false);
      const version = latest.activeConfiguration?.version ?? "未知";
      setError(
        refusedTest
          ? `已读取最新配置（版本 ${version}）。本次签名测试没有发出。`
          : `已读取最新配置（版本 ${version}）。`,
      );
    } catch {
      setError(readFailed);
    }
  };

  const issues = webhookFormIssues(form);
  const fieldIssue = (field: string): string | null =>
    showIssues || touched.has(field)
      ? webhookFormIssueFor(issues, field as (typeof ALL_FORM_FIELDS)[number])
      : null;
  const markTouched = (field: string) =>
    setTouched((previous) => new Set(previous).add(field));

  const livePage = query.data?.ok === true ? query.data.model : null;
  const page = useLastSuccessfulRead(livePage);
  const readDegraded = livePage === null && page !== null;
  const create = page?.actions.create ?? null;
  const activeConfiguration = page?.activeConfiguration ?? null;
  const createReady =
    page !== null && create?.available === true && activeConfiguration !== null;
  const revisionId = activeConfiguration?.revisionId ?? null;
  const revisionVersion = activeConfiguration?.version ?? null;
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

  const title = "新建 Webhook";
  const titleId = "notification-new-title";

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
        openingDetail={
          opening.phase === "failed"
            ? query.data !== undefined && query.data.ok === false
              ? query.data.failure.title
              : "本次读取没有完成"
            : null
        }
        size="form"
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={guard.attemptClose}
            >
              关闭
            </Button>
            {createReady && (
              <Button
                type="submit"
                form="notification-new-form"
                disabled={
                  busy ||
                  readDegraded ||
                  awaitingVerification ||
                  pendingApply !== null ||
                  readLatestRequired ||
                  issues.length > 0 ||
                  identifier.length === 0 ||
                  identifierInUse
                }
              >
                {saveProgress ? "保存中…" : "保存"}
              </Button>
            )}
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
        {createReady && revisionId !== null && (
          <ScrollRegion className="mf-notification-card-scroll" axis="y">
            <form
              id="notification-new-form"
              className="mf-notification-seamless-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  busy ||
                  readDegraded ||
                  awaitingVerification ||
                  pendingApply !== null ||
                  identifierInUse
                ) {
                  return;
                }
                if (readLatestRequired) {
                  setError(
                    refusalStage === "test"
                      ? "本次签名测试没有发出。请先读取最新配置。"
                      : "本次没有创建。请先读取最新配置。",
                  );
                  return;
                }
                if (principalId === null) {
                  setError(
                    "还没有读到当前账号身份，无法保存可核实的请求标识；稍后重试。",
                  );
                  return;
                }
                setShowIssues(true);
                setTouched(new Set(ALL_FORM_FIELDS));
                if (issues.length > 0 && webhookId.trim().length === 0) {
                  setError("请补全标有说明的字段后再保存。");
                  return;
                }
                if (issues.length > 0) {
                  setAdvancedOpen(
                    issues.some(
                      (issue) =>
                        issue.field === "timeoutSeconds" ||
                        issue.field === "maxAttempts" ||
                        issue.field === "baseRetrySeconds" ||
                        issue.field === "maxRetrySeconds",
                    ),
                  );
                  setError("请修正标有说明的字段后再保存。");
                  return;
                }
                if (invalidIdentifier) {
                  setError(
                    "标识符必须是以字母或数字开头的 1–64 个 URI 安全字符。",
                  );
                  return;
                }
                if (revisionId === null || revisionVersion === null) {
                  setError(
                    "当前配置缺少精确版本，不能安全保存。重新读取后再试。",
                  );
                  return;
                }
                const submissionId = newNotificationSubmissionId();
                if (submissionId === null) {
                  setError(
                    "无法生成安全的请求标识；本次没有发送写入，请更新浏览器后重试。",
                  );
                  return;
                }
                const pending: PendingNotificationApply = {
                  submissionId,
                  webhookId: webhookId.trim(),
                  baselineRevisionId: revisionId,
                  baselineVersion: revisionVersion,
                  action: "create",
                  sourceWebhookId: null,
                };
                if (
                  !retainNotificationApply(
                    principalId,
                    notificationApplyScope("create", webhookId.trim()),
                    pending,
                  )
                ) {
                  setError(
                    "浏览器无法保存这次创建的核对信息，本次创建未提交，也没有写入。输入已保留；恢复后可再次保存。",
                  );
                  return;
                }
                setError(null);
                setReconciliation(null);
                setSaveProgress(false);
                setSaveLocked(true);
                const generation = authStore.getGeneration();
                submissionRef.current = startNotificationSubmission({
                  send: () =>
                    createMutation.mutateAsync({
                      revisionId,
                      expectedVersion: revisionVersion,
                      object: buildWebhookObject(webhookId.trim(), form),
                      webhookId: webhookId.trim(),
                      submissionId,
                    }),
                  reconcile: async () => {
                    try {
                      const result = await reconcileSystemSettings(
                        token,
                        submissionId,
                      );
                      const state =
                        typeof result.state === "string"
                          ? result.state
                          : "UNRESOLVED";
                      return state === "COMMITTED" ||
                        state === "SUPERSEDED" ||
                        state === "NOT_COMMITTED"
                        ? state
                        : null;
                    } catch {
                      return null;
                    }
                  },
                  answered: (result) =>
                    result.ok ||
                    !isUnknownCommandResult(result.status, result.code),
                  isCurrent: () => generationRef.current === generation,
                  onProgress: () => setSaveProgress(true),
                  onOutcome: (outcome) => {
                    submissionRef.current = null;
                    setSaveProgress(false);
                    setSaveLocked(false);
                    if (
                      outcome.kind === "abandoned" ||
                      outcome.kind === "reply"
                    ) {
                      return;
                    }
                    if (outcome.kind === "timeout") {
                      // The card closes with the timeout statement and every
                      // read of this receipt stops; the sent write is not
                      // cancelled and nothing is restored later.
                      writePendingNotificationApply(
                        principalId,
                        notificationApplyScope("create", webhookId.trim()),
                        null,
                      );
                      guard.guardNavigation(() =>
                        navigate({
                          to: "/operations/notifications",
                          search: { copyTimeout: "1" },
                        }),
                      );
                      return;
                    }
                    const state = outcome.value as
                      "COMMITTED" | "SUPERSEDED" | "NOT_COMMITTED";
                    writePendingNotificationApply(
                      principalId,
                      notificationApplyScope("create", webhookId.trim()),
                      null,
                    );
                    setAwaitingVerification(false);
                    setPendingApply(null);
                    if (state === "NOT_COMMITTED") {
                      setError(
                        "已通过同一请求身份的持久证据确认本次没有创建。输入仍保留在表单中。",
                      );
                      return;
                    }
                    void queryClient.invalidateQueries({
                      queryKey: [notificationListQueryKey],
                    });
                    guard.guardNavigation(() =>
                      navigate({
                        to: "/operations/notifications",
                        search: { copied: webhookId.trim() },
                      }),
                    );
                  },
                });
              }}
            >
              {awaitingVerification && pendingApply !== null && (
                <StatusBanner variant="error" title="应用结果待核实">
                  <p>暂时无法确认是否已保存。请先核实结果。</p>
                  <div className="mf-actions">
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={verifying || busy}
                      onClick={() =>
                        void verifyApplicationOutcome(pendingApply)
                      }
                    >
                      {verifying ? "核实中…" : "核实当前状态"}
                    </Button>
                  </div>
                </StatusBanner>
              )}
              {reconciliation !== null && (
                <StatusBanner
                  variant={
                    reconciliation.includes("已确认") ? "success" : "warning"
                  }
                  title="本次创建结果"
                >
                  <p>
                    {reconciliation}；当前生效配置版本：
                    {reconciledVersion ?? "不可用"}。页面没有重新发布。
                  </p>
                </StatusBanner>
              )}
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
              {error !== null && (
                <StatusBanner
                  variant="error"
                  title={
                    refusalStage === "test"
                      ? "签名测试没有发出"
                      : "定义没有创建"
                  }
                >
                  <p>{error}</p>
                  {readLatestRequired && (
                    <div className="mf-actions">
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={busy || query.isFetching}
                        onClick={() => void readLatestConfiguration()}
                      >
                        {query.isFetching ? "正在读取…" : "读取最新配置"}
                      </Button>
                    </div>
                  )}
                </StatusBanner>
              )}

              <NotificationWebhookFormFields
                idPrefix="notification-new"
                form={form}
                events={page.supportedEvents}
                locked={createInFlight}
                fieldIssue={fieldIssue}
                identifier={{
                  kind: "editable",
                  value: webhookId,
                  issue: identifierIssue,
                }}
                onChange={(patch) => {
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
                  setTestResult(null);
                }}
                onTouched={(field) => markTouched(field)}
                advancedOpen={advancedOpen}
                onAdvanced={setAdvancedOpen}
              />
              <section className="mf-notification-form-section">
                <h3>签名测试</h3>
                <p className="mf-notification-field-help">
                  签名测试会向接收地址发送一条测试消息，不影响保存。修改地址或密钥后，测试结果不再适用。
                </p>
                <div className="mf-notification-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={
                      busy ||
                      readLatestRequired ||
                      issues.length > 0 ||
                      webhookId.trim().length === 0 ||
                      revisionId === null ||
                      revisionVersion === null
                    }
                    onClick={() => {
                      if (revisionId === null || revisionVersion === null)
                        return;
                      testMutation.mutate({
                        context: testContext,
                        webhook: buildWebhookObject(webhookId.trim(), form),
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
                {testResult !== null && testResult.context === testContext && (
                  <StatusBanner
                    variant={testResult.success ? "success" : "error"}
                    title="签名测试结果"
                  >
                    <p>{testResult.message}</p>
                  </StatusBanner>
                )}
              </section>
            </form>
          </ScrollRegion>
        )}
      </NotificationCard>
      <NotificationDiscardConfirmation guard={guard} />
    </>
  );
}
