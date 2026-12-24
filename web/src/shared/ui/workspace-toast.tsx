import { useCallback, useEffect, useRef, useState } from "react";

export function useWorkspaceToast() {
  const [toast, setToast] = useState<{
    readonly sequence: number;
    readonly messages: readonly {
      readonly text: string;
      readonly warning: boolean;
      readonly timeout: boolean;
    }[];
    readonly corner: boolean;
  } | null>(null);
  const sequenceRef = useRef(0);
  const showToast = useCallback(
    (
      message: string | readonly string[],
      warning = false,
      timeout = false,
      corner = false,
    ) => {
      sequenceRef.current += 1;
      const texts = typeof message === "string" ? [message] : message;
      setToast({
        sequence: sequenceRef.current,
        messages: texts.map((text) => ({ text, warning, timeout })),
        // Every timeout is a corner notice, including the unconfirmed-command
        // timeout that carries no explicit corner flag.
        corner: corner || timeout,
      });
    },
    [],
  );

  useEffect(() => {
    if (toast === null) return undefined;
    const timer = window.setTimeout(() => {
      setToast((current) =>
        current?.sequence === toast.sequence ? null : current,
      );
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const clearToast = useCallback(() => setToast(null), []);
  return { toast, showToast, clearToast };
}

export type ShowWorkspaceToast = ReturnType<
  typeof useWorkspaceToast
>["showToast"];

export function WorkspaceToast({
  toast,
}: {
  readonly toast: ReturnType<typeof useWorkspaceToast>["toast"];
}) {
  return (
    <>
      {toast !== null && (
        <div
          className={`mf-storage-success-feedback${toast.corner ? " is-corner" : ""}`}
          aria-live="polite"
        >
          {toast.messages.map((message, index) => (
            <div
              className={`mf-storage-success-toast${message.warning ? " is-warning" : ""}${message.timeout ? " is-timeout" : ""}`}
              key={`${message.text}-${index}`}
              role="status"
            >
              {message.timeout ? (
                message.text
              ) : (
                <>
                  <span aria-hidden="true">
                    {message.warning ? (toast.corner ? "×" : "!") : "✓"}
                  </span>
                  <span>{message.text}</span>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
