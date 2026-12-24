import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { fetchNotificationDefinition } from "../../../shared/api/notification-api";
import { authStore } from "../../../shared/api/auth-store";
import { useAuthorizedReadAuthorityRecovery } from "../../../shared/auth/AuthorizedReadBoundary";
import {
  INVENTORY_HIGHLIGHT_MS,
  locateInventoryRow,
} from "../../../shared/ui/inventory-row-feedback";
import { useInventoryReadback } from "../../../shared/ui/inventory-readback";
import type {
  NotificationDefinitionsPage,
  WebhookDefinitionModel,
} from "../../../entities/operations/notification";
import {
  orderNotificationRows,
  type NotificationFormOutcome,
  type NotificationFormRevision,
} from "./notification-form-result";
import {
  sameWebhookForm,
  webhookFormFromDocument,
} from "./notification-presentation";
import {
  createInventoryReadHandle,
  registerDefinitionReadbackStarter,
  registerMissingReadbackStarter,
  takeDefinitionReadback,
  type InventoryReadHandle,
} from "./notification-inventory-readback";
import type { useNotificationDefinitions } from "./use-notification-definitions";

type SavedOutcome = Extract<NotificationFormOutcome, { webhookId: string }>;

interface ReadbackMeta {
  /** The Active revision the command published, when its own reply carried it. */
  readonly published: NotificationFormRevision | null;
  /** The settled form outcome this read has to place; list actions carry none. */
  readonly outcome: SavedOutcome | null;
}

/** Hold the displayed list through card exit, then place the verified result. */
export function useNotificationListReadback(
  token: string | null,
  {
    displayedPage,
    livePage,
    settledPage,
    query,
    readInventory,
  }: ReturnType<typeof useNotificationDefinitions>,
) {
  const readInventoryRef = useRef(readInventory);
  useEffect(() => {
    readInventoryRef.current = readInventory;
  }, [readInventory]);
  const [saved, setSaved] = useState<SavedOutcome | null>(null);
  const [expiredMark, setExpiredMark] = useState<SavedOutcome | null>(null);
  const [readbackMeta, setReadbackMeta] = useState<ReadbackMeta | null>(null);
  const readbackMetaRef = useRef<ReadbackMeta | null>(null);
  const earlyDefinitionHandleRef =
    useRef<InventoryReadHandle<NotificationDefinitionsPage | null> | null>(
      null,
    );
  const appliedReadbackRef = useRef<NotificationDefinitionsPage | null>(null);
  const [readbackBehind, setReadbackBehind] = useState(false);
  const [copyPlacement, setCopyPlacement] = useState<{
    readonly id: string;
    readonly sourceId: string;
    readonly sourceRemoved: boolean;
  } | null>(null);
  const [heldCommandPage, setHeldCommandPage] = useState<{
    readonly id: string;
    readonly page: NotificationDefinitionsPage;
  } | null>(null);
  const displayedPageRef = useRef<NotificationDefinitionsPage | null>(null);

  const page = heldCommandPage?.page ?? displayedPage;
  useEffect(() => {
    displayedPageRef.current = page;
  }, [page]);

  const readNotificationReadback =
    useCallback(async (): Promise<NotificationDefinitionsPage> => {
      const early = earlyDefinitionHandleRef.current;
      earlyDefinitionHandleRef.current = null;
      const model =
        early !== null
          ? await early.promise.catch(() => null)
          : await readInventoryRef.current();
      if (model === null) throw new Error("notification readback unavailable");
      return model;
    }, []);
  const readback = useInventoryReadback<NotificationDefinitionsPage>({
    scopeKey: `${token ?? ""}|${authStore.getGeneration()}|notifications`,
    read: readNotificationReadback,
    accept: (model) => {
      const meta = readbackMetaRef.current;
      if (meta === null) return true;
      const active = model.activeConfiguration;
      const published = meta.published;
      const behind =
        published !== null &&
        (active === null ||
          (active.revisionId !== published.revisionId &&
            active.version < published.version));
      setReadbackBehind(behind);
      return !behind;
    },
  });
  const readbackStart = readback.start;
  const readbackExitCompleteMark = readback.exitCompleteMark;
  const readbackRetry = readback.retry;
  const readbackReset = readback.reset;
  const resetReadbackState = useCallback(() => {
    setReadbackMeta(null);
    readbackMetaRef.current = null;
    earlyDefinitionHandleRef.current = null;
    appliedReadbackRef.current = null;
    setReadbackBehind(false);
    setCopyPlacement(null);
    setSaved(null);
    setExpiredMark(null);
    setHeldCommandPage(null);
    readbackReset();
  }, [readbackReset]);
  useEffect(() => resetReadbackState, [resetReadbackState, token]);

  useEffect(() => {
    const unregister = registerDefinitionReadbackStarter(token, (id) => {
      const shown = displayedPageRef.current;
      if (shown !== null) setHeldCommandPage({ id, page: shown });
      const handle = createInventoryReadHandle(readInventoryRef.current());
      earlyDefinitionHandleRef.current = handle;
      return handle;
    });
    return unregister;
  }, [token]);

  useEffect(() => {
    const unregister = registerMissingReadbackStarter(token, (id) => {
      const shown = displayedPageRef.current;
      if (shown !== null) setHeldCommandPage({ id, page: shown });
      const ownerToken = token;
      const ownerGeneration = authStore.getGeneration();
      const handle = createInventoryReadHandle(readInventoryRef.current());
      earlyDefinitionHandleRef.current = handle;
      return {
        release: () => {
          setHeldCommandPage((current) =>
            current?.id === id ? null : current,
          );
          if (
            authStore.getToken() !== ownerToken ||
            authStore.getGeneration() !== ownerGeneration
          ) {
            return;
          }
          const meta: ReadbackMeta = {
            published: null,
            outcome: null,
          };
          readbackMetaRef.current = meta;
          setReadbackMeta(meta);
          appliedReadbackRef.current = null;
          setReadbackBehind(false);
          setSaved(null);
          setExpiredMark(null);
          readbackStart();
          readbackExitCompleteMark();
        },
      };
    });
    return unregister;
  }, [readbackExitCompleteMark, readbackStart, token]);

  const startReadback = useCallback(
    (meta: ReadbackMeta, readbackId: string | undefined) => {
      readbackMetaRef.current = meta;
      setReadbackMeta(meta);
      appliedReadbackRef.current = null;
      setReadbackBehind(false);
      setSaved(null);
      setExpiredMark(null);
      if (readbackId !== undefined) takeDefinitionReadback(token, readbackId);
      setHeldCommandPage((held) =>
        held !== null && held.id === readbackId ? null : held,
      );
      readbackStart();
      readbackExitCompleteMark();
    },
    [readbackExitCompleteMark, readbackStart, token],
  );

  /* eslint-disable react-hooks/set-state-in-effect -- Apply a settled shared readback once before the list paints. */
  useLayoutEffect(() => {
    if (
      readbackMeta === null ||
      !readback.exitComplete ||
      readback.phase !== "done" ||
      readback.result === null
    ) {
      return;
    }
    if (appliedReadbackRef.current === readback.result) return;
    appliedReadbackRef.current = readback.result;
    if (readback.recovered) {
      setSaved(null);
      setCopyPlacement(null);
      setExpiredMark(null);
      return;
    }
    const outcome = readbackMeta.outcome;
    if (outcome === null) {
      setSaved(null);
      return;
    }
    setSaved(outcome);
    setCopyPlacement((previous) => {
      if (outcome.kind === "copied") {
        return {
          id: outcome.webhookId,
          sourceId: outcome.sourceWebhookId,
          sourceRemoved: false,
        };
      }
      return previous !== null && previous.id === outcome.webhookId
        ? previous
        : null;
    });
  }, [
    readback.exitComplete,
    readback.phase,
    readback.recovered,
    readback.result,
    readbackMeta,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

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
  const placementForSaved =
    copyPlacement !== null &&
    saved !== null &&
    copyPlacement.id === saved.webhookId
      ? copyPlacement
      : null;
  const copySource = placementForSaved?.sourceId ?? null;
  const position =
    saved === null
      ? null
      : placementForSaved !== null
        ? verified
        : saved.kind === "saved"
          ? null
          : verified;
  const readbackActive =
    readbackMeta !== null && readback.exitComplete && readback.phase !== "idle";
  const readbackFailed = readbackActive && readback.phase === "failed";
  const readbackVisible =
    readbackActive &&
    (readbackFailed || (readback.phase === "reading" && readback.showWaiting));
  const highlightReady =
    saved !== null &&
    readbackMeta !== null &&
    readback.exitComplete &&
    readback.phase === "done" &&
    !readback.recovered &&
    saved !== expiredMark;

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
    if (!highlightReady) return undefined;
    const timer = window.setTimeout(
      () => setExpiredMark(saved),
      INVENTORY_HIGHLIGHT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [highlightReady, position, saved, verified]);

  /* eslint-disable react-hooks/set-state-in-effect -- Renew copy placement from the current inventory or its exact source read. */
  useEffect(() => {
    if (
      copyPlacement === null ||
      readbackMeta === null ||
      !readback.exitComplete ||
      readback.phase !== "done"
    ) {
      return undefined;
    }
    const current = livePage ?? settledPage;
    if (current === null) return undefined;
    if (
      current.items.some((item) => item.document.id === copyPlacement.sourceId)
    ) {
      if (copyPlacement.sourceRemoved) {
        setCopyPlacement((previous) =>
          previous !== null && previous.id === copyPlacement.id
            ? { ...previous, sourceRemoved: false }
            : previous,
        );
      }
      return undefined;
    }
    if (!current.hasMore) {
      if (!copyPlacement.sourceRemoved) {
        setCopyPlacement((previous) =>
          previous !== null && previous.id === copyPlacement.id
            ? { ...previous, sourceRemoved: true }
            : previous,
        );
      }
      return undefined;
    }
    let cancelled = false;
    void fetchNotificationDefinition(token, copyPlacement.sourceId).then(
      (result) => {
        if (cancelled) return;
        const removed = !result.ok && result.failure.kind === "not_found";
        setCopyPlacement((previous) =>
          previous !== null && previous.id === copyPlacement.id
            ? { ...previous, sourceRemoved: removed }
            : previous,
        );
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [
    copyPlacement,
    livePage,
    readback.exitComplete,
    readback.phase,
    readbackMeta,
    settledPage,
    token,
  ]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const completeFormReadback = useCallback(
    (outcome: NotificationFormOutcome) => {
      if ("webhookId" in outcome || outcome.kind === "removed") {
        startReadback(
          {
            published:
              "published" in outcome ? (outcome.published ?? null) : null,
            outcome: "webhookId" in outcome ? outcome : null,
          },
          "readbackId" in outcome ? outcome.readbackId : undefined,
        );
      }
    },
    [startReadback],
  );

  const releaseTestReadback = (readbackId: string | undefined) => {
    setHeldCommandPage((held) =>
      held !== null && held.id === readbackId ? null : held,
    );
    const handle = takeDefinitionReadback(token, readbackId);
    if (handle === null) return false;
    if (earlyDefinitionHandleRef.current === handle) {
      earlyDefinitionHandleRef.current = null;
    }
    return true;
  };

  const items =
    page === null
      ? []
      : extra === null
        ? page.items
        : [...page.items, extra].filter((_, index) => {
            const last = page.items.length - 1;
            return (
              index !==
              (page.items[last]?.document.id === copySource ? last - 1 : last)
            );
          });
  const rows = orderNotificationRows(
    items,
    position,
    copySource,
    (item) => item.document.id,
    placementForSaved?.sourceRemoved === true,
  );

  const isHighlighted = ({ document }: WebhookDefinitionModel) =>
    highlightReady &&
    verified === document.id &&
    (saved.evidence === undefined ||
      sameWebhookForm(
        webhookFormFromDocument(document),
        saved.evidence.values,
      ));

  return {
    startReadback,
    completeFormReadback,
    releaseTestReadback,
    canRestoreActionFocus:
      readbackMeta === null ||
      (readback.exitComplete && readback.phase === "done"),
    view: {
      page,
      rows,
      isHighlighted,
      holdingPage: heldCommandPage !== null,
      hasReadback: readbackMeta !== null,
      readbackVisible,
      readbackFailed,
      readbackBehind,
      detailFailed,
      blockRetainedRows: readback.blockInteractions,
      readbackRetry,
    },
  };
}
