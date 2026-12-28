import { Outlet } from "@tanstack/react-router";
import { useAuthToken } from "../../../shared/api/auth-context";
import { NotificationDefinitionsList } from "./NotificationDefinitionsList";
import { useNotificationTabSwitch } from "./NotificationWorkspaceHeader";
import { useNotificationDefinitions } from "./use-notification-definitions";
import { useNotificationListCards } from "./use-notification-list-cards";
import { useNotificationListFeedback } from "./use-notification-list-feedback";
import { useNotificationListReadback } from "./use-notification-list-readback";

// Keep the list mounted under its nested card entries.
export function NotificationDefinitionsWorkspace() {
  return (
    <div className="mf-notifications-workspace">
      <div className="mf-notifications-background">
        <NotificationListPage />
      </div>
      <Outlet />
    </div>
  );
}

export function NotificationListPage() {
  const token = useAuthToken();
  const tabs = useNotificationTabSwitch("webhooks");
  const inventory = useNotificationDefinitions(token);
  const readback = useNotificationListReadback(token, inventory);
  const { dismissNotice, presentFormOutcome, settleAction, notices } =
    useNotificationListFeedback({
      ...readback,
      livePage: inventory.livePage,
      isFetching: inventory.query.isFetching,
    });
  const { openCard, openAction, card } = useNotificationListCards({
    cancelTabSwitch: tabs.cancel,
    dismissNotice,
    onFormOutcome: presentFormOutcome,
    onActionOutcome: settleAction,
  });

  return (
    <>
      {notices}
      <NotificationDefinitionsList
        token={token}
        tabs={tabs}
        inventory={inventory}
        readback={readback.view}
        openCard={openCard}
        openAction={openAction}
      />
      {card}
    </>
  );
}
