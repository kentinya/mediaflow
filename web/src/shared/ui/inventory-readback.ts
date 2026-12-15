/**
 * One shared read-back state machine for post-command configuration lists.
 *
 * A confirmed command starts its read-only inventory read at once. The card
 * exit decides when the retained list may hand over: a read already settled is
 * presented immediately, otherwise the old list stays mounted and unchanged
 * until 400 ms after the card closes. A failed first read keeps its failure
 * mark and schedules one silent read-only retry after one second. A manual
 * retry starts a new generation immediately, cancels the pending silent retry
 * and makes every older in-flight answer stale. Changing the page scope, the
 * account or unmounting discards all of it.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { authStore } from "../api/auth-store";
import { useReadReveal } from "./read-reveal";

export const INVENTORY_READBACK_REVEAL_MS = 400;
export const INVENTORY_READBACK_RETRY_MS = 1_000;

export type InventoryReadbackPhase = "idle" | "reading" | "done" | "failed";

interface ReadbackState<T> {
  readonly scope: string;
  readonly phase: InventoryReadbackPhase;
  readonly sequence: number;
  readonly exitComplete: boolean;
  readonly immediate: boolean;
  readonly result: T | null;
  readonly silentRetried: boolean;
}

export interface InventoryReadback<T> {
  readonly phase: InventoryReadbackPhase;
  /** The settled successful list read; null unless `phase === "done"`. */
  readonly result: T | null;
  /** The card exit completed and a list-changing read still owns the region. */
  readonly active: boolean;
  readonly exitComplete: boolean;
  /** The real list region currently shows its bounded waiting mark. */
  readonly showWaiting: boolean;
  /** The retained old rows drop activation without changing their look. */
  readonly blockInteractions: boolean;
  /** The card exit completed; announce the confirmed result once here. */
  readonly start: () => void;
  readonly exitCompleteMark: () => void;
  readonly retry: () => void;
  readonly reset: () => void;
}

export interface InventoryReadbackOptions<T> {
  /** Account, tab, filter and page identity. A change discards the old state. */
  readonly scopeKey: string;
  /** The page's actual list read; throw/reject on an unreadable list. */
  readonly read: () => Promise<T>;
  /** Whether a settled read may present the current list and result. */
  readonly accept: (value: T) => boolean;
}

export function useInventoryReadback<T>(
  options: InventoryReadbackOptions<T>,
): InventoryReadback<T> {
  const { scopeKey } = options;
  const [state, setState] = useState<ReadbackState<T>>({
    scope: scopeKey,
    phase: "idle",
    sequence: 0,
    exitComplete: false,
    immediate: false,
    result: null,
    silentRetried: false,
  });
  if (state.scope !== scopeKey) {
    setState({
      scope: scopeKey,
      phase: "idle",
      sequence: 0,
      exitComplete: false,
      immediate: false,
      result: null,
      silentRetried: false,
    });
  }
  const readRef = useRef(options.read);
  const acceptRef = useRef(options.accept);
  useEffect(() => {
    readRef.current = options.read;
    acceptRef.current = options.accept;
  });
  const sequenceRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const scopeRef = useRef(scopeKey);
  const tokenRef = useRef(authStore.getToken());
  const generationRef = useRef(authStore.getGeneration());
  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);
  const owns = useCallback(
    (sequence: number, scope: string) =>
      mountedRef.current &&
      sequenceRef.current === sequence &&
      scopeRef.current === scope &&
      authStore.getToken() === tokenRef.current &&
      authStore.getGeneration() === generationRef.current,
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sequenceRef.current += 1;
      clearTimer();
    };
  }, [clearTimer]);

  useEffect(() => {
    scopeRef.current = scopeKey;
    tokenRef.current = authStore.getToken();
    generationRef.current = authStore.getGeneration();
    sequenceRef.current += 1;
    clearTimer();
    setState({
      scope: scopeKey,
      phase: "idle",
      sequence: 0,
      exitComplete: false,
      immediate: false,
      result: null,
      silentRetried: false,
    });
  }, [scopeKey, clearTimer]);

  const startRead = useCallback(
    (sequence: number, scope: string, origin: "initial" | "silent" | "manual") => {
      void Promise.resolve()
        .then(() => readRef.current())
        .then(
          (value) => {
            if (!owns(sequence, scope)) return;
            if (!acceptRef.current(value)) {
              failed(sequence, scope, origin);
              return;
            }
            clearTimer();
            setState((previous) =>
              previous.scope === scope
                ? {
                    ...previous,
                    phase: "done",
                    result: value,
                    exitComplete: previous.exitComplete,
                    immediate: false,
                  }
                : previous,
            );
          },
          () => {
            if (!owns(sequence, scope)) return;
            failed(sequence, scope, origin);
          },
        );
      const failed = (
        failedSequence: number,
        failedScope: string,
        failedOrigin: "initial" | "silent" | "manual",
      ) => {
        if (!owns(failedSequence, failedScope)) return;
        setState((previous) =>
          previous.scope === failedScope
            ? {
                ...previous,
                phase: "failed",
                result: null,
              }
            : previous,
        );
        if (failedOrigin === "initial") {
          clearTimer();
          timerRef.current = window.setTimeout(() => {
            timerRef.current = null;
            if (!owns(failedSequence, failedScope)) return;
            startRead(failedSequence, failedScope, "silent");
          }, INVENTORY_READBACK_RETRY_MS);
        }
      };
    },
    [clearTimer, owns],
  );

  const start = useCallback(() => {
    const scope = scopeRef.current;
    const sequence = ++sequenceRef.current;
    tokenRef.current = authStore.getToken();
    generationRef.current = authStore.getGeneration();
    clearTimer();
    setState({
      scope,
      phase: "reading",
      sequence,
      exitComplete: false,
      immediate: false,
      result: null,
      silentRetried: false,
    });
    startRead(sequence, scope, "initial");
  }, [clearTimer, startRead]);

  const exitCompleteMark = useCallback(() => {
    const scope = scopeRef.current;
    setState((previous) =>
      previous.scope === scope && previous.phase !== "idle"
        ? { ...previous, exitComplete: true }
        : previous,
    );
  }, []);

  const retry = useCallback(() => {
    const scope = scopeRef.current;
    const sequence = ++sequenceRef.current;
    tokenRef.current = authStore.getToken();
    generationRef.current = authStore.getGeneration();
    clearTimer();
    setState((previous) =>
      previous.scope === scope
        ? {
            ...previous,
            phase: "reading",
            sequence,
            immediate: true,
            result: null,
            silentRetried: true,
          }
        : previous,
    );
    startRead(sequence, scope, "manual");
  }, [clearTimer, startRead]);

  const reset = useCallback(() => {
    sequenceRef.current += 1;
    clearTimer();
    setState((previous) => ({
      ...previous,
      phase: "idle",
      exitComplete: false,
      immediate: false,
      result: null,
    }));
  }, [clearTimer]);

  const waitingRevealed = useReadReveal(
    state.phase === "reading" && state.exitComplete && !state.immediate,
    INVENTORY_READBACK_REVEAL_MS,
  );
  const active = state.phase !== "idle";
  return {
    phase: state.phase,
    result: state.result,
    active,
    exitComplete: state.exitComplete,
    showWaiting:
      state.phase === "reading" &&
      state.exitComplete &&
      (state.immediate || waitingRevealed),
    blockInteractions: state.phase === "reading" && state.exitComplete,
    start,
    exitCompleteMark,
    retry,
    reset,
  };
}
