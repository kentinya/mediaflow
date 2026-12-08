/**
 * The editable Webhook copy card.
 *
 * The card reads the exact source definition and its Active baseline, fills the
 * shared form with the source settings, a fresh editable identity and the fixed
 * disabled state, and publishes the reviewed copy only when the operator saves.
 * Opening and discarding write nothing. The source and every sibling definition
 * keep their values.
 *
 * One Save sends exactly one checked copy command against the read baseline:
 *
 * - field and identifier refusals keep the input and expand the failing block;
 * - a changed Active holds the card until the operator explicitly re-reads it;
 * - an unknown receipt is read back by its own request identity inside the
 *   shared eight second window, never by "the values already match";
 * - a source that left the Active is a known refusal: the card closes with
 *   "本次未保存" and reads the real inventory.
 */

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useAuthGeneration, useAuthToken } from "../../shared/api/auth-context";
import { authStore } from "../../shared/api/auth-store";
import {
  copyWebhookDefinition,
  fetchAuthenticatedPrincipal,
  fetchNotificationDefinitionDetail,
} from "../../shared/api/api-client";
import { reconcileSystemSettings } from "../../shared/api/configuration-api";
import {
  notificationDefinitionDetailQueryKey,
  notificationListQueryOptions,
} from "./notification-query";
import {
  useAuthorizedReadAuthorityRecovery,
  useRejectedAuthorityEntry,
} from "../../shared/auth/AuthorizedReadBoundary";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { Button } from "../../shared/ui/Button";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  buildWebhookObject,
  isUnknownCommandResult,
  notificationReasonLabel,
  webhookCopyCandidateId,
  webhookCopyForm,
  webhookFormFromDocument,
  webhookFormIssueFor,
  webhookFormIssues,
  webhookIdentifierIssue,
  type WebhookFormField,
  type WebhookFormValues,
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
import {
  newNotificationSubmissionId,
  notificationApplyScope,
  readPendingNotificationApply,
  retainNotificationApply,
  writePendingNotificationApply,
  type PendingNotificationApply,
} from "./notification-publication";

const ALL_FORM_FIELDS: readonly (WebhookFormField | "id")[] = [
  "id",
  "url",
  "secretEnv",
  "events",
  "timeoutSeconds",
  "maxAttempts",
  "baseRetrySeconds",
  "maxRetrySeconds",
];

const NUMBER_FIELDS: readonly WebhookFormField[] = [
  "timeoutSeconds",
  "maxAttempts",
  "baseRetrySeconds",
  "maxRetrySeconds",
];

interface CardNotice {
  readonly tone: "error" | "warning" | "success";
  readonly title: string;
  readonly message: string;
  readonly action: "sign-in" | null;
}

export function NotificationCopyPage() {
  const { webhookId } = useParams({
    from: "/operations/notifications/copy/$webhookId",
  });
  const token = useAuthToken();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const authGeneration = useAuthGeneration();
  const authRejected = useRejectedAuthorityEntry();

  const [form, setForm] = useState<WebhookFormValues | null>(null);
  const [copyId, setCopyId] = useState("");
  const [filledFor, setFilledFor] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<{
    readonly revisionId: string;
    readonly version: number;
    readonly sourceValues: WebhookFormValues;
    readonly enabled: boolean;
  } | null>(null);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [showIssues, setShowIssues] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [notice, setNotice] = useState<CardNotice | null>(null);
  const [pendingApply, setPendingApply] =
    useState<PendingNotificationApply | null>(null);
  const [locked, setLocked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checkRequired, setCheckRequired] = useState(false);
  const [checking, setChecking] = useState(false);
  const [refusedIdentifier, setRefusedIdentifier] = useState<string | null>(
    null,
  );

  const submissionRef = useRef<NotificationSubmission | null>(null);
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
  const applyScope = notificationApplyScope("copy", webhookId);

  const definitionQuery = useQuery({
    queryKey: [notificationDefinitionDetailQueryKey, webhookId],
    queryFn: ({ signal }) =>
      fetchNotificationDefinitionDetail(token, webhookId, (url, init) =>
        fetch(url, { ...init, signal }),
      ),
    enabled: token !== null && webhookId.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: "always",
    staleTime: 0,
  });
  useAuthorizedReadAuthorityRecovery(definitionQuery);
  const inventoryQuery = useQuery(notificationListQueryOptions(token));
  const inventory =
    inventoryQuery.data?.ok === true ? inventoryQuery.data.model : null;

  const settled = definitionQuery.isFetchedAfterMount;
  const readFailed =
    definitionQuery.isError || definitionQuery.data?.ok === false;
  const opening = useNotificationQueryOpening({
    subject: `${token === null ? "anonymous" : webhookId}`,
    pending: !settled,
    failed: settled && readFailed,
  });

  const liveDetail =
    definitionQuery.data?.ok === true ? definitionQuery.data.model : null;
  const detail = useLastSuccessfulRead(liveDetail);
  const definition = detail?.webhook ?? null;
  const active = definition?.activeConfiguration ?? null;
  const canCopy = definition?.actions.copy.available === true;
  const sourceValues =
    definition === null ? null : webhookFormFromDocument(definition.document);
  const readDegraded = liveDetail === null && detail !== null;

  /* eslint-disable react-hooks/set-state-in-effect */
  // The card fills once from the exact read it opened with. A later re-read
  // never silently rewrites the operator's input; only the explicit "核对当前
  // 配置" action adopts newer values.
  useEffect(() => {
    if (!settled || definition === null || sourceValues === null) return;
    if (active === null) return;
    if (filledFor === definition.document.id) return;
    setFilledFor(definition.document.id);
    setForm(webhookCopyForm(sourceValues));
    setCopyId(
      webhookCopyCandidateId(
        definition.document.id,
        (inventory?.items ?? []).map((item) => item.document.id),
      ),
    );
    setBaseline({
      revisionId: active.revisionId,
      version: active.version,
      sourceValues,
      enabled: definition.document.enabled,
    });
  }, [active, definition, filledFor, inventory, settled, sourceValues]);
  /* eslint-enable react-hooks/set-state-in-effect */

  /* eslint-disable react-hooks/set-state-in-effect */
  // A request this principal already retained is never replayed. The card only
  // restores that request's own read-back state so the operator can verify it.
  useEffect(() => {
    if (principalId === null) return;
    const stored = readPendingNotificationApply(principalId, applyScope);
    if (stored === null) return;
    setPendingApply((previous) => previous ?? stored);
    setLocked(true);
  }, [principalId, applyScope]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const issues = form === null ? [] : webhookFormIssues(form);
  const copyIdentifier = copyId.trim();
  const identifierTaken =
    (refusedIdentifier !== null && refusedIdentifier === copyIdentifier) ||
    (inventory?.items ?? []).some(
      (item) => item.document.id === copyIdentifier,
    );
  const identifierIssue = identifierTaken
    ? "此标识符已存在，请换一个。"
    : (showIssues || touched.has("id")) && copyIdentifier.length === 0
      ? "请输入标识符。"
      : (showIssues || touched.has("id")) &&
          webhookIdentifierIssue(copyIdentifier) !== null
        ? webhookIdentifierIssue(copyIdentifier)
        : null;
  const fieldIssue = (field: WebhookFormField): string | null =>
    showIssues || touched.has(field)
      ? webhookFormIssueFor(issues, field)
      : null;
  const markTouched = (field: WebhookFormField | "id") =>
    setTouched((previous) => new Set(previous).add(field));

  /**
   * Read this exact request's durable evidence. Only the request's own
   * identity can settle it: a value match, a missing row or a later
   * publication is never used as a substitute.
   */
  const readEvidence = async (
    pending: PendingNotificationApply,
  ): Promise<"COMMITTED" | "SUPERSEDED" | "NOT_COMMITTED" | null> => {
    try {
      const result = await reconcileSystemSettings(token, pending.submissionId);
      const state =
        typeof result.state === "string" ? result.state : "UNRESOLVED";
      return state === "COMMITTED" ||
        state === "SUPERSEDED" ||
        state === "NOT_COMMITTED"
        ? state
        : null;
    } catch {
      return null;
    }
  };

  /**
   * Finish a submission whose own reply never settled it.
   *
   * The durable evidence proves what this exact request did. The card then
   * reads the real Active inventory once (no write) so the short notice and the
   * marked row are what the server published; a failed read keeps that known
   * result and marks the list as its last successful read.
   */
  const finishFromEvidence = (
    pending: PendingNotificationApply,
    state: "COMMITTED" | "SUPERSEDED" | "NOT_COMMITTED",
  ) => {
    writePendingNotificationApply(principalId, applyScope, null);
    setPendingApply(null);
    setLocked(false);
    setSaving(false);
    if (state === "NOT_COMMITTED") {
      setNotice({
        tone: "error",
        title: "本次未保存",
        message:
          "已通过同一请求身份的持久证据确认本次复制没有发布。输入已保留，可修正后再次保存。",
        action: null,
      });
      return;
    }
    void queryClient.invalidateQueries({
      queryKey: [notificationDefinitionDetailQueryKey],
    });
    guard.guardNavigation(() =>
      navigate({
        to: "/operations/notifications",
        search: {
          copied: pending.webhookId,
          source: pending.sourceWebhookId ?? webhookId,
        },
      }),
    );
  };

  const copyMutation = useMutation({
    mutationFn: (input: {
      revisionId: string;
      expectedVersion: number;
      object: Record<string, unknown>;
      sourceId: string;
      submissionId: string;
    }) =>
      copyWebhookDefinition(token, {
        revisionId: input.revisionId,
        webhookId: input.sourceId,
        expectedVersion: input.expectedVersion,
        object: input.object,
        submissionId: input.submissionId,
      }),
    retry: false,
    onMutate: () => {
      setNotice(null);
      setLocked(true);
      setSaving(true);
    },
    onSuccess: (result, input) => {
      if (result.ok) {
        writePendingNotificationApply(principalId, applyScope, null);
        setPendingApply(null);
        setLocked(false);
        setSaving(false);
        void queryClient.invalidateQueries({
          queryKey: [notificationDefinitionDetailQueryKey],
        });
        // Success closes the card, shows the short notice on the inventory and
        // reads the real Active list, so the marked row is what was published.
        guard.guardNavigation(() =>
          navigate({
            to: "/operations/notifications",
            search: { copied: result.model.id, source: input.sourceId },
          }),
        );
        return;
      }
      if (isUnknownCommandResult(result.status, result.code)) {
        // The reply never settled this request. The submission keeps reading its
        // own evidence and the form stays locked until that settles or the
        // eight second window closes.
        setSaving(false);
        setNotice({
          tone: "warning",
          title: "正在核对本次复制",
          message:
            "本次复制没有收到可确认的回包。系统不会重复发布，正在用同一请求身份只读核对结果。",
          action: null,
        });
        return;
      }
      writePendingNotificationApply(principalId, applyScope, null);
      setPendingApply(null);
      setLocked(false);
      setSaving(false);
      if (result.status === 401) {
        setNotice({
          tone: "warning",
          title: "复制未保存：登录已过期",
          message:
            "输入已保留。重新登录后回到本卡核对当前配置，再明确保存；原请求没有重放。",
          action: "sign-in",
        });
        return;
      }
      if (result.status === 403) {
        setNotice({
          tone: "error",
          title: "本次未保存",
          message: notificationReasonLabel(
            result.details?.reason ?? null,
            "当前账号没有复制 Webhook 的权限，本次复制没有提交。",
          ),
          action: null,
        });
        return;
      }
      if (result.code === "webhook_id_already_exists") {
        setRefusedIdentifier(copyIdentifier);
        setTouched((previous) => new Set(previous).add("id"));
        setNotice({
          tone: "error",
          title: "本次未保存",
          message: "此标识符已存在，请换一个后保存。输入已保留。",
          action: null,
        });
        return;
      }
      if (result.code === "webhook_definition_not_found") {
        // The source left the exact Active this form was read from. Nothing was
        // written; the card closes and the real list is read again.
        guard.guardNavigation(() =>
          navigate({
            to: "/operations/notifications",
            search: { copyMissing: input.sourceId },
          }),
        );
        return;
      }
      if (result.status === 409) {
        setCheckRequired(true);
        setNotice({
          tone: "warning",
          title: "配置已更新，未保存",
          message:
            "输入已保留。请先核对当前配置；复制源没变时可再明确保存，已变则关闭后从清单重新打开。",
          action: null,
        });
        return;
      }
      setShowIssues(true);
      if (issues.length > 0) {
        setAdvancedOpen(
          issues.some((issue) => NUMBER_FIELDS.includes(issue.field)),
        );
        setNotice({
          tone: "error",
          title: "本次未保存",
          message: "完整配置校验未通过，请修正标有说明的字段后再保存。",
          action: null,
        });
        return;
      }
      setNotice({
        tone: "error",
        title: "本次未保存",
        message:
          result.code === "configuration_credential_missing" &&
          result.details?.nextAction
            ? result.details.nextAction
            : "复制没有发布，输入已保留。请修正后重新保存。",
        action: null,
      });
    },
    onError: () => {
      setSaving(false);
      setLocked(false);
      setNotice({
        tone: "error",
        title: "本次未提交",
        message:
          "复制请求没有发出，也没有写入。输入已保留，可稍后再次显式保存。",
        action: null,
      });
    },
  });

  const suggestedId =
    definition === null
      ? ""
      : webhookCopyCandidateId(
          definition.document.id,
          (inventory?.items ?? []).map((item) => item.document.id),
        );

  const busy = locked;
  const closeCard = () => {
    submissionRef.current?.stop();
    submissionRef.current = null;
    void navigate({ to: "/operations/notifications" });
  };
  const dirty =
    form !== null &&
    baseline !== null &&
    (!sameAsSource(form, baseline.sourceValues) ||
      copyId.trim() !== suggestedId);
  const guard = useNotificationCardGuard({
    busy,
    dirty,
    onClose: closeCard,
    onDiscard: () => {
      setForm(null);
      setTouched(new Set());
      setShowIssues(false);
      setNotice(null);
    },
    firstFieldId: "notification-copy-id",
    fallbackFocusId: "notification-definitions-background",
    painted: opening.phase !== "reading",
  });

  const submit = () => {
    if (
      form === null ||
      baseline === null ||
      definition === null ||
      busy ||
      !canCopy ||
      checkRequired ||
      readDegraded
    ) {
      return;
    }
    setShowIssues(true);
    setTouched((previous) => new Set([...previous, ...ALL_FORM_FIELDS]));
    if (issues.length > 0) {
      setAdvancedOpen(
        issues.some((issue) => NUMBER_FIELDS.includes(issue.field)),
      );
      setNotice({
        tone: "error",
        title: "本次未保存",
        message: "请修正标有说明的字段后再保存。",
        action: null,
      });
      return;
    }
    const identifierProblem =
      copyIdentifier.length === 0
        ? "请输入副本标识符后再保存。"
        : webhookIdentifierIssue(copyIdentifier);
    if (identifierProblem !== null) {
      setNotice({
        tone: "error",
        title: "本次未保存",
        message: identifierProblem,
        action: null,
      });
      return;
    }
    if (identifierTaken) {
      setNotice({
        tone: "error",
        title: "本次未保存",
        message: "此标识符已存在，请换一个后保存。",
        action: null,
      });
      return;
    }
    const submissionId = newNotificationSubmissionId();
    if (submissionId === null) {
      setNotice({
        tone: "error",
        title: "本次未提交",
        message:
          "浏览器无法生成这次复制的请求身份，本次未提交，也没有写入。请更新浏览器后重试。",
        action: null,
      });
      return;
    }
    const pending: PendingNotificationApply = {
      submissionId,
      webhookId: copyIdentifier,
      baselineRevisionId: baseline.revisionId,
      baselineVersion: baseline.version,
      action: "copy",
      sourceWebhookId: definition.document.id,
    };
    if (!retainNotificationApply(principalId, applyScope, pending)) {
      setNotice({
        tone: "error",
        title: "本次未提交",
        message:
          "浏览器无法保存这次复制的核对信息，本次复制未提交，也没有写入。输入已保留；恢复后可再次保存。",
        action: null,
      });
      return;
    }
    const submittedValues = { ...form, enabled: false };
    setPendingApply(pending);
    setNotice(null);
    setSaving(false);
    setLocked(true);
    submissionRef.current = startNotificationSubmission({
      send: () =>
        copyMutation.mutateAsync({
          revisionId: baseline.revisionId,
          expectedVersion: baseline.version,
          object: buildWebhookObject(copyIdentifier, submittedValues),
          sourceId: definition.document.id,
          submissionId,
        }),
      reconcile: () => readEvidence(pending),
      answered: (result) =>
        result.ok || !isUnknownCommandResult(result.status, result.code),
      isCurrent: () => generationRef.current === authGeneration,
      onProgress: () => setSaving(true),
      onOutcome: (outcome) => {
        submissionRef.current = null;
        if (outcome.kind === "abandoned") return;
        setSaving(false);
        if (outcome.kind === "reply") {
          // The request's own answer already settled the card through the
          // mutation; nothing else may be read or presented.
          return;
        }
        if (outcome.kind === "timeout") {
          // The card closes with the timeout statement and every read of this
          // receipt stops. The write that was already sent keeps running;
          // nothing is replayed and no notice is restored on the next page.
          writePendingNotificationApply(principalId, applyScope, null);
          setPendingApply(null);
          setLocked(false);
          guard.guardNavigation(() =>
            navigate({
              to: "/operations/notifications",
              search: { copyTimeout: "1" },
            }),
          );
          return;
        }
        finishFromEvidence(
          pending,
          outcome.value as "COMMITTED" | "SUPERSEDED" | "NOT_COMMITTED",
        );
      },
    });
  };

  const checkCurrent = async () => {
    if (checking || busy) return;
    setChecking(true);
    try {
      const refreshed = await definitionQuery.refetch();
      const latest =
        refreshed.data?.ok === true ? refreshed.data.model.webhook : null;
      if (latest === null) {
        setNotice({
          tone: "error",
          title: "暂无法核对",
          message:
            "读取当前复制源失败，输入已保留。请恢复读取后再核对，不会重发原请求。",
          action: null,
        });
        return;
      }
      const latestValues = webhookFormFromDocument(latest.document);
      const sourceUnchanged =
        baseline !== null && sameAsSource(latestValues, baseline.sourceValues);
      if (!sourceUnchanged) {
        setNotice({
          tone: "warning",
          title: "当前配置已被修改",
          message:
            "复制源已变化，本次输入不会覆盖新配置。请关闭后从清单重新打开。",
          action: null,
        });
        return;
      }
      if (latest.activeConfiguration === null) {
        setNotice({
          tone: "warning",
          title: "当前配置不可用",
          message: "没有读到当前生效版本，输入已保留。请恢复读取后再核对。",
          action: null,
        });
        return;
      }
      setBaseline({
        revisionId: latest.activeConfiguration.revisionId,
        version: latest.activeConfiguration.version,
        sourceValues: latestValues,
        enabled: latest.document.enabled,
      });
      setCheckRequired(false);
      setNotice({
        tone: "success",
        title: "已核对当前配置",
        message: "复制源没有变化，可按实际核对过的基线再次明确保存。",
        action: null,
      });
    } catch {
      setNotice({
        tone: "error",
        title: "暂无法核对",
        message:
          "读取当前配置失败，输入已保留。请恢复读取后再核对，不会重发原请求。",
        action: null,
      });
    } finally {
      setChecking(false);
    }
  };

  const titleId = "notification-copy-title";
  const saveDisabled =
    busy ||
    form === null ||
    baseline === null ||
    definition === null ||
    !canCopy ||
    checkRequired ||
    pendingApply !== null ||
    readDegraded ||
    identifierTaken ||
    copyIdentifier.length === 0;

  return (
    <>
      <NotificationCard
        layerRef={guard.layerRef}
        closing={guard.closing || guard.formExiting}
        hidden={guard.formHidden}
        inert={guard.formInert}
        busy={busy}
        title="复制 Webhook"
        titleId={titleId}
        accessibleName={`复制 Webhook ${webhookId}`}
        closeDisabled={busy}
        onRequestClose={guard.attemptClose}
        opening={opening}
        openingDetail={opening.phase === "failed" ? "本次读取没有完成" : null}
        size="form"
        footer={
          form !== null && baseline !== null ? (
            <>
              <span
                className="mf-notification-copy-note"
                id="notification-copy-disabled-note"
              >
                副本固定停用。
              </span>
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={guard.attemptClose}
              >
                取消
              </Button>
              {checkRequired && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={checking || busy}
                  onClick={() => void checkCurrent()}
                >
                  {checking ? "核对中…" : "核对当前配置"}
                </Button>
              )}
              <Button
                type="submit"
                form="notification-copy-form"
                disabled={saveDisabled}
                aria-busy={saving}
              >
                {saving ? "保存中…" : "保存"}
              </Button>
            </>
          ) : null
        }
      >
        {readFailed && detail === null && (
          <NotificationCardStatus
            variant="error"
            title={
              definitionQuery.data !== undefined &&
              definitionQuery.data.ok === false
                ? definitionQuery.data.failure.title
                : "复制源读取失败"
            }
          >
            <p>
              {definitionQuery.data !== undefined &&
              definitionQuery.data.ok === false
                ? definitionQuery.data.failure.nextAction
                : "没有读取到复制源，因此没有打开可填写的复制表单。"}
            </p>
            <div className="mf-actions">
              <Button
                type="button"
                variant="secondary"
                onClick={() => void definitionQuery.refetch()}
                disabled={definitionQuery.isFetching}
              >
                {definitionQuery.isFetching ? "正在重试…" : "重试读取"}
              </Button>
              <Button type="button" variant="secondary" onClick={closeCard}>
                关闭
              </Button>
            </div>
          </NotificationCardStatus>
        )}
        {detail !== null && definition === null && (
          <NotificationCardStatus variant="info" title="没有可复制的定义">
            <p>当前生效配置不包含这个 Webhook 定义，复制表单不会打开。</p>
            <div className="mf-actions">
              <Button type="button" variant="secondary" onClick={closeCard}>
                返回通知列表
              </Button>
            </div>
          </NotificationCardStatus>
        )}
        {definition !== null && !canCopy && (
          <NotificationCardStatus variant="warning" title="当前不能复制">
            <p>
              {notificationReasonLabel(
                definition.actions.copy.reason,
                "当前账号没有复制 Webhook 的权限。",
              )}
            </p>
            <div className="mf-actions">
              <Button type="button" variant="secondary" onClick={closeCard}>
                返回通知列表
              </Button>
            </div>
          </NotificationCardStatus>
        )}
        {definition !== null &&
          canCopy &&
          form !== null &&
          baseline !== null && (
            <ScrollRegion className="mf-notification-card-scroll" axis="y">
              <form
                id="notification-copy-form"
                className="mf-notification-seamless-form mf-notification-copy-form"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  submit();
                }}
              >
                {notice !== null && (
                  <StatusBanner variant={notice.tone} title={notice.title}>
                    <p>{notice.message}</p>
                    {notice.action === "sign-in" && (
                      <div className="mf-actions">
                        <Button
                          type="button"
                          onClick={() => {
                            authStore.setEntryNotice({
                              kind: "warning",
                              title: "登录已过期",
                              message: "本次复制未执行。",
                              nextAction:
                                "请重新登录后回到本卡核对已保留的输入，再明确保存。",
                            });
                            authRejected();
                          }}
                        >
                          重新登录
                        </Button>
                      </div>
                    )}
                  </StatusBanner>
                )}
                {readDegraded && (
                  <StatusBanner variant="warning" title="最新读取失败">
                    <p>
                      显示的是上次成功读取的复制源，不能作为新的保存基线。恢复读取后再保存。
                    </p>
                  </StatusBanner>
                )}
                {pendingApply !== null && (
                  <StatusBanner variant="warning" title="复制结果待核实">
                    <p>
                      本次复制的回执尚未确认。页面只会用同一请求身份只读核对，不会再次发布。
                    </p>
                  </StatusBanner>
                )}
                <NotificationWebhookFormFields
                  idPrefix="notification-copy"
                  form={form}
                  events={detail?.supportedEvents ?? []}
                  locked={busy}
                  fieldIssue={fieldIssue}
                  identifier={{
                    kind: "editable",
                    value: copyId,
                    issue: identifierIssue,
                  }}
                  onChange={(patch) => {
                    setForm({ ...form, ...patch });
                    setNotice(null);
                  }}
                  onIdentifier={(value) => {
                    setCopyId(value);
                    setRefusedIdentifier(null);
                    setNotice(null);
                  }}
                  onTouched={markTouched}
                  enablementLocked
                  disabledNoteId="notification-copy-disabled-note"
                  advancedOpen={advancedOpen}
                  onAdvanced={setAdvancedOpen}
                />
              </form>
            </ScrollRegion>
          )}
      </NotificationCard>
      <NotificationDiscardConfirmation guard={guard} />
    </>
  );
}

function sameAsSource(
  form: WebhookFormValues,
  source: WebhookFormValues,
): boolean {
  return (
    form.url === source.url &&
    form.secretEnv === source.secretEnv &&
    form.events.length === source.events.length &&
    form.events.every((event, index) => event === source.events[index]) &&
    form.timeoutSeconds === source.timeoutSeconds &&
    form.maxAttempts === source.maxAttempts &&
    form.baseRetrySeconds === source.baseRetrySeconds &&
    form.maxRetrySeconds === source.maxRetrySeconds
  );
}
