/**
 * One shared read-back state machine for post-command configuration lists.
 *
 * The first confirmed command result starts its read-only inventory read at
 * once. The card exit decides when the retained list hands over: a read that
 * already settled is presented immediately; otherwise the old list stays
 * mounted and unchanged for 200 ms after the card closes, then the list region
 * shows its bounded waiting mark. A failed read keeps its failure mark and
 * schedules one silent read-only retry after one second. A manual retry starts
 * a new generation immediately even while the silent retry is in flight,
 * cancels the pending silent retry and makes every older answer stale.
 * Changing the page scope, the account or unmounting discards all of it.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { authStore } from "../api/auth-store";
import { READ_REVEAL_MINIMUM_MS, useReadReveal } from "./read-reveal";

export const INVENTORY_READBACK_REVEAL_MS = 200;
export const INVENTORY_READBACK_RETRY_MS = 1_000;

export type InventoryReadbackPhase = "idle" | "reading" | "done" | "failed";

interface ReadbackState<T> {
  readonly scope: string;
  readonly phase: InventoryReadbackPhase;
  readonly exitComplete: boolean;
  readonly immediate: boolean;
  readonly result: T | null;
  /** An earlier attempt for this same command failed before this result. */
  readonly recovered: boolean;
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
  /** A failure happened before the current result, so no highlight replays. */
  readonly recovered: boolean;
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
  readonly accept?: (value: T) => boolean;
  /** Whether an initial read failure schedules the one silent retry. */
  readonly retryOnFailure?: () => boolean;
}

function initialState<T>(scope: string): ReadbackState<T> {
  return {
    scope,
    phase: "idle",
    exitComplete: false,
    immediate: false,
    result: null,
    recovered: false,
  };
}

export function useInventoryReadback<T>(
  options: InventoryReadbackOptions<T>,
): InventoryReadback<T> {
  const { scopeKey } = options;
  const [state, setState] = useState<ReadbackState<T>>(() =>
    initialState<T>(scopeKey),
  );
  if (state.scope !== scopeKey) {
    setState(initialState<T>(scopeKey));
  }
  const readRef = useRef(options.read);
  const acceptRef = useRef(options.accept ?? (() => true));
  const retryOnFailureRef = useRef(options.retryOnFailure ?? (() => true));
  useEffect(() => {
    readRef.current = options.read;
    acceptRef.current = options.accept ?? (() => true);
    retryOnFailureRef.current = options.retryOnFailure ?? (() => true);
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
  }, [scopeKey, clearTimer]);

  const runRead = useCallback(
    function runRead(
      sequence: number,
      scope: string,
      origin: "initial" | "silent" | "manual",
    ): void {
      const fail = () => {
        if (!owns(sequence, scope)) return;
        setState((previous) =>
          previous.scope === scope
            ? {
                ...previous,
                phase: "failed",
                result: null,
                recovered: true,
                immediate: false,
              }
            : previous,
        );
        if (origin === "initial" && retryOnFailureRef.current()) {
          clearTimer();
          timerRef.current = window.setTimeout(() => {
            timerRef.current = null;
            if (!owns(sequence, scope)) return;
            runRead(sequence, scope, "silent");
          }, INVENTORY_READBACK_RETRY_MS);
        }
      };
      void Promise.resolve()
        .then(() => readRef.current())
        .then(
          (value) => {
            if (!owns(sequence, scope)) return;
            if (!acceptRef.current(value)) {
              fail();
              return;
            }
            clearTimer();
            setState((previous) =>
              previous.scope === scope
                ? {
                    ...previous,
                    phase: "done",
                    result: value,
                    immediate: false,
                  }
                : previous,
            );
          },
          () => fail(),
        );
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
      exitComplete: false,
      immediate: false,
      result: null,
      recovered: false,
    });
    runRead(sequence, scope, "initial");
  }, [clearTimer, runRead]);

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
            exitComplete: true,
            immediate: true,
            result: null,
            recovered: true,
          }
        : previous,
    );
    runRead(sequence, scope, "manual");
  }, [clearTimer, runRead]);

  const reset = useCallback(() => {
    sequenceRef.current += 1;
    clearTimer();
    setState((previous) => ({
      ...previous,
      phase: "idle",
      exitComplete: false,
      immediate: false,
      result: null,
      recovered: false,
    }));
  }, [clearTimer]);

  const waitingRevealed = useReadReveal(
    state.phase === "reading" && state.exitComplete && !state.immediate,
    INVENTORY_READBACK_REVEAL_MS,
    READ_REVEAL_MINIMUM_MS,
    state.scope,
  );
  return {
    phase: state.phase,
    result: state.result,
    active: state.phase !== "idle",
    exitComplete: state.exitComplete,
    showWaiting:
      state.phase === "reading" &&
      state.exitComplete &&
      (state.immediate || waitingRevealed),
    blockInteractions: state.phase === "reading" && state.exitComplete,
    recovered: state.recovered,
    start,
    exitCompleteMark,
    retry,
    reset,
  };
}
