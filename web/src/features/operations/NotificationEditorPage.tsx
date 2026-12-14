/**
 * V2 Webhook definition editor card.
 *
 * The card reads the exact published Active definition with its optimistic
 * version and keeps the saved baseline, unsaved input and the signed-test
 * evidence visibly separate.
 *
 * One Save sends exactly one checked edit command against the exact Active the
 * card read:
 *
 * - field refusals keep the input and expand the failing block;
 * - a changed Active holds the card behind one explicit read-only check: when
 *   the edited definition is unchanged it stays editable and can be saved
 *   against the checked baseline, and when the definition itself changed the
 *   card states that it must be closed and reopened from the inventory;
 * - a definition removed from the Active while this request was sent is a
 *   known refusal: the card closes with "本次未保存" and reads the real list;
 * - a lost receipt is settled only by that request's own durable evidence
 *   inside the shared eight second window. Matching values, a missing row or a
 *   later publication never settle it, and the card closes with the timeout
 *   statement while the sent write is not cancelled.
 *
 * Unsaved input is never submitted as if it were the baseline, stale test
 * evidence is discarded when the input, version or definition changes, and a
 * late response never replaces a newer context.
 */

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useAuthGeneration, useAuthToken } from "../../shared/api/auth-context";
import {
  fetchAuthenticatedPrincipal,
  saveWebhookDefinition,
  testWebhookDefinitionForm,
} from "../../shared/api/api-client";
import { notificationDefinitionDetailQueryOptions } from "./notification-query";
import { useAuthorizedReadAuthorityRecovery } from "../../shared/auth/AuthorizedReadBoundary";
import { useNotificationFormSignIn } from "../../shared/auth/form-sign-in";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { Button } from "../../shared/ui/Button";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  buildWebhookObject,
  canonicalWebhookForm,
  notificationEventLabel,
  notificationReasonLabel,
  sameWebhookForm,
  webhookFormFromDocument,
  webhookFormIssueFor,
  webhookFormIssues,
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
  notificationPublicationCandidateRejected,
  notificationPublicationFailure,
  notificationPublicationFieldIssue,
  NOTIFICATION_CANDIDATE_REJECTED_MESSAGE,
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
import {
  NOTIFICATION_FORM_TEST_SUCCESS_MESSAGE,
  webhookTestFeedback,
  webhookTestReplyFailure,
  type NotificationTestFeedback,
} from "./notification-test-result";
import { NotificationShortNotice } from "./NotificationShortNotice";

interface SavedDefinition {
  readonly revisionId: string;
  readonly revisionVersion: number;
  readonly revisionStatus: string;
  readonly values: WebhookFormValues;
}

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

const SAVE_BUTTON_ID = "notification-edit-save";

export function NotificationEditorPage() {
  const { webhookId } = useParams({
    from: "/operations/notifications/editor/$webhookId",
  });
  const token = useAuthToken();
  const returnToSignIn = useNotificationFormSignIn();
  const navigate = useNavigate();
  const [form, setForm] = useState<WebhookFormValues | null>(null);
  const [baseline, setBaseline] = useState<SavedDefinition | null>(null);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [showIssues, setShowIssues] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [savePermissionDenied, setSavePermissionDenied] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [testFeedback, setTestFeedback] = useState<{
    readonly context: string;
    readonly feedback: NotificationTestFeedback;
  } | null>(null);
  const [testReadRequired, setTestReadRequired] = useState(false);
  const [testBaselineAccepted, setTestBaselineAccepted] = useState(false);
  const [testNotice, setTestNotice] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testProgress, setTestProgress] = useState(false);
  const [testToast, setTestToast] = useState<{
    readonly sequence: number;
    readonly message: string;
    readonly context: string;
  } | null>(null);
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
  /** The read-only latest-configuration entry settled; focus its test control. */
  const returnFocusToTest = useRef(false);
  const [saving, setSaving] = useState(false);
  const [locked, setLocked] = useState(false);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  /** The exact definition this card compared when a check was required. */
  const checkedSource = useRef<SavedDefinition | null>(null);
  const filledDraft = useRef(false);
  /** This request settled the card: its input is never retained after it. */
  const sealed = useRef(false);

  const formRef = useRef(form);
  const baselineRef = useRef(baseline);
  const submissionRef = useRef<NotificationSubmission | null>(null);
  const testSubmissionRef = useRef<NotificationSubmission | null>(null);
  const testReadRef = useRef<HTMLButtonElement | null>(null);
  const authGeneration = useAuthGeneration();
  const generationRef = useRef(authGeneration);
  useEffect(() => {
    generationRef.current = authGeneration;
  }, [authGeneration]);
  useEffect(() => {
    formRef.current = form;
  }, [form]);
  useEffect(() => {
    baselineRef.current = baseline;
  }, [baseline]);
  useEffect(
    () => () => {
      submissionRef.current?.stop();
      submissionRef.current = null;
      testSubmissionRef.current?.stop();
      testSubmissionRef.current = null;
    },
    [],
  );
  useEffect(() => {
    if (testReadRequired) testReadRef.current?.focus({ preventScroll: true });
  }, [testReadRequired]);
  useEffect(() => {
    if (!returnFocusToTest.current) return;
    returnFocusToTest.current = false;
    document
      .getElementById("notification-edit-test")
      ?.focus({ preventScroll: true });
  }, [checking, testReadRequired]);

  const principalQuery = useQuery({
    queryKey: ["authenticated-principal", authGeneration],
    queryFn: () => fetchAuthenticatedPrincipal(token),
    enabled: token !== null,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 60_000,
  });
  const principalId = principalQuery.data?.principalId ?? null;
  const applyScope = notificationApplyScope("editor", webhookId);

  const definitionQuery = useQuery(
    notificationDefinitionDetailQueryOptions(token, webhookId),
  );
  useAuthorizedReadAuthorityRecovery(definitionQuery);
  // The edit card opens with the same half second / two seconds / eight seconds
  // rules as every other read card. Both a thrown read and the bounded failure
  // document the API publishes for an unavailable service settle this opening as
  // a failure; only a real definition document opens the form.
  const definitionReadFailed =
    definitionQuery.isError || definitionQuery.data?.ok === false;
  // This opening owns the read it started on entry: until that read settles,
  // the card stays in its opening stages, and an answer cached from an earlier
  // opening never presents itself as this entry's result.
  const definitionSettled = definitionQuery.isFetchedAfterMount;
  const opening = useNotificationQueryOpening({
    subject: `${token === null ? "anonymous" : webhookId}`,
    pending: !definitionSettled,
    failed: definitionSettled && definitionReadFailed,
  });

  const liveDefinitionModel =
    definitionQuery.data?.ok === true ? definitionQuery.data.model : null;
  const loadedDefinition = useLastSuccessfulRead(liveDefinitionModel);
  const readDegraded =
    liveDefinitionModel === null && loadedDefinition !== null;
  const definition = loadedDefinition?.webhook ?? null;
  const activeConfiguration = definition?.activeConfiguration ?? null;
  const serverValues =
    definition === null ? null : webhookFormFromDocument(definition.document);
  const currentForm = form ?? (serverValues !== null ? serverValues : null);
  const saveAvailable = definition?.actions.edit.available === true;
  const readOnlyDefinition =
    definition !== null && (!saveAvailable || savePermissionDenied);
  const testContext =
    currentForm === null || baseline === null
      ? ""
      : JSON.stringify([
          webhookId,
          currentForm.url,
          currentForm.secretEnv,
          baseline.revisionId,
          baseline.revisionVersion,
        ]);
  const dirty =
    currentForm !== null &&
    baseline !== null &&
    !sameWebhookForm(currentForm, baseline.values);
  const clearTestResult = () => {
    setTestFeedback(null);
    setTestNotice(null);
    setTestToast(null);
  };

  // The card adopts the definition it read as its baseline. A changed Active
  // while local input exists never silently replaces that input: the card
  // keeps it and requires one explicit current-configuration check.
  /* eslint-disable react-hooks/exhaustive-deps */
  useEffect(() => {
    if (loadedDefinition === null) return;
    const currentActive = loadedDefinition.webhook.activeConfiguration;
    const previous = baselineRef.current;
    const local = formRef.current;
    const hasLocalEdits =
      previous !== null &&
      local !== null &&
      !sameWebhookForm(local, previous.values);

    if (currentActive === null) {
      if (hasLocalEdits) {
        setSavedNotice(null);
        clearTestResult();
        return;
      }
      setBaseline(null);
      setForm(null);
      return;
    }
    const server = {
      revisionId: currentActive.revisionId,
      revisionVersion: currentActive.version,
      revisionStatus: currentActive.status,
      values: webhookFormFromDocument(loadedDefinition.webhook.document),
    };
    const values = server.values;
    if (previous === null) {
      setBaseline(server);
      setForm(values);
      setSavedNotice(null);
      clearTestResult();
      return;
    }
    if (
      previous.revisionId === server.revisionId &&
      previous.revisionVersion === server.revisionVersion &&
      previous.revisionStatus === server.revisionStatus
    ) {
      return;
    }
    if (!hasLocalEdits) {
      const versionChanged =
        previous.revisionVersion !== server.revisionVersion;
      setBaseline(server);
      setForm(values);
      if (versionChanged) clearTestResult();
      return;
    }
    clearTestResult();
    setTestBaselineAccepted(false);
    setCheckRequired(true);
    if (checkedSource.current === null) checkedSource.current = previous;
  }, [
    loadedDefinition?.webhook.activeConfiguration?.revisionId,
    loadedDefinition?.webhook.activeConfiguration?.version,
    loadedDefinition?.webhook.activeConfiguration?.status,
  ]);
  /* eslint-enable react-hooks/exhaustive-deps */

  // A fresh successful read is the authority for whether saving is available
  // again. A failed read leaves the 403 state in place so the card cannot
  // present an executable form that the server just denied.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (savePermissionDenied && definition?.actions.edit.available === true) {
      setSavePermissionDenied(false);
    }
  }, [
    definitionQuery.dataUpdatedAt,
    definition?.actions.edit.available,
    savePermissionDenied,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // A retained draft is input only. It returns the reviewed form with the
  // baseline it was reviewed against; a moved Active keeps the input and asks
  // for one explicit current-configuration check before the next save.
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
      serverValues !== null &&
      !sameWebhookForm(draft.sourceValues, serverValues)
    ) {
      // The definition changed under this input; the current read is the only
      // safe starting point, so reopening never re-binds stale values.
      clearNotificationFormDraft(principalId, applyScope);
      return;
    }
    setForm(draft.form);
    setCheckAfterSignIn(draft.checkAfterSignIn === true);
    setAdvancedOpen(draft.advancedOpen === true);
    const retainedBaseline = {
      ...baseline,
      revisionId: draft.revisionId,
      revisionVersion: draft.version,
      values: draft.sourceValues ?? baseline.values,
    };
    if (draft.checkAfterSignIn) setBaseline(retainedBaseline);
    const matches =
      activeConfiguration !== null &&
      activeConfiguration.revisionId === draft.revisionId &&
      activeConfiguration.version === draft.version;
    if (matches && !draft.checkAfterSignIn) {
      setDraftNotice("已恢复上次未保存的输入。核对后可明确保存。");
      return;
    }
    checkedSource.current = retainedBaseline;
    setCheckRequired(true);
    if (draft.checkAfterSignIn) {
      setSaveReview(notificationSaveSignInFeedback);
    } else {
      setDraftNotice("已恢复未保存的输入。请先核对当前配置。");
    }
  }, [activeConfiguration, applyScope, baseline, principalId, serverValues]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Every reviewed change stays available to this exact card, so a reload or a
  // formal sign-in continuation returns the operator's own unsaved input. A
  // submitted form is not retained: the request is never replayed.
  useEffect(() => {
    if (sealed.current) return;
    if (principalId === null || baseline === null || currentForm === null) {
      return;
    }
    if (locked) return;
    if (!dirty) {
      clearNotificationFormDraft(principalId, applyScope);
      return;
    }
    writeNotificationFormDraft(principalId, applyScope, {
      kind: "edit",
      subject: webhookId,
      revisionId: baseline.revisionId,
      version: baseline.revisionVersion,
      form: currentForm,
      sourceValues: baseline.values,
      checkAfterSignIn,
      advancedOpen,
    });
  }, [
    advancedOpen,
    applyScope,
    baseline,
    checkAfterSignIn,
    currentForm,
    dirty,
    locked,
    principalId,
    webhookId,
  ]);

  const saveMutation = useMutation({
    mutationFn: (input: {
      revisionId: string;
      expectedVersion: number;
      object: Record<string, unknown>;
      values: WebhookFormValues;
      submissionId: string;
    }) =>
      saveWebhookDefinition(token, {
        revisionId: input.revisionId,
        webhookId,
        expectedVersion: input.expectedVersion,
        object: input.object,
        submissionId: input.submissionId,
      }),
    retry: false,
    onMutate: () => {
      setError(null);
      setSavedNotice(null);
    },
  });

  const closeCard = () => {
    submissionRef.current?.stop();
    submissionRef.current = null;
    testSubmissionRef.current?.stop();
    testSubmissionRef.current = null;
    void navigate({ to: "/operations/notifications" });
  };
  const busy = locked || testing;
  const guard = useNotificationCardGuard({
    busy,
    dirty,
    onClose: closeCard,
    onDiscard: () => {
      clearNotificationFormDraft(principalId, applyScope);
      if (baseline !== null) setForm(baseline.values);
      setTouched(new Set());
      setShowIssues(false);
      setError(null);
      setSavedNotice(null);
      clearTestResult();
      setTestReadRequired(false);
      setCheckRequired(false);
      setDraftNotice(null);
    },
    firstFieldId: "notification-edit-url",
    fallbackFocusId: "notification-definitions-background",
    painted: opening.phase !== "reading",
  });

  const issues = currentForm === null ? [] : webhookFormIssues(currentForm);
  const fieldIssue = (field: string): string | null =>
    saveFieldIssue?.field === field
      ? saveFieldIssue.message
      : showIssues || touched.has(field)
        ? webhookFormIssueFor(issues, field as (typeof ALL_FORM_FIELDS)[number])
        : null;
  const markTouched = (field: string) =>
    setTouched((previous) => new Set(previous).add(field));

  const updateForm = (patch: Partial<WebhookFormValues>) => {
    if (currentForm === null) return;
    changeSaveFields(patch);
    const next = { ...currentForm, ...patch };
    formRef.current = next;
    setForm(next);
    setError(null);
    setSavedNotice(null);
    // The signed test belongs to one exact receiver and secret reference;
    // editing either one clears both its in-card result and the corner notice.
    if (patch.url !== undefined || patch.secretEnv !== undefined) {
      clearTestResult();
    }
  };

  const activeTestFeedback =
    testFeedback !== null && testFeedback.context === testContext
      ? testFeedback.feedback
      : null;
  const canTest =
    currentForm !== null &&
    baseline !== null &&
    !testReadRequired &&
    (!checkRequired || testBaselineAccepted) &&
    saveFieldIssue === null &&
    webhookFormIssues(currentForm).length === 0 &&
    definition?.actions.test.available === true;
  const editable =
    !readOnlyDefinition && currentForm !== null && baseline !== null;
  const title =
    definition === null
      ? "编辑 Webhook 定义"
      : readOnlyDefinition
        ? `查看 Webhook ${definition.document.id}`
        : `编辑 Webhook ${definition.document.id}`;
  const titleId = "notification-edit-title";
  const saveDisabled =
    saveFieldIssue !== null ||
    busy ||
    readDegraded ||
    checkRequired ||
    testReadRequired ||
    definition === null ||
    baseline === null ||
    currentForm === null ||
    readOnlyDefinition ||
    !saveAvailable ||
    !dirty ||
    issues.length > 0;

  const definitionFailureDetail = !definitionReadFailed
    ? null
    : definitionQuery.data !== undefined && definitionQuery.data.ok === false
      ? definitionQuery.data.failure.title
      : "本次读取没有完成";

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

  /**
   * Read the current definition once, without writing, and decide what this
   * held card may do next: the same edited values make the freshly read Active
   * the checked baseline, and any change to the definition itself means this
   * input must be closed and reopened from the inventory.
   */
  const checkCurrent = async () => {
    if (checking || busy || baseline === null) return;
    const report = (title: string, message: string) => {
      if (saveReview === null) setError(message);
      else setSaveReview({ title, message });
    };
    setChecking(true);
    try {
      const refreshed = await definitionQuery.refetch();
      const latest =
        refreshed.isSuccess && refreshed.data?.ok === true
          ? refreshed.data.model.webhook
          : null;
      if (latest === null || latest.activeConfiguration === null) {
        report(
          "暂无法核对",
          "核对没有完成：当前定义不可读。输入仍保留；恢复读取后再核对，不会重发原请求。",
        );
        return;
      }
      const latestValues = webhookFormFromDocument(latest.document);
      const compared = checkedSource.current ?? baseline;
      const unchanged = sameWebhookForm(latestValues, compared.values);
      if (!unchanged) {
        report(
          "当前配置已被修改",
          "当前定义已被修改，本次输入不会覆盖新配置。请关闭后从清单重新打开。",
        );
        setCheckRequired(true);
        return;
      }
      const checked = {
        revisionId: latest.activeConfiguration.revisionId,
        revisionVersion: latest.activeConfiguration.version,
        revisionStatus: latest.activeConfiguration.status,
        values: latestValues,
      };
      setBaseline(checked);
      baselineRef.current = checked;
      checkedSource.current = null;
      setCheckAfterSignIn(false);
      setCheckRequired(false);
      setTestReadRequired(false);
      setTestBaselineAccepted(false);
      setSaveReview(null);
      setError(null);
      if (saveReview !== null) {
        setSaveChecked(true);
      } else {
        setDraftNotice(
          `已核对当前配置（版本 ${checked.revisionVersion}）。确认后可明确保存。`,
        );
      }
    } catch {
      report(
        "暂无法核对",
        "核对没有完成：读取当前定义失败。输入仍保留；恢复读取后再核对，不会重发原请求。",
      );
    } finally {
      setChecking(false);
    }
  };

  /**
   * Read the current definition once for a refused signed test.
   *
   * This is a GET only: the retained input is never replaced, a test or save is
   * never sent, and the read baseline becomes the current Active so the
   * operator can explicitly decide whether to test again. A changed definition
   * still needs the editor's own save check before it can be saved.
   */
  const readLatestForTest = async () => {
    if (!testReadRequired || checking || busy) return;
    setChecking(true);
    setTestNotice(null);
    try {
      const refreshed = await definitionQuery.refetch();
      const latest =
        refreshed.isSuccess && refreshed.data?.ok === true
          ? refreshed.data.model.webhook
          : null;
      if (latest === null || latest.activeConfiguration === null) {
        const removed =
          refreshed.data?.ok === false &&
          refreshed.data.failure.kind === "not_found";
        setTestNotice(
          removed
            ? "这个定义已不在当前配置中。输入已保留；请关闭卡片后核对最新清单，本次未测试也未保存。"
            : "读取最新配置失败。输入已保留，可再次读取；不会重发测试或保存。",
        );
        return;
      }
      const latestValues = webhookFormFromDocument(latest.document);
      const previous = baseline;
      const checked = {
        revisionId: latest.activeConfiguration.revisionId,
        revisionVersion: latest.activeConfiguration.version,
        revisionStatus: latest.activeConfiguration.status,
        values: latestValues,
      };
      setBaseline(checked);
      baselineRef.current = checked;
      setTestReadRequired(false);
      setTestBaselineAccepted(true);
      setTestToast(null);
      setTestNotice(
        `已读取最新配置（版本 ${checked.revisionVersion}）。输入已保留，请核对后再决定是否测试或保存。`,
      );
      // The read-only entry leaves with its result: the card keeps the focus
      // on its own test control instead of dropping it to the page body.
      returnFocusToTest.current = true;
      if (
        previous !== null &&
        !sameWebhookForm(latestValues, previous.values)
      ) {
        checkedSource.current = previous;
        setCheckRequired(true);
      }
    } catch {
      setTestNotice(
        "读取最新配置失败。输入已保留，可再次读取；不会重发测试或保存。",
      );
    } finally {
      setChecking(false);
    }
  };

  /**
   * Send the one signed test for this exact form and displayed baseline.
   *
   * The button stays unchanged for half a second, then carries the shared
   * progress mark for at least two seconds. A reply is shown in place and keeps
   * the input; eight seconds without a confirmed answer closes the card with
   * the unknown statement and retains the unsaved input as a draft.
   */
  useEffect(() => {
    if (testToast === null) return;
    const timer = window.setTimeout(() => setTestToast(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [testToast]);

  const submitTest = () => {
    if (busy || !canTest || baseline === null || currentForm === null) return;
    setTestFeedback(null);
    setTestNotice(null);
    setTestToast(null);
    setError(null);
    setSavedNotice(null);
    const submittedBaseline = baseline;
    const context = testContext;
    const generation = authStore.getGeneration();
    setTesting(true);
    setTestProgress(false);
    testSubmissionRef.current = startNotificationSubmission({
      send: () =>
        testWebhookDefinitionForm(token, {
          webhookId,
          webhook: buildWebhookObject(webhookId, currentForm),
          expectedRevisionId: submittedBaseline.revisionId,
          expectedVersion: submittedBaseline.revisionVersion,
        }),
      answered: (result) =>
        result.ok ||
        webhookTestReplyFailure(result.status, result.code) !== null,
      isCurrent: () => generationRef.current === generation,
      onProgress: () => setTestProgress(true),
      onOutcome: (outcome) => {
        testSubmissionRef.current = null;
        if (outcome.kind === "abandoned") {
          setTesting(false);
          setTestProgress(false);
          return;
        }
        if (outcome.kind === "timeout") {
          if (principalId !== null && currentForm !== null && dirty) {
            writeNotificationFormDraft(principalId, applyScope, {
              kind: "edit",
              subject: webhookId,
              revisionId: submittedBaseline.revisionId,
              version: submittedBaseline.revisionVersion,
              form: currentForm,
              sourceValues: submittedBaseline.values,
              checkAfterSignIn,
              advancedOpen,
            });
          }
          finish({ kind: "test-unknown" });
          return;
        }
        const result = (outcome as Extract<typeof outcome, { kind: "reply" }>)
          .value;
        setTesting(false);
        setTestProgress(false);
        if (result.ok) {
          const feedback = webhookTestFeedback(result.model);
          setTestFeedback({ context, feedback });
          setTestReadRequired(false);
          if (feedback.passed) {
            setTestToast({
              sequence: Date.now(),
              message: NOTIFICATION_FORM_TEST_SUCCESS_MESSAGE,
              context,
            });
          } else {
            setTestToast(null);
          }
          return;
        }
        const refusal = webhookTestReplyFailure(result.status, result.code);
        if (refusal === null) {
          finish({ kind: "test-unknown" });
          return;
        }
        setTestFeedback({
          context,
          feedback: {
            tone: refusal.signIn ? "warning" : "error",
            passed: false,
            mark: result.status !== 409,
            message: refusal.message,
          },
        });
        if (refusal.signIn) {
          if (principalId !== null && currentForm !== null) {
            writeNotificationFormDraft(principalId, applyScope, {
              kind: "edit",
              subject: webhookId,
              revisionId: submittedBaseline.revisionId,
              version: submittedBaseline.revisionVersion,
              form: currentForm,
              sourceValues: submittedBaseline.values,
              checkAfterSignIn: true,
              advancedOpen,
            });
          }
          sealed.current = true;
          authStore.setEntryNotice({
            kind: "warning",
            title: "登录已过期",
            message: "本次签名测试未发送。",
            nextAction: "请重新登录后回到本卡核对已保留的输入，再明确操作。",
          });
          returnToSignIn();
          return;
        }
        if (result.status === 409) {
          setTestBaselineAccepted(false);
          setTestReadRequired(true);
          return;
        }
        if (
          result.status === 404 ||
          result.code === "webhook_definition_not_found"
        ) {
          void definitionQuery.refetch();
        }
      },
    });
  };

  const submit = () => {
    if (
      saveFieldIssue !== null ||
      busy ||
      readDegraded ||
      definition === null ||
      baseline === null ||
      currentForm === null ||
      readOnlyDefinition ||
      !saveAvailable ||
      principalId === null
    ) {
      return;
    }
    if (checkRequired) {
      setError("配置已更新，本次未保存。请先核对当前配置。");
      return;
    }
    if (!dirty) return;
    setSaveChecked(false);
    setSaveFailure(null);
    setShowIssues(true);
    setTouched(new Set(ALL_FORM_FIELDS));
    if (issues.length > 0) {
      setAdvancedOpen(issues.some((issue) => NUMBER_FIELDS.has(issue.field)));
      setError("请修正标有说明的字段后再保存。");
      return;
    }
    setError(null);
    const submissionId = newNotificationSubmissionId();
    if (submissionId === null) {
      setSaveFailure(notificationSavePreflightFailure("identity"));
      return;
    }
    const values = canonicalWebhookForm(currentForm);
    const pending: PendingNotificationApply = {
      submissionId,
      webhookId,
      baselineRevisionId: baseline.revisionId,
      baselineVersion: baseline.revisionVersion,
      action: "edit",
      sourceWebhookId: null,
    };
    if (!retainNotificationApply(principalId, applyScope, pending)) {
      setSaveFailure(notificationSavePreflightFailure("storage"));
      return;
    }
    const submittedBaseline = baseline;
    const generation = authStore.getGeneration();
    setSavedNotice(null);
    setSaving(false);
    setLocked(true);
    submissionRef.current = startNotificationSubmission({
      send: () =>
        saveMutation.mutateAsync({
          revisionId: submittedBaseline.revisionId,
          expectedVersion: submittedBaseline.revisionVersion,
          object: buildWebhookObject(webhookId, values),
          values,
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
          clearNotificationFormDraft(principalId, applyScope);
          finish({ kind: "timeout" });
          return;
        }
        const result = outcome.value;
        if (result.ok) {
          clearNotificationFormDraft(principalId, applyScope);
          finish({
            kind: "saved",
            webhookId,
            ...(outcome.kind === "reply" && result.model !== null
              ? {
                  published: {
                    revisionId: result.model.revisionId,
                    version: result.model.version,
                  },
                }
              : {}),
          });
          return;
        }
        if (result.code === "webhook_definition_not_found") {
          // The edited definition left the exact Active this form was read
          // from. Nothing was written; the card closes and the real list is
          // read again.
          clearNotificationFormDraft(principalId, applyScope);
          finish({ kind: "removed", action: "edit", subject: webhookId });
          return;
        }
        setSaving(false);
        setLocked(false);
        if (result.status === 401) {
          sealed.current = true;
          writeNotificationFormDraft(principalId, applyScope, {
            kind: "edit",
            subject: webhookId,
            revisionId: submittedBaseline.revisionId,
            version: submittedBaseline.revisionVersion,
            form: currentForm,
            sourceValues: submittedBaseline.values,
            checkAfterSignIn: true,
            advancedOpen,
          });
          authStore.setEntryNotice({
            kind: "warning",
            title: "登录已过期",
            message: "本次编辑未提交。",
            nextAction: "请重新登录后回到本卡核对已保留的输入，再明确保存。",
          });
          returnToSignIn();
          return;
        }
        if (result.status === 403) {
          setShowIssues(false);
          setSavePermissionDenied(true);
          setError(
            "本次未保存：当前账号没有管理配置的权限。请改用具备配置管理权限的账号；系统没有自动重试。",
          );
          void definitionQuery.refetch();
          return;
        }
        if (result.status === 409) {
          clearTestResult();
          checkedSource.current = submittedBaseline;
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
        if (notificationPublicationCandidateRejected(result)) {
          setSaveFailure({
            title:
              outcome.kind === "evidence" ? "已确认：本次未保存" : "本次未保存",
            message: NOTIFICATION_CANDIDATE_REJECTED_MESSAGE,
          });
          return;
        }
        const failure = notificationPublicationFailure(result.code);
        if (failure !== null) {
          setSaveFailure({ title: "本次未保存", message: failure });
          return;
        }
        setError("更改没有发布，输入已保留。请修正后重新保存。");
      },
    });
  };

  return (
    <>
      <NotificationCard
        layerRef={guard.layerRef}
        closing={guard.closing || guard.formExiting}
        hidden={guard.formHidden}
        inert={guard.formInert}
        busy={busy}
        savePending={locked || testing}
        title={editable ? "编辑定义" : title}
        accessibleName={title}
        titleId={titleId}
        description={
          definition === null
            ? "读取当前生效配置中的这个 Webhook 定义。"
            : readOnlyDefinition
              ? "当前账号只能查看这个定义，不能应用修改或发送测试。"
              : null
        }
        closeDisabled={busy}
        onRequestClose={guard.attemptClose}
        opening={opening}
        openingDetail={definitionFailureDetail}
        size="form"
        footer={
          <>
            {editable && (
              <div className="mf-notification-form-test">
                <Button
                  type="button"
                  id="notification-edit-test"
                  variant="secondary"
                  disabled={!testing && (!canTest || busy)}
                  aria-disabled={testing || undefined}
                  title={notificationReasonLabel(
                    definition?.actions.test.reason ?? null,
                    "当前不能发送签名测试",
                  )}
                  onClick={submitTest}
                  progress={{
                    shown: testProgress,
                    label: "发送中",
                    idleLabel: "发送签名测试",
                  }}
                >
                  发送签名测试
                </Button>
                {activeTestFeedback !== null &&
                  activeTestFeedback.mark !== false && (
                    <span
                      className="mf-notification-form-test-result"
                      role="status"
                      data-error={
                        activeTestFeedback.passed ? undefined : "true"
                      }
                    >
                      {activeTestFeedback.passed ? "✓ 已通过" : "签名测试失败"}
                    </span>
                  )}
              </div>
            )}
            <div className="mf-notification-form-actions">
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={guard.attemptClose}
              >
                {editable ? "取消" : "关闭"}
              </Button>
              {checkRequired && editable && (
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
              {testReadRequired && editable && (
                <Button
                  ref={testReadRef}
                  type="button"
                  variant="secondary"
                  id="notification-test-read-latest"
                  disabled={checking || busy}
                  onClick={() => void readLatestForTest()}
                >
                  {checking ? "读取中…" : "读取最新配置"}
                </Button>
              )}
              {definition !== null && !readOnlyDefinition && saveAvailable && (
                <Button
                  type="button"
                  id={SAVE_BUTTON_ID}
                  disabled={!locked && saveDisabled}
                  aria-disabled={locked || undefined}
                  onClick={submit}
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
        {definitionQuery.isError && loadedDefinition === null && (
          <NotificationCardStatus variant="error" title="当前定义读取失败">
            <p>没有读取到当前 Webhook 定义，因此不能安全编辑或应用。</p>
            <div className="mf-actions">
              <Button
                type="button"
                variant="secondary"
                onClick={() => void definitionQuery.refetch()}
                disabled={definitionQuery.isFetching}
              >
                {definitionQuery.isFetching ? "正在重试…" : "重试读取"}
              </Button>
            </div>
          </NotificationCardStatus>
        )}
        {definitionQuery.data !== undefined &&
          definitionQuery.data.ok === false &&
          loadedDefinition === null && (
            <NotificationCardStatus
              variant="error"
              title={definitionQuery.data.failure.title}
            >
              <p>{definitionQuery.data.failure.nextAction}</p>
              <div className="mf-actions">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void definitionQuery.refetch()}
                  disabled={definitionQuery.isFetching}
                >
                  {definitionQuery.isFetching ? "正在重试…" : "重试读取"}
                </Button>
              </div>
            </NotificationCardStatus>
          )}
        {loadedDefinition !== null && definition === null && (
          <ScrollRegion className="mf-notification-card-scroll" axis="y">
            <StatusBanner variant="info" title="没有可编辑的定义">
              <p>
                当前生效配置不包含这个 Webhook
                定义；没有渲染可填写的表单，也不会发送测试。
              </p>
            </StatusBanner>
            <div className="mf-notification-actions">
              <Button type="button" variant="secondary" onClick={closeCard}>
                返回通知列表
              </Button>
            </div>
            {error !== null && (
              <StatusBanner variant="error" title="操作没有完成">
                <p>{error}</p>
              </StatusBanner>
            )}
          </ScrollRegion>
        )}
        {readOnlyDefinition && serverValues !== null && definition !== null && (
          <ScrollRegion className="mf-notification-card-scroll" axis="y">
            {readDegraded && (
              <StatusBanner variant="warning" title="最新读取失败">
                <p>
                  显示的是上次成功读取的当前定义版本{" "}
                  {activeConfiguration?.version ?? "未知"}
                  。恢复读取后再核对当前权限和当前定义内容。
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
                </div>
              </StatusBanner>
            )}
            <StatusBanner variant="warning" title="只能查看这个当前定义">
              <p>
                {notificationReasonLabel(
                  definition.actions.edit.reason ?? null,
                  "当前账号没有保存这个当前定义的权限。",
                )}
              </p>
              <p>
                你仍可查看下列持久当前定义内容。要修改、检查或发布，请联系具备配置管理权限的管理员；此页面不会写入当前定义、发送测试或发布配置。
              </p>
              <div className="mf-notification-actions">
                <Button
                  type="button"
                  onClick={() =>
                    void navigate({
                      to: "/operations/notifications/webhooks/$webhookId",
                      params: { webhookId },
                    })
                  }
                >
                  查看定义
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={guard.attemptClose}
                >
                  返回通知列表
                </Button>
              </div>
            </StatusBanner>
            {error !== null && (
              <StatusBanner variant="error" title="当前定义操作没有完成">
                <p>{error}</p>
              </StatusBanner>
            )}
            <div className="mf-notification-detail-badges">
              <span className="mf-notification-badge">
                只读当前定义 · 版本 {activeConfiguration?.version ?? "未知"}
              </span>
              <span className="mf-notification-badge">已生效</span>
              <span className="mf-notification-badge">已生效配置不变</span>
            </div>
            <section className="mf-notification-form-section">
              <h3>当前定义内容（只读）</h3>
              <dl className="mf-notification-facts">
                <dt>HTTPS 接收地址</dt>
                <dd className="mf-notification-endpoint">{serverValues.url}</dd>
                <dt>密钥环境变量引用</dt>
                <dd>{serverValues.secretEnv}</dd>
                <dt>订阅事件</dt>
                <dd>
                  {serverValues.events.map((event) => (
                    <span className="mf-notification-event" key={event}>
                      {notificationEventLabel(event)}
                    </span>
                  ))}
                </dd>
                <dt>启用状态</dt>
                <dd>{serverValues.enabled ? "已启用" : "已停用"}</dd>
                <dt>超时与重试</dt>
                <dd>
                  超时 {serverValues.timeoutSeconds} 秒 · 最多尝试{" "}
                  {serverValues.maxAttempts} 次 · 重试{" "}
                  {serverValues.baseRetrySeconds}–{serverValues.maxRetrySeconds}{" "}
                  秒
                </dd>
              </dl>
              <details className="mf-notification-diagnostics">
                <summary>诊断信息</summary>
                <dl>
                  <dt>Webhook 标识</dt>
                  <dd>{definition.document.id}</dd>
                  <dt>当前定义修订</dt>
                  <dd>{activeConfiguration?.revisionId ?? "未知"}</dd>
                  <dt>当前定义版本</dt>
                  <dd>{activeConfiguration?.version ?? "未知"}</dd>
                  <dt>事件标识</dt>
                  <dd>{serverValues.events.join(", ")}</dd>
                </dl>
              </details>
            </section>
          </ScrollRegion>
        )}
        {editable && (
          <ScrollRegion
            className="mf-notification-card-scroll mf-notification-form-scroll"
            axis="y"
          >
            <div className="mf-notification-seamless-form">
              {activeTestFeedback !== null &&
                activeTestFeedback.tone !== "success" && (
                  <p
                    className="mf-notification-form-test-reason"
                    data-tone={activeTestFeedback.tone}
                    role="alert"
                  >
                    {activeTestFeedback.message}
                  </p>
                )}
              {readDegraded && (
                <StatusBanner variant="warning" title="最新读取失败">
                  <p>
                    显示的是上次成功读取的当前定义版本{" "}
                    {baseline.revisionVersion}
                    。已知保存结果仍然有效；恢复读取后再进行测试、检查或发布。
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
                    title={checkRequired ? "配置已更新，未保存" : "本次未保存"}
                  >
                    <p>{error}</p>
                  </StatusBanner>
                </div>
              )}
              {definition?.document.validationError !== null &&
                definition?.document.validationError !== undefined && (
                  <StatusBanner variant="error" title="当前定义检查发现">
                    <p>{definition.document.validationError}</p>
                  </StatusBanner>
                )}
              {savedNotice !== null && (
                <StatusBanner variant="success" title="已保存到当前定义">
                  <p>{savedNotice}</p>
                </StatusBanner>
              )}

              {testNotice !== null && (
                <StatusBanner variant="info" title="最新配置读取">
                  <p>{testNotice}</p>
                </StatusBanner>
              )}
              <NotificationWebhookFormFields
                idPrefix="notification-edit"
                form={currentForm}
                events={loadedDefinition?.supportedEvents ?? []}
                locked={locked}
                fieldIssue={fieldIssue}
                identifier={{
                  kind: "fixed",
                  value: webhookId,
                  issue: null,
                }}
                onChange={(patch) => updateForm(patch)}
                onIdentifier={() => {}}
                onTouched={(field) => markTouched(field)}
                advancedOpen={advancedOpen}
                onAdvanced={setAdvancedOpen}
              />
            </div>
          </ScrollRegion>
        )}
        {editable && (
          <NotificationSaveReview
            feedback={saveReview ?? saveFailure}
            checking={checking}
            returnFocusId={
              saveReview !== null
                ? undefined
                : saveFieldIssue !== null
                  ? webhookFormFieldId(
                      "notification-edit",
                      saveFieldIssue.field,
                    )
                  : SAVE_BUTTON_ID
            }
            revealReturnFocus={saveReview === null && saveFieldIssue !== null}
            onDismiss={() => {
              if (saveReview === null) setSaveFailure(null);
              else setSaveReview("dismissed");
            }}
          />
        )}
        {saveChecked && (
          <NotificationSaveChecked saveButtonId={SAVE_BUTTON_ID} />
        )}
      </NotificationCard>
      <NotificationDiscardConfirmation guard={guard} />
      {testToast !== null && testToast.context === testContext && (
        <NotificationShortNotice message={testToast.message} tone="status" />
      )}
    </>
  );
}
