import { useEffect, useId, useRef, useState } from "react";
import { useSilentOpeningEscape } from "../../../shared/ui/opening-escape";
import { useQuery } from "@tanstack/react-query";
import { AutomationFormMessage } from "./automation-form-message";
import { useAuthToken } from "../../../shared/api/auth-context";
import {
  automationRejectionResult,
  fetchAutomationFormAuthority,
  fetchAutomationRemovalImpact,
  removeAutomationDefinitionFocused,
} from "../../../shared/api/automation-api";
import type { ApiMutationResult as AutomationMutationResult } from "../../../shared/api/api-mutation";
import type {
  AutomationDefinitionFormAuthorityModel,
  AutomationRemovalImpactModel,
} from "../../../entities/operations/automation-lifecycle";
import { Button } from "../../../shared/ui/Button";
import {
  ModalCardShell,
  useModalCardExit,
  WORKSPACE_CARD_EXIT_MS,
  useModalLayer,
} from "../../../shared/ui/modal-card";
import { StatusBanner } from "../../../shared/ui/StatusBanner";
import { useNotificationFormSignIn } from "../../../shared/auth/form-sign-in";
import { usePrincipalIdentity } from "../principal-identity-query";
import {
  beginRemovalIntent,
  clearRemovalIntent,
} from "./automation-removal-session";
import { CardOpeningSurface } from "../../../shared/ui/CardOpening";
import { readOpeningCard } from "../../../shared/ui/card-opening-read";
import {
  automationOpeningFailureDetail,
  automationOpeningUnauthorized,
  useAutomationQueryOpening,
  useAutomationUnauthorizedRecovery,
} from "./automation-opening";
import {
  COMMAND_TIMEOUT_MESSAGE,
  readAutomationRemoval,
  startAutomationLifecycleSubmission,
} from "./automation-receipt";
import type { CommandSubmission } from "../../../shared/ui/command-submission";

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

/** The exact service refusal this removal's own answer or evidence proved. */
function objectAlreadyRemoved(
  result: AutomationMutationResult<unknown>,
): boolean {
  return (
    !result.ok &&
    result.status === 404 &&
    result.code === "automation_definition_not_found"
  );
}

function removalReadsCurrent(
  result: AutomationMutationResult<unknown>,
): boolean {
  if (result.ok) return false;
  if (objectAlreadyRemoved(result)) return true;
  return (
    result.status === 409 &&
    (result.code === "configuration_version_conflict" ||
      result.code === "active_changed")
  );
}

function removalRefusal(
  result: AutomationMutationResult<unknown>,
): { readonly message: string; readonly sessionExpired: boolean } | null {
  if (result.ok) return null;
  const { status, code, details } = result;
  if (status === 401)
    return {
      message: "未移除：登录已过期。请重新登录。本次未执行。",
      sessionExpired: true,
    };
  if (status === 404 && code === "automation_definition_not_found")
    return {
      message: "未移除：对象已被其他操作移除。请刷新清单后重新选择。",
      sessionExpired: false,
    };
  if (
    status === 409 &&
    (code === "configuration_version_conflict" || code === "active_changed")
  )
    return {
      message: "未移除：配置已更新。请刷新清单后重新确认。",
      sessionExpired: false,
    };
  if (status === 422 && code === "automation_definition_validation_failed")
    return {
      message: "未移除：配置校验未通过。请修正配置后再试。",
      sessionExpired: false,
    };
  if (details?.durableState === "active_preserved") {
    if (code === "automation_definition_persistence_failed")
      return {
        message: "未移除：配置写入失败，本次未发布。请检查配置存储后再操作。",
        sessionExpired: false,
      };
    if (code === "automation_definition_removal_not_published")
      return {
        message:
          "未移除：新配置无法切换生效。原配置仍在使用。请检查服务状态，恢复后再试。",
        sessionExpired: false,
      };
  }
  if (
    status === 503 &&
    code === "configuration_unavailable" &&
    details?.sideEffects === "none" &&
    details.retrySafe === true &&
    (details.durableState === "managed_active_unavailable" ||
      details.durableState === "no_active_configuration")
  )
    return {
      message:
        "未移除：生效配置不可用。请先在系统设置恢复生效配置，再重新读取。",
      sessionExpired: false,
    };
  return null;
}

export function AutomationRemovalDialog({
  sourceId,
  sourceName,
  onClose,
  onRemoved,
  onRemovedElsewhere,
  onRemovedPresent,
  onConfirmed,
  onFeedback,
}: {
  readonly sourceId: string;
  readonly sourceName: string;
  readonly onClose: () => void;
  /** This removal needs its current list read now. */
  readonly onConfirmed?: (target: "same" | "continuation") => void;
  /** The target is already gone; finish the handoff on the current list. */
  readonly onRemovedElsewhere?: () => void;
  /** The target still exists with a newer configuration; keep its row focused. */
  readonly onRemovedPresent?: () => void;
  readonly onFeedback?: (message: string, tone?: "error" | "warning") => void;
  readonly onRemoved: (
    definitionId: string,
    name: string | null,
    meta: RemovalOutcomeMeta,
  ) => void;
}) {
  const token = useAuthToken();
  const returnToSignIn = useNotificationFormSignIn({
    path: "/operations/automation",
  });
  const principalIdentity = usePrincipalIdentity();
  const principalId = principalIdentity.resolved
    ? principalIdentity.principalId
    : null;
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const submittingRef = useRef(false);
  const submissionRef = useRef<CommandSubmission | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [progressShown, setProgressShown] = useState(false);

  const [commandError, setCommandError] = useState<string | null>(null);
  const handoffAfterExitRef = useRef(false);

  const exit = useModalCardExit(WORKSPACE_CARD_EXIT_MS);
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
    authority.actions.remove;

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
  const queryErrors = [
    impactQuery.error,
    impactQuery.data,
    authorityQuery.error,
    authorityQuery.data,
  ];
  const unauthorized = automationOpeningUnauthorized(queryErrors);
  useAutomationUnauthorizedRecovery(queryErrors);
  const opening = useAutomationQueryOpening({
    subject: `automation:remove:${sourceId}`,
    ready: opened,
    failed: openError,
    unauthorized,
  });
  useSilentOpeningEscape(opening.phase, () => {
    opening.cancel();
    onClose();
  });
  const openingDetail = automationOpeningFailureDetail(queryErrors);
  const cardReady = opening.phase !== "reading";
  const compact = opening.phase !== "ready";
  const layer = useModalLayer({
    active: cardReady,
    scrollLock: cardReady,
    onEscape: requestClose,
    escapeDisabled: () => locked,
    fallbackFocusId: `automation-remove-entry-${sourceId}`,
    fallbackFocus: () =>
      handoffAfterExitRef.current
        ? null
        : document.getElementById("automation-create-entry"),
  });

  useEffect(() => {
    if (!cardReady) return;
    layer.layerRef.current
      ?.querySelector<HTMLElement>(".mf-modal-close")
      ?.focus({ preventScroll: true });
  }, [cardReady, layer.layerRef]);

  useEffect(
    () => () => {
      submissionRef.current?.stop();
      submissionRef.current = null;
    },
    [],
  );

  function release() {
    submittingRef.current = false;
    setSubmitting(false);
    setProgressShown(false);
  }

  function settleRefusal(
    result: AutomationMutationResult<unknown>,
    finishAfterExit: (then: () => void) => void,
  ) {
    const refusal = removalRefusal(result);
    if (refusal === null) {
      release();
      setCommandError(
        result.status === 403
          ? "当前身份没有移除权限，本次移除未提交。"
          : "任务未移除，请刷新列表后重试。",
      );
      return;
    }
    if (refusal.sessionExpired) {
      release();
      returnToSignIn();
      return;
    }
    const alreadyRemoved = objectAlreadyRemoved(result);
    const configurationUpdated =
      !result.ok &&
      result.status === 409 &&
      (result.code === "configuration_version_conflict" ||
        result.code === "active_changed");
    finishAfterExit(() => {
      onFeedback?.(refusal.message, "error");
      if (alreadyRemoved) onRemovedElsewhere?.();
      else if (configurationUpdated) onRemovedPresent?.();
      else onClose();
    });
  }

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
            : "当前移除身份或配置版本不可用，本次移除未提交。",
      );
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setProgressShown(false);
    setCommandError(null);
    const submitted = begin.intent;
    const name = impact.definitionName ?? sourceName;
    submissionRef.current = startAutomationLifecycleSubmission({
      send: () =>
        removeAutomationDefinitionFocused(token, {
          definitionId: impact.definitionId,
          authority: {
            expectedRevisionId: submitted.authority.revisionId,
            expectedVersion: submitted.authority.version,
            expectedDigest: submitted.authority.digest,
          },
          requestId: submitted.requestId,
        }),
      verify: (signal) => readAutomationRemoval(token, submitted, signal),
      onConfirmed: (settlement) => {
        if (settlement.kind === "reply") {
          if (settlement.result.ok || removalReadsCurrent(settlement.result))
            onConfirmed?.(
              settlement.result.ok || objectAlreadyRemoved(settlement.result)
                ? "continuation"
                : "same",
            );
          return;
        }
        const { proof } = settlement;
        if (proof.committed && proof.rejection === null) {
          onConfirmed?.("continuation");
          return;
        }
        if (proof.rejection !== null) {
          const result = automationRejectionResult(proof.rejection);
          if (removalReadsCurrent(result))
            onConfirmed?.(
              objectAlreadyRemoved(result) ? "continuation" : "same",
            );
        }
      },
      onProgress: () => setProgressShown(true),
      onOutcome: (outcome) => {
        submissionRef.current = null;
        if (outcome.kind === "abandoned") {
          release();
          return;
        }
        clearRemovalIntent(principalId, sourceId);
        const finishAfterExit = (then: () => void) => {
          exit.beginClose(() => {
            release();
            then();
          });
        };
        if (outcome.kind === "timeout") {
          finishAfterExit(() => {
            onFeedback?.(COMMAND_TIMEOUT_MESSAGE, "warning");
            onClose();
          });
          return;
        }
        if (outcome.kind === "verified") {
          const { proof } = outcome;
          if (proof.rejection !== null) {
            settleRefusal(
              automationRejectionResult(proof.rejection),
              finishAfterExit,
            );
            return;
          }
          handoffAfterExitRef.current = true;
          finishAfterExit(() => {
            onFeedback?.(
              proof.currentDefinitionState === "absent"
                ? `已核对：已移除「${name}」。`
                : "已核对：任务曾移除，当前状态已变化，请刷新查看。",
            );
            onRemoved(impact.definitionId, impact.definitionName, {
              reconciled: true,
              currentDefinitionState: proof.currentDefinitionState,
            });
          });
          return;
        }
        const { result } = outcome;
        if (!result.ok) {
          settleRefusal(result, finishAfterExit);
          return;
        }
        handoffAfterExitRef.current = true;
        finishAfterExit(() => {
          onFeedback?.(`已移除「${name}」。`);
          onRemoved(impact.definitionId, impact.definitionName, {
            reconciled: false,
            currentDefinitionState: "absent",
          });
        });
      },
    });
  }

  const references = impact?.referenceTotal ?? null;
  if (
    opening.phase === "reading" ||
    (opening.phase === "failed" && unauthorized)
  )
    return null;
  return (
    <ModalCardShell
      workspaceExit
      layerRef={layer.layerRef}
      closing={exit.closing}
      busy={submitting || opening.phase === "loading"}
      title={
        compact && opening.phase !== "loading" ? "读取失败" : "移除自动化任务"
      }
      titleId={titleId}
      description={impact?.definitionName ?? sourceName}
      closeLabel="关闭移除确认"
      closeDisabled={locked && !compact}
      keepCloseStyle
      onRequestClose={requestClose}
      role={compact ? "dialog" : "alertdialog"}
      size="detail"
      cardClassName={[
        "mf-automation-confirm-card",
        "mf-automation-removal-confirm",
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
              variant="danger"
              className="mf-automation-removal-submit"
              aria-disabled={locked || undefined}
              disabled={!locked && !ready}
              progress={{
                shown: progressShown,
                label: "正在移除",
                idleLabel: "确认移除",
              }}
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
            <p className="mf-automation-removal-summary">
              移除后停止后续定时运行；已完成文件操作、执行记录与审计保留。
            </p>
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
