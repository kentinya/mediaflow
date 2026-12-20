import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useAuthGeneration } from "../api/auth-context";
import { authStore } from "../api/auth-store";
import { historyEntryKeyFromState } from "../navigation/history-entry";
import { READ_REVEAL_LIST_DELAY_MS, useReadReveal } from "./read-reveal";

/** Keep pending selection scoped to the current location and principal. */
export function useWorkspaceSwitchIntent<T extends string>(enabled = true) {
  const router = useRouter();
  const location = useLocation();
  const generation = useAuthGeneration();
  const href = location.href;
  const entry = historyEntryKeyFromState(location.state);
  const intent = useRef(0);
  const [request, setRequest] = useState<{
    target: T;
    href: string;
    entry: string | null;
    generation: number;
  } | null>(null);
  const pending =
    enabled &&
    request?.href === href &&
    request.entry === entry &&
    request.generation === generation
      ? request.target
      : null;
  if (request !== null && pending === null) setRequest(null);

  useLayoutEffect(
    () => () => {
      intent.current += 1;
    },
    [href, entry, generation, enabled],
  );

  const cancel = useCallback(() => {
    intent.current += 1;
    setRequest(null);
  }, []);

  // Read the live router location at completion, not the render snapshot.
  const isCurrentLocation = useCallback(() => {
    const current = router.state.location;
    return (
      enabled &&
      authStore.getGeneration() === generation &&
      current.href === href &&
      historyEntryKeyFromState(current.state) === entry
    );
  }, [enabled, router, generation, href, entry]);

  function requestTarget(target: T) {
    const id = ++intent.current;
    setRequest({ target, href, entry, generation });
    return () => intent.current === id && isCurrentLocation();
  }

  return { pending, requestTarget, cancel, isCurrentLocation };
}

export function useWorkspaceSwitchWait(target: string | null): boolean {
  return useReadReveal(
    target !== null,
    READ_REVEAL_LIST_DELAY_MS,
    0,
    target ?? "",
  );
}

/** Await a query before switching; observer-driven lists use the same intent. */
export function useWorkspaceTabSwitch<T extends string>(enabled = true) {
  const { pending, requestTarget, cancel } =
    useWorkspaceSwitchIntent<T>(enabled);
  const waiting = useWorkspaceSwitchWait(pending);

  function switchTo(
    target: T,
    prepare: (() => Promise<unknown>) | undefined,
    commit: () => Promise<unknown>,
  ) {
    if (!enabled || pending === target) return;
    if (prepare === undefined) {
      cancel();
      void commit();
      return;
    }
    const isCurrent = requestTarget(target);
    void (async () => {
      try {
        await prepare();
      } catch {
        // The destination's query owns the failure and its recovery.
      }
      if (isCurrent()) {
        await commit();
        if (isCurrent()) cancel();
      }
    })();
  }

  return { pending, waiting: waiting ? pending : null, switchTo, cancel };
}
