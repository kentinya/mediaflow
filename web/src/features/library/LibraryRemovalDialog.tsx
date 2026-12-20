import { useEffect, type ReactNode } from "react";
import { useModalLayer } from "../../shared/ui/modal-card";

export function LibraryRemovalDialog({
  title,
  onClose,
  children,
  footer,
  busy,
}: {
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly footer: ReactNode;
  readonly busy?: boolean;
}) {
  const { layerRef } = useModalLayer({
    onEscape: onClose,
    escapeDisabled: () => busy === true,
  });
  useEffect(() => {
    layerRef.current?.querySelector("button")?.focus();
  }, [layerRef]);
  return (
    <div className="mf-dialog-overlay" ref={layerRef}>
      <div
        className="mf-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="mf-dialog-header">
          <h3>{title}</h3>
          <button
            type="button"
            className="mf-dialog-close"
            aria-label={"关闭" + title}
            disabled={busy}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="mf-dialog-body">{children}</div>
        <div className="mf-dialog-footer">{footer}</div>
      </div>
    </div>
  );
}
