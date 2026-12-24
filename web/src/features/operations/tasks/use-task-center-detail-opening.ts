import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { TERMINAL_RUN_STATUSES } from "../../../entities/operations/run";
import { useRejectedAuthorityEntry } from "../../../shared/auth/AuthorizedReadBoundary";
import {
  isUnauthorizedCardOpeningError,
  startCardOpening,
  type CardOpening,
} from "../../../shared/ui/card-opening";
import {
  runItemsRangeOptions,
  runRecordsRangeOptions,
} from "./run-detail-query";
import type { RunDetailState } from "./run-detail-state";
import { runOverviewQueryOptions } from "./run-query";

type Opening = {
  readonly phase: "pending" | "loading" | "ready" | "timeout" | "retrying";
  readonly shown: boolean;
};

export function useTaskCenterDetailOpening(
  token: string | null,
  runId: string | undefined,
  detail: RunDetailState,
) {
  const queryClient = useQueryClient();
  const rejectAuthority = useRejectedAuthorityEntry();
  const [initialDetail] = useState(detail);
  const [opening, setOpening] = useState<Opening>({
    phase: "pending",
    shown: false,
  });
  const [attempt, setAttempt] = useState(0);
  const inFlight = useRef<CardOpening | null>(null);

  useEffect(() => {
    if (token === null || runId === undefined) return;
    const overview = runOverviewQueryOptions(token, runId);
    const context = { runId, active: false };
    const items = runItemsRangeOptions(token, {
      ...context,
      status: initialDetail.itemStatus,
      cursor: initialDetail.itemCursor,
    });
    const records = runRecordsRangeOptions(token, {
      ...context,
      kind: initialDetail.recordKind,
      cursor: initialDetail.recordCursor,
    });
    const showRecords = initialDetail.tab === "records";
    const rangeKey = showRecords ? records.queryKey : items.queryKey;
    const stopRange = () =>
      queryClient.cancelQueries({ queryKey: rangeKey, exact: true });

    const read = startCardOpening(
      async (signal) => {
        signal.throwIfAborted();
        const abort = () => {
          void queryClient.cancelQueries({
            queryKey: overview.queryKey,
            exact: true,
          });
          void stopRange();
        };
        signal.addEventListener("abort", abort, { once: true });
        try {
          const overviewRead = queryClient.fetchQuery(overview);
          const firstRange = showRecords
            ? queryClient.ensureInfiniteQueryData(records)
            : queryClient.ensureInfiniteQueryData(items);
          // The tab owns its read error/retry. A 401 still hands off to
          // shared sign-in immediately, even with no card on screen.
          const rangeRead = firstRange.catch((error: unknown) => {
            if (isUnauthorizedCardOpeningError(error)) throw error;
          });
          const result = await Promise.race([
            overviewRead,
            rangeRead.then(() => overviewRead),
          ]);
          if (!result.ok) {
            void stopRange();
            return;
          }
          // Live progress and exact file links remain independently usable
          // while the tab reads. A finished task can enter with its first batch.
          if (
            initialDetail.evidenceItem === null &&
            TERMINAL_RUN_STATUSES.includes(result.model.status)
          ) {
            await rangeRead;
          }
        } catch (error) {
          abort();
          throw error;
        } finally {
          signal.removeEventListener("abort", abort);
        }
      },
      () => setOpening({ phase: "loading", shown: true }),
      (outcome) => {
        if (
          outcome.kind === "failed" &&
          isUnauthorizedCardOpeningError(outcome.error)
        ) {
          rejectAuthority();
          return;
        }
        setOpening(
          outcome.kind === "timeout"
            ? { phase: "timeout", shown: true }
            : { phase: "ready", shown: outcome.shown },
        );
      },
    );
    inFlight.current = read;
    return () => read.cancel();
  }, [attempt, initialDetail, queryClient, rejectAuthority, runId, token]);

  return {
    opening,
    cancel: () => inFlight.current?.cancel(),
    retry: () => {
      setOpening({ phase: "retrying", shown: true });
      setAttempt((previous) => previous + 1);
    },
  };
}
