/**
 * V2 Notification deliveries workspace.
 *
 * The durable delivery list is read forward in batches of 20: reaching the
 * bottom appends the next batch, one cursor is single-flight, the server order
 * is kept and a delivery id appears once. The status condition and the first
 * cursor are the only read identity; closing the detail card keeps the browsed
 * range, the document scroll and the focused row.
 *
 * Every confirmed command is stated first and placed afterwards. A recovery
 * read rebuilds the browsed range from this condition's first cursor, anchors
 * the recovered row when it is still in the filter and otherwise continues the
 * read until it is found or the list really ends; only a real empty current
 * list keeps the empty state.
 */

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
import {
  notificationDeliveriesQueryKey,
  notificationDeliveriesQueryOptions,
} from "./notification-query";
import {
  createInventoryReadHandle,
  registerDeliveryReadbackStarter,
  takeDeliveryReadback,
} from "./notification-inventory-readback";
import {
  NOTIFICATION_DELIVERY_STATUSES,
  type NotificationDeliveryModel,
  type NotificationDeliveriesPage,
  type NotificationDeliveryStatus,
} from "../../entities/operations/notification";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { Button } from "../../shared/ui/Button";
import { NotificationWorkspaceHeader } from "./NotificationWorkspaceHeader";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { NotificationShortNotice } from "./NotificationShortNotice";
import { DeliveryDetailWorkspace } from "./DeliveryDetailPage";
import {
  READ_REVEAL_DELAY_MS,
  READ_REVEAL_LIST_DELAY_MS,
  READ_REVEAL_MINIMUM_MS,
  useReadHint,
  useReadReveal,
  useReservedReadWait,
} from "../../shared/ui/read-reveal";
import { ReadWaitStatus } from "../../shared/ui/read-wait-status";
import { historyEntryKeyFromState } from "../../shared/navigation/history-entry";
import {
  captureScrollAnchor,
  scheduleScrollAnchorRestore,
  type ScrollAnchor,
} from "../../shared/navigation/scroll-anchor";
import {
  readDeliveryReturnSnapshot,
  writeDeliveryReturnSnapshot,
  type DeliveryReturnSnapshot,
} from "./delivery-return";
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

/** The browses this condition has already placed on screen. */
interface DeliveryCollection {
  readonly subject: string;
  readonly items: readonly NotificationDeliveryModel[];
  readonly nextCursor: string | null;
  readonly batches: number;
}

const EMPTY_COLLECTION: DeliveryCollection = {
  subject: "",
  items: [],
  nextCursor: null,
  batches: 0,
};

let deliveryEpochCounter = 0;
function nextDeliveryEpoch(): number {
  return (deliveryEpochCounter += 1);
}

/** One recovery waiting for this filter's own read-back. */
interface DeliveryReadback {
  readonly subject: string;
  readonly outcome: DeliveryRecoveryOutcome;
  readonly anchorId: string;
  /** The recovered row's rendered position before the recovery was sent. */
  readonly anchorIndex: number;
  /** At least the batches that were browsed before the recovery. */
  readonly rebuildBatches: number;
  /**
   * `waiting` holds the read-back until the reset collection is the one on
   * screen; otherwise it could settle against the previous 40 rows.
   */
  readonly phase: "waiting" | "reading" | "failed";
}

/** The one bounded statement of this recovery in the list's own read region. */
function readbackStatement(outcome: DeliveryRecoveryOutcome): string {
  return outcome.action === "timeout"
    ? `本次恢复未确认：${outcome.message}`
    : `本次恢复已确认：${outcome.message}`;
}

function readSafeSearchValue(
  search: Record<string, unknown>,
  key: string,
): string | null {
  const value = search[key];
  return typeof value === "string" && value.length > 0 ? value : null;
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
    subject: previous.subject,
    items:
      appended.length === 0 ? previous.items : [...previous.items, ...appended],
    // A boundary that only repeats the cursor just read cannot advance this
    // list; it is the end of what this service can confirm.
    nextCursor: page.nextCursor === requested ? null : page.nextCursor,
    batches: previous.batches + 1,
  };
}

function nearDocumentBottom(): boolean {
  const root = document.scrollingElement ?? document.documentElement;
  if (root === null) return false;
  return root.scrollHeight - root.scrollTop - root.clientHeight <= 360;
}

export function DeliveryListPage() {
  const token = useAuthToken();
  const authGeneration = useAuthGeneration();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const historyEntryKey = historyEntryKeyFromState(location.state);
  const searchParams = useSearch({ strict: false }) as Record<string, unknown>;
  const rawStatus = readSafeSearchValue(searchParams, "status");
  // An unknown status filter is read as "all": the backend rejects arbitrary
  // status tokens, so the UI never sends one.
  const statusFilter: NotificationDeliveryStatus | "all" =
    rawStatus !== null &&
    (NOTIFICATION_DELIVERY_STATUSES as readonly string[]).includes(rawStatus)
      ? (rawStatus as NotificationDeliveryStatus)
      : "all";
  const effectiveStatus = statusFilter === "all" ? null : statusFilter;
  const subject = effectiveStatus ?? "all";

  const [batchCursor, setBatchCursor] = useState<string | null>(null);
  // Every mount and explicit rebuild is a fresh read of this condition, never
  // a cached answer of a read that already failed or belongs to a previous
  // visit. A return snapshot restores the visible range first, then rebuilds
  // it from the first cursor in the background.
  const [readEpoch, setReadEpoch] = useState(() => nextDeliveryEpoch());
  const readEpochRef = useRef(readEpoch);
  const [externalRead, setExternalRead] = useState<
    "idle" | "pending" | "failed"
  >("idle");
  const deliveryReadbackSeq = useRef(0);
  const [initialReturn] = useState<DeliveryReturnSnapshot | null>(() =>
    readDeliveryReturnSnapshot(token, authGeneration, historyEntryKey),
  );
  const [collection, setCollection] = useState<DeliveryCollection>(() => {
    if (initialReturn !== null && initialReturn.subject === subject) {
      return {
        subject,
        items: initialReturn.items,
        nextCursor: initialReturn.nextCursor,
        batches: initialReturn.batches,
      };
    }
    return { ...EMPTY_COLLECTION, subject };
  });
  const collectionRef = useRef(collection);
  const subjectRef = useRef(subject);
  const historyEntryKeyRef = useRef(historyEntryKey);
  const tokenRef = useRef(token);
  const generationRef = useRef(authGeneration);
  const scrollYRef = useRef(
    initialReturn?.scrollY ??
      (typeof window === "undefined" ? 0 : window.scrollY),
  );
  const scrollRestoreRef = useRef<ScrollAnchor | null>(
    initialReturn === null
      ? null
      : (initialReturn.anchor ?? {
          id: "",
          top: 0,
          scrollY: initialReturn.scrollY,
        }),
  );
  const scrollAnchorRef = useRef<ScrollAnchor | null>(null);
  const scrollRestoreCancelRef = useRef<(() => void) | null>(null);
  const [restore, setRestore] = useState<{
    readonly subject: string;
    readonly targetBatches: number;
  } | null>(() =>
    initialReturn === null
      ? null
      : {
          subject: initialReturn.subject,
          targetBatches: initialReturn.batches,
        },
  );
  const restoreFreshRef = useRef<DeliveryCollection | null>(null);
  const restoreFailedTargetRef = useRef(
    Math.max(1, initialReturn?.batches ?? 1),
  );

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
  const [mainFailure, setMainFailure] = useState<OperationsFailure | null>(
    null,
  );
  const [tailFailure, setTailFailure] = useState<{
    readonly subject: string;
    readonly cursor: string | null;
  } | null>(null);
  const [readback, setReadback] = useState<DeliveryReadback | null>(null);
  const [recoveryOutcome, setRecoveryOutcome] =
    useState<DeliveryRecoveryOutcome | null>(null);
  const [selectedDeliveryId, setSelectedDeliveryId] = useState<string | null>(
    null,
  );
  const [focusAfterRead, setFocusAfterRead] = useState<{
    readonly subject: string;
    readonly deliveryId: string;
    readonly index: number;
  } | null>(null);
  const [mergedIdentity, setMergedIdentity] = useState<{
    readonly subject: string;
    readonly cursor: string | null;
    readonly dataUpdatedAt: number;
  } | null>(null);
  const presentedState = useRef<unknown>(null);
  const anchorScrolled = useRef<string | null>(null);
  const tailRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    readEpochRef.current = readEpoch;
  }, [readEpoch]);

  const query = useQuery(
    notificationDeliveriesQueryOptions(
      token,
      effectiveStatus,
      batchCursor,
      externalRead === "idle",
      readEpoch,
    ),
  );
  const readbackPending =
    readback !== null &&
    (readback.phase === "reading" || readback.phase === "waiting");
  const readbackRevealed = useReadReveal(
    readbackPending,
    READ_REVEAL_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
    subject,
  );
  const collectionReady =
    collection.subject === subject && collection.batches > 0;
  const restoreActive = restore !== null && restore.subject === subject;
  const tailRevealed = useReadReveal(
    query.isFetching &&
      batchCursor !== null &&
      !restoreActive &&
      mainFailure === null,
    READ_REVEAL_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
    `${subject}|${batchCursor ?? ""}`,
  );
  const initialPending =
    !collectionReady &&
    query.data === undefined &&
    readback === null &&
    !restoreActive &&
    mainFailure === null;
  const initialWait = useReadHint(
    initialPending,
    READ_REVEAL_LIST_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
    `${subject}|${readEpoch}`,
  );
  const initialWaitRef = useRef<HTMLElement | null>(null);
  const initialWaitSlot = useReservedReadWait(
    initialWait.visible,
    `${subject}|${readEpoch}`,
    initialWaitRef,
  );

  useEffect(() => {
    const unregister = registerDeliveryReadbackStarter(token, subject, () =>
      createInventoryReadHandle(
        (async () => {
          try {
            const read = await fetchNotificationDeliveries(token, {
              limit: 20,
              status: effectiveStatus,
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
  }, [effectiveStatus, subject, token]);

  // A different status condition is a different list: its rows, cursor,
  // failure and every pending recovery belong to the previous one.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    deliveryReadbackSeq.current += 1;
    setReadback(null);
    setRecoveryOutcome(null);
    setExternalRead("idle");
  }, [token]);

  useEffect(() => {
    if (location.pathname !== "/operations/notifications/deliveries") {
      return;
    }
    if (subjectRef.current === subject) return;
    subjectRef.current = subject;
    deliveryReadbackSeq.current += 1;
    setMergedIdentity(null);
    setCollection({ ...EMPTY_COLLECTION, subject });
    setBatchCursor(null);
    setTailFailure(null);
    setReadback(null);
    setRecoveryOutcome(null);
    setFocusAfterRead(null);
    setExternalRead("idle");
    setRestore(null);
    restoreFreshRef.current = null;
    restoreFailedTargetRef.current = 1;
    setMainFailure(null);
    setReadEpoch(nextDeliveryEpoch());
  }, [location.pathname, subject]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const captureDeliveryAnchor = useCallback(() => {
    if (
      typeof document === "undefined" ||
      window.location.pathname !== "/operations/notifications/deliveries"
    ) {
      return;
    }
    scrollYRef.current = window.scrollY;
    const anchor = captureScrollAnchor(
      ".mf-notification-list-section .mf-notification-list-card",
      (element) => element.id,
    );
    if (anchor !== null) scrollAnchorRef.current = anchor;
  }, []);

  useEffect(() => {
    captureDeliveryAnchor();
  });

  useEffect(() => {
    return () => {
      scrollRestoreCancelRef.current?.();
      scrollRestoreCancelRef.current = null;
    };
  }, []);

  useEffect(() => {
    const persist = () => {
      const current = collectionRef.current;
      if (current.batches <= 0) return;
      writeDeliveryReturnSnapshot(
        tokenRef.current,
        generationRef.current,
        historyEntryKeyRef.current,
        current,
        subjectRef.current,
        scrollYRef.current,
        scrollAnchorRef.current,
      );
    };
    const onScroll = () => {
      captureDeliveryAnchor();
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      persist();
    };
  }, [captureDeliveryAnchor]);

  useLayoutEffect(() => {
    const target = scrollRestoreRef.current;
    if (target === null || !collectionReady) return undefined;
    scrollRestoreRef.current = null;
    if (
      typeof window.scrollTo !== "function" ||
      (target.id === "" && target.scrollY <= 0)
    ) {
      return undefined;
    }
    scrollRestoreCancelRef.current?.();
    scrollRestoreCancelRef.current = scheduleScrollAnchorRestore(target, (id) =>
      document.getElementById(id),
    );
    return undefined;
  }, [collectionReady, subject]);

  /**
   * Merge exactly one answered batch into this condition's browsed range.
   *
   * A slow batch is not merged twice, and a late answer for a previous
   * condition or cursor is dropped by the identity it belongs to.
   */
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (externalRead !== "idle") return;
    if (query.data === undefined) return;
    const identity = {
      subject,
      cursor: batchCursor,
      dataUpdatedAt: query.dataUpdatedAt,
    };
    const previous = mergedIdentity;
    if (
      previous !== null &&
      previous.subject === identity.subject &&
      previous.cursor === identity.cursor &&
      previous.dataUpdatedAt === identity.dataUpdatedAt
    ) {
      return;
    }
    // This answer still describes the previous filter until its reset lands:
    // recording it now would consume the new filter's first page unmerged.
    if (collection.subject !== subject) return;
    setMergedIdentity(identity);
    const activeRestore = restore !== null && restore.subject === subject;
    if (activeRestore) {
      if (query.data.ok !== true) {
        restoreFailedTargetRef.current = restore.targetBatches;
        restoreFreshRef.current = null;
        setRestore(null);
        setCollection({ ...EMPTY_COLLECTION, subject });
        setBatchCursor(null);
        setTailFailure(null);
        setMainFailure(query.data.failure);
        setReadback((current) =>
          current !== null &&
          current.subject === subject &&
          current.phase === "reading"
            ? { ...current, phase: "failed" }
            : current,
        );
        return;
      }
      const page = query.data.model;
      const fresh = appendBatch(
        restoreFreshRef.current ?? { ...EMPTY_COLLECTION, subject },
        page,
        batchCursor,
      );
      restoreFreshRef.current = fresh;
      if (fresh.batches < restore.targetBatches && fresh.nextCursor !== null) {
        setBatchCursor(fresh.nextCursor);
        return;
      }
      restoreFailedTargetRef.current = restore.targetBatches;
      restoreFreshRef.current = null;
      setRestore(null);
      setMainFailure(null);
      setCollection(fresh);
      setTailFailure(null);
      return;
    }
    if (query.data.ok !== true) {
      if (batchCursor === null) {
        restoreFailedTargetRef.current = 1;
        setMainFailure(query.data.failure);
        setCollection({ ...EMPTY_COLLECTION, subject });
        setTailFailure(null);
      } else {
        setTailFailure({ subject, cursor: batchCursor });
      }
      setReadback((current) =>
        current !== null &&
        current.subject === subject &&
        current.phase === "reading"
          ? { ...current, phase: "failed" }
          : current,
      );
      return;
    }
    setMainFailure(null);
    const page = query.data.model;
    setCollection((current) => {
      if (current.subject !== subject) return current;
      return appendBatch(current, page, batchCursor);
    });
  }, [
    batchCursor,
    collection.subject,
    externalRead,
    mergedIdentity,
    query.data,
    query.dataUpdatedAt,
    restore,
    subject,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // A list-changing recovery is stated first and only then placed on a list
  // read: while this filter is being rebuilt nothing of the previous rows is
  // presented as current.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (
      readback === null ||
      readback.phase !== "waiting" ||
      collection.subject !== subject ||
      collection.batches !== 0
    ) {
      return;
    }
    setReadback({ ...readback, phase: "reading" });
  }, [collection.batches, collection.subject, readback, subject]);

  useEffect(() => {
    if (readback === null || readback.phase !== "reading") return;
    if (collection.subject !== subject) return;
    if (collection.batches === 0) {
      // The first successful page has not been merged into this render yet:
      // an empty collection is not evidence of an empty current list.
      return;
    }
    // Rebuild the whole range this filter had already browsed, or stop when
    // the server confirms the real end. An anchor that is already in the
    // first batch does not end the rebuild: the operator's remaining range is
    // still being read, and only this merged range may settle the read-back.
    if (
      collection.batches < readback.rebuildBatches &&
      collection.nextCursor !== null
    ) {
      if (batchCursor !== collection.nextCursor) {
        setBatchCursor(collection.nextCursor);
      }
      return;
    }
    // This read placed the browsed range. Release the read-back region so the
    // tail observer and the new cursor can continue the ordinary read, and
    // focus the recovered row or its nearest neighbour in the same range.
    setReadback(null);
    const foundIndex = collection.items.findIndex(
      (item) => item.deliveryId === readback.anchorId,
    );
    setFocusAfterRead({
      subject,
      deliveryId: readback.anchorId,
      index:
        foundIndex >= 0
          ? foundIndex
          : Math.max(
              0,
              Math.min(readback.anchorIndex, collection.items.length - 1),
            ),
    });
  }, [
    batchCursor,
    collection,
    query.data,
    query.isFetching,
    readback,
    subject,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    if (recoveryOutcome === null) return undefined;
    const timer = window.setTimeout(() => setRecoveryOutcome(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [recoveryOutcome]);

  // A live read of a stale page is a confirmed read-back failure: keep the
  // batches above it, stop the append and retry only that batch.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (externalRead !== "idle") return;
    if (!query.isError) return;
    setTailFailure({ subject, cursor: batchCursor });
    setReadback((previous) =>
      previous !== null &&
      previous.subject === subject &&
      previous.phase === "reading"
        ? { ...previous, phase: "failed" }
        : previous,
    );
  }, [batchCursor, externalRead, query.isError, subject]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Approaching the bottom appends the next batch. The tail marker is the
  // same affordance whatever element scrolls the page; a short document
  // continues at once, so the operator never has to scroll an empty area.
  useEffect(() => {
    if (
      collection.subject !== subject ||
      collection.nextCursor === null ||
      query.isFetching ||
      tailFailure !== null ||
      readback !== null ||
      restoreActive ||
      mainFailure !== null
    ) {
      return undefined;
    }
    const append = () => {
      if (
        !query.isFetching &&
        tailFailure === null &&
        collection.nextCursor !== null &&
        batchCursor !== collection.nextCursor
      ) {
        setBatchCursor(collection.nextCursor);
      }
    };
    const marker = tailRef.current;
    if (marker !== null && typeof IntersectionObserver === "function") {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) append();
        },
        { rootMargin: "0px 0px 360px 0px" },
      );
      observer.observe(marker);
      return () => observer.disconnect();
    }
    // A document that still cannot observe its tail uses the ordinary bottom
    // distance; a short page appends immediately.
    const scroll = () => {
      if (nearDocumentBottom()) append();
    };
    window.addEventListener("scroll", scroll, { passive: true });
    window.addEventListener("resize", scroll);
    scroll();
    return () => {
      window.removeEventListener("scroll", scroll);
      window.removeEventListener("resize", scroll);
    };
  }, [
    batchCursor,
    collection.nextCursor,
    collection.subject,
    mainFailure,
    query.isFetching,
    readback,
    restoreActive,
    subject,
    tailFailure,
  ]);

  // Entering a delivery detail or scrolling a previous list must not carry a
  // pending focus into a different condition.
  useEffect(() => {
    if (focusAfterRead === null) return;
    if (focusAfterRead.subject !== subject) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFocusAfterRead(null);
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
      // The recovered row or its neighbour is brought back into the same
      // reading position instead of leaving the rebuilt range at the top.
      target.scrollIntoView?.({ block: "nearest" });
      target
        .querySelector<HTMLElement>("[id^='notification-delivery-view-']")
        ?.focus({ preventScroll: true });
      return;
    }
    document
      .getElementById("notification-deliveries-background")
      ?.focus({ preventScroll: true });
  }, [focusAfterRead, query.isFetching, selectedDeliveryId, subject]);

  const beginRecoveryOutcome = useCallback(
    (outcome: DeliveryRecoveryOutcome, clearSelected: boolean) => {
      const browsed =
        collection.subject === subject ? Math.max(1, collection.batches) : 1;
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
      const sequence = ++deliveryReadbackSeq.current;
      setMergedIdentity(null);
      anchorScrolled.current = null;
      restoreFreshRef.current = null;
      setRestore(null);
      setMainFailure(null);
      setCollection({ ...EMPTY_COLLECTION, subject });
      setBatchCursor(null);
      setTailFailure(null);
      setFocusAfterRead(null);
      setRecoveryOutcome(outcome);
      setReadback({
        subject,
        outcome,
        anchorId: outcome.deliveryId,
        anchorIndex,
        rebuildBatches: browsed,
        phase: "waiting",
      });
      if (clearSelected) {
        // A recovery rebuild owns the final focus target once the card is
        // gone; focusing the old trigger or the background here would steal
        // that focus after the recovered range settles.
        setSelectedDeliveryId(null);
      }
      const handle = takeDeliveryReadback(token, subject, outcome.readbackId);
      if (handle === null) {
        setExternalRead("idle");
        setReadEpoch(nextDeliveryEpoch());
      } else {
        setExternalRead("pending");
        void handle.promise.then((model) => {
          if (deliveryReadbackSeq.current !== sequence) return;
          if (model === null) {
            setExternalRead("failed");
            setReadback((previous) =>
              previous !== null && previous.subject === subject
                ? { ...previous, phase: "failed" }
                : previous,
            );
            return;
          }
          const nextEpoch = nextDeliveryEpoch();
          readEpochRef.current = nextEpoch;
          queryClient.setQueryData(
            [notificationDeliveriesQueryKey, subject, null, nextEpoch],
            { ok: true, model },
          );
          setReadEpoch(nextEpoch);
          setBatchCursor(null);
          setMergedIdentity(null);
          setExternalRead("idle");
        });
      }
    },
    [
      collection.batches,
      collection.subject,
      queryClient,
      setBatchCursor,
      setCollection,
      setExternalRead,
      setFocusAfterRead,
      setMergedIdentity,
      setReadback,
      setReadEpoch,
      setRecoveryOutcome,
      setSelectedDeliveryId,
      setTailFailure,
      subject,
      token,
    ],
  );

  useEffect(() => {
    const outcome = readDeliveryRecoveryOutcome(location.state);
    if (outcome === null || presentedState.current === location.state) return;
    presentedState.current = location.state;
    beginRecoveryOutcome(outcome, false);
    void navigate({
      to: "/operations/notifications/deliveries",
      search: effectiveStatus === null ? {} : { status: effectiveStatus },
      state: {} as never,
      replace: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveStatus, location.state, navigate, subject]);

  // Scroll the recovered row into view once the read-back placed it.
  useEffect(() => {
    if (focusAfterRead === null || focusAfterRead.subject !== subject) return;
    const row = document.getElementById(
      `notification-delivery-${focusAfterRead.deliveryId}`,
    );
    if (row === null || anchorScrolled.current === focusAfterRead.deliveryId) {
      return;
    }
    anchorScrolled.current = focusAfterRead.deliveryId;
    row.scrollIntoView?.({ block: "nearest" });
  }, [focusAfterRead, subject]);

  const retryTail = () => {
    if (tailFailure === null) return;
    setTailFailure(null);
    setReadEpoch(nextDeliveryEpoch());
  };

  const retryReadback = () => {
    if (readback === null) return;
    deliveryReadbackSeq.current += 1;
    setReadback({ ...readback, phase: "reading" });
    setMergedIdentity(null);
    restoreFreshRef.current = null;
    setRestore(null);
    setMainFailure(null);
    setCollection({ ...EMPTY_COLLECTION, subject });
    setTailFailure(null);
    setBatchCursor(null);
    setExternalRead("idle");
    setReadEpoch(nextDeliveryEpoch());
  };

  const retryDeliveryMain = () => {
    const target = Math.max(1, restoreFailedTargetRef.current);
    setMergedIdentity(null);
    restoreFreshRef.current = null;
    setTailFailure(null);
    setBatchCursor(null);
    setReadback((current) =>
      current !== null && current.subject === subject
        ? { ...current, phase: "failed" }
        : current,
    );
    setRestore({ subject, targetBatches: target });
    setReadEpoch(nextDeliveryEpoch());
  };

  const readbackBlocking = readback !== null;
  const readbackVisible =
    readbackBlocking && (readbackPending ? readbackRevealed : true);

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
          const rows = collection.subject === subject ? collection.items : [];
          // The switch is the only way into another condition. It belongs to
          // any list that has records to filter, not to a transient page
          // boundary: a forward append never takes the operator's filter away.
          const showStatusSwitch = statusFilter !== "all" || rows.length > 0;
          const failure =
            mainFailure ??
            (!collectionReady && data?.ok === false ? data.failure : null);
          const restoringMain = restoreActive;
          return (
            <div
              className="mf-notifications-page"
              id="notification-deliveries-background"
              tabIndex={-1}
            >
              <ReadWaitStatus
                hint={initialWait}
                slot={initialWaitSlot}
                elementRef={initialWaitRef}
                title="正在读取投递记录"
              >
                <p>读取持久的通知投递状态。</p>
              </ReadWaitStatus>
              {readback === null && failure !== null ? (
                <>
                  <NotificationWorkspaceHeader section="deliveries" />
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
                        disabled={restoringMain || isFetching}
                        onClick={retryDeliveryMain}
                      >
                        重新读取
                      </button>
                    </div>
                  </StatusBanner>
                </>
              ) : readback === null && !collectionReady ? null : (
                <>
                  <NotificationWorkspaceHeader section="deliveries" />
                  {readbackVisible && readback !== null && (
                    <StatusBanner
                      variant={readback.phase === "failed" ? "error" : "info"}
                      title={
                        readback.phase === "failed"
                          ? "投递清单读取失败"
                          : "正在读回投递清单"
                      }
                    >
                      <p>{readbackStatement(readback.outcome)}</p>
                      <p>
                        {readback.phase === "failed"
                          ? "当前投递清单没有读回，下面的旧记录不再展示。"
                          : "正在读取恢复后的投递记录。"}
                      </p>
                      {readback.phase !== "reading" && (
                        <div className="mf-actions">
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={isFetching}
                            onClick={retryReadback}
                          >
                            {isFetching ? "正在重新读取…" : "重新读取"}
                          </Button>
                        </div>
                      )}
                    </StatusBanner>
                  )}
                  {showStatusSwitch && (
                    <div className="mf-notification-toolbar">
                      <div className="mf-notification-toolbar-primary">
                        <label
                          className="mf-notification-filter"
                          htmlFor="delivery-status-filter"
                        >
                          投递状态
                          <select
                            id="delivery-status-filter"
                            value={statusFilter}
                            onChange={(event) => {
                              setFocusAfterRead(null);
                              setBatchCursor(null);
                              const next = event.target.value as
                                NotificationDeliveryStatus | "all";
                              void navigate({
                                to: "/operations/notifications/deliveries",
                                search: next === "all" ? {} : { status: next },
                              });
                            }}
                          >
                            <option value="all">全部状态</option>
                            {NOTIFICATION_DELIVERY_STATUSES.map((status) => (
                              <option key={status} value={status}>
                                {deliveryStatusLabel(status)}
                              </option>
                            ))}
                          </select>
                        </label>
                        {statusFilter !== "all" && (
                          <button
                            type="button"
                            className="mf-button mf-button-secondary"
                            onClick={() => {
                              setFocusAfterRead(null);
                              setBatchCursor(null);
                              void navigate({
                                to: "/operations/notifications/deliveries",
                                search: {},
                              });
                            }}
                          >
                            清除筛选
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <section
                    className="mf-notification-list-section"
                    aria-label="投递记录"
                  >
                    {readback !== null ? (
                      readbackVisible ? null : (
                        <div
                          className="mf-notification-list-reserved"
                          aria-hidden="true"
                        />
                      )
                    ) : rows.length === 0 ? (
                      <div className="mf-notification-empty">
                        <p>暂无投递记录。</p>
                      </div>
                    ) : (
                      <ul className="mf-notification-cards">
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
                                  onClick={() =>
                                    setSelectedDeliveryId(item.deliveryId)
                                  }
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
                  {collection.nextCursor !== null &&
                    tailFailure === null &&
                    readback === null && (
                      <div
                        aria-hidden="true"
                        className="mf-notification-tail"
                        ref={tailRef}
                      />
                    )}

                  {readback === null &&
                    tailFailure !== null &&
                    tailFailure.subject === subject &&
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
            </div>
          );
        }}
      </AuthorizedReadBoundary>
      {selectedDeliveryId !== null && (
        <DeliveryDetailWorkspace
          key={selectedDeliveryId}
          deliveryId={selectedDeliveryId}
          returnStatus={effectiveStatus}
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
