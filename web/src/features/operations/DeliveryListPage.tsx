/**
 * V2 Notification deliveries workspace.
 *
 * The durable delivery list is read forward in batches of 20: reaching the
 * bottom appends the next batch, one cursor is single-flight, the server order
 * is kept and a delivery id appears once. The first cursor is the only read identity;
 * closing the detail card keeps the browsed range, the document scroll and the
 * focused row.
 *
 * Every confirmed command is stated first and placed afterwards. A recovery
 * read rebuilds the browsed range from the first cursor, updates the recovered
 * row when it is still in the range and otherwise continues the read until it
 * is found or the list really ends; only a real empty current list keeps the
 * empty state.
 */

import { useNearListEnd } from "../../shared/ui/use-near-list-end";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  useLocation,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { useAuthGeneration, useAuthToken } from "../../shared/api/auth-context";
import {
  fetchNotificationDeliveries,
  type OperationsFailure,
} from "../../shared/api/api-client";
import { notificationDeliveriesQueryOptions } from "./notification-query";
import {
  createInventoryReadHandle,
  registerDeliveryReadbackStarter,
  takeDeliveryReadback,
} from "./notification-inventory-readback";
import type {
  NotificationDeliveryModel,
  NotificationDeliveriesPage,
} from "../../entities/operations/notification";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { Button } from "../../shared/ui/Button";
import {
  NotificationWorkspaceHeader,
  useNotificationTabSwitch,
} from "./NotificationWorkspaceHeader";
import {
  nextDeliveryEpoch,
  notificationTabRead,
} from "./notification-tab-entry";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { NotificationShortNotice } from "./NotificationShortNotice";
import { DeliveryDetailWorkspace } from "./DeliveryDetailPage";
import {
  READ_REVEAL_DELAY_MS,
  READ_REVEAL_MINIMUM_MS,
  useReadReveal,
} from "../../shared/ui/read-reveal";
import { useInventoryReadback } from "../../shared/ui/inventory-readback";
import { WorkspaceReadRegion } from "../../shared/ui/workspace-read-region";
import { historyEntryKeyFromState } from "../../shared/navigation/history-entry";
import {
  beginUserScrollIntent,
  captureScrollAnchor,
  isDocumentScrollKeyboardEvent,
  isFocusNavigationKeyboardEvent,
  scheduleScrollAnchorRestore,
  userScrollHasMoved,
  userScrollIsActive,
  type ScrollAnchor,
  type UserScrollIntentState,
} from "../../shared/navigation/scroll-anchor";
import {
  readDeliveryReturnSnapshot,
  writeDeliveryReturnSnapshot,
} from "./delivery-return";
import type {
  DeliveryPageRead,
  InventoryReadHandle,
} from "./notification-inventory-readback";
import {
  deliveryLatestResultLabel,
  deliveryStatusLabel,
  formatNotificationTime,
  notificationEventLabel,
} from "./notification-presentation";
import {
  readDeliveryRecoveryOutcome,
  type DeliveryRecoveryOutcome,
} from "./delivery-recovery";

/** The deliveries already read into this browser entry's list. */
interface DeliveryCollection {
  readonly items: readonly NotificationDeliveryModel[];
  readonly nextCursor: string | null;
  readonly batches: number;
}

const EMPTY_COLLECTION: DeliveryCollection = {
  items: [],
  nextCursor: null,
  batches: 0,
};

/** One recovery read-back rebuilding the browsed range. */
interface DeliveryReadbackMeta {
  readonly outcome: DeliveryRecoveryOutcome;
  readonly anchorId: string;
  readonly anchorIndex: number;
  readonly rebuildBatches: number;
}

/** The one bounded statement of this recovery in the list's own read region. */
function readbackStatement(outcome: DeliveryRecoveryOutcome): string {
  return outcome.action === "timeout"
    ? `本次恢复未确认：${outcome.message}`
    : `本次恢复已确认：${outcome.message}`;
}

/** Append one server batch, keeping its order and one row per delivery id. */
function appendBatch(
  previous: DeliveryCollection,
  page: NotificationDeliveriesPage,
  requested: string | null,
): DeliveryCollection {
  const seen = new Set(previous.items.map((item) => item.deliveryId));
  const appended = page.items.filter((item) => !seen.has(item.deliveryId));
  return {
    items:
      appended.length === 0 ? previous.items : [...previous.items, ...appended],
    // A boundary that only repeats the cursor just read cannot advance this
    // list; it is the end of what this service can confirm.
    nextCursor: page.nextCursor === requested ? null : page.nextCursor,
    batches: previous.batches + 1,
  };
}

export function DeliveryListPage() {
  const token = useAuthToken();
  const authGeneration = useAuthGeneration();
  // A fresh principal context gets fresh session state and a fresh read
  // identity; late responses from the previous context keep their old query
  // key and cannot take over this page.
  return <DeliveryListPageSession key={`${token ?? ""}|${authGeneration}`} />;
}

function DeliveryListPageSession() {
  const token = useAuthToken();
  const authGeneration = useAuthGeneration();
  const navigate = useNavigate();
  const location = useLocation();
  const historyEntryKey = historyEntryKeyFromState(location.state);
  const queryClient = useQueryClient();
  const tabs = useNotificationTabSwitch("deliveries");
  const searchParams = useSearch({ strict: false }) as Record<string, unknown>;
  const hasLegacySearch = Object.prototype.hasOwnProperty.call(
    searchParams,
    "status",
  );

  useEffect(() => {
    if (
      location.pathname !== "/operations/notifications/deliveries" ||
      !hasLegacySearch ||
      Object.keys(searchParams).length === 0
    ) {
      return;
    }
    void navigate({
      to: "/operations/notifications/deliveries",
      search: {},
      state: location.state as never,
      replace: true,
    });
  }, [
    hasLegacySearch,
    location.pathname,
    location.state,
    navigate,
    searchParams,
  ]);

  const [batchCursor, setBatchCursor] = useState<string | null>(null);
  const [initialReturn] = useState(() =>
    readDeliveryReturnSnapshot(token, authGeneration, historyEntryKey),
  );
  const [prepared] = useState(() => {
    if (initialReturn !== null) return null;
    const entry = notificationTabRead(
      location.state,
      location.pathname,
      authGeneration,
    );
    const epoch = entry?.epoch;
    if (epoch === undefined || epoch === null) return null;
    const state = queryClient.getQueryState(
      notificationDeliveriesQueryOptions(token, null, true, epoch).queryKey,
    );
    return state?.status === "success" || state?.status === "error"
      ? { epoch, data: state.data, updatedAt: state.dataUpdatedAt }
      : null;
  });
  const [readEpoch, setReadEpoch] = useState(
    () => prepared?.epoch ?? nextDeliveryEpoch(),
  );
  const [collection, setCollection] = useState<DeliveryCollection>(() => {
    if (initialReturn !== null) {
      return {
        items: initialReturn.items,
        nextCursor: initialReturn.nextCursor,
        batches: initialReturn.batches,
      };
    }
    return prepared?.data?.ok === true
      ? appendBatch(EMPTY_COLLECTION, prepared.data.model, null)
      : EMPTY_COLLECTION;
  });
  const presentedState = useRef<unknown>(null);
  const collectionRef = useRef(collection);
  const tokenRef = useRef(token);
  const generationRef = useRef(authGeneration);
  const historyEntryKeyRef = useRef(historyEntryKey);
  const scrollYRef = useRef(
    initialReturn?.scrollY ??
      (typeof window === "undefined" ? 0 : window.scrollY),
  );
  const scrollAnchorRef = useRef<ScrollAnchor | null>(null);
  const scrollRestoreCancelRef = useRef<(() => void) | null>(null);
  const restoreTimerRef = useRef<number | null>(null);
  const restoringRef = useRef(false);
  const returnAnchorRef = useRef<{
    readonly anchor: ScrollAnchor;
    readonly pathname: string;
  } | null>(
    initialReturn === null
      ? null
      : {
          anchor: initialReturn.anchor ?? {
            id: "",
            top: 0,
            scrollY: initialReturn.scrollY,
          },
          pathname: location.pathname,
        },
  );
  const pendingAnchorApplyRef = useRef(initialReturn !== null);
  const awaitingRebuildRef = useRef(initialReturn !== null);
  const userScrollIntentRef = useRef<UserScrollIntentState | null>(null);
  const [anchorTick, setAnchorTick] = useState(0);

  useEffect(() => {
    collectionRef.current = collection;
    tokenRef.current = token;
    generationRef.current = authGeneration;
  });

  useEffect(() => {
    if (location.pathname === "/operations/notifications/deliveries") {
      historyEntryKeyRef.current = historyEntryKey;
    }
  }, [historyEntryKey, location.pathname]);

  const captureDeliveryAnchor = useCallback(() => {
    if (
      typeof document === "undefined" ||
      window.location.pathname !== "/operations/notifications/deliveries"
    ) {
      return null;
    }
    scrollYRef.current = window.scrollY;
    const anchor = captureScrollAnchor(
      ".mf-notification-list-section .mf-notification-list-card",
      (element) => element.id,
    );
    if (anchor !== null) scrollAnchorRef.current = anchor;
    return anchor;
  }, []);

  const applyReturnAnchor = useCallback(() => {
    const saved = returnAnchorRef.current;
    if (saved === null || saved.pathname !== location.pathname) return;
    const target = saved.anchor;
    if (
      typeof window === "undefined" ||
      typeof window.scrollTo !== "function" ||
      (target.id === "" && target.scrollY <= 0)
    ) {
      return;
    }
    scrollRestoreCancelRef.current?.();
    restoringRef.current = true;
    if (restoreTimerRef.current !== null) {
      window.clearTimeout(restoreTimerRef.current);
    }
    restoreTimerRef.current = window.setTimeout(() => {
      restoringRef.current = false;
      restoreTimerRef.current = null;
    }, 220);
    scrollRestoreCancelRef.current = scheduleScrollAnchorRestore(
      target,
      (id) => document.getElementById(id),
      { isUserScrollActive: () => userScrollIsActive(userScrollIntentRef) },
    );
  }, [location.pathname]);

  useLayoutEffect(() => {
    if (!pendingAnchorApplyRef.current) return;
    if (collection.batches === 0) return;
    pendingAnchorApplyRef.current = false;
    applyReturnAnchor();
    if (!awaitingRebuildRef.current) {
      returnAnchorRef.current = null;
    }
  }, [anchorTick, applyReturnAnchor, collection.batches]);

  useEffect(() => {
    return () => {
      scrollRestoreCancelRef.current?.();
      scrollRestoreCancelRef.current = null;
      if (restoreTimerRef.current !== null) {
        window.clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
      restoringRef.current = false;
    };
  }, []);

  useEffect(() => {
    const updateUserScrollAnchor = () => {
      const anchor = captureDeliveryAnchor();
      const saved = returnAnchorRef.current;
      if (anchor !== null && saved !== null) {
        returnAnchorRef.current = { ...saved, anchor };
      }
    };
    const markUserScrollGesture = () => {
      beginUserScrollIntent(userScrollIntentRef);
      updateUserScrollAnchor();
    };
    const markKeyScrollIntent = () => {
      beginUserScrollIntent(userScrollIntentRef);
    };
    const onScroll = () => {
      const anchor = captureDeliveryAnchor();
      if (
        anchor !== null &&
        userScrollHasMoved(userScrollIntentRef, window.scrollY)
      ) {
        scrollRestoreCancelRef.current?.();
        scrollRestoreCancelRef.current = null;
        const saved = returnAnchorRef.current;
        if (saved !== null) returnAnchorRef.current = { ...saved, anchor };
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        isDocumentScrollKeyboardEvent(event) ||
        isFocusNavigationKeyboardEvent(event)
      ) {
        markKeyScrollIntent();
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("wheel", markUserScrollGesture, { passive: true });
    window.addEventListener("touchmove", markUserScrollGesture, {
      passive: true,
    });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("wheel", markUserScrollGesture);
      window.removeEventListener("touchmove", markUserScrollGesture);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [captureDeliveryAnchor]);

  useEffect(() => {
    if (!restoringRef.current) captureDeliveryAnchor();
  });

  useEffect(() => {
    const persist = () => {
      const current = collectionRef.current;
      if (current.batches <= 0) return;
      writeDeliveryReturnSnapshot(
        tokenRef.current,
        generationRef.current,
        historyEntryKeyRef.current,
        current,
        scrollYRef.current,
        scrollAnchorRef.current,
      );
    };
    return persist;
  }, []);

  const [mainFailure, setMainFailure] = useState<OperationsFailure | null>(
    () => (prepared?.data?.ok === false ? prepared.data.failure : null),
  );
  const [tailFailure, setTailFailure] = useState<{
    readonly cursor: string | null;
  } | null>(null);
  const [recoveryOutcome, setRecoveryOutcome] =
    useState<DeliveryRecoveryOutcome | null>(null);
  const [selectedDeliveryId, setSelectedDeliveryId] = useState<string | null>(
    null,
  );
  const [focusAfterRead, setFocusAfterRead] = useState<{
    readonly deliveryId: string;
    readonly index: number;
  } | null>(null);
  const [mergedIdentity, setMergedIdentity] = useState<{
    readonly cursor: string | null;
    readonly dataUpdatedAt: number;
  } | null>(() =>
    prepared?.data === undefined
      ? null
      : { cursor: null, dataUpdatedAt: prepared.updatedAt },
  );
  const [restoring, setRestoring] = useState(initialReturn !== null);
  const restoreTargetRef = useRef(Math.max(1, initialReturn?.batches ?? 1));
  const restoreFreshRef = useRef<DeliveryCollection | null>(null);
  const anchorScrolled = useRef<string | null>(null);
  const tailRef = useRef<HTMLDivElement | null>(null);

  const readbackMetaRef = useRef<DeliveryReadbackMeta | null>(null);
  const [readbackMeta, setReadbackMeta] = useState<DeliveryReadbackMeta | null>(
    null,
  );
  const pendingReadbackHandleRef =
    useRef<InventoryReadHandle<DeliveryPageRead> | null>(null);
  const appliedReadbackResultRef = useRef<DeliveryCollection | null>(null);

  const readDeliveryReadback =
    useCallback(async (): Promise<DeliveryCollection> => {
      const meta = readbackMetaRef.current;
      if (meta === null || token === null) {
        throw new Error("delivery readback unavailable");
      }
      const handle = pendingReadbackHandleRef.current;
      pendingReadbackHandleRef.current = null;
      let firstPage: NotificationDeliveriesPage | null;
      if (handle !== null) {
        firstPage = await handle.promise;
      } else {
        const first = await fetchNotificationDeliveries(token, {
          limit: 20,
          cursor: null,
        });
        if (!first.ok) throw new Error(first.failure.title);
        firstPage = first.model;
      }
      if (firstPage === null) {
        throw new Error("delivery readback unavailable");
      }
      let fresh = appendBatch(EMPTY_COLLECTION, firstPage, null);
      let cursor = fresh.nextCursor;
      while (fresh.batches < meta.rebuildBatches && cursor !== null) {
        const next = await fetchNotificationDeliveries(token, {
          limit: 20,
          cursor,
        });
        if (!next.ok) throw new Error(next.failure.title);
        fresh = appendBatch(fresh, next.model, cursor);
        cursor = fresh.nextCursor;
      }
      return fresh;
    }, [token]);

  const readback = useInventoryReadback<DeliveryCollection>({
    scopeKey: `${token ?? ""}|${authGeneration}|delivery`,
    read: readDeliveryReadback,
    retryOnFailure: () => readbackMetaRef.current?.outcome.action !== "timeout",
  });
  const readbackStart = readback.start;
  const readbackExitCompleteMark = readback.exitCompleteMark;
  const readbackRetry = readback.retry;

  const readbackOwnsCapturedList =
    readbackMeta !== null &&
    readback.exitComplete &&
    (readback.phase === "reading" || readback.phase === "failed");

  useEffect(() => {
    const unregister = registerDeliveryReadbackStarter(token, () =>
      createInventoryReadHandle(
        (async () => {
          try {
            const read = await fetchNotificationDeliveries(token, {
              limit: 20,
              cursor: null,
            });
            return read.ok ? read.model : null;
          } catch {
            return null;
          }
        })(),
      ),
    );
    return unregister;
  }, [token]);

  const collectionReady = collection.batches > 0;
  const queryEnabled =
    token !== null &&
    !readbackOwnsCapturedList &&
    (restoring ||
      (batchCursor !== null && mainFailure === null && tailFailure === null) ||
      (collection.batches === 0 && mainFailure === null));
  const query = useQuery({
    ...notificationDeliveriesQueryOptions(
      token,
      batchCursor,
      queryEnabled,
      readEpoch,
    ),
    retryOnMount: prepared?.epoch !== readEpoch,
  });

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (query.data === undefined) return;
    if (readbackOwnsCapturedList) return;
    if (!restoring && mainFailure !== null) return;
    const identity = {
      cursor: batchCursor,
      dataUpdatedAt: query.dataUpdatedAt,
    };
    if (
      mergedIdentity !== null &&
      mergedIdentity.cursor === identity.cursor &&
      mergedIdentity.dataUpdatedAt === identity.dataUpdatedAt
    ) {
      return;
    }
    setMergedIdentity(identity);
    if (restoring) {
      if (query.data.ok !== true) {
        restoreTargetRef.current = Math.max(1, restoreTargetRef.current);
        restoreFreshRef.current = null;
        setRestoring(false);
        setBatchCursor(null);
        setMainFailure(query.data.failure ?? null);
        return;
      }
      const page = query.data.model;
      const fresh = appendBatch(
        restoreFreshRef.current ?? EMPTY_COLLECTION,
        page,
        batchCursor,
      );
      restoreFreshRef.current = fresh;
      if (
        fresh.batches < restoreTargetRef.current &&
        fresh.nextCursor !== null
      ) {
        setBatchCursor(fresh.nextCursor);
        return;
      }
      restoreTargetRef.current = Math.max(1, fresh.batches);
      restoreFreshRef.current = null;
      setRestoring(false);
      setMainFailure(null);
      setTailFailure(null);
      setCollection(fresh);
      setBatchCursor(null);
      setMergedIdentity(null);
      setReadEpoch(nextDeliveryEpoch());
      pendingAnchorApplyRef.current = true;
      awaitingRebuildRef.current = false;
      setAnchorTick((value) => value + 1);
      return;
    }
    if (query.data.ok !== true) {
      if (batchCursor === null) {
        restoreTargetRef.current = 1;
        setMainFailure(query.data.failure);
        setCollection(EMPTY_COLLECTION);
        setTailFailure(null);
      } else {
        setTailFailure({ cursor: batchCursor });
      }
      return;
    }
    setMainFailure(null);
    const page = query.data.model;
    setCollection((current) => appendBatch(current, page, batchCursor));
  }, [
    batchCursor,
    mergedIdentity,
    mainFailure,
    query.data,
    query.dataUpdatedAt,
    readbackOwnsCapturedList,
    restoring,
  ]);

  useEffect(() => {
    if (readbackOwnsCapturedList) return;
    if (!query.isError) return;
    if (restoring) return;
    if (batchCursor !== null) {
      setTailFailure({ cursor: batchCursor });
    }
  }, [batchCursor, query.isError, readbackOwnsCapturedList, restoring]);

  useEffect(() => {
    const result = readback.result;
    if (
      result === null ||
      readback.phase !== "done" ||
      !readback.exitComplete ||
      readbackMeta === null
    ) {
      return;
    }
    if (appliedReadbackResultRef.current === result) return;
    const meta = readbackMetaRef.current;
    if (meta === null) return;
    appliedReadbackResultRef.current = result;
    setCollection(result);
    setMainFailure(null);
    setTailFailure(null);
    setBatchCursor(null);
    setMergedIdentity(null);
    setReadEpoch(nextDeliveryEpoch());
    const foundIndex = result.items.findIndex(
      (item) => item.deliveryId === meta.anchorId,
    );
    setFocusAfterRead({
      deliveryId: meta.anchorId,
      index:
        foundIndex >= 0
          ? foundIndex
          : Math.max(0, Math.min(meta.anchorIndex, result.items.length - 1)),
    });
  }, [readback.exitComplete, readback.phase, readback.result, readbackMeta]);

  useEffect(() => {
    if (recoveryOutcome === null) return undefined;
    const timer = window.setTimeout(() => setRecoveryOutcome(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [recoveryOutcome]);

  useNearListEnd({
    marker: tailRef,
    enabled:
      collection.batches > 0 &&
      collection.nextCursor !== null &&
      batchCursor !== collection.nextCursor &&
      !query.isFetching &&
      tailFailure === null &&
      !readbackOwnsCapturedList &&
      !restoring &&
      mainFailure === null,
    scope: collection.nextCursor,
    rootMargin: "0px 0px 360px 0px",
    documentFallbackDistance: 360,
    onNearEnd: () => {
      if (
        collection.nextCursor !== null &&
        batchCursor !== collection.nextCursor &&
        !query.isFetching &&
        tailFailure === null &&
        !readbackOwnsCapturedList &&
        !restoring &&
        mainFailure === null
      ) {
        setBatchCursor(collection.nextCursor);
      }
    },
  });

  useEffect(() => {
    if (focusAfterRead === null) return;
    if (
      readbackMeta !== null &&
      readback.exitComplete &&
      readback.phase !== "done"
    ) {
      return;
    }
    if (query.isFetching || selectedDeliveryId !== null) return;
    setFocusAfterRead(null);
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>(
        ".mf-notification-list-section .mf-notification-list-card",
      ),
    );
    const direct = document.getElementById(
      `notification-delivery-${focusAfterRead.deliveryId}`,
    );
    const order = [
      ...(direct !== null && rows.includes(direct) ? [direct] : []),
      ...rows.slice(focusAfterRead.index),
      ...rows.slice(0, focusAfterRead.index).reverse(),
    ];
    const target = order.find((row) =>
      row.querySelector("[id^='notification-delivery-view-']"),
    );
    if (target !== undefined) {
      target.scrollIntoView?.({ block: "nearest" });
      target
        .querySelector<HTMLElement>("[id^='notification-delivery-view-']")
        ?.focus({ preventScroll: true });
      return;
    }
    document
      .getElementById("notification-deliveries-background")
      ?.focus({ preventScroll: true });
  }, [
    focusAfterRead,
    query.isFetching,
    readback.exitComplete,
    readback.phase,
    readbackMeta,
    selectedDeliveryId,
  ]);

  /* eslint-enable react-hooks/set-state-in-effect */
  const beginRecoveryOutcome = useCallback(
    (outcome: DeliveryRecoveryOutcome, clearSelected: boolean) => {
      const browsed = Math.max(1, collection.batches);
      const rendered = Array.from(
        document.querySelectorAll<HTMLElement>(
          ".mf-notification-list-section .mf-notification-list-card",
        ),
      );
      const anchorRow = document.getElementById(
        `notification-delivery-${outcome.deliveryId}`,
      );
      const anchorIndex =
        anchorRow === null ? 0 : Math.max(0, rendered.indexOf(anchorRow));
      const meta: DeliveryReadbackMeta = {
        outcome,
        anchorId: outcome.deliveryId,
        anchorIndex,
        rebuildBatches: browsed,
      };
      readbackMetaRef.current = meta;
      setReadbackMeta(meta);
      appliedReadbackResultRef.current = null;
      pendingReadbackHandleRef.current =
        outcome.readbackId === undefined
          ? null
          : takeDeliveryReadback(token, outcome.readbackId);
      setRecoveryOutcome(outcome);
      setMergedIdentity(null);
      restoreFreshRef.current = null;
      setRestoring(false);
      setMainFailure(null);
      setTailFailure(null);
      setBatchCursor(null);
      setFocusAfterRead(null);
      anchorScrolled.current = null;
      if (clearSelected) setSelectedDeliveryId(null);
      readbackStart();
      readbackExitCompleteMark();
    },
    [collection.batches, readbackExitCompleteMark, readbackStart, token],
  );

  useEffect(() => {
    const outcome = readDeliveryRecoveryOutcome(location.state);
    if (outcome === null || presentedState.current === location.state) return;
    presentedState.current = location.state;
    beginRecoveryOutcome(outcome, false);
    void navigate({
      to: "/operations/notifications/deliveries",
      search: {},
      state: {} as never,
      replace: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state, navigate]);

  useEffect(() => {
    if (focusAfterRead === null) return;
    const row = document.getElementById(
      `notification-delivery-${focusAfterRead.deliveryId}`,
    );
    if (row === null || anchorScrolled.current === focusAfterRead.deliveryId) {
      return;
    }
    anchorScrolled.current = focusAfterRead.deliveryId;
    row.scrollIntoView?.({ block: "nearest" });
  }, [focusAfterRead]);

  const retryTail = () => {
    if (tailFailure === null) return;
    setTailFailure(null);
    setReadEpoch(nextDeliveryEpoch());
  };

  const retryDeliveryMain = () => {
    if (restoring) return;
    const target = Math.max(1, restoreTargetRef.current);
    restoreTargetRef.current = target;
    restoreFreshRef.current = null;
    setMergedIdentity(null);
    setTailFailure(null);
    setBatchCursor(null);
    setRestoring(true);
    setReadEpoch(nextDeliveryEpoch());
  };

  const readbackVisible =
    readbackMeta !== null &&
    readback.exitComplete &&
    (readback.phase === "failed" ||
      (readback.phase === "reading" && readback.showWaiting));
  const readbackBlocking = readback.blockInteractions;
  const initialPending =
    !collectionReady &&
    !restoring &&
    !query.isError &&
    query.data?.ok !== false &&
    mainFailure === null &&
    readback.phase === "idle" &&
    !readbackOwnsCapturedList;
  const tailRevealed = useReadReveal(
    query.isFetching &&
      batchCursor !== null &&
      !restoring &&
      mainFailure === null &&
      !readbackOwnsCapturedList,
    READ_REVEAL_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
    batchCursor ?? "",
  );

  return (
    <>
      {recoveryOutcome !== null && (
        <NotificationShortNotice
          message={recoveryOutcome.message}
          tone={recoveryOutcome.tone}
          corner={recoveryOutcome.tone !== "status"}
        />
      )}
      <AuthorizedReadBoundary
        query={query}
        unavailableTitle="通知投递记录暂时不可用"
      >
        {({ data, isFetching }) => {
          const rows = collection.items;
          const failure =
            mainFailure ??
            (!collectionReady && data?.ok === false ? data.failure : null);
          return (
            <div
              className="mf-notifications-page"
              id="notification-deliveries-background"
              tabIndex={-1}
              onClickCapture={
                readbackBlocking
                  ? (event) => {
                      event.preventDefault();
                      event.stopPropagation();
                    }
                  : undefined
              }
              onKeyDownCapture={
                readbackBlocking
                  ? (event) => {
                      if (
                        event.key === "Enter" ||
                        event.key === " " ||
                        event.key === "Spacebar"
                      ) {
                        event.preventDefault();
                        event.stopPropagation();
                      }
                    }
                  : undefined
              }
            >
              <NotificationWorkspaceHeader section="deliveries" tabs={tabs} />
              <WorkspaceReadRegion
                tabWaiting={tabs.waiting !== null}
                pending={initialPending}
                scope={`delivery|${readEpoch}`}
                title="正在读取投递记录"
                description="读取持久的通知投递状态。"
              >
                {!readbackOwnsCapturedList && failure !== null ? (
                  <>
                    <StatusBanner variant="error" title={failure.title}>
                      <p>{failure.nextAction}</p>
                      <div className="mf-actions">
                        <Link
                          className="mf-button mf-button-secondary"
                          to="/operations/notifications"
                        >
                          返回通知
                        </Link>
                        <button
                          type="button"
                          className="mf-button mf-button-secondary"
                          disabled={restoring || isFetching}
                          onClick={retryDeliveryMain}
                        >
                          重新读取
                        </button>
                      </div>
                    </StatusBanner>
                  </>
                ) : !collectionReady && !readbackOwnsCapturedList ? null : (
                  <>
                    {readbackVisible && readbackMeta !== null && (
                      <StatusBanner
                        variant={readback.phase === "failed" ? "error" : "info"}
                        title={
                          readback.phase === "failed"
                            ? "投递清单读取失败"
                            : "正在读回投递清单"
                        }
                      >
                        <p>{readbackStatement(readbackMeta.outcome)}</p>
                        <p>
                          {readback.phase === "failed"
                            ? "当前投递清单没有读回，下面的旧记录不再展示。"
                            : "正在读取恢复后的投递记录。"}
                        </p>
                        {readback.phase === "failed" && (
                          <div className="mf-actions">
                            <Button
                              type="button"
                              variant="secondary"
                              onClick={readbackRetry}
                            >
                              重新读取
                            </Button>
                          </div>
                        )}
                      </StatusBanner>
                    )}

                    <section
                      className="mf-notification-list-section"
                      aria-label="投递记录"
                    >
                      {readbackVisible &&
                      readbackMeta !== null ? null : rows.length === 0 ? (
                        <div className="mf-notification-empty">
                          <p>暂无投递记录。</p>
                        </div>
                      ) : (
                        <ul className="mf-notification-cards mf-workspace-list-surface">
                          {rows.map((item) => {
                            const latestResult = deliveryLatestResultLabel(
                              item.responseStatus,
                              item.failureCategory,
                            );
                            const failed =
                              item.failureCategory !== null &&
                              item.failureCategory !==
                                `http_${item.responseStatus}`;
                            return (
                              <li
                                className="mf-notification-list-card"
                                key={item.deliveryId}
                                tabIndex={-1}
                                id={`notification-delivery-${item.deliveryId}`}
                              >
                                <div className="mf-notification-list-info">
                                  <div className="mf-notification-card-head">
                                    <div className="mf-notification-id-row">
                                      <strong className="mf-notification-webhook-name">
                                        {notificationEventLabel(item.eventType)}
                                      </strong>
                                      <span
                                        className={
                                          item.status === "dead-letter"
                                            ? "mf-notification-badge mf-notification-badge-danger"
                                            : item.status === "delivered"
                                              ? "mf-notification-badge mf-notification-badge-active"
                                              : "mf-notification-badge"
                                        }
                                      >
                                        {deliveryStatusLabel(item.status)}
                                      </span>
                                    </div>
                                  </div>
                                  <p className="mf-notification-events">
                                    {item.webhookId} ·{" "}
                                    {formatNotificationTime(item.updatedAt)} ·
                                    尝试 {item.attempts} 次
                                  </p>
                                  {latestResult !== null && (
                                    <p className="mf-notification-events">
                                      <span
                                        className={
                                          failed
                                            ? "mf-notification-event mf-notification-event-danger"
                                            : "mf-notification-event"
                                        }
                                      >
                                        {latestResult}
                                      </span>
                                    </p>
                                  )}
                                </div>
                                <div className="mf-notification-actions">
                                  <button
                                    type="button"
                                    className="mf-button mf-button-secondary mf-card-opening-invoker"
                                    id={`notification-delivery-view-${item.deliveryId}`}
                                    onClick={() => {
                                      tabs.cancel();
                                      setSelectedDeliveryId(item.deliveryId);
                                    }}
                                  >
                                    查看投递
                                  </button>
                                </div>
                                <details className="mf-notification-diagnostics">
                                  <summary>诊断信息</summary>
                                  <dl>
                                    <dt>投递标识</dt>
                                    <dd>{item.deliveryId}</dd>
                                    <dt>Webhook</dt>
                                    <dd>{item.webhookId}</dd>
                                    <dt>事件标识</dt>
                                    <dd>
                                      {item.eventType}（{item.eventId}）
                                    </dd>
                                    <dt>上次更新</dt>
                                    <dd>{item.updatedAt}</dd>
                                    <dt>下次自动尝试</dt>
                                    <dd>{item.nextAttemptAt}</dd>
                                    <dt>失败类别</dt>
                                    <dd>{item.failureCategory ?? "无"}</dd>
                                  </dl>
                                </details>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </section>
                    {!readbackOwnsCapturedList &&
                      collection.nextCursor !== null &&
                      tailFailure === null && (
                        <div
                          aria-hidden="true"
                          className="mf-notification-tail"
                          ref={tailRef}
                        />
                      )}

                    {!readbackOwnsCapturedList &&
                      tailFailure !== null &&
                      collectionReady && (
                        <StatusBanner variant="error" title="未能读取更多投递">
                          <p>已读取的投递记录仍然有效；这里只重试这一批。</p>
                          <div className="mf-actions">
                            <Button
                              type="button"
                              variant="secondary"
                              disabled={isFetching}
                              onClick={retryTail}
                            >
                              {isFetching ? "正在重新读取…" : "重新读取"}
                            </Button>
                          </div>
                        </StatusBanner>
                      )}
                    {tailFailure === null && tailRevealed && (
                      <p className="mf-dashboard-meta">正在读取更多投递…</p>
                    )}
                  </>
                )}
              </WorkspaceReadRegion>
            </div>
          );
        }}
      </AuthorizedReadBoundary>
      {selectedDeliveryId !== null && (
        <DeliveryDetailWorkspace
          key={selectedDeliveryId}
          deliveryId={selectedDeliveryId}
          onClose={() => {
            const closingId = selectedDeliveryId;
            setSelectedDeliveryId(null);
            window.requestAnimationFrame(() => {
              (
                document.getElementById(
                  `notification-delivery-view-${closingId}`,
                ) ??
                document.getElementById("notification-deliveries-background")
              )?.focus({ preventScroll: true });
            });
          }}
          onSettled={(outcome) => beginRecoveryOutcome(outcome, true)}
        />
      )}
    </>
  );
}
