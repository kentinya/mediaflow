import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  useAuthAccount,
  useFirstAdministratorRequired,
  useRestoreError,
  useSessionStatus,
} from "../../shared/api/auth-context";
import { authStore } from "../../shared/api/auth-store";
import {
  AuthApiError,
  AuthUnknownOutcomeError,
  bootstrapFirstAdministrator,
  fetchAuthStatus,
  loginAccount,
  resetPassword,
} from "../../shared/api/auth-api";
import { announceSessionChange } from "../../shared/auth/session-sync";
import { Button } from "../../shared/ui/Button";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { TextField } from "../../shared/ui/TextField";
import {
  EntryHostHelp,
  EntryIntro,
  EntryPasswordField,
  EntryScene,
} from "./EntryScene";

type Mode = "login" | "setup" | "reset";
type PendingSubmission = "login" | "setup" | "reset";

interface Feedback {
  readonly kind: "error" | "success" | "warning" | "info" | "unknown";
  readonly title: string;
  readonly message: string;
  readonly nextAction: string;
}

function feedbackFrom(error: unknown, journey: PendingSubmission): Feedback {
  const code = error instanceof AuthApiError ? error.code : "unknown_outcome";
  const setup = journey === "setup";
  switch (code) {
    case "invalid_credentials":
      return {
        kind: "error",
        title: "账号或密码不正确",
        message: "没有创建登录会话。",
        nextAction: "请修正账号或密码后重新提交。",
      };
    case "account_disabled":
      return {
        kind: "error",
        title: "账号已停用",
        message: "没有创建登录会话。",
        nextAction: "请联系管理员启用账号，或在主机上生成重置码。",
      };
    case "too_many_attempts":
      return {
        kind: "error",
        title: "尝试次数过多",
        message: "本次没有创建或更改账号与会话。",
        nextAction: "请等待 15 分钟后，再用新设置码或正确密码重试。",
      };
    case "invalid_username":
      return {
        kind: "error",
        title: "账号格式不正确",
        message: "没有创建登录会话。",
        nextAction: "账号可使用 1–64 位字母、数字、点、下划线、@、+ 或 -。",
      };
    case "invalid_password":
      return {
        kind: "error",
        title: "密码不符合要求",
        message: "没有创建或更改账号与会话。",
        nextAction: "密码需为 8–256 位；请修改后重新提交。",
      };
    case "invalid_remember":
      return {
        kind: "error",
        title: "保持登录的选择无效",
        message: "本次没有创建或更改账号与会话。",
        nextAction: "请重新选择「在此设备保持登录」后提交。",
      };
    case "setup_code_required":
      return {
        kind: "error",
        title: setup ? "请输入设置码" : "请输入重置码",
        message: setup ? "尚未创建管理员。" : "密码没有更改。",
        nextAction: setup
          ? "请在主机上生成一次性设置码，再提交。"
          : "请在主机上生成一次性重置码，再提交。",
      };
    case "setup_code_invalid":
    case "setup_code_expired":
    case "invalid_setup_code":
      return {
        kind: "error",
        title: setup ? "设置码无效或已过期" : "重置码无效或已过期",
        message: setup ? "尚未创建管理员。" : "密码没有更改。",
        nextAction: setup
          ? "请在主机上重新生成设置码，再提交一次。"
          : "请在主机上重新生成重置码，再提交一次。",
      };
    case "reset_code_invalid":
    case "invalid_reset_code":
      return {
        kind: "error",
        title: "重置码无效或已过期",
        message: "密码没有更改。",
        nextAction: "请在主机上重新生成重置码，再提交一次。",
      };
    case "setup_completed":
      return {
        kind: "warning",
        title: "首位管理员已创建",
        message: "本次提交没有创建新的管理员账号。",
        nextAction: "请用已创建的管理员账号登录。",
      };
    case "service_unavailable":
      return {
        kind: "error",
        title: "无法连接 MediaFlow",
        message: "本次没有创建或更改账号与会话。",
        nextAction: "请确认服务正在运行，然后重试。",
      };
    case "malformed_response":
      return {
        kind: "warning",
        title: "响应无法读取",
        message: "本次提交结果未确认。",
        nextAction: "请刷新页面后核对当前登录状态。",
      };
    case "unknown_outcome":
      return {
        kind: "unknown",
        title: "提交结果未确认",
        message: "MediaFlow 未返回可确认的结果；本次提交可能已经生效。",
        nextAction: "请先检查当前账号与登录状态，再决定是否重新提交。",
      };
    default:
      return {
        kind: "error",
        title: "请求未完成",
        message: "当前账号与会话状态未确认。",
        nextAction: "请先检查当前登录状态，再决定是否重新提交。",
      };
  }
}

function setupAlreadyCreatedFeedback(configurationRequired: boolean): Feedback {
  // Whichever setup submission reached the server first created the only
  // administrator.  A competing submission and its credentials are rejected,
  // so the guidance must send the operator to the existing account instead of
  // the login name and password still in this form.
  return {
    kind: "warning",
    title: "首位管理员已创建",
    message:
      "设置已完成，但此浏览器尚未登录。只有完成设置的那次提交创建了管理员账号。",
    nextAction: configurationRequired
      ? "请用已创建的管理员账号登录，继续进入系统设置；账号和密码来自完成设置的那次提交。"
      : "请用已创建的管理员账号登录。",
  };
}

function intendedDestination(): { path: string; search: string } {
  const path = authStore.getIntendedPath() ?? "/explore";
  const raw = authStore.getIntendedSearch() ?? "";
  return {
    path,
    search: raw.length > 0 && !raw.startsWith("?") ? `?${raw}` : raw,
  };
}

/**
 * Root account entrance: first-administrator setup, ordinary sign-in and the
 * host-code password reset.  The browser never receives a session secret; a
 * successful response only sets the server's HttpOnly cookie, after which the
 * safe intended route (or Explore) continues.  Creating the first
 * administrator continues to System Settings to initialize configuration.
 *
 * The scene is the entry's own presentation only.  AuthBoundary, the routed
 * session scope and every submission/recovery path remain the existing ones:
 * this component changes the frame and card, never the authentication
 * authority or the continuation decision.
 */
export function EntryPage() {
  const navigate = useNavigate();
  const status = useSessionStatus();
  const account = useAuthAccount();
  const firstAdministratorRequired = useFirstAdministratorRequired();
  const restoreError = useRestoreError();
  // A password change that ended the session leaves one non-secret notice for
  // this newly mounted root entry. It becomes the initial visible result and
  // is consumed once, so a later visit never replays an old outcome.
  const entryNotice = authStore.getEntryNotice();
  const [mode, setMode] = useState<Mode>(
    entryNotice !== null || !firstAdministratorRequired ? "login" : "setup",
  );
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [code, setCode] = useState("");
  const [remember, setRemember] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [statusUnavailable, setStatusUnavailable] = useState(false);
  const [pending, setPending] = useState<PendingSubmission | null>(null);
  const [setupCompletedHere, setSetupCompletedHere] = useState(false);
  const [setupRecoveryAvailable, setSetupRecoveryAvailable] = useState(false);
  const [setupCodeFocusRequest, setSetupCodeFocusRequest] = useState(0);
  const [feedback, setFeedback] = useState<Feedback | null>(() =>
    entryNotice === null
      ? null
      : {
          kind: entryNotice.kind,
          title: entryNotice.title,
          message: entryNotice.message,
          nextAction: entryNotice.nextAction,
        },
  );
  const setupCompletedRef = useRef(false);
  const navigated = useRef(false);
  // State updates are asynchronous; these refs close the same-tick window in
  // which a second click or Enter press could otherwise start a second write.
  const writeInFlight = useRef(false);
  const verificationInFlight = useRef(false);
  const previousMode = useRef<Mode | null>(null);

  useEffect(() => {
    if (previousMode.current === null) {
      previousMode.current = mode;
      return;
    }
    if (previousMode.current === mode) return;
    previousMode.current = mode;
    const heading = document.getElementById("entry-view-title");
    heading?.focus({ preventScroll: true });
  }, [mode]);

  useEffect(() => {
    if (setupCodeFocusRequest === 0) return;
    document.getElementById("setup-code")?.focus({ preventScroll: true });
  }, [setupCodeFocusRequest]);

  const continueAfterSignIn = (
    destination?: string | { readonly path: string; readonly search: string },
  ) => {
    if (navigated.current) return;
    navigated.current = true;
    const target =
      destination === undefined
        ? intendedDestination()
        : typeof destination === "string"
          ? { path: destination, search: "" }
          : destination;
    authStore.clearIntendedPath();
    void navigate({ to: `${target.path}${target.search}` });
  };

  useEffect(() => {
    if (status !== "authenticated" || account === null) return;
    continueAfterSignIn(
      setupCompletedHere || setupCompletedRef.current
        ? { path: "/configuration", search: "" }
        : undefined,
    );
    // The continuation consumes the recorded destination exactly once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, account?.principalId, setupCompletedHere]);

  useEffect(() => {
    authStore.clearEntryNotice();
  }, []);

  const verifySubmission = async (
    journey: PendingSubmission,
    options: { readonly manual?: boolean } = {},
  ) => {
    if (verificationInFlight.current) return;
    verificationInFlight.current = true;
    setVerifying(true);
    try {
      const value = await fetchAuthStatus();
      const setupCompleted = !value.firstAdministratorRequired;
      if (journey === "setup") {
        setupCompletedRef.current = setupCompleted;
        setSetupCompletedHere(setupCompleted);
      }
      authStore.completeSessionRestore({
        firstAdministratorRequired: value.firstAdministratorRequired,
        configurationRequired: value.configurationRequired,
        account: value.authenticated ? value.account : null,
      });
      setStatusUnavailable(false);
      if (journey === "setup" && value.firstAdministratorRequired) {
        // The read only proves that no administrator is visible yet. The
        // original submission may still commit, so keep this reconciliation
        // open instead of treating the pending setup state as a rejection.
        // Only an explicit re-check offers a fresh code; an automatic early
        // read must not invite a second setup before the first one settles.
        setMode("setup");
        setSetupRecoveryAvailable(options.manual === true);
        setFeedback({
          kind: "unknown",
          title: "正在等待首次设置结果",
          message:
            "服务器仍要求创建首位管理员。本次提交尚未确认，可能仍在完成。",
          nextAction:
            options.manual === true
              ? "原提交仍未确认。若要明确完成设置，请使用新的设置码；或等原请求结束后再检查当前状态。原提交不会被重放。"
              : "请在本次提交结束后重新检查当前状态。原提交不会被重放。",
        });
        return;
      }
      setSetupRecoveryAvailable(false);
      setPending(null);
      if (value.authenticated) {
        setFeedback(null);
        return;
      }
      if (journey === "setup") {
        setMode("login");
        setFeedback(setupAlreadyCreatedFeedback(value.configurationRequired));
        return;
      }
      if (journey === "login") {
        setMode("login");
        setFeedback({
          kind: "warning",
          title: "尚未登录",
          message: "服务器未确认此浏览器的登录会话；登录请求没有完成。",
          nextAction: "请重新输入密码登录。账号和原目标页面会保留。",
        });
        return;
      }
      setMode("login");
      setFeedback({
        kind: "warning",
        title: "密码重置结果未确认",
        message: "此浏览器已退出登录。重置可能已生效，也可能没有。",
        nextAction: "请用新密码登录；若不接受，请在主机上重新生成重置码。",
      });
    } catch {
      setStatusUnavailable(true);
      setFeedback({
        kind: "unknown",
        title: "提交结果未确认",
        message: "未能读取当前账号与登录状态，因此无法确认刚提交的请求。",
        nextAction: "请勿重复使用一次性验证码。服务恢复后重新检查当前状态。",
      });
    } finally {
      verificationInFlight.current = false;
      setVerifying(false);
    }
  };

  const beginNewSetup = async () => {
    if (verificationInFlight.current || writeInFlight.current) return;
    verificationInFlight.current = true;
    setVerifying(true);
    try {
      // The new form is offered only after this read proves setup is still
      // required. A late original submission can therefore be confirmed
      // without creating a competing setup path.
      const value = await fetchAuthStatus();
      authStore.completeSessionRestore({
        firstAdministratorRequired: value.firstAdministratorRequired,
        configurationRequired: value.configurationRequired,
        account: value.authenticated ? value.account : null,
      });
      setStatusUnavailable(false);
      if (value.firstAdministratorRequired) {
        setPending(null);
        setSetupRecoveryAvailable(false);
        setMode("setup");
        setCode("");
        setPassword("");
        setConfirmPassword("");
        setFeedback({
          kind: "info",
          title: "请输入新的设置码",
          message: "服务器仍没有首位管理员。旧设置码和密码已清空；账号保留。",
          nextAction:
            "在 MediaFlow 主机生成新的设置码，展开下方指引，再用它提交一次。",
        });
        setSetupCodeFocusRequest((value) => value + 1);
        return;
      }
      setupCompletedRef.current = true;
      setSetupCompletedHere(true);
      setPending(null);
      setSetupRecoveryAvailable(false);
      if (value.authenticated) {
        setFeedback(null);
        return;
      }
      setMode("login");
      setFeedback(setupAlreadyCreatedFeedback(value.configurationRequired));
    } catch {
      setStatusUnavailable(true);
      setFeedback({
        kind: "unknown",
        title: "提交结果未确认",
        message: "未能读取当前账号与登录状态，因此无法确认刚提交的请求。",
        nextAction: "请勿重复使用一次性验证码。服务恢复后重新检查当前状态。",
      });
    } finally {
      verificationInFlight.current = false;
      setVerifying(false);
    }
  };

  const beginUnknownRecovery = (journey: PendingSubmission) => {
    setPending(journey);
    setStatusUnavailable(false);
    setFeedback({
      kind: "unknown",
      title: "提交结果未确认",
      message: "MediaFlow 未返回可确认的结果。本次提交可能已经生效。",
      nextAction: "先检查当前账号与登录状态，再决定是否重新提交。",
    });
    void verifySubmission(journey);
  };

  if (status === "restoring") {
    return (
      <EntryScene mode="checking">
        <EntryIntro title="正在检查登录状态">
          <p>正在恢复此浏览器的 MediaFlow 登录状态。</p>
        </EntryIntro>
        <p className="mf-entry-waiting" role="status">
          <span className="mf-entry-spinner" aria-hidden="true" />
          正在读取当前账号状态…
        </p>
      </EntryScene>
    );
  }

  if (status === "authenticated" && account !== null) {
    return (
      <EntryScene mode="authenticated">
        <EntryIntro title={`已登录：${account.username}`}>
          <p>会话有效，正在进入你的 MediaFlow 页面。</p>
        </EntryIntro>
        <div className="mf-entry-actions">
          <Button
            onClick={() =>
              continueAfterSignIn(
                setupCompletedHere
                  ? { path: "/configuration", search: "" }
                  : undefined,
              )
            }
          >
            继续
          </Button>
        </div>
      </EntryScene>
    );
  }

  if (restoreError !== null) {
    return (
      <EntryScene mode="unavailable">
        <EntryIntro title="无法检查登录状态">
          <p>未能读取登录状态。没有创建或更改账号与会话。</p>
          <p>请确认服务正在运行，然后重新检查。</p>
        </EntryIntro>
        <div className="mf-entry-actions">
          <Button onClick={() => authStore.beginSessionRestore()}>
            重新检查
          </Button>
        </div>
      </EntryScene>
    );
  }

  const writeBlocked = submitting || verifying || pending !== null;

  const submitLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (writeInFlight.current || writeBlocked) return;
    writeInFlight.current = true;
    setFeedback(null);
    setSubmitting(true);
    try {
      const result = await loginAccount({ username, password, remember });
      setPassword("");
      authStore.setSession(result.account);
      announceSessionChange();
      continueAfterSignIn(
        setupCompletedHere ? { path: "/configuration", search: "" } : undefined,
      );
    } catch (error) {
      setPassword("");
      if (error instanceof AuthUnknownOutcomeError) {
        beginUnknownRecovery("login");
      } else {
        setFeedback(feedbackFrom(error, "login"));
      }
      if (
        error instanceof AuthApiError &&
        (error.code === "invalid_credentials" ||
          error.code === "account_disabled")
      ) {
        // Keep the login name so the operator can correct only the failed input.
        setUsername((value) => value);
      }
    } finally {
      writeInFlight.current = false;
      setSubmitting(false);
    }
  };

  const submitSetup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (writeInFlight.current || writeBlocked) return;
    setFeedback(null);
    if (password !== confirmPassword) {
      setFeedback({
        kind: "error",
        title: "两次输入的密码不一致",
        message: "尚未创建管理员或会话。",
        nextAction: "请在两个密码字段输入相同内容后重新提交。",
      });
      return;
    }
    writeInFlight.current = true;
    setSubmitting(true);
    try {
      const result = await bootstrapFirstAdministrator({
        code,
        username,
        password,
        remember,
      });
      setCode("");
      setPassword("");
      setConfirmPassword("");
      authStore.markFirstAdministratorCreated(result.account);
      announceSessionChange();
      continueAfterSignIn({ path: "/configuration", search: "" });
    } catch (error) {
      setCode("");
      setPassword("");
      setConfirmPassword("");
      if (error instanceof AuthUnknownOutcomeError) {
        beginUnknownRecovery("setup");
      } else {
        setFeedback(feedbackFrom(error, "setup"));
        if (error instanceof AuthApiError && error.code === "setup_completed") {
          // Another submission won the unique first-administrator constraint.
          // Read the actual session state instead of guessing from the error.
          setPending("setup");
          void verifySubmission("setup", { manual: true });
        }
      }
    } finally {
      writeInFlight.current = false;
      setSubmitting(false);
    }
  };

  const submitReset = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (writeInFlight.current || writeBlocked) return;
    setFeedback(null);
    if (password !== confirmPassword) {
      setFeedback({
        kind: "error",
        title: "两次输入的密码不一致",
        message: "密码和会话没有更改。",
        nextAction: "请重新输入相同的新密码。",
      });
      return;
    }
    writeInFlight.current = true;
    setSubmitting(true);
    try {
      await resetPassword({ code, newPassword: password });
      setCode("");
      setPassword("");
      setConfirmPassword("");
      // The reset revoked every Web session for this account, including any
      // still open in other tabs of this browser.
      announceSessionChange();
      setMode("login");
      setFeedback({
        kind: "success",
        title: "密码已重置。",
        message: "该账号的所有现有网页会话已失效。",
        nextAction: "请使用新密码登录。",
      });
    } catch (error) {
      setCode("");
      setPassword("");
      setConfirmPassword("");
      if (error instanceof AuthUnknownOutcomeError) {
        beginUnknownRecovery("reset");
      } else {
        setFeedback(feedbackFrom(error, "reset"));
      }
    } finally {
      writeInFlight.current = false;
      setSubmitting(false);
    }
  };

  const bannerVariant =
    feedback?.kind === "unknown" ? "warning" : (feedback?.kind ?? "error");
  const feedbackBanner =
    feedback === null ? null : (
      <StatusBanner
        variant={bannerVariant}
        title={feedback.title}
        className="mf-entry-feedback"
      >
        <p>{feedback.message}</p>
        <p>{feedback.nextAction}</p>
        {pending !== null ? (
          <div className="mf-entry-feedback-check">
            <Button
              type="button"
              variant="secondary"
              disabled={verifying}
              onClick={() => void verifySubmission(pending, { manual: true })}
            >
              {verifying
                ? "正在检查状态…"
                : statusUnavailable
                  ? "重新检查"
                  : "检查当前状态"}
            </Button>
            {pending === "setup" && setupRecoveryAvailable ? (
              <Button
                type="button"
                variant="secondary"
                disabled={verifying}
                onClick={() => void beginNewSetup()}
              >
                使用新的设置码
              </Button>
            ) : null}
          </div>
        ) : null}
      </StatusBanner>
    );

  if (mode === "setup" || (firstAdministratorRequired && mode !== "reset")) {
    return (
      <EntryScene mode="setup">
        <form
          className="mf-entry-form"
          onSubmit={submitSetup}
          aria-busy={submitting || verifying || pending !== null}
        >
          <EntryIntro title="创建首位管理员">
            <p>
              在 MediaFlow
              主机生成一次性设置码，然后在此填写。设置码只能使用一次，15
              分钟内有效，之后无法找回。
            </p>
          </EntryIntro>
          <EntryHostHelp kind="setup" />
          <TextField
            id="setup-code"
            label="一次性设置码"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
          <TextField
            id="setup-username"
            label="账号"
            autoComplete="username"
            spellCheck={false}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
          <EntryPasswordField
            id="setup-password"
            label="密码"
            autoComplete="new-password"
            value={password}
            reveal
            onChange={setPassword}
          />
          <EntryPasswordField
            id="setup-confirm-password"
            label="确认密码"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={setConfirmPassword}
          />
          <label className="mf-checkbox mf-entry-remember">
            <input
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
            />
            在此设备保持登录
          </label>
          {feedbackBanner}
          <div className="mf-entry-actions">
            <Button
              type="submit"
              className="mf-button mf-button-primary mf-entry-submit"
              disabled={writeBlocked}
            >
              {submitting ? "正在创建管理员…" : "创建管理员"}
            </Button>
          </div>
        </form>
      </EntryScene>
    );
  }

  if (mode === "reset") {
    return (
      <EntryScene mode="reset">
        <form
          className="mf-entry-form"
          onSubmit={submitReset}
          aria-busy={submitting || verifying || pending !== null}
        >
          <EntryIntro title="重置密码" />
          <EntryHostHelp kind="reset" />
          <TextField
            id="reset-code"
            label="一次性重置码"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
          <EntryPasswordField
            id="reset-password"
            label="新密码"
            autoComplete="new-password"
            value={password}
            reveal
            onChange={setPassword}
          />
          <EntryPasswordField
            id="reset-confirm-password"
            label="确认新密码"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={setConfirmPassword}
          />
          {feedbackBanner}
          <p className="mf-entry-reset-note">
            重置后，其他设备也需要重新登录。
          </p>
          <div className="mf-entry-actions">
            <Button
              type="submit"
              className="mf-button mf-button-primary mf-entry-submit"
              disabled={writeBlocked}
            >
              {submitting ? "正在重置密码…" : "重置密码"}
            </Button>
            <button
              type="button"
              className="mf-entry-link"
              disabled={writeBlocked}
              onClick={() => {
                setMode("login");
                setFeedback(null);
                setCode("");
                setPassword("");
                setConfirmPassword("");
              }}
            >
              返回登录
            </button>
          </div>
        </form>
      </EntryScene>
    );
  }

  return (
    <EntryScene mode="login">
      <form
        className="mf-entry-form"
        onSubmit={submitLogin}
        aria-busy={submitting || verifying || pending !== null}
      >
        <EntryIntro title="登录" />
        <TextField
          id="login-username"
          label="账号"
          autoComplete="username"
          spellCheck={false}
          value={username}
          onChange={(event) => setUsername(event.target.value)}
        />
        <EntryPasswordField
          id="login-password"
          label="密码"
          autoComplete="current-password"
          value={password}
          reveal
          onChange={setPassword}
        />
        <div className="mf-entry-options">
          <label className="mf-checkbox mf-entry-remember">
            <input
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
            />
            在此设备保持登录
          </label>
          <button
            type="button"
            className="mf-entry-link"
            disabled={writeBlocked}
            onClick={() => {
              setMode("reset");
              setFeedback(null);
              setCode("");
              setPassword("");
              setConfirmPassword("");
            }}
          >
            忘记密码？
          </button>
        </div>
        {feedbackBanner}
        <div className="mf-entry-actions">
          <Button
            type="submit"
            className="mf-button mf-button-primary mf-entry-submit"
            disabled={writeBlocked}
          >
            {submitting ? "正在登录…" : "登录"}
          </Button>
        </div>
      </form>
    </EntryScene>
  );
}
