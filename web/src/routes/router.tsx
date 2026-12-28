import { Fragment, useEffect, type ReactNode } from "react";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Link,
  Outlet,
  useNavigate,
  useLocation,
  useParams,
  useRouter,
  type RouterHistory,
} from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  workspaceEntryRead,
  workspaceReloadPresentation,
} from "./workspace-entry-reads";
import { rememberDirectCard } from "../shared/navigation/direct-card";
import { EntryPage } from "../features/entry/EntryPage";
import { ChangePasswordPage } from "../features/entry/ChangePasswordPage";
import { parseExploreDetailToken } from "../entities/explore/explore";
import { readOperationsDialog } from "../shared/navigation/operations-organize";
import { AppShell } from "../shared/ui/AppShell";
import { AuthBoundary } from "../shared/auth/AuthBoundary";
import {
  useAuthGeneration,
  useAuthToken,
  useSessionEpoch,
} from "../shared/api/auth-context";
import { StatusBanner } from "../shared/ui/StatusBanner";

/**
 * Remount the routed page when the authenticated authority changes.
 *
 * The URL remains the single source of route/search state, so the new mount
 * restores the same allowed page.  This is what makes a cross-tab account
 * switch re-read every page-level query as the current account after the
 * store synchronously discarded the previous account's cache.
 */
function SessionScope({ children }: { readonly children: ReactNode }) {
  const sessionEpoch = useSessionEpoch();
  return <Fragment key={sessionEpoch}>{children}</Fragment>;
}

function RootRoute() {
  const token = useAuthToken();
  const generation = useAuthGeneration();
  const client = useQueryClient();
  const appRouter = useRouter();
  const { pathname, search } = useLocation();

  return (
    <AppShell
      reloadPresentation={workspaceReloadPresentation(pathname, search)}
      prepareDestination={(path) => {
        const destination = workspaceEntryRead(client, token, generation, path);
        if (destination === undefined) return undefined;
        return {
          ...destination,
          // Start the chunk and data reads together, retaining the current page
          // until both settle. The destination owns their error presentation.
          read: () =>
            Promise.allSettled([
              appRouter.preloadRoute({ to: path, search: {} }),
              destination.read(),
            ]),
        };
      }}
    >
      <AuthBoundary />
      <SessionScope>
        <Outlet />
      </SessionScope>
    </AppShell>
  );
}

function NotFoundRoute() {
  return (
    <StatusBanner variant="warning" title="Route not found">
      <p>
        The requested V2 route is unavailable. Return to a supported product
        area to continue.
      </p>
      <div className="mf-actions">
        <Link to="/explore">Return to Explore</Link>
      </div>
    </StatusBanner>
  );
}

const rootRoute = createRootRoute({
  component: RootRoute,
  notFoundComponent: NotFoundRoute,
});

const entryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: EntryPage,
});

/**
 * The default connected homepage. The optional `detail` search param opens
 * one exact work's detail card in-place: it is bounded to `movie|tv` plus a
 * positive work ID, so an arbitrary or tampered value simply renders the
 * plain list instead of a detail. The retired `/dashboard` address has no
 * route, redirect or alias and lands on the ordinary not-found component.
 */
const changePasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "account/password",
  component: ChangePasswordPage,
});

const exploreRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "explore",
  validateSearch: (search: Record<string, unknown>): { detail?: string } => {
    const parsed = parseExploreDetailToken(search["detail"]);
    if (parsed === null) return {};
    return { detail: `${parsed.mediaType}-${parsed.providerId}` };
  },
  component: lazyRouteComponent(
    () => import("../features/explore/ExplorePage"),
    "ExplorePage",
  ),
});

const mediaLibraryFilesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "medialib/files",
  component: lazyRouteComponent(
    () => import("../features/library/MediaLibraryFilesPage"),
    "MediaLibraryFilesPage",
  ),
});

const resourceLibraryFilesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "resourcelib/files",
  component: lazyRouteComponent(
    () => import("../features/library/StorageFilesPage"),
    "StorageFilesPage",
  ),
});

const operationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "operations",
  // The task center hosts at most one closed card kind above its preserved
  // list/detail search. An unknown `dialog` value is normalized to no marker
  // here, so the landing never treats a tampered value as an instruction and
  // no downstream navigation replays it. Every other key stays the ordinary
  // bounded landing state read by the landing's own per-key grammars.
  validateSearch: (
    search: Record<string, unknown>,
  ): Record<string, unknown> => {
    if (!("dialog" in search)) return search;
    const dialog = readOperationsDialog(search);
    if (dialog !== null) return { ...search, dialog };
    return { ...search, dialog: undefined };
  },
  component: lazyRouteComponent(
    () => import("../features/operations/tasks/OperationsLanding"),
    "OperationsLanding",
  ),
});

const organizeIntentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "operations/organize/intent/$intentId",
  component: lazyRouteComponent(
    () => import("../features/operations/organize/OrganizeIntentPage"),
    "OrganizeIntentPage",
  ),
});

const organizeDiscoveryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "operations/organize/discovery/$discoveryId",
  component: lazyRouteComponent(
    () => import("../features/operations/organize/OrganizeDiscoveryPage"),
    "OrganizeDiscoveryPage",
  ),
});

function AutomationDirectLifecycleNew() {
  const token = useAuthToken();
  const navigate = useNavigate();
  useEffect(() => {
    if (token === null) return;
    rememberDirectCard("automation", { kind: "new" });
    void navigate({
      to: "/operations/automation",
      search: {},
      replace: true,
    });
  }, [navigate, token]);
  return null;
}

function AutomationDirectLifecycleEdit() {
  const token = useAuthToken();
  const navigate = useNavigate();
  const { definitionId = "" } = useParams({ strict: false }) as {
    definitionId?: string;
  };
  useEffect(() => {
    if (token === null) return;
    rememberDirectCard("automation", { kind: "edit", definitionId });
    void navigate({
      to: "/operations/automation",
      search: {},
      replace: true,
    });
  }, [definitionId, navigate, token]);
  return null;
}

const automationListRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "operations/automation",
  component: lazyRouteComponent(
    () => import("../features/operations/automation/AutomationListPage"),
    "AutomationWorkspaceRoute",
  ),
});

const automationLifecycleRoute = createRoute({
  getParentRoute: () => automationListRoute,
  path: "lifecycle/$definitionId",
  component: AutomationDirectLifecycleEdit,
});

const automationLifecycleNewRoute = createRoute({
  getParentRoute: () => automationListRoute,
  path: "lifecycle",
  component: AutomationDirectLifecycleNew,
});

const automationOccurrencesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "operations/automation/occurrences/$definitionId",
  component: lazyRouteComponent(
    () => import("../features/operations/automation/AutomationOccurrencesPage"),
    "AutomationOccurrencesPage",
  ),
});

const automationRunOnceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "operations/automation/run-once/$discoveryId",
  component: lazyRouteComponent(
    () => import("../features/operations/automation/AutomationRunOncePage"),
    "AutomationRunOncePage",
  ),
});

function NotificationDirectNew() {
  const token = useAuthToken();
  const navigate = useNavigate();
  useEffect(() => {
    if (token === null) return;
    rememberDirectCard("notification", { kind: "new" });
    void navigate({
      to: "/operations/notifications",
      search: {},
      replace: true,
    });
  }, [navigate, token]);
  return null;
}

function NotificationDirectNamed({ kind }: { readonly kind: "edit" | "copy" }) {
  const token = useAuthToken();
  const navigate = useNavigate();
  const { webhookId = "" } = useParams({ strict: false }) as {
    webhookId?: string;
  };
  useEffect(() => {
    if (token === null) return;
    rememberDirectCard("notification", { kind, webhookId });
    void navigate({
      to: "/operations/notifications",
      search: {},
      replace: true,
    });
  }, [kind, navigate, token, webhookId]);
  return null;
}

const notificationListRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "operations/notifications",
  component: lazyRouteComponent(
    () => import("../features/operations/notifications/NotificationListPage"),
    "NotificationDefinitionsWorkspace",
  ),
});

const notificationNewRoute = createRoute({
  getParentRoute: () => notificationListRoute,
  path: "webhooks/new",
  component: NotificationDirectNew,
});

const notificationEditorRoute = createRoute({
  getParentRoute: () => notificationListRoute,
  path: "editor/$webhookId",
  component: () => <NotificationDirectNamed kind="edit" />,
});

/**
 * The editable copy card. It is a sibling of the source's own routes because
 * the copy has no identity until the operator saves it, while the view and
 * edit cards address an existing definition.
 */
const notificationCopyRoute = createRoute({
  getParentRoute: () => notificationListRoute,
  path: "copy/$webhookId",
  component: () => <NotificationDirectNamed kind="copy" />,
});

const deliveryListRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "operations/notifications/deliveries",
  component: lazyRouteComponent(
    () => import("../features/operations/notifications/DeliveryListPage"),
    "DeliveryListPage",
  ),
});

const configurationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "configuration",
  component: lazyRouteComponent(
    () => import("../features/configuration/ConfigurationPage"),
    "ConfigurationPage",
  ),
});

const storageManagementRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "storage",
  component: lazyRouteComponent(
    () => import("../features/storage/StorageManagementPage"),
    "StorageManagementPage",
  ),
});

const rulesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "rules",
  component: lazyRouteComponent(
    () => import("../features/rules/RulesWorkspacePage"),
    "RulesWorkspacePage",
  ),
});

const rulesEditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "rules/edit/$family/$objectId",
  component: lazyRouteComponent(
    () => import("../features/rules/RulesEditPage"),
    "RulesEditPage",
  ),
});

const routeTree = rootRoute.addChildren([
  entryRoute,
  exploreRoute,
  changePasswordRoute,
  mediaLibraryFilesRoute,
  resourceLibraryFilesRoute,
  operationsRoute,
  organizeIntentRoute,
  organizeDiscoveryRoute,
  automationListRoute.addChildren([
    automationLifecycleRoute,
    automationLifecycleNewRoute,
  ]),
  automationOccurrencesRoute,
  automationRunOnceRoute,
  notificationListRoute.addChildren([
    notificationNewRoute,
    notificationEditorRoute,
    notificationCopyRoute,
  ]),
  deliveryListRoute,
  configurationRoute,
  storageManagementRoute,
  rulesRoute,
  rulesEditRoute,
]);

export function createAppRouter(
  history: RouterHistory = createBrowserHistory(),
) {
  return createRouter({
    routeTree,
    history,
    defaultPreload: "intent",
  });
}

export const router = createAppRouter();

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
