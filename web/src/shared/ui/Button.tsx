import type { ButtonHTMLAttributes, ReactNode } from "react";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: "primary" | "secondary";
  /**
   * The main command's own progress state. Nothing is painted for the silent
   * first half second; once a caller sets this, the button alone carries the
   * spinner and its progress words, and stays that way for its minimum. Both
   * labels stay its accessible name, so the command never becomes unnamed.
   */
  readonly progress?: {
    readonly shown: boolean;
    readonly label: string;
    readonly idleLabel: string;
  };
  readonly children: ReactNode;
}

export function Button({
  variant = "primary",
  children,
  progress,
  ...rest
}: ButtonProps) {
  if (progress === undefined) {
    return (
      <button className={`mf-button mf-button-${variant}`} {...rest}>
        {children}
      </button>
    );
  }
  return (
    <button
      className={`mf-button mf-button-${variant} mf-command-button`}
      data-pending={progress.shown || undefined}
      aria-busy={progress.shown || undefined}
      aria-label={progress.shown ? progress.label : progress.idleLabel}
      {...rest}
    >
      <span className="mf-command-labels" aria-hidden="true">
        <span className="mf-command-idle">{children}</span>
        <span className="mf-command-progress">
          <span className="mf-command-spinner" />
          {progress.label}
        </span>
      </span>
    </button>
  );
}
