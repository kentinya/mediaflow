import { useRef, useState } from "react";
import type { ReactNode } from "react";

export type EntrySceneMode =
  "login" | "setup" | "reset" | "checking" | "unavailable" | "authenticated";

export interface EntrySceneProps {
  readonly mode: EntrySceneMode;
  readonly children: ReactNode;
}

/**
 * The shared frame of every root-entry state.
 *
 * The card is presentation only: authentication state, submissions, recovery
 * and continuation stay in EntryPage/AuthBoundary. The same frame covers the
 * session check, sign-in, first-administrator setup, password reset and the
 * bounded unavailable/authenticated states, so the entry does not swap
 * between unrelated shells while the server session is resolved.
 */
export function EntryScene({ mode, children }: EntrySceneProps) {
  return (
    <div className="mf-entry-stage">
      <section
        className="mf-entry-card"
        data-mode={mode}
        aria-labelledby="entry-view-title"
      >
        <div className="mf-entry-brand">
          <span className="mf-entry-brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M7 4.4 19.6 12 7 19.6z" fill="currentColor" />
            </svg>
          </span>
          <span className="mf-entry-brand-name">MediaFlow</span>
          <span className="mf-entry-brand-caption">影视媒体资源管理系统</span>
        </div>
        {children}
        <p className="mf-entry-card-foot">MediaFlow · 自托管</p>
      </section>
      <p className="mf-entry-page-foot">
        <span>MediaFlow</span>
        <span>影视媒体资源管理</span>
      </p>
    </div>
  );
}

export interface EntryIntroProps {
  readonly title: string;
  readonly children?: ReactNode;
}

/** One focusable level-one heading so screen changes never drop focus. */
export function EntryIntro({ title, children }: EntryIntroProps) {
  return (
    <header className="mf-entry-intro">
      <h1 id="entry-view-title" tabIndex={-1}>
        {title}
      </h1>
      {children}
    </header>
  );
}

export interface EntryPasswordFieldProps {
  readonly id: string;
  readonly label: string;
  readonly autoComplete: "current-password" | "new-password";
  readonly value: string;
  readonly reveal?: boolean;
  readonly onChange: (value: string) => void;
}

/**
 * Password input with the entry's optional reveal control.
 *
 * The input keeps its ordinary label, autocomplete and name so password
 * managers fill the same field they always did. Revealing changes only the
 * rendered input type; the value never leaves component memory.
 */
export function EntryPasswordField({
  id,
  label,
  autoComplete,
  value,
  reveal = false,
  onChange,
}: EntryPasswordFieldProps) {
  const [revealedValue, setRevealedValue] = useState<string | null>(null);
  // The value itself fences the reveal: clearing or replacing the password
  // hides it immediately without an effect or a second state transition.
  const visible = value !== "" && revealedValue === value;
  return (
    <div className="mf-field mf-entry-password-field">
      <label htmlFor={id}>{label}</label>
      <div className="mf-entry-password-input">
        <input
          id={id}
          name={id}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          spellCheck={false}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        {reveal ? (
          <button
            type="button"
            className="mf-entry-reveal"
            aria-label={visible ? "Hide characters" : "Show characters"}
            aria-pressed={visible}
            onClick={() => setRevealedValue(visible ? null : value)}
          >
            {visible ? (
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M3 4l18 16M9 6.5A10 10 0 0 1 12 6.2c6.1 0 9.5 5.8 9.5 5.8a15 15 0 0 1-3 3.3m-3 1.9a10 10 0 0 1-3.5.6c-6.1 0-9.5-5.8-9.5-5.8a15 15 0 0 1 3.3-3.4" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M2.5 12s3.4-5.8 9.5-5.8 9.5 5.8 9.5 5.8-3.4 5.8-9.5 5.8S2.5 12 2.5 12Z" />
                <circle cx="12" cy="12" r="2.4" />
              </svg>
            )}
          </button>
        ) : null}
      </div>
    </div>
  );
}

const SETUP_COMMANDS = [
  {
    label: "Docker Compose",
    command:
      "docker compose exec -T api python -m mediaflow.host_operations issue-setup-code",
  },
  {
    label: "Source installation",
    command: ".venv/bin/python -m mediaflow.host_operations issue-setup-code",
  },
] as const;

const RESET_COMMANDS = [
  {
    label: "Docker Compose",
    command:
      "docker compose exec -T api python -m mediaflow.host_operations issue-reset-code --username <name>",
  },
  {
    label: "Source installation",
    command:
      ".venv/bin/python -m mediaflow.host_operations issue-reset-code --username <name>",
  },
] as const;

/**
 * Keyboard-expandable host-code guidance shared by setup and reset.
 *
 * Commands are project-authored text. The copy action writes the visible
 * command only; the one-time code typed into the form is never copied,
 * persisted or sent anywhere except its own authentication endpoint.
 */
export function EntryHostHelp({ kind }: { readonly kind: "setup" | "reset" }) {
  const commands = kind === "setup" ? SETUP_COMMANDS : RESET_COMMANDS;
  const [copyState, setCopyState] = useState<{
    readonly command: string;
    readonly state: "copied" | "selected";
  } | null>(null);
  const preRefs = useRef<Record<string, HTMLPreElement | null>>({});
  const copyCommand = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      setCopyState({ command, state: "copied" });
    } catch {
      const pre = preRefs.current[command];
      if (pre !== null) {
        const range = document.createRange();
        range.selectNodeContents(pre);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      setCopyState({ command, state: "selected" });
    }
  };
  return (
    <details className="mf-entry-host-help">
      <summary>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="2.8" y="4.8" width="18.4" height="14.4" rx="2" />
          <path d="m7.5 9 3 3-3 3m6.5 0h3" />
        </svg>
        <span>
          {kind === "setup"
            ? "How to get a setup code"
            : "How to get a reset code"}
        </span>
        <svg
          className="mf-entry-host-toggle"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </summary>
      <div className="mf-entry-host-body">
        <p>
          Run the matching command on the MediaFlow host in the project
          directory. The code is valid for 15 minutes and can be used once.
        </p>
        {commands.map(({ label, command }) => (
          <div className="mf-entry-command" key={command}>
            <strong>{label}</strong>
            <button
              type="button"
              className="mf-entry-copy"
              aria-label={`Copy ${label} command`}
              onClick={() => void copyCommand(command)}
            >
              {copyState?.command === command
                ? copyState.state === "copied"
                  ? "Copied"
                  : "Selected"
                : "Copy command"}
            </button>
            <pre
              ref={(node) => {
                preRefs.current[command] = node;
              }}
            >
              {command}
            </pre>
          </div>
        ))}
        <p>
          A source installation uses the same <code>MEDIAFLOW_CONFIG</code> and{" "}
          <code>MEDIAFLOW_DATA_DIR</code> that started the API.
        </p>
      </div>
    </details>
  );
}
