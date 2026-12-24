/**
 * Bounded opening of the Notification cards.
 *
 * A Notification card is mounted by its route, so an opening begins with the
 * authenticated route entry exactly as it begins with an in-list click. Every
 * opening owns one intent: the previous request is aborted the moment another
 * subject or another account replaces it, and an answer that arrives afterwards
 * can neither paint an old card nor hand its content to the current one.
 *
 * The reveal (500ms), minimum painted time (500 ms) and deadline (8s) come from the
 * shared `startCardOpening`. This module adds only the abort-aware transport,
 * the intent ownership, the timeout/failure phases the Notification cards
 * render, and the settled re-read that updates an already open card in place.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CARD_OPENING_DEADLINE_MS,
  CARD_OPENING_MINIMUM_MS,
  CARD_OPENING_PAINT_ALLOWANCE_MS,
  CARD_OPENING_REVEAL_MS,
  startCardOpening,
  type CardOpeningOutcome,
} from "../../../shared/ui/card-opening";
import { createCardReadDeadline } from "../../../shared/ui/card-opening-read";
import type { FetchLike } from "../../../shared/api/api-request";
import { ApiReadError } from "../../../shared/api/api-errors";
import { authStore } from "../../../shared/api/auth-store";
import { useExpiredSignIn } from "../../../shared/auth/form-sign-in";

/** The transport of one card read: the exact request the card displays. */
export type NotificationCardRead<T> = (fetchImpl: FetchLike) => Promise<T>;

export type NotificationOpenPhase =
  "reading" | "loading" | "ready" | "failed" | "timeout";

export interface NotificationOpening<T> {
  /** `reading` stays unmounted; every later phase is the same one card. */
  readonly phase: NotificationOpenPhase;
  /** The compact loading card was already on screen for this outcome. */
  readonly shown: boolean;
  /** The settled read of this same opening, whatever document it carries. */
  readonly value: T | null;
}

interface OpeningState<T> {
  readonly subject: string;
  readonly phase: NotificationOpenPhase;
  readonly shown: boolean;
  readonly value: T | null;
}

function initialOpening<T>(subject: string): OpeningState<T> {
  return { subject, phase: "reading", shown: false, value: null };
}

export interface NotificationOpeningInput<T> {
  /**
   * The exact subject this opening reads. A different subject is a different
   * opening: its read aborts and its answers are dropped.
   */
  readonly subject: string;
  /** Absent while the subject is not yet known (a route param is empty). */
  readonly read: NotificationCardRead<T> | null;
  /**
   * The read answered with its own bounded failure document instead of usable
   * content. It settled, but the card has nothing to present: it shows the
   * same close-only failure mark a thrown read produces.
   */
  readonly isFailure?: (value: T) => boolean;
}

/**
 * Own exactly one opening at a time.
 *
 * Unmounting the card owner cancels the read and aborts its transport, so a
 * late answer is dropped by the intent identity rather than by hoping it
 * arrives after the close. Only the read of this opening is cancelled: the
 * background inventory and every other legitimate read keep running.
 */
export function useNotificationOpening<T>(
  input: NotificationOpeningInput<T>,
): NotificationOpening<T> {
  const { subject, read, isFailure } = input;
  const expiredSignIn = useExpiredSignIn();
  const [state, setState] = useState<OpeningState<T>>(() =>
    initialOpening<T>(subject),
  );
  // A different subject is a new opening: nothing of the previous one stays.
  if (state.subject !== subject) {
    setState(initialOpening<T>(subject));
  }

  const readRef = useRef(read);
  const failureRef = useRef(isFailure);
  useEffect(() => {
    readRef.current = read;
    failureRef.current = isFailure;
  });

  useEffect(() => {
    const current = readRef.current;
    if (current === null) return undefined;
    let cancelled = false;
    const principalId = authStore.getToken();
    const generation = authStore.getGeneration();
    const owns = () =>
      !cancelled &&
      authStore.getToken() === principalId &&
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
          // A read that answered with its own bounded failure document is a
          // settled read, but it carries no content the card may present: it
          // becomes the same close-only failure mark a thrown read produces,
          // so no command is offered for a state nobody read.
          setState({
            subject,
            phase:
              failureRef.current?.(outcome.value) === true ? "failed" : "ready",
            shown: outcome.shown,
            value: outcome.value,
          });
          return;
        }
        setState({
          subject,
          phase: outcome.kind === "timeout" ? "timeout" : "failed",
          shown: outcome.kind === "timeout" ? true : outcome.shown,
          value: null,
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
  };
}

export interface NotificationReadback<T> {
  /** The same-subject value this card read itself. */
  readonly value: T | null;
  /**
   * This opening already re-read its own subject. Until it does, the card may
   * still present the opening read; afterwards only the re-read decides what
   * the card shows, including an answer that never arrived.
   */
  readonly attempted: boolean;
  readonly fetching: boolean;
  /** The latest re-read failed or timed out; `value` is then shown as not current. */
  readonly failed: boolean;
  read: () => void;
}

/**
 * An already open card re-reads its own subject in place.
 *
 * The re-read keeps the shared 8 second deadline but replays no entrance: the
 * card stays exactly where it is and swaps its own content when the answer
 * belongs to the current subject and account. A failed re-read keeps the last
 * value and reports it as not current, so a known command result is never
 * erased by a failed refresh.
 */
export function useNotificationReadback<T>(input: {
  readonly subject: string;
  readonly read: NotificationCardRead<T> | null;
}): NotificationReadback<T> {
  const { subject, read } = input;
  const [state, setState] = useState<{
    readonly subject: string;
    readonly value: T | null;
    readonly attempted: boolean;
    readonly fetching: boolean;
    readonly failed: boolean;
  }>({
    subject,
    value: null,
    attempted: false,
    fetching: false,
    failed: false,
  });
  if (state.subject !== subject) {
    setState({
      subject,
      value: null,
      attempted: false,
      fetching: false,
      failed: false,
    });
  }
  const ticketRef = useRef(0);
  const readRef = useRef(read);
  const subjectRef = useRef(subject);
  useEffect(() => {
    readRef.current = read;
    subjectRef.current = subject;
  });

  const runRead = useCallback(() => {
    const current = readRef.current;
    if (current === null) return;
    const owner = subjectRef.current;
    const principalId = authStore.getToken();
    const generation = authStore.getGeneration();
    const ticket = ++ticketRef.current;
    setState((previous) =>
      previous.subject === owner
        ? { ...previous, attempted: true, fetching: true }
        : previous,
    );
    void createCardReadDeadline()(current).then(
      (value) => {
        if (ticket !== ticketRef.current) return;
        if (subjectRef.current !== owner) return;
        if (
          authStore.getToken() !== principalId ||
          authStore.getGeneration() !== generation
        ) {
          return;
        }
        setState({
          subject: owner,
          value,
          attempted: true,
          fetching: false,
          failed: false,
        });
      },
      (error: unknown) => {
        if (ticket !== ticketRef.current) return;
        if (subjectRef.current !== owner) return;
        if (
          error instanceof ApiReadError &&
          error.category === "unauthorized"
        ) {
          authStore.clearRejectedAuthority();
          return;
        }
        setState((previous) =>
          previous.subject === owner
            ? { ...previous, fetching: false, failed: true }
            : previous,
        );
      },
    );
  }, []);

  const current = state.subject === subject ? state : null;
  return {
    value: current?.value ?? null,
    attempted: current?.attempted ?? false,
    fetching: current?.fetching ?? false,
    failed: current?.failed ?? false,
    read: runRead,
  };
}

export interface NotificationQueryOpening {
  readonly phase: NotificationOpenPhase;
  /**
   * The compact card of this opening was already painted. A settled stage of
   * this same opening keeps that fact so the one card hands over from its
   * compact box instead of being painted again at its settled size.
   */
  readonly shown: boolean;
}

interface QueryOpeningState {
  readonly subject: string;
  readonly phase: NotificationOpenPhase;
  /** When the compact card was painted, for its own minimum time. */
  readonly shownAt: number | null;
}

/**
 * The bounded opening of a card whose own read is an ordinary query.
 *
 * The create and edit cards keep their existing read, baseline, validation and
 * command code; this gate only decides when that card may be seen. A read that
 * finishes inside the first half second presents the complete card directly, a
 * slower one paints the compact card for its own minimum, and eight seconds
 * without a result is the same timeout the other read cards report. A settled
 * re-read never replays the opening.
 */
export function useNotificationQueryOpening(input: {
  readonly subject: string;
  /** The query has produced no result and has not failed yet. */
  readonly pending: boolean;
  /** The query itself failed (authentication, permission, malformed, 5xx). */
  readonly failed: boolean;
  /** The opening read itself answered 401 and must leave for formal sign-in. */
  readonly unauthorized?: boolean;
}): NotificationQueryOpening {
  const { subject, pending, failed, unauthorized = false } = input;
  const expiredSignIn = useExpiredSignIn();
  useEffect(() => {
    if (unauthorized) {
      expiredSignIn({
        nextAction: "请重新登录后从所属清单重新打开。",
      });
    }
  }, [expiredSignIn, unauthorized]);
  const [state, setState] = useState<QueryOpeningState>(() => ({
    subject,
    phase: "reading",
    shownAt: null,
  }));
  // A different subject is a fresh opening at its own silent stage.
  if (state.subject !== subject) {
    setState({ subject, phase: "reading", shownAt: null });
  }

  // The silent first half second and the one eight second deadline.
  useEffect(() => {
    const reveal = window.setTimeout(() => {
      setState((previous) =>
        previous.subject === subject && previous.phase === "reading"
          ? { ...previous, phase: "loading", shownAt: performance.now() }
          : previous,
      );
    }, CARD_OPENING_REVEAL_MS);
    const deadline = window.setTimeout(() => {
      setState((previous) =>
        previous.subject === subject &&
        (previous.phase === "reading" || previous.phase === "loading")
          ? { ...previous, phase: "timeout" }
          : previous,
      );
    }, CARD_OPENING_DEADLINE_MS);
    return () => {
      window.clearTimeout(reveal);
      window.clearTimeout(deadline);
    };
  }, [subject]);

  // A settled read inside the silent window opens the complete card at once; a
  // settle under the painted compact card waits for that card's own minimum.
  useEffect(() => {
    if (pending) return undefined;
    if (state.phase !== "reading" && state.phase !== "loading") {
      return undefined;
    }
    const remaining =
      state.phase === "loading"
        ? (state.shownAt ?? 0) +
          CARD_OPENING_MINIMUM_MS +
          CARD_OPENING_PAINT_ALLOWANCE_MS -
          performance.now()
        : 0;
    const settle = window.setTimeout(
      () => {
        setState((previous) =>
          previous.subject === subject &&
          (previous.phase === "reading" || previous.phase === "loading")
            ? {
                ...previous,
                phase: failed ? "failed" : "ready",
                // The painted compact box is the box the settled card grows
                // from; a fast read that never painted keeps `shown` false.
                shown: previous.shownAt !== null,
              }
            : previous,
        );
      },
      Math.max(0, remaining),
    );
    return () => window.clearTimeout(settle);
  }, [pending, failed, state.phase, state.shownAt, state.subject, subject]);

  return {
    phase: state.phase,
    // A timeout always came after the painted compact card. Every other stage
    // reports the compact card this opening actually painted.
    shown: state.phase === "timeout" || state.shownAt !== null,
  };
}
