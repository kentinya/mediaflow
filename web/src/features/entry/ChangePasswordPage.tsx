import { useState } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useAuthAccount } from "../../shared/api/auth-context";
import { authStore } from "../../shared/api/auth-store";
import {
  AuthApiError,
  AuthUnknownOutcomeError,
  changePassword,
  fetchAuthStatus,
} from "../../shared/api/auth-api";
import { announceSessionChange } from "../../shared/auth/session-sync";
import { Button } from "../../shared/ui/Button";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { TextField } from "../../shared/ui/TextField";
import { Icon } from "../../shared/ui/Icons";
import { useReadReveal } from "../../shared/ui/read-reveal";
import "./change-password.css";

interface FailureView {
  readonly title: string;
  readonly message: string;
  readonly nextAction: string;
}

/**
 * Signed-in password change.  A successful change revokes every Web session
 * for the account, so this page clears browser identity/cache and returns to
 * the root sign-in rather than pretending the old session still works.  A lost
 * answer is reconciled from `/api/auth/status`: an ended session is presented
 * as such and the operator signs in with the new password; a still-active
 * session keeps this form available with the status check.
 */
export function ChangePasswordPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const account = useAuthAccount();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submitProgress = useReadReveal(submitting);
  const passwordType = showPasswords ? "text" : "password";
  const [verifying, setVerifying] = useState(false);
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const [statusUnavailable, setStatusUnavailable] = useState(false);
  const [error, setError] = useState<FailureView | null>(null);

  const verifySession = async () => {
    if (verifying) return;
    setVerifying(true);
    try {
      const value = await fetchAuthStatus();
      if (!value.authenticated) {
        authStore.clearToken();
        queryClient.clear();
        announceSessionChange();
        authStore.setEntryNotice({
          kind: "warning",
          title: "网页会话已结束。",
          message: "密码修改请求已提交，此浏览器已不再登录。",
          nextAction:
            "请用刚设置的新密码登录。若不被接受，请用原密码登录后重新修改。",
        });
        void navigate({ to: "/" });
        return;
      }
      authStore.applyServerSession({
        firstAdministratorRequired: value.firstAdministratorRequired,
        configurationRequired: value.configurationRequired,
        account: value.account,
      });
      setStatusUnavailable(false);
      setError({
        title: "当前会话仍然有效",
        message: "未确认密码修改。修改成功后，此账号的所有网页会话都会退出。",
        nextAction: "可以重新检查登录状态，或重新填写密码后提交。",
      });
    } catch {
      setStatusUnavailable(true);
      setError({
        title: "密码修改结果未确认",
        message: "暂时无法读取账号和会话状态。",
        nextAction: "请重新检查登录状态，确认后再提交。",
      });
    } finally {
      setVerifying(false);
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting || verifying || statusUnavailable) return;
    setError(null);
    setOutcomeUnknown(false);
    setStatusUnavailable(false);
    if (newPassword !== confirmPassword) {
      setError({
        title: "两次输入的新密码不一致",
        message: "当前密码和会话仍有效。",
        nextAction: "请在两个输入框中填写相同的新密码。",
      });
      return;
    }
    setSubmitting(true);
    try {
      await changePassword({ currentPassword, newPassword });
      authStore.clearToken();
      queryClient.clear();
      announceSessionChange();
      authStore.setEntryNotice({
        kind: "success",
        title: "密码已修改。",
        message: "此账号的所有网页会话已退出。",
        nextAction: "请使用新密码重新登录。",
      });
      void navigate({ to: "/" });
    } catch (failure) {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      if (failure instanceof AuthUnknownOutcomeError) {
        setOutcomeUnknown(true);
        setError({
          title: "密码修改结果未确认",
          message: "服务未返回确认。密码可能已修改，当前会话也可能已结束。",
          nextAction: "正在检查登录状态。",
        });
        void verifySession();
      } else {
        const code = failure instanceof AuthApiError ? failure.code : "";
        if (code === "unauthorized" || code === "account_not_found") {
          authStore.clearToken();
          queryClient.clear();
          announceSessionChange();
          authStore.setEntryNotice({
            kind: "warning",
            title: "登录已失效。",
            message: "本次提交未修改密码。",
            nextAction: "请重新登录后修改密码。",
          });
          void navigate({ to: "/" });
          return;
        }
        const correction = {
          current_password_invalid: ["当前密码不正确", "请重新输入当前密码。"],
          invalid_password: [
            "新密码格式不符合要求",
            "请输入 8–256 个字符，且不能全是空白。",
          ],
          password_unchanged: ["新密码与当前密码相同", "请设置不同的新密码。"],
        };
        const guidance = correction[code as keyof typeof correction];
        setError({
          title: guidance?.[0] ?? "密码修改失败",
          message: guidance
            ? "当前密码和会话仍有效。"
            : "本次请求未确认密码或会话变更。",
          nextAction: guidance?.[1] ?? "请检查登录状态后重试。",
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="mf-password-page" aria-labelledby="mf-password-heading">
      <form className="mf-password-card" onSubmit={submit}>
        <header className="mf-password-header">
          <span className="mf-password-icon">
            <Icon name="lock" />
          </span>
          <div>
            <h1 id="mf-password-heading">修改密码</h1>
            {account !== null ? <p>{account.username}</p> : null}
          </div>
        </header>
        <div className="mf-password-fields">
          {account !== null ? (
            <input
              name="username"
              autoComplete="username"
              value={account.username}
              readOnly
              hidden
            />
          ) : null}
          <TextField
            id="current-password"
            label="当前密码"
            type={passwordType}
            autoComplete="current-password"
            required
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
          />
          <TextField
            id="new-password"
            label="新密码"
            type={passwordType}
            autoComplete="new-password"
            aria-describedby="mf-password-requirements"
            required
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
          />
          <TextField
            id="confirm-new-password"
            label="确认新密码"
            type={passwordType}
            autoComplete="new-password"
            required
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
          />
          <div className="mf-password-options">
            <p id="mf-password-requirements">新密码需为 8–256 个字符</p>
            <label>
              <input
                type="checkbox"
                checked={showPasswords}
                onChange={(event) => setShowPasswords(event.target.checked)}
              />
              显示密码
            </label>
          </div>
          {error !== null ? (
            <StatusBanner
              variant={outcomeUnknown ? "warning" : "error"}
              title={error.title}
            >
              <p>{error.message}</p>
              <p>{error.nextAction}</p>
              {outcomeUnknown ? (
                <div className="mf-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={verifying}
                    onClick={() => void verifySession()}
                  >
                    {verifying
                      ? "正在检查登录状态…"
                      : statusUnavailable
                        ? "重新检查登录状态"
                        : "检查登录状态"}
                  </Button>
                </div>
              ) : null}
            </StatusBanner>
          ) : null}
        </div>
        <footer className="mf-password-footer">
          <p>修改后，此账号的所有网页会话都会退出。</p>
          <Button
            type="submit"
            disabled={submitting || verifying || statusUnavailable}
            progress={{
              shown: submitProgress,
              label: "正在修改…",
              idleLabel: "保存新密码",
            }}
          >
            保存新密码
          </Button>
        </footer>
      </form>
    </section>
  );
}
