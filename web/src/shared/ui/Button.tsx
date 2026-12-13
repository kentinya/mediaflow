import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: "primary" | "secondary" | "danger";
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
  /** The element itself, so an owner can move focus to this control. */
  readonly ref?: Ref<HTMLButtonElement>;
}

export function Button({
  variant = "primary",
  children,
  progress,
  ref,
  className,
  ...rest
}: ButtonProps) {
  // A caller's own class names join the shared button classes instead of
  // replacing them: the shared geometry, colour and progress rules always own
  // the control.
  const classes = (extra: string) =>
    extra === "" || extra === undefined
      ? `mf-button mf-button-${variant}`
      : `mf-button mf-button-${variant} ${extra}`;
  if (progress === undefined) {
    return (
      <button ref={ref} className={classes(className ?? "")} {...rest}>
        {children}
      </button>
    );
  }
  return (
    <button
      ref={ref}
      className={classes(
        className === undefined
          ? "mf-command-button"
          : `mf-command-button ${className}`,
      )}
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
