import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { takeDirectCard } from "../../../shared/navigation/direct-card";
import {
  NotificationActionConfirmation,
  type NotificationListActionKind,
  type NotificationListActionResult,
} from "./NotificationActionConfirmation";
import { NotificationCopyPage } from "./NotificationCopyPage";
import { NotificationDetailPage } from "./NotificationDetailPage";
import { NotificationEditorPage } from "./NotificationEditorPage";
import { NotificationNewPage } from "./NotificationNewPage";
import type { NotificationFormOutcome } from "./notification-form-result";

export type NotificationFormCard = "view" | "new" | "edit" | "copy";
/** The row one in-list confirmation was opened from. */
export interface NotificationActionTarget {
  readonly action: NotificationListActionKind;
  readonly webhookId: string;
  readonly url: string;
  readonly enabled: boolean;
  readonly revisionId: string;
  readonly version: number;
}

interface NotificationListCardsOptions {
  readonly cancelTabSwitch: () => void;
  readonly dismissNotice: () => void;
  readonly onFormOutcome: (outcome: NotificationFormOutcome) => void;
  readonly onActionOutcome: (
    result: NotificationListActionResult,
    target: NotificationActionTarget,
    rowIndex: number,
  ) => void;
}

export function useNotificationListCards({
  cancelTabSwitch,
  dismissNotice,
  onFormOutcome,
  onActionOutcome,
}: NotificationListCardsOptions) {
  const navigate = useNavigate();
  const location = useLocation();
  const [openedCard, setOpenedCard] = useState<
    | {
        readonly kind: NotificationFormCard;
        readonly webhookId?: string;
      }
    | {
        readonly kind: "action";
        readonly target: NotificationActionTarget;
        readonly rowIndex: number;
      }
    | null
  >(null);
  const openedCardTrigger = useRef<HTMLElement | null>(null);
  const openCard = (
    kind: NotificationFormCard,
    webhookId: string | undefined,
    trigger: HTMLElement | null,
  ) => {
    cancelTabSwitch();
    dismissNotice();
    openedCardTrigger.current = trigger;
    setOpenedCard({
      kind,
      ...(webhookId === undefined ? {} : { webhookId }),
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
  /* eslint-disable react-hooks/set-state-in-effect -- Consume the router's one-shot card entry after navigation. */
  useEffect(() => {
    if (consumedCardSearch.current) return;
    const params = new URLSearchParams(location.searchStr ?? "");
    const card = params.get("card");
    const id = params.get("id");
    if (card === "new") {
      consumedCardSearch.current = true;
      setOpenedCard({
        kind: "new",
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
    });
  }, [dismissNotice, location.pathname]);
  /* eslint-enable react-hooks/set-state-in-effect */
  const finishOpenedForm = (outcome: NotificationFormOutcome) => {
    const trigger = openedCardTrigger.current;
    openedCardTrigger.current = null;
    setOpenedCard(null);
    onFormOutcome(outcome);
    // A published row is located by the list read and receives focus there.
    // An outcome without a row returns to the entry that opened the card.
    if ("webhookId" in outcome) return;
    window.requestAnimationFrame(() => {
      if (trigger?.isConnected === true) {
        trigger.focus({ preventScroll: true });
      }
    });
  };

  const openAction = (target: NotificationActionTarget, rowIndex: number) => {
    cancelTabSwitch();
    dismissNotice();
    openedCardTrigger.current = null;
    setOpenedCard({ kind: "action", target, rowIndex });
  };

  const card = (
    <>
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
      {openedCard?.kind === "action" && (
        <NotificationActionConfirmation
          action={openedCard.target.action}
          target={openedCard.target}
          returnFocusId={
            openedCard.target.action === "delete"
              ? `notification-delete-${openedCard.target.webhookId}`
              : `notification-${openedCard.target.action}-${openedCard.target.webhookId}`
          }
          fallbackFocusId="notification-definitions-background"
          onClose={() => setOpenedCard(null)}
          onSettled={(result) => {
            setOpenedCard(null);
            onActionOutcome(result, openedCard.target, openedCard.rowIndex);
          }}
        />
      )}
    </>
  );

  return { openCard, openAction, card };
}
