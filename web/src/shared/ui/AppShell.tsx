import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { AboutAttributionCard } from "../../features/about/AboutAttribution";
import { AuthControls } from "../auth/AuthControls";
import {
  destinationForPath,
  shellDestinations,
  shellPageForPath,
  type ShellPageId,
} from "../navigation/destination-model";
import { Icon } from "./Icons";
import { DocumentScrollCue, ScrollCue, useScrollMetrics } from "./scroll-area";

export interface AppShellProps {
  readonly children: ReactNode;
}

/**
 * The Automation inventory and the routes that render it as their background.
 *
 * Create and edit are the same operator surface as the list: they only add a
 * card over it. The shared shell must therefore not print its own English
 * location line above that list, and must not reserve the line's space, so the
 * background never shifts when the card opens or closes.
 */
function isAutomationListSurface(pathname: string): boolean {
  return (
    pathname === "/operations/automation" ||
    pathname === "/operations/automation/lifecycle" ||
    pathname.startsWith("/operations/automation/lifecycle/")
  );
}

// These workspaces render their own stable header and first-read region.
const DIRECT_WORKSPACES: ReadonlySet<ShellPageId> = new Set([
  "rules",
  "storage",
  "automation",
  "notifications",
  "operations",
]);

/**
 * How long the shell entry keeps owning the visual handoff after its one
 * opacity transition starts. Content elements mounting inside this window
 * must not stack a second fade over the page entry (Slice52 RO-3), while a
 * read that resolves later still gets its own single content settle.
 */
const ENTRY_WINDOW_MS = 320;

/**
 * The one persistent main-content surface that plays the shared page
 * transition.
 *
 * The wrapper and the routed subtree inside it stay mounted while only the
 * arrived sidebar identity changes. Keying this wrapper by identity would
 * remount AuthBoundary and the Outlet during a navigation handoff, letting the
 * previous page's mount effects write into the new location and breaking
 * authentication continuation. A same-page child route, query, tab, filter,
 * card or refresh keeps the identity and never starts a new entry.
 *
 * `entryVersion` advances only for a real main-page change. On that render the
 * start class is applied immediately; the next frame removes it and the
 * entering class runs one opacity transition. The start class is never
 * re-added for the same version, so a same-page overlay (which suppresses the
 * transient opacity through `:has(...)` in the stylesheet) cannot replay the
 * entry when it closes. While that one transition plays, the surface also
 * carries `mf-page-surface-entry-active` so a content region mounting in the
 * same handoff (storage and both library settles) is not faded twice.
 */
function ShellPageSurface({
  identity,
  entryVersion,
  children,
}: {
  readonly identity: ShellPageId | undefined;
  readonly entryVersion: number;
  readonly children: ReactNode;
}) {
  const animateEntry =
    identity === undefined || !DIRECT_WORKSPACES.has(identity);
  const [startedVersion, setStartedVersion] = useState(entryVersion);
  const [starting, setStarting] = useState(false);
  const [entryActive, setEntryActive] = useState(false);
  if (startedVersion !== entryVersion) {
    setStartedVersion(entryVersion);
    setStarting(animateEntry);
    setEntryActive(animateEntry);
  }
  useEffect(() => {
    if (!starting) return;
    const frame = window.requestAnimationFrame(() => setStarting(false));
    return () => window.cancelAnimationFrame(frame);
  }, [starting]);
  useEffect(() => {
    if (!entryActive) return undefined;
    const clear = window.setTimeout(
      () => setEntryActive(false),
      ENTRY_WINDOW_MS,
    );
    return () => window.clearTimeout(clear);
  }, [entryActive, entryVersion]);
  const entering = animateEntry && entryVersion > 0;
  return (
    <div
      className={[
        "mf-page-surface",
        entering ? "mf-page-surface-entering" : "",
        animateEntry && starting ? "mf-page-surface-enter-start" : "",
        animateEntry && entryActive ? "mf-page-surface-entry-active" : "",
      ]
        .filter((value) => value !== "")
        .join(" ")}
      data-main-page={identity ?? "outside"}
      data-page-transition={
        entering
          ? "enter"
          : entryVersion > 0 && !animateEntry
            ? "direct"
            : "initial"
      }
    >
      {children}
    </div>
  );
}

/** Shared feature-independent V2 shell and operator-goal navigation. */
export function AppShell({ children }: AppShellProps) {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const destination = destinationForPath(pathname);
  const pageIdentity = shellPageForPath(pathname);
  // The root entry owns a standalone authentication frame. The sidebar and
  // account topbar are hidden rather than unmounted, so switching between the
  // entry and a protected page never remounts the persistent container that
  // carries AuthBoundary, the session scope or the routed Outlet.
  const isEntrySurface = pathname === "/";
  // The shell and its routed subtree stay mounted across route changes. Only
  // the arrived sidebar identity advances the presentation entry version; a
  // same-page child/query update keeps it unchanged. The update runs during
  // render so the new identity and its start class commit together, while
  // AuthBoundary and the Outlet keep their ordinary Router-managed lifecycle.
  const [pageSurfaceState, setPageSurfaceState] = useState({
    identity: pageIdentity,
    entryVersion: 0,
  });
  const previousPathname = useRef(pathname);
  if (pageSurfaceState.identity !== pageIdentity) {
    // Leaving the root entry is a direct handoff from the authentication card
    // to the real page. The entry already painted a stable dark scene, so an
    // opacity entry over the light shell would look like a white flash.
    // The previous location is intentionally read while rendering the first
    // frame of the new page; updating it in an effect would be too late to
    // suppress that frame's fade.
    // eslint-disable-next-line react-hooks/refs
    const leavingEntry = previousPathname.current === "/" && pathname !== "/";
    setPageSurfaceState({
      identity: pageIdentity,
      entryVersion: leavingEntry
        ? pageSurfaceState.entryVersion
        : pageSurfaceState.entryVersion + 1,
    });
  }
  useEffect(() => {
    previousPathname.current = pathname;
  }, [pathname]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const navigationRef = useRef<HTMLElement | null>(null);
  const navigationMetrics = useScrollMetrics(navigationRef, "y");
  const pageTitle =
    destination?.title ?? (pathname === "/" ? "登录 | MediaFlow" : "MediaFlow");
  const isNotificationSurface =
    pathname === "/operations/notifications" ||
    pathname.startsWith("/operations/notifications/");
  // The Rules inventory and its pre-existing Edit address render the same
  // list background (the Edit route mounts that inventory and only adds its
  // card). Both keep the shell's location line out of the surface, so opening
  // or closing the card never moves the list.
  const isRulesSurface = pageIdentity === "rules";
  // Explore owns its one labelled workspace region and its own works search.
  // It has no separate visible page title; the duplicate location line would
  // only add an unusable placeholder.
  const isExploreSurface = pathname === "/explore";
  // Settings owns its one content title, page refresh and configuration
  // summary. The duplicate location line adds no capability here and only
  // pushes the editable settings down.
  const isSettingsSurface = pageIdentity === "settings";
  useEffect(() => {
    document.title = pageTitle;
  }, [pageTitle]);

  const shellActions = (
    <div className="mf-shell-actions">
      <AuthControls />
    </div>
  );

  return (
    <div
      className={`mf-shell${isEntrySurface ? " mf-shell-entry" : ""}`}
      lang={isEntrySurface ? "zh-CN" : undefined}
    >
      <a className="mf-skip-link" href="#main-content">
        跳到主要内容
      </a>
      <aside className="mf-shell-sidebar" hidden={isEntrySurface}>
        <div className="mf-brand">
          <span className="mf-brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 36">
              <path d="M4 3.5 27.5 18 4 32.5z" fill="none" />
            </svg>
          </span>
          <div>
            <span className="mf-eyebrow">MediaFlow</span>
            <span className="mf-brand-subtitle">影视媒体资源管理系统</span>
          </div>
        </div>
        <button
          className="mf-menu-toggle"
          type="button"
          aria-expanded={menuOpen}
          aria-controls="primary-navigation"
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? "Close menu" : "Open menu"}
        </button>
        <div className="mf-sidebar-nav-frame">
          <nav
            ref={navigationRef}
            id="primary-navigation"
            className={`mf-primary-nav mf-scroll-native-hidden${menuOpen ? " mf-primary-nav-open" : ""}`}
            aria-label="Primary"
          >
            {shellDestinations.map((item) => {
              const active = item.isActive(pathname);
              // Shared sidebar destinations are ordinary page navigation.  The
              // task center no longer creates an organizing journey from a
              // filtered list, so its Files link must not manufacture or carry a
              // `returnOps` marker (including when Files already has one).  An
              // explicit task/preparation/organize journey keeps its own bounded
              // return context on its own links; only those links read it.
              return (
                <Link
                  key={item.id}
                  to={item.path as string}
                  search={{}}
                  aria-label={item.ariaLabel}
                  aria-current={active ? "page" : undefined}
                  className={`mf-nav-link${active ? " is-active" : ""}`}
                  onClick={() => setMenuOpen(false)}
                >
                  <Icon name={item.icon} />
                  <span>{item.label}</span>
                </Link>
              );
            })}
            <button
              id="about-attribution-entry"
              type="button"
              className="mf-nav-link mf-nav-about"
              aria-haspopup="dialog"
              aria-expanded={aboutOpen}
              onClick={() => setAboutOpen(true)}
            >
              <Icon name="info" />
              <span>关于与鸣谢</span>
            </button>
          </nav>
          <ScrollCue metrics={navigationMetrics.y} axis="y" />
        </div>
      </aside>
      <div className="mf-shell-content">
        <header className="mf-shell-topbar" hidden={isEntrySurface}>
          {shellActions}
        </header>
        <main id="main-content" className="mf-shell-main" tabIndex={-1}>
          <ShellPageSurface
            identity={pageIdentity}
            entryVersion={pageSurfaceState.entryVersion}
          >
            {destination !== undefined &&
            destination.id !== "operations" &&
            !isAutomationListSurface(pathname) &&
            !isNotificationSurface &&
            !isRulesSurface &&
            !isExploreSurface &&
            !isSettingsSurface ? (
              <p className="mf-page-context">{destination.label}</p>
            ) : null}
            {children}
          </ShellPageSurface>
        </main>
      </div>
      {aboutOpen ? (
        <AboutAttributionCard onClose={() => setAboutOpen(false)} />
      ) : null}
      <DocumentScrollCue />
    </div>
  );
}
