import type { MouseEvent, ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  useAuthGeneration,
  useAuthToken,
} from "../../../shared/api/auth-context";
import { PageHeader } from "../../../shared/ui/PageHeader";
import { ScrollRegion } from "../../../shared/ui/scroll-area";
import { useWorkspaceTabSwitch } from "../../../shared/ui/use-workspace-tab-switch";
import {
  notificationDeliveriesQueryOptions,
  notificationListQueryOptions,
} from "./notification-query";
import {
  nextDeliveryEpoch,
  notificationTabEntryState,
} from "./notification-tab-entry";

type NotificationSection = "webhooks" | "deliveries";
const NOTIFICATION_TABS = [
  ["webhooks", "/operations/notifications", "Webhook"],
  ["deliveries", "/operations/notifications/deliveries", "投递记录"],
] as const;

export function useNotificationTabSwitch(section: NotificationSection) {
  const token = useAuthToken();
  const generation = useAuthGeneration();
  const navigate = useNavigate();
  const client = useQueryClient();
  const tabs = useWorkspaceTabSwitch<NotificationSection>();

  function onSelect(
    event: MouseEvent<HTMLAnchorElement>,
    target: NotificationSection,
  ) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    if (target === section) {
      if (tabs.pending !== null) {
        event.preventDefault();
        tabs.cancel();
      }
      return;
    }
    if (token === null) return;
    event.preventDefault();
    if (tabs.pending === target) return;

    if (target === "deliveries") {
      const epoch = nextDeliveryEpoch();
      const options = notificationDeliveriesQueryOptions(
        token,
        null,
        true,
        epoch,
      );
      tabs.switchTo(
        target,
        () => client.fetchQuery(options),
        () =>
          navigate({
            to: "/operations/notifications/deliveries",
            search: {},
            state: (state) => ({
              ...state,
              ...notificationTabEntryState(
                "/operations/notifications/deliveries",
                generation,
                epoch,
              ),
            }),
          }),
      );
      return;
    }

    const options = notificationListQueryOptions(token);
    const prepare = client.getQueryData(options.queryKey)?.pages[0]?.ok
      ? undefined
      : () => client.fetchInfiniteQuery(options);
    tabs.switchTo(target, prepare, () =>
      navigate({
        to: "/operations/notifications",
        search: {},
        state: (state) => ({
          ...state,
          ...(prepare === undefined
            ? { notificationTabRead: undefined }
            : notificationTabEntryState(
                "/operations/notifications",
                generation,
                null,
              )),
        }),
      }),
    );
  }

  return { ...tabs, onSelect };
}

export function NotificationWorkspaceHeader({
  section,
  tabs,
  children,
}: {
  readonly section: NotificationSection;
  readonly tabs: ReturnType<typeof useNotificationTabSwitch>;
  readonly children?: ReactNode;
}) {
  return (
    <>
      <PageHeader
        className="mf-dashboard-head"
        title="通知"
        headingLevel={1}
        description="管理 Webhook，查看通知投递记录。"
        actionsClassName="mf-actions"
        actions={children}
      />
      <ScrollRegion
        className="mf-run-tabs mf-view-tabs"
        axis="x"
        role="navigation"
        label="通知分区"
      >
        {NOTIFICATION_TABS.map(([target, to, label]) => (
          <Link
            key={target}
            to={to}
            search={{}}
            aria-label={label}
            aria-current={section === target ? "page" : undefined}
            activeOptions={{ exact: true }}
            className="mf-workspace-tab-target"
            data-tab-requested={tabs.pending === target ? "" : undefined}
            onClick={(event) => tabs.onSelect(event, target)}
          >
            {label}
          </Link>
        ))}
      </ScrollRegion>
    </>
  );
}
