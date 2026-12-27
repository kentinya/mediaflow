import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";

/**
 * Real-Python Explore journey proof (Task 51.1 / Slice 51).
 *
 * This spec runs under `playwright.python.explore.config.ts`, which starts
 * `scripts/explore_harness.py`: one Python process serving the built V2
 * artifact and the real `MediaFlowApi` explore boundary over a temporary
 * SQLite runtime database, with the production TMDB adapter wired to an
 * injected in-process `httpx` fake transport. There is no real TMDB request,
 * no production configuration or credential, no user media, no Storage
 * adapter invocation and no Task/execution effect: the harness snapshot proves
 * every durable table count stays identical while the fake upstream sees the
 * bounded read routes.
 *
 * Posters use the fixed `https://image.tmdb.org/t/p/{w342,w500,w780}` host,
 * which this spec answers from a local fixture image through Playwright
 * interception — the Explore JSON stays entirely on the Python link and is
 * never intercepted.
 */

const TOKEN = "explore-harness-token";
const EVIDENCE = "test-results/explore-harness-evidence";
/**
 * A local 42×63 (exactly 2:3, like a real poster) PNG fixture; real posters
 * never leave the browser, and the grid/detail aspect checks run against an
 * image with the honest poster ratio instead of a 1×1 pixel.
 */
const FIXTURE_POSTER = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAACoAAAA/CAYAAACW2FpzAAAAYklEQVR42u3WoQEAIAhFQSZxMCd2HItZF8BkwHCBRrj2frQ+dnZzrvSq/gMUFBQU9A36G+j2DwoKCgr6CJVQUFBQUAtfQkFBQUEtfAkFBQUFtfC1HhQUFNTC13pQUFDQOugBWxI7TMYMTowAAAAASUVORK5CYII=",
  "base64",
);

/** A local full-colour SVG backdrop; no external image leaves the browser. */
function backdropFixture(fill: string): Buffer {
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="780" height="439">` +
      `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
      `<stop offset="0" stop-color="${fill}"/>` +
      `<stop offset="1" stop-color="#5687ff"/>` +
      `</linearGradient></defs>` +
      `<rect width="780" height="439" fill="url(#g)"/>` +
      `<circle cx="610" cy="96" r="180" fill="#ffffff" fill-opacity="0.34"/>` +
      `<circle cx="180" cy="360" r="230" fill="#0b1320" fill-opacity="0.26"/>` +
      `</svg>`,
  );
}

function backdropFixtureFor(url: string): Buffer {
  const match = /harness-movie-(\d+)-bg\.jpg/.exec(url);
  const index = match === null ? -1 : Number(match[1]);
  if (index === 0) return backdropFixture("#fffdf4");
  if (index === 1) return backdropFixture("#05070d");
  if (index === 2) {
    return Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="780" height="439">` +
        `<rect width="390" height="439" fill="#ffffff"/>` +
        `<rect x="390" width="390" height="439" fill="#000000"/>` +
        `</svg>`,
    );
  }
  return FIXTURE_POSTER;
}

interface PosterControls {
  fail(key: string): void;
  allow(key: string): void;
  delayOnce(key: string, milliseconds: number): void;
}

/** Intercept every fixture image at its fixed host with local bytes. */
async function servePosters(page: Page): Promise<PosterControls> {
  const failing = new Set<string>();
  const delays = new Map<string, number>();
  await page.route("**://image.tmdb.org/**", async (route) => {
    const url = route.request().url();
    const key = url.split("/").at(-1) ?? url;
    if (failing.has(key)) {
      await route.abort();
      return;
    }
    const delay = delays.get(key);
    if (delay !== undefined) {
      delays.delete(key);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    const usesSvg =
      url.includes("-bg.jpg") && /harness-movie-[012]-bg\.jpg/.test(url);
    await route.fulfill({
      status: 200,
      contentType: usesSvg ? "image/svg+xml" : "image/png",
      headers: { "Cache-Control": "no-store" },
      body: usesSvg ? backdropFixtureFor(url) : FIXTURE_POSTER,
    });
  });
  return {
    fail: (key) => failing.add(key),
    allow: (key) => failing.delete(key),
    delayOnce: (key, milliseconds) => delays.set(key, milliseconds),
  };
}

async function connect(page: Page): Promise<PosterControls> {
  const posters = await servePosters(page);
  await page.goto("/");
  await submitSignIn(page, accountForToken(TOKEN));
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "探索", exact: true }),
  ).toHaveCount(0);
  return posters;
}

/** Choose a scheme through the real System Settings appearance section. */
async function selectScheme(
  page: Page,
  scheme: "dark" | "light",
): Promise<void> {
  await page.goto("/configuration");
  await page.getByRole("button", { name: "外观设置" }).click();
  await page
    .getByRole("radio", {
      name: scheme === "dark" ? /影院深色/ : /通透浅色/,
    })
    .check();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.dataset["appearanceScheme"]),
    )
    .toBe(scheme);
  await page.goto("/explore");
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
}

interface HarnessStats {
  readonly failureMode: string;
  readonly tmdbRequests: number;
  readonly upstreamRoutes: Record<string, number>;
  /** Every `vote_count.gte` floor the adapter really sent, as `route:value`. */
  readonly voteFloors: string[];
  /** Every list answer the fake upstream sent, before adapter normalization. */
  readonly upstreamListPages: {
    readonly route: string;
    readonly page: number;
    readonly totalPages: number;
    readonly totalResults: number;
  }[];
  readonly effects: Record<string, number>;
  readonly storageCalls: string[];
}

let baseline: HarnessStats;

test.beforeAll(async ({ playwright }, testInfo) => {
  const request: APIRequestContext = await playwright.request.newContext({
    baseURL: testInfo.project.use.baseURL,
  });
  const captured = (await (
    await request.get("/__harness__/stats")
  ).json()) as HarnessStats;
  if (baseline === undefined) {
    baseline = captured;
    // Playwright may re-enter the file-level hook after a failing worker;
    // the true zero must come from the very first invocation.
    console.log("[beforeAll] baseline tmdb=", baseline.tmdbRequests);
  }
  await request.dispose();
});

async function stats(page: Page): Promise<HarnessStats> {
  return (await (
    await page.request.get("/__harness__/stats")
  ).json()) as HarnessStats;
}

async function setFailure(page: Page, mode: string): Promise<void> {
  const response = await page.request.post("/__harness__/failure", {
    data: { mode },
  });
  expect(response.ok()).toBe(true);
}

test("the static CSP keeps every directive and adds only the fixed TMDB image source", async ({
  page,
}) => {
  const response = await page.request.get("/explore");
  expect(response.ok()).toBe(true);
  const csp = response.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("style-src 'self'");
  expect(csp).not.toContain("'unsafe-inline'");
  expect(csp).toContain("connect-src 'self'");
  // Exactly one image source addition: no wildcard or extra origin crept in.
  const imgRule = csp
    .split(";")
    .map((rule) => rule.trim())
    .find((rule) => rule.startsWith("img-src "));
  expect(imgRule).toBe("img-src 'self' https://image.tmdb.org");
});

test("PATCH-20261129-1 browse, real filters, continuous results and exact detail", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const remote: string[] = [];
  const browse: URL[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes("/api/explore/browse?")) browse.push(new URL(url));
    if (url.startsWith("http") && new URL(url).origin !== baseURL)
      remote.push(url);
  });
  await connect(page);
  const cards = page.locator(".mf-explore-grid button");
  await expect(cards).toHaveCount(20);
  await expect(
    page.locator(".mf-explore-pager, .mf-explore-applied, .mf-explore-more"),
  ).toHaveCount(0);
  await expect(page.getByLabel("最低评分人数")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "应用筛选" })).toHaveCount(0);

  const language = page.getByRole("group", { name: "原始语言" });
  const english = language.getByRole("button", { name: "英语" });
  await english.click();
  await expect(english).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(() => browse.at(-1)?.searchParams.get("originalLanguage"))
    .toBe("en");
  await english.click();
  await expect(english).toHaveAttribute("aria-pressed", "false");
  await expect(cards).toHaveCount(20);

  const slider = page.getByRole("slider", { name: "最低评分" });
  await slider.press("End");
  await expect(slider).toHaveCSS("--rating-fill", "100%");
  await expect(page.getByText("没有符合条件的作品")).toBeVisible();
  expect(browse.at(-1)?.searchParams.get("minRating")).toBe("10");
  expect(browse.at(-1)?.searchParams.has("minVotes")).toBe(false);
  expect(browse.at(-1)?.searchParams.has("year")).toBe(false);
  await slider.press("Home");
  await expect(slider).toHaveCSS("--rating-fill", "0%");
  await expect(cards).toHaveCount(20);
  await expect(slider).toHaveAttribute("aria-valuetext", "全部");

  for (const width of [1440, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page
        .locator(".mf-explore-grid")
        .evaluate(
          (node) =>
            getComputedStyle(node).gridTemplateColumns.split(" ").length,
        ),
    ).toBe(5);
  }
  const first = page.getByRole("button", { name: "深空回声 (1995)" });
  const y = await scrollToExploreEnd(page);
  await expect(cards).toHaveCount(40);
  await expect(first).toBeAttached();
  expect(await page.evaluate(() => window.scrollY)).toBe(y);
  const loaded = page.locator("[data-explore-work='tmdb-movie-603020']");
  await expect(loaded).toBeAttached();
  await first.click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("link", { name: "在 TMDB 查看" }),
  ).toHaveAttribute("href", "https://www.themoviedb.org/movie/603000");
  await page.keyboard.press("Escape");
  await expect(first).toBeFocused();
  await expect(cards).toHaveCount(40);
  expect(remote.length).toBeGreaterThan(0);
  expect(
    remote.every(
      (url) =>
        url.startsWith("https://image.tmdb.org/t/p/") && !url.includes(TOKEN),
    ),
  ).toBe(true);
});

async function scrollToExploreEnd(page: Page): Promise<number> {
  return page.evaluate(() => {
    const grid = document.querySelector(".mf-explore-grid");
    if (!grid) throw new Error("Explore grid has not loaded");
    const bottom = grid.getBoundingClientRect().bottom + window.scrollY;
    window.scrollTo(0, bottom - window.innerHeight + 8);
    return window.scrollY;
  });
}

test("390px: two readable columns without horizontal overflow", async ({
  page,
}) => {
  // The narrow, reduced-motion journey must stay fully static and usable.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await connect(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "电影" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  const layout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    columns: getComputedStyle(
      document.querySelector(".mf-explore-grid") as Element,
    ).gridTemplateColumns.split(" ").length,
  }));
  expect(layout.columns).toBe(2);
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.innerWidth);
  // The narrow sidebar still reaches the one static attribution card.
  await page.getByRole("button", { name: "打开菜单" }).click();
  await page.getByRole("button", { name: "关于与鸣谢" }).click();
  const about = page.getByRole("dialog");
  await expect(
    about.getByRole("region", { name: "数据来源与署名" }),
  ).toBeVisible();
  const aboutLayout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(aboutLayout.scrollWidth).toBeLessThanOrEqual(aboutLayout.innerWidth);
  await page.waitForTimeout(260);
  await page.screenshot({
    path: `${EVIDENCE}/PATCH-20261108-1-mobile-390-about.png`,
    fullPage: false,
  });
  await about.getByRole("button", { name: "关闭关于与鸣谢" }).click();
  await expect(about).toHaveCount(0);
  await page.getByRole("button", { name: "关闭菜单" }).click();

  // A long title stays inside its card; the detail card must not overflow.
  const opener = page.getByRole("button", { name: /第十二个夏天/ }).first();
  await expect(opener).toBeVisible();
  await opener.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const openLayout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(openLayout.scrollWidth).toBeLessThanOrEqual(openLayout.innerWidth);
  await page.screenshot({
    path: `${EVIDENCE}/mobile-390-detail.png`,
    fullPage: false,
  });
  await page.getByRole("button", { name: "关闭作品详情" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("provider credential rejection keeps the connected principal, then recovers", async ({
  page,
}) => {
  await connect(page);
  await setFailure(page, "upstream_auth");

  // A new type context is a fresh upstream read: the provider 401 arrives as
  // a provider failure, never as a rejected API principal.
  await page.getByRole("button", { name: "剧集" }).click();
  await expect(
    page.getByRole("heading", { name: "探索读取失败" }),
  ).toBeVisible();
  const failures = page.getByRole("alert").filter({
    hasText: /探索读取失败|筛选选项读取失败/,
  });
  await expect(failures).toHaveCount(2);
  for (const failure of await failures.all()) {
    await expect(failure).toContainText("数据源拒绝了服务配置的凭据");
    await expect(failure).toContainText("更新后重启服务，再刷新探索。");
    await expect(failure).not.toContainText("in the deployment environment");
  }
  // The rejected credential is the provider's, never this browser's: the real
  // account menu still names the signed-in operator and offers sign-out.
  const accountMenu = page.getByRole("button", { name: "账号菜单" });
  await expect(accountMenu).toBeVisible();
  await accountMenu.click();
  const accountCard = page.getByRole("menu", { name: "账号操作" });
  await expect(accountCard).toBeVisible();
  await expect(accountCard.getByText("viewer", { exact: true })).toBeVisible();
  await expect(
    accountCard.getByRole("menuitem", { name: "退出登录" }),
  ).toBeEnabled();
  await accountMenu.click();
  await expect(accountCard).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "身份被拒绝" })).toHaveCount(
    0,
  );

  await page.screenshot({
    path: `${EVIDENCE}/provider-credential-failure.png`,
    fullPage: false,
  });

  // The stage heals; the same page's own refresh reaches the real read again.
  await setFailure(page, "none");
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(page.getByRole("button", { name: "剧集" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    page.getByRole("button", { name: /北岸列车/ }).first(),
  ).toBeVisible();
});

test("an upstream 500 on search stays bounded and explicit retry recovers", async ({
  page,
}) => {
  await connect(page);
  await setFailure(page, "search_500");
  await page.getByLabel("作品名搜索").fill("午夜法庭");
  await page.getByRole("button", { name: "搜索" }).click();

  await expect(
    page.getByRole("heading", { name: "探索读取失败" }),
  ).toBeVisible();
  await expect(page.getByText("数据源暂时不可用")).toBeVisible();
  await expect(page.getByText(/没有产生任何媒体或任务效果/)).toBeVisible();

  await setFailure(page, "none");
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(page.getByText(/当前关键词「午夜法庭」/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "午夜法庭 (2007)" }),
  ).toBeVisible();
});

test("the retired dashboard address is a client not-found and the whole journey is side-effect free", async ({
  page,
}) => {
  const apiRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/")) {
      apiRequests.push(`${request.method()} ${request.url()}`);
    }
  });

  await connect(page);
  await expect(page.getByRole("button", { name: "电影" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Layered proof: the Python static layer answers the address (SPA
  // compatibility only), the React layer owns the removal with not-found and
  // no read starts. It is never mistaken for a still-supported page.
  const fallback = await page.request.get("/dashboard");
  expect(fallback.status()).toBe(200);
  expect(fallback.headers()["content-type"]).toContain("text/html");
  // Across this navigation no explore read may start: the browse count and
  // the fake-upstream counter both stand still.
  const browseBefore = apiRequests.filter((entry) =>
    entry.includes("explore/browse"),
  ).length;
  const requestsAtNotFound = (await stats(page)).tmdbRequests;
  await page.goto("/dashboard");
  await expect(
    page.getByRole("heading", { name: "Route not found" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Return to Explore" }),
  ).toBeVisible();
  expect(
    apiRequests.filter((entry) => entry.includes("explore/browse")),
  ).toHaveLength(browseBefore);
  expect((await stats(page)).tmdbRequests).toBe(requestsAtNotFound);
  expect(
    apiRequests.filter((entry) => entry.includes("/api/explore/")).length,
  ).toBeGreaterThan(0);

  // Only readable, GET-only explore requests were made, with the authority
  // header never leaking into any URL.
  expect(
    apiRequests.filter((entry) => entry.startsWith("POST")).length,
  ).toBeLessThanOrEqual(1);
  expect(apiRequests.every((entry) => !entry.includes(TOKEN))).toBe(true);

  const after = await stats(page);
  console.log("[final] after tmdb=", after.tmdbRequests);
  // The fake upstream was actually exercised, across only the bounded reads.
  expect(after.tmdbRequests).toBeGreaterThan(baseline.tmdbRequests);
  const allowedRoutes = Object.keys(after.upstreamRoutes);
  expect(
    allowedRoutes.every((route) =>
      /^(discover\/(movie|tv)|search\/(movie|tv)|genre\/(movie|tv)\/list|configuration\/languages|(movie|tv)\/\d+)$/.test(
        route,
      ),
    ),
  ).toBe(true);
  // Zero Storage calls and byte-identical durable effect counts.
  expect(after.storageCalls).toEqual([]);
  expect(after.effects).toEqual(baseline.effects);
});

test("PATCH-20261129-1 preserves explicit numeric API filters and rating sort default", async ({
  page,
}) => {
  await connect(page);
  await expect(page.locator(".mf-explore-card").first()).toBeVisible();
  const result = await page.evaluate(async () => {
    const url =
      "/api/explore/browse?mediaType=movie&page=1&sort=rating&minVotes=2000&minRating=6.5&year=2022";
    const response = await fetch(url);
    return {
      status: response.status,
      applied: (await response.json()).applied,
    };
  });
  expect(result.status).toBe(200);
  expect(result.applied).toMatchObject({
    minVotes: 2000,
    minRating: 6.5,
    year: 2022,
  });
  const ratingSort = page.getByRole("button", { name: "评分优先" });
  await ratingSort.click();
  await expect(ratingSort).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => (await stats(page)).voteFloors)
    .toContain("discover/movie:100");
});

test("search with its own type exits back to the exact browse anchor", async ({
  page,
}) => {
  const browseReads: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes("explore/browse?")) browseReads.push(url);
  });
  await connect(page);
  // A shorter viewport keeps this six-work anchor scrollable so the restored
  // position is a real, non-zero value.
  await page.setViewportSize({ width: 1280, height: 400 });

  // Browse anchor: movies restricted to genre 动作 and original language
  // English — six of the 45 fixture movies match.
  await page
    .getByRole("group", { name: "题材" })
    .getByRole("button", { name: "动作" })
    .click();
  await page
    .getByRole("group", { name: "原始语言" })
    .getByRole("button", { name: "英语" })
    .click();
  await expect(
    page
      .getByRole("group", { name: "原始语言" })
      .getByRole("button", { name: "英语" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".mf-explore-card")).toHaveCount(6);
  const anchorReads = browseReads.length;

  // Enter search from a real browse position: park the page just below the
  // submit button so the click itself needs no scroll adjustment and the
  // captured anchor position is a genuine, non-zero one.
  await page.getByLabel("作品名搜索").fill("午夜");
  await page.evaluate(() => {
    const button = document.querySelector(
      '.mf-explore-search button[type="submit"]',
    ) as HTMLElement;
    const absolute = window.scrollY + button.getBoundingClientRect().top;
    window.scrollTo(0, Math.max(1, absolute - 60));
  });
  const anchorScroll = await page.evaluate(() => window.scrollY);
  expect(anchorScroll).toBeGreaterThan(0);
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.getByText(/搜索模式/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: /午夜法庭/ }).first(),
  ).toBeVisible();

  await page.getByRole("button", { name: "剧集" }).click();
  await expect(
    page.getByRole("button", { name: /午夜厨房/ }).first(),
  ).toBeVisible();
  await expect(page.getByText(/搜索模式.*午夜/)).toBeVisible();

  // A later keyword submission while still searching is a search-only move:
  // it never re-enters browse, so the captured anchor stays untouched.
  await page.getByLabel("作品名搜索").fill("深空回声");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.getByText(/搜索模式.*深空回声/)).toBeVisible();
  // No TV work carries that name: an honest empty search, not a failure.
  await expect(page.getByText(/数据源没有匹配该作品名/)).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 60));

  // Exit: the anchor's type, both filters, its loaded works, its browse
  // position and its cached context are all back.
  await page.getByRole("button", { name: "退出搜索" }).click();
  await expect(
    page
      .getByRole("group", { name: "原始语言" })
      .getByRole("button", { name: "英语" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page
      .getByRole("group", { name: "题材" })
      .getByRole("button", { name: "动作" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page
      .getByRole("group", { name: "原始语言" })
      .getByRole("button", { name: "英语" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".mf-explore-card")).toHaveCount(6);
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBe(anchorScroll);
  await expect.poll(() => browseReads.length).toBe(anchorReads);
});

test("zero-page: empty filters and searches recover in place at desktop and 390px", async ({
  page,
}) => {
  const apiResponses: {
    url: string;
    status: number;
    body: Record<string, unknown>;
  }[] = [];
  page.on("response", async (response) => {
    const url = response.url();
    if (
      !url.includes("/api/explore/") ||
      response.request().method() !== "GET"
    ) {
      return;
    }
    try {
      apiResponses.push({
        url,
        status: response.status(),
        body: (await response.json()) as Record<string, unknown>,
      });
    } catch {
      // A non-JSON response would already fail the UI assertions below.
    }
  });

  await connect(page);
  const before = await stats(page);
  const listPagesBefore = before.upstreamListPages.length;
  await expect(page.getByRole("button", { name: "热度优先" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // A legal filter with no upstream match: the source reports zero total
  // pages, the production adapter exposes one empty display window and the
  // page shows its real empty state instead of a read failure.
  await page
    .getByRole("group", { name: "原始语言" })
    .getByRole("button", { name: "法语" })
    .click();
  await expect(page.getByText("没有符合条件的作品")).toBeVisible();
  await expect(page.getByText("探索读取失败")).toHaveCount(0);
  await expect(
    page.getByRole("status").getByRole("button", { name: "清除条件" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "加载更多" })).toHaveCount(0);
  await page.getByRole("button", { name: "清除条件" }).click();
  await expect(
    page
      .getByRole("group", { name: "题材" })
      .getByRole("button", { name: "全部" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".mf-explore-card").first()).toBeVisible();

  // No keyword matches either type: both are successful, honest empty
  // searches with their own type and keyword, never the failure banner.
  await page.getByLabel("作品名搜索").fill("不存在的银河");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.getByText(/搜索模式/)).toBeVisible();
  await expect(page.getByText(/搜索模式.*不存在的银河/)).toBeVisible();
  await expect(page.getByText(/数据源没有匹配该作品名/)).toBeVisible();
  await expect(page.getByText("探索读取失败")).toHaveCount(0);
  await page.getByRole("button", { name: "剧集" }).click();
  await expect(page.getByText(/搜索模式.*不存在的银河/)).toBeVisible();
  await expect(page.getByText(/数据源没有匹配该作品名/)).toBeVisible();
  await expect(page.getByText("探索读取失败")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "加载更多" })).toHaveCount(0);

  // The same bounded empty journey stays readable at 390px.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText("没有符合条件的作品")).toBeVisible();
  const emptyLayout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(emptyLayout.scrollWidth).toBeLessThanOrEqual(emptyLayout.innerWidth);
  await page.screenshot({
    path: `${EVIDENCE}/zero-page-mobile-390.png`,
    fullPage: false,
  });

  // A changed keyword is a new, real search: TV works come back.
  await page.getByLabel("作品名搜索").fill("北岸");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.getByText(/搜索模式.*北岸/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: /北岸列车/ }).first(),
  ).toBeVisible();
  await expect(page.getByText("没有符合条件的作品")).toHaveCount(0);

  // Exiting search restores the exact browse context and works it had before.
  await page.getByRole("button", { name: "退出搜索" }).click();
  await expect(
    page
      .getByRole("group", { name: "题材" })
      .getByRole("button", { name: "全部" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".mf-explore-card").first()).toBeVisible();

  // The browser saw the real API 200 with the internal empty window fields;
  // the harness records the upstream zero-page answer before normalization.
  const emptyBrowse = apiResponses.filter((entry) => {
    const params = new URL(entry.url).searchParams;
    return (
      entry.url.includes("/api/explore/browse") &&
      params.get("originalLanguage") === "fr"
    );
  });
  await expect.poll(() => emptyBrowse.length).toBeGreaterThan(0);
  for (const entry of emptyBrowse) {
    expect(entry.status).toBe(200);
    expect(entry.body).toMatchObject({
      page: 1,
      totalPages: 1,
      totalResults: 0,
      items: [],
      hasMore: false,
      applied: {
        mediaType: "movie",
        page: 1,
        sort: "popular",
        originalLanguage: "fr",
      },
    });
    expect(entry.body.error).toBeUndefined();
  }

  const zeroSearches = apiResponses.filter((entry) => {
    const params = new URL(entry.url).searchParams;
    return (
      entry.url.includes("/api/explore/search") &&
      params.get("query") === "不存在的银河"
    );
  });
  await expect.poll(() => zeroSearches.length).toBe(2);
  expect(
    new Set(
      zeroSearches.map((entry) =>
        new URL(entry.url).searchParams.get("mediaType"),
      ),
    ),
  ).toEqual(new Set(["movie", "tv"]));
  for (const entry of zeroSearches) {
    expect(entry.status).toBe(200);
    expect(entry.body).toMatchObject({
      page: 1,
      totalPages: 1,
      totalResults: 0,
      items: [],
      hasMore: false,
      applied: {
        page: 1,
        query: "不存在的银河",
      },
    });
    expect(entry.body.error).toBeUndefined();
  }

  const after = await stats(page);
  const newListPages = after.upstreamListPages.slice(listPagesBefore);
  expect(newListPages).toContainEqual(
    expect.objectContaining({
      route: "discover/movie",
      totalPages: 0,
      totalResults: 0,
    }),
  );
  expect(newListPages).toContainEqual(
    expect.objectContaining({
      route: "search/movie",
      totalPages: 0,
      totalResults: 0,
    }),
  );
  expect(newListPages).toContainEqual(
    expect.objectContaining({
      route: "search/tv",
      totalPages: 0,
      totalResults: 0,
    }),
  );
  expect(
    newListPages.some(
      (entry) => entry.route === "search/tv" && entry.totalResults > 0,
    ),
  ).toBe(true);

  // The whole empty journey had no Storage call and no durable business effect.
  expect(after.storageCalls).toEqual([]);
  expect(after.effects).toEqual(before.effects);
});

test("a failed filter catalog shows its recovery entry beside the working list", async ({
  page,
}) => {
  // Fail only catalog reads. The movie catalog is already served from the
  // provider's process cache (read by earlier journeys in this file), so the
  // real cold failure lands on the freshly-requested TV catalog right after
  // the type switch — a normal entry point into a first catalog read.
  await setFailure(page, "genre_503");
  await connect(page);

  await page.getByRole("button", { name: "剧集" }).click();
  // The TV work list is read successfully while its catalog fails.
  await expect(page.getByRole("button", { name: "剧集" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator(".mf-explore-card").first()).toBeVisible();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("筛选选项读取失败");
  await expect(
    alert.getByRole("button", { name: "重新读取筛选选项" }),
  ).toBeVisible();
  // Not an empty catalog: the select states the failure and stays disabled.
  const genreGroup = page.getByRole("group", { name: "题材" });
  await expect(
    genreGroup.getByRole("button", { name: "筛选选项读取失败" }),
  ).toBeDisabled();
  const matchesBefore = await page.locator(".mf-explore-card").count();
  expect(matchesBefore).toBeGreaterThan(0);

  const discoversBefore =
    (await stats(page)).upstreamRoutes["discover/tv"] ?? 0;
  // The upstream heals; only the catalog re-read runs.
  await setFailure(page, "none");
  await page.getByRole("button", { name: "重新读取筛选选项" }).click();
  await expect(
    genreGroup.getByRole("button", { name: "动作与冒险" }),
  ).toBeEnabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
  const discoversAfter = (await stats(page)).upstreamRoutes["discover/tv"] ?? 0;
  expect(discoversAfter).toBe(discoversBefore);
  await expect(page.locator(".mf-explore-card")).toHaveCount(matchesBefore);

  // The recovered catalog really offers its genres through the normal
  // selection entry, condition applied end to end.
  await genreGroup.getByRole("button", { name: "动作与冒险" }).click();
  await expect(
    page.getByRole("button", { name: "动作与冒险" }),
  ).toHaveAttribute("aria-pressed", "true");

  // Cleanup so this mode can never leak into a later test.
  await setFailure(page, "none");
});

test("the detail card shows the real backdrop, episode counts and one compact TMDB action", async ({
  page,
}) => {
  await connect(page);

  // The one attribution card is reachable from the sidebar; its approved
  // local logo really renders under the static CSP, and the exact notice and
  // link-back are readable and focusable.
  const aboutEntry = page.getByRole("button", { name: "关于与鸣谢" });
  await aboutEntry.click();
  const about = page.getByRole("dialog");
  const attribution = about.getByRole("region", {
    name: "数据来源与署名",
  });
  await expect(attribution).toBeVisible();
  await expect(
    attribution.getByText(
      "This product uses the TMDB API but is not endorsed or certified by TMDB.",
    ),
  ).toBeVisible();
  const logo = attribution.getByRole("img", { name: "TMDB" });
  await expect(logo).toHaveAttribute("src", /\/tmdb-logo\.svg$/);
  await expect
    .poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  const tmdbLink = attribution.getByRole("link", { name: /访问 TMDB 首页/ });
  await expect(tmdbLink).toHaveAttribute("href", "https://www.themoviedb.org");
  await tmdbLink.focus();
  await expect(tmdbLink).toBeFocused();
  await page.waitForTimeout(260);
  await page.screenshot({
    path: `${EVIDENCE}/PATCH-20261108-1-desktop-about.png`,
    fullPage: false,
  });
  await about.getByRole("button", { name: "关闭关于与鸣谢" }).click();
  await expect(about).toHaveCount(0);
  await expect(aboutEntry).toBeFocused();

  // Movie detail: the real backdrop at the fixed w780 rendition.
  await page.getByRole("button", { name: "深空回声 (1995)" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.locator(".mf-explore-detail-backdrop img"),
  ).toHaveAttribute("src", /^https:\/\/image\.tmdb\.org\/t\/p\/w780\//);
  await expect(dialog.getByText("片长")).toBeVisible();
  const detailLink = dialog.getByRole("link", { name: "在 TMDB 查看" });
  await expect(detailLink).toHaveAttribute(
    "href",
    /^https:\/\/www\.themoviedb\.org\/movie\/\d+$/,
  );
  await expect(detailLink.locator("img")).toHaveAttribute(
    "src",
    /\/tmdb-logo\.svg$/,
  );
  await expect(
    dialog.getByText(
      "This product uses the TMDB API but is not endorsed or certified by TMDB.",
    ),
  ).toHaveCount(0);
  await expect(dialog.getByText(/信息来自 TMDB,与本地媒体库无关/)).toHaveCount(
    0,
  );
  await page.screenshot({
    path: `${EVIDENCE}/desktop-detail-backdrop.png`,
    fullPage: false,
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // The TV work of the same journey carries season AND episode counts.
  await page.getByRole("button", { name: "剧集" }).click();
  await page
    .getByRole("button", { name: /北岸列车/ })
    .first()
    .click();
  await expect(page.getByRole("dialog").getByText("1 季")).toBeVisible();
  await expect(page.getByRole("dialog").getByText("12 集")).toBeVisible();
  await page.screenshot({
    path: `${EVIDENCE}/desktop-tv-detail-episodes.png`,
    fullPage: false,
  });
  await page.getByRole("button", { name: "关闭作品详情" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("PATCH-20261129-1 caps the live window, reads backwards and restores the search anchor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  await connect(page);
  const cards = page.locator(".mf-explore-grid button");
  await expect(cards).toHaveCount(20);
  await scrollToExploreEnd(page);
  await expect(cards).toHaveCount(40);
  const search = page.getByLabel("作品名搜索");
  await search.fill("续载长列表");
  const anchorTop = await cards.nth(20).evaluate((card) => {
    window.scrollBy(0, card.getBoundingClientRect().top - 180);
    return card.getBoundingClientRect().top;
  });
  await search.evaluate((input: HTMLInputElement) =>
    input.form?.requestSubmit(),
  );
  await expect(cards).toHaveCount(20);
  await expect(page.getByText(/搜索模式.*续载长列表/)).toBeVisible();
  let maxHeight = 0;
  for (let batch = 2; batch <= 20; batch++) {
    await scrollToExploreEnd(page);
    await expect(
      page.locator(
        `[data-explore-work="tmdb-movie-${800000 + (batch - 1) * 20}"]`,
      ),
    ).toBeAttached();
    expect(await cards.count()).toBeLessThanOrEqual(80);
    const height = await page.evaluate(
      () => document.documentElement.scrollHeight,
    );
    if (batch === 4) maxHeight = height;
    if (batch > 4) expect(height).toBeLessThanOrEqual(maxHeight + 100);
  }

  // Three preceding batches are still in the browser window; additional
  // backward reads eventually have to reach beyond the 16-page query cache.
  for (let batch = 16; batch >= 1; batch--) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(
      page.locator(
        `[data-explore-work="tmdb-movie-${800000 + (batch - 1) * 20}"]`,
      ),
    ).toBeAttached();
    expect(await cards.count()).toBeLessThanOrEqual(80);
  }
  await scrollToExploreEnd(page);
  await expect(
    page.locator('[data-explore-work="tmdb-movie-800080"]'),
  ).toBeAttached();
  await page.getByRole("button", { name: "退出搜索" }).click();
  await expect(search).toBeFocused();
  await expect(
    page.getByRole("button", { name: "深空回声 (1995)" }),
  ).toBeAttached();
  await expect(cards).toHaveCount(40);
  await expect
    .poll(() =>
      cards.nth(20).evaluate((card) => card.getBoundingClientRect().top),
    )
    .toBeCloseTo(anchorTop, 0);
  await expect(page.getByText(/搜索模式/)).toHaveCount(0);
});

test("PATCH-20261129-1 releases a completed later batch so the earlier edge still reads", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  const searchPages: number[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/api/explore/search")) {
      searchPages.push(Number(url.searchParams.get("page")));
    }
  });
  await connect(page);
  const cards = page.locator(".mf-explore-grid button");
  const search = page.getByLabel("作品名搜索");
  await search.fill("续载长列表");
  await search.evaluate((input: HTMLInputElement) =>
    input.form?.requestSubmit(),
  );
  await expect(cards).toHaveCount(20);
  await expect(page.getByText(/搜索模式.*续载长列表/)).toBeVisible();

  // Read pages 2–4, then slow-read page 5 and page 6: the live window is
  // pages 2–5 and page 1 has left it while the sixth batch is in flight.
  for (let pageNumber = 2; pageNumber <= 4; pageNumber++) {
    await scrollToExploreEnd(page);
    await expect(
      page.locator(
        `[data-explore-work="tmdb-movie-${800000 + (pageNumber - 1) * 20}"]`,
      ),
    ).toBeAttached();
  }

  try {
    await setFailure(page, "slow_page_2");
    const sixthBatch = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname.endsWith("/api/explore/search") &&
        url.searchParams.get("page") === "6" &&
        response.status() === 200
      );
    });
    await scrollToExploreEnd(page);
    await expect(
      page.locator('[data-explore-work="tmdb-movie-800080"]'),
    ).toBeAttached();
    await expect(
      page.locator('[data-explore-work="tmdb-movie-800000"]'),
    ).toHaveCount(0);

    // Start the sixth batch from its own edge entry (page 5 stays adopted),
    // then return into the window before the slow response arrives.
    const later = page.getByRole("button", { name: "加载更多" });
    await later.evaluate((button) =>
      (button as HTMLElement).focus({ preventScroll: true }),
    );
    await later.press("Enter");
    await expect(page.getByText("正在加载更多作品…")).toBeVisible();

    // Move into the live window while the sixth batch is in flight: the
    // second row of page 2 stays visible (so adopting page 6 would recycle a
    // row the reader can still see), while the earlier edge stays above the
    // viewport so only its keyboard entry can choose the batch above.
    await page.evaluate(() => {
      const card = document.querySelector<HTMLElement>(
        '[data-explore-work="tmdb-movie-800025"]',
      );
      if (!card) throw new Error("the live window is missing its first rows");
      window.scrollTo(
        0,
        card.getBoundingClientRect().top + window.scrollY - 100,
      );
    });
    expect((await sixthBatch).status()).toBe(200);

    // The returned page 6 waits in the bounded page cache: the window still
    // shows pages 2–5 unchanged, and the earlier edge is usable again.
    await expect(
      page.locator('[data-explore-work="tmdb-movie-800000"]'),
    ).toHaveCount(0);
    const earlier = page.getByRole("button", {
      name: "加载较早作品",
      includeHidden: true,
    });
    await expect(earlier).toHaveAttribute("aria-disabled", "false");
    await earlier.evaluate((button) =>
      (button as HTMLElement).focus({ preventScroll: true }),
    );
    const anchorTop = await page
      .locator('[data-explore-work="tmdb-movie-800025"]')
      .evaluate((card) => card.getBoundingClientRect().top);
    await expect(earlier).toBeFocused();
    await earlier.press("Enter");

    // The earlier batch is read from its own cache, prepended to the same
    // window, and the work that was being read keeps its viewport offset.
    await expect(
      page.locator('[data-explore-work="tmdb-movie-800000"]'),
    ).toBeAttached();
    await expect(earlier).toHaveCount(0);
    await expect(cards.first()).toBeFocused();
    await expect
      .poll(() =>
        page
          .locator('[data-explore-work="tmdb-movie-800025"]')
          .evaluate((card) => card.getBoundingClientRect().top),
      )
      .toBeCloseTo(anchorTop, 0);

    // The six batches stay reachable: earlier content is read from cache,
    // then the tail continues to the already-returned sixth batch.
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(
      page.locator('[data-explore-work="tmdb-movie-800000"]'),
    ).toBeInViewport();
    await scrollToExploreEnd(page);
    await expect(
      page.locator('[data-explore-work="tmdb-movie-800080"]'),
    ).toBeAttached();
    await scrollToExploreEnd(page);
    await expect(
      page.locator('[data-explore-work="tmdb-movie-800100"]'),
    ).toBeAttached();
    expect(searchPages).toEqual([1, 2, 3, 4, 5, 6]);
  } finally {
    await setFailure(page, "none");
  }
});

test("PATCH-20261129-1 slow and failed batches keep successful cards and retry alone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  const requests: number[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/explore/browse?")) {
      requests.push(Number(new URL(request.url()).searchParams.get("page")));
    }
  });
  await connect(page);
  const cards = page.locator(".mf-explore-grid button");
  await expect(cards).toHaveCount(20);
  try {
    await setFailure(page, "slow_page_2");
    const y = await scrollToExploreEnd(page);
    await expect(page.getByText("正在加载更多作品…")).toBeVisible();
    await expect(cards).toHaveCount(20);
    await expect(cards).toHaveCount(40);
    expect(await page.evaluate(() => window.scrollY)).toBe(y);

    await setFailure(page, "page_500");
    await page.getByRole("button", { name: "加载更多" }).evaluate((button) => {
      button.focus({ preventScroll: true });
    });
    await scrollToExploreEnd(page);
    const retry = page.getByRole("button", { name: "重试加载" });
    await expect(retry).toBeVisible();
    await expect(retry).toBeFocused();
    await expect(cards).toHaveCount(40);
    await expect(page.getByText(/已加载的作品仍可浏览/)).toBeVisible();
    expect(requests).toEqual([1, 2, 3]);

    await setFailure(page, "none");
    await retry.press("Enter");
    await expect(cards).toHaveCount(45);
    await expect(page.getByText("已浏览全部 45 个结果。")).toBeVisible();
    expect(requests).toEqual([1, 2, 3, 3]);
    await expect(page.getByRole("button", { name: "加载更多" })).toHaveCount(0);
    await expect(cards.last()).toBeFocused();
  } finally {
    await setFailure(page, "none");
  }
});

test("the detail body really scrolls to its end while the background stays still", async ({
  page,
}) => {
  await connect(page);
  await page.setViewportSize({ width: 390, height: 600 });

  for (const scheme of ["dark", "light"] as const) {
    await selectScheme(page, scheme);
    // The dedicated long-overview fixture (harness movie index 1).
    const opener = page.getByRole("button", { name: "城市边缘的光 (1998)" });
    // The real click happens on the visible card: park it first so the anchor
    // captured here is the position the operator actually clicked from.
    await opener.scrollIntoViewIfNeeded();
    const backgroundBefore = await page.evaluate(() => window.scrollY);
    await opener.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText(/第 20 段/)).toBeVisible();
    const body = page.locator(".mf-modal-body.mf-explore-detail");
    const frame = body.locator("xpath=..");
    const cue = frame.locator(".mf-scroll-cue-y");

    const initial = await body.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      range: element.scrollHeight - element.clientHeight,
      overflowY: getComputedStyle(element).overflowY,
      scrollbar: getComputedStyle(element).scrollbarWidth,
    }));
    // The content really exceeds the card and the body is the reading column.
    expect(initial.overflowY).toBe("auto");
    expect(initial.range).toBeGreaterThan(400);
    // The shared rail owns this body too, so no classic scrollbar takes width.
    expect(initial.scrollbar).toBe("none");
    expect(await cue.getAttribute("data-available")).toBe("true");
    expect(await cue.getAttribute("data-visible")).toBe("false");

    // Wheel over the card: a real offset change reveals the designed rail,
    // the page behind it never moves, and the rail fades after settling.
    const box = await body.boundingBox();
    if (box === null) throw new Error("detail body has no visible box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 155);
    await expect
      .poll(() => body.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    expect(await cue.getAttribute("data-visible")).toBe("true");
    await expect
      .poll(() => cue.getAttribute("data-visible"), { timeout: 4_000 })
      .toBe("false");
    expect(await page.evaluate(() => window.scrollY)).toBe(backgroundBefore);

    let atEnd = false;
    for (let index = 0; index < 40 && !atEnd; index += 1) {
      await page.mouse.wheel(0, 800);
      atEnd = await body.evaluate(
        (element) =>
          element.scrollTop + element.clientHeight >= element.scrollHeight - 4,
      );
    }
    expect(atEnd).toBe(true);
    // The TMDB link at the very end of the body is reachable after the wheel.
    const link = dialog.getByRole("link", { name: "在 TMDB 查看" });
    await expect(link).toBeInViewport();
    // The header title and close affordance stay visible above the scrolling
    // body rather than scrolling away with it.
    await expect(
      dialog.getByRole("heading", { name: "城市边缘的光" }),
    ).toBeInViewport();
    await expect(
      dialog.getByRole("button", { name: "关闭作品详情" }),
    ).toBeInViewport();
    await page.screenshot({
      path: `${EVIDENCE}/detail-scrolled-to-end-${scheme}-390x600.png`,
      fullPage: false,
    });

    // Close returns focus to the exact opener without moving the list behind.
    await dialog.getByRole("button", { name: "关闭作品详情" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(backgroundBefore);
  }

  // A short work keeps a compact body: no overflow means no rail at all.
  const shortOpener = page.getByRole("button", { name: "深空回声 (1995)" });
  await shortOpener.scrollIntoViewIfNeeded();
  const shortBackground = await page.evaluate(() => window.scrollY);
  await shortOpener.click();
  const shortDialog = page.getByRole("dialog");
  await expect(
    shortDialog.getByRole("heading", { name: "深空回声" }),
  ).toBeVisible();
  const shortBody = page.locator(".mf-modal-body.mf-explore-detail");
  const shortCue = shortBody.locator("xpath=..").locator(".mf-scroll-cue-y");
  const shortRange = await shortBody.evaluate(
    (element) => element.scrollHeight - element.clientHeight,
  );
  expect(shortRange).toBeLessThanOrEqual(1);
  expect(await shortCue.getAttribute("data-available")).toBe("false");
  await shortDialog.getByRole("button", { name: "关闭作品详情" }).click();
  await expect(shortDialog).toHaveCount(0);
  await expect(shortOpener).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(shortBackground);

  // The same shared body region owns the other self-scrolling modal: the
  // compact attribution card keeps no rail until its content really overflows.
  await page.getByRole("button", { name: "打开菜单", exact: true }).click();
  const aboutEntry = page.getByRole("button", { name: "关于与鸣谢" });
  await aboutEntry.click();
  const about = page.getByRole("dialog");
  await expect(
    about.getByRole("heading", { name: "关于与鸣谢" }),
  ).toBeVisible();
  const aboutBody = about.locator(".mf-about-body");
  const aboutFrame = aboutBody.locator("xpath=..");
  expect(aboutFrame.getAttribute("class")).resolves.toContain(
    "mf-scroll-frame",
  );
  expect(
    await aboutBody.evaluate(
      (element) => element.scrollHeight - element.clientHeight,
    ),
  ).toBeLessThanOrEqual(1);
  expect(
    await aboutFrame.locator(".mf-scroll-cue-y").getAttribute("data-available"),
  ).toBe("false");
  await about.getByRole("button", { name: "关闭关于与鸣谢" }).click();
  await expect(about).toHaveCount(0);
  await expect(aboutEntry).toBeFocused();
});

test("genre filters wrap on narrow Explore and remain selectable in both themes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await connect(page);

  const genres = page.getByRole("group", { name: "题材", exact: true });
  const last = genres.getByRole("button", { name: "科幻与奇幻", exact: true });
  const horizontalOverflow = () =>
    genres.evaluate((element) =>
      Math.max(
        element.scrollWidth - element.clientWidth,
        document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    );

  for (const scheme of ["dark", "light"] as const) {
    await selectScheme(page, scheme);
    await page.getByRole("button", { name: "剧集", exact: true }).click();
    await expect(last).toBeInViewport();
    expect(await horizontalOverflow()).toBeLessThanOrEqual(1);
    expect(
      await genres.evaluate((element) => {
        const rows = [...element.querySelectorAll("button")].map(
          (button) => button.getBoundingClientRect().top,
        );
        return new Set(rows).size;
      }),
    ).toBeGreaterThan(1);

    const filtered = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === "/api/explore/browse" &&
        url.searchParams.get("genreId") === "10765" &&
        response.ok()
      );
    });
    await last.click();
    await filtered;
    await expect(last).toHaveAttribute("aria-pressed", "true");

    await page.screenshot({
      path: `${EVIDENCE}/explore-genre-wrap-${scheme}-390x600.png`,
      fullPage: false,
    });
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(last).toBeInViewport();
  expect(await horizontalOverflow()).toBeLessThanOrEqual(1);
});

test("PATCH-20261129-1 animates only newly loaded posters, respecting reduced motion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  const fixture = await connect(page);
  await expect(page.locator(".mf-explore-grid button")).toHaveCount(20);
  fixture.delayOnce("harness-movie-20.jpg", 400);
  await page.evaluate(() => {
    document.addEventListener("animationstart", (event) => {
      const target = event.target;
      if (
        event.animationName === "mf-explore-poster-in" &&
        target instanceof HTMLImageElement
      ) {
        const style = getComputedStyle(target);
        target.dataset.observedAnimation = `${style.animationDuration} ${style.animationTimingFunction}`;
      }
    });
  });
  await scrollToExploreEnd(page);
  const work = page.locator('[data-explore-work="tmdb-movie-603020"]');
  await expect(work).toBeAttached();
  await expect(work.locator(".mf-explore-image-skeleton")).toBeAttached();
  const image = work.locator("img");
  await expect(image).toHaveAttribute(
    "data-observed-animation",
    "0.3s cubic-bezier(0.4, 0, 0.2, 1)",
  );
  await expect(page.locator(".mf-explore-grid")).toHaveCSS(
    "animation-name",
    "none",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(image).toHaveCSS("animation-name", "none");
});

async function backgroundAnchor(
  page: Page,
  locator: ReturnType<Page["locator"]>,
): Promise<{ x: number; y: number; scrollY: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("the background work has no visible box");
  return {
    x: Math.round(box.x),
    y: Math.round(box.y),
    scrollY: Math.round(await page.evaluate(() => window.scrollY)),
  };
}

function expectAnchored(
  actual: { x: number; y: number; scrollY: number },
  expected: { x: number; y: number; scrollY: number },
): void {
  expect(Math.abs(actual.scrollY - expected.scrollY)).toBeLessThanOrEqual(1);
  expect(Math.abs(actual.x - expected.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(actual.y - expected.y)).toBeLessThanOrEqual(1);
}

interface DetailGeometry {
  readonly card: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly header: { readonly y: number; readonly height: number };
  readonly body: {
    readonly y: number;
    readonly height: number;
    readonly bottom: number;
  };
  readonly factsTop: number;
  readonly overviewTop: number;
  readonly posterWidth: number;
  readonly posterHeight: number;
  readonly backdropHeight: number | null;
  readonly backdropPosition: string | null;
  readonly backdropPointerEvents: string | null;
  readonly hasBackdropImage: boolean;
}

/** Real rectangles of the settled card, its reading body and the backdrop. */
async function detailGeometry(page: Page): Promise<DetailGeometry> {
  return page.evaluate(() => {
    const card = document.querySelector<HTMLElement>(
      ".mf-modal-card.mf-explore-detail-card",
    );
    const header = document.querySelector<HTMLElement>(
      ".mf-explore-detail-card > .mf-modal-header",
    );
    const body = document.querySelector<HTMLElement>(
      ".mf-modal-body.mf-explore-detail",
    );
    const facts = document.querySelector<HTMLElement>(
      ".mf-explore-detail-facts",
    );
    const overview = document.querySelector<HTMLElement>(
      ".mf-explore-detail-overview",
    );
    const poster = document.querySelector<HTMLElement>(
      ".mf-explore-detail-poster, .mf-explore-detail-art > .mf-explore-poster",
    );
    const backdrop = document.querySelector<HTMLElement>(
      ".mf-explore-detail-backdrop",
    );
    if (card === null || header === null || body === null) {
      throw new Error("detail card geometry is incomplete");
    }
    const cardBox = card.getBoundingClientRect();
    const headerBox = header.getBoundingClientRect();
    const bodyBox = body.getBoundingClientRect();
    const factsBox = facts?.getBoundingClientRect() ?? null;
    const overviewBox = overview?.getBoundingClientRect() ?? null;
    const posterBox = poster?.getBoundingClientRect() ?? null;
    const backdropBox = backdrop?.getBoundingClientRect() ?? null;
    const style = backdrop === null ? null : getComputedStyle(backdrop);
    return {
      card: {
        x: cardBox.x,
        y: cardBox.y,
        width: cardBox.width,
        height: cardBox.height,
      },
      header: { y: headerBox.y, height: headerBox.height },
      body: {
        y: bodyBox.y,
        height: bodyBox.height,
        bottom: bodyBox.bottom,
      },
      factsTop: factsBox?.top ?? Number.NaN,
      overviewTop: overviewBox?.top ?? Number.NaN,
      posterWidth: posterBox?.width ?? Number.NaN,
      posterHeight: posterBox?.height ?? Number.NaN,
      backdropHeight: backdropBox?.height ?? null,
      backdropPosition: style?.position ?? null,
      backdropPointerEvents: style?.pointerEvents ?? null,
      hasBackdropImage:
        backdrop?.querySelector<HTMLImageElement>("img") !== null,
    };
  });
}

function parseCssRgba(value: string): [number, number, number, number] {
  const match = /rgba?\(([^)]+)\)/.exec(value);
  if (match === null) throw new Error(`unexpected colour ${value}`);
  const parts = match[1]
    .split(",")
    .map((part) => Number.parseFloat(part.trim()))
    .filter((part) => Number.isFinite(part));
  if (parts.length < 3) throw new Error(`unexpected colour ${value}`);
  return [parts[0], parts[1], parts[2], parts[3] ?? 1];
}

function composite(
  foreground: [number, number, number, number],
  background: [number, number, number],
): [number, number, number] {
  const alpha = foreground[3];
  return [
    foreground[0] * alpha + background[0] * (1 - alpha),
    foreground[1] * alpha + background[1] * (1 - alpha),
    foreground[2] * alpha + background[2] * (1 - alpha),
  ];
}

function channelLuminance(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045
    ? value / 12.92
    : Math.pow((value + 0.055) / 1.055, 2.4);
}

function luminance(colour: [number, number, number]): number {
  return (
    0.2126 * channelLuminance(colour[0]) +
    0.7152 * channelLuminance(colour[1]) +
    0.0722 * channelLuminance(colour[2])
  );
}

function contrastRatio(
  first: [number, number, number],
  second: [number, number, number],
): number {
  const lighter = Math.max(luminance(first), luminance(second));
  const darker = Math.min(luminance(first), luminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

/** Header text and its scrim, resolved from the real rendered card. */
async function headerColors(page: Page): Promise<{
  scrim: string;
  title: string;
  description: string;
  close: string;
}> {
  return page.evaluate(() => {
    const header = document.querySelector<HTMLElement>(
      ".mf-explore-detail-card > .mf-modal-header",
    );
    const title = header?.querySelector<HTMLElement>("h2") ?? null;
    const description = header?.querySelector<HTMLElement>("p") ?? null;
    const close = header?.querySelector<HTMLElement>(".mf-modal-close") ?? null;
    if (
      header === null ||
      title === null ||
      description === null ||
      close === null
    ) {
      throw new Error("detail header is incomplete");
    }
    const style = getComputedStyle(header);
    return {
      scrim: style.backgroundColor,
      title: getComputedStyle(title).color,
      description: getComputedStyle(description).color,
      close: getComputedStyle(close).color,
    };
  });
}

function usableHeaderContrast(scrim: string, text: string): number {
  const background = parseCssRgba(scrim);
  const foreground = parseCssRgba(text);
  return Math.min(
    contrastRatio(composite(background, [255, 255, 255]), [
      foreground[0],
      foreground[1],
      foreground[2],
    ]),
    contrastRatio(composite(background, [0, 0, 0]), [
      foreground[0],
      foreground[1],
      foreground[2],
    ]),
  );
}

test("PATCH-20261129-1 narrow language pills wrap and the slider works by touch", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await connect(page);
  const language = page.getByRole("group", { name: "原始语言" });
  await expect(language.getByRole("button", { name: "英语" })).toBeVisible();
  expect(
    await language.evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(1);
  const slider = page.getByRole("slider", { name: "最低评分" });
  await expect(slider).toBeVisible();
  await expect(slider).toHaveCSS("appearance", "none");
  await expect(slider.locator("..")).toHaveCSS("border-radius", "999px");
  await page.screenshot({
    path: `${EVIDENCE}/PATCH-20261129-1-mobile-filters.png`,
  });
  const bounds = (await slider.boundingBox())!;
  const device = await page.context().newCDPSession(page);
  await device.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const request = page.waitForRequest(
    (entry) =>
      entry.url().includes("/api/explore/browse?") &&
      new URL(entry.url()).searchParams.has("minRating"),
  );
  await device.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { x: bounds.x + bounds.width * 0.6, y: bounds.y + bounds.height / 2 },
    ],
  });
  await device.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  expect(new URL((await request).url()).searchParams.get("minRating")).toBe(
    "6",
  );
  await expect(slider).toHaveValue("6");
  await expect(
    page
      .locator(".mf-explore-filter-board")
      .getByRole("button", { name: "清除条件" }),
  ).toHaveCount(0);
  await expect(page.getByRole("link", { name: "TMDB" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
});

test("a cold detail can close before the reply without moving the list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await connect(page);
  await expect(page.locator(".mf-explore-card")).toHaveCount(20);
  const opener = page.locator(".mf-explore-card").nth(9);
  await opener.scrollIntoViewIfNeeded();
  const before = await backgroundAnchor(page, opener);
  expect(before.scrollY).toBeGreaterThan(0);

  let releaseDetail!: () => void;
  const reply = new Promise<void>((resolve) => {
    releaseDetail = resolve;
  });
  await page.route("**/api/explore/movie/*", async (route) => {
    await reply;
    await route.continue();
  });
  try {
    await opener.click();
    const dialog = page.getByRole("dialog");
    const skeleton = dialog.locator(".mf-explore-detail-skeleton");
    await expect(skeleton).toBeVisible();
    await expect(skeleton).toHaveCSS("animation-name", "none");
    await dialog.getByRole("button", { name: "关闭作品详情" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    expectAnchored(await backgroundAnchor(page, opener), before);
  } finally {
    releaseDetail();
  }
});

test("PATCH-20261108-1 a non-top detail keeps the background anchored through loading, close and history", async ({
  page,
}) => {
  await connect(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator(".mf-explore-card")).toHaveCount(20);

  // Hold the real movie-detail answer only while the loading frame is
  // observed; the response still comes from the real Python harness.
  let releaseDetail: (() => void) | null = null;
  await page.route("**/api/explore/movie/*", async (route) => {
    await new Promise<void>((resolve) => {
      releaseDetail = resolve;
    });
    await route.continue();
  });

  const opener = page.locator(".mf-explore-card").nth(9);
  await opener.scrollIntoViewIfNeeded();
  const before = await backgroundAnchor(page, opener);
  expect(before.scrollY).toBeGreaterThan(0);
  await opener.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const title = await opener.locator(".mf-explore-card-title").innerText();
  await expect(
    dialog.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("img", { name: `${title} 海报` }),
  ).toBeVisible();
  const skeleton = dialog.locator(".mf-explore-detail-skeleton");
  await expect(skeleton).toBeVisible();
  await expect(dialog.getByText(/正在读取准确作品信息/)).toHaveCount(0);
  await expect(dialog.getByRole("status")).toHaveClass("mf-visually-hidden");
  await expect(dialog.getByRole("status")).toHaveCSS("width", "1px");
  expectAnchored(await backgroundAnchor(page, opener), before);
  await page.screenshot({
    path: `${EVIDENCE}/PATCH-20261108-1-midlist-detail-loading.png`,
    fullPage: false,
  });

  if (releaseDetail === null) {
    throw new Error("the exact movie detail read never started");
  }
  (releaseDetail as () => void)();
  await expect(
    dialog.getByRole("link", { name: "在 TMDB 查看" }),
  ).toBeVisible();
  await expect(skeleton).toHaveCount(0);
  expectAnchored(await backgroundAnchor(page, opener), before);
  await page.waitForTimeout(260);
  expectAnchored(await backgroundAnchor(page, opener), before);

  // The body, not the page behind it, reaches the compact TMDB tail.
  const body = page.locator(".mf-modal-body.mf-explore-detail");
  await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(
    dialog.getByRole("link", { name: "在 TMDB 查看" }),
  ).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(before.scrollY);
  await page.screenshot({
    path: `${EVIDENCE}/PATCH-20261108-1-midlist-detail-tail.png`,
    fullPage: false,
  });

  await dialog.getByRole("button", { name: "关闭作品详情" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  expectAnchored(await backgroundAnchor(page, opener), before);

  // Browser Back closes the card and Browser Forward reopens it on the same
  // list position; Escape is the final close path.
  await opener.click();
  await expect(dialog).toBeVisible();
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  expectAnchored(await backgroundAnchor(page, opener), before);
  await page.goForward();
  await expect(dialog).toBeVisible();
  expectAnchored(await backgroundAnchor(page, opener), before);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expectAnchored(await backgroundAnchor(page, opener), before);
  await expect(opener).toBeFocused();

  // A different TV work at the bottom of a short 390px viewport keeps the
  // same anchor while its long body is read to the end.
  await page.setViewportSize({ width: 390, height: 600 });
  await page
    .getByRole("group", { name: "作品类型" })
    .getByRole("button", {
      name: "剧集",
    })
    .click();
  await expect(page.locator(".mf-explore-card")).toHaveCount(20);
  const tvOpener = page.getByRole("button", {
    name: "孤岛来信 第 2 部 (2007)",
  });
  await expect(tvOpener).toBeVisible();
  await tvOpener.scrollIntoViewIfNeeded();
  const tvBefore = await backgroundAnchor(page, tvOpener);
  expect(tvBefore.scrollY).toBeGreaterThan(0);
  // Press the visible poster exactly where it is; a locator click could
  // auto-scroll the card once more and invalidate the captured anchor.
  const tvBox = await tvOpener.boundingBox();
  if (tvBox === null) throw new Error("the TV work has no visible box");
  await page.mouse.click(tvBox.x + tvBox.width / 2, tvBox.y + 20);
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: "在 TMDB 查看" }),
  ).toBeVisible();
  expectAnchored(await backgroundAnchor(page, tvOpener), tvBefore);
  await page.waitForTimeout(260);
  expectAnchored(await backgroundAnchor(page, tvOpener), tvBefore);
  await page.locator(".mf-modal-body.mf-explore-detail").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(
    dialog.getByRole("link", { name: "在 TMDB 查看" }),
  ).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(tvBefore.scrollY);
  await page.screenshot({
    path: `${EVIDENCE}/PATCH-20261108-1-mobile-short-detail-tail.png`,
    fullPage: false,
  });
  await dialog.getByRole("button", { name: "关闭作品详情" }).click();
  await expect(dialog).toHaveCount(0);
  expectAnchored(await backgroundAnchor(page, tvOpener), tvBefore);
});

test("PATCH-20261108-2 Explore content keeps the compact edge at 1440, 1920 and 390", async ({
  page,
}) => {
  await connect(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();

  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
    // The toolbar card's outer edge is the page content boundary; the search
    // form's own row sits inside that card, so it is measured as an inset.
    const exploreBox = await page.locator(".mf-explore-toolbar").boundingBox();
    const sidebarBox = await page.locator(".mf-shell-sidebar").boundingBox();
    const searchBox = await page.locator(".mf-explore-search").boundingBox();
    if (exploreBox === null || sidebarBox === null || searchBox === null) {
      throw new Error("Explore toolbar, search or sidebar has no visible box");
    }
    // The compact content start is 23px from the fixed sidebar, independent
    // of viewport width; the old Shell 4vw inset produced 57.6/76.8px.
    expect(exploreBox.x - (sidebarBox.x + sidebarBox.width)).toBeCloseTo(23, 0);
    expect(searchBox.x - exploreBox.x).toBeGreaterThanOrEqual(14);
    expect(searchBox.x + searchBox.width).toBeLessThanOrEqual(
      exploreBox.x + exploreBox.width + 1,
    );
    if (width === 1440) {
      await page.screenshot({
        path: `${EVIDENCE}/PATCH-20261108-2-desktop-aligned.png`,
        fullPage: true,
        animations: "disabled",
      });
    }
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  const narrow = await page.evaluate(() => {
    const toolbar = document.querySelector<HTMLElement>(".mf-explore-toolbar");
    if (toolbar === null) throw new Error("Explore toolbar missing");
    const search = document.querySelector<HTMLElement>(".mf-explore-search");
    if (search === null) throw new Error("Explore search missing");
    const toolbarRect = toolbar.getBoundingClientRect();
    const searchRect = search.getBoundingClientRect();
    return {
      x: toolbarRect.x,
      right: toolbarRect.right,
      searchInset: searchRect.x - toolbarRect.x,
      searchRight: searchRect.right,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      columns: getComputedStyle(
        document.querySelector(".mf-explore-grid") as Element,
      ).gridTemplateColumns.split(" ").length,
    };
  });
  expect(narrow.x).toBeCloseTo(14, 0);
  expect(narrow.searchInset).toBeGreaterThanOrEqual(14);
  expect(narrow.searchRight).toBeLessThanOrEqual(narrow.right + 1);
  expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.innerWidth);
  expect(narrow.columns).toBe(2);
  await page.screenshot({
    path: `${EVIDENCE}/PATCH-20261108-2-mobile-390-aligned.png`,
    fullPage: true,
    animations: "disabled",
  });
});

test("PATCH-20261108-2 detail first screen stays readable at the four required viewports", async ({
  page,
}) => {
  await connect(page);
  const viewports = [
    { width: 1440, height: 900 },
    { width: 1440, height: 720 },
    { width: 390, height: 844 },
    { width: 390, height: 600 },
  ];
  const typeGroup = page.getByRole("group", { name: "作品类型" });

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await typeGroup.getByRole("button", { name: "电影" }).click();
    await expect(page.locator(".mf-explore-card")).toHaveCount(20);

    for (const type of ["movie", "tv"] as const) {
      if (type === "tv") {
        await typeGroup.getByRole("button", { name: "剧集" }).click();
        await expect(page.locator(".mf-explore-card")).toHaveCount(20);
      }
      const opener =
        type === "movie"
          ? page.getByRole("button", { name: "深空回声 (1995)" })
          : page.getByRole("button", { name: /北岸列车/ }).first();
      await opener.click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await expect(
        dialog.getByText("TMDB 评分", { exact: true }),
      ).toBeVisible();

      const title = type === "movie" ? "深空回声" : /北岸列车/;
      await expect(
        dialog.getByRole("heading", { name: title }),
      ).toBeInViewport();
      await expect(
        dialog.getByRole("button", { name: "关闭作品详情" }),
      ).toBeInViewport();
      await expect(
        dialog.getByText("TMDB 评分", { exact: true }),
      ).toBeInViewport();
      await expect(dialog.getByText("类型", { exact: true })).toBeInViewport();

      const geometry = await detailGeometry(page);
      // The backdrop is a non-interactive card layer, not a 16:9 body row.
      expect(geometry.backdropPosition).toBe("absolute");
      expect(geometry.backdropPointerEvents).toBe("none");
      expect(geometry.hasBackdropImage).toBe(true);
      expect(
        Math.abs((geometry.backdropHeight ?? 0) - geometry.card.height),
      ).toBeLessThanOrEqual(2);
      // Poster is an aid beside the facts, never a full-width mobile block.
      expect(geometry.posterWidth).toBeLessThan(geometry.card.width / 3);
      // Basic facts and the overview start are already inside the visible
      // reading body before any card scroll.
      expect(geometry.factsTop).toBeGreaterThanOrEqual(geometry.body.y);
      expect(geometry.factsTop).toBeLessThan(geometry.body.bottom - 20);
      expect(geometry.overviewTop).toBeGreaterThanOrEqual(geometry.body.y);
      expect(geometry.overviewTop).toBeLessThan(geometry.body.bottom - 20);

      if (viewport.height === 600 && viewport.width === 390) {
        await page.screenshot({
          path: `${EVIDENCE}/PATCH-20261108-2-mobile-390x600-${type}.png`,
          fullPage: false,
          animations: "disabled",
        });
        const body = page.locator(".mf-modal-body.mf-explore-detail");
        await body.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        await expect(
          dialog.getByRole("link", { name: "在 TMDB 查看" }),
        ).toBeInViewport();
        await body.evaluate((element) => {
          element.scrollTop = 0;
        });
      } else {
        await page.screenshot({
          path: `${EVIDENCE}/PATCH-20261108-2-${viewport.width}x${viewport.height}-${type}.png`,
          fullPage: false,
          animations: "disabled",
        });
      }

      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    }
  }
});

test("PATCH-20261108-2 long title and long overview remain scrollable from a 390x600 first screen", async ({
  page,
}) => {
  await connect(page);
  await page.setViewportSize({ width: 390, height: 600 });
  await expect(page.locator(".mf-explore-card")).toHaveCount(20);

  const longName = page
    .getByRole("button", {
      name: /在所有被命名的河流都干涸之前我们仍然记得那座灯塔/,
    })
    .first();
  await longName.click();
  let dialog = page.getByRole("dialog");
  await expect(dialog.getByText("TMDB 评分", { exact: true })).toBeVisible();
  await expect(
    dialog.getByRole("heading", {
      name: /在所有被命名的河流都干涸之前我们仍然记得那座灯塔/,
    }),
  ).toBeInViewport();
  let geometry = await detailGeometry(page);
  expect(geometry.overviewTop).toBeLessThan(geometry.body.bottom - 20);
  await page.screenshot({
    path: `${EVIDENCE}/PATCH-20261108-2-mobile-long-title-first.png`,
    fullPage: false,
    animations: "disabled",
  });
  const body = page.locator(".mf-modal-body.mf-explore-detail");
  await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(
    dialog.getByRole("link", { name: "在 TMDB 查看" }),
  ).toBeInViewport();
  await page.screenshot({
    path: `${EVIDENCE}/PATCH-20261108-2-mobile-long-title-tail.png`,
    fullPage: false,
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await page.getByRole("button", { name: "城市边缘的光 (1998)" }).click();
  dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/第 20 段/)).toBeVisible();
  geometry = await detailGeometry(page);
  expect(geometry.overviewTop).toBeLessThan(geometry.body.bottom - 20);
  await page.screenshot({
    path: `${EVIDENCE}/PATCH-20261108-2-mobile-long-overview-first.png`,
    fullPage: false,
    animations: "disabled",
  });
  await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(
    dialog.getByRole("link", { name: "在 TMDB 查看" }),
  ).toBeInViewport();
  await page.screenshot({
    path: `${EVIDENCE}/PATCH-20261108-2-mobile-long-overview-tail.png`,
    fullPage: false,
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("PATCH-20261108-2 missing or late backdrop never moves the reading start", async ({
  page,
}) => {
  const posters = await connect(page);
  await page.setViewportSize({ width: 1440, height: 720 });
  await expect(page.locator(".mf-explore-card")).toHaveCount(20);

  const opener = page.getByRole("button", { name: "深空回声 (1995)" });
  await opener.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("TMDB 评分", { exact: true })).toBeVisible();
  const normal = await detailGeometry(page);
  expect(normal.hasBackdropImage).toBe(true);
  expect(
    Math.abs((normal.backdropHeight ?? 0) - normal.card.height),
  ).toBeLessThanOrEqual(2);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // A fresh exact work whose backdrop fails from the start; no earlier image
  // can answer from this page's cache.
  posters.fail("harness-movie-4-bg.jpg");
  await page.getByRole("button", { name: "午夜法庭 (2007)" }).click();
  await expect(dialog.getByText("TMDB 评分", { exact: true })).toBeVisible();
  await expect(dialog.locator(".mf-explore-detail-backdrop img")).toHaveCount(
    0,
  );
  const missing = await detailGeometry(page);
  expect(missing.hasBackdropImage).toBe(false);
  // The body starts immediately after the stable header: no image row, no
  // page-sized hole, no pushed-down facts or overview.
  expect(
    missing.body.y - (missing.header.y + missing.header.height),
  ).toBeLessThanOrEqual(1);
  expect(missing.factsTop).toBeGreaterThanOrEqual(missing.body.y);
  expect(missing.factsTop).toBeLessThan(missing.body.bottom - 20);
  expect(missing.overviewTop).toBeGreaterThanOrEqual(missing.body.y);
  expect(missing.overviewTop).toBeLessThan(missing.body.bottom - 20);
  expect(
    Math.abs((missing.backdropHeight ?? 0) - missing.card.height),
  ).toBeLessThanOrEqual(2);
  await page.screenshot({
    path: `${EVIDENCE}/PATCH-20261108-2-missing-backdrop.png`,
    fullPage: false,
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  posters.allow("harness-movie-4-bg.jpg");

  posters.delayOnce("harness-movie-5-bg.jpg", 900);
  await page.getByRole("button", { name: "纸飞机计划 (2010)" }).click();
  await expect(dialog.getByText("TMDB 评分", { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  // Let the card's enter animation settle; the background request is still
  // deliberately pending at this point.
  await page.waitForTimeout(300);
  const pending = await detailGeometry(page);
  const pendingImage = dialog.locator(".mf-explore-detail-backdrop img");
  await expect(pendingImage).toHaveCount(1);
  await expect
    .poll(() =>
      pendingImage.evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBeGreaterThan(0);
  const loaded = await detailGeometry(page);
  // Image arrival changes no reading geometry (within sub-pixel layout noise).
  expect(
    Math.abs(loaded.header.height - pending.header.height),
  ).toBeLessThanOrEqual(2);
  expect(Math.abs(loaded.body.y - pending.body.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(loaded.factsTop - pending.factsTop)).toBeLessThanOrEqual(2);
  expect(
    Math.abs(loaded.overviewTop - pending.overviewTop),
  ).toBeLessThanOrEqual(2);
  await page.screenshot({
    path: `${EVIDENCE}/PATCH-20261108-2-late-backdrop.png`,
    fullPage: false,
    animations: "disabled",
  });
});

test("PATCH-20261108-2 bright, dark and high-contrast backdrops keep the header readable", async ({
  page,
}) => {
  await connect(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator(".mf-explore-card")).toHaveCount(20);

  const cases = [
    { name: "深空回声 (1995)", key: "harness-movie-0-bg.jpg", label: "bright" },
    {
      name: "城市边缘的光 (1998)",
      key: "harness-movie-1-bg.jpg",
      label: "dark",
    },
    {
      name: "沉默的第十二个夏天 (2001)",
      key: "harness-movie-2-bg.jpg",
      label: "contrast",
    },
  ];

  for (const item of cases) {
    await page.getByRole("button", { name: item.name }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("TMDB 评分", { exact: true })).toBeVisible();
    const backdrop = dialog.locator(".mf-explore-detail-backdrop img");
    await expect(backdrop).toHaveAttribute(
      "src",
      new RegExp(`/w780/${item.key}$`),
    );
    await expect
      .poll(() =>
        backdrop.evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBeGreaterThan(0);

    const colours = await headerColors(page);
    // The actual white text is composited over both the brightest and the
    // darkest possible pixel of that image; both extremes must stay >= 4.5.
    expect(
      usableHeaderContrast(colours.scrim, colours.title),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      usableHeaderContrast(colours.scrim, colours.description),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      usableHeaderContrast(colours.scrim, colours.close),
    ).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({
      path: `${EVIDENCE}/PATCH-20261108-2-backdrop-${item.label}.png`,
      fullPage: false,
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
});

test("first slow Explore read uses a text-free poster sweep in a stable slot", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  // Delay dispatch only; the Explore response still comes from the real Python API.
  await page.route("**/api/explore/browse?*", async (route) => {
    await waiting;
    await route.continue();
  });
  try {
    await connect(page);
    const skeleton = page.locator(".mf-explore-poster-skeleton").first();
    await expect(skeleton).toBeVisible();
    const readStatus = page.getByText("正在读取作品列表...", { exact: true });
    await expect(readStatus).toHaveCSS("clip-path", "inset(50%)");
    expect(
      await skeleton.evaluate(
        (node) => getComputedStyle(node, "::after").animationName,
      ),
    ).toBe("mf-explore-skeleton-sweep");

    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(
      await skeleton.evaluate(
        (node) => getComputedStyle(node, "::after").animationName,
      ),
    ).toBe("none");
    const originalSlot = await skeleton.boundingBox();
    release();

    const poster = page
      .locator(".mf-explore-card:not(.is-skeleton) .mf-explore-poster")
      .first();
    await expect(poster).toBeVisible();
    await expect(skeleton).toHaveCount(0);
    await expect(readStatus).toHaveCount(0);
    const finalSlot = await poster.boundingBox();
    expect(finalSlot).not.toBeNull();
    expect(originalSlot).not.toBeNull();
    for (const key of ["x", "y", "width", "height"] as const) {
      expect(
        Math.abs(finalSlot![key] - originalSlot![key]),
      ).toBeLessThanOrEqual(1);
    }
  } finally {
    release();
  }
});

test("fast Explore filter options on desktop refresh do not paint a placeholder", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await connect(page);
  const action = page.getByRole("button", { name: "动作", exact: true });
  await expect(action).toBeEnabled();
  const rating = page.getByRole("slider", { name: "最低评分" });
  const before = (await rating.boundingBox())!.y;
  await page.addInitScript(() => {
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (
            node instanceof Element &&
            (node.matches(".mf-explore-filter-placeholder") ||
              node.querySelector(".mf-explore-filter-placeholder"))
          ) {
            document.documentElement.dataset["exploreFilterWait"] = "shown";
            observer.disconnect();
            return;
          }
        }
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  });

  await page.reload();
  await expect(action).toBeEnabled();
  await expect(
    page
      .getByRole("group", { name: "原始语言" })
      .getByRole("button", { name: "英语" }),
  ).toBeEnabled();
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-explore-filter-wait",
    "shown",
  );
  expect(
    Math.abs((await rating.boundingBox())!.y - before),
  ).toBeLessThanOrEqual(1);
});

for (const width of [390, 320]) {
  test(`slow Explore filter options on refresh at ${width}px keep the rating and posters anchored`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await connect(page);
    await expect(
      page.getByRole("button", { name: "动作", exact: true }),
    ).toBeVisible();
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/explore/options?*", async (route) => {
      await waiting;
      await route.continue();
    });
    try {
      await page.reload();
      const genre = page.getByRole("group", { name: "题材" });
      const language = page.getByRole("group", { name: "原始语言" });
      const status = page.getByText("正在读取筛选选项", { exact: true });
      await expect(status).toHaveCSS("clip-path", "inset(50%)");
      for (const row of [genre, language]) {
        await expect(row).toHaveAttribute("aria-busy", "true");
        const placeholders = row.locator(".mf-explore-filter-placeholder");
        await expect(placeholders).toHaveCount(4);
        await expect(placeholders.first()).toBeVisible();
        await expect(placeholders.first()).toHaveCSS("animation-name", "none");
        await expect(row.getByRole("button")).toHaveCount(0);
      }
      await expect(page.getByText(/读取中|正在读取语言/)).toHaveCount(0);

      const poster = page.locator(".mf-explore-card:not(.is-skeleton)").first();
      await expect(poster).toBeVisible();
      const rating = page.getByRole("slider", { name: "最低评分" });
      const y = async () => (await rating.boundingBox())!.y;
      const waitingY = await y();
      const posterY = (await poster.boundingBox())!.y;
      release();

      const action = genre.getByRole("button", { name: "动作", exact: true });
      await expect(action).toBeEnabled();
      await expect(language.getByRole("button").first()).toBeEnabled();
      await expect(genre).toHaveAttribute("aria-busy", "false");
      await expect(status).toHaveCount(0);
      await expect(page.locator(".mf-explore-filter-placeholder")).toHaveCount(
        0,
      );
      const wrappedGroup = width === 390 ? genre : language;
      const rows = await wrappedGroup
        .getByRole("button")
        .evaluateAll(
          (chips) =>
            new Set(chips.map((chip) => chip.getBoundingClientRect().top)).size,
        );
      expect(rows).toBeGreaterThan(1);
      expect(Math.abs((await y()) - waitingY)).toBeLessThanOrEqual(1);
      expect(
        Math.abs((await poster.boundingBox())!.y - posterY),
      ).toBeLessThanOrEqual(1);
      const selected = page.waitForRequest((request) => {
        const url = new URL(request.url());
        return (
          url.pathname === "/api/explore/browse" &&
          url.searchParams.get("genreId") === "28"
        );
      });
      await action.click();
      await selected;
      await expect(action).toHaveAttribute("aria-pressed", "true");

      await page.route(
        /\/api\/explore\/options\?mediaType=tv$/,
        (route) => route.abort("failed"),
        { times: 1 },
      );
      await page.getByRole("button", { name: "剧集", exact: true }).click();
      const failure = page.getByRole("alert");
      await expect(failure).toContainText("筛选选项读取失败");
      await expect(poster).toBeVisible();
      await failure.getByRole("button", { name: "重新读取筛选选项" }).click();
      await expect(
        genre.getByRole("button", { name: "动作与冒险" }),
      ).toBeEnabled();
      await expect(failure).toHaveCount(0);
    } finally {
      release();
    }
  });
}

test("cold Explore filters show a static grid first and refresh waits for a valid session", async ({
  page,
}) => {
  await connect(page);
  const cards = page.locator("[data-explore-work]");
  await expect(cards.first()).toBeVisible();
  let releaseFilter!: () => void;
  const filterGate = new Promise<void>((resolve) => {
    releaseFilter = resolve;
  });
  await page.route(/\/api\/explore\/browse\?.*genreId=28/, async (route) => {
    await filterGate;
    await route.continue();
  });
  try {
    // Record the actual first skeleton paint without depending on test-runner latency.
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const poster = document.querySelector(".mf-explore-poster-skeleton");
        if (!poster) return;
        document.documentElement.dataset["firstExploreSweep"] =
          getComputedStyle(poster, "::after").animationName;
        observer.disconnect();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    await page
      .getByRole("group", { name: "题材" })
      .getByRole("button", { name: "动作", exact: true })
      .click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-first-explore-sweep",
      "none",
    );
    await expect(cards).toHaveCount(0);
    await expect(page.locator(".mf-explore-skeleton-sweeping")).toBeVisible();
    releaseFilter();
    await expect(cards.first()).toBeVisible();
    await expect(page.locator(".mf-explore-results-arriving")).toHaveCount(0);
  } finally {
    releaseFilter();
  }

  const genres = page.getByRole("group", { name: "题材" });
  await genres.getByRole("button", { name: "全部", exact: true }).click();
  await expect(cards.first()).toBeVisible();
  await genres.getByRole("button", { name: "动作", exact: true }).click();
  const arriving = page.locator(".mf-explore-results-arriving");
  await expect(arriving).toHaveCSS("animation-name", "mf-explore-results-rise");
  await expect(page.locator(".mf-explore-poster-skeleton")).toHaveCount(0);
  await expect(cards.first().getByRole("button")).toBeEnabled();

  let releaseSession!: () => void;
  const sessionGate = new Promise<void>((resolve) => {
    releaseSession = resolve;
  });
  await page.route("**/api/auth/status", async (route) => {
    await sessionGate;
    await route.continue();
  });
  try {
    const requested = page.waitForRequest("**/api/auth/status");
    await page.reload();
    await requested;
    await expect(page.getByRole("link", { name: "Go to sign in" })).toHaveCount(
      0,
    );
    await expect(cards).toHaveCount(0);
    releaseSession();
    await expect(cards.first()).toBeVisible();
    await expect(page).toHaveURL(/\/explore$/);
    await expect(page.getByRole("link", { name: "Go to sign in" })).toHaveCount(
      0,
    );
  } finally {
    releaseSession();
  }
});

test("anonymous workspace entry goes directly to sign-in and returns to the requested page", async ({
  page,
}) => {
  await servePosters(page);
  await page.addInitScript(() => {
    // Record even a banner inserted and removed before Playwright can see it.
    const observer = new MutationObserver((changes) => {
      for (const { addedNodes } of changes) {
        for (const node of addedNodes) {
          if (node.textContent?.includes("Go to sign in")) {
            document.documentElement.dataset["sawSignInInterstitial"] = "true";
          }
        }
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await page.goto("/explore");
  await expect(page).toHaveURL(/\/$/);
  await expect(
    page.getByRole("heading", { name: "登录", exact: true }),
  ).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-saw-sign-in-interstitial",
    "true",
  );
  await submitSignIn(page, accountForToken(TOKEN));
  await expect(page).toHaveURL(/\/explore$/);
  await expect(page.locator("[data-explore-work]").first()).toBeVisible();
});

test("quick and cached Explore filter switches keep a reachable scroll offset", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await connect(page);
  const cards = page.locator("[data-explore-work]");
  await expect(cards).toHaveCount(20);

  const genres = page.getByRole("group", { name: "题材" });
  const action = genres.getByRole("button", { name: "动作", exact: true });
  const all = genres.getByRole("button", { name: "全部", exact: true });
  // Activate the real control without the test locator scrolling it into view first.
  const activate = (button: typeof action) =>
    button.evaluate((node: HTMLButtonElement) => node.click());
  const filterRead = /\/api\/explore\/browse\?.*genreId=28/;
  const currentScroll = () => page.evaluate(() => window.scrollY);
  await page.evaluate(() => window.scrollTo(0, 620));
  await expect.poll(currentScroll).toBe(620);

  const cold = page.waitForResponse(filterRead);
  await activate(action);
  expect((await cold).ok()).toBe(true);
  await expect(cards.first()).toBeVisible();
  await expect(page.locator(".mf-explore-results-arriving")).toHaveCSS(
    "animation-name",
    "mf-explore-results-rise",
  );
  await expect.poll(currentScroll).toBe(620);

  // Both result sets are now cached; neither needs a skeleton nor a jump.
  for (const button of [all, action]) {
    await activate(button);
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".mf-explore-poster-skeleton")).toHaveCount(0);
    await expect(page.locator(".mf-explore-results-arriving")).toBeVisible();
    await expect.poll(currentScroll).toBe(620);
  }
});
