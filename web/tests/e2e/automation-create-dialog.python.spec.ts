import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";
import {
  expectAutomationHandoff,
  expectQuietSuccessExit,
  expectSubmittedPresentation,
  markSubmissionField,
  observeAutomationHandoff,
  sampleSubmissionCard,
  startExitSampler,
  stopExitSampler,
  type SubmissionSelectors,
} from "./submission-presentation";

/**
 * Real-Python browser proof for the Automation creation card.
 *
 * The spec runs against `playwright.python.automation.config.ts` and the same
 * isolated harness as the lifecycle/workspace journeys. The browser opens the
 * ordinary Automation list, creates one definition through the real checked
 * publication API and reads the durable result back from the temporary SQLite
 * runtime. No production media, Storage, credential or external provider is
 * used; the token is a throwaway harness value.
 */

const ADMIN_TOKEN = "harness-admin-token";

async function connectOn(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
}

interface HarnessDefinition {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly mode: string;
  readonly resourceLibraryId: string;
  readonly itemLimit: number;
  readonly sourceScope: string | null;
  readonly intervalSeconds: number | null;
  readonly cron: string | null;
  readonly timezone: string | null;
}

interface HarnessState {
  readonly activeRevisionId: string | null;
  readonly definitions: HarnessDefinition[];
  readonly occurrenceTotal: number;
}

async function harnessState(page: Page): Promise<HarnessState> {
  const response = await page.request.get(
    "/__harness__/automation-lifecycle-state",
  );
  return (await response.json()) as HarnessState;
}

function recordApiCalls(page: Page): { method: string; path: string }[] {
  const api: { method: string; path: string }[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) {
      api.push({ method: request.method(), path: url.pathname });
    }
  });
  return api;
}

async function expectCloseChoiceVisible(page: Page): Promise<void> {
  const continueButton = page.getByRole("button", {
    name: "继续编辑",
    exact: true,
  });
  await expect(continueButton).toBeVisible();
  await expect(continueButton).toBeInViewport();
  const button = await continueButton.boundingBox();
  const dialog = await page
    .getByRole("alertdialog", { name: "放弃未保存的修改？" })
    .boundingBox();
  expect(button).not.toBeNull();
  expect(dialog).not.toBeNull();
  const choice = button as {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  const card = dialog as {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  // The choice is fully inside the card's visible area, not parked below the
  // scrolling fields where an operator would never see it.
  expect(choice.y).toBeGreaterThanOrEqual(card.y);
  expect(choice.y + choice.height).toBeLessThanOrEqual(card.y + card.height);
  await expect(continueButton).toBeFocused();
}

async function openCreateCard(page: Page): Promise<void> {
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toBeVisible();
  await expect(page.getByLabel(/任务名称/)).toBeVisible();
}

async function connectToScrolledList(
  page: Page,
  path: string,
): Promise<ReturnType<Page["getByRole"]>> {
  await connectOn(page, path);
  const entry = page.getByRole("button", {
    name: "新建自动化任务",
    exact: true,
  });
  await expect(entry).toBeVisible();
  // Scroll only as far as a real operator would while the entry is still in
  // the viewport; this is the position the return must preserve.
  await page.evaluate(() => window.scrollTo(0, 100));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(100);
  await expect(entry).toBeInViewport();
  return entry;
}

async function openCreateFromScrolledList(
  page: Page,
  path: string,
): Promise<void> {
  const entry = await connectToScrolledList(page, path);
  await entry.click();
  await openCreateCard(page);
}

async function expectListPositionRestored(
  page: Page,
  expectedPath: string,
): Promise<void> {
  const entry = page.getByRole("button", {
    name: "新建自动化任务",
    exact: true,
  });
  await expect(entry).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(100);
  await expect(entry).toBeInViewport();
  const url = new URL(page.url());
  expect(url.pathname + url.search).toBe(expectedPath);
}

/**
 * Record real animation frames while a card opens. The sampler observes the
 * background scroll/geometry and the card's viewport box, so a first-frame
 * short shell, a reset-to-top or a scrollbar-width reflow becomes visible
 * rather than being hidden by a settled final screenshot.
 */
async function startOpenSampler(page: Page): Promise<void> {
  await page.evaluate(() => {
    interface FrameSample {
      readonly at: number;
      readonly scrollY: number;
      readonly headingX: number | null;
      readonly headingWidth: number | null;
      readonly cardTop: number | null;
      readonly cardHeight: number | null;
      readonly bodyPaddingRight: string;
      readonly gutter: number;
    }
    const samples: FrameSample[] = [];
    const started = performance.now();
    let stopped = false;
    const tick = () => {
      const heading = document.querySelector<HTMLElement>(
        ".mf-automation-workspace .mf-dashboard-head h1",
      );
      const card = document.querySelector<HTMLElement>(
        ".mf-automation-create-dialog",
      );
      const headingBox = heading?.getBoundingClientRect() ?? null;
      const cardBox = card?.getBoundingClientRect() ?? null;
      samples.push({
        at: performance.now() - started,
        scrollY: window.scrollY,
        headingX: headingBox === null ? null : Math.round(headingBox.x),
        headingWidth: headingBox === null ? null : Math.round(headingBox.width),
        cardTop: cardBox === null ? null : Math.round(cardBox.top),
        cardHeight: cardBox === null ? null : Math.round(cardBox.height),
        bodyPaddingRight: document.body.style.paddingRight,
        gutter: Math.max(
          window.innerWidth - document.documentElement.clientWidth,
          document.body.clientWidth > 0
            ? window.innerWidth - document.body.clientWidth
            : 0,
        ),
      });
      if (!stopped && performance.now() - started < 4_000) {
        requestAnimationFrame(tick);
      }
    };
    (
      window as unknown as {
        __openSampler: { samples: FrameSample[]; stop: () => void };
      }
    ).__openSampler = {
      samples,
      stop: () => {
        stopped = true;
      },
    };
    requestAnimationFrame(tick);
  });
}

async function stopOpenSampler(page: Page): Promise<
  {
    at: number;
    scrollY: number;
    headingX: number | null;
    headingWidth: number | null;
    cardTop: number | null;
    cardHeight: number | null;
    bodyPaddingRight: string;
    gutter: number;
  }[]
> {
  return page.evaluate(() => {
    const sampler = (
      window as unknown as {
        __openSampler: {
          samples: {
            at: number;
            scrollY: number;
            headingX: number | null;
            headingWidth: number | null;
            cardTop: number | null;
            cardHeight: number | null;
            bodyPaddingRight: string;
            gutter: number;
          }[];
          stop: () => void;
        };
      }
    ).__openSampler;
    sampler.stop();
    return sampler.samples;
  });
}

test.beforeEach(async ({ page }) => {
  await page.request.post("/__harness__/reset-automation-definitions");
  await page.request.post("/__harness__/restore-source-media");
});

test("[PATCH-20261215-1] creates one disabled definition from the list card and keeps the list context", async ({
  page,
}) => {
  await connectOn(page, "/operations/automation?sort=name");
  const api = recordApiCalls(page);
  let releaseAuthority!: () => void;
  const authorityHeld = new Promise<void>((resolve) => {
    releaseAuthority = resolve;
  });
  const listEntry = page.getByRole("button", {
    name: "新建自动化任务",
    exact: true,
  });
  await expect(listEntry).toBeVisible();
  await page.route(
    "**/api/operations/automation/definitions",
    async (route) => {
      if (route.request().method() === "GET") await authorityHeld;
      await route.continue();
    },
  );
  await listEntry.click();
  await expect(page).toHaveURL(/\/operations\/automation\?sort=name$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.locator(".mf-automation-create-background"),
  ).not.toHaveAttribute("inert");
  releaseAuthority();
  await openCreateCard(page);

  // The ordinary defaults are directly editable; internal IDs and the release
  // fence stay inside the diagnostics.
  const generatedId = await page
    .getByText(/^automation-[0-9a-f]{24}$/)
    .textContent();
  expect(generatedId).toMatch(/^automation-[0-9a-f]{24}$/);
  await expect(page.getByLabel(/任务名称/)).toHaveValue("");
  await expect(page.getByLabel("处理上限")).toHaveValue("100");
  await expect(page.getByLabel("执行间隔")).toHaveValue("1");
  await expect(page.getByLabel("间隔单位")).toHaveValue("hours");
  await expect(page.getByLabel("来源范围")).toHaveValue("root");
  await expect(
    page.getByText("创建后未启用，可在列表中启用或运行一次。"),
  ).toBeVisible();

  await page.getByLabel(/任务名称/).fill("浏览器创建任务");
  await page.getByLabel(/资源库/).selectOption({ index: 1 });
  await expect(page.getByText(/每隔 1 小时（3600 秒）/)).toBeVisible();
  await expect(page.getByText(/下次运行预览/)).toBeVisible();

  await page.getByRole("button", { name: "创建任务" }).click();
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已创建",
  );
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toHaveCount(0);
  await expect(page).toHaveURL(/\/operations\/automation$/);

  const state = await harnessState(page);
  expect(state.definitions).toHaveLength(1);
  const created = state.definitions[0];
  expect(created.id).toMatch(/^automation-[0-9a-f]{24}$/);
  expect(created.id).toBe(generatedId);
  expect(created.name).toBe("浏览器创建任务");
  expect(created.enabled).toBe(false);
  expect(created.resourceLibraryId).toBe("source");
  expect(created.itemLimit).toBe(100);
  expect(created.sourceScope).toBeNull();
  expect(created.intervalSeconds).toBe(3600);
  expect(created.cron).toBeNull();
  expect(state.occurrenceTotal).toBe(0);

  // The real read-back row comes first and is highlighted without a badge.
  const row = page.getByRole("row").filter({ hasText: "浏览器创建任务" });
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute("data-updated", "true");
  await expect(row.getByText("刚刚创建")).toHaveCount(0);

  // Exactly one checked create command and the zero-mutation preview travelled;
  // no Draft, enable, run or storage command was issued.
  expect(
    api.filter(
      (call) =>
        call.method === "POST" &&
        call.path === "/api/operations/automation/definitions",
    ),
  ).toHaveLength(1);
  expect(
    api.filter(
      (call) =>
        call.method !== "GET" && !call.path.endsWith("/schedule-preview"),
    ),
  ).toEqual([
    {
      method: "POST",
      path: "/api/operations/automation/definitions",
    },
  ]);
});

test("restores the default list position after cancelling the create card", async ({
  page,
}) => {
  // The list no longer has a filter toolbar. Use a short viewport so this
  // small fixture still offers the same 100px of real document scroll.
  await page.setViewportSize({ width: 390, height: 520 });
  const before = await harnessState(page);
  const entry = await connectToScrolledList(page, "/operations/automation");
  const api = recordApiCalls(page);
  await entry.click();
  await openCreateCard(page);

  await page.getByRole("button", { name: "取消" }).click();
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toHaveCount(0);
  await expectListPositionRestored(page, "/operations/automation");

  const after = await harnessState(page);
  expect(after.activeRevisionId).toBe(before.activeRevisionId);
  expect(after.definitions).toEqual(before.definitions);
  expect(after.occurrenceTotal).toBe(before.occurrenceTotal);
  expect(api.filter((call) => call.method !== "GET")).toEqual([]);
});

test("restores the list position and drops old filters after discarding typed input", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 520 });
  const before = await harnessState(page);
  const path = "/operations/automation?q=Harness&sort=name";
  const entry = await connectToScrolledList(page, path);
  const api = recordApiCalls(page);
  await entry.click();
  await openCreateCard(page);

  await page.getByLabel(/任务名称/).fill("保留列表位置放弃");
  await page.getByRole("button", { name: "取消" }).click();
  await expectCloseChoiceVisible(page);
  await page.getByRole("button", { name: "放弃并关闭" }).click();
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toHaveCount(0);
  await expectListPositionRestored(page, "/operations/automation");

  const after = await harnessState(page);
  expect(after.activeRevisionId).toBe(before.activeRevisionId);
  expect(after.definitions).toEqual(before.definitions);
  expect(after.occurrenceTotal).toBe(before.occurrenceTotal);
  expect(api.filter((call) => call.method !== "GET")).toEqual([]);
});

test("[PATCH-20261215-1] restores an explicit-default list context after creating", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 520 });
  const before = await harnessState(page);
  const path = "/operations/automation?tab=definitions&sort=name&dir=next";
  await openCreateFromScrolledList(page, path);

  await page.getByLabel(/任务名称/).fill("滚动位置创建任务");
  await page.getByLabel(/资源库/).selectOption("source");
  await page.getByRole("button", { name: "创建任务" }).click();
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已创建",
  );
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toHaveCount(0);
  await expect(page).toHaveURL(/\/operations\/automation\?tab=definitions$/);
  const row = page.getByRole("row").filter({ hasText: "滚动位置创建任务" });
  await expect(row).toBeVisible();
  await expect(row.locator("[data-automation-edit-entry]")).toBeFocused();
  await expect(row.getByText("刚刚创建")).toHaveCount(0);

  const after = await harnessState(page);
  expect(after.definitions).toHaveLength(before.definitions.length + 1);
  const created = after.definitions.find(
    (definition) => definition.name === "滚动位置创建任务",
  );
  expect(created?.enabled).toBe(false);
  expect(after.occurrenceTotal).toBe(before.occurrenceTotal);
});

test("[PATCH-20261215-1] ignores retired filters and a stale cursor when creating from an old link", async ({
  page,
}) => {
  await connectOn(
    page,
    "/operations/automation?q=unmatched&enabled=true&library=old&sort=latest&cursor=old-page",
  );
  const listReads: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === "/api/operations/automation/task-definitions"
    ) {
      listReads.push(url.search);
    }
  });
  await page
    .getByRole("button", { name: "新建自动化任务", exact: true })
    .click();
  await openCreateCard(page);
  // The card's own entry reads are not this command's read-back.
  await page.waitForLoadState("networkidle");
  const readsBefore = listReads.length;
  await page.getByLabel(/任务名称/).fill("旧链接真实创建");
  await page.getByLabel(/资源库/).selectOption("source");
  await page.getByRole("button", { name: "创建任务" }).click();

  const toast = page.locator(".mf-automation-success-toast");
  await expect(toast).toContainText("已创建「旧链接真实创建」");
  await expect(
    page
      .getByRole("row")
      .filter({ has: page.getByText("旧链接真实创建", { exact: true }) }),
  ).toBeVisible();
  await expect(toast).not.toContainText("本页未显示");
  await expect(page).toHaveURL(/\/operations\/automation$/);
  expect(listReads.slice(readsBefore)).toEqual(["?sort=id&limit=20"]);
  const state = await harnessState(page);
  expect(state.definitions.map((item) => item.name)).toContain(
    "旧链接真实创建",
  );
});

test("opening and cancelling the canonical create deep link creates nothing", async ({
  page,
}) => {
  const before = await harnessState(page);
  await connectOn(page, "/operations/automation/lifecycle");
  const api = recordApiCalls(page);
  await openCreateCard(page);
  await expect(
    page.getByRole("heading", { name: "自动化", exact: true, level: 1 }),
  ).toBeVisible();
  await page.getByRole("button", { name: "取消" }).click();
  await expect(page).toHaveURL(/\/operations\/automation$/);

  const after = await harnessState(page);
  expect(after.activeRevisionId).toBe(before.activeRevisionId);
  expect(after.definitions).toEqual(before.definitions);
  expect(after.occurrenceTotal).toBe(before.occurrenceTotal);
  expect(api.every((call) => call.method === "GET")).toBe(true);
});

test("[PATCH-20261215-1] [Task66.2] browses a confined directory in one card without shifting the form", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 520 });
  await connectOn(page, "/operations/automation/lifecycle");
  await openCreateCard(page);
  const form = page.locator(".mf-automation-create-dialog");
  const picker = page.getByRole("dialog", { name: "选择来源子目录" });
  const browse = form.getByRole("button", { name: "浏览目录" });
  const position = () =>
    form
      .locator(".mf-automation-create-scroll")
      .evaluate((scroller) => scroller.scrollTop);
  await form.getByLabel(/任务名称/).fill("目录范围任务");
  await form.getByLabel(/资源库/).selectOption("source");
  await form.getByLabel("来源范围").selectOption("subdirectory");
  await browse.scrollIntoViewIfNeeded();
  const before = await position();
  const input = form.getByLabel("来源子目录");
  const browseBox = await browse.boundingBox();
  const inputBox = await input.boundingBox();

  await browse.click();
  await expect(picker.getByText("Live", { exact: true })).toBeVisible();
  await expect(form).toHaveAttribute("inert");
  await expect(form.getByText("读取中…", { exact: true })).toHaveCount(0);
  expect(await position()).toBe(before);
  expect(await browse.boundingBox()).toEqual(browseBox);
  expect(await input.boundingBox()).toEqual(inputBox);

  const enterLive = () =>
    picker
      .getByRole("listitem")
      .filter({ hasText: "Live" })
      .getByRole("button", { name: "进入" })
      .click();
  await enterLive();
  await expect(picker.getByText("当前目录：Live")).toBeVisible();
  await expect(picker.getByText("Gamma-Directory")).toBeVisible();

  // The breadcrumb returns to the current library's root without closing
  // the picker or changing the parent form.
  await picker
    .getByRole("button", { name: "资源库根目录", exact: true })
    .click();
  await expect(picker.getByText("当前目录：资源库根目录")).toBeVisible();
  expect(await position()).toBe(before);

  // A nested read failure keeps the same directory card and leaves the form
  // draft untouched when it closes.
  const files = "**/api/resource-libraries/source/files*";
  await page.route(
    files,
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: "storage_browser_provider_unavailable" } },
      }),
    { times: 1 },
  );
  await enterLive();
  await expect(picker.getByText("加载失败", { exact: true })).toBeVisible();
  await expect(
    picker.getByRole("button", { name: "关闭目录选择", exact: true }),
  ).toBeFocused();
  await expect(form).toHaveAttribute("inert");
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(browse).toBeFocused();
  await expect(form.getByLabel(/任务名称/)).toHaveValue("目录范围任务");
  expect(await position()).toBe(before);

  await browse.click();
  await expect(picker.getByText("Live", { exact: true })).toBeVisible();
  await enterLive();
  await expect(picker.getByText("当前目录：Live")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(browse).toBeFocused();
  expect(await position()).toBe(before);
  await expect(form.getByLabel("来源子目录")).toHaveValue("");
  await expect(form.getByLabel(/任务名称/)).toHaveValue("目录范围任务");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);

  await browse.click();
  await enterLive();
  await picker.getByRole("button", { name: "选择当前目录" }).click();
  await expect(picker).toHaveCount(0);
  await expect(form.getByLabel("来源子目录")).toHaveValue("Live");
  await expect(browse).toBeFocused();

  await page.getByRole("button", { name: "创建任务" }).click();
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已创建",
  );
  const state = await harnessState(page);
  expect(state.definitions).toHaveLength(1);
  expect(state.definitions[0].name).toBe("目录范围任务");
  expect(state.definitions[0].sourceScope).toBe("Live");
  expect(state.activeRevisionId).not.toBeNull();

  // Edit and Copy start from the saved scope and can close the picker without
  // mutating the source or persisting a copy.
  const row = page.getByRole("row").filter({ hasText: "目录范围任务" });
  for (const action of ["编辑", "复制"]) {
    await row.getByRole("button", { name: action, exact: true }).click();
    await expect(form.getByLabel("来源子目录")).toHaveValue("Live");
    await browse.click();
    await expect(picker.getByText("当前目录：Live")).toBeVisible();
    await picker.getByRole("button", { name: "取消" }).click();
    await expect(picker).toHaveCount(0);
    await expect(browse).toBeFocused();
    await expect(form.getByLabel("来源子目录")).toHaveValue("Live");
    await form.getByRole("button", { name: "取消" }).click();
    await expect(form).toHaveCount(0);
  }
  expect(await harnessState(page)).toEqual(state);
});

test("[PATCH-20261215-1] [Task66.2] keeps one directory card through slow reading, failure and timeout", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 520 });
  await connectOn(page, "/operations/automation/lifecycle");
  await openCreateCard(page);
  const form = page.locator(".mf-automation-create-dialog");
  const picker = page.getByRole("dialog", { name: "选择来源子目录" });
  const browse = form.getByRole("button", { name: "浏览目录" });
  await form.getByLabel(/任务名称/).fill("慢速目录任务");
  await form.getByLabel(/资源库/).selectOption("source");
  await form.getByLabel("来源范围").selectOption("subdirectory");
  await browse.scrollIntoViewIfNeeded();
  const files = "**/api/resource-libraries/source/files*";
  const position = () =>
    form
      .locator(".mf-automation-create-scroll")
      .evaluate((scroller) => scroller.scrollTop);
  const before = await position();

  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    files,
    async (route) => {
      await held;
      await route.fulfill({
        status: 503,
        json: {
          error: {
            code: "storage_browser_provider_unavailable",
            details: {
              category: "connection_failed",
              durableState: "active_runtime_preserved",
              sideEffects: "none",
              retrySafe: true,
            },
          },
        },
      });
    },
    { times: 1 },
  );
  await page.clock.install();
  const readStarted = page.waitForRequest(files);
  await browse.click();
  await readStarted;

  // The first half second paints nothing: no card, no adjacent hint and no
  // focus or background change.
  await expect(picker).toHaveCount(0);
  await expect(form.getByText("读取中…", { exact: true })).toHaveCount(0);
  await page.clock.fastForward(400);
  await expect(picker).toHaveCount(0);
  await page.clock.fastForward(200);
  await expect(picker).toBeVisible();
  await expect(picker.getByText("加载中", { exact: true })).toBeVisible();
  await expect(picker).toHaveAttribute("aria-busy", "true");
  const compact = await picker.evaluate((card) => ({
    width: (card as HTMLElement).offsetWidth,
    height: (card as HTMLElement).offsetHeight,
  }));
  expect(compact).toEqual({ width: 358, height: 194 });
  const narrowStyle = await picker.evaluate((card) => {
    const header = card.querySelector<HTMLElement>(".mf-modal-header")!;
    const footer = card.querySelector<HTMLElement>(".mf-modal-footer")!;
    return {
      radius: getComputedStyle(card).borderTopLeftRadius,
      titleFont: getComputedStyle(header.querySelector("h2")!).fontSize,
      headerInset: getComputedStyle(header).paddingLeft,
      footerInset: getComputedStyle(footer).paddingLeft,
    };
  });
  expect(narrowStyle).toEqual({
    radius: "13px",
    titleFont: "19px",
    headerInset: "14px",
    footerInset: "14px",
  });
  await expect(form).toHaveAttribute("inert");
  expect(await position()).toBe(before);

  // A fast failure answer cannot replace the compact mark before its painted
  // half-second minimum.
  const failedAnswer = page.waitForResponse(files);
  release();
  await failedAnswer;
  await expect(picker.getByText("加载中", { exact: true })).toBeVisible();
  await page.clock.fastForward(300);
  await expect(picker.getByText("加载中", { exact: true })).toBeVisible();
  await page.clock.fastForward(300);
  await expect(picker.getByText("加载失败", { exact: true })).toBeVisible();
  await expect(
    picker.getByRole("button", { name: "关闭目录选择", exact: true }),
  ).toBeFocused();
  await picker.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect(browse).toBeFocused();
  await expect(form.getByLabel(/任务名称/)).toHaveValue("慢速目录任务");
  expect(await position()).toBe(before);

  // No answer inside eight seconds becomes its own timeout state. A late
  // answer is dropped instead of replacing that state.
  let lateRelease!: () => void;
  const late = new Promise<void>((resolve) => {
    lateRelease = resolve;
  });
  await page.route(
    files,
    async (route) => {
      await late;
      await route.abort().catch(() => undefined);
    },
    { times: 1 },
  );
  const timeoutStarted = page.waitForRequest(files);
  await browse.click();
  await timeoutStarted;
  await page.clock.fastForward(500);
  await expect(picker.getByText("加载中", { exact: true })).toBeVisible();
  await page.clock.fastForward(7_600);
  await expect(picker.getByText("加载超时", { exact: true })).toBeVisible();
  await expect(
    picker.getByRole("button", { name: "关闭目录选择", exact: true }),
  ).toBeFocused();
  lateRelease();
  await page.unroute(files);
  await page.clock.fastForward(2_000);
  await expect(picker.getByText("加载超时", { exact: true })).toBeVisible();
  await expect(picker.getByText("Live", { exact: true })).toHaveCount(0);
  await picker.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect(browse).toBeFocused();
  await expect(form.getByLabel(/任务名称/)).toHaveValue("慢速目录任务");

  // Reopening starts a fresh read from the original entry.
  await browse.click();
  await expect(picker.getByText("Live", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(browse).toBeFocused();
});

for (const openingViewport of [
  { width: 1482, height: 460, label: "desktop short", compactWidth: 424 },
  { width: 390, height: 520, label: "narrow", compactWidth: 358 },
] as const) {
  test(`[Task66.2] expands a slow directory in one card and freezes its exit (${openingViewport.label})`, async ({
    page,
  }) => {
    await page.setViewportSize({
      width: openingViewport.width,
      height: openingViewport.height,
    });
    await connectOn(page, "/operations/automation/lifecycle");
    await openCreateCard(page);
    const form = page.locator(".mf-automation-create-dialog");
    const picker = page.getByRole("dialog", { name: "选择来源子目录" });
    const browse = form.getByRole("button", { name: "浏览目录" });
    await form.getByLabel(/任务名称/).fill("慢速目录成功");
    await form.getByLabel(/资源库/).selectOption("source");
    await form.getByLabel("来源范围").selectOption("subdirectory");
    const files = "**/api/resource-libraries/source/files*";

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      files,
      async (route) => {
        await held;
        await route.continue();
      },
      { times: 1 },
    );
    await browse.click();
    await expect(picker.getByText("加载中", { exact: true })).toBeVisible();
    const desktopCompact = await picker.evaluate((card) => ({
      width: (card as HTMLElement).offsetWidth,
      height: (card as HTMLElement).offsetHeight,
    }));
    expect(desktopCompact).toEqual({
      width: openingViewport.compactWidth,
      height: 194,
    });
    await page.evaluate(() => {
      interface Frame {
        readonly at: number;
        readonly height: number;
        readonly header: number;
        readonly body: number;
        readonly footer: number;
        readonly mark: number;
        readonly statusTop: number | null;
        readonly markTop: number | null;
      }
      const frames: Frame[] = [];
      const started = performance.now();
      let stopped = false;
      const tick = () => {
        const card = document.querySelector<HTMLElement>(
          ".mf-automation-source-directory-card",
        );
        if (card !== null) {
          const opacity = (selector: string) => {
            const element = card.querySelector<HTMLElement>(selector);
            return element === null
              ? 1
              : Number.parseFloat(getComputedStyle(element).opacity);
          };
          const status = card.querySelector<HTMLElement>(
            ".mf-card-opening-status",
          );
          const mark = card.querySelector<HTMLElement>(".mf-card-opening-mark");
          const cardTop = card.getBoundingClientRect().top;
          frames.push({
            at: performance.now() - started,
            height: card.offsetHeight,
            header: opacity(".mf-modal-header"),
            body: opacity(".mf-card-opening-content"),
            footer: opacity(".mf-modal-footer"),
            mark: opacity(".mf-card-opening-status"),
            statusTop:
              status === null
                ? null
                : Math.round(status.getBoundingClientRect().top - cardTop),
            markTop:
              mark === null
                ? null
                : Math.round(mark.getBoundingClientRect().top - cardTop),
          });
        }
        if (!stopped && performance.now() - started < 5_000) {
          requestAnimationFrame(tick);
        }
      };
      requestAnimationFrame(tick);
      (
        window as unknown as {
          __directoryFrames: { frames: Frame[]; stop: () => void };
        }
      ).__directoryFrames = {
        frames,
        stop: () => {
          stopped = true;
        },
      };
    });
    const response = page.waitForResponse(files);
    release();
    await response;
    await expect(picker.getByText("当前目录：资源库根目录")).toBeVisible();
    await page.waitForTimeout(350);
    const finalHeight = await picker.evaluate(
      (card) => (card as HTMLElement).offsetHeight,
    );
    const frames = await page.evaluate(() => {
      const sampler = (
        window as unknown as {
          __directoryFrames: {
            frames: {
              at: number;
              height: number;
              header: number;
              body: number;
              footer: number;
              mark: number;
              statusTop: number | null;
              markTop: number | null;
            }[];
            stop: () => void;
          };
        }
      ).__directoryFrames;
      sampler.stop();
      return sampler.frames;
    });
    const compactFrames = frames.filter((frame) => frame.height === 194);
    expect(compactFrames.length).toBeGreaterThan(0);
    const handoffFrames = frames.filter(
      (frame) =>
        frame.height < finalHeight && (frame.header < 1 || frame.mark < 1),
    );
    expect(handoffFrames.length).toBeGreaterThan(0);
    // The leaving loading mark starts from its painted state instead of being
    // erased by a second body fade, then fades with the same handoff.
    expect(handoffFrames[0].mark).toBeGreaterThan(0.9);
    expect(
      handoffFrames.some((frame) => frame.mark > 0 && frame.mark < 0.9),
    ).toBe(true);
    const firstHandoffIndex = frames.indexOf(handoffFrames[0]);
    const lastCompactStatus = frames
      .slice(0, firstHandoffIndex)
      .reverse()
      .find((frame) => frame.markTop !== null);
    expect(lastCompactStatus?.markTop).not.toBeNull();
    expect(handoffFrames[0].markTop).not.toBeNull();
    expect(
      Math.abs(
        (handoffFrames[0].markTop ?? 0) - (lastCompactStatus?.markTop ?? 0),
      ),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(
        (handoffFrames[0].statusTop ?? 0) - (lastCompactStatus?.statusTop ?? 0),
      ),
    ).toBeLessThanOrEqual(1);
    const synchronous = handoffFrames.find(
      (frame) => frame.header > 0.35 && frame.header < 0.65,
    );
    expect(synchronous).toBeDefined();
    expect(
      Math.abs((synchronous?.body ?? 0) - (synchronous?.header ?? 1)),
    ).toBeLessThan(0.08);
    expect(
      Math.abs((synchronous?.footer ?? 0) - (synchronous?.header ?? 1)),
    ).toBeLessThan(0.08);
    expect(frames.at(-1)?.height).toBe(finalHeight);

    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(browse).toBeFocused();

    // Closing while the compact card is visible ends this opening. The real
    // directory answer may still arrive during the exit, but it must not
    // expand the card or replace its single close action.
    await page.clock.install();
    let releaseClose!: () => void;
    const heldClose = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    await page.route(
      files,
      async (route) => {
        await heldClose;
        await route.continue();
      },
      { times: 1 },
    );
    await browse.click();
    await page.clock.fastForward(2_500);
    await expect(picker.getByText("加载中", { exact: true })).toBeVisible();
    const close = picker.getByRole("button", { name: "关闭", exact: true });
    await close.click();
    await expect(picker).toBeVisible();
    const lateResponse = page.waitForResponse(files);
    releaseClose();
    await lateResponse;
    await expect(picker.getByText("加载中", { exact: true })).toBeVisible();
    await expect(close).toBeVisible();
    await expect(
      picker.getByRole("button", { name: "取消", exact: true }),
    ).toHaveCount(0);
    await page.clock.fastForward(200);
    await expect(picker).toHaveCount(0);
    await expect(browse).toBeFocused();
    await expect(form.getByLabel(/任务名称/)).toHaveValue("慢速目录成功");
  });
}

test("[Task66.2] loads the next real directory page without leaving the form", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await connectOn(page, "/operations/automation/lifecycle");
  await openCreateCard(page);
  const form = page.locator(".mf-automation-create-dialog");
  const picker = page.getByRole("dialog", { name: "选择来源子目录" });
  const browse = form.getByRole("button", { name: "浏览目录" });
  await form.getByLabel(/任务名称/).fill("分页目录任务");
  await form.getByLabel(/资源库/).selectOption("source");
  await form.getByLabel("来源范围").selectOption("subdirectory");
  const files = "**/api/resource-libraries/source/files*";
  const requests: string[] = [];
  // The production browse supports a bounded page size. Keep the harness's
  // real entries and real cursor, but ask for one entry per page so this
  // journey can exercise the actual continuation path on a small fixture.
  await page.route(files, async (route) => {
    const url = new URL(route.request().url());
    expect(url.pathname).toBe("/api/resource-libraries/source/files");
    if (requests.length === 0) {
      expect(url.searchParams.get("path") ?? "").toBe("");
    }
    requests.push(url.toString());
    url.searchParams.set("limit", "1");
    await route.continue({ url: url.toString() });
  });
  await browse.click();
  await expect(picker.getByText("Dialog", { exact: true })).toBeVisible();
  const more = picker.getByRole("button", { name: "加载更多目录" });
  await expect(more).toBeVisible();
  for (let step = 0; step < 8; step += 1) {
    if ((await picker.getByText("Live", { exact: true }).count()) > 0) break;
    const nextPage = page.waitForResponse(files);
    await more.click();
    await nextPage;
  }
  await expect(picker.getByText("Live", { exact: true })).toBeVisible();
  expect(requests.length).toBeGreaterThan(1);
  await expect(picker.getByText("当前目录：资源库根目录")).toBeVisible();
  await picker
    .getByRole("listitem")
    .filter({ hasText: "Live" })
    .getByRole("button", { name: "进入" })
    .click();
  await expect(picker.getByText("当前目录：Live")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(browse).toBeFocused();
  expect((await harnessState(page)).definitions).toHaveLength(0);
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`the compact directory card returns to whole-library scope (${reducedMotion})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await page.setViewportSize({ width: 1280, height: 800 });
    await connectOn(page, "/operations/automation/lifecycle");
    await openCreateCard(page);
    const form = page.locator(".mf-automation-create-dialog");
    const scope = form.getByLabel("来源范围");
    const picker = page.getByRole("dialog", { name: "选择来源子目录" });
    await form.getByLabel(/任务名称/).fill("资源库范围");
    await form.getByLabel(/资源库/).selectOption("source");
    await scope.selectOption("subdirectory");
    await form.getByLabel("来源子目录").fill("Live");
    await form.getByRole("button", { name: "浏览目录" }).click();
    await picker
      .getByRole("button", { name: "资源库根目录", exact: true })
      .click();
    await expect(picker.getByText("当前目录：资源库根目录")).toBeVisible();

    const confirmRoot = picker.getByRole("button", {
      name: "选择资源库根目录",
    });
    await expect(confirmRoot).toBeEnabled();
    const size = await picker.evaluate((card) => ({
      width: (card as HTMLElement).offsetWidth,
      height: (card as HTMLElement).offsetHeight,
    }));
    expect(size.width).toBeLessThanOrEqual(440);
    expect(size.height).toBeLessThanOrEqual(380);

    await confirmRoot.evaluate((button) => {
      button.addEventListener(
        "click",
        () => {
          const scope = document.querySelector<HTMLElement>(
            ".mf-automation-source-scope",
          )!;
          const picker = button.closest<HTMLElement>(".mf-modal-layer")!;
          const card = button.closest<HTMLElement>(".mf-modal-card")!;
          const status = document.querySelector<HTMLSelectElement>(
            "#automation-create-scope-mode",
          )!;
          const startHeight = scope.offsetHeight;
          let overlapped = false;
          const sample = () => {
            const height = scope.getBoundingClientRect().height;
            const opacity = Number(getComputedStyle(card).opacity);
            if (
              picker.classList.contains("mf-modal-layer-exiting") &&
              picker.isConnected &&
              status.value === "root" &&
              height > 0 &&
              height < startHeight &&
              opacity > 0 &&
              opacity < 1
            )
              overlapped = true;
            if (picker.isConnected || height > 0) requestAnimationFrame(sample);
            else scope.dataset.returnMotion = overlapped ? "together" : "none";
          };
          requestAnimationFrame(sample);
        },
        { once: true },
      );
    });

    await confirmRoot.click();
    await expect(picker).toHaveCount(0);
    await expect(scope).toHaveValue("root");
    await expect(scope).toBeFocused();
    await expect(form.getByLabel(/任务名称/)).toHaveValue("资源库范围");
    await expect(form.getByRole("textbox", { name: "来源子目录" })).toHaveCount(
      0,
    );
    await expect(form.locator(".mf-automation-source-scope")).toHaveAttribute(
      "data-return-motion",
      reducedMotion === "reduce" ? "none" : "together",
    );
    await scope.selectOption("subdirectory");
    await expect(form.getByLabel("来源子目录")).toHaveValue("");
    expect((await harnessState(page)).definitions).toHaveLength(0);
  });
}

test("[Task66.3] closes a lost create at the eight second deadline and never rereads it", async ({
  page,
}) => {
  await connectOn(page, "/operations/automation/lifecycle");
  await openCreateCard(page);
  await page.getByLabel(/任务名称/).fill("丢响应任务");
  await page.getByLabel(/资源库/).selectOption("source");
  const api = recordApiCalls(page);
  let verifyReads = 0;
  page.on("request", (request) => {
    if (request.url().includes("/publication-intent")) verifyReads += 1;
  });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/api/operations/automation/definitions",
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await hold;
      await route.fetch();
      await route.abort();
    },
  );
  const create = page.getByRole("button", { name: "创建任务" });
  try {
    await create.click();
    await expect(create).toHaveAttribute("aria-disabled", "true");
    // Nothing is painted in the silent first half second; the locked values
    // stay exactly as submitted.
    await expect(
      page.locator("[data-automation-create-primary][data-pending]"),
    ).toHaveCount(0);
    await expect(page.getByLabel(/任务名称/)).toBeDisabled();
    // The deadline closes the card with only the timeout statement. No
    // pending receipt block or reconciliation entry is inserted.
    await expect(page.getByText("操作超时，请以实际页面为准")).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "核对本次创建" }),
    ).toHaveCount(0);
    await expect(page.locator(".mf-automation-success-toast")).toHaveCount(0);
    expect((await harnessState(page)).definitions).toHaveLength(0);
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
  await expect
    .poll(async () => (await harnessState(page)).definitions.length)
    .toBe(1);
  const createdId = (await harnessState(page)).definitions[0].id;
  // A refresh reads only the current inventory. It never reconciles the
  // released request again and never claims its success.
  const readsBeforeReload = verifyReads;
  await page.reload();
  await expect(page.getByText(/已核对：已保存「丢响应任务」/)).toHaveCount(0);
  await expect.poll(() => verifyReads).toBe(readsBeforeReload);
  await expect(
    page.locator("[data-automation-definition-row]").first(),
  ).toHaveAttribute("data-automation-definition-row", createdId);
  expect(
    api.filter(
      (call) =>
        call.method === "POST" &&
        call.path === "/api/operations/automation/definitions",
    ),
  ).toHaveLength(1);
  expect((await harnessState(page)).definitions.map((item) => item.id)).toEqual(
    [createdId],
  );
});

test("[PATCH-20261215-1] fits narrow screens, reduced motion and keyboard focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await connectOn(page, "/operations/automation?sort=name");
  await page
    .getByRole("button", { name: "新建自动化任务", exact: true })
    .click();
  await openCreateCard(page);

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.width ?? 0).toBeLessThanOrEqual(390);
  await expect(page.getByRole("button", { name: "创建任务" })).toBeInViewport();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  // Keyboard focus stays inside the dialog while tabbing.
  for (let index = 0; index < 20; index += 1) {
    await page.keyboard.press("Tab");
  }
  expect(
    await page.evaluate(
      () => document.activeElement?.closest('[role="dialog"]') !== null,
    ),
  ).toBe(true);

  // Reduced motion still completes close and focus return; it never relies on
  // an animation event to unmount.
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "新建自动化任务", exact: true }),
  ).toBeFocused();

  // The unsaved-close choice still fits the narrow viewport and is operable
  // with the keyboard, including the smallest supported width.
  await page.keyboard.press("Enter");
  await openCreateCard(page);
  await page.getByLabel(/任务名称/).fill("窄屏关闭");
  await page.keyboard.press("Escape");
  await expectCloseChoiceVisible(page);
  await page.keyboard.press("Enter");
  await expect(page.getByLabel(/任务名称/)).toHaveValue("窄屏关闭");

  await page.setViewportSize({ width: 320, height: 844 });
  await page.keyboard.press("Escape");
  await expectCloseChoiceVisible(page);
  const narrowOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(narrowOverflow).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "放弃并关闭" }).click();
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "新建自动化任务", exact: true }),
  ).toBeFocused();
});

test("[PATCH-20261215-1] keeps the close choice reachable from every close entry", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const before = await harnessState(page);
  await connectOn(page, "/operations/automation?sort=name");
  // Give the workspace a previous in-app list entry so browser Back is a real
  // same-document history gesture.
  await page.getByRole("button", { name: "执行记录", exact: true }).click();
  await expect(page).toHaveURL(/tab=records/);
  await page.getByRole("button", { name: "任务列表", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/automation/);
  const api = recordApiCalls(page);

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 520 },
  ] as const) {
    await page.setViewportSize(viewport);
    const backdropPoint = {
      x: viewport.width - 4,
      y: viewport.height - 4,
    };
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion });
      await page
        .getByRole("button", { name: "新建自动化任务", exact: true })
        .click();
      await openCreateCard(page);
      const taskName = page.getByLabel(/任务名称/);
      await taskName.fill("未保存的关闭实验");
      const createScroll = page.locator(".mf-automation-create-scroll");
      // The × button, Escape and the backdrop all surface the same pinned choice,
      // fully inside the card, with focus on the safe action. Every confirmation
      // dismissal returns the original field, selection and in-card scroll; the
      // following keystroke must replace that selection in both motion modes.
      for (const trigger of ["close-x", "escape", "backdrop"] as const) {
        for (const dismissal of [
          "continue",
          "confirm-x",
          "confirm-backdrop",
          "confirm-escape",
        ] as const) {
          await taskName.fill("未保存的关闭实验");
          await taskName.focus();
          await taskName.evaluate((input: HTMLInputElement) => {
            input.setSelectionRange(2, 5);
            const scroll = input
              .closest(".mf-automation-create-dialog")
              ?.querySelector<HTMLElement>(".mf-automation-create-scroll");
            if (scroll !== null && scroll !== undefined) {
              scroll.scrollTop = Math.min(90, scroll.scrollHeight);
            }
          });
          const beforeScroll = await createScroll.evaluate(
            (scroll) => scroll.scrollTop,
          );
          if (trigger === "close-x") {
            await page
              .getByRole("button", { name: "关闭新建自动化任务" })
              .click();
          } else if (trigger === "escape") {
            await page.keyboard.press("Escape");
          } else {
            await page.mouse.click(backdropPoint.x, backdropPoint.y);
          }
          await expectCloseChoiceVisible(page);
          if (dismissal === "continue") {
            await page
              .getByRole("button", { name: "继续编辑", exact: true })
              .click();
          } else if (dismissal === "confirm-x") {
            await page
              .getByRole("button", { name: "关闭提示并继续编辑", exact: true })
              .click();
          } else if (dismissal === "confirm-escape") {
            await page.keyboard.press("Escape");
          } else {
            await page.mouse.click(8, 8);
          }
          await expect(
            page.getByRole("alertdialog", { name: "放弃未保存的修改？" }),
          ).toHaveCount(0);
          await expect(page.getByRole("dialog")).toBeVisible();
          await expect(taskName).toHaveValue("未保存的关闭实验");
          await expect(taskName).toBeFocused();
          const restoredState = await taskName.evaluate(
            (input: HTMLInputElement) => ({
              start: input.selectionStart,
              end: input.selectionEnd,
              scroll: input
                .closest(".mf-automation-create-dialog")
                ?.querySelector<HTMLElement>(".mf-automation-create-scroll")
                ?.scrollTop,
            }),
          );
          expect(restoredState.start).toBe(2);
          expect(restoredState.end).toBe(5);
          expect(restoredState.scroll).toBe(beforeScroll);
          await page.keyboard.type("新");
          await expect(taskName).toHaveValue("未保新闭实验");
          await expect(taskName).toBeFocused();
        }
      }

      // Discarding returns to the original list context with the create entry
      // focused, and nothing was published.
      await page.getByRole("button", { name: "取消" }).click();
      await expectCloseChoiceVisible(page);
      await page.getByRole("button", { name: "放弃并关闭" }).click();
      await expect(
        page.getByRole("heading", { name: "新建自动化任务" }),
      ).toHaveCount(0);
      await expect(page).toHaveURL(/\/operations\/automation(\?.*)?$/);
      await expect(
        page.getByRole("button", { name: "新建自动化任务", exact: true }),
      ).toBeFocused();
    }
  }

  const after = await harnessState(page);
  expect(after.activeRevisionId).toBe(before.activeRevisionId);
  expect(after.definitions).toEqual(before.definitions);
  expect(api.filter((call) => call.method !== "GET")).toEqual([]);
});

test("keeps one in-flight create state and blocks leaving until the real result", async ({
  page,
}) => {
  let release: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await connectOn(page, "/operations/automation/lifecycle");
  await openCreateCard(page);
  await page.getByLabel(/任务名称/).fill("进行中的真实创建");
  await page.getByLabel(/资源库/).selectOption("source");
  const api = recordApiCalls(page);

  await page.route(
    "**/api/operations/automation/definitions",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      // The real command reaches the backend; only its response delivery is
      // held so the in-flight state can be observed without a fake entry point.
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
    },
  );

  const createSelectors: SubmissionSelectors = {
    field: "#automation-create-name",
    body: ".mf-automation-create-scroll",
    attention: "[data-automation-create-attention]",
  };
  await markSubmissionField(page, createSelectors);
  const beforeSubmit = await sampleSubmissionCard(page, createSelectors);

  await page.getByRole("button", { name: "创建任务" }).click();
  // The submitted presentation stays: same form node, body size, scroll
  // offset and primary words. The retained command is not an unknown result
  // yet, so no progress copy or pending block is inserted into the card.
  await expect(page.getByRole("button", { name: "创建任务" })).toBeDisabled();
  const inFlight = await sampleSubmissionCard(page, createSelectors);
  expectSubmittedPresentation(beforeSubmit, inFlight);
  await expect(page.getByText("正在创建…", { exact: true })).toHaveCount(0);
  await expect(page.getByText("创建中…", { exact: true })).toHaveCount(0);
  // The submitted footer note is part of the same presentation: waiting for
  // the command replaces neither its words nor its height.
  await expect(
    page.getByText("创建后未启用，可在列表中启用或运行一次。"),
  ).toBeVisible();
  await expect(page.getByText(/创建命令正在等待结果/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "核对本次创建" })).toHaveCount(
    0,
  );
  await expect(page.getByText("上次创建结果待核对")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "继续编辑", exact: true }),
  ).toHaveCount(0);
  // The submitted create owns its exact values: the enable switch and the name
  // field are really disabled, so a late toggle cannot change the primary words
  // while the command still creates the submitted disabled definition.
  await expect(page.getByLabel("启用定时计划")).toBeDisabled();
  await expect(page.getByLabel(/任务名称/)).toBeDisabled();
  // A forced gesture on the real disabled controls changes nothing: no late
  // enable choice, no renamed candidate, unchanged primary words.
  await page.getByLabel(/任务名称/).click({ force: true });
  await page.keyboard.type("迟到的改名");
  await expect(page.getByLabel(/任务名称/)).toHaveValue("进行中的真实创建");
  await page.getByLabel("启用定时计划").click({ force: true });
  await expect(page.getByLabel("启用定时计划")).not.toBeChecked();
  await expect(page.getByRole("button", { name: "创建任务" })).toBeDisabled();

  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "取消" })).toBeDisabled();
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toBeVisible();
  await expect(page.getByText(/已暂时阻止离开本页/)).toHaveCount(0);

  await startExitSampler(page);
  await observeAutomationHandoff(page);
  (release as unknown as () => void)();
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已创建",
  );
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toHaveCount(0);
  await expectAutomationHandoff(page, { tableAlreadyPresent: false });
  // Every rendered exit frame keeps the submitted words and disabled action,
  // and no in-card success block replaces the form before the toast does.
  expectQuietSuccessExit(
    await stopExitSampler(page),
    "创建任务",
    "创建后未启用，可在列表中启用或运行一次。",
  );

  const state = await harnessState(page);
  expect(state.definitions).toHaveLength(1);
  expect(state.definitions[0].name).toBe("进行中的真实创建");
  expect(state.definitions[0].enabled).toBe(false);
  expect(state.occurrenceTotal).toBe(0);
  expect(
    api.filter(
      (call) =>
        call.method === "POST" &&
        call.path === "/api/operations/automation/definitions",
    ),
  ).toHaveLength(1);
});

test("explains an invalid Cron, keeps Active unchanged and creates the corrected plan", async ({
  page,
}) => {
  const before = await harnessState(page);
  const api = recordApiCalls(page);
  await connectOn(page, "/operations/automation/lifecycle");
  await openCreateCard(page);
  await page.getByLabel(/任务名称/).fill("时间计划纠正任务");
  await page.getByLabel(/资源库/).selectOption("source");
  await page.getByLabel("执行频率").selectOption("cron");
  const cron = page.getByLabel("Cron 表达式");
  await cron.fill("61 8 * * *");
  await page.getByRole("button", { name: "创建任务" }).click();

  // The invalid minute is named in Chinese next to the field, the field is
  // marked, and no create command or schedule preview result is fabricated.
  const correction = page.locator("#automation-create-cron-error");
  await expect(correction).toHaveText(/第 1 段（分钟）必须在 0–59 之间/);
  await expect(correction).toBeVisible();
  await expect(cron).toHaveAttribute("aria-invalid", "true");
  await expect(cron).toBeFocused();
  expect(
    api.filter(
      (call) =>
        call.method === "POST" &&
        call.path === "/api/operations/automation/definitions",
    ),
  ).toHaveLength(0);
  const rejected = await harnessState(page);
  expect(rejected.activeRevisionId).toBe(before.activeRevisionId);
  expect(rejected.definitions).toEqual(before.definitions);

  // A backend rejection of the same time plan is explained at the schedule
  // area with a reachable next action, never as a raw code alone.
  await page.route(
    "**/api/operations/automation/definitions",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "automation_definition_invalid_field",
            message: "Automation Task Definition field is invalid",
            details: {
              stage: "compose",
              durableState: "active_unchanged",
              sideEffects: "none",
              retrySafe: true,
              nextAction:
                "correct the reported Automation Task Definition field, then save again",
            },
          },
        }),
      });
    },
  );
  await cron.fill("0 8 * * *");
  await expect(page.getByText(/Cron 0 8 \* \* \*/)).toBeVisible();
  await page.getByRole("button", { name: "创建任务" }).click();
  await expect(page.getByText("创建未生效")).toBeVisible();
  await expect(
    page.getByText(/请先检查“运行时间”中的 Cron 表达式与 IANA 时区/),
  ).toBeVisible();
  await expect(page.getByRole("group", { name: "提交反馈" })).toBeVisible();
  await expect(cron).toHaveValue("0 8 * * *");
  await expect(cron).toBeFocused();
  await expect(page.getByRole("button", { name: "核对本次创建" })).toHaveCount(
    0,
  );
  const rejectedState = await harnessState(page);
  expect(rejectedState.activeRevisionId).toBe(before.activeRevisionId);
  expect(rejectedState.definitions).toEqual(before.definitions);

  // The corrected plan publishes exactly one disabled definition and no run.
  await page.unroute("**/api/operations/automation/definitions");
  await page.getByRole("button", { name: "创建任务" }).click();
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已创建",
  );

  const after = await harnessState(page);
  expect(after.definitions).toHaveLength(1);
  const created = after.definitions[0];
  expect(created.name).toBe("时间计划纠正任务");
  expect(created.enabled).toBe(false);
  expect(created.cron).toBe("0 8 * * *");
  expect(created.intervalSeconds).toBeNull();
  expect(created.timezone).not.toBeNull();
  expect(after.occurrenceTotal).toBe(0);
  expect(after.activeRevisionId).not.toBe(before.activeRevisionId);
  expect(
    api.filter(
      (call) =>
        call.method === "POST" &&
        call.path === "/api/operations/automation/definitions",
    ),
  ).toHaveLength(2);
});

test("[PATCH-20261215-1] [Task66.3] an interrupted create review keeps the card and retries cleanly", async ({
  browser,
  page,
}) => {
  await connectOn(page, "/operations/automation/lifecycle");
  await openCreateCard(page);
  await page.getByLabel(/任务名称/).fill("Recovered create");
  await page.getByLabel(/资源库/).selectOption("source");
  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await connectOn(peer, "/operations/automation/lifecycle");
  await openCreateCard(peer);
  await peer.getByLabel(/任务名称/).fill("Peer create");
  await peer.getByLabel(/资源库/).selectOption("source");
  await peer.getByRole("button", { name: "创建任务" }).click();
  await expect(peer.getByRole("dialog")).toHaveCount(0);
  await peerContext.close();

  let writes = 0;
  page.on("request", (request) => {
    if (request.method() === "POST") writes += 1;
  });
  const dialog = page.getByRole("dialog", { name: "新建自动化任务" });
  await dialog.getByRole("button", { name: "创建任务" }).click();
  await expect(dialog.getByRole("button", { name: "重新读取" })).toBeVisible();
  await page.route(
    "**/api/operations/automation/definitions",
    async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      await route.abort("connectionreset");
    },
    { times: 1 },
  );
  await dialog.getByRole("button", { name: "重新读取" }).click();
  await expect(dialog.getByText("暂无法核对")).toBeVisible();
  await expect(dialog.getByLabel(/任务名称/)).toHaveValue("Recovered create");
  await expect(dialog.getByRole("button", { name: "创建任务" })).toBeDisabled();
  await dialog.getByRole("button", { name: "重新读取" }).click();
  await expect(dialog.getByRole("button", { name: "创建任务" })).toBeEnabled();
  await dialog.getByRole("button", { name: "创建任务" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("row").filter({
      has: page.getByText("Recovered create", { exact: true }),
    }),
  ).toBeVisible();
  expect(writes).toBe(2);
});

test("[PATCH-20261215-1] [Task66.3] a proved create reconciliation reports the current saved state after a peer change", async ({
  page,
  browser,
}) => {
  // The create commits with enablement but only its response is lost. A peer
  // then disables the definition while the original card is still inside its
  // eight second window, so the original request's own durable proof must
  // separate what the command did (created and enabled) from the current
  // saved state (disabled by a later modification): no present-tense claim,
  // no second create POST and no automatic re-enable. A refresh afterwards
  // reads only the current list and never re-reads the released command.
  let createPosts = 0;
  let verifyReads = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname ===
        "/api/operations/automation/definitions"
    ) {
      createPosts += 1;
    }
    if (request.url().includes("/publication-intent")) verifyReads += 1;
  });
  await connectOn(page, "/operations/automation/lifecycle");
  await openCreateCard(page);
  await page.getByLabel(/任务名称/).fill("核对当前状态任务");
  await page.getByLabel(/资源库/).selectOption("source");
  await page.getByLabel("启用定时计划").check();
  await page.route(
    "**/api/operations/automation/definitions",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      // The real backend commits; only the successful response is replaced.
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "b_lost_response", message: "response unavailable" },
        }),
      });
    },
  );
  // Hold the original request's evidence until the peer has changed the
  // saved definition, so the reconciliation really reports that later state.
  let releaseVerify!: () => void;
  const verifyGate = new Promise<void>((resolve) => {
    releaseVerify = resolve;
  });
  const verifyPath =
    "**/api/operations/automation/definitions/*/publication-intent";
  await page.route(verifyPath, async (route) => {
    await verifyGate;
    await route.continue();
  });
  await page.getByRole("button", { name: "创建并启用" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("button", { name: "创建并启用" })).toBeDisabled();
  await expect
    .poll(async () => (await harnessState(page)).definitions.length)
    .toBe(1);
  const created = await harnessState(page);
  expect(created.definitions[0]?.enabled).toBe(true);

  // The peer disables the definition through the real row edit entry.
  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await connectOn(peer, "/operations/automation");
  await peer.getByRole("button", { name: "编辑", exact: true }).first().click();
  await expect(
    peer.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
  await peer.getByLabel("启用定时计划").uncheck();
  await peer.getByRole("button", { name: "保存", exact: true }).click();
  await expect(peer).toHaveURL(/\/operations\/automation(\?.*)?$/);
  await expect(peer.getByRole("dialog")).toHaveCount(0);
  const durable = await harnessState(page);
  expect(durable.definitions[0]?.enabled).toBe(false);
  await peerContext.close();

  releaseVerify();
  await expect(
    page.getByText(/当前为「核对当前状态任务」，已停用/),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // A real reload reads only the current inventory: the released command is
  // not read again, and the list shows the peer's durable state.
  const readsBeforeReload = verifyReads;
  await page.reload();
  await expect(
    page.getByText(/已核对：任务曾保存，当前状态已变化/),
  ).toHaveCount(0);
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: "核对当前状态任务" })
      .getByText("停用", { exact: true }),
  ).toBeVisible();
  await expect.poll(() => verifyReads).toBe(readsBeforeReload);
  expect(createPosts).toBe(1);
  const after = await harnessState(page);
  expect(after.definitions[0]?.enabled).toBe(false);
  expect(after.occurrenceTotal).toBe(0);
});

test("[PATCH-20261215-1] opens create and edit cards from a scrolled list without moving or resizing the background", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 900 });
  await connectOn(page, "/operations/automation");

  const heading = page.getByRole("heading", {
    name: "自动化",
    exact: true,
    level: 1,
  });
  await expect(heading).toBeVisible();
  await expect(page.locator(".mf-page-context")).toHaveCount(0);

  // Use real rows so the background can scroll before either card opens.
  for (const name of ["滚动夹具一", "滚动夹具二", "滚动夹具三", "滚动背景"]) {
    await page
      .getByRole("button", { name: "新建自动化任务", exact: true })
      .click();
    await openCreateCard(page);
    await page.getByLabel(/任务名称/).fill(name);
    await page.getByLabel(/资源库/).selectOption({ index: 1 });
    await page.getByLabel("处理上限").fill("5");
    await page.getByRole("button", { name: "创建任务" }).click();
    await expect(page.locator(".mf-automation-success-toast")).toContainText(
      name,
    );
    await expect(page.locator(".mf-automation-create-layer")).toHaveCount(0);
  }
  // Wait for the create's own saved-row readback focus before the next step
  // takes the operator's focus position.
  const lastCreated = page.getByRole("row").filter({ hasText: "滚动背景" });
  await expect(lastCreated).toBeVisible();
  await expect
    .poll(() =>
      lastCreated.evaluate((row) => row.contains(document.activeElement)),
    )
    .toBe(true);

  // Narrow the viewport only as far as needed so a real scrolled list exists.
  for (const height of [900, 760, 620, 500]) {
    await page.setViewportSize({ width: 1536, height });
    const available = await page.evaluate(
      () => document.documentElement.scrollHeight - window.innerHeight,
    );
    if (available >= 60) break;
  }
  await page
    .getByRole("button", { name: "新建自动化任务", exact: true })
    .focus();
  const targetY = Math.min(
    90,
    await page.evaluate(
      () => document.documentElement.scrollHeight - window.innerHeight,
    ),
  );
  expect(targetY).toBeGreaterThan(20);
  await page.evaluate((top) => window.scrollTo(0, top), targetY);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(targetY);
  // The shared rail hides the classic scrollbar, so the ordinary list has no
  // reserved width to remove or restore while a card opens.
  const gutter = await page.evaluate(() => {
    const htmlGutter = window.innerWidth - document.documentElement.clientWidth;
    const bodyGutter =
      document.body.clientWidth > 0
        ? window.innerWidth - document.body.clientWidth
        : 0;
    return Math.max(htmlGutter, bodyGutter);
  });
  expect(gutter).toBe(0);
  const entry = page.getByRole("button", {
    name: "新建自动化任务",
    exact: true,
  });
  // Keyboard activation keeps the operator's scroll: the entry received focus
  // before scrolling and activating it does not auto-scroll the background.
  await expect(entry).toBeFocused();

  // A slow, real authority read keeps the card/background stable.
  await page.route(
    "**/api/operations/automation/definitions",
    async (route) => {
      if (route.request().method() === "GET") {
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
      await route.continue();
    },
  );
  await startOpenSampler(page);
  await page.keyboard.press("Enter");
  const createCard = page.getByRole("dialog", { name: "新建自动化任务" });
  await expect(createCard.getByText("加载中", { exact: true })).toBeVisible();
  await expect(createCard.getByLabel(/任务名称/)).toHaveCount(0);
  await expect(page.getByLabel(/任务名称/)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(
    createCard.getByRole("button", { name: "关闭新建自动化任务" }),
  ).toBeFocused();
  await page.waitForTimeout(350);
  const createFrames = await stopOpenSampler(page);
  const createCards = createFrames.filter((frame) => frame.cardTop !== null);
  expect(createCards.length).toBeGreaterThan(3);
  const settledCreate = createCards.slice(-6);
  expect(settledCreate.length).toBeGreaterThan(3);
  expect(new Set(settledCreate.map((frame) => frame.cardTop)).size).toBe(1);
  expect(new Set(settledCreate.map((frame) => frame.cardHeight)).size).toBe(1);
  const firstCreateHeight = createCards[0]?.cardHeight ?? 0;
  const finalCreateHeight = settledCreate.at(-1)?.cardHeight ?? 0;
  expect(firstCreateHeight).toBeLessThan(finalCreateHeight);
  expect(
    Math.min(...createFrames.map((frame) => frame.scrollY)),
  ).toBeGreaterThanOrEqual(targetY);
  expect(
    Math.max(...createFrames.map((frame) => frame.scrollY)),
  ).toBeLessThanOrEqual(targetY);
  const headingBoxes = createFrames
    .filter((frame) => frame.headingX !== null)
    .map((frame) => `${frame.headingX}:${frame.headingWidth}`);
  expect(headingBoxes).toHaveLength(createFrames.length);
  expect(new Set(headingBoxes).size).toBe(1);
  // Opening the card never adds or removes page width and never pads the body.
  expect(new Set(createFrames.map((frame) => frame.gutter)).size).toBe(1);
  expect(createFrames.every((frame) => frame.gutter === gutter)).toBe(true);
  expect(createFrames.every((frame) => frame.bodyPaddingRight === "")).toBe(
    true,
  );

  await page.getByRole("button", { name: "取消" }).click();
  await expect(page).toHaveURL(/\/operations\/automation$/);
  await expect(entry).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(targetY);
  await page.unroute("**/api/operations/automation/definitions");

  // Edit uses the same overlay guarantee with a slow real definition read and
  // reduced motion; the already-scrolled list must not move at all.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(
    /\/api\/operations\/automation\/definitions\/[^/]+$/,
    async (route) => {
      if (route.request().method() === "GET") {
        // Read the real definition, then hold only its delivery so the
        // background and the waiting card can be sampled together.
        const response = await route.fetch();
        await new Promise((resolve) => setTimeout(resolve, 700));
        await route.fulfill({ response });
        return;
      }
      await route.continue();
    },
  );
  const row = page.getByRole("row").filter({ hasText: "滚动背景" });
  await expect(row).toBeVisible();
  const editEntry = row.getByRole("button", { name: "编辑", exact: true });
  await page.evaluate((top) => window.scrollTo(0, top), targetY);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(targetY);
  await startOpenSampler(page);
  await expect(editEntry).toBeInViewport();
  await editEntry.click();
  const editCard = page.getByRole("dialog", { name: "编辑自动化任务" });
  await expect(editCard.getByText("加载中", { exact: true })).toBeVisible();
  await expect(editCard.getByLabel(/任务名称/)).toHaveCount(0);
  await expect(page.getByLabel(/任务名称/)).toHaveValue("滚动背景");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(
    editCard.getByRole("button", { name: "关闭编辑自动化任务" }),
  ).toBeFocused();
  await page.waitForTimeout(350);
  const editFrames = await stopOpenSampler(page);
  const editCards = editFrames.filter((frame) => frame.cardTop !== null);
  expect(editCards.length).toBeGreaterThan(3);
  const settledEdit = editCards.slice(-6);
  expect(settledEdit.length).toBeGreaterThan(3);
  expect(new Set(settledEdit.map((frame) => frame.cardTop)).size).toBe(1);
  expect(new Set(settledEdit.map((frame) => frame.cardHeight)).size).toBe(1);
  const firstEditHeight = editCards[0]?.cardHeight ?? 0;
  const finalEditHeight = settledEdit.at(-1)?.cardHeight ?? 0;
  expect(firstEditHeight).toBeLessThan(finalEditHeight);
  expect(
    Math.min(...editFrames.map((frame) => frame.scrollY)),
  ).toBeGreaterThanOrEqual(targetY);
  expect(
    Math.max(...editFrames.map((frame) => frame.scrollY)),
  ).toBeLessThanOrEqual(targetY);
  expect(
    new Set(
      editFrames
        .filter((frame) => frame.headingX !== null)
        .map((frame) => `${frame.headingX}:${frame.headingWidth}`),
    ).size,
  ).toBe(1);
  expect(new Set(editFrames.map((frame) => frame.gutter)).size).toBe(1);
  expect(editFrames.every((frame) => frame.gutter === gutter)).toBe(true);
  expect(editFrames.every((frame) => frame.bodyPaddingRight === "")).toBe(true);

  await page.getByRole("button", { name: "取消" }).click();
  await expect(page).toHaveURL(/\/operations\/automation$/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(targetY);
  await expect(editEntry).toBeFocused();
});

test("[PATCH-20261215-1] changes execution frequency without jumping the form", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await connectOn(page, "/operations/automation");
  await page
    .getByRole("button", { name: "新建自动化任务", exact: true })
    .click();
  const schedule = page.getByRole("region", { name: "运行时间" });
  const frequency = schedule.getByLabel("执行频率");
  const fields = schedule.locator(".mf-automation-create-grid");
  const interval = schedule.getByLabel("执行间隔");
  await interval.fill("2.5");
  await frequency.scrollIntoViewIfNeeded();
  await frequency.focus();

  const start = await fields.evaluate((element) => element.clientHeight);
  const originalTop = (await frequency.boundingBox())?.y;
  await frequency.selectOption("weekly");
  const glide = await fields.evaluate(
    (element) => element.getAnimations()[0]?.effect?.getTiming().duration,
  );
  expect(glide).toBeGreaterThan(0);
  await expect(frequency).toBeFocused();
  await expect(schedule.getByLabel("每周星期")).toBeVisible();
  await expect(schedule.getByLabel("运行时间", { exact: true })).toBeVisible();
  await expect(interval).toHaveCount(0);
  await expect
    .poll(() => fields.evaluate((element) => element.clientHeight))
    .toBeGreaterThan(start);
  expect((await frequency.boundingBox())?.y).toBe(originalTop);

  await frequency.selectOption("daily");
  await frequency.selectOption("cron");
  await expect(schedule.getByLabel("Cron 表达式")).toBeVisible();
  await expect(schedule.getByLabel("每天运行时间")).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await frequency.selectOption("interval");
  await expect(interval).toHaveValue("2.5");
  expect(
    await fields.evaluate((element) => element.getAnimations().length),
  ).toBe(0);
  expect(await fields.evaluate((element) => element.clientHeight)).toBe(start);
});

test("renders the shared enable switch on the limit control row at both widths", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 900 });
  await connectOn(page, "/operations/automation/lifecycle");
  await openCreateCard(page);

  const toggle = page.getByRole("switch", { name: "启用定时计划" });
  await expect(toggle).not.toBeChecked();
  const track = await toggle.boundingBox();
  const limit = await page.getByLabel("处理上限").boundingBox();
  const label = await page
    .locator(".mf-automation-create-toggle-text")
    .boundingBox();
  expect(track).not.toBeNull();
  expect(limit).not.toBeNull();
  expect(label).not.toBeNull();
  const center = (box: { y: number; height: number }) => box.y + box.height / 2;
  // A compact 44x24 track, not a full-width text-input box.
  expect(track?.width ?? 0).toBeGreaterThanOrEqual(40);
  expect(track?.width ?? 0).toBeLessThanOrEqual(48);
  expect(track?.height ?? 0).toBeGreaterThanOrEqual(20);
  expect(track?.height ?? 0).toBeLessThanOrEqual(26);
  // The switch and its text share one control row that lines up with the
  // adjacent 处理上限 input.
  const trackBox = track as { y: number; height: number; width: number };
  const limitBox = limit as { y: number; height: number };
  const labelBox = label as { y: number; height: number };
  expect(Math.abs(center(trackBox) - center(limitBox))).toBeLessThanOrEqual(2);
  expect(Math.abs(center(trackBox) - center(labelBox))).toBeLessThanOrEqual(2);

  // Keyboard focus and state are operable through the same control.
  await toggle.focus();
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Space");
  await expect(toggle).toBeChecked();
  await page.keyboard.press("Space");
  await expect(toggle).not.toBeChecked();

  // Narrow: the form stays readable and never overflows the page.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(toggle).toBeVisible();
  const narrowTrack = await toggle.boundingBox();
  expect(narrowTrack?.width ?? 0).toBeLessThanOrEqual(48);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await page.getByLabel(/任务名称/).fill("预览布局测试");
  const preview = page.locator(".mf-automation-create-preview");
  const row = preview.locator(".mf-automation-create-upcoming");
  const upcoming = row.locator("time");
  const previewHeight = await preview.evaluate(
    (element) => element.clientHeight,
  );
  await expect(upcoming).toHaveCount(0);

  await page.getByLabel(/资源库/).selectOption({ index: 1 });
  await expect(upcoming).toHaveCount(1);
  await expect(row).toHaveCSS("animation-name", "mf-automation-create-fade-in");
  expect(await preview.evaluate((element) => element.clientHeight)).toBe(
    previewHeight,
  );
  expect(
    await row.evaluate(
      (element) =>
        element.clientHeight <=
        Math.ceil(parseFloat(getComputedStyle(element).lineHeight)),
    ),
  ).toBe(true);
  await toggle.scrollIntoViewIfNeeded();
  await toggle.focus();
  const scroll = page.locator(".mf-automation-create-scroll");
  const scrollTop = await scroll.evaluate((element) => element.scrollTop);
  const height = await preview.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  const nextRun = await upcoming.innerText();

  for (const enabled of [true, false]) {
    await page.keyboard.press("Space");
    await expect(toggle).toBeChecked({ checked: enabled });
    expect(
      await preview.evaluate(
        (element) => element.getBoundingClientRect().height,
      ),
    ).toBe(height);
    await expect(upcoming).toHaveText(nextRun);
    expect(await scroll.evaluate((element) => element.scrollTop)).toBe(
      scrollTop,
    );
  }

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByLabel("执行间隔").fill("2");
  await expect(preview).toContainText("7200 秒");
  await expect(upcoming).toBeVisible();
  await expect(row).toHaveCSS("animation-name", "none");
});
