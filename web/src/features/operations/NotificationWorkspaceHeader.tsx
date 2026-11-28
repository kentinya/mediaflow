import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { PageHeader } from "../../shared/ui/PageHeader";
import { RefreshControl } from "../../shared/ui/RefreshControl";
import { ScrollRegion } from "../../shared/ui/scroll-area";

export function NotificationWorkspaceHeader({
  section,
  refresh,
  refreshing,
  children,
}: {
  readonly section: "webhooks" | "deliveries";
  readonly refresh: () => void;
  readonly refreshing: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <>
      <PageHeader
        className="mf-dashboard-head"
        title="通知"
        headingLevel={2}
        description="管理 Webhook，查看通知投递记录。"
        actionsClassName="mf-actions"
        actions={
          <>
            <RefreshControl
              onRefresh={refresh}
              refreshing={refreshing}
              label="刷新"
              refreshingLabel="刷新中…"
            />
            {children}
          </>
        }
      />
      <ScrollRegion
        className="mf-run-tabs mf-view-tabs"
        axis="x"
        role="navigation"
        label="通知分区"
      >
        <Link
          to="/operations/notifications"
          aria-current={section === "webhooks" ? "page" : undefined}
          activeOptions={{ exact: true }}
        >
          Webhook
        </Link>
        <Link
          to="/operations/notifications/deliveries"
          search={{}}
          aria-current={section === "deliveries" ? "page" : undefined}
        >
          投递记录
        </Link>
      </ScrollRegion>
    </>
  );
}
