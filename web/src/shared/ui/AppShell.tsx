import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { AboutAttributionCard } from "../../features/about/AboutAttribution";
import { useSessionStatus } from "../api/auth-context";
import { AuthControls } from "../auth/AuthControls";
import {
  destinationForPath,
  shellDestinations,
  shellPageForPath,
  type ShellPageId,
} from "../navigation/destination-model";
import type { PrepareWorkspaceDestination } from "../navigation/prepared-entry";
import { Icon } from "./Icons";
import {
  WorkspaceReloadContext,
  type WorkspaceReloadPresentation,
} from "./workspace-reload";
import { WorkspaceTabWait } from "./workspace-tab-wait";
import { useWorkspaceTabSwitch } from "./use-workspace-tab-switch";
import { DocumentScrollCue, ScrollCue, useScrollMetrics } from "./scroll-area";

export interface AppShellProps {
  readonly children: ReactNode;
  readonly prepareDestination?: PrepareWorkspaceDestination;
  readonly reloadPresentation?: WorkspaceReloadPresentation;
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

const PAGE_OVERLAY_SELECTOR =
  ".mf-modal-layer, .mf-automation-create-layer:not([hidden]), .mf-dialog-overlay";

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
 * `entryVersion` advances only for a main-page change. Each arrival starts at
 * its own initial position or opacity, then settles on the next frame. The
 * slide is shared by all sidebar destinations.
 */
function ShellPageSurface({
  identity,
  entryVersion,
  restoringReload,
  children,
}: {
  readonly identity: ShellPageId | undefined;
  readonly entryVersion: number;
  readonly restoringReload: boolean;
  readonly children: ReactNode;
}) {
  const slide = identity !== undefined;
  const mobileSlide =
    slide &&
    typeof window !== "undefined" &&
    window.matchMedia?.("(max-width: 850px)").matches;
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [startedVersion, setStartedVersion] = useState(entryVersion);
  const [starting, setStarting] = useState(false);
  if (startedVersion !== entryVersion) {
    setStartedVersion(entryVersion);
    setStarting(!mobileSlide);
  }

  const observedEntry = useRef(entryVersion);
  useLayoutEffect(() => {
    if (observedEntry.current === entryVersion) return;
    observedEntry.current = entryVersion;
    const surface = surfaceRef.current;
    if (
      !mobileSlide ||
      entryVersion === 0 ||
      surface === null ||
      surface.querySelector(PAGE_OVERLAY_SELECTOR) !== null ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;

    // Start on the arrival commit. A new surface no longer waits a frame for
    // React to remove the desktop start class and force its layout.
    const animation = surface.animate(
      [{ translate: "0 12px" }, { translate: "none" }],
      {
        duration: 180,
        easing: "cubic-bezier(0.25, 0.25, 0.25, 1)",
        fill: "backwards",
      },
    );
    animation.startTime = performance.now();

    // Cancel the effect itself when a fixed card opens. Overriding translate
    // alone can still leave the running effect as its containing block.
    const overlays = new MutationObserver(() => {
      if (surface.querySelector(PAGE_OVERLAY_SELECTOR) === null) return;
      overlays.disconnect();
      animation.cancel();
    });
    overlays.observe(surface, {
      childList: true,
      subtree: true,
      attributeFilter: ["hidden"],
    });
    animation.addEventListener("finish", () => overlays.disconnect(), {
      once: true,
    });
    return () => {
      overlays.disconnect();
      animation.cancel();
    };
  }, [mobileSlide, entryVersion]);

  useEffect(() => {
    if (!starting) return;
    const frame = window.requestAnimationFrame(() => {
      // Resolve the initial offset before removing it, even if a fast route
      // commit and this callback fall within the same browser paint.
      if (slide) surfaceRef.current?.getBoundingClientRect();
      setStarting(false);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [starting, slide, entryVersion]);
  const entering = entryVersion > 0;
  return (
    <div
      ref={surfaceRef}
      className={[
        "mf-page-surface",
        entering && !slide ? "mf-page-surface-entering" : "",
        starting
          ? slide
            ? "mf-page-surface-slide-start"
            : "mf-page-surface-enter-start"
          : "",
      ]
        .filter((value) => value !== "")
        .join(" ")}
      data-main-page={identity ?? "outside"}
      data-reload-restoring={restoringReload || undefined}
      data-page-transition={entering ? (slide ? "slide" : "enter") : "initial"}
    >
      {children}
    </div>
  );
}

/** Shared feature-independent V2 shell and operator-goal navigation. */
export function AppShell({
  children,
  prepareDestination,
  reloadPresentation = "tab",
}: AppShellProps) {
  const navigate = useNavigate();
  const pageSwitch = useWorkspaceTabSwitch<string>();
  const href = useRouterState({ select: (state) => state.location.href });
  const [reloadEntry, setReloadEntry] = useState<string | null>(() =>
    typeof performance !== "undefined" &&
    (
      performance.getEntriesByType("navigation")[0] as
        PerformanceNavigationTiming | undefined
    )?.type === "reload"
      ? href
      : null,
  );
  if (reloadEntry !== null && reloadEntry !== href) setReloadEntry(null);
  const reload = reloadEntry === href ? reloadPresentation : null;
  const restoringReload =
    useSessionStatus() === "restoring" && reload === "page";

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
  const [menuOpen, setMenuOpen] = useState(false);
  const previousPathname = useRef(pathname);
  if (pageSurfaceState.identity !== pageIdentity) {
    if (menuOpen) setMenuOpen(false);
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
      <div className="mf-shell-content">
        <header className="mf-shell-topbar" hidden={isEntrySurface}>
          <button
            className="mf-menu-toggle"
            type="button"
            aria-expanded={menuOpen}
            aria-controls="primary-navigation"
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? "关闭菜单" : "打开菜单"}
          </button>
          {shellActions}
        </header>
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
          <div className="mf-sidebar-nav-frame">
            <nav
              ref={navigationRef}
              id="primary-navigation"
              className={`mf-primary-nav mf-scroll-native-hidden${menuOpen ? " mf-primary-nav-open" : ""}`}
              aria-label="Primary"
              data-page-pending={pageSwitch.pending !== null || undefined}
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
                    data-page-requested={
                      pageSwitch.pending === item.path ? "" : undefined
                    }
                    onClick={(event) => {
                      if (
                        event.defaultPrevented ||
                        event.button !== 0 ||
                        event.metaKey ||
                        event.ctrlKey ||
                        event.shiftKey ||
                        event.altKey
                      )
                        return;
                      if (active && pageSwitch.pending !== null) {
                        event.preventDefault();
                        setMenuOpen(false);
                        pageSwitch.cancel();
                        return;
                      }
                      const prepare = active
                        ? undefined
                        : prepareDestination?.(item.path);
                      if (prepare === undefined) {
                        setMenuOpen(false);
                        if (pageSwitch.pending !== null) pageSwitch.cancel();
                        return;
                      }
                      event.preventDefault();
                      pageSwitch.switchTo(item.path, prepare.read, () =>
                        navigate({
                          to: item.path as string,
                          search: {},
                          state: () => ({ ...prepare.entryState }),
                        }),
                      );
                    }}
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
        <main
          id="main-content"
          className="mf-shell-main"
          tabIndex={-1}
          onClickCapture={
            reload === "page"
              ? ({ target }) => {
                  // A recovery action starts a normal read after the initial reload.
                  if (
                    target instanceof Element &&
                    target.closest("button, a")
                  ) {
                    setReloadEntry(null);
                  }
                }
              : undefined
          }
        >
          {(pageSwitch.waiting !== null || reload === "page") && (
            <div
              className="mf-shell-page-wait"
              data-reload={pageSwitch.waiting === null || undefined}
            >
              <WorkspaceTabWait />
            </div>
          )}
          <ShellPageSurface
            identity={pageIdentity}
            entryVersion={pageSurfaceState.entryVersion}
            restoringReload={restoringReload}
          >
            {destination !== undefined &&
            destination.id !== "operations" &&
            destination.id !== "account-password" &&
            !isAutomationListSurface(pathname) &&
            !isNotificationSurface &&
            !isRulesSurface &&
            !isExploreSurface &&
            !isSettingsSurface ? (
              <p className="mf-page-context">{destination.label}</p>
            ) : null}
            <WorkspaceReloadContext.Provider value={reload}>
              {children}
            </WorkspaceReloadContext.Provider>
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
