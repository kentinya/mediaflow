import { expect, test, type Page, type Route } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";
import { measureTextCarrier } from "./text-carrier";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

/**
 * Built-artifact proof for the shared V2 sidebar main-page transition
 * (Slice50 RO-4 / V2-UX-012).
 *
 * It drives the real V2 routes, the existing sidebar entries, browser
 * Back/Forward and the existing unsaved-input blocker against the local fake
 * API. No production credentials, media, Storage or provider is involved, and
 * the tokens below are throwaway values.
 */

const VIEWER_TOKEN = "e2e-viewer-token";

interface NavigationFrame {
  readonly at: number;
  readonly mainPage: string | null;
  readonly pageTransition: string | null;
  readonly animationName: string;
  readonly transitionDuration: string;
  readonly startClass: boolean;
  readonly opacity: number;
  readonly content: number | null;
  readonly transform: string;
  readonly slideOffset: number;
  readonly listOffset: number;
  readonly listOpacity: string | null;
  readonly listFrame: boolean;
  readonly pendingRowHeight: number | null;
  readonly listSkeleton: boolean;
  readonly heading: string | null;
  readonly sidebar: string;
  readonly topbar: string;
  readonly overflow: number;
  readonly modal: string | null;
}

/**
 * Slice52 RO-3/TAC-2: every read-waiting marker the nine main pages can
 * present. Under the local fake API these reads are fast, so after the
 * destination has settled not one of them may still be (or have just been)
 * on screen — the proof that a quick read never flashes a waiting state.
 * Failure banners and honest empty states are deliberately not listed.
 */
const WAITING_READ_MARKERS =
  /正在读取(作品列表|筛选选项|语言|资源库信息|媒体库信息|文件|Active 规则|自动化任务|执行记录|配置状态|整理记录|引擎设置|通知定义|投递记录|存储清单)|正在加载(运行清单)|读取运行清单/;

async function connect(page: Page): Promise<void> {
  await page.goto("/");
  await submitSignIn(page, accountForToken(VIEWER_TOKEN));
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
}

async function startNavigationSampler(
  page: Page,
  windowMs = 2_000,
): Promise<void> {
  await page.evaluate((sampleWindowMs) => {
    const samples: Array<{
      at: number;
      mainPage: string | null;
      pageTransition: string | null;
      animationName: string;
      transitionDuration: string;
      startClass: boolean;
      opacity: number;
      content: number | null;
      transform: string;
      slideOffset: number;
      listOffset: number;
      listOpacity: string | null;
      listFrame: boolean;
      pendingRowHeight: number | null;
      listSkeleton: boolean;
      heading: string | null;
      sidebar: string;
      topbar: string;
      overflow: number;
      modal: string | null;
    }> = [];
    const started = performance.now();
    let stopped = false;
    const box = (element: Element | null) => {
      if (!(element instanceof HTMLElement)) return "missing";
      const rect = element.getBoundingClientRect();
      return `${Math.round(rect.x)}:${Math.round(rect.y)}:${Math.round(
        rect.width,
      )}:${Math.round(rect.height)}`;
    };
    const tick = () => {
      const surface = document.querySelector<HTMLElement>("[data-main-page]");
      const style = surface === null ? null : getComputedStyle(surface);
      const modal = document.querySelector<HTMLElement>(".mf-modal-layer");
      const body = document.querySelector<HTMLElement>(
        "[data-main-page] .mf-content-settle, [data-main-page=storage] .mf-workspace-card-list",
      );
      const list = surface?.querySelector(".mf-workspace-list-surface");
      const listStyle = list ? getComputedStyle(list) : null;
      const pendingRegion = surface?.querySelector(
        '.mf-workspace-read-region[data-initial-read="pending"]',
      );
      const pendingStyle = pendingRegion
        ? getComputedStyle(pendingRegion)
        : null;
      samples.push({
        at: performance.now() - started,
        mainPage: surface?.dataset.mainPage ?? null,
        pageTransition: surface?.dataset.pageTransition ?? null,
        animationName: style?.animationName ?? "",
        transitionDuration: style?.transitionDuration ?? "",
        startClass:
          surface?.classList.contains("mf-page-surface-enter-start") ?? false,
        opacity: style === null ? 1 : Number(style.opacity),
        content: body === null ? null : Number(getComputedStyle(body).opacity),
        transform: style?.transform ?? "",
        slideOffset:
          (Number.parseFloat(style?.insetBlockStart ?? "") || 0) +
          (Number.parseFloat(style?.translate.split(" ")[1] ?? "") || 0),
        listOffset: Number.parseFloat(listStyle?.insetBlockStart ?? "") || 0,
        listOpacity: listStyle?.opacity ?? null,
        listFrame:
          !!pendingRegion?.getBoundingClientRect().height &&
          (pendingRegion.hasAttribute("data-inline-wait")
            ? !!pendingRegion.querySelector("thead")?.getBoundingClientRect()
                .height
            : pendingStyle !== null &&
              (pendingStyle.boxShadow !== "none" ||
                pendingStyle.borderTopStyle === "solid") &&
              pendingStyle.backgroundColor !== "rgba(0, 0, 0, 0)" &&
              pendingStyle.animationName === "none"),
        pendingRowHeight:
          (pendingRegion?.hasAttribute("data-inline-wait")
            ? pendingRegion.querySelector(".mf-run-table-pending-space")
            : pendingRegion
          )?.getBoundingClientRect().height ?? null,
        listSkeleton: !!surface?.querySelector(".mf-workspace-read-skeleton"),
        heading:
          surface?.querySelector(".mf-page-header :is(h1, h2)")?.textContent ??
          null,
        sidebar: box(document.querySelector(".mf-shell-sidebar")),
        topbar: box(document.querySelector(".mf-shell-topbar")),
        overflow:
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
        modal:
          modal === null
            ? null
            : `${Math.round(modal.getBoundingClientRect().width)}:${Math.round(
                modal.getBoundingClientRect().height,
              )}`,
      });
      if (!stopped && performance.now() - started < sampleWindowMs) {
        requestAnimationFrame(tick);
      }
    };
    (
      window as unknown as {
        __navigationSampler: {
          samples: typeof samples;
          stop: () => void;
          windowMs: number;
        };
      }
    ).__navigationSampler = {
      samples,
      stop: () => {
        stopped = true;
      },
      windowMs: sampleWindowMs,
    };
    requestAnimationFrame(tick);
  }, windowMs);
}

async function readNavigationSamples(page: Page): Promise<NavigationFrame[]> {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __navigationSampler: { samples: NavigationFrame[] };
        }
      ).__navigationSampler.samples,
  );
}

/**
 * Keep observing until this handoff's sampling window is over instead of
 * ending at the shell's first full-opacity frame, so every later body change
 * is still recorded (B52.2-01).
 */
async function waitForSamplerWindowEnd(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const sampler = (
      window as unknown as {
        __navigationSampler?: {
          samples: Array<{ readonly at: number }>;
          readonly windowMs: number;
        };
      }
    ).__navigationSampler;
    if (sampler === undefined || sampler.samples.length === 0) return false;
    return (
      sampler.samples[sampler.samples.length - 1].at >= sampler.windowMs - 150
    );
  });
}

/** A local read may fade content in once; it must never dim the page. */
function expectBodyPresentationStable(
  frames: readonly NavigationFrame[],
  pageId: string,
): readonly NavigationFrame[] {
  const destinationFrames = frames.filter((frame) => frame.mainPage === pageId);
  expect(destinationFrames.every((frame) => frame.opacity === 1)).toBe(true);
  const bodyFrames = destinationFrames.filter(
    (frame) => frame.content !== null,
  );
  expect(bodyFrames.length).toBeGreaterThan(20);
  let previous = 0;
  for (const frame of bodyFrames) {
    expect(frame.content).not.toBeNull();
    expect(frame.content as number).toBeGreaterThanOrEqual(previous - 0.001);
    previous = frame.content as number;
  }
  const settled = bodyFrames.filter((frame) => frame.slideOffset === 0);
  expect(settled.length).toBeGreaterThan(10);
  expect(settled.at(-1)?.content).toBe(1);
  return bodyFrames;
}

async function stopNavigationSampler(page: Page): Promise<NavigationFrame[]> {
  await page.evaluate(() => {
    (
      window as unknown as { __navigationSampler: { stop: () => void } }
    ).__navigationSampler.stop();
  });
  return readNavigationSamples(page);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
}

async function expectSurfaceSettled(page: Page, pageId: string): Promise<void> {
  const surface = page.locator(`[data-main-page="${pageId}"]`);
  await expect(surface).toHaveCount(1);
  await expect
    .poll(() =>
      surface.evaluate((element) => getComputedStyle(element).opacity),
    )
    .toBe("1");
  await expect
    .poll(() =>
      surface.evaluate(
        (element) =>
          element.classList.contains("mf-page-surface-enter-start") ||
          element.classList.contains("mf-page-surface-slide-start") ||
          (Number.parseFloat(getComputedStyle(element).insetBlockStart) ||
            0) !== 0 ||
          getComputedStyle(element).translate !== "none",
      ),
    )
    .toBe(false);
}

async function openSidebarLink(page: Page, name: string): Promise<void> {
  const menu = page.getByRole("button", { name: "打开菜单", exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name, exact: true }).click();
}

const DESTINATIONS: ReadonlyArray<{
  readonly name: string;
  readonly page: string;
  readonly path: string;
  readonly heading: string;
}> = [
  {
    name: "Files",
    page: "files",
    path: "/resourcelib/files",
    heading: "文件",
  },
  {
    name: "Library",
    page: "library",
    path: "/medialib/files",
    heading: "媒体库",
  },
  {
    name: "Explore",
    page: "home",
    path: "/explore",
    heading: "探索",
  },
  {
    name: "Storage management",
    page: "storage",
    path: "/storage",
    heading: "存储管理",
  },
  {
    name: "Organizing rules",
    page: "rules",
    path: "/rules",
    heading: "整理规则",
  },
  {
    name: "Automation",
    page: "automation",
    path: "/operations/automation",
    heading: "自动化",
  },
  {
    name: "任务中心",
    page: "operations",
    path: "/operations",
    heading: "任务中心",
  },
  {
    name: "Notifications",
    page: "notifications",
    path: "/operations/notifications",
    heading: "通知",
  },
  {
    name: "Configuration",
    page: "settings",
    path: "/configuration",
    heading: "系统设置",
  },
];

function currentPath(page: Page): string {
  return new URL(page.url()).pathname;
}

async function expectDestinationReady(
  page: Page,
  destination: (typeof DESTINATIONS)[number],
): Promise<void> {
  if (destination.page === "home") {
    // Explore has no visible page heading; its labelled workspace region is
    // the stable ready identity now used by connect and sidebar entry tests.
    await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
    return;
  }
  await expect(
    page
      .getByRole("heading", { name: destination.heading, exact: true })
      .first(),
  ).toBeVisible();
}

const WORKSPACE_HEADER_READS: Readonly<Record<string, string>> = {
  storage: "/api/operations/storage-management/inventory",
  rules: "/api/operations/rules/recognition-configurations",
  automation: "/api/operations/automation/task-definitions",
  operations: "/api/operations/runs",
  notifications: "/api/operations/notifications/webhooks",
};

/** One fully opaque, upward-only slide with the title already on screen. */
function expectWorkspaceSlide(
  frames: readonly NavigationFrame[],
  heading?: string,
) {
  if (heading !== undefined) expect(frames[0]?.heading).toBe(heading);
  expect(
    frames.every(
      (frame) =>
        (heading === undefined || frame.heading === heading) &&
        frame.opacity === 1 &&
        !frame.startClass &&
        frame.transform === "none",
    ),
  ).toBe(true);
  const offsets = frames.map((frame) => frame.slideOffset);
  expect(Math.max(...offsets)).toBeGreaterThanOrEqual(14);
  expect(Math.max(...offsets)).toBeLessThanOrEqual(16);
  const movingFrames = frames.filter(
    ({ slideOffset }) => slideOffset > 0 && slideOffset < 14,
  );
  expect(movingFrames.length).toBeGreaterThan(0);
  expect(
    new Set(movingFrames.map((frame) => frame.transitionDuration)),
  ).toEqual(new Set(["0.28s"]));
  expect(offsets.at(-1)).toBe(0);
  expect(
    offsets.every(
      (offset, index) => index === 0 || offset <= offsets[index - 1],
    ),
  ).toBe(true);
}

async function expectListReady(region: ReturnType<Page["locator"]>) {
  await expect(region.locator(".mf-workspace-list-surface")).toBeVisible();
  await expect(region.locator(".mf-workspace-read-skeleton")).toHaveCount(0);
}

function expectNoListSlide(frames: readonly NavigationFrame[]) {
  expect(frames.every((frame) => frame.listOffset === 0)).toBe(true);
}

// Keep classic scrollbars available so a transient shell gutter is measurable.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

test("a long Task Center does not briefly narrow the shell during entry", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1026, height: 731 });
  await page.route(
    (url) => url.pathname === "/api/operations/runs",
    async (route) => {
      const response = await route.fetch();
      const inventory = await response.json();
      const fixture = inventory.items[0];
      expect(fixture).toBeDefined();
      await route.fulfill({
        response,
        json: {
          ...inventory,
          items: Array.from({ length: 20 }, (_, index) => ({
            ...fixture,
            run_id: `task-entry-${index}`,
          })),
          total: 20,
          next_cursor: null,
          previous_cursor: null,
          truncated: false,
        },
      });
    },
  );
  await connect(page);
  await openSidebarLink(page, "Automation");
  await expect(page.getByRole("table", { name: "自动化任务" })).toBeVisible();
  await expectSurfaceSettled(page, "automation");
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(
    731,
  );

  await startNavigationSampler(page);
  await openSidebarLink(page, "任务中心");
  const table = page.getByRole("table", { name: "运行清单" });
  await expect(table.locator("tbody tr")).toHaveCount(20);
  await expectSurfaceSettled(page, "operations");
  const frames = await stopNavigationSampler(page);
  expectWorkspaceSlide(
    frames.filter((frame) => frame.mainPage === "operations"),
    "任务中心",
  );
  expect(new Set(frames.map((frame) => frame.topbar)).size).toBe(1);
  expect(frames.every((frame) => frame.overflow === 0)).toBe(true);

  const outerShell = page.locator(".mf-shell");
  await expect(outerShell).toHaveCSS("overflow-y", "clip");
  await page.mouse.move(700, 500);
  await page.mouse.wheel(0, 400);
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(0);
  await expect
    .poll(() => outerShell.evaluate((element) => element.scrollTop))
    .toBe(0);
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
  { width: 390, height: 844, reducedMotion: true },
]) {
  test(`the password page arrives smoothly at ${viewport.width}px${viewport.reducedMotion ? " with reduced motion" : ""}`, async ({
    page,
  }) => {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    if (viewport.reducedMotion)
      await page.emulateMedia({ reducedMotion: "reduce" });
    await connect(page);
    await page.getByRole("button", { name: "账号菜单" }).click();
    await startNavigationSampler(page);
    await page.getByRole("menuitem", { name: "修改密码" }).click();
    await expect(page).toHaveURL(/\/account\/password$/);
    await expect(page.getByRole("heading", { name: "修改密码" })).toBeVisible();
    await expectSurfaceSettled(page, "account-password");
    await expect
      .poll(async () =>
        (await readNavigationSamples(page)).some(
          (frame) =>
            frame.mainPage === "account-password" && frame.slideOffset === 0,
        ),
      )
      .toBe(true);

    const frames = (await stopNavigationSampler(page)).filter(
      (frame) => frame.mainPage === "account-password",
    );
    expect(frames.every((frame) => frame.opacity === 1)).toBe(true);
    expect(new Set(frames.map((frame) => frame.topbar)).size).toBe(1);
    const offsets = frames.map((frame) => frame.slideOffset);
    if (viewport.reducedMotion) {
      expect(offsets.every((offset) => offset === 0)).toBe(true);
    } else {
      expect(offsets.some((offset) => offset > 0)).toBe(true);
      expect(
        offsets.every(
          (offset, index) => index === 0 || offset <= offsets[index - 1],
        ),
      ).toBe(true);
    }
    await expect(page.getByLabel("当前密码")).toBeEditable();
  });
}

test("all nine sidebar destinations keep the shell stable through their page handoff", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1536, height: 1024 });
  await connect(page);
  // The routed wrapper must persist across main-page changes. Keying it by
  // destination identity remounted AuthBoundary and the Outlet during the
  // navigation handoff, which let the previous page's mount effects write into
  // the arrived URL. Mark the current wrapper and require it to survive every
  // sidebar change below.
  await page.evaluate(() => {
    document
      .querySelector("[data-main-page]")
      ?.setAttribute("data-transition-probe", "persistent");
  });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/") &&
      request.method() !== "GET" &&
      request.method() !== "HEAD"
    ) {
      writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });

  for (const destination of DESTINATIONS) {
    await startNavigationSampler(page);
    await openSidebarLink(page, destination.name);
    await expect.poll(() => currentPath(page)).toBe(destination.path);
    await expectDestinationReady(page, destination);
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page).toHaveTitle(`${destination.heading} | MediaFlow`);
    const mainHeadings = page
      .getByRole("main")
      .getByRole("heading", { level: 1 });
    await expect(mainHeadings).toHaveCount(destination.page === "home" ? 0 : 1);
    if (destination.page !== "home") {
      await expect(mainHeadings).toHaveText(destination.heading);
    }
    const surface = page.locator(`[data-main-page="${destination.page}"]`);
    await expect(surface).toHaveCount(1);
    await expect(surface).toHaveAttribute("data-page-transition", "slide");
    await expect(surface).toHaveAttribute(
      "data-transition-probe",
      "persistent",
    );
    await expect(
      page.getByRole("navigation", { name: "Primary" }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
    // Let the destination's own read land and the shared entry finish, judged
    // as behavior: the surface must end fully settled, the shell geometry may
    // never move mid-flight, and — because the fake API is fast — no waiting
    // marker of this page may be present once the content is ready. Fixed
    // sampling deadlines and specific CSS values are not used to pass the
    // handoff.
    await expectSurfaceSettled(page, destination.page);
    await expect(page.getByText(WAITING_READ_MARKERS)).toHaveCount(0);
    const samples = await stopNavigationSampler(page);
    const entered = samples.filter(
      (sample) =>
        sample.mainPage === destination.page &&
        sample.pageTransition === "slide",
    );
    expect(entered.length).toBeGreaterThan(2);
    expect(entered.at(-1)?.opacity).toBe(1);
    expect(entered.at(-1)?.startClass).toBe(false);
    expect(
      entered.every(
        (frame) => frame.slideOffset === 0 || frame.listOffset === 0,
      ),
    ).toBe(true);
    expectWorkspaceSlide(
      entered,
      destination.page in WORKSPACE_HEADER_READS
        ? destination.heading
        : undefined,
    );
    expect(
      Math.max(...entered.map((sample) => sample.overflow)),
    ).toBeLessThanOrEqual(1);
    // The sidebar and the topbar are outside the routed surface: neither may
    // change box geometry during any of the nine handoffs.
    expect(new Set(entered.map((sample) => sample.sidebar)).size).toBe(1);
    expect(new Set(entered.map((sample) => sample.topbar)).size).toBe(1);
    expect(page.locator("[data-main-page]")).toHaveCount(1);
    if (destination.page === "files") {
      await page.screenshot({
        path: testInfo.outputPath("main-page-transition-1536.png"),
      });
    }
  }

  // Rapid A→B→C keeps only the page that actually arrived; the finished
  // animations of rejected intermediate pages cannot cover it.
  await openSidebarLink(page, "Explore");
  await openSidebarLink(page, "Files");
  await openSidebarLink(page, "Library");
  await expect.poll(() => currentPath(page)).toBe("/medialib/files");
  await expect(
    page.getByRole("heading", { name: "媒体库", exact: true }),
  ).toBeVisible();
  await expect(page.locator("[data-main-page]")).toHaveCount(1);
  await expect(page.locator('[data-main-page="library"]')).toHaveCount(1);
  await expect(
    page.getByRole("heading", { name: "文件", exact: true }),
  ).toHaveCount(0);
  // This library revisit runs on valid cache: content is present with no
  // waiting marker, proving a cached re-entry never flashes a skeleton.
  await expect(page.getByText(WAITING_READ_MARKERS)).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  // Browser Back/Forward follows the same main-page identity.
  await page.goBack();
  await expect.poll(() => currentPath(page)).toBe("/resourcelib/files");
  await expect(page.locator('[data-main-page="files"]')).toHaveCount(1);
  await page.goForward();
  await expect.poll(() => currentPath(page)).toBe("/medialib/files");
  await expect(page.locator('[data-main-page="library"]')).toHaveCount(1);

  // Narrow layout keeps the same stable shell and one transition per change.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const destination of [
    DESTINATIONS[0],
    DESTINATIONS[1],
    DESTINATIONS[6],
    DESTINATIONS[8],
  ]) {
    await openSidebarLink(page, destination.name);
    await expect.poll(() => currentPath(page)).toBe(destination.path);
    await expectDestinationReady(page, destination);
    await page.waitForTimeout(120);
    await expect(
      page.locator(`[data-main-page="${destination.page}"]`),
    ).toHaveCount(1);
    await expectNoHorizontalOverflow(page);
    await expect(
      page.getByRole("button", { name: "打开菜单", exact: true }),
    ).toBeVisible();
  }
  await page.screenshot({
    path: testInfo.outputPath("main-page-transition-390.png"),
  });

  // Pure navigation and the transitions above never submitted a command.
  expect(writes).toEqual([]);
});

test("the five workspace lists paint content without a blank frame on every sidebar arrival", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await connect(page);
  const workspaces = DESTINATIONS.filter(
    (destination) => destination.page in WORKSPACE_HEADER_READS,
  );
  for (const turn of [1, 2]) {
    for (const destination of workspaces) {
      await startNavigationSampler(page);
      await openSidebarLink(page, destination.name);
      await expectSurfaceSettled(page, destination.page);
      const region = page
        .locator(
          `[data-main-page="${destination.page}"] .mf-workspace-read-region`,
        )
        .first();
      await expectListReady(region);
      const frames = (await stopNavigationSampler(page)).filter(
        (frame) => frame.mainPage === destination.page,
      );
      const label = `${destination.heading} arrival ${turn}`;
      expect(frames.length, label).toBeGreaterThan(2);
      expect(
        frames.filter(
          (frame) =>
            frame.listOpacity === null || frame.pendingRowHeight !== null,
        ),
        label,
      ).toEqual([]);
      expect(
        frames.every((frame) => !frame.listSkeleton),
        label,
      ).toBe(true);
      expectNoListSlide(frames);
      await expect(region.getByText(WAITING_READ_MARKERS)).toHaveCount(0);
    }
  }
});

for (const destination of DESTINATIONS.filter(
  (entry) => entry.page in WORKSPACE_HEADER_READS,
)) {
  test(`${destination.heading} keeps the old page until a slow sidebar read settles`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1536, height: 1024 });
    await connect(page);
    let releaseRead!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const path = WORKSPACE_HEADER_READS[destination.page];
    let reads = 0;
    await page.route(
      (url) => url.pathname === path,
      async (route) => {
        reads += 1;
        await held;
        await route.continue();
      },
    );
    await startNavigationSampler(page);
    try {
      await openSidebarLink(page, destination.name);
      const link = page.getByRole("link", {
        name: destination.name,
        exact: true,
      });
      const progress = page.locator(
        ".mf-shell-page-wait .mf-workspace-tab-wait",
      );
      await expect(link).toHaveAttribute("data-page-requested", "");
      await expect(link).not.toHaveAttribute("aria-current", "page");
      await expect(page.locator('[data-main-page="home"]')).toBeVisible();
      await expect(progress).toBeVisible();
      await expect(link.getByRole("status")).toHaveCount(0);
      releaseRead();
      await expectDestinationReady(page, destination);
      const surface = page.locator(`[data-main-page="${destination.page}"]`);
      await expectListReady(
        surface.locator(".mf-workspace-read-region").first(),
      );
      await expect(progress).toHaveCount(0);
      expect(reads).toBe(1);
      await expect(link).toHaveAttribute("aria-current", "page");
      const frames = (await stopNavigationSampler(page)).filter(
        (frame) => frame.mainPage === destination.page,
      );
      expect(frames.length).toBeGreaterThan(0);
      expect(
        frames.every(
          (frame) =>
            frame.listOpacity !== null &&
            !frame.listSkeleton &&
            frame.pendingRowHeight === null,
        ),
      ).toBe(true);
    } finally {
      releaseRead();
    }
  });
}

for (const [destination, slow] of [
  [DESTINATIONS.find(({ page }) => page === "rules")!, false],
  [DESTINATIONS.find(({ page }) => page === "automation")!, true],
] as const) {
  test(`mobile menu closes with ${destination.heading} on a ${slow ? "slow" : "fast"} read`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await connect(page);
    const menu = page.locator(".mf-menu-toggle");
    const progress = page.locator(".mf-shell-page-wait .mf-workspace-tab-wait");
    await page.route(
      (url) => url.pathname === WORKSPACE_HEADER_READS[destination.page],
      async (route) => {
        await new Promise((resolve) => setTimeout(resolve, slow ? 650 : 65));
        await route.continue();
      },
      { times: 1 },
    );
    await menu.click();
    await page.locator("#main-content").evaluate((main) => {
      const toggle = document.querySelector(".mf-menu-toggle")!;
      const observe = () => {
        const oldPage = main.querySelector('[data-main-page="home"]');
        if (
          oldPage &&
          toggle.getAttribute("aria-expanded") === "false" &&
          !main.hasAttribute("data-exposed-old-page")
        ) {
          main.setAttribute("data-exposed-old-page", "");
        }
        if (
          main.querySelector(".mf-shell-page-wait") &&
          !main.hasAttribute("data-painted-sidebar-wait")
        ) {
          main.setAttribute("data-painted-sidebar-wait", "");
        }
      };
      new MutationObserver(observe).observe(main.parentElement!, {
        attributes: true,
        childList: true,
        subtree: true,
      });
    });
    await page
      .getByRole("link", { name: destination.name, exact: true })
      .click();
    if (slow) {
      await expect(progress).toBeVisible();
      await expect(menu).toHaveAttribute("aria-expanded", "true");
      const bar = (await progress.boundingBox())!;
      const nav = (await page
        .getByRole("navigation", { name: "Primary" })
        .boundingBox())!;
      expect(bar.y).toBe(nav.y);
    }
    const surface = page.locator(`[data-main-page="${destination.page}"]`);
    await expectListReady(surface.locator(".mf-workspace-read-region").first());
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(progress).toHaveCount(0);
    await expect(
      page.locator("#main-content[data-exposed-old-page]"),
    ).toHaveCount(0);
    await expect(
      page.locator("#main-content[data-painted-sidebar-wait]"),
    ).toHaveCount(slow ? 1 : 0);
  });
}

test.describe("touch menu motion", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("touch highlights Automation once while Rules still owns the current page", async ({
    page,
  }) => {
    await connect(page);
    await openSidebarLink(page, "Organizing rules");
    await expectListReady(
      page.locator('[data-main-page="rules"] .mf-workspace-read-region'),
    );
    const menu = page.locator(".mf-menu-toggle");
    await expect(menu).toHaveCSS(
      "-webkit-tap-highlight-color",
      "rgba(0, 0, 0, 0)",
    );
    await menu.tap();
    const rules = page.getByRole("link", {
      name: "Organizing rules",
      exact: true,
    });
    const automation = page.getByRole("link", {
      name: "Automation",
      exact: true,
    });
    await expect(automation).toHaveCSS(
      "-webkit-tap-highlight-color",
      "rgba(0, 0, 0, 0)",
    );
    const style = (link: ReturnType<Page["locator"]>) =>
      link.evaluate((element) => {
        const { backgroundColor, color, boxShadow } = getComputedStyle(element);
        return { backgroundColor, color, boxShadow };
      });
    const selected = await style(rules);
    const idle = await style(automation);
    expect(selected).not.toEqual(idle);

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname === WORKSPACE_HEADER_READS.automation,
      async (route) => {
        await held;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await automation.tap();
      await expect(automation).toHaveAttribute("data-page-requested", "");
      expect(await style(automation)).toEqual(selected);
      expect(await style(rules)).toEqual(idle);
      await expect(rules).toHaveAttribute("aria-current", "page");
      await expect(automation).not.toHaveAttribute("aria-current", "page");
      await expect(
        page.locator(".mf-shell-page-wait .mf-workspace-tab-wait"),
      ).toBeVisible();
      await expect(menu).toHaveAttribute("aria-expanded", "true");
      expect(await style(automation)).toEqual(selected);

      release();
      await expectListReady(
        page.locator('[data-main-page="automation"] .mf-workspace-read-region'),
      );
      await expect(menu).toHaveAttribute("aria-expanded", "false");
      await menu.tap();
      await expect(automation).toHaveAttribute("aria-current", "page");
      await expect(automation).not.toHaveAttribute("data-page-requested", "");
      expect(await style(automation)).toEqual(selected);
      expect(await style(rules)).toEqual(idle);
    } finally {
      release();
    }
  });

  test("four mobile workspaces keep their slide and start it with the arriving page", async ({
    page,
  }) => {
    await connect(page);
    for (const destination of DESTINATIONS.filter(({ page }) =>
      ["notifications", "automation", "rules", "operations"].includes(page),
    )) {
      await startNavigationSampler(page);
      await openSidebarLink(page, destination.name);
      const surface = page.locator(`[data-main-page="${destination.page}"]`);
      await expectListReady(
        surface.locator(".mf-workspace-read-region").first(),
      );
      await expectSurfaceSettled(page, destination.page);
      const frames = (await stopNavigationSampler(page)).filter(
        ({ mainPage }) => mainPage === destination.page,
      );
      const offsets = frames.map(({ slideOffset }) => slideOffset);
      expect(Math.max(...offsets), destination.heading).toBeGreaterThan(0);
      expect(offsets.at(-1), destination.heading).toBe(0);
      expect(
        frames.every(
          ({ opacity, transitionDuration }) =>
            opacity === 1 && transitionDuration === "0s",
        ),
      ).toBe(true);
      await expect(page.locator(".mf-menu-toggle")).toHaveAttribute(
        "aria-expanded",
        "false",
      );
    }
  });
});

test("a prepared Rules read failure opens the target recovery without replaying", async ({
  page,
}) => {
  await connect(page);
  let failures = 0;
  await page.route(
    (url) => url.pathname === WORKSPACE_HEADER_READS.rules,
    (route) => {
      failures += 1;
      return route.fulfill({
        status: 503,
        json: { error: { code: "service_unavailable" } },
      });
    },
    { times: 1 },
  );
  await openSidebarLink(page, "Organizing rules");
  const surface = page.locator('[data-main-page="rules"]');
  await expect(surface.getByText("暂时无法读取识别配置清单。")).toBeVisible();
  await expect(surface.locator(".mf-workspace-list-surface")).toHaveCount(0);
  expect(failures).toBe(1);
  await surface.getByRole("button", { name: "重新读取", exact: true }).click();
  await expectListReady(surface.locator(".mf-workspace-read-region"));
});

test("a later sidebar choice cancels a prepared arrival", async ({ page }) => {
  await connect(page);
  const isRuns = (url: URL) => url.pathname === "/api/operations/runs";
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    isRuns,
    async (route) => {
      await held;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await openSidebarLink(page, "任务中心");
    const progress = page.locator(".mf-shell-page-wait .mf-workspace-tab-wait");
    await expect(progress).toBeVisible();
    await openSidebarLink(page, "Organizing rules");
    await expect(
      page.locator('[data-main-page="rules"] .mf-workspace-list-surface'),
    ).toBeVisible();
    const late = page.waitForResponse((response) =>
      isRuns(new URL(response.url())),
    );
    release();
    await (await late).finished();
    await expect(page).toHaveURL(/\/rules$/);
    await expect(progress).toHaveCount(0);
  } finally {
    release();
  }
});

for (const width of [1440, 390]) {
  test(`storage default reload at ${width}px reveals the workspace together`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await connect(page);
    await openSidebarLink(page, "Storage management");
    const list = page.locator(
      "[data-main-page=storage] .mf-workspace-read-region",
    );
    await expectListReady(list);

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname === WORKSPACE_HEADER_READS.storage,
      async (route) => {
        await held;
        const response = await route.fetch();
        const inventory = await response.json();
        await route.fulfill({
          response,
          json: {
            ...inventory,
            items: inventory.items.slice(0, 1),
            total: 1,
            matched: 1,
            returned: 1,
            truncated: false,
            hasMore: false,
            nextAfter: null,
          },
        });
      },
    );
    try {
      await page.reload();
      await expect(list).toHaveAttribute("data-initial-read", "pending");
      const progress = page.locator(
        ".mf-shell-page-wait .mf-workspace-tab-wait",
      );
      await expect(progress).toBeVisible();
      await expect(progress).toHaveCSS("height", "2px");
      await expect(
        list.locator(".mf-workspace-tab-wait, .mf-workspace-read-skeleton"),
      ).toHaveCount(0);
      const heading = page
        .locator('[data-main-page="storage"] h1, [data-main-page="storage"] h2')
        .first();
      await expect(heading).toBeHidden();
      const originalFrame = await list.elementHandle();
      const pendingBox = await list.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      });
      expect(pendingBox.height).toBe(width > 680 ? 49 : 45);
      release();
      const ready = list.locator(".mf-workspace-card-list");
      await expect(ready.locator(".mf-workspace-card-row")).toHaveCount(1);
      await expectListReady(list);
      await expect(heading).toBeVisible();
      await expect(progress).toBeHidden();
      expect(
        await list.evaluate(
          (node, original) => node === original,
          originalFrame,
        ),
      ).toBe(true);
      const readyBox = (await list.boundingBox())!;
      expect(readyBox).toMatchObject({
        x: pendingBox.x,
        y: pendingBox.y,
        width: pendingBox.width,
      });
      if (width > 680) {
        expect(readyBox.height).toBe(pendingBox.height);
      } else {
        // Narrow actions can wrap under the identity; a real row can grow.
        expect(readyBox.height).toBeGreaterThanOrEqual(pendingBox.height);
      }
      await expectNoHorizontalOverflow(page);
    } finally {
      release();
    }
  });
}

for (const destination of DESTINATIONS.filter(
  (entry) => entry.page !== "storage" && entry.page in WORKSPACE_HEADER_READS,
)) {
  test(`${destination.heading} default reload reveals the workspace with its first read`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await connect(page);
    await openSidebarLink(page, destination.name);
    const surface = page.locator(`[data-main-page="${destination.page}"]`);
    const region = surface.locator(".mf-workspace-read-region").first();
    const heading = surface
      .locator("h1, h2")
      .filter({ hasText: destination.heading })
      .first();
    const progress = page.locator(".mf-shell-page-wait .mf-workspace-tab-wait");
    await expectListReady(region);
    const firstRead = (url: URL) =>
      url.pathname === WORKSPACE_HEADER_READS[destination.page];
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      firstRead,
      async (route) => {
        await held;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.reload();
      await expect(region).toHaveAttribute("data-initial-read", "pending");
      await expect(heading).toBeHidden();
      await expect(progress).toBeVisible();
      await expect(
        region.locator(".mf-workspace-read-skeleton, .mf-workspace-tab-wait"),
      ).toHaveCount(0);
      expect(
        await progress.evaluate(
          (bar) => getComputedStyle(bar, "::before").animationName,
        ),
      ).toBe("none");
      release();
      await expectListReady(region);
      await expect(heading).toBeVisible();
      await expect(progress).toBeHidden();

      await page.addInitScript((workspace) => {
        function sample() {
          const target = document.querySelector(
            `[data-main-page="${workspace}"]`,
          );
          const title = target?.querySelector("h1, h2");
          if (
            title &&
            getComputedStyle(title).visibility === "visible" &&
            target?.querySelector('[data-initial-read="pending"]')
          ) {
            document.documentElement.setAttribute(
              "data-early-reload-title",
              "",
            );
          }
          if (
            Array.from(
              document.querySelectorAll(
                ".mf-workspace-tab-wait, .mf-workspace-read-skeleton",
              ),
            ).some(
              (wait) =>
                wait.getBoundingClientRect().height > 0 &&
                getComputedStyle(wait).visibility === "visible",
            )
          ) {
            document.documentElement.setAttribute("data-reload-wait-flash", "");
          }
          requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      }, destination.page);
      await page.reload();
      await expectListReady(region);
      await expect(
        page.locator(
          "html[data-early-reload-title], html[data-reload-wait-flash]",
        ),
      ).toHaveCount(0);
    } finally {
      release();
    }
  });
}

for (const entry of [
  {
    path: "/rules?section=metadataPolicies",
    page: "rules",
    api: "/api/operations/rules/inventory",
    tab: "元数据策略",
  },
  {
    path: "/operations/automation?tab=records",
    page: "automation",
    api: "/api/operations/automation/records",
    tab: "执行记录",
    emptyTitle: "还没有执行记录",
  },
  {
    path: "/operations?view=attention",
    page: "operations",
    api: "/api/operations/problem-items",
    tab: "需要处理",
    emptyTitle: "当前没有问题文件",
  },
  {
    path: "/operations/notifications/deliveries",
    page: "notifications",
    api: "/api/notifications",
    tab: "投递记录",
  },
]) {
  test(`${entry.tab} business tab reload keeps its header while the list waits`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await connect(page);
    if (entry.page === "operations") {
      await page.route(
        (url) => url.pathname === entry.api,
        (route) =>
          route.fulfill({
            json: {
              problem: null,
              limit: 20,
              items: [],
              total: 0,
              problem_file_total: 0,
              task_total: 0,
              problem_file_counts: {
                recognition: 0,
                metadata: 0,
                classification: 0,
                conflict: 0,
              },
              from: null,
              to: null,
              truncated: false,
              previous_cursor: null,
              next_cursor: null,
              sideEffects: "none",
            },
          }),
      );
    }
    await page.goto(entry.path);
    const surface = page.locator(`[data-main-page="${entry.page}"]`);
    const region = surface.locator(".mf-workspace-read-region").first();
    const current = surface
      .locator('[aria-current="page"]')
      .filter({ hasText: entry.tab });
    const result = entry.emptyTitle
      ? region.getByRole("heading", { name: entry.emptyTitle, exact: true })
      : region.locator(".mf-workspace-list-surface");
    await expect(result).toBeVisible();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname === entry.api,
      async (route) => {
        await held;
        await route.fallback();
      },
      { times: 1 },
    );
    try {
      await page.reload();
      await expect(region).toHaveAttribute("data-initial-read", "pending");
      await expect(current).toBeVisible();
      const progress = region.locator(".mf-workspace-tab-wait");
      await expect(progress).toBeVisible();
      await expect(surface.locator(".mf-workspace-read-skeleton")).toHaveCount(
        0,
      );
      await expect(page.locator(".mf-shell-page-wait")).toBeHidden();
      release();
      await expect(result).toBeVisible();
      await expect(progress).toHaveCount(0);
      await expect(current).toBeVisible();
    } finally {
      release();
    }
  });
}

for (const section of [
  {
    workspace: "Automation",
    tab: "执行记录",
    role: "button",
    path: "/api/operations/automation/records",
  },
  {
    workspace: "Notifications",
    tab: "投递记录",
    role: "link",
    path: "/api/notifications",
  },
] as const) {
  test(`${section.tab} keeps the workspace tabs while only the list waits`, async ({
    page,
  }) => {
    if (section.workspace === "Automation") {
      await page.setViewportSize({ width: 320, height: 900 });
    }
    await connect(page);
    await openSidebarLink(page, section.workspace);
    const pageId = section.workspace.toLowerCase();
    await expectSurfaceSettled(page, pageId);
    await startNavigationSampler(page);
    let targetReads = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === section.path) targetReads += 1;
    });
    const started = page.waitForRequest(
      (request) => new URL(request.url()).pathname === section.path,
    );
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname === section.path,
      async (route) => {
        await held;
        if (section.workspace === "Automation") {
          await route.fulfill({
            contentType: "application/json",
            body: readFileSync(
              new URL(
                "../fixtures/automation-records-prestart.json",
                import.meta.url,
              ),
            ),
          });
        } else {
          await route.continue();
        }
      },
    );
    const tab = page.getByRole(section.role, {
      name: section.tab,
      exact: true,
    });
    await tab.hover();
    const idleBackground = await tab.evaluate(
      (button) => getComputedStyle(button).backgroundColor,
    );
    try {
      await page
        .getByRole(section.role, { name: section.tab, exact: true })
        .click();
      await started;
      const activeTab = page.getByRole(section.role, {
        name: section.tab,
        exact: true,
      });
      const list = page.locator(".mf-workspace-read-region");
      await expect(activeTab).toHaveCSS("background-color", idleBackground);
      await expect(activeTab).not.toHaveAttribute("aria-current", "page");
      if (section.workspace === "Automation") {
        const definitions = page.getByRole("button", {
          name: "任务列表",
          exact: true,
        });
        await expect(definitions).toHaveAttribute("aria-current", "page");
        const progress = list.locator(".mf-workspace-tab-wait");
        await expect(progress).toBeVisible();
        await expect(progress).toHaveText("读取中");
        await expect(progress).toHaveCSS("position", "absolute");
        await expect(progress).toHaveCSS("pointer-events", "none");
        await expect(progress).toHaveCSS("height", "2px");
        await expect(activeTab.getByRole("status")).toHaveCount(0);
        await expect(
          list.getByRole("table", { name: "自动化任务" }),
        ).toBeVisible();
        await expect(list.locator(".mf-workspace-read-skeleton")).toHaveCount(
          0,
        );
        release();
        await expect(activeTab).toHaveAttribute("aria-current", "page");
        await expect(
          list.getByRole("table", { name: "自动化执行记录" }),
        ).toBeVisible();
        await expect(activeTab.getByRole("status")).toHaveCount(0);
        await expect(list.locator(".mf-workspace-tab-wait")).toHaveCount(0);
        await expect(list.getByText(/共 .* 条执行记录/)).toHaveCount(0);
      } else {
        const webhooks = page.getByRole("link", {
          name: "Webhook",
          exact: true,
        });
        await expect(webhooks).toHaveAttribute("aria-current", "page");
        await expect(list.locator(".mf-workspace-tab-wait")).toBeVisible();
        await expect(activeTab.getByRole("status")).toHaveCount(0);
        await expect(
          list.getByRole("list", { name: "Webhook 清单" }),
        ).toBeVisible();
        await expect(list.locator(".mf-workspace-read-skeleton")).toHaveCount(
          0,
        );
        release();
        await expect(activeTab).toHaveAttribute("aria-current", "page");
        await expectListReady(list);
        expect(targetReads).toBe(1);
        await expect(list.locator(".mf-workspace-tab-wait")).toHaveCount(0);
        await expect(activeTab.getByRole("status")).toHaveCount(0);
      }
      const frames = (await stopNavigationSampler(page)).filter(
        (frame) => frame.mainPage === pageId,
      );
      expectNoListSlide(frames);
      expect(frames.every((frame) => frame.slideOffset === 0)).toBe(true);
    } finally {
      release();
    }
  });
}

test("Notifications switches cold lists without an empty frame in either direction", async ({
  page,
}) => {
  await connect(page);
  await page.goto("/operations/notifications/deliveries");
  const tabs = page.getByRole("navigation", { name: "通知分区" });
  const definitions = tabs.getByRole("link", { name: "Webhook", exact: true });
  const deliveries = tabs.getByRole("link", { name: "投递记录", exact: true });
  await expect(page.locator(".mf-notification-cards")).toBeVisible();

  for (const [target, path] of [
    [definitions, "/api/operations/notifications/webhooks"],
    [deliveries, "/api/notifications"],
  ] as const) {
    let reads = 0;
    const match = (url: URL) => url.pathname === path;
    await page.route(match, async (route) => {
      reads += 1;
      await new Promise((resolve) => setTimeout(resolve, 80));
      await route.continue();
    });
    await page.evaluate(() => {
      const currentTab = () =>
        document
          .querySelector(
            '[role="navigation"][aria-label="通知分区"] [aria-current="page"]',
          )
          ?.getAttribute("aria-label");
      const from = currentTab();
      const root = document.documentElement;
      const started = performance.now();
      let stable = true;
      root.removeAttribute("data-tab-handoff-test");
      const sample = () => {
        const current = currentTab();
        const list =
          current === "Webhook"
            ? '[aria-label="Webhook 清单"]'
            : ".mf-notification-cards";
        stable &&= Boolean(current && document.querySelector(list));
        if (current && current !== from) {
          root.setAttribute(
            "data-tab-handoff-test",
            stable ? "atomic" : "flashed",
          );
        } else if (performance.now() - started < 3000) {
          requestAnimationFrame(sample);
        }
      };
      requestAnimationFrame(sample);
    });
    await target.click();
    await expect(target).toHaveAttribute("aria-current", "page");
    await expect(page.locator("html")).toHaveAttribute(
      "data-tab-handoff-test",
      "atomic",
    );
    expect(reads).toBe(1);
    await page.unroute(match);
  }
});

for (const width of [1440, 390]) {
  test(`Automation fast tab handoff has no empty list at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await connect(page);
    await openSidebarLink(page, "Automation");
    const tabs = page.getByRole("navigation", { name: "自动化分区" });
    const records = tabs.getByRole("button", { name: "执行记录", exact: true });
    const definitions = tabs.getByRole("button", {
      name: "任务列表",
      exact: true,
    });
    const list = page.locator(".mf-workspace-read-region");
    await expect(list.getByRole("table", { name: "自动化任务" })).toBeVisible();

    let firstRead = 0;
    await page.route(
      (url) => url.pathname === "/api/operations/automation/records",
      async (route) => {
        firstRead += 1;
        await new Promise((resolve) => setTimeout(resolve, 85));
        await route.fulfill({
          contentType: "application/json",
          body: readFileSync(
            new URL(
              "../fixtures/automation-records-prestart.json",
              import.meta.url,
            ),
          ),
        });
      },
    );

    await page.locator(".mf-automation-workspace").evaluate((workspace) => {
      const target = workspace.querySelector('button[aria-label="执行记录"]')!;
      const idleBackground = getComputedStyle(target).backgroundColor;
      let stable = true;
      const observer = new MutationObserver(() => {
        const tab = workspace.querySelector(
          'nav [aria-current="page"], [role="navigation"] [aria-current="page"]',
        );
        const toRecords = tab?.getAttribute("aria-label") === "执行记录";
        const table = workspace.querySelector(
          ".mf-workspace-read-region table",
        );
        stable &&=
          table?.getAttribute("aria-label") ===
            (toRecords ? "自动化执行记录" : "自动化任务") &&
          !workspace.querySelector(
            ".mf-workspace-tab-wait, .mf-workspace-read-skeleton",
          );
        if (!toRecords) {
          stable &&=
            getComputedStyle(target).backgroundColor === idleBackground;
          return;
        }
        observer.disconnect();
        workspace.setAttribute(
          "data-tab-handoff-test",
          stable ? "atomic" : "flashed",
        );
      });
      observer.observe(workspace, {
        attributes: true,
        childList: true,
        subtree: true,
      });
    });
    await records.click();
    await expect(records).toHaveAttribute("aria-current", "page");
    await expect(
      list.getByRole("table", { name: "自动化执行记录" }),
    ).toBeVisible();
    await expect(page.locator(".mf-automation-workspace")).toHaveAttribute(
      "data-tab-handoff-test",
      "atomic",
    );
    expect(firstRead).toBe(1);
    await definitions.click();
    await expect(list.getByRole("table", { name: "自动化任务" })).toBeVisible();
    await records.click();
    await expect(
      list.getByRole("table", { name: "自动化执行记录" }),
    ).toBeVisible();
    await expect(records.getByRole("status")).toHaveCount(0);
    await expect(list.getByText(/共 .* 条执行记录/)).toHaveCount(0);
  });
}

test("Automation cancels a pending tab when the current tab is reselected", async ({
  page,
}) => {
  await connect(page);
  await openSidebarLink(page, "Automation");
  const tabs = page.getByRole("navigation", { name: "自动化分区" });
  const tasks = tabs.getByRole("button", { name: "任务列表", exact: true });
  const records = tabs.getByRole("button", { name: "执行记录", exact: true });
  const table = page.getByRole("table", { name: "自动化任务", exact: true });
  await expect(table).toBeVisible();
  const isRecords = (url: URL) =>
    url.pathname === "/api/operations/automation/records";
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    isRecords,
    async (route) => {
      await held;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await records.click();
    const progress = page.locator(
      ".mf-workspace-read-region .mf-workspace-tab-wait",
    );
    await expect(progress).toBeVisible();
    await tasks.click();
    await expect(progress).toHaveCount(0);
    const late = page.waitForResponse((response) =>
      isRecords(new URL(response.url())),
    );
    release();
    await (await late).finished();
    await expect(tasks).toHaveAttribute("aria-current", "page");
    await expect(table).toBeVisible();
    await records.click();
    await expect(records).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByText("还没有执行记录", { exact: true }),
    ).toBeVisible();
  } finally {
    release();
  }
});

for (const width of [1536, 390]) {
  test(`a forwarded detail card keeps its viewport overlay at ${width}px while the page enters`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1536, height: 1024 });
    await connect(page);
    await openSidebarLink(page, "任务中心");
    const table = page.getByRole("table", { name: "运行清单" });
    await expect(table).toBeVisible();
    await table.getByRole("button").first().click();
    const detail = page.getByRole("dialog", { name: "运行详情" });
    await expect(detail).toBeVisible();
    await expect(page).toHaveURL(/run=/);
    const operationsSurface = page.locator('[data-main-page="operations"]');
    await expect(operationsSurface).toHaveCount(1);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1024 });

    // The same-page detail is an overlay child, not a new main page.
    await page.goBack();
    await expect(detail).toHaveCount(0);
    await expect(operationsSurface).toHaveCount(1);

    // Go back to the Explore homepage without discarding the forward entries,
    // then use real browser Forward twice. The second Forward re-enters the
    // exact selected-run URL, so the new page surface and its detail card exist
    // in the the same frame; the fixed card/backdrop must not be transformed,
    // clipped or confined by the page-entry transition.
    await page.goBack();
    await expect(page).toHaveURL(/\/explore$/);
    await page.goForward();
    await expect(
      operationsSurface.locator(".mf-workspace-list-surface").first(),
    ).toBeVisible();
    await startNavigationSampler(page);
    await page.goForward();
    await expect(detail).toBeVisible();
    await expect(page).toHaveURL(/run=/);
    await page.waitForTimeout(260);
    const samples = await readNavigationSamples(page);
    const withDetail = samples.filter((sample) => sample.modal !== null);
    expect(withDetail.length).toBeGreaterThan(2);
    expect(
      withDetail.every(
        (sample) => sample.transform === "none" && sample.slideOffset === 0,
      ),
    ).toBe(true);
    expect(withDetail.every((sample) => sample.opacity === 1)).toBe(true);
    expect(
      withDetail.every((sample) => sample.transitionDuration === "0s"),
    ).toBe(true);
    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();
    for (const sample of withDetail) {
      const [width, height] = (sample.modal as string).split(":").map(Number);
      expect(width).toBe(viewport?.width);
      expect(height).toBe(viewport?.height);
    }
    await expect(detail).toBeVisible();
    await detail.getByRole("button", { name: "关闭详情" }).click();
    await expect(detail).toHaveCount(0);
    await page.locator('[data-main-page="operations"]').waitFor();
  });
}

test("[PATCH-20261215-1] idle Back discards automation input while explicit close confirms and keeps the wrapper", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 1024 });
  await connect(page);
  // The routed wrapper must persist across main-page changes. Keying it by
  // destination identity remounted AuthBoundary and the Outlet during the
  // navigation handoff, which let the previous page's mount effects write into
  // the arrived URL. Mark the current wrapper and require it to survive every
  // sidebar change below.
  await page.evaluate(() => {
    document
      .querySelector("[data-main-page]")
      ?.setAttribute("data-transition-probe", "persistent");
  });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/") &&
      request.method() !== "GET" &&
      request.method() !== "HEAD"
    ) {
      writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });

  await openSidebarLink(page, "Automation");
  const automationSurface = page.locator('[data-main-page="automation"]');
  await expect(automationSurface).toHaveCount(1);
  await page
    .getByRole("button", { name: "新建自动化任务", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toBeVisible();
  await page.getByLabel(/任务名称/).fill("未保存的页面切换");
  await expect(automationSurface).toHaveCount(1);

  // Idle browser Back discards the draft directly and returns to the previous
  // page without a close-confirmation card; Forward returns to the list with
  // no card reopened or draft restored.
  await page.goBack();
  await expect.poll(() => currentPath(page)).toBe("/explore");
  await expect(
    page.getByRole("alertdialog", { name: /放弃未保存的修改/ }),
  ).toHaveCount(0);
  await expect(page.locator('[data-main-page="automation"]')).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goForward();
  await expect.poll(() => currentPath(page)).toBe("/operations/automation");
  await expect(
    page.getByRole("heading", { name: "自动化", exact: true, level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Explicit close still asks before discarding the unsaved input, and
  // continuing keeps it in place.
  await page
    .getByRole("button", { name: "新建自动化任务", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toBeVisible();
  await page.getByLabel(/任务名称/).fill("未保存的页面切换");
  await page.getByRole("button", { name: "取消" }).click();
  const choice = page.getByRole("alertdialog", {
    name: /放弃未保存的修改/,
  });
  await expect(choice).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toBeHidden();
  await expect(page.locator("[data-main-page]")).toHaveCount(1);
  await choice.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(page.getByLabel(/任务名称/)).toHaveValue("未保存的页面切换");
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "取消" }).click();
  await expect(choice).toBeVisible();
  await choice.getByRole("button", { name: "放弃并关闭" }).click();
  await expect(page).toHaveURL(/\/operations\/automation$/);
  await expect(
    page.getByRole("heading", { name: "自动化", exact: true, level: 1 }),
  ).toBeVisible();
  await expect(page.locator('[data-main-page="automation"]')).toHaveCount(1);
  await openSidebarLink(page, "Storage management");
  await expect.poll(() => currentPath(page)).toBe("/storage");
  await expect(
    page.getByRole("heading", { name: "存储管理", exact: true }),
  ).toBeVisible();
  await expect(page.locator('[data-main-page="storage"]')).toHaveCount(1);
  await expect(page.locator('[data-main-page="automation"]')).toHaveCount(0);
  // The explicit close/discard flow and the following main-page change keep
  // the same routed wrapper; only its presented identity changes.
  await expect(page.locator('[data-main-page="storage"]')).toHaveAttribute(
    "data-transition-probe",
    "persistent",
  );
  expect(writes).toEqual([]);
});

test("[PATCH-20261215-1] same-page card open and close never replays the main-page entry", async ({
  page,
}) => {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/") &&
      request.method() !== "GET" &&
      request.method() !== "HEAD"
    ) {
      writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });

  await page.setViewportSize({ width: 1536, height: 1024 });
  await connect(page);
  await openSidebarLink(page, "Automation");
  await expect(
    page.getByRole("heading", { name: "自动化", exact: true, level: 1 }),
  ).toBeVisible();
  await expectSurfaceSettled(page, "automation");

  // Desktop: the real creation entry, opened and cancelled twice without any
  // input. The list is the same main page throughout, so no frame after the
  // card's own exit may fade the page again.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await startNavigationSampler(page);
    await page
      .getByRole("button", { name: "新建自动化任务", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "新建自动化任务" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "取消" }).click();
    await expect(
      page.getByRole("heading", { name: "新建自动化任务" }),
    ).toHaveCount(0);
    await page.waitForTimeout(260);
    const samples = await stopNavigationSampler(page);
    const automation = samples.filter(
      (sample) => sample.mainPage === "automation",
    );
    expect(automation.length).toBeGreaterThan(2);
    expect(automation.every((sample) => sample.startClass === false)).toBe(
      true,
    );
    expect(
      automation.every(
        (sample) => sample.opacity === 1 && sample.slideOffset === 0,
      ),
    ).toBe(true);
  }

  const checkPath =
    "/api/operations/storage-management/storage/local-media/check";

  // Narrow: the shared Storage detail card opened from the real inventory.
  // It uses the shared modal layer, so the page surface must keep its stable
  // full-opacity layer before, during and after the card.
  await page.setViewportSize({ width: 390, height: 844 });
  await openSidebarLink(page, "Storage management");
  await expect(
    page.getByRole("heading", { name: "存储管理", exact: true }),
  ).toBeVisible();
  await expectSurfaceSettled(page, "storage");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await startNavigationSampler(page);
    const view = page.getByRole("button", { name: "查看 本地媒体" });
    const check = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === checkPath,
    );
    await view.focus();
    await page.keyboard.press("Enter");
    const detail = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await expect(detail).toBeVisible();
    expect((await check).ok()).toBe(true);
    await detail.getByRole("button", { name: "关闭存储详情" }).click();
    await expect(detail).toHaveCount(0);
    await page.waitForTimeout(260);
    const samples = await stopNavigationSampler(page);
    const storage = samples.filter((sample) => sample.mainPage === "storage");
    expect(storage.length).toBeGreaterThan(2);
    expect(storage.every((sample) => sample.startClass === false)).toBe(true);
    expect(
      storage.every(
        (sample) => sample.opacity === 1 && sample.slideOffset === 0,
      ),
    ).toBe(true);
  }

  // The two explicit Storage Views each run their bounded check.
  // Neither card submits any other command.
  expect(writes).toEqual([`POST ${checkPath}`, `POST ${checkPath}`]);
});

test("authentication continuation, narrow keyboard and reduced motion land on the target page", async ({
  page,
}) => {
  // Unauthenticated deep entry records the exact destination; connecting
  // continues there as one new main page, not as a flash of a parent list.
  await page.goto("/medialib/files?mediaLibraryId=movies");
  await expect(page).toHaveURL(/\/$/);
  await submitSignIn(page, accountForToken(VIEWER_TOKEN));
  await expect(page).toHaveURL(/\/medialib\/files\?mediaLibraryId=movies$/);
  await expect(
    page.getByRole("heading", { name: "媒体库", exact: true }),
  ).toBeVisible();
  await expect(page.locator('[data-main-page="library"]')).toHaveCount(1);

  // Narrow keyboard navigation uses the existing menu and lands directly.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "打开菜单", exact: true }).click();
  const storage = page.getByRole("link", {
    name: "Storage management",
    exact: true,
  });
  await storage.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/storage$/);
  await expect(
    page.getByRole("heading", { name: "存储管理", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "打开菜单" })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  // Reduced motion keeps the target page immediately readable and operable.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "打开菜单", exact: true }).click();
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await expect.poll(() => currentPath(page)).toBe("/medialib/files");
  // The shared transition never leaks the previous page's search into the
  // arrived Library URL; it is the page's own selected-library address.
  await expect(page).toHaveURL(/\/medialib\/files\?mediaLibraryId=movies$/);
  const reducedSurface = page.locator('[data-main-page="library"]');
  await expect(reducedSurface).toHaveCount(1);
  expect(
    await reducedSurface.evaluate((element) => ({
      transitionDuration: getComputedStyle(element).transitionDuration,
      opacity: getComputedStyle(element).opacity,
      transform: getComputedStyle(element).transform,
    })),
  ).toEqual({ transitionDuration: "0s", opacity: "1", transform: "none" });
  await expect(
    page.getByRole("heading", { name: "媒体库", exact: true }),
  ).toBeVisible();
  await startNavigationSampler(page);
  await openSidebarLink(page, "Storage management");
  await expectSurfaceSettled(page, "storage");
  await expect
    .poll(async () =>
      (await readNavigationSamples(page)).some(
        (frame) => frame.mainPage === "storage",
      ),
    )
    .toBe(true);
  const frames = (await stopNavigationSampler(page)).filter(
    (frame) => frame.mainPage === "storage",
  );
  expect(frames.length).toBeGreaterThan(0);
  expect(
    frames.every(
      (frame) =>
        frame.heading === "存储管理" &&
        frame.slideOffset === 0 &&
        frame.opacity === 1 &&
        frame.transitionDuration === "0s",
    ),
  ).toBe(true);
});

test("sidebar handoff keeps the storage and both library bodies steady through fast, cached and slow reads", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 1024 });
  await connect(page);

  const byPage = (pageId: string) => {
    const destination = DESTINATIONS.find((entry) => entry.page === pageId);
    expect(destination).toBeDefined();
    return destination as (typeof DESTINATIONS)[number];
  };

  /**
   * Drive the real sidebar entry and record the whole handoff — the shell
   * surface and the destination body — until this sampling window is over,
   * never only until the first full-opacity frame (B52.2-01).
   */
  const sampleHandoff = async (pageId: string, windowMs: number) => {
    const destination = byPage(pageId);
    await startNavigationSampler(page, windowMs);
    await openSidebarLink(page, destination.name);
    await expect.poll(() => currentPath(page)).toBe(destination.path);
    await expectDestinationReady(page, destination);
    await expectSurfaceSettled(page, pageId);
    await waitForSamplerWindowEnd(page);
    return expectBodyPresentationStable(
      await stopNavigationSampler(page),
      pageId,
    );
  };

  // First visits: every read lands fast, so no waiting marker of these pages
  // may flash while the body of each destination stays steady end to end.
  await sampleHandoff("storage", 1_800);
  await expect(page.getByText(WAITING_READ_MARKERS)).toHaveCount(0);
  await sampleHandoff("files", 1_800);
  await expect(page.getByText(WAITING_READ_MARKERS)).toHaveCount(0);
  await sampleHandoff("library", 1_800);
  await expect(page.getByText(WAITING_READ_MARKERS)).toHaveCount(0);

  // Cached returns: back through Explore so each revisit lands on valid
  // cache — the body is present without any waiting marker or page fade.
  await openSidebarLink(page, "Explore");
  await expect.poll(() => currentPath(page)).toBe("/explore");
  await sampleHandoff("storage", 1_800);
  await expect(page.getByText(WAITING_READ_MARKERS)).toHaveCount(0);
  await sampleHandoff("files", 1_800);
  await expect(page.getByText(WAITING_READ_MARKERS)).toHaveCount(0);
  await sampleHandoff("library", 1_800);
  await expect(page.getByText(WAITING_READ_MARKERS)).toHaveCount(0);

  // Slow reads through the same entry: the in-memory token and the query
  // cache are per-session, so a reload drops them; reconnect through the
  // existing auth continuation, then slow only the content reads this
  // journey really issues.
  await openSidebarLink(page, "Explore");
  await expect.poll(() => currentPath(page)).toBe("/explore");
  await page.reload();
  await submitSignIn(page, accountForToken(VIEWER_TOKEN));
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  const slowContentRead = async (route: Route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await route.fulfill({ response });
  };
  await page.route(
    "**/api/operations/storage-management/inventory*",
    slowContentRead,
  );
  await page.route(
    /\/api\/resource-libraries\/[^/]+\/files(?:\?|$)/,
    slowContentRead,
  );
  await page.route(
    /\/api\/media-libraries\/[^/]+\/files(?:\?|$)/,
    slowContentRead,
  );

  const sampleSlowHandoff = async (pageId: string) => {
    const destination = byPage(pageId);
    const source = await currentPath(page);
    await startNavigationSampler(page, 3_400);
    await openSidebarLink(page, destination.name);
    const waitLine = page.locator(".mf-shell-page-wait .mf-workspace-tab-wait");
    await expect(waitLine).toBeVisible();
    expect(await currentPath(page)).toBe(source);
    await expect.poll(() => currentPath(page)).toBe(destination.path);
    await expectSurfaceSettled(page, pageId);
    await expectDestinationReady(page, destination);
    await waitForSamplerWindowEnd(page);
    const bodyFrames = expectBodyPresentationStable(
      await stopNavigationSampler(page),
      pageId,
    );
    // The body first appeared only after the read was genuinely slow, and the
    // waiting state is gone for good once the content has taken over.
    const firstBodyFrame = bodyFrames.at(0);
    expect(firstBodyFrame).toBeDefined();
    expect(firstBodyFrame?.at ?? 0).toBeGreaterThan(700);
    await expect(waitLine).toBeHidden();
  };

  await sampleSlowHandoff("storage");
  await sampleSlowHandoff("files");
  await sampleSlowHandoff("library");
});

interface SettingsFrame {
  readonly at: number;
  /** The engine-settings waiting line is on screen in this frame. */
  readonly banner: boolean;
  /** The ready engine form region exists in this frame. */
  readonly form: boolean;
  /** The settings workspace is on screen. */
  readonly workspace: boolean;
  readonly pageWait: boolean;
  readonly slideOffset: number;
  /** The engine read's bounded failure banner is on screen. */
  readonly error: boolean;
  /** The section controls' document-absolute top once rendered. */
  readonly sectionsTop: number | null;
}

/** The section controls stay available and stationary as the engine form loads. */
function expectSectionsStableThroughHandoff(
  frames: readonly SettingsFrame[],
): void {
  const workspaceFrames = frames.filter((frame) => frame.workspace);
  expect(workspaceFrames.length).toBeGreaterThan(10);
  const positions = workspaceFrames.map((frame) => frame.sectionsTop);
  expect(positions).not.toContain(null);
  const first = positions[0]!;
  expect(positions.every((position) => Math.abs(position! - first) <= 2)).toBe(
    true,
  );
}

async function startSettingsProbe(page: Page, windowMs = 2_400): Promise<void> {
  await page.evaluate((sampleWindowMs) => {
    const frames: SettingsFrame[] = [];
    const started = performance.now();
    let stopped = false;
    const tick = () => {
      const text = document.body.innerText;
      const sections = document.querySelector(
        '[role="navigation"][aria-label="设置分区"]',
      );
      const surface = sections?.closest(".mf-page-surface");
      // Measure the tab layout independently of the shared page slide.
      const surfaceStyle = surface ? getComputedStyle(surface) : null;
      const slideOffset =
        (Number.parseFloat(surfaceStyle?.insetBlockStart ?? "") || 0) +
        (Number.parseFloat(surfaceStyle?.translate.split(" ")[1] ?? "") || 0);
      frames.push({
        at: performance.now() - started,
        banner: text.includes("正在读取引擎设置"),
        form: document.querySelector('[aria-label="系统运行设置"]') !== null,
        workspace: document.querySelector(".mf-settings-page") !== null,
        pageWait: document.querySelector(".mf-shell-page-wait") !== null,
        slideOffset,
        error: text.includes("引擎设置暂不可用"),
        sectionsTop:
          sections === null
            ? null
            : Math.round(
                sections.getBoundingClientRect().top +
                  window.scrollY -
                  slideOffset,
              ),
      });
      if (!stopped && performance.now() - started < sampleWindowMs) {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
    (
      window as unknown as {
        __settingsProbe: {
          frames: SettingsFrame[];
          stop: () => void;
          windowMs: number;
        };
      }
    ).__settingsProbe = {
      frames,
      stop: () => {
        stopped = true;
      },
      windowMs: sampleWindowMs,
    };
  }, windowMs);
}

async function stopSettingsProbe(page: Page): Promise<SettingsFrame[]> {
  await page.evaluate(() => {
    (
      window as unknown as {
        __settingsProbe: { stop: () => void };
      }
    ).__settingsProbe.stop();
  });
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __settingsProbe: { frames: SettingsFrame[] };
        }
      ).__settingsProbe.frames,
  );
}

test("settings handoff keeps the engine wait hidden through a fast read and a cached re-entry", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 1024 });
  await connect(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/") &&
      request.method() !== "GET" &&
      request.method() !== "HEAD"
    ) {
      writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  const engineDelayMs = 65;
  await page.route("**/api/operations/automation/settings*", async (route) => {
    const response = await route.fetch();
    if (engineDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, engineDelayMs));
    }
    await route.fulfill({ response });
  });

  await startSettingsProbe(page);
  await openSidebarLink(page, "Configuration");
  await expect.poll(() => currentPath(page)).toBe("/configuration");
  const form = page.getByRole("region", { name: "系统运行设置" });
  await expect(form).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "设置分区" }),
  ).toBeVisible();
  await page.waitForTimeout(200);
  let frames = await stopSettingsProbe(page);
  expect(frames.length).toBeGreaterThan(10);
  // Settings and the ready form arrive together in the first page frame.
  expect(frames.find((frame) => frame.workspace)?.form).toBe(true);
  expect(frames.some((frame) => frame.pageWait)).toBe(false);
  expect(frames.some((frame) => frame.slideOffset > 0)).toBe(true);
  expect(frames.filter((frame) => frame.banner)).toHaveLength(0);
  expect(frames.at(-1)?.form).toBe(true);
  expectSectionsStableThroughHandoff(frames);

  // Cached re-entry through the same sidebar: the engine query already holds
  // data, so the form is there again with no wait line in any frame.
  await openSidebarLink(page, "Explore");
  await expect.poll(() => currentPath(page)).toBe("/explore");
  await startSettingsProbe(page);
  await openSidebarLink(page, "Configuration");
  await expect.poll(() => currentPath(page)).toBe("/configuration");
  await expect(form).toBeVisible();
  await page.waitForTimeout(200);
  frames = await stopSettingsProbe(page);
  expect(frames.some((frame) => frame.form)).toBe(true);
  expect(frames.filter((frame) => frame.banner)).toHaveLength(0);
  expect(frames.at(-1)?.form).toBe(true);
  expectSectionsStableThroughHandoff(frames);

  // The same fast handoff at 390px through the same real sidebar entry: the
  // section controls should stay fixed even when the engine form is taller.
  await page.setViewportSize({ width: 390, height: 844 });
  await openSidebarLink(page, "Explore");
  await expect.poll(() => currentPath(page)).toBe("/explore");
  await startSettingsProbe(page);
  await openSidebarLink(page, "Configuration");
  await expect.poll(() => currentPath(page)).toBe("/configuration");
  await expect(form).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "设置分区" }),
  ).toBeVisible();
  await page.waitForTimeout(250);
  frames = await stopSettingsProbe(page);
  expect(frames.filter((frame) => frame.banner)).toHaveLength(0);
  expect(frames.some((frame) => frame.slideOffset > 0)).toBe(true);
  expect(frames.at(-1)?.form).toBe(true);
  expectSectionsStableThroughHandoff(frames);

  // Handoff and reads only: no command was ever submitted.
  expect(writes).toEqual([]);
});

test("a slow Settings entry keeps the source page and shows one shared wait line", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 1024 });
  await connect(page);
  // The same real engine-settings read, genuinely slow through the same entry.
  const engineDelayMs = 1_500;
  await page.route("**/api/operations/automation/settings*", async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, engineDelayMs));
    await route.fulfill({ response });
  });

  await startSettingsProbe(page, 3_600);
  await openSidebarLink(page, "Configuration");
  const line = page.locator(".mf-shell-page-wait .mf-workspace-tab-wait");
  await expect(line).toBeVisible();
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "系统设置" })).toHaveCount(0);
  await expect.poll(() => currentPath(page)).toBe("/configuration");
  await expect(
    page.getByRole("region", { name: "系统运行设置" }),
  ).toBeVisible();
  await page.waitForTimeout(200);
  const frames = await stopSettingsProbe(page);
  expect(frames.some((frame) => frame.pageWait && !frame.workspace)).toBe(true);
  expect(frames.find((frame) => frame.workspace)?.form).toBe(true);
  expect(frames.some((frame) => frame.banner)).toBe(false);
  expect(frames.at(-1)?.form).toBe(true);
  expectSectionsStableThroughHandoff(frames);
  await expect(line).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

test("Settings tab handoff keeps the current pane during a slow read and never replays the runtime fade", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await connect(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/system/settings?revisionId=*", async (route) => {
    await held;
    await route.continue();
  });
  try {
    await openSidebarLink(page, "Configuration");
    const sections = page.getByRole("navigation", { name: "设置分区" });
    const runtime = sections.getByRole("button", { name: "运行设置" });
    const general = sections.getByRole("button", { name: "常规设置" });
    const appearance = sections.getByRole("button", { name: "外观设置" });
    const form = page.getByRole("region", { name: "系统运行设置" });
    const wait = page.locator(
      ".mf-settings-tab-content .mf-workspace-tab-wait",
    );
    await expect(form).toBeVisible();
    await general.click();
    await expect(wait).toBeVisible();
    await expect(runtime).toHaveAttribute("aria-current", "page");
    await expect(general).toHaveAttribute("data-tab-requested", "true");
    await expect(form).toBeVisible();

    await appearance.click();
    await expect(appearance).toHaveAttribute("aria-current", "page");
    await expect(wait).toHaveCount(0);
    await general.click();
    await expect(wait).toBeVisible();
    release();
    await expect(general).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("region", { name: "高级设置字段" }),
    ).toBeVisible();
    await expect(wait).toHaveCount(0);

    await page.evaluate(() => {
      const region = document.querySelector<HTMLElement>(
        "#settings-section-runtime",
      )!;
      region.addEventListener("transitionrun", (event) => {
        if (event.propertyName === "opacity") {
          region.setAttribute("data-test-faded", "true");
        }
      });
    });
    await runtime.click();
    await expect(form).toBeVisible();
    await page.waitForTimeout(220);
    await expect(page.locator("[data-test-faded]")).toHaveCount(0);
    await expect(wait).toHaveCount(0);
  } finally {
    release();
  }
});

const SETTINGS_RELOAD_CASES = [
  {
    panel: "",
    tab: "运行设置",
    region: "系统运行设置",
    read: "/api/operations/automation/settings",
  },
  {
    panel: "runtime",
    tab: "运行设置",
    region: "系统运行设置",
    read: "/api/operations/automation/settings",
  },
  {
    panel: "general",
    tab: "常规设置",
    region: "高级设置字段",
    read: "/api/system/settings",
  },
  {
    panel: "tokens",
    tab: "API 令牌",
    region: "已签发令牌",
    read: "/api/auth/tokens",
  },
  {
    panel: "tools",
    tab: "配置工具",
    region: "配置内容",
    read: "/api/system/settings",
  },
  {
    panel: "appearance",
    tab: "外观设置",
    region: "外观设置",
    read: "/api/configuration/status",
  },
] as const;

for (const entry of SETTINGS_RELOAD_CASES) {
  test(`Settings browser reload uses shared feedback for ${entry.panel || "the default page"}`, async ({
    page,
  }) => {
    await page.setViewportSize({
      width: entry.panel ? 390 : 1440,
      height: 844,
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await connect(page);
    const path = entry.panel
      ? `/configuration?panel=${entry.panel}`
      : "/configuration";
    await page.goto(path);
    const ready = page.getByRole("region", { name: entry.region, exact: true });
    await expect(ready).toBeVisible();

    const heading = page.locator(".mf-settings-page h1");
    const tab = page.getByRole("button", { name: entry.tab, exact: true });
    const pageLine = page.locator(".mf-shell-page-wait .mf-workspace-tab-wait");
    const tabLine = page.locator(
      ".mf-settings-tab-content > .mf-workspace-tab-wait",
    );
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reads = (url: URL) => url.pathname === entry.read;
    await page.route(
      reads,
      async (route) => {
        await held;
        await route.continue();
      },
      { times: 1 },
    );
    const requested = page.waitForRequest((request) =>
      reads(new URL(request.url())),
    );

    try {
      await page.reload();
      await requested;
      if (!entry.panel) {
        await expect(pageLine).toBeVisible();
        await expect(heading).toBeHidden();
        await expect(tabLine).toHaveCount(0);
        await expect(ready).toBeHidden();
      } else if (entry.panel === "appearance") {
        await expect(tab).toHaveAttribute("aria-current", "page");
        await expect(ready).toBeVisible();
        await expect(tabLine).toHaveCount(0);
      } else {
        await expect(heading).toBeVisible();
        await expect(tab).toHaveAttribute("aria-current", "page");
        await expect(tabLine).toBeVisible();
        await expect(pageLine).toBeHidden();
        await expect(ready).toBeHidden();
      }
      await expect(
        page.getByText(/正在读取配置状态|正在读取引擎设置|正在读取令牌状态/),
      ).toHaveCount(0);
      if (entry.panel !== "appearance") {
        const line = entry.panel ? tabLine : pageLine;
        await expect(line).toHaveCSS("height", "2px");
        expect(
          await line.evaluate(
            (element) => getComputedStyle(element, "::before").animationName,
          ),
        ).toBe("none");
      }
      release();
      await expect(heading).toBeVisible();
      await expect(ready).toBeVisible();
      await expect(tab).toHaveAttribute("aria-current", "page");
      await expect(pageLine).toBeHidden();
      await expect(tabLine).toHaveCount(0);
      await expectNoHorizontalOverflow(page);

      await page.addInitScript(() => {
        const track = () => {
          const waits = document.querySelectorAll(".mf-workspace-tab-wait");
          if (
            Array.from(waits).some(
              (wait) =>
                wait.getClientRects().length &&
                getComputedStyle(wait).visibility === "visible",
            )
          ) {
            document.documentElement.setAttribute(
              "data-settings-reload-flash",
              "",
            );
          }
          requestAnimationFrame(track);
        };
        requestAnimationFrame(track);
      });
      await page.reload();
      await expect(ready).toBeVisible();
      await expect(
        page.locator("html[data-settings-reload-flash]"),
      ).toHaveCount(0);
    } finally {
      release();
    }
  });
}

test("Settings browser reload releases the shared line for an engine read failure", async ({
  page,
}) => {
  await connect(page);
  await openSidebarLink(page, "Configuration");
  await expect(
    page.getByRole("region", { name: "系统运行设置" }),
  ).toBeVisible();
  await page.route(
    "**/api/operations/automation/settings",
    (route) =>
      route.fulfill({
        status: 500,
        json: { error: { code: "internal_error" } },
      }),
    { times: 1 },
  );
  await page.reload();
  await expect(page.getByText("引擎设置暂不可用")).toBeVisible();
  await expect(page.getByRole("heading", { name: "系统设置" })).toBeVisible();
  await expect(page.locator(".mf-shell-page-wait")).toBeHidden();
  await page.reload();
  await expect(
    page.getByRole("region", { name: "系统运行设置" }),
  ).toBeVisible();
});

test("a failed engine read lands on the existing recovery without a wait flash", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 1024 });
  await connect(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/") &&
      request.method() !== "GET" &&
      request.method() !== "HEAD"
    ) {
      writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  // The child read fails through the same entry; only this read behaves as a
  // failure, every other request keeps the fake API's real answer.
  await page.route("**/api/operations/automation/settings*", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "internal_error" } }),
    }),
  );

  await startSettingsProbe(page);
  await openSidebarLink(page, "Configuration");
  await expect.poll(() => currentPath(page)).toBe("/configuration");
  // The failure reaches the operator on its own terms with its existing
  // recovery copy while the section controls stay in place.
  await expect(page.getByText("引擎设置暂不可用")).toBeVisible();
  await expect(page.getByText(/此页面不会猜测任何发布值/)).toBeVisible();
  await page.waitForTimeout(200);
  const frames = await stopSettingsProbe(page);
  expect(frames.some((frame) => frame.error)).toBe(true);
  expect(frames.some((frame) => frame.workspace)).toBe(true);
  // The waiting line played no part in the failure path.
  expect(frames.filter((frame) => frame.banner)).toHaveLength(0);
  // The error path also leaves the section controls in place.
  expectSectionsStableThroughHandoff(frames);
  expect(writes).toEqual([]);
});

/**
 * [Task60.3] Read the real page's content boundary and shared title/toolbar
 * band. A carrier that paints outside the page content (or a page that uses a
 * different responsive inset) is visible here without asserting a private
 * implementation detail. Section strips are measured too: decoration must not
 * become scrollable content.
 */
async function readPageGeometry(page: Page): Promise<{
  readonly contentInset: number;
  readonly headerLeft: number;
  readonly headerRight: number;
  readonly contentLeft: number;
  readonly contentRight: number;
  readonly documentOverflowY: number;
  readonly tabOverflow: {
    readonly x: number;
    readonly y: number;
  } | null;
}> {
  return page.evaluate(() => {
    const visible = (element: Element | null): element is HTMLElement =>
      element instanceof HTMLElement &&
      element.getBoundingClientRect().width > 0 &&
      element.getBoundingClientRect().height > 0;
    const pageRoot = [
      ...document.querySelectorAll<HTMLElement>(
        ".mf-files-page, .mf-rules-page, .mf-explore, .mf-operations-inventory, .mf-automation-workspace, .mf-settings-page, .mf-notifications-page",
      ),
    ].find(visible);
    if (!pageRoot) throw new Error("the real page content root is missing");
    const header = [
      ...pageRoot.querySelectorAll<HTMLElement>(
        ".mf-files-header, .mf-rules-header, .mf-settings-page-header, .mf-explore-toolbar, .mf-dashboard-head",
      ),
    ].find(visible);
    if (!header) throw new Error("the page title/toolbar band is missing");
    const rootRect = pageRoot.getBoundingClientRect();
    const headerRect = header.getBoundingClientRect();
    const style = getComputedStyle(pageRoot);
    const tab = [
      ...pageRoot.querySelectorAll<HTMLElement>(
        ".mf-run-tabs, .mf-settings-sections",
      ),
    ].find(visible);
    return {
      contentInset: Number.parseFloat(style.paddingLeft),
      contentLeft: rootRect.left + Number.parseFloat(style.paddingLeft),
      contentRight: rootRect.right - Number.parseFloat(style.paddingRight),
      headerLeft: headerRect.left,
      headerRight: headerRect.right,
      documentOverflowY:
        document.documentElement.scrollHeight - window.innerHeight,
      tabOverflow:
        tab === undefined
          ? null
          : {
              x: Math.max(0, tab.scrollWidth - tab.clientWidth),
              y: Math.max(0, tab.scrollHeight - tab.clientHeight),
            },
    };
  });
}

/**
 * [Task60.3] The operator chooses each scheme in the real System Settings
 * section, then reaches every existing sidebar destination. The scene and the
 * shared tokens must cover the real content surfaces, not just the shell, and
 * the choice itself must never submit or upload anything.
 */
test("[PATCH-20261215-1] [Task60.3] both selected schemes reach all nine real pages and their modal", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await connect(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/") &&
      request.method() !== "GET" &&
      request.method() !== "HEAD"
    ) {
      writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });

  const expected = {
    dark: { body: "rgb(13, 17, 36)", ink: "rgb(237, 240, 255)" },
    light: { body: "rgb(232, 234, 246)", ink: "rgb(32, 40, 67)" },
  } as const;

  for (const scheme of ["dark", "light"] as const) {
    await openSidebarLink(page, "Configuration");
    await expect.poll(() => currentPath(page)).toBe("/configuration");
    await page.getByRole("button", { name: "外观设置" }).click();
    const selection = page.getByRole("radio", {
      name: scheme === "dark" ? /影院深色/ : /通透浅色/,
    });
    await selection.check();
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.dataset["appearanceScheme"],
        ),
      )
      .toBe(scheme);
    // A scheme change is local presentation only.
    await page.waitForTimeout(250);
    expect(writes).toEqual([]);

    for (const destination of DESTINATIONS) {
      await openSidebarLink(page, destination.name);
      await expect.poll(() => currentPath(page)).toBe(destination.path);
      await expectDestinationReady(page, destination);
      const actual = await page.evaluate(() => {
        const root = document.documentElement;
        const main = document.querySelector<HTMLElement>(".mf-shell-main");
        const all = [...document.querySelectorAll<HTMLElement>("*")];
        return {
          scheme: root.dataset["appearanceScheme"],
          body: getComputedStyle(document.body).backgroundColor,
          mainColor: main === null ? "" : getComputedStyle(main).color,
          whiteSurfaces: all.filter(
            (element) =>
              getComputedStyle(element).backgroundColor ===
              "rgb(255, 255, 255)",
          ).length,
          lightShellSurfaces: all.filter((element) => {
            const background = getComputedStyle(element).backgroundColor;
            return background === "rgb(250, 251, 252)";
          }).length,
        };
      });
      expect(actual.scheme).toBe(scheme);
      expect(actual.body).toBe(expected[scheme].body);
      expect(actual.mainColor).toBe(expected[scheme].ink);
      if (scheme === "dark") {
        expect(
          actual.whiteSurfaces,
          `${destination.name} keeps a white surface`,
        ).toBe(0);
        expect(
          actual.lightShellSurfaces,
          `${destination.name} keeps the retired light shell`,
        ).toBe(0);
      }
      await expectNoHorizontalOverflow(page);

      // [Task60.3] Every page starts its real content at the same inset and
      // its title/toolbar carrier stays on that content boundary. Decorative
      // tab surfaces never create vertical scroll, and at desktop widths a
      // tab strip with no new tab has no horizontal scroll range either.
      const geometry = await readPageGeometry(page);
      expect(
        geometry.contentInset,
        `${destination.name} desktop content inset`,
      ).toBe(23);
      expect(
        Math.abs(geometry.headerLeft - geometry.contentLeft),
        `${destination.name} title/toolbar starts outside the content boundary`,
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(geometry.headerRight - geometry.contentRight),
        `${destination.name} title/toolbar ends outside the content boundary`,
      ).toBeLessThanOrEqual(1);
      if (geometry.tabOverflow !== null) {
        expect(
          geometry.tabOverflow.y,
          `${destination.name} section strip gained vertical scroll`,
        ).toBe(0);
        expect(
          geometry.tabOverflow.x,
          `${destination.name} desktop section strip gained empty horizontal range`,
        ).toBe(0);
      }
      if (
        destination.name === "Files" ||
        destination.name === "Library" ||
        destination.name === "Storage management"
      ) {
        expect(
          geometry.documentOverflowY,
          `${destination.name} short page still scrolls into empty space`,
        ).toBeLessThanOrEqual(1);
      }

      if (destination.name === "Notifications") {
        await page.getByRole("button", { name: "新建 Webhook" }).click();
        const dialog = page.getByRole("dialog", {
          name: "新建 Webhook",
          exact: true,
        });
        await expect(dialog).toBeVisible();
        const modal = await dialog.evaluate((element) => ({
          background: getComputedStyle(element).backgroundColor,
          color: getComputedStyle(element).color,
        }));
        expect(modal.color).toBe(expected[scheme].ink);
        if (scheme === "dark") {
          expect(modal.background).not.toBe("rgb(255, 255, 255)");
        }
        await dialog
          .getByRole("button", { name: "关闭通知卡片", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
      }
    }

    // [Task60.3] All nine pages keep one narrow content boundary; switching
    // from Files to Rules must not shift the content inward by 9px.
    await page.setViewportSize({ width: 390, height: 844 });
    for (const destination of DESTINATIONS) {
      await openSidebarLink(page, destination.name);
      await expect.poll(() => currentPath(page)).toBe(destination.path);
      await expectDestinationReady(page, destination);
      expect(
        await page.evaluate(
          () => document.documentElement.dataset["appearanceScheme"],
        ),
      ).toBe(scheme);
      await expectNoHorizontalOverflow(page);
      const geometry = await readPageGeometry(page);
      expect(
        geometry.contentInset,
        `${destination.name} narrow content inset`,
      ).toBe(14);
      expect(
        Math.abs(geometry.headerLeft - geometry.contentLeft),
        `${destination.name} narrow title/toolbar starts outside the content boundary`,
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(geometry.headerRight - geometry.contentRight),
        `${destination.name} narrow title/toolbar ends outside the content boundary`,
      ).toBeLessThanOrEqual(1);
      if (geometry.tabOverflow !== null) {
        expect(
          geometry.tabOverflow.y,
          `${destination.name} narrow section strip gained vertical scroll`,
        ).toBe(0);
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  // The chosen light scheme is a browser-local preference and survives reload.
  await page.reload();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.dataset["appearanceScheme"]),
    )
    .toBe("light");
  expect(writes).toEqual([]);
});

test("[Task60.3] Explore result context, search return and Automation list status stay readable over the light scene", async ({
  page,
}) => {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/") &&
      request.method() !== "GET" &&
      request.method() !== "HEAD"
    ) {
      writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  const readings: { label: string; contrast: number; color: string }[] = [];
  const OUTPUT = "test-results/task60-3-result-lines";
  mkdirSync(OUTPUT, { recursive: true });
  const readable = async (
    target: ReturnType<Page["locator"]>,
    label: string,
  ) => {
    const measured = await measureTextCarrier(page, target, label);
    const floor = measured.largeText ? 3 : 4.5;
    expect(
      measured.contrast,
      `${label} rendered ${measured.contrast}:1 (${measured.color} on ${measured.backdrop}); needs ${floor}:1`,
    ).toBeGreaterThanOrEqual(floor);
    readings.push({
      label,
      contrast: measured.contrast,
      color: measured.color,
    });
  };

  await page.setViewportSize({ width: 1440, height: 1024 });
  await connect(page);

  // The real System Settings section selects the light scheme. The scene stays
  // the approved default snow scene the operator sees after that choice.
  await openSidebarLink(page, "Configuration");
  await expect.poll(() => currentPath(page)).toBe("/configuration");
  await page.getByRole("button", { name: "外观设置" }).click();
  await page.getByRole("radio", { name: /通透浅色/ }).check();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.dataset["appearanceScheme"]),
    )
    .toBe("light");
  await expect(page.getByRole("radio", { name: /雪山星空/ })).toBeChecked();

  // Two selected controls remain readable over the scene.
  await openSidebarLink(page, "Explore");
  await expect.poll(() => currentPath(page)).toBe("/explore");
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  await expect(page.locator(".mf-explore-card").first()).toBeVisible();
  await expect(page.locator(".mf-explore-results")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await expect(page.getByRole("button", { name: "热度优先" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page
    .getByRole("group", { name: "题材" })
    .getByRole("button", { name: "科幻" })
    .click();
  await page
    .getByRole("group", { name: "原始语言" })
    .getByRole("button", { name: "英语" })
    .click();
  const selectedLanguage = page
    .getByRole("group", { name: "原始语言" })
    .getByRole("button", { name: "英语" });
  const selectedGenre = page
    .getByRole("group", { name: "题材" })
    .getByRole("button", { name: "科幻" });
  const expectFilters = async () => {
    await expect(selectedLanguage).toHaveAttribute("aria-pressed", "true");
    await expect(selectedGenre).toHaveAttribute("aria-pressed", "true");
  };
  await expectFilters();
  // Sample the text box of the pill, inside its rounded corners.
  await readable(
    selectedLanguage.locator("span"),
    "light-snow desktop Explore language",
  );
  await page.screenshot({
    path: `${OUTPUT}/light-snow-1440-explore-filters.png`,
  });

  // The real search entrance reads the search-mode explanation and the echoed
  // search condition after the operator's own submit.
  await page.getByLabel("作品名搜索").fill("深空");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  const modeNote = page.locator(".mf-explore-mode-note");
  await expect(modeNote).toContainText("搜索模式");
  await expect(modeNote).toContainText("深空");
  await expect(
    page.getByRole("button", { name: /深空回声/ }).first(),
  ).toBeVisible();
  await readable(modeNote, "light-snow desktop Explore 搜索模式");

  await page.setViewportSize({ width: 390, height: 844 });
  await readable(modeNote, "light-snow 390 Explore 搜索模式");
  await expectNoHorizontalOverflow(page);
  await page.screenshot({
    path: `${OUTPUT}/light-snow-390-explore-search.png`,
  });

  // Exit returns the exact prior conditions; a second search from a real
  // non-zero browse position proves the same return restores that position.
  await page.setViewportSize({ width: 1440, height: 1024 });
  await page.getByRole("button", { name: "退出搜索" }).click();
  await expectFilters();
  await expect(page.locator(".mf-explore-results")).toHaveAttribute(
    "aria-busy",
    "false",
  );

  await page.setViewportSize({ width: 1280, height: 400 });
  // Let the preceding search-exit restore finish after the viewport resize so
  // this test's own scroll anchor is not overwritten by the earlier restore.
  await page.waitForTimeout(100);
  await page.evaluate(() => {
    const button = document.querySelector(
      '.mf-explore-search button[type="submit"]',
    ) as HTMLElement;
    const absolute = window.scrollY + button.getBoundingClientRect().top;
    window.scrollTo(0, Math.max(1, absolute - 60));
  });
  const anchor = await page.evaluate(() => window.scrollY);
  expect(anchor).toBeGreaterThan(0);
  await page.getByLabel("作品名搜索").fill("深空");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(modeNote).toContainText("搜索模式");
  await page.getByRole("button", { name: "退出搜索" }).click();
  await expectFilters();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(anchor);

  // Read the task count from the stats card after the list arrives.
  await page.setViewportSize({ width: 1440, height: 1024 });
  await openSidebarLink(page, "Automation");
  await expect.poll(() => currentPath(page)).toBe("/operations/automation");
  await expect(
    page.getByRole("heading", { name: "自动化", exact: true }),
  ).toBeVisible();
  const countCard = page
    .getByRole("region", { name: "自动化统计" })
    .getByRole("listitem")
    .filter({ hasText: "自动化任务数" });
  const count = countCard.getByRole("button", { name: /^\d+$/ });
  await expect(count).toBeVisible();
  await readable(count, "light-snow desktop Automation 任务计数");
  await page.screenshot({
    path: `${OUTPUT}/light-snow-1440-automation-count.png`,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await readable(count, "light-snow 390 Automation 任务计数");
  await expectNoHorizontalOverflow(page);
  await page.screenshot({
    path: `${OUTPUT}/light-snow-390-automation-count.png`,
  });

  writeFileSync(
    `${OUTPUT}/readings.json`,
    `${JSON.stringify(readings, null, 2)}\n`,
  );
  expect(writes).toEqual([]);
});
