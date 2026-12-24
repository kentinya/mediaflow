import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { UseQueryResult } from "@tanstack/react-query";
import { Button } from "../../shared/ui/Button";
import {
  ModalCardShell,
  useModalCardExit,
  useModalLayer,
} from "../../shared/ui/modal-card";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { useWorkspaceSwitchWait } from "../../shared/ui/use-workspace-tab-switch";
import { WorkspaceTabWait } from "../../shared/ui/workspace-tab-wait";
import {
  ApiTokensApiError,
  ApiTokensUnknownOutcomeError,
  issueApiToken,
  revokeApiToken,
  type ApiTokenScope,
  type ApiTokenSummary,
  type ApiTokenStatus,
  type IssuedApiToken,
} from "../../shared/api/api-tokens-api";
import {
  useAuthorizedReadAuthorityRecovery,
  useRejectedAuthorityEntry,
} from "../../shared/auth/AuthorizedReadBoundary";
import {
  AutomationSuccessToast,
  type AutomationSuccessToastModel,
} from "../operations/automation/AutomationSuccessToast";
import "./api-token-issue.css";
import "./api-token-list.css";

const DEFAULT_SCOPE: ApiTokenScope = "read_only";
const DEFAULT_DAYS = 90;

const SCOPE_LABELS: Readonly<Record<ApiTokenScope, string>> = {
  read_only: "只读",
  admin: "管理员",
};

const STATUS_LABELS: Readonly<Record<ApiTokenStatus, string>> = {
  active: "有效",
  expired: "已过期",
  revoked: "已吊销",
};

interface Notice {
  readonly tone: "success" | "error" | "warning" | "info";
  readonly title: string;
  readonly text: string;
}

type Busy = { readonly kind: "issue" } | { readonly kind: "revoke" };

function timeLabel(value: string | null): string {
  if (value === null) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? value
    : parsed.toLocaleString("zh-CN");
}

function validateName(value: string): string | null {
  if (value.includes("\t")) return "令牌名称不能包含制表符，请重新输入。";
  if (
    Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  ) {
    return "令牌名称不能包含控制字符，请重新输入。";
  }
  const length = Array.from(value.trim()).length;
  if (length === 0) return "填写脚本或集成名称。";
  if (length > 64) return "名称最多 64 个字符。";
  return null;
}

function reconciledNotice(action: "签发" | "吊销"): Notice {
  return {
    tone: "error",
    title: `${action}结果待核实`,
    text:
      action === "签发"
        ? "列表已重新读取。请按名称和签发时间找到对应记录；无法取得明文的令牌请先吊销，再重新签发一枚给脚本使用。"
        : "列表已重新读取，请核对令牌状态；仍显示有效时再执行一次吊销。",
  };
}

function failureNotice(
  error: unknown,
  action: "读取" | "签发" | "吊销",
  listReconciled: boolean | null = null,
): Notice {
  if (error instanceof ApiTokensUnknownOutcomeError) {
    const reread =
      action === "签发"
        ? listReconciled === true
          ? "列表已按最新持久状态重新读取。请按名称和签发时间找到对应记录；无法取得明文的令牌请先吊销，再重新签发一枚给脚本使用。"
          : "随后重新读取列表也没有成功，核对仍未完成。连接恢复后请重新读取列表，按名称和签发时间找到记录；无法取得明文的令牌先吊销，再重新签发。"
        : listReconciled === true
          ? "列表已按最新持久状态重新读取，请核对令牌状态；仍显示有效时再执行一次吊销。"
          : "随后重新读取列表也没有成功，核对仍未完成。连接恢复后请重新读取列表，确认令牌状态；仍显示有效时再执行一次吊销。";
    return {
      tone: "error",
      title: `${action}结果待核实`,
      text: `${action === "签发" ? "本次签发没有收到可确认的回包。" : "本次吊销没有收到可确认的回包。"}系统不会自动重试；${reread}`,
    };
  }
  if (error instanceof ApiTokensApiError) {
    if (error.category === "unauthorized") {
      return {
        tone: "error",
        title: `${action}需要重新登录`,
        text: "当前管理员会话已失效；重新登录后回到本页核对令牌列表。",
      };
    }
    if (error.category === "forbidden") {
      return {
        tone: "error",
        title: `${action}未获允许`,
        text: "API 令牌管理只对管理员网页会话开放；脚本令牌不能管理令牌。",
      };
    }
    if (action === "签发" && error.code === "invalid_request") {
      return {
        tone: "error",
        title: "API 令牌签发失败",
        text: "没有创建令牌。请核对名称、权限和有效期后再签发。",
      };
    }
    return {
      tone: "error",
      title: `API 令牌${action}失败`,
      text:
        error.nextAction ??
        error.durableState ??
        "后端拒绝了本次请求；列表保持最近一次成功读取的内容。",
    };
  }
  return {
    tone: "error",
    title: `API 令牌${action}失败`,
    text: "没有收到可确认的结果；系统不会自动重试。请刷新列表核对当前状态。",
  };
}

function TokenRow({
  item,
  disabled,
  onAskRevoke,
}: {
  readonly item: ApiTokenSummary;
  readonly disabled: boolean;
  readonly onAskRevoke: () => void;
}) {
  return (
    <tr>
      <th scope="row" className="mf-token-identity">
        <strong>{item.name}</strong>
        <small>{item.tokenId.slice(0, 8)}</small>
      </th>
      <td>{SCOPE_LABELS[item.scope]}</td>
      <td>
        <span
          className={`mf-settings-badge mf-token-status mf-settings-badge-${item.status}`}
          aria-label={`令牌状态 ${STATUS_LABELS[item.status]}`}
        >
          {STATUS_LABELS[item.status]}
        </span>
      </td>
      <td className="mf-token-dates">
        <span>{timeLabel(item.expiresAt)}</span>
        <small>签发 {timeLabel(item.createdAt)}</small>
      </td>
      <td className="mf-token-last-used">{timeLabel(item.lastUsedAt)}</td>
      <td className="mf-token-row-action">
        {item.status === "revoked" ? (
          <span className="mf-dashboard-meta">{timeLabel(item.revokedAt)}</span>
        ) : (
          <button
            id={`api-token-revoke-${item.tokenId}`}
            type="button"
            className="mf-token-action"
            aria-label={`吊销令牌 ${item.name}`}
            disabled={disabled}
            onClick={onAskRevoke}
          >
            吊销
          </button>
        )}
      </td>
    </tr>
  );
}

function RevokeTokenCard({
  item,
  busy,
  closing,
  onCancel,
  onConfirm,
}: {
  readonly item: ApiTokenSummary;
  readonly busy: boolean;
  readonly closing: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const locked = busy || closing;
  const { layerRef } = useModalLayer({
    onEscape: onCancel,
    escapeDisabled: () => locked,
    invokerId: `api-token-revoke-${item.tokenId}`,
    fallbackFocusId: "api-token-refresh",
  });
  useEffect(() => cancelRef.current?.focus(), []);

  return createPortal(
    <ModalCardShell
      layerRef={layerRef}
      closing={closing}
      busy={busy}
      title="吊销 API 令牌"
      titleId="api-token-revoke-title"
      description={`${item.name} · ${SCOPE_LABELS[item.scope]}`}
      closeLabel="关闭吊销确认"
      closeDisabled={locked}
      onRequestClose={onCancel}
      role="alertdialog"
      size="detail"
      cardClassName="mf-token-revoke-card"
      bodyScroll
      footer={
        <>
          <Button
            ref={cancelRef}
            type="button"
            variant="secondary"
            disabled={locked}
            onClick={onCancel}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="danger"
            aria-label={`确认吊销 ${item.name}`}
            disabled={locked}
            onClick={onConfirm}
          >
            {busy ? "正在吊销…" : "确认吊销"}
          </Button>
        </>
      }
    >
      <p>
        吊销后，此令牌无法发起新请求。已受理任务保留原授权，已启用计划保持启用。
      </p>
    </ModalCardShell>,
    document.body,
  );
}

export function ApiTokensPanel({
  active,
  query,
}: {
  readonly active: boolean;
  readonly query: UseQueryResult<readonly ApiTokenSummary[]>;
}) {
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [scope, setScope] = useState<ApiTokenScope>(DEFAULT_SCOPE);
  const [days, setDays] = useState(String(DEFAULT_DAYS));
  const [busy, setBusy] = useState<Busy | null>(null);
  const [refreshingList, setRefreshingList] = useState(false);
  const showListWait = useWorkspaceSwitchWait(
    active && refreshingList ? "api-tokens" : null,
  );
  const [notice, setNotice] = useState<Notice | null>(null);
  const [revokeNotice, setRevokeNotice] = useState<Notice | null>(null);
  const toastSequence = useRef(0);
  const [successToast, setSuccessToast] =
    useState<AutomationSuccessToastModel | null>(null);
  const [issued, setIssued] = useState<IssuedApiToken | null>(null);
  const [copyState, setCopyState] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ApiTokenSummary | null>(
    null,
  );
  const revokeInFlight = useRef(false);
  const { closing, beginClose } = useModalCardExit();
  if (!active && revokeTarget !== null) setRevokeTarget(null);

  // A rejected list read enters the same session-invalidating authority
  // transition as every other protected read in the shell; issuance and
  // revocation use the explicit mutation entry to that same transition.
  useAuthorizedReadAuthorityRecovery(query);
  const enterRejectedAuthority = useRejectedAuthorityEntry();

  const items = query.data ?? [];
  const nameError = validateName(name);
  const visibleNameError = nameEdited ? nameError : null;
  const parsedDays = Number(days);
  const daysError =
    !Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 365
      ? "有效期必须是 1–365 的整数天。"
      : null;
  const canIssue = busy === null && nameError === null && daysError === null;

  async function refresh(): Promise<boolean> {
    const result = await query.refetch();
    return !result.isError;
  }

  async function retryListRead(): Promise<void> {
    if (refreshingList || busy !== null || query.isFetching) return;
    setRefreshingList(true);
    try {
      if (!(await refresh())) return;
      setNotice((previous) =>
        previous !== null && previous.title.endsWith("结果待核实")
          ? reconciledNotice("签发")
          : previous,
      );
      setRevokeNotice((previous) =>
        previous?.title === "吊销结果待核实"
          ? reconciledNotice("吊销")
          : previous,
      );
    } finally {
      setRefreshingList(false);
    }
  }

  async function submitIssue(): Promise<void> {
    if (!canIssue) return;
    setBusy({ kind: "issue" });
    setNotice(null);
    setSuccessToast(null);
    setCopyState(null);
    try {
      const result = await issueApiToken({
        name: name.trim(),
        scope,
        expiresInDays: parsedDays,
      });
      setIssued(result);
      setName("");
      setNameEdited(false);
      setScope(DEFAULT_SCOPE);
      setDays(String(DEFAULT_DAYS));
      setSuccessToast({
        sequence: ++toastSequence.current,
        message: "令牌已签发",
        variant: "save",
      });
      await refresh();
    } catch (error) {
      let listReconciled: boolean | null = null;
      if (error instanceof ApiTokensUnknownOutcomeError) {
        listReconciled = await refresh();
      } else if (
        error instanceof ApiTokensApiError &&
        error.category === "unauthorized"
      ) {
        enterRejectedAuthority();
      }
      setNotice(failureNotice(error, "签发", listReconciled));
    } finally {
      setBusy(null);
    }
  }

  async function submitRevoke(item: ApiTokenSummary): Promise<void> {
    if (busy !== null || closing || revokeInFlight.current) return;
    revokeInFlight.current = true;
    setBusy({ kind: "revoke" });
    setRevokeNotice(null);
    setSuccessToast(null);
    try {
      const result = await revokeApiToken(item.tokenId);
      if (issued?.tokenId === item.tokenId) setIssued(null);
      await refresh();
      beginClose(() => {
        setRevokeTarget(null);
        setSuccessToast({
          sequence: ++toastSequence.current,
          message: `已吊销 ${result.name}`,
          variant: "save",
        });
      });
    } catch (error) {
      let listReconciled: boolean | null = null;
      if (error instanceof ApiTokensUnknownOutcomeError) {
        listReconciled = await refresh();
      } else if (
        error instanceof ApiTokensApiError &&
        error.category === "unauthorized"
      ) {
        enterRejectedAuthority();
      }
      setRevokeNotice(failureNotice(error, "吊销", listReconciled));
      beginClose(() => setRevokeTarget(null));
    } finally {
      revokeInFlight.current = false;
      setBusy(null);
    }
  }

  async function copyIssued(): Promise<void> {
    if (issued === null) return;
    try {
      await navigator.clipboard.writeText(issued.token);
      setCopyState("已复制到剪贴板。");
    } catch {
      setCopyState("浏览器未允许自动复制；请选中上方明文手动复制。");
    }
  }

  return (
    <div className="mf-token-panels" role="region" aria-label="API 令牌">
      {revokeTarget !== null && (
        <RevokeTokenCard
          item={revokeTarget}
          busy={busy?.kind === "revoke"}
          closing={closing}
          onCancel={() => {
            if (!revokeInFlight.current)
              beginClose(() => setRevokeTarget(null));
          }}
          onConfirm={() => void submitRevoke(revokeTarget)}
        />
      )}
      {successToast !== null && (
        <AutomationSuccessToast
          key={successToast.sequence}
          toast={successToast}
          onClose={() => setSuccessToast(null)}
        />
      )}
      <section
        className="mf-panel mf-settings-tokens"
        aria-labelledby="settings-issue-token-title"
      >
        <h2 id="settings-issue-token-title">签发令牌</h2>
        <form
          className="mf-settings-token-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submitIssue();
          }}
        >
          <div className="mf-settings-field">
            <label htmlFor="api-token-name">令牌名称</label>
            <div className="mf-settings-control">
              <input
                id="api-token-name"
                name="api-token-name"
                type="text"
                value={name}
                autoComplete="off"
                disabled={busy !== null}
                aria-invalid={visibleNameError !== null || undefined}
                aria-describedby={
                  visibleNameError !== null ? "api-token-name-error" : undefined
                }
                onChange={(event) => {
                  setName(event.target.value);
                  setNameEdited(true);
                }}
              />
            </div>
            {visibleNameError !== null && (
              <p
                id="api-token-name-error"
                className="mf-settings-field-error"
                role="alert"
              >
                {visibleNameError}
              </p>
            )}
          </div>
          <div className="mf-settings-field">
            <label htmlFor="api-token-scope">权限</label>
            <div className="mf-settings-control">
              <select
                id="api-token-scope"
                value={scope}
                aria-describedby={
                  scope === "admin" ? "api-token-scope-help" : undefined
                }
                disabled={busy !== null}
                onChange={(event) =>
                  setScope(event.target.value as ApiTokenScope)
                }
              >
                <option value="read_only">只读</option>
                <option value="admin">管理员</option>
              </select>
            </div>
          </div>
          <div className="mf-settings-field">
            <label htmlFor="api-token-days">有效期（天）</label>
            <div className="mf-settings-control">
              <input
                id="api-token-days"
                name="api-token-days"
                type="number"
                inputMode="numeric"
                min={1}
                max={365}
                step={1}
                value={days}
                disabled={busy !== null}
                aria-invalid={daysError !== null || undefined}
                aria-describedby={
                  daysError !== null ? "api-token-days-error" : undefined
                }
                onChange={(event) => setDays(event.target.value)}
              />
            </div>
            {daysError !== null && (
              <p
                id="api-token-days-error"
                className="mf-settings-field-error"
                role="alert"
              >
                {daysError}
              </p>
            )}
          </div>
          {scope === "admin" && (
            <p id="api-token-scope-help" className="mf-settings-field-help">
              可修改业务配置、确认并执行文件操作、启用定时计划和运行一次。
            </p>
          )}
          <Button
            type="submit"
            className="mf-settings-token-submit"
            disabled={!canIssue}
          >
            {busy?.kind === "issue" ? "签发中…" : "签发令牌"}
          </Button>
        </form>
        {notice !== null && (
          <StatusBanner variant={notice.tone} title={notice.title}>
            <p>{notice.text}</p>
          </StatusBanner>
        )}
        {issued !== null && (
          <div className="mf-settings-token-secret">
            <h3>新令牌明文：{issued.name}</h3>
            <p>
              关闭、刷新或重新打开页面后不再显示这串明文。请现在复制并保存。
            </p>
            <code aria-label="新令牌明文">{issued.token}</code>
            <div className="mf-actions">
              <Button
                type="button"
                variant="secondary"
                onClick={() => void copyIssued()}
              >
                复制令牌
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setIssued(null)}
              >
                我已保存
              </Button>
            </div>
            {copyState !== null && <p role="status">{copyState}</p>}
          </div>
        )}
      </section>
      <section
        className="mf-panel mf-settings-token-list"
        aria-labelledby="settings-issued-tokens-title"
      >
        {showListWait && <WorkspaceTabWait />}
        <div className="mf-settings-token-list-head">
          <h2 id="settings-issued-tokens-title">已签发令牌</h2>
          <button
            id="api-token-refresh"
            type="button"
            className="mf-token-action"
            disabled={query.isFetching || busy !== null}
            onClick={() => void retryListRead()}
          >
            刷新列表
          </button>
        </div>
        {revokeNotice !== null && (
          <StatusBanner variant={revokeNotice.tone} title={revokeNotice.title}>
            <p>{revokeNotice.text}</p>
          </StatusBanner>
        )}
        {query.isPending ? (
          <p className="mf-settings-token-empty" role="status">
            正在读取令牌状态…
          </p>
        ) : query.isError ? (
          <StatusBanner variant="error" title="API 令牌读取失败">
            <p>{failureNotice(query.error, "读取").text}</p>
            <div className="mf-actions">
              <Button
                type="button"
                variant="secondary"
                disabled={query.isFetching || busy !== null}
                onClick={() => void retryListRead()}
              >
                重新读取
              </Button>
            </div>
          </StatusBanner>
        ) : items.length === 0 ? (
          <p className="mf-settings-token-empty" role="status">
            尚未签发 API 令牌。
          </p>
        ) : (
          <ScrollRegion
            className="mf-settings-token-table-wrap"
            frameClassName="mf-settings-token-table-frame"
            axis="x"
            label="已签发令牌表格"
            focusable
          >
            <table className="mf-settings-token-table">
              <thead>
                <tr>
                  <th scope="col">名称</th>
                  <th scope="col">权限</th>
                  <th scope="col">状态</th>
                  <th scope="col">到期时间</th>
                  <th scope="col">最近使用</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <TokenRow
                    key={item.tokenId}
                    item={item}
                    disabled={busy !== null || closing}
                    onAskRevoke={() => {
                      setRevokeTarget(item);
                      setRevokeNotice(null);
                    }}
                  />
                ))}
              </tbody>
            </table>
          </ScrollRegion>
        )}
      </section>
    </div>
  );
}
