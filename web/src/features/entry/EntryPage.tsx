import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  useAuthAccount,
  useFirstAdministratorRequired,
  useIntendedPath,
  useIntendedSearch,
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

function feedbackFrom(error: unknown): Feedback {
  if (error instanceof AuthApiError) {
    return {
      kind: "error",
      title: error.message,
      message: error.details.durableState ?? "No account or session changed.",
      nextAction:
        error.details.nextAction ??
        "Correct the highlighted input and submit the form again.",
    };
  }
  return {
    kind: "error",
    title: "The request could not be completed.",
    message: "The result of the submitted request was not confirmed.",
    nextAction:
      "Check the current account and session state before submitting the form again.",
  };
}

function setupAlreadyCreatedFeedback(configurationRequired: boolean): Feedback {
  // Whichever setup submission reached the server first created the only
  // administrator.  A competing submission and its credentials are rejected,
  // so the guidance must send the operator to the existing account instead of
  // the login name and password still in this form.
  return {
    kind: "warning",
    title: "The first administrator is already created.",
    message:
      "Setup is complete, but this browser does not have a signed-in session. Only the setup submission that completed created the administrator account.",
    nextAction: configurationRequired
      ? "Sign in with the existing administrator account to continue to System Settings. Use the login name and password from the setup that completed."
      : "Sign in with the existing administrator account. Use the login name and password from the setup that completed.",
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
  const intendedPath = useIntendedPath();
  const intendedSearch = useIntendedSearch();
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
          title: "First-administrator setup is still pending.",
          message:
            "The current server state still requires a first administrator. The submitted request has not been confirmed and may still complete.",
          nextAction:
            options.manual === true
              ? "The original submission is still unconfirmed. Use a new setup code to finish setup explicitly, or check again after the original request finishes."
              : "Check the current status again after the submitted request finishes. The original submission is never replayed.",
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
          title: "You are not signed in.",
          message:
            "The server did not confirm a session for this browser; the sign-in request did not finish.",
          nextAction:
            "Enter the password and sign in again. Your login name and intended page are kept.",
        });
        return;
      }
      setMode("login");
      setFeedback({
        kind: "warning",
        title: "The password reset result is not confirmed.",
        message:
          "This browser is signed out. The reset may or may not have been applied.",
        nextAction:
          "Sign in with the new password you set. If it is not accepted, issue a new reset code on the host and use the reset code form.",
      });
    } catch {
      setStatusUnavailable(true);
      setFeedback({
        kind: "unknown",
        title: "The request result is unknown.",
        message:
          "The current account and session state could not be read, so the submitted request cannot be confirmed.",
        nextAction:
          "Do not reuse a one-time code. Check the current status again when the service is reachable.",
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
          title: "Enter a new setup code.",
          message:
            "The server still has no first administrator. The previous setup code and passwords were cleared; the login name is kept.",
          nextAction:
            "Issue a new setup code on the MediaFlow host, open the guidance below, and submit the form once with that code.",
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
        title: "The request result is unknown.",
        message:
          "The current account and session state could not be read, so the submitted request cannot be confirmed.",
        nextAction:
          "Do not reuse a one-time code. Check the current status again when the service is reachable.",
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
      title: "The request result is unknown.",
      message:
        "MediaFlow did not return a confirmed result. The submitted request may already have taken effect.",
      nextAction:
        "Checking the current account and session state before anything is submitted again.",
    });
    void verifySubmission(journey);
  };

  if (status === "restoring") {
    return (
      <EntryScene mode="checking">
        <EntryIntro title="Checking sign-in">
          <p>Restoring the current MediaFlow session for this browser.</p>
        </EntryIntro>
        <p className="mf-entry-waiting" role="status">
          <span className="mf-entry-spinner" aria-hidden="true" />
          Reading the current account state…
        </p>
      </EntryScene>
    );
  }

  if (status === "authenticated" && account !== null) {
    return (
      <EntryScene mode="authenticated">
        <EntryIntro title={`Signed in as ${account.username}`}>
          <p>The session is active. Continuing to your MediaFlow page.</p>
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
            Continue
          </Button>
        </div>
      </EntryScene>
    );
  }

  if (restoreError !== null) {
    return (
      <EntryScene mode="unavailable">
        <EntryIntro title="MediaFlow is unavailable">
          <p>
            The sign-in state could not be checked. No account or session change
            was made.
          </p>
          <p>Check that the service is running, then retry the check.</p>
        </EntryIntro>
        <div className="mf-entry-actions">
          <Button onClick={() => authStore.beginSessionRestore()}>Retry</Button>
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
        setFeedback(feedbackFrom(error));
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
        title: "The passwords do not match.",
        message: "No account or session changed.",
        nextAction: "Enter the same password in both fields and submit again.",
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
        setFeedback(feedbackFrom(error));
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
        title: "The passwords do not match.",
        message: "No password or session changed.",
        nextAction:
          "Enter the same new password in both fields and submit again.",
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
        title: "Password reset.",
        message: "Every existing Web session for the account was revoked.",
        nextAction: "Sign in with the new password.",
      });
    } catch (error) {
      setCode("");
      setPassword("");
      setConfirmPassword("");
      if (error instanceof AuthUnknownOutcomeError) {
        beginUnknownRecovery("reset");
      } else {
        setFeedback(feedbackFrom(error));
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
                ? "Checking current status…"
                : statusUnavailable
                  ? "Check current status again"
                  : "Check current status"}
            </Button>
            {pending === "setup" && setupRecoveryAvailable ? (
              <Button
                type="button"
                variant="secondary"
                disabled={verifying}
                onClick={() => void beginNewSetup()}
              >
                Use a new setup code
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
          <EntryIntro title="Create first administrator">
            <p>
              Issue a one-time setup code on the MediaFlow host, then enter it
              here. It can create only one first administrator for this instance
              and cannot be recovered later.
            </p>
          </EntryIntro>
          <EntryHostHelp kind="setup" />
          <TextField
            id="setup-code"
            label="One-time setup code"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
          <TextField
            id="setup-username"
            label="Login name"
            autoComplete="username"
            spellCheck={false}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
          <EntryPasswordField
            id="setup-password"
            label="Password"
            autoComplete="new-password"
            value={password}
            reveal
            onChange={setPassword}
          />
          <EntryPasswordField
            id="setup-confirm-password"
            label="Confirm password"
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
            Keep me signed in on this device
          </label>
          {feedbackBanner}
          <div className="mf-entry-actions">
            <Button
              type="submit"
              className="mf-button mf-button-primary mf-entry-submit"
              disabled={writeBlocked}
            >
              {submitting ? "Creating administrator…" : "Create administrator"}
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
          <EntryIntro title="Reset password with a host code">
            <p>
              Issue a one-time reset code for the account on the MediaFlow host,
              then choose a new password. The reset revokes every existing Web
              session for that account.
            </p>
          </EntryIntro>
          <EntryHostHelp kind="reset" />
          <TextField
            id="reset-code"
            label="One-time reset code"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
          <EntryPasswordField
            id="reset-password"
            label="New password"
            autoComplete="new-password"
            value={password}
            reveal
            onChange={setPassword}
          />
          <EntryPasswordField
            id="reset-confirm-password"
            label="Confirm new password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={setConfirmPassword}
          />
          {feedbackBanner}
          <div className="mf-entry-actions">
            <Button
              type="submit"
              className="mf-button mf-button-primary mf-entry-submit"
              disabled={writeBlocked}
            >
              {submitting ? "Resetting password…" : "Reset password"}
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
              Back to sign in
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
        <EntryIntro title="Sign in">
          <p>
            Use the MediaFlow account for this instance. The session stays in a
            server-issued HttpOnly cookie and continues after a refresh or a new
            tab on this device.
          </p>
        </EntryIntro>
        <TextField
          id="login-username"
          label="Login name"
          autoComplete="username"
          spellCheck={false}
          placeholder="Enter your login name"
          value={username}
          onChange={(event) => setUsername(event.target.value)}
        />
        <EntryPasswordField
          id="login-password"
          label="Password"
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
            Keep me signed in on this device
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
            Forgot password?
          </button>
        </div>
        {intendedPath !== null && !setupCompletedHere ? (
          <p className="mf-entry-context">
            After signing in you will return to {intendedPath}
            {intendedSearch ? `?${intendedSearch}` : ""}. The intended page is
            only restored; no prior write or media effect is replayed.
          </p>
        ) : null}
        {feedbackBanner}
        <div className="mf-entry-actions">
          <Button
            type="submit"
            className="mf-button mf-button-primary mf-entry-submit"
            disabled={writeBlocked}
          >
            {submitting ? "Signing in…" : "Sign in"}
          </Button>
        </div>
      </form>
    </EntryScene>
  );
}
