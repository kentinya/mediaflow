import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  useAuthAccount,
  useAuthToken,
  useSessionStatus,
} from "../api/auth-context";
import { authStore } from "../api/auth-store";
import {
  AuthApiError,
  AuthUnknownOutcomeError,
  fetchAuthStatus,
  logoutAccount,
} from "../api/auth-api";
import { announceSessionChange } from "./session-sync";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icons";
import { LocalImageCanvas } from "../../features/appearance/LocalImageCanvas";
import {
  prepareAvatar,
  useAccountAvatar,
  writeAccountAvatar,
} from "./account-avatar";
import "./account-menu.css";

function AccountAvatar({
  image,
}: {
  readonly image: CanvasImageSource | null;
}) {
  return (
    <span className="mf-account-avatar" aria-hidden="true">
      {image === null ? (
        <Icon name="user" />
      ) : (
        <LocalImageCanvas image={image} />
      )}
    </span>
  );
}

/**
 * Shared account surface of the shell.  It shows the real authenticated login
 * name only; the HttpOnly session credential is never displayed.  Signing out
 * revokes the server session before clearing account-scoped client state and
 * returning to the root sign-in page.
 */
export function AuthControls() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const account = useAuthAccount();
  const token = useAuthToken();
  const status = useSessionStatus();
  const [open, setOpen] = useState(false);
  const controls = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const avatarInput = useRef<HTMLInputElement>(null);
  const avatarAction = useRef<HTMLButtonElement>(null);
  const avatarPending = useRef(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const { hasAvatar, image } = useAccountAvatar(account?.accountId);
  const [error, setError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [checkPending, setCheckPending] = useState(false);
  const [statusUnavailable, setStatusUnavailable] = useState(false);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !controls.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  if (status === "restoring") {
    return <span className="mf-auth-state">正在检查登录状态…</span>;
  }
  if (account === null && token === null) {
    return (
      <Link className="mf-auth-link" to="/">
        登录
      </Link>
    );
  }
  const displayName = account?.username ?? "admin";
  const setAvatar = async (file: File | null) => {
    if (account === null || avatarPending.current) return;
    const { accountId } = account;
    const generation = authStore.getGeneration();
    avatarPending.current = true;
    setAvatarBusy(true);
    setAvatarError(null);
    try {
      const result = file === null ? { data: null } : await prepareAvatar(file);
      if (authStore.getGeneration() !== generation) return;
      if ("error" in result) {
        setAvatarError(result.error);
        return;
      }
      writeAccountAvatar(accountId, result.data);
    } catch {
      setAvatarError("头像未保存。请检查浏览器的站点存储设置后重试。");
    } finally {
      avatarPending.current = false;
      setAvatarBusy(false);
    }
  };
  const verifySignOut = async () => {
    if (verifying) return;
    setVerifying(true);
    try {
      const value = await fetchAuthStatus();
      setStatusUnavailable(false);
      if (!value.authenticated) {
        authStore.clearToken();
        queryClient.clear();
        announceSessionChange();
        setOpen(false);
        setCheckPending(false);
        setError(null);
        void navigate({ to: "/" });
        return;
      }
      authStore.applyServerSession({
        firstAdministratorRequired: value.firstAdministratorRequired,
        configurationRequired: value.configurationRequired,
        account: value.account,
      });
      setError(
        `退出未确认。此浏览器仍登录为 ${value.account?.username ?? "当前账号"}。`,
      );
    } catch {
      setStatusUnavailable(true);
      setError("退出结果未确认，且暂时无法读取登录状态。请重新检查。");
    } finally {
      setVerifying(false);
    }
  };
  const disconnect = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setError(null);
    setCheckPending(false);
    setStatusUnavailable(false);
    try {
      await logoutAccount();
      authStore.clearToken();
      queryClient.clear();
      announceSessionChange();
      setOpen(false);
      void navigate({ to: "/" });
    } catch (failure) {
      if (failure instanceof AuthApiError && failure.status === 401) {
        // The server session was already invalid; removing the local identity
        // and cache still completes the operator's explicit sign-out.
        authStore.clearToken();
        queryClient.clear();
        announceSessionChange();
        setOpen(false);
        void navigate({ to: "/" });
      } else if (failure instanceof AuthUnknownOutcomeError) {
        setCheckPending(true);
        setError("退出结果未确认，正在检查登录状态。");
        void verifySignOut();
      } else {
        setError("退出失败，会话可能仍然有效。请重试。");
      }
    } finally {
      setSigningOut(false);
    }
  };
  return (
    <div
      className="mf-auth-controls"
      ref={controls}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <span className="mf-auth-state">已登录为 {displayName}</span>
      <Button
        ref={trigger}
        variant="secondary"
        className="mf-account-button"
        aria-label="账号菜单"
        aria-expanded={open}
        title={displayName}
        onClick={() => setOpen((value) => !value)}
      >
        <AccountAvatar image={image} />
        <span className="mf-account-name">{displayName}</span>
        <Icon className="mf-account-chevron" name="chevron-down" />
      </Button>
      {open ? (
        <div className="mf-account-menu" role="menu" aria-label="账号操作">
          <div className="mf-account-menu-profile">
            <AccountAvatar image={image} />
            <div>
              <p className="mf-account-menu-identity">{displayName}</p>
              {account !== null ? <p>头像仅保存在此浏览器</p> : null}
            </div>
          </div>
          {account !== null ? (
            <>
              <input
                ref={avatarInput}
                type="file"
                aria-label="头像图片"
                accept="image/jpeg,image/png,image/webp"
                hidden
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) void setAvatar(file);
                }}
              />
              <button
                ref={avatarAction}
                type="button"
                role="menuitem"
                aria-disabled={avatarBusy}
                onClick={() => {
                  if (!avatarPending.current) avatarInput.current?.click();
                }}
              >
                <Icon name="image" />
                {hasAvatar ? "更换头像" : "上传头像"}
              </button>
              {hasAvatar ? (
                <button
                  type="button"
                  role="menuitem"
                  aria-disabled={avatarBusy}
                  onClick={() => {
                    if (avatarPending.current) return;
                    avatarAction.current?.focus();
                    void setAvatar(null);
                  }}
                >
                  <Icon name="trash" />
                  恢复默认头像
                </button>
              ) : null}
              {avatarError !== null ? <p role="alert">{avatarError}</p> : null}
            </>
          ) : null}
          <Link
            to="/account/password"
            role="menuitem"
            onClick={() => setOpen(false)}
          >
            <Icon name="lock" />
            修改密码
          </Link>
          <button
            type="button"
            role="menuitem"
            disabled={signingOut || verifying}
            onClick={() => void disconnect()}
          >
            <Icon name="log-out" />
            {signingOut ? "正在退出…" : "退出登录"}
          </button>
          {checkPending ? (
            <button
              type="button"
              role="menuitem"
              disabled={verifying}
              onClick={() => void verifySignOut()}
            >
              <Icon name="refresh" />
              {verifying
                ? "正在检查登录状态…"
                : statusUnavailable
                  ? "重新检查登录状态"
                  : "检查登录状态"}
            </button>
          ) : null}
          {error !== null ? <p role="alert">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
