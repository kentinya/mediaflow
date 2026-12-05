import { expect, test, type Locator, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";

/**
 * Real-Python browser proof for the revised organizing-rules experience
 * (PATCH-20261130-1).
 *
 * Runs against `playwright.python.automation.config.ts`, which serves the built
 * Web artifact through the production `MediaFlowApi` over one temporary SQLite
 * runtime database and the checked example Active configuration. There is no
 * production media, credential or external Provider involved.
 *
 * Proven journey: the overview carries the real count summary and the same
 * searchable type-binding inventory; the seven inventories keep their typed
 * fields; RecognitionType redirects its single-test position to the complete
 * published-Active check; MetadataPolicy offers two independent diagnostics
 * that perform no Provider call until explicitly triggered; naming templates
 * highlight placeholders inside the real editor; and the classification
 * internal editor adds the eight templates through its smaller sub-dialog,
 * keeps inline editing next to the row and browses real directory roots without
 * creating anything.
 */

const ADMIN_TOKEN = "harness-admin-token";

async function connectOn(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  await expect(
    page.getByRole("heading", { name: "整理规则", exact: true }),
  ).toBeVisible();
}

function recordApiCalls(
  page: Page,
): { readonly method: string; readonly path: string }[] {
  const calls: { method: string; path: string }[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) {
      calls.push({ method: request.method(), path: url.pathname });
    }
  });
  return calls;
}

async function discardOpenCard(page: Page): Promise<void> {
  await page.getByRole("button", { name: "关闭规则表单" }).click();
  const confirmation = page.getByRole("alertdialog", {
    name: "放弃未保存的修改？",
  });
  if (await confirmation.count()) {
    await confirmation
      .getByRole("button", { name: "放弃并关闭", exact: true })
      .click();
  }
}

test.describe("Rules workspace experience (real Python)", () => {
  test("overview counts and the searchable type-binding list share the real Active", async ({
    page,
  }) => {
    await connectOn(page, "/rules");
    await expect(
      page.getByRole("heading", { name: "数量概况", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "数量概况" })).toBeVisible();
    // The real example Active publishes three type bindings.
    await expect(page.getByRole("row", { name: /type-A/ })).toBeVisible();
    await expect(page.getByRole("row", { name: /type-C/ })).toBeVisible();
    await expect(
      page.getByRole("columnheader", { name: "名称 / ID" }),
    ).toBeVisible();
    await expect(page.locator(".mf-rules-identity").first()).toContainText(
      " / ",
    );
    await expect(page.getByRole("heading", { name: "配置缺口" })).toHaveCount(
      0,
    );
    // No routine manual refresh control remains.
    await expect(page.getByRole("button", { name: /^刷新/ })).toHaveCount(0);

    const search = page.getByRole("searchbox", { name: "搜索名称、ID 或摘要" });
    await search.fill("type-C");
    await expect(page.getByRole("row", { name: /type-C/ })).toBeVisible();
    await expect(page.getByRole("row", { name: /type-A/ })).toHaveCount(0);
    await search.fill("");
    await expect(page.getByRole("row", { name: /type-A/ })).toBeVisible();

    // The old binding Add is the same merged page: opening it keeps the real
    // count summary and the filtered binding list behind the card.
    await search.fill("type-C");
    await page.getByRole("button", { name: "添加类型策略" }).click();
    const bindingDialog = page.getByRole("dialog", { name: "添加类型策略" });
    await expect(
      page.getByRole("heading", { name: "数量概况", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "数量概况" })).toBeVisible();
    await expect(
      page.getByRole("searchbox", { name: "搜索名称、ID 或摘要" }),
    ).toHaveValue("type-C");
    await bindingDialog.getByRole("button", { name: "关闭规则表单" }).click();
    await expect(bindingDialog).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "数量概况", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("searchbox", { name: "搜索名称、ID 或摘要" }),
    ).toHaveValue("type-C");
    await search.fill("");
  });

  test("name, slash and ID stay in one complete identity cell at every viewport", async ({
    page,
  }) => {
    await connectOn(page, "/rules");
    const families = [
      "",
      "?section=recognitionTypes",
      "?section=recognitionRules",
      "?section=metadataPolicies",
      "?section=namingPolicies",
      "?section=classificationPolicies",
      "?section=organizePolicies",
    ];
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 520 },
      { width: 390, height: 300 },
    ]) {
      await page.setViewportSize(viewport);
      for (const search of families) {
        await page.goto(`/rules${search}`);
        await expect(
          page.getByRole("heading", { name: "整理规则", exact: true }),
        ).toBeVisible();
        const identity = page.locator(".mf-rules-identity").first();
        await expect(identity).toContainText(" / ");
        const facts = await identity.evaluate((element) => {
          const name = element.querySelector("strong");
          const id = element.querySelector("code");
          const cell = element.closest("td");
          return {
            name: name?.textContent?.trim() ?? "",
            id: id?.textContent?.trim() ?? "",
            cellText: cell?.textContent?.trim() ?? "",
            sameCell: cell !== null && cell.contains(element),
          };
        });
        expect(facts.name.length).toBeGreaterThan(0);
        expect(facts.id.length).toBeGreaterThan(0);
        expect(facts.sameCell).toBe(true);
        expect(facts.cellText).toContain(facts.name);
        expect(facts.cellText).toContain(facts.id);
        // The fixed table can be scrolled horizontally instead of hiding the
        // identity behind a clipped column.
        const frame = page.locator(".mf-rules-table-wrap").first();
        expect(await frame.evaluate((element) => element.scrollWidth > 0)).toBe(
          true,
        );
      }
    }
  });

  test("organize policies keep keyword-only filtering and four aligned columns", async ({
    page,
  }) => {
    await connectOn(page, "/rules?section=recognitionRules");
    // A state choice made in an enableable family must not carry over and hide
    // the real OrganizePolicy inventory.
    await page
      .getByRole("combobox", { name: "筛选状态" })
      .selectOption("disabled");
    const nav = page.getByRole("navigation", { name: "规则分类" });
    await nav.getByRole("button", { name: "整理策略" }).click();
    await expect(
      page.getByRole("heading", { name: "整理策略", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("combobox", { name: "筛选状态" })).toHaveCount(
      0,
    );
    const organizeRow = page
      .getByRole("row")
      .filter({ has: page.locator('code[title="ID A"]') });
    await expect(organizeRow).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "状态" })).toHaveCount(
      0,
    );

    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 520 },
      { width: 390, height: 300 },
    ]) {
      await page.setViewportSize(viewport);
      const headers = page.locator(".mf-rules-table thead th");
      await expect(headers).toHaveCount(4);
      await expect(headers.nth(0)).toHaveText("名称 / ID");
      await expect(headers.nth(1)).toHaveText("摘要");
      await expect(headers.nth(2)).toHaveText("引用影响");
      await expect(headers.nth(3)).toHaveText("操作");
      const firstRowCells = page
        .locator(".mf-rules-table tbody tr")
        .first()
        .locator("td");
      await expect(firstRowCells).toHaveCount(4);
      const headerXs = await headers.evaluateAll((elements) =>
        elements.map((element) =>
          Math.round(element.getBoundingClientRect().x),
        ),
      );
      const cellXs = await firstRowCells.evaluateAll((elements) =>
        elements.map((element) =>
          Math.round(element.getBoundingClientRect().x),
        ),
      );
      expect(cellXs).toEqual(headerXs);
    }

    const search = page.getByRole("searchbox", {
      name: "搜索名称、ID 或摘要",
    });
    await search.fill("no-such-organize-policy");
    await expect(
      page.getByRole("heading", { name: "没有匹配结果" }),
    ).toBeVisible();
    await expect(page.getByText("调整搜索词。")).toBeVisible();
    await search.fill("");
    await expect(organizeRow).toBeVisible();

    await nav.getByRole("button", { name: "识别规则" }).click();
    await expect(
      page.getByRole("heading", { name: "识别规则", exact: true }),
    ).toBeVisible();
    const restoredFilter = page.getByRole("combobox", { name: "筛选状态" });
    await expect(restoredFilter).toBeVisible();
    await restoredFilter.selectOption("all");
    await expect(
      page.getByRole("columnheader", { name: "状态" }),
    ).toBeVisible();
  });

  test("the disable card preserves narrow-list context and reads back the published state", async ({
    page,
  }) => {
    const calls = recordApiCalls(page);
    await connectOn(page, "/rules?section=recognitionTypes");
    await page.getByRole("button", { name: "添加识别类型" }).click();
    const addCard = page.getByRole("dialog", { name: "添加识别类型" });
    await addCard.getByLabel(/^ID/).fill("patch-disable-probe");
    await addCard.getByLabel(/^名称/).fill("待停用证明类型");
    await addCard.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.getByText(/已发布为新的 Active|新的 Active 已发布/).first(),
    ).toBeVisible();

    const search = page.getByRole("searchbox", {
      name: "搜索名称、ID 或摘要",
    });
    await search.fill("patch-disable-probe");
    const stateFilter = page.getByRole("combobox", { name: "筛选状态" });
    await stateFilter.selectOption("enabled");
    const row = page.getByRole("row", { name: /patch-disable-probe/ });
    await expect(row).toBeVisible();
    await expect(row.getByText("已启用", { exact: true })).toBeVisible();
    calls.length = 0;

    await page.setViewportSize({ width: 390, height: 300 });
    const disable = row.getByRole("button", { name: "停用", exact: true });
    await disable.click();
    let card = page.getByRole("dialog", { name: "停用识别类型" });
    await expect(card).toBeVisible();
    await expect(card).toContainText("待停用证明类型 · patch-disable-probe");
    await expect(card).toContainText(
      "确认后会发布将该对象标记为已停用的新 Active",
    );
    const cancel = card.getByRole("button", { name: "取消", exact: true });
    const confirm = card.getByRole("button", {
      name: "确认停用",
      exact: true,
    });
    await expect(cancel).toBeInViewport();
    await expect(confirm).toBeInViewport();
    await cancel.click();
    await expect(card).toHaveCount(0);
    await expect(disable).toBeFocused();
    await expect(search).toHaveValue("patch-disable-probe");
    await expect(stateFilter).toHaveValue("enabled");
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);

    await disable.click();
    card = page.getByRole("dialog", { name: "停用识别类型" });
    await card.getByRole("button", { name: "确认停用", exact: true }).click();
    await expect(
      page.getByText(
        /识别类型 patch-disable-probe 已停用,新的 Active 已发布。/,
      ),
    ).toBeVisible();
    await expect(card).toHaveCount(0);
    await expect(row).toHaveCount(0);
    await expect(search).toHaveValue("patch-disable-probe");
    await expect(stateFilter).toHaveValue("enabled");
    await expect(search).toBeFocused();
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" && call.path.endsWith("/state/disable"),
      ),
    ).toHaveLength(1);

    await stateFilter.selectOption("disabled");
    await expect(row).toBeVisible();
    await expect(row.getByText("已停用", { exact: true })).toBeVisible();
    await expect(search).toHaveValue("patch-disable-probe");
  });

  test("a real disable validation refusal names its dependency and preserves recovery after readback", async ({
    page,
  }) => {
    const calls = recordApiCalls(page);
    await connectOn(page, "/rules?section=recognitionTypes");
    const row = page.getByRole("row").filter({
      has: page.locator('code[title="ID C"]'),
    });
    await expect(row.getByText("已启用", { exact: true })).toBeVisible();
    await row.getByRole("button", { name: "停用", exact: true }).click();
    const card = page.getByRole("dialog", { name: "停用识别类型" });
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/recognitionTypes/C/state/disable"),
    );
    await card.getByRole("button", { name: "确认停用", exact: true }).click();
    const response = await responsePromise;
    expect(response.status()).toBe(422);
    expect((await response.json()).error.code).toBe("rules_validation_failed");
    await expect(card.getByRole("alert")).toContainText(
      "完整配置校验未通过，服务端拒绝停用；当前 Active 保持不变。",
    );
    const dependency = card.getByRole("link", { name: /special-library/ });
    await expect(dependency).toContainText("整理规则 → 识别规则");
    await expect(dependency).toContainText("Special resource library");
    await expect(dependency).toHaveAttribute(
      "href",
      "/rules/edit/recognitionRules/special-library",
    );
    await expect(
      card.getByText(/编辑该识别规则，将输出类型改为另一个已启用的识别类型/),
    ).toBeVisible();
    await expect(card.getByText(/停用该依赖/)).toHaveCount(0);

    await card
      .getByRole("button", { name: "读取当前清单核对结果", exact: true })
      .click();
    await expect(card.getByRole("alert")).toContainText("当前仍为已启用");
    await expect(card.getByRole("alert")).toContainText(
      "完整配置校验未通过，服务端拒绝停用",
    );
    await expect(dependency).toBeVisible();
    await expect(row.getByText("已启用", { exact: true })).toBeVisible();
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" && call.path.endsWith("/state/disable"),
      ),
    ).toHaveLength(1);

    await dependency.click();
    const editCard = page.getByRole("dialog", {
      name: "编辑识别规则 · Special resource library",
    });
    await expect(editCard).toBeVisible();
    const output = editCard.getByLabel("识别类型", { exact: true });
    await expect(output).toHaveValue("C");
    await output.selectOption("A");
    await expect(
      editCard.getByRole("checkbox", { name: /启用/ }),
    ).toBeChecked();
    const editResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().endsWith("/recognitionRules/special-library"),
    );
    await editCard.getByRole("button", { name: "保存", exact: true }).click();
    const editResponse = await editResponsePromise;
    expect(editResponse.status()).toBe(200);
    await expect(editCard).toHaveCount(0);
    const ruleRow = page.getByRole("row").filter({
      has: page.locator('code[title="ID special-library"]'),
    });
    await expect(ruleRow.getByText("已启用", { exact: true })).toBeVisible();

    await page
      .getByRole("navigation", { name: "规则分类" })
      .getByRole("button", { name: "识别类型" })
      .click();
    await expect(row.getByText("已启用", { exact: true })).toBeVisible();
    await row.getByRole("button", { name: "停用", exact: true }).click();
    const nextCard = page.getByRole("dialog", { name: "停用识别类型" });
    const nextResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/recognitionTypes/C/state/disable"),
    );
    await nextCard
      .getByRole("button", { name: "确认停用", exact: true })
      .click();
    const nextResponse = await nextResponsePromise;
    expect(nextResponse.status()).toBe(422);
    await expect(nextCard.getByRole("alert")).toContainText(
      "完整配置校验未通过，服务端拒绝停用；当前 Active 保持不变。",
    );
    await expect(nextCard.getByRole("link", { name: /type-C/ })).toBeVisible();
    await expect(
      nextCard.getByRole("link", { name: /special-library/ }),
    ).toHaveCount(0);
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" && call.path.endsWith("/state/disable"),
      ),
    ).toHaveLength(2);
  });

  test("an unknown disable resumes reconciliation after close and reopen without a second publication", async ({
    page,
  }) => {
    const calls = recordApiCalls(page);
    await connectOn(page, "/rules?section=recognitionTypes");
    await page.getByRole("button", { name: "添加识别类型" }).click();
    const addCard = page.getByRole("dialog", { name: "添加识别类型" });
    await addCard.getByLabel(/^ID/).fill("patch-disable-unknown");
    await addCard.getByLabel(/^名称/).fill("待核对停用类型");
    await addCard.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.getByText(/已发布为新的 Active|新的 Active 已发布/).first(),
    ).toBeVisible();
    const row = page.getByRole("row", { name: /patch-disable-unknown/ });
    await expect(row.getByText("已启用", { exact: true })).toBeVisible();

    const upstreamStatuses: number[] = [];
    await page.route(
      "**/api/operations/rules/objects/recognitionTypes/patch-disable-unknown/state/disable",
      async (route) => {
        const response = await route.fetch();
        upstreamStatuses.push(response.status());
        await route.abort("failed");
      },
    );
    const entry = row.getByRole("button", { name: "停用", exact: true });
    await entry.click();
    let card = page.getByRole("dialog", { name: "停用识别类型" });
    await card.getByRole("button", { name: "确认停用", exact: true }).click();
    await expect(card.getByRole("alert")).toContainText("停用结果未确认");
    await card.getByRole("button", { name: "取消", exact: true }).click();
    await expect(card).toHaveCount(0);
    await expect(entry).toBeFocused();

    await entry.click();
    card = page.getByRole("dialog", { name: "停用识别类型" });
    await expect(card.getByRole("alert")).toContainText("停用结果未确认");
    await expect(
      card.getByRole("button", { name: "确认停用", exact: true }),
    ).toHaveCount(0);
    await card
      .getByRole("button", { name: "读取当前清单核对结果", exact: true })
      .click();
    await expect(card).toHaveCount(0);
    await expect(
      page.getByText(
        /核对当前清单：识别类型 patch-disable-unknown 当前为已停用，无需再次提交停用。/,
      ),
    ).toBeVisible();
    await expect(row.getByText("已停用", { exact: true })).toBeVisible();
    expect(upstreamStatuses).toEqual([200]);
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" && call.path.endsWith("/state/disable"),
      ),
    ).toHaveLength(1);
  });

  test("the shared removal card reads impact, cancels to its row and publishes a removal", async ({
    page,
  }) => {
    await connectOn(page, "/rules?section=recognitionTypes");
    await page.getByRole("button", { name: "添加识别类型" }).click();
    const addCard = page.getByRole("dialog", { name: "添加识别类型" });
    await addCard.getByLabel(/^ID/).fill("patch-remove-probe");
    await addCard.getByLabel(/^名称/).fill("待移除证明类型");
    await addCard.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.getByText(/已发布为新的 Active|新的 Active 已发布/).first(),
    ).toBeVisible();
    const row = page.getByRole("row", { name: /patch-remove-probe/ });
    await expect(row).toBeVisible();

    await page.setViewportSize({ width: 390, height: 300 });
    const remove = row.getByRole("button", { name: "移除" });
    await remove.click();
    const card = page.getByRole("dialog", { name: "移除识别类型" });
    await expect(card).toBeVisible();
    await expect(card).toContainText("待移除证明类型 · patch-remove-probe");
    await expect(card.getByText(/当前没有任何引用/)).toBeVisible();
    const confirm = card.getByRole("button", { name: "确认移除" });
    await expect(confirm).toBeVisible();
    await expect(card.getByRole("button", { name: "取消" })).toBeVisible();
    await card.getByRole("button", { name: "取消" }).click();
    await expect(card).toHaveCount(0);
    await expect(remove).toBeFocused();

    await remove.click();
    const reopened = page.getByRole("dialog", {
      name: "移除识别类型",
    });
    await reopened.getByRole("button", { name: "确认移除" }).click();
    await expect(page.getByText(/已移除,新的 Active 已发布/)).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "添加识别类型" }).first(),
    ).toBeFocused();
  });

  test("an unknown removal survives the automatic inventory update and verifies from the current Active", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 520 });
    const calls = recordApiCalls(page);
    await connectOn(page, "/rules?section=recognitionTypes");
    await page.getByRole("button", { name: "添加识别类型" }).click();
    const addCard = page.getByRole("dialog", { name: "添加识别类型" });
    await addCard.getByLabel(/^ID/).fill("patch-remove-verify");
    await addCard.getByLabel(/^名称/).fill("待核对移除类型");
    await addCard.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.getByText(/已发布为新的 Active|新的 Active 已发布/).first(),
    ).toBeVisible();

    const search = page.getByRole("searchbox", {
      name: "搜索名称、ID 或摘要",
    });
    await search.fill("patch-remove-verify");
    const row = page.getByRole("row", { name: /patch-remove-verify/ });
    await expect(row).toBeVisible();

    let deleteRequests = 0;
    let upstreamStatus = 0;
    await page.route(
      "**/api/operations/rules/objects/recognitionTypes/patch-remove-verify",
      async (route) => {
        if (route.request().method() !== "DELETE") {
          await route.continue();
          return;
        }
        deleteRequests += 1;
        // Let the real service publish the removal, then drop the response as
        // a browser-side transport failure would.
        const response = await route.fetch();
        upstreamStatus = response.status();
        await route.abort("failed");
      },
    );

    await row.getByRole("button", { name: "移除" }).click();
    const card = page.getByRole("dialog", { name: "移除识别类型" });
    await expect(card.getByText(/当前没有任何引用/)).toBeVisible();
    await card.getByRole("button", { name: "确认移除" }).click();
    await expect(card.getByText(/移除结果未确认/)).toBeVisible();
    await expect(
      card.getByRole("button", { name: "读取当前清单核对结果" }),
    ).toBeVisible();
    expect(deleteRequests).toBe(1);
    expect(upstreamStatus).toBe(200);

    // Wait for the page's own background inventory reread to observe the new
    // Active. The card must outlive that update and keep the durable-state
    // check, while the operator's search remains exactly as typed.
    await expect(page.getByText("没有匹配结果")).toBeVisible({
      timeout: 20_000,
    });
    await expect(card).toBeVisible();
    await expect(
      card.getByRole("button", { name: "读取当前清单核对结果" }),
    ).toBeVisible();
    await expect(search).toHaveValue("patch-remove-verify");
    await expect(page.getByText("当前 Active 配置没有发生变化")).toHaveCount(0);

    await card.getByRole("button", { name: "读取当前清单核对结果" }).click();
    await expect(card).toHaveCount(0);
    await expect(
      page.getByText(
        /核对当前清单：识别类型 patch-remove-verify 已不在当前 Active，移除已生效。/,
      ),
    ).toBeVisible();
    await expect(search).toHaveValue("patch-remove-verify");
    await expect(
      page.getByRole("button", { name: "添加识别类型" }).first(),
    ).toBeFocused();
    expect(deleteRequests).toBe(1);
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
  });

  test("recognition type sends its former single test to the complete published check", async ({
    page,
  }) => {
    const calls = recordApiCalls(page);
    await connectOn(page, "/rules?section=recognitionTypes");
    await expect(page.getByRole("row", { name: /Normal Movie/ })).toBeVisible();
    await page.getByRole("button", { name: "添加识别类型" }).click();
    const dialog = page.getByRole("dialog", { name: "添加识别类型" });
    await dialog.getByLabel(/^ID/).fill("harness-ui-type");
    await dialog.getByLabel(/^名称/).fill("界面证明类型");
    // Both tabs keep one measured hit area across the selection change.
    const settingsTab = dialog.getByRole("tab", { name: "设置" });
    const testTab = dialog.getByRole("tab", { name: "完整流程检查" });
    // Wait for the card entrance animation to settle before measuring.
    await expect
      .poll(async () => (await settingsTab.boundingBox())?.width)
      .toBe(128);
    const before = await settingsTab.boundingBox();
    const testBefore = await testTab.boundingBox();
    expect(before?.width).toBe(testBefore?.width);
    expect(before?.height).toBe(testBefore?.height);
    await testTab.click();
    const settingsAfter = await settingsTab.boundingBox();
    const testAfter = await testTab.boundingBox();
    expect(settingsAfter?.width).toBe(before?.width);
    expect(settingsAfter?.height).toBe(before?.height);
    expect(testAfter?.width).toBe(testBefore?.width);
    expect(testAfter?.height).toBe(testBefore?.height);
    await expect(
      dialog.getByRole("heading", { name: "检查已发布配置" }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "测试该识别类型" }),
    ).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: "刷新当前 Active" }),
    ).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: "运行完整流程检查" }),
    ).toHaveClass(/mf-button-primary/);
    // Entering the check reads the form authority only; the complete-flow
    // command runs only through its explicit button.
    await expect(dialog.getByLabel("完整流程来源资源库")).toBeVisible();
    expect(
      calls.filter((entry) => entry.path.endsWith("/complete-flow")),
    ).toHaveLength(0);
    expect(
      calls.filter(
        (entry) =>
          !entry.path.startsWith("/api/auth/") && entry.method !== "GET",
      ),
    ).toHaveLength(0);
    await discardOpenCard(page);
  });

  test("complete-flow sample controls stay inside their paired columns", async ({
    page,
  }) => {
    const longLibraryName =
      "跨存储连续剧与动画电影统一来源资源库 Long Resource Library Name For Narrow Layout 2026";
    await page.route(
      "**/api/operations/rules/form-authority",
      async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as {
          resourceLibraries?: { id?: string; name?: string }[];
        };
        body.resourceLibraries = (body.resourceLibraries ?? []).map(
          (library) =>
            library.id === "source"
              ? { ...library, name: longLibraryName }
              : library,
        );
        await route.fulfill({ response, json: body });
      },
    );
    const modes = [
      { key: "add", button: "添加识别类型" },
      { key: "edit", button: "编辑" },
      { key: "copy", button: "复制" },
    ] as const;
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 520 },
      { width: 390, height: 300 },
    ]) {
      await page.setViewportSize(viewport);
      for (const mode of modes) {
        await connectOn(page, "/rules?section=recognitionTypes");
        if (mode.key === "add") {
          await page
            .getByRole("button", { name: "添加识别类型", exact: true })
            .click();
        } else {
          const row = page
            .getByRole("row")
            .filter({
              has: page.getByRole("button", { name: "编辑", exact: true }),
            })
            .first();
          await row
            .getByRole("button", { name: mode.button, exact: true })
            .click();
        }
        const dialog = page.getByRole("dialog").last();
        await dialog
          .getByRole("tab", { name: "完整流程检查", exact: true })
          .click();
        const sample = dialog.locator(".mf-rules-complete-flow-inputs");
        const source = dialog.getByLabel("完整流程来源资源库", {
          exact: true,
        });
        await expect(source).toBeVisible();
        await expect(
          source.locator("option", { hasText: longLibraryName }),
        ).toHaveCount(1);
        const alternate = await source
          .locator("option")
          .evaluateAll((nodes) =>
            nodes
              .map((node) => (node as HTMLOptionElement).value)
              .find((value) => value !== "" && value !== "source"),
          );
        expect(alternate).toBeTruthy();
        await source.selectOption(alternate ?? "");
        await expect(source).toHaveValue(alternate ?? "");
        await source.selectOption("source");
        await expect(source).toHaveValue("source");
        await expect(source.locator("option:checked")).toContainText(
          longLibraryName,
        );

        const scroll = dialog.locator(".mf-rules-card-scroll");
        await expect
          .poll(async () =>
            scroll.evaluate(
              (element) => element.scrollWidth <= element.clientWidth + 1,
            ),
          )
          .toBe(true);
        expect(
          await sample.evaluate(
            (element) =>
              getComputedStyle(element)
                .gridTemplateColumns.split(" ")
                .filter(Boolean).length,
          ),
        ).toBe(2);
        const labels = sample.locator(":scope > label");
        expect(
          await labels.evaluateAll((nodes) =>
            nodes.map((node) => (node.firstChild?.textContent ?? "").trim()),
          ),
        ).toEqual([
          "来源资源库",
          "合成文件路径",
          "合成媒体名称",
          "年份",
          "媒体类型",
          "题材",
        ]);
        const boxes = await labels.evaluateAll((nodes) =>
          nodes.map((label) => {
            const control = label.querySelector("input, select");
            if (!(control instanceof HTMLElement))
              throw new Error("complete-flow sample label has no control");
            const labelBox = label.getBoundingClientRect();
            const controlBox = control.getBoundingClientRect();
            return {
              labelLeft: labelBox.left,
              labelRight: labelBox.right,
              labelWidth: labelBox.width,
              controlLeft: controlBox.left,
              controlRight: controlBox.right,
              controlWidth: controlBox.width,
            };
          }),
        );
        expect(boxes).toHaveLength(6);
        for (const box of boxes) {
          expect(box.controlLeft).toBeGreaterThanOrEqual(box.labelLeft - 0.5);
          expect(box.controlRight).toBeLessThanOrEqual(box.labelRight + 0.5);
          expect(box.controlWidth).toBeLessThanOrEqual(box.labelWidth + 0.5);
        }
        for (let index = 0; index < boxes.length; index += 2) {
          expect(boxes[index].labelRight).toBeLessThanOrEqual(
            boxes[index + 1].labelLeft + 0.5,
          );
        }

        await scroll.evaluate((element) =>
          element.scrollTo({ top: element.scrollHeight }),
        );
        await sample
          .getByLabel("完整流程合成身份题材", { exact: true })
          .selectOption("Animation");
        const run = dialog.getByRole("button", {
          name: "运行完整流程检查",
          exact: true,
        });
        await expect(run).toBeInViewport();
        await run.click();
        const result = dialog.locator(".mf-rules-complete-flow-result");
        await expect(result).toBeVisible();
        await expect(
          result.getByText("Movies/Animation", { exact: true }),
        ).toBeVisible();
        await expect(result.getByText("离线合成身份(未验证)")).toBeVisible();
        await discardOpenCard(page);
        await expect(
          page.getByRole("heading", { name: "整理规则", exact: true }),
        ).toBeVisible();
      }
    }
  });

  test("a failed first complete-flow read retries in the card and keeps the draft", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 300 });
    const calls = recordApiCalls(page);
    const completeFlowBodies: Record<string, unknown>[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/complete-flow"))
        completeFlowBodies.push(
          JSON.parse(request.postData() ?? "{}") as Record<string, unknown>,
        );
    });
    let failNextAuthority = false;
    await page.route(
      "**/api/operations/rules/form-authority",
      async (route) => {
        if (failNextAuthority) {
          failNextAuthority = false;
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "service_unavailable" } }),
          });
          return;
        }
        await route.continue();
      },
    );
    await connectOn(page, "/rules?section=recognitionTypes");
    await page.getByRole("button", { name: "添加识别类型" }).click();
    const dialog = page.getByRole("dialog", { name: "添加识别类型" });
    await dialog.getByLabel(/^ID/).fill("harness-flow-draft");
    await dialog.getByLabel(/^名称/).fill("完整流程草稿");
    failNextAuthority = true;
    await dialog
      .getByRole("tab", { name: "完整流程检查", exact: true })
      .click();
    await expect(dialog.getByText(/当前 Active 读取失败/)).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "运行完整流程检查" }),
    ).toHaveCount(0);
    const retry = dialog.getByRole("button", {
      name: "重新读取当前 Active",
    });
    await expect(retry).toBeVisible();
    const authorityResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/form-authority") && response.status() === 200,
    );
    await retry.click();
    const active = (
      (await (await authorityResponse).json()) as {
        active: {
          revisionId: string;
          version: number;
          revisionSequence?: number;
        };
      }
    ).active;
    await expect(dialog.getByLabel("完整流程合成路径")).toBeVisible();
    await expect(retry).toHaveCount(0);
    await dialog.getByRole("tab", { name: "设置", exact: true }).click();
    await expect(dialog.getByLabel(/^ID/)).toHaveValue("harness-flow-draft");
    await expect(dialog.getByLabel(/^名称/)).toHaveValue("完整流程草稿");
    await dialog
      .getByRole("tab", { name: "完整流程检查", exact: true })
      .click();
    await dialog
      .getByLabel("完整流程合成身份题材", { exact: true })
      .selectOption("Animation");
    expect(
      calls.filter((entry) => entry.path.endsWith("/complete-flow")),
    ).toHaveLength(0);
    await dialog
      .getByRole("button", { name: "运行完整流程检查", exact: true })
      .click();
    const result = dialog.locator(".mf-rules-complete-flow-result");
    await expect(result).toBeVisible();
    await expect(
      result.getByText("Movies/Animation", { exact: true }),
    ).toBeVisible();
    expect(completeFlowBodies).toHaveLength(1);
    expect(completeFlowBodies[0]?.expectedRevisionId).toBe(active.revisionId);
    expect(completeFlowBodies[0]?.expectedVersion).toBe(
      active.revisionSequence ?? active.version,
    );
    expect(completeFlowBodies[0]?.syntheticIdentity).toMatchObject({
      genres: ["Animation"],
    });
    await expect(result).toContainText(
      `版本 ${active.version} · 序号 ${active.revisionSequence ?? active.version}`,
    );
    await dialog
      .getByLabel("完整流程合成身份题材", { exact: true })
      .selectOption("Documentary");
    await expect(result.getByText(/过期结果/)).toBeVisible();
  });

  test("a second session's Active conflict recovers in the open complete-flow card", async ({
    page,
    browser,
  }) => {
    await page.setViewportSize({ width: 390, height: 520 });
    const completeFlowBodies: Record<string, unknown>[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/complete-flow"))
        completeFlowBodies.push(
          JSON.parse(request.postData() ?? "{}") as Record<string, unknown>,
        );
    });
    let failInventory = false;
    let failedInventoryReads = 0;
    let failNextAuthorityRead = false;
    await page.route("**/api/operations/rules/inventory", async (route) => {
      if (failInventory) {
        failedInventoryReads += 1;
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "service_unavailable" } }),
        });
        return;
      }
      await route.continue();
    });
    await page.route(
      "**/api/operations/rules/form-authority",
      async (route) => {
        if (failNextAuthorityRead) {
          failNextAuthorityRead = false;
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "service_unavailable" } }),
          });
          return;
        }
        await route.continue();
      },
    );
    await connectOn(page, "/rules?section=recognitionTypes");
    await page.getByRole("button", { name: "添加识别类型" }).click();
    const dialog = page.getByRole("dialog", { name: "添加识别类型" });
    await dialog.getByLabel(/^ID/).fill("first-session-draft");
    await dialog.getByLabel(/^名称/).fill("第一会话未保存草稿");
    const firstAuthority = page.waitForResponse(
      (response) =>
        response.url().endsWith("/form-authority") && response.status() === 200,
    );
    await dialog
      .getByRole("tab", { name: "完整流程检查", exact: true })
      .click();
    const originalActive = (
      (await (await firstAuthority).json()) as {
        active: {
          revisionId: string;
          version: number;
          revisionSequence?: number;
          digest: string;
        };
      }
    ).active;
    await dialog
      .getByLabel("完整流程合成路径")
      .fill("电影/两会话保留输入.2024.mkv");
    await dialog
      .getByLabel("完整流程合成身份题材", { exact: true })
      .selectOption("Animation");
    failInventory = true;

    const secondContext = await browser.newContext();
    try {
      const second = await secondContext.newPage();
      await connectOn(second, "/rules?section=recognitionTypes");
      await second.getByRole("button", { name: "添加识别类型" }).click();
      const secondDialog = second.getByRole("dialog", {
        name: "添加识别类型",
      });
      await secondDialog.getByLabel(/^ID/).fill("second-session-published");
      await secondDialog.getByLabel(/^名称/).fill("第二会话已发布版本");
      await secondDialog.getByRole("button", { name: "保存" }).click();
      await expect(secondDialog).toHaveCount(0);
      await expect(
        second.getByText(/已发布为新的 Active,清单与就绪状态已刷新/),
      ).toBeVisible();

      // The first session keeps its old observed Active because its genuine
      // polling reads fail. The server alone reports the newer winner.
      await expect
        .poll(() => failedInventoryReads, { timeout: 15_000 })
        .toBeGreaterThanOrEqual(2);
      const rejected = page.waitForResponse(
        (response) =>
          response.url().endsWith("/complete-flow") &&
          response.request().method() === "POST",
      );
      await dialog
        .getByRole("button", { name: "运行完整流程检查", exact: true })
        .click();
      expect((await rejected).status()).toBe(409);
      await expect(
        dialog.getByText(/当前 Active 已变化，原完整流程检查不可继续/),
      ).toHaveCount(1);
      await expect(
        dialog.getByText(/重新读取当前 Active.*已输入内容和未保存草稿会保留/),
      ).toBeVisible();
      await expect(
        dialog.getByText(/configuration_version_conflict/),
      ).toHaveCount(0);
      await expect(dialog.getByText(/服务端已拒绝旧 Active 基线/)).toHaveCount(
        0,
      );
      const reread = dialog.getByRole("button", {
        name: "重新读取当前 Active",
      });
      await expect(reread).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: "运行完整流程检查" }),
      ).toBeDisabled();

      failNextAuthorityRead = true;
      const failedReread = page.waitForResponse(
        (response) =>
          response.url().endsWith("/form-authority") &&
          response.status() === 503,
      );
      await reread.click();
      await failedReread;
      await expect(
        dialog.getByText(/重新读取当前 Active 失败，原完整流程检查仍不可继续/),
      ).toHaveCount(1);
      await expect(
        dialog.getByText(/当前 Active 已变化，原完整流程检查不可继续/),
      ).toHaveCount(0);
      await expect(dialog.getByText(/service_unavailable/)).toHaveCount(0);
      await expect(
        dialog.getByRole("button", { name: "运行完整流程检查" }),
      ).toBeDisabled();

      await dialog.getByRole("tab", { name: "设置", exact: true }).click();
      await expect(dialog.getByLabel(/^ID/)).toHaveValue("first-session-draft");
      await expect(dialog.getByLabel(/^名称/)).toHaveValue(
        "第一会话未保存草稿",
      );
      await dialog
        .getByRole("tab", { name: "完整流程检查", exact: true })
        .click();
      await expect(dialog.getByLabel("完整流程合成路径")).toHaveValue(
        "电影/两会话保留输入.2024.mkv",
      );

      const latestAuthority = page.waitForResponse(
        (response) =>
          response.url().endsWith("/form-authority") &&
          response.status() === 200,
      );
      await reread.click();
      const latestActive = (
        (await (await latestAuthority).json()) as {
          active: {
            revisionId: string;
            version: number;
            revisionSequence?: number;
            digest: string;
          };
        }
      ).active;
      expect(
        latestActive.revisionSequence ?? latestActive.version,
      ).toBeGreaterThan(
        originalActive.revisionSequence ?? originalActive.version,
      );
      await expect(reread).toHaveCount(0);
      const run = dialog.getByRole("button", {
        name: "运行完整流程检查",
        exact: true,
      });
      await expect(run).toBeEnabled();
      await expect(dialog.getByLabel("完整流程合成路径")).toHaveValue(
        "电影/两会话保留输入.2024.mkv",
      );
      const completed = page.waitForResponse(
        (response) =>
          response.url().endsWith("/complete-flow") &&
          response.request().method() === "POST" &&
          response.status() === 200,
      );
      await run.click();
      await completed;
      await expect(
        dialog.locator(".mf-rules-complete-flow-result"),
      ).toBeVisible();
      expect(completeFlowBodies).toHaveLength(2);
      expect(completeFlowBodies[0]).toMatchObject({
        expectedRevisionId: originalActive.revisionId,
        expectedVersion:
          originalActive.revisionSequence ?? originalActive.version,
      });
      expect(completeFlowBodies[1]).toMatchObject({
        expectedRevisionId: latestActive.revisionId,
        expectedVersion: latestActive.revisionSequence ?? latestActive.version,
        expectedDigest: latestActive.digest,
        syntheticPath: "电影/两会话保留输入.2024.mkv",
        syntheticIdentity: { genres: ["Animation"] },
      });
      await discardOpenCard(page);
    } finally {
      await secondContext.close();
    }
  });

  test("[Task63.2] saves and enables a TMDB policy with local validation only", async ({
    page,
  }) => {
    // An explicitly empty token overrides the existing harness default.
    const missingCredentials =
      process.env.TMDB_ACCESS_TOKEN === "" && !process.env.TMDB_TOKEN;
    const calls = recordApiCalls(page);
    await connectOn(page, "/rules?section=metadataPolicies");
    await page.getByRole("button", { name: "添加元数据策略" }).click();
    const dialog = page.getByRole("dialog", { name: "添加元数据策略" });
    const id = "offline-metadata-policy";
    const name = "仅保存元数据策略";
    await dialog.getByLabel(/^ID/).fill(id);
    await dialog.getByLabel(/^名称/).fill(name);
    const save = dialog.getByRole("button", { name: "保存", exact: true });
    if (missingCredentials) {
      await save.click();
      const feedback = dialog.getByRole("alert").filter({
        hasText: "TMDB_ACCESS_TOKEN 或 TMDB_TOKEN",
      });
      await expect(feedback).toContainText(id);
      await expect(dialog.getByLabel(/^ID/)).toHaveValue(id);
      await expect(dialog.getByLabel(/^名称/)).toHaveValue(name);
    }
    await dialog.getByRole("checkbox", { name: "启用", exact: true }).uncheck();
    await save.click();
    await expect(dialog).toHaveCount(0);
    const row = page.getByRole("row", { name: /offline-metadata-policy/ });
    await expect(row).toContainText(name);
    await expect(row).toContainText("已停用");
    await row.getByRole("button", { name: "启用", exact: true }).click();
    await page
      .getByRole("group", { name: "确认启用对象" })
      .getByRole("button", { name: "确认", exact: true })
      .click();
    if (missingCredentials) {
      const feedback = page.getByRole("alert").filter({
        hasText: "TMDB_ACCESS_TOKEN 或 TMDB_TOKEN",
      });
      await expect(feedback).toContainText(id);
      await expect(row).toContainText("已停用");
    } else {
      await expect(row).toContainText("已启用");
    }
    expect(
      calls.filter((entry) => entry.path.includes("/analysis/")),
    ).toHaveLength(0);
    expect(
      calls.filter(
        (entry) =>
          entry.method === "POST" &&
          entry.path.endsWith("/objects/metadataPolicies"),
      ),
    ).toHaveLength(missingCredentials ? 2 : 1);
  });

  test("metadata policies expose two independent diagnostics without an automatic Provider call", async ({
    page,
  }) => {
    const calls = recordApiCalls(page);
    await connectOn(page, "/rules?section=metadataPolicies");
    await page.getByRole("button", { name: "添加元数据策略" }).click();
    const dialog = page.getByRole("dialog", { name: "添加元数据策略" });
    await dialog.getByRole("tab", { name: "单项测试" }).click();
    await expect(
      dialog.getByRole("heading", { name: "元数据诊断" }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "测试连通性" }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "查询指定媒体" }),
    ).toBeVisible();
    // Opening the card, switching to the test area and filling the query input
    // perform no Provider probe.
    await dialog.getByLabel("媒体名称").fill("The Matrix");
    expect(
      calls.filter((entry) => entry.path.includes("/analysis/")),
    ).toHaveLength(0);
    await discardOpenCard(page);
  });

  test("metadata diagnostics recover each result from the current published Active in one card", async ({
    page,
    browser,
  }) => {
    await page.setViewportSize({ width: 390, height: 520 });
    const metadataBodies: Record<string, unknown>[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/analysis/metadataPolicies")) {
        metadataBodies.push(
          JSON.parse(request.postData() ?? "{}") as Record<string, unknown>,
        );
      }
    });
    let failInventory = false;
    let failedInventoryReads = 0;
    let failNextAuthorityRead = false;
    await page.route("**/api/operations/rules/inventory", async (route) => {
      if (failInventory) {
        failedInventoryReads += 1;
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "service_unavailable" } }),
        });
        return;
      }
      await route.continue();
    });
    await page.route(
      "**/api/operations/rules/form-authority",
      async (route) => {
        if (failNextAuthorityRead) {
          failNextAuthorityRead = false;
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "service_unavailable" } }),
          });
          return;
        }
        await route.continue();
      },
    );

    const openMetadataEdit = async (target: Page) => {
      await connectOn(target, "/rules?section=metadataPolicies");
      const row = target
        .getByRole("row")
        .filter({ has: target.locator('code[title="ID C"]') });
      await expect(row).toBeVisible();
      await row.getByRole("button", { name: "编辑", exact: true }).click();
      const dialog = target.getByRole("dialog", {
        name: /编辑元数据策略/,
      });
      await expect(dialog).toBeVisible();
      return dialog;
    };

    const firstAuthority = page.waitForResponse(
      (response) =>
        response.url().endsWith("/form-authority") && response.status() === 200,
    );
    const dialog = await openMetadataEdit(page);
    const originalActive = (
      (await (await firstAuthority).json()) as {
        active: {
          revisionId: string;
          version: number;
          revisionSequence?: number;
          digest: string;
        };
      }
    ).active;
    const originalSequence =
      originalActive.revisionSequence ?? originalActive.version;
    const originalStaleNote = `按提交时的 Active 版本 ${originalActive.version} 产生的，已过期`;
    const observedRecovery = `已发布配置变化：清单已观察到更新的 Active，本卡诊断仍基于 Active 版本 ${originalActive.version}（序号 ${originalSequence}）。`;
    await dialog.getByRole("tab", { name: "单项测试" }).click();
    await expect(
      dialog.getByRole("heading", { name: "元数据诊断" }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "测试连通性" }).click();
    await expect(dialog.getByText(/连通性测试通过/)).toBeVisible();
    await dialog.getByLabel("媒体名称").fill("One");
    await dialog.getByLabel("年份（可选）").fill("2001");
    await dialog.getByRole("button", { name: "查询指定媒体" }).click();
    await expect(dialog.getByText(/已找到并确认/)).toBeVisible();
    expect(metadataBodies).toHaveLength(2);
    expect(metadataBodies[0]).toMatchObject({
      expectedRevisionId: originalActive.revisionId,
      expectedVersion:
        originalActive.revisionSequence ?? originalActive.version,
      diagnostic: "connectivity",
      sample: null,
    });
    expect(metadataBodies[1]).toMatchObject({
      expectedRevisionId: originalActive.revisionId,
      expectedVersion:
        originalActive.revisionSequence ?? originalActive.version,
      diagnostic: "query",
      sample: { title: "One", year: 2001 },
    });
    await dialog.getByRole("tab", { name: "设置" }).click();
    await dialog.getByLabel(/^名称/).fill("第一会话未保存草稿");
    await dialog.getByRole("tab", { name: "单项测试" }).click();

    const secondContext = await browser.newContext();
    try {
      const second = await secondContext.newPage();
      const secondDialog = await openMetadataEdit(second);
      await secondDialog.getByLabel(/^名称/).fill("第二会话元数据策略");
      await secondDialog.getByLabel("语言").fill("en-US");
      await secondDialog.getByRole("button", { name: "保存" }).click();
      await expect(secondDialog).toHaveCount(0);
      await expect(
        second.getByText(/已发布为新的 Active,清单与就绪状态已刷新/),
      ).toBeVisible();

      // The first session's own inventory polling observes the new published
      // Active: both old results become evidence of their submitted version.
      await expect(dialog.getByText(observedRecovery)).toBeVisible({
        timeout: 15_000,
      });
      await expect(
        dialog.getByRole("button", { name: "测试连通性" }),
      ).toBeDisabled();
      await expect(
        dialog.getByRole("button", { name: "查询指定媒体" }),
      ).toBeDisabled();
      await expect(dialog.getByText(originalStaleNote)).toHaveCount(2);
      await expect(dialog.getByLabel("媒体名称")).toHaveValue("One");
      await expect(dialog.getByLabel("年份（可选）")).toHaveValue("2001");

      const firstReread = page.waitForResponse(
        (response) =>
          response.url().endsWith("/form-authority") &&
          response.status() === 200,
      );
      await dialog.getByRole("button", { name: "重新读取当前 Active" }).click();
      const activeV2 = (
        (await (await firstReread).json()) as {
          active: {
            revisionId: string;
            version: number;
            revisionSequence?: number;
            digest: string;
          };
        }
      ).active;
      expect(activeV2.revisionSequence ?? activeV2.version).toBeGreaterThan(
        originalActive.revisionSequence ?? originalActive.version,
      );
      await expect(
        dialog.getByRole("button", { name: "重新读取当前 Active" }),
      ).toHaveCount(0);
      await expect(
        dialog.getByRole("button", { name: "测试连通性" }),
      ).toBeEnabled();
      await expect(
        dialog.getByRole("button", { name: "查询指定媒体" }),
      ).toBeEnabled();
      await expect(dialog.getByText(originalStaleNote)).toHaveCount(2);
      // The one reread turned both old results into explicitly stale evidence
      // whose current guidance is each diagnostic's own available button.
      await expect(
        dialog.getByText(/当前已读取 Active 版本 .*请点击本项诊断按钮重新运行/),
      ).toHaveCount(2);
      await expect(
        dialog.getByText(/请重新读取当前 Active 后重新测试/),
      ).toHaveCount(0);
      await expect(dialog.getByLabel("媒体名称")).toHaveValue("One");
      await expect(dialog.getByLabel("年份（可选）")).toHaveValue("2001");

      // The next publication is invisible to this session's inventory. The
      // server rejects the still-paired version before any dialog recovery.
      failInventory = true;
      await expect
        .poll(() => failedInventoryReads, { timeout: 15_000 })
        .toBeGreaterThanOrEqual(2);
      const secondDialogAgain = await openMetadataEdit(second);
      await secondDialogAgain.getByLabel("语言").fill("ja-JP");
      await secondDialogAgain.getByRole("button", { name: "保存" }).click();
      await expect(secondDialogAgain).toHaveCount(0);
      await expect(
        second.getByText(/已发布为新的 Active,清单与就绪状态已刷新/),
      ).toBeVisible();

      const conflicted = page.waitForResponse(
        (response) =>
          response.url().includes("/analysis/metadataPolicies") &&
          response.request().method() === "POST",
      );
      await dialog.getByRole("button", { name: "查询指定媒体" }).click();
      expect((await conflicted).status()).toBe(409);
      const v2Sequence = activeV2.revisionSequence ?? activeV2.version;
      await expect(
        dialog.getByText(
          `已发布配置变化：服务端拒绝了旧 Active 基线，本卡诊断仍基于 Active 版本 ${activeV2.version}（序号 ${v2Sequence}）。`,
        ),
      ).toBeVisible();
      await expect(
        dialog.getByText(/configuration_version_conflict/),
      ).toHaveCount(0);
      await expect(dialog.getByText(originalStaleNote)).toHaveCount(2);
      await expect(dialog.getByLabel("媒体名称")).toHaveValue("One");
      await expect(dialog.getByLabel("年份（可选）")).toHaveValue("2001");

      const submittedBeforeReread = metadataBodies.length;
      failNextAuthorityRead = true;
      await dialog.getByRole("button", { name: "重新读取当前 Active" }).click();
      await expect(
        dialog.getByText(/重新读取当前 Active 失败：暂时无法连接配置服务/),
      ).toBeVisible();
      await expect(dialog.getByText(/service_unavailable/)).toHaveCount(0);
      expect(metadataBodies).toHaveLength(submittedBeforeReread);
      await expect(
        dialog.getByRole("button", { name: "重新读取当前 Active" }),
      ).toBeEnabled();
      await expect(dialog.getByLabel("媒体名称")).toHaveValue("One");
      await expect(dialog.getByLabel("年份（可选）")).toHaveValue("2001");

      const latestAuthority = page.waitForResponse(
        (response) =>
          response.url().endsWith("/form-authority") &&
          response.status() === 200,
      );
      await dialog.getByRole("button", { name: "重新读取当前 Active" }).click();
      const latestActive = (
        (await (await latestAuthority).json()) as {
          active: {
            revisionId: string;
            version: number;
            revisionSequence?: number;
            digest: string;
          };
        }
      ).active;
      expect(
        latestActive.revisionSequence ?? latestActive.version,
      ).toBeGreaterThan(activeV2.revisionSequence ?? activeV2.version);
      await expect(
        dialog.getByRole("button", { name: "重新读取当前 Active" }),
      ).toHaveCount(0);
      expect(metadataBodies).toHaveLength(submittedBeforeReread);
      await expect(dialog.getByLabel("媒体名称")).toHaveValue("One");
      await expect(dialog.getByLabel("年份（可选）")).toHaveValue("2001");
      await expect(dialog.getByText(originalStaleNote)).toHaveCount(2);
      await expect(
        dialog.getByText(/当前已读取 Active 版本 .*请点击本项诊断按钮重新运行/),
      ).toHaveCount(2);
      await expect(
        dialog.getByText(/请重新读取当前 Active 后重新测试/),
      ).toHaveCount(0);

      const probes = dialog.locator(".mf-rules-metadata-probe");
      await probes.nth(0).getByRole("button", { name: "测试连通性" }).click();
      await expect(probes.nth(0).getByText(/连通性测试通过/)).toBeVisible();
      await expect(probes.nth(0).getByText(originalStaleNote)).toHaveCount(0);
      await expect(probes.nth(1).getByText(originalStaleNote)).toHaveCount(1);
      await expect(
        probes.nth(1).getByText(/请点击本项诊断按钮重新运行/),
      ).toHaveCount(1);
      await probes.nth(1).getByRole("button", { name: "查询指定媒体" }).click();
      await expect(probes.nth(1).getByText(/已找到并确认/)).toBeVisible();
      await expect(dialog.getByText(originalStaleNote)).toHaveCount(0);
      expect(metadataBodies).toHaveLength(submittedBeforeReread + 2);
      expect(metadataBodies.at(-2)).toMatchObject({
        expectedRevisionId: latestActive.revisionId,
        expectedVersion: latestActive.revisionSequence ?? latestActive.version,
        expectedDigest: latestActive.digest,
        diagnostic: "connectivity",
        sample: null,
      });
      expect(metadataBodies.at(-1)).toMatchObject({
        expectedRevisionId: latestActive.revisionId,
        expectedVersion: latestActive.revisionSequence ?? latestActive.version,
        expectedDigest: latestActive.digest,
        diagnostic: "query",
        sample: { title: "One", year: 2001 },
      });
      await dialog.getByRole("tab", { name: "设置" }).click();
      await expect(dialog.getByLabel(/^名称/)).toHaveValue(
        "第一会话未保存草稿",
      );
      await dialog.getByRole("tab", { name: "单项测试" }).click();
      await expect(dialog.getByLabel("媒体名称")).toHaveValue("One");
      await expect(dialog.getByLabel("年份（可选）")).toHaveValue("2001");
      await discardOpenCard(page);
    } finally {
      await secondContext.close();
    }
  });

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 520 },
  ]) {
    test(`naming templates show aligned colour tokens at ${viewport.width}px`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await connectOn(page, "/rules?section=namingPolicies");
      await page.getByRole("button", { name: "添加命名规则" }).click();
      const dialog = page.getByRole("dialog", { name: "添加命名规则" });
      const movie = dialog.getByLabel("电影文件名模板");
      await movie.fill("{title} ({year}) [{resolution}] [{video_codec}].{ext}");
      const movieEditor = movie.locator(
        "xpath=ancestor::div[contains(@class,'mf-template-editor')]",
      );
      await expect(
        movieEditor.locator('mark[data-tone="identity"]'),
      ).toHaveText(["{title}", "{year}"]);
      await expect(movieEditor.locator('mark[data-tone="tech"]')).toHaveText([
        "{resolution}",
        "{video_codec}",
        "{ext}",
      ]);

      const field = dialog.getByLabel("单集文件名模板");
      await expect(field).toHaveValue(
        "{title} - S{season:02}E{episode:02} - {episode_title}.{ext}",
      );
      const editor = field.locator(
        "xpath=ancestor::div[contains(@class,'mf-template-editor')]",
      );
      const tokens = editor.locator("mark.mf-template-token");
      await expect(tokens).toHaveText([
        "{title}",
        "{season:02}",
        "{episode:02}",
        "{episode_title}",
        "{ext}",
      ]);
      await expect(tokens.nth(1)).toHaveAttribute("data-tone", "number");
      await expect(tokens.nth(3)).toHaveAttribute("data-tone", "number");
      await expect(tokens.nth(4)).toHaveAttribute("data-tone", "tech");
      await field.focus();
      const styles = await editor.evaluate((root) => {
        const input = root.querySelector("textarea");
        const mirror = root.querySelector(".mf-template-mirror");
        if (
          !(input instanceof HTMLTextAreaElement) ||
          !(mirror instanceof HTMLElement)
        )
          throw new Error("naming editor layers are missing");
        const inputStyle = getComputedStyle(input);
        const mirrorStyle = getComputedStyle(mirror);
        return {
          inputColour: inputStyle.color,
          inputBackground: inputStyle.backgroundColor,
          inputFont: inputStyle.fontFamily,
          mirrorFont: mirrorStyle.fontFamily,
          inputLineHeight: inputStyle.lineHeight,
          mirrorLineHeight: mirrorStyle.lineHeight,
          inputPadding: inputStyle.padding,
          mirrorPadding: mirrorStyle.padding,
          inputHeight: input.getBoundingClientRect().height,
          mirrorHeight: mirror.getBoundingClientRect().height,
          mirrorColour: mirrorStyle.color,
          tokenColours: Array.from(root.querySelectorAll("mark")).map(
            (mark) => getComputedStyle(mark).color,
          ),
        };
      });
      expect(styles.inputColour).toBe("rgba(0, 0, 0, 0)");
      expect(styles.inputBackground).toBe("rgba(0, 0, 0, 0)");
      expect(styles.inputFont).toBe(styles.mirrorFont);
      expect(styles.inputLineHeight).toBe(styles.mirrorLineHeight);
      expect(styles.inputPadding).toBe(styles.mirrorPadding);
      expect(styles.inputHeight).toBe(styles.mirrorHeight);
      expect(new Set(styles.tokenColours).size).toBe(3);
      expect(styles.tokenColours[0]).not.toBe(styles.mirrorColour);
      const visibleToneColours = await editor
        .locator("mark.mf-template-token")
        .evaluateAll((marks) =>
          Object.fromEntries(
            marks.map((mark) => [
              mark.getAttribute("data-tone"),
              getComputedStyle(mark).color,
            ]),
          ),
        );
      expect(visibleToneColours.identity).not.toBe(visibleToneColours.number);
      expect(visibleToneColours.number).not.toBe(visibleToneColours.tech);
      expect(visibleToneColours.tech).not.toBe(visibleToneColours.identity);

      const edited =
        "{title} {episode_title} {provider} {provider_id} {release_group}\n第二行 {season:02} {episode:02} {episode_range}\n第三行 {resolution}\n第四行 {video_codec}\n第五行 字面 text\n第六行.{ext}";
      await field.fill(edited);
      await expect(field).toHaveValue(edited);
      await expect(editor.locator(".mf-template-mirror")).toHaveText(edited);
      await expect(editor.locator('mark[data-tone="number"]')).toContainText([
        "{episode_title}",
        "{season:02}",
        "{episode:02}",
        "{episode_range}",
      ]);
      await expect(editor.locator('mark[data-tone="tech"]')).toContainText([
        "{provider}",
        "{provider_id}",
        "{release_group}",
        "{resolution}",
        "{video_codec}",
        "{ext}",
      ]);
      await field.evaluate((element) => {
        if (!(element instanceof HTMLTextAreaElement))
          throw new Error("naming input is not a textarea");
        element.setSelectionRange(2, 8);
        element.scrollTop = element.scrollHeight;
      });
      await expect
        .poll(async () =>
          field.evaluate((element) => {
            if (!(element instanceof HTMLTextAreaElement))
              throw new Error("naming input is not a textarea");
            return element.selectionStart;
          }),
        )
        .toBe(2);
      await expect
        .poll(async () =>
          editor
            .locator(".mf-template-mirror")
            .evaluate((element) => element.scrollTop),
        )
        .toBe(await field.evaluate((element) => element.scrollTop));

      const savedEpisode = "{title} [{season:02}] 字面 text.{ext}";
      await field.fill(savedEpisode);
      const name = `命名变量 ${viewport.width}`;
      await dialog.getByLabel(/^ID/).fill(`harness-naming-${viewport.width}`);
      await dialog.getByLabel(/^名称/).fill(name);
      await dialog.getByRole("button", { name: "保存", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await page
        .getByRole("searchbox", { name: "搜索名称、ID 或摘要" })
        .fill(name);
      await page
        .getByRole("row", { name })
        .getByRole("button", { name: "编辑", exact: true })
        .click();
      const reopened = page.getByRole("dialog", {
        name: `编辑命名规则 · ${name}`,
      });
      await expect(reopened.getByLabel("电影文件名模板")).toHaveValue(
        "{title} ({year}) [{resolution}] [{video_codec}].{ext}",
      );
      await expect(reopened.getByLabel("单集文件名模板")).toHaveValue(
        savedEpisode,
      );
      await discardOpenCard(page);
    });
  }

  test("the add-rule sub-dialog stays visibly inside the outer card on short screens", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 520 });
    await connectOn(page, "/rules?section=classificationPolicies");
    await page.getByRole("button", { name: "添加分类规则" }).click();
    const dialog = page.getByRole("dialog", { name: "添加分类规则" });
    const openSubdialog = async () => {
      await dialog.getByRole("button", { name: "添加规则" }).click();
      const subdialog = dialog.getByRole("dialog", { name: "添加规则" });
      await expect(subdialog).toBeVisible();
      return subdialog;
    };
    const assertNestedCardAndFooter = async (subdialog: Locator) => {
      const outerBox = await dialog.boundingBox();
      const subdialogBox = await subdialog.boundingBox();
      expect(subdialogBox?.width ?? 0).toBeLessThan((outerBox?.width ?? 0) - 8);
      expect(subdialogBox?.height ?? 0).toBeLessThan(
        (outerBox?.height ?? 0) - 8,
      );
      const add = subdialog.getByRole("button", {
        name: "添加",
        exact: true,
      });
      await expect(add).toBeInViewport();
      const body = subdialog.locator(".mf-rules-subdialog-body");
      await body.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await expect
        .poll(async () =>
          body.evaluate(
            (element) =>
              Math.ceil(element.scrollTop + element.clientHeight) >=
              element.scrollHeight - 1,
          ),
        )
        .toBe(true);
      await expect(add).toBeInViewport();
    };

    for (const viewport of [
      { width: 390, height: 520 },
      { width: 390, height: 300 },
    ]) {
      await page.setViewportSize(viewport);
      const subdialog = await openSubdialog();
      await subdialog.getByRole("button", { name: "动画电影" }).click();
      await assertNestedCardAndFooter(subdialog);
      const choiceLayout = await subdialog.evaluate((card) => {
        const body = card.querySelector(".mf-rules-subdialog-body");
        if (!(body instanceof HTMLElement))
          throw new Error("classification body is missing");
        return {
          clientWidth: body.clientWidth,
          scrollWidth: body.scrollWidth,
          chipHeights: Array.from(
            card.querySelectorAll(".mf-rules-chip"),
            (chip) => chip.getBoundingClientRect().height,
          ),
        };
      });
      expect(choiceLayout.scrollWidth).toBeLessThanOrEqual(
        choiceLayout.clientWidth + 1,
      );
      expect(Math.max(...choiceLayout.chipHeights)).toBeLessThanOrEqual(32);
      await subdialog.getByRole("button", { name: "取消" }).click();
      await expect(subdialog).toHaveCount(0);
    }

    // The same boundary, fixed footer and scroll remain usable with the
    // reduced-motion preference.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 300 });
    const reduced = await openSubdialog();
    await assertNestedCardAndFooter(reduced);
    await reduced.getByRole("button", { name: "取消" }).click();
    await expect(reduced).toHaveCount(0);
    await discardOpenCard(page);
  });

  test("classification long custom choices stay in their own columns through add, save and inline cancel", async ({
    page,
  }) => {
    const values = [
      "Science Fiction Adventure",
      "Post-apocalyptic Science Fiction Adventure with Animation",
    ];
    const assertChoiceLayout = async (
      root: Locator,
      scrollBody: Locator,
    ): Promise<void> => {
      const fields = root.locator(".mf-rules-chip-grid > .mf-rules-chip-field");
      await expect(fields).toHaveCount(5);
      expect(
        await fields.evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute("data-tone")),
        ),
      ).toEqual(["media", "genre", "country", "language", "keyword"]);
      const fieldBoxes = await fields.evaluateAll((nodes) =>
        nodes.map((node) => {
          const box = node.getBoundingClientRect();
          return {
            left: box.left,
            right: box.right,
            top: box.top,
            width: box.width,
          };
        }),
      );
      expect(fieldBoxes[0]?.top).toBe(fieldBoxes[1]?.top);
      expect(fieldBoxes[2]?.top).toBe(fieldBoxes[3]?.top);
      expect(fieldBoxes[0]?.right).toBeLessThanOrEqual(
        (fieldBoxes[1]?.left ?? 0) + 0.5,
      );
      expect(fieldBoxes[2]?.right).toBeLessThanOrEqual(
        (fieldBoxes[3]?.left ?? 0) + 0.5,
      );
      const custom = fields
        .nth(1)
        .locator('.mf-rules-chip[data-custom="true"]');
      await expect(custom).toHaveCount(2);
      const customBoxes = await custom.evaluateAll((chips) =>
        chips.map((chip) => {
          const chipBox = chip.getBoundingClientRect();
          const label = chip.querySelector(".mf-rules-chip-label");
          const remove = chip.querySelector("button");
          if (
            !(label instanceof HTMLElement) ||
            !(remove instanceof HTMLElement)
          )
            throw new Error("custom choice label or remove button is missing");
          const labelBox = label.getBoundingClientRect();
          const removeBox = remove.getBoundingClientRect();
          return {
            left: chipBox.left,
            right: chipBox.right,
            labelLeft: labelBox.left,
            labelRight: labelBox.right,
            labelWidth: labelBox.width,
            labelHeight: labelBox.height,
            removeLeft: removeBox.left,
            removeRight: removeBox.right,
            removeWidth: removeBox.width,
            removeHeight: removeBox.height,
          };
        }),
      );
      for (const chip of customBoxes) {
        expect(chip.left).toBeGreaterThanOrEqual(
          (fieldBoxes[1]?.left ?? 0) - 0.5,
        );
        expect(chip.right).toBeLessThanOrEqual(
          (fieldBoxes[1]?.right ?? 0) + 0.5,
        );
        // The free name owns the full column above its own custom/remove row.
        expect(chip.labelLeft).toBeGreaterThanOrEqual(chip.left);
        expect(chip.labelRight).toBeLessThanOrEqual(chip.right);
        expect(chip.labelWidth).toBeGreaterThanOrEqual(100);
        expect(chip.removeLeft).toBeGreaterThanOrEqual(chip.left - 0.5);
        expect(chip.removeRight).toBeLessThanOrEqual(chip.right + 0.5);
        expect(chip.removeWidth).toBeGreaterThanOrEqual(24);
        expect(chip.removeHeight).toBeGreaterThanOrEqual(24);
      }
      expect(
        await scrollBody.evaluate(
          (element) => element.scrollWidth <= element.clientWidth + 1,
        ),
      ).toBe(true);
    };

    for (const [index, viewport] of [
      { width: 390, height: 520 },
      { width: 390, height: 300 },
    ].entries()) {
      await page.setViewportSize(viewport);
      await connectOn(page, "/rules?section=classificationPolicies");
      await page.getByRole("button", { name: "添加分类规则" }).click();
      const dialog = page.getByRole("dialog", { name: "添加分类规则" });
      const id = `harness-long-choice-${index}`;
      const name = `长题材选项 ${index + 1}`;
      await dialog.getByLabel(/^ID/).fill(id);
      await dialog.getByLabel(/^名称/).fill(name);
      await dialog.getByRole("button", { name: "添加规则" }).click();
      const subdialog = dialog.getByRole("dialog", { name: "添加规则" });
      await subdialog.getByRole("button", { name: "动画电影" }).click();
      const customInput = subdialog.getByRole("textbox", {
        name: "添加题材值",
      });
      await customInput.fill(values[0]);
      await subdialog
        .getByRole("button", { name: "添加题材值", exact: true })
        .click();
      await customInput.fill(values[1]);
      await customInput.press("Enter");
      for (const value of values)
        await expect(subdialog.getByText(value, { exact: true })).toBeVisible();
      await assertChoiceLayout(
        subdialog,
        subdialog.locator(".mf-rules-subdialog-body"),
      );
      await subdialog
        .getByRole("button", { name: "添加", exact: true })
        .click();
      await dialog.getByRole("button", { name: "保存", exact: true }).click();
      await expect(dialog).toHaveCount(0);

      await page
        .getByRole("searchbox", { name: "搜索名称、ID 或摘要" })
        .fill(name);
      const row = page.getByRole("row", { name: new RegExp(name) });
      await expect(row).toBeVisible();
      await row.getByRole("button", { name: "编辑", exact: true }).click();
      const reopened = page.getByRole("dialog", {
        name: `编辑分类规则 · ${name}`,
      });
      await reopened.getByRole("button", { name: "编辑规则 1" }).click();
      const editor = reopened.getByRole("group", { name: "规则编辑 1" });
      await assertChoiceLayout(editor, editor);
      await editor
        .getByRole("button", { name: `移除题材 ${values[1]}`, exact: true })
        .click();
      await expect(
        editor.locator('.mf-rules-chip[data-custom="true"]'),
      ).toHaveCount(1);
      await editor.getByRole("button", { name: "取消", exact: true }).click();
      await reopened.getByRole("button", { name: "编辑规则 1" }).click();
      const restored = reopened.getByRole("group", { name: "规则编辑 1" });
      await expect(
        restored.locator('.mf-rules-chip[data-custom="true"]'),
      ).toHaveCount(2);
      for (const value of values)
        await expect(restored.getByText(value, { exact: true })).toBeVisible();
      await assertChoiceLayout(restored, restored);
      await restored.getByRole("button", { name: "取消", exact: true }).click();
      await discardOpenCard(page);
    }
  });

  test("naming and classification previews keep their common samples in two columns", async ({
    page,
  }) => {
    const families = [
      {
        section: "namingPolicies",
        add: "添加命名规则",
        heading: "命名预览",
        labels: ["媒体类型", "标题", "年份", "季号", "集号"],
      },
      {
        section: "classificationPolicies",
        add: "添加分类规则",
        heading: "分类预览",
        labels: ["媒体类型", "标题", "年份", "题材", "国家 / 地区", "语言"],
      },
    ] as const;
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 520 },
      { width: 390, height: 300 },
    ]) {
      await page.setViewportSize(viewport);
      for (const family of families) {
        await connectOn(page, `/rules?section=${family.section}`);
        await page.getByRole("button", { name: family.add }).click();
        const dialog = page.getByRole("dialog", { name: family.add });
        await dialog.getByRole("tab", { name: "单项测试" }).click();
        await expect(
          dialog.getByRole("heading", { name: family.heading }),
        ).toBeVisible();
        const common = dialog.locator(".mf-rules-object-test-fields").first();
        const labels = await common
          .locator(":scope > label")
          .evaluateAll((nodes) =>
            nodes.map((node) => (node.firstChild?.textContent ?? "").trim()),
          );
        expect(labels).toEqual(family.labels);
        expect(
          await common.evaluate(
            (element) =>
              getComputedStyle(element)
                .gridTemplateColumns.split(" ")
                .filter(Boolean).length,
          ),
        ).toBe(2);
        const boxes = await common
          .locator(":scope > label")
          .evaluateAll((nodes) =>
            nodes.map((node) => {
              const rect = node.getBoundingClientRect();
              return { x: rect.x, y: rect.y, width: rect.width };
            }),
          );
        expect(Math.abs(boxes[0].y - boxes[1].y)).toBeLessThan(1);
        expect(Math.abs(boxes[2].y - boxes[3].y)).toBeLessThan(1);
        expect(boxes[2].y).toBeGreaterThan(boxes[0].y);
        if (family.labels.length === 5) {
          expect(boxes[4].y).toBeGreaterThan(boxes[2].y);
        } else {
          expect(Math.abs(boxes[4].y - boxes[5].y)).toBeLessThan(1);
          expect(boxes[4].y).toBeGreaterThan(boxes[2].y);
        }
        if (viewport.height === 300) {
          const last = common.locator(":scope > label").last();
          const scroll = dialog.locator(".mf-rules-card-scroll");
          expect(
            await scroll.evaluate(
              (element) => element.scrollHeight > element.clientHeight,
            ),
          ).toBe(true);
          await last.scrollIntoViewIfNeeded();
          await expect(last).toBeInViewport();
        }
        await discardOpenCard(page);
      }
    }
  });

  test("diagnostic controls stay inside their paired columns at every viewport", async ({
    page,
  }) => {
    const families = [
      {
        section: "recognitionRules",
        add: "添加识别规则",
        action: "测试该识别规则",
      },
      {
        section: "namingPolicies",
        add: "添加命名规则",
        action: "测试该命名规则",
      },
      {
        section: "classificationPolicies",
        add: "添加分类规则",
        action: "测试该分类规则",
      },
    ] as const;
    const openPreview = async (
      family: (typeof families)[number],
      mode: string,
    ) => {
      if (mode === "add") {
        await page.getByRole("button", { name: family.add }).click();
      } else {
        const row = page
          .getByRole("row")
          .filter({
            has: page.getByRole("button", { name: "编辑", exact: true }),
          })
          .first();
        await row
          .getByRole("button", {
            name: mode === "edit" ? "编辑" : "复制",
            exact: true,
          })
          .click();
      }
      const dialog = page.getByRole("dialog").last();
      await expect(dialog).toBeVisible();
      await dialog.getByRole("tab", { name: "单项测试" }).click();
      await expect(
        dialog.locator(".mf-rules-object-test-fields").first(),
      ).toBeVisible();
      return dialog;
    };
    const assertColumns = async (dialog: Locator) => {
      const scroll = dialog.locator(".mf-rules-card-scroll");
      // The card body keeps its one vertical scroll; no native control or
      // long source-library option may widen it horizontally.
      await expect
        .poll(async () =>
          scroll.evaluate(
            (element) => element.scrollWidth <= element.clientWidth + 1,
          ),
        )
        .toBe(true);
      const groups = dialog.locator(".mf-rules-object-test-fields");
      expect(await groups.count()).toBeGreaterThan(0);
      for (let index = 0; index < (await groups.count()); index += 1) {
        const controls = await groups
          .nth(index)
          .locator(":scope > label")
          .evaluateAll((labels) =>
            labels.map((label) => {
              const control = label.querySelector("input, select");
              if (!(control instanceof HTMLElement))
                throw new Error("sample label has no control");
              const labelBox = label.getBoundingClientRect();
              const controlBox = control.getBoundingClientRect();
              return {
                labelLeft: labelBox.left,
                labelRight: labelBox.right,
                labelWidth: labelBox.width,
                controlLeft: controlBox.left,
                controlRight: controlBox.right,
                controlWidth: controlBox.width,
              };
            }),
          );
        expect(controls.length).toBeGreaterThan(0);
        for (const control of controls) {
          // Both the label and its input/select shrink to the actual 149px
          // track instead of keeping their 184px/256px intrinsic width.
          expect(control.controlLeft).toBeGreaterThanOrEqual(
            control.labelLeft - 0.5,
          );
          expect(control.controlRight).toBeLessThanOrEqual(
            control.labelRight + 0.5,
          );
          expect(control.controlWidth).toBeLessThanOrEqual(
            control.labelWidth + 0.5,
          );
        }
      }
    };

    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 520 },
      { width: 390, height: 300 },
    ]) {
      await page.setViewportSize(viewport);
      for (const family of families) {
        await connectOn(page, `/rules?section=${family.section}`);
        for (const mode of ["add", "edit", "copy"] as const) {
          const dialog = await openPreview(family, mode);
          await assertColumns(dialog);
          const last = dialog
            .locator(".mf-rules-object-test-fields")
            .last()
            .locator(":scope > label")
            .last();
          await last.scrollIntoViewIfNeeded();
          await expect(last).toBeInViewport();
          if (mode === "add" && viewport.height === 300) {
            const control = last.locator("input, select").first();
            if (
              (await control.evaluate((element) => element.tagName)) ===
              "SELECT"
            ) {
              await control.selectOption("source");
              await expect(control).toHaveValue("source");
            } else {
              await control.fill("边界样本");
              await expect(control).toHaveValue("边界样本");
            }
            const run = dialog.getByRole("button", { name: family.action });
            await run.scrollIntoViewIfNeeded();
            await run.click();
            await expect(
              dialog.locator(".mf-rules-object-test-result"),
            ).toBeVisible();
            await expect(dialog.getByText("本地测试结果")).toBeVisible();
          }
          await discardOpenCard(page);
          await expect(
            page.getByRole("heading", { name: "整理规则", exact: true }),
          ).toBeVisible();
        }
      }
    }
  });

  test("the directory card owns Escape and confirms a typed safe directory", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 300 });
    await connectOn(page, "/rules?section=classificationPolicies");
    await page.getByRole("button", { name: "添加分类规则" }).click();
    const dialog = page.getByRole("dialog", { name: "添加分类规则" });
    await dialog.getByRole("button", { name: "添加规则" }).click();
    const subdialog = dialog.getByRole("dialog", { name: "添加规则" });
    await subdialog.getByRole("button", { name: "动画电影" }).click();
    // Keep a non-existent target so the picker can continue from the real
    // library root, exactly as the reported short-screen journey does.
    await subdialog.getByLabel("相对路径").fill("B 必须保留的目录");
    const calls = recordApiCalls(page);
    await subdialog.getByRole("button", { name: "浏览目录" }).click();
    const picker = page.getByRole("dialog", { name: "选择相对目录" });
    await expect(picker.getByText(/目录不存在/)).toBeVisible();
    await picker.getByRole("button", { name: "从库根开始浏览" }).click();
    const root = picker.getByRole("button", { name: "库根" });
    await expect(root).toBeVisible();
    await root.focus();
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(subdialog).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(subdialog.getByLabel("相对路径")).toHaveValue(
      "B 必须保留的目录",
    );
    await expect(
      subdialog.getByRole("button", { name: "浏览目录" }),
    ).toBeFocused();

    // A valid new relative directory is accepted only by the explicit
    // in-card confirmation and stays a draft change.
    await subdialog.getByRole("button", { name: "浏览目录" }).click();
    await picker.getByLabel("要使用的相对目录").fill("动画电影/新目录");
    await picker.getByRole("button", { name: "确定目录" }).click();
    await expect(subdialog.getByLabel("相对路径")).toHaveValue(
      "动画电影/新目录",
    );
    await expect(
      subdialog.getByRole("button", { name: "浏览目录" }),
    ).toBeFocused();
    // Browsing, cancelling and confirming issue reads only.
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });

  test("classification adds templates through the smaller dialog, edits inline and browses directories read-only", async ({
    page,
  }) => {
    await connectOn(page, "/rules?section=classificationPolicies");
    await page.getByRole("button", { name: "添加分类规则" }).click();
    const dialog = page.getByRole("dialog", { name: "添加分类规则" });
    await dialog.getByLabel(/^ID/).fill("harness-classification");
    await dialog.getByLabel(/^名称/).fill("界面分类策略");
    await dialog.getByRole("button", { name: "添加规则" }).click();

    const subdialog = dialog.getByRole("dialog", { name: "添加规则" });
    const outerBox = await dialog.boundingBox();
    const subdialogBox = await subdialog.boundingBox();
    expect(subdialogBox?.width ?? 0).toBeLessThan(outerBox?.width ?? 0);
    expect(subdialogBox?.height ?? 0).toBeLessThan(outerBox?.height ?? 0);
    await expect(subdialog.locator("[data-preset]")).toHaveCount(9);
    await expect(
      subdialog.getByRole("heading", { name: "创建方式", exact: true }),
    ).toBeVisible();
    await expect(
      subdialog.getByRole("heading", { name: "基本信息", exact: true }),
    ).toBeVisible();
    await subdialog.getByRole("button", { name: "国漫" }).click();
    const firstGenre = subdialog
      .locator('.mf-rules-chip-field[data-tone="genre"] .mf-rules-chip')
      .first();
    await expect(firstGenre).toHaveText("动作");
    expect(
      await firstGenre
        .locator('input[type="checkbox"]')
        .evaluate((element) => getComputedStyle(element).opacity),
    ).toBe("0");
    const action = subdialog.getByRole("checkbox", {
      name: "动作",
      exact: true,
    });
    await action.focus();
    await action.press("Space");
    await expect(action).toBeChecked();
    await expect(firstGenre).toHaveCSS("outline-style", "solid");
    await action.press("Space");
    await expect(action).not.toBeChecked();
    // The candidate card is editable before it is added.
    await expect(subdialog.getByLabel("名称")).toHaveValue("国漫");
    await expect(subdialog.getByLabel("优先级")).toHaveValue("120");
    expect(
      await subdialog.locator("input, select, textarea").count(),
    ).toBeGreaterThanOrEqual(15);
    await subdialog.getByRole("button", { name: "纪录片" }).click();
    const mediaColours = await subdialog
      .locator('.mf-rules-chip-field[data-tone="media"] .mf-rules-chip')
      .evaluateAll((chips) =>
        chips.map((chip) => {
          const style = getComputedStyle(chip);
          return {
            value: chip.getAttribute("data-value"),
            selected: chip.getAttribute("data-selected"),
            color: style.color,
            background: style.backgroundColor,
          };
        }),
      );
    const movieColour = mediaColours.find((item) => item.value === "movie");
    const tvColour = mediaColours.find((item) => item.value === "tv");
    expect(movieColour?.selected).toBe("true");
    expect(tvColour?.selected).toBe("true");
    expect(movieColour?.color).not.toBe(tvColour?.color);
    expect(movieColour?.background).not.toBe(tvColour?.background);
    await subdialog.getByRole("button", { name: "国漫" }).click();
    await subdialog
      .getByRole("button", { name: "添加并继续", exact: true })
      .click();
    await expect(subdialog.getByText(/可继续添加/)).toBeVisible();
    await subdialog.getByRole("button", { name: "动画电影" }).click();
    await subdialog.getByRole("button", { name: "添加", exact: true }).click();
    await expect(subdialog).toHaveCount(0);

    // The compact list receives both rules; the explicit row edit exposes the
    // same complete editor and its one media-type multi-select.
    await expect(dialog.getByRole("row", { name: /国漫/ })).toBeVisible();
    await expect(dialog.getByRole("row", { name: /动画电影/ })).toBeVisible();
    await dialog.getByRole("button", { name: "编辑规则 2" }).click();
    const editor = dialog.getByRole("group", { name: "规则编辑 2" });
    await expect(editor.getByRole("checkbox", { name: /电影/ })).toBeChecked();
    await expect(
      editor.getByRole("checkbox", { name: /剧集/ }),
    ).not.toBeChecked();

    // The real template prefilled a directory that does not exist yet. The
    // missing read must let the operator continue from the real library root
    // without changing the unconfirmed draft, then confirm an actual subdir.
    await editor.getByLabel("目标媒体库").selectOption("movies");
    await expect(editor.getByLabel("相对路径")).toHaveValue("动画电影");
    await editor.getByRole("button", { name: "浏览目录" }).click();
    // The picker is a topmost layer rendered over the card, not a child of
    // the inline editor subtree.
    const picker = page.getByRole("dialog", { name: "选择相对目录" });
    await expect(picker.getByText(/目录不存在/)).toBeVisible();
    await expect(editor.getByLabel("相对路径")).toHaveValue("动画电影");
    await picker.getByRole("button", { name: "从库根开始浏览" }).click();
    await expect(picker.getByRole("button", { name: "Live" })).toBeVisible();
    await picker.getByRole("button", { name: "Live" }).click();
    await picker.getByRole("button", { name: "选择当前目录" }).click();
    await expect(editor.getByLabel("相对路径")).toHaveValue("Live");
    await expect(editor.getByTestId("destination-contract")).toContainText(
      "Live",
    );
    await editor.getByRole("button", { name: "应用" }).click();

    // Save, then reopen through the same real list and read back the exact
    // confirmed directory from the published Active.
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);
    await page
      .getByRole("searchbox", { name: "搜索名称、ID 或摘要" })
      .fill("界面分类策略");
    const row = page.getByRole("row", { name: /界面分类策略/ });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "编辑" }).click();
    const reopened = page.getByRole("dialog", {
      name: "编辑分类规则 · 界面分类策略",
    });
    await reopened.getByRole("button", { name: "编辑规则 2" }).click();
    await expect(reopened.getByLabel("相对路径")).toHaveValue("Live");
    await discardOpenCard(page);
  });

  test("narrow directory selection keeps the list, confirmation and manual path apart", async ({
    page,
  }) => {
    const cases = [
      {
        viewport: { width: 390, height: 300 },
        directory: "空目录确认",
      },
      {
        viewport: { width: 390, height: 300 },
        directory: "边界空格目录 ",
      },
      {
        viewport: { width: 390, height: 520 },
        directory: "边界空格目录 ",
      },
    ] as const;
    for (const [index, item] of cases.entries()) {
      await page.setViewportSize(item.viewport);
      await connectOn(page, "/rules?section=classificationPolicies");
      const id = `harness-picker-${index}`;
      const name = `目录确认 ${index + 1}`;
      await page.getByRole("button", { name: "添加分类规则" }).click();
      const dialog = page.getByRole("dialog", { name: "添加分类规则" });
      await dialog.getByLabel(/^ID/).fill(id);
      await dialog.getByLabel(/^名称/).fill(name);
      await dialog.getByRole("button", { name: "添加规则" }).click();
      const subdialog = dialog.getByRole("dialog", { name: "添加规则" });
      await subdialog.getByRole("button", { name: "动画电影" }).click();
      await subdialog.getByLabel("相对路径").fill("不存在/待确认");
      const calls = recordApiCalls(page);
      await subdialog.getByRole("button", { name: "浏览目录" }).click();
      const picker = page.getByRole("dialog", { name: "选择相对目录" });
      await expect(picker.getByText(/目录不存在/)).toBeVisible();
      await picker.getByRole("button", { name: "从库根开始浏览" }).click();
      await picker
        .getByRole("button", { name: "Rules Picker", exact: true })
        .click();
      const entry = picker.locator(
        `[data-directory-path="Rules Picker/${item.directory}"]`,
      );
      await expect(entry).toBeVisible();
      await entry.click();
      await expect(
        picker.getByText("此目录下没有可选子目录；可直接选择当前目录。"),
      ).toBeVisible();
      // The list row, the current-directory confirmation and the manual path
      // keep separate layout rows; the list must never paint over the button.
      const listBox = await picker
        .locator(".mf-rules-directory-list")
        .boundingBox();
      const choose = picker.getByRole("button", {
        name: "选择当前目录",
        exact: true,
      });
      const chooseBox = await choose.boundingBox();
      const manualBox = await picker
        .getByLabel("要使用的相对目录")
        .boundingBox();
      expect(listBox).not.toBeNull();
      expect(chooseBox).not.toBeNull();
      expect(manualBox).not.toBeNull();
      expect(chooseBox!.y).toBeGreaterThanOrEqual(
        listBox!.y + listBox!.height - 1,
      );
      expect(manualBox!.y).toBeGreaterThanOrEqual(
        chooseBox!.y + chooseBox!.height - 1,
      );
      await choose.click();
      await expect(picker).toHaveCount(0);
      await expect(subdialog.getByLabel("相对路径")).toHaveValue(
        `Rules Picker/${item.directory}`,
      );
      // Browsing, selecting and confirming read the real directory only.
      expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);

      await subdialog
        .getByRole("button", { name: "添加", exact: true })
        .click();
      await expect(subdialog).toHaveCount(0);
      await dialog.getByRole("button", { name: "保存" }).click();
      await expect(dialog).toHaveCount(0);
      // The explicit save persists the exact selected path; reopening the
      // published Active reads it back unchanged.
      await page
        .getByRole("searchbox", { name: "搜索名称、ID 或摘要" })
        .fill(name);
      const row = page.getByRole("row", { name: new RegExp(name) });
      await expect(row).toBeVisible();
      await row.getByRole("button", { name: "编辑" }).click();
      const reopened = page.getByRole("dialog", {
        name: `编辑分类规则 · ${name}`,
      });
      await reopened.getByRole("button", { name: "编辑规则 1" }).click();
      await expect(reopened.getByLabel("相对路径")).toHaveValue(
        `Rules Picker/${item.directory}`,
      );
      await discardOpenCard(page);
    }
  });

  test("overview type-binding Add, Edit and Copy keep fields without small section titles", async ({
    page,
  }) => {
    await connectOn(page, "/rules");
    const expectCompleteCard = async (dialog: Locator) => {
      await expect(dialog.getByLabel(/^ID/)).toBeVisible();
      await expect(dialog.getByLabel(/^名称/)).toBeVisible();
      for (const label of [
        "识别类型",
        "元数据策略",
        "命名规则",
        "分类规则",
        "整理策略",
        "优先级",
      ]) {
        await expect(dialog.getByLabel(label, { exact: true })).toBeVisible();
      }
      await expect(
        dialog.getByRole("checkbox", { name: "启用", exact: true }),
      ).toBeVisible();
      for (const title of ["基本信息", "识别类型与策略引用", "状态"]) {
        await expect(dialog.getByText(title, { exact: true })).toHaveCount(0);
      }
      await expect(dialog.locator("legend")).toHaveCount(0);
      await expect(
        dialog.getByText("复用下游策略不会改变识别类型。", { exact: true }),
      ).toBeVisible();
    };

    await page.getByRole("button", { name: "添加类型策略" }).click();
    const add = page.getByRole("dialog", { name: "添加类型策略" });
    await expectCompleteCard(add);
    await add.getByRole("button", { name: "取消", exact: true }).click();

    const row = page.getByRole("row", { name: /type-C/ });
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    const edit = page.getByRole("dialog", {
      name: "编辑类型策略 · type-C",
    });
    await expectCompleteCard(edit);
    await edit.getByRole("button", { name: "取消", exact: true }).click();

    await row.getByRole("button", { name: "复制", exact: true }).click();
    const copy = page.getByRole("dialog", {
      name: "复制类型策略 · type-C",
    });
    await expectCompleteCard(copy);
    await copy.getByRole("button", { name: "取消", exact: true }).click();
  });

  test("a new recognition rule corrects its empty AND group and round-trips source conditions", async ({
    page,
  }) => {
    let createRequests = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname.endsWith(
          "/api/operations/rules/objects/recognitionRules",
        )
      ) {
        createRequests += 1;
      }
    });
    await connectOn(page, "/rules?section=recognitionRules");
    await page.getByRole("button", { name: "添加识别规则" }).click();
    const dialog = page.getByRole("dialog", { name: "添加识别规则" });
    await expect(dialog.getByLabel("条件类型")).toHaveValue("logical");
    await expect(dialog.getByLabel("组合方式")).toHaveValue("and");
    await expect(
      dialog.getByRole("button", { name: "+ 添加条件" }),
    ).toBeVisible();
    await dialog.getByLabel(/^ID/).fill("patch-condition-roundtrip");
    await dialog.getByLabel(/^名称/).fill("界面条件规则");
    await dialog.getByLabel("识别类型", { exact: true }).selectOption("C");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      dialog.getByText("请至少添加一个条件，或将组合方式改为「始终匹配」。", {
        exact: true,
      }),
    ).toBeVisible();
    expect(createRequests).toBe(0);
    await expect(dialog.getByLabel(/^ID/)).toHaveValue(
      "patch-condition-roundtrip",
    );
    await expect(dialog.getByLabel(/^名称/)).toHaveValue("界面条件规则");
    await expect(dialog.getByLabel("识别类型", { exact: true })).toHaveValue(
      "C",
    );

    await dialog.getByRole("button", { name: "+ 添加条件" }).click();
    await dialog.getByLabel("条件值", { exact: true }).fill("Roundtrip");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(createRequests).toBe(1);

    const search = page.getByRole("searchbox", {
      name: "搜索名称、ID 或摘要",
    });
    await search.fill("界面条件规则");
    const row = page.getByRole("row", { name: /界面条件规则/ });
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    const edit = page.getByRole("dialog", {
      name: "编辑识别规则 · 界面条件规则",
    });
    await expect(edit.getByLabel("组合方式")).toHaveValue("and");
    await expect(
      edit.getByRole("combobox", { name: "字段", exact: true }),
    ).toHaveValue("filename");
    await expect(
      edit.getByRole("combobox", { name: "运算符", exact: true }),
    ).toHaveValue("equals");
    await expect(edit.getByLabel("条件值", { exact: true })).toHaveValue(
      "Roundtrip",
    );

    await edit.getByLabel("组合方式").selectOption("always");
    await expect(edit.getByRole("button", { name: "+ 添加条件" })).toHaveCount(
      0,
    );
    await edit.getByRole("button", { name: "保存", exact: true }).click();
    await expect(edit).toHaveCount(0);
    await row.getByRole("button", { name: "复制", exact: true }).click();
    const copy = page.getByRole("dialog", {
      name: "复制识别规则 · 界面条件规则",
    });
    await expect(copy.getByLabel("组合方式")).toHaveValue("always");
    await expect(copy.getByRole("button", { name: "+ 添加条件" })).toHaveCount(
      0,
    );
    await copy.getByLabel("条件类型").selectOption("atomic");
    await expect(
      copy.getByRole("combobox", { name: "字段", exact: true }),
    ).toBeVisible();
    await expect(
      copy.getByRole("combobox", { name: "运算符", exact: true }),
    ).toBeVisible();
    await expect(copy.getByLabel("条件值", { exact: true })).toBeVisible();
    await discardOpenCard(page);
  });

  test("six families share the Files switch geometry in all modes, themes and narrow layouts", async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    await connectOn(page, "/rules");
    await page.goto("/resourcelib/files");
    await expect(
      page.getByRole("heading", { name: "文件", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "+ 添加资源库", exact: true })
      .first()
      .click();
    const library = page.getByRole("dialog", { name: "添加资源库" });
    const reference = await library
      .locator("#mf-library-enabled")
      .evaluate((input) => {
        const style = getComputedStyle(input);
        const row = input.closest("label");
        return {
          width: style.width,
          height: style.height,
          gap: row === null ? "" : getComputedStyle(row).gap,
        };
      });
    expect(reference).toEqual({ width: "42px", height: "24px", gap: "9px" });

    const selectScheme = async (scheme: "dark" | "light") => {
      await page.goto("/configuration?panel=appearance");
      const choice = page.getByRole("radio", {
        name: scheme === "dark" ? /影院深色/ : /通透浅色/,
      });
      await choice.click();
      await expect(choice).toBeChecked();
      await expect(page.locator("html")).toHaveAttribute(
        "data-appearance-scheme",
        scheme,
      );
    };
    const families = [
      { path: "/rules?section=recognitionRules", add: "添加识别规则" },
      { path: "/rules", add: "添加类型策略" },
      { path: "/rules?section=recognitionTypes", add: "添加识别类型" },
      { path: "/rules?section=metadataPolicies", add: "添加元数据策略" },
      { path: "/rules?section=namingPolicies", add: "添加命名规则" },
      { path: "/rules?section=classificationPolicies", add: "添加分类规则" },
    ] as const;
    const scenes = [
      { scheme: "dark", width: 1440, height: 900 },
      { scheme: "light", width: 1440, height: 900 },
      { scheme: "dark", width: 390, height: 520 },
      { scheme: "light", width: 390, height: 520 },
    ] as const;

    for (const [sceneIndex, scene] of scenes.entries()) {
      await page.setViewportSize({ width: scene.width, height: scene.height });
      await selectScheme(scene.scheme);
      for (const [familyIndex, family] of families.entries()) {
        const modes = sceneIndex === 0 ? ["add", "edit", "copy"] : ["add"];
        for (const mode of modes) {
          await connectOn(page, family.path);
          if (mode === "add") {
            await page
              .getByRole("button", { name: family.add, exact: true })
              .click();
          } else {
            const row = page
              .getByRole("row")
              .filter({
                has: page.getByRole("button", { name: "编辑", exact: true }),
              })
              .first();
            await row
              .getByRole("button", {
                name: mode === "edit" ? "编辑" : "复制",
                exact: true,
              })
              .click();
          }
          const dialog = page.getByRole("dialog").last();
          const input = dialog.getByRole("checkbox", {
            name: "启用",
            exact: true,
          });
          await expect(input).toBeVisible();
          const state = dialog.locator(".mf-rules-switch-text");
          await expect(state).toHaveCount(1);
          await expect(state).toHaveText(mode === "copy" ? "停用" : "启用");
          await expect(dialog.getByText("已启用", { exact: true })).toHaveCount(
            0,
          );
          await expect(dialog.getByText("已停用", { exact: true })).toHaveCount(
            0,
          );
          const geometry = await input.evaluate((element) => {
            const style = getComputedStyle(element);
            const row = element.closest("label");
            if (row === null) throw new Error("enable switch has no label row");
            const rowStyle = getComputedStyle(row);
            return {
              width: style.width,
              height: style.height,
              gap: rowStyle.gap,
              display: rowStyle.display,
              alignItems: rowStyle.alignItems,
            };
          });
          expect(geometry).toEqual({
            ...reference,
            display: "flex",
            alignItems: "center",
          });
          if (sceneIndex === 0 && familyIndex === 0 && mode === "add") {
            await input.click();
            await expect(input).not.toBeChecked();
            await expect(state).toHaveText("停用");
            await input.press("Space");
            await expect(input).toBeChecked();
            await expect(state).toHaveText("启用");
          }
          if (family.add === "添加元数据策略" && mode === "add") {
            await input.scrollIntoViewIfNeeded();
            await page.screenshot({
              path: testInfo.outputPath(
                `rules-switch-${scene.scheme}-${scene.width}.png`,
              ),
            });
          }
          await dialog
            .getByRole("button", { name: "取消", exact: true })
            .click();
          await expect(dialog).toHaveCount(0);
        }
      }
    }

    await connectOn(page, "/rules?section=recognitionTypes");
    await page.getByRole("button", { name: "添加识别类型" }).click();
    const add = page.getByRole("dialog", { name: "添加识别类型" });
    await add.getByLabel(/^ID/).fill("patch-switch-readback");
    await add.getByLabel(/^名称/).fill("停用读回类型");
    const enabled = add.getByRole("checkbox", { name: "启用", exact: true });
    await enabled.focus();
    await enabled.press("Space");
    await expect(enabled).not.toBeChecked();
    await add.getByRole("button", { name: "保存", exact: true }).click();
    await expect(add).toHaveCount(0);
    await page
      .getByRole("searchbox", { name: "搜索名称、ID 或摘要" })
      .fill("patch-switch-readback");
    const savedRow = page.getByRole("row", {
      name: /patch-switch-readback/,
    });
    await savedRow.getByRole("button", { name: "编辑", exact: true }).click();
    const reopened = page.getByRole("dialog", {
      name: "编辑识别类型 · 停用读回类型",
    });
    const savedEnabled = reopened.getByRole("checkbox", {
      name: "启用",
      exact: true,
    });
    await expect(savedEnabled).not.toBeChecked();
    await expect(reopened.locator(".mf-rules-switch-text")).toHaveText("停用");
    await savedEnabled.click();
    await reopened.getByRole("button", { name: "取消", exact: true }).click();
    const discard = page.getByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    await discard
      .getByRole("button", { name: "放弃并关闭", exact: true })
      .click();
    await savedRow.getByRole("button", { name: "编辑", exact: true }).click();
    const cancelled = page.getByRole("dialog", {
      name: "编辑识别类型 · 停用读回类型",
    });
    await expect(
      cancelled.getByRole("checkbox", { name: "启用", exact: true }),
    ).not.toBeChecked();
    await cancelled.getByRole("button", { name: "取消", exact: true }).click();
  });
});
