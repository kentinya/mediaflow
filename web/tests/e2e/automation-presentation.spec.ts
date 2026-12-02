import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";
import { readFileSync } from "node:fs";
import {
  expectContentSizedDecisionCard,
  selectStoredScheme,
} from "./form-exit-geometry";

const prestartRecords = JSON.parse(
  readFileSync(
    new URL("../fixtures/automation-records-prestart.json", import.meta.url),
    "utf8",
  ),
);

// Built assets and isolated API fixtures only; no production media or settings.
for (const width of [1536, 390]) {
  test(`automation presentation stays readable at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: width === 1536 ? 1024 : 844 });
    await page.request.post("/__test__/reset-automation");
    await page.route(
      "**/api/operations/automation/records?*",
      async (route) => {
        await route.fulfill({ json: prestartRecords });
      },
    );
    await page.goto("/operations/automation");
    await submitSignIn(page, accountForToken("e2e-viewer-token"));
    const main = page.getByRole("main");
    const title = main.getByRole("heading", { name: "自动化", exact: true });
    await expect(title).toBeVisible();
    await expect(main.getByText("自动化", { exact: true })).toHaveCount(1);
    await expect(
      main.getByText(/统计范围：|统计时区：|skipped files/),
    ).toHaveCount(0);
    await expect(title).toHaveCSS("font-size", width === 390 ? "24px" : "30px");
    await expect(title).toHaveCSS("font-weight", "700");
    const search = main.getByRole("searchbox", { name: "搜索", exact: true });
    await expect(search).toBeVisible();
    expect(
      await search.evaluate((el) => el.getBoundingClientRect().height),
    ).toBeGreaterThanOrEqual(34);
    await search.focus();
    expect(
      await search.evaluate((el) => getComputedStyle(el).outlineStyle),
    ).toBe("solid");
    // Leaving the unchanged search field is not a filter change: the page it
    // already reflects is not re-submitted and the operator's view stays put.
    const urlBefore = page.url();
    await title.click();
    await expect(page).toHaveURL(urlBefore);
    const assertNoOverflow = async () => {
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
      ).toBe(true);
    };
    await assertNoOverflow();
    if (width === 1536) {
      expect(
        (await main
          .getByRole("table", { name: "自动化任务", exact: true })
          .boundingBox())!.y,
      ).toBeLessThan(450);
    }
    await page.screenshot({
      fullPage: true,
      path: testInfo.outputPath("definitions.png"),
    });

    await page.getByRole("button", { name: "执行记录", exact: true }).click();
    const records = page.getByRole("table", {
      name: "自动化执行记录",
      exact: true,
    });
    await expect(records).toBeVisible();
    const failed = records.getByRole("row").filter({ hasText: "missing" });
    const details = failed.getByRole("button");
    await expect(details).toHaveAttribute("aria-expanded", "false");
    await expect(failed.getByRole("button")).toHaveCount(1);
    await expect(
      records.locator(".mf-automation-record-row").getByRole("button"),
    ).toHaveCount(2);
    await expect(
      records.getByRole("button", {
        name: /打开任务中心运行|打开定义设置/,
        includeHidden: true,
      }),
    ).toHaveCount(0);
    await expect(
      records.getByRole("link", { includeHidden: true }),
    ).toHaveCount(0);
    expect((await failed.boundingBox())!.height).toBeLessThan(110);
    await assertNoOverflow();
    await page.screenshot({
      fullPage: true,
      path: testInfo.outputPath("records.png"),
    });
    const writes: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/") && request.method() !== "GET")
        writes.push(request.method());
    });
    const detailId = await details.getAttribute("aria-controls");
    await details.focus();
    await page.keyboard.press("Enter");
    const evidence = page.locator(`[id="${detailId}"]`);
    await expect(
      evidence.getByRole("heading", { name: "执行结果和时间" }),
    ).toBeVisible();
    await expect(
      evidence.getByRole("heading", { name: "失败原因" }),
    ).toBeVisible();
    await expect(
      evidence.getByRole("heading", { name: "下一步" }),
    ).toBeVisible();
    await expect(evidence.getByRole("heading")).toHaveCount(3);
    await expect(evidence.getByText("来源目录不存在")).toBeVisible();
    await expect(
      evidence.getByText("检查来源目录和自动化范围设置"),
    ).toBeVisible();
    await expect(
      evidence.getByText(
        /后续处理|恢复|scope_root_missing|before_formal_execution|retry/,
      ),
    ).toHaveCount(0);
    await evidence
      .getByRole("heading", { name: "失败原因" })
      .scrollIntoViewIfNeeded();
    await expect(evidence.getByText("来源目录不存在")).toBeInViewport();
    await evidence
      .getByText("检查来源目录和自动化范围设置")
      .scrollIntoViewIfNeeded();
    await expect(
      evidence.getByText("检查来源目录和自动化范围设置"),
    ).toBeInViewport();
    await assertNoOverflow();
    await page.screenshot({
      fullPage: true,
      path: testInfo.outputPath("record-detail.png"),
    });
    await expect(evidence.getByText("2026-01-01T12:00:00+00:00")).toHaveCount(
      2,
    );
    await expect(failed.getByRole("button")).toHaveCount(1);
    await expect(
      records.getByRole("button", {
        name: /打开任务中心运行|打开定义设置/,
        includeHidden: true,
      }),
    ).toHaveCount(0);
    await expect(
      records.getByRole("link", { includeHidden: true }),
    ).toHaveCount(0);
    await details.focus();
    await page.keyboard.press("Enter");
    await expect(evidence).toBeHidden();
    expect(writes).toEqual([]);

    await expect(
      main.getByRole("button", { name: "全局设置", exact: true }),
    ).toHaveCount(0);
    if (width === 390) {
      await page
        .getByRole("button", { name: "Open menu", exact: true })
        .click();
    }
    await page
      .getByRole("link", { name: "Configuration", exact: true })
      .click();
    const settings = page.getByRole("region", { name: "系统运行设置" });
    await expect(settings.getByLabel(/Worker 轮询间隔/)).toBeVisible();
    await expect(
      settings.getByRole("button", { name: "保存设置" }),
    ).toBeDisabled();
    await expect(
      main.getByText(/关于自动化引擎|调度与时区说明|配置示例/),
    ).toHaveCount(0);
    await expect(main.getByRole("region", { name: "自动化统计" })).toHaveCount(
      0,
    );
    await assertNoOverflow();
    await page.screenshot({
      fullPage: true,
      path: testInfo.outputPath("settings.png"),
    });
    expect(writes).toEqual([]);
  });
}

test("PATCH-20261107-1 removes the header refresh entry without skipping the create reads", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.request.post("/__test__/reset-automation");
  const requests: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/")
    ) {
      requests.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  await page.goto("/operations/automation");
  await submitSignIn(page, accountForToken("e2e-viewer-token"));
  const title = page.getByRole("heading", { name: "自动化", exact: true });
  await expect(title).toBeVisible();
  const header = page.locator(".mf-dashboard-head");
  // The standing refresh entry is gone from the workspace header.
  await expect(
    header.getByRole("button", { name: /^(刷新|刷新中…)$/ }),
  ).toHaveCount(0);

  await page.getByRole("link", { name: "新建自动化任务" }).click();
  await expect(
    page.getByRole("heading", { name: "新建自动化任务", exact: true }),
  ).toBeVisible();
  // Opening the card cannot add, disable or relabel the removed refresh
  // button; the header actions stay stable.
  await expect(
    header.getByRole("button", { name: /^(刷新|刷新中…)$/ }),
  ).toHaveCount(0);
  // The necessary list and create-authority reads still happen.
  await expect
    .poll(() =>
      requests.some(
        (entry) => entry === "GET /api/operations/automation/task-definitions",
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      requests.some(
        (entry) => entry === "GET /api/operations/automation/definitions",
      ),
    )
    .toBe(true);
  // Opening and rendering the card submits nothing.
  expect(requests.filter((entry) => !entry.startsWith("GET "))).toEqual([]);
  await page.screenshot({
    path: testInfo.outputPath("patch-automation-create.png"),
  });
});

test("PATCH-20261129-4 放弃未保存 keeps focus and the background isolated through both form-card handoffs", async ({
  page,
}) => {
  await page.request.post("/__test__/reset-automation");
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/") &&
      request.method() !== "GET"
    ) {
      writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  await page.goto("/operations/automation");
  await submitSignIn(page, accountForToken("e2e-viewer-token"));
  const entry = page.getByRole("link", { name: "新建自动化任务" });
  await entry.click();
  const form = page.getByRole("dialog");
  const name = form.getByLabel(/任务名称/);
  await expect(name).toBeVisible();
  await name.fill("未保存的交接焦点");
  await name.focus();
  await entry.evaluate((element) => {
    (window as unknown as { __exitEntry: Element }).__exitEntry = element;
  });

  // The original card keeps the keyboard and the inert background while its
  // own exit plays; the confirmation is not visible yet.
  const duringFormExit = await form
    .getByRole("button", { name: "取消", exact: true })
    .evaluate(
      (button) =>
        new Promise<{
          confirmation: boolean;
          focus: string;
          backgroundInert: boolean;
        }>((resolve) => {
          (button as HTMLElement).click();
          requestAnimationFrame(() => {
            const active = document.activeElement;
            const background = (window as unknown as { __exitEntry: Element })
              .__exitEntry;
            resolve({
              confirmation:
                document.querySelector("[role=alertdialog]") !== null,
              focus:
                active === document.body
                  ? "BODY"
                  : formContains(active)
                    ? "FORM"
                    : active?.tagName === "BUTTON"
                      ? "BUTTON"
                      : (active?.textContent?.trim().slice(0, 40) ?? ""),
              backgroundInert: background.closest("[inert]") !== null,
            });
            function formContains(node: Element | null): boolean {
              return (
                node !== null &&
                document.querySelector("[role=dialog]")?.contains(node) === true
              );
            }
          });
        }),
    );
  expect(duringFormExit.confirmation).toBe(false);
  expect(duringFormExit.backgroundInert).toBe(true);
  expect(duringFormExit.focus).toBe("FORM");

  const discard = page.getByRole("alertdialog", {
    name: "放弃未保存的修改？",
  });
  await expect(discard).toBeVisible();
  await expect(
    discard.getByRole("button", { name: "继续编辑", exact: true }),
  ).toBeFocused();

  // Continuing keeps the confirmation in charge until the original card is
  // ready again, then restores the exact field and draft. Click and sample in
  // one frame so a loaded CDP round-trip cannot outlast the 160ms handoff.
  const continueButton = discard.getByRole("button", {
    name: "继续编辑",
    exact: true,
  });
  const duringReturn = await continueButton.evaluate(
    (button) =>
      new Promise<{
        confirmation: boolean;
        focus: string;
        backgroundInert: boolean;
      }>((resolve) => {
        (button as HTMLElement).click();
        requestAnimationFrame(() => {
          const alert = document.querySelector("[role=alertdialog]");
          const active = document.activeElement;
          const background = (window as unknown as { __exitEntry: Element })
            .__exitEntry;
          resolve({
            confirmation: alert !== null,
            focus:
              active === document.body
                ? "BODY"
                : alert?.contains(active)
                  ? "CONFIRM"
                  : (active?.tagName ?? ""),
            backgroundInert: background.closest("[inert]") !== null,
          });
        });
      }),
  );
  expect(duringReturn.confirmation).toBe(true);
  expect(duringReturn.focus).toBe("CONFIRM");
  expect(duringReturn.backgroundInert).toBe(true);
  await expect(form).toBeVisible();
  await expect(name).toHaveValue("未保存的交接焦点");
  await expect(name).toBeFocused();

  // The ordinary in-app choice uses the close vocabulary; discarding returns
  // focus to the exact create entry and submits nothing.
  await form.getByRole("button", { name: "取消", exact: true }).click();
  await expect(discard).toBeVisible();
  await expect(
    discard.getByRole("button", { name: "放弃并关闭" }),
  ).toBeVisible();
  await discard.getByRole("button", { name: "放弃并关闭" }).click();
  await expect(form).toHaveCount(0);
  await expect(entry).toBeFocused();
  expect(writes).toEqual([]);
});

for (const scheme of ["light", "dark"] as const) {
  test(`PATCH-20261129-4 放弃未保存 keeps the Automation decision card content-sized at 390x520 (${scheme})`, async ({
    page,
  }) => {
    await page.request.post("/__test__/reset-automation");
    await page.setViewportSize({ width: 390, height: 520 });
    await selectStoredScheme(page, scheme);
    const writes: string[] = [];
    page.on("request", (request) => {
      if (
        request.url().includes("/api/") &&
        !request.url().includes("/api/auth/") &&
        request.method() !== "GET"
      ) {
        writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
      }
    });
    await page.goto("/operations/automation");
    await submitSignIn(page, accountForToken("e2e-viewer-token"));
    await expect(page.locator("html")).toHaveAttribute(
      "data-appearance-scheme",
      scheme,
    );

    const entry = page.getByRole("link", { name: "新建自动化任务" });
    await entry.click();
    const form = page.getByRole("dialog");
    const name = form.getByLabel(/任务名称/);
    await expect(name).toBeVisible();
    await name.fill("窄屏自动化草稿");
    await name.evaluate((element) =>
      (element as HTMLInputElement).setSelectionRange(1, 3),
    );
    await form.getByRole("button", { name: "取消", exact: true }).click();

    const confirmation = await expectContentSizedDecisionCard(page, 520);
    await expect(
      confirmation.getByRole("button", { name: "继续编辑", exact: true }),
    ).toBeFocused();
    await confirmation
      .getByRole("button", { name: "继续编辑", exact: true })
      .click();
    await expect(confirmation).toHaveCount(0);
    await expect(form).toBeVisible();
    await expect
      .poll(() =>
        name.evaluate((element) => ({
          value: (element as HTMLInputElement).value,
          start: (element as HTMLInputElement).selectionStart,
          end: (element as HTMLInputElement).selectionEnd,
          focused: element === document.activeElement,
        })),
      )
      .toEqual({
        value: "窄屏自动化草稿",
        start: 1,
        end: 3,
        focused: true,
      });

    await form.getByRole("button", { name: "取消", exact: true }).click();
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole("button", { name: "放弃并关闭" }).click();
    await expect(form).toHaveCount(0);
    await expect(entry).toBeFocused();
    expect(writes).toEqual([]);
  });
}

async function openCreateFromStorage(page: Page) {
  await page.request.post("/__test__/reset-automation");
  await page.request.post("/__test__/reset-storage");
  await page.goto("/storage");
  await submitSignIn(page, accountForToken("e2e-viewer-token"));
  await expect(page).toHaveURL(/\/storage$/);
  await expect(page.getByRole("heading", { name: "存储管理" })).toBeVisible();
  await page.getByRole("link", { name: "Automation", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/automation(\?.*)?$/);
  await expect(
    page.getByRole("heading", { name: "自动化", exact: true }),
  ).toBeVisible();
  const listUrl = page.url();
  const listIndex = await page.evaluate(
    () =>
      (window.history.state as { __TSR_index?: number } | null)?.__TSR_index ??
      null,
  );
  await page.getByRole("link", { name: "新建自动化任务" }).click();
  const form = page.getByRole("dialog");
  await expect(
    form.getByRole("heading", { name: "新建自动化任务", exact: true }),
  ).toBeVisible();
  const createUrl = page.url();
  const createIndex = await page.evaluate(
    () =>
      (window.history.state as { __TSR_index?: number } | null)?.__TSR_index ??
      null,
  );
  await form.getByLabel(/任务名称/).fill("重复历史草稿");
  return { form, listUrl, createUrl, listIndex, createIndex };
}

for (const [extra, decision] of [
  ["back", "discard"],
  ["back", "continue"],
  ["forward", "discard"],
  ["forward", "continue"],
] as const) {
  test(`PATCH-20261129-4 放弃未保存 keeps the first held destination after a second ${extra} and ${decision}`, async ({
    page,
  }) => {
    const writes: string[] = [];
    page.on("request", (request) => {
      if (
        request.url().includes("/api/") &&
        !request.url().includes("/api/auth/") &&
        request.method() !== "GET"
      ) {
        writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
      }
    });
    const { form, listUrl, createUrl, listIndex, createIndex } =
      await openCreateFromStorage(page);

    // The first browser Back is the retained destination. The blocker sends
    // the document back to the form address while the decision is open, so a
    // later history gesture cannot silently change that destination.
    await page.evaluate(() => window.history.back());
    const confirmation = page.getByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    await expect(confirmation).toBeVisible();
    await expect(page).toHaveURL(createUrl);
    await page.evaluate((direction) => window.history[direction](), extra);
    await page.waitForTimeout(120);
    await expect(page).toHaveURL(createUrl);
    await expect(confirmation).toBeVisible();

    if (decision === "discard") {
      await confirmation.getByRole("button", { name: "放弃并离开" }).click();
      await expect(page).toHaveURL(listUrl);
      // The first Back entry itself is released, not duplicated by a push.
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window.history.state as { __TSR_index?: number } | null)
                ?.__TSR_index ?? null,
          ),
        )
        .toBe(listIndex);
      await expect(
        page.getByRole("heading", { name: "自动化", exact: true }),
      ).toBeVisible();
      await expect(form).toHaveCount(0);
    } else {
      await confirmation
        .getByRole("button", { name: "继续编辑", exact: true })
        .click();
      await expect(page).toHaveURL(createUrl);
      expect(createIndex).toBe(
        listIndex === null ? null : (listIndex as number) + 1,
      );
      await expect(form).toBeVisible();
      await expect(form.getByLabel(/任务名称/)).toHaveValue("重复历史草稿");
    }
    expect(writes).toEqual([]);
  });
}
