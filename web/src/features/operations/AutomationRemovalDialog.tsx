import {
  awaitAutomationReceipt,
  readAutomationRemoval,
} from "./automation-receipt";
import { CardOpeningSurface } from "../../shared/ui/CardOpening";
import { readOpeningCard } from "../../shared/ui/card-opening-read";
import {
  automationOpeningFailureDetail,
  automationOpeningUnauthorized,
  useAutomationQueryOpening,
  useAutomationUnauthorizedRecovery,
} from "./automation-opening";
import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AutomationFormMessage } from "./automation-form-message";
import { useAuthToken } from "../../shared/api/auth-context";
import { authStore } from "../../shared/api/auth-store";
import {
  fetchAutomationFormAuthority,
  fetchAutomationRemovalImpact,
  removeAutomationDefinitionFocused,
} from "../../shared/api/api-client";
import type {
  AutomationDefinitionFormAuthorityModel,
  AutomationRemovalImpactModel,
} from "../../entities/operations/automation-lifecycle";
import { Button } from "../../shared/ui/Button";
import {
  ModalCardShell,
  useModalCardExit,
  useModalLayer,
} from "../../shared/ui/modal-card";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { usePrincipalIdentity } from "./principal-identity-query";
import {
  beginRemovalIntent,
  clearRemovalIntent,
  readRemovalSession,
  type PendingRemovalIntent,
} from "./automation-removal-session";

function sameActive(
  impact: AutomationRemovalImpactModel | null,
  authority: AutomationDefinitionFormAuthorityModel | null,
): boolean {
  if (impact === null || authority === null) return false;
  return (
    impact.active.revisionId === authority.active.revisionId &&
    impact.active.revisionSequence === authority.active.revisionSequence &&
    impact.active.digest === authority.active.digest
  );
}

export type RemovalOutcomeMeta = {
  readonly reconciled: boolean;
  readonly currentDefinitionState: "present" | "absent" | "unreadable";
};

export function AutomationRemovalDialog({
  sourceId,
  sourceName,
  onClose,
  onRemoved,
  onReceiptPending,
  onFeedback,
}: {
  readonly sourceId: string;
  readonly sourceName: string;
  readonly onClose: () => void;
  readonly onReceiptPending?: () => void;
  readonly onFeedback?: (message: string) => void;
  readonly onRemoved: (
    definitionId: string,
    name: string | null,
    meta: RemovalOutcomeMeta,
  ) => void;
}) {
  const token = useAuthToken();
  const principalIdentity = usePrincipalIdentity();
  const principalId = principalIdentity.resolved
    ? principalIdentity.principalId
    : null;
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);

  const [commandError, setCommandError] = useState<string | null>(null);
  const [pendingOverride, setPendingOverride] = useState<{
    readonly owner: string | null;
    readonly intent: PendingRemovalIntent | null;
  } | null>(null);
  const pending =
    pendingOverride?.owner === principalId
      ? pendingOverride.intent
      : (readRemovalSession(principalId).pending.find(
          (item) => item.sourceId === sourceId,
        ) ?? null);
  const setPending = (intent: PendingRemovalIntent | null) => {
    setPendingOverride({ owner: principalId, intent });
  };

  const exit = useModalCardExit();
  const locked = submitting || exit.closing;
  const requestClose = () => {
    if (locked) return;
    exit.beginClose(onClose);
  };
  const impactQuery = useQuery({
    queryKey: ["operations.automation-removal-impact", token, sourceId],
    queryFn: ({ signal }) =>
      readOpeningCard(
        (read) => fetchAutomationRemovalImpact(token, sourceId, read),
        signal,
      ),
    enabled: token !== null,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnMount: "always",
  });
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
  const impact =
    impactQuery.data !== undefined && impactQuery.data.ok
      ? impactQuery.data.model
      : null;
  const authority =
    authorityQuery.data !== undefined && authorityQuery.data.ok
      ? authorityQuery.data.model
      : null;
  const failed =
    (impactQuery.data !== undefined &&
      !impactQuery.data.ok &&
      !impactQuery.isFetching) ||
    (authorityQuery.data !== undefined &&
      !authorityQuery.data.ok &&
      !authorityQuery.isFetching) ||
    (impactQuery.isError && !impactQuery.isFetching) ||
    (authorityQuery.isError && !authorityQuery.isFetching);
  const activeMismatch =
    impact !== null &&
    authority !== null &&
    !impactQuery.isFetching &&
    !authorityQuery.isFetching &&
    !sameActive(impact, authority);
  const ready =
    impact !== null &&
    authority !== null &&
    principalIdentity.resolved &&
    !activeMismatch &&
    impact.referenceTotal === 0 &&
    authority.actions.remove &&
    pending === null;

  const identityUnavailable =
    !principalIdentity.resolved && principalIdentity.reason === "unavailable";
  const opened =
    impact !== null &&
    authority !== null &&
    principalIdentity.resolved &&
    impactQuery.isFetchedAfterMount &&
    authorityQuery.isFetchedAfterMount &&
    !activeMismatch;
  const openError =
    !opened && (failed || activeMismatch || identityUnavailable);
  const opening = useAutomationQueryOpening({
    subject: `automation:remove:${sourceId}`,
    ready: opened,
    failed: openError,
  });
  const queryErrors = [impactQuery.error, authorityQuery.error];
  const unauthorized = automationOpeningUnauthorized(queryErrors);
  useAutomationUnauthorizedRecovery(queryErrors);
  const openingDetail = automationOpeningFailureDetail(queryErrors);
  const cardReady = opening.phase !== "reading";
  const compact = opening.phase !== "ready";
  const layer = useModalLayer({
    active: cardReady,
    scrollLock: cardReady,
    onEscape: requestClose,
    escapeDisabled: () => locked,
    fallbackFocusId: `automation-remove-entry-${sourceId}`,
    fallbackFocus: () => document.getElementById("automation-create-entry"),
  });

  useEffect(() => {
    if (!cardReady) return;
    if (compact) {
      layer.layerRef.current
        ?.querySelector<HTMLButtonElement>(".mf-card-opening-dismiss")
        ?.focus({ preventScroll: true });
      return;
    }
    cancelRef.current?.focus();
  }, [cardReady, compact, layer.layerRef]);

  async function confirmRemoval() {
    if (
      locked ||
      !ready ||
      impact === null ||
      principalId === null ||
      token === null ||
      submittingRef.current
    ) {
      return;
    }
    const begin = beginRemovalIntent(
      principalId,
      impact.definitionId,
      impact.definitionName,
      {
        revisionId: impact.active.revisionId,
        version: impact.active.revisionSequence,
        digest: impact.active.digest,
      },
    );
    if (!begin.ok) {
      setCommandError(
        begin.reason === "storage-unavailable"
          ? "浏览器无法保存这次移除的核对信息，本次移除未提交。"
          : begin.reason === "request-id-unavailable"
            ? "浏览器无法生成这次移除的请求身份，本次移除未提交。"
            : begin.reason === "already-pending"
              ? "这个任务已有待核对的移除结果，本次未再次提交。"
              : "当前移除身份或配置版本不可用，本次移除未提交。",
      );
      setPending(
        readRemovalSession(principalId).pending.find(
          (item) => item.sourceId === sourceId,
        ) ?? null,
      );
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setCommandError(null);
    setPending(null);
    const generation = authStore.getGeneration();
    try {
      const outcome = await awaitAutomationReceipt(
        removeAutomationDefinitionFocused(token, {
          definitionId: impact.definitionId,
          authority: {
            expectedRevisionId: begin.intent.authority.revisionId,
            expectedVersion: begin.intent.authority.version,
            expectedDigest: begin.intent.authority.digest,
          },
          requestId: begin.intent.requestId,
        }),
        () => readAutomationRemoval(token, begin.intent),
        { onLateRejection: () => clearRemovalIntent(principalId, sourceId) },
      );
      if (
        authStore.getGeneration() !== generation ||
        outcome.kind === "abandoned"
      )
        return;
      if (outcome.kind === "pending") {
        onReceiptPending?.();
        exit.beginClose(onClose);
        return;
      }
      if (outcome.kind === "verified") {
        clearRemovalIntent(principalId, sourceId);
        onFeedback?.(
          outcome.proof.currentDefinitionState === "absent"
            ? `已核对：已移除「${impact.definitionName ?? sourceName}」。`
            : "已核对：任务曾移除，当前状态已变化，请刷新查看。",
        );
        exit.beginClose(() =>
          onRemoved(impact.definitionId, impact.definitionName, {
            reconciled: true,
            currentDefinitionState: outcome.proof.currentDefinitionState,
          }),
        );
        return;
      }
      const { result } = outcome;
      if (!result.ok) {
        clearRemovalIntent(principalId, sourceId);
        setPending(null);
        setCommandError(
          result.status === 403
            ? "当前身份没有移除权限，本次移除未提交。"
            : result.status === 409 ||
                result.code === "active_changed" ||
                result.code === "configuration_version_conflict"
              ? "当前配置已被其他操作更新。请关闭卡片，刷新后再移除。"
              : "任务未移除，请刷新列表后重试。",
        );
        return;
      }
      clearRemovalIntent(principalId, sourceId);
      onFeedback?.(`已移除「${impact.definitionName ?? sourceName}」。`);
      exit.beginClose(() =>
        onRemoved(impact.definitionId, impact.definitionName, {
          reconciled: false,
          currentDefinitionState: "absent",
        }),
      );
    } finally {
      if (authStore.getGeneration() === generation) {
        submittingRef.current = false;
        setSubmitting(false);
      }
    }
  }

  const references = impact?.referenceTotal ?? null;
  if (
    opening.phase === "reading" ||
    (opening.phase === "failed" && unauthorized)
  )
    return null;
  return (
    <ModalCardShell
      layerRef={layer.layerRef}
      closing={exit.closing}
      busy={submitting || opening.phase === "loading"}
      title={
        compact && opening.phase !== "loading" ? "读取失败" : "移除自动化任务"
      }
      titleId={titleId}
      description="移除后停止后续定时运行；已完成文件操作、执行记录与审计保留。"
      closeLabel="关闭移除确认"
      closeDisabled={locked && !compact}
      keepCloseStyle
      onRequestClose={requestClose}
      role={compact ? "dialog" : "alertdialog"}
      size="detail"
      cardClassName={[
        "mf-automation-confirm-card",
        compact ? "mf-card-opening-compact" : "",
        compact && opening.phase !== "loading"
          ? "mf-card-opening-compact mf-card-opening-answered"
          : "",
        compact ? "mf-card-opening-transition" : "",
      ]
        .filter((value) => value !== "")
        .join(" ")}
      bodyClassName={
        compact ? "mf-card-opening-body" : "mf-automation-confirm-body"
      }
      bodyLabel="移除确认正文"
      footerClassName="mf-automation-confirm-footer"
      footer={
        compact ? (
          <button
            type="button"
            className="mf-button mf-button-primary mf-card-opening-dismiss"
            onClick={requestClose}
          >
            关闭
          </button>
        ) : (
          <>
            <button
              ref={cancelRef}
              type="button"
              className="mf-button mf-button-secondary"
              aria-disabled={locked || undefined}
              onClick={requestClose}
            >
              取消
            </button>
            <Button
              type="button"
              aria-disabled={locked || undefined}
              disabled={!locked && !ready}
              onClick={() => void confirmRemoval()}
            >
              确认移除
            </Button>
          </>
        )
      }
    >
      <CardOpeningSurface
        phase={compact ? opening.phase : "ready"}
        shown={opening.shown}
        detail={opening.phase === "failed" ? openingDetail : null}
      >
        {!compact && impact !== null && authority !== null && (
          <>
            <dl className="mf-automation-confirm-summary">
              <div>
                <dt>任务</dt>
                <dd>{impact.definitionName ?? sourceName}</dd>
              </div>
              <div>
                <dt>当前状态</dt>
                <dd>{impact.definitionEnabled ? "启用" : "停用"}</dd>
              </div>
            </dl>
            {references !== null && references > 0 && (
              <StatusBanner variant="error" title="任务仍被其他配置引用">
                <p>请先解除引用，再重新打开确认卡。</p>
              </StatusBanner>
            )}
            {!authority.actions.remove && (
              <StatusBanner variant="error" title="当前身份不能移除任务">
                <p>需要配置管理与配置激活权限。当前没有发送移除命令。</p>
              </StatusBanner>
            )}
          </>
        )}
        {!compact && (
          <AutomationFormMessage
            messageKey={commandError ?? "none"}
            tone="error"
            title="移除未完成"
          >
            {commandError !== null && <p>{commandError}</p>}
          </AutomationFormMessage>
        )}
      </CardOpeningSurface>
    </ModalCardShell>
  );
}
