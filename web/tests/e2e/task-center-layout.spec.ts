import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";

/**
 * Built-artifact proof for task-center presentation corrections, including
 * PATCH-20261030-2 compact creation-date filters.
 *
 * The Node fake API remains the authority for the surrounding files; this
 * spec only substitutes representative read-only `source_scope` values on the
 * existing `/api/operations/runs` documents so the layout can be checked
 * with short names, one continuous long path and same-prefix/different-ending
 * paths. No endpoint, command or authority is invented.
 */

const VIEWER_TOKEN = "e2e-viewer-token";

const LONG_PREFIX =
  "Movies/4K UHD/Collection/2026/" + "UnbrokenDirectoryNameForLayout".repeat(4);

const REPRESENTATIVE_SCOPES: Readonly<Record<string, string>> = {
  "job-005": "Movies",
  "job-004": `${LONG_PREFIX}/season-01-final-cut`,
  "job-003": `${LONG_PREFIX}/season-02-final-cut`,
  "task-003": "Movies/Series/进击的巨人/Season 01",
  "job-002": "Movies/Archive/2019/Blade Runner 2049",
  "task-002": "Movies/Archive/2020/Dune (2021)",
  "job-001": "Movies/Archive/2022/Everything Everywhere All at Once",
  "organize-task-e2e-001": "Movies/Manual/Import",
};

async function installRepresentativeScopes(page: Page): Promise<void> {
  await page.route(
    /\/api\/operations\/runs(?:\/[^/?]+)?(?:\?.*)?$/,
    async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      if (!response.ok()) {
        await route.fulfill({ response });
        return;
      }
      const payload = (await response.json()) as {
        items?: Array<Record<string, unknown>>;
        run_id?: unknown;
        source_scope?: unknown;
      };
      if (Array.isArray(payload.items)) {
        for (const item of payload.items) {
          const runId =
            typeof item["run_id"] === "string" ? item["run_id"] : "";
          const scope = REPRESENTATIVE_SCOPES[runId];
          if (scope !== undefined) item["source_scope"] = scope;
          // The all/running views carry stage and progress. Only a run with a
          // real item total may publish a processed count; a pre-Task Job with
          // no item population must keep its honest unavailable projection.
          if (typeof item["total_items"] === "number") {
            item["current_stage"] = "processing";
            item["processed_items"] =
              typeof item["completed_items"] === "number"
                ? item["completed_items"]
                : 0;
          }
        }
      } else if (
        typeof payload.run_id === "string" &&
        REPRESENTATIVE_SCOPES[payload.run_id] !== undefined
      ) {
        payload.source_scope = REPRESENTATIVE_SCOPES[payload.run_id];
      }
      const headers = { ...response.headers() };
      delete headers["content-length"];
      delete headers["content-encoding"];
      await route.fulfill({
        status: response.status(),
        headers,
        body: JSON.stringify(payload),
      });
    },
  );
}

async function connect(page: Page): Promise<void> {
  await page.goto("/");
  await submitSignIn(page, accountForToken(VIEWER_TOKEN));
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
}

async function openOperations(page: Page): Promise<void> {
  const menu = page.getByRole("button", { name: "打开菜单", exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  await expect(page).toHaveURL(/\/operations$/);
  await expect(
    page.getByRole("heading", { name: "任务中心", exact: true }),
  ).toBeVisible();
}

async function pageHorizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
}

test("task center has one title, the Files content boundary and an earlier list", async ({
  page,
}, testInfo) => {
  await installRepresentativeScopes(page);
  await page.setViewportSize({ width: 1536, height: 1024 });
  await connect(page);
  await openOperations(page);

  const main = page.getByRole("main");
  // The task center's shared shell no longer renders a generic keyword box.
  await expect(page.getByRole("searchbox")).toHaveCount(0);
  // The Base rendered the shell's large muted location hint plus the page h2.
  // Count every exact title occurrence in main content, not only headings.
  await expect(main.getByText("任务中心", { exact: true })).toHaveCount(1);
  await expect(page.locator(".mf-page-context")).toHaveCount(0);
  const taskTitle = await main
    .getByRole("heading", { name: "任务中心", exact: true })
    .boundingBox();
  expect(taskTitle).not.toBeNull();

  // The same viewport's MediaLibrary Files title is the composition reference.
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "媒体库", exact: true }),
  ).toBeVisible();
  const mediaTitle = await page
    .getByRole("heading", { name: "媒体库", exact: true })
    .boundingBox();
  expect(mediaTitle).not.toBeNull();
  expect(
    Math.abs((taskTitle as { y: number }).y - (mediaTitle as { y: number }).y),
  ).toBeLessThanOrEqual(8);

  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  await expect(page.getByRole("table", { name: "运行清单" })).toBeVisible();
  await expect(page.locator(".mf-task-center-panel")).toHaveCSS(
    "border-top-width",
    "0px",
  );
  await expect(page.locator(".mf-run-inventory-frame")).toHaveCSS(
    "border-top-width",
    "1px",
  );
  await expect(
    page
      .getByRole("table", { name: "运行清单" })
      .locator("tbody:not(.mf-run-table-wait) tr")
      .first(),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("task-center-1536.png"),
    fullPage: false,
  });

  const layout = await page.evaluate(() => {
    const table = document.querySelector(
      ".mf-run-table-wrap table",
    ) as HTMLElement | null;
    const wrap = document.querySelector(
      ".mf-run-table-wrap",
    ) as HTMLElement | null;
    const firstRow = document.querySelector(
      ".mf-run-table-wrap tbody tr",
    ) as HTMLElement | null;
    const title = document.getElementById("mf-operations-heading");
    return {
      tableTop: table?.getBoundingClientRect().top ?? null,
      firstRowBottom: firstRow?.getBoundingClientRect().bottom ?? null,
      titleTop: title?.getBoundingClientRect().top ?? null,
      tableScrollWidth: table?.scrollWidth ?? null,
      wrapClientWidth: wrap?.clientWidth ?? null,
      pageOverflow:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    };
  });

  // The list starts in the first third of the viewport instead of below the
  // old shell inset + nested title + summary block, and the first complete
  // row (including its status/progress) is readable without scrolling.
  expect(layout.titleTop).not.toBeNull();
  expect(layout.tableTop).not.toBeNull();
  expect(layout.firstRowBottom).not.toBeNull();
  expect(layout.tableTop as number).toBeLessThan(500);
  expect(layout.firstRowBottom as number).toBeLessThan(1024);
  expect(layout.pageOverflow).toBe(0);
  expect(layout.tableScrollWidth).toBeLessThanOrEqual(
    (layout.wrapClientWidth as number) + 1,
  );
});

test("long task names fit one column and keep the full scope accessible", async ({
  page,
}, testInfo) => {
  await installRepresentativeScopes(page);
  await page.setViewportSize({ width: 1536, height: 1024 });
  await connect(page);
  await openOperations(page);

  const longScope = REPRESENTATIVE_SCOPES["job-004"];
  const nameButton = page.getByRole("button", {
    name: `${longScope}，整理详情`,
    exact: true,
  });
  await expect(nameButton).toBeVisible();
  await expect(nameButton).toHaveAttribute("title", longScope);

  const table = page.getByRole("table", { name: "运行清单" });
  await expect(table.getByRole("columnheader")).toHaveText([
    "任务",
    "处理进度",
    "状态",
    "触发方式 / 创建时间",
  ]);
  const row = table.getByRole("row").filter({ has: nameButton });
  await expect(row.getByRole("cell")).toHaveCount(4);
  await expect(row.getByText(longScope, { exact: true })).toHaveCount(1);
  await expect(row.getByText("整理", { exact: true })).toHaveCount(1);
  expect(
    await nameButton.evaluate(
      (button) => button.scrollWidth > button.clientWidth + 1,
    ),
  ).toBe(true);

  await nameButton.focus();
  await expect(nameButton).toBeFocused();
  await page.keyboard.press("Enter");
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  await expect(detail.getByText(longScope, { exact: true })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("task-center-long-scope-detail-1536.png"),
    fullPage: false,
  });
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
});

test("shared sidebar Files stays ordinary from default, attention and selected center states", async ({
  page,
}) => {
  await installRepresentativeScopes(page);
  await page.setViewportSize({ width: 1536, height: 1024 });
  await connect(page);
  await openOperations(page);

  const filesLink = page.getByRole("link", { name: "Files", exact: true });
  await expect(filesLink).toHaveAttribute("href", "/resourcelib/files");
  await filesLink.click();
  await expect(page).toHaveURL(/\/resourcelib\/files$/);
  await expect(page.getByRole("link", { name: "返回任务中心" })).toHaveCount(0);

  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  await expect(page.getByRole("table", { name: "运行清单" })).toBeVisible();
  await page.getByRole("button", { name: "需要处理", exact: true }).click();
  await expect(page).toHaveURL(/view=attention/);
  await expect(filesLink).toHaveAttribute("href", "/resourcelib/files");
  await filesLink.click();
  await expect(page).toHaveURL(/\/resourcelib\/files$/);
  await expect(page.getByRole("link", { name: "返回任务中心" })).toHaveCount(0);

  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  const inventory = page.getByRole("table", { name: "运行清单" });
  await expect(inventory).toBeVisible();
  await inventory.getByRole("button").first().click();
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  // The open card overlays the page; the sidebar link keeps its ordinary
  // destination, and closing the card (Escape) restores ordinary navigation.
  await expect(filesLink).toHaveAttribute("href", "/resourcelib/files");
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  await filesLink.click();
  await expect(page).toHaveURL(/\/resourcelib\/files$/);
  await expect(page.getByRole("link", { name: "返回任务中心" })).toHaveCount(0);
});

test("an explicit Files return context still works and same-route sidebar Files clears it", async ({
  page,
}) => {
  await installRepresentativeScopes(page);
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.goto(
    "/resourcelib/files?returnOps=view%3Dattention%26status%3Dfailed%26run%3Dtask-source",
  );
  if (await page.getByLabel("账号").isVisible()) {
    await submitSignIn(page, accountForToken(VIEWER_TOKEN));
  }

  const returnLink = page.getByRole("link", { name: "返回任务中心" });
  await expect(returnLink).toBeVisible();
  const returnParams = new URLSearchParams(
    new URL((await returnLink.getAttribute("href")) ?? "", "http://localhost")
      .search,
  );
  expect(returnParams.get("view")).toBe("attention");
  expect(returnParams.get("status")).toBeNull();
  expect(returnParams.get("run")).toBe("task-source");

  // The sidebar's active Files destination is ordinary navigation: it clears
  // the same-route source instead of leaving a mount-time return surface.
  await expect(
    page.getByRole("link", { name: "Files", exact: true }),
  ).toHaveAttribute("href", "/resourcelib/files");
  await page.getByRole("link", { name: "Files", exact: true }).click();
  await expect(page).toHaveURL(/\/resourcelib\/files$/);
  await expect(returnLink).toHaveCount(0);
});

test("task center stays usable and keyboard reachable at 1280 and 390", async ({
  page,
}, testInfo) => {
  await installRepresentativeScopes(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await connect(page);
  await openOperations(page);

  const views = page.getByRole("navigation", { name: "任务中心视图" });
  await expect(views.getByRole("button")).toHaveCount(2);
  await expect.poll(() => pageHorizontalOverflow(page)).toBeLessThanOrEqual(1);

  // The narrow page keeps both first-level views reachable.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("heading", { name: "任务中心", exact: true }),
  ).toBeVisible();
  await expect.poll(() => pageHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: testInfo.outputPath("task-center-390.png"),
    fullPage: false,
  });
  const cards = page.getByRole("list", { name: "运行清单" });
  await expect(cards).toBeVisible();
  await expect(page.getByRole("table", { name: "运行清单" })).toHaveCount(0);
  const search = page.locator("#run-search");
  await expect(search).toHaveCount(0);
  await expect(page.getByLabel("状态", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("开始日期")).toHaveCount(0);

  for (const viewName of ["全部任务", "需要处理"]) {
    const tab = views.getByRole("button", { name: viewName, exact: true });
    await tab.focus();
    await expect(tab).toBeInViewport();
    await page.keyboard.press("Enter");
    await expect(tab).toHaveAttribute("aria-current", "page");
    if (viewName === "需要处理") {
      await expect(cards).toHaveCount(0);
      await expect(
        page.getByRole("region", { name: "问题文件" }),
      ).toBeVisible();
    } else {
      await expect(
        cards
          .getByText("处理进度", {
            exact: true,
          })
          .first(),
      ).toBeVisible();
      await expect(cards.getByText("当前阶段", { exact: true })).toHaveCount(0);
    }
    await expect(
      page.getByRole("main").getByText("任务中心", { exact: true }),
    ).toHaveCount(1);
  }
  await expect(page).toHaveURL(/view=attention/);

  const all = views.getByRole("button", { name: "全部任务", exact: true });
  await all.focus();
  await page.keyboard.press("Enter");
  await expect(all).toHaveAttribute("aria-current", "page");

  await expect(cards).toBeVisible();
  const firstRun = cards.getByRole("button").first();
  await firstRun.focus();
  await page.keyboard.press("Enter");
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  await expect(
    detail.getByRole("button", { name: "关闭详情" }),
  ).toBeInViewport();
  await page.screenshot({
    path: testInfo.outputPath("task-center-390-detail.png"),
    fullPage: false,
  });
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  await expect(firstRun).toBeFocused();

  // A resize while the detail is open still returns focus to the exact task.
  const invokerId = (await firstRun.getAttribute("id"))!;
  await firstRun.press("Enter");
  await expect(detail).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  await expect(
    page
      .getByRole("table", { name: "运行清单" })
      .locator(`[id="${invokerId}"]`),
  ).toBeFocused();
});

for (const viewport of [
  { width: 1536, height: 1024 },
  { width: 390, height: 844 },
]) {
  test(`two main views stay stable during automatic polling at ${viewport.width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    await connect(page);
    await openOperations(page);
    const views = page.getByRole("navigation", { name: "任务中心视图" });
    for (const name of ["全部任务", "需要处理"]) {
      await views.getByRole("button", { name, exact: true }).click();
      await expect(
        page.getByRole("heading", { name, exact: true }),
      ).toHaveCount(0);
      await expect(page.getByRole("region", { name: "运行筛选" })).toHaveCount(
        0,
      );
      await expect(page.locator(".mf-task-center-summary")).toHaveCount(0);
      expect(await pageHorizontalOverflow(page)).toBe(0);
    }
    await views.getByRole("button", { name: "全部任务", exact: true }).click();
    const table = page.getByRole(viewport.width <= 760 ? "list" : "table", {
      name: "运行清单",
    });
    await expect(table).toBeVisible();
    const focus = views.getByRole("button", { name: "全部任务", exact: true });
    await focus.focus();
    await expect(focus).toBeFocused();
    await expect(
      page
        .locator(".mf-operations-inventory > header")
        .getByRole("button", { name: "刷新", exact: true }),
    ).toHaveCount(0);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inventory = /\/api\/operations\/runs(?:\?|$)/;
    const polled = page.waitForRequest(inventory);
    await page.route(inventory, async (route) => {
      await gate;
      await route.continue();
    });
    const before = await table.boundingBox();
    const response = page.waitForResponse(inventory);
    try {
      expect((await polled).method()).toBe("GET");
      await expect(table).toBeVisible();
      await expect(focus).toBeFocused();
      const during = await table.boundingBox();
      expect(during?.width).toBe(before?.width);
      expect(during?.x).toBe(before?.x);
      await page.screenshot({
        path: testInfo.outputPath(`automatic-read-${viewport.width}.png`),
      });
    } finally {
      release();
    }
    expect((await response).ok()).toBe(true);
    await expect(focus).toBeFocused();
    expect(await pageHorizontalOverflow(page)).toBe(0);
  });
}

for (const viewport of [
  { width: 1536, height: 1024 },
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
  { width: 320, height: 844 },
]) {
  test(`task list and exact detail stay readable at ${viewport.width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    await connect(page);
    await openOperations(page);
    const table = page.getByRole(viewport.width <= 760 ? "list" : "table", {
      name: "运行清单",
    });
    await expect(table).toBeVisible();
    expect(await pageHorizontalOverflow(page)).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: testInfo.outputPath(`compact-default-${viewport.width}.png`),
    });
    await table.getByRole("button").first().click();
    const detail = page.getByRole("dialog", { name: "运行详情" });
    await expect(
      detail.getByRole("region", { name: "状态与流程" }),
    ).toBeVisible();
    expect(await pageHorizontalOverflow(page)).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: testInfo.outputPath(`compact-detail-${viewport.width}.png`),
    });
    await detail.getByRole("button", { name: "操作记录" }).click();
    await detail.getByText("任务信息与技术诊断", { exact: true }).click();
    await expect(detail.getByText("目标范围", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);
  });
}

test("a cold narrow inventory keeps one frame and swaps its skeleton for cards", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await connect(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/operations/runs?*", async (route) => {
    await held;
    await route.continue();
  });
  try {
    await page.goto("/operations");
    const pending = page.locator(".mf-run-compact-pending");
    await expect(pending).toBeVisible();
    await expect(pending.locator(".mf-workspace-read-skeleton")).toBeVisible();
    await expect(
      pending.locator(".mf-workspace-read-skeleton span"),
    ).toHaveCount(1);
    await expect(pending).toHaveCSS("height", "70px");
    const list = page.getByRole("list", { name: "运行清单" });
    const originalList = await list.elementHandle();
    const waitingBox = (await list.boundingBox())!;
    await expect(page.getByRole("table", { name: "运行清单" })).toHaveCount(0);
    await list.evaluate((frame) => {
      const bar = frame.querySelector(".mf-workspace-read-skeleton span")!;
      const before = bar.getBoundingClientRect();
      const observer = new MutationObserver(() => {
        const exiting = frame.querySelector(".mf-wait-reveal-leaving");
        if (frame.querySelector(".mf-run-compact-pending")) return;
        const after = exiting?.firstElementChild?.getBoundingClientRect();
        frame.setAttribute(
          "data-handoff-test",
          after &&
            Math.abs(after.x - before.x) <= 2 &&
            Math.abs(after.y - before.y) <= 2 &&
            getComputedStyle(exiting!).pointerEvents === "none"
            ? "ready-during-exit"
            : "no-handoff",
        );
        observer.disconnect();
      });
      observer.observe(frame, {
        attributes: true,
        childList: true,
        subtree: true,
      });
    });
    release();
    await expect(
      page
        .getByRole("list", { name: "运行清单" })
        .getByRole("listitem")
        .first(),
    ).toBeVisible();
    await expect(pending).toHaveCount(0);
    await expect(list).toHaveAttribute(
      "data-handoff-test",
      "ready-during-exit",
    );
    expect(
      await list.evaluate((node, original) => node === original, originalList),
    ).toBe(true);
    expect(
      await list.getByRole("listitem").first().boundingBox(),
    ).toMatchObject({
      x: waitingBox.x,
      y: waitingBox.y,
      width: waitingBox.width,
    });
    expect(await pageHorizontalOverflow(page)).toBe(0);
  } finally {
    release();
  }
});

/**
 * Slice 59 A59-03 regression: the compact file row must keep a long file
 * identity readable and leave the complete source path to that file's own
 * evidence. The fake's items stay read-only; this spec substitutes one
 * representative long source path on the existing item list and evidence
 * reads, exactly like the source_scope substitutions above. No endpoint is
 * invented.
 */
const LONG_ITEM_SOURCE =
  "Movies/" +
  "UnbrokenDirectoryNameForLayout".repeat(4) +
  "/Blade.Runner.2049.2160p.UHD.BluRay.HEVC.DTS-HD.MA.5.1.mkv";

async function installLongItemSource(page: Page): Promise<void> {
  await page.route(
    /\/api\/operations\/runs\/[^/]+\/items(?:\?|$)/,
    async (route) => {
      const response = await route.fetch();
      if (!response.ok()) {
        await route.fulfill({ response });
        return;
      }
      const payload = (await response.json()) as {
        items?: Array<Record<string, unknown>>;
      };
      if (
        Array.isArray(payload.items) &&
        payload.items.length > 0 &&
        typeof payload.items[0]?.["source_path"] === "string"
      ) {
        payload.items[0]["source_path"] = LONG_ITEM_SOURCE;
      }
      await route.fulfill({ response, json: payload });
    },
  );
  await page.route(
    /\/api\/operations\/runs\/[^/]+\/items\/[^/?]+(?:\?|$)/,
    async (route) => {
      const response = await route.fetch();
      if (!response.ok()) {
        await route.fulfill({ response });
        return;
      }
      const payload = (await response.json()) as {
        item?: { source_path?: unknown };
      };
      if (
        payload.item !== undefined &&
        typeof payload.item.source_path === "string"
      ) {
        payload.item.source_path = LONG_ITEM_SOURCE;
      }
      await route.fulfill({ response, json: payload });
    },
  );
}

test("the detail card keeps a long file identity readable in its compact row", async ({
  page,
}, testInfo) => {
  await installRepresentativeScopes(page);
  await installLongItemSource(page);
  await page.setViewportSize({ width: 1536, height: 1024 });
  // Reduced motion keeps the screenshots on settled frames and proves the card
  // stays usable without its entry animation (AC-11).
  await page.emulateMedia({ reducedMotion: "reduce" });
  // The exact selected-run link is one of the card's real entrances.
  await page.goto("/operations?run=task-001");
  await submitSignIn(page, accountForToken(VIEWER_TOKEN));
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  const items = detail.getByRole("region", { name: "主条目" });
  const fileName = "Blade.Runner.2049.2160p.UHD.BluRay.HEVC.DTS-HD.MA.5.1.mkv";
  await expect(items.getByText(fileName)).toBeVisible();
  // The row names the file and keeps the full source identity in its title;
  // the complete path is read in this file's evidence instead of a wide table.
  const row = items.locator(".mf-run-item-row").first();
  // The whole row is the one expand control; its visible end is only status.
  await expect(row.getByRole("button")).toHaveCount(1);
  await expect(row.locator(".mf-run-item-status")).toHaveCount(1);
  await expect(row.getByText("查看证据", { exact: true })).toHaveCount(0);
  expect(
    await row
      .getByRole("button", {
        name: new RegExp(fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      })
      .getAttribute("title"),
  ).toContain(LONG_ITEM_SOURCE);
  expect(await pageHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  await items.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: testInfo.outputPath("item-reading-area-1536.png"),
  });

  // Narrow viewport: the compact row wraps inside its own card and never
  // widens the page.
  await page.setViewportSize({ width: 390, height: 844 });
  await items.scrollIntoViewIfNeeded();
  const geometry = await row.evaluate((element) => {
    const region = element.closest('section[aria-label="主条目"]');
    return {
      rowWidth: element.getBoundingClientRect().width,
      regionWidth: region?.getBoundingClientRect().width ?? null,
    };
  });
  expect(geometry.regionWidth).not.toBeNull();
  expect(geometry.rowWidth).toBeLessThanOrEqual(
    (geometry.regionWidth ?? 0) + 1,
  );
  expect(await pageHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: testInfo.outputPath("item-reading-area-390.png"),
  });

  // The same row opens one evidence entry with the complete source path and
  // the card still closes afterwards.
  const evidenceButton = row.getByRole("button", {
    name: new RegExp(fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  });
  await evidenceButton.scrollIntoViewIfNeeded();
  await evidenceButton.click();
  const evidence = detail.getByRole("region", { name: "条目证据" });
  await expect(evidence).toBeVisible();
  await expect(evidence.locator(".mf-run-evidence-facts")).toContainText(
    LONG_ITEM_SOURCE,
  );
  await page.screenshot({
    path: testInfo.outputPath("item-evidence-1536.png"),
  });
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
});

test("PATCH-20261107-1 keeps the readable file evidence usable at 390px", async ({
  page,
}, testInfo) => {
  await installRepresentativeScopes(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/operations?run=task-001");
  await submitSignIn(page, accountForToken(VIEWER_TOKEN));
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  const items = detail.getByRole("region", { name: "主条目" });
  const evidenceTrigger = items.getByRole("button", {
    name: /The Matrix \(1999\)\.mkv/,
  });
  await evidenceTrigger.scrollIntoViewIfNeeded();
  await evidenceTrigger.focus();
  await page.keyboard.press("Enter");
  const evidence = detail.getByRole("region", { name: "条目证据" });
  await expect(evidence).toBeVisible();
  await expect(evidenceTrigger).toHaveAttribute("aria-expanded", "true");
  // The evidence and its row control stay within the viewport horizontally.
  const triggerHorizontal = await evidenceTrigger.evaluate((button) => {
    const rect = button.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      viewport: window.innerWidth,
    };
  });
  expect(triggerHorizontal.left).toBeGreaterThanOrEqual(0);
  expect(triggerHorizontal.right).toBeLessThanOrEqual(
    triggerHorizontal.viewport + 1,
  );
  const evidenceBounds = await evidence.evaluate((region) => {
    const row = region.closest(".mf-run-item-row");
    return {
      regionWidth: region.getBoundingClientRect().width,
      rowWidth: row?.getBoundingClientRect().width ?? null,
    };
  });
  expect(evidenceBounds.rowWidth).not.toBeNull();
  expect(evidenceBounds.regionWidth).toBeLessThanOrEqual(
    (evidenceBounds.rowWidth ?? 0) + 1,
  );
  // The readable body is present and bounded on the narrow card.
  await expect(
    evidence.getByRole("heading", {
      name: "文件证据：The Matrix (1999).mkv",
    }),
  ).toBeVisible();
  await expect(
    evidence.locator(".mf-run-evidence-facts > div > dt"),
  ).toHaveText(["当前结果", "来源", "目标", "操作与影响", "附件记录"]);
  await expect(
    items.getByRole("button", { name: /刷新|关闭证据/ }),
  ).toHaveCount(0);
  expect(await pageHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  await evidence.locator(".mf-run-evidence-facts").scrollIntoViewIfNeeded();
  await page.screenshot({
    path: testInfo.outputPath("patch-file-evidence-390.png"),
  });
  // The technical records open on demand and stay inside the card's own
  // scrolling area.
  await evidence.getByText(/技术诊断/).click();
  await expect(evidence.getByText("计划与分析证据(1)")).toBeVisible();
  expect(await pageHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  await evidenceTrigger.focus();
  await page.keyboard.press("Enter");
  await expect(detail.getByRole("region", { name: "条目证据" })).toHaveCount(0);
  await expect(evidenceTrigger).toBeFocused();
  // Space is the same native row control, and toggling keeps focus on it.
  await page.keyboard.press("Space");
  await expect(detail.getByRole("region", { name: "条目证据" })).toBeVisible();
  await expect(evidenceTrigger).toBeFocused();
  await page.keyboard.press("Space");
  await expect(detail.getByRole("region", { name: "条目证据" })).toHaveCount(0);
  await expect(evidenceTrigger).toBeFocused();
});
