import { useEffect, useId, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthToken } from "../../shared/api/auth-context";
import { authStore } from "../../shared/api/auth-store";
import {
  fetchAutomationFormAuthority,
  fetchAutomationRemovalImpact,
  fetchAutomationRemovalIntent,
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
}: {
  readonly sourceId: string;
  readonly sourceName: string;
  readonly onClose: () => void;
  readonly onRemoved: (
    definitionId: string,
    name: string | null,
    meta: RemovalOutcomeMeta,
  ) => void;
}) {
  const token = useAuthToken();
  const queryClient = useQueryClient();
  const principalIdentity = usePrincipalIdentity();
  const principalId = principalIdentity.resolved
    ? principalIdentity.principalId
    : null;
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [checking, setChecking] = useState(false);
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
  const requestClose = () => {
    if (submittingRef.current) return;
    exit.beginClose(onClose);
  };
  const layer = useModalLayer({
    onEscape: requestClose,
    escapeDisabled: () => submittingRef.current,
    fallbackFocusId: `automation-remove-entry-${sourceId}`,
    fallbackFocus: () =>
      document.getElementById("automation-search") ??
      document.getElementById("automation-create-entry"),
  });

  const impactQuery = useQuery({
    queryKey: ["operations.automation-removal-impact", sourceId],
    queryFn: () => fetchAutomationRemovalImpact(token, sourceId),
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
  const impact =
    impactQuery.data !== undefined && impactQuery.data.ok
      ? impactQuery.data.model
      : null;
  const authority =
    authorityQuery.data !== undefined && authorityQuery.data.ok
      ? authorityQuery.data.model
      : null;
  const failed =
    (impactQuery.data !== undefined && !impactQuery.data.ok) ||
    (authorityQuery.data !== undefined && !authorityQuery.data.ok) ||
    impactQuery.isError ||
    authorityQuery.isError;
  const activeMismatch =
    impact !== null && authority !== null && !sameActive(impact, authority);
  const ready =
    impact !== null &&
    authority !== null &&
    principalIdentity.resolved &&
    !activeMismatch &&
    impact.referenceTotal === 0 &&
    authority.actions.remove &&
    pending === null;

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  async function confirmRemoval() {
    if (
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
    setPending(begin.intent);
    const generation = authStore.getGeneration();
    try {
      const result = await removeAutomationDefinitionFocused(token, {
        definitionId: impact.definitionId,
        authority: {
          expectedRevisionId: begin.intent.authority.revisionId,
          expectedVersion: begin.intent.authority.version,
          expectedDigest: begin.intent.authority.digest,
        },
        requestId: begin.intent.requestId,
      });
      if (authStore.getGeneration() !== generation) return;
      if (!result.ok) {
        const unknown =
          result.status === 0 ||
          result.status >= 500 ||
          result.code === "malformed_response";
        if (unknown) {
          setPending(
            readRemovalSession(principalId).pending.find(
              (item) => item.sourceId === sourceId,
            ) ?? begin.intent,
          );
          setCommandError(
            "移除响应没有送达或无法解读，结果未知。系统不会重发；请先核对这次移除。",
          );
          return;
        }
        clearRemovalIntent(principalId, sourceId);
        setPending(null);
        setCommandError(
          result.status === 403
            ? "当前身份没有移除权限，本次移除未提交。"
            : result.status === 409 ||
                result.code === "active_changed" ||
                result.code === "configuration_version_conflict"
              ? "当前配置已被其他操作更新。请重新读取影响后再决定。"
              : "移除没有生效；当前任务仍按最后一次已发布状态保留。",
        );
        if (
          result.status === 409 ||
          result.code === "active_changed" ||
          result.code === "configuration_version_conflict"
        ) {
          void queryClient.invalidateQueries({
            queryKey: ["operations.automation-removal-impact", sourceId],
          });
          void queryClient.invalidateQueries({
            queryKey: ["operations.automation-lifecycle-authority"],
          });
        }
        return;
      }
      clearRemovalIntent(principalId, sourceId);
      setPending(null);
      onRemoved(impact.definitionId, impact.definitionName, {
        reconciled: false,
        currentDefinitionState: "absent",
      });
    } catch {
      if (authStore.getGeneration() !== generation) return;
      setPending(begin.intent);
      setCommandError(
        "移除响应没有送达，结果未知。系统不会重发；请先核对这次移除。",
      );
    } finally {
      if (authStore.getGeneration() === generation) {
        submittingRef.current = false;
        setSubmitting(false);
      }
    }
  }

  async function reconcileRemoval() {
    if (pending === null || checking) return;
    if (principalId === null || token === null) {
      setCommandError("当前登录身份不可用，暂时无法核对这次移除。");
      return;
    }
    setChecking(true);
    setCommandError(null);
    const generation = authStore.getGeneration();
    try {
      const params = new URLSearchParams();
      params.set("expectedRevisionId", pending.authority.revisionId);
      params.set("expectedVersion", String(pending.authority.version));
      params.set("expectedDigest", pending.authority.digest);
      if (pending.requestId !== null) {
        params.set("requestId", pending.requestId);
      }
      const result = await fetchAutomationRemovalIntent(
        token,
        pending.sourceId,
        fetch,
        `?${params.toString()}`,
      );
      if (authStore.getGeneration() !== generation) return;
      if (result.ok && result.model.committed) {
        clearRemovalIntent(principalId, pending.sourceId);
        setPending(null);
        onRemoved(pending.sourceId, pending.sourceName, {
          reconciled: true,
          currentDefinitionState: result.model.currentDefinitionState,
        });
        return;
      }
      if (
        result.ok &&
        !result.model.committed &&
        result.model.evidenceComplete &&
        result.model.observedCommands === 0
      ) {
        setCommandError(
          "本次核对还没有看到原移除记录，但请求可能仍在处理；请保留核对入口，稍后再次核对，不要重复提交。",
        );
        return;
      }
      setCommandError(
        result.ok && result.model.evidenceComplete
          ? "持久证据没有证明这次移除已发布；请保留原对象并重新读取当前状态。"
          : "移除结果仍无法确认。请稍后再次核对，不要重复提交移除。",
      );
    } catch {
      if (authStore.getGeneration() !== generation) return;
      setCommandError("暂时无法核对这次移除；任务可能已移除，请不要重复提交。");
    } finally {
      if (authStore.getGeneration() === generation) setChecking(false);
    }
  }

  const references = impact?.referenceTotal ?? null;
  const identityUnavailable =
    !principalIdentity.resolved && principalIdentity.reason === "unavailable";
  return (
    <ModalCardShell
      layerRef={layer.layerRef}
      closing={exit.closing}
      busy={submitting || checking}
      title="移除自动化任务"
      titleId={titleId}
      description="移除后停止后续定时运行；已完成文件操作、执行记录与审计保留。"
      closeLabel="关闭移除确认"
      closeDisabled={submitting}
      onRequestClose={requestClose}
      role="alertdialog"
      size="detail"
      cardClassName="mf-automation-confirm-card"
      bodyClassName="mf-automation-confirm-body"
      bodyLabel="移除确认正文"
      footerClassName="mf-automation-confirm-footer"
      footer={
        pending !== null ? (
          <>
            <button
              ref={cancelRef}
              type="button"
              className="mf-button mf-button-secondary"
              onClick={requestClose}
            >
              关闭
            </button>
            <Button
              type="button"
              variant="primary"
              disabled={checking}
              onClick={() => void reconcileRemoval()}
            >
              {checking ? "正在核对…" : "核对这次移除"}
            </Button>
          </>
        ) : (
          <>
            <button
              ref={cancelRef}
              type="button"
              className="mf-button mf-button-secondary"
              disabled={submitting}
              onClick={requestClose}
            >
              取消
            </button>
            <Button
              type="button"
              disabled={!ready || submitting}
              onClick={() => void confirmRemoval()}
            >
              {submitting ? "正在移除…" : "确认移除"}
            </Button>
          </>
        )
      }
    >
      {pending !== null ? (
        <StatusBanner variant="info" title="移除结果待核对">
          <p>
            这次移除可能已经发布。核对只读取原提交的持久证据，不会再次发送删除。
          </p>
          {commandError !== null && <p>{commandError}</p>}
        </StatusBanner>
      ) : (
        <>
          {(impactQuery.isPending || authorityQuery.isPending) && (
            <p role="status">正在读取引用影响、当前配置和移除权限…</p>
          )}
          {failed && (
            <StatusBanner variant="error" title="暂不能核对移除影响">
              <p>
                影响或权限读取失败，本次没有提供可执行移除。恢复读取后再决定。
              </p>
              <div className="mf-actions">
                <Button
                  type="button"
                  onClick={() => {
                    void impactQuery.refetch();
                    void authorityQuery.refetch();
                  }}
                >
                  重新读取
                </Button>
              </div>
            </StatusBanner>
          )}
          {activeMismatch && (
            <StatusBanner variant="error" title="影响证据已过期">
              <p>引用影响与移除权限来自不同配置版本。请重新读取后再决定。</p>
              <div className="mf-actions">
                <Button
                  type="button"
                  onClick={() => {
                    void impactQuery.refetch();
                    void authorityQuery.refetch();
                  }}
                >
                  重新读取
                </Button>
              </div>
            </StatusBanner>
          )}
          {identityUnavailable && (
            <StatusBanner variant="error" title="当前身份不可用">
              <p>
                无法确认提交归属，当前没有可执行的移除。重新连接后再核对影响。
              </p>
            </StatusBanner>
          )}
          {impact !== null && authority !== null && !activeMismatch && (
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
                <div>
                  <dt>配置引用</dt>
                  <dd>{references} 个</dd>
                </div>
                <div>
                  <dt>移除权限</dt>
                  <dd>{authority.actions.remove ? "可用" : "不可用"}</dd>
                </div>
              </dl>
              {references !== null && references > 0 && (
                <StatusBanner variant="error" title="任务仍被其他配置引用">
                  <p>请先移除这些引用，再重新打开本卡；当前不能移除。</p>
                </StatusBanner>
              )}
              {!authority.actions.remove && (
                <StatusBanner variant="error" title="当前身份不能移除任务">
                  <p>需要配置管理与配置激活权限。当前没有发送移除命令。</p>
                </StatusBanner>
              )}
            </>
          )}
          {commandError !== null && (
            <div className="mf-automation-create-alert" role="alert">
              <strong>移除未完成</strong>
              <p>{commandError}</p>
            </div>
          )}
        </>
      )}
    </ModalCardShell>
  );
}
