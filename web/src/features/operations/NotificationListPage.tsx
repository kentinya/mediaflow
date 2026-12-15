/**
 * V2 Notification definitions workspace.
 *
 * The inventory reads the backend's bounded definitions page: the exact
 * immutable Active identity and one bounded published Webhook document per
 * definition with deployment-owned secret readiness (never a secret value) and
 * backend-advertised actions.
 *
 * The page is always the background of the Notification cards: creating,
 * viewing and editing open over this list, so the route/browser-back journey
 * preserves its filter, scroll and focus. The ordinary state carries no refresh
 * or filter toolbar: the list is read when it is entered and after a command
 * whose card already shows the read-back.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  skipToken,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Link,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import {
  fetchNotificationDefinition,
  type NotificationDefinitionsRead,
} from "../../shared/api/api-client";
import type { NotificationDefinitionsPage } from "../../entities/operations/notification";
import { ApiReadError } from "../../shared/api/api-errors";
import { useAuthToken } from "../../shared/api/auth-context";
import {
  mergeNotificationDefinitionReads,
  notificationDefinitionPagesShareActive,
  notificationListQueryKey,
  notificationListQueryOptions,
} from "./notification-query";
import {
  AuthorizedReadBoundary,
  useAuthorizedReadAuthorityRecovery,
} from "../../shared/auth/AuthorizedReadBoundary";
import { RefreshControl } from "../../shared/ui/RefreshControl";
import {
  INVENTORY_HIGHLIGHT_MS,
  captureRowRemoval,
  focusAvailableEntry,
  locateInventoryRow,
  rowHighlightClass,
} from "../../shared/ui/inventory-row-feedback";
import { Button } from "../../shared/ui/Button";
import { NotificationWorkspaceHeader } from "./NotificationWorkspaceHeader";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { useReadReveal } from "../../shared/ui/read-reveal";
import {
  notificationEventLabel,
  notificationReasonLabel,
  secretReadinessDetail,
  secretReadinessLabel,
} from "./notification-presentation";
import {
  notificationFormNotice,
  orderNotificationRows,
  readNotificationFormOutcome,
  type NotificationFormOutcome,
} from "./notification-form-result";
import {
  NotificationActionConfirmation,
  type NotificationListActionKind,
  type NotificationListActionResult,
} from "./NotificationActionConfirmation";
import { NOTIFICATION_TIMEOUT_MESSAGE } from "./notification-submission";
import { NOTIFICATION_TEST_UNKNOWN_MESSAGE } from "./notification-test-result";
import { AutomationSuccessToast } from "./AutomationSuccessToast";
import { NotificationShortNotice } from "./NotificationShortNotice";
import { Icon } from "../../shared/ui/Icons";
import { useNotificationFormSignIn } from "../../shared/auth/form-sign-in";
import { authStore } from "../../shared/api/auth-store";
import {
  createInventoryReadHandle,
  registerDefinitionReadbackStarter,
  registerMissingReadbackStarter,
  takeDefinitionReadback,
} from "./notification-inventory-readback";

import { useLastSuccessfulRead } from "./notification-card";
import { NotificationNewPage } from "./NotificationNewPage";
import { NotificationEditorPage } from "./NotificationEditorPage";
import { NotificationCopyPage } from "./NotificationCopyPage";
import { NotificationDetailPage } from "./NotificationDetailPage";
import { takeDirectCard } from "../../shared/navigation/direct-card";

type SavedOutcome = Extract<NotificationFormOutcome, { webhookId: string }>;

type ReadbackPhase = "reading" | "confirmed" | "behind" | "failed";

/**
 * One confirmed command and the inventory read that has to place it.
 *
 * The operator statement is only painted after this list has really read the
 * Active the command published. An earlier Active is a known stale list, never
 * this request's confirmation; a failed read keeps the confirmed statement in
 * the same region and offers one read-only retry. Old rows disappear at once
 * only after the short reveal window, so a fast read never flashes.
 */
interface InventoryReadback {
  readonly phase: ReadbackPhase;
  /** One operation/retry generation; late callbacks from older ones stay isolated. */
  readonly sequence: number;
  readonly ownerToken: string | null;
  readonly ownerGeneration: number;
  /** The Active revision the command published, when its own reply carried it. */
  readonly published: {
    readonly revisionId: string;
    readonly version: number;
  } | null;
  /** This command changed the list, so its previous rows are known stale. */
  readonly changesList: boolean;
  /** The settled form outcome this read has to place; list actions carry none. */
  readonly outcome: SavedOutcome | null;
  /** The confirmed save result still owns its one silent read-only retry. */
  readonly silentRetry: boolean;
  /** A manual retry presents its in-place waiting state immediately. */
  readonly immediate?: boolean;
}

/** The row one in-list confirmation was opened from. */
interface ActionTarget {
  readonly action: NotificationListActionKind;
  readonly webhookId: string;
  readonly url: string;
  readonly enabled: boolean;
  readonly revisionId: string;
  readonly version: number;
}

/** Capture the rows below one removed card so the settled list can close the gap once. */
function captureNotificationRemoval(webhookId: string): (() => void) | null {
  const removed = document
    .getElementById(`notification-definition-${webhookId}`)
    ?.closest("li");
  return captureRowRemoval(removed);
}

/**
 * The list continues itself as the operator approaches the bottom. Read rows
 * and scroll stay in place; a failed tail batch keeps the read range and
 * retries only that batch with its own cursor.
 */
function NotificationListContinuation({
  hasMore,
  nextAfter,
  failed,
  waiting,
  onContinue,
}: {
  readonly hasMore: boolean;
  readonly nextAfter: string | null;
  readonly failed: boolean;
  readonly waiting: boolean;
  readonly onContinue: () => void;
}) {
  const edge = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (
      !hasMore ||
      failed ||
      waiting ||
      typeof IntersectionObserver !== "function"
    ) {
      return undefined;
    }
    const node = edge.current;
    if (node === null) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onContinue();
      },
      { rootMargin: "0px 0px 600px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [failed, hasMore, nextAfter, onContinue, waiting]);
  if (!hasMore) return null;
  return (
    <div
      className="mf-notification-continuation"
      role="status"
      aria-live="polite"
    >
      {failed ? (
        <>
          <p>后续定义读取失败，已读取的定义仍可查看。</p>
          <Button type="button" variant="secondary" onClick={onContinue}>
            重新加载
          </Button>
        </>
      ) : waiting ? (
        <p className="mf-wait-reveal">正在加载更多定义。</p>
      ) : null}
      <div
        ref={edge}
        className="mf-notification-continuation-edge"
        aria-hidden="true"
      />
    </div>
  );
}

export function NotificationListPage() {
  const token = useAuthToken();
  const navigate = useNavigate();
  const location = useLocation();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [saved, setSaved] = useState<SavedOutcome | null>(null);
  const [openedCard, setOpenedCard] = useState<{
    readonly kind: "view" | "new" | "edit" | "copy";
    readonly webhookId?: string;
    readonly returnFocusId: string;
  } | null>(null);
  const openedCardTrigger = useRef<HTMLElement | null>(null);
  const [expiredMark, setExpiredMark] = useState<SavedOutcome | null>(null);
  const [toast, setToast] = useState<ReturnType<
    typeof notificationFormNotice
  > | null>(null);
  const [readback, setReadback] = useState<InventoryReadback | null>(null);
  const readbackRevealed = useReadReveal(readback?.phase === "reading");
  const [heldCommandPage, setHeldCommandPage] = useState<{
    readonly id: string;
    readonly page: NotificationDefinitionsPage;
  } | null>(null);
  const displayedPageRef = useRef<NotificationDefinitionsPage | null>(null);
  const readInventoryRef = useRef<
    () => Promise<NotificationDefinitionsPage | null>
  >(() => Promise.resolve(null));
  const readbackSeq = useRef(0);
  const silentReadbackRetried = useRef(0);
  const presentedOutcome = useRef<unknown>(null);
  const [actionTarget, setActionTarget] = useState<ActionTarget | null>(null);
  // The row position this command started from, so the settled list can
  // continue from the row that really rendered in its place.
  const actionRowIndex = useRef(0);
  const removalMotion = useRef<(() => void) | null>(null);
  const [actionNotice, setActionNotice] = useState<{
    readonly message: string;
    readonly tone: "status" | "error" | "warning";
  } | null>(null);
  // A signed-test failure is a longer, closeable statement than the ordinary
  // short notice: it distinguishes a sent request from a MediaFlow refusal and
  // keeps the next step readable. Closing it returns focus to the row entry.
  const [testFailure, setTestFailure] = useState<{
    readonly sequence: number;
    readonly message: string;
  } | null>(null);
  const testFailureFocusId = useRef<string | null>(null);
  const dismissNotice = useCallback(() => {
    setToast(null);
    setActionNotice(null);
    setTestFailure(null);
  }, []);

  const [focusAfterRead, setFocusAfterRead] = useState<{
    readonly action: "view" | "enable" | "disable" | "entry";
    readonly webhookId: string;
    readonly ordinal: number;
    readonly index: number;
    readonly entryId?: string;
  } | null>(null);
  const returnToSignIn = useNotificationFormSignIn();

  const query = useInfiniteQuery(notificationListQueryOptions(token));
  const readPages: readonly NotificationDefinitionsRead[] = useMemo(
    () => query.data?.pages ?? [],
    [query.data],
  );
  const firstRead = readPages[0];
  const pageModels = useMemo(
    () => readPages.flatMap((read) => (read.ok ? [read.model] : [])),
    [readPages],
  );
  const pagesConsistent = useMemo(
    () => notificationDefinitionPagesShareActive(pageModels),
    [pageModels],
  );
  const queryReadFailed = query.isError && !query.isFetchNextPageError;
  const livePage: NotificationDefinitionsPage | null = useMemo(
    () =>
      !queryReadFailed && pagesConsistent
        ? mergeNotificationDefinitionReads(readPages)
        : null,
    [pagesConsistent, queryReadFailed, readPages],
  );
  const retainedPage = useLastSuccessfulRead(livePage);
  const [settledPage, setSettledPage] =
    useState<NotificationDefinitionsPage | null>(null);
  const [rebuildingPages, setRebuildingPages] = useState(false);
  const [rebuildFailed, setRebuildFailed] = useState(false);
  const rebuildTarget = useRef(0);
  const rebuildRun = useRef(0);
  const rebuildInventory = useCallback(async () => {
    const target = Math.max(1, rebuildTarget.current);
    const run = ++rebuildRun.current;
    setRebuildingPages(true);
    setRebuildFailed(false);
    const queryKey = [notificationListQueryKey, token];
    await queryClient.resetQueries({ queryKey, exact: true });
    if (rebuildRun.current !== run) return;
    let pages =
      queryClient.getQueryData<{
        readonly pages?: readonly NotificationDefinitionsRead[];
      }>(queryKey)?.pages ?? [];
    if (pages.length === 0) {
      setRebuildFailed(true);
      return;
    }
    while (pages.length < target) {
      if (rebuildRun.current !== run) return;
      const result = await query.fetchNextPage();
      if (rebuildRun.current !== run) return;
      if (result.isError === true) {
        setRebuildFailed(true);
        return;
      }
      const next = result.data?.pages ?? [];
      if (next.length <= pages.length) {
        setRebuildFailed(true);
        return;
      }
      pages = next;
      if (result.hasNextPage !== true) break;
    }
  }, [query, queryClient, token]);
  useEffect(() => {
    if (readPages.length === 0 || queryReadFailed) return;
    if (!pagesConsistent) {
      rebuildTarget.current = Math.max(
        rebuildTarget.current,
        Math.max(1, readPages.length),
      );
      // eslint-disable-next-line react-hooks/set-state-in-effect -- The changed Active starts the bounded rebuild handoff.
      if (!rebuildingPages) void rebuildInventory();
      return;
    }
    if (rebuildingPages) {
      if (rebuildFailed) return;
      if (
        readPages.length >= rebuildTarget.current ||
        livePage?.hasMore !== true
      ) {
        setSettledPage(livePage);
        setRebuildingPages(false);
        rebuildTarget.current = 0;
      }
      return;
    }
    if (livePage !== null) {
      setSettledPage(livePage);
    }
  }, [
    livePage,
    pagesConsistent,
    queryReadFailed,
    readPages.length,
    rebuildingPages,
    rebuildFailed,
    rebuildInventory,
  ]);
  const rebuildingActive =
    rebuildingPages || (readPages.length > 0 && !pagesConsistent);
  const page = heldCommandPage?.page ?? retainedPage ?? settledPage;
  const authorityError =
    query.error instanceof ApiReadError &&
    (query.error.category === "unauthorized" ||
      query.error.category === "forbidden");
  const stale =
    heldCommandPage === null &&
    page !== null &&
    livePage === null &&
    !authorityError &&
    !rebuildingActive &&
    !rebuildFailed;
  const showLoadingWait = useReadReveal(
    query.data === undefined && !query.isError,
  );

  useEffect(() => {
    readInventoryRef.current = async () => {
      try {
        const refreshed = await query.refetch();
        if (refreshed.isError === true) return null;
        return mergeNotificationDefinitionReads(refreshed.data?.pages ?? []);
      } catch {
        return null;
      }
    };
  }, [query]);

  useEffect(() => {
    displayedPageRef.current = page;
  }, [page]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- A new authenticated principal starts without the previous card/readback state.
    setHeldCommandPage(null);
    setReadback(null);
  }, [token]);

  useEffect(() => {
    const unregister = registerDefinitionReadbackStarter(token, (id) => {
      const shown = displayedPageRef.current;
      if (shown !== null) setHeldCommandPage({ id, page: shown });
      return createInventoryReadHandle(readInventoryRef.current());
    });
    return unregister;
  }, [token]);

  useEffect(() => {
    const unregister = registerMissingReadbackStarter(token, (id) => {
      const shown = displayedPageRef.current;
      if (shown !== null) setHeldCommandPage({ id, page: shown });
      const sequence = ++readbackSeq.current;
      const ownerToken = token;
      const ownerGeneration = authStore.getGeneration();
      const handle = createInventoryReadHandle(readInventoryRef.current());
      return {
        release: () => {
          setHeldCommandPage((current) =>
            current?.id === id ? null : current,
          );
          void handle.promise.then((model) => {
            if (
              readbackSeq.current !== sequence ||
              authStore.getToken() !== ownerToken ||
              authStore.getGeneration() !== ownerGeneration
            ) {
              return;
            }
            if (model !== null) {
              setReadback((current) =>
                current === null || current.sequence <= sequence
                  ? null
                  : current,
              );
              return;
            }
            setReadback({
              phase: "failed",
              sequence,
              ownerToken,
              ownerGeneration,
              published: null,
              changesList: true,
              outcome: null,
              silentRetry: false,
            });
          });
        },
      };
    });
    return unregister;
  }, [token]);

  /**
   * Read the list once and decide what the confirmed command may claim.
   *
   * The command's own navigation outcome is its confirmation; this read only
   * places that result. A successful read of an earlier Active is a known
   * stale list, not this request's row, so it keeps the same-region
   * placeholder and asks for one explicit read.
   */
  const settleReadback = (
    current: InventoryReadback,
    model: NotificationDefinitionsPage | null,
  ) => {
    if (
      readbackSeq.current !== current.sequence ||
      authStore.getToken() !== current.ownerToken ||
      authStore.getGeneration() !== current.ownerGeneration
    ) {
      return;
    }
    if (model === null) {
      // The request's own confirmed/unknown answer was already stated; this
      // region only reports its own read-back condition. A confirmed success
      // gets one silent read-only retry, and a later result may still restore
      // the real list without replaying the command.
      setReadback((previous) =>
        previous !== null && previous.sequence === current.sequence
          ? { ...current, phase: "failed" }
          : previous,
      );
      const sequence = current.sequence;
      if (current.silentRetry && silentReadbackRetried.current !== sequence) {
        silentReadbackRetried.current = sequence;
        window.setTimeout(() => {
          if (
            readbackSeq.current !== sequence ||
            authStore.getToken() !== current.ownerToken ||
            authStore.getGeneration() !== current.ownerGeneration
          ) {
            return;
          }
          void readInventoryRef.current().then((refreshed) => {
            if (
              readbackSeq.current !== sequence ||
              authStore.getToken() !== current.ownerToken ||
              authStore.getGeneration() !== current.ownerGeneration
            ) {
              return;
            }
            settleReadback(current, refreshed);
          });
        }, 1_000);
      }
      return;
    }
    const active = model.activeConfiguration;
    const behind =
      current.published !== null &&
      (active === null ||
        (active.revisionId !== current.published.revisionId &&
          active.version < current.published.version));
    setReadback((previous) =>
      previous !== null && previous.sequence === current.sequence
        ? { ...current, phase: behind ? "behind" : "confirmed" }
        : previous,
    );
    if (!behind && current.outcome !== null) {
      setSaved(current.outcome);
    }
  };

  const beginReadback = (
    next: Omit<
      InventoryReadback,
      "phase" | "sequence" | "silentRetry" | "ownerToken" | "ownerGeneration"
    > & {
      readonly silentRetry?: boolean;
    },
    readbackId?: string,
  ) => {
    const sequence = ++readbackSeq.current;
    const current: InventoryReadback = {
      ...next,
      sequence,
      ownerToken: token,
      ownerGeneration: authStore.getGeneration(),
      silentRetry: next.silentRetry ?? true,
      phase: "reading",
      immediate: false,
    };
    setReadback(current);
    setHeldCommandPage((held) =>
      held !== null && held.id === readbackId ? null : held,
    );
    const owns = () =>
      ownedByCurrent(current.ownerToken, current.ownerGeneration);
    const handle = takeDefinitionReadback(token, readbackId);
    if (handle !== null) {
      const already = handle.settled();
      if (already !== null) {
        settleReadback(current, already.value);
        return;
      }
      void handle.promise.then(
        (model) => {
          if (readbackSeq.current !== sequence || !owns()) return;
          settleReadback(current, model);
        },
        () => {
          if (readbackSeq.current !== sequence || !owns()) return;
          settleReadback(current, null);
        },
      );
      return;
    }
    void readInventoryRef.current().then((model) => {
      if (readbackSeq.current !== sequence || !owns()) return;
      settleReadback(current, model);
    });
  };

  const retryReadback = () => {
    if (readback === null) return;
    const sequence = ++readbackSeq.current;
    const current: InventoryReadback = {
      ...readback,
      sequence,
      phase: "reading",
      ownerToken: token,
      ownerGeneration: authStore.getGeneration(),
      silentRetry: false,
      immediate: true,
    };
    setReadback(current);
    void readInventoryRef.current().then((model) => {
      if (
        readbackSeq.current !== sequence ||
        authStore.getToken() !== current.ownerToken ||
        authStore.getGeneration() !== current.ownerGeneration
      ) {
        return;
      }
      settleReadback(current, model);
    });
  };

  const ownedByCurrent = (ownerToken: string | null, ownerGeneration: number) =>
    authStore.getToken() === ownerToken &&
    authStore.getGeneration() === ownerGeneration;

  const presentFormOutcome = (outcome: NotificationFormOutcome) => {
    const notice = notificationFormNotice(outcome);
    // The request's own answer is stated once as soon as the card closes. The
    // list read that places the row is independent: its slow, stale or failed
    // condition is shown in the list region and never withholds this result.
    setToast(notice);
    if ("webhookId" in outcome || outcome.kind === "removed") {
      beginReadback(
        {
          published:
            "published" in outcome ? (outcome.published ?? null) : null,
          changesList: true,
          outcome: "webhookId" in outcome ? outcome : null,
        },
        "readbackId" in outcome ? outcome.readbackId : undefined,
      );
    }
  };

  useEffect(() => {
    const outcome = readNotificationFormOutcome(location.state);
    if (outcome === null || presentedOutcome.current === location.state) return;
    presentedOutcome.current = location.state;
    presentFormOutcome(outcome);
    void navigate({
      to: "/operations/notifications",
      search: {},
      state: {} as never,
      replace: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state, navigate]);

  const openCard = (
    kind: "view" | "new" | "edit" | "copy",
    webhookId: string | undefined,
    trigger: HTMLElement | null,
  ) => {
    dismissNotice();
    openedCardTrigger.current = trigger;
    setOpenedCard({
      kind,
      ...(webhookId === undefined ? {} : { webhookId }),
      returnFocusId:
        kind === "new"
          ? "notification-create-entry"
          : kind === "view"
            ? `notification-view-${webhookId ?? ""}`
            : kind === "edit"
              ? `notification-edit-${webhookId ?? ""}`
              : `notification-copy-${webhookId ?? ""}`,
    });
  };

  const closeOpenedCard = () => {
    setOpenedCard(null);
    const trigger = openedCardTrigger.current;
    openedCardTrigger.current = null;
    window.requestAnimationFrame(() => {
      if (trigger?.isConnected === true) {
        trigger.focus({ preventScroll: true });
        return;
      }
      document
        .getElementById("notification-definitions-background")
        ?.focus({ preventScroll: true });
    });
  };

  const consumedCardSearch = useRef(false);
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (consumedCardSearch.current) return;
    const params = new URLSearchParams(location.searchStr ?? "");
    const card = params.get("card");
    const id = params.get("id");
    if (card === "new") {
      consumedCardSearch.current = true;
      setOpenedCard({
        kind: "new",
        returnFocusId: "notification-create-entry",
      });
      void navigate({
        to: "/operations/notifications",
        search: {},
        replace: true,
      });
      return;
    }
    if (
      (card === "edit" || card === "copy") &&
      id !== null &&
      /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) &&
      id.length <= 64
    ) {
      consumedCardSearch.current = true;
      setOpenedCard({
        kind: card,
        webhookId: id,
        returnFocusId: `notification-${card}-${id}`,
      });
      void navigate({
        to: "/operations/notifications",
        search: {},
        replace: true,
      });
    }
  }, [location.searchStr, navigate]);

  useEffect(() => {
    if (location.pathname !== "/operations/notifications") return;
    const payload = takeDirectCard("notification");
    if (payload === null || typeof payload !== "object") return;
    const value = payload as {
      readonly kind?: string;
      readonly webhookId?: string;
    };
    if (
      value.kind !== "new" &&
      value.kind !== "edit" &&
      value.kind !== "copy"
    ) {
      return;
    }
    const webhookId = value.webhookId;
    if (
      (value.kind === "edit" || value.kind === "copy") &&
      (typeof webhookId !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(webhookId) ||
        webhookId.length > 64)
    ) {
      return;
    }
    dismissNotice();
    openedCardTrigger.current = null;
    setOpenedCard({
      kind: value.kind,
      ...(webhookId === undefined ? {} : { webhookId }),
      returnFocusId:
        value.kind === "new"
          ? "notification-create-entry"
          : `notification-${value.kind}-${webhookId ?? ""}`,
    });
  }, [dismissNotice, location.pathname]);
  const finishOpenedForm = (outcome: NotificationFormOutcome) => {
    const trigger = openedCardTrigger.current;
    openedCardTrigger.current = null;
    setOpenedCard(null);
    presentFormOutcome(outcome);
    // A published row is located by the list read and receives focus there.
    // An outcome without a row returns to the entry that opened the card.
    if ("webhookId" in outcome) return;
    window.requestAnimationFrame(() => {
      if (trigger?.isConnected === true) {
        trigger.focus({ preventScroll: true });
      }
    });
  };

  const targetId = saved?.webhookId ?? null;
  const inPage =
    targetId !== null &&
    livePage?.items.some((item) => item.document.id === targetId);
  const needsDetail =
    targetId !== null &&
    !inPage &&
    (livePage?.truncated === true || livePage?.hasMore === true);
  const detail = useQuery({
    queryKey: [
      "operations.notification-readback",
      targetId,
      query.dataUpdatedAt,
    ],
    queryFn:
      targetId === null
        ? skipToken
        : ({ signal }) =>
            fetchNotificationDefinition(token, targetId, (url, init) =>
              fetch(url, { ...init, signal }),
            ),
    enabled: token !== null && needsDetail,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  useAuthorizedReadAuthorityRecovery(detail);

  const exact = needsDetail && detail.data?.ok ? detail.data.model : null;
  const active = livePage?.activeConfiguration;
  const extra =
    exact !== null &&
    exact.activeConfiguration?.revisionId === active?.revisionId &&
    exact.activeConfiguration?.version === active?.version
      ? exact
      : null;
  const detailFailed =
    needsDetail &&
    (detail.isError ||
      (detail.data?.ok === false && detail.data.failure.kind !== "not_found") ||
      (exact !== null && extra === null));
  const verified = inPage || extra !== null ? targetId : null;
  const copySource = saved?.kind === "copied" ? saved.sourceWebhookId : null;
  const position = saved?.kind === "saved" ? null : verified;

  useEffect(() => {
    if (verified === null) return;
    const element = document.getElementById(
      `notification-definition-${verified}`,
    );
    if (position !== null) {
      locateInventoryRow(
        element,
        document.getElementById(`notification-view-${verified}`),
      );
    } else {
      element?.scrollIntoView?.({ block: "nearest" });
    }
    const timer = window.setTimeout(
      () => setExpiredMark(saved),
      INVENTORY_HIGHLIGHT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [position, saved, verified]);

  useEffect(() => {
    if (toast === null) return;
    const timer = window.setTimeout(() => setToast(null), 4_000);
    const unsubscribe = router.subscribe(
      "onBeforeNavigate",
      ({ toLocation }) => {
        if (
          /^\/operations\/notifications\/(webhooks|editor|copy)\//.test(
            toLocation.pathname,
          )
        ) {
          setToast(null);
        }
      },
    );
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [router, toast]);

  const notice =
    actionNotice !== null ? (
      <NotificationShortNotice
        message={actionNotice.message}
        tone={actionNotice.tone}
        corner={actionNotice.tone !== "status"}
      />
    ) : toast !== null ? (
      <NotificationShortNotice
        message={toast.message}
        tone={toast.tone}
        corner={toast.tone !== "status"}
      />
    ) : null;

  useEffect(() => {
    if (actionNotice === null) return;
    const timer = window.setTimeout(() => setActionNotice(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [actionNotice]);

  /**
   * Continue from the current list after a settled command.
   *
   * A completed toggle continues on the row's opposite action, a completed
   * removal on its neighbour, and a known refusal returns to the entry that
   * opened the card while it still exists. When a competing command removed
   * that row, the nearest remaining entry or the list itself keeps the
   * keyboard usable.
   */
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (focusAfterRead === null) return;
    if (query.isFetching) return;
    if (readback !== null && readback.phase !== "confirmed") return;
    if (focusAfterRead.action === "view") {
      const motion = removalMotion.current;
      removalMotion.current = null;
      motion?.();
    }
    setFocusAfterRead(null);
    if (focusAfterRead.action === "entry") {
      if (focusAvailableEntry([focusAfterRead.entryId]) !== null) return;
    }
    if (focusAfterRead.action === "view" || focusAfterRead.action === "entry") {
      const rows = Array.from(
        document.querySelectorAll<HTMLElement>(
          ".mf-notifications-page .mf-notification-list-card",
        ),
      );
      if (rows.length === 0) {
        focusAvailableEntry([
          "notification-create-entry",
          "notification-definitions-background",
        ]);
        return;
      }
      const order = [
        ...rows.slice(focusAfterRead.index),
        ...rows.slice(0, focusAfterRead.index).reverse(),
      ];
      focusAvailableEntry(
        order.map(
          (row) =>
            row.querySelector<HTMLElement>("[id^='notification-view-']")?.id ??
            null,
        ),
      );
      return;
    }
    focusAvailableEntry([
      `notification-${focusAfterRead.action}-${focusAfterRead.webhookId}`,
    ]);
  }, [focusAfterRead, livePage, query.isFetching, readback]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const settleAction = (result: NotificationListActionResult) => {
    const settledTarget = actionTarget;
    setActionTarget(null);
    if (result.kind === "tested") {
      if (result.signIn) {
        authStore.setEntryNotice({
          kind: "warning",
          title: "登录已过期",
          message: result.message,
          nextAction: "请重新登录后回到清单，核对当前 Webhook 再重新选择。",
        });
        returnToSignIn();
        return;
      }
      if (result.tone === "success") {
        setActionNotice({ message: result.message, tone: "status" });
      } else if (result.shortNotice) {
        // A moved configuration is a MediaFlow refusal, not a receiver
        // failure: the fixed design states it in the one short corner notice.
        setActionNotice({ message: result.message, tone: "error" });
      } else {
        testFailureFocusId.current = `notification-test-${result.webhookId}`;
        setTestFailure({ sequence: Date.now(), message: result.message });
      }
      setFocusAfterRead({
        action: "entry",
        webhookId: result.webhookId,
        ordinal: 2,
        index: actionRowIndex.current,
        entryId: `notification-test-${result.webhookId}`,
      });
      setHeldCommandPage((held) =>
        held !== null && held.id === result.readbackId ? null : held,
      );
      const handle = takeDefinitionReadback(token, result.readbackId);
      if (handle === null) {
        void queryClient.invalidateQueries({
          queryKey: [notificationListQueryKey],
        });
      }
      return;
    }
    if (result.kind === "timeout") {
      setActionNotice({
        message:
          result.action === "test"
            ? NOTIFICATION_TEST_UNKNOWN_MESSAGE
            : NOTIFICATION_TIMEOUT_MESSAGE,
        tone: "warning",
      });
      if (result.action === "test") {
        setFocusAfterRead({
          action: "entry",
          webhookId: settledTarget?.webhookId ?? "",
          ordinal: 2,
          index: actionRowIndex.current,
          entryId:
            settledTarget === null
              ? undefined
              : `notification-test-${settledTarget.webhookId}`,
        });
      }
      if (result.action === "test") {
        void queryClient.invalidateQueries({
          queryKey: [notificationListQueryKey],
        });
      }
      return;
    }
    if (result.kind === "rejected") {
      if (result.signIn) {
        authStore.setEntryNotice({
          kind: "warning",
          title: "登录已过期",
          message: result.message,
          nextAction: "请重新登录后回到清单，核对当前状态再重新选择。",
        });
        returnToSignIn();
        return;
      }
      setActionNotice({ message: result.message, tone: "error" });
      setFocusAfterRead({
        action: "entry",
        webhookId: result.webhookId,
        ordinal: 0,
        index: actionRowIndex.current,
        entryId:
          result.action === "delete"
            ? `notification-delete-${result.webhookId}`
            : `notification-${result.action}-${result.webhookId}`,
      });
      void queryClient.invalidateQueries({
        queryKey: [notificationListQueryKey],
      });
      return;
    }
    const verb =
      result.action === "delete"
        ? "删除"
        : result.action === "enable"
          ? "启用"
          : "停用";
    setActionNotice({
      message: `「${result.webhookId}」已${verb}`,
      tone: "status",
    });
    if (result.action === "delete") {
      removalMotion.current = captureNotificationRemoval(result.webhookId);
    }
    setFocusAfterRead({
      action:
        result.action === "delete"
          ? "view"
          : result.action === "enable"
            ? "disable"
            : "enable",
      webhookId: result.webhookId,
      ordinal: result.action === "enable" ? 0 : 1,
      index: actionRowIndex.current,
    });
    // The command is confirmed; this read only places it on the current list.
    beginReadback(
      {
        published: result.published ?? null,
        changesList: true,
        outcome: null,
      },
      result.readbackId,
    );
  };

  const inventory = (
    <AuthorizedReadBoundary
      query={
        (stale ||
          (query.isFetchNextPageError && !authorityError) ||
          rebuildingActive) &&
        !authorityError
          ? { ...query, isError: false }
          : query
      }
      unavailableTitle="通知定义暂时不可用"
    >
      {({ isFetching, refresh }) => {
        if (page === null && readPages.length === 0) {
          if (!showLoadingWait) return null;
          return (
            <StatusBanner variant="info" title="正在读取通知定义">
              <p>读取当前已生效的 Webhook 定义。</p>
            </StatusBanner>
          );
        }
        if (page === null && firstRead !== undefined && !firstRead.ok) {
          return (
            <>
              <StatusBanner variant="error" title={firstRead.failure.title}>
                <p>{firstRead.failure.nextAction}</p>
                <div className="mf-actions">
                  <Link
                    className="mf-button mf-button-secondary"
                    to="/operations"
                  >
                    返回运维总览
                  </Link>
                  <RefreshControl
                    onRefresh={refresh}
                    refreshing={isFetching}
                    label="重新读取"
                    refreshingLabel="正在重新读取…"
                  />
                </div>
              </StatusBanner>
            </>
          );
        }
        if (stale && readback === null) {
          return (
            <div className="mf-notifications-page">
              <NotificationWorkspaceHeader section="webhooks" />
              <StatusBanner variant="error" title="清单读取失败">
                <p>当前清单没有读回，下面不再展示上次读到的卡片。</p>
                <RefreshControl
                  onRefresh={refresh}
                  refreshing={isFetching}
                  label="重新读取"
                  refreshingLabel="正在重新读取…"
                />
              </StatusBanner>
            </div>
          );
        }
        if (page === null) return null;
        const create = page.actions.create;
        const items =
          extra === null
            ? page.items
            : [...page.items, extra].filter((_, index) => {
                const last = page.items.length - 1;
                return (
                  index !==
                  (page.items[last]?.document.id === copySource
                    ? last - 1
                    : last)
                );
              });
        const rows = orderNotificationRows(
          items,
          position,
          copySource,
          (item) => item.document.id,
          saved?.kind === "copied" &&
            copySource !== null &&
            page.hasMore === false &&
            !items.some((item) => item.document.id === copySource),
        );
        // A list-changing command makes the rows above known stale. Until this
        // list reads the Active it published, the same region carries its own
        // bounded read-back state instead of those rows. A fast read settles
        // inside the shared reveal window and never flashes a placeholder.
        const readbackBlocking =
          readback !== null &&
          readback.changesList &&
          readback.phase !== "confirmed";
        const blockRetainedRows =
          readback !== null &&
          readback.changesList &&
          readback.phase === "reading";
        const readbackVisible =
          readbackBlocking &&
          (readback?.phase !== "reading" ||
            readbackRevealed ||
            readback?.immediate === true);
        return (
          <div
            className="mf-notifications-page"
            id="notification-definitions-background"
            tabIndex={-1}
            onClickCapture={
              blockRetainedRows
                ? (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }
                : undefined
            }
            onKeyDownCapture={
              blockRetainedRows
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
            <NotificationWorkspaceHeader section="webhooks">
              {!stale && create.available && (
                <a
                  className="mf-button mf-button-primary mf-card-opening-invoker"
                  id="notification-create-entry"
                  href="/operations/notifications"
                  onClick={(event) => {
                    event.preventDefault();
                    openCard("new", undefined, event.currentTarget);
                  }}
                >
                  新建 Webhook
                </a>
              )}
            </NotificationWorkspaceHeader>
            {!readbackVisible && detailFailed && (
              <StatusBanner variant="warning" title="未能核对保存后的定义">
                <RefreshControl
                  onRefresh={refresh}
                  refreshing={isFetching}
                  label="重新读取"
                  refreshingLabel="正在重新读取…"
                />
              </StatusBanner>
            )}
            {!stale && !create.available && create.reason !== null && (
              <p className="mf-notification-inline-reason">
                {notificationReasonLabel(
                  create.reason,
                  "当前不能新建 Webhook；请先处理权限或完成配置初始化。",
                )}
              </p>
            )}

            <section
              className="mf-notification-list-section"
              aria-label="Webhook"
            >
              {readbackVisible && readback !== null ? (
                <div className="mf-notification-readback" role="status">
                  <StatusBanner
                    variant={
                      readback.phase === "failed"
                        ? "error"
                        : readback.phase === "behind"
                          ? "warning"
                          : "info"
                    }
                    title={
                      readback.phase === "failed"
                        ? "清单读取失败"
                        : readback.phase === "behind"
                          ? "清单尚未更新"
                          : "正在读回清单"
                    }
                  >
                    <p>
                      {readback.phase === "failed"
                        ? "本次操作结果已确认；当前清单没有读回，下面的旧清单不再展示。"
                        : readback.phase === "behind"
                          ? "读取到的仍是较早的生效配置，不能定位本次结果。"
                          : "正在读取本次操作后的当前定义。"}
                    </p>
                    {readback.phase !== "reading" && (
                      <div className="mf-actions">
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={isFetching}
                          onClick={retryReadback}
                        >
                          重新读取
                        </Button>
                      </div>
                    )}
                  </StatusBanner>
                </div>
              ) : page.items.length === 0 ? (
                <div className="mf-notification-empty">
                  <p>还没有 Webhook 定义。</p>
                </div>
              ) : (
                <ul className="mf-notification-cards">
                  {rows.map((item, rowIndex) => {
                    const document = item.document;
                    const entryId = `notification-definition-${document.id}`;
                    const toggleAction = document.enabled
                      ? "disable"
                      : "enable";
                    const toggleProjection =
                      toggleAction === "enable"
                        ? item.actions.enable
                        : item.actions.disable;
                    const actionBaseline =
                      item.activeConfiguration ?? page.activeConfiguration;
                    const actionable =
                      !stale &&
                      actionBaseline !== null &&
                      actionBaseline !== undefined;
                    const openAction = (action: NotificationListActionKind) => {
                      if (!actionable || actionBaseline === null) return;
                      dismissNotice();
                      actionRowIndex.current = rowIndex;
                      setActionTarget({
                        action,
                        webhookId: document.id,
                        url: document.url,
                        enabled: document.enabled,
                        revisionId: actionBaseline.revisionId,
                        version: actionBaseline.version,
                      });
                    };
                    return (
                      <li
                        className={rowHighlightClass(
                          "mf-notification-list-card",
                          saved !== expiredMark && verified === document.id,
                        )}
                        key={document.id}
                        tabIndex={-1}
                        id={entryId}
                      >
                        <div className="mf-notification-list-info">
                          <div className="mf-notification-card-head">
                            <div className="mf-notification-id-row">
                              <strong className="mf-notification-webhook-name">
                                {document.id}
                              </strong>
                              <span
                                className={
                                  document.enabled
                                    ? "mf-notification-badge mf-notification-badge-active"
                                    : "mf-notification-badge"
                                }
                              >
                                {document.enabled ? "已启用" : "已停用"}
                              </span>
                              {!document.structuralValid && (
                                <span className="mf-notification-badge mf-notification-badge-danger">
                                  定义无效
                                </span>
                              )}
                            </div>
                          </div>
                          <p
                            className="mf-notification-endpoint"
                            title={document.url}
                          >
                            {document.url}
                          </p>
                          <p className="mf-notification-events">
                            {document.events.map((event) => (
                              <span
                                className="mf-notification-event"
                                key={event}
                              >
                                {notificationEventLabel(event)}
                              </span>
                            ))}
                          </p>
                          {document.validationError !== null && (
                            <p className="mf-notification-card-error">
                              {document.validationError}
                            </p>
                          )}
                        </div>
                        {!stale && (
                          <div
                            className="mf-notification-actions"
                            role="group"
                            aria-label={`${document.id} 的操作`}
                          >
                            <a
                              className="mf-button mf-button-secondary mf-card-opening-invoker"
                              id={`notification-view-${document.id}`}
                              href="/operations/notifications"
                              onClick={(event) => {
                                event.preventDefault();
                                openCard(
                                  "view",
                                  document.id,
                                  event.currentTarget,
                                );
                              }}
                            >
                              <Icon
                                className="mf-notification-action-icon"
                                name="view"
                              />
                              查看定义
                            </a>
                            {item.actions.edit.available ? (
                              <a
                                className="mf-button mf-button-secondary mf-card-opening-invoker"
                                id={`notification-edit-${document.id}`}
                                href="/operations/notifications"
                                onClick={(event) => {
                                  event.preventDefault();
                                  openCard(
                                    "edit",
                                    document.id,
                                    event.currentTarget,
                                  );
                                }}
                              >
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="edit"
                                />
                                编辑定义
                              </a>
                            ) : (
                              <button
                                type="button"
                                className="mf-button mf-button-secondary"
                                disabled
                                title={notificationReasonLabel(
                                  item.actions.edit.reason,
                                  "当前没有可编辑的定义",
                                )}
                              >
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="edit"
                                />
                                编辑定义（不可用）
                              </button>
                            )}
                            {item.actions.test.available && actionable ? (
                              <button
                                type="button"
                                className="mf-button mf-button-secondary"
                                id={`notification-test-${document.id}`}
                                onClick={() => openAction("test")}
                              >
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="test"
                                />
                                发送测试
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="mf-button mf-button-secondary"
                                disabled
                                title={
                                  actionable
                                    ? notificationReasonLabel(
                                        item.actions.test.reason,
                                        "当前不能发送签名测试",
                                      )
                                    : "当前清单没有已生效配置，无法发送测试"
                                }
                              >
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="test"
                                />
                                发送测试（不可用）
                              </button>
                            )}
                            {item.actions.copy.available ? (
                              <a
                                className="mf-button mf-button-secondary mf-card-opening-invoker"
                                id={`notification-copy-${document.id}`}
                                href="/operations/notifications"
                                onClick={(event) => {
                                  event.preventDefault();
                                  openCard(
                                    "copy",
                                    document.id,
                                    event.currentTarget,
                                  );
                                }}
                              >
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="copy"
                                />
                                复制
                              </a>
                            ) : (
                              <button
                                type="button"
                                className="mf-button mf-button-secondary"
                                disabled
                                title={notificationReasonLabel(
                                  item.actions.copy.reason,
                                  "当前没有可复制的定义",
                                )}
                              >
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="copy"
                                />
                                复制（不可用）
                              </button>
                            )}
                            {toggleProjection.available && actionable ? (
                              <button
                                type="button"
                                className="mf-button mf-button-secondary"
                                id={`notification-${toggleAction}-${document.id}`}
                                onClick={() => openAction(toggleAction)}
                              >
                                <Icon
                                  className="mf-notification-action-icon"
                                  name={
                                    toggleAction === "enable" ? "play" : "pause"
                                  }
                                />
                                {toggleAction === "enable" ? "启用" : "停用"}
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="mf-button mf-button-secondary"
                                disabled
                                title={
                                  actionable
                                    ? notificationReasonLabel(
                                        toggleProjection.reason,
                                        "当前不能更改这个定义的启用状态",
                                      )
                                    : "当前清单没有已生效配置，无法更改启用状态"
                                }
                              >
                                <Icon
                                  className="mf-notification-action-icon"
                                  name={
                                    toggleAction === "enable" ? "play" : "pause"
                                  }
                                />
                                {toggleAction === "enable"
                                  ? "启用（不可用）"
                                  : "停用（不可用）"}
                              </button>
                            )}
                            {item.actions.delete.available && actionable ? (
                              <button
                                type="button"
                                className="mf-button mf-button-secondary mf-notification-danger-text"
                                id={`notification-delete-${document.id}`}
                                onClick={() => openAction("delete")}
                              >
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="trash"
                                />
                                删除
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="mf-button mf-button-secondary mf-notification-danger-text"
                                disabled
                                title={
                                  actionable
                                    ? notificationReasonLabel(
                                        item.actions.delete.reason,
                                        "当前不能删除这个定义",
                                      )
                                    : "当前清单没有已生效配置，无法删除定义"
                                }
                              >
                                <Icon
                                  className="mf-notification-action-icon"
                                  name="trash"
                                />
                                删除（不可用）
                              </button>
                            )}
                          </div>
                        )}
                        <details className="mf-notification-diagnostics">
                          <summary>诊断信息</summary>
                          <dl>
                            <dt>事件标识</dt>
                            <dd>{document.events.join(", ")}</dd>
                            <dt>密钥引用</dt>
                            <dd>
                              {secretReadinessDetail(document.secretReadiness)}
                            </dd>
                            <dt>密钥就绪状态</dt>
                            <dd>
                              {secretReadinessLabel(document.secretReadiness)}
                            </dd>
                            <dt>已生效修订</dt>
                            <dd>
                              {item.activeConfiguration === null
                                ? "无"
                                : `${item.activeConfiguration.revisionId} · 版本 ${item.activeConfiguration.version}`}
                            </dd>
                            <dt>投递边界</dt>
                            <dd>
                              超时 {document.timeoutSeconds} 秒 · 最大尝试{" "}
                              {document.maxAttempts} 次 · 重试{" "}
                              {document.baseRetrySeconds}–
                              {document.maxRetrySeconds} 秒
                            </dd>
                          </dl>
                        </details>
                      </li>
                    );
                  })}
                </ul>
              )}
              {!readbackVisible && !stale && (
                <NotificationListContinuation
                  hasMore={page.hasMore || rebuildingActive || rebuildFailed}
                  nextAfter={page.nextAfter}
                  failed={query.isFetchNextPageError || rebuildFailed}
                  waiting={
                    query.isFetchingNextPage ||
                    (rebuildingActive && !rebuildFailed)
                  }
                  onContinue={() => {
                    if (rebuildFailed) {
                      void rebuildInventory();
                      return;
                    }
                    if (query.isFetchingNextPage) return;
                    void query.fetchNextPage();
                  }}
                />
              )}
            </section>
          </div>
        );
      }}
    </AuthorizedReadBoundary>
  );

  return (
    <>
      {notice}
      {testFailure !== null && (
        <AutomationSuccessToast
          toast={{
            sequence: testFailure.sequence,
            message: testFailure.message,
            tone: "error",
          }}
          onClose={() => {
            setTestFailure(null);
            const id = testFailureFocusId.current;
            const target = id === null ? null : document.getElementById(id);
            (
              target ??
              document.getElementById("notification-definitions-background")
            )?.focus({ preventScroll: true });
          }}
        />
      )}
      {inventory}
      {openedCard?.kind === "view" && (
        <NotificationDetailPage
          webhookId={openedCard.webhookId ?? ""}
          onClose={closeOpenedCard}
        />
      )}
      {openedCard?.kind === "new" && (
        <NotificationNewPage
          onClose={closeOpenedCard}
          onOutcome={finishOpenedForm}
        />
      )}
      {openedCard?.kind === "edit" && (
        <NotificationEditorPage
          webhookId={openedCard.webhookId ?? ""}
          onClose={closeOpenedCard}
          onOutcome={finishOpenedForm}
        />
      )}
      {openedCard?.kind === "copy" && (
        <NotificationCopyPage
          webhookId={openedCard.webhookId ?? ""}
          onClose={closeOpenedCard}
          onOutcome={finishOpenedForm}
        />
      )}
      {actionTarget !== null && (
        <NotificationActionConfirmation
          action={actionTarget.action}
          target={actionTarget}
          returnFocusId={
            actionTarget.action === "delete"
              ? `notification-delete-${actionTarget.webhookId}`
              : `notification-${actionTarget.action}-${actionTarget.webhookId}`
          }
          fallbackFocusId="notification-definitions-background"
          onClose={() => setActionTarget(null)}
          onSettled={settleAction}
        />
      )}
    </>
  );
}
