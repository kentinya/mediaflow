import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";

const FIRST = "DEMO-101.1080p.mkv";
const SECOND = "DEMO-102.1080p.mkv";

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

test("Files organizes exact catalog numbers and corrects just the unmatched sibling", async ({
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
  await overview.getByRole("button", { name: `查看 ${SECOND}` }).click();
  const catalog = card.getByLabel("番号");
  await catalog.fill("demo103");
  await card.getByLabel("年份（可留空）").fill("");
  await card.getByRole("button", { name: "搜索元数据" }).click();
  const candidate = card.getByRole("radio", { name: /Synthetic DEMO-103/ });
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
  expect(await state(page)).toEqual({
    calls: ["DEMO-101", "DEMO-102", "DEMO-103"].map((q) => ({
      q,
      providers: "fanza",
    })),
    sources: [FIRST, SECOND],
    targets: [],
  });

  await page.setViewportSize({ width: 1280, height: 800 });
  await card.getByRole("button", { name: /整批复核/ }).click();
  const targets = card.getByRole("region", { name: "来源与目标" });
  await expect(targets).toContainText("DEMO-101/DEMO-101.mkv");
  await expect(targets).toContainText("DEMO-103/DEMO-103.mkv");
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
    calls: ["DEMO-101", "DEMO-102", "DEMO-103"].map((q) => ({
      q,
      providers: "fanza",
    })),
    sources: [],
    targets: ["DEMO-101", "DEMO-103"],
  });
});

test("Rules publishes a javinfo policy without a lookup and tests its two diagnostics explicitly", async ({
  page,
}) => {
  const before = await state(page);
  await page.goto("/rules?section=metadataPolicies");
  await submitSignIn(page, accountForToken("harness-admin-token"));
  await page.getByRole("button", { name: "添加元数据策略" }).click();
  const card = page.getByRole("dialog", { name: "添加元数据策略" });
  await card.getByLabel(/^ID/).fill("catalog-rules-test");
  await card.getByLabel(/^名称/).fill("Catalog provider setup");
  await card.getByLabel("元数据服务", { exact: true }).selectOption("javinfo");
  await card.getByLabel("查询类型", { exact: true }).selectOption("movie");
  await expect(card.getByText("JAVINFO_API_KEY")).toBeVisible();
  await expect(
    card.getByText(/按番号查询 FANZA.*成功查询可能消耗账户余额/),
  ).toBeVisible();
  expect(await state(page)).toEqual(before);

  await card.getByRole("tab", { name: "单项测试" }).click();
  await card.getByRole("button", { name: "测试连通性" }).click();
  await expect(card.getByText(/连通性测试通过/)).toBeVisible();
  await card.getByLabel("番号").fill("DEMO-101");
  await card.getByLabel("年份（可选）").fill("2021");
  await card.getByRole("button", { name: "查询指定媒体" }).click();
  await expect(card.getByText(/Synthetic DEMO-101/)).toBeVisible();
  const calls = await state(page);
  expect(calls.calls).toEqual([
    ...before.calls,
    { probe: "profile" },
    { q: "DEMO-101", providers: "fanza" },
  ]);

  await card.getByRole("tab", { name: "设置" }).click();
  await card.getByRole("button", { name: "保存", exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(
    page.getByRole("listitem", { name: /catalog-rules-test/ }),
  ).toContainText("Catalog provider setup");
  expect(await state(page)).toEqual(calls);
});
