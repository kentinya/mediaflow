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

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthToken } from "../../shared/api/auth-context";
import {
  copyAutomationDefinitionFocused,
  fetchAutomationCopyCandidate,
  fetchAutomationCopyIntent,
  fetchAutomationFormAuthority,
} from "../../shared/api/api-client";
import type {
  AutomationCopyCandidateModel,
  AutomationCopyIntentModel,
  AutomationDefinitionFormAuthorityModel,
} from "../../entities/operations/automation-lifecycle";
import { Button } from "../../shared/ui/Button";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { usePrincipalIdentity } from "./principal-identity-query";
import {
  AutomationCardShell,
  useAutomationCardExit,
} from "./automation-card-shell";
import { FormDiscardConfirmation } from "../../shared/ui/form-exit";
import { AutomationDefinitionFormFields } from "./AutomationDefinitionFormFields";
import { AutomationFormMessage } from "./automation-form-message";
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
import {
  beginCopyIntent,
  clearCopyIntent,
  newCopyRequestId,
  readCopySession,
  type PendingCopyIntent,
} from "./automation-copy-session";
import { authStore } from "../../shared/api/auth-store";
import { automationListQueryKey } from "./automation-query";

type CopyCommandError =
  | { readonly kind: "unavailable"; readonly reason: string }
  | {
      readonly kind: "rejected";
      readonly reason: string;
      readonly next: string;
    }
  | { readonly kind: "unknown"; readonly reason: string };

export interface AutomationCopiedOutcome {
  readonly sourceId: string;
  readonly definitionId: string;
  readonly name: string | null;
  readonly reconciled: boolean;
  readonly currentDefinitionState: AutomationCopyIntentModel["currentDefinitionState"];
  readonly currentDefinition: AutomationCopyIntentModel["currentDefinition"];
}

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
  if (
    status === 409 ||
    code === "configuration_version_conflict" ||
    code === "active_changed"
  ) {
    return {
      kind: "rejected",
      reason: "当前配置已被其他操作更新，本次复制未生效。",
      next: "关闭后重新打开复制卡，核对最新保存内容再明确保存。",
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
  onCopied,
}: {
  readonly sourceId: string;
  readonly onClose: () => void;
  readonly onCopied: (outcome: AutomationCopiedOutcome) => void;
}) {
  const token = useAuthToken();
  const titleId = useId();
  const queryClient = useQueryClient();
  const principalIdentity = usePrincipalIdentity();
  const principalId = principalIdentity.resolved
    ? principalIdentity.principalId
    : null;
  const browserZone = useMemo(() => browserTimeZone(), []);
  const submittingRef = useRef(false);
  const initializedRef = useRef(false);
  const baselineRef = useRef<AutomationCreateForm | null>(null);

  const candidateQuery = useQuery({
    queryKey: ["operations.automation-copy-candidate", sourceId],
    queryFn: () => fetchAutomationCopyCandidate(token, sourceId),
    enabled: token !== null,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const authorityQuery = useQuery({
    queryKey: ["operations.automation-lifecycle-authority"],
    queryFn: () => fetchAutomationFormAuthority(token),
    enabled: token !== null,
    retry: false,
    refetchOnWindowFocus: false,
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
    (candidateResult !== undefined && !candidateResult.ok) ||
    (authorityResult !== undefined && !authorityResult.ok) ||
    candidateQuery.isError ||
    authorityQuery.isError;
  const activeMismatch =
    candidate !== null &&
    authority !== null &&
    !sameActive(candidate, authority);
  const copyAvailable =
    authority !== null && authority.actions.copy && candidate !== null;

  const [form, setForm] = useState<AutomationCreateForm | null>(null);
  const [dirty, setDirty] = useState(false);
  const [showIssues, setShowIssues] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Copy publishes one immutable command from the exact submitted form: later
  // keystrokes are refused instead of being accepted and then discarded when
  // the response closes the card.
  const [submissionLocked, setSubmissionLocked] = useState(false);
  const [commandError, setCommandError] = useState<CopyCommandError | null>(
    null,
  );
  const [reconciling, setReconciling] = useState(false);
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

  const card = useAutomationCardExit({
    onClose,
    shouldBlockLeave: () =>
      submittingRef.current || (dirty && pending === null),
    isSubmitting: () => submittingRef.current,
    hasUnsavedInput: () => dirty && pending === null,
    onDiscardCommitted: () => setDirty(false),
    focusReturnId: `automation-copy-entry-${sourceId}`,
  });
  const { beginExit } = card;

  useEffect(() => {
    if (initializedRef.current) return;
    if (
      !principalIdentity.resolved ||
      candidate === null ||
      authority === null ||
      !sameActive(candidate, authority)
    ) {
      return;
    }
    initializedRef.current = true;
    const initial = editFormFromDefinition(
      candidate.definition,
      browserZone.timeZone,
    );
    baselineRef.current = initial;
    queueMicrotask(() => {
      setForm(initial);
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
    browserZone.timeZone,
    candidate,
    principalId,
    principalIdentity.resolved,
    sourceId,
  ]);

  const formReady = form !== null;
  useEffect(() => {
    if (!formReady || card.closing) return;
    const timer = window.setTimeout(() => {
      const target = pending
        ? card.layerRef.current?.querySelector<HTMLElement>(
            ".mf-automation-copy-reconcile",
          )
        : document.getElementById("automation-create-name");
      target?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [card.closing, card.layerRef, formReady, pending]);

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

  function retryReads() {
    initializedRef.current = false;
    setForm(null);
    setCommandError(null);
    void candidateQuery.refetch();
    void authorityQuery.refetch();
  }

  async function reconcilePending() {
    if (pending === null || reconciling) return;
    if (principalId === null || token === null) {
      setCommandError({
        kind: "unavailable",
        reason: "当前登录身份不可用，暂时无法核对这次复制。",
      });
      return;
    }
    setReconciling(true);
    const generation = authStore.getGeneration();
    try {
      const params = new URLSearchParams();
      params.set("expectedRevisionId", pending.authority.revisionId);
      params.set("expectedVersion", String(pending.authority.version));
      params.set("expectedDigest", pending.authority.digest);
      if (pending.candidateId !== null) {
        params.set("candidateId", pending.candidateId);
      }
      if (pending.requestId !== null) {
        params.set("requestId", pending.requestId);
      }
      const result = await fetchAutomationCopyIntent(
        token,
        pending.sourceId,
        fetch,
        `?${params.toString()}`,
      );
      if (authStore.getGeneration() !== generation) return;
      if (
        result.ok &&
        result.model.committed &&
        result.model.committedDefinitionId !== null
      ) {
        clearCopyIntent(principalId, pending.sourceId);
        setPending(null);
        onCopied({
          sourceId,
          definitionId: result.model.committedDefinitionId,
          name: result.model.committedName,
          reconciled: true,
          currentDefinitionState: result.model.currentDefinitionState,
          currentDefinition: result.model.currentDefinition,
        });
        return;
      }
      if (
        result.ok &&
        !result.model.committed &&
        result.model.evidenceComplete &&
        result.model.observedCommands === 0
      ) {
        setCommandError({
          kind: "unknown",
          reason:
            "本次核对还没有看到原提交记录，但请求可能仍在处理；请保留核对入口，稍后再次核对，不要重复保存。",
        });
        return;
      }
      setCommandError({
        kind: "unknown",
        reason:
          result.ok && result.model.evidenceComplete
            ? "持久证据未证明这次副本已发布；请从当前清单核对，不要重复提交同一意图。"
            : "复制结果仍无法确认。副本可能已发布，请稍后再次核对，不要重复保存。",
      });
    } catch {
      if (authStore.getGeneration() !== generation) return;
      setCommandError({
        kind: "unknown",
        reason: "暂时无法核对这次复制；副本可能已发布，请不要重复保存。",
      });
    } finally {
      if (authStore.getGeneration() === generation) setReconciling(false);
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
      !copyAvailable ||
      activeMismatch
    ) {
      return;
    }
    setShowIssues(true);
    if (issues.length > 0) return;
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
    setSubmissionLocked(true);
    setPending(begin.intent);
    const generation = authStore.getGeneration();
    try {
      const result = await copyAutomationDefinitionFocused(token, {
        definitionId: sourceId,
        object,
        authority: {
          expectedRevisionId: authorityFence.revisionId,
          expectedVersion: authorityFence.version,
          expectedDigest: authorityFence.digest,
        },
        requestId,
      });
      if (authStore.getGeneration() !== generation) return;
      if (!result.ok) {
        const unknown =
          result.status === 0 ||
          result.status >= 500 ||
          result.code === "malformed_response";
        if (unknown) {
          setPending(
            readCopySession(principalId).pending.find(
              (item) => item.sourceId === sourceId,
            ) ?? begin.intent,
          );
          setCommandError({
            kind: "unknown",
            reason:
              "复制响应没有送达或无法解读，副本可能已经发布。系统不会自动重发。",
          });
          return;
        }
        clearCopyIntent(principalId, sourceId);
        setPending(null);
        setSubmissionLocked(false);
        setCommandError(rejectedCopy(result.status, result.code ?? null));
        if (
          result.status === 409 ||
          result.code === "active_changed" ||
          result.code === "configuration_version_conflict"
        ) {
          // The refused Save proves the current Active moved. Refresh the
          // source candidate, authority and the same filtered list page so
          // the rows stop showing the stale values this card was opened from.
          void queryClient.invalidateQueries({
            queryKey: ["operations.automation-copy-candidate", sourceId],
          });
          void queryClient.invalidateQueries({
            queryKey: ["operations.automation-lifecycle-authority"],
          });
          void queryClient.invalidateQueries({
            queryKey: [automationListQueryKey],
          });
        }
        return;
      }
      const copied = result.model.definition;
      if (copied === null) {
        setPending(begin.intent);
        setCommandError({
          kind: "unknown",
          reason:
            "保存响应没有返回副本身份，结果无法确认。系统只允许核对，不会再次提交。",
        });
        return;
      }
      clearCopyIntent(principalId, sourceId);
      setPending(null);
      setDirty(false);
      // The confirmed Copy returns through the shared card exit exactly like
      // Cancel: the submitted form stays mounted, the primary action stays
      // disabled, and the list handoff happens once the exit finishes. No
      // leave remains blocked — the command ended and its input is settled.
      beginExit(() =>
        onCopied({
          sourceId,
          definitionId: copied.id,
          name: copied.name,
          reconciled: false,
          currentDefinitionState: "present",
          currentDefinition: null,
        }),
      );
    } catch {
      if (authStore.getGeneration() !== generation) return;
      setPending(begin.intent);
      setCommandError({
        kind: "unknown",
        reason:
          "复制响应没有送达，副本可能已经发布。系统不会自动重发，请先核对原提交。",
      });
    } finally {
      if (authStore.getGeneration() === generation) {
        submittingRef.current = false;
        setSubmitting(false);
      }
    }
  }

  const loading =
    candidateQuery.isPending ||
    authorityQuery.isPending ||
    (!principalIdentity.resolved &&
      principalIdentity.reason === "loading" &&
      form === null);
  const identityUnavailable =
    !principalIdentity.resolved && principalIdentity.reason === "unavailable";
  // A command still waiting for its response is not yet an unknown result:
  // only a retained intent whose request already ended opens the read-only
  // reconciliation surface.
  const pendingAfterSubmit = pending !== null && !submitting;

  return (
    <>
      <AutomationCardShell
        layerRef={card.layerRef}
        closing={card.closing || card.formExiting}
        hidden={card.formHidden}
        inert={card.formInert}
        busy={submitting || reconciling}
        title="复制自动化任务"
        titleId={titleId}
        description="保存后会发布一个停用副本；来源任务和定时授权都不变。"
        closeLabel="关闭复制自动化任务"
        closeDisabled={submitting || card.closing}
        onRequestClose={card.attemptClose}
      >
        {loading && (
          <div className="mf-automation-create-loading" role="status">
            <p>正在读取来源任务和当前配置授权…</p>
            <span className="mf-automation-create-loading-line" />
            <span className="mf-automation-create-loading-line" />
            <span className="mf-automation-create-loading-line" />
          </div>
        )}
        {(failed || activeMismatch) && form === null && (
          <div className="mf-automation-create-body">
            <StatusBanner
              variant="error"
              title={activeMismatch ? "暂不能复制当前来源" : "无法读取复制内容"}
            >
              <p>
                {activeMismatch
                  ? "来源任务和当前配置授权来自不同版本。请重新读取后核对最新内容。"
                  : "请恢复配置访问或稍后重试；本卡没有发布任何副本。"}
              </p>
              <div className="mf-actions">
                <Button type="button" onClick={retryReads}>
                  重新读取
                </Button>
              </div>
            </StatusBanner>
          </div>
        )}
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
                locked={submissionLocked || pendingAfterSubmit}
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
                commandError === null
                  ? "none"
                  : `copy:${commandError.kind}:${commandError.reason}`
              }
              tone={commandError?.kind === "unknown" ? "warning" : "error"}
              title={
                commandError?.kind === "unknown"
                  ? "复制结果待核对"
                  : "复制未生效"
              }
              actions={
                commandError?.kind === "unknown" ? (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={reconciling}
                    onClick={() => void reconcilePending()}
                  >
                    {reconciling ? "正在核对…" : "核对复制结果"}
                  </Button>
                ) : null
              }
              reopenable={commandError?.kind === "unknown"}
              autoFocus={false}
            >
              {commandError !== null && (
                <>
                  <p>{commandError.reason}</p>
                  {commandError.kind === "rejected" && (
                    <p>{commandError.next}</p>
                  )}
                </>
              )}
            </AutomationFormMessage>

            <footer className="mf-automation-create-footer">
              <div className="mf-automation-create-footer-note">
                副本固定停用，不继承运行授权。
              </div>
              <div className="mf-actions">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={submitting || card.closing}
                  onClick={card.attemptClose}
                >
                  {pendingAfterSubmit ? "关闭" : "取消"}
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={
                    submissionLocked ||
                    pendingAfterSubmit ||
                    !copyAvailable ||
                    activeMismatch ||
                    card.closing
                  }
                >
                  保存
                </Button>
              </div>
            </footer>
          </form>
        )}
        {form === null && (
          <footer className="mf-automation-create-footer">
            <Button
              type="button"
              variant="secondary"
              disabled={submitting || card.closing}
              onClick={card.attemptClose}
            >
              关闭
            </Button>
          </footer>
        )}
      </AutomationCardShell>
      {card.confirmVisible && (
        <FormDiscardConfirmation
          active={card.confirmActive}
          exiting={card.confirmExiting}
          continueLabel={card.continueLabel}
          discardLabel={card.discardLabel}
          onContinue={card.cancelDiscard}
          onDiscard={card.commitClose}
        />
      )}
      {identityUnavailable && form === null && (
        <div className="mf-automation-create-body">
          <StatusBanner variant="error" title="当前身份不可用">
            <p>
              无法确认提交归属，本卡没有发送复制命令。重新连接后关闭并重新打开复制卡。
            </p>
          </StatusBanner>
        </div>
      )}
    </>
  );
}
