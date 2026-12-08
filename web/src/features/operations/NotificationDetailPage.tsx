/**
 * V2 Webhook definition card.
 *
 * The card opens over the Notification definition list and reads the bounded
 * definition document: exact published Active identity, deployment-owned secret
 * readiness and the backend-advertised test/copy/enable/disable transports.
 * A signed test is bound to the exact displayed revision identity and version
 * while the configuration digest and the resolved secret remain server-side;
 * exactly one request is sent per explicit action and nothing is retried or
 * activated.
 */

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { useAuthGeneration, useAuthToken } from "../../shared/api/auth-context";
import {
  copyWebhookDefinition,
  fetchNotificationDefinition,
  setWebhookDefinitionEnabled,
  testWebhookDefinition,
  type NotificationDefinitionRead,
} from "../../shared/api/api-client";
import {
  notificationDefinitionQueryKey,
  notificationListQueryKey,
} from "./notification-query";
import type { WebhookDefinitionModel } from "../../entities/operations/notification";
import {
  useNotificationOpening,
  useNotificationReadback,
} from "./notification-opening";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { Button } from "../../shared/ui/Button";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  activeConfigurationSummary,
  notificationEventLabel,
  notificationReasonLabel,
  secretReadinessDetail,
  isUnknownCommandResult,
  unknownCommandMessage,
  unknownTestMessage,
} from "./notification-presentation";
import {
  NotificationCard,
  NotificationDiscardConfirmation,
  useNotificationCardGuard,
} from "./notification-card";

const READ_FAILURE_TITLES: Readonly<Record<string, string>> = {
  forbidden: "当前账号不能读取这个定义",
  unauthorized: "读取需要重新登录",
  unavailable: "通知服务暂时不可用",
  rejected: "定义读取被拒绝",
  malformed: "定义读取结果无法理解",
  not_found: "这个 Webhook 定义已不在当前配置中",
};

/**
 * The one bounded line under this card's failure mark.
 *
 * A read that answered with its own failure document names its real cause; a
 * read that answered with nothing at all names only the fact that it did not
 * finish, so the card never claims that the definition is absent.
 */
function readFailureDetail(
  read: NotificationDefinitionRead | null,
): string | null {
  if (read === null) return "本次读取没有完成";
  return read.ok ? null : READ_FAILURE_TITLES[read.failure.kind];
}

const READ_FAILURE_NEXT_ACTIONS: Readonly<Record<string, string>> = {
  forbidden:
    "保持当前登录；改用有配置读取权限的账号后，从通知清单重新打开这个定义。",
  unauthorized: "通过正式登录恢复会话后，从原入口重新打开这个定义。",
  unavailable: "确认 MediaFlow 服务可用后，从原入口重新打开这个定义。",
  rejected: "这个定义当前不可读；从通知清单重新选择现有定义。",
  malformed: "关闭后从原入口重新打开；服务端可能正在更新。",
  not_found: "关闭卡片，在通知清单里选择仍然存在的定义。",
};

interface KnownOutcome {
  readonly title: string;
  readonly message: string;
}

function readCreatedOutcome(
  state: unknown,
  expectedWebhookId: string,
): KnownOutcome | null {
  if (state === null || typeof state !== "object") return null;
  const value = (state as Record<string, unknown>)["notificationCreateOutcome"];
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record["webhookId"] !== "string" ||
    record["webhookId"] !== expectedWebhookId ||
    typeof record["revisionId"] !== "string" ||
    typeof record["version"] !== "number"
  ) {
    return null;
  }
  return {
    title: "定义已发布",
    message: `Webhook ${record["webhookId"]} 已发布为新的生效配置（版本 ${record["version"]}）。页面正在读取真实生效状态。`,
  };
}

function readActivationOutcome(
  state: unknown,
  expectedWebhookId: string,
): KnownOutcome | null {
  if (state === null || typeof state !== "object") return null;
  const value = (state as Record<string, unknown>)[
    "notificationActivationOutcome"
  ];
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record["webhookId"] !== "string" ||
    record["webhookId"] !== expectedWebhookId ||
    typeof record["revisionId"] !== "string" ||
    typeof record["version"] !== "number"
  ) {
    return null;
  }
  return {
    title: "定义已发布为已生效配置",
    message: `Webhook ${record["webhookId"]} 已发布，版本 ${record["version"]}。页面正在读取真实已生效状态；读取失败时这条命令结果仍然有效。`,
  };
}

/**
 * Keep the last successfully read definition while this card's own re-read
 * fails or while another definition replaces it.
 *
 * The retained document is never presented as current truth: the card labels
 * it stale and offers the same read again. A different authenticated authority
 * drops it, so no content of another account survives a session change.
 */
function useRetainedDefinition(
  value: WebhookDefinitionModel | null,
  generation: number,
): WebhookDefinitionModel | null {
  const [retained, setRetained] = useState<{
    readonly generation: number;
    readonly value: WebhookDefinitionModel | null;
  }>({ generation, value: null });
  const current = retained.generation === generation ? retained.value : null;
  // Adopt a freshly read document during render, which is React's own
  // "adjust state when the input changes" pattern; a failed later read keeps
  // this snapshot instead of erasing a known command result.
  if (
    value !== null &&
    (retained.generation !== generation || retained.value !== value)
  ) {
    setRetained({ generation, value });
  }
  return value ?? current;
}

export function NotificationDetailPage() {
  const { webhookId } = useParams({
    from: "/operations/notifications/webhooks/$webhookId",
  });
  const token = useAuthToken();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{
    readonly context: string;
    readonly message: string;
  } | null>(null);

  // One bounded opening owns this card's first read. It starts with the
  // authenticated route entry exactly as it starts with a list click, so a deep
  // link, a browser Back and a fresh tab share the same 0.5/2/8 second rules.
  const authGeneration = useAuthGeneration();
  const subject = token === null ? "" : `${token.length}:${webhookId}`;
  const opening = useNotificationOpening<NotificationDefinitionRead>({
    subject,
    read: (fetchImpl) =>
      fetchNotificationDefinition(token, webhookId, fetchImpl),
    isFailure: (read) => !read.ok,
  });
  // The already open card re-reads its own subject in place: no entrance is
  // replayed and a known command result survives a failed refresh.
  const readback = useNotificationReadback<NotificationDefinitionRead>({
    subject,
    read: (fetchImpl) =>
      fetchNotificationDefinition(token, webhookId, fetchImpl),
  });
  // Once this opening re-read its subject, only that read decides what the card
  // shows: the opening answer is history, not the current durable definition.
  const currentRead: NotificationDefinitionRead | null = readback.attempted
    ? readback.value
    : opening.value;
  // A re-read that is still in flight has not made the retained document
  // current truth: no command is offered until its own answer arrives.
  const refreshing = readback.attempted && readback.fetching;

  const liveDefinition =
    currentRead !== null && currentRead.ok ? currentRead.model : null;
  const readFailure =
    currentRead !== null && !currentRead.ok ? currentRead.failure : null;
  const definition = useRetainedDefinition(liveDefinition, authGeneration);
  // The retained document is labelled as not current only once this opening's
  // own re-read has actually failed or timed out; while it is still in flight
  // the card says that instead.
  const readDegraded =
    liveDefinition === null && definition !== null && !refreshing;
  // Every command of this card needs a definition that is current now: while
  // its own re-read is in flight or after that re-read failed, the retained
  // document stays visible but its test, copy, enable and disable do not.
  const readUnavailable = readDegraded || refreshing;
  const document = definition?.document ?? null;
  const active = definition?.activeConfiguration ?? null;
  const displayedTestContext =
    active === null ? "" : `active:${active.revisionId}:${active.version}`;

  const testMutation = useMutation({
    mutationFn: (input: {
      context: string;
      expectedRevisionId: string;
      expectedVersion: number;
    }) =>
      testWebhookDefinition(token, {
        webhookId,
        expectedRevisionId: input.expectedRevisionId,
        expectedVersion: input.expectedVersion,
      }),
    retry: false,
    onMutate: () => {
      setError(null);
      setTestResult(null);
    },
    onSuccess: (result, input) => {
      if (result.ok) {
        const model = result.model;
        if (input.context !== displayedTestContext) return;
        setTestResult({
          context: input.context,
          message:
            model.outcome === "success"
              ? `测试成功。${model.message} 下一步：${model.nextAction}`
              : `测试失败。${model.message} 下一步：${model.nextAction}`,
        });
        return;
      }
      if (isUnknownCommandResult(result.status, result.code)) {
        setError(unknownTestMessage());
        return;
      }
      setError(
        result.status === 409
          ? "显示的修订已经过期，因此没有发送测试请求。重新读取定义，再测试当前精确修订。"
          : `测试没有执行（${result.code}）。重新读取当前持久状态后再试；系统没有自动重试。`,
      );
    },
  });

  const definitionMutation = useMutation({
    mutationFn: (input: {
      kind: "copy" | "enable" | "disable";
      expectedVersion: number;
    }) => {
      const revisionId = definition?.activeConfiguration?.revisionId ?? null;
      if (revisionId === null) {
        return Promise.reject(new Error("no published definition"));
      }
      if (input.kind === "copy") {
        return copyWebhookDefinition(token, {
          revisionId,
          webhookId,
          expectedVersion: input.expectedVersion,
        });
      }
      return setWebhookDefinitionEnabled(token, {
        revisionId,
        webhookId,
        expectedVersion: input.expectedVersion,
        enabled: input.kind === "enable",
      });
    },
    retry: false,
    onMutate: () => setError(null),
    onSuccess: (result, input) => {
      // Whatever the command concluded, the card reads its own subject again in
      // place: a settled command result is never proof of the current durable
      // definition, and a refusal is explained against what is durable now.
      readback.read();
      void queryClient.invalidateQueries({
        queryKey: [notificationDefinitionQueryKey],
      });
      void queryClient.invalidateQueries({
        queryKey: [notificationListQueryKey],
      });
      if (result.ok) {
        if (input.kind === "copy") {
          guard.guardNavigation(() =>
            navigate({
              to: "/operations/notifications/webhooks/$webhookId",
              params: { webhookId: result.model.id },
            }),
          );
        }
        return;
      }
      if (isUnknownCommandResult(result.status, result.code)) {
        setError(
          unknownCommandMessage(
            `${input.kind === "copy" ? "复制" : input.kind === "enable" ? "启用" : "停用"}可能已经写入定义`,
          ),
        );
        return;
      }
      if (
        input.kind === "enable" &&
        result.code === "configuration_credential_missing" &&
        result.details?.nextAction
      ) {
        setError(result.details.nextAction);
        return;
      }
      setError(
        result.status === 409
          ? "定义在动作执行前已经变化。重新读取定义后再试；服务端保留了胜出的版本。"
          : `${input.kind === "copy" ? "复制" : input.kind === "enable" ? "启用" : "停用"}动作没有执行（${result.code}）。重新读取当前持久状态后再试；系统没有自动重试。`,
      );
    },
  });

  const busy = testMutation.isPending || definitionMutation.isPending;
  const closeCard = () => {
    void navigate({ to: "/operations/notifications" });
  };
  const guard = useNotificationCardGuard({
    busy,
    dirty: false,
    onClose: closeCard,
    onDiscard: () => setError(null),
    firstFieldId: "notification-detail-close",
    fallbackFocusId: "notification-definitions-background",
    painted: opening.phase !== "reading",
  });

  const knownOutcome =
    readActivationOutcome(location.state, webhookId) ??
    readCreatedOutcome(location.state, webhookId);
  const canEdit = definition?.actions.edit.available ?? false;
  const canCopy = definition?.actions.copy.available ?? false;
  const canEnable = definition?.actions.enable.available ?? false;
  const canDisable = definition?.actions.disable.available ?? false;
  const testContextActive =
    testResult !== null && testResult.context === displayedTestContext;

  return (
    <>
      <NotificationCard
        layerRef={guard.layerRef}
        closing={guard.closing || guard.formExiting}
        hidden={guard.formHidden}
        inert={guard.formInert}
        busy={busy}
        title="查看定义"
        titleId="notification-detail-title"
        accessibleName={`Webhook ${webhookId}`}
        description={null}
        closeDisabled={busy}
        onRequestClose={guard.attemptClose}
        opening={{
          phase:
            knownOutcome !== null &&
            (opening.phase === "failed" || opening.phase === "timeout")
              ? "ready"
              : opening.phase,
          shown: opening.shown,
        }}
        openingDetail={
          opening.phase === "failed" ? readFailureDetail(opening.value) : null
        }
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              id="notification-detail-close"
              disabled={busy}
              onClick={guard.attemptClose}
            >
              关闭
            </Button>
            {canEdit ? (
              <Button
                type="button"
                onClick={() =>
                  guard.guardNavigation(() =>
                    navigate({
                      to: "/operations/notifications/editor/$webhookId",
                      params: { webhookId },
                    }),
                  )
                }
              >
                编辑定义
              </Button>
            ) : (
              <Button
                type="button"
                variant="secondary"
                disabled
                title={
                  definition?.actions.edit.reason ?? "当前没有可编辑的定义"
                }
              >
                编辑定义（不可用）
              </Button>
            )}
          </>
        }
      >
        {knownOutcome !== null && (
          <div className="mf-notification-attention">
            <StatusBanner variant="success" title={knownOutcome.title}>
              <p>{knownOutcome.message}</p>
            </StatusBanner>
          </div>
        )}
        {knownOutcome !== null && definition === null && (
          <div className="mf-notification-card-status">
            <StatusBanner variant="warning" title="定义的后续读取没有完成">
              <p>
                上面这条命令结果仍然有效。关闭卡片后从原入口重新打开即可读取当前定义，不会重发命令。
              </p>
            </StatusBanner>
          </div>
        )}
        {knownOutcome !== null && readFailure !== null && (
          <div className="mf-notification-card-status">
            <StatusBanner variant="warning" title="命令结果有效，定义暂不可读">
              <p>{READ_FAILURE_NEXT_ACTIONS[readFailure.kind]}</p>
            </StatusBanner>
          </div>
        )}
        {readFailure !== null && definition === null && (
          <div className="mf-notification-card-status">
            <StatusBanner
              variant={readFailure.kind === "forbidden" ? "warning" : "error"}
              title={READ_FAILURE_TITLES[readFailure.kind]}
            >
              <p>{READ_FAILURE_NEXT_ACTIONS[readFailure.kind]}</p>
            </StatusBanner>
          </div>
        )}
        {definition !== null && document !== null && (
          <ScrollRegion className="mf-notification-card-scroll" axis="y">
            {readDegraded && (
              <StatusBanner variant="warning" title="最新读取失败">
                <p>
                  显示的是上次成功读取的定义，不是当前状态。已知测试或命令结果仍然有效；
                  恢复读取后再执行新的测试或修改。
                </p>
                <p>
                  就地重新读取只会发出一次
                  GET，不会写入任何配置；也可以关闭卡片后从原入口重新打开。
                </p>
                <div className="mf-notification-read-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy || readback.fetching}
                    onClick={readback.read}
                  >
                    {readback.fetching ? "正在读取…" : "重新读取定义"}
                  </Button>
                </div>
              </StatusBanner>
            )}
            {refreshing && (
              <StatusBanner variant="info" title="正在读取最新定义">
                <p>
                  读取返回前，下面显示的是上次读取的定义；在这段时间内不会执行测试或修改。
                </p>
              </StatusBanner>
            )}
            <div className="mf-notification-identity">
              <div className="mf-notification-identity-head">
                <strong>{document.id}</strong>
                <span
                  className={
                    document.enabled
                      ? "mf-notification-badge mf-notification-badge-active"
                      : "mf-notification-badge"
                  }
                >
                  {document.enabled ? "已启用" : "已停用"}
                </span>
                {!document.structuralValid && (
                  <span className="mf-notification-badge mf-notification-badge-danger">
                    定义无效
                  </span>
                )}
              </div>
            </div>

            {!document.structuralValid && document.validationError !== null && (
              <StatusBanner variant="error" title="定义无效">
                <p>{document.validationError}</p>
              </StatusBanner>
            )}

            <dl className="mf-notification-facts">
              <dt>HTTPS 接收地址</dt>
              <dd className="mf-notification-endpoint">{document.url}</dd>
              <dt>订阅事件</dt>
              <dd>
                <span className="mf-notification-events">
                  {document.events.map((event) => (
                    <span className="mf-notification-event" key={event}>
                      {notificationEventLabel(event)}
                    </span>
                  ))}
                </span>
              </dd>
              <dt>请求超时</dt>
              <dd>{document.timeoutSeconds} 秒</dd>
              <dt>最大尝试次数</dt>
              <dd>{document.maxAttempts} 次</dd>
              <dt>重试间隔</dt>
              <dd>
                {document.baseRetrySeconds}–{document.maxRetrySeconds} 秒
              </dd>
            </dl>

            <details className="mf-notification-diagnostics">
              <summary>诊断信息</summary>
              <dl>
                <dt>Webhook 标识</dt>
                <dd>{document.id}</dd>
                <dt>密钥环境变量</dt>
                <dd>{document.secretEnv}</dd>
                <dt>密钥引用状态</dt>
                <dd>{secretReadinessDetail(document.secretReadiness)}</dd>
                <dt>事件标识</dt>
                <dd>{document.events.join(", ")}</dd>
                <dt>已生效修订</dt>
                <dd>
                  {activeConfigurationSummary(definition.activeConfiguration)}
                </dd>
                <dt>发布方式</dt>
                <dd>直接校验并发布为生效配置</dd>
              </dl>
              <div className="mf-notification-diagnostics-actions">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy || readback.fetching}
                  onClick={readback.read}
                >
                  {readback.fetching ? "正在读取…" : "读取最新定义"}
                </Button>
              </div>
            </details>

            <section className="mf-notification-form-section">
              <h3>发送一次签名测试</h3>
              <p className="mf-notification-field-help">
                {definition.actions.test.available
                  ? "会向接收端发送一次带签名的 HTTPS 请求，绑定当前精确修订。不会创建投递、不会发布配置，也不会自动重试。"
                  : `测试不可用：${notificationReasonLabel(
                      definition.actions.test.reason,
                      "服务端未提供测试动作。",
                    )}`}
              </p>
              {definition.actions.test.available && (
                <div className="mf-notification-actions">
                  <Button
                    type="button"
                    disabled={busy || readUnavailable}
                    onClick={() => {
                      const revisionId = active?.revisionId ?? null;
                      const version = active?.version ?? null;
                      if (revisionId !== null && version !== null) {
                        testMutation.mutate({
                          context: displayedTestContext,
                          expectedRevisionId: revisionId,
                          expectedVersion: version,
                        });
                      }
                    }}
                  >
                    {testMutation.isPending
                      ? "正在发送签名测试…"
                      : "发送签名测试"}
                  </Button>
                </div>
              )}
              {testContextActive && (
                <StatusBanner variant="info" title="签名测试结果">
                  <p>{testResult.message}</p>
                  <p>
                    这是对发送时精确修订的测试结论；定义或版本变化后需要重新测试。
                  </p>
                </StatusBanner>
              )}
            </section>

            <section className="mf-notification-form-section">
              <h3>定义内动作</h3>
              <p className="mf-notification-field-help">
                复制、启用和停用会直接校验并发布为新的生效配置快照；失败时当前
                Active 保持不变。
              </p>
              <div className="mf-notification-actions">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={!canCopy || busy || readUnavailable}
                  title={notificationReasonLabel(
                    definition.actions.copy.reason,
                    "当前不能复制定义",
                  )}
                  onClick={() => {
                    if (
                      active?.version !== null &&
                      active?.version !== undefined
                    ) {
                      definitionMutation.mutate({
                        kind: "copy",
                        expectedVersion: active.version,
                      });
                    }
                  }}
                >
                  {definitionMutation.isPending ? "正在执行…" : "复制定义"}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={!canEnable || busy || readUnavailable}
                  title={notificationReasonLabel(
                    definition.actions.enable.reason,
                    "当前不能启用定义",
                  )}
                  onClick={() => {
                    if (
                      active?.version !== null &&
                      active?.version !== undefined
                    ) {
                      definitionMutation.mutate({
                        kind: "enable",
                        expectedVersion: active.version,
                      });
                    }
                  }}
                >
                  启用定义
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={!canDisable || busy || readUnavailable}
                  title={notificationReasonLabel(
                    definition.actions.disable.reason,
                    "当前不能停用定义",
                  )}
                  onClick={() => {
                    if (
                      active?.version !== null &&
                      active?.version !== undefined
                    ) {
                      definitionMutation.mutate({
                        kind: "disable",
                        expectedVersion: active.version,
                      });
                    }
                  }}
                >
                  停用定义
                </Button>
              </div>
            </section>

            {error !== null && (
              <StatusBanner variant="error" title="动作没有完成">
                <p>{error}</p>
              </StatusBanner>
            )}
          </ScrollRegion>
        )}
      </NotificationCard>
      <NotificationDiscardConfirmation guard={guard} />
    </>
  );
}
