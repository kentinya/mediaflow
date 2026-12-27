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

import { ApiReadError } from "../../../shared/api/api-errors";
import { useEffect, useRef, useState } from "react";
import {
  skipToken,
  useInfiniteQuery,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import {
  useAuthGeneration,
  useAuthToken,
} from "../../../shared/api/auth-context";
import { authStore } from "../../../shared/api/auth-store";
import {
  copyWebhookDefinition,
  fetchNotificationDefinition,
  fetchNotificationDefinitionDetail,
  type NotificationDefinitionsRead,
} from "../../../shared/api/notification-api";
import { fetchAuthenticatedPrincipal } from "../../../shared/api/principal-api";
import type { NotificationDefinitionsPage } from "../../../entities/operations/notification";
import {
  mergeNotificationDefinitionReads,
  notificationDefinitionDetailQueryKey,
  notificationListQueryOptions,
  readNotificationIdentifierTaken,
  readNotificationSameActive,
} from "./notification-query";
import { useAuthorizedReadAuthorityRecovery } from "../../../shared/auth/AuthorizedReadBoundary";
import { useNotificationFormSignIn } from "../../../shared/auth/form-sign-in";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { Button } from "../../../shared/ui/Button";
import { ScrollRegion } from "../../../shared/ui/scroll-area";
import {
  buildWebhookObject,
  canonicalWebhookForm,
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
  useMissingObjectReadback,
  useNotificationCardGuard,
  useNotificationSaveFailure,
  useNotificationListCardAddress,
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
import { startConfirmedDefinitionReadback } from "./notification-inventory-readback";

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

export function NotificationCopyPage({
  webhookId: openedWebhookId,
  onClose,
  onOutcome,
}: {
  readonly webhookId?: string;
  readonly onClose?: () => void;
  readonly onOutcome?: (outcome: NotificationFormOutcome) => void;
} = {}) {
  const params = useParams({ strict: false }) as { webhookId?: string };
  const webhookId = openedWebhookId ?? params.webhookId ?? "";
  useNotificationListCardAddress();
  const token = useAuthToken();
  const returnToSignIn = useNotificationFormSignIn({
    path: "/operations/notifications",
    search: `?card=copy&id=${encodeURIComponent(webhookId)}`,
  });
  const navigate = useNavigate();
  const authGeneration = useAuthGeneration();

  const [form, setForm] = useState<WebhookFormValues | null>(null);
  const [copyId, setCopyId] = useState("");
  const copyIdRef = useRef("");
  const [filledFor, setFilledFor] = useState<string | null>(null);
  useEffect(() => {
    copyIdRef.current = copyId;
  }, [copyId]);
  const [baseline, setBaseline] = useState<SourceBaseline | null>(null);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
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
  const [checking, setChecking] = useState(false);
  const checkRunRef = useRef(0);
  const [refusedIdentifier, setRefusedIdentifier] = useState<string | null>(
    null,
  );
  const [draftNotice, setDraftNotice] = useState<string | null>(null);

  const submissionRef = useRef<NotificationSubmission | null>(null);
  const formScrollRef = useRef<HTMLDivElement | null>(null);
  /** The source values this card compared when a check became required. */
  const checkedSource = useRef<WebhookFormValues | null>(null);
  const filledDraft = useRef(false);
  /** This request settled the card: its input is never retained after it. */
  const sealed = useRef(false);
  const generationRef = useRef(authGeneration);
  const copyCheckRunRef = useRef(0);
  const copyCheckAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    generationRef.current = authGeneration;
  }, [authGeneration]);
  useEffect(
    () => () => {
      submissionRef.current?.stop();
      submissionRef.current = null;
      copyCheckAbortRef.current?.abort();
      copyCheckRunRef.current += 1;
    },
    [],
  );

  const principalQuery = useQuery({
    queryKey: ["authenticated-principal", authGeneration],
    queryFn: token === null ? skipToken : () => fetchAuthenticatedPrincipal(),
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
  const inventoryQuery = useInfiniteQuery({
    ...notificationListQueryOptions(token),
    // The mounted Webhook list owns the inventory read; this observer only
    // reads its current snapshot and never starts a second mount-time read.
    refetchOnMount: false,
    staleTime: Infinity,
  });
  const inventoryPages: readonly NotificationDefinitionsRead[] =
    inventoryQuery.data?.pages ?? [];
  const inventory: NotificationDefinitionsPage | null =
    mergeNotificationDefinitionReads(inventoryPages);

  const settled = definitionQuery.isFetchedAfterMount;
  const [copyIdCheck, setCopyIdCheck] = useState<{
    readonly subject: string;
    readonly error: string | null;
    readonly resolved: boolean;
  }>({ subject: webhookId, error: null, resolved: false });
  const copyCheck =
    copyIdCheck.subject === webhookId
      ? copyIdCheck
      : { subject: webhookId, error: null, resolved: false };
  const sourceReadFailed =
    definitionQuery.isError || definitionQuery.data?.ok === false;
  const sourceMissing =
    definitionQuery.data?.ok === false &&
    definitionQuery.data.failure.kind === "not_found";
  const readFailed = sourceReadFailed || copyCheck.error !== null;
  const liveDetail =
    definitionQuery.data?.ok === true ? definitionQuery.data.model : null;
  const detail = useLastSuccessfulRead(liveDetail);
  const definition = detail?.webhook ?? null;
  const active = definition?.activeConfiguration ?? null;
  const canCopy = definition?.actions.copy.available === true;
  const sourceValues =
    definition === null ? null : webhookFormFromDocument(definition.document);
  const readDegraded = liveDetail === null && detail !== null;
  const sourceLoaded =
    settled && definitionQuery.data?.ok === true && definition !== null;
  const copyCheckRequired = sourceLoaded && active !== null && canCopy;
  const opening = useNotificationQueryOpening({
    subject: `${token === null ? "anonymous" : webhookId}`,
    pending: !settled || (copyCheckRequired && !copyCheck.resolved),
    failed:
      settled &&
      (sourceReadFailed || (copyCheckRequired && copyCheck.error !== null)),
    unauthorized:
      definitionQuery.error instanceof ApiReadError &&
      definitionQuery.error.category === "unauthorized",
  });
  useMissingObjectReadback(
    opening.phase === "failed" && sourceMissing,
    `copy:${webhookId}`,
  );

  /* eslint-disable react-hooks/set-state-in-effect */
  // The card fills once from the exact read it opened with. A later re-read
  // never silently rewrites the operator's input; only the explicit
  // "核对当前配置" action adopts newer values.
  useEffect(() => {
    if (!settled || definition === null || sourceValues === null) return;
    if (active === null) return;
    if (filledFor === definition.document.id) return;
    setFilledFor(definition.document.id);
    const prefilled = webhookCopyForm(sourceValues);
    setForm(prefilled);
    setTouched(
      new Set([
        "id",
        ...webhookFormIssues(prefilled).map(({ field }) => field),
      ]),
    );
    setBaseline({
      revisionId: active.revisionId,
      version: active.version,
      sourceValues,
    });
    const sourceId = definition.document.id;
    const sourceActive = {
      revisionId: active.revisionId,
      version: active.version,
    };
    const known = new Set(
      inventory !== null &&
        inventory.activeConfiguration?.revisionId === sourceActive.revisionId
        ? inventory.items.map((item) => item.document.id)
        : [],
    );
    copyCheckAbortRef.current?.abort();
    const controller = new AbortController();
    copyCheckAbortRef.current = controller;
    const run = ++copyCheckRunRef.current;
    const stillCurrent = () =>
      run === copyCheckRunRef.current && !controller.signal.aborted;
    setCopyIdCheck({ subject: webhookId, error: null, resolved: false });
    const findCandidate = async () => {
      for (let count = 1; count < 100; count += 1) {
        if (!stillCurrent()) return;
        const suffix = count === 1 ? "-copy" : `-copy-${count}`;
        const candidate = `${sourceId.slice(0, 64 - suffix.length)}${suffix}`;
        if (known.has(candidate)) continue;
        const read = await fetchNotificationDefinition(
          token,
          candidate,
          (url, init) =>
            fetch(url, {
              ...init,
              signal: init?.signal ?? controller.signal,
            }),
        );
        if (!stillCurrent()) return;
        if (read.ok) {
          if (
            read.model.activeConfiguration?.revisionId !==
            sourceActive.revisionId
          ) {
            throw new Error("active_changed");
          }
          continue;
        }
        if (read.failure.kind === "not_found") {
          // A missing candidate proves availability only when the same Active
          // is still active after that exact check.
          const sameActive = await readNotificationSameActive(
            token,
            sourceActive,
          );
          if (!stillCurrent()) return;
          if (sameActive !== true) throw new Error("active_changed");
          // A restored 401 continuation or an operator edit owns the field;
          // the opening suggestion never replaces it.
          if (copyIdRef.current.trim() === "") setCopyId(candidate);
          setCopyIdCheck({
            subject: webhookId,
            error: null,
            resolved: true,
          });
          return;
        }
        throw new Error("unavailable");
      }
      throw new Error("exhausted");
    };
    void findCandidate().catch(() => {
      if (!stillCurrent()) return;
      setCopyIdCheck({
        subject: webhookId,
        error: "无法确认可用的副本标识符。",
        resolved: true,
      });
    });
  }, [
    active,
    definition,
    filledFor,
    inventory,
    settled,
    sourceValues,
    token,
    webhookId,
  ]);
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
    setTouched(
      new Set([
        "id",
        ...webhookFormIssues(draft.form).map(({ field }) => field),
      ]),
    );
    setAdvancedOpen(draft.advancedOpen === true);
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

  const issues = form === null ? [] : webhookFormIssues(form);
  const copyIdentifier = copyId.trim();
  const invalidIdentifier = webhookIdentifierIssue(copyIdentifier);
  const identifierTaken =
    (refusedIdentifier !== null && refusedIdentifier === copyIdentifier) ||
    (!locked &&
      (inventory?.items ?? []).some(
        (item) => item.document.id === copyIdentifier,
      ));
  const identifierIssue = identifierTaken
    ? "此标识符已存在，请换一个。"
    : touched.has("id")
      ? copyIdentifier.length === 0
        ? "请输入标识符。"
        : invalidIdentifier
      : null;
  const fieldIssue = (field: WebhookFormField): string | null =>
    saveFieldIssue?.field === field
      ? saveFieldIssue.message
      : touched.has(field)
        ? webhookFormIssueFor(issues, field)
        : null;
  const markTouched = (field: WebhookFormField | "id") =>
    setTouched((previous) => new Set(previous).add(field));
  const busy = locked;
  const saveDisabled =
    busy ||
    form === null ||
    baseline === null ||
    definition === null ||
    !canCopy ||
    checkRequired ||
    readDegraded;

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

  const closeCard = () => {
    submissionRef.current?.stop();
    submissionRef.current = null;
    if (onClose !== undefined) {
      onClose();
      return;
    }
    void navigate({ to: "/operations/notifications" });
  };
  const dirty =
    opening.phase === "ready" &&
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
      if (onOutcome !== undefined) {
        onOutcome(outcome);
        return;
      }
      void navigate({
        to: "/operations/notifications",
        state: notificationFormOutcomeState(outcome) as never,
      });
    });
  };

  const submit = () => {
    if (
      busy ||
      form === null ||
      baseline === null ||
      definition === null ||
      !canCopy ||
      checkRequired ||
      readDegraded ||
      principalId === null
    ) {
      return;
    }
    setTouched(
      new Set([
        "id",
        "url",
        "secretEnv",
        "events",
        "timeoutSeconds",
        "maxAttempts",
        "baseRetrySeconds",
        "maxRetrySeconds",
      ]),
    );
    const identifierProblem =
      copyIdentifier.length === 0 ? "请输入标识符。" : invalidIdentifier;
    if (identifierProblem !== null) {
      setNotice({
        tone: "error",
        title: "本次未保存",
        message: identifierProblem,
      });
      window.requestAnimationFrame(() => {
        const field = document.getElementById("notification-copy-id");
        field?.scrollIntoView?.({ block: "nearest" });
        field?.focus({ preventScroll: true });
      });
      return;
    }
    const currentIssues = webhookFormIssues(form);
    if (currentIssues.length > 0) {
      setAdvancedOpen(
        currentIssues.some((issue) => NUMBER_FIELDS.includes(issue.field)),
      );
      setNotice({
        tone: "error",
        title: "本次未保存",
        message: "请修正标有说明的字段后再保存。",
      });
      const first = currentIssues[0]!;
      window.requestAnimationFrame(() => {
        const field = document.getElementById(
          webhookFormFieldId("notification-copy", first.field),
        );
        field?.scrollIntoView?.({ block: "nearest" });
        field?.focus({ preventScroll: true });
      });
      return;
    }
    setSaveChecked(false);
    setSaveFailure(null);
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
      onConfirmed: (settlement) => {
        if (settlement.value.ok) {
          startConfirmedDefinitionReadback(token, submissionId);
        }
      },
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
            readbackId: submissionId,
            evidence: { values: canonicalWebhookForm(submittedValues) },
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
            advancedOpen,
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
          setNotice(null);
          setSaveReview({
            title: "本次未保存",
            message: "标识符已存在，请更换标识符后重新保存。输入已保留。",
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
        if (notificationPublicationCandidateRejected(result)) {
          setSaveFailure({
            title:
              outcome.kind === "evidence" ? "已确认：本次未保存" : "未保存",
            message: NOTIFICATION_CANDIDATE_REJECTED_MESSAGE,
          });
          return;
        }
        const failure = notificationPublicationFailure(result.code);
        if (failure !== null) {
          setCheckRequired(true);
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
    if (busy || baseline === null) return;
    const run = ++checkRunRef.current;
    const held = checkRequired;
    const report = (feedback: NonNullable<typeof notice>) => {
      if (saveReview === null) setNotice(feedback);
      else setSaveReview(feedback);
    };
    setChecking(true);
    try {
      const refreshed = await definitionQuery.refetch();
      if (run !== checkRunRef.current) return;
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
        // The source still exists; refill its latest settings in this same
        // card, keep the copy identity, and return the form to the top so the
        // operator can review and save explicitly. The copy stays disabled.
        setForm(webhookCopyForm(latestValues));
        setTouched(
          new Set([
            "id",
            ...webhookFormIssues(webhookCopyForm(latestValues)).map(
              ({ field }) => field,
            ),
          ]),
        );
        setBaseline({
          revisionId: latest.activeConfiguration.revisionId,
          version: latest.activeConfiguration.version,
          sourceValues: latestValues,
        });
        checkedSource.current = null;
        setCheckRequired(false);
        setSaveReview(null);
        setSaveChecked(false);
        setDraftNotice(null);
        setNotice({
          tone: "success",
          title: "已核对当前配置",
          message:
            "复制源已更新，表单已回填最新设置；副本标识符保留，副本仍为停用。请核对后明确保存。",
        });
        formScrollRef.current?.scrollTo({ top: 0 });
        return;
      }
      let takenIdentifier = false;
      if (held) {
        const taken =
          webhookIdentifierIssue(copyIdentifier) === null &&
          (await readNotificationIdentifierTaken(token, copyIdentifier));
        takenIdentifier = taken;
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
      setCheckRequired(false);
      setSaveReview(null);
      if (takenIdentifier) {
        setTouched((previous) => new Set(previous).add("id"));
        window.requestAnimationFrame(() => {
          const field = document.getElementById("notification-copy-id");
          field?.scrollIntoView?.({ block: "nearest" });
          field?.focus({ preventScroll: true });
        });
      }
    } catch {
      if (run !== checkRunRef.current) return;
      report({
        tone: "error",
        title: "暂无法核对",
        message:
          "读取当前配置失败，输入已保留。请恢复读取后再核对，不会重发原请求。",
      });
    } finally {
      if (run === checkRunRef.current) setChecking(false);
    }
  };

  const titleId = "notification-copy-title";

  return (
    <>
      <NotificationCard
        layerRef={guard.layerRef}
        closing={guard.closing || guard.formExiting}
        hidden={guard.formHidden}
        inert={guard.formInert}
        busy={busy}
        savePending={locked}
        title="复制 Webhook"
        titleId={titleId}
        accessibleName={`复制 Webhook ${webhookId}`}
        closeDisabled={busy}
        onRequestClose={guard.attemptClose}
        opening={opening}
        openingDetail={
          opening.phase === "failed"
            ? sourceMissing
              ? "复制源已不在当前配置中"
              : copyCheck.error !== null
                ? "无法确认可用的副本标识符"
                : "本次读取没有完成"
            : null
        }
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
                {checkRequired &&
                  (saveReview === null || saveReview === "dismissed") && (
                    <Button
                      type="button"
                      variant="secondary"
                      id={NOTIFICATION_SAVE_REVIEW_CHECK_ID}
                      disabled={busy}
                      aria-busy={checking || undefined}
                      onClick={() => void checkCurrent()}
                    >
                      重新读取
                    </Button>
                  )}
                <Button
                  type="button"
                  id="notification-copy-save"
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
              viewportRef={formScrollRef}
            >
              <div className="mf-notification-seamless-form mf-notification-copy-form">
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
              </div>
            </ScrollRegion>
          )}
        {canCopy && (
          <NotificationSaveReview
            feedback={saveReview ?? saveFailure}
            checking={checking}
            onRecheck={checkRequired ? () => void checkCurrent() : undefined}
            returnFocusId={
              checkRequired
                ? NOTIFICATION_SAVE_REVIEW_CHECK_ID
                : saveReview !== null
                  ? refusedIdentifier === copyIdentifier
                    ? "notification-copy-id"
                    : "notification-copy-save"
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
