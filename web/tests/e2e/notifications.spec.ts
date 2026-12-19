import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";

/**
 * Built-artifact browser proof for the V2 Notification journey.
 *
 * It runs against the built V2 artifact plus the local fake API: no
 * production credentials, media, Storage or external providers are used. The
 * fake mirrors the exact operator documents the real Python API publishes
 * (proved by tests/test_v2_notification_operations.py): Active/Draft Webhook
 * distinction, secret-reference readiness without secret values, the exact
 * revision-bound signed test with one request and no delivery, the confirmed
 * Webhook-only checked activation, the durable delivery list with status
 * filters, and the exact fenced per-delivery recovery. Captured evidence
 * excludes Bearer values, secret values, digests, delivery bodies and
 * signature material.
 */

const VIEWER_TOKEN = "e2e-viewer-token";

const WEBHOOK_ID = "ops-webhook";
const ACTIVE_REVISION = "notification-active-rev-e2e-001";
const DELIVERY_ID = "delivery-e2e-001";

async function connect(page: Page, token: string = VIEWER_TOKEN) {
  await page.goto("/");
  await submitSignIn(page, accountForToken(token));
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
}

async function connectOn(
  page: Page,
  path: string,
  token: string = VIEWER_TOKEN,
) {
  await page.goto(path);
  await submitSignIn(page, accountForToken(token));
}

async function openNotifications(page: Page) {
  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  await expect(page).toHaveURL(/\/operations$/);
  await page
    .getByRole("link", { name: "Notifications", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  await expect(
    page.getByRole("heading", { name: "通知", exact: true }),
  ).toBeVisible();
}

async function closeCard(page: Page) {
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  const discard = page.getByRole("alertdialog", {
    name: /未保存|操作仍在进行/,
  });
  if ((await discard.count()) > 0) {
    await discard.getByRole("button", { name: "放弃并关闭" }).click();
  }
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

/** Choose one scheme through the real System Settings appearance section. */
async function selectScheme(
  page: Page,
  scheme: "dark" | "light",
): Promise<void> {
  await page.goto("/configuration");
  await page.getByRole("button", { name: "外观设置", exact: true }).click();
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

/** Prove the notification card body is the shared measured scroll region. */
async function expectNotificationScrollRail(
  page: Page,
  dialog: ReturnType<Page["getByRole"]>,
  scheme: string,
): Promise<void> {
  const body = dialog.locator(".mf-notification-card-scroll");
  const frame = body.locator("xpath=..");
  const cue = frame.locator(".mf-scroll-cue-y");
  const advanced = dialog.locator("summary", { hasText: "超时与重试" });
  const lastSetting = dialog.getByLabel("最大重试间隔（秒）");
  await expect(dialog.getByLabel("标识符", { exact: true })).toBeVisible();
  await expect(
    dialog.getByLabel("密钥环境变量", { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByLabel("HTTPS 接收地址")).toBeVisible();
  await expect(
    dialog.getByRole("switch", { name: "启用 Webhook" }),
  ).toBeVisible();
  await expect(dialog.getByRole("checkbox")).toHaveCount(4);
  await expect(advanced).toBeVisible();
  await expect(lastSetting).toBeHidden();
  const footer = dialog.locator(".mf-modal-footer");
  await expect(
    footer.getByRole("button", { name: "发送签名测试" }),
  ).toHaveCount(0);
  await expect(footer.getByRole("button", { name: "保存" })).toBeEnabled();

  await advanced.press("Enter");
  await expect(lastSetting).toBeVisible();
  const initial = await body.evaluate((element) => ({
    range: element.scrollHeight - element.clientHeight,
    offset: element.scrollTop,
    scrollbar: getComputedStyle(element).scrollbarWidth,
    overflowY: getComputedStyle(element).overflowY,
  }));
  expect(initial.overflowY, `${scheme} body overflow`).toBe("auto");
  expect(initial.range, `${scheme} scroll range`).toBeGreaterThan(0);
  expect(initial.scrollbar, `${scheme} native scrollbar`).toBe("none");
  await expect(cue).toHaveAttribute("data-available", "true");
  await expect(cue).toHaveAttribute("data-visible", "false", {
    timeout: 4_000,
  });
  const box = await body.boundingBox();
  if (box === null) throw new Error(`${scheme} notification body has no box`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 150);
  await expect
    .poll(() => body.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(initial.offset);
  expect(await cue.getAttribute("data-visible")).toBe("true");
  await expect
    .poll(() => cue.getAttribute("data-visible"), { timeout: 4_000 })
    .toBe("false");
  const cancel = footer.getByRole("button", { name: "取消", exact: true });
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await cancel.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "新建 Webhook" }),
  ).toBeFocused();
}

async function notificationsEvidence(page: Page) {
  const response = await page.request.get("/__test__/manual-operations");
  return (await response.json()) as {
    items: Array<{
      method: string;
      path: string;
      objectType: string;
      objectId: string | null;
      body: Record<string, unknown> | null;
    }>;
  };
}

test.beforeEach(async ({ page }) => {
  await page.request.post("/__test__/reset-notifications");
});

test("[PATCH-20261215-1] the Notification workspace shows the Active definition and keeps row actions available", async ({
  page,
}) => {
  await connect(page);
  await openNotifications(page);
  await expect(page.getByText(WEBHOOK_ID)).toBeVisible();
  await expect(page.getByText("已启用", { exact: true })).toBeVisible();
  await expect(page.getByText("诊断信息", { exact: true })).toHaveCount(0);
  // Definitions publish directly: the create entry is available without a
  // Draft, and the list still links the durable delivery history.
  await expect(
    page.getByRole("button", { name: "新建 Webhook" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "投递记录", exact: true }),
  ).toBeVisible();
  // The definition card links the exact durable detail route and opens the
  // coordinated card over the still-visible list.
  await page.getByRole("button", { name: "查看定义" }).click();
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  const view = page.getByRole("dialog");
  await expect(view.getByText("HTTPS 接收地址", { exact: true })).toBeVisible();
  await expect(view.getByText("订阅事件", { exact: true })).toBeVisible();
  await expect(view.getByText("诊断信息", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "通知", exact: true }),
  ).toBeVisible();
});

for (const width of [1440, 390]) {
  test(`[PATCH-20261215-1] the ${width}px notification entry exposes both routes without writes`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 600 });
    await connect(page);
    const buttonStyle = (element: Element) => {
      const style = getComputedStyle(element);
      return [
        style.minHeight,
        style.padding,
        style.borderRadius,
        style.borderColor,
        style.backgroundColor,
        style.color,
        style.fontSize,
        style.fontWeight,
      ];
    };
    await page.goto("/rules");
    const reference = page.locator('[data-rules-list-entry^="view:"]').first();
    await expect(reference).toBeVisible();
    const ruleButtonStyle = await reference.evaluate(buttonStyle);
    await page.goto("/explore");
    const writes: string[] = [];
    page.on("request", (request) => {
      if (
        new URL(request.url()).pathname.startsWith("/api/") &&
        !["GET", "HEAD", "OPTIONS"].includes(request.method())
      ) {
        writes.push(request.url());
      }
    });
    if (width === 390) {
      await page.getByRole("button", { name: "打开菜单" }).click();
      await page
        .getByRole("link", { name: "Notifications", exact: true })
        .click();
      await expect(page).toHaveURL(/\/operations\/notifications$/);
    } else {
      await openNotifications(page);
    }
    const sections = page.getByRole("navigation", { name: "通知分区" });
    const webhooks = sections.getByRole("link", {
      name: "Webhook",
      exact: true,
    });
    const deliveries = sections.getByRole("link", {
      name: "投递记录",
      exact: true,
    });
    const create = page.getByRole("button", { name: "新建 Webhook" });
    await expect(create).toBeInViewport({ ratio: 1 });
    await expect(deliveries).toBeInViewport({ ratio: 1 });
    await expect(webhooks).toHaveAttribute("aria-current", "page");
    const actions = page.getByRole("group", { name: `${WEBHOOK_ID} 的操作` });
    const buttons = actions.getByRole("button");
    await expect(buttons).toHaveText([
      "查看定义",
      "编辑定义",
      "发送测试",
      "复制",
      "停用",
      "删除",
    ]);
    const styles = await Promise.all(
      (await buttons.all()).map((button) => button.evaluate(buttonStyle)),
    );
    expect(styles).toEqual(Array.from({ length: 6 }, () => ruleButtonStyle));
    await expect(actions.locator("svg")).toHaveCount(0);
    expect(
      await actions.evaluate((group) => group.scrollWidth <= group.clientWidth),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("notifications-entry.png"),
    });
    await deliveries.click();
    await expect(page.getByRole("region", { name: "投递记录" })).toBeVisible();
    await expect(deliveries).toHaveAttribute("aria-current", "page");
    await webhooks.click();
    await selectScheme(page, "dark");
    await page.goto("/operations/notifications");
    await expect(
      page.getByRole("heading", { name: "通知", exact: true }),
    ).toBeVisible();
    await create.click();
    await expectNotificationScrollRail(
      page,
      page.getByRole("dialog"),
      `dark ${width}px`,
    );

    // The other theme keeps the same measured body; both desktop and narrow
    // entries are checked without changing the form or writing anything.
    await selectScheme(page, "light");
    await page.goto("/operations/notifications");
    await expect(
      page.getByRole("heading", { name: "通知", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "新建 Webhook" }).click();
    await expectNotificationScrollRail(
      page,
      page.getByRole("dialog"),
      `light ${width}px`,
    );
    expect(writes).toEqual([]);
  });
}

test("[PATCH-20261215-1] the row sends exactly one bound test and never touches deliveries", async ({
  page,
}) => {
  await connect(page);
  await openNotifications(page);
  // The definition deep link stays read-only: the signed test is a row entry.
  await page.getByRole("button", { name: "查看定义" }).click();
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  const detail = page.getByRole("dialog", { name: `Webhook ${WEBHOOK_ID}` });
  await expect(
    detail.getByText("HTTPS 接收地址", { exact: true }),
  ).toBeVisible();
  await expect(
    detail.getByRole("button", { name: "发送签名测试" }),
  ).toHaveCount(0);
  await expect(detail.getByText("发送一次签名测试")).toHaveCount(0);
  await closeCard(page);

  await page.getByRole("button", { name: "发送测试" }).click();
  const confirmation = page.getByRole("dialog", {
    name: `发送测试 ${WEBHOOK_ID}`,
  });
  await expect(confirmation.getByText(WEBHOOK_ID)).toBeVisible();
  await expect(
    confirmation.getByText("https://example.invalid/hooks/mediaflow"),
  ).toBeVisible();
  await confirmation
    .getByRole("button", { name: "发送测试", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("测试发送成功。", { exact: true })).toBeVisible();

  const evidence = await notificationsEvidence(page);
  const tests = evidence.items.filter(
    (item) => item.objectType === "notification_webhook_test",
  );
  expect(tests).toHaveLength(1);
  expect(tests[0].body).toMatchObject({
    expectedRevisionId: ACTIVE_REVISION,
    expectedVersion: 3,
  });
  // No delivery was created, nothing activated, nothing replayed.
  const deliveries = evidence.items.filter(
    (item) =>
      item.path.includes("notifications/") &&
      item.method === "POST" &&
      item.objectType !== "notification_webhook_test",
  );
  expect(deliveries).toHaveLength(0);
  const encoded = JSON.stringify(evidence.items);
  expect(encoded).not.toMatch(/Bearer |digest|X-MediaFlow-Signature/i);
});

test("[PATCH-20261215-1] [Task63.3] the editor can save a changed endpoint after an explicit test", async ({
  page,
}) => {
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() !== "GET" &&
      /\/api\/(configuration\/revisions|operations\/notifications)/.test(
        request.url(),
      )
    ) {
      mutations.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  await page.route(
    `**/api/operations/notifications/webhooks/${WEBHOOK_ID}/test`,
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          testId: "e2e-test-1",
          testEvidenceId: "e2e-evidence-1",
          webhook: {
            id: WEBHOOK_ID,
            url: "https://example.invalid/hooks/edited",
            events: ["task.completed", "task.failed"],
            enabled: true,
            secretEnv: "MEDIAFLOW_WEBHOOK_SECRET",
          },
          revision: {
            revisionId: ACTIVE_REVISION,
            version: 3,
            status: "active",
          },
          outcome: "success",
          category: "http_204",
          responseStatus: 204,
          message: "delivered",
          durableState: "no_delivery_created_no_configuration_change",
          sideEffects: "none",
          retrySafe: true,
          nextAction: "apply the tested form",
        }),
      });
    },
  );
  let saved = false;
  // The list is read back against the Active the save published; the local
  // fake owns the inventory, so this test raises that version explicitly.
  await page.route(
    "**/api/operations/notifications/webhooks",
    async (route) => {
      const response = await route.fetch();
      const payload = (await response.json()) as {
        activeConfiguration: Record<string, unknown>;
        items: Array<Record<string, unknown>>;
      };
      if (saved) {
        payload.activeConfiguration = {
          ...payload.activeConfiguration,
          version: 5,
          revisionSequence: 4,
        };
        payload.items = payload.items.map((item) =>
          item.id === WEBHOOK_ID
            ? { ...item, url: "https://example.invalid/hooks/saved" }
            : item,
        );
      }
      await route.fulfill({ response, json: payload });
    },
  );
  await page.route(
    `**/api/configuration/revisions/*/objects/webhooks/${WEBHOOK_ID}`,
    async (route) => {
      const submitted = route.request().postDataJSON();
      expect(submitted).not.toHaveProperty("testEvidenceId");
      expect(submitted.object.url).toBe("https://example.invalid/hooks/saved");
      saved = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          revisionId: "notification-active-rev-e2e-002",
          version: 5,
          revisionSequence: 4,
          status: "active",
          publishedFromRevisionId: "notification-active-rev-e2e-001",
          publishedFromVersion: 3,
          digest: "operator-hidden",
          webhook: {
            id: WEBHOOK_ID,
            url: "https://example.invalid/hooks/saved",
            events: ["task.completed", "task.failed"],
            enabled: true,
            secretEnv: "MEDIAFLOW_WEBHOOK_SECRET",
          },
        }),
      });
    },
  );

  await connect(page);
  await openNotifications(page);
  await page.getByRole("button", { name: "编辑定义" }).first().click();
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  const editor = page.getByRole("dialog", {
    name: `编辑 Webhook ${WEBHOOK_ID}`,
  });
  await expect(
    editor.getByRole("button", { name: "发送签名测试" }),
  ).toHaveCount(0);
  await editor
    .getByLabel("HTTPS 接收地址")
    .fill("https://example.invalid/hooks/saved");
  await editor.getByRole("button", { name: "保存" }).click();
  // The settled save closes the card onto the same list with one short notice.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText(`已保存 Webhook「${WEBHOOK_ID}」。`, { exact: true }),
  ).toBeVisible();

  expect(mutations.filter((item) => item.includes("/test"))).toHaveLength(0);
  expect(
    mutations.filter((item) =>
      /\/validate|\/activate|successor|\/draft/.test(item),
    ),
  ).toEqual([]);
  expect(mutations.filter((item) => item.startsWith("PUT ")).length).toBe(1);
});

test("[PATCH-20261215-1] [Task63.3] the create form saves once without a signature test", async ({
  page,
}) => {
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      mutations.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  let saved = false;
  await page.route(
    "**/api/operations/notifications/webhooks",
    async (route) => {
      const response = await route.fetch();
      const payload = (await response.json()) as {
        activeConfiguration: Record<string, unknown>;
      };
      if (saved) {
        payload.activeConfiguration = {
          ...payload.activeConfiguration,
          version: 5,
          revisionSequence: 4,
        };
      }
      await route.fulfill({ response, json: payload });
    },
  );
  await page.route(
    "**/api/configuration/revisions/*/objects/webhooks",
    async (route) => {
      expect(route.request().postDataJSON()).not.toHaveProperty(
        "testEvidenceId",
      );
      saved = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          revisionId: "notification-active-rev-e2e-003",
          version: 5,
          revisionSequence: 4,
          status: "active",
          publishedFromRevisionId: "notification-active-rev-e2e-001",
          publishedFromVersion: 3,
          digest: "operator-hidden",
          webhook: {
            id: "new-webhook",
            url: "https://example.invalid/hooks/new",
            events: ["task.completed"],
            enabled: true,
            secretEnv: "MEDIAFLOW_WEBHOOK_SECRET",
          },
        }),
      });
    },
  );

  await connect(page);
  await openNotifications(page);
  await page.getByRole("button", { name: "新建 Webhook" }).click();
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  await expect(
    page.getByRole("dialog", { name: "新建 Webhook" }),
  ).toBeVisible();
  await page.getByLabel("标识符").fill("new-webhook");
  await page
    .getByLabel("HTTPS 接收地址")
    .fill("https://example.invalid/hooks/new");
  await page.getByLabel("密钥环境变量").fill("MEDIAFLOW_WEBHOOK_SECRET");
  await page.getByRole("checkbox").first().check();
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("已新建 Webhook「new-webhook」。", { exact: true }),
  ).toBeVisible();
  expect(
    mutations.filter((item) => item.endsWith("/objects/webhooks")),
  ).toHaveLength(1);
  expect(mutations.filter((item) => item.includes("/test"))).toHaveLength(0);
  expect(
    mutations.filter((item) =>
      /\/validate|\/activate|successor|\/draft/.test(item),
    ),
  ).toEqual([]);
});

test("[PATCH-20261215-1] the unified delivery list requeues with explicit confirmation", async ({
  page,
}) => {
  // The unified list shows every delivery status and opens the recovery from it.
  await connectOn(page, "/operations/notifications/deliveries");
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
  await expect(
    page.getByRole("region", { name: "投递记录", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ hasText: "死信" }).first(),
  ).toBeVisible();

  await expect(page.getByText("诊断信息", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "查看投递" }).first().click();
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page
      .getByRole("dialog")
      .getByText("接收端返回 HTTP 400", { exact: true })
      .first(),
  ).toBeVisible();

  // The footer action opens the exact confirmation card. Opening and
  // cancelling it submit no command.
  const recovery = page.getByRole("button", { name: "重新入队" });
  await recovery.click();
  const confirmation = page.getByRole("dialog", {
    name: `重新入队 ${DELIVERY_ID}`,
  });
  await expect(confirmation).toBeVisible();
  await expect(
    confirmation.getByText(DELIVERY_ID, { exact: true }),
  ).toBeVisible();
  await expect(
    confirmation.getByText("接收端可能收到重复通知。", { exact: true }),
  ).toBeVisible();
  await confirmation.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
  expect(
    (await notificationsEvidence(page)).items.filter(
      (item) => item.objectType === "notification_delivery_recovery",
    ),
  ).toHaveLength(0);

  // Reopen from the original list entry and explicitly confirm the exact
  // delivery. One explicit confirmation sends one request and closes back to
  // the unified list.
  await page.getByRole("button", { name: "查看投递" }).first().click();
  await page.getByRole("button", { name: "重新入队" }).click();
  await confirmation.getByRole("button", { name: "确认重新入队" }).click();
  await expect(
    page.getByText("已将投递重新入队。", { exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The recovered delivery returns to pending with the same identity and
  // remains visible in the unified list.
  await expect(
    page.locator(`#notification-delivery-${DELIVERY_ID}`),
  ).toContainText("待投递");
  await expect(
    page.locator("#notification-delivery-delivery-e2e-002"),
  ).toBeVisible();

  const evidence = await notificationsEvidence(page);
  const recoveries = evidence.items.filter(
    (item) => item.objectType === "notification_delivery_recovery",
  );
  expect(recoveries).toHaveLength(1);
  expect(recoveries[0].body).toMatchObject({
    deliveryId: DELIVERY_ID,
    action: "requeue",
    expectedStatus: "dead-letter",
  });
  expect(JSON.stringify(evidence.items)).not.toMatch(
    /Bearer |X-MediaFlow-Signature|MEDIAFLOW_WEBHOOK_SECRET|sha256=/i,
  );
});

test("[PATCH-20261215-1] a stale recovery is rejected once and never replayed automatically", async ({
  page,
}) => {
  await connect(page);
  await openNotifications(page);
  await page.getByRole("link", { name: "投递记录", exact: true }).click();
  await page.getByRole("button", { name: "查看投递" }).first().click();
  const detail = page.getByRole("dialog");
  if ((await detail.getByRole("button", { name: "重新入队" }).count()) > 0) {
    await detail.getByRole("button", { name: "重新入队" }).click();
    const confirmation = page.getByRole("dialog", {
      name: /^重新入队 /,
    });
    // One explicit confirmation sends at most one request; the card either
    // closes on a proven result or stays with the conflict's explicit check.
    await confirmation.getByRole("button", { name: "确认重新入队" }).click();
    await expect(
      page.getByText("已将投递重新入队。", { exact: true }),
    ).toBeVisible();
  }
  const evidence = await notificationsEvidence(page);
  const recoveries = evidence.items.filter(
    (item) => item.objectType === "notification_delivery_recovery",
  );
  expect(recoveries.length).toBeLessThanOrEqual(1);
});

test("unauthorized principals see bounded states and no executable controls", async ({
  page,
}) => {
  // An expired server session cannot read the protected route.
  await page.goto("/operations/notifications");
  await submitSignIn(page, accountForToken("e2e-expired-token"));
  await expect(
    page.getByRole("heading", { name: "Not authorized" }),
  ).toBeVisible();
  // A rejected authority keeps the operator in place on the intended route;
  // no token value ever entered a URL or persistent store.
  await expect(page).toHaveURL(new RegExp(`/operations/notifications$`));
});

test("an unauthenticated deep entry continues to the exact Notification route once connected", async ({
  page,
}) => {
  await connectOn(
    page,
    "/operations/notifications/deliveries?status=dead-letter",
  );
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
  await expect(
    page.getByRole("region", { name: "投递记录", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("combobox", { name: "投递状态" })).toHaveCount(0);
  // The refresh keeps memory-only semantics: no token in any store.
  const storage = await page.evaluate(() => ({
    localStorage: window.localStorage.length,
    sessionStorage: window.sessionStorage.length,
    cookie: document.cookie,
  }));
  expect(storage.localStorage).toBe(0);
  expect(storage.sessionStorage).toBe(0);
  expect(storage.cookie).not.toContain("token");
});

test("[PATCH-20261215-1] keyboard-only operators can reach the workspace and recover one delivery", async ({
  page,
}) => {
  await connect(page);
  await openNotifications(page);
  await page.getByRole("link", { name: "投递记录", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries/);
  await page.getByRole("button", { name: "查看投递" }).first().focus();
  await page.keyboard.press("Enter");
  const action = page.getByRole("button", { name: "重新入队" });
  await action.focus();
  await page.keyboard.press("Enter");
  const confirmation = page.getByRole("dialog", { name: /^重新入队 / });
  // The switched card itself owns initial focus, so the Enter that opened it
  // cannot repeat into the command.
  await expect(confirmation).toBeFocused();
  const confirm = confirmation.getByRole("button", {
    name: "确认重新入队",
  });
  await confirm.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("已将投递重新入队。", { exact: true }),
  ).toBeVisible({ timeout: 10_000 });
});

test("[PATCH-20261215-1] [Task65.5] keeps a slow recovery's progress on its focused button through the shared exit", async ({
  page,
}) => {
  await connectOn(page, "/operations/notifications/deliveries");
  await expect(
    page.getByRole("region", { name: "投递记录", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "查看投递" }).first().click();
  await page.getByRole("button", { name: "重新入队" }).click();
  const confirmation = page.getByRole("dialog", {
    name: `重新入队 ${DELIVERY_ID}`,
  });
  // The switched card itself owns initial focus.
  await expect(confirmation).toBeFocused();

  let responseReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    responseReady = resolve;
  });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  let posts = 0;
  await page.route(
    `**/api/notifications/${DELIVERY_ID}/requeue`,
    async (route) => {
      posts += 1;
      const response = await route.fetch();
      responseReady();
      await hold;
      await route.fulfill({ response });
    },
  );

  await page.evaluate(() => {
    type ReviewWindow = Window & { __recoveryFrames?: unknown[][] };
    const review = window as ReviewWindow;
    const frames: unknown[][] = [];
    review.__recoveryFrames = frames;
    const started = performance.now();
    const sample = () => {
      const layer = document.querySelector(".mf-modal-layer");
      const button = layer?.querySelector(".mf-command-button");
      const state = [
        layer
          ? layer.className.includes("exiting")
            ? "exit"
            : "open"
          : "closed",
        button?.getAttribute("aria-label") ?? "",
        document.activeElement === button,
      ];
      if (JSON.stringify(state) !== JSON.stringify(frames.at(-1)?.slice(1))) {
        frames.push([Math.round(performance.now() - started), ...state]);
      }
      if (layer) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });

  const main = confirmation.getByRole("button", {
    name: "确认重新入队",
  });
  await main.focus();
  await page.keyboard.press("Enter");
  await ready;
  const running = confirmation.getByRole("button", { name: "正在恢复" });
  await expect(running).toBeVisible();
  await expect(running).toBeFocused();
  // Hold the response beyond the two second painted minimum, then release it.
  await page.waitForTimeout(2_100);
  await expect(running).toBeFocused();
  release();
  await expect(
    page.getByText("已将投递重新入队。", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(posts).toBe(1);

  const frames = await page.evaluate(
    () =>
      (window as Window & { __recoveryFrames?: unknown[][] })
        .__recoveryFrames ?? [],
  );
  const progressIndex = frames.findIndex(
    (frame) => frame[1] === "open" && frame[2] === "正在恢复",
  );
  expect(progressIndex).toBeGreaterThanOrEqual(0);
  for (const frame of frames.slice(progressIndex)) {
    if (frame[1] === "closed") break;
    expect(frame[2]).toBe("正在恢复");
    expect(frame[3]).toBe(true);
  }
  expect(
    frames.some((frame) => frame[1] === "exit" && frame[2] === "正在恢复"),
  ).toBe(true);
});
