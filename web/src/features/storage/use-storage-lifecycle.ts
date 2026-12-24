import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import type { StorageDetailModel } from "../../entities/storage/storage-management";
import type { FetchLike } from "../../shared/api/api-request";
import { ApiReadError } from "../../shared/api/api-errors";
import { authStore } from "../../shared/api/auth-store";
import { newRequestId } from "../../shared/api/request-id";
import {
  fetchStorageAuthority,
  fetchStorageEdit,
  submitStorageLifecycle,
  type StorageSaveAuthority,
  type StorageSubmissionReceipt,
} from "../../shared/api/storage-configuration-api";
import { fetchStorageDetail } from "../../shared/api/storage-management-api";
import { startCardOpening } from "../../shared/ui/card-opening";
import { createCardReadDeadline } from "../../shared/ui/card-opening-read";
import { sameFormValue } from "../../shared/ui/form-values";
import {
  captureRowRemoval,
  focusAvailableEntry,
  neighboringRowEntryIds,
} from "../../shared/ui/inventory-row-feedback";
import {
  useModalCardExit,
  WORKSPACE_CARD_EXIT_MS,
} from "../../shared/ui/modal-card";
import type {
  StorageLifecycleCard,
  StorageLifecycleConfirmation,
} from "./StorageLifecycleCard";
import {
  activeMatchesAuthority,
  projectionAuthority,
} from "./storage-configuration-authority";
import {
  STORAGE_FORM_TIMEOUT,
  waitForStorageSubmission,
  type StorageCommandSignIn,
} from "./storage-form-feedback";
import {
  LIFECYCLE_LABELS,
  lifecycleFailureMessage,
  lifecycleTarget,
  type StorageLifecycleConfirmationAction,
} from "./storage-lifecycle";
import type { ShowWorkspaceToast as ShowStorageToast } from "../../shared/ui/workspace-toast";
import type {
  RetainedStoragePage,
  StorageRowItem,
  useStorageInventory,
} from "./use-storage-inventory";
import type { StorageCommandReadback } from "./use-storage-inventory-readback";

function captureRemovalMotion(storageId: string): (() => boolean) | null {
  const removed = document
    .getElementById(`mf-view-storage-${storageId}`)
    ?.closest("[data-storage-row]");
  if (removed === null || removed === undefined) return null;
  const animate = captureRowRemoval(removed);
  if (animate === null) return null;
  return () => {
    if (removed.isConnected) return false;
    animate();
    return true;
  };
}

function lifecycleIntentKey(
  principalId: string,
  action: StorageLifecycleConfirmationAction,
  item: StorageRowItem,
): string {
  return `${principalId}:${lifecycleTarget(action, item)}:${item.id}`;
}

export function useStorageLifecycle(
  token: string | null,
  {
    inventory,
    isFetching,
    isError,
    captureInventoryPage,
    refetchInventory,
  }: Pick<
    ReturnType<typeof useStorageInventory>,
    | "inventory"
    | "isFetching"
    | "isError"
    | "captureInventoryPage"
    | "refetchInventory"
  >,
  { beginStorageReadback, markReadbackExitComplete }: StorageCommandReadback,
  showStorageToast: ShowStorageToast,
  { returnToSignIn, expiredSignIn }: StorageCommandSignIn,
) {
  const [lifecycle, setLifecycle] = useState<
    | (StorageLifecycleConfirmation & {
        readonly key: string;
        readonly principalId: string;
        readonly item: StorageRowItem;
        readonly authority: StorageSaveAuthority | null;
      })
    | null
  >(null);
  const lifecycleInvokerRef = useRef<HTMLElement | null>(null);
  const lifecycleOpeningCancelRef = useRef<(() => void) | null>(null);
  const lifecycleRequestRef = useRef(0);
  const lifecycleWaiting = useRef<(() => void) | null>(null);
  const [lifecycleProgress, setLifecycleProgress] = useState(false);
  useLayoutEffect(
    () => () => {
      lifecycleRequestRef.current += 1;
      lifecycleOpeningCancelRef.current?.();
      lifecycleWaiting.current?.();
      lifecycleWaiting.current = null;
    },
    [token],
  );
  const lifecycleFocusAfterCloseRef = useRef<(() => void) | null>(null);
  const [lifecyclePresentation, setLifecyclePresentation] = useState<{
    readonly complete: (() => void) | null;
    readonly retainedPage: RetainedStoragePage | null;
  } | null>(null);
  const removalMotionRef = useRef<{
    readonly principalId: string;
    readonly apply: () => boolean;
  } | null>(null);
  const retainedLifecyclePage = lifecyclePresentation?.retainedPage;
  const heldLifecyclePage =
    retainedLifecyclePage?.principalId === token ? retainedLifecyclePage : null;
  useLayoutEffect(() => {
    const motion = removalMotionRef.current;
    if (motion === null) return;
    if (motion.principalId !== token) {
      removalMotionRef.current = null;
    } else if (
      heldLifecyclePage === null &&
      !isFetching &&
      !isError &&
      inventory?.available
    ) {
      // Consume the captured displacement only after the settled list has
      // actually removed the row. Calling it before the new list paints sees
      // the row still connected and loses the one 180 ms compaction.
      if (motion.apply()) removalMotionRef.current = null;
    }
  }, [heldLifecyclePage, inventory, isFetching, isError, token]);
  const lifecycleExit = useModalCardExit(WORKSPACE_CARD_EXIT_MS);
  const lifecycleVisible =
    lifecycle !== null && lifecycle.principalId === token;
  useEffect(() => {
    if (lifecycleVisible) return;
    // The confirmation's unmount releases the inert list before it can take focus.
    lifecycleFocusAfterCloseRef.current?.();
    lifecycleFocusAfterCloseRef.current = null;
  }, [lifecycleVisible]);
  const abandonLifecyclePreflight = useCallback(() => {
    // Only an opening whose card has not been painted can still be replaced by
    // another entry. A painted compact card, a failure, a timeout and a
    // settled confirmation already own their own close control.
    if (
      lifecycle === null ||
      lifecycle.detail !== null ||
      lifecycle.error !== null ||
      lifecycle.readFailed === true ||
      lifecycle.revealed === true
    )
      return;
    lifecycleOpeningCancelRef.current?.();
    lifecycleOpeningCancelRef.current = null;
    lifecycleRequestRef.current += 1;
    lifecycleInvokerRef.current = null;
    setLifecycle(null);
  }, [lifecycle]);

  const completeLifecycleExit = useCallback(
    (returnFocus: () => void) => {
      lifecycleFocusAfterCloseRef.current = returnFocus;
      setLifecycle(null);
      setLifecycleProgress(false);
      setLifecyclePresentation(null);
      lifecycleInvokerRef.current = null;
      markReadbackExitComplete();
    },
    [markReadbackExitComplete],
  );

  /**
   * One read of the current authority, projection and detail for a lifecycle
   * confirmation.
   *
   * A lifecycle card follows the shared opening: nothing for its first half
   * second, one compact loading card that stays at least two seconds for a
   * slow read, then the real confirmation on that same card. A failure stays
   * on that card as its failure mark, and an eight-second deadline is the
   * timeout. A missing subject returns to the current list instead. The read
   * is cancelled with its intent, so a late answer cannot rewrite a later card.
   */
  const loadLifecycleConfirmation = useCallback(
    (item: StorageRowItem, requestId: number, key: string, opening = false) => {
      type LifecyclePatch = Partial<{
        readonly reading: boolean;
        readonly readFailed: boolean;
        readonly timeout: boolean;
        readonly error: string | null;
        readonly detail: StorageDetailModel | null;
        readonly authority: StorageSaveAuthority | null;
        readonly needsVerify: boolean;
        readonly refresh: boolean;
      }>;
      lifecycleOpeningCancelRef.current?.();
      lifecycleOpeningCancelRef.current = null;
      const apply = (result: LifecyclePatch | "missing", revealed = false) => {
        // A close or a replaced intent already bumped the request, so an
        // answer that reaches its reveal afterwards never settles the card
        // being withdrawn.
        if (lifecycleRequestRef.current !== requestId) return;
        if (result === "missing") {
          const finish = () => {
            if (lifecycleRequestRef.current !== requestId) return;
            // The list reread may disable all row actions. The Add entry
            // remains available on the retained page.
            completeLifecycleExit(() =>
              document
                .getElementById("mf-add-storage-button")
                ?.focus({ preventScroll: true }),
            );
            showStorageToast("存储已不在当前配置中。", true, false, true);
            void refetchInventory();
          };
          if (!opening || revealed) {
            setLifecyclePresentation({ retainedPage: null, complete: finish });
          } else {
            finish();
          }
          return;
        }
        const { refresh, ...lifecyclePatch } = result;
        setLifecycle((current) =>
          current === null || current.key !== key
            ? current
            : {
                ...current,
                ...lifecyclePatch,
                ...(revealed ? { revealed } : {}),
              },
        );
        if (refresh === true) void refetchInventory();
      };
      // An opening is bounded by the shared opening deadline and its abort
      // signal; a later explicit re-read keeps its own bounded deadline.
      const readBeforeDeadline: ReturnType<typeof createCardReadDeadline> =
        opening ? (operation) => operation(fetch) : createCardReadDeadline();

      /**
       * Read the exact current authority, projection and detail, and describe
       * the settled card. It never writes the card itself: an opening applies
       * this only once the shared opening delivers its outcome, so the compact
       * stage keeps its own minimum.
       */
      const verify = async (
        signal?: AbortSignal,
      ): Promise<LifecyclePatch | "missing"> => {
        const readWithSignal: FetchLike = (url, init) =>
          fetch(url, {
            ...init,
            ...(signal === undefined ? {} : { signal }),
          });
        const read = signal === undefined ? undefined : readWithSignal;
        let authority: Awaited<ReturnType<typeof fetchStorageAuthority>>;
        let projection: Awaited<ReturnType<typeof fetchStorageEdit>>;
        try {
          [authority, projection] = await readBeforeDeadline((fetchLike) =>
            Promise.all([
              fetchStorageAuthority(token, read ?? fetchLike),
              fetchStorageEdit(token, item.id, read ?? fetchLike),
            ]),
          );
        } catch {
          return { reading: false, readFailed: true } satisfies LifecyclePatch;
        }
        if (
          !projection.ok &&
          projection.status === 404 &&
          (projection.code === "storage_not_found" ||
            projection.code === "not_found")
        ) {
          return "missing";
        }
        if (authority?.status === 401 || projection?.status === 401) {
          throw new ApiReadError("unauthorized");
        }
        if (authority?.status === 403 || projection?.status === 403) {
          throw new ApiReadError("forbidden");
        }
        if (!authority?.ok || !projection?.ok) {
          return { reading: false, readFailed: true } satisfies LifecyclePatch;
        }
        if (
          !sameFormValue(projectionAuthority(projection.model), authority.model)
        ) {
          return {
            reading: false,
            error:
              "读取时当前配置已变化，本次没有提交。请核实当前状态后再决定。",
            needsVerify: true,
            refresh: true,
          } satisfies LifecyclePatch;
        }
        const listChanged =
          inventory?.active != null &&
          !activeMatchesAuthority(inventory.active, authority.model);
        let detail: StorageDetailModel;
        try {
          detail = await readBeforeDeadline((fetchLike) =>
            fetchStorageDetail(token, item.id, read ?? fetchLike),
          );
        } catch {
          return {
            reading: false,
            readFailed: true,
            refresh: listChanged,
          } satisfies LifecyclePatch;
        }
        const matchesAuthority =
          detail.activeConfiguration !== null &&
          activeMatchesAuthority(detail.activeConfiguration, authority.model);
        return {
          reading: false,
          error: matchesAuthority
            ? null
            : "读取时当前配置已变化，本次没有提交。请核实当前状态后再决定。",
          detail: matchesAuthority ? detail : null,
          authority: matchesAuthority ? authority.model : null,
          needsVerify: !matchesAuthority,
          refresh: !matchesAuthority || listChanged,
        } satisfies LifecyclePatch;
      };

      if (opening) {
        const started = startCardOpening(
          verify,
          () => apply({ reading: true }, true),
          (outcome) => {
            if (outcome.kind === "ready") {
              apply(outcome.value, outcome.shown);
              return;
            }
            if (outcome.kind === "timeout") {
              apply({ reading: false, readFailed: true, timeout: true });
              return;
            }
            if (
              outcome.error instanceof ApiReadError &&
              outcome.error.category === "unauthorized"
            ) {
              expiredSignIn({
                nextAction: "请重新登录后从存储清单重新打开。",
              });
              return;
            }
            apply({ reading: false, readFailed: true });
          },
        );
        lifecycleOpeningCancelRef.current = started.cancel;
        return;
      }
      void verify().then(apply);
    },
    [
      inventory,
      token,
      completeLifecycleExit,
      expiredSignIn,
      refetchInventory,
      showStorageToast,
    ],
  );

  const openLifecycleConfirmation = useCallback(
    (
      action: StorageLifecycleConfirmationAction,
      item: StorageRowItem,
      invoker: HTMLElement,
      beforeOpen: () => void,
    ) => {
      if (
        token === null ||
        (lifecycle?.reading && lifecycle.entryId === invoker.id)
      )
        return;
      beforeOpen();
      const requestId = ++lifecycleRequestRef.current;
      lifecycleInvokerRef.current = invoker;
      const key = lifecycleIntentKey(token, action, item);
      const target = lifecycleTarget(action, item);
      setLifecycle({
        key,
        principalId: token,
        action,
        target,
        item,
        entryId: invoker.id,
        detail: null,
        authority: null,
        reading: true,
        error: null,
        busy: false,
        needsVerify: false,
      });
      void loadLifecycleConfirmation(item, requestId, key, true);
    },
    [loadLifecycleConfirmation, lifecycle, token],
  );

  const lifecycleReturnFocus = useCallback(
    (
      action: StorageLifecycleConfirmationAction,
      item: StorageRowItem,
      removing = false,
    ) => {
      const row = document
        .getElementById(`mf-view-storage-${item.id}`)
        ?.closest("[data-storage-row]");
      const neighbors = neighboringRowEntryIds(row, "[id^='mf-view-storage-']");
      const entries =
        action === "remove" && removing
          ? neighbors
          : [`mf-${action}-storage-${item.id}`, ...neighbors];
      return () => {
        focusAvailableEntry([...entries, "mf-add-storage-button"]);
      };
    },
    [],
  );

  const closeLifecycle = useCallback(() => {
    if (lifecycle?.busy) return;
    const invoker = lifecycleInvokerRef.current;
    lifecycleOpeningCancelRef.current?.();
    lifecycleOpeningCancelRef.current = null;
    lifecycleRequestRef.current += 1;
    if (lifecycle !== null && heldLifecyclePage !== null) {
      const returnFocus = lifecycleReturnFocus(
        lifecycle.action,
        lifecycle.item,
      );
      setLifecyclePresentation({
        retainedPage: heldLifecyclePage,
        complete: () =>
          completeLifecycleExit(() => {
            if (invoker?.isConnected) invoker.focus({ preventScroll: true });
            else returnFocus();
          }),
      });
      return;
    }
    lifecycleExit.beginClose(() => {
      setLifecycle(null);
      lifecycleInvokerRef.current = null;
      invoker?.focus({ preventScroll: true });
    });
  }, [
    lifecycle,
    heldLifecyclePage,
    lifecycleReturnFocus,
    completeLifecycleExit,
    lifecycleExit,
  ]);

  const confirmLifecycle = () => {
    if (
      token === null ||
      lifecycle?.authority == null ||
      lifecycle.detail === null ||
      lifecycle.busy ||
      lifecycleWaiting.current !== null ||
      lifecyclePresentation?.complete != null
    )
      return;

    const { action, authority, detail, item, target } = lifecycle;
    const previousRevisionId = inventory?.active?.revisionId ?? null;
    const requestId = lifecycleRequestRef.current;
    const generation = authStore.getGeneration();
    const current = () =>
      lifecycleRequestRef.current === requestId &&
      authStore.getGeneration() === generation;
    const retainedPage = captureInventoryPage(token);
    const label = LIFECYCLE_LABELS[target];
    setLifecycle({ ...lifecycle, busy: true });
    setLifecyclePresentation({ retainedPage, complete: null });
    removalMotionRef.current = null;

    const present = (
      message: string,
      outcome: "success" | "refused" | "not-submitted" | "timeout" | "login",
      refresh = false,
      removing = false,
    ) => {
      const returnFocus = lifecycleReturnFocus(action, item, removing);
      const motion = removing ? captureRemovalMotion(item.id) : null;
      if (motion !== null) {
        removalMotionRef.current = { principalId: token, apply: motion };
      }
      setLifecyclePresentation({
        retainedPage,
        complete: () => {
          completeLifecycleExit(returnFocus);
          if (!current()) return;
          if (outcome === "login") {
            authStore.setEntryNotice({
              kind: "warning",
              title: "登录已过期",
              message: "本次未执行。",
              nextAction: "请重新登录后，从存储清单重新选择操作。",
            });
            returnToSignIn();
          } else if (outcome !== "success") {
            showStorageToast(
              message,
              outcome === "timeout" ||
                outcome === "refused" ||
                outcome === "not-submitted",
              outcome === "timeout",
              true,
            );
          }
        },
      });
      if (refresh) void refetchInventory();
    };

    const beginPublishedLifecycle = (
      result:
        | Exclude<StorageSubmissionReceipt, { state: "UNRESOLVED" }>
        | "timeout"
        | "unavailable"
        | "stale"
        | "login"
        | "forbidden",
    ) => {
      if (typeof result === "string" || result.state !== "COMMITTED") return;
      if (!current()) return;
      const message =
        action === "remove"
          ? `已移除「${detail.storage.name}」的配置。`
          : `已${label}「${detail.storage.name}」。`;
      beginStorageReadback({
        message,
        previousRevisionId,
        action: "lifecycle",
        storageId: item.id,
        sourceId: null,
        candidate: null,
      });
    };

    const submissionId = newRequestId();
    if (submissionId === null) {
      present(
        `未${label}：本次未提交。请重新打开页面后再操作。`,
        "not-submitted",
      );
      return;
    }
    let sent = false;
    const cancel = waitForStorageSubmission(
      token,
      submissionId,
      async (_signal, submit) => {
        return submit(() => {
          sent = true;
          return submitStorageLifecycle(token, {
            submissionId,
            storageId: item.id,
            authority,
            operation: target,
          });
        });
      },
      () => {
        if (current()) setLifecycleProgress(true);
      },
      (result) => {
        unsubscribe();
        lifecycleWaiting.current = null;
        if (!current()) return;
        if (result === "unavailable" || (result === "timeout" && !sent)) {
          present(
            `未${label}：无法读取最新配置，本次未提交。请稍后重新打开确认。`,
            "not-submitted",
          );
        } else if (result === "stale") {
          present(
            `未${label}：当前配置已变化，本次未提交。请从清单重新打开确认。`,
            "not-submitted",
            true,
          );
        } else if (result === "timeout") {
          present(STORAGE_FORM_TIMEOUT, "timeout");
        } else if (
          result === "login" ||
          (typeof result !== "string" &&
            result.state === "NOT_COMMITTED" &&
            result.code === "unauthorized")
        ) {
          present("", "login");
        } else if (result === "forbidden") {
          present(
            lifecycleFailureMessage(target, "forbidden"),
            "not-submitted",
          );
        } else if (result.state === "COMMITTED") {
          const message =
            action === "remove"
              ? `已移除「${detail.storage.name}」的配置。`
              : `已${label}「${detail.storage.name}」。`;
          present(message, "success", false, action === "remove");
        } else {
          const code =
            result.state === "NOT_COMMITTED"
              ? result.code
              : "submission_mismatch";
          present(lifecycleFailureMessage(target, code), "refused", true);
        }
      },
      beginPublishedLifecycle,
    );
    const unsubscribe = authStore.subscribe(() => {
      if (!current()) {
        lifecycleWaiting.current?.();
        lifecycleWaiting.current = null;
      }
    });
    lifecycleWaiting.current = () => {
      cancel();
      unsubscribe();
    };
  };

  const verifyLifecycle = useCallback(() => {
    if (lifecycle === null || lifecycle.reading) return;
    const requestId = ++lifecycleRequestRef.current;
    setLifecycle({ ...lifecycle, reading: true });
    void loadLifecycleConfirmation(lifecycle.item, requestId, lifecycle.key);
  }, [lifecycle, loadLifecycleConfirmation]);

  const cardProps: ComponentProps<typeof StorageLifecycleCard> | null =
    lifecycleVisible && lifecycle !== null
      ? {
          confirmation: lifecycle,
          progress: lifecycleProgress,
          closing: lifecycleExit.closing,
          onExitFinished: lifecyclePresentation?.complete ?? null,
          onConfirm: confirmLifecycle,
          onVerify: verifyLifecycle,
          onClose: closeLifecycle,
        }
      : null;
  return {
    heldLifecyclePage,
    cardProps,
    abandonLifecyclePreflight,
    openLifecycleConfirmation,
  };
}
