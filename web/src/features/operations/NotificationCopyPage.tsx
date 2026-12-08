/**
 * The editable Webhook copy card.
 *
 * The card reads the exact source definition and its Active baseline, fills the
 * shared form with the source settings, a fresh editable identity and the fixed
 * disabled state, and publishes the reviewed copy only when the operator saves.
 * Opening, cancelling and discarding write nothing. The source and every
 * sibling definition keep their values.
 *
 * One Save sends exactly one checked copy command against the read baseline:
 *
 * - field and identifier refusals keep the input and expand the failing block;
 * - a changed Active holds the card until the operator explicitly re-reads it;
 *   when the copy source is unchanged the checked Active becomes the baseline,
 *   and when the source changed the card states that it must be closed and
 *   reopened from the inventory;
 * - a source removed from the Active while this request was sent is a known
 *   refusal: the card closes with "本次未保存" and reads the real inventory;
 * - a lost receipt is read back by its own request identity inside the shared
 *   eight second window, never by "the values already match";
 * - a settled save closes the card, states one short notice on the inventory
 *   and marks the copy the server really read back.
 */

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useAuthGeneration, useAuthToken } from "../../shared/api/auth-context";
import { authStore } from "../../shared/api/auth-store";
import {
  copyWebhookDefinition,
  fetchAuthenticatedPrincipal,
  fetchNotificationDefinitionDetail,
} from "../../shared/api/api-client";
import {
  notificationDefinitionDetailQueryKey,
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
  webhookCopyCandidateId,
  webhookCopyForm,
  sameWebhookForm,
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

interface SourceBaseline {
  readonly revisionId: string;
  readonly version: number;
  readonly sourceValues: WebhookFormValues;
}

export function NotificationCopyPage() {
  const { webhookId } = useParams({
    from: "/operations/notifications/copy/$webhookId",
  });
  const token = useAuthToken();
  const returnToSignIn = useNotificationFormSignIn();
  const navigate = useNavigate();
  const authGeneration = useAuthGeneration();

  const [form, setForm] = useState<WebhookFormValues | null>(null);
  const [copyId, setCopyId] = useState("");
  const [filledFor, setFilledFor] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<SourceBaseline | null>(null);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [showIssues, setShowIssues] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [notice, setNotice] = useState<{
    readonly tone: "error" | "warning" | "success";
    readonly title: string;
    readonly message: string;
  } | null>(null);
  const [locked, setLocked] = useState(false);
  const [saving, setSaving] = useState(false);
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
  const [refusedIdentifier, setRefusedIdentifier] = useState<string | null>(
    null,
  );
  const [draftNotice, setDraftNotice] = useState<string | null>(null);

  const submissionRef = useRef<NotificationSubmission | null>(null);
  /** The source values this card compared when a check became required. */
  const checkedSource = useRef<WebhookFormValues | null>(null);
  const filledDraft = useRef(false);
  /** This request settled the card: its input is never retained after it. */
  const sealed = useRef(false);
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
  // never silently rewrites the operator's input; only the explicit
  // "核对当前配置" action adopts newer values.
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
    });
  }, [active, definition, filledFor, inventory, settled, sourceValues]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // A retained copy draft returns the reviewed form with the source baseline it
  // was reviewed against; a moved Active keeps the input and asks for one
  // explicit current-configuration check before the next save.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (sealed.current) return;
    if (filledDraft.current || principalId === null || baseline === null) {
      return;
    }
    filledDraft.current = true;
    const draft = readNotificationFormDraft(principalId, applyScope);
    if (draft === null) return;
    if (
      !draft.checkAfterSignIn &&
      draft.sourceValues !== undefined &&
      sourceValues !== null &&
      !sameWebhookForm(draft.sourceValues, sourceValues)
    ) {
      // The copy source changed under this input; the current read is the only
      // safe starting point, so reopening never re-binds stale values.
      clearNotificationFormDraft(principalId, applyScope);
      return;
    }
    setForm(draft.form);
    setCheckAfterSignIn(draft.checkAfterSignIn === true);
    const retainedSource = draft.sourceValues ?? baseline.sourceValues;
    if (draft.checkAfterSignIn) {
      setBaseline({
        revisionId: draft.revisionId,
        version: draft.version,
        sourceValues: retainedSource,
      });
    }
    if (draft.copyId !== undefined) setCopyId(draft.copyId);
    const matches =
      active !== null &&
      active.revisionId === draft.revisionId &&
      active.version === draft.version;
    if (matches && !draft.checkAfterSignIn) {
      setDraftNotice("已恢复上次未保存的输入。核对后可明确保存。");
      return;
    }
    checkedSource.current = retainedSource;
    setCheckRequired(true);
    if (draft.checkAfterSignIn) {
      setSaveReview(notificationSaveSignInFeedback);
    } else {
      setDraftNotice("已恢复未保存的输入。请先核对当前配置。");
    }
  }, [active, applyScope, baseline, principalId, sourceValues]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Keep the reviewed copy form available to this exact card across a reload or
  // a formal sign-in continuation. A submitted form is never retained, so no
  // copy request can be replayed from browser storage.
  useEffect(() => {
    if (sealed.current) return;
    if (principalId === null || baseline === null || form === null) return;
    if (locked) return;
    const reviewed =
      !sameAsSource(form, baseline.sourceValues) || copyId.trim().length > 0;
    if (!reviewed) {
      clearNotificationFormDraft(principalId, applyScope);
      return;
    }
    writeNotificationFormDraft(principalId, applyScope, {
      kind: "copy",
      subject: webhookId,
      revisionId: baseline.revisionId,
      version: baseline.version,
      form,
      copyId,
      sourceValues: baseline.sourceValues,
      checkAfterSignIn,
    });
  }, [
    applyScope,
    baseline,
    checkAfterSignIn,
    copyId,
    form,
    locked,
    principalId,
    webhookId,
  ]);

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
    saveFieldIssue?.field === field
      ? saveFieldIssue.message
      : showIssues || touched.has(field)
        ? webhookFormIssueFor(issues, field)
        : null;
  const markTouched = (field: WebhookFormField | "id") =>
    setTouched((previous) => new Set(previous).add(field));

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
      clearNotificationFormDraft(principalId, applyScope);
      setForm(null);
      setTouched(new Set());
      setShowIssues(false);
      setNotice(null);
      setCheckRequired(false);
      setDraftNotice(null);
    },
    firstFieldId: "notification-copy-id",
    fallbackFocusId: "notification-definitions-background",
    painted: opening.phase !== "reading",
  });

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
      saveFieldIssue !== null ||
      form === null ||
      baseline === null ||
      definition === null ||
      busy ||
      !canCopy ||
      checkRequired ||
      readDegraded ||
      principalId === null
    ) {
      return;
    }
    setSaveChecked(false);
    setSaveFailure(null);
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
      });
      return;
    }
    if (identifierTaken) {
      setNotice({
        tone: "error",
        title: "本次未保存",
        message: "此标识符已存在，请换一个后保存。",
      });
      return;
    }
    setNotice(null);
    const submissionId = newNotificationSubmissionId();
    if (submissionId === null) {
      setSaveFailure(notificationSavePreflightFailure("identity"));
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
      setSaveFailure(notificationSavePreflightFailure("storage"));
      return;
    }
    const submittedValues = { ...form, enabled: false };
    const submittedBaseline = baseline;
    const sourceId = definition.document.id;
    const generation = authStore.getGeneration();
    setSaving(false);
    setLocked(true);
    submissionRef.current = startNotificationSubmission({
      send: () =>
        copyMutation.mutateAsync({
          revisionId: submittedBaseline.revisionId,
          expectedVersion: submittedBaseline.version,
          object: buildWebhookObject(copyIdentifier, submittedValues),
          sourceId,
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
        if (outcome.kind === "timeout") {
          // The card closes with the timeout statement and every read of this
          // receipt stops. The write that was already sent keeps running;
          // nothing is replayed and no notice is restored on the next page.
          clearNotificationFormDraft(principalId, applyScope);
          finish({ kind: "timeout" });
          return;
        }
        const result = outcome.value;
        if (result.ok) {
          clearNotificationFormDraft(principalId, applyScope);
          finish({
            kind: "copied",
            webhookId: copyIdentifier,
            sourceWebhookId: sourceId,
          });
          return;
        }
        if (result.code === "webhook_definition_not_found") {
          // The source left the exact Active this form was read from. Nothing
          // was written; the card closes and the real list is read again.
          clearNotificationFormDraft(principalId, applyScope);
          finish({ kind: "removed", action: "copy", subject: sourceId });
          return;
        }
        setSaving(false);
        setLocked(false);
        if (result.status === 401) {
          sealed.current = true;
          writeNotificationFormDraft(principalId, applyScope, {
            kind: "copy",
            subject: sourceId,
            revisionId: submittedBaseline.revisionId,
            version: submittedBaseline.version,
            form: submittedValues,
            copyId,
            sourceValues: submittedBaseline.sourceValues,
            checkAfterSignIn: true,
          });
          authStore.setEntryNotice({
            kind: "warning",
            title: "登录已过期",
            message: "本次复制未提交。",
            nextAction: "请重新登录后回到本卡核对已保留的输入，再明确保存。",
          });
          returnToSignIn();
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
          });
          return;
        }
        if (result.status === 409) {
          checkedSource.current = submittedBaseline.sourceValues;
          setCheckRequired(true);
          setSaveReview(notificationSaveConflictFeedback);
          return;
        }
        const refusedField = notificationPublicationFieldIssue(result);
        if (refusedField !== null) {
          if (NUMBER_FIELDS.includes(refusedField.field)) setAdvancedOpen(true);
          refuseSaveField(refusedField);
          return;
        }
        const failure = notificationPublicationFailure(result.code);
        if (failure !== null) {
          setSaveFailure({ title: "本次未保存", message: failure });
          return;
        }
        setNotice({
          tone: "error",
          title: "本次未保存",
          message: "复制没有发布，输入已保留。请修正后重新保存。",
        });
      },
    });
  };

  /**
   * Read the current source once, without writing. The same source values make
   * the freshly read Active the checked baseline; a changed source means this
   * input must be closed and reopened from the inventory.
   */
  const checkCurrent = async () => {
    if (checking || busy || baseline === null) return;
    const report = (feedback: NonNullable<typeof notice>) => {
      if (saveReview === null) setNotice(feedback);
      else setSaveReview(feedback);
    };
    setChecking(true);
    try {
      const refreshed = await definitionQuery.refetch();
      const latest =
        refreshed.isSuccess && refreshed.data?.ok === true
          ? refreshed.data.model.webhook
          : null;
      if (latest === null) {
        report({
          tone: "error",
          title: "暂无法核对",
          message:
            "读取当前复制源失败，输入已保留。请恢复读取后再核对，不会重发原请求。",
        });
        return;
      }
      if (latest.activeConfiguration === null) {
        report({
          tone: "warning",
          title: "当前配置不可用",
          message: "没有读到当前生效版本，输入已保留。请恢复读取后再核对。",
        });
        return;
      }
      const latestValues = webhookFormFromDocument(latest.document);
      const compared = checkedSource.current ?? baseline.sourceValues;
      if (!sameWebhookForm(latestValues, compared)) {
        report({
          tone: "warning",
          title: "当前配置已被修改",
          message:
            "复制源已变化，本次输入不会覆盖新配置。请关闭后从清单重新打开。",
        });
        setCheckRequired(true);
        return;
      }
      if (saveReview !== null) {
        const taken =
          webhookIdentifierIssue(copyIdentifier) === null &&
          (await readNotificationIdentifierTaken(token, copyIdentifier));
        setRefusedIdentifier(taken ? copyIdentifier : null);
        setSaveChecked(true);
      } else {
        setNotice({
          tone: "success",
          title: "已核对当前配置",
          message: "复制源没有变化，可按实际核对过的基线再次明确保存。",
        });
      }
      setBaseline({
        revisionId: latest.activeConfiguration.revisionId,
        version: latest.activeConfiguration.version,
        sourceValues: latestValues,
      });
      checkedSource.current = null;
      setCheckAfterSignIn(false);
      setCheckRequired(false);
      setSaveReview(null);
    } catch {
      report({
        tone: "error",
        title: "暂无法核对",
        message:
          "读取当前配置失败，输入已保留。请恢复读取后再核对，不会重发原请求。",
      });
    } finally {
      setChecking(false);
    }
  };

  const titleId = "notification-copy-title";
  const saveDisabled =
    saveFieldIssue !== null ||
    busy ||
    form === null ||
    baseline === null ||
    definition === null ||
    !canCopy ||
    checkRequired ||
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
              <div className="mf-notification-form-actions">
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
                    id={NOTIFICATION_SAVE_REVIEW_CHECK_ID}
                    disabled={checking || busy}
                    onClick={() => void checkCurrent()}
                  >
                    {checking ? "核对中…" : "核对当前配置"}
                  </Button>
                )}
                <Button
                  type="submit"
                  form="notification-copy-form"
                  id="notification-copy-save"
                  disabled={saveDisabled}
                  progress={{
                    shown: saving,
                    label: "正在保存",
                    idleLabel: "保存",
                  }}
                >
                  保存
                </Button>
              </div>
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
            <ScrollRegion
              className="mf-notification-card-scroll mf-notification-form-scroll"
              axis="y"
            >
              <form
                id="notification-copy-form"
                className="mf-notification-seamless-form mf-notification-copy-form"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  submit();
                }}
              >
                {draftNotice !== null && notice === null && (
                  <StatusBanner variant="info" title="保留的表单输入">
                    <p>{draftNotice}</p>
                  </StatusBanner>
                )}
                {notice !== null && (
                  <div className="mf-notification-save-feedback">
                    <StatusBanner variant={notice.tone} title={notice.title}>
                      <p>{notice.message}</p>
                    </StatusBanner>
                  </div>
                )}
                {readDegraded && (
                  <StatusBanner variant="warning" title="最新读取失败">
                    <p>
                      显示的是上次成功读取的复制源，不能作为新的保存基线。恢复读取后再保存。
                    </p>
                  </StatusBanner>
                )}
                <NotificationWebhookFormFields
                  idPrefix="notification-copy"
                  form={form}
                  events={detail?.supportedEvents ?? []}
                  locked={locked}
                  fieldIssue={fieldIssue}
                  identifier={{
                    kind: "editable",
                    value: copyId,
                    issue: identifierIssue,
                  }}
                  onChange={(patch) => {
                    changeSaveFields(patch);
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
        {canCopy && (
          <NotificationSaveReview
            feedback={saveReview ?? saveFailure}
            checking={checking}
            returnFocusId={
              saveReview !== null
                ? undefined
                : saveFieldIssue !== null
                  ? webhookFormFieldId(
                      "notification-copy",
                      saveFieldIssue.field,
                    )
                  : "notification-copy-save"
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
            saveButtonId="notification-copy-save"
            identifierId="notification-copy-id"
          />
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
