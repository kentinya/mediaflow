import { useCallback, useEffect, useRef, useState } from "react";

export function useStorageToast() {
  const [storageToast, setStorageToast] = useState<{
    readonly sequence: number;
    readonly messages: readonly {
      readonly text: string;
      readonly warning: boolean;
      readonly timeout: boolean;
    }[];
    readonly corner: boolean;
  } | null>(null);
  const storageToastSequenceRef = useRef(0);
  const showStorageToast = useCallback(
    (
      message: string | readonly string[],
      warning = false,
      timeout = false,
      corner = false,
    ) => {
      storageToastSequenceRef.current += 1;
      const texts = typeof message === "string" ? [message] : message;
      setStorageToast({
        sequence: storageToastSequenceRef.current,
        messages: texts.map((text) => ({ text, warning, timeout })),
        // Every timeout is a corner notice, including the unconfirmed-command
        // timeout that carries no explicit corner flag.
        corner: corner || timeout,
      });
    },
    [],
  );

  useEffect(() => {
    if (storageToast === null) return undefined;
    const timer = window.setTimeout(() => {
      setStorageToast((current) =>
        current?.sequence === storageToast.sequence ? null : current,
      );
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [storageToast]);

  const clearStorageToast = useCallback(() => setStorageToast(null), []);
  return { storageToast, showStorageToast, clearStorageToast };
}

export type ShowStorageToast = ReturnType<
  typeof useStorageToast
>["showStorageToast"];

export function StorageToast({
  storageToast,
}: {
  readonly storageToast: ReturnType<typeof useStorageToast>["storageToast"];
}) {
  return (
    <>
      {storageToast !== null && (
        <div
          className={`mf-storage-success-feedback${storageToast.corner ? " is-corner" : ""}`}
          aria-live="polite"
        >
          {storageToast.messages.map((message, index) => (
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
                    {message.warning ? (storageToast.corner ? "×" : "!") : "✓"}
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
