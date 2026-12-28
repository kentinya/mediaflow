import { readFile } from "node:fs/promises";
import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { accountForToken, E2E_ACCOUNT_PASSWORD, submitSignIn } from "./auth";

/**
 * Real-Python browser proof for the current System Settings direct-publication
 * journey.
 *
 * This spec runs against `playwright.python.automation.config.ts`, which serves
 * the built V2 artifact and the real `MediaFlowApi` over one temporary SQLite
 * runtime database with a real checked Active configuration. A group Apply
 * therefore binds the exact Active revision and digest it read, asks the real
 * backend to validate the candidate and publish one atomic successor, and the
 * adoption/readback comes from the same managed publication authority. No
 * media, Storage or Task is touched by settings publication, and no editable
 * configuration draft survives an Apply.
 */

const ADMIN_TOKEN = "harness-admin-token";
const SETTINGS_PATH = "/api/system/settings";
const PUBLISH_PATH = "/api/configuration/publish";
const RETENTION_PATH = "operationalLogging.retentionDays";
const NOTIFICATION_POLL_PATH = "notifications.pollSeconds";

const selectConfigurationFile = (
  input: Locator,
  content: string,
  name = "configuration.json",
) =>
  input.setInputFiles({
    name,
    mimeType: "application/json",
    buffer: Buffer.from(content),
  });

interface SettingsProjection {
  readonly revisionId: string;
  readonly revisionVersion: number;
  readonly revisionDigest: string;
  readonly sections: Record<string, Record<string, { value: unknown }>>;
}

async function connectOn(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
}

async function activeSettings(
  request: APIRequestContext,
): Promise<SettingsProjection> {
  const response = await request.get(SETTINGS_PATH, {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()) as SettingsProjection;
}

async function activeDocument(request: APIRequestContext, revisionId: string) {
  const response = await request.get(
    `/api/configuration/revisions/${encodeURIComponent(revisionId)}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(response.ok()).toBe(true);
  return (await response.json()).document as {
    _examples?: unknown;
    operationalLogging?: {
      retentionDays?: number;
      minimumLevel?: string;
    };
    storages: { id: string; type: string; rootPath: string }[];
    mediaLibraries: {
      id: string;
      name: string;
      storageId: string;
      rootPath: string;
    }[];
    webhooks?: Record<string, unknown>[];
  };
}

function retentionOf(settings: SettingsProjection): number {
  return Number(settings.sections.Logging[RETENTION_PATH].value);
}

async function expectDisplayedRetention(
  page: Page,
  active: SettingsProjection,
) {
  const preview = page.getByLabel("系统配置 JSON", { exact: true });
  await expect(preview).toHaveValue(
    new RegExp(`"revisionId": "${active.revisionId}"`),
  );
  expect(retentionOf(JSON.parse(await preview.inputValue()))).toBe(
    retentionOf(active),
  );
}

function nextRetention(current: number): number {
  return current < 3650 ? current + 1 : current - 1;
}

function recordPublishes(page: Page): Array<Record<string, unknown>> {
  const bodies: Array<Record<string, unknown>> = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "PUT" && url.pathname === "/api/system/settings") {
      bodies.push(request.postDataJSON() as Record<string, unknown>);
    }
  });
  return bodies;
}

async function openSection(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "设置分区" })
    .getByRole("button", { name, exact: true })
    .click();
}

async function expectActiveSequence(page: Page, sequence: number) {
  await openSection(page, "配置工具");
  await page.getByRole("button", { name: "配置 JSON", exact: true }).click();
  await expect(
    page.getByText(
      `内容：系统配置字段 · 来源：生效配置（配置序号 ${sequence}）`,
      {
        exact: true,
      },
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "收起配置内容" }).click();
  await openSection(page, "常规设置");
}

async function openLogging(page: Page): Promise<void> {
  await connectOn(page, "/configuration");
  await expect(
    page.getByRole("heading", { name: "系统设置", exact: true }),
  ).toBeVisible();
  await openSection(page, "常规设置");
  const loggingTab = page.getByRole("button", { name: "日志", exact: true });
  await loggingTab.click();
  await expect(loggingTab).toHaveAttribute("aria-pressed", "true");
  const logging = page.getByRole("group", { name: "日志设置", exact: true });
  await expect(logging.getByLabel("日志保留天数")).toBeVisible();
  await expect(
    logging.getByRole("heading", { name: "日志", exact: true }),
  ).toHaveCount(0);
}

async function applyLogRetention(page: Page, value: number): Promise<void> {
  const retention = page.getByLabel("日志保留天数");
  await retention.fill(String(value));
  await page.getByRole("button", { name: "应用更改" }).click();
  await expect(page.getByText("更改已应用", { exact: true })).toBeVisible();
}

test("the statistics timezone takes effect without a restart", async ({
  page,
  request,
}) => {
  await connectOn(page, "/configuration");
  await openSection(page, "常规设置");
  await page.getByRole("button", { name: "时区", exact: true }).click();
  const group = page.getByRole("group", { name: "时区设置", exact: true });
  const input = group.getByLabel("自动化统计时区");
  await expect(input).toBeVisible();
  await expect(page.getByLabel("系统语言")).toHaveCount(0);
  await expect(group.getByText("重启后生效", { exact: true })).toHaveCount(0);

  const before = await activeSettings(request);
  expect(before.sections.Localization).not.toHaveProperty("locale");
  expect(before.sections.Localization.timezone).toMatchObject({
    boundary: "hot_consumed",
  });
  const original = before.sections.Localization.timezone.value;
  const next = original === "Asia/Shanghai" ? "UTC" : "Asia/Shanghai";
  await input.fill("Moon/Base");
  await group.getByRole("button", { name: "应用更改" }).click();
  await expect(group.getByText(/请填写可识别的 IANA 时区/)).toBeVisible();
  expect((await activeSettings(request)).revisionId).toBe(before.revisionId);

  await input.fill(next);
  await group.getByRole("button", { name: "应用更改" }).click();
  await expect(page.getByText("更改已应用", { exact: true })).toBeVisible();
  await expect(input).toHaveValue(next);
  const metrics = await request.get("/api/operations/automation/metrics", {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  expect(metrics.ok()).toBe(true);
  expect(await metrics.json()).toMatchObject({
    timezone: next,
    windows: {
      current: {
        startLocal: expect.stringMatching(
          next === "UTC" ? /\+00:00$/ : /\+08:00$/,
        ),
      },
    },
  });
});

test("Settings publishes the notification poll interval and reads it back", async ({
  page,
  request,
}) => {
  const publishes = recordPublishes(page);
  await connectOn(page, "/configuration");
  await openSection(page, "常规设置");
  await page.getByRole("button", { name: "通知运行", exact: true }).click();
  const poll = page.getByLabel("通知轮询间隔");
  const before = await activeSettings(request);
  const current = Number(
    before.sections.Notifications[NOTIFICATION_POLL_PATH].value,
  );
  const next = current === 2 ? 3 : 2;
  await expect(poll).toHaveValue(String(current));
  await poll.fill(String(next));
  await page.getByRole("button", { name: "应用更改" }).click();
  await expect(page.getByText("更改已应用", { exact: true })).toBeVisible();
  expect(publishes).toEqual([
    expect.objectContaining({
      expectedActiveRevisionId: before.revisionId,
      expectedActiveVersion: before.revisionVersion,
      expectedActiveDigest: before.revisionDigest,
      edits: [{ fieldPath: NOTIFICATION_POLL_PATH, value: next }],
    }),
  ]);
  const after = await activeSettings(request);
  expect(after.revisionId).not.toBe(before.revisionId);
  expect(after.sections.Notifications[NOTIFICATION_POLL_PATH].value).toBe(next);
  await expect(poll).toHaveValue(String(next));
});

test("desktop Settings applies the log retention directly and reads the exact Active back", async ({
  page,
  request,
}) => {
  const publishes = recordPublishes(page);
  await openLogging(page);
  const before = await activeSettings(request);
  const current = retentionOf(before);
  const next = nextRetention(current);
  const retention = page.getByLabel("日志保留天数");
  const activeJson = page.getByLabel("系统配置 JSON", { exact: true });

  await expect(retention).toHaveValue(String(current));
  // The retired draft lifecycle has no remaining button or always-visible JSON
  // panel on this page.
  await expect(page.getByRole("button", { name: /草稿/ })).toHaveCount(0);
  await expect(activeJson).toHaveCount(0);

  await applyLogRetention(page, next);
  await expect.poll(() => publishes.length).toBe(1);
  expect(publishes[0]).toMatchObject({
    expectedActiveRevisionId: before.revisionId,
    expectedActiveVersion: before.revisionVersion,
    expectedActiveDigest: before.revisionDigest,
    edits: [{ fieldPath: RETENTION_PATH, value: next }],
  });
  expect(typeof publishes[0].submissionId).toBe("string");

  const after = await activeSettings(request);
  expect(after.revisionId).not.toBe(before.revisionId);
  expect(after.revisionVersion).toBe(before.revisionVersion + 1);
  expect(retentionOf(after)).toBe(next);
  await expect(retention).toHaveValue(String(next));
  await expectActiveSequence(page, after.revisionVersion);

  // The on-page preview is the system-settings projection only: rule families
  // and their objects never appear in Settings, and the complete package is a
  // download rather than expanding page text.
  await openSection(page, "配置工具");
  await expect(
    page.getByRole("heading", { name: "整理规则就绪状态" }),
  ).toHaveCount(0);
  await expect(page.getByRole("link", { name: /整理规则/ })).toHaveCount(0);
  await page.getByRole("button", { name: "配置 JSON", exact: true }).click();
  await expect(activeJson).toHaveValue(
    new RegExp(`"operationalLogging\\.retentionDays"\\s*:\\s*${next}`),
  );
  await expect(activeJson).not.toHaveValue(
    /recognitionConfigurations|namingPolicies/,
  );
  await page.getByRole("button", { name: "收起配置内容" }).click();
  await expect(activeJson).toHaveCount(0);
});

test("规则入口退役：Settings content area has no rule link, object, readiness or gap", async ({
  page,
  request,
}) => {
  // The fixture Active carries real rules, so an empty Settings area is not an
  // artifact of an empty configuration.
  const inventory = await request.get(
    "/api/operations/rules/recognition-configurations",
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(inventory.ok()).toBe(true);
  const indexed = (await inventory.json()) as { items: { id: string }[] };
  expect(indexed.items.length).toBeGreaterThan(0);

  for (const size of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await connectOn(page, "/configuration?panel=tools");
    await expect(
      page.getByRole("heading", { name: "系统设置", exact: true }),
    ).toBeVisible();
    const importPanel = page.getByRole("region", { name: "导入配置" });
    await expect(
      importPanel.getByRole("button", { name: "选择 JSON 文件" }),
    ).toBeVisible();
    await expect(
      importPanel.getByRole("button", { name: "核对并应用" }),
    ).toBeDisabled();
    await expect(page.getByText("诊断", { exact: true })).toHaveCount(0);
    // No rule-family navigation, object row, readiness count or gap is part of
    // the Settings content area.
    await expect(
      page.getByRole("heading", { name: "整理规则就绪状态" }),
    ).toHaveCount(0);
    await expect(page.getByRole("link", { name: /查看识别规则/ })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("link", { name: "打开整理规则工作区" }),
    ).toHaveCount(0);
    await expect(page.getByText(/部分规则族尚未就绪/)).toHaveCount(0);
    for (const item of indexed.items) {
      await expect(
        page.getByText(`ID ${item.id}`, { exact: true }),
      ).toHaveCount(0);
    }
    // The shared sidebar still opens Rules directly; narrow viewports use the
    // same shell menu control the other journeys use.
    const rulesLink = page.getByRole("link", {
      name: "Organizing rules",
      exact: true,
    });
    if (!(await rulesLink.isVisible())) {
      await page.getByRole("button", { name: "打开菜单", exact: true }).click();
    }
    await expect(rulesLink).toHaveAttribute("href", "/rules");
    await rulesLink.click();
    await expect(
      page.getByRole("navigation", { name: "规则分类" }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("list", { name: "识别配置清单" })
        .getByRole("listitem")
        .first(),
    ).toBeVisible();
  }
});

test("配置包往返：download the complete package, import it again and read the rules back", async ({
  page,
  request,
}) => {
  const exported = await request.get(
    "/api/configuration/packages/export/configuration",
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(exported.ok()).toBe(true);
  const exportedText = await exported.text();
  const packageDocument = JSON.parse(exportedText) as Record<string, unknown>;
  const published = (
    packageDocument.payload as { document: Record<string, unknown> }
  ).document;
  const recognitionConfigurations = published.recognitionConfigurations as {
    id: string;
    name: string;
  }[];
  const expectIdentity = recognitionConfigurations.find(
    (item) => item.id === "C",
  );

  // The page downloads its own package: it is not expanded as page text.
  await connectOn(page, "/configuration?panel=tools");
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "下载完整配置包" }).click();
  const download = await downloadPromise;
  const downloadedText = await readFile((await download.path())!, "utf8");
  expect(downloadedText).toMatch(/"intervalSeconds"\s*:\s*3600\.0/);
  expect(download.suggestedFilename()).toMatch(
    /^mediaflow-configuration-.*\.json$/,
  );
  await expect(page.getByLabel("脱敏配置包")).toHaveCount(0);
  await expect(page.getByText(/recognitionConfigurations/)).toHaveCount(0);

  // The complete package still round-trips through the real import action.
  const importPanel = page.getByRole("region", { name: "导入配置" });
  await importPanel
    .getByRole("button", { name: "脱敏配置包", exact: true })
    .click();
  const chooser = page.waitForEvent("filechooser");
  await importPanel.getByRole("button", { name: "选择 JSON 文件" }).click();
  await (
    await chooser
  ).setFiles({
    name: download.suggestedFilename(),
    mimeType: "application/json",
    buffer: Buffer.from(downloadedText),
  });
  await expect(
    importPanel.getByText(download.suggestedFilename()),
  ).toBeVisible();
  const importedResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/configuration/packages",
  );
  await importPanel.getByRole("button", { name: "核对并应用" }).click();
  expect((await importedResponse).status()).toBe(200);
  await expect(page.getByText(/脱敏配置包已导入并发布/).first()).toBeVisible({
    timeout: 20_000,
  });

  // The same object, condition and reference come back from the Rules surface.
  // The publication itself replaced Active, so this journey addresses Rules
  // directly instead of consuming the Settings unsaved-input decision.
  await page.goto("/rules");
  await expect(
    page.getByRole("button", { name: `查看 ${expectIdentity?.name} · C` }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: `查看 ${expectIdentity?.name} · C` })
    .click();
  const card = page.getByRole("dialog", { name: "查看识别配置" });
  await expect(card.getByLabel("ID", { exact: true })).toHaveValue("C");
  await expect(card.getByLabel("命名规则")).toHaveAttribute(
    "data-object-identity",
    "A",
  );
  await expect(card.getByLabel("分类规则")).toHaveAttribute(
    "data-object-identity",
    "A",
  );
  await card.getByText("条件组 1").click();
  await expect(card.getByLabel("值", { exact: true }).nth(1)).toHaveValue(
    "/C/",
  );
});

test("390px Settings applies the same direct publication and stays readable", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLogging(page);
  const before = await activeSettings(request);
  const next = nextRetention(retentionOf(before));

  await applyLogRetention(page, next);

  const after = await activeSettings(request);
  expect(retentionOf(after)).toBe(next);
  expect(after.revisionVersion).toBe(before.revisionVersion + 1);
  await expect(page.getByLabel("日志保留天数")).toHaveValue(String(next));
  await expectActiveSequence(page, after.revisionVersion);
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});

test("the path group keeps only the history field editable and preserves Active after refusal", async ({
  page,
  request,
}, testInfo) => {
  const publishes = recordPublishes(page);
  await connectOn(page, "/configuration");
  await expect(
    page.getByRole("heading", { name: "系统设置", exact: true }),
  ).toBeVisible();
  await openSection(page, "常规设置");
  const before = await activeSettings(request);
  const originalPath = String(before.sections.Database.historyPath.value);

  await page.getByRole("button", { name: "路径", exact: true }).click();
  const historyPath = page.getByLabel("历史记录文件路径");
  await expect(historyPath).toHaveValue(originalPath);
  for (const label of ["缓存目录", "日志目录", "导出目录"]) {
    await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
  }
  expect(Object.keys(before.sections.Database).sort()).toEqual([
    "historyPath",
    "persistence.databasePath",
  ]);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(historyPath).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
    await page.screenshot({ path: testInfo.outputPath(`paths-${width}.png`) });
  }
  await historyPath.fill(".");
  await page.getByRole("button", { name: "应用更改" }).click();

  await expect(page.getByText("设置未保存", { exact: true })).toBeVisible();
  await expect(
    page.getByText("请填写不越出部署范围的安全相对路径。"),
  ).toBeVisible();
  await expect(historyPath).toHaveValue(".");
  await expectActiveSequence(page, before.revisionVersion);
  expect(publishes).toHaveLength(1);

  const after = await activeSettings(request);
  expect(after.revisionId).toBe(before.revisionId);
  expect(after.sections.Database.historyPath.value).toBe(originalPath);

  // Discarding the refused group proves the field still carries the exact
  // published Active value; the refusal never replaced it with the failed input.
  await page.getByRole("button", { name: "放弃本组修改" }).click();
  await expect(historyPath).toHaveValue(originalPath);
});

test("an import with a retired path is refused and a corrected file can publish", async ({
  page,
  request,
}) => {
  const before = await activeSettings(request);
  const document = await activeDocument(request, before.revisionId);
  await connectOn(page, "/configuration");
  await openSection(page, "配置工具");
  const panel = page.getByRole("region", { name: "导入配置" });
  const input = panel.getByLabel("导入完整配置 JSON");
  const apply = panel.getByRole("button", { name: "核对并应用" });

  await selectConfigurationFile(
    input,
    JSON.stringify({ ...document, cachePath: "unused" }),
  );
  await apply.click();
  await expect(
    panel
      .getByRole("alert")
      .filter({ hasText: "配置不再支持 cachePath、logPath 和 exportPath" }),
  ).toContainText("请移除这些字段后重新选择并应用");
  await expect(
    panel.getByText("configuration.json", { exact: true }),
  ).toBeVisible();
  expect((await activeSettings(request)).revisionId).toBe(before.revisionId);

  await selectConfigurationFile(
    input,
    JSON.stringify(document),
    "corrected.json",
  );
  await apply.click();
  await expect(page.getByText("完整配置已发布", { exact: true })).toBeVisible();
  const after = await activeSettings(request);
  expect(after.revisionVersion).toBe(before.revisionVersion + 1);
  expect(after.sections.Database).toEqual(before.sections.Database);
});

test("two sessions on one Active baseline publish once and keep the loser's input", async ({
  page,
  request,
}) => {
  const firstPublishes = recordPublishes(page);
  await openLogging(page);
  const before = await activeSettings(request);
  const baseline = retentionOf(before);
  const firstNext = nextRetention(baseline);
  const secondNext = nextRetention(firstNext);
  await page.getByLabel("日志保留天数").fill(String(firstNext));

  const second = await page.context().newPage();
  const secondPublishes = recordPublishes(second);
  await openLogging(second);
  await second.getByLabel("日志保留天数").fill(String(secondNext));

  await page.getByRole("button", { name: "应用更改" }).click();
  await expect(page.getByText("更改已应用", { exact: true })).toBeVisible();
  const afterFirst = await activeSettings(request);
  expect(retentionOf(afterFirst)).toBe(firstNext);
  expect(afterFirst.revisionVersion).toBe(before.revisionVersion + 1);
  expect(firstPublishes).toHaveLength(1);

  // The second form is still bound to the baseline it read. Its explicit
  // Apply is refused with zero publication, then the form follows the new
  // Active while preserving its typed value and edit baseline.
  await second.getByRole("button", { name: "应用更改" }).click();
  await expect(second.getByText("设置未保存", { exact: true })).toBeVisible();
  await expect(
    second.getByText(
      new RegExp(
        `另一会话已发布新的生效配置（序号 ${afterFirst.revisionVersion}）`,
      ),
    ),
  ).toBeVisible();
  await expect(second.getByLabel("日志保留天数")).toHaveValue(
    String(secondNext),
  );
  await expect(second.getByText(/其他会话已修改此字段/)).toBeVisible();
  await expect(
    second.getByText(new RegExp(`当前生效值为 ${firstNext}`)),
  ).toBeVisible();
  await expectActiveSequence(second, afterFirst.revisionVersion);
  expect(secondPublishes).toHaveLength(1);

  const afterConflict = await activeSettings(request);
  expect(afterConflict.revisionId).toBe(afterFirst.revisionId);
  expect(retentionOf(afterConflict)).toBe(firstNext);
  // The retained input stays an explicit pending change; it is never
  // republished automatically on conflict recovery.
  await expect(second.getByRole("button", { name: "应用更改" })).toBeEnabled();
  await second.close();
});

test("a lost apply answer is verified automatically after reconnect without replay", async ({
  page,
  request,
}) => {
  const publishes = recordPublishes(page);
  await openLogging(page);
  const before = await activeSettings(request);
  const next = nextRetention(retentionOf(before));
  await page.getByLabel("日志保留天数").fill(String(next));

  let writes = 0;
  let committedRevisionId: string | null = null;
  await page.route("**/api/system/settings", async (route) => {
    if (route.request().method() !== "PUT") {
      await route.continue();
      return;
    }
    writes += 1;
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    const body = (await response.json()) as { revisionId?: string };
    committedRevisionId = body.revisionId ?? null;
    // The real backend committed; only the browser answer is lost.
    await route.abort();
  });
  let reconciliations = 0;
  await page.route("**/api/system/settings/reconcile?**", async (route) => {
    reconciliations += 1;
    await route.abort();
  });

  await page.getByRole("button", { name: "应用更改" }).click();
  await expect(
    page.getByText("操作结果待核实", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText(
      "无法完成只读核实；写入保持阻止。请确认服务可用后再次核实，系统不会自动重发发布请求。",
    ),
  ).toBeVisible();
  expect(writes).toBe(1);
  expect(reconciliations).toBeGreaterThanOrEqual(1);

  // The connection returns: the same retained request identity is verified
  // read-only instead of replaying the publication.
  await page.unroute("**/api/system/settings/reconcile?**");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));

  await expect(page.getByText("本次应用已发布", { exact: true })).toBeVisible();
  await expect(page.getByText("本次应用结果", { exact: true })).toBeVisible();
  await expect(
    page.getByText(/已通过同一请求身份的持久证据确认：本次发布是当前生效值/),
  ).toBeVisible();
  await expect(page.getByText(/的结果：是当前生效值/)).toBeVisible();

  const after = await activeSettings(request);
  expect(after.revisionId).toBe(committedRevisionId);
  expect(after.revisionVersion).toBe(before.revisionVersion + 1);
  expect(retentionOf(after)).toBe(next);
  expect(writes).toBe(1);
  expect(publishes).toHaveLength(1);
  await expectActiveSequence(page, after.revisionVersion);
  await expect(page.getByLabel("日志保留天数")).toHaveValue(String(next));
});

test("390px touch Settings keeps the token card in view and revokes from the scrolled list", async ({
  browser,
  request,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  try {
    const page = await context.newPage();
    await connectOn(page, "/configuration");
    await openSection(page, "API 令牌");
    const panel = page.getByRole("region", { name: "API 令牌" });
    await expect(panel).toBeVisible();
    await expect(
      panel.getByText("尚未签发 API 令牌。", { exact: true }),
    ).toBeVisible();
    await expect(panel.getByLabel("权限")).toHaveValue("read_only");
    await expect(panel.getByLabel("有效期（天）")).toHaveValue("90");

    await panel.getByLabel("令牌名称").fill("narrow-monitor");
    await panel.getByRole("button", { name: "签发令牌" }).tap();
    await expect(panel.getByText("令牌已签发", { exact: true })).toBeVisible();
    const plaintext = (await panel.getByLabel("新令牌明文").innerText()).trim();
    expect(plaintext).toContain("mf_");
    const tasks = await request.get("/api/tasks", {
      headers: { Authorization: `Bearer ${plaintext}` },
    });
    expect(tasks.status()).toBe(200);
    await panel.getByRole("button", { name: "我已保存" }).tap();
    await expect(panel.getByLabel("新令牌明文")).toHaveCount(0);

    await panel.getByLabel("权限").selectOption("admin");
    await expect(panel.getByLabel("权限")).toHaveAccessibleDescription(
      "可修改业务配置、确认并执行文件操作、启用定时计划和运行一次。",
    );
    await panel.getByLabel("令牌名称").fill("narrow-manager");
    await panel.getByRole("button", { name: "签发令牌" }).tap();
    await expect(panel.getByText("令牌已签发", { exact: true })).toBeVisible();
    await expect(
      panel
        .getByRole("row", { name: /narrow-manager/ })
        .getByRole("cell", { name: "管理员", exact: true }),
    ).toBeVisible();
    await panel.getByRole("button", { name: "我已保存" }).tap();

    const refreshed = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/tokens" &&
        response.request().method() === "GET" &&
        response.status() === 200,
    );
    await panel.getByRole("button", { name: "刷新列表" }).tap();
    await refreshed;

    const tokenList = panel.getByRole("region", { name: "已签发令牌" });
    const refreshLine = tokenList.locator(".mf-workspace-tab-wait");
    await expect(refreshLine).toHaveCount(0);
    let releaseRefresh!: () => void;
    const heldRefresh = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    await page.route(
      "**/api/auth/tokens",
      async (route) => {
        await heldRefresh;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      const refreshList = tokenList.getByRole("button", { name: "刷新列表" });
      await refreshList.tap();
      await expect(refreshLine).toBeVisible();
      await expect(refreshList).toBeDisabled();
      await expect(
        tokenList.getByRole("row", { name: /narrow-manager/ }),
      ).toBeVisible();
      releaseRefresh();
      await expect(refreshLine).toHaveCount(0);
      await expect(refreshList).toBeEnabled();
    } finally {
      releaseRefresh();
    }

    // The wide table scrolls inside its own container; the settings card and
    // its refresh action stay inside the 390px viewport without page overflow.
    const layout = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.innerWidth + 1);
    const panelBox = await panel.boundingBox();
    expect(panelBox).not.toBeNull();
    expect(panelBox!.x).toBeGreaterThanOrEqual(0);
    expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(
      layout.innerWidth + 1,
    );
    const refresh = panel.getByRole("button", { name: "刷新列表" });
    await refresh.scrollIntoViewIfNeeded();
    await expect(refresh).toBeInViewport();
    const refreshBox = await refresh.boundingBox();
    expect(refreshBox).not.toBeNull();
    expect(refreshBox!.x).toBeGreaterThanOrEqual(0);
    expect(refreshBox!.x + refreshBox!.width).toBeLessThanOrEqual(
      layout.innerWidth + 1,
    );

    const wrap = panel.locator(".mf-settings-token-table-wrap");
    const readRail = () =>
      wrap.evaluate((element) => {
        const cue =
          element.parentElement?.querySelector(":scope > .mf-scroll-cue-x") ??
          null;
        return {
          left: element.scrollLeft,
          max: element.scrollWidth - element.clientWidth,
          scrollbar: getComputedStyle(element).scrollbarWidth,
          available: cue?.getAttribute("data-available") ?? null,
          visible: cue?.getAttribute("data-visible") ?? null,
          cueDisplay: cue === null ? null : getComputedStyle(cue).display,
          rootOverflow:
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        };
      });
    const moveRail = async (delta: number) => {
      await wrap.scrollIntoViewIfNeeded();
      const box = await wrap.boundingBox();
      if (box === null) throw new Error("token table has no visible box");
      await page.mouse.move(
        box.x + box.width / 2,
        box.y + Math.min(30, box.height / 2),
      );
      await page.mouse.wheel(delta, 0);
    };

    const initial = await readRail();
    expect(initial.max).toBeGreaterThan(0);
    expect(initial.scrollbar).toBe("none");
    expect(initial.available).toBe("true");
    expect(initial.visible).toBe("true");
    expect(initial.rootOverflow).toBeLessThanOrEqual(1);
    await moveRail(170);
    await expect.poll(async () => (await readRail()).left).toBeGreaterThan(0);
    expect((await readRail()).visible).toBe("true");
    await expect
      .poll(async () => (await readRail()).visible, { timeout: 4_000 })
      .toBe("false");
    expect((await readRail()).rootOverflow).toBeLessThanOrEqual(1);
    expect(await wrap.locator("xpath=..").textContent()).not.toContain(
      "横滑查看",
    );

    // The second theme is reached through the real appearance section, then a
    // fresh Settings mount proves the same first-use, moving and settled rail.
    await openSection(page, "外观设置");
    await page.getByRole("radio", { name: /通透浅色/ }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.dataset["appearanceScheme"],
        ),
      )
      .toBe("light");
    await page.goto("/configuration?panel=tokens");
    await submitSignIn(page, accountForToken(ADMIN_TOKEN));
    await expect(panel).toBeVisible();
    await expect(
      panel.getByRole("row", { name: /narrow-monitor/ }),
    ).toBeVisible();

    const lightInitial = await readRail();
    expect(lightInitial.max).toBeGreaterThan(0);
    expect(lightInitial.scrollbar).toBe("none");
    expect(lightInitial.available).toBe("true");
    expect(lightInitial.visible).toBe("true");
    await moveRail(170);
    await expect.poll(async () => (await readRail()).left).toBeGreaterThan(0);
    expect((await readRail()).visible).toBe("true");
    await expect
      .poll(async () => (await readRail()).visible, { timeout: 4_000 })
      .toBe("false");
    for (let step = 0; step < 8; step += 1) {
      const position = await readRail();
      if (position.left >= position.max - 2) break;
      await moveRail(800);
      await page.waitForTimeout(80);
    }
    const atEnd = await readRail();
    expect(atEnd.left).toBeGreaterThanOrEqual(atEnd.max - 2);
    expect(atEnd.rootOverflow).toBeLessThanOrEqual(1);
    await expect
      .poll(async () => (await readRail()).visible, { timeout: 4_000 })
      .toBe("false");
    expect(await wrap.locator("xpath=..").textContent()).not.toContain(
      "横滑查看",
    );

    // Forced colours use the system scrollbar instead of the drawn rail.
    await page.emulateMedia({ forcedColors: "active" });
    const forced = await readRail();
    expect(forced.scrollbar).toBe("auto");
    expect(forced.cueDisplay).toBe("none");
    await page.emulateMedia({ forcedColors: "none" });

    const revokes: string[] = [];
    page.on("request", (requestEvent) => {
      const url = new URL(requestEvent.url());
      if (
        requestEvent.method() === "POST" &&
        url.pathname.startsWith("/api/auth/tokens/") &&
        url.pathname.endsWith("/revoke")
      ) {
        revokes.push(url.pathname);
      }
    });
    const row = panel.getByRole("row", { name: /narrow-monitor/ });
    await expect(row).toBeVisible();
    const revoke = panel.getByRole("button", {
      name: "吊销令牌 narrow-monitor",
    });
    // The table's horizontal scroll leaves the right-hand action below the
    // tall list; a real touch operator scrolls the page down to reach it.
    await revoke.scrollIntoViewIfNeeded();
    await expect(revoke).toBeInViewport();
    const card = page.getByRole("alertdialog", { name: "吊销 API 令牌" });
    await revoke.tap();
    await expect(card.getByText("narrow-monitor · 只读")).toBeVisible();
    await expect(card.getByRole("button", { name: "取消" })).toBeFocused();
    await card.getByRole("button", { name: "取消" }).tap();
    await expect(card).toHaveCount(0);
    await expect(revoke).toBeFocused();
    expect(revokes).toHaveLength(0);
    await revoke.tap();
    const confirm = card.getByRole("button", {
      name: "确认吊销 narrow-monitor",
    });
    await expect(confirm).toBeInViewport();
    await confirm.tap();
    await expect(card).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "刷新列表" })).toBeFocused();
    const revokeToast = panel.locator(
      ".mf-automation-success-feedback.is-save",
    );
    await expect(
      revokeToast.getByText("已吊销 narrow-monitor", { exact: true }),
    ).toBeVisible();
    await expect(revokeToast).toHaveCSS("position", "fixed");
    await expect(panel.locator(".mf-status-success")).toHaveCount(0);
    expect(revokes).toHaveLength(1);
    await expect(row.getByLabel("令牌状态 已吊销")).toBeVisible();
    await expect(revokeToast).toHaveCount(0, { timeout: 6_000 });
    await expect(row.getByLabel("令牌状态 已吊销")).toBeVisible();
    const revoked = await request.get("/api/tasks", {
      headers: { Authorization: `Bearer ${plaintext}` },
    });
    expect(revoked.status()).toBe(401);
  } finally {
    await context.close();
  }
});

test("desktop Settings issues scoped tokens, reconciles a lost answer and revokes them", async ({
  page,
  request,
}) => {
  await connectOn(page, "/configuration");
  await openSection(page, "API 令牌");
  const panel = page.getByRole("region", { name: "API 令牌" });
  await expect(panel).toBeVisible();
  await expect(panel.getByLabel("权限")).toHaveValue("read_only");
  await expect(panel.getByLabel("有效期（天）")).toHaveValue("90");

  await panel.getByLabel("令牌名称").fill("browser-monitor");
  await panel.getByRole("button", { name: "签发令牌" }).click();
  const toast = panel.locator(".mf-automation-success-feedback.is-save");
  await expect(toast.getByText("令牌已签发", { exact: true })).toBeVisible();
  await expect(toast).toHaveCSS("position", "fixed");
  await expect(panel.locator(".mf-status-success")).toHaveCount(0);
  const monitorPlaintext = (
    await panel.getByLabel("新令牌明文").innerText()
  ).trim();
  expect(monitorPlaintext).toContain("mf_");
  const monitorTasks = await request.get("/api/tasks", {
    headers: { Authorization: `Bearer ${monitorPlaintext}` },
  });
  expect(monitorTasks.status()).toBe(200);
  const monitorAudit = await request.get("/api/security-audit", {
    headers: { Authorization: `Bearer ${monitorPlaintext}` },
  });
  expect(monitorAudit.status()).toBe(403);
  const monitorRow = panel.getByRole("row", { name: /browser-monitor/ });
  await expect(
    monitorRow.getByRole("cell", { name: "只读", exact: true }),
  ).toBeVisible();
  await expect(toast).toHaveCount(0, { timeout: 6_000 });
  await expect(panel.getByLabel("新令牌明文")).toBeVisible();
  await panel.getByRole("button", { name: "我已保存" }).click();
  await expect(panel.getByLabel("新令牌明文")).toHaveCount(0);

  // The real administrator-token issuance commits, then the browser loses the
  // response.  The page must refresh the durable list instead of replaying the
  // command, and the operator identifies the record by name before revoking it.
  let lostToken: string | null = null;
  let lostIssues = 0;
  await page.route("**/api/auth/tokens", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    const answer = await route.fetch();
    expect(answer.status()).toBe(201);
    const body = (await answer.json()) as { token?: string };
    lostToken = body.token ?? null;
    lostIssues += 1;
    await route.abort();
  });
  await panel.getByLabel("令牌名称").fill("browser-manager");
  await panel.getByLabel("权限").selectOption("admin");
  await panel.getByLabel("有效期（天）").fill("30");
  await expect(panel.getByLabel("权限")).toHaveAccessibleDescription(
    "可修改业务配置、确认并执行文件操作、启用定时计划和运行一次。",
  );
  await panel.getByRole("button", { name: "签发令牌" }).click();
  await expect(
    panel.getByText("签发结果待核实", { exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByText("browser-manager", { exact: true }),
  ).toBeVisible();
  await expect(panel.getByLabel("令牌名称")).toHaveValue("browser-manager");
  await expect(panel.getByLabel("权限")).toHaveValue("admin");
  await expect(panel.getByLabel("有效期（天）")).toHaveValue("30");
  const adminRow = panel.getByRole("row", { name: /browser-manager/ });
  await expect(adminRow).toHaveCount(1);
  await expect(
    adminRow.getByRole("cell", { name: "管理员", exact: true }),
  ).toBeVisible();
  await expect(adminRow).not.toContainText("manage_configuration");
  await expect(panel.getByLabel("新令牌明文")).toHaveCount(0);
  expect(lostIssues).toBe(1);
  expect(lostToken).not.toBeNull();
  const adminPlaintext = lostToken as unknown as string;
  await page.unroute("**/api/auth/tokens");

  const adminAudit = await request.get("/api/security-audit", {
    headers: { Authorization: `Bearer ${adminPlaintext}` },
  });
  expect(adminAudit.status()).toBe(200);
  const list = await page.request.get("/api/auth/tokens");
  expect(list.status()).toBe(200);
  const listDocument = await list.text();
  expect(listDocument).not.toContain(monitorPlaintext);
  expect(listDocument).not.toContain(adminPlaintext);
  const storage = await page.evaluate(() =>
    JSON.stringify({
      local: { ...window.localStorage },
      session: { ...window.sessionStorage },
    }),
  );
  expect(storage).not.toContain(monitorPlaintext);
  expect(storage).not.toContain(adminPlaintext);

  let revokes = 0;
  await page.route("**/api/auth/tokens/*/revoke", async (route) => {
    revokes += 1;
    const answer = await route.fetch();
    expect(answer.status()).toBe(200);
    await route.abort();
  });
  await panel.getByRole("button", { name: "吊销令牌 browser-manager" }).click();
  await page
    .getByRole("alertdialog", { name: "吊销 API 令牌" })
    .getByRole("button", { name: "确认吊销 browser-manager" })
    .click();
  await expect(
    panel.getByText("吊销结果待核实", { exact: true }),
  ).toBeVisible();
  await expect(adminRow.getByLabel("令牌状态 已吊销")).toBeVisible();
  expect(revokes).toBe(1);
  await page.unroute("**/api/auth/tokens/*/revoke");
  const revoked = await request.get("/api/tasks", {
    headers: { Authorization: `Bearer ${adminPlaintext}` },
  });
  expect(revoked.status()).toBe(401);
  await expect(
    page.getByRole("button", { name: "API 令牌", exact: true }),
  ).toHaveAttribute("aria-current", "page");
});

test("a lost issuance with a failed list reread stays pending until the operator rereads and revokes", async ({
  page,
  request,
}) => {
  await connectOn(page, "/configuration");
  await openSection(page, "API 令牌");
  const panel = page.getByRole("region", { name: "API 令牌" });
  await expect(panel).toBeVisible();

  const issueRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "POST" && url.pathname === "/api/auth/tokens") {
      issueRequests.push(request.postData() ?? "");
    }
  });
  let lostToken: string | null = null;
  let loseNextIssue = true;
  let failNextList = false;
  await page.route("**/api/auth/tokens", async (route) => {
    if (route.request().method() === "POST") {
      if (!loseNextIssue) {
        await route.continue();
        return;
      }
      loseNextIssue = false;
      const answer = await route.fetch();
      expect(answer.status()).toBe(201);
      const body = (await answer.json()) as { token?: string };
      lostToken = body.token ?? null;
      failNextList = true;
      await route.abort();
      return;
    }
    if (failNextList) {
      failNextList = false;
      await route.abort();
      return;
    }
    await route.continue();
  });

  await panel.getByLabel("令牌名称").fill("browser-lost-monitor");
  await panel.getByRole("button", { name: "签发令牌" }).click();
  await expect(
    panel.getByText("签发结果待核实", { exact: true }),
  ).toBeVisible();
  await expect(panel.getByText(/核对仍未完成/)).toBeVisible();
  await expect(panel.getByText(/列表已重新读取/)).toHaveCount(0);
  expect(issueRequests).toHaveLength(1);
  expect(lostToken).not.toBeNull();
  await expect(
    panel.getByText("API 令牌读取失败", { exact: true }),
  ).toBeVisible();

  // Recovery rereads only the durable list. The original issuance is never
  // replayed, and the operator locates the record by name and issue time.
  await panel.getByRole("button", { name: "重新读取" }).click();
  const lostRow = panel.getByRole("row", { name: /browser-lost-monitor/ });
  await expect(lostRow).toBeVisible();
  await expect(lostRow.getByLabel("令牌状态 有效")).toBeVisible();
  await expect(panel.getByText(/核对仍未完成/)).toHaveCount(0);
  await expect(
    panel.getByText(/列表已重新读取。请按名称和签发时间找到对应记录/),
  ).toBeVisible();
  expect(issueRequests).toHaveLength(1);

  await panel
    .getByRole("button", { name: "吊销令牌 browser-lost-monitor" })
    .click();
  await page
    .getByRole("alertdialog", { name: "吊销 API 令牌" })
    .getByRole("button", { name: "确认吊销 browser-lost-monitor" })
    .click();
  await expect(
    panel.getByText("已吊销 browser-lost-monitor", { exact: true }),
  ).toBeVisible();
  const oldToken = await request.get("/api/tasks", {
    headers: { Authorization: `Bearer ${lostToken}` },
  });
  expect(oldToken.status()).toBe(401);

  // The replacement is a separate administrator click, not an automatic
  // retry of the issuance whose answer was lost.
  await panel.getByLabel("令牌名称").fill("browser-lost-monitor-replacement");
  await panel.getByRole("button", { name: "签发令牌" }).click();
  await expect(panel.getByText("令牌已签发", { exact: true })).toBeVisible();
  expect(issueRequests).toHaveLength(2);
  const replacement = (await panel.getByLabel("新令牌明文").innerText()).trim();
  const replacementTasks = await request.get("/api/tasks", {
    headers: { Authorization: `Bearer ${replacement}` },
  });
  expect(replacementTasks.status()).toBe(200);
  await page.unroute("**/api/auth/tokens");
});

test("a proxy timeout on a committed issuance stays pending and the operator revokes it from the list", async ({
  page,
  request,
}) => {
  await connectOn(page, "/configuration");
  await openSection(page, "API 令牌");
  const panel = page.getByRole("region", { name: "API 令牌" });
  await expect(panel).toBeVisible();

  const issueRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "POST" && url.pathname === "/api/auth/tokens") {
      issueRequests.push(request.postData() ?? "");
    }
  });
  let committedToken: string | null = null;
  let proxyTimeouts = 0;
  await page.route("**/api/auth/tokens", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    // The real backend commits the token, then the HTTPS reverse proxy gives
    // up and answers 504. The browser never sees the 201 or its plaintext.
    const answer = await route.fetch();
    expect(answer.status()).toBe(201);
    const body = (await answer.json()) as { token?: string };
    committedToken = body.token ?? null;
    proxyTimeouts += 1;
    await route.fulfill({
      status: 504,
      contentType: "text/html",
      body: "<html><body>Gateway Timeout</body></html>",
    });
  });

  await panel.getByLabel("令牌名称").fill("browser-proxy-timeout");
  await panel.getByRole("button", { name: "签发令牌" }).click();
  await expect(
    panel.getByText("签发结果待核实", { exact: true }),
  ).toBeVisible();
  await expect(panel.getByText(/列表已按最新持久状态重新读取/)).toBeVisible();
  const row = panel.getByRole("row", { name: /browser-proxy-timeout/ });
  await expect(row).toBeVisible();
  await expect(row.getByLabel("令牌状态 有效")).toBeVisible();
  await expect(panel.getByLabel("新令牌明文")).toHaveCount(0);
  expect(issueRequests).toHaveLength(1);
  expect(proxyTimeouts).toBe(1);
  expect(committedToken).not.toBeNull();
  await page.unroute("**/api/auth/tokens");

  // The plaintext was never delivered to the browser, so the operator revokes
  // the recorded token from the durable list and the credential stops working.
  await panel
    .getByRole("button", { name: "吊销令牌 browser-proxy-timeout" })
    .click();
  await page
    .getByRole("alertdialog", { name: "吊销 API 令牌" })
    .getByRole("button", { name: "确认吊销 browser-proxy-timeout" })
    .click();
  await expect(
    panel.getByText("已吊销 browser-proxy-timeout", { exact: true }),
  ).toBeVisible();
  await expect(row.getByLabel("令牌状态 已吊销")).toBeVisible();
  const revoked = await request.get("/api/tasks", {
    headers: { Authorization: `Bearer ${committedToken as unknown as string}` },
  });
  expect(revoked.status()).toBe(401);
  expect(issueRequests).toHaveLength(1);
});

test("a rejected token list after a real password change signs the old page out and returns to Settings", async ({
  browser,
  page,
}) => {
  const newPassword = "e2e-password-changed";
  await connectOn(page, "/configuration");
  await openSection(page, "API 令牌");
  const panel = page.getByRole("region", { name: "API 令牌" });
  await expect(panel).toBeVisible();

  await panel.getByLabel("令牌名称").fill("browser-session-token");
  await panel.getByRole("button", { name: "签发令牌" }).click();
  await expect(panel.getByText("令牌已签发", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "我已保存" }).click();
  await expect(
    panel.getByRole("row", { name: /browser-session-token/ }),
  ).toBeVisible();

  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  let passwordChanged = false;
  try {
    await connectOn(other, "/configuration");
    await other.getByRole("button", { name: "账号菜单" }).click();
    await other.getByRole("menuitem", { name: "修改密码" }).click();
    await other.getByLabel("当前密码").fill(E2E_ACCOUNT_PASSWORD);
    await other.getByLabel("新密码", { exact: true }).fill(newPassword);
    await other.getByLabel("确认新密码").fill(newPassword);
    await other.getByRole("button", { name: "保存新密码" }).click();
    await expect(other.getByRole("heading", { name: "登录" })).toBeVisible();
    passwordChanged = true;

    // The other device's real password change revoked this page's server
    // session. The next protected read answers 401 from the real API.
    const rejected = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/tokens" &&
        response.status() === 401,
    );
    await panel.getByRole("button", { name: "刷新列表" }).click();
    expect((await rejected).status()).toBe(401);
    await expect(
      page.getByRole("heading", { name: "Not authorized" }),
    ).toBeVisible();
    await expect(page.getByText("已登录为 admin")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "登录", exact: true }),
    ).toBeVisible();

    const writesBeforeSignIn: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST") writesBeforeSignIn.push(request.url());
    });
    await page.getByRole("link", { name: "Sign in again" }).click();
    await page.getByLabel("账号").fill("admin");
    await page.getByLabel("密码", { exact: true }).fill(newPassword);
    await page.getByRole("button", { name: "登录" }).click();
    await expect(
      page.getByRole("heading", { name: "系统设置", exact: true }),
    ).toBeVisible();
    const restored = page.getByRole("region", { name: "API 令牌" });
    await expect(
      restored.getByRole("row", { name: /browser-session-token/ }),
    ).toBeVisible();
    // Re-entry reread the durable list; the administrator, not the page,
    // decides whether any token write is issued again.
    expect(
      writesBeforeSignIn.filter((url) =>
        new URL(url).pathname.startsWith("/api/auth/tokens"),
      ),
    ).toHaveLength(0);
  } finally {
    if (passwordChanged) {
      // Restore the shared harness credential through the same real,
      // same-origin password-change journey later specs sign in with.
      await other.getByLabel("账号").fill("admin");
      await other.getByLabel("密码", { exact: true }).fill(newPassword);
      await other.getByRole("button", { name: "登录" }).click();
      await expect(
        other.getByRole("button", { name: "账号菜单" }),
      ).toBeVisible();
      await other.getByRole("button", { name: "账号菜单" }).click();
      await other.getByRole("menuitem", { name: "修改密码" }).click();
      await other.getByLabel("当前密码").fill(newPassword);
      await other
        .getByLabel("新密码", { exact: true })
        .fill(E2E_ACCOUNT_PASSWORD);
      await other.getByLabel("确认新密码").fill(E2E_ACCOUNT_PASSWORD);
      await other.getByRole("button", { name: "保存新密码" }).click();
      await expect(other.getByRole("heading", { name: "登录" })).toBeVisible();

      // Confirm the restored credential really signs in before later suites
      // rely on it.
      await other.getByLabel("账号").fill("admin");
      await other
        .getByLabel("密码", { exact: true })
        .fill(E2E_ACCOUNT_PASSWORD);
      await other.getByRole("button", { name: "登录" }).click();
      await expect(
        other.getByRole("button", { name: "账号菜单" }),
      ).toBeVisible();
    }
    await otherContext.close();
  }
});

/* --- Task 60.2: browser-local appearance in System Settings -------------- */

const LOCAL_BACKGROUND_PNG = Buffer.from(
  [
    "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",
  ].join(""),
  "base64",
);

interface AppearanceProbe {
  readonly scheme: string | null;
  readonly scene: string | null;
  readonly wallScene: string | null;
  readonly stored: string | null;
  readonly csp: readonly string[];
}

async function appearanceProbe(page: Page): Promise<AppearanceProbe> {
  return page.evaluate(() => ({
    scheme: document.documentElement.dataset["appearanceScheme"] ?? null,
    scene: document.documentElement.dataset["appearanceScene"] ?? null,
    wallScene:
      document.querySelector(".mf-scene-wall")?.getAttribute("data-scene") ??
      null,
    stored: window.localStorage.getItem("mediaflow.appearance:v1"),
    csp:
      (window as unknown as { __cspViolations?: string[] }).__cspViolations ??
      [],
  }));
}

async function trackBrowserEffects(page: Page): Promise<{
  readonly requests: string[];
  readonly external: string[];
}> {
  const requests: string[] = [];
  const external: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) {
      requests.push(`${request.method()} ${url.pathname}`);
    }
    if (url.host !== new URL(page.url()).host) {
      external.push(request.url());
    }
  });
  return { requests, external };
}

async function openAppearance(page: Page): Promise<void> {
  await page
    .getByRole("navigation", { name: "设置分区" })
    .getByRole("button", { name: "外观设置", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "外观设置", exact: true }),
  ).toBeVisible();
}

async function signOutFromSettings(page: Page): Promise<void> {
  await page.getByRole("button", { name: "账号菜单" }).click();
  await page.getByRole("menuitem", { name: "退出登录" }).click();
  await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
}

test("[Task60.2] desktop Settings applies the appearance from the real entry and reuses it after reload and sign-out", async ({
  page,
  browser,
}) => {
  await page.addInitScript(() => {
    (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
        `${event.violatedDirective} ${event.blockedURI}`,
      );
    });
  });
  const effects = await trackBrowserEffects(page);
  await page.setViewportSize({ width: 1440, height: 960 });
  await connectOn(page, "/configuration?panel=appearance");
  await expect(
    page.getByRole("heading", { name: "系统设置", exact: true }),
  ).toBeVisible();
  await openAppearance(page);

  // The documented default pair is visible and the one shared wall carries it.
  expect(await appearanceProbe(page)).toMatchObject({
    scheme: "dark",
    scene: "snow",
    wallScene: "snow",
  });
  await expect(page.getByRole("radio", { name: /影院深色/ })).toBeChecked();
  await expect(page.getByRole("radio", { name: /雪山星空/ })).toBeChecked();

  // Every appearance action is local: no business request, upload, external
  // visit or CSP violation may be produced.
  effects.requests.length = 0;
  effects.external.length = 0;
  await page.getByRole("radio", { name: /通透浅色/ }).click();
  await page.getByRole("radio", { name: /极光蓝湾/ }).click();
  await expect(page.getByText("通透浅色 · 极光蓝湾")).toBeVisible();
  expect(await appearanceProbe(page)).toMatchObject({
    scheme: "light",
    scene: "aurora",
    wallScene: "aurora",
  });
  expect(JSON.parse((await appearanceProbe(page)).stored ?? "null")).toEqual({
    v: 1,
    scheme: "light",
    scene: "aurora",
    image: null,
  });
  await page.waitForTimeout(400);
  expect(effects.requests).toEqual([]);
  expect(effects.external).toEqual([]);

  // A refresh and a sign-out/sign-in cycle reuse the same browser preference,
  // including on the real root entry.
  await page.reload();
  await expect(
    page.getByRole("region", { name: "外观设置", exact: true }),
  ).toBeVisible();
  expect(await appearanceProbe(page)).toMatchObject({
    scheme: "light",
    scene: "aurora",
    wallScene: "aurora",
  });
  await signOutFromSettings(page);
  await expect(page).toHaveURL(/\/$/);
  expect(await appearanceProbe(page)).toMatchObject({
    scheme: "light",
    scene: "aurora",
    wallScene: "aurora",
  });
  await expect(page.locator(".mf-shell-entry .mf-entry-card")).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator(".mf-scene-wall .mf-scene-image")
        .evaluate((node) => window.getComputedStyle(node).backgroundImage),
    )
    .toContain("/appearance/aurora-bay.svg");
  await page.waitForTimeout(400);
  await page.screenshot({
    path: "test-results/task60.2-entry-light-aurora.png",
  });
  expect((await appearanceProbe(page)).csp).toEqual([]);
  // The unauthenticated appearance deep link was the intended destination, so
  // signing in returns to the same settings section with the same appearance.
  await submitSignIn(page, "admin");
  await expect(
    page.getByRole("region", { name: "外观设置", exact: true }),
  ).toBeVisible();
  expect(await appearanceProbe(page)).toMatchObject({
    scheme: "light",
    scene: "aurora",
    wallScene: "aurora",
  });
  expect((await appearanceProbe(page)).csp).toEqual([]);

  // Another browser context (no stored preference) sees the documented default.
  const other = await browser.newContext();
  try {
    const otherPage = await other.newPage();
    await otherPage.goto(new URL("/", page.url()).toString());
    await expect(
      otherPage.getByRole("heading", { name: "登录" }),
    ).toBeVisible();
    const otherProbe = await otherPage.evaluate(() => ({
      scheme: document.documentElement.dataset["appearanceScheme"] ?? null,
      wallScene:
        document.querySelector(".mf-scene-wall")?.getAttribute("data-scene") ??
        null,
      stored: window.localStorage.getItem("mediaflow.appearance:v1"),
    }));
    expect(otherProbe).toEqual({
      scheme: "dark",
      wallScene: "snow",
      stored: null,
    });
    await otherPage.screenshot({
      path: "test-results/task60.2-entry-default.png",
    });
  } finally {
    await other.close();
  }

  // The production build serves every built-in scene as a same-origin asset.
  const response = await page.request.get(
    new URL("/appearance/aurora-bay.svg", page.url()).toString(),
  );
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("image/svg+xml");
});

test("[Task60.2] the local background lives only in this browser and reset removes it", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
        `${event.violatedDirective} ${event.blockedURI}`,
      );
    });
  });
  const effects = await trackBrowserEffects(page);
  await page.setViewportSize({ width: 1440, height: 960 });
  await connectOn(page, "/configuration?panel=appearance");
  await openAppearance(page);
  const fileInput = page.getByLabel("本地背景图片");
  await page.getByRole("radio", { name: /通透浅色/ }).click();

  effects.requests.length = 0;
  effects.external.length = 0;
  await fileInput.setInputFiles({
    name: "coast.png",
    mimeType: "image/png",
    buffer: LOCAL_BACKGROUND_PNG,
  });
  await expect(page.getByRole("radio", { name: /本地背景/ })).toBeChecked();
  await expect(
    page.getByText("本地背景已保存在当前浏览器，仅在此浏览器生效，不会上传。"),
  ).toBeVisible();
  expect(await appearanceProbe(page)).toMatchObject({
    scene: "local",
    wallScene: "local",
  });
  await expect
    .poll(() =>
      page
        .locator(".mf-scene-wall canvas")
        .evaluate((canvas: HTMLCanvasElement) => canvas.width),
    )
    .toBeGreaterThan(1);
  const storedLocal = JSON.parse(
    (await appearanceProbe(page)).stored ?? "null",
  );
  expect(storedLocal.image.name).toBe("coast.png");
  expect(storedLocal.image.data).toMatch(/^data:image\/jpeg;base64,/);
  await page.waitForTimeout(300);
  expect(effects.requests).toEqual([]);
  expect(effects.external).toEqual([]);

  // A built-in background and the retained local image are one valid stored
  // pair: selecting aurora keeps the image selectable and reload adopts the
  // whole record instead of discarding it and falling back to the defaults.
  await page.getByRole("radio", { name: /极光蓝湾/ }).click();
  await expect(page.getByRole("radio", { name: /极光蓝湾/ })).toBeChecked();
  await expect(page.getByRole("radio", { name: /本地背景/ })).toBeVisible();
  await expect(page.getByText("通透浅色 · 极光蓝湾")).toBeVisible();
  expect(JSON.parse((await appearanceProbe(page)).stored ?? "null")).toEqual({
    v: 1,
    scheme: "light",
    scene: "aurora",
    image: storedLocal.image,
  });
  await page.reload();
  await expect(
    page.getByRole("region", { name: "外观设置", exact: true }),
  ).toBeVisible();
  expect(await appearanceProbe(page)).toMatchObject({
    scheme: "light",
    scene: "aurora",
    wallScene: "aurora",
  });
  await expect(page.getByRole("radio", { name: /极光蓝湾/ })).toBeChecked();
  await expect(page.getByRole("radio", { name: /本地背景/ })).toBeVisible();
  expect(JSON.parse((await appearanceProbe(page)).stored ?? "null")).toEqual({
    v: 1,
    scheme: "light",
    scene: "aurora",
    image: storedLocal.image,
  });

  // The retained image is still selectable after that reload, survives the
  // refresh and the sign-out entry, and reset removes it.
  await page.getByRole("radio", { name: /本地背景/ }).click();
  await expect(page.getByRole("radio", { name: /本地背景/ })).toBeChecked();
  await page.reload();
  await expect(
    page.getByRole("region", { name: "外观设置", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("radio", { name: /本地背景/ })).toBeChecked();
  await expect
    .poll(() =>
      page
        .locator(".mf-scene-wall canvas")
        .evaluate((canvas: HTMLCanvasElement) => canvas.width),
    )
    .toBeGreaterThan(1);
  await signOutFromSettings(page);
  await expect
    .poll(() =>
      page
        .locator(".mf-scene-wall canvas")
        .evaluate((canvas: HTMLCanvasElement) => canvas.width),
    )
    .toBeGreaterThan(1);
  await page.waitForTimeout(400);
  await page.screenshot({
    path: "test-results/task60.2-entry-local-light.png",
  });

  // Cancelling the picker changes nothing; a wrong type, an oversized file and
  // undecodable bytes keep the current appearance and explain the next step.
  await submitSignIn(page, "admin");
  await connectOn(page, "/configuration?panel=appearance");
  await openAppearance(page);
  await fileInput.setInputFiles([]);
  expect(await appearanceProbe(page)).toMatchObject({ scene: "local" });
  await fileInput.setInputFiles({
    name: "scene.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"),
  });
  await expect(page.getByText(/背景未更改。请选择 15 MB 以内的/)).toBeVisible();
  expect(await appearanceProbe(page)).toMatchObject({ scene: "local" });
  await fileInput.setInputFiles({
    name: "huge.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.alloc(15 * 1024 * 1024 + 1),
  });
  await expect(page.getByText(/图片超过 15 MB/)).toBeVisible();
  expect(await appearanceProbe(page)).toMatchObject({ scene: "local" });
  await fileInput.setInputFiles({
    name: "broken.png",
    mimeType: "image/png",
    buffer: Buffer.from("not an image"),
  });
  await expect(page.getByText(/无法读取这张图片/)).toBeVisible();
  expect(await appearanceProbe(page)).toMatchObject({ scene: "local" });

  // Reset restores both defaults and removes the one retained image; a reload
  // proves the removal was persisted rather than only painted.
  await page.getByRole("button", { name: "恢复默认外观" }).click();
  await expect(
    page.getByText("已恢复默认外观，并移除本浏览器保存的本地背景图片。"),
  ).toBeVisible();
  expect(JSON.parse((await appearanceProbe(page)).stored ?? "null")).toEqual({
    v: 1,
    scheme: "dark",
    scene: "snow",
    image: null,
  });
  await page.reload();
  await expect(
    page.getByRole("region", { name: "外观设置", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("radio", { name: /本地背景/ })).toHaveCount(0);
  expect(await appearanceProbe(page)).toMatchObject({
    scheme: "dark",
    scene: "snow",
    wallScene: "snow",
  });
  expect((await appearanceProbe(page)).csp).toEqual([]);
});

test("[Task60.2] the appearance section shows the unsaved-leave decision without writing configuration", async ({
  page,
  request,
}) => {
  const publishes = recordPublishes(page);
  await openLogging(page);
  const before = await activeSettings(request);
  const current = retentionOf(before);
  const typed = nextRetention(current);
  await page.getByLabel("日志保留天数").fill(String(typed));
  await openSection(page, "外观设置");
  await expect(
    page.getByRole("region", { name: "外观设置", exact: true }),
  ).toBeVisible();

  // The real sidebar leaves the settings route; the held navigation renders
  // the shared decision in front of the appearance section instead of keeping
  // a mounted-but-hidden prompt inside the business panels.
  const explore = page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Explore" });
  await explore.click();
  const decision = page.getByRole("dialog", { name: "有未保存修改" });
  await expect(decision).toBeVisible();
  await expect(page).toHaveURL(/\/configuration/);
  await decision.getByRole("button", { name: "继续编辑" }).click();
  await expect(decision).toHaveCount(0);

  // Continuing keeps the exact typed input and the settings address.
  await openSection(page, "常规设置");
  await page.getByRole("button", { name: "日志", exact: true }).click();
  await expect(page.getByLabel("日志保留天数")).toHaveValue(String(typed));

  // A second attempt from the appearance section discards the leave; no
  // configuration publication ran during either attempt.
  await openSection(page, "外观设置");
  await explore.click();
  const discard = page.getByRole("dialog", { name: "有未保存修改" });
  await expect(discard).toBeVisible();
  await discard.getByRole("button", { name: "放弃修改并离开" }).click();
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  await expect(page).toHaveURL(/\/explore/);
  expect(publishes).toEqual([]);
  const after = await activeSettings(request);
  expect(after.revisionId).toBe(before.revisionId);
  expect(retentionOf(after)).toBe(current);
});

test("[Task60.2] a failed configuration read keeps the appearance usable on desktop, 390px and a short window", async ({
  page,
}) => {
  await page.route("**/api/configuration/status", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "configuration_unavailable" } }),
    }),
  );
  await page.setViewportSize({ width: 1440, height: 960 });
  await connectOn(page, "/configuration?panel=appearance");
  await expect(
    page.getByRole("heading", { name: "系统设置", exact: true }),
  ).toBeVisible();
  await openAppearance(page);
  await page.waitForTimeout(400);
  await page.screenshot({
    path: "test-results/task60.2-settings-dark-desktop.png",
    fullPage: false,
  });
  // The original configuration section states its own failed read in the same
  // appearance, without blocking the local surface.
  await page.getByRole("button", { name: "常规设置", exact: true }).click();
  await expect(page.getByText("配置状态不可用", { exact: true })).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({
    path: "test-results/task60.2-settings-dark-failure.png",
    fullPage: false,
  });
  await openAppearance(page);
  await page.getByRole("radio", { name: /通透浅色/ }).click();
  await page.getByRole("radio", { name: /暮色海岸/ }).click();
  await page.waitForTimeout(400);
  await page.screenshot({
    path: "test-results/task60.2-settings-light-desktop.png",
    fullPage: false,
  });

  // The original configuration section still states its own failed read.
  await page.getByRole("button", { name: "常规设置", exact: true }).click();
  await expect(page.getByText("配置状态不可用", { exact: true })).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({
    path: "test-results/task60.2-settings-light-failure.png",
    fullPage: false,
  });
  await openAppearance(page);
  expect(await appearanceProbe(page)).toMatchObject({
    scheme: "light",
    scene: "dusk",
  });

  // Keyboard operation and the narrow layout keep the choices usable.
  await page.setViewportSize({ width: 390, height: 844 });
  const light = page.getByRole("radio", { name: /通透浅色/ });
  await light.focus();
  await page.keyboard.press("Space");
  await expect(light).toBeChecked();
  await expect(page.getByRole("radio", { name: /极光蓝湾/ })).toBeVisible();
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await page.waitForTimeout(400);
  await page.screenshot({
    path: "test-results/task60.2-settings-390.png",
    fullPage: true,
  });

  // A short window keeps the appearance action reachable by scrolling only.
  await page.setViewportSize({ width: 1180, height: 520 });
  await page.getByRole("radio", { name: /雪山星空/ }).scrollIntoViewIfNeeded();
  await expect(page.getByRole("radio", { name: /雪山星空/ })).toBeVisible();
  await page.getByRole("radio", { name: /雪山星空/ }).click();
  await expect(page.getByRole("radio", { name: /雪山星空/ })).toBeChecked();
  await page.screenshot({
    path: "test-results/task60.2-settings-short.png",
    fullPage: true,
  });
});

/* --- Task 60.4: the Rules workspace lets the shared scene through -------- */

interface SurfaceStyle {
  readonly background: string;
  readonly borderTop: string;
  readonly borderLeft: string;
  readonly paddingLeft: string;
  readonly paddingRight: string;
  readonly radius: string;
}

interface RulesSceneProbe {
  readonly scheme: string | null;
  readonly scene: string | null;
  readonly sceneImage: string;
  readonly imageDisplay: string;
  readonly wallBackground: string;
  readonly shellMainBackground: string;
  readonly page: SurfaceStyle;
  readonly header: SurfaceStyle;
  readonly navigation: SurfaceStyle;
  readonly content: SurfaceStyle;
}

async function rulesSceneProbe(page: Page): Promise<RulesSceneProbe> {
  return page.evaluate(() => {
    const readSurface = (selector: string): SurfaceStyle => {
      const element = document.querySelector<HTMLElement>(selector);
      if (element === null) {
        throw new Error(`missing rules surface: ${selector}`);
      }
      const style = window.getComputedStyle(element);
      return {
        background: style.backgroundColor,
        borderTop: style.borderTopWidth,
        borderLeft: style.borderLeftWidth,
        paddingLeft: style.paddingLeft,
        paddingRight: style.paddingRight,
        radius: style.borderTopLeftRadius,
      };
    };
    const wall = document.querySelector<HTMLElement>(".mf-scene-wall");
    const image = document.querySelector<HTMLElement>(
      ".mf-scene-wall .mf-scene-image",
    );
    const main = document.querySelector<HTMLElement>("#main-content");
    return {
      scheme: document.documentElement.dataset["appearanceScheme"] ?? null,
      scene: wall?.getAttribute("data-scene") ?? null,
      sceneImage:
        image === null ? "" : window.getComputedStyle(image).backgroundImage,
      imageDisplay:
        image === null ? "" : window.getComputedStyle(image).display,
      wallBackground:
        wall === null ? "" : window.getComputedStyle(wall).backgroundColor,
      shellMainBackground:
        main === null ? "" : window.getComputedStyle(main).backgroundColor,
      page: readSurface(".mf-rules-page"),
      header: readSurface(".mf-rules-header"),
      navigation: readSurface(".mf-rules-nav"),
      content: readSurface(".mf-rules-overview, .mf-rules-family"),
    };
  });
}

function expectReadingSurface(
  surface: SurfaceStyle,
  options: { readonly inlinePadding: boolean },
): void {
  expect(surface.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(surface.borderTop).toBe("1px");
  expect(surface.borderLeft).toBe("1px");
  expect(Number.parseFloat(surface.radius)).toBeGreaterThan(0);
  if (options.inlinePadding) {
    expect(Number.parseFloat(surface.paddingLeft)).toBeGreaterThan(0);
    expect(Number.parseFloat(surface.paddingRight)).toBeGreaterThan(0);
  }
}

test("[Task60.4] the Rules workspace shows the chosen scene in its margins and keeps the reading cards", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await connectOn(page, "/configuration?panel=appearance");
  await openAppearance(page);
  await page.getByRole("radio", { name: /影院深色/ }).click();
  await page.getByRole("radio", { name: /雪山星空/ }).click();

  const primary = page.getByRole("navigation", { name: "Primary" });
  await primary.getByRole("link", { name: "Storage management" }).click();
  await expect(
    page.getByRole("heading", { name: "存储管理", exact: true }),
  ).toBeVisible();
  await primary.getByRole("link", { name: "Organizing rules" }).click();
  await expect(
    page.getByRole("heading", { name: "整理规则", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "规则分类" }),
  ).toBeVisible();

  const expectScene = async (
    scheme: string,
    scene: string,
    asset: string,
  ): Promise<RulesSceneProbe> => {
    const probe = await rulesSceneProbe(page);
    expect(probe.scheme).toBe(scheme);
    expect(probe.scene).toBe(scene);
    expect(probe.sceneImage).toContain(asset);
    expect(probe.imageDisplay).toBe("block");
    expect(probe.wallBackground).not.toBe("rgba(0, 0, 0, 0)");
    // The shell main is transparent too; the page surface must not paint an
    // opaque panel over the one shared scene wall.
    expect(probe.shellMainBackground).toBe("rgba(0, 0, 0, 0)");
    expect(probe.page.background).toBe("rgba(0, 0, 0, 0)");
    return probe;
  };

  const darkRecognition = await expectScene(
    "dark",
    "snow",
    "/appearance/snow-mountain-night.svg",
  );
  expectReadingSurface(darkRecognition.header, { inlinePadding: true });
  expectReadingSurface(darkRecognition.navigation, { inlinePadding: false });
  expectReadingSurface(darkRecognition.content, { inlinePadding: true });

  await page.getByRole("button", { name: "命名规则", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "命名规则", exact: true }),
  ).toBeVisible();
  const darkNaming = await expectScene(
    "dark",
    "snow",
    "/appearance/snow-mountain-night.svg",
  );
  expectReadingSurface(darkNaming.header, { inlinePadding: true });
  expectReadingSurface(darkNaming.navigation, { inlinePadding: false });
  expectReadingSurface(darkNaming.content, { inlinePadding: true });
  await page.screenshot({
    path: "test-results/task60.4-rules-dark-snow-1440x900.png",
  });

  // 390x600 keeps the same transparent page and card surfaces after a reload.
  await page.setViewportSize({ width: 390, height: 600 });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "命名规则", exact: true }),
  ).toBeVisible();
  const darkNarrow = await expectScene(
    "dark",
    "snow",
    "/appearance/snow-mountain-night.svg",
  );
  expectReadingSurface(darkNarrow.header, { inlinePadding: true });
  expectReadingSurface(darkNarrow.content, { inlinePadding: true });
  await page.screenshot({
    path: "test-results/task60.4-rules-dark-snow-390x600.png",
  });

  // The real appearance section selects the second documented pair.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/configuration?panel=appearance");
  await openAppearance(page);
  await page.getByRole("radio", { name: /通透浅色/ }).click();
  await page.getByRole("radio", { name: /极光蓝湾/ }).click();
  await page.goto("/rules");
  await expect(
    page.getByRole("heading", { name: "整理规则", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "规则分类" }),
  ).toBeVisible();
  const lightRecognition = await expectScene(
    "light",
    "aurora",
    "/appearance/aurora-bay.svg",
  );
  expectReadingSurface(lightRecognition.header, { inlinePadding: true });
  expectReadingSurface(lightRecognition.navigation, { inlinePadding: false });
  expectReadingSurface(lightRecognition.content, { inlinePadding: true });
  await page.getByRole("button", { name: "命名规则", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "命名规则", exact: true }),
  ).toBeVisible();
  const lightNaming = await expectScene(
    "light",
    "aurora",
    "/appearance/aurora-bay.svg",
  );
  expectReadingSurface(lightNaming.content, { inlinePadding: true });
  await page.screenshot({
    path: "test-results/task60.4-rules-light-aurora-1440x900.png",
  });
  await page.setViewportSize({ width: 390, height: 600 });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "命名规则", exact: true }),
  ).toBeVisible();
  const lightNarrow = await expectScene(
    "light",
    "aurora",
    "/appearance/aurora-bay.svg",
  );
  expectReadingSurface(lightNarrow.header, { inlinePadding: true });
  expectReadingSurface(lightNarrow.content, { inlinePadding: true });
  await page.screenshot({
    path: "test-results/task60.4-rules-light-aurora-390x600.png",
  });

  // "无图纯色" is the shell's own scene base; the page still paints nothing
  // over it while the reading cards keep their carriers.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/configuration?panel=appearance");
  await openAppearance(page);
  await page.getByRole("radio", { name: /无图纯色/ }).click();
  await page.goto("/rules");
  await expect(
    page.getByRole("heading", { name: "整理规则", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "规则分类" }),
  ).toBeVisible();
  const plain = await rulesSceneProbe(page);
  expect(plain.scheme).toBe("light");
  expect(plain.scene).toBe("plain");
  expect(plain.imageDisplay).toBe("none");
  expect(plain.wallBackground).toBe("rgb(232, 234, 246)");
  expect(plain.shellMainBackground).toBe("rgba(0, 0, 0, 0)");
  expect(plain.page.background).toBe("rgba(0, 0, 0, 0)");
  expectReadingSurface(plain.header, { inlinePadding: true });
  expectReadingSurface(plain.navigation, { inlinePadding: false });
  expectReadingSurface(plain.content, { inlinePadding: true });
  await page.screenshot({
    path: "test-results/task60.4-rules-light-plain-1440x900.png",
  });
  await page.setViewportSize({ width: 390, height: 600 });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "整理规则", exact: true }),
  ).toBeVisible();
  const plainNarrow = await rulesSceneProbe(page);
  expect(plainNarrow.scene).toBe("plain");
  expect(plainNarrow.page.background).toBe("rgba(0, 0, 0, 0)");
  expectReadingSurface(plainNarrow.header, { inlinePadding: true });
  expectReadingSurface(plainNarrow.content, { inlinePadding: true });
  await page.screenshot({
    path: "test-results/task60.4-rules-light-plain-390x600.png",
  });
});

test("[Task60.4] Explore and Rules keep one content edge on the configured fixture", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await connectOn(page, "/");
  const explore = page.getByRole("region", { name: "探索", exact: true });
  await expect(explore).toBeVisible();
  const primary = page.getByRole("navigation", { name: "Primary" });

  const openPrimaryLink = async (name: string): Promise<void> => {
    const link = primary.getByRole("link", { name, exact: true });
    if (!(await link.isVisible())) {
      await page.getByRole("button", { name: "打开菜单", exact: true }).click();
    }
    await link.click();
  };

  const exploreEdge = () =>
    page.evaluate(() => {
      const toolbar = document.querySelector<HTMLElement>(
        ".mf-explore-toolbar",
      );
      const search = document.querySelector<HTMLElement>(".mf-explore-search");
      const sidebar = document.querySelector<HTMLElement>(".mf-shell-sidebar");
      if (toolbar === null || search === null) {
        throw new Error("Explore toolbar or search is missing");
      }
      const toolbarRect = toolbar.getBoundingClientRect();
      const searchRect = search.getBoundingClientRect();
      return {
        x: toolbarRect.x,
        right: toolbarRect.right,
        searchInset: searchRect.x - toolbarRect.x,
        searchRight: searchRect.right,
        sidebarEnd: sidebar?.getBoundingClientRect().right ?? 0,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    });

  const rulesEdge = () =>
    page
      .locator(".mf-rules-header")
      .evaluate((element) => element.getBoundingClientRect().x);

  // The first Rules read must be the configured inventory, not the
  // unavailable branch another fixture can return when it has no Rules
  // service.
  const loaded = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        "/api/operations/rules/recognition-configurations" &&
      response.status() === 200,
  );
  const checkWidth = async (width: number): Promise<void> => {
    await page.setViewportSize({ width, height: width === 390 ? 600 : 900 });
    if (!(await explore.isVisible())) {
      await openPrimaryLink("Explore");
    }
    await expect(explore).toBeVisible();
    const exploreBox = await exploreEdge();
    if (width === 390) {
      expect(exploreBox.x).toBeCloseTo(14, 0);
    } else {
      expect(exploreBox.x - exploreBox.sidebarEnd).toBeCloseTo(23, 0);
    }
    expect(exploreBox.searchInset).toBeGreaterThanOrEqual(14);
    expect(exploreBox.searchRight).toBeLessThanOrEqual(exploreBox.right + 1);
    expect(exploreBox.scrollWidth).toBeLessThanOrEqual(exploreBox.innerWidth);
    if (width === 1440) {
      await openPrimaryLink("Organizing rules");
      expect((await loaded).status()).toBe(200);
    } else {
      await openPrimaryLink("Organizing rules");
    }
    await expect(
      page.getByRole("navigation", { name: "规则分类" }),
    ).toBeVisible();
    // Actual recognition rows distinguish a loaded inventory from the header
    // that is already visible while the read is pending.
    await expect(
      page.getByRole("list", { name: "识别配置清单" }),
    ).toBeVisible();
    expect(await rulesEdge()).toBeCloseTo(exploreBox.x, 0);
    if (width !== 390) {
      await page.screenshot({
        path: `test-results/task60.4-aligned-${width}x900.png`,
      });
    } else {
      await page.screenshot({
        path: "test-results/task60.4-aligned-390x600.png",
      });
    }
  };

  await checkWidth(1440);
  await checkWidth(1920);
  await checkWidth(390);
});

for (const timing of ["current", "superseded", "superseded between reads"]) {
  test(`[A63-01][Task63.1][Task63.4][Task63.5] Settings retains a refused document and reconciles a publication (${timing}) without credentials or replay`, async ({
    browser,
    page,
    request,
  }) => {
    const replacedBeforeReceipt = timing === "superseded";
    const replacedBetweenReads = timing === "superseded between reads";
    const replaced = replacedBeforeReceipt || replacedBetweenReads;
    const initial = await activeSettings(request);
    const original = await activeDocument(request, initial.revisionId);
    const candidate = structuredClone(original);
    const target = candidate.mediaLibraries[0];
    const extraLibraries = Array.from({ length: 80 }, (_, index) => ({
      id: `task631-library-${index}`,
      name: `归档媒体库 ${index}`,
      storageId: target.storageId,
      rootPath: `Archives/Collection-${index}`,
    }));
    candidate.mediaLibraries.push(...extraLibraries);
    const source = candidate.storages.find(
      (storage) => storage.type === "local",
    )!;
    source.rootPath += "/task631-missing-mount";
    const remote = {
      id: "task634-openlist",
      type: "openlist",
      rootPath: "/media",
      options: {
        baseUrl: "https://storage.example.invalid",
        tokenEnv: "MF_TASK634_BROWSER_IMPORT",
      },
    };
    candidate.storages.push(remote);
    const webhook = {
      id: "task631-webhook",
      url: "https://receiver.example.invalid/webhook",
      secretEnv: "TASK631_BROWSER_SIGNING_SECRET",
      events: ["task.completed"],
      enabled: true,
    };
    const badReference = "invalid env reference";
    candidate.webhooks = [
      ...(candidate.webhooks ?? []),
      { ...webhook, secretEnv: badReference },
    ];
    const refused = JSON.stringify(candidate);
    await connectOn(page, "/configuration");
    await openSection(page, "配置工具");
    const input = page.getByLabel("导入完整配置 JSON");
    const apply = page.getByRole("button", { name: "核对并应用" });

    await selectConfigurationFile(input, refused);
    const refusal = page.waitForResponse(
      (response) => new URL(response.url()).pathname === PUBLISH_PATH,
    );
    await apply.click();
    const refusalResponse = await refusal;
    expect(refusalResponse.status()).toBe(400);
    const error = await refusalResponse.json();
    expect(error).toMatchObject({
      error: {
        code: "invalid_request",
        details: {
          objectKind: "Webhook",
          field: "secretEnv",
          reason: "invalid_environment_variable_name",
        },
      },
    });
    expect(JSON.stringify(error)).not.toContain(badReference);
    const alert = page
      .getByRole("region", { name: "导入配置" })
      .getByRole("alert")
      .filter({ hasText: /Webhook 的 secretEnv 必须是合法的环境变量名/ });
    await expect(alert).toContainText("本次未发布");
    await expect(alert).toContainText("请修正文件后重新选择并应用");
    await expect(alert).not.toContainText(badReference);
    await expect(
      page.getByText("configuration.json", { exact: true }),
    ).toBeVisible();
    expect(await activeSettings(request)).toMatchObject({
      revisionId: initial.revisionId,
      revisionVersion: initial.revisionVersion,
      revisionDigest: initial.revisionDigest,
    });

    const submissions: string[] = [];
    const verified: string[] = [];
    let committedRevisionId: string | undefined;
    const publishPeerRetention = async (baseline: SettingsProjection) => {
      const peerContext = await browser.newContext();
      try {
        const peer = await peerContext.newPage();
        await openLogging(peer);
        const next = nextRetention(retentionOf(baseline));
        await applyLogRetention(peer, next);
        const published = await activeSettings(request);
        expect(published.revisionVersion).toBe(baseline.revisionVersion + 1);
        expect(published.revisionId).not.toBe(baseline.revisionId);
        expect(retentionOf(published)).toBe(next);
        return published;
      } finally {
        await peerContext.close();
      }
    };
    await page.route(`**${PUBLISH_PATH}`, async (route) => {
      expect(route.request().postDataBuffer()!.byteLength).toBeGreaterThan(
        16_384,
      );
      submissions.push(route.request().postDataJSON().submissionId);
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      committedRevisionId = (await response.json()).revisionId as string;
      await route.abort();
    });
    let reconnect = false;
    let peerActive: SettingsProjection | undefined;
    await page.route("**/api/system/settings/reconcile?**", async (route) => {
      verified.push(
        new URL(route.request().url()).searchParams.get("submissionId") ?? "",
      );
      if (!reconnect) {
        await route.abort();
        return;
      }
      const receipt = await route.fetch();
      expect(await receipt.json()).toMatchObject({
        state: replacedBeforeReceipt ? "SUPERSEDED" : "COMMITTED",
        committedRevisionId,
        submissionId: submissions[0],
      });
      if (replacedBetweenReads) {
        const active = await activeSettings(request);
        expect(active.revisionId).toBe(committedRevisionId);
        peerActive = await publishPeerRetention(active);
      }
      await route.fulfill({ response: receipt });
    });

    await selectConfigurationFile(
      input,
      refused.replace(
        JSON.stringify(badReference),
        JSON.stringify(webhook.secretEnv),
      ),
    );
    await apply.click();
    await expect(
      page.getByText(/无法完成只读核实；写入保持阻止/),
    ).toBeVisible();
    await expect(apply).toBeDisabled();
    await expect(
      page.getByText("configuration.json", { exact: true }),
    ).toBeVisible();
    const committed = await activeSettings(request);
    expect(committed.revisionId).toBe(committedRevisionId);
    expect(committed.revisionVersion).toBe(initial.revisionVersion + 1);
    const readback = await activeDocument(request, committed.revisionId);
    expect(readback.mediaLibraries).toEqual(
      expect.arrayContaining(extraLibraries),
    );
    expect(readback.storages.find(({ id }) => id === source.id)?.rootPath).toBe(
      source.rootPath,
    );
    expect(readback.storages.find(({ id }) => id === remote.id)).toMatchObject(
      remote,
    );

    expect(
      readback.webhooks?.find(({ id }) => id === webhook.id),
    ).toMatchObject(webhook);

    const restore = (baseline: SettingsProjection) =>
      request.post(PUBLISH_PATH, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
        data: {
          document: original,
          expectedActiveRevisionId: baseline.revisionId,
          expectedActiveVersion: baseline.revisionVersion,
          expectedActiveDigest: baseline.revisionDigest,
        },
      });
    if (replacedBeforeReceipt)
      expect((await restore(committed)).status()).toBe(200);
    reconnect = true;
    await page.getByRole("button", { name: "核实当前状态" }).click();
    await expect(
      page.getByText(
        replaced
          ? "已确认本次请求曾发布，但之后有新的生效值替代了它。"
          : "已通过同一请求身份的持久证据确认：本次发布是当前生效值。",
      ),
    ).toBeVisible();
    const latest = await activeSettings(request);
    expect(latest.revisionVersion).toBe(
      committed.revisionVersion + Number(replaced),
    );
    if (replacedBetweenReads) {
      expect(latest).toEqual(peerActive);
      await expect(
        page.getByText("完整配置导入已发布，已被后续发布替换", {
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.getByText(/的结果：曾发布，当前生效值已更新/),
      ).toBeVisible();
      await expect(
        page.getByText(
          /本次发布是当前生效值|的结果：是当前生效值|is the current Active settings/,
        ),
      ).toHaveCount(0);
    }
    await expect(
      page.getByText(
        new RegExp(
          `发布的配置为 ${committed.revisionId}.*当前生效配置为 ${latest.revisionId}`,
        ),
      ),
    ).toBeVisible();
    await expect(
      page.getByText("configuration.json", { exact: true }),
    ).toHaveCount(0);
    await expect(apply).toBeDisabled();
    await apply.press("Enter");
    expect(submissions).toHaveLength(1);
    expect(verified.length).toBeGreaterThanOrEqual(2);
    expect([...new Set(verified)]).toEqual(submissions);
    expect(await activeSettings(request)).toMatchObject({
      revisionId: latest.revisionId,
      revisionVersion: latest.revisionVersion,
    });
    let restoreBaseline = latest;
    if (timing === "current") {
      const finishedReads = verified.length;
      const newer = await publishPeerRetention(latest);
      const nextStatus = page.waitForResponse(
        (event) =>
          event.ok() &&
          new URL(event.url()).pathname === "/api/configuration/status",
      );
      await page.context().setOffline(true);
      await page.context().setOffline(false);
      expect(await (await nextStatus).json()).toMatchObject({
        active: {
          revisionId: newer.revisionId,
          revisionSequence: newer.revisionVersion,
        },
      });
      await page
        .getByRole("button", { name: "配置 JSON", exact: true })
        .click();
      await expectDisplayedRetention(page, newer);
      const currentActiveText = `当前生效配置为 ${newer.revisionId}（序号 ${newer.revisionVersion}）`;
      const result = page
        .getByText("本次应用结果", { exact: true })
        .locator("..");
      await expect(result).toContainText(
        "已确认本次请求曾发布，但之后有新的生效值替代了它。",
      );
      await expect(result).toContainText(
        `发布的配置为 ${committed.revisionId}；${currentActiveText}`,
      );
      const completion = page
        .getByText("完整配置导入已发布，已被后续发布替换", { exact: true })
        .locator("..");
      await expect(completion).toContainText(
        `曾发布，当前生效值已更新；${currentActiveText}`,
      );
      await expect(
        page.getByText(/本次发布是当前生效值|的结果：是当前生效值/),
      ).toHaveCount(0);
      await expect(
        page.getByText("configuration.json", { exact: true }),
      ).toHaveCount(0);
      await expect(apply).toBeDisabled();
      expect(submissions).toHaveLength(1);
      expect(verified).toHaveLength(finishedReads);
      expect(await activeSettings(request)).toMatchObject({
        revisionId: newer.revisionId,
        revisionVersion: newer.revisionVersion,
      });
      restoreBaseline = newer;
    }
    if (!replacedBeforeReceipt)
      expect((await restore(restoreBaseline)).status()).toBe(200);
  });
}

test("[A63-01][Task63.1] confirms an unchanged backup against exactly the reviewed Active", async ({
  browser,
  page,
  request,
}) => {
  const before = await activeSettings(request);
  const document = await activeDocument(request, before.revisionId);
  delete document._examples;
  const backup = JSON.stringify(document);
  const originalValue = retentionOf(before);
  const firstValue = nextRetention(originalValue);
  const newestValue = nextRetention(firstValue);
  const fence = (active: SettingsProjection) => ({
    expectedActiveRevisionId: active.revisionId,
    expectedActiveVersion: active.revisionVersion,
    expectedActiveDigest: active.revisionDigest,
  });

  await openLogging(page);
  const other = await browser.newContext();
  try {
    const importer = await other.newPage();
    await importer.setViewportSize({ width: 390, height: 844 });
    await connectOn(importer, "/configuration");
    await openSection(importer, "配置工具");
    const panel = importer.getByRole("region", { name: "导入配置" });
    const input = panel.getByLabel("导入完整配置 JSON");
    const confirm = panel.getByRole("button", { name: "确认整份覆盖并发布" });
    const writes: Record<string, unknown>[] = [];
    importer.on("request", (event) => {
      if (
        event.method() === "POST" &&
        new URL(event.url()).pathname === PUBLISH_PATH
      )
        writes.push(event.postDataJSON() as Record<string, unknown>);
    });
    const publish = async (button: "核对并应用" | "确认整份覆盖并发布") => {
      const response = importer.waitForResponse(
        (event) =>
          event.request().method() === "POST" &&
          new URL(event.url()).pathname === PUBLISH_PATH,
      );
      await panel.getByRole("button", { name: button }).click();
      return response;
    };

    const backupName = `configuration-${"2026-final-".repeat(9)}.json`;
    await selectConfigurationFile(input, backup, backupName);
    const fileName = panel.getByText(backupName, { exact: true });
    await expect(fileName).toBeVisible();
    const panelBox = (await panel.boundingBox())!;
    const fileBox = (await fileName.boundingBox())!;
    expect(fileBox.x + fileBox.width).toBeLessThanOrEqual(
      panelBox.x + panelBox.width,
    );
    await expect(
      panel.getByRole("button", { name: "重新选择文件" }),
    ).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "核对并应用" }),
    ).toBeEnabled();
    expect(writes).toHaveLength(0);
    await applyLogRetention(page, firstValue);
    const firstWinner = await activeSettings(request);
    expect(firstWinner.revisionVersion).toBe(before.revisionVersion + 1);
    expect(retentionOf(firstWinner)).toBe(firstValue);
    expect((await publish("核对并应用")).status()).toBe(409);
    await expect(
      importer.getByText("完整配置未发布", { exact: true }),
    ).toBeVisible();
    await expect(fileName).toBeVisible();
    expect(writes).toEqual([
      { ...fence(before), document, submissionId: expect.any(String) },
    ]);
    await expect(panel.getByRole("status")).toContainText(
      `整份覆盖配置序号 ${firstWinner.revisionVersion}，不会合并`,
    );
    await importer
      .getByRole("region", { name: "配置内容" })
      .getByRole("button", { name: "配置 JSON", exact: true })
      .click();
    await expectDisplayedRetention(importer, firstWinner);
    expect(fence(await activeSettings(request))).toEqual(fence(firstWinner));

    await applyLogRetention(page, newestValue);
    const secondWinner = await activeSettings(request);
    expect(secondWinner.revisionVersion).toBe(firstWinner.revisionVersion + 1);
    expect(retentionOf(secondWinner)).toBe(newestValue);
    const refresh = importer.waitForResponse(
      (event) => new URL(event.url()).pathname === "/api/configuration/status",
    );
    await other.setOffline(true);
    await other.setOffline(false);
    expect((await refresh).ok()).toBe(true);
    await expectDisplayedRetention(importer, secondWinner);
    await panel.getByRole("button", { name: "脱敏配置包" }).click();
    await panel.getByRole("button", { name: "完整配置 JSON" }).click();
    await expect(fileName).toBeVisible();
    await expect(confirm).toBeEnabled();
    await expect(panel.getByRole("status")).toContainText(
      `整份覆盖配置序号 ${firstWinner.revisionVersion}，不会合并`,
    );
    expect(writes).toHaveLength(1);
    expect(fence(await activeSettings(request))).toEqual(fence(secondWinner));

    expect((await publish("确认整份覆盖并发布")).status()).toBe(409);
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual({
      ...fence(firstWinner),
      document,
      submissionId: expect.any(String),
    });
    await expect(fileName).toBeVisible();
    await expect(panel.getByRole("status")).toContainText(
      `整份覆盖配置序号 ${secondWinner.revisionVersion}，不会合并`,
    );
    expect(fence(await activeSettings(request))).toEqual(fence(secondWinner));

    const restored = await publish("确认整份覆盖并发布");
    expect(restored.status()).toBe(200);
    expect(writes).toHaveLength(3);
    expect(writes[2]).toEqual({
      ...fence(secondWinner),
      document,
      submissionId: expect.any(String),
    });
    expect(new Set(writes.map(({ submissionId }) => submissionId)).size).toBe(
      3,
    );
    const final = await activeSettings(request);
    const publication = await restored.json();
    expect(final.revisionId).toBe(publication.revisionId);
    expect(final.revisionVersion).toBe(secondWinner.revisionVersion + 1);
    expect(retentionOf(final)).toBe(originalValue);
    expect(await activeDocument(request, final.revisionId)).toEqual(document);
    await expect(fileName).toHaveCount(0);
    await expect(
      importer.getByText("完整配置已发布", { exact: true }),
    ).toBeVisible();
    await expectDisplayedRetention(importer, final);
  } finally {
    await other.close();
  }
});

for (const changed of [false, true]) {
  test(`[A63-01] a lost JSON rejection keeps the draft ${changed ? "on its old Active" : "correctable on the same Active"}`, async ({
    page,
    request,
  }) => {
    const before = await activeSettings(request);
    const document = await activeDocument(request, before.revisionId);
    delete document._examples;
    const fence = {
      expectedActiveRevisionId: before.revisionId,
      expectedActiveVersion: before.revisionVersion,
      expectedActiveDigest: before.revisionDigest,
    };
    const next = nextRetention(retentionOf(before));
    const draft = (retentionDays: number) =>
      JSON.stringify({
        ...document,
        operationalLogging: { ...document.operationalLogging, retentionDays },
      });
    await connectOn(page, "/configuration");
    await openSection(page, "配置工具");
    const input = page.getByLabel("导入完整配置 JSON");
    const apply = page.getByRole("button", { name: "核对并应用" });
    const refused = draft(changed ? retentionOf(before) : 0);
    await selectConfigurationFile(input, refused);

    if (changed) {
      const winner = await request.post(PUBLISH_PATH, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
        data: { ...fence, document: JSON.parse(draft(next)) },
      });
      expect(winner.status()).toBe(200);
    }
    const latest = await activeSettings(request);
    const writes: Record<string, unknown>[] = [];
    await page.route(`**${PUBLISH_PATH}`, async (route) => {
      writes.push(route.request().postDataJSON() as Record<string, unknown>);
      if (writes.length > 1) {
        await route.continue();
        return;
      }
      const reply = await route.fetch();
      expect(reply.status()).toBe(changed ? 409 : 400);
      await route.abort();
    });
    const receipt = page.waitForResponse(
      (event) =>
        new URL(event.url()).pathname === "/api/system/settings/reconcile",
    );
    await apply.click();
    expect(await (await receipt).json()).toMatchObject({
      state: "NOT_COMMITTED",
      submissionId: writes[0].submissionId,
    });
    await expect(
      page.getByText("完整配置导入未发布", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("configuration.json", { exact: true }),
    ).toBeVisible();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject(fence);
    expect(await activeSettings(request)).toMatchObject({
      revisionId: latest.revisionId,
      revisionVersion: latest.revisionVersion,
    });
    if (changed) {
      const confirm = page.getByRole("button", { name: "确认整份覆盖并发布" });
      await expect(confirm).toBeEnabled();
      expect(writes).toHaveLength(1);
      expect((await activeSettings(request)).revisionVersion).toBe(
        latest.revisionVersion,
      );
      const publication = page.waitForResponse(
        (event) => new URL(event.url()).pathname === PUBLISH_PATH,
      );
      await confirm.click();
      expect((await publication).status()).toBe(200);
      expect(writes).toHaveLength(2);
      expect(writes[1]).toMatchObject({
        document: JSON.parse(refused),
        expectedActiveRevisionId: latest.revisionId,
        expectedActiveVersion: latest.revisionVersion,
        expectedActiveDigest: latest.revisionDigest,
      });
      expect(writes[1].submissionId).not.toBe(writes[0].submissionId);
      const final = await activeSettings(request);
      expect(final.revisionVersion).toBe(latest.revisionVersion + 1);
      expect(retentionOf(final)).toBe(retentionOf(before));
      await expect(
        page.getByText("configuration.json", { exact: true }),
      ).toHaveCount(0);
    } else {
      await expect(apply).toBeEnabled();
      await selectConfigurationFile(input, draft(next));
      await apply.click();
      await expect(
        page.getByText("完整配置已发布", { exact: true }),
      ).toBeVisible();
      expect(writes).toHaveLength(2);
      expect(writes[1]).toMatchObject(fence);
      expect(writes[1].submissionId).not.toBe(writes[0].submissionId);
      const final = await activeSettings(request);
      expect(final.revisionVersion).toBe(latest.revisionVersion + 1);
      expect(retentionOf(final)).toBe(next);
    }
  });
}
