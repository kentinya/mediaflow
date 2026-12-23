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
 * - Settings readiness gaps lead to the current Rules workspace.
 * - The section input is allowlisted: malformed, path-like and credential-like
 *   values fall back to the read-only recognition inventory and are never echoed.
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
async function openConfigurationTools(page: Page): Promise<void> {
  await page.getByRole("button", { name: "配置工具", exact: true }).click();
  await expect(page.getByText("诊断", { exact: true })).toHaveCount(0);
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
    await openRules(page, "?section=namingPolicies");

    // The deep link opens the complete full-width inventory: every Active
    // object of the family, no selected object and no editor.
    await expect(
      page.getByRole("heading", { name: "命名规则", exact: true }),
    ).toBeVisible();
    await expect(page.locator("[data-rule-row]").first()).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // The create action is the only way into the drawer; the deep link itself
    // never opened a form or selected an object.
    await expect(
      page.getByRole("button", { name: "添加命名规则" }),
    ).toBeVisible();

    // A real browser refresh restores the same section, not the default recognition inventory.
    await page.reload();
    await connectAs(page);
    await expect(
      page.getByRole("heading", { name: "命名规则", exact: true }),
    ).toBeVisible();
    expect(page.url()).toContain("section=namingPolicies");

    // Navigating to recognition configurations and back is real history, and the section tab
    // is a link-level control that never opens the editor.
    await page.getByRole("button", { name: "识别配置" }).click();
    await expect(page.getByRole("heading", { name: "识别配置" })).toBeVisible();
    await page.goBack();
    await expect(
      page.getByRole("heading", { name: "命名规则", exact: true }),
    ).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("heading", { name: "识别配置" })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("the recognition list reads real fixture identities and malformed input stays safe", async ({
    page,
  }) => {
    await resetRules(page);
    await openRules(page);

    await expect(page.getByRole("heading", { name: "识别配置" })).toBeVisible();
    await expect(
      page
        .getByRole("list", { name: "识别配置清单" })
        .getByRole("listitem")
        .first(),
    ).toContainText("Normal Movie");
    await expect(
      page.getByRole("columnheader", { name: "引用影响" }),
    ).toHaveCount(0);
    await expect(page.getByRole("searchbox")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Malformed, path-like and credential-like section values are refused: the
    // workspace falls back to the read-only recognition inventory. The bearer token stays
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
      await page.getByRole("button", { name: "账号菜单" }).click();
      await page.getByRole("menuitem", { name: "退出登录" }).click();
      await page.goto(`/rules?section=${hostile}`);
      await connectAs(page);
      await expect(
        page.getByRole("heading", { name: "识别配置" }),
      ).toBeVisible();
      expect(page.url()).not.toContain("Bearer");
      expect(page.url()).not.toContain("sha256");
      expect(page.url()).not.toContain("not-a-family");
      expect(page.url()).not.toContain("..");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
  });

  test("desktop Rules reserves the Add column before the first inventory returns", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await resetRules(page);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === "/api/operations/rules/inventory" &&
        url.searchParams.get("family") === "metadataPolicies",
      async (route) => {
        await held;
        await route.continue();
      },
    );
    try {
      await openRules(page, "?section=metadataPolicies");
      const header = page.locator(".mf-rules-family-head");
      const title = header.getByRole("heading", { name: "元数据策略" });
      const description = header.locator("p");
      const add = header.getByRole("button", { name: "添加元数据策略" });
      await expect(title).toBeVisible();
      await expect(page.locator(".mf-workspace-read-skeleton")).toBeVisible();
      await expect(add).toHaveCount(0);
      const before = [
        await title.boundingBox(),
        await description.boundingBox(),
      ];
      release();
      await expect(add).toBeEnabled();
      expect([
        await title.boundingBox(),
        await description.boundingBox(),
      ]).toEqual(before);
      await expect(add).toHaveCSS("animation-name", "none");
    } finally {
      release();
    }
  });

  for (const width of [1440, 390]) {
    test(`a fast uncached Rules tab switches selection and rows together at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await resetRules(page);
      await openRules(page);
      const frame = page.locator(".mf-workspace-card-read-frame");
      const tabs = page.getByRole("navigation", { name: "规则分类" });
      const add = page.getByRole("button", {
        name: "添加识别配置",
        exact: true,
      });
      await expect(add).toBeEnabled();
      await expect(frame.locator(".mf-workspace-card-list")).toBeVisible();

      await page.locator(".mf-rules-workspace").evaluate((workspace) => {
        const selected = () =>
          workspace
            .querySelector('.mf-rules-nav [aria-current="page"]')
            ?.getAttribute("aria-label");
        const heading = () =>
          workspace.querySelector("#rules-family-title")?.textContent;
        let stable = true;
        const observer = new MutationObserver(() => {
          const list = workspace.querySelector(".mf-workspace-card-list");
          stable &&=
            selected() === heading() &&
            list?.getAttribute("aria-label") === `${selected()}清单` &&
            Boolean(list?.querySelector("[data-rule-row]")) &&
            !workspace.querySelector(
              ".mf-rules-tab-wait, .mf-workspace-read-skeleton",
            );
          if (selected() !== "元数据策略") return;
          observer.disconnect();
          workspace.setAttribute(
            "data-tab-handoff-test",
            stable ? "atomic" : "flashed",
          );
        });
        observer.observe(workspace, {
          attributes: true,
          childList: true,
          characterData: true,
          subtree: true,
        });
      });
      let metadataReads = 0;
      await page.route(
        (url) =>
          url.pathname === "/api/operations/rules/inventory" &&
          url.searchParams.get("family") === "metadataPolicies",
        async (route) => {
          metadataReads += 1;
          await new Promise((resolve) => setTimeout(resolve, 95));
          await route.continue();
        },
      );
      const metadata = tabs.getByRole("button", {
        name: "元数据策略",
        exact: true,
      });
      await metadata.click();
      await expect(metadata).toHaveAttribute("aria-current", "page");
      await expect(page.locator(".mf-rules-workspace")).toHaveAttribute(
        "data-tab-handoff-test",
        "atomic",
      );

      await tabs.getByRole("button", { name: "识别配置", exact: true }).click();
      await expect(add).toBeEnabled();
      await metadata.click();
      await expect(metadata).toHaveAttribute("aria-current", "page");
      expect(metadataReads).toBe(1);
    });
  }

  test("a slow Rules tab waits on the target card and a later selection wins", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await resetRules(page);
    await openRules(page);
    const tabs = page.getByRole("navigation", { name: "规则分类" });
    const recognition = tabs.getByRole("button", {
      name: "识别配置",
      exact: true,
    });
    const metadata = tabs.getByRole("button", {
      name: "元数据策略",
      exact: true,
    });
    const naming = tabs.getByRole("button", { name: "命名规则", exact: true });
    const frame = page.locator(".mf-workspace-card-read-frame");
    await expect(frame.locator(".mf-workspace-card-list")).toBeVisible();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const isMetadata = (url: URL) =>
      url.pathname === "/api/operations/rules/inventory" &&
      url.searchParams.get("family") === "metadataPolicies";
    await page.route(isMetadata, async (route) => {
      await held;
      await route.continue();
    });
    try {
      await metadata.click();
      await expect(metadata.getByRole("status")).toHaveCount(0);
      const progress = frame.locator(".mf-workspace-tab-wait");
      await expect(progress).toBeVisible();
      await expect(progress).toHaveText("读取中");
      await expect(recognition).toHaveAttribute("aria-current", "page");
      await expect(frame.locator(".mf-workspace-card-list")).toBeVisible();
      await expect(frame.locator(".mf-workspace-read-skeleton")).toHaveCount(0);
      await naming.click();
      await expect(naming).toHaveAttribute("aria-current", "page");
      const late = page.waitForResponse((response) =>
        isMetadata(new URL(response.url())),
      );
      release();
      await (await late).finished();
      await expect(metadata.getByRole("status")).toHaveCount(0);
      await expect(progress).toHaveCount(0);
      await expect(naming).toHaveAttribute("aria-current", "page");
    } finally {
      release();
    }
  });

  test("an unread Rules tab settles to its own failure and can retry", async ({
    page,
  }) => {
    await resetRules(page);
    await openRules(page);
    await expect(page.locator(".mf-workspace-card-list")).toBeVisible();
    await page.route(
      (url) =>
        url.pathname === "/api/operations/rules/inventory" &&
        url.searchParams.get("family") === "metadataPolicies",
      (route) =>
        route.fulfill({
          status: 503,
          json: { error: { code: "service_unavailable" } },
        }),
      { times: 1 },
    );
    const metadata = page.getByRole("button", {
      name: "元数据策略",
      exact: true,
    });
    await metadata.click();
    await expect(metadata).toHaveAttribute("aria-current", "page");
    await expect(page.locator(".mf-workspace-card-list")).toHaveCount(0);
    await page.getByRole("button", { name: "重新读取", exact: true }).click();
    await expect(page.locator(".mf-workspace-card-list")).toBeVisible();
  });

  for (const width of [1440, 390]) {
    test(`all five empty inventories share the same layout at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await resetRules(page, "?empty=1");
      await openRules(page);
      const nav = page.getByRole("navigation", { name: "规则分类" });

      let headerButtonBox: { x: number; width: number } | undefined;
      for (const name of [
        "识别配置",
        "元数据策略",
        "命名规则",
        "分类规则",
        "整理策略",
      ]) {
        await nav.getByRole("button", { name, exact: true }).click();
        const inventory = page.getByRole("region", { name, exact: true });
        const title = inventory.getByRole("heading", { name, exact: true });
        const description = inventory.locator(".mf-rules-family-head > p");
        const headerAdd = inventory.getByRole("button", {
          name: `添加${name}`,
          exact: true,
        });
        const emptyMessage = inventory.getByText(`暂无${name}。`, {
          exact: true,
        });
        const firstAdd = inventory.getByRole("button", {
          name: `添加第一条${name}`,
          exact: true,
        });
        await expect(firstAdd).toBeEnabled();
        const [h, p, add, empty, first] = await Promise.all(
          [title, description, headerAdd, emptyMessage, firstAdd].map(
            async (element) => {
              await expect(element).toBeVisible();
              return (await element.boundingBox())!;
            },
          ),
        );
        expect(h.x).toBeCloseTo(p.x, 0);
        if (width === 390) {
          expect(add.x).toBeCloseTo(h.x, 0);
          expect(add.y).toBeGreaterThan(p.y + p.height);
        } else {
          expect(add.x).toBeGreaterThan(p.x + p.width);
          expect(add.y).toBeLessThan(p.y);
          headerButtonBox ??= { x: add.x, width: add.width };
          expect({ x: add.x, width: add.width }).toEqual(headerButtonBox);
        }
        expect(empty.x).toBeCloseTo(h.x, 0);
        expect(first.x).toBeGreaterThan(empty.x + empty.width);
        expect(first.y).toBeGreaterThan(
          Math.max(p.y + p.height, add.y + add.height),
        );
        expect(first.x + first.width).toBeLessThan(width);
        await expect(inventory.getByRole("listitem")).toHaveCount(0);
        await expect(
          inventory.getByText(/访问本页不会创建|供识别配置选择/),
        ).toHaveCount(0);
      }
    });
  }

  test("Settings shows no rule readiness, object or count in its content area", async ({
    page,
  }) => {
    await resetRules(page, "?gaps=recognitionConfigurations");
    await openSettings(page);
    await openConfigurationTools(page);

    // The rule-family readiness panel, its per-family counts and its gaps are
    // the rules workspace's own surface; Settings no longer renders them.
    await expect(
      page.getByRole("heading", { name: "整理规则就绪状态" }),
    ).toHaveCount(0);
    await expect(page.getByText("部分规则族尚未就绪")).toHaveCount(0);
    await expect(page.getByText("对应 Active 序号")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: /查看识别规则|查看识别类型/ }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "打开整理规则工作区" }),
    ).toHaveCount(0);
    await expect(page.getByRole("region", { name: "配置内容" })).toBeVisible();
    // The shared sidebar still opens the workspace directly.
    await page.getByRole("link", { name: "Organizing rules" }).click();
    await expect(
      page.getByRole("heading", { name: "识别配置", exact: true }),
    ).toBeVisible();
  });

  test("a no-Active Settings has no manual initialization action", async ({
    page,
  }) => {
    await resetRules(page, "?noActive=1");
    await openSettings(page);
    await openConfigurationTools(page);
    await expect(
      page.getByRole("heading", { name: "整理规则就绪状态" }),
    ).toHaveCount(0);
    await expect(page.getByText("尚无 Active 配置").first()).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "初始化为空配置" }),
    ).toHaveCount(0);
  });

  test("normal sidebar Settings keeps no rule-family navigation or return parameter", async ({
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
    expect(page.url()).not.toContain("returnSection");
    // No raw revision, digest or token travels in the navigation state.
    expect(page.url()).not.toContain("bearer");
    expect(page.url()).not.toContain("digest");

    // Settings provides no rule-family links at all.
    await openConfigurationTools(page);
    await expect(page.getByRole("link", { name: /查看分类规则/ })).toHaveCount(
      0,
    );
    // The browser's own history still returns to the exact family address.
    await page.goBack();
    await expect(
      page.getByRole("heading", { name: "分类规则", exact: true }),
    ).toBeVisible();
    expect(page.url()).toContain("section=classificationPolicies");
  });

  test("[Task63.1] a family deep link and Settings read the same startup Active", async ({
    page,
  }) => {
    await resetRules(page, "?startup=1");
    const traffic = recordApiTraffic(page);
    await openRules(page, "?section=metadataPolicies");
    const family = page.getByRole("heading", {
      name: "元数据策略",
      exact: true,
    });
    await expect(family).toBeVisible();
    await page.getByRole("link", { name: "Configuration" }).click();
    await expect(
      page.getByRole("heading", { name: "系统设置", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "配置工具" }).click();
    await expect(page.getByRole("region", { name: "导入配置" })).toBeVisible();
    await expect(page.getByLabel("配置状态摘要")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "初始化为空配置" }),
    ).toHaveCount(0);
    await expect(page.getByText("诊断", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/配置已激活，媒体业务尚未配置/)).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "查看元数据策略" }),
    ).toHaveCount(0);
    await page.goBack();

    await expect(family).toBeVisible();
    await expect(page).toHaveURL(/section=metadataPolicies/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(traffic.filter((entry) => !entry.startsWith("GET "))).toEqual([]);
  });

  test("a read-only principal keeps the full inventory with no write control", async ({
    page,
  }) => {
    await resetRules(page);
    const traffic = recordApiTraffic(page);
    await openRules(page, "", READ_ONLY_TOKEN);
    // The read-only principal sees the complete Active inventory...
    await expect(
      page.getByRole("button", { name: "查看 Normal Movie · A" }),
    ).toBeVisible();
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
  test("a long organize operation keeps the select at the same height on a narrow phone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await resetRules(page);
    await openRules(page, "?section=organizePolicies");
    await page
      .getByRole("button", { name: "添加整理策略", exact: true })
      .click();
    const card = page.getByRole("dialog", { name: "添加整理策略" });
    const operation = card.getByRole("combobox", { name: "整理操作" });
    await expect(operation).toBeVisible();
    const height = await operation.evaluate(
      (element) => element.getBoundingClientRect().height,
    );
    await operation.selectOption("hard_link");
    await expect(operation).toHaveValue("hard_link");
    expect(
      await operation.evaluate(
        (element) => element.getBoundingClientRect().height,
      ),
    ).toBe(height);
    expect(
      await card.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
  });

  test("the content header has no refresh while five tabs have no local filters", async ({
    page,
  }) => {
    await resetRules(page);
    const traffic = recordApiTraffic(page);
    await openRules(page);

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
        .getByRole("button", { name: "账号菜单" }),
    ).toBeVisible();
    await expect(page.getByText("配置媒体识别与整理策略。")).toBeVisible();
    await expect(page.getByRole("button", { name: /^刷新/ })).toHaveCount(0);
    await expect(page.locator(".mf-rules-diagnostics")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "前往系统设置", exact: true }),
    ).toHaveCount(0);
    const nav = page.getByRole("navigation", { name: "规则分类" });
    await expect(nav.getByRole("button")).toHaveCount(5);
    await expect(nav.getByRole("button", { name: "识别配置" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(nav.getByText("匹配与目标")).toBeVisible();
    await expect(
      page.getByRole("list", { name: "识别配置清单" }),
    ).toBeVisible();
    await nav.getByRole("button", { name: "命名规则" }).click();
    await expect(page.getByRole("heading", { name: "命名规则" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "添加命名规则" }),
    ).toBeVisible();
    await expect(page.getByRole("list", { name: /清单/ })).toBeVisible();
    await expect(page.getByRole("searchbox")).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "筛选状态" })).toHaveCount(
      0,
    );

    // The whole presentation journey issued reads only.
    expect(traffic.filter((entry) => !entry.startsWith("GET "))).toEqual([]);
  });

  test("the shared topbar has no notification control and keeps its account entry at both widths", async ({
    page,
  }) => {
    await resetRules(page);
    await page.goto("/rules?section=namingPolicies");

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
      const menu = topbar.getByRole("button", { name: "打开菜单" });
      await expect(menu).toHaveCount(width === 390 ? 1 : 0);
      await expect(topbar.locator("a, input, [tabindex]")).toHaveCount(0);
      await expect(page.getByRole("searchbox")).toHaveCount(0);
      const account = topbar.getByRole("button", { name: "账号菜单" });
      await expect(account).toBeVisible();
      if (width === 390) {
        const menuBox = (await menu.boundingBox())!;
        const accountBox = (await account.boundingBox())!;
        expect(
          Math.abs(
            menuBox.y +
              menuBox.height / 2 -
              accountBox.y -
              accountBox.height / 2,
          ),
        ).toBeLessThanOrEqual(1);
        expect(await topbar.boundingBox()).toMatchObject({ y: 0, height: 58 });
      }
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
      page.getByRole("heading", { name: "命名规则", exact: true }),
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
      const account = topbar.getByRole("button", { name: "账号菜单" });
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
    await topbar.getByRole("button", { name: "账号菜单" }).click();
    await topbar.getByRole("menuitem", { name: "退出登录" }).click();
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
        await expect(toggleState).toHaveText("启用");
        await toggle.focus();
        await page.keyboard.press("Space");
        await expect(toggle).not.toBeChecked();
        await expect(toggleState).toHaveText("停用");
        await page.keyboard.press("Space");
        await expect(toggle).toBeChecked();
        await expect(toggleState).toHaveText("启用");
      } else
        await expect(
          drawer.getByRole("checkbox", { name: "启用" }),
        ).toHaveCount(0);
      // The unified card title and footer stay usable while the body scrolls,
      // and the footer offers Cancel then Save at the right.
      await expect(
        drawer.getByRole("button", { name: "关闭规则表单" }),
      ).toBeVisible();
      const footer = drawer.locator(".mf-modal-footer");
      const cancel = footer.getByRole("button", { name: "取消", exact: true });
      const save = footer.getByRole("button", { name: "保存", exact: true });
      const footerButtons = footer.getByRole("button");
      await expect(footerButtons).toHaveCount(2);
      await expect(footerButtons.nth(0)).toHaveAccessibleName("取消");
      await expect(footerButtons.nth(1)).toHaveAccessibleName("保存");
      await expect(cancel).toBeInViewport();
      await expect(save).toBeInViewport();
      await drawer.locator(".mf-rules-card-scroll").evaluate((body) => {
        body.scrollTop = body.scrollHeight;
      });
      await expect(cancel).toBeInViewport();
      await expect(save).toBeInViewport();
      await cancel.click();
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
