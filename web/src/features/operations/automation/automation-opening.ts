/**
 * Bounded opening of the five Automation cards.
 *
 * The timing comes from the shared `startCardOpening`: the first half second
 * paints nothing, a fast read opens the complete card directly, a slower one
 * paints one compact loading card for at least half a second and hands the same
 * card over, and eight seconds without a result is the timeout. Every opening
 * is bound to one subject: changing the subject, leaving the page or a new
 * signed-in identity drops the previous answer instead of opening its card.
 */

import { useEffect, useRef, useState } from "react";
import {
  isUnauthorizedCardOpeningError,
  startCardOpening,
  type CardOpeningOutcome,
} from "../../../shared/ui/card-opening";
import type { FetchLike } from "../../../shared/api/api-request";
import { ApiReadError } from "../../../shared/api/api-errors";
import { authStore } from "../../../shared/api/auth-store";
import { useExpiredSignIn } from "../../../shared/auth/form-sign-in";

export type AutomationOpeningPhase =
  "reading" | "loading" | "ready" | "failed" | "timeout";

export type AutomationOpeningCardRead<T> = (fetchImpl: FetchLike) => Promise<T>;

export interface AutomationOpening<T> {
  /** `reading` mounts nothing; every later phase is the same one card. */
  readonly phase: AutomationOpeningPhase;
  /** The compact loading card was already on screen for this outcome. */
  readonly shown: boolean;
  readonly value: T | null;
  /** One bounded line naming why this opening failed, never an exception. */
  readonly detail: string | null;
}

interface OpeningState<T> {
  readonly subject: string;
  readonly phase: AutomationOpeningPhase;
  readonly shown: boolean;
  readonly value: T | null;
  readonly detail: string | null;
}

function initialOpening<T>(subject: string): OpeningState<T> {
  return {
    subject,
    phase: "reading",
    shown: false,
    value: null,
    detail: null,
  };
}

/**
 * A clear opening failure names only what the operator needs to act on.
 * Permission and authority are never folded into a generic read failure.
 */
function valueCategory(value: unknown): "unauthorized" | "forbidden" | null {
  if (isUnauthorizedCardOpeningError(value)) return "unauthorized";
  if (value === null || typeof value !== "object") return null;
  const record = value as {
    readonly status?: unknown;
    readonly code?: unknown;
    readonly category?: unknown;
    readonly failure?: unknown;
  };
  if (
    record.category === "forbidden" ||
    record.status === 403 ||
    record.code === "forbidden"
  ) {
    return "forbidden";
  }
  if (record.failure !== null && typeof record.failure === "object") {
    const failure = record.failure as { readonly kind?: unknown };
    if (failure.kind === "forbidden") return "forbidden";
  }
  return null;
}

export function automationOpeningFailureDetail(
  errors: readonly unknown[],
): string {
  if (errors.some((error) => valueCategory(error) === "forbidden")) {
    return "当前身份没有读取这张卡的权限。";
  }
  return "无法读取当前配置；关闭后从原入口重新打开。";
}

export function automationOpeningUnauthorized(
  errors: readonly unknown[],
): boolean {
  return errors.some(
    (error) =>
      (error instanceof ApiReadError && error.category === "unauthorized") ||
      valueCategory(error) === "unauthorized",
  );
}

/**
 * A rejected session leaves through the shared sign-in recovery instead of
 * settling a card for an identity that no longer exists.
 */
export function useAutomationUnauthorizedRecovery(
  errors: readonly unknown[],
): void {
  const unauthorized = automationOpeningUnauthorized(errors);
  const expiredSignIn = useExpiredSignIn();
  useEffect(() => {
    if (unauthorized && authStore.getToken() !== null) {
      expiredSignIn({
        nextAction: "请重新登录后从所属清单重新打开。",
      });
    }
  }, [expiredSignIn, unauthorized]);
}

/**
 * One opening around a card whose dependencies are ordinary queries.
 *
 * The gate only decides when the card may be seen. It keeps the existing
 * query, form, validation and command code untouched: a fast read opens the
 * complete card, a slower one keeps the compact card for its own minimum, and
 * eight seconds without a result becomes the same timeout the other cards
 * report. Every dependency read of one opening shares this one deadline.
 */
export function useAutomationQueryOpening(input: {
  readonly subject: string;
  readonly ready: boolean;
  readonly failed: boolean;
  /** The failed dependency is the explicit authentication refusal. */
  readonly unauthorized?: boolean;
}): {
  readonly phase: AutomationOpeningPhase;
  readonly shown: boolean;
  /** End this opening before its card leaves; no later result is painted. */
  readonly cancel: () => void;
} {
  const { subject, ready, failed, unauthorized = false } = input;
  const [state, setState] = useState<{
    readonly subject: string;
    readonly phase: AutomationOpeningPhase;
    readonly shown: boolean;
  }>({ subject, phase: "reading", shown: false });
  // A different subject is a fresh opening at its own silent stage.
  if (state.subject !== subject) {
    setState({ subject, phase: "reading", shown: false });
  }
  const settleRef = useRef<((kind: "ready" | "failed") => void) | null>(null);
  const rejectRef = useRef<((error: unknown) => void) | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let settled = false;
    let settle: ((kind: "ready" | "failed") => void) | null = null;
    let reject: ((error: unknown) => void) | null = null;
    const dependencies = new Promise<"ready" | "failed">(
      (resolve, rejectFn) => {
        settle = resolve;
        reject = rejectFn;
      },
    );
    settleRef.current = (kind) => {
      if (settled) return;
      settled = true;
      settle?.(kind);
    };
    rejectRef.current = (error) => {
      if (settled) return;
      settled = true;
      reject?.(error);
    };
    // The shared opening owns the silent reveal, the painted minimum and the
    // eight second deadline. This hook only resolves when the card's required
    // reads reach a definite conclusion; a failure settles the opening even
    // while another dependency is still running.
    const opening = startCardOpening<"ready" | "failed">(
      () => dependencies,
      () => {
        setState({ subject, phase: "loading", shown: true });
      },
      (outcome) => {
        if (outcome.kind === "timeout") {
          setState({ subject, phase: "timeout", shown: true });
          return;
        }
        if (
          outcome.kind === "failed" &&
          isUnauthorizedCardOpeningError(outcome.error)
        ) {
          setState({ subject, phase: "failed", shown: false });
          return;
        }
        setState({
          subject,
          phase: outcome.kind === "ready" ? outcome.value : "failed",
          shown: outcome.shown,
        });
      },
    );
    cancelRef.current = () => {
      settled = true;
      settleRef.current = null;
      rejectRef.current = null;
      opening.cancel();
    };
    return () => {
      settled = true;
      settleRef.current = null;
      rejectRef.current = null;
      cancelRef.current = null;
      opening.cancel();
    };
  }, [subject]);

  useEffect(() => {
    if (unauthorized) {
      rejectRef.current?.(new ApiReadError("unauthorized"));
      return;
    }
    if (ready) settleRef.current?.("ready");
    else if (failed) settleRef.current?.("failed");
  }, [failed, ready, unauthorized]);

  return {
    phase: state.phase,
    shown: state.shown,
    cancel: () => cancelRef.current?.(),
  };
}

/**
 * One opening around a dependency read this card starts itself (the list's
 * Run-once authority read). The transport is aborted when the opening is
 * replaced or cancelled, and a late answer is dropped by its own opening.
 */
export function useAutomationOpening<T>(input: {
  readonly subject: string;
  readonly read: AutomationOpeningCardRead<T> | null;
  readonly isFailure?: (value: T) => boolean;
}): AutomationOpening<T> {
  const { subject, read } = input;
  const expiredSignIn = useExpiredSignIn();
  const [state, setState] = useState<OpeningState<T>>(() =>
    initialOpening<T>(subject),
  );
  if (state.subject !== subject) {
    setState(initialOpening<T>(subject));
  }

  const readRef = useRef(read);
  const failureRef = useRef(input.isFailure);
  useEffect(() => {
    readRef.current = read;
    failureRef.current = input.isFailure;
  });

  useEffect(() => {
    const current = readRef.current;
    if (current === null) return undefined;
    let cancelled = false;
    const token = authStore.getToken();
    const generation = authStore.getGeneration();
    const owns = () =>
      !cancelled &&
      authStore.getToken() === token &&
      authStore.getGeneration() === generation;
    const opening = startCardOpening<T>(
      (signal) => current((url, init) => fetch(url, { ...init, signal })),
      () => {
        if (!owns()) return;
        setState((previous) => ({
          ...previous,
          phase: "loading",
          shown: true,
        }));
      },
      (outcome: CardOpeningOutcome<T>) => {
        if (!owns()) return;
        if (
          outcome.kind === "failed" &&
          outcome.error instanceof ApiReadError &&
          outcome.error.category === "unauthorized"
        ) {
          expiredSignIn({
            nextAction: "请重新登录后从所属清单重新打开。",
          });
          return;
        }
        if (outcome.kind === "ready") {
          const failedRead = failureRef.current?.(outcome.value) === true;
          setState({
            subject,
            phase: failedRead ? "failed" : "ready",
            shown: outcome.shown,
            value: outcome.value,
            detail: failedRead
              ? "无法读取当前配置；关闭后从原入口重新打开。"
              : null,
          });
          return;
        }
        const forbidden =
          outcome.kind === "failed" &&
          outcome.error instanceof ApiReadError &&
          outcome.error.category === "forbidden";
        setState({
          subject,
          phase: outcome.kind === "timeout" ? "timeout" : "failed",
          shown: outcome.kind === "timeout" ? true : outcome.shown,
          value: null,
          detail: forbidden
            ? "当前身份没有读取这张卡的权限。"
            : outcome.kind === "failed"
              ? "无法读取当前配置；关闭后从原入口重新打开。"
              : null,
        });
      },
    );
    return () => {
      cancelled = true;
      opening.cancel();
    };
  }, [expiredSignIn, subject]);

  return {
    phase: state.phase,
    shown: state.shown,
    value: state.value,
    detail: state.detail,
  };
}
