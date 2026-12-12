/**
 * One floating submission message for the Automation form cards.
 *
 * The message floats over the form without moving the fields or footer.
 * It is keyboard reachable and dismissible; a conflict that still needs
 * attention can be reopened from the same position.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";

export type AutomationFormMessageTone = "error" | "warning" | "info";

export type AutomationReviewState = "conflict" | "changed" | "failed";

/** The fixed review copy shared by the three Automation save cards. */
export const AUTOMATION_REVIEW_COPY: Readonly<
  Record<
    AutomationReviewState,
    { readonly title: string; readonly body: string }
  >
> = {
  conflict: {
    title: "配置已更新，未保存",
    body: "输入已保留。请先核对当前配置。",
  },
  changed: {
    title: "当前配置已被修改",
    body: "本次输入不会覆盖新配置。请关闭后从清单重新打开。",
  },
  failed: {
    title: "暂无法核对",
    body: "请重新读取当前配置。",
  },
};

export interface AutomationFormMessageProps {
  /** Identity of the current message; a new value re-opens the layer. */
  readonly messageKey: string;
  readonly tone: AutomationFormMessageTone;
  readonly title: string;
  readonly children?: ReactNode;
  /** Action controls rendered inside the message (keys are the caller's). */
  readonly actions?: ReactNode;
  /** The message carries a decision that stays open after dismissal. */
  readonly reopenable?: boolean;
  /**
   * Move the keyboard to the message when a new one appears. A correction that
   * names an exact field moves focus there instead and leaves this false.
   */
  readonly autoFocus?: boolean;
  /** Stable id for a caller that moves focus to the message itself. */
  readonly id?: string;
  /**
   * Marks the layer's zero-height anchor as the card's submission-attention
   * region, so the card keeps one identifiable place for its command state.
   */
  readonly attentionAttribute?: "create" | "edit";
}

export function AutomationFormMessage({
  messageKey,
  tone,
  title,
  children,
  actions,
  reopenable = false,
  autoFocus = false,
  id,
  attentionAttribute,
}: AutomationFormMessageProps) {
  const [dismissed, setDismissed] = useState(false);
  const [shownKey, setShownKey] = useState(messageKey);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const reopenRef = useRef<HTMLButtonElement | null>(null);

  if (shownKey !== messageKey) {
    // A new outcome is a new message: it is shown even when the operator
    // closed the previous one.
    setShownKey(messageKey);
    setDismissed(false);
  }

  useEffect(() => {
    if (messageKey === "none" || !autoFocus) return;
    // The layer replaces an in-body block, so it announces itself without
    // scrolling the reading column behind it. A field the operator is already
    // working in keeps its focus: a refusal they must correct stays there.
    const box = boxRef.current;
    if (box === null) return;
    const active = document.activeElement;
    const dialog = box.closest('[role="dialog"]');
    if (
      active !== null &&
      active !== document.body &&
      active !== box &&
      dialog !== null &&
      dialog.contains(active)
    ) {
      return;
    }
    box.focus({ preventScroll: true });
  }, [autoFocus, messageKey]);

  const dismiss = () => {
    const held = boxRef.current?.contains(document.activeElement) === true;
    setDismissed(true);
    if (!held) return;
    window.requestAnimationFrame(() => {
      if (reopenable) {
        reopenRef.current?.focus({ preventScroll: true });
        return;
      }
      document
        .querySelector<HTMLElement>('[role="dialog"] footer button')
        ?.focus({ preventScroll: true });
    });
  };

  return (
    <div
      className="mf-automation-form-message-anchor"
      {...(attentionAttribute === undefined
        ? {}
        : attentionAttribute === "create"
          ? { "data-automation-create-attention": "true" }
          : { "data-automation-edit-attention": "true" })}
    >
      {!dismissed && messageKey !== "none" && (
        <div
          ref={boxRef}
          id={id}
          className="mf-automation-form-message"
          data-tone={tone}
          role="group"
          aria-label="提交反馈"
          tabIndex={-1}
        >
          <span className="mf-automation-form-message-mark" aria-hidden="true">
            {tone === "info" ? "✓" : "!"}
          </span>
          <div className="mf-automation-form-message-content">
            <div role={tone === "info" ? "status" : "alert"}>
              <strong>{title}</strong>
              {children}
            </div>
            {actions !== undefined && actions !== null && (
              <div className="mf-actions">{actions}</div>
            )}
          </div>
          <button
            type="button"
            className="mf-modal-close"
            aria-label="关闭提交提示"
            onClick={dismiss}
          >
            ×
          </button>
        </div>
      )}
      {dismissed && reopenable && (
        <button
          ref={reopenRef}
          type="button"
          className="mf-automation-form-message-reopen"
          onClick={() => setDismissed(false)}
        >
          查看待处理提示
        </button>
      )}
    </div>
  );
}
