import { useEffect, useRef } from "react";

/**
 * While a bounded card opening is still silent, nothing owns the keyboard.
 * Escape ends that opening in place before any compact card is painted; once
 * the card is visible its own modal layer owns the normal exit gesture.
 */
export function useSilentOpeningEscape(
  phase: string,
  onCancel: () => void,
): void {
  const cancelRef = useRef(onCancel);
  useEffect(() => {
    cancelRef.current = onCancel;
  });
  useEffect(() => {
    if (phase !== "reading") return undefined;
    const handle = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      cancelRef.current();
    };
    document.addEventListener("keydown", handle, true);
    return () => document.removeEventListener("keydown", handle, true);
  }, [phase]);
}
