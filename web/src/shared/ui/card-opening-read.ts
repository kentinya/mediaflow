import { useEffect, useRef, useState } from "react";
import type { FetchLike } from "../api/api-request";

export const CARD_OPEN_TIMEOUT_MS = 8_000;

type CardRead = <T>(
  operation: (read: FetchLike) => Promise<T>,
  signal?: AbortSignal,
) => Promise<T>;

/** All reads for one opening share the same deadline, even if sequential. */
export function createCardReadDeadline(): CardRead {
  const deadline = performance.now() + CARD_OPEN_TIMEOUT_MS;
  return async (operation, signal) => {
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error("Card read timed out");
    const controller = new AbortController();
    const requestSignal = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error("Card read timed out"));
            controller.abort();
          }, remaining);
        }),
        operation((url, init) =>
          fetch(url, { ...init, signal: requestSignal }),
        ),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
}

export const readOpeningCard: CardRead = (operation, signal) =>
  createCardReadDeadline()(operation, signal);

/** Cap the whole opening, including dependencies that do not start together. */
export function useCardOpeningTimeout(settled: boolean): boolean {
  const [timedOut, setTimedOut] = useState(false);
  const finished = useRef(false);
  useEffect(() => {
    if (settled) finished.current = true;
    if (finished.current || timedOut) return;
    const timer = setTimeout(() => setTimedOut(true), CARD_OPEN_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [settled, timedOut]);
  return timedOut;
}
