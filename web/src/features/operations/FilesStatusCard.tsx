import type { RefObject } from "react";

type FilesStatusTone = "blue" | "green" | "amber" | "red" | "neutral";

/**
 * The status region shared by the Files overview and batch review. It shows
 * the current phase, feedback and waiting state.
 */
export function FilesStatusCard({
  tag,
  title,
  copy,
  tone = "blue",
  busy = false,
  icon,
  headingId,
  headingRef,
}: {
  readonly tag: string;
  readonly title: string;
  readonly copy: string;
  readonly tone?: FilesStatusTone;
  readonly busy?: boolean;
  readonly icon?: string;
  readonly headingId?: string;
  readonly headingRef?: RefObject<HTMLHeadingElement | null>;
}) {
  const symbol =
    icon ??
    (tone === "red"
      ? "!"
      : tone === "amber"
        ? "!"
        : tone === "green"
          ? "✓"
          : "≡");
  return (
    <div
      className={`mf-organize-status-card mf-organize-status-card-${tone}`}
      role="status"
      aria-busy={busy || undefined}
    >
      <span className="mf-organize-status-icon" aria-hidden="true">
        {busy ? <span className="mf-organize-status-spinner" /> : symbol}
      </span>
      <div className="mf-organize-status-copy">
        <p className="mf-organize-status-tag">
          {busy ? (
            <span className="mf-organize-status-dot" aria-hidden="true" />
          ) : null}
          {tag}
        </p>
        <h3
          id={headingId}
          ref={headingRef}
          tabIndex={headingId === undefined ? undefined : -1}
          className="mf-organize-status-title"
        >
          {title}
        </h3>
        <p className="mf-organize-status-text">{copy}</p>
      </div>
    </div>
  );
}
