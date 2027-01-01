/**
 * Visual acceptance capture for the two first-level task-center views and
 * the shared Attention problem-file list (Slice 59 / V2-OPS-022) against the
 * real-Python harness.
 *
 * The four recovery types are inline filters, not sibling tabs; a technical
 * failure remains read-only history in All/Ended.
 *
 * Run under `playwright.python.config.ts` after `npm run build`:
 *
 *   npm run test:e2e -- --config=playwright.python.config.ts \
 *     tests/e2e/operations-task-center-visual.python.spec.ts
 *
 * The script seeds the real mixed problem population, then captures the four
 * views at the reference 1536x1024 viewport plus the narrow-width and
 * Attention problem-file states.  Screenshots are written under
 * `web/test-results/task-center-visual/`; the human review of layout,
 * hierarchy, focus and occlusion is a separate step (a script exit alone is
 * not visual acceptance).
 */

import { expect, test, type Page } from "@playwright/test";
import { findAttentionEntry } from "./task-center-problems";
import { accountForToken, submitSignIn } from "./auth";
import { measureTextCarrier } from "./text-carrier";
import { mkdirSync } from "node:fs";

const TOKEN = "harness-viewer-token";
const ADMIN_TOKEN = "harness-admin-token";
const BASE = "http://127.0.0.1:4183";
const OUTPUT = "test-results/task-center-visual";

const VIEWS: readonly { readonly view: string; readonly label: string }[] = [
  { view: "all", label: "全部任务" },
  { view: "attention", label: "需要处理" },
];

async function connect(page: Page): Promise<void> {
  await page.goto("/");
  await submitSignIn(page, accountForToken(TOKEN));
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
}

/** Choose one scheme through the real System Settings appearance section. */
async function selectScheme(
  page: Page,
  scheme: "dark" | "light",
): Promise<void> {
  await page.goto("/configuration");
  await submitSignIn(page, accountForToken(TOKEN));
  await page.getByRole("button", { name: "外观设置", exact: true }).click();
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
}

test("capture the two task-center views and the problem-file states", async ({
  page,
  request,
}) => {
  mkdirSync(OUTPUT, { recursive: true });
  await request.post(`${BASE}/__harness__/seed-task-center-problems`);
  const paged = (await (
    await request.post(`${BASE}/__harness__/seed-task-center-problem-page`)
  ).json()) as { readonly taskId: string; readonly itemCount: number };
  expect(paged.itemCount).toBe(21);
  await connect(page);
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  await expect(page).toHaveURL(/\/operations$/);
  const views = page.getByRole("navigation", { name: "任务中心视图" });
  await expect(views).toBeVisible();

  // A cold Attention read keeps the All table until its real grouped result is ready.
  await expect(page.getByRole("table", { name: "运行清单" })).toBeVisible();
  let releaseProblems!: () => void;
  const heldProblems = new Promise<void>((resolve) => {
    releaseProblems = resolve;
  });
  await page.route(
    "**/api/operations/problem-items?*",
    async (route) => {
      await heldProblems;
      await route.continue();
    },
    { times: 1 },
  );
  const attention = views.getByRole("button", {
    name: "需要处理",
    exact: true,
  });
  try {
    await attention.click();
    await expect(attention.getByRole("status")).toHaveCount(0);
    await expect(
      page.locator(".mf-workspace-read-region .mf-workspace-tab-wait"),
    ).toBeVisible();
    await expect(
      views.getByRole("button", { name: "全部任务", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("table", { name: "运行清单" })).toBeVisible();
  } finally {
    releaseProblems();
  }
  await expect(attention).toHaveAttribute("aria-current", "page");
  await expect(
    page.locator("#mf-problem-inbox [data-problem-file-row]").first(),
  ).toBeVisible();

  // The two first-level views are reached through in-app navigation (the
  // token is memory-only) and captured against the real durable population.
  for (const { view, label } of VIEWS.slice(0, 4)) {
    await views.getByRole("button", { name: label, exact: true }).click();
    await expect(views).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "任务中心", exact: true }),
    ).toBeVisible();
    await page.waitForTimeout(250);
    await page.screenshot({
      path: `${OUTPUT}/task-center-${view}.png`,
      fullPage: false,
    });
  }

  await views.getByRole("button", { name: "需要处理", exact: true }).click();
  const inbox = page.getByRole("region", { name: "问题文件" });
  await expect(inbox).toBeVisible();
  await expect(inbox.getByRole("group", { name: "问题类型" })).toHaveCount(0);
  await expect(page.getByLabel("开始日期")).toHaveCount(0);
  await expect(page.locator(".mf-task-center-summary")).toHaveCount(0);
  await expect(inbox.locator("[data-problem-file-row]").first()).toBeVisible();
  await expect(
    inbox.getByRole("heading", { name: "问题文件", exact: true }),
  ).toHaveCount(0);
  await expect(inbox.getByText(/^\d+ 个文件$/)).toHaveCount(0);
  await page.screenshot({
    path: `${OUTPUT}/task-center-attention.png`,
    fullPage: false,
  });

  const group = inbox
    .getByRole("region")
    .filter({ hasText: "TaskCenter/PagedMetadata" });
  await expect(group).toBeVisible();
  const secondBatchRow = inbox.locator("[data-problem-file-row]").nth(20);
  await findAttentionEntry(page, inbox, secondBatchRow);
  await secondBatchRow.scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  await page.screenshot({
    path: `${OUTPUT}/task-center-problem-files.png`,
    fullPage: false,
  });

  await page.setViewportSize({ width: 380, height: 720 });
  await views.getByRole("button", { name: "需要处理", exact: true }).click();
  await expect(views).toBeVisible();
  const narrowNavigation = await views.evaluate((navigation) => ({
    rowTops: Array.from(navigation.querySelectorAll("button"), (button) =>
      Math.round(button.getBoundingClientRect().top),
    ),
    scrollWidth: navigation.scrollWidth,
    clientWidth: navigation.clientWidth,
  }));
  expect(new Set(narrowNavigation.rowTops).size).toBe(1);
  const lastView = views.getByRole("button").last();
  await lastView.focus();
  await expect(lastView).toBeFocused();
  await page.waitForTimeout(250);
  await page.screenshot({
    path: `${OUTPUT}/task-center-narrow.png`,
    fullPage: false,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(views).toBeVisible();
  await expect(lastView).toBeFocused();
  await page.screenshot({
    path: `${OUTPUT}/task-center-390x844.png`,
    fullPage: false,
  });

  await expect(inbox.getByRole("group", { name: "问题类型" })).toHaveCount(0);
  await expect(inbox.getByText(/^\d+ 个文件$/)).toHaveCount(0);
  const firstProblemRow = inbox.locator("[data-problem-file-row]").first();
  await expect(firstProblemRow).toBeVisible();
  const firstRowTop = await firstProblemRow.evaluate((row) =>
    Math.round(row.getBoundingClientRect().top),
  );
  expect(firstRowTop).toBeLessThan(844);
  const stackedBanner =
    await page.getByText(/个任务需要处理，可按恢复类型集中查看/);
  await expect(stackedBanner).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: `${OUTPUT}/task-center-attention-390x844.png`,
    fullPage: false,
  });

  await page.setViewportSize({ width: 320, height: 720 });
  await lastView.focus();
  await expect(lastView).toBeFocused();
  await expect(lastView).toBeInViewport();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 390, height: 844 });

  // The row opens the exact Task/file detail and closing restores the row.
  const returnRow = inbox.locator("[data-problem-file-row]").first();
  await expect(returnRow).toBeVisible();
  await returnRow.click();
  const openedDetail = page.getByRole("dialog", { name: "运行详情" });
  await expect(openedDetail).toBeVisible();
  await openedDetail.getByRole("button", { name: "关闭详情" }).click();
  await expect(openedDetail).toHaveCount(0);
  await expect(page).toHaveURL(/view=attention/);
  await expect(returnRow).toBeFocused();

  // The short viewport keeps the same bounded width.
  await page.setViewportSize({ width: 390, height: 520 });
  await expect(inbox).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: `${OUTPUT}/task-center-attention-390x520.png`,
    fullPage: false,
  });

  // Re-entry restores Attention, not a URL cursor manufactured by scrolling.
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.reload();
  await page.waitForTimeout(500);
  const login = page.getByLabel("账号");
  if (await login.isVisible()) {
    await submitSignIn(page, accountForToken(TOKEN));
  }
  await expect(page).not.toHaveURL(/problemCursor=/);
  await expect(page).toHaveURL(/view=attention/);
  await expect(page.getByRole("region", { name: "问题文件" })).toBeVisible();
  await page.waitForTimeout(250);
  await page.screenshot({
    path: `${OUTPUT}/task-center-reconnected.png`,
    fullPage: false,
  });

  // Capture a bounded inventory read failure separately. The route is removed
  // before the screenshot so it cannot mask the real Python service.
  await page.route("**/api/operations/runs*", async (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "service_unavailable" } }),
    }),
  );
  await views.getByRole("button", { name: "全部任务", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Operations unavailable", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Reload the current Active runtime and retry the same read.",
    ),
  ).toBeVisible();
  await page.waitForTimeout(250);
  await page.screenshot({
    path: `${OUTPUT}/task-center-read-failure.png`,
    fullPage: false,
  });
  await page.unroute("**/api/operations/runs*");
});

test("inline item evidence collapses smoothly without delaying the selection", async ({
  page,
  request,
}, testInfo) => {
  const response = await request.post(
    "/__harness__/seed-task-center-problem-page",
  );
  expect(response.ok()).toBe(true);
  const { taskId, firstItemId } = (await response.json()) as {
    taskId: string;
    firstItemId: string;
  };
  await connect(page);
  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  const task = page.getByRole("button", { name: /TaskCenter\/PagedMetadata/ });
  const detail = page.getByRole("dialog", { name: "运行详情" });
  const evidence = detail.getByRole("region", { name: "条目证据" });

  for (const width of [1536, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await task.click();
    await expect(page).toHaveURL(
      (url) => url.searchParams.get("run") === taskId,
    );
    const row = detail.locator(`[data-run-item="${firstItemId}"]`);
    const trigger = row.getByRole("button", { name: /查看证据/ });
    const panel = row.locator(".mf-run-item-evidence");
    await trigger.focus();
    await trigger.press("Enter");
    await expect(evidence).toBeVisible();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await trigger.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`open-${width}.png`) });

    // Measure the actual painted layout, not just a class or final hidden state.
    const collapse = await row.evaluate(async (item) => {
      const button = item.querySelector<HTMLButtonElement>(
        ".mf-run-item-row-button",
      )!;
      const panel = item.querySelector<HTMLElement>(".mf-run-item-evidence")!;
      await Promise.all(panel.getAnimations().map((motion) => motion.finished));
      const height = () => panel.getBoundingClientRect().height;
      const before = height();
      button.click();
      const frames: number[] = [];
      let inertAsItShrank = false;
      for (let frame = 0; panel.isConnected && frame < 30; frame++) {
        await new Promise(requestAnimationFrame);
        const current = height();
        if (current < before && current > 0) {
          frames.push(current);
          inertAsItShrank ||=
            panel.inert && button.getAttribute("aria-expanded") === "false";
        }
      }
      return { before, frames, inertAsItShrank };
    });
    expect(collapse.frames.length).toBeGreaterThan(1);
    expect(collapse.frames[0]).toBeGreaterThan(collapse.before / 2);
    expect(collapse.frames.at(-1)).toBeLessThan(collapse.before / 3);
    expect(collapse.inertAsItShrank).toBe(true);
    await expect(panel).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&]item=/);
    await expect(trigger).toBeFocused();
    await page.screenshot({
      path: testInfo.outputPath(`closed-${width}.png`),
    });

    // A second press while the panel is leaving reopens it; its earlier
    // completion must not remove the newly opened evidence.
    await trigger.press("Space");
    await expect(evidence).toBeVisible();
    await trigger.press("Space");
    await expect(panel).toHaveAttribute("inert", "");
    await trigger.press("Space");
    await expect(panel).not.toHaveAttribute("inert", "");
    await expect(evidence).toHaveCount(1);
    await expect(trigger).toBeFocused();

    await page.emulateMedia({ reducedMotion: "reduce" });
    await trigger.press("Enter");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(panel).toHaveCount(0);
    await detail.getByRole("button", { name: "关闭详情" }).click();
    await expect(detail).toHaveCount(0);
    await expect(task).toBeFocused();
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
});

test("[Task60.5] titled pages keep one 10px title card inset and the same right action edge", async ({
  page,
}) => {
  await page.goto("/");
  await submitSignIn(page, accountForToken(TOKEN));
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();

  const titles = [
    ["文件", "Files"],
    ["媒体库", "Library"],
    ["存储管理", "Storage management"],
    ["自动化", "Automation"],
    ["任务中心", "任务中心"],
  ] as const;
  const readHeader = async (title: string, sidebarLabel: string) => {
    await openSidebarLink(page, sidebarLabel);
    await expect(
      page.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    return page.locator(".mf-page-header").evaluate((header) => {
      const titleElement = header.querySelector("h1, h2");
      const actions = header.querySelector(".mf-page-header-actions");
      if (titleElement === null) {
        throw new Error("page header has no title");
      }
      const headerRect = header.getBoundingClientRect();
      const titleRect = titleElement.getBoundingClientRect();
      const actionRect = actions?.getBoundingClientRect() ?? null;
      return {
        titleTopGap: Math.round(titleRect.top - headerRect.top),
        titleLeftGap: Math.round(titleRect.left - headerRect.left),
        actionBottomGap:
          actionRect === null
            ? null
            : Math.round(headerRect.bottom - actionRect.bottom),
        actionRightGap:
          actionRect === null
            ? null
            : Math.round(headerRect.right - actionRect.right),
        pageWidth: document.documentElement.scrollWidth,
      };
    });
  };

  for (const scheme of ["light", "dark"] as const) {
    await selectScheme(page, scheme);
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const [title, sidebarLabel] of titles) {
      const metrics = await readHeader(title, sidebarLabel);
      expect(metrics.titleTopGap).toBe(10);
      expect(metrics.titleLeftGap).toBe(15);
      if (metrics.actionRightGap !== null) {
        expect(metrics.actionRightGap).toBe(15);
      }
    }
    await page.setViewportSize({ width: 390, height: 560 });
    for (const [title, sidebarLabel] of titles) {
      const metrics = await readHeader(title, sidebarLabel);
      expect(metrics.titleTopGap).toBe(10);
      expect(metrics.titleLeftGap).toBe(15);
      if (metrics.actionBottomGap !== null) {
        expect(metrics.actionBottomGap).toBe(10);
      }
      expect(metrics.pageWidth).toBeLessThanOrEqual(390);
    }
  }
});

test("[Task60.4] a finished task-center page keeps one bottom inset without an empty scroll", async ({
  page,
  request,
}) => {
  // Read the actual population because earlier native journeys also admit Tasks.
  for (const endpoint of [
    "seed-task-center-problems",
    "seed-task-center-problem-page",
  ]) {
    await request.post(`${BASE}/__harness__/${endpoint}`);
  }
  const inventory = await request.get(`${BASE}/api/operations/runs`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  expect(inventory.ok()).toBe(true);
  const { total } = (await inventory.json()) as { readonly total: number };
  await page.goto("/");
  await submitSignIn(page, accountForToken(TOKEN));
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  const tallHeight = 1200;
  await page.setViewportSize({ width: 1440, height: tallHeight });
  await openSidebarLink(page, "任务中心");
  await expect(page).toHaveURL(/\/operations$/);
  const views = page.getByRole("navigation", { name: "任务中心视图" });
  const rows = page.locator(".mf-run-table-wrap tbody tr");
  const footerState = () =>
    page.evaluate(() => {
      const footer = document.querySelector("[data-task-center-run-total]");
      return {
        range:
          document.documentElement.scrollHeight -
          document.documentElement.clientHeight,
        footerBottom: footer?.getBoundingClientRect().bottom ?? null,
      };
    });

  // Returning from Attention to All must not expose extra bottom space.
  await views.getByRole("button", { name: "需要处理", exact: true }).click();
  await expect(page.getByRole("region", { name: "问题文件" })).toBeVisible();
  await views.getByRole("button", { name: "全部任务", exact: true }).click();
  await expect(page.getByRole("table", { name: "运行清单" })).toBeVisible();
  await expect(rows).toHaveCount(total);
  const beforeAdmission = await footerState();
  expect(beforeAdmission.footerBottom).not.toBeNull();
  expect(beforeAdmission.footerBottom!).toBeLessThanOrEqual(tallHeight);
  expect(beforeAdmission.range).toBeLessThanOrEqual(1);
  await page.mouse.move(1100, 740);
  await page.mouse.wheel(0, 280);
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  // Add one Task through the same current kernel admission the real
  // creation journey uses, on a bounded scope that leaves the Files fixture
  // sources untouched.
  const admitted = await request.post(
    `${BASE}/__harness__/seed-queued-task?scope=TaskCenter/Eighth`,
  );
  expect(admitted.ok()).toBeTruthy();
  expect(
    ((await admitted.json()) as { readonly taskId: string }).taskId,
  ).toBeTruthy();
  await views.getByRole("button", { name: "需要处理", exact: true }).click();
  await views.getByRole("button", { name: "全部任务", exact: true }).click();
  await expect(page.getByRole("table", { name: "运行清单" })).toBeVisible();
  await expect(rows).toHaveCount(total + 1);
  const afterAdmission = await footerState();
  expect(afterAdmission.footerBottom).not.toBeNull();
  expect(afterAdmission.footerBottom!).toBeLessThanOrEqual(tallHeight);
  expect(afterAdmission.range).toBeLessThanOrEqual(1);
  await page.mouse.move(1100, 740);
  await page.mouse.wheel(0, 280);
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  // At 1440x700 the same completed page genuinely needs scrolling to reach the
  // pager, and the card/page end remains the end of the real range.
  await page.setViewportSize({ width: 1440, height: 700 });
  await views.getByRole("button", { name: "全部任务", exact: true }).click();
  const footer = page.locator("[data-task-center-run-total]");
  await expect(footer).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollHeight - window.innerHeight,
    ),
  ).toBeGreaterThan(0);
  expect(
    await footer.evaluate(
      (element) => element.getBoundingClientRect().bottom > innerHeight,
    ),
  ).toBe(true);
  await page.mouse.move(1100, 640);
  await page.mouse.wheel(0, 2_000);
  await expect
    .poll(() =>
      page.evaluate(() =>
        Math.abs(
          window.scrollY -
            (document.documentElement.scrollHeight - innerHeight),
        ),
      ),
    )
    .toBeLessThanOrEqual(1);
  expect(
    await footer.evaluate(
      (element) => element.getBoundingClientRect().bottom <= innerHeight,
    ),
  ).toBe(true);
});

test("capture the in-context creation summary and confirmation journey", async ({
  page,
  request,
}) => {
  // RO-2 visual acceptance: the operator selects a live source in Files,
  // prepares it, reviews the exact plan summary and confirms the ready subset
  // on the same page.  The resident Worker performs the bounded walk and the
  // complete analysis; the screenshots show the real durable state.
  mkdirSync(OUTPUT, { recursive: true });
  await request.post(`${BASE}/__harness__/register-manual-worker`);
  await page.goto("/");
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  // Task46.3 RO-2: the Task Center no longer offers a creation CTA.  Files is the
  // only entry that selects live files; the exact library is chosen on the page's
  // own library strip, never from a second picker entry.
  await expect(page.getByRole("link", { name: "新建整理任务" })).toHaveCount(0);
  await page.getByRole("link", { name: "Files", exact: true }).click();
  await expect(page).toHaveURL(/\/resourcelib\/files/);
  await page
    .getByRole("button", { name: /source/ })
    .first()
    .click();
  // The Worker heartbeat window is bounded, so the real Worker is registered
  // exactly before the bounded walk needs it.
  await request.post(`${BASE}/__harness__/register-manual-worker`);
  await page.getByRole("checkbox", { name: "选择 Three.2003.mkv" }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  // Drive the real resident bounded-discovery Worker: the walk freezes the
  // reviewed sources and the analysis links the exact Preview.
  for (let step = 0; step < 20; step += 1) {
    const advanced = await request.post(
      `${BASE}/__harness__/run-discovery-worker`,
    );
    const body = (await advanced.json()) as {
      readonly advanced: boolean;
      readonly previewId?: string | null;
    };
    if (body.advanced && body.previewId != null) break;
  }
  // The approved Files entry lands on its in-dialog overview with the exact
  // source and its read-back status before any batch confirmation.
  await expect(card.getByRole("region", { name: "本次整理概览" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(card.getByText("Three.2003.mkv").first()).toBeVisible();
  await page.waitForTimeout(250);
  await page.screenshot({
    path: `${OUTPUT}/organize-creation-summary.png`,
    fullPage: false,
  });
  await card.getByRole("button", { name: /整批复核/ }).click();
  await expect(
    card.getByRole("heading", { name: "整批复核", exact: true }),
  ).toBeVisible();
  await expect(card.getByText(/确认后只提交下列已选文件/)).toBeVisible();
  const confirmation = page.getByRole("button", { name: /确认整理 \d+ 项/ });
  await expect(confirmation).toBeVisible();
  await page.waitForTimeout(250);
  await page.screenshot({
    path: `${OUTPUT}/organize-confirmation-summary.png`,
    fullPage: false,
  });
  await page.setViewportSize({ width: 380, height: 720 });
  await page.screenshot({
    path: `${OUTPUT}/organize-creation-summary-narrow.png`,
    fullPage: false,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await confirmation.scrollIntoViewIfNeeded();
  await expect(confirmation).toBeInViewport();
  await page.screenshot({
    path: `${OUTPUT}/organize-creation-summary-390x844.png`,
    fullPage: true,
  });
});

test("[Task60.3] both themes keep the metadata task detail entry readable at rest and on hover", async ({
  page,
  request,
}) => {
  await request.post(`${BASE}/__harness__/seed-task-center-problems`);
  for (const scheme of ["dark", "light"] as const) {
    await page.setViewportSize({ width: 1536, height: 1024 });
    await selectScheme(page, scheme);
    await page.getByRole("link", { name: "任务中心", exact: true }).click();
    await expect(page).toHaveURL(/\/operations$/);
    const views = page.getByRole("navigation", { name: "任务中心视图" });
    await views.getByRole("button", { name: "需要处理", exact: true }).click();
    const inbox = page.getByRole("region", { name: "问题文件" });
    await expect(inbox).toBeVisible();
    const group = inbox.getByRole("region", {
      name: "TaskCenter/Metadata",
      exact: true,
    });
    // The paged Metadata fixture and this single-file run share the aggregate;
    // walk only the real cursor pages until the exact run is present.
    await findAttentionEntry(page, inbox, group);
    const detail = group.getByRole("button", {
      name: "查看任务详情",
      exact: true,
    });
    await expect(detail).toBeVisible();
    const listUrl = page.url();

    const rest = await measureTextCarrier(
      page,
      detail,
      `${scheme} desktop metadata task detail`,
    );
    expect(
      rest.contrast,
      `${scheme} desktop metadata task detail rendered ${rest.contrast}:1 (${rest.color} on ${rest.backdrop})`,
    ).toBeGreaterThanOrEqual(4.5);
    await detail.hover();
    const hovered = await measureTextCarrier(
      page,
      detail,
      `${scheme} desktop metadata task detail hover`,
    );
    expect(
      hovered.contrast,
      `${scheme} desktop metadata task detail hover rendered ${hovered.contrast}:1 (${hovered.color} on ${hovered.backdrop})`,
    ).toBeGreaterThanOrEqual(4.5);
    await page.mouse.move(0, 0);

    await page.setViewportSize({ width: 390, height: 844 });
    await detail.scrollIntoViewIfNeeded();
    const narrow = await measureTextCarrier(
      page,
      detail,
      `${scheme} 390px metadata task detail`,
    );
    expect(
      narrow.contrast,
      `${scheme} 390px metadata task detail rendered ${narrow.contrast}:1 (${narrow.color} on ${narrow.backdrop})`,
    ).toBeGreaterThanOrEqual(4.5);

    // The entry is a real keyboard action: opening the existing run detail
    // keeps the original page behind it, and closing restores that page
    // and the invoking entry's focus without replaying a read.
    await detail.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "运行详情", exact: true });
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(/view=attention/);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(listUrl);
    await expect(detail).toBeFocused();
  }
});

/** Open a sidebar destination through the real menu at the current viewport. */
async function openSidebarLink(page: Page, name: string): Promise<void> {
  const link = page.getByRole("link", { name, exact: true });
  if (!(await link.isVisible())) {
    await page.getByRole("button", { name: "打开菜单", exact: true }).click();
  }
  await link.click();
}

test("[PATCH-20261215-1] [Task60.4] short menus and the automation form use the measured vertical rail", async ({
  page,
}) => {
  await page.goto("/");
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();

  const nav = page.locator("#primary-navigation");
  const readNav = () =>
    nav.evaluate((element) => {
      const cue =
        element.parentElement?.querySelector(":scope > .mf-scroll-cue-y") ??
        null;
      const style = getComputedStyle(element);
      return {
        top: element.scrollTop,
        range: element.scrollHeight - element.clientHeight,
        scrollbar: style.scrollbarWidth,
        cueDisplay: cue === null ? null : getComputedStyle(cue).display,
        cueVisible: cue?.getAttribute("data-visible") ?? null,
      };
    });

  // The narrow menu scrolls below the shared topbar in a short viewport.
  await page.setViewportSize({ width: 390, height: 400 });
  await page.getByRole("button", { name: "打开菜单", exact: true }).click();
  await expect(nav).toBeVisible();
  const narrowBefore = await readNav();
  expect(narrowBefore.range).toBeGreaterThan(0);
  expect(narrowBefore.scrollbar).toBe("none");
  expect(narrowBefore.cueDisplay).not.toBe("none");
  const navBox = await nav.boundingBox();
  expect(navBox).not.toBeNull();
  const topbarBox = (await page.locator(".mf-shell-topbar").boundingBox())!;
  expect(navBox!.y).toBeCloseTo(topbarBox.y + topbarBox.height, 0);
  await page.mouse.move(
    navBox!.x + navBox!.width / 2,
    navBox!.y + navBox!.height / 2,
  );
  await page.mouse.wheel(0, 95);
  await expect.poll(async () => (await readNav()).top).toBeGreaterThan(0);
  expect((await readNav()).cueVisible).toBe("true");
  await expect.poll(async () => (await readNav()).cueVisible).toBe("false");
  await page.emulateMedia({ forcedColors: "active" });
  const forced = await readNav();
  expect(forced.scrollbar).toBe("auto");
  expect(forced.cueDisplay).toBe("none");
  await page.emulateMedia({ forcedColors: "none" });
  await page.getByRole("button", { name: "关闭菜单", exact: true }).click();

  // The desktop short sidebar uses the same rail, not a native scrollbar.
  await page.setViewportSize({ width: 1200, height: 400 });
  await expect(nav).toBeVisible();
  const desktopBefore = await readNav();
  expect(desktopBefore.range).toBeGreaterThan(0);
  expect(desktopBefore.scrollbar).toBe("none");
  expect(desktopBefore.cueDisplay).not.toBe("none");
  const desktopBox = await nav.boundingBox();
  expect(desktopBox).not.toBeNull();
  await page.mouse.move(
    desktopBox!.x + desktopBox!.width / 2,
    desktopBox!.y + desktopBox!.height / 2,
  );
  await page.mouse.wheel(0, 125);
  await page.waitForTimeout(150);
  const desktopMoving = await readNav();
  expect(desktopMoving.top).toBeGreaterThan(0);
  expect(desktopMoving.cueVisible).toBe("true");
  await expect.poll(async () => (await readNav()).cueVisible).toBe("false");

  // The real create journey: long form body scrolls inside the card with the
  // same rail; the title/close stay put and closing returns to the invoker.
  await page.setViewportSize({ width: 390, height: 600 });
  await openSidebarLink(page, "Automation");
  const createLink = page.getByRole("button", {
    name: "新建自动化任务",
    exact: true,
  });
  await createLink.click();
  const dialog = page.getByRole("dialog", {
    name: "新建自动化任务",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  const scroll = dialog.locator(".mf-automation-create-scroll");
  const readScroll = () =>
    scroll.evaluate((element) => {
      const cue =
        element.parentElement?.querySelector(":scope > .mf-scroll-cue-y") ??
        null;
      return {
        top: element.scrollTop,
        range: element.scrollHeight - element.clientHeight,
        scrollbar: getComputedStyle(element).scrollbarWidth,
        cueVisible: cue?.getAttribute("data-visible") ?? null,
      };
    });
  await expect.poll(async () => (await readScroll()).range).toBeGreaterThan(0);
  expect((await readScroll()).scrollbar).toBe("none");
  const scrollBox = await scroll.boundingBox();
  expect(scrollBox).not.toBeNull();
  await page.mouse.move(
    scrollBox!.x + scrollBox!.width / 2,
    scrollBox!.y + scrollBox!.height / 2,
  );
  await page.mouse.wheel(0, 185);
  await expect.poll(async () => (await readScroll()).top).toBeGreaterThan(0);
  expect((await readScroll()).cueVisible).toBe("true");
  await expect.poll(async () => (await readScroll()).cueVisible).toBe("false");
  await page.screenshot({
    path: `${OUTPUT}/task60-4-automation-form-390x600.png`,
    fullPage: false,
  });
  await dialog
    .getByRole("button", { name: "关闭新建自动化任务", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(createLink).toBeFocused();

  // The automation task list really hides its final action column. Wide
  // tables expose only the measured rail: no horizontal copy or arrow appears
  // on entry, after a real move, or at either edge.
  const table = page.getByRole("table", { name: "自动化任务", exact: true });
  await expect(table).toBeVisible();
  const frame = table.locator(
    "xpath=ancestor::div[contains(@class,'mf-scroll-frame')]",
  );
  const wrap = table.locator("xpath=..");
  const readTable = () =>
    wrap.evaluate((element) => {
      const cue =
        element.parentElement?.querySelector(":scope > .mf-scroll-cue-x") ??
        null;
      return {
        left: element.scrollLeft,
        max: element.scrollWidth - element.clientWidth,
        cueAvailable: cue?.getAttribute("data-available") ?? null,
        cueVisible: cue?.getAttribute("data-visible") ?? null,
      };
    });
  const expectNoHorizontalCopy = async () => {
    expect(await frame.locator(".mf-scroll-hint").count()).toBe(0);
    expect(await frame.textContent()).not.toContain("横滑查看");
    expect(await frame.textContent()).not.toContain("↔");
  };

  const initial = await readTable();
  expect(initial.max).toBeGreaterThan(0);
  expect(initial.cueAvailable).toBe("true");
  expect(initial.cueVisible).toBe("true");
  await expectNoHorizontalCopy();
  await wrap.scrollIntoViewIfNeeded();
  const tableBox = await wrap.boundingBox();
  expect(tableBox).not.toBeNull();
  await page.mouse.move(tableBox!.x + tableBox!.width / 2, tableBox!.y + 70);
  await page.mouse.wheel(135, 0);
  await expect.poll(async () => (await readTable()).left).toBeGreaterThan(0);
  expect((await readTable()).cueVisible).toBe("true");
  await expect.poll(async () => (await readTable()).cueVisible).toBe("false");
  await expectNoHorizontalCopy();
  for (let step = 0; step < 8; step += 1) {
    const position = await readTable();
    if (position.left >= position.max - 2) break;
    await page.mouse.wheel(800, 0);
    await page.waitForTimeout(120);
  }
  await expect.poll(async () => (await readTable()).left).toBeGreaterThan(0);
  expect(
    await readTable().then((position) => position.left >= position.max - 2),
  ).toBe(true);
  await expectNoHorizontalCopy();
  // The rail has already settled before the card opens, so closing the card
  // must restore the used context, not replay the first-use resident rail.
  await expect
    .poll(async () => (await readTable()).cueVisible, { timeout: 4_000 })
    .toBe("false");

  // The final action column is now visible and usable through its real entry.
  const edit = table.getByRole("button", { name: "编辑", exact: true }).first();
  await expect(edit).toBeInViewport();
  await edit.click();
  const editDialog = page.getByRole("dialog", {
    name: "编辑自动化任务",
    exact: true,
  });
  await expect(editDialog).toBeVisible();
  await editDialog
    .getByRole("button", { name: "关闭编辑自动化任务", exact: true })
    .click();
  await expect(editDialog).toHaveCount(0);
  await expect(edit).toBeFocused();
  await expect.poll(async () => (await readTable()).left).toBeGreaterThan(0);
  await page.waitForTimeout(1_300);
  const afterClose = await readTable();
  expect(afterClose.left).toBeGreaterThan(0);
  expect(afterClose.cueVisible).toBe("false");
  await expectNoHorizontalCopy();

  // A real move back to the left edge is still a used context: the rail shows
  // only while moving and settles hidden. A second right move shows it again.
  await page.mouse.move(tableBox!.x + tableBox!.width / 2, tableBox!.y + 70);
  for (let step = 0; step < 8; step += 1) {
    const position = await readTable();
    if (position.left <= 2) break;
    await page.mouse.wheel(-800, 0);
    await page.waitForTimeout(80);
  }
  await expect
    .poll(async () => (await readTable()).left)
    .toBeLessThanOrEqual(2);
  await expect
    .poll(async () => (await readTable()).cueVisible, { timeout: 4_000 })
    .toBe("false");
  await page.mouse.wheel(140, 0);
  await expect.poll(async () => (await readTable()).left).toBeGreaterThan(0);
  expect((await readTable()).cueVisible).toBe("true");
  await expect
    .poll(async () => (await readTable()).cueVisible, { timeout: 4_000 })
    .toBe("false");
  await expectNoHorizontalCopy();

  // Forced colours hand the scrollbar back to the system and keep the measured
  // rail out of the way; no horizontal copy appears in this mode either.
  await page.emulateMedia({ forcedColors: "active" });
  await wrap.evaluate((element) => {
    element.scrollLeft = 0;
  });
  await expect.poll(async () => (await readTable()).left).toBe(0);
  const forcedTable = await wrap.evaluate((element) => {
    const cue =
      element.parentElement?.querySelector(".mf-scroll-cue-x") ?? null;
    return {
      scrollbar: getComputedStyle(element).scrollbarWidth,
      cueDisplay: cue === null ? null : getComputedStyle(cue).display,
    };
  });
  expect(forcedTable.scrollbar).toBe("auto");
  expect(forcedTable.cueDisplay).toBe("none");
  await expectNoHorizontalCopy();
  await page.screenshot({
    path: `${OUTPUT}/task60-4-automation-table-forced-colors-390x600.png`,
    fullPage: false,
  });
  await page.emulateMedia({ forcedColors: "none" });
});

test("Task Center revisits read immediately without hiding the cached tasks", async ({
  page,
  request,
}, testInfo) => {
  await connect(page);
  await openSidebarLink(page, "任务中心");
  const rows = page.locator('[id^="mf-task-center-run-"]');
  await expect(rows.first()).toBeVisible();
  const listRead = (url: URL) => url.pathname === "/api/operations/runs";

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const previousIds = await rows.evaluateAll((items) =>
      items.map((item) => item.id),
    );
    expect(previousIds.length).toBeGreaterThan(0);
    await openSidebarLink(page, "Explore");
    await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
    const admitted = await request.post(
      `${BASE}/__harness__/seed-queued-task?scope=TaskCenter/Revisit-${width}`,
    );
    expect(admitted.ok()).toBe(true);
    const { taskId } = (await admitted.json()) as { readonly taskId: string };
    const newRow = page.locator(`#mf-task-center-run-${taskId}`);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      listRead,
      async (route) => {
        await held;
        await route.continue();
      },
      { times: 1 },
    );
    const firstRead = page.waitForRequest(
      (req) => listRead(new URL(req.url())),
      {
        timeout: 3_000,
      },
    );
    try {
      // Back restores the original cold sidebar entry; the next visit uses
      // the sidebar again. Neither visit follows a Run once submission.
      if (width === 1440) await page.goBack();
      else await openSidebarLink(page, "任务中心");
      await firstRead;
      await expect(page).toHaveURL(/\/operations$/);
      await expect(rows.first()).toBeVisible();
      await expect(newRow).toHaveCount(0);
      await page.waitForTimeout(300);
      expect(
        await rows.evaluateAll((items) => items.map((item) => item.id)),
      ).toEqual(previousIds);
      await expect(
        page.locator(
          '[data-initial-read="pending"], .mf-workspace-read-skeleton',
        ),
      ).toHaveCount(0);
      await page.screenshot({
        path: testInfo.outputPath(`revisit-reading-${width}.png`),
      });
    } finally {
      release();
    }
    await expect(newRow).toBeVisible();
  }
});

test("Task Center revisits refresh Attention and honor a refused read", async ({
  page,
  request,
}) => {
  await request.post(`${BASE}/__harness__/seed-task-center-problems`);
  await connect(page);
  await openSidebarLink(page, "任务中心");
  await page.getByRole("button", { name: "需要处理", exact: true }).click();
  const files = page.locator("[data-problem-file-row]");
  await expect(files.first()).toBeVisible();
  await openSidebarLink(page, "Explore");
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();

  const problemRead = (url: URL) =>
    url.pathname === "/api/operations/problem-items";
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    problemRead,
    async (route) => {
      await held;
      await route.fulfill({
        status: 403,
        json: { error: { code: "forbidden" } },
      });
    },
    { times: 1 },
  );
  const reread = page.waitForRequest((req) => problemRead(new URL(req.url())), {
    timeout: 3_000,
  });
  try {
    await page.goBack();
    await reread;
    await expect(files.first()).toBeVisible();
    await expect(page.locator('[data-initial-read="pending"]')).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.getByRole("heading", { name: "Forbidden" })).toBeVisible();
  await expect(files).toHaveCount(0);
});

test("explicit Tasks refresh keeps its label overlaid and its width stable", async ({
  page,
}, testInfo) => {
  await connect(page);
  const runsUrl = /\/api\/operations\/runs(?:\?|$)/;
  await page.route(
    runsUrl,
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: "unavailable" } },
      }),
    { times: 1 },
  );
  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  const refresh = page
    .getByRole("button", { name: "刷新", exact: true })
    .first();
  // The error surface may still be animating in; wait until the control is actionable.
  await refresh.click({ trial: true });
  const restingWidth = (await refresh.boundingBox())?.width ?? 0;
  expect(restingWidth).toBeGreaterThan(0);
  await expect(refresh.locator(".mf-task-refresh-label")).toHaveCSS(
    "display",
    "inline-grid",
  );
  const hiddenLabel = refresh.locator(".mf-task-refresh-label > [aria-hidden]");
  await expect(hiddenLabel).toHaveCSS("grid-row-start", "1");
  await expect(hiddenLabel).toHaveCSS("grid-column-start", "1");
  await expect(hiddenLabel).toHaveCSS("visibility", "hidden");

  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    runsUrl,
    async (route) => {
      await held;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await refresh.click();
    const busy = page
      .getByRole("button", { name: "刷新中…", exact: true })
      .first();
    await expect(busy).toBeDisabled();
    await expect(busy).toBeVisible();
    const busyWidth = await busy.evaluate(
      (button) => button.getBoundingClientRect().width,
    );
    expect(busyWidth).toBe(restingWidth);
    await page.screenshot({
      path: testInfo.outputPath("task-refresh-busy.png"),
    });
  } finally {
    release();
  }
  await expect(page.getByRole("table", { name: "运行清单" })).toBeVisible();
  await expect(refresh).toHaveCount(0);
});
