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
 * publication boundary. Copy lives on the list next to 编辑; removal remains
 * this card's separate explicit lifecycle command with its own durable
 * outcome. Removal evidence and unattended-authority state come from the
 * backend projection.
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

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthToken } from "../../shared/api/auth-context";
import { usePrincipalIdentity } from "./principal-identity-query";
import {
  reconcileAutomationPublicationFocused,
  fetchAutomationEditProjection,
  fetchAutomationFormAuthority,
  fetchAutomationRemovalImpact,
  removeAutomationDefinitionFocused,
  saveAutomationDefinitionFocused,
} from "../../shared/api/api-client";
import { automationListQueryKey } from "./automation-query";
import type {
  AutomationActiveIdentityModel,
  AutomationPublicationModel,
  AutomationEditProjectionModel,
} from "../../entities/operations/automation-lifecycle";
import type { AutomationDefinitionDocumentModel } from "../../entities/operations/automation";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { RefreshControl } from "../../shared/ui/RefreshControl";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { Button } from "../../shared/ui/Button";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  AutomationCardShell,
  useAutomationCardExit,
} from "./automation-card-shell";
import { FormDiscardConfirmation } from "../../shared/ui/form-exit";
import { AutomationDefinitionFormFields } from "./AutomationDefinitionFormFields";
import {
  buildCandidateFromPublicationForm,
  buildCreateCandidate,
  browserTimeZone,
  createFormFromPublication,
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

const COMMAND_ERROR_ID = "automation-edit-command-error";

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
  /**
   * One confirmed Save for the list feedback: the list refreshes its real
   * rows/statistics, marks the row and explains a filtered-out result.
   */
  readonly onSaved: (definition: AutomationDefinitionDocumentModel) => void;
}

export function AutomationEditDialog({
  definitionId,
  onClose,
  onSaved,
}: AutomationEditDialogProps) {
  const token = useAuthToken();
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
  ) => {
    setPublicationOverride({ owner: principalId, value });
    writePendingAutomationPublication(principalId, "definition", value);
  };

  const authorityQuery = useQuery({
    queryKey: ["operations.automation-lifecycle-authority"],
    queryFn: () => fetchAutomationFormAuthority(token),
    enabled: token !== null,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const editQuery = useQuery({
    queryKey: ["operations.automation-lifecycle-edit", definitionId],
    queryFn: () => fetchAutomationEditProjection(token, definitionId),
    enabled: token !== null && editing,
    retry: false,
    refetchOnWindowFocus: false,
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
  const [confirmRemove, setConfirmRemove] = useState(false);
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

  const currentForm: FormState | null =
    retainedForm !== null
      ? retainedForm
      : loadedForRoute !== null
        ? editFormFromDefinition(loadedForRoute, browserZone.timeZone)
        : null;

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
  // A confirmed command publishes one exact definition onto one exact Active.
  // Seeding the definition projection with that same pair keeps the values and
  // the fence the next open backfills from one read even when the following
  // definition read is slow: the confirmed Save's fields are never joined to a
  // separately cached Active. The projection is re-read from durable state on
  // the next open as usual; this seeded pair only fills the gap until then.
  const seedDefinitionProjection = (
    definition: AutomationDefinitionDocumentModel,
    active: AutomationActiveIdentityModel,
  ) => {
    queryClient.setQueryData(
      ["operations.automation-lifecycle-edit", definition.id],
      {
        ok: true as const,
        status: 200,
        model: {
          definition,
          active,
          definitionState: "active" as const,
          // The fingerprint is backend-computed evidence this command did not
          // receive, so it stays unknown instead of being invented.
          definitionFingerprint: null,
        },
      },
    );
  };
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: [automationListQueryKey] });
    void queryClient.invalidateQueries({
      queryKey: ["operations.automation-lifecycle-authority"],
    });
    void queryClient.invalidateQueries({
      queryKey: ["operations.automation-lifecycle-edit", definitionId],
    });
  };

  // Only a confirmed command may advance retained input's publication fence.
  // Merge against what was submitted so typing during the request survives.
  // The merged fence comes from the CURRENT Active evidence: a proved
  // publication whose definition has since been modified never hands its own
  // revision to the retained input as a new baseline. Retyped input stays
  // unsaved: dirty is never cleared by a merge alone.
  const acceptPublication = (
    model: AutomationPublicationModel,
    submitted: FormState,
    submittedAuthority: CandidateAuthority,
    key: FormContextKey,
    nextAuthority: CandidateAuthority | null,
    toggleOnly = false,
  ) => {
    const saved = model.definition;
    if (saved === null || nextAuthority === null) return;
    const published: FormState = editFormFromDefinition(
      saved,
      browserZone.timeZone,
    );
    setFormEntry((entry) => {
      if (
        entry !== null &&
        (entry.key !== key ||
          entry.authority.revisionId !== submittedAuthority.revisionId ||
          entry.authority.digest !== submittedAuthority.digest)
      )
        return entry;
      const retained = entry?.form ?? submitted;
      const merged = { ...retained };
      for (const field of Object.keys(published) as (keyof FormState)[]) {
        if (
          (!toggleOnly || field === "enabled") &&
          retained[field] === submitted[field]
        ) {
          Object.assign(merged, { [field]: published[field] });
        }
      }
      return {
        key,
        form: merged,
        baseline: published,
        authority: nextAuthority,
      };
    });
    queryClient.setQueryData(
      ["operations.automation-lifecycle-authority"],
      (previous: typeof authority) =>
        previous?.ok &&
        previous.model.active.revisionSequence <= nextAuthority.version
          ? {
              ...previous,
              model: { ...previous.model, active: nextAuthority },
            }
          : previous,
    );
  };

  const updateAuthorityCache = (active: {
    readonly revisionId: string;
    readonly revisionSequence: number;
    readonly digest: string;
  }) => {
    queryClient.setQueryData(
      ["operations.automation-lifecycle-authority"],
      (previous: typeof authority) =>
        previous?.ok &&
        previous.model.active.revisionSequence <= active.revisionSequence
          ? { ...previous, model: { ...previous.model, active } }
          : previous,
    );
  };

  const saveMutation = useMutation({
    mutationFn: (input: {
      readonly form: FormState;
      readonly authority: CandidateAuthority;
      readonly targetId: string;
    }) =>
      saveAutomationDefinitionFocused(token, {
        // The route's definition identity is the command target. A retained
        // form can never retarget a Save at another definition, even after
        // Copy navigation changed the route.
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
      }),
    retry: false,
    onMutate: (input) => {
      setPendingPublication({
        definitionId: input.targetId,
        action: "edit",
        form: publicationFormFromCreateForm({
          ...input.form,
          id: input.targetId,
        }),
        authority: input.authority,
      });
      setError(null);
      setNotice(null);
    },
    onSuccess: (result, input) => {
      if (result.ok) {
        const saved = result.model.definition;
        setPendingPublication(null);
        if (saved === null) {
          setError("保存结果缺少定义内容；请刷新核对当前持久状态。");
          return;
        }
        // Typing made while the command was in flight is preserved: the
        // confirmed outcome merges only the fields the operator has not since
        // retyped, and the card stays open for a deliberate next Save against
        // the new fence. Without post-submit changes the confirmed Save
        // returns to the original list.
        const liveForm = currentFormRef.current;
        const changedAfterSubmit =
          liveForm !== null &&
          JSON.stringify({ ...liveForm, id: input.targetId }) !==
            JSON.stringify({ ...input.form, id: input.targetId });
        if (changedAfterSubmit) {
          seedDefinitionProjection(saved, result.model.active);
          acceptPublication(
            result.model,
            input.form,
            input.authority,
            input.targetId,
            {
              revisionId: result.model.active.revisionId,
              version: result.model.active.revisionSequence,
              digest: result.model.active.digest,
            },
          );
          setNotice(
            saved.enabled
              ? "已保存并保持启用：按保存的计划定时运行；你在提交后的新输入已保留，可再次明确保存。"
              : "已保存，当前为停用状态；你在提交后的新输入已保留，可再次明确保存。",
          );
          invalidate();
          return;
        }
        // The confirmed Save returns to the original list: the list refreshes
        // its real rows/statistics and the card closes. Nothing is replayed.
        // The confirmed definition and the Active it was published onto are the
        // next open's backfill pair, and the observed Active identity advances
        // so an immediate re-open never fences against the older snapshot.
        seedDefinitionProjection(saved, result.model.active);
        updateAuthorityCache(result.model.active);
        card.bypassBlockerRef.current = true;
        card.releaseBlockedNavigation();
        onSaved(saved);
        beginExit(onClose);
        return;
      }
      if (
        result.status === 0 ||
        result.status >= 500 ||
        result.code === "malformed_response"
      ) {
        setError("保存结果尚未确认。先核对本次发布；不会自动重发命令。");
        return;
      }
      setPendingPublication(null);
      if (result.status === 409) {
        setError(
          "当前配置已被其他操作更新，保存命令没有生效。请先核对当前配置再明确重试；不会自动重试。",
        );
        // Re-read the current durable state so the retained input is
        // truthfully reported as stale and the explicit re-adoption entry is
        // reachable. This is a read: nothing is rebound or republished.
        invalidate();
        return;
      }
      setError(`保存被拒绝（${result.code}）。请核对当前持久状态后修正重试。`);
    },
  });

  const reconcilePublication = useMutation({
    mutationFn: (pending: PendingAutomationPublication) =>
      reconcileAutomationPublicationFocused(token, pending.definitionId, {
        action: pending.action,
        object: buildCandidateFromPublicationForm(pending.form),
        expectedRevisionId: pending.authority.revisionId,
        expectedVersion: pending.authority.version,
        expectedDigest: pending.authority.digest,
      }),
    retry: false,
    onSuccess: (result, pending) => {
      if (
        result.ok &&
        result.model.state === "published" &&
        result.model.publication !== null
      ) {
        const currentState = result.model.currentState ?? "unreadable";
        const currentActive = result.model.currentActive;
        const published = result.model.publication;
        if (currentState === "current" && currentActive !== null) {
          // The proved publication is still the saved state: the reviewed
          // candidate may adopt the current Active as its exact baseline, and
          // the pair it proved is what the next open backfills.
          if (published.definition !== null) {
            seedDefinitionProjection(published.definition, currentActive);
          }
          acceptPublication(
            published,
            createFormFromPublication(pending, browserZone.timeZone),
            pending.authority,
            pending.definitionId,
            {
              revisionId: currentActive.revisionId,
              version: currentActive.revisionSequence,
              digest: currentActive.digest,
            },
            pending.action === "enable" || pending.action === "disable",
          );
          setPendingPublication(null);
          setError(null);
          setNotice(
            "已从持久审计核对本次发布；当前保存状态与之一致。没有重发保存或启停命令。",
          );
          invalidate();
          return;
        }
        // The publication succeeded but the definition has since been
        // modified, is gone, or the current state cannot be read: the old
        // reviewed candidate keeps its own observed authority (never a new
        // baseline), later input is preserved, and the operator decides.
        setPendingPublication(null);
        setError(null);
        setNotice(
          currentState === "modified"
            ? `已从持久审计核对本次发布：命令曾持久发布（当时${published.definition?.enabled ? "启用" : "停用"}）；该定义之后被再次修改，当前保存值与本次发布不同。你的后续输入已保留；请核对当前值后再明确继续。没有重发命令。`
            : currentState === "absent"
              ? "已从持久审计核对本次发布：命令曾持久发布；该定义当前已不在生效配置中（可能已被移除）。你的输入已保留。没有重发命令。"
              : "已从持久审计核对本次发布：命令曾持久发布；当前保存状态暂时无法确认。你的输入已保留；请刷新核对实际状态。没有重发命令。",
        );
        invalidate();
        return;
      }
      setError(
        "本次发布仍未证实。保留输入和未决身份，稍后继续核对；不会自动重发。",
      );
    },
  });

  const removeMutation = useMutation({
    mutationFn: (input: {
      readonly id: string;
      readonly authority: CandidateAuthority;
    }) =>
      removeAutomationDefinitionFocused(token, {
        definitionId: input.id,
        authority: {
          expectedRevisionId: input.authority.revisionId,
          expectedVersion: input.authority.version,
          expectedDigest: input.authority.digest,
        },
      }),
    retry: false,
    onMutate: () => {
      setError(null);
      setNotice(null);
      setConfirmRemove(false);
    },
    onSuccess: (result) => {
      if (result.ok) {
        card.bypassBlockerRef.current = true;
        card.releaseBlockedNavigation();
        beginExit(onClose);
        return;
      }
      setError(
        `移除命令被拒绝（${result.code}）。当前定义与授权状态已在上方显示。`,
      );
    },
  });

  const removalQuery = useQuery({
    queryKey: ["operations.automation-lifecycle-removal", definitionId],
    queryFn: () => fetchAutomationRemovalImpact(token, definitionId),
    enabled: token !== null && editing,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const currentFormRef = useRef<FormState | null>(null);
  useEffect(() => {
    currentFormRef.current = currentForm;
  });

  const card = useAutomationCardExit({
    onClose,
    shouldBlockLeave: () =>
      (dirty && pendingPublication === null) ||
      saveMutation.isPending ||
      reconcilePublication.isPending ||
      removeMutation.isPending,
    isSubmitting: () =>
      saveMutation.isPending ||
      removeMutation.isPending ||
      reconcilePublication.isPending,
    hasUnsavedInput: () => dirty && pendingPublication === null,
    onDiscardCommitted: () => {
      setDirty(false);
      setFormEntry(null);
    },
    discardDetail:
      "将丢弃本次对自动化定义的未保存修改；当前已发布的配置和已有任务都不会改变。",
    focusReturnId: "automation-create-entry",
  });
  const { attemptClose, beginExit } = card;
  const confirmation: ReactNode = card.confirmVisible ? (
    <FormDiscardConfirmation
      active={card.confirmActive}
      exiting={card.confirmExiting}
      detail={card.discardDetail}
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

  const canManage =
    pendingPublication === null &&
    principalId !== null &&
    authorityModel !== null &&
    activeIdentity !== null &&
    activeIdentity.digest.length > 0 &&
    // The route's form must also carry the fence its own values were read
    // with: without that pair no command may be composed at all.
    candidateAuthority !== null;
  // The command target for this route's definition-bound commands.
  const routeTargetId = definitionId;
  const busy =
    saveMutation.isPending ||
    reconcilePublication.isPending ||
    removeMutation.isPending;

  return (
    <AuthorizedReadBoundary
      query={authorityQuery}
      unavailableTitle="Automation lifecycle unavailable"
    >
      {({ data, isFetching, refresh }) => {
        // The authority read's availability comes first: without it no command
        // can be fenced, so no form is offered even when a definition read.
        if (data !== undefined && !data.ok) {
          return withConfirmation(
            <AutomationCardShell
              layerRef={card.layerRef}
              closing={card.closing || card.formExiting}
              hidden={card.formHidden}
              inert={card.formInert}
              busy={false}
              title="自动化编辑暂不可用"
              titleId="automation-edit-title"
              description="无法读取当前配置授权；未提交任何修改。"
              closeLabel="关闭编辑自动化任务"
              closeDisabled={card.closing}
              onRequestClose={attemptClose}
            >
              <StatusBanner variant="error" title="自动化配置不可用">
                <p>
                  {data.details?.nextAction ?? "请在 Active 配置可用后刷新。"}
                </p>
                <div className="mf-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={attemptClose}
                  >
                    返回自动化
                  </Button>
                  <RefreshControl
                    label="刷新"
                    refreshingLabel="刷新中…"
                    onRefresh={refresh}
                    refreshing={isFetching}
                  />
                </div>
              </StatusBanner>
            </AutomationCardShell>,
          );
        }
        if (
          data === undefined ||
          currentForm === null ||
          authorityModel === null
        ) {
          if (editing && editFailed) {
            return withConfirmation(
              <AutomationCardShell
                layerRef={card.layerRef}
                closing={card.closing || card.formExiting}
                hidden={card.formHidden}
                inert={card.formInert}
                busy={false}
                title="无法打开编辑"
                titleId="automation-edit-title"
                description="未提交任何修改。"
                closeLabel="关闭编辑自动化任务"
                closeDisabled={card.closing}
                onRequestClose={attemptClose}
              >
                <StatusBanner variant="error" title="无法读取该定义">
                  <p>
                    {editQueryResult !== undefined && !editQueryResult.ok
                      ? editQueryResult.code === "not_found"
                        ? "该定义不在当前 Active 配置中。请刷新自动化清单查看其当前身份或历史。"
                        : `读取定义失败（${editQueryResult.code}）。请在 Active 配置可用后刷新；输入没有丢失。`
                      : "读取定义失败。请在 Active 配置可用后刷新。"}
                  </p>
                  <div className="mf-actions">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={attemptClose}
                    >
                      返回自动化
                    </Button>
                    <RefreshControl
                      label="刷新"
                      refreshingLabel="刷新中…"
                      onRefresh={refresh}
                      refreshing={isFetching}
                    />
                  </div>
                </StatusBanner>
              </AutomationCardShell>,
            );
          }
          return withConfirmation(
            <AutomationCardShell
              layerRef={card.layerRef}
              closing={card.closing || card.formExiting}
              hidden={card.formHidden}
              inert={card.formInert}
              busy={false}
              title="正在读取自动化编辑"
              titleId="automation-edit-title"
              description="正在读取当前的自动化配置与表单授权。"
              closeLabel="关闭编辑自动化任务"
              closeDisabled={card.closing}
              onRequestClose={attemptClose}
            >
              <StatusBanner variant="info" title="正在读取定义">
                <p>正在读取当前的自动化配置与表单授权。</p>
              </StatusBanner>
              <div className="mf-automation-create-loading" aria-hidden="true">
                <span className="mf-automation-create-loading-line" />
                <span className="mf-automation-create-loading-line" />
                <span className="mf-automation-create-loading-line" />
                <span className="mf-automation-create-loading-line" />
              </div>
            </AutomationCardShell>,
          );
        }
        const validationIssues = validateCreateForm(
          currentForm,
          authorityModel,
        );
        const valid = validationIssues.length === 0;
        const candidate = buildCreateCandidate(currentForm);
        const scheduleRejected =
          error !== null &&
          error.includes("automation_definition_invalid_field");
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
          setDirty(!sameAutomationDraft(next, baseline));
          setNotice(null);
        };
        // Deliberate re-adoption: replace the stale retained candidate with the
        // current durable values and the authority those exact values were read
        // with. Re-adoption always re-reads the definition first: a cached
        // edit projection may be older than the publication the latest
        // authority reports, and joining cached values to a newer fence would
        // silently overwrite a peer's concurrent edit. The re-read resolves the
        // definition and its own Active identity together, so the offered
        // fence always belongs to the values the operator actually reviewed.
        // Nothing is published by this action; it only makes the reviewed
        // current state the next Save's candidate.
        const adoptCurrentValues = () => {
          void queryClient
            .refetchQueries({
              queryKey: ["operations.automation-lifecycle-edit", definitionId],
              exact: true,
            })
            .then(() => {
              const fresh = queryClient.getQueryData<
                | {
                    readonly ok: true;
                    readonly model: AutomationEditProjectionModel;
                  }
                | { readonly ok: false }
              >(["operations.automation-lifecycle-edit", definitionId]);
              if (
                fresh === undefined ||
                !fresh.ok ||
                fresh.model.definition.id !== definitionId
              ) {
                // The definition cannot be re-read right now: discard the
                // stale input instead of repinning it with a fence its
                // values were never read against.
                setFormEntry(null);
                setDirty(false);
                setError(null);
                return;
              }
              const projection = fresh.model;
              const adoptedForm = editFormFromDefinition(
                projection.definition,
                browserZone.timeZone,
              );
              setFormEntry({
                key: formContextKey,
                form: adoptedForm,
                baseline: adoptedForm,
                authority: {
                  revisionId: projection.active.revisionId,
                  version: projection.active.revisionSequence,
                  digest: projection.active.digest,
                },
              });
              setDirty(false);
              setError(null);
            });
        };
        const removal =
          removalQuery.data !== undefined && removalQuery.data.ok
            ? removalQuery.data.model
            : null;
        return withConfirmation(
          <AutomationCardShell
            layerRef={card.layerRef}
            closing={card.closing || card.formExiting}
            hidden={card.formHidden}
            inert={card.formInert}
            busy={busy}
            title="编辑自动化任务"
            titleId="automation-edit-title"
            description="修改来源、运行时间与启用状态；保存发布一次经过校验的后继配置，不会扫描或运行媒体文件。运行一次请在任务列表发起。"
            closeLabel="关闭编辑自动化任务"
            closeDisabled={busy || card.closing}
            onRequestClose={attemptClose}
          >
            {pendingPublication !== null && (
              <StatusBanner variant="warning" title="发布结果待核对">
                <p>
                  保留了 {pendingPublication.definitionId}{" "}
                  的本次命令身份。核对只读取审计，不会重新发布。
                </p>
                <Button
                  type="button"
                  disabled={reconcilePublication.isPending || busy}
                  onClick={() =>
                    reconcilePublication.mutate(pendingPublication)
                  }
                >
                  核对本次发布
                </Button>
              </StatusBanner>
            )}
            <div
              className="mf-automation-create-attention"
              data-automation-edit-attention="true"
            >
              {notice !== null && (
                <p className="mf-automation-create-notice" role="status">
                  {notice}
                </p>
              )}
              {error !== null && (
                <div
                  className="mf-automation-create-alert"
                  id={COMMAND_ERROR_ID}
                  role="alert"
                  tabIndex={-1}
                >
                  <strong>命令未完成</strong>
                  <p>{error}</p>
                </div>
              )}
              {showIssues && validationIssues.length > 0 && (
                <div className="mf-automation-create-alert" role="alert">
                  <strong>有 {validationIssues.length} 处输入需要修正</strong>
                  <ul>
                    {validationIssues.map((issue) => (
                      <li key={`${issue.fieldId}:${issue.message}`}>
                        {issue.label}：{issue.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {candidateIsStale && (
                <StatusBanner
                  variant="error"
                  title="未保存的修改基于较旧的配置"
                >
                  <p>
                    在填写此表单后，Active
                    配置已被其他操作更新。按旧身份提交会被拒绝；本页不会悄悄替换当前值。请先核对当前持久值，再明确采用为下一次候选，或放弃未保存的修改。
                  </p>
                  <div className="mf-actions">
                    <Button type="button" onClick={adoptCurrentValues}>
                      核对当前值并采用
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        setFormEntry(null);
                        setDirty(false);
                      }}
                    >
                      放弃未保存的修改
                    </Button>
                  </div>
                </StatusBanner>
              )}
              {!canManage && (
                <StatusBanner variant="info" title="保存暂不可用">
                  <p>
                    无法读取确切的 Active 授权，因此暂不提供保存。请在 Active
                    配置可用后刷新。
                  </p>
                </StatusBanner>
              )}
            </div>
            <form
              className="mf-automation-create-form"
              onSubmit={(event) => {
                event.preventDefault();
                setShowIssues(true);
                if (
                  !valid ||
                  candidate === null ||
                  !canManage ||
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
                saveMutation.mutate({
                  form: currentForm,
                  authority: candidateAuthority,
                  targetId: routeTargetId,
                });
              }}
              noValidate
            >
              <ScrollRegion className="mf-automation-create-scroll" axis="y">
                <AutomationDefinitionFormFields
                  mode="edit"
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
                      <code>
                        {candidateAuthority?.revisionId ?? "尚未读取"}
                      </code>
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
                          {authorityModel.executionEffects.operations.join(
                            "、",
                          )}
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

                <section className="mf-count-section">
                  <h3>引用安全的移除定义</h3>
                  {removal === null ? (
                    <p className="mf-dashboard-meta">正在读取移除影响证据…</p>
                  ) : (
                    <>
                      <p className="mf-dashboard-meta">
                        {removal.referenceTotal} 个配置引用
                      </p>
                      <label htmlFor="lifecycle-confirm-removal">
                        <input
                          id="lifecycle-confirm-removal"
                          type="checkbox"
                          checked={confirmRemove}
                          onChange={(event) =>
                            setConfirmRemove(event.target.checked)
                          }
                        />{" "}
                        我确认移除此定义；后续定时与剩余定时效果在安全边界停止；审计与历史保留
                      </label>
                      <div className="mf-actions">
                        <Button
                          type="button"
                          disabled={
                            !confirmRemove ||
                            !canManage ||
                            removeMutation.isPending
                          }
                          onClick={() =>
                            candidateAuthority !== null &&
                            removeMutation.mutate({
                              id: routeTargetId,
                              authority: candidateAuthority,
                            })
                          }
                        >
                          {removeMutation.isPending ? "移除中…" : "移除定义"}
                        </Button>
                      </div>
                    </>
                  )}
                </section>
              </ScrollRegion>

              <footer className="mf-automation-create-footer">
                <div className="mf-automation-create-footer-note">
                  {saveMutation.isPending ? (
                    <span role="status">
                      正在保存，请稍候；系统不会自动重发保存命令。
                    </span>
                  ) : pendingPublication !== null ? (
                    <span role="status">
                      请先核对上次发布结果；系统不会自动重发命令。
                    </span>
                  ) : (
                    <span>
                      保存发布后返回自动化列表；运行一次请在任务列表对已保存的定义发起。
                    </span>
                  )}
                </div>
                <div className="mf-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy || card.closing}
                    onClick={attemptClose}
                  >
                    {pendingPublication !== null && !busy ? "关闭" : "取消"}
                  </Button>
                  {saveMutation.isPending ? (
                    <Button
                      type="button"
                      data-automation-edit-primary="true"
                      disabled
                    >
                      保存中…
                    </Button>
                  ) : (
                    <Button
                      type="submit"
                      data-automation-edit-primary="true"
                      disabled={
                        !valid ||
                        candidate === null ||
                        !canManage ||
                        saveMutation.isPending ||
                        candidateIsStale ||
                        card.closing
                      }
                    >
                      保存
                    </Button>
                  )}
                </div>
              </footer>
            </form>
          </AutomationCardShell>,
        );
      }}
    </AuthorizedReadBoundary>
  );
}
