import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  authorityIdentity,
  normalizeRuleFormAuthority,
} from "../../src/entities/rules/rules-form";
import { accountForToken, submitSignIn } from "./auth";
import {
  applyInventoryScrollViewport,
  captureKeyboardInventoryState,
  captureVisibleInventoryRows,
  enterSettingsFromInventory,
  expectSameKeyboardInventoryState,
  expectSameVisibleInventoryRows,
  focusRowControlByTab,
  inventoryScrollViewports,
  waitForReturnedInventoryRows,
  type FocusedRowControl,
  type KeyboardInventoryState,
} from "./inventory-scroll-return";

/**
 * Rules browser journeys through the production Python API and built Web
 * artifact, with isolated SQLite and temporary local media roots.
 */
const ADMIN_TOKEN = "harness-admin-token";

async function connectOn(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  await expect(
    page.getByRole("heading", { name: "整理规则", exact: true }),
  ).toBeVisible();
}

function recordApiCalls(page: Page): {
  readonly method: string;
  readonly path: string;
  readonly search: string;
}[] {
  const calls: { method: string; path: string; search: string }[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) {
      calls.push({
        method: request.method(),
        path: url.pathname,
        search: url.search,
      });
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

async function addNamingPolicy(page: Page, id: string, name: string) {
  await page.getByRole("button", { name: "添加命名规则", exact: true }).click();
  const card = page.getByRole("dialog", { name: "添加命名规则" });
  await card.getByLabel(/^ID/).fill(id);
  await card.getByLabel(/^名称/).fill(name);
  await card.getByRole("button", { name: "保存", exact: true }).click();
  await expect(card).toHaveCount(0);
  return page
    .getByRole("listitem")
    .filter({ has: page.locator(`code[title="ID ${id}"]`) });
}

test.describe("Rules workspace experience (real Python)", () => {
  test("published policy IDs survive explicit edit links and inventory refresh", async ({
    page,
  }) => {
    const inventory = "/rules?section=namingPolicies";
    await connectOn(page, inventory);
    const subjectsCreatedInList = [
      ["策略一&b)#?", "特殊字符规则"],
      ["_internal", "下划线规则"],
      ["bad%ZZ.js", "百分号规则"],
    ] as const;
    for (const [id, name] of subjectsCreatedInList)
      await addNamingPolicy(page, id, name);
    const imported = ["🎬".repeat(64), "已发布的 Unicode 上限规则"] as const;
    const rulesApi = "/api/operations/rules";
    const authority = await page.request.get(`${rulesApi}/form-authority`);
    expect(authority.ok()).toBe(true);
    const { active, families } = normalizeRuleFormAuthority(
      await authority.json(),
    );
    const published = await page.request.post(
      `${rulesApi}/objects/namingPolicies`,
      {
        headers: { Origin: new URL(page.url()).origin },
        data: {
          object: {
            ...families.namingPolicies.values,
            id: imported[0],
            name: imported[1],
          },
          ...authorityIdentity(active),
        },
      },
    );
    expect(published.ok(), await published.text()).toBe(true);
    await page.reload();
    const calls = recordApiCalls(page);

    for (const [id, name] of [...subjectsCreatedInList, imported]) {
      if (id === "_internal")
        await page.setViewportSize({ width: 390, height: 520 });
      const row = page.getByRole("listitem").filter({ hasText: name });
      const edit = row.getByRole("button", { name: "编辑", exact: true });
      const card = page.getByRole("dialog", { name: `编辑命名规则 · ${name}` });

      await edit.click();
      await expect(card.getByLabel(/^ID/)).toHaveValue(id);
      await discardOpenCard(page);
      await expect(edit).toBeFocused();

      const link = `/rules/edit/namingPolicies/${encodeURIComponent(id)}`;
      const navigation = await page.goto(link);
      expect(navigation?.status()).toBe(200);
      expect(navigation?.headers()["content-type"]).toContain("text/html");
      await expect(card.getByLabel(/^ID/)).toHaveValue(id);

      await expect(page).toHaveURL(new URL(inventory, page.url()).href);
      await page.reload();
      await expect(row).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);

      await page.goto(link);
      await expect(card.getByLabel(/^ID/)).toHaveValue(id);
      await discardOpenCard(page);
      await expect(row).toBeVisible();
    }
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  test("policy card identities and actions fit at desktop and narrow widths", async ({
    page,
  }) => {
    await connectOn(page, "/rules");
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 520 });
      for (const section of [
        "metadataPolicies",
        "namingPolicies",
        "classificationPolicies",
        "organizePolicies",
      ]) {
        await page.goto(`/rules?section=${section}`);
        const row = page.locator("[data-rule-row]").first();
        await expect(
          row.locator(".mf-workspace-card-identity h3"),
        ).toBeVisible();
        await expect(
          row.locator(".mf-workspace-card-identity code"),
        ).toBeVisible();
        await expect(row.getByRole("button", { name: "编辑" })).toBeVisible();
        expect(
          await row.evaluate((node) => node.scrollWidth - node.clientWidth),
        ).toBeLessThanOrEqual(1);
      }
    }
  });

  test("organize policy cards have no fabricated state", async ({ page }) => {
    await connectOn(page, "/rules?section=organizePolicies");
    const list = page.getByRole("list", { name: "整理策略清单" });
    await expect(list.getByRole("listitem").first()).toBeVisible();
    await expect(list.getByText(/已启用|已停用|暂无引用/)).toHaveCount(0);
    await expect(page.getByRole("searchbox")).toHaveCount(0);
  });

  test("[PATCH-20261215-1] 四类策略：停用和移除确认保留窄屏清单，按实际发布读回", async ({
    page,
  }) => {
    await connectOn(page, "/rules?section=namingPolicies");
    const row = await addNamingPolicy(page, "policy-lifecycle", "生命周期");
    await page.setViewportSize({ width: 390, height: 300 });
    const calls = recordApiCalls(page);
    const trigger = row.getByRole("button", { name: "停用", exact: true });
    await trigger.click();
    const disable = page.getByRole("dialog", { name: "停用命名规则" });
    await expect(disable).toContainText("生命周期 · policy-lifecycle");
    await expect(
      disable.getByRole("button", { name: "确认停用" }),
    ).toBeInViewport();
    await disable.getByRole("button", { name: "取消" }).click();
    await expect(trigger).toBeFocused();
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
    await trigger.click();
    await disable.getByRole("button", { name: "确认停用" }).click();
    await expect(row.getByText("已停用", { exact: true })).toBeVisible();
    await expect(page.getByText("「生命周期」已停用")).toBeVisible();

    await row.getByRole("button", { name: "启用", exact: true }).click();
    await page
      .getByRole("dialog", { name: "启用命名规则" })
      .getByRole("button", { name: "确认启用" })
      .click();
    await expect(row.getByText("已启用", { exact: true })).toBeVisible();
    await row.getByRole("button", { name: "移除", exact: true }).click();
    await page
      .getByRole("dialog", { name: "移除命名规则" })
      .getByRole("button", { name: "确认移除" })
      .click();
    await expect(row).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.activeElement?.matches(
              "[data-rules-list-entry^='edit:']",
            ) ?? false,
        ),
      )
      .toBe(true);
    expect(
      calls.filter((call) => call.method !== "GET").map((call) => call.method),
    ).toEqual(["POST", "POST", "DELETE"]);
  });

  test("四类策略：慢读同卡，丢失写响应后只核对原回执", async ({
    page,
  }, testInfo) => {
    await connectOn(page, "/rules?section=namingPolicies");
    await page.setViewportSize({ width: 390, height: 520 });
    const calls = recordApiCalls(page);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      "**/api/operations/rules/form-authority",
      async (route) => {
        const real = await route.fetch();
        await hold;
        await route.fulfill({ response: real });
      },
      { times: 1 },
    );
    await page.getByRole("button", { name: "添加命名规则" }).click();
    const card = page.getByRole("dialog", { name: "添加命名规则" });
    await expect(card.getByText("加载中")).toBeVisible();
    const shell = await card.elementHandle();
    await page.screenshot({
      path: testInfo.outputPath("policy-390-loading.png"),
    });
    release();
    await expect(
      card.locator(".mf-recognition-opening-status.is-leaving"),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("policy-390-handoff.png"),
    });
    await card.getByLabel(/^ID/).fill("lost-policy-receipt");
    await card.getByLabel(/^名称/).fill("丢失策略回执");
    expect(
      await shell?.evaluate(
        (node) => node === document.querySelector('[role="dialog"]'),
      ),
    ).toBe(true);
    const endpoint = "**/api/operations/rules/objects/namingPolicies";
    let reply: { revisionId: string; submissionId: string };
    const fetchOriginal = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname.endsWith("/objects/namingPolicies"),
    );
    await page.route(
      endpoint,
      async (route) => {
        const real = await route.fetch();
        expect(real.status()).toBe(200);
        reply = await real.json();
        await route.abort("failed");
      },
      { times: 1 },
    );
    const save = card.getByRole("button", { name: "保存", exact: true });
    await card.evaluate(async (node) => {
      await Promise.all(
        node.getAnimations().map((animation) => animation.finished),
      );
    });
    await page.screenshot({
      path: testInfo.outputPath("policy-390-ready.png"),
    });
    await save.click();
    const sent = (await fetchOriginal).postDataJSON();
    await expect(page.getByText("「丢失策略回执」添加成功")).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("policy-390-completed.png"),
    });
    const row = page.getByRole("listitem", { name: /lost-policy-receipt/ });
    await expect(row).toBeVisible();
    const editEntry = row.getByRole("button", { name: "编辑", exact: true });
    const list = page.getByRole("list", { name: "命名规则清单" });
    await editEntry.scrollIntoViewIfNeeded();
    expect(
      await list.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
    await editEntry.click();
    const edit = page.getByRole("dialog", { name: /编辑命名规则/ });
    await edit.getByLabel(/^名称/).fill("后续已修改");
    await edit.getByRole("button", { name: "保存", exact: true }).click();
    await expect(row).toContainText("后续已修改");
    await expect(editEntry).toBeFocused();
    expect(
      await list.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
    const receipts = calls.filter((call) =>
      call.path.endsWith("/objects/submission"),
    );
    expect(receipts).toHaveLength(1);
    expect(new URLSearchParams(receipts[0].search).get("submissionId")).toBe(
      sent.submissionId,
    );
    const outcome = await page.request.get(
      `/api/operations/rules/objects/submission?submissionId=${sent.submissionId}`,
    );
    expect(await outcome.json()).toEqual(reply!);
    expect(
      calls.filter((call) => call.method !== "GET").map((call) => call.method),
    ).toEqual(["POST", "PUT"]);
  });

  test("[PATCH-20261215-1] 四类策略：移除回执断连到达期限，后续刷新只读当前清单", async ({
    page,
  }, testInfo) => {
    await connectOn(page, "/rules?section=namingPolicies");
    const row = await addNamingPolicy(page, "policy-remove-late", "移除超时");
    const calls = recordApiCalls(page);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let upstream = 0;
    let originalSubmission = "";
    const receiptReads: URL[] = [];
    await page.route(
      "**/api/operations/rules/objects/submission?*",
      async (route) => {
        receiptReads.push(new URL(route.request().url()));
        await route.abort("failed");
      },
    );
    await page.route(
      "**/api/operations/rules/objects/namingPolicies/policy-remove-late",
      async (route) => {
        if (route.request().method() !== "DELETE") return route.continue();
        originalSubmission = route.request().postDataJSON().submissionId;
        const real = await route.fetch();
        upstream = real.status();
        await hold;
        await route.fulfill({ response: real });
      },
    );
    await row.getByRole("button", { name: "移除", exact: true }).click();
    const card = page.getByRole("dialog", { name: "移除命名规则" });
    await card.getByRole("button", { name: "确认移除" }).click();
    await expect(card.getByRole("button", { name: "正在移除" })).toBeVisible();
    await expect(page.locator(".mf-storage-success-toast")).toHaveText(
      "操作超时，请以实际页面为准",
    );
    await expect(card).toHaveCount(0);
    expect(upstream).toBe(200);
    await page.screenshot({
      path: testInfo.outputPath("policy-remove-timeout.png"),
    });
    expect(originalSubmission).toBeTruthy();
    expect(receiptReads.length).toBeGreaterThan(0);
    expect(
      receiptReads.every(
        (url) => url.searchParams.get("submissionId") === originalSubmission,
      ),
    ).toBe(true);
    const receiptsAtTimeout = receiptReads.length;
    const received = page.waitForResponse(
      (response) => response.request().method() === "DELETE",
    );
    release();
    await received;
    await page.waitForTimeout(250);
    expect(receiptReads).toHaveLength(receiptsAtTimeout);
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "命名规则", exact: true }),
    ).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(page.locator(".mf-storage-success-toast")).toHaveCount(0);
    await page.reload();
    await expect(row).toHaveCount(0);
    expect(receiptReads).toHaveLength(receiptsAtTimeout);
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(1);
  });

  test("[PATCH-20261215-1] 四类策略：六种提交都在期限收卡，重开及刷新不重送", async ({
    page,
    browser,
  }, testInfo) => {
    test.setTimeout(55_000);
    const path = "/rules?section=namingPolicies";
    const base = "/api/operations/rules/objects/namingPolicies";
    await connectOn(page, path);
    await addNamingPolicy(page, "policy-timeout-row", "超时源");
    const disabled = await addNamingPolicy(
      page,
      "policy-timeout-disabled",
      "超时启用源",
    );
    await disabled.getByRole("button", { name: "停用", exact: true }).click();
    await page.getByRole("button", { name: "确认停用", exact: true }).click();
    await expect(disabled.getByText("已停用", { exact: true })).toBeVisible();

    const actions = [
      { verb: "添加", method: "POST", endpoint: base, form: true },
      {
        verb: "编辑",
        method: "PUT",
        endpoint: `${base}/policy-timeout-row`,
        form: true,
      },
      { verb: "复制", method: "POST", endpoint: base, form: true },
      {
        verb: "启用",
        method: "POST",
        endpoint: `${base}/policy-timeout-disabled/state/enable`,
        form: false,
      },
      {
        verb: "停用",
        method: "POST",
        endpoint: `${base}/policy-timeout-row/state/disable`,
        form: false,
      },
      {
        verb: "移除",
        method: "DELETE",
        endpoint: `${base}/policy-timeout-row`,
        form: false,
      },
    ] as const;
    // Each browser has its own authenticated session, against the same real
    // Active. Delay delivery of the requests, not the Rules clock or API.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const contexts = await Promise.all(actions.map(() => browser.newContext()));
    try {
      const journeys = await Promise.all(
        actions.map(async (action, index) => {
          const tab = await contexts[index].newPage();
          await connectOn(tab, path);
          await tab.setViewportSize({ width: 390, height: 520 });
          const calls = recordApiCalls(tab);
          const { verb, method, endpoint, form } = action;
          const row = tab.getByRole("listitem", {
            name:
              verb === "启用"
                ? /policy-timeout-disabled/
                : /policy-timeout-row/,
          });
          const entry =
            verb === "添加"
              ? tab.getByRole("button", { name: "添加命名规则", exact: true })
              : row.getByRole("button", { name: verb, exact: true });
          await tab.route(
            (url) => url.pathname === endpoint,
            async (route) => {
              if (route.request().method() !== method) return route.continue();
              await held;
              await route.continue();
            },
          );
          await entry.click();
          const card = tab.getByRole("dialog", {
            name: new RegExp(`^${verb}命名规则`),
          });
          if (form) {
            if (verb !== "编辑")
              await card
                .getByLabel(/^ID/)
                .fill(`policy-timeout-${verb === "添加" ? "add" : "copy"}`);
            await card.getByLabel(/^名称/).fill(`保留到期限：${verb}`);
          }
          const received = tab.waitForResponse(
            (response) =>
              response.request().method() === method &&
              new URL(response.url()).pathname === endpoint,
          );
          await card
            .getByRole("button", {
              name: form ? "保存" : `确认${verb}`,
              exact: true,
            })
            .click();
          await expect(
            card.getByRole("button", {
              name: form ? "正在保存" : `正在${verb}`,
              exact: true,
            }),
          ).toBeVisible();
          await expect(tab.locator(".mf-storage-success-toast")).toHaveText(
            "操作超时，请以实际页面为准",
          );
          await expect(card).toHaveCount(0);
          await expect(tab).toHaveURL(/\/rules\?section=namingPolicies$/);
          await tab.screenshot({
            path: testInfo.outputPath(`期限-${verb}.png`),
          });
          const writes = () => calls.filter((call) => call.method !== "GET");
          const receipts = () =>
            calls.filter((call) => call.path.endsWith("/objects/submission"));
          expect(writes()).toHaveLength(1);
          // Both form saves and lifecycle commands reconcile their exact
          // original request while waiting; all lookups use that submission.
          expect(receipts().length).toBeGreaterThan(0);
          expect(
            receipts().every(
              (call) =>
                new URLSearchParams(call.search).get("submissionId") !== null,
            ),
          ).toBe(true);
          const reads = receipts().length;
          await entry.click();
          await expect(card).toBeVisible();
          if (form)
            await expect(card.getByLabel(/^名称/)).not.toHaveValue(
              `保留到期限：${verb}`,
            );
          await card.getByRole("button", { name: "取消", exact: true }).click();
          await expect(card).toHaveCount(0);
          return { tab, card, received, writes, receipts, reads };
        }),
      );
      release();
      const results = await Promise.all(
        journeys.map(
          async ({ tab, card, received, writes, receipts, reads }) => {
            const response = await received;
            const result = await response.json();
            expect(result.state).toMatch(/^(COMMITTED|NOT_COMMITTED)$/);
            if (result.state === "NOT_COMMITTED")
              expect([
                "configuration_version_conflict",
                "rules_object_not_found",
              ]).toContain(result.failure.code);
            await tab.reload();
            await expect(
              tab.getByRole("heading", { name: "命名规则", exact: true }),
            ).toBeVisible();
            await expect(card).toHaveCount(0);
            await expect(tab.locator(".mf-storage-success-toast")).toHaveCount(
              0,
            );
            expect(writes()).toHaveLength(1);
            expect(receipts()).toHaveLength(reads);
            return result;
          },
        ),
      );
      expect(new Set(results.map((item) => item.submissionId)).size).toBe(
        actions.length,
      );
      expect(results.filter((item) => item.state === "COMMITTED")).toHaveLength(
        1,
      );
    } finally {
      release();
      await Promise.all(contexts.map((context) => context.close()));
    }
  });

  test("[PATCH-20261215-1] 四类策略：提交真实 401，同账号核对后继续，其他账号看不到输入", async ({
    page,
  }) => {
    page.setDefaultTimeout(6500);
    await connectOn(page, "/rules?section=namingPolicies");
    const endpoint = "/api/operations/rules/objects/namingPolicies";
    const calls = recordApiCalls(page);
    const add = page.getByRole("dialog", { name: "添加命名规则" });
    const save = add.getByRole("button", { name: "保存", exact: true });
    const expireOnSubmit = async (route: import("@playwright/test").Route) => {
      if (route.request().method() !== "POST") return route.continue();
      const logout = await page.request.post("/api/auth/logout", {
        headers: { Origin: new URL(route.request().url()).origin },
        data: {},
      });
      expect(logout.ok()).toBe(true);
      await route.continue();
    };
    const toggleRow = await addNamingPolicy(
      page,
      "policy-session-toggle",
      "会话过期停用",
    );
    await toggleRow.getByRole("button", { name: "停用", exact: true }).click();
    const disable = page.getByRole("dialog", { name: "停用命名规则" });
    const toggleEndpoint = `${endpoint}/policy-session-toggle/state/disable`;
    await expect(
      disable.getByRole("button", { name: "确认停用" }),
    ).toBeVisible();
    await page.route(`**${toggleEndpoint}`, expireOnSubmit);
    const deniedToggle = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === toggleEndpoint,
    );
    await disable.getByRole("button", { name: "确认停用" }).click();
    expect((await deniedToggle).status()).toBe(401);
    await page.unroute(`**${toggleEndpoint}`, expireOnSubmit);
    await expect(page.getByText("登录已过期", { exact: true })).toBeVisible();
    await submitSignIn(page, "admin");
    await expect(toggleRow.getByText("已启用", { exact: true })).toBeVisible();
    await expect(disable).toHaveCount(0);
    expect(
      calls.filter(
        (call) => call.method === "POST" && call.path === toggleEndpoint,
      ),
    ).toHaveLength(1);
    calls.length = 0;

    for (const nextAccount of ["admin", "readonly"] as const) {
      await page
        .getByRole("button", { name: "添加命名规则", exact: true })
        .click();
      await add.getByLabel(/^ID/).fill(`policy-expired-${nextAccount}`);
      await add.getByLabel(/^名称/).fill("原账号私有输入");
      await page.route(`**${endpoint}`, expireOnSubmit);
      const refused = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === endpoint,
      );
      await save.click();
      expect((await refused).status()).toBe(401);
      await page.unroute(`**${endpoint}`, expireOnSubmit);
      await expect(page.getByText("登录已过期", { exact: true })).toBeVisible();
      await submitSignIn(page, nextAccount);
      await expect(
        page.getByRole("heading", { name: "命名规则", exact: true }),
      ).toBeVisible();
      if (nextAccount === "admin") {
        await expect(add.getByLabel(/^名称/)).toHaveValue("原账号私有输入");
        await expect(save).toBeDisabled();
        await add
          .getByRole("button", { name: "重新读取", exact: true })
          .click();
        await expect(save).toBeEnabled();
        await expect(add.getByRole("status")).toContainText("已核对当前配置");
        await add.getByRole("button", { name: "取消", exact: true }).click();
        const discard = page.getByRole("alertdialog");
        await discard.getByRole("button", { name: "放弃并关闭" }).click();
        await expect(discard).toHaveCount(0);
        await expect(add).toHaveCount(0);
      } else {
        await expect(add).toHaveCount(0);
        await expect(page.getByText("原账号私有输入")).toHaveCount(0);
      }
    }
    expect(
      calls.filter((call) => call.method === "POST" && call.path === endpoint),
    ).toHaveLength(2);
    await expect(
      page.getByRole("listitem", { name: /policy-expired-/ }),
    ).toHaveCount(0);
  });

  test("[PATCH-20261215-1] 四类策略：移除确认打开后有新引用，拒绝旧确认并显示新阻断", async ({
    page,
    browser,
  }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 520 });
    await connectOn(page, "/rules?section=namingPolicies");
    const calls = recordApiCalls(page);
    const id = "policy-late-reference";
    const row = await addNamingPolicy(page, id, "后加入引用");
    const entry = row.getByRole("button", { name: "移除", exact: true });
    await entry.click();
    const card = page.getByRole("dialog", { name: "移除命名规则" });
    const confirm = card.getByRole("button", { name: "确认移除" });
    await expect(confirm).toBeVisible();
    const otherContext = await browser.newContext();
    try {
      const other = await otherContext.newPage();
      await connectOn(other, "/rules");
      const recognition = await addRecognition(
        other,
        "reference-after-policy-open",
        "开卡后引用",
      );
      await recognition
        .getByRole("combobox", { name: "命名规则", exact: true })
        .selectOption(id);
      for (const field of ["元数据策略", "分类规则", "整理策略"]) {
        await recognition
          .getByRole("combobox", { name: field, exact: true })
          .selectOption("A");
      }
      await recognition
        .getByRole("combobox", { name: "目标媒体库", exact: true })
        .selectOption("tv");
      await saveRecognition(recognition);
      await expect(
        recognitionRow(other, "reference-after-policy-open"),
      ).toBeVisible();
      await recognitionAction(
        other,
        "reference-after-policy-open",
        "启用",
      ).click();
      await other
        .getByRole("dialog", { name: "启用识别配置" })
        .getByRole("button", { name: "确认启用" })
        .click();
      await expect(
        recognitionRow(other, "reference-after-policy-open").getByText(
          "已启用",
        ),
      ).toBeVisible();
      const original = page.waitForResponse(
        (response) =>
          response.request().method() === "DELETE" &&
          new URL(response.url()).pathname.endsWith(`/namingPolicies/${id}`),
      );
      await confirm.click();
      const response = await original;
      expect(response.status()).toBe(409);
      expect(await response.json()).toMatchObject({
        state: "NOT_COMMITTED",
        failure: { code: "configuration_version_conflict" },
      });
      await expect(page.locator(".mf-storage-success-toast")).toContainText(
        "未移除：配置已更新",
      );
      calls.length = 0;
      await entry.click();
      await expect(
        card.getByRole("listitem").filter({ hasText: "开卡后引用" }),
      ).toBeVisible();
      await expect(confirm).toHaveCount(0);
      await expect(card).toHaveCSS("opacity", "1");
      await expect(card).toHaveClass(/mf-reference-block-card/);
      await expect(card.getByRole("heading")).toHaveCSS("font-size", "18px");
      const references = card.getByRole("region", { name: "引用情况" });
      await expect(references).toHaveCSS("overflow-y", "auto");
      await expect(references).toHaveCSS("padding-inline-start", "14px");
      await card.getByRole("button", { name: "重新读取引用" }).click();
      await expect(
        card.getByRole("button", { name: "重新读取引用" }),
      ).toBeEnabled();
      await page.screenshot({
        path: testInfo.outputPath("policy-390-reference-impact.png"),
      });
      await card.getByRole("button", { name: "关闭", exact: true }).click();
      await expect(card).toHaveCount(0);

      await row.getByRole("button", { name: "停用", exact: true }).click();
      const disable = page.getByRole("dialog", { name: "停用命名规则" });
      await expect(disable).toHaveClass(/mf-reference-block-card/);
      await expect(
        disable.getByRole("region", { name: "引用情况" }),
      ).toContainText("开卡后引用");
      await expect(
        disable.getByRole("button", { name: "确认停用" }),
      ).toHaveCount(0);
      await disable.getByRole("button", { name: "关闭", exact: true }).click();
      await expect(disable).toHaveCount(0);
      expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
    } finally {
      await otherContext.close();
    }
  });

  test("[PATCH-20261215-1] 四类策略：重复 ID 后刷新并修正，复制源被移除后不发布副本", async ({
    page,
    browser,
  }) => {
    const path = "/rules?section=namingPolicies";
    const source = "123";
    const collection = "/api/operations/rules/objects/namingPolicies";
    await connectOn(page, path);
    const row = await addNamingPolicy(page, source, "复制原值");
    const calls = recordApiCalls(page);
    const statuses: number[] = [];
    page.on("response", (response) => {
      if (
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === collection
      )
        statuses.push(response.status());
    });
    const active = async () =>
      (await (await page.request.get("/api/operations/rules/inventory")).json())
        .active;
    const originalActive = await active();
    await page
      .getByRole("button", { name: "添加命名规则", exact: true })
      .click();
    const add = page.getByRole("dialog", { name: "添加命名规则" });
    await add.getByLabel(/^ID/).fill(source);
    await add.getByLabel(/^名称/).fill("重复添加");
    await add.getByRole("button", { name: "保存", exact: true }).click();
    await expect(add.getByRole("alert")).toContainText("ID 已存在");
    await expect(
      add.getByRole("button", { name: "保存", exact: true }),
    ).toBeEnabled();
    await expect(add.getByLabel(/^名称/)).toHaveValue("重复添加");
    await add.getByRole("button", { name: "取消", exact: true }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "放弃并关闭" })
      .click();
    await expect(page).toHaveURL(/\/rules\?section=namingPolicies$/);
    await page
      .getByRole("button", { name: "添加命名规则", exact: true })
      .click();
    await expect(add.getByLabel(/^名称/)).toHaveValue("");
    await add.getByRole("button", { name: "取消", exact: true }).click();
    await expect(add).toHaveCount(0);

    await row.getByRole("button", { name: "复制", exact: true }).click();
    const copy = page.getByRole("dialog", { name: /^复制命名规则/ });
    const copyId = copy.getByLabel(/^ID/);
    await copyId.fill(source);
    await copy.getByLabel(/^名称/).fill("待修正副本");
    const save = copy.getByRole("button", { name: "保存", exact: true });
    const copyClose = copy.getByRole("button", { name: "关闭保存提示" });
    await save.click();
    await expect(copy.getByRole("alert")).toContainText("ID 已存在");
    await expect(copyClose).toBeFocused();
    await expect(save).toBeEnabled();
    await expect(copyId).toHaveValue(source);
    await expect(copy.getByLabel(/^名称/)).toHaveValue("待修正副本");
    await copyClose.press("Enter");
    await expect(copy.getByRole("alert")).toHaveCount(0);
    await expect(copyId).toBeFocused();
    await save.click();
    await expect(copy.getByRole("alert")).toContainText("ID 已存在");
    await expect(copyClose).toBeFocused();
    await copyClose.press("Enter");
    await expect(copyId).toBeFocused();
    await expect(copyId).toHaveValue(source);
    await expect(copy.getByLabel(/^名称/)).toHaveValue("待修正副本");
    expect(await active()).toEqual(originalActive);
    expect(statuses).toEqual([409, 409, 409]);
    expect(
      calls.filter((call) => call.path.endsWith("/objects/submission")),
    ).toHaveLength(0);
    await copyId.fill("policy-copy-corrected");
    await save.click();
    await expect(copy).toHaveCount(0);
    const corrected = page.getByRole("listitem").filter({
      has: page.locator('code[title="ID policy-copy-corrected"]'),
    });
    await expect(corrected).toContainText("待修正副本");

    await row.getByRole("button", { name: "复制", exact: true }).click();
    await expect(copy.getByLabel(/^名称/)).not.toHaveValue("待修正副本");
    await copyId.fill("policy-copy-new-proof");
    const otherContext = await browser.newContext();
    try {
      const other = await otherContext.newPage();
      await connectOn(other, path);
      const otherRow = other.getByRole("listitem").filter({
        has: other.locator(`code[title="ID ${source}"]`),
      });
      await otherRow.getByRole("button", { name: "移除", exact: true }).click();
      await other
        .getByRole("button", { name: "确认移除", exact: true })
        .click();
      await expect(otherRow).toHaveCount(0);
      await save.click();
      await expect(copy).toHaveCount(0);
      await expect(
        page.getByText(/本次未保存：.*对象已被其他操作移除/),
      ).toBeVisible();
      await expect(
        page.getByRole("listitem", { name: /policy-copy-new-proof/ }),
      ).toHaveCount(0);
      expect(
        calls.filter(
          (call) => call.method === "POST" && call.path === collection,
        ),
      ).toHaveLength(5);
      expect(statuses).toEqual([409, 409, 409, 200, 404]);
    } finally {
      await otherContext.close();
    }
  });

  test("[PATCH-20261215-1] 四类策略：示例 A／B 编辑刷新，改名保留原模板", async ({
    page,
    browser,
  }) => {
    const path = "/rules?section=namingPolicies";
    const collection = "/api/operations/rules/objects/namingPolicies";
    const example: {
      namingPolicies: ({ id: string; mediaTypeMode: string } & Record<
        string,
        string
      >)[];
    } = JSON.parse(
      await readFile(resolve("../config/strategy.example.json"), "utf-8"),
    );
    const templates: Record<string, RegExp> = {
      directoryTemplate: /^电影目录模板/,
      filenameTemplate: /^电影文件名模板/,
      seriesDirectoryTemplate: /^剧集目录模板/,
      seasonDirectoryTemplate: /^季度目录模板/,
      episodeFilenameTemplate: /^单集文件名模板/,
      multiEpisodeFileTemplate: /^多集文件名模板/,
    };
    await connectOn(page, path);
    const calls = recordApiCalls(page);
    const card = page.getByRole("dialog", { name: /^编辑命名规则/ });
    const name = card.getByLabel(/^名称/);
    const save = card.getByRole("button", { name: "保存", exact: true });
    const row = (id: string) =>
      page.getByRole("listitem").filter({
        has: page.locator(`code[title="ID ${id}"]`),
      });
    const other = await browser.newContext();
    try {
      for (const { id, mediaTypeMode, ...original } of example.namingPolicies) {
        const title = `示例 ${id} 改名`;
        const originalName = String(original.name ?? id);
        await row(id)
          .getByRole("button", { name: "编辑", exact: true })
          .click();
        await expect(card.getByLabel("应用方式")).toHaveValue(mediaTypeMode);
        for (const [field, label] of Object.entries(templates))
          if (field in original)
            await expect(card.getByLabel(label)).toHaveValue(original[field]);
        await name.fill(title);

        // Refresh discards the open draft and returns to the list; reopening
        // reads the published values with their templates intact.
        await page.reload();
        await expect(card).toHaveCount(0);
        await expect(row(id)).toContainText(originalName);
        await row(id)
          .getByRole("button", { name: "编辑", exact: true })
          .click();
        await expect(name).toHaveValue(originalName);
        for (const [field, label] of Object.entries(templates))
          if (field in original)
            await expect(card.getByLabel(label)).toHaveValue(original[field]);
        await name.fill(title);

        if (id === "A") {
          expect(calls.filter((call) => call.method === "PUT")).toHaveLength(0);
          const movieDirectory = card.getByLabel(templates.directoryTemplate);
          await movieDirectory.fill("{title");
          await save.click();
          await expect(movieDirectory).toHaveAttribute("aria-invalid", "true");
          await expect(card.getByRole("alert")).toContainText("花括号格式无效");
          expect(calls.filter((call) => call.method === "PUT")).toHaveLength(0);
          await movieDirectory.fill(original.directoryTemplate);
          await card.getByLabel("应用方式").selectOption("auto");
          await expect(
            card.getByLabel(templates.seasonDirectoryTemplate),
          ).toHaveValue("Season {season:02}");
          await card.getByLabel("应用方式").selectOption(mediaTypeMode);
        } else {
          const second = await other.newPage();
          await connectOn(second, path);
          await addNamingPolicy(second, "policy-refresh-other", "另一会话发布");
          await save.click();
          await expect(
            card.getByRole("alert").filter({ hasText: "配置已更新" }),
          ).toBeVisible();
          await expect(save).toBeDisabled();
          const testTab = card.getByRole("tab", { name: "单项测试" });
          await expect(testTab).toBeDisabled();
          await card
            .getByRole("button", { name: "重新读取", exact: true })
            .click();
          await expect(card.getByRole("status")).toContainText(
            "已核对当前配置",
          );
          await expect(name).toHaveValue(title);
          await expect(testTab).toBeEnabled();
        }

        const written = page.waitForResponse(
          (response) =>
            response.request().method() === "PUT" &&
            new URL(response.url()).pathname === `${collection}/${id}`,
        );
        await save.click();
        const reply = await written;
        expect(reply.status()).toBe(200);
        expect((await reply.json()).state).toBe("COMMITTED");
        await expect(row(id)).toContainText(title);
        await expect(card).toHaveCount(0);
        await page.reload();
        await expect(card).toHaveCount(0);
        await row(id)
          .getByRole("button", { name: "编辑", exact: true })
          .click();
        await expect(name).toHaveValue(title);
        await expect(card.getByLabel("应用方式")).toHaveValue(mediaTypeMode);
        for (const [field, label] of Object.entries(templates))
          if (field in original)
            await expect(card.getByLabel(label)).toHaveValue(original[field]);
        await card.getByRole("button", { name: "取消", exact: true }).click();
        await expect(card).toHaveCount(0);
      }
      expect(
        calls.filter((call) => call.method === "PUT").map((call) => call.path),
      ).toEqual([`${collection}/A`, `${collection}/B`, `${collection}/B`]);
      expect(
        calls.filter((call) => call.path.endsWith("/objects/submission")),
      ).toHaveLength(0);
    } finally {
      await other.close();
    }
  });

  test("四类策略：同主题同视口表单截图，整理策略保存后从同一行读回", async ({
    page,
  }, testInfo) => {
    test.setTimeout(50_000);
    page.setDefaultTimeout(6500);
    await connectOn(page, "/rules");
    const families = [
      ["metadataPolicies", "元数据策略"],
      ["namingPolicies", "命名规则"],
      ["classificationPolicies", "分类规则"],
      ["organizePolicies", "整理策略"],
    ] as const;
    for (const scheme of ["dark", "light"] as const) {
      await page.goto("/configuration?panel=appearance");
      await page
        .getByRole("radio", {
          name: scheme === "dark" ? /影院深色/ : /通透浅色/,
        })
        .click();
      await expect(page.locator("html")).toHaveAttribute(
        "data-appearance-scheme",
        scheme,
      );
      await page.goto("/rules");
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 390, height: 520 },
        { width: 390, height: 300 },
      ]) {
        await page.setViewportSize(viewport);
        const scene = `${scheme}-${viewport.width}x${viewport.height}`;
        const familyNav = page.getByRole("navigation", { name: "规则分类" });
        for (const [family, label] of families) {
          await familyNav.getByRole("button", { name: label }).click();
          await page
            .getByRole("button", { name: `添加${label}`, exact: true })
            .click();
          const card = page.getByRole("dialog", { name: `添加${label}` });
          await expect(
            card.getByRole("heading", { name: "基本信息" }),
          ).toBeVisible();
          const save = card.getByRole("button", { name: "保存", exact: true });
          await expect(save).toBeInViewport();
          await expect(card).toHaveCSS("opacity", "1");
          await page.screenshot({
            path: testInfo.outputPath(`${scene}-${family}.png`),
            animations: "disabled",
          });
          if (family === "organizePolicies") {
            await expect(
              card.getByRole("tab", { name: "单项测试" }),
            ).toHaveCount(0);
            await expect(
              card.getByRole("checkbox", { name: "启用", exact: true }),
            ).toHaveCount(0);
          } else if (viewport.height === 520) {
            await card.getByRole("tab", { name: "单项测试" }).click();
            await page.screenshot({
              path: testInfo.outputPath(`${scene}-${family}-test.png`),
              animations: "disabled",
            });
          }
          if (family === "classificationPolicies" && viewport.width === 390) {
            await card.getByRole("tab", { name: "设置" }).click();
            await card.getByRole("button", { name: "添加规则" }).click();
            const sub = card.getByRole("dialog", { name: "添加规则" });
            await sub.getByText("使用现有模板").click();
            await sub.getByRole("button", { name: "国漫" }).click();
            await expect(sub).toHaveCSS("opacity", "1");
            await page.screenshot({
              path: testInfo.outputPath(`${scene}-classification-add.png`),
            });
            await sub
              .getByRole("button", { name: "添加", exact: true })
              .click();
            await expect(sub).toHaveCount(0);
            const edit = card.getByRole("button", { name: /编辑规则/ });
            await edit.scrollIntoViewIfNeeded();
            await page.screenshot({
              path: testInfo.outputPath(`${scene}-classification-list.png`),
            });
            await edit.click();
            const editor = card.getByRole("group", { name: "规则编辑 1" });
            await editor.getByLabel("相对路径").scrollIntoViewIfNeeded();
            await page.screenshot({
              path: testInfo.outputPath(`${scene}-classification-edit.png`),
            });
            await editor
              .getByRole("button", { name: "取消", exact: true })
              .click();
          }
          await card.getByRole("button", { name: "取消", exact: true }).click();
          if (family === "classificationPolicies" && viewport.width === 390) {
            await page
              .getByRole("alertdialog")
              .getByRole("button", { name: "放弃并关闭" })
              .click();
          }
          await expect(card).toHaveCount(0);
        }
      }
    }
    const calls = recordApiCalls(page);
    await page
      .getByRole("button", { name: "添加整理策略", exact: true })
      .click();
    const card = page.getByRole("dialog", { name: "添加整理策略" });
    await card.getByLabel(/^ID/).fill("policy-organize-proof");
    await card.getByRole("combobox", { name: "整理操作" }).selectOption("copy");
    await card.getByRole("button", { name: "保存", exact: true }).click();
    await expect(card).toHaveCount(0);
    const row = page.getByRole("listitem", { name: /policy-organize-proof/ });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(
      page
        .getByRole("dialog", { name: /编辑整理策略/ })
        .getByRole("combobox", { name: "整理操作" }),
    ).toHaveValue("copy");
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(1);
  });

  test("四类策略：元数据策略保存与启停只运行本地校验", async ({ page }) => {
    const calls = recordApiCalls(page);
    await connectOn(page, "/rules?section=metadataPolicies");
    await page.getByRole("button", { name: "添加元数据策略" }).click();
    const dialog = page.getByRole("dialog", { name: "添加元数据策略" });
    const id = "offline-metadata-policy";
    const name = "仅保存元数据策略";
    await dialog.getByLabel(/^ID/).fill(id);
    await dialog.getByLabel(/^名称/).fill(name);
    const save = dialog.getByRole("button", { name: "保存", exact: true });
    await save.click();
    await expect(dialog).toHaveCount(0);
    const row = page.getByRole("listitem", { name: /offline-metadata-policy/ });
    await expect(row).toContainText(name);
    await expect(row).toContainText("已启用");
    await row.getByRole("button", { name: "停用", exact: true }).click();
    await page
      .getByRole("dialog", { name: "停用元数据策略" })
      .getByRole("button", { name: "确认停用", exact: true })
      .click();
    await expect(row).toContainText("已停用");
    await row.getByRole("button", { name: "启用", exact: true }).click();
    await page
      .getByRole("dialog", { name: "启用元数据策略" })
      .getByRole("button", { name: "确认启用", exact: true })
      .click();
    await expect(row).toContainText("已启用");
    expect(
      calls.filter((entry) => entry.path.includes("/analysis/")),
    ).toHaveLength(0);
    expect(
      calls.filter(
        (entry) =>
          entry.method === "POST" &&
          entry.path.endsWith("/objects/metadataPolicies"),
      ),
    ).toHaveLength(1);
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

  test("[PATCH-20261215-1] metadata diagnostics recover each result from the current published Active in one card", async ({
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
    let failNextAuthorityRead = false;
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
        .getByRole("listitem")
        .filter({ has: target.locator('code[title="ID C"]') });
      await expect(row).toBeVisible();
      await row.getByRole("button", { name: "编辑", exact: true }).click();
      const dialog = target.getByRole("dialog", {
        name: /编辑元数据策略/,
      });
      await expect(dialog).toBeVisible();
      return dialog;
    };

    const dialog = await openMetadataEdit(page);
    const firstAuthority = await page.request.get(
      "/api/operations/rules/form-authority",
    );
    const originalActive = (
      (await firstAuthority.json()) as {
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
      await secondDialog
        .getByRole("textbox", { name: "语言", exact: true })
        .fill("en-US");
      await secondDialog.getByRole("button", { name: "保存" }).click();
      await expect(secondDialog).toHaveCount(0);
      await expect(
        second
          .getByRole("status")
          .filter({ hasText: "「第二会话元数据策略」已保存" }),
      ).toBeVisible();

      // No background inventory poll updates this open card. A diagnostic
      // submit discovers the newer published Active; the explicit reread then
      // moves both retained results to stale evidence of their own version.
      const conflictedV2 = page.waitForResponse(
        (response) =>
          response.url().includes("/analysis/metadataPolicies") &&
          response.request().method() === "POST",
      );
      await dialog.getByRole("button", { name: "查询指定媒体" }).click();
      expect((await conflictedV2).status()).toBe(409);
      await expect(
        dialog.getByText(
          `已发布配置变化：服务端拒绝了旧 Active 基线，本卡诊断仍基于 Active 版本 ${originalActive.version}（序号 ${originalSequence}）。`,
        ),
      ).toBeVisible();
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

      // The next publication happens while this card stays on its own read
      // version. A diagnostic submit is refused until the explicit reread.
      const secondDialogAgain = await openMetadataEdit(second);
      await secondDialogAgain
        .getByRole("textbox", { name: "语言", exact: true })
        .fill("ja-JP");
      await secondDialogAgain.getByRole("button", { name: "保存" }).click();
      await expect(secondDialogAgain).toHaveCount(0);
      await expect(
        second
          .getByRole("status")
          .filter({ hasText: "「第二会话元数据策略」已保存" }),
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
      await page.request.post(
        "http://127.0.0.1:4183/__harness__/restore-published-baseline",
      );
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
        .getByRole("listitem", { name })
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

  test("四类策略：分类添加子卡在窄屏、矮窗和减动效中保留页脚", async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 520 });
    await connectOn(page, "/rules?section=classificationPolicies");
    await page.goto("/configuration?panel=appearance");
    await page.getByRole("radio", { name: /影院深色/ }).click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-appearance-scheme",
      "dark",
    );
    await page.goto("/rules?section=classificationPolicies");
    const calls = recordApiCalls(page);
    const dialog = page.getByRole("dialog", { name: "添加分类规则" });
    const draftNotice = page
      .getByRole("status")
      .filter({ hasText: "已添加「国漫」到草稿" });
    const openPolicy = () =>
      page.getByRole("button", { name: "添加分类规则" }).click();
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
      await openPolicy();
      const subdialog = await openSubdialog();
      await subdialog.getByText("使用现有模板").click();
      const preset = subdialog.getByRole("button", { name: "国漫" });
      await expect(preset).toContainText("相对目录：国漫");
      await preset.click();
      await expect(subdialog.getByText(/建议相对路径/)).toHaveCount(0);
      const basics = subdialog.getByRole("heading", { name: "基本信息" });
      const enable = subdialog.getByRole("checkbox", { name: "启用此规则" });
      await expect(enable).toBeChecked();
      await subdialog
        .getByRole("textbox", { name: "名称", exact: true })
        .scrollIntoViewIfNeeded();
      const headingBox = (await basics.boundingBox())!;
      const switchBox = (await enable.boundingBox())!;
      expect(switchBox.x).toBeGreaterThan(headingBox.x + headingBox.width);
      expect(
        Math.abs(
          switchBox.y +
            switchBox.height / 2 -
            headingBox.y -
            headingBox.height / 2,
        ),
      ).toBeLessThan(3);
      const capture = (state: string) =>
        page.screenshot({
          path: testInfo.outputPath(
            `dark-390x${viewport.height}-classification-${state}.png`,
          ),
          animations: "disabled",
        });
      await expect(draftNotice).toHaveCount(0);
      await capture("add");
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
      await subdialog
        .getByRole("button", { name: "添加", exact: true })
        .click();
      await expect(subdialog).toHaveCount(0);
      await expect(draftNotice).toBeVisible();
      const row = dialog
        .getByRole("row")
        .filter({ hasText: "mainland-animation" });
      await expect(row).toContainText("优先级 120");
      await expect(
        row.getByRole("cell").filter({ hasText: "归档目录" }),
      ).toContainText("国漫");
      const edit = row.getByRole("button", { name: "编辑规则 1" });
      await edit.scrollIntoViewIfNeeded();
      await capture("list");
      await edit.click();
      const editor = dialog.getByRole("group", { name: "规则编辑 1" });
      await expect(
        editor.getByRole("checkbox", { name: "启用此规则" }),
      ).toBeChecked();
      await editor
        .getByRole("textbox", { name: "名称", exact: true })
        .scrollIntoViewIfNeeded();
      await capture("edit");
      await editor.getByRole("button", { name: "应用" }).click();
      await dialog.getByRole("button", { name: "关闭规则表单" }).click();
      const discard = page.getByRole("alertdialog", {
        name: "放弃未保存的修改？",
      });
      await discard.getByRole("button", { name: "放弃并关闭" }).click();
      await expect(discard).toHaveCount(0);
      await expect(dialog).toHaveCount(0);
    }

    // The same boundary, fixed footer and scroll remain usable with the
    // reduced-motion preference.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 300 });
    await openPolicy();
    const reduced = await openSubdialog();
    await assertNestedCardAndFooter(reduced);
    await reduced.getByRole("button", { name: "取消" }).click();
    await expect(reduced).toHaveCount(0);
    await discardOpenCard(page);
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });

  test("四类策略：分类页长标签可读，整标签用键盘移除，取消不改已保存值", async ({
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
      const genre = fieldBoxes[1]!;
      const custom = fields.nth(1).getByRole("button", { name: /^移除题材 / });
      await expect(custom).toHaveCount(2);
      const customBoxes = await custom.evaluateAll((chips) =>
        chips.map((chip) => {
          const { left, right } = chip.getBoundingClientRect();
          const label = chip.querySelector(".mf-rules-chip-label")!;
          const text = label.getBoundingClientRect();
          return {
            left,
            right,
            textLeft: text.left,
            textRight: text.right,
            nestedButtons: chip.querySelectorAll("button").length,
          };
        }),
      );
      for (const chip of customBoxes) {
        expect(chip.left).toBeGreaterThanOrEqual(genre.left - 0.5);
        expect(chip.right).toBeLessThanOrEqual(genre.right + 0.5);
        expect(chip.textLeft).toBeGreaterThanOrEqual(chip.left);
        expect(chip.textRight).toBeLessThanOrEqual(chip.right);
        expect(chip.nestedButtons).toBe(0);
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
      const calls = recordApiCalls(page);
      await page.getByRole("button", { name: "添加分类规则" }).click();
      const dialog = page.getByRole("dialog", { name: "添加分类规则" });
      const id = `harness-long-choice-${index}`;
      const name = `长题材选项 ${index + 1}`;
      await dialog.getByLabel(/^ID/).fill(id);
      await dialog.getByLabel(/^名称/).fill(name);
      await dialog.getByRole("button", { name: "添加规则" }).click();
      const subdialog = dialog.getByRole("dialog", { name: "添加规则" });
      await subdialog.getByText("使用现有模板").click();
      await subdialog.getByRole("button", { name: "动画电影" }).click();
      await subdialog.getByText("附加条件").click();
      const tv = subdialog.getByRole("checkbox", { name: "剧集", exact: true });
      const tag = tv.locator("..");
      await expect(tv).not.toBeChecked();
      const size = await tag.evaluate((node) => [
        node.getBoundingClientRect().width,
        node.getBoundingClientRect().height,
      ]);
      await tv.press("Space");
      await expect(tv).toBeChecked();
      expect(
        await tag.evaluate((node) => [
          node.getBoundingClientRect().width,
          node.getBoundingClientRect().height,
        ]),
      ).toEqual(size);
      await tv.press("Space");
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
      const writes = () => calls.filter((call) => call.method !== "GET");
      expect(writes()).toHaveLength(0);
      await dialog.getByRole("button", { name: "保存", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      expect(writes()).toHaveLength(1);

      const row = page.getByRole("listitem", { name: new RegExp(name) });
      await expect(row).toBeVisible();
      await row.getByRole("button", { name: "编辑", exact: true }).click();
      const reopened = page.getByRole("dialog", {
        name: `编辑分类规则 · ${name}`,
      });
      await reopened.getByRole("button", { name: "编辑规则 1" }).click();
      const editor = reopened.getByRole("group", { name: "规则编辑 1" });
      await editor.getByText("附加条件").click();
      await assertChoiceLayout(editor, editor);
      await editor
        .getByRole("button", { name: `移除题材 ${values[1]}`, exact: true })
        .press("Enter");
      await expect(
        editor.locator('.mf-rules-chip[data-custom="true"]'),
      ).toHaveCount(1);
      await editor.getByRole("button", { name: "取消", exact: true }).click();
      await reopened.getByRole("button", { name: "编辑规则 1" }).click();
      const restored = reopened.getByRole("group", { name: "规则编辑 1" });
      await restored.getByText("附加条件").click();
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
          .getByRole("listitem")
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

  test("[PATCH-20261215-1] 四类策略：分类相对路径保留边界空格，换版后在原卡核对", async ({
    page,
    browser,
  }) => {
    const calls = recordApiCalls(page);
    await connectOn(page, "/rules?section=classificationPolicies");
    const row = page
      .getByRole("listitem")
      .filter({ has: page.locator('code[title="ID A"]') });
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    const card = page.getByRole("dialog", { name: /编辑分类规则/ });
    await card.getByRole("button", { name: "编辑规则 1" }).click();
    const editor = card.getByRole("group", { name: "规则编辑 1" });
    const path = "动画电影/新目录 ";
    await editor.getByLabel("相对路径").fill(path);
    await expect(editor.getByLabel("目标媒体库")).toHaveCount(0);
    await editor.getByRole("button", { name: "应用", exact: true }).click();

    const secondContext = await browser.newContext();
    try {
      const second = await secondContext.newPage();
      await connectOn(second, "/rules?section=namingPolicies");
      await second.getByRole("button", { name: "添加命名规则" }).click();
      const naming = second.getByRole("dialog", { name: "添加命名规则" });
      await naming.getByLabel(/^ID/).fill("stale-classification-naming");
      await naming.getByLabel(/^名称/).fill("另一会话的命名规则");
      const namingRow = second.getByRole("listitem").filter({
        has: second.locator('code[title="ID stale-classification-naming"]'),
      });
      await naming.getByRole("button", { name: "保存", exact: true }).click();
      await expect(naming).toHaveCount(0);

      await card.getByRole("button", { name: "保存", exact: true }).click();
      await expect(card).toBeVisible();
      await expect(
        card.getByRole("alert").filter({ hasText: "配置已更新" }),
      ).toBeVisible();
      await card.getByRole("button", { name: "编辑规则 1" }).click();
      await expect(editor.getByLabel("相对路径")).toHaveValue(path);
      await editor.getByRole("button", { name: "应用", exact: true }).click();

      await card.getByRole("button", { name: "重新读取", exact: true }).click();
      await expect(card.getByText(/已核对当前配置/)).toBeVisible();
      await card.getByRole("button", { name: "保存", exact: true }).click();
      await expect(card).toHaveCount(0);
      await row.getByRole("button", { name: "编辑", exact: true }).click();
      await card.getByRole("button", { name: "编辑规则 1" }).click();
      await expect(editor.getByLabel("相对路径")).toHaveValue(path);
      await expect(namingRow).toContainText("另一会话的命名规则");
      expect(
        calls.some((call) => /media-libraries.*files/.test(call.path)),
      ).toBe(false);
    } finally {
      await secondContext.close();
    }
  });

  test("三类策略的状态开关在添加、编辑和复制中保持稿面尺寸", async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await connectOn(page, "/rules");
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
              .getByRole("listitem")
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
            width: "35px",
            height: "20px",
            gap: "7px",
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

    await connectOn(page, "/rules?section=namingPolicies");
    await page.getByRole("button", { name: "添加命名规则" }).click();
    const add = page.getByRole("dialog", { name: "添加命名规则" });
    await add.getByLabel(/^ID/).fill("patch-switch-readback");
    await add.getByLabel(/^名称/).fill("停用读回规则");
    const enabled = add.getByRole("checkbox", { name: "启用", exact: true });
    await enabled.focus();
    await enabled.press("Space");
    await expect(enabled).not.toBeChecked();
    await add.getByRole("button", { name: "保存", exact: true }).click();
    await expect(add).toHaveCount(0);

    const savedRow = page.getByRole("listitem", {
      name: /patch-switch-readback/,
    });
    await savedRow.getByRole("button", { name: "编辑", exact: true }).click();
    const reopened = page.getByRole("dialog", {
      name: "编辑命名规则 · 停用读回规则",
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
      name: "编辑命名规则 · 停用读回规则",
    });
    await expect(
      cancelled.getByRole("checkbox", { name: "启用", exact: true }),
    ).not.toBeChecked();
    await cancelled.getByRole("button", { name: "取消", exact: true }).click();
  });
});

const recognitionPath = "/api/operations/rules/recognition-configurations";

const rulesTabs = [
  "识别配置",
  "元数据策略",
  "命名规则",
  "分类规则",
  "整理策略",
];

test.describe("新版整理规则 (real Python)", () => {
  test("识别配置写入：启动自动首发、首次登录与五类真实空态", async ({
    page,
    request,
  }) => {
    const directory = await mkdtemp(join(tmpdir(), "mediaflow-rules-first-"));
    const root = resolve(process.cwd(), "..");
    const base = "http://127.0.0.1:4198";
    const python = join(root, ".venv/bin/python");
    const config = join(directory, "bootstrap.json");
    await writeFile(
      config,
      JSON.stringify({
        version: 1,
        persistence: { databasePath: join(directory, "runtime.sqlite3") },
      }),
    );
    const env = {
      ...process.env,
      MEDIAFLOW_CONFIG: config,
      MEDIAFLOW_DATA_DIR: directory,
      MEDIAFLOW_API_HOST: "127.0.0.1",
      MEDIAFLOW_API_PORT: "4198",
    };
    const server = spawn(python, ["-m", "mediaflow.resident_entry", "api"], {
      cwd: root,
      env,
      stdio: ["ignore", "ignore", "inherit"],
    });
    try {
      await expect
        .poll(
          async () => {
            try {
              return (await request.get(`${base}/api/auth/status`)).ok();
            } catch {
              return false;
            }
          },
          { timeout: 15_000 },
        )
        .toBe(true);
      const setup = await promisify(execFile)(
        python,
        ["-m", "mediaflow.host_operations", "issue-setup-code", "--json"],
        { cwd: root, env },
      );
      const { code } = JSON.parse(setup.stdout) as { code: string };
      const password = "rules-test-password";
      await page.goto(`${base}/rules`);
      await page.getByLabel("一次性设置码").fill(code);
      await page.getByLabel("账号").fill("admin");
      await page.getByLabel("密码", { exact: true }).fill(password);
      await page.getByLabel("确认密码").fill(password);
      await page.getByRole("button", { name: "创建管理员" }).click();
      await page
        .getByRole("button", { name: "Organizing rules" })
        .or(page.getByRole("link", { name: "Organizing rules" }))
        .click();
      await expect(page.getByText("暂无识别配置。")).toBeVisible();
      await page.getByRole("link", { name: "Configuration" }).click();
      await expect(
        page.getByRole("button", { name: "初始化为空配置" }),
      ).toHaveCount(0);
      await page.getByRole("button", { name: "配置工具", exact: true }).click();
      await expect(
        page.getByRole("region", { name: "配置内容" }),
      ).toBeVisible();
      await expect(page.getByText("诊断", { exact: true })).toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: "整理规则就绪状态" }),
      ).toHaveCount(0);
      await expect(page.getByRole("link", { name: /整理规则/ })).toHaveCount(0);
      await expect(page.getByLabel("配置状态摘要")).toHaveCount(0);
      await expect(page.getByText(/配置已激活，媒体业务尚未配置/)).toHaveCount(
        0,
      );
      // The shared sidebar still opens the workspace directly.
      await expect(
        page.getByRole("link", { name: "Organizing rules" }),
      ).toHaveAttribute("href", "/rules");
      // The browser returns to the original rules address; the workspace then
      // reads the same default recognition tab from the new Active.
      await page.goBack();
      await expect(page).toHaveURL(/\/rules$/);
      const nav = page.getByRole("navigation", { name: "规则分类" });
      await expect(nav.getByRole("button")).toHaveCount(5);
      await expect(
        nav.getByRole("button", { name: rulesTabs[0] }),
      ).toHaveAttribute("aria-current", "page");
      await expect(page.getByText("暂无识别配置。")).toBeVisible();
      const index = await page.request.get(`${base}${recognitionPath}`);
      expect(index.ok()).toBe(true);
      expect(await index.json()).toMatchObject({
        active: { status: "ACTIVE" },
        items: [],
      });
      for (const name of rulesTabs.slice(1)) {
        await nav.getByRole("button", { name }).click();
        const inventory = page.getByRole("region", { name, exact: true });
        await expect(
          inventory.getByText(`暂无${name}。`, { exact: true }),
        ).toBeVisible();
        const addFirst = inventory.getByRole("button", {
          name: `添加第一条${name}`,
          exact: true,
        });
        await addFirst.click();
        const form = page.getByRole("dialog", { name: `添加${name}` });
        await expect(form).toBeVisible();
        await form.getByRole("button", { name: "关闭规则表单" }).click();
        await expect(form).toHaveCount(0);
        await expect(addFirst).toBeFocused();
      }
      await expect(page.getByRole("searchbox")).toHaveCount(0);
      await expect(page.getByLabel("筛选状态")).toHaveCount(0);
      await nav.getByRole("button", { name: "识别配置" }).click();
      await page.getByRole("button", { name: "添加第一条识别配置" }).click();
      const add = page.getByRole("dialog", { name: "添加识别配置" });
      await add.getByLabel("ID", { exact: true }).fill("首发 . 空 ");
      await add.getByLabel("名称", { exact: true }).fill("首发识别配置");
      await add.getByRole("button", { name: "保存", exact: true }).click();
      await expect(page.getByText("「首发识别配置」添加成功")).toBeVisible();
      const entry = recognitionRow(page, "首发 . 空 ");
      await expect(entry.getByText("已停用")).toBeVisible();
      await entry.getByRole("button", { name: /^查看/ }).click();
      await expect(
        page.getByRole("dialog").getByLabel("ID", { exact: true }),
      ).toHaveValue("首发 . 空 ");
    } finally {
      const exited = once(server, "exit");
      if (server.exitCode === null && server.signalCode === null) {
        server.kill();
        await exited;
      }
      await rm(directory, { recursive: true, force: true });
    }
  });

  for (const size of [
    { width: 1440, height: 900 },
    { width: 390, height: 520 },
  ]) {
    test(`[PATCH-20261215-1] 新版识别配置：同一行查看和刷新返回（${size.width}px）`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(size);
      await connectOn(page, "/rules");
      const calls = recordApiCalls(page);
      const row = page.getByRole("listitem").filter({
        has: page.getByRole("heading", { name: "Special", exact: true }),
      });
      const view = row.getByRole("button", {
        name: "查看 Special · C",
        exact: true,
      });
      await expect(row).toContainText("已启用");
      await expect(row.getByText("C", { exact: true })).toBeVisible();
      await expect(row.getByRole("button")).toHaveCount(5);
      for (const action of ["编辑", "复制", "停用", "移除"]) {
        await expect(
          row.getByRole("button", { name: `${action} Special · C` }),
        ).toBeVisible();
      }
      const index = await page.request.get(recognitionPath);
      expect(index.ok()).toBe(true);
      await expect(
        page.getByRole("list", { name: "识别配置清单" }).getByRole("listitem"),
      ).toHaveCount((await index.json()).items.length);
      expect(
        await row.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
      const tv = recognitionRow(page, "B").filter({
        has: page.getByRole("heading", { name: "TV", exact: true }),
      });
      const tvName = tv.getByRole("heading", { name: "TV", exact: true });
      await expect(tvName).toBeVisible();
      await expect(tv.getByText("B", { exact: true })).toBeVisible();
      await expect(tv.getByRole("button")).toHaveCount(5);
      const rowBox = (await tv.boundingBox())!;
      const nameBox = (await tvName.boundingBox())!;
      const center = nameBox.y + nameBox.height / 2;
      const identity = [
        tv.getByText("B", { exact: true }),
        tv.getByText("已启用", { exact: true }),
      ];
      const buttons = await tv.getByRole("button").all();
      for (const item of [...identity, ...buttons]) {
        const box = (await item.boundingBox())!;
        if (size.width === 1440 || identity.includes(item)) {
          expect(Math.abs(box.y + box.height / 2 - center)).toBeLessThan(2);
        } else {
          expect(box.y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height);
        }
        expect(box.x).toBeGreaterThanOrEqual(rowBox.x);
        expect(box.x + box.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
      }
      await view.scrollIntoViewIfNeeded();
      const before = await page.evaluate(() => window.scrollY);
      await page.screenshot({
        path: testInfo.outputPath("recognition-list.png"),
      });
      await view.click();
      await expect(page).toHaveURL(/\/rules$/);
      const card = page.getByRole("dialog", { name: "查看识别配置" });
      await expect(card.getByLabel("ID", { exact: true })).toHaveValue("C");
      await expect(card.getByLabel("名称", { exact: true })).toHaveValue(
        "Special",
      );
      await expect(card.getByLabel("命名规则")).toHaveAttribute(
        "data-object-identity",
        "A",
      );
      await expect(card.getByLabel("分类规则")).toHaveAttribute(
        "data-object-identity",
        "A",
      );
      await expect(card.getByLabel("目标媒体库")).toHaveAttribute(
        "data-object-identity",
        "movies",
      );
      // The library root is read-only setting evidence: the card names the
      // library's own root and offers no input that could change it.
      await expect(card.getByText(/库根目录由媒体库设置：/)).toBeVisible();
      await expect(card.getByLabel("库根目录")).toHaveCount(0);
      await page.screenshot({
        path: testInfo.outputPath("recognition-view.png"),
        animations: "disabled",
      });
      await card.getByText("条件组 1").click();
      await expect(card.getByLabel("值", { exact: true }).nth(1)).toHaveValue(
        "/C/",
      );
      const body = card.getByRole("region", { name: "识别配置详情" });
      expect(
        await body.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
      await page.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
      await expect(view).toBeFocused();
      expect(await page.evaluate(() => window.scrollY)).toBe(before);
      await view.click();
      await expect(card).toBeVisible();
      await page.reload();
      await expect(page).toHaveURL(/\/rules$/);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(view).toBeVisible();
      expect(
        calls.filter(
          (call) =>
            call.path.startsWith("/api/operations/rules") &&
            call.method !== "GET",
        ),
      ).toEqual([]);
    });
  }

  for (const { width, height, scheme } of [
    { width: 1440, height: 900, scheme: "dark" },
    { width: 390, height: 520, scheme: "light" },
  ]) {
    test(`新版识别配置：条件组按稿只读展开（${width}px）`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height });
      await page.goto("/configuration?panel=appearance");
      await submitSignIn(page, accountForToken(ADMIN_TOKEN));
      await page
        .getByRole("radio", {
          name: scheme === "dark" ? /影院深色/ : /通透浅色/,
        })
        .click();
      await expect(page.locator("html")).toHaveAttribute(
        "data-appearance-scheme",
        scheme,
      );
      await connectOn(page, "/rules");
      const calls = recordApiCalls(page);
      const view = page.getByRole("button", {
        name: "查看 Season probe · season-probe",
        exact: true,
      });
      await view.click();
      const card = page.getByRole("dialog", { name: "查看识别配置" });
      await expect(card.getByLabel("ID", { exact: true })).toHaveValue(
        "season-probe",
      );
      const group = card.locator(".mf-unified-entry").filter({
        has: page.getByText("条件组 1", { exact: true }),
      });
      const toggle = group.locator(":scope > summary");
      await expect(toggle).toContainText("/SeasonProbe/");
      const arrowRotation = () =>
        toggle.evaluate(
          (element) => getComputedStyle(element, "::before").rotate,
        );
      expect(await arrowRotation()).toBe("-90deg");
      await toggle.press("Enter");
      expect(await arrowRotation()).toBe("0deg");
      const combination = group.getByRole("combobox", {
        name: "组合方式",
        exact: true,
      });
      await expect(combination).toHaveValue("and");
      await expect(combination).toBeDisabled();
      const types = group.getByRole("combobox", {
        name: "条件类型",
        exact: true,
      });
      await expect(types).toHaveCount(4);
      await expect(types.first()).toHaveValue("logical");
      for (const [index, [field, operator, value]] of [
        ["resource_library_id", "equals", "source"],
        ["path", "contains", "/SeasonProbe/"],
        ["extension", "in", "mkv"],
      ].entries()) {
        const fieldControl = group
          .getByRole("combobox", { name: "字段", exact: true })
          .nth(index);
        const operatorControl = group
          .getByRole("combobox", { name: "运算符", exact: true })
          .nth(index);
        const valueControl = group.getByLabel("值", { exact: true }).nth(index);
        const caseSensitive = group
          .getByRole("checkbox", { name: "区分大小写", exact: true })
          .nth(index);
        await expect(types.nth(index + 1)).toHaveValue("atomic");
        await expect(types.nth(index + 1)).toBeDisabled();
        await expect(fieldControl).toHaveValue(field);
        await expect(fieldControl).toBeDisabled();
        await expect(operatorControl).toHaveValue(operator);
        await expect(operatorControl).toBeDisabled();
        await expect(valueControl).toHaveValue(value);
        await expect(valueControl).not.toBeEditable();
        await expect(caseSensitive).toBeDisabled();
        await expect(caseSensitive).not.toBeChecked();
      }
      const priority = group.getByRole("spinbutton", { name: "优先级" });
      const score = group.getByRole("spinbutton", { name: "得分" });
      await expect(priority).toBeVisible();
      await expect(priority).toHaveValue("122");
      await expect(priority).not.toBeEditable();
      await expect(score).toHaveValue("100");
      await expect(score).not.toBeEditable();
      for (const name of ["命中后停止", "参与匹配"]) {
        const check = group.getByRole("checkbox", { name, exact: true });
        await expect(check).toBeChecked();
        await expect(check).toBeDisabled();
      }
      const body = card.getByRole("region", { name: "识别配置详情" });
      expect(
        await body.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
      for (const [anchor, filename] of [
        [combination, "condition-fields.png"],
        [priority, "match-settings.png"],
      ] as const) {
        await anchor.scrollIntoViewIfNeeded();
        await card.screenshot({
          path: testInfo.outputPath(filename),
          animations: "disabled",
        });
      }
      await toggle.press("Space");
      await expect(combination).toBeHidden();
      await expect(toggle).toContainText("/SeasonProbe/");
      await card.getByRole("button", { name: "关闭", exact: true }).click();
      await expect(card).toHaveCount(0);
      await expect(view).toBeFocused();
      await expect(page).toHaveURL(/\/rules$/);
      expect(calls).toContainEqual({
        method: "GET",
        path: recognitionPath,
        search: "?id=season-probe",
      });
      expect(calls.filter(({ method }) => method !== "GET")).toEqual([]);
    });
  }

  test("[PATCH-20261215-1] 新版识别配置：慢读开紧凑卡、同卡交接、迟到不串对象、超时与 404 返回清单", async ({
    page,
  }, testInfo) => {
    await connectOn(page, "/rules");
    const card = page.getByRole("dialog", { name: "查看识别配置" });
    const slowPath = `**${recognitionPath}?id=C`;

    // A read that is held past the reveal window opens one compact card and
    // keeps its loading state for its half-second minimum before the same
    // card hands over to the real details.
    let release!: () => void;
    const held = new Promise<void>((resolveDelay) => {
      release = resolveDelay;
    });
    await page.route(slowPath, async (route) => {
      await held;
      await route.continue();
    });
    const slowRequest = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === recognitionPath &&
        new URL(request.url()).search === "?id=C",
    );
    const listBefore = await page.evaluate(() => window.scrollY);
    const openingStarted = Date.now();
    await page.getByRole("button", { name: "查看 Special · C" }).click();
    await slowRequest;
    // Nothing is painted during the first half second.
    await expect(card).toHaveCount(0);
    await expect(card).toHaveCount(1, { timeout: 3_000 });
    const shownAfter = Date.now() - openingStarted;
    expect(shownAfter).toBeGreaterThanOrEqual(400);
    const loading = card.getByRole("status");
    await expect(loading).toHaveText("加载中");
    await expect(card).toHaveClass(/mf-recognition-opening-short/);
    await page.screenshot({
      path: testInfo.outputPath("recognition-opening-loading.png"),
    });
    const settledResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === recognitionPath &&
        new URL(response.url()).search === "?id=C",
    );
    release();
    expect((await settledResponse).ok()).toBe(true);
    await page.unroute(slowPath);
    // The loading state keeps its own half-second minimum after it is painted,
    // then the same card hands over to the real details.
    await page.waitForTimeout(100);
    await expect(card.getByRole("status")).toHaveText("加载中");
    await expect(card.getByLabel("ID", { exact: true })).toHaveValue("C", {
      timeout: 6_000,
    });
    expect(Date.now() - openingStarted).toBeGreaterThanOrEqual(900);
    // One card grew in place: the same shell carries the transition class and
    // the list behind it never moved.
    await expect(card).toHaveClass(/mf-recognition-opening-transition/);
    await expect(card).not.toHaveClass(/mf-recognition-opening-short/);
    await expect(page.locator("[data-modal-card]")).toHaveCount(1);
    expect(await page.evaluate(() => window.scrollY)).toBe(listBefore);
    await page.screenshot({
      path: testInfo.outputPath("recognition-opening-handoff.png"),
      animations: "disabled",
    });

    // A late answer for this object cannot replace another object's card.
    let releaseSlow!: () => void;
    const slowOnce = new Promise<void>((resolveDelay) => {
      releaseSlow = resolveDelay;
    });
    await card.getByRole("button", { name: "关闭查看" }).click();
    await expect(card).toHaveCount(0);
    await page.route(slowPath, async (route) => {
      await slowOnce;
      await route.continue();
    });
    const stayedSlow = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === recognitionPath &&
        new URL(request.url()).search === "?id=C",
    );
    await page.getByRole("button", { name: "查看 Special · C" }).click();
    await stayedSlow;
    await page.getByRole("button", { name: "查看 Normal Movie · A" }).click();
    await expect(card.getByLabel("ID", { exact: true })).toHaveValue("A");
    const lateSettled = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === recognitionPath &&
        new URL(response.url()).search === "?id=C",
    );
    releaseSlow();
    expect((await lateSettled).ok()).toBe(true);
    await page.unroute(slowPath);
    await expect(card.getByLabel("ID", { exact: true })).toHaveValue("A");
    await card.getByRole("button", { name: "关闭查看" }).click();

    // A read that outlives the deadline reports 加载超时, and its late answer
    // never opens a card.
    const calls = recordApiCalls(page);
    let releaseTimeout!: () => void;
    const blocked = new Promise<void>((resolveDelay) => {
      releaseTimeout = resolveDelay;
    });
    await page.route(slowPath, async (route) => {
      await blocked;
      await route.continue();
    });
    await page.getByRole("button", { name: "查看 Special · C" }).click();
    await expect(card.getByRole("alert")).toContainText("加载超时", {
      timeout: 12_000,
    });
    await page.screenshot({
      path: testInfo.outputPath("recognition-opening-timeout.png"),
    });
    const releasedResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === recognitionPath &&
        new URL(response.url()).search === "?id=C",
    );
    releaseTimeout();
    await releasedResponse;
    await page.unroute(slowPath);
    await expect(card.getByRole("alert")).toContainText("加载超时");
    await expect(card.getByLabel("ID", { exact: true })).toHaveCount(0);
    await card.getByRole("button", { name: "关闭查看" }).click();
    await expect(card).toHaveCount(0);

    // An ordinary read failure is the design's short 加载失败 card; closing it
    // returns to the exact list and reopening starts one new read.
    await page.route(
      slowPath,
      async (route) => {
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "service_unavailable" } }),
        });
      },
      { times: 1 },
    );
    const beforeFailure = calls.filter(
      (call) =>
        call.path === recognitionPath &&
        call.method === "GET" &&
        call.search === "?id=C",
    ).length;
    await page.getByRole("button", { name: "查看 Special · C" }).click();
    await expect(card.getByRole("alert")).toContainText("加载失败");
    await expect(card.getByLabel("ID", { exact: true })).toHaveCount(0);
    await card.getByRole("button", { name: "关闭查看" }).click();
    await expect(page).toHaveURL(/\/rules$/);
    expect(
      calls.filter(
        (call) =>
          call.path === recognitionPath &&
          call.method === "GET" &&
          call.search === "?id=C",
      ).length,
    ).toBe(beforeFailure + 1);
    await expect(
      page.getByRole("button", { name: "查看 Special · C" }),
    ).toBeVisible();

    // A retired view parameter opens no card and is cleared to the list.
    await page.goto("/rules?view=missing-about-rules");
    await expect(page).toHaveURL(/\/rules$/);
    await expect(card).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "查看 Special · C" }),
    ).toBeVisible();
    expect(
      calls.filter(
        (call) =>
          call.path.startsWith("/api/operations/rules") &&
          call.method !== "GET",
      ),
    ).toEqual([]);
  });

  test("新版识别配置：三个关闭入口都不接纳退场期间到达的真实详情", async ({
    page,
  }, testInfo) => {
    await connectOn(page, "/rules");
    const entry = page.getByRole("button", { name: "查看 Special · C" });
    await expect(entry).toBeVisible();
    const now = new Date();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(new Date(now.getTime() + 1_000));

    const calls = recordApiCalls(page);
    const detail = (url: string) => {
      const parsed = new URL(url);
      return parsed.pathname === recognitionPath && parsed.search === "?id=C";
    };
    const card = page.getByRole("dialog", { name: "查看识别配置" });
    const layer = page.locator(".mf-modal-layer-exiting");
    for (const action of ["关闭", "关闭查看", "Escape"]) {
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(
        `**${recognitionPath}?id=C`,
        async (route) => {
          const response = await route.fetch();
          await held;
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      const response = page.waitForResponse((value) => detail(value.url()));
      await entry.click();
      await page.clock.runFor(2_650);
      await expect(card.getByRole("status")).toHaveText("加载中");

      if (action === "Escape") await page.keyboard.press(action);
      else
        await card.getByRole("button", { name: action, exact: true }).click();
      await expect(layer).toHaveCount(1);
      release();
      const read = await response;
      expect(read.ok()).toBe(true);
      await read.finished();
      await page.clock.runFor(80);
      await expect(layer.getByRole("status")).toHaveText("加载中");
      await expect(layer.getByLabel("ID", { exact: true })).toHaveCount(0);
      await expect(layer.getByRole("alert")).toHaveCount(0);
      if (action === "关闭") {
        await page.screenshot({
          path: testInfo.outputPath("late-answer-in-exit.png"),
        });
      }
      await page.clock.runFor(120);
      await expect(card).toHaveCount(0);
      await expect(page).toHaveURL(/\/rules$/);
      await expect(entry).toBeFocused();
    }

    await entry.click();
    await expect(card.getByLabel("ID", { exact: true })).toHaveValue("C");
    expect(
      calls.filter(
        (call) =>
          call.path === recognitionPath &&
          call.search === "?id=C" &&
          call.method === "GET",
      ),
    ).toHaveLength(4);
    expect(
      calls.filter(
        (call) =>
          call.path.startsWith("/api/operations/rules") &&
          call.method !== "GET",
      ),
    ).toEqual([]);
  });

  test("[PATCH-20261215-1] 新版识别配置：另一会话发布不含原对象的 Active 后可用键盘返回并查看其余对象", async ({
    page,
    request,
    browser,
  }) => {
    // Two real sessions share one runtime. The second one publishes an Active
    // that no longer contains the viewed identity through the same managed
    // import/validate/activate path the runtime uses; the first session keeps
    // its exact address and card until its own inventory poll observes it.
    const base = "http://127.0.0.1:4183";
    const seeded = await request.post(
      `${base}/__harness__/seed-published-recognition-identities`,
    );
    expect(seeded.ok(), await seeded.text()).toBe(true);
    const secondContext = await browser.newContext();
    try {
      const second = await secondContext.newPage();
      await connectOn(second, "/rules");
      await expect(
        second.getByRole("button", { name: "查看 Special · 特别篇" }),
      ).toBeVisible();

      await page.setViewportSize({ width: 390, height: 520 });
      await connectOn(page, "/rules");
      const calls = recordApiCalls(page);
      await page.getByRole("button", { name: "查看 Special · 特别篇" }).click();
      const card = page.getByRole("dialog", { name: "查看识别配置" });
      await expect(card.getByLabel("ID", { exact: true })).toHaveValue(
        "特别篇",
      );
      // The open card owns the page while it is visible.
      await expect(page.locator("body")).toHaveCSS("overflow", "hidden");

      // The second session publishes the bootstrap Active, which carries no
      // 特别篇 identity.
      const restored = await request.post(
        `${base}/__harness__/restore-published-baseline`,
      );
      expect(restored.ok(), await restored.text()).toBe(true);
      await page.bringToFront();

      // No inventory poll remains: a section switch or list reload is how a
      // first visit observes the newer Active. The open card cannot be replaced
      // by another session's row and closes back to the current list.
      await card.getByRole("button", { name: "关闭查看" }).click();
      await expect(card).toHaveCount(0);
      await page.reload();
      await expect(page).toHaveURL(/\/rules$/);
      await expect(
        page.getByRole("button", { name: "查看 Special · 特别篇" }),
      ).toHaveCount(0);
      // The remaining list is operable again: another identity opens by
      // keyboard from its own row.
      const remaining = page.getByRole("button", {
        name: "查看 Normal Movie · A",
      });
      await remaining.focus();
      await page.keyboard.press("Enter");
      await expect(card.getByLabel("ID", { exact: true })).toHaveValue("A");
      expect(
        calls.filter(
          (call) =>
            call.path.startsWith("/api/operations/rules") &&
            call.method !== "GET",
        ),
      ).toEqual([]);
    } finally {
      await request.post(`${base}/__harness__/restore-published-baseline`);
      await secondContext.close();
    }
  });

  test("[PATCH-20261215-1] 新版规则清单：特殊识别 ID 从真实清单查看、刷新和重新登录", async ({
    page,
    request,
  }, testInfo) => {
    // Four identities each open, refresh and close their own card; the fixture
    // object also carries the harness's full condition list.
    test.setTimeout(180_000);
    const base = "http://127.0.0.1:4183";
    // The fixture Active is published through the same managed import,
    // validate and activate path the runtime uses; the browser journey itself
    // starts from the real Rules list and clicks `查看`.
    const seeded = await request.post(
      `${base}/__harness__/seed-published-recognition-identities`,
    );
    expect(seeded.ok(), await seeded.text()).toBe(true);
    const seededBody = (await seeded.json()) as { identities: string[] };
    try {
      const indexed = await request.get(`${base}${recognitionPath}`, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      });
      expect(indexed.ok()).toBe(true);
      const afterIndex = (await indexed.json()) as {
        items: { id: string; name: string }[];
      };
      // The four published identities are present; they are the rows this
      // journey opens.
      for (const identity of seededBody.identities) {
        expect(afterIndex.items.map((item) => item.id)).toContain(identity);
      }
      expect(afterIndex.items.map((item) => item.id)).not.toContain("C");
      const specialIds = new Set(seededBody.identities);
      const targetRows = afterIndex.items.filter((item) =>
        specialIds.has(item.id),
      );
      expect(targetRows.map((item) => item.id)).toEqual(seededBody.identities);

      await page.setViewportSize({ width: 390, height: 520 });
      const calls = recordApiCalls(page);
      await page.goto("/rules");
      await submitSignIn(page, accountForToken(ADMIN_TOKEN));
      await expect(
        page
          .getByRole("navigation", { name: "规则分类" })
          .getByRole("button", { name: "识别配置" }),
      ).toHaveAttribute("aria-current", "page");
      await expect(page.getByRole("alert")).toHaveCount(0);
      await expect(
        page.getByRole("list", { name: "识别配置清单" }).getByRole("listitem"),
      ).toHaveCount(afterIndex.items.length);
      for (const item of targetRows) {
        await expect(
          page.getByRole("button", {
            name: `查看 ${item.name} · ${item.id}`,
          }),
        ).toHaveCount(1);
        await expect(
          page.getByRole("button", {
            name: `查看 ${item.name} · ${item.id}`,
          }),
        ).toBeVisible();
      }
      await page
        .getByRole("list", { name: "识别配置清单" })
        .scrollIntoViewIfNeeded();
      await page.screenshot({
        path: testInfo.outputPath("recognition-list-special-ids-390.png"),
      });

      for (const item of targetRows) {
        // Every row opens its own exact object from the address the app writes.
        await page
          .getByRole("button", { name: `查看 ${item.name} · ${item.id}` })
          .click();
        const card = page.getByRole("dialog", { name: "查看识别配置" });
        await expect(card.getByLabel("ID", { exact: true })).toHaveValue(
          item.id,
        );
        await expect(card.getByLabel("名称", { exact: true })).toHaveValue(
          item.name,
        );
        // The view stays on the plain list address; no view token is written.
        const address = new URL(page.url());
        expect(address.pathname).toBe("/rules");
        expect(new URLSearchParams(address.search).get("view")).toBeNull();
        const body = card.getByRole("region", { name: "识别配置详情" });
        expect(
          await body.evaluate(
            (element) => element.scrollWidth <= element.clientWidth,
          ),
        ).toBe(true);
        if (item.id === "..") {
          // The fixture's first condition group is the movie path condition.
          await card
            .locator(".mf-recognition-match-list summary")
            .first()
            .click();
          await expect(
            card
              .locator(".mf-unified-entry")
              .first()
              .getByLabel("值", { exact: true })
              .nth(1),
          ).toHaveValue("/电影/");
        }
        if (item.id === "特别篇") {
          await expect(card.getByLabel("命名规则")).toHaveAttribute(
            "data-object-identity",
            "A",
          );
          await expect(card.getByLabel("目标媒体库")).toHaveAttribute(
            "data-object-identity",
            "movies",
          );
        }
        if (item.id === '"2026"') {
          await expect(card.getByLabel("命名规则")).toHaveAttribute(
            "data-object-identity",
            "B",
          );
          await expect(card.getByLabel("目标媒体库")).toHaveAttribute(
            "data-object-identity",
            "tv",
          );
        }
        if (item.id === "show.A+1") {
          await expect(card.getByLabel("命名规则")).toHaveAttribute(
            "data-object-identity",
            "A",
          );
        }

        // A real refresh returns to the list without reopening a card.
        await page.reload();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(page).toHaveURL(/\/rules$/);
        await expect(
          page.getByRole("button", {
            name: `查看 ${item.name} · ${item.id}`,
          }),
        ).toBeVisible();
      }

      // A retired view address lands on the list without reopening a card.
      await page.getByRole("button", { name: "账号菜单" }).click();
      await page.getByRole("menuitem", { name: "退出登录" }).click();
      await page.goto("/rules?view=C");
      await submitSignIn(page, accountForToken(ADMIN_TOKEN));
      await expect(page).toHaveURL(/\/rules$/);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(
        calls.filter(
          (call) =>
            call.path.startsWith("/api/operations/rules") &&
            call.method !== "GET",
        ),
      ).toEqual([]);
    } finally {
      // Restore the fixture Active so the following real journeys keep their
      // own documented object identities.
      const restored = await request.post(
        `${base}/__harness__/restore-published-baseline`,
      );
      expect(restored.ok(), await restored.text()).toBe(true);
    }
  });

  test("新版识别配置：开卡可见状态与动效的桌面、窄屏和减动效对照", async ({
    page,
  }, testInfo) => {
    // The approved design is the 1:1 baseline for this card. These captures
    // record the same viewports, themes and states the offline稿 uses so the
    // review can compare them frame by frame.
    const selectScheme = async (scheme: "dark" | "light") => {
      await page.goto("/configuration?panel=appearance");
      await submitSignIn(page, accountForToken(ADMIN_TOKEN));
      const choice = page.getByRole("radio", {
        name: scheme === "dark" ? /影院深色/ : /通透浅色/,
      });
      await choice.click();
      await expect(page.locator("html")).toHaveAttribute(
        "data-appearance-scheme",
        scheme,
      );
    };
    const card = page.getByRole("dialog", { name: "查看识别配置" });
    for (const scene of [
      { name: "1440", size: { width: 1440, height: 900 } },
      { name: "390", size: { width: 390, height: 520 } },
      { name: "short", size: { width: 1440, height: 380 } },
    ]) {
      for (const theme of ["dark", "light"] as const) {
        await page.setViewportSize(scene.size);
        await selectScheme(theme);
        await connectOn(page, "/rules");
        let release!: () => void;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route(
          `**${recognitionPath}?id=A`,
          async (route) => {
            await held;
            await route.continue();
          },
          { times: 1 },
        );
        await page
          .getByRole("button", { name: "查看 Normal Movie · A" })
          .click();
        await expect(card.getByRole("status")).toContainText("加载中");
        // The design's compact stage: 424×194, its 36 px spinner turning once
        // per 850 ms at a constant speed.
        await expect(card).toHaveCSS(
          "width",
          scene.name === "390" ? "358px" : "424px",
        );
        await expect(card).toHaveCSS("height", "194px");
        expect(
          await page
            .locator(".mf-recognition-opening-spinner")
            .evaluate((element) => {
              const style = getComputedStyle(element);
              return [
                style.width,
                style.height,
                style.animationDuration,
                style.animationTimingFunction,
                style.borderTopColor,
              ];
            }),
        ).toEqual(["36px", "36px", "0.85s", "linear", "rgb(128, 101, 235)"]);
        await page.screenshot({
          path: testInfo.outputPath(
            `opening-loading-${scene.name}-${theme}.png`,
          ),
        });
        release();
        await expect(card.getByLabel("ID", { exact: true })).toHaveValue("A");
        await page.waitForTimeout(400);
        await expect(card).toHaveClass(/mf-recognition-opening-transition/);
        // The handoff resizes the same card over the design's 280 ms curve and
        // settles on the approved 780×720 geometry.
        expect(
          await card.evaluate(
            (element) => getComputedStyle(element).transitionDuration,
          ),
        ).toBe("0.28s, 0.28s");
        const readyBox = await card.boundingBox();
        expect(readyBox).toEqual(
          scene.name === "390"
            ? { x: 4, y: 18, width: 382, height: 484 }
            : scene.name === "short"
              ? { x: 330, y: 24, width: 780, height: 364 }
              : { x: 330, y: 90, width: 780, height: 720 },
        );
        const closeBox = await card
          .getByRole("button", { name: "关闭查看" })
          .boundingBox();
        expect(closeBox).toEqual({
          x: scene.name === "390" ? 336 : 1048,
          y: scene.name === "390" ? 31 : scene.name === "short" ? 43 : 109,
          width: 35,
          height: 35,
        });
        const basicFields = await card
          .locator(".mf-unified-grid")
          .first()
          .boundingBox();
        expect(
          basicFields && {
            x: basicFields.x,
            y: basicFields.y,
            width: basicFields.width,
          },
        ).toEqual({
          x: scene.name === "390" ? 19 : 357,
          y: scene.name === "390" ? 122 : scene.name === "short" ? 143 : 209,
          width: scene.name === "390" ? 352 : 726,
        });
        await page.screenshot({
          path: testInfo.outputPath(`opening-ready-${scene.name}-${theme}.png`),
          animations: "disabled",
        });
        // Sections 03/04 keep their real references and read-only target.
        const body = card.getByRole("region", { name: "识别配置详情" });
        await body.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        await expect(card.getByLabel("元数据策略")).toBeVisible();
        await expect(card.getByText(/库根目录由媒体库设置：/)).toBeVisible();
        await page.screenshot({
          path: testInfo.outputPath(
            `opening-ready-bottom-${scene.name}-${theme}.png`,
          ),
          animations: "disabled",
        });
        await card.getByRole("button", { name: "关闭查看" }).click();
        await expect(card).toHaveCount(0);
      }
    }

    // Reduced motion removes the spin, the size transition and the content
    // transition while keeping the same readable states.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await selectScheme("dark");
    await connectOn(page, "/rules");
    let releaseReduced!: () => void;
    const reducedHeld = new Promise<void>((resolve) => {
      releaseReduced = resolve;
    });
    await page.route(
      `**${recognitionPath}?id=A`,
      async (route) => {
        await reducedHeld;
        await route.continue();
      },
      { times: 1 },
    );
    await page.getByRole("button", { name: "查看 Normal Movie · A" }).click();
    await expect(card.getByRole("status")).toContainText("加载中");
    expect(
      await page
        .locator(".mf-recognition-opening-spinner")
        .evaluate((element) => getComputedStyle(element).animationName),
    ).toBe("none");
    await page.screenshot({
      path: testInfo.outputPath("opening-loading-reduced-motion.png"),
    });
    releaseReduced();
    await expect(card.getByLabel("ID", { exact: true })).toHaveValue("A");
    expect(
      await card.evaluate(
        (element) => getComputedStyle(element).transitionDuration,
      ),
    ).toBe("0s");
    await page.screenshot({
      path: testInfo.outputPath("opening-ready-reduced-motion.png"),
      animations: "disabled",
    });
    await card.getByRole("button", { name: "关闭查看" }).click();
    await expect(card).toHaveCount(0);
  });

  test("[PATCH-20261215-1] 新版识别配置：失败、超时、交接与关闭的连续帧对照", async ({
    page,
  }, testInfo) => {
    // The handoff between the loading card and the real details, the failure
    // and the timeout states, and the close exit are recorded as frames so the
    // transition can be compared with the design without replaying a video.
    const card = page.getByRole("dialog", { name: "查看识别配置" });
    const shots: string[] = [];
    const frame = async (label: string) => {
      const path = testInfo.outputPath(`frame-${label}.png`);
      await page.screenshot({ path, animations: "allow" });
      shots.push(path);
    };

    for (const size of [
      { name: "1440", width: 1440, height: 900 },
      { name: "390", width: 390, height: 520 },
    ]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      await connectOn(page, "/rules");
      await page.getByRole("button", { name: "查看 Normal Movie · A" }).click();
      await expect(card.getByLabel("ID", { exact: true })).toHaveValue("A");
      await frame(`${size.name}-ready`);
      await card.getByRole("button", { name: "关闭查看" }).click();
      await frame(`${size.name}-closing`);
      await expect(card).toHaveCount(0);
      await expect(page).toHaveURL(/\/rules$/);

      // Slow read: capture the compact card, then the four handoff frames.
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(
        `**${recognitionPath}?id=A`,
        async (route) => {
          await held;
          await route.continue();
        },
        { times: 1 },
      );
      await page.getByRole("button", { name: "查看 Normal Movie · A" }).click();
      await expect(card.getByRole("status")).toContainText("加载中");
      await frame(`${size.name}-loading`);
      const motion = card.evaluate(
        (element) =>
          new Promise<
            {
              time: number;
              size: number[];
              loadHeight: number | null;
              bodyHeight: number;
              loadTop: number | null;
              opacity: number;
            }[]
          >((done) => {
            const frames: Parameters<typeof done>[0] = [];
            const shell = element as HTMLElement;
            const surface = shell.querySelector<HTMLElement>(
              ".mf-recognition-opening-surface",
            )!;
            let start: number | undefined;
            const sample = (time: number) => {
              const entering = shell.querySelector<HTMLElement>(
                ".mf-recognition-opening-content.is-entering",
              );
              if (entering) {
                start ??= time;
                const loader = surface.querySelector<HTMLElement>(
                  ".mf-recognition-opening-status.is-leaving",
                );
                frames.push({
                  time: time - start,
                  size: [shell.offsetWidth, shell.offsetHeight],
                  loadHeight: loader?.offsetHeight ?? null,
                  bodyHeight: surface.offsetHeight,
                  loadTop: loader?.offsetTop ?? null,
                  opacity: Number(getComputedStyle(entering).opacity),
                });
                if (time - start >= 300) return done(frames);
              }
              requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
          }),
      );
      release();
      await expect(card.getByLabel("ID", { exact: true })).toHaveValue("A");
      await frame(`${size.name}-handoff-start`);
      await page.waitForTimeout(75);
      await frame(`${size.name}-handoff-mid`);
      const trajectory = await motion;
      await frame(`${size.name}-handoff-settled`);
      await testInfo.attach(`handoff-${size.name}.json`, {
        body: JSON.stringify(trajectory, null, 2),
        contentType: "application/json",
      });
      const overlap = trajectory.filter((sample) => sample.loadHeight !== null);
      expect(overlap.length).toBeGreaterThan(3);
      expect(
        overlap.every(
          (sample) =>
            sample.loadTop === 0 &&
            sample.loadHeight === Math.min(75, sample.bodyHeight),
        ),
      ).toBe(true);
      expect(overlap.some((sample) => sample.bodyHeight > 150)).toBe(true);
      expect(trajectory[0].opacity).toBeLessThan(0.5);
      expect(trajectory.at(-1)).toMatchObject({
        size: size.name === "390" ? [382, 484] : [780, 720],
        loadHeight: null,
        opacity: 1,
      });
      await card.getByRole("button", { name: "关闭查看" }).click();
      await expect(card).toHaveCount(0);
    }

    // Ordinary read failure and the eight second timeout each keep their own
    // short state and close back to the exact list.
    await page.setViewportSize({ width: 1440, height: 900 });
    await connectOn(page, "/rules");
    await page.route(
      `**${recognitionPath}?id=A`,
      async (route) => {
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "service_unavailable" } }),
        });
      },
      { times: 1 },
    );
    await page.getByRole("button", { name: "查看 Normal Movie · A" }).click();
    await expect(card.getByRole("alert")).toContainText("加载失败");
    // The leaving loading mark finishes its own exit before the settled state
    // is captured.
    await page.waitForTimeout(350);
    await expect(card.locator(".mf-recognition-opening-error")).toHaveCSS(
      "color",
      "rgb(223, 70, 79)",
    );
    await frame("1440-failed");
    await card.getByRole("button", { name: "关闭查看" }).click();
    await expect(card).toHaveCount(0);

    let keepOpen!: () => void;
    const neverSettles = new Promise<void>((resolve) => {
      keepOpen = resolve;
    });
    await page.route(
      `**${recognitionPath}?id=A`,
      async (route) => {
        await neverSettles;
        await route.continue();
      },
      { times: 1 },
    );
    await page.getByRole("button", { name: "查看 Normal Movie · A" }).click();
    await expect(card.getByRole("alert")).toContainText("加载超时", {
      timeout: 12_000,
    });
    await page.waitForTimeout(350);
    await frame("1440-timeout");
    keepOpen();
    await card.getByRole("button", { name: "关闭查看" }).click();
    await expect(card).toHaveCount(0);
    expect(shots).toHaveLength(14);
  });

  test("[PATCH-20261215-1] 新版识别配置：另一会话发布策略后查看卡不自动轮询，重新进入读取新名称", async ({
    page,
    browser,
  }) => {
    await page.setViewportSize({ width: 390, height: 520 });
    const viewCalls = recordApiCalls(page);
    await connectOn(page, "/rules");
    await page.getByRole("button", { name: "查看 Special · C" }).click();
    const card = page.getByRole("dialog", { name: "查看识别配置" });
    await expect(card.getByLabel("ID", { exact: true })).toHaveValue("C");
    await expect(card.getByLabel("元数据策略")).toHaveAttribute(
      "data-object-identity",
      "C",
    );
    await expect(card.getByLabel("命名规则")).toHaveAttribute(
      "data-object-identity",
      "A",
    );
    const viewUrl = page.url();
    expect(viewUrl).toMatch(/\/rules$/);

    const secondContext = await browser.newContext();
    try {
      const second = await secondContext.newPage();
      await connectOn(second, "/rules?section=metadataPolicies");
      const metadataRow = second
        .getByRole("listitem")
        .filter({ has: second.locator('code[title="ID C"]') });
      await expect(metadataRow).toContainText("C");
      await metadataRow
        .getByRole("button", { name: "编辑", exact: true })
        .click();
      const metadataCard = second.getByRole("dialog", {
        name: /编辑元数据策略/,
      });
      await expect(metadataCard).toBeVisible();
      const newName = "查看会话重读元数据策略";
      await metadataCard.getByLabel(/^名称/).fill(newName);
      await metadataCard.getByRole("button", { name: "保存" }).click();
      await expect(metadataCard).toHaveCount(0);
      await expect(
        second.getByRole("status").filter({ hasText: `「${newName}」已保存` }),
      ).toBeVisible();

      // The opened card has no background inventory poll: it keeps the exact
      // proven version and stays on the list address until explicitly reopened.
      await expect(card.getByLabel("元数据策略")).toHaveValue("C");
      await expect(card.getByLabel("ID", { exact: true })).toHaveValue("C");
      expect(page.url()).toBe(viewUrl);
      await card.getByRole("button", { name: "关闭查看" }).click();
      await expect(card).toHaveCount(0);

      // Re-entering the inventory reads the newer Active and the same object
      // resolves its referenced metadata policy name from that same version.
      await page.goto("/rules");
      await submitSignIn(page, accountForToken(ADMIN_TOKEN));
      await expect(
        page.getByRole("heading", { name: "整理规则", exact: true }),
      ).toBeVisible();
      await page.getByRole("button", { name: "查看 Special · C" }).click();
      const refreshed = page.getByRole("dialog", { name: "查看识别配置" });
      await expect(refreshed.getByLabel("ID", { exact: true })).toHaveValue(
        "C",
      );
      await expect(refreshed.getByLabel("元数据策略")).toHaveValue(newName);
      await expect(refreshed.getByLabel("元数据策略")).toHaveAttribute(
        "data-object-identity",
        "C",
      );
      await expect(refreshed.getByLabel("命名规则")).toHaveAttribute(
        "data-object-identity",
        "A",
      );
      await expect(refreshed.getByText(/当前卡片仍是 Active 版本/)).toHaveCount(
        0,
      );
      expect(page.url()).toBe(viewUrl);

      // The whole journey issued reads only; no card action wrote anything.
      expect(
        viewCalls.filter(
          (call) =>
            call.path.startsWith("/api/operations/rules") &&
            call.method !== "GET",
        ),
      ).toEqual([]);
    } finally {
      await secondContext.close();
      await page.request.post(
        "http://127.0.0.1:4183/__harness__/restore-published-baseline",
      );
    }
  });
});

function recognitionRow(page: Page, id: string): Locator {
  return page.getByRole("listitem").filter({
    has: page.locator("code").and(page.getByTitle(id, { exact: true })),
  });
}

function recognitionAction(page: Page, id: string, action: string): Locator {
  return recognitionRow(page, id).getByRole("button", {
    name: new RegExp(`^${action} `),
  });
}

async function addRecognition(
  page: Page,
  id: string,
  name: string,
): Promise<Locator> {
  await page.getByRole("button", { name: "添加识别配置", exact: true }).click();
  const card = page.getByRole("dialog", { name: "添加识别配置" });
  await card.getByLabel("ID", { exact: true }).fill(id);
  await card.getByLabel("名称", { exact: true }).fill(name);
  return card;
}

async function saveRecognition(card: Locator) {
  await card.getByRole("button", { name: "保存", exact: true }).click();
  await expect(card).toHaveCount(0);
}

test("识别配置写入：编辑已有描述，默认折叠并读回已保存的值", async ({
  page,
}, testInfo) => {
  await page.goto("/configuration?panel=appearance");
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  const edit = recognitionAction(page, "A", "编辑");
  const card = page.getByRole("dialog", { name: "编辑识别配置" });
  const toggle = card.getByText("描述（选填）", { exact: true });
  const description = card.getByLabel("描述", { exact: true });
  const calls = recordApiCalls(page);
  const writes = () =>
    calls.filter(
      (call) => call.method === "POST" && call.path === recognitionPath,
    ).length;
  const savedDescription = "已核对电影库识别配置";

  for (const { scheme, width, height } of [
    { scheme: "dark", width: 390, height: 520 },
    { scheme: "light", width: 1440, height: 380 },
  ]) {
    await page.setViewportSize({ width, height });
    await page
      .getByRole("radio", {
        name: scheme === "dark" ? /影院深色/ : /通透浅色/,
      })
      .click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-appearance-scheme",
      scheme,
    );
    if (width === 390) {
      await page.getByRole("button", { name: "打开菜单" }).click();
    }
    await page.getByRole("link", { name: "Organizing rules" }).click();
    await edit.click();
    await expect(card.getByLabel("名称", { exact: true })).toHaveValue(
      "Normal Movie",
    );
    await expect(toggle).toBeVisible();
    await expect(description).toBeHidden();
    await expect(card).toHaveCSS("opacity", "1");
    await expect(
      card.getByRole("heading", { name: "匹配条件" }),
    ).toBeInViewport();
    await page.screenshot({
      path: testInfo.outputPath(`${width}x${height}-${scheme}-edit.png`),
    });
    await toggle.click();
    await expect(description).toBeVisible();
    await expect(description).toHaveValue("Standard movie library");
    expect(writes()).toBe(0);

    if (scheme === "dark") {
      await card.getByRole("button", { name: "关闭编辑" }).click();
      await expect(card).toHaveCount(0);
      await page.goto("/configuration?panel=appearance");
    }
  }

  await description.fill(savedDescription);
  await card.getByRole("tab", { name: "完整流程检查" }).click();
  await card.getByRole("tab", { name: "设置" }).click();
  await expect(description).toBeVisible();
  await expect(description).toHaveValue(savedDescription);
  await toggle.click();
  await expect(description).toBeHidden();
  await saveRecognition(card);
  await expect(page.getByText("「Normal Movie」已保存")).toBeVisible();
  expect(writes()).toBe(1);
  await edit.click();
  await expect(toggle).toBeVisible();
  await expect(description).toBeHidden();
  await toggle.click();
  await expect(description).toHaveValue(savedDescription);
  expect(writes()).toBe(1);
});

test("[PATCH-20261215-1] 识别配置写入：六个按钮、真实条件及引用、冲突后恢复", async ({
  page,
  browser,
}, testInfo) => {
  await connectOn(page, "/rules");
  const calls = recordApiCalls(page);
  const id = "写入 . 示例 ";
  const posts = () =>
    calls.filter(
      (call) => call.method === "POST" && call.path === recognitionPath,
    ).length;
  const dimensions = (locator: Locator) =>
    locator.evaluate<[number, number], void, HTMLElement>((element) => [
      element.offsetWidth,
      element.offsetHeight,
    ]);
  const captureConfirmation = async (
    card: Locator,
    action: string,
    name: string,
    summary: string,
  ) => {
    await expect(card.locator("header p")).toHaveText(`${name} · ${id}`);
    await expect(card.getByText(summary, { exact: true })).toBeVisible();
    await expect(
      card.getByRole("button", { name: `关闭${action}` }),
    ).toBeVisible();
    await expect(card.getByRole("button", { name: "取消" })).toBeVisible();
    await expect(
      card.getByRole("button", { name: `确认${action}` }),
    ).toBeVisible();
    expect(await dimensions(card)).toEqual([382, 194]);
    await page.screenshot({
      path: testInfo.outputPath(`confirm-${action}-390-dark.png`),
      animations: "disabled",
    });
  };
  const add = await addRecognition(page, "A", "配置写入证明");
  await add.getByRole("button", { name: "保存", exact: true }).click();
  await expect(add.getByRole("alert")).toContainText("ID 已存在");
  const addClose = add.getByRole("button", { name: "关闭保存提示" });
  await expect(addClose).toBeFocused();
  await addClose.press("Enter");
  await expect(add.getByRole("alert")).toHaveCount(0);
  await expect(add.getByLabel("ID", { exact: true })).toBeFocused();
  await expect(add.getByLabel("名称", { exact: true })).toHaveValue(
    "配置写入证明",
  );
  await add.getByLabel("ID", { exact: true }).fill(id);
  await saveRecognition(add);
  await expect(page.getByText("「配置写入证明」添加成功")).toBeVisible();
  await expect(recognitionRow(page, id).getByText("已停用")).toBeVisible();

  await recognitionAction(page, id, "启用").click();
  const enable = page.getByRole("dialog", { name: "启用识别配置" });
  await enable.getByRole("button", { name: "确认启用" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "未启用：元数据策略不可用",
  );
  await expect(enable).toHaveCount(0);

  await recognitionAction(page, id, "编辑").click();
  const edit = page.getByRole("dialog", { name: "编辑识别配置" });
  await expect(edit.getByLabel("ID", { exact: true })).toHaveValue(id);
  await expect(edit.getByLabel("ID", { exact: true })).toBeDisabled();
  await expect(page).toHaveURL(/\/rules$/);
  await page.reload();
  await expect(edit).toHaveCount(0);
  await recognitionAction(page, id, "编辑").click();
  await expect(edit.getByLabel("ID", { exact: true })).toHaveValue(id);
  await edit.getByRole("button", { name: /添加条件组/ }).click();
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  await expect(edit.getByRole("alert")).toContainText(
    "条件组 1 未添加条件。请添加条件或移除该组。",
  );
  await edit.getByRole("button", { name: "添加条件", exact: true }).click();
  await edit.getByLabel("匹配值", { exact: true }).fill("Task61.3.Rules");
  await edit.getByLabel("优先级", { exact: true }).fill("190");
  await edit.getByRole("button", { name: /添加条件组/ }).click();
  await edit
    .getByRole("combobox", { name: "条件关系", exact: true })
    .selectOption("always");
  await edit.getByRole("checkbox", { name: "参与匹配", exact: true }).uncheck();
  await edit.getByRole("button", { name: "上移条件组 2" }).click();
  for (const field of ["元数据策略", "命名规则", "分类规则", "整理策略"]) {
    await edit
      .getByRole("combobox", { name: field, exact: true })
      .selectOption("A");
  }
  await edit
    .getByRole("combobox", { name: "目标媒体库", exact: true })
    .selectOption("tv");
  await expect(edit.getByText(/库根目录由媒体库设置：/)).toBeVisible();
  await testInfo.attach("recognition-settings", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
  await saveRecognition(edit);
  await expect(page.getByText("「配置写入证明」已保存")).toBeVisible();

  await page.setViewportSize({ width: 390, height: 520 });
  await expect(page.locator("html")).toHaveAttribute(
    "data-appearance-scheme",
    "dark",
  );
  await recognitionAction(page, id, "启用").click();
  await captureConfirmation(
    enable,
    "启用",
    "配置写入证明",
    "启用后，新任务可使用这条配置匹配文件。",
  );
  await enable.getByRole("button", { name: "确认启用" }).click();
  await expect(page.getByText("「配置写入证明」已启用")).toBeVisible();
  await expect(recognitionRow(page, id).getByText("已启用")).toBeVisible();
  await recognitionAction(page, id, "复制").click();
  const copy = page.getByRole("dialog", { name: "复制识别配置" });
  await expect(copy.getByLabel("启用配置")).not.toBeChecked();
  await expect(
    copy.getByRole("combobox", { name: "目标媒体库", exact: true }),
  ).toHaveValue("tv");
  await expect(
    copy.getByRole("button", { name: /条件组 1 不参与匹配/ }),
  ).toBeVisible();
  const copyId = await copy.getByLabel("ID", { exact: true }).inputValue();
  await copy.getByLabel("ID", { exact: true }).fill(id);
  await copy.getByRole("button", { name: "保存", exact: true }).click();
  await expect(copy.getByRole("alert")).toContainText("ID 已存在");
  const copyClose = copy.getByRole("button", { name: "关闭保存提示" });
  await expect(copyClose).toBeFocused();
  await copyClose.press("Enter");
  await expect(copy.getByRole("alert")).toHaveCount(0);
  await expect(copy.getByLabel("ID", { exact: true })).toBeFocused();
  await copy.getByLabel("ID", { exact: true }).fill(copyId);
  await saveRecognition(copy);
  await expect(page.getByText("「配置写入证明 副本」复制成功")).toBeVisible();
  await expect(recognitionRow(page, copyId).getByText("已停用")).toBeVisible();

  const disableAction = recognitionAction(page, id, "停用");
  const disable = page.getByRole("dialog", { name: "停用识别配置" });
  const disableGeometry = async () => ({
    card: await disable.boundingBox(),
    title: await disable.getByRole("heading").boundingBox(),
    close: await disable
      .getByRole("button", { name: "关闭停用" })
      .boundingBox(),
  });
  const beforeCancel = posts();
  let releaseRead!: () => void;
  const heldRead = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let readStatus = 0;
  await page.route(
    (url) =>
      url.pathname === `${recognitionPath}/editor` &&
      url.searchParams.get("action") === "disable" &&
      url.searchParams.get("id") === id,
    async (route) => {
      const real = await route.fetch();
      readStatus = real.status();
      await heldRead;
      await route.fulfill({ response: real });
    },
    { times: 1 },
  );
  const loading = await test.step("停用：等待真实开卡读取", async () => {
    try {
      await disableAction.press("Enter");
      await expect(disable.getByRole("status")).toHaveText("加载中");
      await expect.poll(() => readStatus).toBe(200);
      await expect(disable.locator("header p")).toHaveText(
        `配置写入证明 · ${id}`,
      );
      await expect(
        disable.getByRole("button", { name: "确认停用" }),
      ).toHaveCount(0);
      expect(posts()).toBe(beforeCancel);
      expect(await dimensions(disable)).toEqual([382, 194]);
      await page.screenshot({
        path: testInfo.outputPath("confirm-停用-loading-390-dark.png"),
        animations: "disabled",
      });
      return {
        geometry: await disableGeometry(),
        card: await disable.elementHandle(),
      };
    } finally {
      releaseRead();
    }
  });
  await captureConfirmation(
    disable,
    "停用",
    "配置写入证明",
    "停用后，新任务不再使用这条配置匹配文件。",
  );
  await expect(disable.getByRole("status")).toHaveCount(0);
  expect(await disableGeometry()).toEqual(loading.geometry);
  expect(
    await loading.card?.evaluate(
      (element) => element === document.querySelector('[role="dialog"]'),
    ),
  ).toBe(true);
  expect(posts()).toBe(beforeCancel);
  await page.keyboard.press("Escape");
  await expect(disable).toHaveCount(0);
  await expect(disableAction).toBeFocused();
  expect(posts()).toBe(beforeCancel);
  await expect(recognitionRow(page, id).getByText("已启用")).toBeVisible();
  await page.keyboard.press("Enter");
  const confirmDisable = disable.getByRole("button", { name: "确认停用" });
  await expect(confirmDisable).toBeVisible();
  const secondContext = await browser.newContext();
  const second = await secondContext.newPage();
  try {
    await connectOn(second, "/rules");
    await recognitionAction(second, id, "编辑").click();
    const otherCard = second.getByRole("dialog", { name: "编辑识别配置" });
    await otherCard.getByLabel("名称", { exact: true }).fill("另一会话已编辑");
    await saveRecognition(otherCard);
    await confirmDisable.click();
    await expect(page.getByRole("alert")).toContainText("未停用：配置已更新");
    await expect(disable).toHaveCount(0);
    await expect(recognitionRow(page, id)).toContainText("另一会话已编辑");
    await disableAction.press("Enter");
    const size = await dimensions(confirmDisable);
    const cardSize = await dimensions(disable);
    const beforeDisable = posts();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**${recognitionPath}`, async (route) => {
      if (route.request().method() === "POST") await held;
      await route.continue();
    });
    try {
      await expect(
        disable.getByRole("button", { name: "关闭停用" }),
      ).toBeFocused();
      await disable.getByRole("button", { name: "取消" }).focus();
      await page.keyboard.press("Tab");
      await expect(confirmDisable).toBeFocused();
      await page.keyboard.press("Enter");
      const working = disable.getByRole("button", { name: "正在停用" });
      await expect(working).toHaveAttribute("aria-busy", "true");
      await expect(
        disable.getByRole("button", { name: "取消" }),
      ).toBeDisabled();
      expect(await dimensions(working)).toEqual(size);
      expect(await dimensions(disable)).toEqual(cardSize);
      await page.screenshot({
        path: testInfo.outputPath("confirm-停用-pending-390-dark.png"),
        animations: "disabled",
      });
    } finally {
      release();
    }
    await expect(page.getByText("「另一会话已编辑」已停用")).toBeVisible();
    await expect(recognitionRow(page, id).getByText("已停用")).toBeVisible();
    await expect(recognitionAction(page, id, "查看")).toBeFocused();
    expect(posts()).toBe(beforeDisable + 1);
    await page.unroute(`**${recognitionPath}`);
  } finally {
    await secondContext.close();
  }
  await test.step("启用：从已获得焦点的同行按钮继续", async () => {
    await recognitionAction(page, id, "启用").click();
    await expect(
      enable.getByRole("button", { name: "关闭启用" }),
    ).toBeFocused();
    await enable.getByRole("button", { name: "取消" }).focus();
    await page.keyboard.press("Tab");
    await expect(
      enable.getByRole("button", { name: "确认启用" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(recognitionRow(page, id).getByText("已启用")).toBeVisible();
    await expect(recognitionAction(page, id, "查看")).toBeFocused();
  });
  await recognitionAction(page, id, "移除").click();
  const remove = page.getByRole("dialog", { name: "移除识别配置" });
  await captureConfirmation(
    remove,
    "移除",
    "另一会话已编辑",
    "移除后，此配置将从清单中删除。",
  );
  await remove.getByRole("button", { name: "确认移除" }).click();
  await expect(page.getByText("「另一会话已编辑」已移除")).toBeVisible();
  await expect(recognitionRow(page, id)).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(posts()).toBe(12);
  expect(calls.filter((call) => call.path.endsWith("/form-authority"))).toEqual(
    [],
  );

  await page
    .getByRole("navigation", { name: "规则分类" })
    .getByRole("button", { name: "命名规则" })
    .click();
  await page
    .getByRole("listitem")
    .filter({ has: page.locator('code[title="ID A"]') })
    .getByRole("button", { name: "移除", exact: true })
    .click();
  const policyImpact = page.getByRole("dialog", { name: "移除命名规则" });
  await expect(
    policyImpact.getByRole("listitem").filter({ hasText: "配置写入证明 副本" }),
  ).toContainText("配置写入证明 副本");
  await expect(
    policyImpact.getByRole("button", { name: "确认移除" }),
  ).toHaveCount(0);
});

test("识别配置写入：定位空条件组与超长字段，在原卡修正后发布", async ({
  page,
}, testInfo) => {
  await connectOn(page, "/rules");
  const currentActive = async () => {
    const response = await page.request.get(recognitionPath);
    expect(response.ok()).toBe(true);
    return (await response.json()).active as {
      version: number;
      sequence: number;
    };
  };
  const before = await currentActive();
  const id = "field-review-61-3";
  const card = await addRecognition(page, id, "条件与描述修正");
  const save = card.getByRole("button", { name: "保存", exact: true });
  const feedback = card.getByRole("alert");
  const addGroup = card.getByRole("button", { name: /添加条件组/ });
  const addCondition = card.getByRole("button", {
    name: "添加条件",
    exact: true,
  });
  const operand = card.getByRole("textbox", { name: "匹配值", exact: true });
  await addGroup.click();
  await addCondition.click();
  await operand.fill("FirstReviewSample");
  await addGroup.click();
  await save.click();
  await expect(feedback).toContainText(
    "条件组 2 未添加条件。请添加条件或移除该组。",
  );
  expect(await currentActive()).toEqual(before);
  await page.screenshot({
    path: testInfo.outputPath("empty-second-group.png"),
    animations: "disabled",
  });

  await addCondition.click();
  await operand.fill("SecondReviewSample");
  const name = card.getByLabel("名称", { exact: true });
  await name.fill("名".repeat(513));
  await save.click();
  await expect(feedback).toContainText("名称最多 512 个字符。请缩短后保存。");
  expect(await currentActive()).toEqual(before);
  await name.fill("条件与描述修正");
  await card.getByText("描述（选填）", { exact: true }).click();
  const description = card.getByLabel("描述", { exact: true });
  const longDescription = "述".repeat(1170);
  await description.fill(longDescription);
  await save.click();
  await expect(feedback).toContainText("描述最多 1024 个字符。请缩短后保存。");
  await expect(description).toHaveValue(longDescription);
  await expect(name).toHaveValue("条件与描述修正");
  await expect(operand).toHaveValue("SecondReviewSample");
  expect(await currentActive()).toEqual(before);
  await expect(recognitionRow(page, id)).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("description-too-long.png"),
    animations: "disabled",
  });

  await description.fill("两组条件已核对");
  const priority = card.getByRole("spinbutton", {
    name: "优先级",
    exact: true,
  });
  await priority.fill("1.5");
  await save.click();
  await expect(feedback).toContainText("条件组 2 的优先级须为整数。");
  await expect(priority).toHaveValue("1.5");
  await expect(description).toHaveValue("两组条件已核对");
  await expect(operand).toHaveValue("SecondReviewSample");
  expect(await currentActive()).toEqual(before);
  await expect(recognitionRow(page, id)).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("fractional-priority.png"),
    animations: "disabled",
  });
  await priority.fill("2");

  const score = card.getByRole("spinbutton", { name: "得分", exact: true });
  await score.fill("-1");
  await save.click();
  await expect(feedback).toContainText("条件组 2 的得分须为非负数。");
  await expect(score).toHaveValue("-1");
  await expect(priority).toHaveValue("2");
  await expect(operand).toHaveValue("SecondReviewSample");
  expect(await currentActive()).toEqual(before);
  await expect(recognitionRow(page, id)).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("negative-score.png"),
    animations: "disabled",
  });

  await score.fill("1");
  await saveRecognition(card);
  await expect(recognitionRow(page, id)).toContainText("条件与描述修正");
  expect((await currentActive()).sequence).toBe(before.sequence + 1);
  await recognitionAction(page, id, "查看").click();
  const view = page.getByRole("dialog", { name: "查看识别配置" });
  await expect(view.getByLabel("ID", { exact: true })).toHaveValue(id);
  for (const [group, text] of [
    [1, "FirstReviewSample"],
    [2, "SecondReviewSample"],
  ] as const) {
    const section = view.locator("details").filter({
      has: page.getByText(`条件组 ${group}`, { exact: true }),
    });
    await section.locator(":scope > summary").click();
    await expect(section.getByLabel("值", { exact: true })).toHaveValue(text);
    if (group === 2) {
      await expect(
        section.getByRole("spinbutton", { name: "优先级", exact: true }),
      ).toHaveValue("2");
      await expect(
        section.getByRole("spinbutton", { name: "得分", exact: true }),
      ).toHaveValue("1");
    }
  }
  await page.screenshot({
    path: testInfo.outputPath("published-two-groups.png"),
    animations: "disabled",
  });
});

test("识别完整流程：实际命中身份和目标库，切页保留草稿和样本", async ({
  page,
}) => {
  await connectOn(page, "/rules");
  const calls = recordApiCalls(page);
  const add = await addRecognition(page, "flow-61-3", "完整流程证明");
  await add.getByRole("button", { name: /添加条件组/ }).click();
  await add.getByRole("button", { name: "添加条件", exact: true }).click();
  await add.getByLabel("优先级", { exact: true }).fill("190");
  await add.getByLabel("命中后停止", { exact: true }).check();
  for (const field of ["元数据策略", "命名规则", "分类规则", "整理策略"]) {
    await add
      .getByRole("combobox", { name: field, exact: true })
      .selectOption("A");
  }
  await add
    .getByRole("combobox", { name: "目标媒体库", exact: true })
    .selectOption("tv");
  const tvRoot = (
    await add.getByText(/库根目录由媒体库设置：/).textContent()
  )?.split("：")[1];
  await add.getByRole("button", { name: "保存", exact: true }).click();
  await expect(add.getByRole("alert")).toContainText(
    "请填写条件组 1「文件名」的匹配值",
  );
  await expect(add.getByLabel("优先级", { exact: true })).toHaveValue("190");
  await expect(recognitionRow(page, "flow-61-3")).toHaveCount(0);
  await add.getByLabel("匹配值", { exact: true }).fill("Identification61");
  await saveRecognition(add);
  await recognitionAction(page, "flow-61-3", "启用").click();
  await page.getByRole("button", { name: "确认启用" }).click();
  await expect(
    recognitionRow(page, "flow-61-3").getByText("已启用"),
  ).toBeVisible();

  await recognitionAction(page, "A", "编辑").click();
  const card = page.getByRole("dialog", { name: "编辑识别配置" });
  await card.getByLabel("名称", { exact: true }).fill("未发布的名称");
  await card.getByRole("tab", { name: "完整流程检查" }).click();
  const sample = card.getByLabel("完整流程合成路径");
  await sample.fill("Movies/电影/Identification61.2001.mkv");
  await card.getByLabel("完整流程合成身份标题").fill("Identification 61");
  await card.getByLabel("完整流程合成身份年份").fill("2001");
  await card.getByLabel("完整流程来源资源库").selectOption("source");
  await card.getByRole("tab", { name: "设置" }).click();
  await expect(card.getByLabel("名称", { exact: true })).toHaveValue(
    "未发布的名称",
  );
  await card.getByRole("tab", { name: "完整流程检查" }).click();
  await expect(sample).toHaveValue("Movies/电影/Identification61.2001.mkv");
  expect(
    calls.filter((call) => call.path.endsWith("/complete-flow")),
  ).toHaveLength(0);

  const response = page.waitForResponse((reply) =>
    new URL(reply.url()).pathname.endsWith("/rules/complete-flow"),
  );
  await card
    .getByRole("button", { name: "运行完整流程检查", exact: true })
    .click();
  const result = await (await response).json();
  expect(result.result).toMatchObject({
    recognition: { recognitionType: "flow-61-3" },
    policy: { namingPolicy: "A", classificationPolicy: "A" },
    plan: { mediaLibraryId: "tv" },
  });
  expect(result.result.plan.target).toContain(`${tvRoot}/`);
  await expect(card.getByText("flow-61-3", { exact: true })).toBeVisible();
  await expect(
    card.getByText(result.result.plan.target, { exact: true }),
  ).toBeVisible();
  await expect(card.getByText("tv", { exact: true })).toBeVisible();
  await sample.fill("Movies/电影/Other65.2001.mkv");
  const miss = page.waitForResponse((reply) =>
    new URL(reply.url()).pathname.endsWith("/rules/complete-flow"),
  );
  await card
    .getByRole("button", { name: "重新运行完整流程检查", exact: true })
    .click();
  const other = await (await miss).json();
  expect(other.result.recognition.recognitionType).not.toBe("flow-61-3");
  await expect(card.getByText("flow-61-3", { exact: true })).toHaveCount(0);
  expect(
    calls
      .filter(
        (call) => call.method !== "GET" && !call.path.startsWith("/api/auth/"),
      )
      .map((call) => call.path),
  ).toEqual([
    recognitionPath,
    recognitionPath,
    recognitionPath,
    "/api/operations/rules/complete-flow",
    "/api/operations/rules/complete-flow",
  ]);
});

test("[PATCH-20261215-1] 识别配置写入：原卡核对无关换版，拒绝覆盖同一对象", async ({
  page,
  browser,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 520 });
  await connectOn(page, "/rules");
  await expect(page.locator("html")).toHaveAttribute(
    "data-appearance-scheme",
    "dark",
  );
  const calls = recordApiCalls(page);
  const id = "recheck-61-3";
  await saveRecognition(await addRecognition(page, id, "原配置"));
  const otherContext = await browser.newContext();
  try {
    const other = await otherContext.newPage();
    await connectOn(other, "/rules");
    const card = page.getByRole("dialog", { name: "编辑识别配置" });
    const settings = card.getByRole("tab", { name: "设置", exact: true });
    const flow = card.getByRole("tab", { name: "完整流程检查", exact: true });
    const draft = card.getByLabel("名称", { exact: true });
    const save = card.getByRole("button", { name: "保存", exact: true });
    const verify = card.getByRole("button", {
      name: "重新读取",
      exact: true,
    });
    const edit = recognitionAction(page, id, "编辑");
    await edit.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("list-390x520.png") });
    await edit.click();
    await expect(draft).toHaveValue("原配置");
    await expect(settings).toHaveCSS("width", "104px");
    await expect(settings).toHaveCSS("height", "36px");
    await expect(flow).toHaveCSS("width", "104px");
    await expect(flow).toHaveCSS("height", "36px");
    await expect(settings).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(settings).toHaveCSS("box-shadow", /-2px.*inset/);
    await page.screenshot({
      path: testInfo.outputPath("edit-390x520.png"),
      animations: "disabled",
    });
    await draft.fill("保留并发布此输入");
    await saveRecognition(
      await addRecognition(other, "recheck-other-61-3", "无关的新配置"),
    );
    await save.click();
    const feedback = card.getByRole("alert");
    await expect(feedback).toContainText("配置已更新");
    await expect(save).toBeDisabled();
    await expect(verify).toBeVisible();
    const box = await settings.boundingBox();
    await page.screenshot({
      path: testInfo.outputPath("stale-edit-390x520.png"),
      animations: "disabled",
    });
    const alertBox = await feedback.boundingBox();
    const inputBox = await draft.boundingBox();
    expect(alertBox!.y).toBeGreaterThanOrEqual(box!.y + box!.height);
    expect(inputBox!.y).toBeGreaterThanOrEqual(alertBox!.y + alertBox!.height);
    const flowBox = await flow.boundingBox();
    const saveBox = await save.boundingBox();
    const verifyBox = await verify.boundingBox();
    await settings.press("Tab");
    await expect(flow).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(flow).toBeFocused();
    await expect(flow).toHaveAttribute("aria-selected", "true");
    await expect(flow).toHaveCSS("box-shadow", /-2px.*inset/);
    expect(await flow.boundingBox()).toEqual(flowBox);
    await expect(feedback).toContainText("配置已更新");
    expect(await feedback.boundingBox()).toEqual(alertBox);
    await expect(save).toBeDisabled();
    await expect(verify).toBeVisible();
    expect(await save.boundingBox()).toEqual(saveBox);
    expect(await verify.boundingBox()).toEqual(verifyBox);
    await expect(
      card.getByText("检查已发布配置", { exact: true }),
    ).toBeVisible();
    const source = card.getByLabel("完整流程来源资源库");
    const sample = card.getByLabel("完整流程合成路径");
    const genre = card.getByLabel("完整流程合成身份题材");
    await expect(source).toBeVisible();
    for (const [start, end] of [
      [source, sample],
      [
        card.getByLabel("完整流程合成身份标题"),
        card.getByLabel("完整流程合成身份年份"),
      ],
      [card.getByLabel("完整流程合成身份媒体类型"), genre],
    ]) {
      const left = (await start.locator("..").boundingBox())!;
      const right = (await end.locator("..").boundingBox())!;
      expect(right.y).toEqual(left.y);
      expect(right.x).toBeGreaterThan(left.x + left.width);
    }
    const scroll = card.getByRole("region", { name: "完整流程检查" });
    expect(
      await scroll.evaluate(
        (element) =>
          element.scrollWidth <= element.clientWidth &&
          element.scrollHeight > element.clientHeight,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("flow-390x520.png"),
      animations: "disabled",
    });
    await source.press("Tab");
    await expect(sample).toBeFocused();
    await sample.fill("Movies/电影/Retained.Sample.2024.mkv");
    await genre.scrollIntoViewIfNeeded();
    expect(await save.boundingBox()).toEqual(saveBox);
    await page.screenshot({
      path: testInfo.outputPath("flow-fields-390x520.png"),
      animations: "disabled",
    });
    expect(
      calls.filter((call) => call.path.endsWith("/complete-flow")),
    ).toEqual([]);

    calls.length = 0;
    await verify.click();
    await expect(
      card.getByText("已核对当前配置", { exact: true }),
    ).toBeVisible();
    await expect(flow).toHaveAttribute("aria-selected", "true");
    await expect(save).toBeEnabled();
    await expect(sample).toHaveValue("Movies/电影/Retained.Sample.2024.mkv");
    expect(
      calls.filter((call) => call.path === `${recognitionPath}/editor`),
    ).toEqual([
      {
        method: "GET",
        path: `${recognitionPath}/editor`,
        search: `?action=edit&id=${id}`,
      },
    ]);
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);

    await flow.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(settings).toBeFocused();
    await page.keyboard.press("Space");
    await expect(settings).toHaveAttribute("aria-selected", "true");
    await expect(draft).toHaveValue("保留并发布此输入");
    await flow.click();
    await expect(sample).toHaveValue("Movies/电影/Retained.Sample.2024.mkv");
    await saveRecognition(card);
    await expect(recognitionRow(page, id)).toContainText("保留并发布此输入");

    await recognitionAction(page, id, "编辑").click();
    await draft.fill("不覆盖对方");
    await recognitionAction(other, id, "编辑").click();
    const otherCard = other.getByRole("dialog", { name: "编辑识别配置" });
    await otherCard.getByLabel("名称", { exact: true }).fill("对方的新名称");
    await saveRecognition(otherCard);
    await save.click();
    await expect(feedback).toContainText("配置已更新");
    await flow.click();
    await verify.click();
    await expect(feedback).toContainText("当前对象已更新");
    await expect(save).toBeDisabled();
    await settings.click();
    await expect(draft).toHaveValue("不覆盖对方");
    await card.getByRole("button", { name: "取消", exact: true }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "放弃并关闭" })
      .click();
    await expect(recognitionRow(other, id)).toContainText("对方的新名称");
  } finally {
    await otherContext.close();
  }
});

test("[PATCH-20261215-1] 识别配置写入：确认直接提交，已被移除时报未移除", async ({
  page,
  browser,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 520 });
  await connectOn(page, "/rules");
  const id = "preflight-61-3";
  await saveRecognition(await addRecognition(page, id, "确认前核对"));
  await recognitionAction(page, id, "移除").click();
  const remove = page.getByRole("dialog", { name: "移除识别配置" });
  const button = remove.getByRole("button", { name: "确认移除" });
  await expect(button).toBeVisible();
  const calls = recordApiCalls(page);
  const otherContext = await browser.newContext();
  try {
    const other = await otherContext.newPage();
    await connectOn(other, "/rules");
    await recognitionAction(other, id, "移除").click();
    await other.getByRole("button", { name: "确认移除" }).click();
    await expect(recognitionRow(other, id)).toHaveCount(0);
    await button.click();
    await expect(page.getByRole("alert")).toContainText(
      "未移除：对象已被其他操作移除",
    );
    await expect(recognitionRow(page, id)).toHaveCount(0);
    // The rejected removal starts one read-only current inventory readback
    // after the card exits; it never performs an extra form-authority read.
    expect(
      calls.filter(
        (call) => call.path === recognitionPath && call.method === "GET",
      ),
    ).toHaveLength(1);
    expect(
      calls.filter((call) => call.path.endsWith("/form-authority")),
    ).toEqual([]);
    expect(
      calls.filter(
        (call) => call.path === recognitionPath && call.method === "POST",
      ),
    ).toHaveLength(1);
    await page.screenshot({
      path: testInfo.outputPath("preflight-390x520.png"),
      animations: "disabled",
    });
  } finally {
    await otherContext.close();
  }
});

test("[PATCH-20261215-1] 识别配置写入：原提交收到真实 401，登录后原输入只读核对", async ({
  page,
}) => {
  await connectOn(page, "/rules");
  const id = "auth-recheck-61-3";
  const calls = recordApiCalls(page);
  const add = await addRecognition(page, id, "过期前输入");
  const expiresOnSubmit = async (route: import("@playwright/test").Route) => {
    if (route.request().method() !== "POST") return route.continue();
    const logout = await page.request.post("/api/auth/logout", {
      headers: { Origin: new URL(route.request().url()).origin },
      data: {},
    });
    expect(logout.ok()).toBe(true);
    await route.continue();
  };
  await page.route(`**${recognitionPath}`, expiresOnSubmit);
  const rejected = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === recognitionPath,
  );
  const save = add.getByRole("button", { name: "保存", exact: true });
  await save.click();
  expect((await rejected).status()).toBe(401);
  await page.unroute(`**${recognitionPath}`, expiresOnSubmit);
  await expect(page.getByText("登录已过期", { exact: true })).toBeVisible();
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  await expect(add.getByLabel("名称", { exact: true })).toHaveValue(
    "过期前输入",
  );
  await expect(save).toBeDisabled();
  await expect(recognitionRow(page, id)).toHaveCount(0);
  await add.getByRole("button", { name: "重新读取", exact: true }).click();
  await expect(add.getByRole("status")).toContainText("已核对当前配置");
  expect(
    calls.filter(
      (call) => call.path === recognitionPath && call.method === "POST",
    ),
  ).toHaveLength(1);
  await saveRecognition(add);
  await expect(recognitionRow(page, id)).toContainText("过期前输入");
  expect(
    calls.filter(
      (call) => call.path === recognitionPath && call.method === "POST",
    ),
  ).toHaveLength(2);
});

test("识别配置写入：慢读同卡、丢回执只核对原提交", async ({
  page,
}, testInfo) => {
  await connectOn(page, "/rules");
  const calls = recordApiCalls(page);
  await page.setViewportSize({ width: 390, height: 520 });
  let release!: () => void;
  const load = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    `**${recognitionPath}/editor?action=create`,
    async (route) => {
      const real = await route.fetch();
      await load;
      await route.fulfill({ response: real });
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "添加识别配置", exact: true }).click();
  const add = page.getByRole("dialog", { name: "添加识别配置" });
  await expect(add.getByRole("status")).toContainText("加载中");
  await page.screenshot({
    path: testInfo.outputPath("recognition-add-390-loading.png"),
  });
  const element = await add.elementHandle();
  release();
  await add.getByLabel("ID", { exact: true }).fill("lost-recognition");
  await add.getByLabel("名称", { exact: true }).fill("丢回执核对");
  expect(
    await element?.evaluate(
      (element) => element === document.querySelector('[role="dialog"]'),
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("recognition-add-390-ready.png"),
    animations: "disabled",
  });

  let actualStatus = 0;
  await page.route(`**${recognitionPath}`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const real = await route.fetch();
    actualStatus = real.status();
    await route.abort("failed");
  });
  const button = add.getByRole("button", { name: "保存", exact: true });
  await button.click();
  await expect(page.getByText("「丢回执核对」添加成功")).toBeVisible();
  expect(actualStatus).toBe(200);
  await expect(
    recognitionRow(page, "lost-recognition").getByText("已停用"),
  ).toBeVisible();
  expect(
    calls.filter(
      (call) => call.method === "POST" && call.path === recognitionPath,
    ),
  ).toHaveLength(1);
  expect(
    calls.filter((call) => call.path === `${recognitionPath}/submission`),
  ).toHaveLength(1);
});

test("识别配置写入：停用开卡就绪、断连与超时的连续帧对照", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 520 });
  await connectOn(page, "/rules");
  await expect(page.locator("html")).toHaveAttribute(
    "data-appearance-scheme",
    "dark",
  );
  const calls = recordApiCalls(page);
  const entry = recognitionAction(page, "A", "停用");
  const card = page.getByRole("dialog", { name: "停用识别配置" });
  const matchesRead = (url: URL) =>
    url.pathname === `${recognitionPath}/editor` &&
    url.searchParams.get("action") === "disable" &&
    url.searchParams.get("id") === "A";

  for (const [outcome, label] of [
    ["ready", "停用后，新任务不再使用这条配置匹配文件。"],
    ["failed", "加载失败"],
    ["timeout", "加载超时"],
  ] as const) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let upstreamStatus = 0;
    await page.route(
      matchesRead,
      async (route) => {
        const response = await route.fetch();
        upstreamStatus = response.status();
        await held;
        if (outcome === "failed") await route.abort("failed");
        else await route.fulfill({ response });
      },
      { times: 1 },
    );

    try {
      await entry.click();
      await expect(card.getByRole("status")).toHaveText("加载中");
      await expect.poll(() => upstreamStatus).toBe(200);
      await page.screenshot({
        path: testInfo.outputPath(`${outcome}-loading.png`),
      });
      const motion = card.evaluate(
        (shell, label) =>
          new Promise<
            {
              time: number;
              opacity: number;
              y: number;
              leaving: number;
              size: number[];
            }[]
          >((done) => {
            const frames: Parameters<typeof done>[0] = [];
            let start: number | undefined;
            const sample = (time: number) => {
              const next = Array.from(
                shell.querySelectorAll(".mf-recognition-opening-surface > *"),
              ).find((node) => node.textContent?.includes(label));
              if (next) {
                start ??= time;
                const style = getComputedStyle(next);
                const loader = shell.querySelector(
                  ".mf-recognition-opening-status.is-leaving",
                );
                frames.push({
                  time: time - start,
                  opacity: Number(style.opacity),
                  y:
                    style.transform === "none"
                      ? 0
                      : new DOMMatrixReadOnly(style.transform).m42,
                  leaving:
                    loader === null
                      ? 0
                      : Number(getComputedStyle(loader).opacity),
                  size: [
                    (shell as HTMLElement).offsetWidth,
                    (shell as HTMLElement).offsetHeight,
                  ],
                });
                if (time - start >= 300) return done(frames);
              }
              requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
          }),
        label,
      );
      if (outcome !== "timeout") release();
      await expect(card.getByText(label, { exact: true })).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`${outcome}-handoff.png`),
      });
      const frames = await motion;
      await writeFile(
        testInfo.outputPath(`${outcome}-frames.json`),
        JSON.stringify(frames, null, 2),
      );
      expect(frames[0]).toMatchObject({ size: [382, 194] });
      expect(frames[0].opacity).toBeLessThan(0.5);
      expect(frames[0].y).toBeGreaterThan(2.5);
      expect(frames[0].leaving).toBeGreaterThan(0.5);
      expect(
        frames.some(
          ({ opacity, leaving }) =>
            opacity > 0 && opacity < 1 && leaving > 0 && leaving < 1,
        ),
      ).toBe(true);
      expect(
        frames.every(({ size }) => size[0] === 382 && size[1] === 194),
      ).toBe(true);
      expect(frames.at(-1)).toMatchObject({ opacity: 1, y: 0, leaving: 0 });
      await page.screenshot({
        path: testInfo.outputPath(`${outcome}-settled.png`),
      });

      const confirm = card.getByRole("button", { name: "确认停用" });
      if (outcome === "timeout") {
        const lateRead = page.waitForResponse((response) =>
          matchesRead(new URL(response.url())),
        );
        release();
        expect((await lateRead).status()).toBe(200);
        await expect(card.getByRole("alert")).toHaveText("加载超时");
      }
      if (outcome !== "ready") await expect(confirm).toHaveCount(0);
      await card
        .getByRole("button", {
          name: outcome === "ready" ? "取消" : "关闭",
          exact: true,
        })
        .click();
      await expect(card).toHaveCount(0);
      if (outcome !== "ready") {
        await entry.click();
        await expect(confirm).toBeVisible();
        await card.getByRole("button", { name: "取消", exact: true }).click();
        await expect(card).toHaveCount(0);
      }
    } finally {
      release();
    }
  }
  expect(calls.filter((call) => call.method === "POST")).toEqual([]);
});

test("[PATCH-20261215-1] 识别配置写入：添加超时后不刷新，以相同 ID 显式保存", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 520 });
  await connectOn(page, "/rules");
  const calls = recordApiCalls(page);
  const id = "timeout-reopen-61-3";
  const original = await addRecognition(page, id, "未送到服务端的输入");
  const postPattern = `**${recognitionPath}`;
  let originalSubmission: string | undefined;
  const dropPost = async (route: import("@playwright/test").Route) => {
    if (route.request().method() !== "POST") return route.continue();
    originalSubmission = route.request().postDataJSON().submissionId;
    await route.abort("failed");
  };
  await page.route(postPattern, dropPost);
  const receipt = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `${recognitionPath}/submission`,
  );
  await original.getByRole("button", { name: "保存", exact: true }).click();
  expect(await (await receipt).json()).toMatchObject({ state: "UNRESOLVED" });
  const toast = page.locator(".mf-storage-success-toast");
  await expect(toast).toHaveText("操作超时，请以实际页面为准");
  await expect(toast).toHaveCSS("opacity", "1");
  await expect(original).toHaveCount(0);
  expect(originalSubmission).toBeDefined();
  expect(
    calls.filter(
      (call) => call.path === recognitionPath && call.method === "POST",
    ),
  ).toHaveLength(1);
  await expect(recognitionRow(page, id)).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("add-timeout.png"),
    animations: "disabled",
  });
  const receiptReads = () =>
    calls.filter((call) => call.path === `${recognitionPath}/submission`);
  const beforeReopen = receiptReads().length;
  await page.unroute(postPattern, dropPost);

  const retry = await addRecognition(page, id, "本次输入");
  const next = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === recognitionPath &&
      request.method() === "POST",
  );
  await saveRecognition(retry);
  expect((await next).postDataJSON().submissionId).not.toBe(originalSubmission);
  await expect(recognitionRow(page, id)).toContainText("本次输入");
  expect(receiptReads()).toHaveLength(beforeReopen);
  const writes = () =>
    calls.filter(
      (call) => call.path === recognitionPath && call.method === "POST",
    );
  expect(writes()).toHaveLength(2);
  await page.reload();
  await expect(recognitionRow(page, id)).toContainText("本次输入");
  await expect(original).toHaveCount(0);
  await expect(toast).toHaveCount(0);
  expect(receiptReads()).toHaveLength(beforeReopen);
  expect(writes()).toHaveLength(2);
});

test("[PATCH-20261215-1] 识别配置写入：移除超时只提示一次，迟到成功和两次刷新不查回执", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 520 });
  await connectOn(page, "/rules");
  const id = "timeout-remove-61-3";
  await saveRecognition(await addRecognition(page, id, "迟到的移除"));
  const calls = recordApiCalls(page);
  await recognitionAction(page, id, "移除").click();
  const remove = page.getByRole("dialog", { name: "移除识别配置" });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let upstreamStatus = 0;
  let originalSubmission = "";
  const receiptReads: URL[] = [];
  await page.route(`**${recognitionPath}/submission?*`, async (route) => {
    receiptReads.push(new URL(route.request().url()));
    await route.abort("failed");
  });
  await page.route(`**${recognitionPath}`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    originalSubmission = route.request().postDataJSON().submissionId;
    const response = await route.fetch();
    upstreamStatus = response.status();
    await held;
    await route.fulfill({ response });
  });
  const toast = page.locator(".mf-storage-success-toast");
  try {
    await remove.getByRole("button", { name: "确认移除" }).click();
    await expect.poll(() => upstreamStatus).toBe(200);
    await expect(toast).toHaveText("操作超时，请以实际页面为准");
    await expect(toast).toHaveCSS("opacity", "1");
    await expect(remove).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath("remove-timeout.png"),
      animations: "disabled",
    });
    const late = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === recognitionPath &&
        response.request().method() === "POST",
    );
    expect(originalSubmission).toBeTruthy();
    expect(receiptReads.length).toBeGreaterThan(0);
    expect(
      receiptReads.every(
        (url) => url.searchParams.get("submissionId") === originalSubmission,
      ),
    ).toBe(true);
    const receiptsAtTimeout = receiptReads.length;
    release();
    expect(await (await late).json()).toMatchObject({ state: "COMMITTED" });
    await page.waitForTimeout(250);
    // The timeout card closed without trusting a late result; the old list can
    // remain until its next explicit refresh reads the current inventory.
    await expect(recognitionRow(page, id)).toHaveCount(1);
    await expect(page.getByText("「迟到的移除」已移除")).toHaveCount(0);
    expect(receiptReads).toHaveLength(receiptsAtTimeout);
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(1);
    for (let refresh = 0; refresh < 2; refresh++) {
      const reread = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === recognitionPath &&
          response.request().method() === "GET",
      );
      await page.reload();
      expect((await reread).ok()).toBe(true);
      await expect(
        page.getByRole("list", { name: "识别配置清单" }),
      ).toBeVisible();
      await expect(recognitionRow(page, id)).toHaveCount(0);
      await expect(remove).toHaveCount(0);
      await expect(toast).toHaveCount(0);
      expect(calls.filter((call) => call.method !== "GET")).toHaveLength(1);
      expect(receiptReads).toHaveLength(receiptsAtTimeout);
    }
  } finally {
    release();
  }
});

test("[PATCH-20261215-1] 识别配置写入：清单断连显示读取失败，恢复后读取当前清单", async ({
  page,
  browser,
}, testInfo) => {
  await connectOn(page, "/rules");
  await expect(recognitionRow(page, "A")).toBeVisible();
  const calls = recordApiCalls(page);
  const dropRead = async (route: import("@playwright/test").Route) => {
    if (route.request().method() !== "GET") return route.continue();
    await route.abort("failed");
  };
  const otherContext = await browser.newContext();
  const routePath = (url: URL) => url.pathname === recognitionPath;
  try {
    await page.route(routePath, dropRead);
    await page.reload();
    await expect(page.getByRole("alert")).toContainText("暂时无法读取识别配置");
    await expect(recognitionRow(page, "A")).toHaveCount(0);
    await expect(page.locator(".mf-storage-success-toast")).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath("inventory-read-failure.png"),
      animations: "disabled",
    });

    const other = await otherContext.newPage();
    const id = "refresh-current-61-3";
    await connectOn(other, "/rules");
    await saveRecognition(await addRecognition(other, id, "另一会话发布"));
    await expect(recognitionRow(other, id)).toBeVisible();
    await page.unroute(routePath, dropRead);
    await page.getByRole("button", { name: "重新读取", exact: true }).click();
    await expect(recognitionRow(page, id)).toContainText("另一会话发布");
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" ||
          call.path === `${recognitionPath}/submission`,
      ),
    ).toEqual([]);
  } finally {
    await otherContext.close();
  }
});

test("[PATCH-20261215-1] 离开整理规则后返回：只使用本次读取的识别清单", async ({
  page,
}) => {
  await connectOn(page, "/rules");
  const tabs = page.getByRole("navigation", { name: "规则分类" });
  const recognition = tabs.getByRole("button", {
    name: "识别配置",
    exact: true,
  });
  const panel = page.getByRole("region", { name: "识别配置", exact: true });
  const list = panel.getByRole("list", { name: "识别配置清单" });
  await expect(recognitionRow(page, "A")).toBeVisible();
  await tabs.getByRole("button", { name: "命名规则", exact: true }).click();
  await expect(list).toHaveCount(0);

  let releaseBeforeExit!: () => void;
  let releaseAfterReturn!: () => void;
  const beforeExit = new Promise<void>((resolve) => {
    releaseBeforeExit = resolve;
  });
  const afterReturn = new Promise<void>((resolve) => {
    releaseAfterReturn = resolve;
  });
  const routePath = (url: URL) => url.pathname === recognitionPath;
  const waitPath = `**${recognitionPath}?**`;
  let reads = 0;
  await page.route(routePath, async (route) => {
    expect(route.request().method()).toBe("GET");
    const held = reads++ === 0 ? beforeExit : afterReturn;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await held;
    await route.fulfill({ response });
  });
  try {
    // Returning to an already-read, current tab in the same visit keeps its
    // rows and issues no extra inventory read.
    await recognition.click();
    expect(reads).toBe(0);
    await expect(recognitionRow(page, "A")).toBeVisible();

    await page
      .getByRole("link", { name: "Configuration", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "系统设置", exact: true }),
    ).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/rules$/);
    await expect(recognition).toHaveAttribute("aria-current", "page");
    await expect(panel).toBeVisible();
    // The same history entry restores its browsed range immediately while
    // the fresh first-batch read runs in the background.
    await expect(recognitionRow(page, "A")).toBeVisible();
    expect(await list.count()).toBe(1);
    await expect.poll(() => reads).toBe(1);

    const currentResponse = page.waitForResponse(waitPath);
    releaseBeforeExit();
    expect((await currentResponse).ok()).toBe(true);
    await expect(recognitionRow(page, "A")).toBeVisible();
    await expect(panel.getByRole("status")).toHaveCount(0);
  } finally {
    releaseBeforeExit();
    releaseAfterReturn();
    await page.unrouteAll({ behavior: "wait" });
  }
});

for (const width of [1440, 390]) {
  test(`[PATCH-20261215-1] 浏览器刷新：从会话恢复到识别清单时保留应用外框（${width}px）`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await connectOn(page, "/rules");
    const list = page.getByRole("list", { name: "识别配置清单" });
    const tabs = page.locator(".mf-rules-nav");
    await expect(list).toBeVisible();
    const settledTabs = (await tabs.boundingBox())!;

    const holdRead = async (url: string) => {
      let release!: () => void;
      let arrived!: () => void;
      const started = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(url, async (route) => {
        const response = await route.fetch();
        arrived();
        await held;
        await route.fulfill({ response });
      });
      return { started, release };
    };
    const session = await holdRead("**/api/auth/status");
    const recognition = await holdRead(`**${recognitionPath}?**`);
    const calls = recordApiCalls(page);
    const progress = page.locator(".mf-shell-page-wait .mf-workspace-tab-wait");
    const heading = page.getByRole("heading", {
      name: "整理规则",
      exact: true,
    });
    const assertPendingList = async () => {
      await expect(page.locator(".mf-shell-topbar")).toBeVisible();
      await expect(heading).toBeHidden();
      await expect(tabs).toBeHidden();
      await expect(
        page.getByText("Not connected", { exact: true }),
      ).toHaveCount(0);
      await expect(page.getByText("暂无识别配置。")).toHaveCount(0);
      await expect(list).toHaveCount(0);
    };
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
      await session.started;
      await assertPendingList();
      await expect(progress).toBeHidden();
      expect(
        calls.filter((call) => call.path.startsWith("/api/operations/rules/")),
      ).toEqual([]);

      session.release();
      await recognition.started;
      await assertPendingList();
      await expect(progress).toBeVisible();
      recognition.release();
      await expect(list).toBeVisible();
      await expect(heading).toBeVisible();
      await expect(progress).toBeHidden();
      await expect(
        page.getByRole("heading", { name: "识别配置", exact: true }),
      ).toBeVisible();
      await expect(
        tabs.getByRole("button", { name: "命名规则" }),
      ).toBeEnabled();
      expect((await tabs.boundingBox())!.y).toBeGreaterThanOrEqual(
        settledTabs.y,
      );
      expect(calls.every((call) => call.method === "GET")).toBe(true);
    } finally {
      session.release();
      recognition.release();
      await page.unrouteAll({ behavior: "wait" });
    }
  });

  test(`[PATCH-20261215-1] 切回识别配置：同一 Active 重读在途时保留清单（${width}px）`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await connectOn(page, "/rules");
    const tabs = page.getByRole("navigation", { name: "规则分类" });
    const panel = page.getByRole("region", { name: "识别配置", exact: true });
    const list = panel.getByRole("list", { name: "识别配置清单" });
    await expect(list).toBeVisible();
    const originalHeight = (await panel.boundingBox())!.height;
    await tabs.getByRole("button", { name: "命名规则" }).click();
    await expect(list).toHaveCount(0);

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const url = `**${recognitionPath}`;
    let reads = 0;
    try {
      await page.route(url, async (route) => {
        reads += 1;
        const response = await route.fetch();
        await held;
        await route.fulfill({ response });
      });
      await tabs.getByRole("button", { name: "识别配置" }).click();
      // Same visit and same Active: the already-read tab keeps its inventory
      // without triggering another read.
      await expect(recognitionRow(page, "A")).toBeVisible();
      expect(reads).toBe(0);
      await expect(recognitionRow(page, "A")).toBeVisible();
      expect((await panel.boundingBox())!.height).toBeCloseTo(
        originalHeight,
        0,
      );
      await expect(panel.getByRole("status")).toHaveCount(0);
      release();
      await expect(recognitionRow(page, "A")).toBeVisible();
    } finally {
      release();
      await page.unrouteAll({ behavior: "wait" });
    }
  });
}

test("[PATCH-20261215-1] 命名规则失败重试保留操作员最后读到的行与偏移", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await connectOn(page, "/rules?section=namingPolicies");
  const templateResponse = await page.request.get(
    "/api/operations/rules/inventory?family=namingPolicies&limit=100",
  );
  expect(templateResponse.ok()).toBe(true);
  const template = (await templateResponse.json()) as Record<string, unknown>;
  await page.setViewportSize({ width: 1440, height: 620 });
  const writes: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/") && request.method() !== "GET") {
      writes.push(`${request.method()} ${url.pathname}`);
    }
  });
  type Scenario =
    | "first-click"
    | "first-space"
    | "first-enter"
    | "second-click"
    | "second-space"
    | "second-enter"
    | "wheel"
    | "arrow"
    | "pageup"
    | "space"
    | "pagedown"
    | "shift-space"
    | "first-arrow-fail"
    | "second-wheel-fail"
    | "first-nomove";
  const userModes = new Set<Scenario>([
    "wheel",
    "arrow",
    "pageup",
    "space",
    "pagedown",
    "shift-space",
  ]);
  const afterScrollFailureModes = new Set<Scenario>([
    "first-arrow-fail",
    "second-wheel-fail",
  ]);
  const makeRow = (index: number, prefix = "rule") => ({
    id: `${prefix}-${String(index).padStart(3, "0")}`,
    name: `Naming ${prefix} ${index}`,
    description: "",
    enabled: true,
    summary: "movie templates",
    references: { incoming: 0, impact: "unreferenced" },
  });
  const baseRows = Array.from({ length: 200 }, (_, index) => makeRow(index));
  let mode: Scenario = "first-click";
  let phase: "initial" | "restore" | "retry" = "initial";
  let failed = false;
  let dataset = baseRows;
  let hold: Promise<void> | undefined;
  let releaseHold: (() => void) | undefined;
  let prepend = false;
  const requests: { after: string | null }[] = [];

  await page.route("**/api/operations/rules/inventory*", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("family") !== "namingPolicies") {
      await route.continue().catch(() => undefined);
      return;
    }
    const after = url.searchParams.get("after");
    requests.push({ after });
    const userMode = userModes.has(mode);
    const afterScrollFailure = afterScrollFailureModes.has(mode);
    if (phase === "restore" && !userMode && !failed) {
      const failingAfter = mode.startsWith("second") ? "rule-099" : null;
      if (after === failingAfter) {
        failed = true;
        await new Promise((resolve) =>
          setTimeout(resolve, afterScrollFailure ? 2_000 : 380),
        );
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "service_unavailable" } }),
        });
        return;
      }
    }
    if (phase === "restore" && userMode && after === null && hold) {
      await hold;
    }
    if (prepend && phase === "retry" && after === null) {
      prepend = false;
      dataset = [
        makeRow(0, "new"),
        makeRow(1, "new"),
        makeRow(2, "new"),
        ...baseRows,
      ];
    }
    const start =
      after === null ? 0 : dataset.findIndex((row) => row.id === after) + 1;
    if (start < 0 || start > dataset.length) {
      await route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "invalid_request" } }),
      });
      return;
    }
    const slice = dataset.slice(start, start + 100);
    const hasMore = start + slice.length < dataset.length;
    const nextAfter = hasMore ? slice[slice.length - 1]!.id : null;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...template,
        available: true,
        reason: null,
        active: template.active ?? {
          status: "ACTIVE",
          version: 1,
          sequence: 1,
        },
        hasMore,
        nextAfter,
        sections: {
          ...((template.sections as Record<string, unknown>) ?? {}),
          namingPolicies: slice,
        },
      }),
    });
  });
  const visibleAnchor = () =>
    page.evaluate(() => {
      const nodes = Array.from(
        document.querySelectorAll<HTMLElement>("[data-rule-row]"),
      );
      for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        if (rect.height > 0 && rect.bottom > 0) {
          return {
            id: node.getAttribute("data-rule-row"),
            top: rect.top,
          };
        }
      }
      return null;
    });
  const activationKey = (nextMode: Scenario): "click" | "space" | "enter" =>
    nextMode.endsWith("-space")
      ? "space"
      : nextMode.endsWith("-enter")
        ? "enter"
        : "click";

  try {
    for (const nextMode of [
      "first-click",
      "first-space",
      "first-enter",
      "second-click",
      "second-space",
      "second-enter",
      "wheel",
      "arrow",
      "pageup",
      "space",
      "pagedown",
      "shift-space",
      "first-arrow-fail",
      "second-wheel-fail",
      "first-nomove",
    ] as const) {
      mode = nextMode;
      phase = "initial";
      failed = false;
      const userMode = userModes.has(nextMode);
      const afterScrollFailure = afterScrollFailureModes.has(nextMode);
      dataset = baseRows;
      prepend = !userMode;
      hold = undefined;
      releaseHold = undefined;
      await page.goto("/rules?section=namingPolicies");
      const rows = page.locator("[data-rule-row]");
      await expect(rows).toHaveCount(100);
      await page.evaluate(() => {
        const scroller = document.scrollingElement ?? document.documentElement;
        scroller.scrollTop = scroller.scrollHeight;
      });
      await expect(rows).toHaveCount(200, { timeout: 8_000 });
      const anchor = rows.nth(userMode || afterScrollFailure ? 100 : 150);
      const anchorId = await anchor.getAttribute("data-rule-row");
      const anchorBlock = userMode || afterScrollFailure ? "start" : "center";
      await anchor.evaluate(
        (node, block: ScrollLogicalPosition) => node.scrollIntoView({ block }),
        anchorBlock,
      );
      await page.waitForTimeout(320);
      const originalTop = await anchor.evaluate(
        (node) => node.getBoundingClientRect().top,
      );
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

      if (userMode) {
        let resolveHold!: () => void;
        hold = new Promise<void>((resolve) => {
          resolveHold = resolve;
        });
        releaseHold = resolveHold;
      }
      phase = "restore";
      await page
        .getByRole("link", { name: "Configuration", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: "系统设置", exact: true }),
      ).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(/\/rules\?section=namingPolicies/);
      const configuration = page.getByRole("link", {
        name: "Configuration",
        exact: true,
      });

      if (userMode) {
        await expect(rows).toHaveCount(200);
        await expect(configuration).toBeFocused();
        await page.waitForTimeout(300);
        const beforeScroll = await page.evaluate(() => window.scrollY);
        if (nextMode === "wheel") {
          await page.mouse.move(700, 420);
          await page.mouse.wheel(0, -360);
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeLessThan(beforeScroll - 100);
        } else if (nextMode === "arrow") {
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("ArrowDown");
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeGreaterThan(beforeScroll + 30);
        } else if (nextMode === "space") {
          await page.keyboard.press("Space");
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeGreaterThan(beforeScroll + 100);
        } else if (nextMode === "shift-space") {
          await page.keyboard.press("Shift+Space");
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeLessThan(beforeScroll - 100);
        } else if (nextMode === "pagedown") {
          await page.keyboard.press("PageDown");
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeGreaterThan(beforeScroll + 100);
        } else {
          await page.keyboard.press("PageUp");
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeLessThan(beforeScroll - 100);
        }
        await page.waitForTimeout(450);
        const userAnchor = await visibleAnchor();
        expect(userAnchor).not.toBeNull();
        releaseHold?.();
        hold = undefined;
        releaseHold = undefined;
        await expect(rows).toHaveCount(200);
        await page.waitForTimeout(280);
        const restoredAnchor = await visibleAnchor();
        expect(restoredAnchor?.id).toBe(userAnchor?.id);
        expect(
          Math.abs((restoredAnchor?.top ?? 0) - (userAnchor?.top ?? 0)),
        ).toBeLessThanOrEqual(4);
      } else if (afterScrollFailure) {
        await expect(rows).toHaveCount(200);
        await expect(configuration).toBeFocused();
        await page.waitForTimeout(300);
        const beforeScroll = await page.evaluate(() => window.scrollY);
        if (nextMode === "first-arrow-fail") {
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("ArrowDown");
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeGreaterThan(beforeScroll + 30);
        } else {
          await page.mouse.move(700, 420);
          await page.mouse.wheel(0, -360);
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeLessThan(beforeScroll - 100);
        }
        await page.waitForTimeout(450);
        const userAnchor = await visibleAnchor();
        expect(userAnchor).not.toBeNull();
        await expect(
          page.getByText("暂时无法读取命名规则清单。", { exact: true }),
        ).toBeVisible();
        await expect(rows).toHaveCount(0);
        phase = "retry";
        const beforeRetry = requests.length;
        await page
          .getByRole("button", { name: "重新读取", exact: true })
          .click();
        await expect(rows).toHaveCount(200, { timeout: 8_000 });
        await expect
          .poll(() => requests.slice(beforeRetry).map((item) => item.after))
          .toEqual([null, "rule-096"]);
        const restored = page.locator(`[data-rule-row="${userAnchor!.id}"]`);
        await expect(restored).toBeVisible();
        await expect
          .poll(async () =>
            Math.abs(
              (await restored.evaluate(
                (node) => node.getBoundingClientRect().top,
              )) - userAnchor!.top,
            ),
          )
          .toBeLessThanOrEqual(4);
        expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
      } else if (nextMode === "first-nomove") {
        await expect(
          page.getByText("暂时无法读取命名规则清单。", { exact: true }),
        ).toBeVisible();
        await expect(rows).toHaveCount(0);
        const retry = page.getByRole("button", {
          name: "重新读取",
          exact: true,
        });
        await retry.focus();
        await page.keyboard.press("ArrowUp");
        phase = "retry";
        await page.keyboard.press("Space");
        await expect(rows).toHaveCount(200, { timeout: 8_000 });
        const restored = page.locator(`[data-rule-row="${anchorId}"]`);
        await expect(restored).toBeVisible();
        await expect
          .poll(async () =>
            Math.abs(
              (await restored.evaluate(
                (node) => node.getBoundingClientRect().top,
              )) - originalTop,
            ),
          )
          .toBeLessThanOrEqual(4);
      } else {
        await expect(
          page.getByText("暂时无法读取命名规则清单。", { exact: true }),
        ).toBeVisible();
        await expect(rows).toHaveCount(0);
        phase = "retry";
        const beforeRetry = requests.length;
        const retry = page.getByRole("button", {
          name: "重新读取",
          exact: true,
        });
        const activation = activationKey(nextMode);
        if (activation === "space") {
          await retry.focus();
          await page.keyboard.press("Space");
        } else if (activation === "enter") {
          await retry.focus();
          await page.keyboard.press("Enter");
        } else {
          await retry.click();
        }
        await expect(rows).toHaveCount(200, { timeout: 8_000 });
        await expect
          .poll(() => requests.slice(beforeRetry).map((item) => item.after))
          .toEqual([null, "rule-096"]);
        const restored = page.locator(`[data-rule-row="${anchorId}"]`);
        await expect(restored).toBeVisible();
        await expect
          .poll(async () =>
            Math.abs(
              (await restored.evaluate(
                (node) => node.getBoundingClientRect().top,
              )) - originalTop,
            ),
          )
          .toBeLessThanOrEqual(4);
        expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
        await expect(rows.first()).toHaveAttribute("data-rule-row", "new-000");
      }
      await page.waitForTimeout(160);
      if (!userMode) {
        await page.reload();
        await expect(rows).toHaveCount(100);
        await expect(rows.first()).toHaveAttribute("data-rule-row", "new-000");
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
      }
    }
  } finally {
    releaseHold?.();
    await page.unroute("**/api/operations/rules/inventory*");
  }
  expect(writes).toEqual([]);
});
test("[PATCH-20261215-1] 识别配置失败重试保留操作员最后读到的行与偏移", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await connectOn(page, "/rules");
  const templateResponse = await page.request.get(
    "/api/operations/rules/recognition-configurations?limit=100",
  );
  expect(templateResponse.ok()).toBe(true);
  const template = (await templateResponse.json()) as Record<string, unknown>;
  await page.setViewportSize({ width: 1440, height: 620 });
  const writes: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/") && request.method() !== "GET") {
      writes.push(`${request.method()} ${url.pathname}`);
    }
  });
  type Scenario =
    | "first-click"
    | "first-space"
    | "first-enter"
    | "second-click"
    | "second-space"
    | "second-enter"
    | "wheel"
    | "arrow"
    | "pageup"
    | "space"
    | "pagedown"
    | "shift-space"
    | "first-arrow-fail"
    | "second-wheel-fail"
    | "first-nomove";
  const userModes = new Set<Scenario>([
    "wheel",
    "arrow",
    "pageup",
    "space",
    "pagedown",
    "shift-space",
  ]);
  const afterScrollFailureModes = new Set<Scenario>([
    "first-arrow-fail",
    "second-wheel-fail",
  ]);
  const makeRow = (index: number, prefix = "recog") => ({
    id: `${prefix}-${String(index).padStart(3, "0")}`,
    name: `Recognition ${prefix} ${index}`,
    enabled: true,
  });
  const baseRows = Array.from({ length: 200 }, (_, index) => makeRow(index));
  let mode: Scenario = "first-click";
  let phase: "initial" | "restore" | "retry" = "initial";
  let failed = false;
  let dataset = baseRows;
  let hold: Promise<void> | undefined;
  let releaseHold: (() => void) | undefined;
  let prepend = false;
  const requests: { after: string | null }[] = [];
  await page.route(
    "**/api/operations/rules/recognition-configurations*",
    async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.has("id")) {
        await route.continue().catch(() => undefined);
        return;
      }
      const after = url.searchParams.get("after");
      requests.push({ after });
      const userMode = userModes.has(mode);
      const afterScrollFailure = afterScrollFailureModes.has(mode);
      if (phase === "restore" && !userMode && !failed) {
        const failingAfter = mode.startsWith("second") ? "recog-099" : null;
        if (after === failingAfter) {
          failed = true;
          await new Promise((resolve) =>
            setTimeout(resolve, afterScrollFailure ? 2_000 : 380),
          );
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "service_unavailable" } }),
          });
          return;
        }
      }
      if (phase === "restore" && userMode && after === null && hold) {
        await hold;
      }
      if (prepend && phase === "retry" && after === null) {
        prepend = false;
        dataset = [
          makeRow(0, "new-recog"),
          makeRow(1, "new-recog"),
          makeRow(2, "new-recog"),
          ...baseRows,
        ];
      }
      const start =
        after === null ? 0 : dataset.findIndex((row) => row.id === after) + 1;
      if (start < 0 || start > dataset.length) {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "invalid_request" } }),
        });
        return;
      }
      const slice = dataset.slice(start, start + 100);
      const hasMore = start + slice.length < dataset.length;
      const nextAfter = hasMore ? slice[slice.length - 1]!.id : null;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ...template,
          active: template.active ?? {
            status: "ACTIVE",
            version: 1,
            sequence: 1,
          },
          canManage: template.canManage ?? true,
          hasMore,
          nextAfter,
          items: slice,
        }),
      });
    },
  );
  const visibleAnchor = () =>
    page.evaluate(() => {
      const nodes = Array.from(
        document.querySelectorAll<HTMLElement>("li[data-rule-row]"),
      );
      for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        if (rect.height > 0 && rect.bottom > 0) {
          return { id: node.getAttribute("data-rule-row"), top: rect.top };
        }
      }
      return null;
    });
  const activationKey = (nextMode: Scenario): "click" | "space" | "enter" =>
    nextMode.endsWith("-space")
      ? "space"
      : nextMode.endsWith("-enter")
        ? "enter"
        : "click";
  try {
    for (const nextMode of [
      "first-click",
      "first-space",
      "first-enter",
      "second-click",
      "second-space",
      "second-enter",
      "wheel",
      "arrow",
      "pageup",
      "space",
      "pagedown",
      "shift-space",
      "first-arrow-fail",
      "second-wheel-fail",
      "first-nomove",
    ] as const) {
      mode = nextMode;
      phase = "initial";
      failed = false;
      const userMode = userModes.has(nextMode);
      const afterScrollFailure = afterScrollFailureModes.has(nextMode);
      dataset = baseRows;
      prepend = !userMode;
      hold = undefined;
      releaseHold = undefined;
      await page.goto("/rules");
      const rows = page.locator("li[data-rule-row]");
      await expect(rows).toHaveCount(100);
      await page.evaluate(() => {
        const scroller = document.scrollingElement ?? document.documentElement;
        scroller.scrollTop = scroller.scrollHeight;
      });
      await expect(rows).toHaveCount(200, { timeout: 8_000 });
      const anchor = rows.nth(userMode || afterScrollFailure ? 100 : 150);
      const anchorId = await anchor.getAttribute("data-rule-row");
      const anchorBlock = userMode || afterScrollFailure ? "start" : "center";
      await anchor.evaluate(
        (node, block: ScrollLogicalPosition) => node.scrollIntoView({ block }),
        anchorBlock,
      );
      await page.waitForTimeout(320);
      const originalTop = await anchor.evaluate(
        (node) => node.getBoundingClientRect().top,
      );
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
      if (userMode) {
        let resolveHold!: () => void;
        hold = new Promise<void>((resolve) => {
          resolveHold = resolve;
        });
        releaseHold = resolveHold;
      }
      phase = "restore";
      await page
        .getByRole("link", { name: "Configuration", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: "系统设置", exact: true }),
      ).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(/\/rules$/);
      const configuration = page.getByRole("link", {
        name: "Configuration",
        exact: true,
      });
      if (userMode) {
        await expect(rows).toHaveCount(200);
        await expect(configuration).toBeFocused();
        await page.waitForTimeout(300);
        const beforeScroll = await page.evaluate(() => window.scrollY);
        if (nextMode === "wheel") {
          await page.mouse.move(700, 420);
          await page.mouse.wheel(0, -360);
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeLessThan(beforeScroll - 100);
        } else if (nextMode === "arrow") {
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("ArrowDown");
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeGreaterThan(beforeScroll + 30);
        } else if (nextMode === "space") {
          await page.keyboard.press("Space");
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeGreaterThan(beforeScroll + 100);
        } else if (nextMode === "shift-space") {
          await page.keyboard.press("Shift+Space");
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeLessThan(beforeScroll - 100);
        } else if (nextMode === "pagedown") {
          await page.keyboard.press("PageDown");
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeGreaterThan(beforeScroll + 100);
        } else {
          await page.keyboard.press("PageUp");
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeLessThan(beforeScroll - 100);
        }
        await page.waitForTimeout(450);
        const userAnchor = await visibleAnchor();
        expect(userAnchor).not.toBeNull();
        releaseHold?.();
        hold = undefined;
        releaseHold = undefined;
        await expect(rows).toHaveCount(200);
        await page.waitForTimeout(280);
        const restoredAnchor = await visibleAnchor();
        expect(restoredAnchor?.id).toBe(userAnchor?.id);
        expect(
          Math.abs((restoredAnchor?.top ?? 0) - (userAnchor?.top ?? 0)),
        ).toBeLessThanOrEqual(4);
      } else if (afterScrollFailure) {
        await expect(rows).toHaveCount(200);
        await expect(configuration).toBeFocused();
        await page.waitForTimeout(300);
        const beforeScroll = await page.evaluate(() => window.scrollY);
        if (nextMode === "first-arrow-fail") {
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("ArrowDown");
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeGreaterThan(beforeScroll + 30);
        } else {
          await page.mouse.move(700, 420);
          await page.mouse.wheel(0, -360);
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeLessThan(beforeScroll - 100);
        }
        await page.waitForTimeout(450);
        const userAnchor = await visibleAnchor();
        expect(userAnchor).not.toBeNull();
        await expect(
          page.getByText("暂时无法读取识别配置清单。", { exact: true }),
        ).toBeVisible();
        await expect(rows).toHaveCount(0);
        phase = "retry";
        const beforeRetry = requests.length;
        await page
          .getByRole("button", { name: "重新读取", exact: true })
          .click();
        await expect(rows).toHaveCount(200, { timeout: 8_000 });
        await expect
          .poll(() => requests.slice(beforeRetry).map((item) => item.after))
          .toEqual([null, "recog-096"]);
        const restored = page.locator(`li[data-rule-row="${userAnchor!.id}"]`);
        await expect(restored).toBeVisible();
        await expect
          .poll(async () =>
            Math.abs(
              (await restored.evaluate(
                (node) => node.getBoundingClientRect().top,
              )) - userAnchor!.top,
            ),
          )
          .toBeLessThanOrEqual(4);
        expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
      } else if (nextMode === "first-nomove") {
        await expect(
          page.getByText("暂时无法读取识别配置清单。", { exact: true }),
        ).toBeVisible();
        await expect(rows).toHaveCount(0);
        const retry = page.getByRole("button", {
          name: "重新读取",
          exact: true,
        });
        await retry.focus();
        await page.keyboard.press("ArrowUp");
        phase = "retry";
        await page.keyboard.press("Space");
        await expect(rows).toHaveCount(200, { timeout: 8_000 });
        const restored = page.locator(`li[data-rule-row="${anchorId}"]`);
        await expect(restored).toBeVisible();
        await expect
          .poll(async () =>
            Math.abs(
              (await restored.evaluate(
                (node) => node.getBoundingClientRect().top,
              )) - originalTop,
            ),
          )
          .toBeLessThanOrEqual(4);
      } else {
        await expect(
          page.getByText("暂时无法读取识别配置清单。", { exact: true }),
        ).toBeVisible();
        await expect(rows).toHaveCount(0);
        phase = "retry";
        const beforeRetry = requests.length;
        const retry = page.getByRole("button", {
          name: "重新读取",
          exact: true,
        });
        const activation = activationKey(nextMode);
        if (activation === "space") {
          await retry.focus();
          await page.keyboard.press("Space");
        } else if (activation === "enter") {
          await retry.focus();
          await page.keyboard.press("Enter");
        } else {
          await retry.click();
        }
        await expect(rows).toHaveCount(200, { timeout: 8_000 });
        await expect
          .poll(() => requests.slice(beforeRetry).map((item) => item.after))
          .toEqual([null, "recog-096"]);
        const restored = page.locator(`li[data-rule-row="${anchorId}"]`);
        await expect(restored).toBeVisible();
        await expect
          .poll(async () =>
            Math.abs(
              (await restored.evaluate(
                (node) => node.getBoundingClientRect().top,
              )) - originalTop,
            ),
          )
          .toBeLessThanOrEqual(4);
        expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
        await expect(rows.first()).toHaveAttribute(
          "data-rule-row",
          "new-recog-000",
        );
      }
      await page.waitForTimeout(160);
      if (!userMode) {
        await page.reload();
        await expect(rows).toHaveCount(100);
        await expect(rows.first()).toHaveAttribute(
          "data-rule-row",
          "new-recog-000",
        );
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
      }
    }
  } finally {
    releaseHold?.();
    await page.unroute("**/api/operations/rules/recognition-configurations*");
  }
  expect(writes).toEqual([]);
});

interface RulesReturnScrollOptions {
  readonly listUrl: string;
  readonly endpointPath: string;
  readonly matches: (url: URL) => boolean;
  readonly rowSelector: string;
  readonly idAttribute: string;
  readonly firstBatchSize: number;
  readonly totalRows: number;
  readonly anchorIndex: number;
  readonly makeRow: (index: number) => Record<string, unknown>;
  readonly seedRows?: readonly Record<string, unknown>[];
  readonly failureMessage: string;
  readonly verifyOpenedCard: (
    page: Page,
    focus: FocusedRowControl,
  ) => Promise<void>;
  readonly buildBody: (
    slice: readonly Record<string, unknown>[],
    hasMore: boolean,
    nextAfter: string | null,
    template: Record<string, unknown>,
  ) => Record<string, unknown>;
}

async function verifyRulesReturnScroll(
  page: Page,
  options: RulesReturnScrollOptions,
  template: Record<string, unknown>,
): Promise<void> {
  const seedRows = options.seedRows ?? [];
  const dataset = [
    ...seedRows,
    ...Array.from({ length: options.totalRows - seedRows.length }, (_, index) =>
      options.makeRow(index),
    ),
  ];
  const firstCursor = String(dataset[options.firstBatchSize - 1]!.id);
  let requests: (string | null)[] = [];
  let resolved = 0;
  let hold: {
    readonly value: string | null;
    readonly fail: boolean;
    readonly reached: Promise<void>;
    readonly markReached: () => void;
    readonly promise: Promise<void>;
  } | null = null;
  const armHold = (value: string | null, fail = false) => {
    let markReached!: () => void;
    let releaseHold!: () => void;
    const reached = new Promise<void>((resolve) => {
      markReached = resolve;
    });
    const promise = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    hold = { value, fail, reached, markReached, promise };
    return {
      reached,
      release: () => {
        if (hold?.promise === promise) hold = null;
        releaseHold();
      },
    };
  };
  await page.route(`**${options.endpointPath}*`, async (route) => {
    const url = new URL(route.request().url());
    if (!options.matches(url)) {
      await route.continue().catch(() => undefined);
      return;
    }
    const after = url.searchParams.get("after");
    requests.push(after);
    const waiting = hold;
    if (waiting !== null && waiting.value === after) {
      waiting.markReached();
      await waiting.promise;
      if (waiting.fail) {
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "service_unavailable" } }),
        });
        resolved += 1;
        return;
      }
    }
    const start =
      after === null ? 0 : dataset.findIndex((row) => row.id === after) + 1;
    if (start < 0 || start > dataset.length) {
      await route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "invalid_request" } }),
      });
      resolved += 1;
      return;
    }
    const slice = dataset.slice(start, start + options.firstBatchSize);
    const hasMore = start + slice.length < dataset.length;
    const nextAfter = hasMore ? String(slice[slice.length - 1]!.id) : null;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        options.buildBody(slice, hasMore, nextAfter, template),
      ),
    });
    resolved += 1;
  });
  const writes: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/") && request.method() !== "GET") {
      writes.push(`${request.method()} ${url.pathname}`);
    }
  });
  const rows = page.locator(options.rowSelector);
  const capture = () =>
    captureVisibleInventoryRows(page, options.rowSelector, options.idAttribute);
  const resetAnchor = async () => {
    await rows
      .nth(options.anchorIndex)
      .evaluate((node) => node.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(340);
  };
  const waitReleased = async () => {
    await expect.poll(() => resolved).toBe(2);
    await page.waitForTimeout(340);
  };
  const movePointer = async (width: number, height: number) => {
    await page.mouse.move(Math.round(width / 2), Math.round(height / 2));
  };
  const expectRequests = () => {
    expect(requests).toEqual([null, firstCursor]);
    expect(resolved).toBe(2);
  };
  try {
    for (const viewport of inventoryScrollViewports) {
      await applyInventoryScrollViewport(page, viewport);
      await page.goto(options.listUrl);
      await expect(rows).toHaveCount(options.firstBatchSize);
      await page.evaluate(() => {
        const scroller = document.scrollingElement ?? document.documentElement;
        scroller.scrollTop = scroller.scrollHeight;
      });
      await expect(rows).toHaveCount(options.totalRows, { timeout: 8_000 });
      await resetAnchor();
      const start = await capture();
      expect(start.rows.length).toBeGreaterThan(0);

      // Stable scroll after a rebuilt return: the reference reading position.
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === options.listUrl,
      );
      await waitReleased();
      expectRequests();
      await movePointer(viewport.width, viewport.height);
      await page.mouse.wheel(0, -240);
      await expect
        .poll(async () => (await capture()).scrollY)
        .toBeLessThan(start.scrollY - 100);
      await page.waitForTimeout(320);
      const stableScroll = await capture();

      // Scroll the restored rows before releasing the new list data.
      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      const immediateGate = armHold(firstCursor);
      await movePointer(viewport.width, viewport.height);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === options.listUrl,
      );
      await immediateGate.reached;
      await waitForReturnedInventoryRows(page, rows, options.totalRows);
      await page.mouse.wheel(0, -240);
      await expect
        .poll(async () => (await capture()).scrollY)
        .toBeLessThan(start.scrollY - 100);
      const immediateDuring = await capture();
      immediateGate.release();
      await waitReleased();
      const immediateSettled = await capture();
      expectRequests();
      expectSameVisibleInventoryRows(immediateSettled, stableScroll);
      expectSameVisibleInventoryRows(immediateDuring, immediateSettled, 4);

      // Two wheel gestures with the rebuilt second batch released between them:
      // both gestures finish before the rebuild restore may position the list.
      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      const controlGate = armHold(firstCursor);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === options.listUrl,
      );
      await controlGate.reached;
      await waitForReturnedInventoryRows(page, rows, options.totalRows);
      await movePointer(viewport.width, viewport.height);
      await page.mouse.wheel(0, -240);
      await expect
        .poll(async () => (await capture()).scrollY)
        .toBeLessThan(start.scrollY - 100);
      await page.waitForTimeout(200);
      const firstControlY = (await capture()).scrollY;
      await page.mouse.wheel(0, -240);
      await expect
        .poll(async () => (await capture()).scrollY)
        .toBeLessThan(firstControlY - 100);
      await page.waitForTimeout(200);
      controlGate.release();
      await waitReleased();
      expectRequests();
      const twoWheelControl = await capture();

      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      const duringGate = armHold(firstCursor);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === options.listUrl,
      );
      await duringGate.reached;
      await waitForReturnedInventoryRows(page, rows, options.totalRows);
      await movePointer(viewport.width, viewport.height);
      await page.mouse.wheel(0, -240);
      await expect
        .poll(async () => (await capture()).scrollY)
        .toBeLessThan(start.scrollY - 100);
      await page.waitForTimeout(200);
      const firstDuringY = (await capture()).scrollY;
      duringGate.release();
      await page.waitForTimeout(75);
      await page.mouse.wheel(0, -240);
      await expect
        .poll(async () => (await capture()).scrollY)
        .toBeLessThan(firstDuringY - 100);
      await page.waitForTimeout(30);
      const duringSecond = await capture();
      await page.waitForTimeout(140);
      const duringTimer = await capture();
      await waitReleased();
      expectRequests();
      const twoWheelSettled = await capture();
      expectSameVisibleInventoryRows(twoWheelSettled, twoWheelControl);
      expectSameVisibleInventoryRows(duringSecond, twoWheelSettled, 4);
      expectSameVisibleInventoryRows(duringTimer, twoWheelSettled, 4);

      // One Page Up started while the rebuilt second batch is held, released
      // during the scroll: the whole page movement completes like the control.
      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      const pageControlGate = armHold(firstCursor);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === options.listUrl,
      );
      await pageControlGate.reached;
      await waitForReturnedInventoryRows(page, rows, options.totalRows);
      pageControlGate.release();
      await waitReleased();
      expectRequests();
      await page.keyboard.press("PageUp");
      await page.waitForTimeout(760);
      const pageControl = await capture();

      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      const pageDuringGate = armHold(firstCursor);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === options.listUrl,
      );
      await pageDuringGate.reached;
      await waitForReturnedInventoryRows(page, rows, options.totalRows);
      const pageBefore = await capture();
      await page.keyboard.press("PageUp");
      await page.waitForTimeout(30);
      const pageDuring = await capture();
      pageDuringGate.release();
      const pageSamples = [pageDuring];
      for (let sample = 0; sample < 9; sample += 1) {
        await page.waitForTimeout(50);
        pageSamples.push(await capture());
      }
      await waitReleased();
      expectRequests();
      const pageSettled = await capture();
      expectSameVisibleInventoryRows(pageSettled, pageControl);
      expect(pageSettled.scrollY).toBeLessThan(pageBefore.scrollY - 200);
      for (let index = 1; index < pageSamples.length; index += 1) {
        expect(pageSamples[index]!.scrollY).toBeLessThanOrEqual(
          pageSamples[index - 1]!.scrollY + 1.5,
        );
      }

      // Tab focus navigation after the rebuild is complete: the focused row
      // and its viewport offset are the reference position.
      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      const afterFocusGate = armHold(firstCursor);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === options.listUrl,
      );
      await afterFocusGate.reached;
      await waitForReturnedInventoryRows(page, rows, options.totalRows);
      afterFocusGate.release();
      await waitReleased();
      expectRequests();
      const afterFocus = await focusRowControlByTab(
        page,
        options.rowSelector,
        options.idAttribute,
      );
      const afterKeyboard = await captureKeyboardInventoryState(
        page,
        options.rowSelector,
        options.idAttribute,
      );
      expect(afterKeyboard.focus).toEqual(afterFocus);
      expect(afterKeyboard.focus?.fullyVisible).toBe(true);
      await options.verifyOpenedCard(page, afterFocus);

      // Tab navigation while the rebuilt second batch is held: the rebuild
      // settles on the keyboard row and keeps its action control visible.
      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      const duringFocusGate = armHold(firstCursor);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === options.listUrl,
      );
      await duringFocusGate.reached;
      await waitForReturnedInventoryRows(page, rows, options.totalRows);
      const duringFocus = await focusRowControlByTab(
        page,
        options.rowSelector,
        options.idAttribute,
      );
      const duringKeyboard = await captureKeyboardInventoryState(
        page,
        options.rowSelector,
        options.idAttribute,
      );
      await page.waitForTimeout(190);
      duringFocusGate.release();
      await waitReleased();
      expectRequests();
      const duringKeyboardSettled = await captureKeyboardInventoryState(
        page,
        options.rowSelector,
        options.idAttribute,
      );
      expectSameKeyboardInventoryState(duringKeyboardSettled, afterKeyboard);
      expectSameKeyboardInventoryState(duringKeyboard, afterKeyboard, 4);
      await options.verifyOpenedCard(page, duringFocus);

      const verifyRetryKeepsKeyboardPosition = async (
        beforeRetry: KeyboardInventoryState,
        focus: FocusedRowControl,
      ) => {
        requests = [];
        resolved = 0;
        await page
          .getByRole("button", { name: "重新读取", exact: true })
          .click();
        await waitReleased();
        expectRequests();
        await page.waitForTimeout(280);
        const restored = await captureKeyboardInventoryState(
          page,
          options.rowSelector,
          options.idAttribute,
        );
        expectSameVisibleInventoryRows(restored.visible, beforeRetry.visible);
        const movedRow = beforeRetry.visible.rows.find(
          (row) => row.id === focus.rowId,
        );
        const restoredRow = restored.visible.rows.find(
          (row) => row.id === focus.rowId,
        );
        expect(movedRow).toBeDefined();
        expect(restoredRow).toBeDefined();
        expect(Math.abs(restoredRow!.top - movedRow!.top)).toBeLessThanOrEqual(
          3,
        );
      };

      // First-batch rebuild failure after Tab navigation: retry restores the
      // keyboard position rather than the pre-Tab reading anchor.
      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      const firstFailGate = armHold(null, true);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === options.listUrl,
      );
      await firstFailGate.reached;
      await waitForReturnedInventoryRows(page, rows, options.totalRows);
      const firstFailFocus = await focusRowControlByTab(
        page,
        options.rowSelector,
        options.idAttribute,
      );
      const firstFailMoved = await captureKeyboardInventoryState(
        page,
        options.rowSelector,
        options.idAttribute,
      );
      await page.waitForTimeout(190);
      firstFailGate.release();
      await expect(
        page.getByText(options.failureMessage, { exact: true }),
      ).toBeVisible();
      await expect(rows).toHaveCount(0);
      expect(requests).toEqual([null]);
      await verifyRetryKeepsKeyboardPosition(firstFailMoved, firstFailFocus);

      // Second-batch rebuild failure after Tab navigation: retry restores the
      // same keyboard position while the first successful batch is re-read.
      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      const secondFailGate = armHold(firstCursor, true);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === options.listUrl,
      );
      await secondFailGate.reached;
      await waitForReturnedInventoryRows(page, rows, options.totalRows);
      const secondFailFocus = await focusRowControlByTab(
        page,
        options.rowSelector,
        options.idAttribute,
      );
      const secondFailMoved = await captureKeyboardInventoryState(
        page,
        options.rowSelector,
        options.idAttribute,
      );
      await page.waitForTimeout(190);
      secondFailGate.release();
      await expect(
        page.getByText(options.failureMessage, { exact: true }),
      ).toBeVisible();
      await expect(rows).toHaveCount(0);
      expect(requests).toEqual([null, firstCursor]);
      await verifyRetryKeepsKeyboardPosition(secondFailMoved, secondFailFocus);
    }
  } finally {
    await page.unroute(`**${options.endpointPath}*`).catch(() => undefined);
  }
  expect(writes).toEqual([]);
}

test("[PATCH-20261215-1] 命名规则恢复定位保留滚动（桌面与窄屏减动效）", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await connectOn(page, "/rules?section=namingPolicies");
  const templateResponse = await page.request.get(
    "/api/operations/rules/inventory?family=namingPolicies&limit=100",
  );
  expect(templateResponse.ok()).toBe(true);
  const template = (await templateResponse.json()) as Record<string, unknown>;
  const makeRow = (index: number) => ({
    id: `rule-${String(index).padStart(3, "0")}`,
    name: `Naming rule ${index}`,
    description: "",
    enabled: true,
    summary: "movie templates",
    references: { incoming: 0, impact: "unreferenced" },
  });
  const templateSections = template.sections as
    Record<string, unknown> | undefined;
  const projectedRows = Array.isArray(templateSections?.namingPolicies)
    ? (templateSections.namingPolicies as Record<string, unknown>[])
    : [];
  const seedRows = (
    projectedRows.length > 0
      ? projectedRows
      : [
          {
            id: "A",
            name: "Movie naming",
            description: "",
            enabled: true,
            summary: "movie templates",
            references: { incoming: 0, impact: "unreferenced" },
          },
        ]
  ).slice(0, 2);
  await verifyRulesReturnScroll(
    page,
    {
      listUrl: "/rules?section=namingPolicies",
      endpointPath: "/api/operations/rules/inventory",
      matches: (url) => url.searchParams.get("family") === "namingPolicies",
      rowSelector: "[data-rule-row]",
      idAttribute: "data-rule-row",
      firstBatchSize: 100,
      totalRows: 200,
      anchorIndex: 117,
      makeRow,
      seedRows,
      failureMessage: "暂时无法读取命名规则清单。",
      verifyOpenedCard: async (page, focus) => {
        await page.keyboard.press("Enter");
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        await expect(dialog.getByLabel(/^ID/)).toHaveValue(focus.rowId);
        await expect(
          page.getByRole("dialog", { name: /^编辑命名规则/ }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
      },
      buildBody: (slice, hasMore, nextAfter, payload) => ({
        ...payload,
        available: true,
        reason: null,
        active: payload.active ?? {
          status: "ACTIVE",
          version: 1,
          sequence: 1,
        },
        hasMore,
        nextAfter,
        sections: {
          ...((payload.sections as Record<string, unknown>) ?? {}),
          namingPolicies: slice,
        },
      }),
    },
    template,
  );
});

test("[PATCH-20261215-1] 识别配置恢复定位保留滚动（桌面与窄屏减动效）", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await connectOn(page, "/rules");
  const templateResponse = await page.request.get(
    "/api/operations/rules/recognition-configurations?limit=100",
  );
  expect(templateResponse.ok()).toBe(true);
  const template = (await templateResponse.json()) as Record<string, unknown>;
  const makeRow = (index: number) => ({
    id: `recog-${String(index).padStart(3, "0")}`,
    name: `Recognition recog ${index}`,
    enabled: true,
  });
  const projectedRows = Array.isArray(template.items)
    ? (template.items as Record<string, unknown>[])
    : [];
  const seedRows = (
    projectedRows.length > 0
      ? projectedRows
      : [{ id: "A", name: "Normal Movie", enabled: true }]
  ).slice(0, 3);
  await verifyRulesReturnScroll(
    page,
    {
      listUrl: "/rules",
      endpointPath: "/api/operations/rules/recognition-configurations",
      matches: (url) => !url.searchParams.has("id"),
      rowSelector: "[data-rule-row]",
      idAttribute: "data-rule-row",
      firstBatchSize: 100,
      totalRows: 200,
      anchorIndex: 117,
      makeRow,
      seedRows,
      failureMessage: "暂时无法读取识别配置清单。",
      verifyOpenedCard: async (page, focus) => {
        await page.keyboard.press("Enter");
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        await expect(dialog.getByLabel("ID", { exact: true })).toHaveValue(
          focus.rowId,
        );
        await expect(
          page.getByRole("dialog", { name: "查看识别配置" }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
      },
      buildBody: (slice, hasMore, nextAfter, payload) => ({
        ...payload,
        active: payload.active ?? {
          status: "ACTIVE",
          version: 1,
          sequence: 1,
        },
        canManage: payload.canManage ?? true,
        hasMore,
        nextAfter,
        items: slice,
      }),
    },
    template,
  );
});

test("[PATCH-20261215-1] 规则复制读回在副本行渲染完成后回焦（命名规则与分类规则）", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await connectOn(page, "/rules?section=namingPolicies");
  const copyTemplates = {
    namingPolicies: (await (
      await page.request.get(
        "/api/operations/rules/objects/namingPolicies/A/copy",
      )
    ).json()) as Record<string, unknown>,
    classificationPolicies: (await (
      await page.request.get(
        "/api/operations/rules/objects/classificationPolicies/A/copy",
      )
    ).json()) as Record<string, unknown>,
  };
  const families = [
    {
      section: "namingPolicies",
      path: "/rules?section=namingPolicies",
      label: "命名规则",
      cases: [
        {
          source: "queue-141",
          name: "第二批命名副本一",
          delayed: false,
        },
        {
          source: "queue-142",
          name: "第二批命名副本二",
          delayed: true,
        },
      ],
    },
    {
      section: "classificationPolicies",
      path: "/rules?section=classificationPolicies",
      label: "分类规则",
      cases: [
        {
          source: "queue-155",
          name: "第二批分类副本一",
          delayed: false,
        },
        {
          source: "queue-156",
          name: "第二批分类副本二",
          delayed: true,
        },
      ],
    },
  ] as const;
  const mutations: { method: string; path: string; body: unknown }[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/") && request.method() !== "GET") {
      let body: unknown;
      try {
        body = request.postDataJSON();
      } catch {
        body = null;
      }
      mutations.push({ method: request.method(), path: url.pathname, body });
    }
  });
  try {
    for (const family of families) {
      const templateResponse = await page.request.get(
        `/api/operations/rules/inventory?family=${family.section}&limit=100`,
      );
      expect(templateResponse.ok()).toBe(true);
      const template = (await templateResponse.json()) as Record<
        string,
        unknown
      >;
      const sections = template.sections as
        Record<string, Record<string, unknown>[]> | undefined;
      const prototype = sections?.[family.section]?.[0] ?? {
        id: "A",
        name: "prototype",
        description: "",
        enabled: true,
        summary: "movie templates",
        references: { incoming: 0, impact: "unreferenced" },
      };
      const sourceNames = new Map<string, string>(
        family.cases.map((item) => [item.source, `源项 ${item.source}`]),
      );
      const baseRows = Array.from({ length: 200 }, (_, index) => {
        const id = `queue-${String(index).padStart(3, "0")}`;
        return {
          ...prototype,
          id,
          name: sourceNames.get(id) ?? `规则 ${family.label} ${index}`,
          enabled: true,
          references: { incoming: 0, impact: "unreferenced" },
        };
      });
      const copies = new Map<string, Record<string, unknown>>();
      const entryPath = `/api/operations/rules/objects/${family.section}`;
      let hold: {
        armed: boolean;
        reached: Promise<void>;
        markReached: () => void;
        promise: Promise<void>;
        release: () => void;
      } | null = null;
      const armReadHold = () => {
        let markReached!: () => void;
        let release!: () => void;
        const reached = new Promise<void>((resolve) => {
          markReached = resolve;
        });
        const promise = new Promise<void>((resolve) => {
          release = resolve;
        });
        const armed = {
          armed: true,
          reached,
          markReached,
          promise,
          release: () => {
            armed.armed = false;
            release();
          },
        };
        hold = armed;
        return armed;
      };
      const sortedRows = () =>
        [...baseRows, ...copies.values()].sort((left, right) =>
          String(left.id) < String(right.id)
            ? -1
            : String(left.id) > String(right.id)
              ? 1
              : 0,
        );
      await page.route("**/api/operations/rules/inventory*", async (route) => {
        const url = new URL(route.request().url());
        if (url.searchParams.get("family") !== family.section) {
          await route.continue().catch(() => undefined);
          return;
        }
        const rows = sortedRows();
        const active = template.active ?? {
          status: "ACTIVE",
          version: 1,
          sequence: 1,
        };
        const exactId = url.searchParams.get("id");
        if (exactId !== null) {
          const exact = rows.filter((row) => row.id === exactId);
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              ...template,
              available: true,
              reason: null,
              active,
              hasMore: false,
              nextAfter: null,
              sections: { ...(sections ?? {}), [family.section]: exact },
            }),
          });
          return;
        }
        const waiting = hold;
        if (waiting !== null && waiting.armed) {
          waiting.armed = false;
          waiting.markReached();
          await waiting.promise;
        }
        const after = url.searchParams.get("after");
        const start =
          after === null ? 0 : rows.findIndex((row) => row.id === after) + 1;
        if (start < 0 || start > rows.length) {
          await route.fulfill({
            status: 400,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "invalid_request" } }),
          });
          return;
        }
        const slice = rows.slice(start, start + 100);
        const hasMore = start + slice.length < rows.length;
        const nextAfter = hasMore ? String(slice[slice.length - 1]!.id) : null;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ...template,
            available: true,
            reason: null,
            active,
            canManage: template.canManage ?? true,
            hasMore,
            nextAfter,
            sections: { ...(sections ?? {}), [family.section]: slice },
          }),
        });
      });
      await page.route(`**${entryPath}/*/copy`, async (route) => {
        const url = new URL(route.request().url());
        const parts = url.pathname.split("/");
        const sourceId = decodeURIComponent(parts[parts.length - 2] ?? "");
        const copyId = `${sourceId}-copy`;
        const copyName =
          family.cases.find((item) => item.source === sourceId)?.name ?? "";
        const projection = JSON.parse(
          JSON.stringify(copyTemplates[family.section]),
        ) as Record<string, unknown>;
        projection.family = family.section;
        projection.source = {
          id: sourceId,
          name: sourceNames.get(sourceId) ?? `源项 ${sourceId}`,
        };
        projection.object = {
          ...(projection.object as Record<string, unknown>),
          id: copyId,
          name: copyName,
          enabled: false,
        };
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(projection),
        });
      });
      await page.route(`**${entryPath}`, async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname !== entryPath || route.request().method() !== "POST") {
          await route.continue().catch(() => undefined);
          return;
        }
        const payload = route.request().postDataJSON() as {
          readonly submissionId?: string;
          readonly sourceId?: string;
          readonly object?: {
            readonly id?: string;
            readonly name?: string;
            readonly enabled?: boolean;
          };
        };
        const copyId = String(payload.object?.id ?? `${payload.sourceId}-copy`);
        copies.set(copyId, {
          ...prototype,
          id: copyId,
          name: String(payload.object?.name ?? ""),
          enabled: payload.object?.enabled === true,
          references: { incoming: 0, impact: "unreferenced" },
        });
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            state: "COMMITTED",
            submissionId: payload.submissionId,
            revisionId: "22222222-2222-4222-8222-222222222222",
          }),
        });
      });
      try {
        for (const copyCase of family.cases) {
          mutations.length = 0;
          const copyId = `${copyCase.source}-copy`;
          await page.goto(family.path);
          const rows = page.locator("[data-rule-row]");
          await expect(rows).toHaveCount(100);
          await page.evaluate(() => {
            const scroller =
              document.scrollingElement ?? document.documentElement;
            scroller.scrollTop = scroller.scrollHeight;
          });
          await expect(rows).toHaveCount(200, { timeout: 8_000 });
          const sourceRow = page.locator(
            `[data-rule-row="${copyCase.source}"]`,
          );
          await expect(sourceRow).toHaveCount(1);
          await sourceRow.scrollIntoViewIfNeeded();
          await sourceRow
            .getByRole("button", { name: "复制", exact: true })
            .click();
          const card = page.getByRole("dialog", { name: /^复制/ });
          await expect(card).toBeVisible();
          await expect(card.getByLabel(/^ID/)).toHaveValue(copyId);
          await card.getByLabel(/^名称/).fill(copyCase.name);
          await page.evaluate((targetId) => {
            const win = window as unknown as {
              __copyTracker?: {
                tracker: {
                  events: unknown[];
                  appearedAt: number | null;
                };
                cleanup: () => void;
              };
              __copySyncFrameFired?: boolean;
              __copySyncFrameAt?: number | null;
            };
            const tracker = {
              events: [] as unknown[],
              appearedAt: null as number | null,
            };
            const copyExists = () =>
              document.querySelector(`[data-rule-row="${targetId}"]`) !== null;
            if (copyExists()) tracker.appearedAt = performance.now();
            const observer = new MutationObserver(() => {
              if (copyExists() && tracker.appearedAt === null) {
                tracker.appearedAt = performance.now();
              }
            });
            observer.observe(document.body, {
              childList: true,
              subtree: true,
            });
            const onFocus = () => {
              const active = document.activeElement as HTMLElement | null;
              const row = active?.closest?.(
                "[data-rule-row]",
              ) as HTMLElement | null;
              tracker.events.push({
                at: performance.now(),
                id: active?.id ?? null,
                label: (active?.innerText ?? "").trim().slice(0, 24),
                row: row?.getAttribute("data-rule-row") ?? null,
                copyExists: copyExists(),
              });
            };
            document.addEventListener("focusin", onFocus, true);
            win.__copyTracker = {
              tracker,
              cleanup: () => {
                observer.disconnect();
                document.removeEventListener("focusin", onFocus, true);
              },
            };
          }, copyId);
          const installFirstFrameSync = async () => {
            await page.evaluate((targetId) => {
              const win = window as unknown as {
                __copyNativeRaf?: typeof window.requestAnimationFrame;
                __copySyncFrameFired?: boolean;
                __copySyncFrameAt?: number | null;
              };
              const native =
                win.__copyNativeRaf ??
                window.requestAnimationFrame.bind(window);
              win.__copyNativeRaf = native;
              let fired = false;
              const hasCard = () =>
                document.querySelector(
                  "[role='dialog'], [role='alertdialog']",
                ) !== null;
              const hasCopy = () =>
                document.querySelector(`[data-rule-row="${targetId}"]`) !==
                null;
              win.__copySyncFrameFired = false;
              win.__copySyncFrameAt = null;
              window.requestAnimationFrame = (callback) => {
                if (!fired && !hasCard() && !hasCopy()) {
                  fired = true;
                  win.__copySyncFrameFired = true;
                  win.__copySyncFrameAt = performance.now();
                  callback(performance.now());
                  return 0;
                }
                return native(callback);
              };
            }, copyId);
          };
          const save = card.getByRole("button", {
            name: "保存",
            exact: true,
          });
          if (copyCase.delayed) {
            const held = armReadHold();
            await save.click();
            await expect(card).toHaveCount(0);
            await held.reached;
            await installFirstFrameSync();
            held.release();
          } else {
            await installFirstFrameSync();
            await save.click();
            await expect(card).toHaveCount(0);
          }
          const copyRow = page.locator(`[data-rule-row="${copyId}"]`);
          await expect(copyRow).toBeVisible({ timeout: 8_000 });
          await expect
            .poll(() =>
              page.evaluate(() => {
                const active = document.activeElement as HTMLElement | null;
                return (
                  active
                    ?.closest?.("[data-rule-row]")
                    ?.getAttribute("data-rule-row") ?? null
                );
              }),
            )
            .toBe(copyId);
          await expect(copyRow).toBeInViewport();
          const focused = await page.evaluate(() => {
            const active = document.activeElement as HTMLElement | null;
            const row = active?.closest?.(
              "[data-rule-row]",
            ) as HTMLElement | null;
            const rect = active?.getBoundingClientRect();
            return {
              row: row?.getAttribute("data-rule-row") ?? null,
              label: (active?.innerText ?? "").trim(),
              inViewport:
                rect !== undefined && rect.bottom > 0 && rect.top < innerHeight,
            };
          });
          expect(focused).toEqual({
            row: copyId,
            label: "编辑",
            inViewport: true,
          });
          const ids = await rows.evaluateAll((nodes) =>
            nodes.map((node) => node.getAttribute("data-rule-row")),
          );
          expect(ids[ids.indexOf(copyCase.source) + 1]).toBe(copyId);
          const tracking = await page.evaluate(() => {
            const win = window as unknown as {
              __copyTracker: {
                tracker: {
                  events: {
                    at: number;
                    id: string | null;
                    label: string;
                    row: string | null;
                    copyExists: boolean;
                  }[];
                  appearedAt: number | null;
                };
              };
              __copySyncFrameFired?: boolean;
              __copySyncFrameAt?: number | null;
            };
            return {
              appearedAt: win.__copyTracker.tracker.appearedAt,
              syncFired: win.__copySyncFrameFired === true,
              syncAt: win.__copySyncFrameAt ?? null,
              events: win.__copyTracker.tracker.events,
            };
          });
          expect(tracking.syncFired).toBe(true);
          expect(tracking.appearedAt).not.toBeNull();
          expect(tracking.appearedAt!).toBeGreaterThanOrEqual(tracking.syncAt!);
          expect(
            tracking.events.filter(
              (event) =>
                event.id === "rules-family-title" ||
                (event.row === null && event.label.startsWith("添加")),
            ),
          ).toEqual([]);
          await page.keyboard.press("Tab");
          const afterTab = await page.evaluate(() => {
            const active = document.activeElement as HTMLElement | null;
            const row = active?.closest?.(
              "[data-rule-row]",
            ) as HTMLElement | null;
            const rect = active?.getBoundingClientRect();
            return {
              row: row?.getAttribute("data-rule-row") ?? null,
              label: (active?.innerText ?? "").trim(),
              inViewport:
                rect !== undefined && rect.bottom > 0 && rect.top < innerHeight,
            };
          });
          expect(afterTab).toEqual({
            row: copyId,
            label: "复制",
            inViewport: true,
          });
          expect(mutations).toHaveLength(1);
          expect(mutations[0]).toMatchObject({
            method: "POST",
            path: entryPath,
          });
          expect(mutations[0]!.body).toMatchObject({
            sourceId: copyCase.source,
            object: { id: copyId, name: copyCase.name, enabled: false },
          });
          await page.evaluate(() => {
            const win = window as unknown as {
              __copyTracker?: { cleanup: () => void };
              __copyNativeRaf?: typeof window.requestAnimationFrame;
            };
            win.__copyTracker?.cleanup();
            delete win.__copyTracker;
            if (win.__copyNativeRaf !== undefined) {
              window.requestAnimationFrame = win.__copyNativeRaf;
              delete win.__copyNativeRaf;
            }
          });
        }
      } finally {
        await page
          .unroute("**/api/operations/rules/inventory*")
          .catch(() => undefined);
        await page.unroute(`**${entryPath}/*/copy`).catch(() => undefined);
        await page.unroute(`**${entryPath}`).catch(() => undefined);
      }
    }
  } finally {
    await page
      .unroute("**/api/operations/rules/inventory*")
      .catch(() => undefined);
  }
});
