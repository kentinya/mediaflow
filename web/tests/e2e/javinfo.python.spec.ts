import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";

const FIRST = "DEMO-101.1080p.mkv";
const SECOND = "FC2-PPV-1234566.1080p.mkv";
const CATALOG_CALLS = [
  { q: "DEMO-101", providers: "fanza,javbus,javdb" },
  { q: "FC2-PPV-1234566", providers: "javdb,javarch" },
  { q: "FC2-PPV-1234567", providers: "javdb,javarch" },
];

async function state(page: Page): Promise<{
  readonly calls: unknown[];
  readonly sources: string[];
  readonly targets: string[];
}> {
  const response = await page.request.get("/__harness__/catalog-state");
  expect(response.ok()).toBe(true);
  return await response.json();
}

async function prepare(page: Page, id: string): Promise<void> {
  for (let step = 0; step < 24; step += 1) {
    const response = await page.request.post(
      `/__harness__/run-discovery-worker?discoveryId=${encodeURIComponent(id)}`,
    );
    expect(response.ok()).toBe(true);
    const body = (await response.json()) as {
      readonly advanced: boolean;
      readonly previewId?: string;
    };
    if (body.advanced && body.previewId) return;
  }
  throw new Error("The Worker did not link an exact Files review.");
}

test("Files uses one multi-catalog rule for a mixed batch and corrects just the unmatched sibling", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  expect(
    (await page.request.post("/__harness__/register-manual-worker")).ok(),
  ).toBe(true);
  await page.goto("/resourcelib/files?resourceLibraryId=source");
  await submitSignIn(page, accountForToken("harness-admin-token"));
  await page.getByRole("button", { name: "Catalog", exact: true }).click();
  for (const filename of [FIRST, SECOND]) {
    await page.getByRole("checkbox", { name: `选择 ${filename}` }).check();
  }
  expect(await state(page)).toEqual({
    calls: [],
    sources: [FIRST, SECOND],
    targets: [],
  });
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const id = new URL(page.url()).searchParams.get("organizeDiscovery")!;
  await prepare(page, id);

  const card = page.getByRole("dialog", { name: "整理所选文件" });
  const overview = card.getByRole("region", { name: "本次整理概览" });
  await expect(
    overview.getByRole("button", { name: `查看 ${FIRST}` }),
  ).toContainText("可确认");
  await overview.getByRole("button", { name: `查看 ${FIRST}` }).click();
  await expect(card.getByText(/片库：JavBus/)).toBeVisible();
  await card.screenshot({
    path: testInfo.outputPath("catalog-match-desktop.png"),
  });
  await card.getByRole("button", { name: "返回整理概览" }).click();
  await overview.getByRole("button", { name: `查看 ${SECOND}` }).click();
  const catalog = card.getByLabel("番号");
  await catalog.fill("fc2-1234567");
  await card.getByLabel("年份（可留空）").fill("");
  await card.getByRole("button", { name: "搜索元数据" }).click();
  const candidate = card.getByRole("radio", {
    name: /Synthetic FC2-PPV-1234567/,
  });
  await candidate.check();
  await page.setViewportSize({ width: 390, height: 640 });
  await candidate.scrollIntoViewIfNeeded();
  await card.screenshot({
    path: testInfo.outputPath("catalog-correction-narrow.png"),
  });

  const continuation = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/recovery/continue"),
  );
  await card.getByRole("button", { name: "保存并重新分析" }).click();
  expect((await continuation).ok()).toBe(true);
  await prepare(page, id);
  await expect(
    overview.getByRole("button", { name: `查看 ${SECOND}` }),
  ).toContainText("可确认");
  await overview.getByRole("button", { name: `查看 ${SECOND}` }).click();
  await expect(card.getByText(/片库：Javarch/)).toBeVisible();
  await card.getByRole("button", { name: "返回整理概览" }).click();
  expect(await state(page)).toEqual({
    calls: CATALOG_CALLS,
    sources: [FIRST, SECOND],
    targets: [],
  });

  await page.setViewportSize({ width: 1280, height: 800 });
  await card.getByRole("button", { name: /整批复核/ }).click();
  const targets = card.getByRole("region", { name: "来源与目标" });
  await expect(targets).toContainText("DEMO-101/DEMO-101.mkv");
  await expect(targets).toContainText("FC2-PPV-1234567/FC2-PPV-1234567.mkv");
  await card.screenshot({
    path: testInfo.outputPath("catalog-summary-desktop.png"),
  });
  await card.getByRole("button", { name: "确认整理 2 项" }).click();
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  for (let step = 0; step < 24; step += 1) {
    expect(
      (await page.request.post("/__harness__/run-manual-worker")).ok(),
    ).toBe(true);
    if ((await state(page)).targets.length === 2) break;
  }
  expect(await state(page)).toEqual({
    calls: CATALOG_CALLS,
    sources: [],
    targets: ["DEMO-101", "FC2-PPV-1234567"],
  });
});

test("Rules publishes a javinfo policy without a lookup and tests its two diagnostics explicitly", async ({
  page,
}, testInfo) => {
  const before = await state(page);
  await page.goto("/rules?section=metadataPolicies");
  await submitSignIn(page, accountForToken("harness-admin-token"));
  await page.getByRole("button", { name: "添加元数据策略" }).click();
  const card = page.getByRole("dialog", { name: "添加元数据策略" });
  await card.getByLabel(/^ID/).fill("catalog-rules-test");
  await card.getByLabel(/^名称/).fill("Catalog provider setup");
  const catalogs = card.getByLabel("元数据服务", { exact: true });
  for (const label of [
    "FANZA",
    "JavDB",
    "JavBus",
    "Javarch（FC2-PPV）",
    "多片库",
  ]) {
    await expect(
      catalogs.getByRole("option", { name: `javinfo · ${label}`, exact: true }),
    ).toBeAttached();
  }
  await catalogs.selectOption("javinfo-multi");
  await card.getByLabel("查询类型", { exact: true }).selectOption("movie");
  await expect(card.getByText("JAVINFO_API_KEY")).toBeVisible();
  await expect(card.getByText("已配置", { exact: true })).toBeVisible();
  await expect(
    card.getByText(/普通番号查 FANZA、JavBus、JavDB.*FC2 查 JavDB、Javarch/),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 640 });
  await catalogs.scrollIntoViewIfNeeded();
  await card.screenshot({
    path: testInfo.outputPath("catalog-settings-narrow.png"),
  });
  expect(await state(page)).toEqual(before);

  await page.setViewportSize({ width: 1280, height: 800 });
  await card.getByRole("tab", { name: "单项测试" }).click();
  await card.getByRole("button", { name: "测试连通性" }).click();
  await expect(card.getByText(/连通性测试通过/)).toBeVisible();
  await card.getByLabel("番号").fill("不是番号");
  await card.getByRole("button", { name: "查询指定媒体" }).click();
  await expect(
    card.getByText("没有找到匹配的媒体", { exact: true }),
  ).toBeVisible();
  expect((await state(page)).calls).toEqual([
    ...before.calls,
    { probe: "profile" },
  ]);
  await card.getByLabel("番号").fill("FC2-1234567");
  await card.getByLabel("年份（可选）").fill("2021");
  await card.getByRole("button", { name: "查询指定媒体" }).click();
  await expect(card.getByText(/Synthetic FC2-PPV-1234567/)).toBeVisible();
  await expect(card.getByText(/片库：Javarch/)).toBeVisible();
  await card.screenshot({
    path: testInfo.outputPath("catalog-test-desktop.png"),
  });
  const calls = await state(page);
  expect(calls.calls).toEqual([
    ...before.calls,
    { probe: "profile" },
    { q: "FC2-PPV-1234567", providers: "javdb,javarch" },
  ]);

  await card.getByRole("tab", { name: "设置" }).click();
  await card.getByRole("button", { name: "保存", exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(
    page.getByRole("listitem", { name: /catalog-rules-test/ }),
  ).toContainText("Catalog provider setup");
  expect(await state(page)).toEqual(calls);
});
