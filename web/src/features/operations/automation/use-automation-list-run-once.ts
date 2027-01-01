import { useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import type { AutomationDefinitionModel } from "../../../entities/operations/automation";
import type { AutomationDefinitionsRead } from "../../../shared/api/automation-api";
import {
  admitAutomationRunOnce,
  reconcileAutomationRunOnce,
} from "../../../shared/api/automation-run-once-api";
import type { CommandSubmission } from "../../../shared/ui/command-submission";
import { runInventoryQueryKey } from "../tasks/run-query";
import type { AutomationTab } from "./AutomationInventory";
import type { AutomationRunOnceConfirmDialog } from "./AutomationRunOnceConfirmDialog";
import {
  COMMAND_TIMEOUT_MESSAGE,
  startAutomationLifecycleSubmission,
} from "./automation-receipt";
import {
  beginRunOnceSubmission,
  clearRunOnceIntent,
} from "./automation-run-once-session";

function runOnceRefusalReadsCurrent(status: number, code: string): boolean {
  return status === 404 || code === "definition_changed";
}

/**
 * A full organizing queue and a definition another page already removed are
 * ordinary list refusals: the fixed draft presents each of them as the wide,
 * closable error notice that stays for six seconds.  Only the
 * configuration-changed result keeps the compact lifecycle row.
 */
function runOnceRefusalUsesResultNotice(status: number, code: string): boolean {
  return (
    (status === 409 && code === "queue_full") ||
    (status === 404 && code === "run_once_rejected")
  );
}

function rejectedRunOnceMessage(status: number, code: string) {
  if (code === "definition_changed")
    return "未运行：配置已更新。请从任务列表重新确认。";
  if (code === "queue_full") return "当前整理任务已满，本次提交未受理。";
  if (code === "scope_root_invalid" || code === "resource_library_unavailable")
    return "保存的来源范围或资源库当前不可用，本次提交未受理。";
  if (status === 401) return "登录身份已失效，本次提交未受理。";
  if (status === 403) return "当前身份没有运行一次的权限，本次提交未受理。";
  if (status === 404) return "这项任务已不存在，本次提交未受理。";
  if (status === 503) return "运行服务暂不可用，本次提交未受理。";
  return "本次运行未受理，请刷新后重试。";
}

function runOnceContinuationEntry(index: number): HTMLElement | null {
  const rows = Array.from(
    document.querySelectorAll<HTMLTableRowElement>(
      '[aria-label="自动化任务"] tbody tr',
    ),
  );
  if (rows.length === 0) return null;
  const order = [
    ...rows.slice(Math.max(0, index)),
    ...rows.slice(0, Math.max(0, index)).reverse(),
  ];
  for (const row of order) {
    const entry = row.querySelector<HTMLElement>(
      'button[id^="automation-run-once-entry-"]',
    );
    if (entry !== null) return entry;
  }
  return null;
}

type RunOnceFeedback = (
  message: string,
  tone?: "error" | "warning",
  afterCardExit?: boolean,
) => void;

interface AutomationListRunOnceOptions {
  readonly token: string | null;
  readonly principalId: string | null;
  readonly tab: AutomationTab;
  readonly listQuery: {
    readonly data: AutomationDefinitionsRead | undefined;
    readonly dataUpdatedAt: number;
    readonly isError: boolean;
    readonly isFetching: boolean;
  };
  readonly startListReadEarly: () => void;
  readonly refreshDefinitionRead: () => void;
  readonly startRunOnceReadback: () => void;
  readonly showFeedback: RunOnceFeedback;
  readonly showLifecycleFeedback: (
    message: string,
    tone?: "error" | "warning",
  ) => void;
  readonly returnToSignIn: () => void;
}

export function useAutomationListRunOnce({
  token,
  principalId,
  tab,
  listQuery,
  startListReadEarly,
  refreshDefinitionRead,
  startRunOnceReadback,
  showFeedback,
  showLifecycleFeedback,
  returnToSignIn,
}: AutomationListRunOnceOptions) {
  const queryClient = useQueryClient();
  const [runOnceSource, setRunOnceSource] =
    useState<AutomationDefinitionModel | null>(null);
  const runOnceReadStarted = useRef(false);
  const [runOnceBusy, setRunOnceBusy] = useState(false);
  const [runOnceProgress, setRunOnceProgress] = useState(false);
  const [runOnceWaitPromise, setRunOnceWaitPromise] =
    useState<Promise<AutomationDefinitionModel | null> | null>(null);
  const runOncePendingRefresh = useRef<{
    readonly id: string;
    readonly baseline: number;
    readonly promise: Promise<AutomationDefinitionModel | null>;
    readonly resolve: (definition: AutomationDefinitionModel | null) => void;
  } | null>(null);
  const runOnceWaitingId = useRef<string | null>(null);
  const runOnceConflictId = useRef<string | null>(null);
  const runOnceFocusPending = useRef(false);
  const runOnceFocusId = useRef("");
  const runOnceRowIndex = useRef(0);
  const runOnceInFlight = useRef(false);
  const runOnceOpening = useRef<{ readonly id: string } | null>(null);
  const runOnceSubmission = useRef<CommandSubmission | null>(null);
  useEffect(
    () => () => {
      runOnceOpening.current = null;
      runOnceSubmission.current?.stop();
      runOnceSubmission.current = null;
    },
    [token],
  );

  // One conflicted opening reuses its in-flight current-list read. When the
  // refreshed row exists, reopen that exact task; when it is gone, finish the
  // waiting card on the list's normal focus handoff.
  useEffect(() => {
    const pending = runOncePendingRefresh.current;
    if (pending === null || listQuery.isFetching) return;
    if (!listQuery.isError && listQuery.dataUpdatedAt <= pending.baseline)
      return;
    runOncePendingRefresh.current = null;
    const refreshed = listQuery.data?.ok
      ? (listQuery.data.model.items.find(
          (item) => item.document.id === pending.id,
        ) ?? null)
      : null;
    pending.resolve(refreshed);
    if (runOnceWaitingId.current !== pending.id) return;
    runOnceWaitingId.current = null;
    setRunOnceWaitPromise(null);
    // A late reply updates the list only. The confirmation card's own opening
    // still owns its appearance, failure, timeout and close; a tab change or a
    // removed row must not mount or unmount it from here.
    if (refreshed !== null && runOnceOpening.current?.id === pending.id)
      setRunOnceSource(refreshed);
  }, [
    listQuery.data,
    listQuery.dataUpdatedAt,
    listQuery.isError,
    listQuery.isFetching,
  ]);

  const abandonRunOnce = useCallback(() => {
    runOnceOpening.current = null;
    runOnceWaitingId.current = null;
    runOnceConflictId.current = null;
    runOnceFocusPending.current = false;
    setRunOnceSource(null);
    setRunOnceWaitPromise(null);
  }, []);

  function focusAfterRunOnceReadback() {
    const focusRunOnce = () => {
      const background = document.querySelector<HTMLElement>(
        ".mf-automation-create-background",
      );
      if (
        background?.hasAttribute("inert") === true &&
        document.querySelector("[data-modal-card]") === null
      ) {
        background.removeAttribute("inert");
      }
      const pending = runOnceFocusPending.current;
      const focusId = runOnceFocusId.current;
      runOnceFocusPending.current = false;
      runOnceFocusId.current = "";
      if (!pending || document.querySelector("[data-modal-card]") !== null)
        return;
      const active = document.activeElement;
      const same =
        focusId === ""
          ? null
          : document.getElementById(`automation-run-once-entry-${focusId}`);
      const released =
        active === null || active === document.body || !active.isConnected;
      const restoredCreate =
        active === document.getElementById("automation-create-entry");
      if (!released && !restoredCreate && active !== same) return;
      const continuation =
        same ??
        runOnceContinuationEntry(runOnceRowIndex.current) ??
        document.getElementById("automation-create-entry");
      continuation?.focus({ preventScroll: true });
    };
    if (document.querySelector("[data-modal-card]") !== null) {
      window.setTimeout(focusRunOnce, 250);
      return;
    }
    focusRunOnce();
  }

  function handleRunOnceStale(id: string) {
    runOnceConflictId.current = id;
    if (runOncePendingRefresh.current?.id === id) return;
    let resolve!: (definition: AutomationDefinitionModel | null) => void;
    const promise = new Promise<AutomationDefinitionModel | null>((done) => {
      resolve = done;
    });
    runOncePendingRefresh.current = {
      id,
      baseline: listQuery.dataUpdatedAt,
      promise,
      resolve,
    };
    startListReadEarly();
  }

  const [runOnceFocusRequest, setRunOnceFocusRequest] = useState(0);
  function closeRunOnce() {
    runOnceOpening.current = null;
    setRunOnceSource(null);
    setRunOnceWaitPromise(null);
    runOnceWaitingId.current = null;
    const conflictId = runOnceConflictId.current;
    runOnceConflictId.current = null;
    if (conflictId === null) return;
    runOnceFocusPending.current = true;
    runOnceFocusId.current = conflictId;
    setRunOnceFocusRequest((value) => value + 1);
  }

  // Closing a stale Run once opening waits for the list read it already
  // started, without taking the list away from the operator: the recovered
  // row keeps the same entry when present, otherwise its neighbour or the
  // create entry receives focus.
  useEffect(() => {
    if (runOnceFocusRequest === 0) return;
    if (listQuery.isFetching || tab !== "definitions") return;
    if (document.querySelector("[data-modal-card]") !== null) return;
    const pending = runOnceFocusPending.current;
    const focusId = runOnceFocusId.current;
    runOnceFocusPending.current = false;
    runOnceFocusId.current = "";
    const active = document.activeElement;
    const same =
      focusId === ""
        ? null
        : document.getElementById(`automation-run-once-entry-${focusId}`);
    const released =
      active === null || active === document.body || !active.isConnected;
    if (!pending && !released) return;
    const continuation =
      same ??
      runOnceContinuationEntry(runOnceRowIndex.current) ??
      document.getElementById("automation-create-entry");
    continuation?.focus({ preventScroll: true });
  }, [runOnceFocusRequest, listQuery.isFetching, listQuery.dataUpdatedAt, tab]);

  function requestRunOnce(
    definition: AutomationDefinitionModel,
    beforeOpen: () => void,
  ) {
    const id = definition.document.id;
    if (runOnceOpening.current?.id === id) return;
    beforeOpen();
    const pending = runOncePendingRefresh.current;
    if (pending?.id === id) {
      runOnceWaitingId.current = id;
      runOnceConflictId.current = id;
      setRunOnceWaitPromise(pending.promise);
      runOnceOpening.current = { id };
      setRunOnceSource(definition);
      return;
    }
    runOnceWaitingId.current = null;
    setRunOnceWaitPromise(null);
    runOnceConflictId.current = null;
    const entry = document.getElementById(`automation-run-once-entry-${id}`);
    const row = entry?.closest("tr");
    runOnceRowIndex.current =
      row === null || row === undefined
        ? 0
        : Array.from(row.parentElement?.children ?? []).indexOf(row);
    runOnceFocusPending.current = false;
    runOnceFocusId.current = "";
    runOnceOpening.current = { id };
    setRunOnceSource(definition);
  }

  async function confirmRunOnce(
    definition: AutomationDefinitionModel,
  ): Promise<(() => void) | undefined> {
    if (runOnceInFlight.current) return undefined;
    runOnceInFlight.current = true;
    setRunOnceBusy(true);
    setRunOnceProgress(false);
    runOnceReadStarted.current = false;
    runOnceFocusPending.current = false;
    runOnceFocusId.current = "";
    const authority = definition.activeConfiguration;
    if (
      principalId === null ||
      token === null ||
      authority === null ||
      !definition.actions.runOnce.available
    ) {
      return () => {
        runOnceInFlight.current = false;
        setRunOnceBusy(false);
        showLifecycleFeedback("运行未受理，请刷新后重试。", "error");
      };
    }
    const id = definition.document.id;
    const begin = beginRunOnceSubmission(principalId, id);
    if (!begin.ok) {
      return () => {
        runOnceInFlight.current = false;
        setRunOnceBusy(false);
        showLifecycleFeedback("运行未提交，请刷新后重试。", "error");
      };
    }
    const requestId = begin.intent.requestId;
    return new Promise((resolve) => {
      runOnceSubmission.current = startAutomationLifecycleSubmission({
        send: () =>
          admitAutomationRunOnce(token, {
            definitionId: id,
            admissionRequestId: requestId,
            expectedRevisionId: authority.revisionId,
            expectedRevisionVersion: authority.revisionSequence,
          }).then((reply) =>
            reply.ok && reply.model?.taskId
              ? { ok: true as const, status: reply.status, model: reply.model }
              : {
                  ok: false as const,
                  status: reply.status,
                  code: reply.code ?? "malformed_response",
                  details: reply.details,
                },
          ),
        verify: async (signal) => {
          const read = await reconcileAutomationRunOnce(token, {
            definitionId: id,
            admissionRequestId: requestId,
            signal,
          });
          return read.ok ? (read.model?.taskId ?? null) : null;
        },
        onConfirmed: (settlement) => {
          if (settlement.kind === "verified" || settlement.result.ok) {
            void queryClient.invalidateQueries({
              queryKey: [runInventoryQueryKey],
            });
          }
          if (settlement.kind === "reply") {
            const result = settlement.result;
            if (
              !result.ok &&
              !runOnceRefusalReadsCurrent(result.status, result.code)
            )
              return;
          }
          if (runOnceReadStarted.current) return;
          runOnceReadStarted.current = true;
          startListReadEarly();
        },
        onProgress: () => setRunOnceProgress(true),
        onOutcome: (outcome) => {
          runOnceSubmission.current = null;
          const release = (refresh = false) => {
            runOnceInFlight.current = false;
            setRunOnceBusy(false);
            setRunOnceProgress(false);
            if (refresh) refreshDefinitionRead();
          };
          if (outcome.kind === "abandoned") {
            release();
            resolve(undefined);
            return;
          }
          clearRunOnceIntent(principalId, id, requestId);
          if (outcome.kind === "timeout") {
            resolve(() => {
              release();
              showLifecycleFeedback(COMMAND_TIMEOUT_MESSAGE, "warning");
            });
            return;
          }
          if (outcome.kind === "verified") {
            resolve(() => {
              release(false);
              showLifecycleFeedback("已受理");
              startRunOnceReadback();
            });
            return;
          }
          const result = outcome.result;
          if (result.ok) {
            resolve(() => {
              release(false);
              showLifecycleFeedback("已受理");
              startRunOnceReadback();
            });
            return;
          }
          if (result.status === 401) {
            release();
            returnToSignIn();
            resolve(undefined);
            return;
          }
          const refusal = rejectedRunOnceMessage(result.status, result.code);
          // A conflict or missing target already started its current-list
          // read at the accepted reply; do not issue a second one on exit.
          const focusAfterRead = runOnceRefusalReadsCurrent(
            result.status,
            result.code,
          );
          const resultNotice = runOnceRefusalUsesResultNotice(
            result.status,
            result.code,
          );
          // The wide closable refusal mounts with its card still exiting and
          // enters only after that layer is gone; ordinary lifecycle refusals
          // remain compact notices announced on the settled list.
          if (resultNotice) showFeedback(refusal, "error", true);
          resolve(() => {
            if (!resultNotice) showLifecycleFeedback(refusal, "error");
            release(!runOnceReadStarted.current);
            if (!focusAfterRead) return;
            runOnceFocusPending.current = true;
            runOnceFocusId.current = id;
            startRunOnceReadback();
          });
        },
      });
    });
  }

  const runOnceCardProps: ComponentProps<
    typeof AutomationRunOnceConfirmDialog
  > | null =
    runOnceSource === null
      ? null
      : {
          definition: runOnceSource,
          entryId: `automation-run-once-entry-${runOnceSource.document.id}`,
          submitting: runOnceBusy,
          progressShown: runOnceProgress,
          waitForDefinition: runOnceWaitPromise ?? undefined,
          onCancel: closeRunOnce,
          onStale: handleRunOnceStale,
          onConfirm: confirmRunOnce,
        };

  return {
    abandonRunOnce,
    requestRunOnce,
    focusAfterRunOnceReadback,
    runOnceCardKey: `${token ?? "no-session"}:${runOnceSource?.document.id ?? ""}`,
    runOnceCardProps,
  };
}
