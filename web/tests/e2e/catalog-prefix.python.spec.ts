import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";

const files = [
  ["DEMO-101.1080p.mkv", "DEMO-101", "JAV/DEMO/DEMO-101.mkv"],
  ["DEMO-103.1080p.mkv", "DEMO-103", "JAV/DEMO/DEMO-103.mkv"],
  [
    "FC2-PPV-1234567.1080p.mkv",
    "FC2-PPV-1234567",
    "JAV/FC2/FC2-PPV-1234567.mkv",
  ],
] as const;

async function catalogState(page: Page): Promise<{
  calls: unknown[];
  sources: string[];
  targets: string[];
}> {
  const response = await page.request.get("/__harness__/catalog-state");
  expect(response.ok()).toBe(true);
  return await response.json();
}

test("Rules groups recognized catalog numbers in the exact Files plan and keeps analysis read-only", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const initial = {
    calls: [],
    sources: files.map(([source]) => source),
    targets: [],
  };
  const editCatalogPolicy = () =>
    page
      .getByRole("listitem")
      .filter({ has: page.locator('code[title="ID catalog"]') })
      .getByRole("button", { name: "编辑", exact: true })
      .click();

  await page.goto("/rules?section=classificationPolicies");
  await submitSignIn(page, accountForToken("harness-admin-token"));
  await editCatalogPolicy();
  const classification = page.getByRole("dialog", {
    name: "编辑分类规则 · Catalog classification",
  });
  const editRule = classification.getByRole("button", { name: "编辑规则 1" });
  const verifyLegacy = async (closeWith: "应用" | "取消") => {
    const legacyRow = classification.getByRole("row", { name: /Legacy group/ });
    await expect(
      legacyRow.getByRole("cell", { name: "84", exact: true }),
    ).toBeVisible();
    await expect(legacyRow).toContainText("已停用");
    await expect(legacyRow).toContainText("按番号归档");
    await expect(legacyRow).toContainText("Documentary");
    await legacyRow.getByRole("button", { name: "编辑规则 2" }).click();
    const legacy = classification.getByRole("group", { name: "规则编辑 2" });
    const grouped = legacy.getByRole("radio", { name: "按番号归档" });
    await expect(grouped).toBeChecked();
    await expect(legacy.getByLabel("上级目录")).toHaveValue("Legacy ");
    await expect(
      legacy.getByRole("checkbox", { name: "启用此规则" }),
    ).not.toBeChecked();
    await expect(legacy.getByLabel("优先级")).toHaveValue("84");
    await legacy.getByText("附加条件").click();
    await expect(
      legacy.getByRole("checkbox", { name: "电影", exact: true }),
    ).toBeChecked();
    await expect(
      legacy.getByRole("checkbox", { name: "纪录片", exact: true }),
    ).toBeChecked();
    if (closeWith === "应用") {
      await legacy.getByRole("radio", { name: "固定目录" }).check();
      await expect(legacy.getByLabel("相对路径")).toHaveValue("Legacy ");
      await grouped.check();
      await expect(legacy.getByLabel("上级目录")).toHaveValue("Legacy ");
      await expect(
        legacy.getByRole("checkbox", { name: "纪录片", exact: true }),
      ).toBeChecked();
    }
    await legacy.getByRole("button", { name: closeWith, exact: true }).click();
  };
  await verifyLegacy("应用");
  // The Add form is the same editor; do not publish the fixture rule yet.
  await classification
    .getByRole("button", { name: "添加规则", exact: true })
    .click();
  const add = classification.getByRole("dialog", { name: "添加规则" });
  await expect(add.getByRole("radio", { name: "固定目录" })).toBeChecked();
  await add.getByRole("radio", { name: "按番号归档" }).check();
  const addPath = add.getByLabel("上级目录");
  const addPreview = add.getByRole("region", { name: "归档预览" });
  await expect(addPath).toHaveValue("");
  await expect(addPreview.locator("code").nth(0)).toHaveText("ABC/");
  await expect(addPreview.locator("code").nth(1)).toHaveText("FC2/");
  await add.screenshot({
    path: testInfo.outputPath("classification-add-desktop.png"),
  });
  await addPath.fill("../outside");
  await expect(addPreview).toContainText("填写有效目录后显示示例");
  await expect(addPreview.locator("code")).toHaveCount(0);
  await addPath.fill("");
  // Keep the new rule disabled so the exact Files plan continues using the first rule.
  await add.getByRole("checkbox", { name: "启用此规则" }).uncheck();
  await add.getByRole("button", { name: "添加", exact: true }).click();
  await expect(add).toHaveCount(0);
  await expect(
    classification.getByRole("row", { name: /规则 3/ }),
  ).toContainText("按番号归档");

  await editRule.click();
  const rule = classification.getByRole("group", { name: "规则编辑 1" });
  const grouping = rule.getByRole("radio", { name: "按番号归档" });
  await expect(rule.getByRole("radio", { name: "固定目录" })).toBeChecked();
  await grouping.check();
  const preview = rule.getByRole("region", { name: "归档预览" });
  await expect(preview.locator("code").nth(0)).toHaveText("JAV/ABC/");
  await expect(preview.locator("code").nth(1)).toHaveText("JAV/FC2/");
  await expect(rule.getByText("相同番号前缀放进同一个目录")).toBeVisible();
  await expect(rule.getByText("自动匹配")).toBeVisible();
  await expect(rule.getByText("（可选）")).toBeVisible();
  await rule
    .getByRole("group", { name: "归档方式" })
    .evaluate((element) =>
      element.scrollIntoView({ block: "start", behavior: "instant" }),
    );
  await classification.screenshot({
    path: testInfo.outputPath("classification-desktop.png"),
  });
  await page.setViewportSize({ width: 390, height: 640 });
  await rule
    .getByRole("group", { name: "归档方式" })
    .evaluate((element) =>
      element.scrollIntoView({ block: "start", behavior: "instant" }),
    );
  await classification.screenshot({
    path: testInfo.outputPath("classification-narrow.png"),
  });
  await page.setViewportSize({ width: 1280, height: 800 });

  await rule.getByRole("button", { name: "应用", exact: true }).click();
  await expect(
    classification.getByText("JAV/番号前缀", { exact: true }),
  ).toBeVisible();
  await classification.getByRole("tab", { name: "单项测试" }).click();
  const sample = classification.getByLabel("测试样本番号");
  const runTest = classification.getByRole("button", {
    name: "测试该分类规则",
  });
  await sample.fill("ABC-123");
  await runTest.click();
  await expect(
    classification.getByText("JAV/ABC", { exact: true }).first(),
  ).toBeVisible();
  await sample.fill("../ABC-123");
  await runTest.click();
  await expect(
    classification.getByText(/没有.*番号|番号.*分类/).first(),
  ).toBeVisible();
  expect(await catalogState(page)).toEqual(initial);

  await classification.getByRole("tab", { name: "设置" }).click();
  await classification
    .getByRole("button", { name: "保存", exact: true })
    .click();
  await expect(classification).toHaveCount(0);
  await editCatalogPolicy();
  await editRule.click();
  await expect(grouping).toBeChecked();
  await expect(rule.getByLabel("上级目录")).toHaveValue("JAV");
  await rule.getByRole("button", { name: "取消", exact: true }).click();
  await verifyLegacy("取消");
  await classification.getByRole("button", { name: "编辑规则 3" }).click();
  const added = classification.getByRole("group", { name: "规则编辑 3" });
  await expect(added.getByRole("radio", { name: "按番号归档" })).toBeChecked();
  await expect(added.getByLabel("上级目录")).toHaveValue("");
  await expect(
    added.getByRole("checkbox", { name: "启用此规则" }),
  ).not.toBeChecked();

  await page.goto("/rules?section=namingPolicies");
  await editCatalogPolicy();
  const naming = page.getByRole("dialog", {
    name: "编辑命名规则 · Catalog naming",
  });
  const movieDirectory = naming.getByRole("checkbox", {
    name: "为每部电影创建子目录",
  });
  const namingMode = naming.getByLabel("应用方式", { exact: true });
  const directoryTemplate = naming.getByLabel(/电影目录模板/);
  const movieFilename = naming.getByLabel(/电影文件名模板/);
  const seriesDirectory = naming.getByLabel(/剧集目录模板/);
  await expect(movieDirectory).toBeChecked();
  await expect(seriesDirectory).toHaveCount(0);
  await namingMode.selectOption("tv");
  await expect(movieFilename).toHaveCount(0);
  await expect(seriesDirectory).toBeVisible();
  await page.setViewportSize({ width: 390, height: 640 });
  await seriesDirectory.scrollIntoViewIfNeeded();
  await naming.screenshot({
    path: testInfo.outputPath("naming-tv-narrow.png"),
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await namingMode.selectOption("auto");
  await expect(seriesDirectory).toBeVisible();
  await expect(directoryTemplate).toHaveValue("{provider_id}");
  await namingMode.selectOption("movie");
  await movieDirectory.uncheck();
  await expect(directoryTemplate).toHaveCount(0);
  await expect(movieFilename).toHaveValue("{provider_id}.{ext}");
  await movieFilename.scrollIntoViewIfNeeded();
  await naming.screenshot({
    path: testInfo.outputPath("naming-movie-no-directory-desktop.png"),
  });
  await naming.getByRole("button", { name: "保存", exact: true }).click();
  await expect(naming).toHaveCount(0);
  await editCatalogPolicy();
  await expect(movieDirectory).not.toBeChecked();
  await expect(directoryTemplate).toHaveCount(0);
  await movieDirectory.check();
  await expect(directoryTemplate).toHaveValue("{provider_id}");
  await movieDirectory.uncheck();

  expect(
    (await page.request.post("/__harness__/register-manual-worker")).ok(),
  ).toBe(true);
  await page.goto("/resourcelib/files?resourceLibraryId=source");
  await page.getByRole("button", { name: "Catalog", exact: true }).click();
  for (const [source] of files) {
    await page.getByRole("checkbox", { name: `选择 ${source}` }).check();
  }
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const discovery = new URL(page.url()).searchParams.get("organizeDiscovery")!;
  await expect
    .poll(async () => {
      const response = await page.request.post(
        `/__harness__/run-discovery-worker?discoveryId=${encodeURIComponent(discovery)}`,
      );
      expect(response.ok()).toBe(true);
      const { advanced, previewId } = await response.json();
      return Boolean(advanced && previewId);
    })
    .toBe(true);

  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await card.getByRole("button", { name: /整批复核/ }).click();
  const destinations = card.getByRole("region", { name: "来源与目标" });
  for (const [, , path] of files)
    await expect(destinations).toContainText(path);
  const reviewState = await catalogState(page);
  expect(reviewState).toMatchObject({ sources: initial.sources, targets: [] });
  await card.screenshot({
    path: testInfo.outputPath("batch-summary-desktop.png"),
  });

  await card.getByRole("button", { name: "确认整理 3 项" }).click();
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  await expect
    .poll(async () => {
      expect(
        (await page.request.post("/__harness__/run-manual-worker")).ok(),
      ).toBe(true);
      return await catalogState(page);
    })
    .toEqual({
      calls: reviewState.calls,
      sources: [],
      targets: files.map(([, id]) => id),
    });
});
