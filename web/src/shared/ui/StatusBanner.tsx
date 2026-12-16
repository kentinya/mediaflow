import type { CSSProperties, ReactNode, Ref } from "react";

export type StatusVariant = "info" | "success" | "warning" | "error";

export interface StatusBannerProps {
  readonly variant: StatusVariant;
  readonly title: string;
  readonly className?: string;
  readonly ariaHidden?: boolean;
  /** The measured empty slot shown while a revealed read hint exits. */
  readonly placeholderStyle?: CSSProperties;
  readonly elementRef?: Ref<HTMLElement>;
  readonly children?: ReactNode;
}

/**
 * Shared bounded status presentation for loading, empty, error,
 * unauthorized and forbidden states. Content is project-authored text;
 * it never renders raw exceptions, headers, tokens or provider payloads.
 */
export function StatusBanner({
  variant,
  title,
  className,
  ariaHidden = false,
  placeholderStyle,
  elementRef,
  children,
}: StatusBannerProps) {
  if (placeholderStyle !== undefined) {
    return (
      <section
        ref={elementRef}
        className={`mf-status mf-status-${variant} mf-read-wait-hidden${className ? ` ${className}` : ""}`}
        style={placeholderStyle}
        aria-hidden="true"
      />
    );
  }
  return (
    <section
      ref={elementRef}
      className={`mf-status mf-status-${variant}${className ? ` ${className}` : ""}`}
      role={variant === "error" ? "alert" : "status"}
      aria-hidden={ariaHidden || undefined}
    >
      <h2>{title}</h2>
      {children}
    </section>
  );
}
