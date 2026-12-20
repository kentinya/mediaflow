import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";

/**
 * Files page read handoff (PATCH-20261109-1).
 *
 * The ResourceLibrary Files page has no organizing-history section.  Library
 * context and the directory body are the page: a fast read, a cached return,
 * a coordinated slow read, an error with its one bounded retry, and a narrow
 * viewport all render the same page without a separate history list, and the
 * ordinary browse issues no organize-work list read (or poll) of its own.
 *
 * Both the built V2 artifact and the local fake API are used; the request
 * ledger below is the actual browser traffic, so "no history read" is proven
 * from requests the page really made rather than from an absent selector
 * alone.
 */

const VIEWER_TOKEN = "e2e-viewer-token";

function apiRequestsOf(page: Page): Array<{ url: string; method: string }> {
  const seen: Array<{ url: string; method: string }> = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/")
    ) {
      seen.push({ url: request.url(), method: request.method() });
    }
  });
  return seen;
}

async function connectAndOpenFiles(
  page: Page,
  expectTable = true,
): Promise<void> {
  await page.goto("/resourcelib/files");
  await submitSignIn(page, accountForToken(VIEWER_TOKEN));
  await expect(
    page.getByRole("heading", { name: "文件", exact: true }),
  ).toBeVisible();
  if (expectTable) await expect(page.getByRole("table")).toBeVisible();
}

function historyReads(
  api: readonly { url: string; method: string }[],
): Array<{ url: string; method: string }> {
  return api.filter((entry) => entry.url.includes("/files/organize-work"));
}

test("a fast directory read shows the page context and table with no organizing history", async ({
  page,
}) => {
  const api = apiRequestsOf(page);
  await connectAndOpenFiles(page);

  // One visible page: library cards and the real directory table. The old
  // informational banner is gone rather than leaving an empty placeholder.
  await expect(
    page.getByText(
      "当前显示的是资源库中的文件，可从条目操作直接整理到对应的媒体库（如 Movies、TV Shows）。",
    ),
  ).toHaveCount(0);
  await expect(page.locator(".mf-files-banner")).toHaveCount(0);
  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByText("整理记录")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "整理记录", exact: true }),
  ).toHaveCount(0);
  expect(historyReads(api)).toHaveLength(0);
});

test("a slow directory read hands over in place without a temporary organizing history", async ({
  page,
}) => {
  const api = apiRequestsOf(page);
  // Delay only the bounded live directory read.  The page must show its own
  // coordinated wait and then the real table, never a placeholder history.
  await page.route("**/api/resource-libraries/*/files", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await route.continue();
  });
  await connectAndOpenFiles(page, false);

  await expect(page.getByText("正在读取文件", { exact: false })).toBeVisible();
  await expect(page.getByText("整理记录")).toHaveCount(0);
  expect(historyReads(api)).toHaveLength(0);

  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByText("整理记录")).toHaveCount(0);
  expect(historyReads(api)).toHaveLength(0);
});

test("a failed directory read offers its own retry and no organizing history", async ({
  page,
}) => {
  const api = apiRequestsOf(page);
  let failed = false;
  await page.route("**/api/resource-libraries/*/files", async (route) => {
    if (!failed) {
      failed = true;
      await route.abort("failed");
      return;
    }
    await route.continue();
  });
  await connectAndOpenFiles(page, false);

  await expect(page.getByText("文件读取不可用", { exact: true })).toBeVisible();
  await expect(page.getByText("整理记录")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "显示设置" })).toHaveCount(0);
  expect(historyReads(api)).toHaveLength(0);

  // The one bounded read-only retry restores the directory, not history.
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByText("整理记录")).toHaveCount(0);
  expect(historyReads(api)).toHaveLength(0);
});

test("the narrow viewport keeps the same page without horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 844 });
  const api = apiRequestsOf(page);
  await connectAndOpenFiles(page);

  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByText("整理记录")).toHaveCount(0);
  const sort = page.getByRole("group", { name: "文件排序" });
  await expect(sort.getByRole("button")).toHaveCount(4);
  await expect(sort.getByRole("checkbox", { name: "选择全部" })).toBeVisible();
  await expect(sort.getByRole("button", { name: "修改时间" })).toBeInViewport({
    ratio: 1,
  });
  expect(
    await sort
      .getByRole("button")
      .evaluateAll(
        (buttons) =>
          new Set(buttons.map((button) => button.getBoundingClientRect().top))
            .size,
      ),
  ).toBe(1);
  await expect(page.locator(".mf-files-table-scroll")).toHaveJSProperty(
    "scrollLeft",
    0,
  );
  expect(historyReads(api)).toHaveLength(0);
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    )
    .toBe(true);
});

test("sidebar entry keeps Explore until the Files list is ready", async ({
  page,
}) => {
  const api = apiRequestsOf(page);
  await page.goto("/");
  await submitSignIn(page, accountForToken(VIEWER_TOKEN));
  const explore = page.getByRole("region", { name: "探索" });
  await expect(explore).toBeVisible();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/resource-libraries/*/files", async (route) => {
    await held;
    await route.continue();
  });
  const line = page.locator(".mf-shell-page-wait .mf-workspace-tab-wait");
  try {
    await page.getByRole("link", { name: "Files", exact: true }).click();
    await expect(line).toBeVisible();
    await expect(explore).toBeVisible();
    release();
    await expect(page.getByRole("table")).toBeVisible();
    await expect(line).toHaveCount(0);
    expect(
      api.filter(({ url }) => /resource-libraries\/[^/]+\/files$/.test(url)),
    ).toHaveLength(1);
  } finally {
    release();
  }
});

test("slow folder navigation retains the current selection until the new list arrives", async ({
  page,
}) => {
  await connectAndOpenFiles(page);
  const rootRow = page.getByRole("row", { name: "文件条目 sample.mkv" });
  const check = rootRow.getByRole("checkbox");
  await check.check();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  await page.route(
    (url) =>
      /resource-libraries\/[^/]+\/files$/.test(url.pathname) &&
      url.searchParams.get("path") === "Movies",
    async (route) => {
      reads += 1;
      await held;
      await route.continue();
    },
  );
  const line = page.locator(".mf-media-directory-wait .mf-workspace-tab-wait");
  try {
    const position = (await rootRow.boundingBox())!.y;
    await page.getByRole("button", { name: "Movies", exact: true }).click();
    await expect(line).toBeVisible();
    await expect(check).toBeChecked();
    expect((await rootRow.boundingBox())!.y).toBeCloseTo(position, 1);
    expect(new URL(page.url()).searchParams.has("path")).toBe(false);
    release();
    await expect(
      page.getByRole("row", { name: "文件条目 Avatar (2009)" }),
    ).toBeVisible();
    await expect(page).toHaveURL(/path=Movies$/);
    await expect(line).toHaveCount(0);
    await expect(page.getByRole("button", { name: "批量整理" })).toHaveCount(0);
    expect(reads).toBe(1);
  } finally {
    release();
  }
});

test("browser reload waits for the selected directory", async ({ page }) => {
  await connectAndOpenFiles(page);
  await page.getByRole("button", { name: "Movies", exact: true }).click();
  const row = page.getByRole("row", { name: "文件条目 Avatar (2009)" });
  await expect(row).toBeVisible();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) =>
      /resource-libraries\/[^/]+\/files$/.test(url.pathname) &&
      url.searchParams.get("path") === "Movies",
    async (route) => {
      await held;
      await route.continue();
    },
  );
  try {
    await page.reload();
    await submitSignIn(page, accountForToken(VIEWER_TOKEN));
    const line = page.locator(".mf-shell-page-wait .mf-workspace-tab-wait");
    await expect(line).toBeVisible();
    await expect(row).toBeHidden();
    release();
    await expect(row).toBeVisible();
    await expect(line).toBeHidden();
  } finally {
    release();
  }
});

test("background refresh keeps available rows and selection in place", async ({
  page,
}) => {
  await page.clock.install();
  await connectAndOpenFiles(page);
  const row = page.getByRole("row", { name: "文件条目 sample.mkv" });
  const check = row.getByRole("checkbox");
  await check.check();
  const before = (await row.boundingBox())!.y;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const rootRead = /\/api\/resource-libraries\/[^/]+\/files$/;
  await page.route(rootRead, async (route) => {
    await held;
    await route.continue();
  });
  try {
    const request = page.waitForRequest(rootRead);
    await page.clock.fastForward(30_000);
    await request;
    await expect(check).toBeChecked();
    await expect(page.locator(".mf-workspace-tab-wait")).toHaveCount(0);
    expect((await row.boundingBox())!.y).toBeCloseTo(before, 1);
    const response = page.waitForResponse(rootRead);
    release();
    await response;
    await expect(check).toBeChecked();
    await expect(page.getByRole("button", { name: "批量整理" })).toBeEnabled();
  } finally {
    release();
  }
});

test("switching libraries keeps the old cards and directory until the new root is ready", async ({
  page,
}) => {
  await connectAndOpenFiles(page);
  await page.getByRole("button", { name: "Movies", exact: true }).click();
  const oldRow = page.getByRole("row", { name: "文件条目 Avatar (2009)" });
  await expect(oldRow).toBeVisible();
  const previous = page.getByRole("button", { name: "Resources", exact: true });
  const target = page.getByRole("button", { name: "source", exact: true });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  await page.route("**/api/resource-libraries/source/files", async (route) => {
    reads += 1;
    await held;
    await route.continue();
  });
  const line = page.locator(".mf-media-directory-wait .mf-workspace-tab-wait");
  try {
    await target.click();
    await expect(line).toBeVisible();
    await expect(oldRow).toBeVisible();
    await expect(previous).toHaveAttribute("aria-pressed", "true");
    release();
    await expect(target).toHaveAttribute("aria-pressed", "true");
    await expect(page).toHaveURL(/resourceLibraryId=source$/);
    await expect(line).toHaveCount(0);
    expect(reads).toBe(1);
  } finally {
    release();
  }
});
