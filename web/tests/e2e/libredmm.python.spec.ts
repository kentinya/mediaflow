import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";

const MATCH = "DEMO-101.1080p.mkv";
const CORRECTION = "FC2-PPV-1234566.1080p.mkv";
const VARIANTS = "DEMO-102.1080p.mkv";
const HEALTHY = "DEMO-103.1080p.mkv";
const PENDING = "QUEUE-101.1080p.mkv";
const SOURCE_FILES = [MATCH, CORRECTION, VARIANTS, HEALTHY, PENDING];
const initialCalls = [
  { libredmm: "DEMO-101" },
  { libredmm: "DEMO-102" },
  { libredmm: "FC2-PPV-1234566" },
  { q: "FC2-PPV-1234566", providers: "javdb,javarch" },
];

async function state(page: Page): Promise<{
  calls: unknown[];
  sources: string[];
  targets: string[];
}> {
  const response = await page.request.get("/__harness__/catalog-state");
  expect(response.ok()).toBe(true);
  return await response.json();
}

async function prepare(page: Page): Promise<void> {
  const id = new URL(page.url()).searchParams.get("organizeDiscovery")!;
  for (let step = 0; step < 24; step += 1) {
    const response = await page.request.post(
      `/__harness__/run-discovery-worker?discoveryId=${encodeURIComponent(id)}`,
    );
    expect(response.ok()).toBe(true);
    const body = (await response.json()) as {
      advanced: boolean;
      previewId?: string;
    };
    if (body.advanced && body.previewId) return;
  }
  throw new Error("The Worker did not link an exact Files review.");
}

test("a LibreDMM batch keeps exact sources and resolves FC2 and work choices independently before confirmation", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  expect(
    (await page.request.post("/__harness__/register-manual-worker")).ok(),
  ).toBe(true);
  await page.goto("/resourcelib/files?resourceLibraryId=source");
  await submitSignIn(page, accountForToken("harness-admin-token"));
  await page.getByRole("button", { name: "Catalog", exact: true }).click();
  for (const filename of [MATCH, CORRECTION, VARIANTS]) {
    await page.getByRole("checkbox", { name: `选择 ${filename}` }).check();
  }
  expect(await state(page)).toEqual({
    calls: [],
    sources: SOURCE_FILES,
    targets: [],
  });
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  await prepare(page);

  const card = page.getByRole("dialog", { name: "整理所选文件" });
  const overview = card.getByRole("region", { name: "本次整理概览" });
  const file = (name: string) =>
    overview.getByRole("button", { name: `查看 ${name}` });
  const back = () => card.getByRole("button", { name: "返回整理概览" }).click();
  const reanalyze = async () => {
    const response = page.waitForResponse(
      (value) =>
        value.request().method() === "POST" &&
        value.url().endsWith("/recovery/continue"),
    );
    await card.getByRole("button", { name: "保存并重新分析" }).click();
    expect((await response).ok()).toBe(true);
    await prepare(page);
  };
  await expect(file(MATCH)).toContainText("可确认");
  await file(MATCH).click();
  await expect(
    card.getByText("片库：LibreDMM", { exact: false }),
  ).toBeVisible();
  await back();
  expect((await state(page)).calls).toEqual(
    expect.arrayContaining(initialCalls),
  );

  await file(VARIANTS).click();
  await expect(card.getByText(/First synthetic cut/).first()).toBeVisible();
  await card.getByRole("radio", { name: /Second synthetic cut/ }).check();
  await page.setViewportSize({ width: 390, height: 640 });
  await card
    .getByRole("radio", { name: /Second synthetic cut/ })
    .scrollIntoViewIfNeeded();
  await card.screenshot({
    path: testInfo.outputPath("work-choice-narrow.png"),
  });
  await reanalyze();
  await expect(file(VARIANTS)).toContainText("可确认");
  await file(VARIANTS).click();
  await expect(
    card.getByText("片库：LibreDMM", { exact: false }),
  ).toBeVisible();
  await back();

  await page.setViewportSize({ width: 1280, height: 800 });
  await file(CORRECTION).click();
  await card.getByLabel("番号").fill("fc2-1234567");
  await card.getByLabel("年份（可留空）").fill("");
  await card.getByRole("button", { name: "搜索元数据" }).click();
  await card.getByRole("radio", { name: /Synthetic FC2-PPV-1234567/ }).check();
  await reanalyze();
  await expect(file(CORRECTION)).toContainText("可确认");
  await file(CORRECTION).click();
  await expect(card.getByText("片库：Javarch", { exact: false })).toBeVisible();
  await back();

  const beforeConfirmation = await state(page);
  expect(beforeConfirmation).toEqual({
    calls: [
      ...initialCalls,
      { libredmm: "DEMO-102~5678" },
      { libredmm: "FC2-PPV-1234567" },
      { q: "FC2-PPV-1234567", providers: "javdb,javarch" },
    ],
    sources: SOURCE_FILES,
    targets: [],
  });

  await card.getByRole("button", { name: /整批复核/ }).click();
  const targets = card.getByRole("region", { name: "来源与目标" });
  await expect(targets).toContainText("DEMO-101/DEMO-101.mkv");
  await expect(targets).toContainText("DEMO-102~5678/DEMO-102~5678.mkv");
  await expect(targets).toContainText("FC2-PPV-1234567/FC2-PPV-1234567.mkv");
  await card.screenshot({
    path: testInfo.outputPath("batch-summary-desktop.png"),
  });
  await card.getByRole("button", { name: "确认整理 3 项" }).click();
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  for (let step = 0; step < 24; step += 1) {
    expect(
      (await page.request.post("/__harness__/run-manual-worker")).ok(),
    ).toBe(true);
    if ((await state(page)).targets.length === 3) break;
  }
  expect(await state(page)).toEqual({
    calls: beforeConfirmation.calls,
    sources: [HEALTHY, PENDING],
    targets: ["DEMO-101", "FC2-PPV-1234567", "DEMO-102~5678"],
  });
});

test("a queued lookup leaves the file unchanged and offers no metadata decision", async ({
  page,
}) => {
  const before = await state(page);
  expect(
    (await page.request.post("/__harness__/register-manual-worker")).ok(),
  ).toBe(true);
  await page.goto("/resourcelib/files?resourceLibraryId=source");
  await submitSignIn(page, accountForToken("harness-admin-token"));
  await page.getByRole("button", { name: "Catalog", exact: true }).click();
  for (const filename of [HEALTHY, PENDING]) {
    await page.getByRole("checkbox", { name: `选择 ${filename}` }).check();
  }
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  await prepare(page);
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(
    card.getByRole("button", { name: `查看 ${HEALTHY}` }),
  ).toContainText("可确认");
  await card.getByRole("button", { name: `查看 ${PENDING}` }).click();
  await expect(card.getByText(/LibreDMM 仍在处理该番号/).first()).toBeVisible();
  await expect(
    card.getByRole("button", { name: "保存并重新分析" }),
  ).toHaveCount(0);
  expect(await state(page)).toEqual({
    ...before,
    calls: [
      ...before.calls,
      { libredmm: "DEMO-103" },
      { libredmm: "QUEUE-101" },
    ],
  });
});

test("Rules distinguishes station queries from backup credentials and does not publish any query side effect", async ({
  page,
}, testInfo) => {
  const before = await state(page);
  await page.goto("/rules?section=metadataPolicies");
  await submitSignIn(page, accountForToken("harness-admin-token"));
  await page.getByRole("button", { name: "添加元数据策略" }).click();
  const card = page.getByRole("dialog", { name: "添加元数据策略" });
  await card.getByLabel(/^ID/).fill("libredmm-test");
  await card.getByLabel(/^名称/).fill("LibreDMM station test");
  const services = card.getByLabel("元数据服务", { exact: true });
  const language = card.getByLabel("语言", { exact: true });
  const region = card.getByLabel("地区", { exact: true });
  await expect(language).toHaveValue("zh-CN");
  await region.fill("CN");
  await services.selectOption({ label: "LibreDMM" });
  await card.getByLabel("查询类型", { exact: true }).selectOption("movie");
  await expect(card.getByText("JAVINFO_API_KEY")).toHaveCount(0);
  await expect(language).toHaveCount(0);
  await expect(region).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 640 });
  await services.scrollIntoViewIfNeeded();
  await card.screenshot({
    path: testInfo.outputPath("libredmm-only-settings-narrow.png"),
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  expect(await state(page)).toEqual(before);

  await card.getByRole("tab", { name: "单项测试" }).click();
  await expect(card.getByRole("button", { name: "测试连通性" })).toHaveCount(0);
  const input = card.getByLabel("番号");
  const query = card.getByRole("button", { name: "查询指定媒体" });
  await input.fill("DEMO-101");
  await query.click();
  await expect(
    card.getByText("片库：LibreDMM", { exact: false }),
  ).toBeVisible();
  await input.fill("MISSING-101");
  await query.click();
  await expect(
    card.getByText("没有找到匹配的媒体", { exact: true }),
  ).toBeVisible();
  await card.getByRole("tab", { name: "设置" }).click();
  await services.selectOption({ label: "LibreDMM → javinfo 多片库" });
  await expect(card.getByText("JAVINFO_API_KEY")).toBeVisible();
  await expect(card.getByText(/补查可能计费/)).toBeVisible();
  await language.fill("ja");
  await expect(region).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 640 });
  await language.scrollIntoViewIfNeeded();
  await card.screenshot({
    path: testInfo.outputPath("libredmm-settings-narrow.png"),
  });
  await page.setViewportSize({ width: 1280, height: 800 });

  await card.getByRole("tab", { name: "单项测试" }).click();
  await card.getByRole("button", { name: "测试连通性" }).click();
  await expect(card.getByText(/连通性测试通过/)).toBeVisible();
  await input.fill("QUEUE-101");
  await query.click();
  await expect(card.getByText(/LibreDMM 仍在处理该番号/)).toBeVisible();
  await expect(card.getByText("尚未得到结果，未补查其他片库")).toBeVisible();
  await card.screenshot({
    path: testInfo.outputPath("libredmm-pending-desktop.png"),
  });
  const afterChecks = await state(page);
  expect(afterChecks.calls).toEqual([
    ...before.calls,
    { libredmm: "DEMO-101" },
    { libredmm: "MISSING-101" },
    { probe: "profile" },
    { libredmm: "QUEUE-101" },
  ]);
  await card.getByRole("tab", { name: "设置" }).click();
  await card.getByRole("button", { name: "保存", exact: true }).click();
  await expect(card).toHaveCount(0);
  const row = page.getByRole("listitem", { name: /libredmm-test/ });
  await expect(row).toContainText("LibreDMM station test");
  await row.getByRole("button", { name: "编辑", exact: true }).click();
  const edit = page.getByRole("dialog", {
    name: "编辑元数据策略 · LibreDMM station test",
  });
  const savedLanguage = edit.getByLabel("语言", { exact: true });
  const savedRegion = edit.getByLabel("地区", { exact: true });
  await expect(savedLanguage).toHaveValue("ja");
  await expect(savedRegion).toHaveCount(0);
  await savedLanguage.scrollIntoViewIfNeeded();
  await edit.screenshot({
    path: testInfo.outputPath("libredmm-backup-settings-desktop.png"),
  });
  const savedService = edit.getByLabel("元数据服务", { exact: true });
  await savedService.selectOption("libredmm");
  await expect(savedLanguage).toHaveCount(0);
  await expect(savedRegion).toHaveCount(0);
  await savedService.selectOption("tmdb");
  await expect(savedLanguage).toHaveValue("ja");
  await expect(savedRegion).toHaveValue("CN");
  expect(await state(page)).toEqual(afterChecks);
});
