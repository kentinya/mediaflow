import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";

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

async function openFiles(page: Page, mediaLibrary = false): Promise<void> {
  await page.goto(mediaLibrary ? "/medialib/files" : "/resourcelib/files");
  await submitSignIn(page, accountForToken(VIEWER_TOKEN));
  await expect(
    page.getByRole("heading", {
      name: mediaLibrary ? "媒体库" : "文件",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByRole("table")).toBeVisible();
}

function directoryReads(
  api: readonly { url: string; method: string }[],
): number {
  return api.filter(
    (entry) =>
      entry.method === "GET" &&
      /\/api\/(resource-libraries|media-libraries)\/[^/]+\/files(\?|$)/.test(
        entry.url,
      ),
  ).length;
}

/** Choose one scheme through the real System Settings appearance section. */
async function selectScheme(
  page: Page,
  scheme: "dark" | "light",
): Promise<void> {
  await page.goto("/configuration");
  await submitSignIn(page, accountForToken(VIEWER_TOKEN));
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
}

async function rowBackground(page: Page, rowLabel: string): Promise<string> {
  return page
    .getByRole("row", { name: rowLabel })
    .locator("td")
    .nth(1)
    .evaluate((cell) => getComputedStyle(cell).backgroundColor);
}

test("Files uses the same four sort cycles and keeps exact selection and row actions", async ({
  page,
}) => {
  const api = apiRequestsOf(page);
  await openFiles(page);
  const reads = directoryReads(api);
  const table = page.getByRole("table");
  const firstRow = table.locator("tbody tr").first();
  const original = await firstRow.getAttribute("aria-label");
  const checkbox = table.getByRole("checkbox", { name: "选择 sample.mkv" });
  await checkbox.check();

  for (const field of ["名称", "类型", "大小", "修改时间"]) {
    const header = table.getByRole("columnheader", { name: field });
    const button = header.getByRole("button", { name: field });
    await button.click();
    await expect(header).toHaveAttribute("aria-sort", "ascending");
    await button.click();
    await expect(header).toHaveAttribute("aria-sort", "descending");
    await button.click();
    await expect(header).not.toHaveAttribute("aria-sort");
    await expect(firstRow).toHaveAttribute("aria-label", original!);
    await expect(checkbox).toBeChecked();
  }
  await expect(
    page.getByRole("button", { name: /^(列表视图|网格视图|显示设置|刷新)$/ }),
  ).toHaveCount(0);
  await expect(page.getByRole("separator", { name: /列宽/ })).toHaveCount(0);
  await table
    .getByRole("row", { name: "文件条目 Movies" })
    .click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "打开" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "整理" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(checkbox).toBeChecked();
  expect(directoryReads(api)).toBe(reads);
  expect(api.every((entry) => entry.method === "GET")).toBe(true);
});

test("MediaLibrary sorts in three steps and keeps the folder menu available", async ({
  page,
}) => {
  const api = apiRequestsOf(page);
  await openFiles(page, true);
  await expect(page.locator(".mf-files-table tbody tr")).toHaveCount(4);
  const readsAfterLoad = directoryReads(api);
  const nameHeader = page.getByRole("columnheader", { name: "名称" });
  const nameSort = nameHeader.getByRole("button", { name: "名称" });
  const folder = page.getByRole("row", { name: "文件条目 Dune (2021)" });
  const firstRow = page.locator(".mf-files-table tbody tr").first();
  const original = await firstRow.getAttribute("aria-label");

  await nameSort.click();
  await expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
  await nameSort.click();
  await expect(nameHeader).toHaveAttribute("aria-sort", "descending");
  await expect(firstRow).toHaveAttribute("aria-label", "文件条目 poster.jpg");
  await nameSort.click();
  await expect(nameHeader).not.toHaveAttribute("aria-sort");
  await expect(firstRow).toHaveAttribute("aria-label", original!);

  for (const label of ["类型", "修改时间"]) {
    const header = page.getByRole("columnheader", { name: label });
    const button = header.getByRole("button", { name: label });
    await button.click();
    await expect(header).toHaveAttribute("aria-sort", "ascending");
    await expect(
      firstRow.getByRole("cell", { name: "图片", exact: true }),
    ).toBeVisible();
    await button.click();
    await expect(header).toHaveAttribute("aria-sort", "descending");
    await expect(
      firstRow.getByRole("cell", { name: "文件夹", exact: true }),
    ).toBeVisible();
    await button.click();
    await expect(header).not.toHaveAttribute("aria-sort");
    await expect(firstRow).toHaveAttribute("aria-label", original!);
  }

  await folder.focus();
  await page.keyboard.press("Shift+F10");
  await expect(
    page
      .getByRole("menu", { name: "条目操作 Dune (2021)" })
      .getByRole("menuitem", { name: "打开" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  expect(directoryReads(api)).toBe(readsAfterLoad);
  expect(api.every((entry) => entry.method === "GET")).toBe(true);
});

test("checked Files rows stay distinct in both themes, including while hovered", async ({
  page,
}) => {
  for (const scheme of ["dark", "light"] as const) {
    await selectScheme(page, scheme);
    await openFiles(page);
    const rowName = "文件条目 sample.mkv";
    const row = page.getByRole("row", { name: rowName });
    const checkbox = row.getByRole("checkbox");
    const normal = await rowBackground(page, rowName);
    await checkbox.check();
    await page.mouse.move(0, 0);
    await expect.poll(() => rowBackground(page, rowName)).not.toBe(normal);
    await row.hover();
    await expect.poll(() => rowBackground(page, rowName)).not.toBe(normal);
    await checkbox.focus();
    await page.keyboard.press("Space");
    await expect(checkbox).not.toBeChecked();
  }
});

test("Files shows the floating batch action at the lower right only while selected", async ({
  page,
}, testInfo) => {
  const api = apiRequestsOf(page);
  const batch = page.getByRole("button", { name: "批量整理" });
  const floating = page.locator(".mf-files-batch-action");
  for (const { viewport, scheme } of [
    { viewport: { width: 1536, height: 1024 }, scheme: "dark" },
    { viewport: { width: 390, height: 640 }, scheme: "light" },
  ] as const) {
    await page.setViewportSize(viewport);
    await selectScheme(page, scheme);
    await openFiles(page, false);
    await expect(batch).toHaveCount(0);
    await expect(page.locator(".mf-files-footer")).toHaveCount(0);
    await floating.evaluate((element) => {
      element.addEventListener("transitionrun", (event) => {
        if ((event as TransitionEvent).propertyName !== "translate") return;
        const state =
          element.getAttribute("data-visible") === "true" ? "entry" : "exit";
        element.setAttribute(
          `data-${state}-motion`,
          String(element.getBoundingClientRect().top),
        );
      });
    });
    const item = page.getByRole("checkbox", {
      name: "选择 Movies",
      exact: true,
    });
    await item.check();
    await expect(batch).toBeEnabled();
    await expect(floating).toHaveAttribute("data-entry-motion", /\d/);
    expect(
      Number(await floating.getAttribute("data-entry-motion")),
    ).toBeGreaterThanOrEqual(viewport.height);
    await expect(floating).toHaveCSS("translate", "0px");
    await expect(floating).toHaveCSS("transition-property", "translate");
    await expect(item).toBeChecked();
    await expect(batch).toBeInViewport();
    const box = (await batch.boundingBox())!;
    expect(viewport.width - box.x - box.width).toBeCloseTo(16, 0);
    expect(viewport.height - box.y - box.height).toBeCloseTo(16, 0);
    await page.screenshot({ path: testInfo.outputPath(`batch-${scheme}.png`) });
    await item.uncheck();
    await expect(batch).toHaveCount(0);
    await expect(floating).toHaveAttribute("data-exit-motion", /\d/);
    expect(
      Number(await floating.getAttribute("data-exit-motion")),
    ).toBeLessThan(viewport.height);
    await expect(floating).toHaveCSS("visibility", "hidden");
    expect(
      await floating.evaluate((element) => element.getBoundingClientRect().top),
    ).toBeGreaterThanOrEqual(viewport.height);
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page
    .getByRole("checkbox", { name: "选择 Movies", exact: true })
    .check();
  await expect(batch).toBeVisible();
  await expect(floating).toHaveCSS("translate", "none");
  await expect(floating).toHaveCSS("transition-duration", "0s");
  expect(api.every((entry) => entry.method === "GET")).toBe(true);
});
