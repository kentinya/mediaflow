import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";

/**
 * Rules readiness and Settings handoff browser proof for Slice 41, Task 41.5.
 *
 * Runs against the built V2 artifact plus the local fake API only. Every token
 * below is a throwaway non-secret value; no production service, credential,
 * user media or Storage is involved. The fake serves the rules documents from
 * `web/tests/fixtures/rules-readiness.json`, which the Python test
 * `tests/test_v2_settings_rule_readiness.py` captures from the real API, so this
 * journey cannot drift from the backend contract.
 *
 * Covered journey:
 * - A family deep link opens the complete inventory with no editor, survives a
 *   real browser refresh, and Back/Forward keep the section.
 * - Overview readiness gaps lead to the affected family inventory.
 * - The section input is allowlisted: malformed, path-like and credential-like
 *   values fall back to the read-only Overview and are never echoed.
 * - Settings shows the readiness derived from the same Active authority, links
 *   each gap to its family, and keeps no-Active distinct from an empty graph.
 * - Settings offers an explicit safe return to the originating family and never
 *   auto-navigates.
 * - A publication between two Settings reads is observed on refresh instead of
 *   being presented as the previous, stale readiness.
 * - No surface writes: the fake records every mutation and only GET reads occur.
 */

const VIEWER_TOKEN = "e2e-viewer-token";
// A principal that may read every surface but holds no management permission.
const READ_ONLY_TOKEN = "e2e-readonly-token";

async function connectAs(page: Page, token = VIEWER_TOKEN): Promise<void> {
  await submitSignIn(page, accountForToken(token));
}

/** Reset the per-session rules fixture used by the fake API. */
async function resetRules(page: Page, query = ""): Promise<void> {
  await page.request.post(`/__test__/reset-rules${query}`);
}

async function openRules(
  page: Page,
  search = "",
  token = VIEWER_TOKEN,
): Promise<void> {
  await page.goto(`/rules${search}`);
  await connectAs(page, token);
  await expect(
    page.getByRole("heading", { name: "整理规则", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "规则分类" }),
  ).toBeVisible();
}

async function openSettings(page: Page, search = ""): Promise<void> {
  await page.goto(`/configuration${search}`);
  await connectAs(page, VIEWER_TOKEN);
  await expect(
    page.getByRole("heading", { name: "系统设置", exact: true }),
  ).toBeVisible();
}

/** Diagnostics stays secondary; the readiness evidence lives inside it. */
async function openDiagnostics(page: Page): Promise<void> {
  await page.getByRole("button", { name: "配置工具", exact: true }).click();
  await page.getByText("诊断", { exact: true }).click();
}

/**
 * Record this page's own API traffic. The fake server keeps one shared evidence
 * log across parallel workers, so a per-page listener is the only assertion that
 * cannot observe another test's writes.
 */
function recordApiTraffic(page: Page): string[] {
  const traffic: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/")
    ) {
      traffic.push(`${request.method()} ${request.url()}`);
    }
  });
  return traffic;
}

test.describe("Rules readiness and Settings handoff", () => {
  test("a family deep link survives refresh and keeps Back/Forward history", async ({
    page,
  }) => {
    await resetRules(page);
    await openRules(page, "?section=recognitionTypes");

    // The deep link opens the complete full-width inventory: every Active
    // object of the family, no selected object and no editor.
    await expect(
      page.getByRole("heading", { name: "识别类型", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("row", { name: /Normal Movie/ })).toBeVisible();
    await expect(page.getByRole("row", { name: /TV/ })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // The create action is the only way into the drawer; the deep link itself
    // never opened a form or selected an object.
    await expect(
      page.getByRole("button", { name: "添加识别类型" }),
    ).toBeVisible();

    // A real browser refresh restores the same section, not the Overview.
    await page.reload();
    await connectAs(page);
    await expect(
      page.getByRole("heading", { name: "识别类型", exact: true }),
    ).toBeVisible();
    expect(page.url()).toContain("section=recognitionTypes");

    // Navigating to the Overview and back is real history, and the section tab
    // is a link-level control that never opens the editor.
    await page.getByRole("button", { name: "概览" }).click();
    await expect(page.getByRole("heading", { name: "数量概况" })).toBeVisible();
    await page.goBack();
    await expect(
      page.getByRole("heading", { name: "识别类型", exact: true }),
    ).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("heading", { name: "数量概况" })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("the overview shows real counts and the type-binding list, and malformed input stays safe", async ({
    page,
  }) => {
    await resetRules(page);
    await openRules(page);

    // Real Active counts and the complete type-binding inventory live on the
    // overview; there is no separate gap guide.
    await expect(
      page.getByRole("heading", { name: "数量概况", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "规则概览" })).toHaveCount(
      0,
    );
    await expect(page.getByText("策略数量与启用概况")).toHaveCount(0);
    await expect(
      page.getByRole("columnheader", { name: "名称 / ID" }),
    ).toBeVisible();
    await expect(page.getByRole("row", { name: /type-A/ })).toBeVisible();
    await expect(page.getByRole("row", { name: /type-C/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: "配置缺口" })).toHaveCount(
      0,
    );
    await page
      .getByRole("searchbox", { name: "搜索名称、ID 或摘要" })
      .fill("type-C");
    await expect(page.getByRole("row", { name: /type-C/ })).toBeVisible();
    await expect(page.getByRole("row", { name: /type-A/ })).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Malformed, path-like and credential-like section values are refused: the
    // workspace falls back to the read-only Overview. The bearer token stays
    // memory-only, so a fresh entry re-connects each time — which is also where
    // the allowlist must prove it never replays the hostile value.
    for (const hostile of [
      "not-a-family",
      "../../storage",
      "Bearer%20abc",
      "sha256%3Aabcdef",
    ]) {
      // Sign out first so the hostile query is processed by the real
      // authentication continuation allowlist instead of a still-valid session.
      await page.getByRole("button", { name: "Account menu" }).click();
      await page.getByRole("menuitem", { name: "Sign out" }).click();
      await page.goto(`/rules?section=${hostile}`);
      await connectAs(page);
      await expect(
        page.getByRole("heading", { name: "数量概况" }),
      ).toBeVisible();
      expect(page.url()).not.toContain("Bearer");
      expect(page.url()).not.toContain("sha256");
      expect(page.url()).not.toContain("not-a-family");
      expect(page.url()).not.toContain("..");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
  });

  test("an empty Active keeps dependency guidance inside the empty family without inventing objects", async ({
    page,
  }) => {
    await resetRules(page, "?empty=1");
    await openRules(page, "?section=recognitionRules");
    await expect(
      page.getByRole("heading", { name: "尚无识别规则配置" }),
    ).toBeVisible();
    await expect(
      page.getByText(/识别规则必须引用已存在的识别类型/),
    ).toBeVisible();
    await expect(
      page.getByText(/系统不会生成默认对象|访问本页不会创建/),
    ).toBeVisible();
    // Every family is empty: no row is presented as an Active object.
    await expect(page.getByRole("row", { name: /Normal Movie/ })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("heading", { name: "按依赖顺序补齐" }),
    ).toHaveCount(0);
  });

  test("Settings shows the same Active readiness and links each family", async ({
    page,
  }) => {
    await resetRules(page, "?gaps=recognitionRules");
    await openSettings(page);
    await openDiagnostics(page);

    await expect(
      page.getByRole("heading", { name: "整理规则就绪状态" }),
    ).toBeVisible();
    await expect(page.getByText("部分规则族尚未就绪")).toBeVisible();
    // The exact Active the readiness describes is named.
    await expect(page.getByText("对应 Active 序号")).toBeVisible();

    // The gap and each family inventory are reachable from Settings.
    const gapLink = page
      .getByRole("region", { name: "整理规则就绪状态" })
      .getByRole("link", { name: "查看识别规则" })
      .first();
    await expect(gapLink).toHaveAttribute(
      "href",
      "/rules?section=recognitionRules",
    );
    await expect(
      page.getByRole("link", { name: "查看识别类型" }),
    ).toHaveAttribute("href", "/rules?section=recognitionTypes");
    await gapLink.click();
    await expect(
      page.getByRole("heading", { name: "识别规则", exact: true }),
    ).toBeVisible();
  });

  test("a no-Active configuration never renders readiness as an empty graph", async ({
    page,
  }) => {
    await resetRules(page, "?noActive=1");
    await openSettings(page);
    await openDiagnostics(page);
    await expect(
      page.getByRole("heading", { name: "整理规则就绪状态" }),
    ).toBeVisible();
    await expect(page.getByText("尚无 Active 配置").first()).toBeVisible();
    // A missing Active is not an inventory: no family is offered as if it were
    // the current readiness, and the handoff to the workspace still exists.
    await expect(page.getByRole("link", { name: "查看识别类型" })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("link", { name: "打开整理规则工作区" }),
    ).toBeVisible();
  });

  test("normal sidebar Settings keeps explicit rule-family navigation available", async ({
    page,
  }) => {
    await resetRules(page);
    await openRules(page, "?section=classificationPolicies");
    await page.getByRole("link", { name: "Configuration" }).click();

    // Sidebar Settings opens without manufacturing a Rules return context.
    await expect(
      page.getByRole("heading", { name: "系统设置", exact: true }),
    ).toBeVisible();
    expect(page.url()).not.toContain("returnTo=rules");
    // No raw revision, digest or token travels in the navigation state.
    expect(page.url()).not.toContain("bearer");
    expect(page.url()).not.toContain("digest");

    // Settings still provides an explicit link to each rule family.
    await openDiagnostics(page);
    await page.getByRole("link", { name: "查看分类规则" }).click();
    await expect(
      page.getByRole("heading", { name: "分类规则", exact: true }),
    ).toBeVisible();
    expect(page.url()).toContain("section=classificationPolicies");
  });

  test("a no-Active family deep link keeps its family through setup and return", async ({
    page,
  }) => {
    // The B-review blocker journey: a family deep link on a no-Active
    // instance must keep its originating family through the Settings handoff,
    // through the first-activation publication, and back to the exact family
    // inventory.
    await resetRules(page, "?noActive=1");
    const traffic = recordApiTraffic(page);
    await page.goto("/rules?section=metadataPolicies");
    await connectAs(page);

    // The no-Active state renders on the deep-linked family, and the Settings
    // handoff carries the originating family — no Overview fallback.
    await expect(
      page.getByRole("heading", { name: "尚无 Active 配置" }),
    ).toBeVisible();
    const settingsLink = page.getByRole("link", {
      name: "前往系统设置查看配置状态",
    });
    await expect(settingsLink).toHaveAttribute(
      "href",
      "/configuration?returnTo=rules&returnSection=metadataPolicies",
    );
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // The handoff reaches Settings and the explicit return carries the family.
    await settingsLink.click();
    await expect(
      page.getByRole("heading", { name: "系统设置", exact: true }),
    ).toBeVisible();
    expect(page.url()).toContain("returnSection=metadataPolicies");
    const returnLink = page.getByRole("link", {
      name: "返回整理规则 · 元数据策略",
    });
    await expect(returnLink).toHaveAttribute(
      "href",
      "/rules?section=metadataPolicies",
    );

    // First setup publishes the empty managed Active directly from Settings.
    await page.getByRole("button", { name: "初始化为空配置" }).click();
    await expect(page.getByText("配置已初始化", { exact: true })).toBeVisible();
    await expect(page.getByLabel("配置状态摘要")).toContainText("空配置已生效");

    // The explicit return lands on the originating family inventory, now
    // backed by the published Active.
    await returnLink.click();
    await expect(
      page.getByRole("heading", { name: "元数据策略", exact: true }),
    ).toBeVisible();
    expect(page.url()).toContain("section=metadataPolicies");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // The only write in the whole journey is the explicit empty-configuration
    // publication the operator pressed on Settings; the rules surface itself
    // (deep link, handoff, return) issued reads exclusively, and no Provider,
    // Storage, Task, Job or rule-object mutation occurred.
    const writes = traffic
      .filter((entry) => !entry.startsWith("GET "))
      .map((entry) => new URL(entry.split(" ")[1]!).pathname);
    expect(writes).toEqual(["/api/configuration/initialize"]);
  });

  test("a publication between two Settings reads is observed instead of shown stale", async ({
    page,
  }) => {
    await resetRules(page);
    await openSettings(page);
    await openDiagnostics(page);
    const settings = page.getByRole("region", { name: "整理规则就绪状态" });
    const firstSequence = await settings.locator("dd").nth(1).textContent();

    // A competing writer publishes a successor Active, then the tab returns
    // online: the page must re-read and show the new readiness automatically.
    await page.request.post("/__test__/advance-rules-active");
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect
      .poll(async () => settings.locator("dd").nth(1).textContent())
      .not.toBe(firstSequence);
    // The re-read readiness is not reported as a mixed snapshot.
    await expect(page.getByText("Active 已变更，需要刷新")).toHaveCount(0);
  });

  test("the readiness journey performs no write on any surface", async ({
    page,
  }) => {
    await resetRules(page);
    const traffic = recordApiTraffic(page);
    await openRules(page, "?section=recognitionTypes");
    await page.getByRole("button", { name: "概览" }).click();
    await page.getByRole("link", { name: "查看类型策略清单" }).click();
    await expect(
      page.getByRole("heading", { name: "类型策略", exact: true }),
    ).toBeVisible();
    await openSettings(page);
    await openDiagnostics(page);
    await page.getByRole("link", { name: "查看识别类型" }).click();
    await expect(
      page.getByRole("heading", { name: "识别类型", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // The whole cross-surface journey issued reads only: no request carried a
    // mutating method, so no Draft, work or Active was created.
    expect(traffic.length).toBeGreaterThan(0);
    expect(traffic.filter((entry) => !entry.startsWith("GET "))).toEqual([]);
  });

  test("a read-only principal keeps the full inventory with no write control", async ({
    page,
  }) => {
    await resetRules(page);
    const traffic = recordApiTraffic(page);
    await openRules(page, "?section=recognitionTypes", READ_ONLY_TOKEN);
    // The read-only principal sees the complete Active inventory...
    await expect(page.getByRole("row", { name: /Normal Movie/ })).toBeVisible();
    // ...but no create, edit or lifecycle control, and the journey still wrote
    // nothing.
    await expect(page.getByRole("button", { name: /^添加/ })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "编辑", exact: true }),
    ).toHaveCount(0);
    expect(traffic.filter((entry) => !entry.startsWith("GET "))).toEqual([]);
  });
});

test.describe("Rules reference-aligned workspace presentation", () => {
  test("the content header has no refresh while local search and seven cards retain their behavior", async ({
    page,
  }) => {
    await resetRules(page);
    const traffic = recordApiTraffic(page);
    await openRules(page, "?section=recognitionTypes");

    await expect(
      page.getByRole("heading", { name: "整理规则", exact: true }),
    ).toBeVisible();
    await expect(
      page.locator(".mf-shell-topbar h1, .mf-shell-topbar input"),
    ).toHaveCount(0);
    await expect(
      page.locator('.mf-shell-topbar button[aria-label="通知"]'),
    ).toHaveCount(0);
    await expect(
      page
        .locator(".mf-shell-topbar")
        .getByRole("button", { name: "Account menu" }),
    ).toBeVisible();
    await expect(
      page.getByText("管理识别类型、规则和整理策略。"),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^刷新/ })).toHaveCount(0);
    await expect(page.locator(".mf-rules-diagnostics")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "前往系统设置", exact: true }),
    ).toHaveCount(0);
    const localSearch = page.getByRole("searchbox", {
      name: "搜索名称、ID 或摘要",
    });
    await expect(page.getByRole("searchbox")).toHaveCount(1);

    // Seven top-level entries: the merged overview owns type bindings.
    const nav = page.getByRole("navigation", { name: "规则分类" });
    await expect(nav.getByRole("button")).toHaveCount(7);
    await expect(nav.getByRole("button", { name: "识别类型" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(nav.getByRole("button", { name: "类型策略" })).toHaveCount(0);
    await expect(nav.getByRole("button", { name: "命名规则" })).toBeVisible();
    await expect(nav.getByRole("button", { name: "分类规则" })).toBeVisible();
    await expect(nav.getByText("数量与类型策略")).toBeVisible();

    // The inventory title/description row is separate from the action row, with
    // the blue Add at the left and the keyword/state controls at the right.
    await expect(
      page.getByRole("heading", { name: "识别类型", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "添加识别类型" }),
    ).toBeVisible();
    await expect(
      page.getByRole("searchbox", { name: "搜索名称、ID 或摘要" }),
    ).toBeVisible();
    await expect(
      page.getByRole("combobox", { name: "筛选状态" }),
    ).toBeVisible();
    // A full-width table follows with the real columns.
    await expect(page.getByRole("table")).toBeVisible();

    // The local keyword input filters only the current family.
    await localSearch.fill("Normal");
    await expect(
      page.getByRole("searchbox", { name: "搜索名称、ID 或摘要" }),
    ).toHaveValue("Normal");
    await expect(page.getByRole("row", { name: /Normal Movie/ })).toBeVisible();
    await localSearch.fill("");
    await expect(page.getByRole("row", { name: /TV/ })).toBeVisible();

    await nav.getByRole("button", { name: "概览" }).click();
    await expect(page.getByRole("heading", { name: "数量概况" })).toBeVisible();
    // The overview owns the same searchable type-binding inventory.
    await expect(
      page.getByRole("searchbox", { name: "搜索名称、ID 或摘要" }),
    ).toBeVisible();
    await expect(page.getByRole("row", { name: /type-C/ })).toBeVisible();

    // The whole presentation journey issued reads only.
    expect(traffic.filter((entry) => !entry.startsWith("GET "))).toEqual([]);
  });

  test("the shared topbar has no notification control and keeps its account entry at both widths", async ({
    page,
  }) => {
    await resetRules(page);
    await page.goto("/rules?section=recognitionTypes");

    // Before connection the root entry owns the screen: the signed-in topbar
    // is hidden (no bell can be reached) and the Chinese sign-in card is the
    // only visible boundary.
    const topbar = page.locator(".mf-shell-topbar");
    await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
    await expect(page.getByLabel("账号")).toBeVisible();
    await expect(topbar).toBeHidden();
    await expect(topbar.locator('button[aria-label="通知"]')).toHaveCount(0);

    await connectAs(page);
    await expect(
      page.getByRole("heading", { name: "整理规则", exact: true }),
    ).toBeVisible();

    for (const width of [1536, 390]) {
      await page.setViewportSize({
        width,
        height: width === 390 ? 844 : 1024,
      });
      await expect(topbar.locator('button[aria-label="通知"]')).toHaveCount(0);
      // Rules keeps its local search and only the account control in the
      // topbar, so nothing hidden precedes the actual focus target.
      await expect(topbar.locator("button, a, input, [tabindex]")).toHaveCount(
        1,
      );
      await expect(
        page.getByRole("searchbox", { name: "搜索名称、ID 或摘要" }),
      ).toBeVisible();
      const account = topbar.getByRole("button", { name: "Account menu" });
      await expect(account).toBeVisible();
      const accountBox = await account.boundingBox();
      const topbarBox = await topbar.boundingBox();
      expect(accountBox).not.toBeNull();
      expect(topbarBox).not.toBeNull();
      expect(accountBox!.x + accountBox!.width).toBeLessThanOrEqual(width);
      expect(
        topbarBox!.x + topbarBox!.width - (accountBox!.x + accountBox!.width),
      ).toBeLessThanOrEqual(24);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    }

    // A real refresh loses the memory token; reconnecting restores the same
    // section and the topbar still has no bell.
    await page.reload();
    await connectAs(page);
    await expect(
      page.getByRole("heading", { name: "识别类型", exact: true }),
    ).toBeVisible();
    await expect(
      page.locator('.mf-shell-topbar button[aria-label="通知"]'),
    ).toHaveCount(0);

    // Files keeps the shared topbar account-only at both reference widths,
    // with the account reachable and no horizontal overflow.
    await page.setViewportSize({ width: 1536, height: 1024 });
    await page.getByRole("link", { name: "Files" }).click();
    await expect(page.getByRole("heading", { name: "文件" })).toBeVisible();
    for (const width of [1536, 390]) {
      await page.setViewportSize({
        width,
        height: width === 390 ? 844 : 1024,
      });
      await expect(topbar.locator('button[aria-label="通知"]')).toHaveCount(0);
      await expect(topbar.getByRole("searchbox")).toHaveCount(0);
      const account = topbar.getByRole("button", { name: "Account menu" });
      await expect(account).toBeVisible();
      await account.focus();
      await expect(account).toBeFocused();
      const accountBox = await account.boundingBox();
      const topbarBox = await topbar.boundingBox();
      expect(accountBox).not.toBeNull();
      expect(topbarBox).not.toBeNull();
      expect(accountBox!.x + accountBox!.width).toBeLessThanOrEqual(width);
      expect(
        topbarBox!.x + topbarBox!.width - (accountBox!.x + accountBox!.width),
      ).toBeLessThanOrEqual(24);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    }

    // Disconnecting returns to the entry boundary: the topbar is hidden for
    // the root route, and the Chinese sign-in card is the visible boundary
    // with no notification node behind it.
    await topbar.getByRole("button", { name: "Account menu" }).click();
    await topbar.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
    await expect(page.getByLabel("账号")).toBeVisible();
    await expect(topbar).toBeHidden();
    await expect(topbar.locator('button[aria-label="通知"]')).toHaveCount(0);
  });

  test("every family keeps its purpose-built Add form, applicable enable checkbox and pinned card actions", async ({
    page,
  }) => {
    await resetRules(page);
    await openRules(page);

    const families = [
      { label: "识别类型", switch: true, hidden: ["基本信息", "状态"] },
      {
        label: "识别规则",
        switch: true,
        hidden: ["基本信息", "状态", "匹配条件", "识别输出"],
      },
      {
        label: "元数据策略",
        switch: true,
        hidden: [
          "基本信息",
          "状态",
          "元数据服务与查询类型",
          "语言与地区",
          "候选接受与匹配",
          "请求限制",
        ],
      },
      {
        label: "命名规则",
        switch: true,
        hidden: [
          "基本信息",
          "状态",
          "模板应用",
          "电影模板",
          "剧集模板",
          "变量与缺失处理",
        ],
      },
      {
        label: "分类规则",
        switch: true,
        hidden: ["基本信息", "分类规则列表", "状态"],
      },
      // OrganizePolicy owns no enable state, so no switch may be invented.
      {
        label: "整理策略",
        switch: false,
        hidden: ["基本信息", "操作与冲突", "重复检测与清理"],
      },
    ] as const;

    for (const family of families) {
      await page
        .getByRole("navigation", { name: "规则分类" })
        .getByRole("button", { name: family.label })
        .click();
      await expect(
        page.getByRole("heading", { name: family.label, exact: true }),
      ).toBeVisible();
      await page
        .getByRole("button", { name: `添加${family.label}` })
        .first()
        .click();
      const drawer = page.getByRole("dialog", { name: `添加${family.label}` });
      await expect(drawer).toBeVisible();
      // MetadataPolicy's only type control is the query type; the legacy policy
      // media type input is gone, so it must not reappear as a duplicate field.
      if (family.label === "元数据策略") {
        await expect(
          drawer.locator("label").filter({ hasText: "媒体类型" }),
        ).toHaveCount(0);
      }
      // The six settings cards no longer show the outer small titles; the
      // field groups remain named for assistive technology without occupying
      // visible heading space.
      for (const section of family.hidden)
        await expect(
          drawer.locator("legend", { hasText: section }),
        ).toHaveCount(0);
      if (family.switch) {
        const toggle = drawer.getByRole("checkbox", { name: "启用" });
        const toggleState = drawer.locator(".mf-rules-switch-text");
        await expect(toggle).toBeVisible();
        await expect(toggleState).toHaveText("已启用");
        await toggle.focus();
        await page.keyboard.press("Space");
        await expect(toggle).not.toBeChecked();
        await expect(toggleState).toHaveText("已停用");
        await page.keyboard.press("Space");
        await expect(toggle).toBeChecked();
        await expect(toggleState).toHaveText("已启用");
      } else
        await expect(
          drawer.getByRole("checkbox", { name: "启用" }),
        ).toHaveCount(0);
      // The unified card title and footer stay usable while the body scrolls,
      // and the footer offers Cancel then Save at the right.
      await expect(
        drawer.getByRole("button", { name: "关闭规则表单" }),
      ).toBeVisible();
      const footerButtons = drawer.locator(".mf-modal-footer button");
      await expect(footerButtons).toHaveCount(2);
      await expect(footerButtons.nth(0)).toHaveText("取消");
      await expect(footerButtons.nth(1)).toHaveText("保存");
      await drawer.getByRole("button", { name: "取消" }).click();
      await expect(drawer).toHaveCount(0);
      // Closing without input never armed a discard warning.
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
  });

  test("Rules card geometry is scoped and Files drawers keep their own layout", async ({
    page,
  }) => {
    await resetRules(page);
    await openRules(page, "?section=classificationPolicies");
    await page.getByRole("button", { name: "添加分类规则" }).first().click();
    const drawer = page.getByRole("dialog", { name: "添加分类规则" });
    await expect(drawer).toBeVisible();

    // The unified Rules card carries its own style name under the shared
    // modal shell: neither Files drawer CSS nor the eight-navigation-card
    // `.mf-rules-card` grid geometry can reach it.
    await expect(drawer).toHaveClass(/mf-rules-form-card/);
    await expect(drawer).not.toHaveClass(/mf-files-drawer/);
    const cardClasses = ((await drawer.getAttribute("class")) ?? "").split(
      /\s+/,
    );
    expect(cardClasses).not.toContain("mf-rules-card");
    await expect(drawer.locator(".mf-files-drawer-header")).toHaveCount(0);
    await expect(drawer.locator(".mf-rules-drawer-header")).toHaveCount(0);
    await expect(drawer.locator(".mf-modal-header")).toHaveCount(1);
    await expect(drawer.locator(".mf-rules-card-scroll")).toHaveCount(1);
    await expect(drawer.locator(".mf-modal-footer")).toHaveCount(1);

    const box = await drawer.boundingBox();
    expect(box).not.toBeNull();
    // The complex conditions card uses more than the simple 500–560px width.
    expect(box!.width).toBeGreaterThanOrEqual(500);

    // Narrow viewports keep the drawer inside the available width with every
    // action still reachable.
    await page.setViewportSize({ width: 390, height: 844 });
    const narrow = await drawer.boundingBox();
    expect(narrow).not.toBeNull();
    expect(narrow!.x).toBeGreaterThanOrEqual(0);
    expect(narrow!.x + narrow!.width).toBeLessThanOrEqual(390);
    await expect(drawer.getByRole("button", { name: "保存" })).toBeVisible();
    await expect(drawer.getByRole("button", { name: "取消" })).toBeVisible();
  });
});
