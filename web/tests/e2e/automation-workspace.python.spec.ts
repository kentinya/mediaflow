import { expect, test, type Page } from "@playwright/test";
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
  type FocusedRowControl,
  type KeyboardInventoryState,
} from "./inventory-scroll-return";

/**
 * Real-Python browser proof for the V2 Automation workspace read model
 * (Task 43.3: RO-1 inventory/query/statistics, RO-5 execution records).
 *
 * This spec runs against `playwright.python.automation.config.ts`, which starts
 * `scripts/operations_inventory_harness.py`: one Python process serving the
 * built V2 artifact and the real `MediaFlowApi` over one temporary SQLite
 * runtime database with a real checked Active configuration, real Local Storage
 * and a synthetic metadata provider. Every assertion therefore reads durable
 * truth produced by the real application authority.
 *
 * Proven journey: the operator lands on `自动化`, reads four full-population
 * cards from the backend metrics document, filters/sorts/pages the definition
 * table through real server queries, switches to the read-only `执行记录` tab,
 * filters admitted runs by definition/trigger/records-only outcome and reads
 * concise Chinese result/reason/next steps — with no later handling or file-decision
 * form, no re-analysis and no execution control anywhere in the records.
 *
 * No production media, credential, external Storage or Provider is involved;
 * the token is a throwaway harness value.
 */

const ADMIN_TOKEN = "harness-admin-token";
// A workspace-owned definition identity: the lifecycle/Run-once specs in the
// same harness publish and execute `harness-run-once`, and their durable
// history must not be read as this spec's own "no execution yet" state. The ID
// is per spec, so each journey's records stay independent.
let DEFINITION_ID = "harness-workspace-definition";

async function connectOn(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
}

interface LifecycleState {
  readonly activeRevisionId: string | null;
  readonly definitions: Array<{
    readonly id: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly mode: string;
  }>;
}

async function lifecycleState(page: Page): Promise<LifecycleState> {
  const response = await page.request.get(
    "/__harness__/automation-lifecycle-state",
  );
  return (await response.json()) as LifecycleState;
}

function recordApiCalls(
  page: Page,
): { method: string; path: string; url: string }[] {
  const api: { method: string; path: string; url: string }[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) {
      api.push({
        method: request.method(),
        path: url.pathname,
        url: url.toString(),
      });
    }
  });
  return api;
}

/**
 * Publish one automatic-organization definition through the real create card
 * and return the internal identity the backend generated and persisted.
 */
async function publishDefinition(
  page: Page,
  options: {
    readonly sourceScope?: string;
    readonly name?: string;
  } = {},
): Promise<string> {
  const name = options.name ?? "Harness workspace";
  await connectOn(page, "/operations/automation/lifecycle");
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toBeVisible();
  await page.getByLabel(/任务名称/).fill(name);
  await page.getByLabel(/资源库/).selectOption({ index: 1 });
  if (options.sourceScope !== undefined) {
    await page.getByLabel("来源范围").selectOption("subdirectory");
    await page.getByLabel("来源子目录").fill(options.sourceScope);
  }
  await page.getByLabel("处理上限").fill("5");
  await page.getByRole("button", { name: "创建任务" }).click();
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已创建",
  );
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toHaveCount(0);
  const state = await lifecycleState(page);
  const created = state.definitions.find((item) => item.name === name);
  if (!created)
    throw new Error("created definition missing from harness state");
  DEFINITION_ID = created.id;
  return created.id;
}

/**
 * Publish the shared enablement choice through one explicit Save from the
 * definition's edit card, then return to the list.
 */
async function enableDefinitionFromEdit(page: Page): Promise<void> {
  await connectOn(page, `/operations/automation/lifecycle/${DEFINITION_ID}`);
  await expect(
    page.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
  await page.getByLabel("启用定时计划").check();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/automation(\?.*)?$/);
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已保存并启用",
  );
}

async function runOnceFromList(page: Page, name: string): Promise<string> {
  await connectOn(page, "/operations/automation");
  await expect(
    page.getByRole("heading", { name: "自动化", exact: true, level: 2 }),
  ).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: name });
  const admission = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/run-once") &&
      response.status() === 202,
  );
  await row.getByRole("button", { name: "运行一次" }).click();
  const dialog = page.getByRole("dialog", { name: "确认运行一次" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "确认运行" }).click();
  const response = await admission;
  const taskId = ((await response.json()) as { taskId?: string }).taskId;
  await expect(
    page.locator(".mf-automation-success-toast").getByRole("status"),
  ).toHaveText("已受理");
  if (!taskId) throw new Error("admitted list link has no Task identity");
  expect(taskId).toMatch(/^[0-9a-f-]{36}$/);
  expect(page.url()).toContain("/operations/automation");
  return taskId;
}

test.beforeEach(async ({ page }) => {
  await page.request.post("/__harness__/reset-automation-definitions");
  await page.request.post("/__harness__/restore-source-media");
});

test("[PATCH-20261215-1] the inventory ignores retired Web filters and reads real metrics and rows", async ({
  page,
}) => {
  await publishDefinition(page, {
    sourceScope: "电影",
    name: "Nightly workspace",
  });

  const api = recordApiCalls(page);
  const oldLink =
    "/operations/automation?q=no-match&enabled=true&library=other&sort=latest&cursor=old-page";
  await connectOn(page, oldLink);
  await expect(
    page.getByRole("heading", { name: "自动化", exact: true, level: 2 }),
  ).toBeVisible();
  // A previously executed Run once in this shared harness leaves its own
  // admitted records behind, so the inventory read is the exact population
  // this test published rather than an assumed empty history.
  await expect(page.getByText("Nightly workspace")).toBeVisible();

  // The four reference cards are rendered from the backend metrics document,
  // never from the rows on this page.
  for (const label of ["自动化任务数", "本月执行次数", "成功率", "较上月"]) {
    await expect(page.getByText(label, { exact: true })).toBeVisible();
  }
  // Statistics keep their server basis without a full-page explanatory block.
  await expect(page.getByText(/统计范围：|统计时区：/)).toHaveCount(0);

  // The table publishes the real schedule/limit/state of the definition. The
  // assertion is scoped to this definition's own row: the shared harness may
  // carry records from an earlier journey, and a page-wide text match would
  // conflate two different definitions.
  const ownRow = page.getByRole("row").filter({ hasText: "Nightly workspace" });
  await expect(ownRow.getByText(/每隔 3600 秒/)).toBeVisible();
  await expect(ownRow.getByText("尚无执行")).toBeVisible();
  // A freshly published definition starts disabled: the truthful state badge
  // and the enabled count reflect that (never a green switch alone).
  await expect(
    page.getByRole("region", { name: "自动化统计" }).getByText(/已启用 \d+/),
  ).toBeVisible();

  // The old URL cannot hide the disabled row or submit its incompatible cursor.
  const region = page.getByRole("region", { name: "自动化任务列表" });
  await expect(region.getByRole("searchbox")).toHaveCount(0);
  await expect(region.getByRole("combobox")).toHaveCount(0);
  await expect(ownRow.getByText("停用", { exact: true })).toBeVisible();
  expect(
    api
      .filter(
        (call) =>
          call.method === "GET" &&
          call.path === "/api/operations/automation/task-definitions",
      )
      .map((call) => new URL(call.url, page.url()).search),
  ).toEqual(["?sort=id&limit=20"]);
  const inventoryResponse = await page.request.get(
    "/api/operations/automation/task-definitions",
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(inventoryResponse.status()).toBe(200);
  const inventory = (await inventoryResponse.json()) as Record<string, unknown>;
  expect(inventory).not.toHaveProperty("draftState");
  expect(inventory["inventoryCounts"]).not.toHaveProperty("draftOnly");
  expect(inventory["query"]).not.toHaveProperty("state");
  for (const item of inventory["items"] as Array<Record<string, unknown>>) {
    expect(item).not.toHaveProperty("draftState");
    expect(item["definitionState"]).toBe("active");
    expect(item["actions"]).not.toHaveProperty("draftCreate");
  }
  const retiredFilter = await page.request.get(
    "/api/operations/automation/task-definitions?state=draft-only",
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(retiredFilter.status()).toBe(400);

  // A reload of the deep-linked route re-reads the same durable inventory.
  const before = await lifecycleState(page);
  expect(before.definitions.map((item) => item.id)).toEqual([DEFINITION_ID]);
  await page.reload();
  await expect(page.getByText("Nightly workspace")).toBeVisible();
  const after = await lifecycleState(page);
  expect(after.activeRevisionId).toBe(before.activeRevisionId);
});

test("the records tab reports this execution only, without recovery details", async ({
  page,
}) => {
  await publishDefinition(page, {
    sourceScope: "电影",
    name: "Records workspace",
  });

  // A real scheduled occurrence is emitted by the production Scheduler and
  // then processed by the resident Worker, so the record below is genuine.
  await enableDefinitionFromEdit(page);
  const tick = await page.request.post(
    "/__harness__/run-automation-scheduler-tick",
  );
  const tickBody = (await tick.json()) as { emitted?: string[] };
  expect(tickBody.emitted).toContain(DEFINITION_ID);
  // The resident production Worker then claims the emitted occurrence and
  // persists its formal organizing Task, so the record below is a real
  // admitted execution with a Task Center link — not a queue-only row.

  await connectOn(page, "/operations/automation");
  await page.getByRole("button", { name: "执行记录" }).click();
  await expect(
    page.getByRole("region", { name: "自动化执行记录", exact: true }),
  ).toBeVisible();
  // The compact records surface omits the explanatory paragraph; its real
  // read-only boundary is checked through the absence of execution controls.
  await expect(page.getByText(/执行记录只读/)).toHaveCount(0);

  // The recorded run keeps its admission-written definition identity.
  await expect(
    page.getByText(/Records workspace|harness-workspace-definition/),
  ).toBeVisible();
  // It is a scheduled trigger, shown as such without inventing a manual run.
  await expect(
    page
      .getByRole("region", { name: "自动化执行记录", exact: true })
      .getByRole("cell", { name: /定时触发/ })
      .first(),
  ).toBeVisible();

  // Scope every further assertion to this spec's own definition: the shared
  // harness also carries other journeys' admitted runs, and a page-wide match
  // would conflate unrelated records.
  await page.getByLabel("定义").fill(DEFINITION_ID);
  await page.getByLabel("定义").press("Enter");
  const ownRegion = page.getByRole("region", {
    name: "自动化执行记录",
    exact: true,
  });
  await expect(ownRegion.getByText(/共 1 条执行记录/)).toBeVisible();

  // No file-decision form, plan generation, re-analysis or execution control
  // is embedded in the records surface: recovery belongs to Task Center.
  // Every assertion is awaited and unconditional — a skipped negative check
  // would silently accept a surface that regressed into offering commands.
  await expect(
    ownRegion.getByRole("button", { name: /重新分析|暂停|继续|取消|运行一次/ }),
  ).toHaveCount(0);
  await expect(page.getByLabel(/选择 .*\.mkv/)).toHaveCount(0);

  // This Scheduler admission is still pending; its record is not a finished
  // failure and offers no later handling, navigation or execution control.
  const ownRow = ownRegion
    .getByRole("row")
    .filter({ hasText: /Records workspace|harness-workspace-definition/ });
  const detailToggle = ownRow.getByRole("button", {
    name: "Records workspace",
    exact: true,
  });
  await expect(detailToggle).toHaveAttribute("aria-expanded", "false");
  await expect(ownRegion.getByRole("columnheader")).toHaveText([
    "定义",
    "结果",
    "开始（本地时间）",
    "结束（本地时间）",
    "条目",
  ]);
  const detailId = await detailToggle.getAttribute("aria-controls");
  await detailToggle.press("Enter");
  await expect(detailToggle).toHaveAttribute("aria-expanded", "true");
  const ownDetails = page.locator(`[id="${detailId}"]`);
  await expect(ownDetails.getByText("本次正在等待执行")).toBeVisible();
  await expect(ownDetails.getByRole("heading")).toHaveCount(2);
  await expect(
    ownDetails.getByText(/后续处理|移交|恢复|reconcile/),
  ).toHaveCount(0);
  await expect(
    ownRegion.getByRole("button", { name: "打开任务中心运行" }),
  ).toHaveCount(0);

  // Keyboard and a non-button cell control the same inline detail.
  await detailToggle.press("Space");
  await expect(detailToggle).toHaveAttribute("aria-expanded", "false");
  await expect(ownDetails).toBeHidden();
  const resultCell = ownRow.getByRole("cell").nth(1);
  await resultCell.click();
  await expect(ownDetails.getByText("本次正在等待执行")).toBeVisible();
  await resultCell.click();
  await expect(ownDetails).toBeHidden();

  // A non-matching definition reports an honest empty population instead of a
  // dropped row.
  await page.getByLabel("定义").fill("no-such-definition");
  await page.getByLabel("定义").press("Enter");
  await expect(page.getByText(/没有匹配的执行记录/)).toBeVisible();
});

test("[Task66.1] a failed records reread keeps the same expanded record and entry", async ({
  page,
}) => {
  const firstId = await publishDefinition(page, {
    sourceScope: "电影",
    name: "Records reread first",
  });
  await enableDefinitionFromEdit(page);
  await publishDefinition(page, {
    sourceScope: "电影",
    name: "Records reread second",
  });
  await enableDefinitionFromEdit(page);
  const tick = await page.request.post(
    "/__harness__/run-automation-scheduler-tick",
  );
  const tickBody = (await tick.json()) as { emitted?: string[] };
  expect(tickBody.emitted).toEqual(
    expect.arrayContaining([firstId, DEFINITION_ID]),
  );

  await connectOn(page, "/operations/automation");
  await page.getByRole("button", { name: "执行记录" }).click();
  const region = page.getByRole("region", {
    name: "自动化执行记录",
    exact: true,
  });
  const ownRows = region
    .locator("tbody tr.mf-automation-record-row")
    .filter({ hasText: /Records reread/ });
  await expect(ownRows).toHaveCount(2);
  // Expand a non-first row with the keyboard: that exact record must survive
  // the tab switch, the failed reread and the retry.
  const expandedRow = ownRows.nth(1);
  const recordId = await expandedRow.getAttribute("data-automation-record-row");
  expect(recordId).toBeTruthy();
  const toggle = expandedRow.getByRole("button").first();
  await toggle.focus();
  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const detailId = await toggle.getAttribute("aria-controls");
  const detail = region.locator(`[id="${detailId}"]`);
  await expect(detail).toBeVisible();

  // Let the same-condition records read become stale, then return to the tab
  // with exactly one failing background GET.
  await page.waitForTimeout(5_200);
  let failRecords = true;
  const recordsPath = /\/api\/operations\/automation\/records(\?.*)?$/;
  await page.route(recordsPath, async (route) => {
    if (failRecords) {
      failRecords = false;
      await route.fulfill({
        status: 503,
        json: { error: { code: "service_unavailable" } },
      });
      return;
    }
    await route.continue();
  });
  try {
    await page.getByRole("button", { name: "任务列表" }).click();
    await expect(
      page.getByRole("region", { name: "自动化任务列表" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "执行记录" }).click();
    await expect(page.getByText("执行记录读回待核对")).toBeVisible();
    await expect(region).toBeVisible();
    const sameRow = region.locator(
      `tbody tr[data-automation-record-row="${recordId}"]`,
    );
    await expect(sameRow).toBeVisible();
    const sameToggle = sameRow.getByRole("button").first();
    await expect(sameToggle).toHaveAttribute("aria-expanded", "true");
    const sameDetailId = await sameToggle.getAttribute("aria-controls");
    await expect(region.locator(`[id="${sameDetailId}"]`)).toBeVisible();

    const retry = page.getByRole("button", {
      name: "重新读取执行记录",
    });
    await retry.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("执行记录读回待核对")).toHaveCount(0);
    await expect(sameRow).toBeVisible();
    await expect(sameRow.getByRole("button").first()).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(sameRow.getByRole("button").first()).toBeFocused();
  } finally {
    await page.unroute(recordsPath);
  }
});

test("[PATCH-20261215-1] [Task66.1] a direct records link reads the header statistics and action beside the records", async ({
  page,
}) => {
  await publishDefinition(page, { name: "Header projection workspace" });
  const api = recordApiCalls(page);
  await connectOn(page, "/operations/automation?tab=records");

  await expect(
    page.getByRole("region", { name: "自动化执行记录", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "自动化统计" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "新建自动化任务", exact: true }),
  ).toBeVisible();
  expect(
    api.filter(
      (call) =>
        call.method === "GET" &&
        call.path === "/api/operations/automation/task-definitions",
    ),
  ).toHaveLength(1);
  expect(
    api.filter(
      (call) =>
        call.method === "GET" &&
        call.path === "/api/operations/automation/records",
    ).length,
  ).toBeGreaterThan(0);

  // The retired "paused" outcome link names its own recovery instead of
  // pretending to be an ordinary empty or failed read.
  await connectOn(page, "/operations/automation?tab=records&rstatus=paused");
  await expect(page.getByText("结果筛选已退役")).toBeVisible();
  await page.getByRole("button", { name: "清除筛选" }).click();
  await expect(
    page.getByRole("region", { name: "自动化执行记录", exact: true }),
  ).toBeVisible();
});

test("[PATCH-20261215-1] the records page appends beyond one batch and keeps its filters", async ({
  page,
}) => {
  await publishDefinition(page, {
    sourceScope: "电影",
    name: "Paged records workspace",
  });
  // Enabling the schedule is a separate, deliberate step: only an enabled
  // published definition is evaluated by the Scheduler.
  await enableDefinitionFromEdit(page);
  // Many real scheduled occurrences are emitted by the production Scheduler, so
  // the records population genuinely exceeds one page instead of being faked.
  const seeded = await page.request.post(
    "/__harness__/seed-automation-record-page?runs=26",
  );
  const seededBody = (await seeded.json()) as {
    recordTotal?: number;
    emitted: string[];
  };
  expect(seededBody.recordTotal ?? 0).toBeGreaterThan(20);
  const headers = { Authorization: `Bearer ${ADMIN_TOKEN}` };
  for (const runId of seededBody.emitted.slice(2)) {
    const selectedResponse = await page.request.get(
      `/api/operations/runs/${runId}`,
      { headers },
    );
    expect(selectedResponse.ok()).toBe(true);
    const selected = await selectedResponse.json();
    const cancel = selected.lifecycle.actions.find(
      (a: { action: string }) => a.action === "cancel",
    );
    expect(cancel.available).toBe(true);
    const response = await page.request.post(cancel.path, {
      headers,
      data: { expectedUpdatedAt: selected.lifecycle.version },
    });
    expect(response.ok()).toBe(true);
  }

  await connectOn(page, "/operations/automation");
  await page.getByRole("button", { name: "执行记录" }).click();
  const region = page.getByRole("region", {
    name: "自动化执行记录",
    exact: true,
  });
  await expect(region).toBeVisible();
  await expect(region.getByText(/共 \d+ 条执行记录/)).toBeVisible();

  // Filter by the exact definition: the server keeps only its own records.
  await page.getByLabel("定义").fill(DEFINITION_ID);
  await page.getByLabel("定义").press("Enter");
  await expect(page).toHaveURL(new RegExp(`rdefinition=${DEFINITION_ID}`));

  // First page -> next page -> previous page through the real controls. The
  // backward turn submits `direction=previous`, which the backend requires.
  // Slice 48 RO-4: an acknowledged cancellation is its own flow outcome in
  // the records, so the cancelled cohort filters by "已取消" — never a
  // file-derived failure label.
  await page.getByLabel("结果", { exact: true }).selectOption("cancelled");
  await expect(
    region.getByText(`共 ${seededBody.emitted.length - 2} 条执行记录`, {
      exact: false,
    }),
  ).toBeVisible();
  const cancelledTotal = seededBody.emitted.length - 2;
  await expect(
    region.getByText(`共 ${cancelledTotal} 条执行记录`, { exact: false }),
  ).toBeVisible();
  await expect(
    region.getByRole("cell", { name: "已取消", exact: true }),
  ).toHaveCount(20);
  const filteredUrl = page.url();
  expect(filteredUrl).toContain(`rdefinition=${DEFINITION_ID}`);
  await expect(
    region.getByRole("button", { name: /上一页|下一页/ }),
  ).toHaveCount(0);
  // Scrolling to the end appends the next bounded batch in server order
  // without changing the filtered URL or history.
  const sentinel = region.locator(".mf-automation-load-sentinel");
  await sentinel.scrollIntoViewIfNeeded();
  await expect(
    region.getByRole("cell", { name: "已取消", exact: true }),
  ).toHaveCount(cancelledTotal);
  await expect(sentinel).toHaveCount(0);
  await expect(page).toHaveURL(/rdefinition=/);
  expect(page.url()).not.toContain("cursor=");
  expect(page.url()).toBe(filteredUrl);
  // The submitted filter remains in effect after the append.
  await expect(page.getByLabel("定义")).toHaveValue(DEFINITION_ID);
  await expect(page.getByLabel("结果", { exact: true })).toHaveValue(
    "cancelled",
  );

  // A reload of the exact URL keeps the tab and the filter and starts from
  // the first bounded batch again.
  await connectOn(page, page.url());
  const reloaded = page.getByRole("region", {
    name: "自动化执行记录",
    exact: true,
  });
  await expect(reloaded).toBeVisible();
  await expect(page.getByLabel("定义")).toHaveValue(DEFINITION_ID);
  await expect(page.getByLabel("结果", { exact: true })).toHaveValue(
    "cancelled",
  );
  await expect(
    reloaded.getByRole("cell", { name: "已取消", exact: true }),
  ).toHaveCount(20);
});

test("[PATCH-20261215-1] execution records scroll through three real batches and keep expanded rows on desktop and narrow", async ({
  page,
}) => {
  await publishDefinition(page, {
    sourceScope: "电影",
    name: "Scroll records workspace",
  });
  await enableDefinitionFromEdit(page);
  await connectOn(page, "/operations/automation");
  const seeded = await page.request.post(
    "/__harness__/seed-automation-record-page?runs=45",
  );
  expect(seeded.ok()).toBe(true);
  const seededBody = (await seeded.json()) as {
    readonly recordTotal?: number;
    readonly emitted?: string[];
  };
  expect(seededBody.emitted?.length ?? 0).toBe(45);
  expect(seededBody.recordTotal ?? 0).toBeGreaterThan(40);
  const expectedTotal = seededBody.recordTotal!;
  const api = recordApiCalls(page);

  for (const width of [1536, 390]) {
    await page.setViewportSize({ width, height: width === 1536 ? 1024 : 844 });
    await connectOn(page, "/operations/automation?tab=records");
    const region = page.getByRole("region", {
      name: "自动化执行记录",
      exact: true,
    });
    await expect(region).toBeVisible();
    const rows = region.locator("tbody tr.mf-automation-record-row");
    await expect(rows).toHaveCount(20);
    await expect(
      region.getByText(`共 ${expectedTotal} 条执行记录`),
    ).toBeVisible();
    await expect(
      region.getByRole("button", { name: /上一页|下一页/ }),
    ).toHaveCount(0);
    await expect(region.getByText(/还有更多，请翻页/)).toHaveCount(0);

    const firstToggle = rows.first().getByRole("button");
    await firstToggle.click();
    await expect(firstToggle).toHaveAttribute("aria-expanded", "true");
    const detailId = await firstToggle.getAttribute("aria-controls");
    const detail = region.locator(`[id="${detailId}"]`);
    await expect(detail).toBeVisible();
    const readIds = () =>
      rows.evaluateAll((items) =>
        items.map(
          (row) => row.getAttribute("data-automation-record-row") ?? "",
        ),
      );
    const firstBatchIds = await readIds();
    expect(firstBatchIds).toHaveLength(20);
    expect(new Set(firstBatchIds).size).toBe(20);

    await region
      .locator(".mf-automation-load-sentinel")
      .scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(40);
    expect((await readIds()).slice(0, 20)).toEqual(firstBatchIds);
    await expect(firstToggle).toHaveAttribute("aria-expanded", "true");
    await expect(detail).toBeVisible();

    let loaded = await rows.count();
    for (let step = 0; step < 8 && loaded < expectedTotal; step += 1) {
      const sentinel = region.locator(".mf-automation-load-sentinel");
      if ((await sentinel.count()) === 0) break;
      await sentinel.scrollIntoViewIfNeeded();
      await expect.poll(() => rows.count()).toBeGreaterThan(loaded);
      loaded = await rows.count();
      await expect(firstToggle).toHaveAttribute("aria-expanded", "true");
      await expect(detail).toBeVisible();
    }
    await expect(rows).toHaveCount(expectedTotal);
    const allIds = await readIds();
    expect(new Set(allIds).size).toBe(allIds.length);
    expect(allIds.slice(0, 20)).toEqual(firstBatchIds);
    await expect(firstToggle).toHaveAttribute("aria-expanded", "true");
    await expect(detail).toBeVisible();
    await expect(region.locator(".mf-automation-load-sentinel")).toHaveCount(0);
    const countBeforeIdle = api.filter(
      (call) => call.path === "/api/operations/automation/records",
    ).length;
    await page.waitForTimeout(300);
    expect(
      api.filter((call) => call.path === "/api/operations/automation/records")
        .length,
    ).toBe(countBeforeIdle);
    expect(new URL(page.url()).searchParams.has("cursor")).toBe(false);
    expect(
      api.filter(
        (call) =>
          call.method !== "GET" &&
          call.path.startsWith("/api/operations/automation/"),
      ),
    ).toEqual([]);
  }
});

test("a technical record preserves original results without a generic retry entry", async ({
  page,
}) => {
  await page.request.post("/__harness__/seed-run-once-mixed-scope?conflict=0");
  await publishDefinition(page, {
    sourceScope: "电影",
    name: "Handled records workspace",
  });
  const discoveryId = await runOnceFromList(page, "Handled records workspace");
  const executed = await page.request.post(
    `/__harness__/run-automation-run-once-worker?discoveryId=${discoveryId}&failureFixture=one`,
  );
  const body = await executed.json();
  expect(body.advanced, JSON.stringify(body)).toBe(true);
  const executionBody = {
    taskId: body.taskId as string,
    failedItemIds: body.failedItemIds as string[],
    successItemIds: body.successItemIds as string[],
    failedItemId: body.failedItemIds[0] as string,
    successItemId: body.successItemIds[0] as string,
  };
  expect(executionBody.taskId).toBeTruthy();
  expect(executionBody.failedItemId).toBeTruthy();

  // Every checkpoint of this journey reads the *same* original population
  // through the real records read. The numeric total must never change and the
  // handling state must progress truthfully: analysis and plan preparation are
  // not resolution, and the follow-up execution is not a second original run.
  const evidence = async () => {
    const response = await page.request.get(
      `/__harness__/automation-record-evidence?definitionId=${DEFINITION_ID}&runId=${executionBody.taskId}`,
    );
    return (await response.json()) as {
      readonly available: boolean;
      readonly total: number;
      readonly population: readonly string[];
      readonly record: {
        readonly status: string;
        readonly organized: boolean;
        readonly successItems: number;
        readonly reachedItemBound: boolean;
      } | null;
      readonly handling?: {
        readonly state: string;
        readonly affectedItems: number;
        readonly resolvedItems: number;
        readonly unresolvedItems: number;
      } | null;
      readonly failureEvidence?: {
        readonly failedItems: number;
        readonly effects: {
          readonly none: number;
          readonly known: number;
          readonly uncertain: number;
          readonly partial: number;
        };
      } | null;
    };
  };

  // Read Automation *before* the recovery: the original mixed result is
  // published as a historical fact with its failure stage and its handling
  // state, and no local recovery control is offered.
  await connectOn(page, "/operations/automation");
  await page.getByRole("button", { name: "执行记录" }).click();
  const region = page.getByRole("region", {
    name: "自动化执行记录",
    exact: true,
  });
  await expect(region).toBeVisible();
  await page.getByLabel("定义").fill(DEFINITION_ID);
  await page.getByLabel("定义").press("Enter");
  await expect(region.getByText(/共 \d+ 条执行记录/)).toBeVisible();
  const initial = await evidence();
  expect(initial.available, JSON.stringify(initial)).toBe(true);
  // The baseline is this spec's own filtered population: the shared harness
  // carries other journeys' admitted runs, so the invariant proven below is
  // that *this* population never grows during recovery, not a fixed number.
  expect(initial.total).toBeGreaterThan(0);
  expect(initial.population).toContain(discoveryId);
  expect(initial.record?.status).toBe("completed");
  expect(initial.record?.successItems).toBe(1);
  // The single original zero-effect failure keeps its own known effect and is
  // explicitly not yet handled.
  expect(initial.failureEvidence?.effects.none).toBe(1);
  expect(initial.failureEvidence?.effects.partial).toBe(0);
  expect(initial.failureEvidence?.effects.uncertain).toBe(0);
  expect(initial.handling?.affectedItems).toBe(1);
  expect(initial.handling?.resolvedItems).toBe(0);
  // The row tells the operator *why* it failed, with the concrete bounded
  // reason and the known per-item effects, and offers no local command.
  const ownRow = region
    .getByRole("row")
    .filter({ hasText: "Handled records workspace" });
  const detailToggle = ownRow.getByRole("button", {
    name: "Handled records workspace",
    exact: true,
  });
  await detailToggle.click();
  await expect(detailToggle).toHaveAttribute("aria-expanded", "true");
  const detailId = await detailToggle.getAttribute("aria-controls");
  const ownDetails = page.locator(`[id="${detailId}"]`);
  // Slice 48 RO-4: the record badge reads the flow status — "已完成" — while
  // the statement and its reminder carry the independent file facts.
  await expect(ownRow.getByText("已完成", { exact: true })).toBeVisible();
  await expect(
    ownDetails.getByText(/本次已结束。成功 1；失败 1。/),
  ).toBeVisible();
  await expect(
    ownDetails.getByText(/有 1 个文件未整理成功，具体原因在该任务的文件详情中/),
  ).toBeVisible();
  await expect(
    ownDetails.getByText(/后续处理|恢复|Storage failure|阶段：/),
  ).toHaveCount(0);
  await expect(
    region.getByRole("button", { name: /重新分析|暂停|继续|取消|运行一次/ }),
  ).toHaveCount(0);

  // Slice46 technical failures have no generic Web retry entry. Preserve
  // actual effects/history, and prove that reads cannot replay a sibling.
  await connectOn(
    page,
    `/operations?run=${executionBody.taskId}&item=${executionBody.failedItemId}`,
  );
  const recovery = page.getByRole("region", { name: "条目证据" });
  // The failed item reads as its own factual history; the concrete reason sits
  // in the upper evidence block instead of a standing technical tutorial.
  const result = recovery.getByRole("definition").filter({
    has: page.getByText("处理失败", { exact: true }),
  });
  await expect(result.getByText("处理失败", { exact: true })).toBeVisible();
  await expect(
    result.getByText("存储操作未完成。", { exact: true }),
  ).toBeVisible();
  await expect(
    recovery.getByRole("button", {
      name: /保存并重新分析|生成计划摘要|重试/,
    }),
  ).toHaveCount(0);
  expect(await evidence()).toEqual(initial);
  const state = await (
    await page.request.get(
      `/__harness__/task-item-recovery-state?itemId=${executionBody.failedItemId}`,
    )
  ).json();
  expect(state.sourceExists).toBe(true);
  expect(state.successSourceExists).toBe(false);
});

test("two technical failures retain independent evidence without false resolution", async ({
  page,
}, testInfo) => {
  // The real Run once journey fails TWO items before effects. Current Task
  // Center retains technical history without a generic retry entry.
  await page.request.post("/__harness__/seed-run-once-two-failure-scope");
  await publishDefinition(page, {
    sourceScope: "电影",
    name: "Subset records workspace",
  });
  const discoveryId = await runOnceFromList(page, "Subset records workspace");
  const executed = await page.request.post(
    `/__harness__/run-automation-run-once-worker?discoveryId=${discoveryId}&failureFixture=two`,
  );
  const body = await executed.json();
  expect(body.advanced, JSON.stringify(body)).toBe(true);
  const executionBody = {
    taskId: body.taskId as string,
    failedItemIds: body.failedItemIds as string[],
    successItemIds: body.successItemIds as string[],
    failedItemId: body.failedItemIds[0] as string,
    successItemId: body.successItemIds[0] as string,
  };
  expect(executionBody.taskId).toBeTruthy();
  expect(executionBody.failedItemIds?.length).toBe(2);
  expect(executionBody.successItemIds?.length).toBe(1);
  const taskId = executionBody.taskId ?? "";
  const failedItemIds = executionBody.failedItemIds ?? [];
  const recoverOnly = failedItemIds[0];

  const evidence = async () => {
    const response = await page.request.get(
      `/__harness__/automation-record-evidence?definitionId=${DEFINITION_ID}&runId=${taskId}`,
    );
    return (await response.json()) as {
      readonly available: boolean;
      readonly total: number;
      readonly population: readonly string[];
      readonly record: {
        readonly status: string;
        readonly successItems: number;
      } | null;
      readonly handling?: {
        readonly state: string;
        readonly affectedItems: number;
        readonly resolvedItems: number;
        readonly unresolvedItems: number;
      } | null;
      readonly failureEvidence?: {
        readonly failedItems: number;
        readonly partialItems: number;
        readonly effects: {
          readonly none: number;
          readonly known: number;
          readonly uncertain: number;
          readonly partial: number;
        };
      } | null;
    };
  };

  // Checkpoint A — both original failures are durable, each with its own
  // known zero effect (never a fabricated partial/unknown classification).
  const initial = await evidence();
  expect(initial.available, JSON.stringify(initial)).toBe(true);
  expect(initial.total).toBeGreaterThan(0);
  expect(initial.record?.status).toBe("completed");
  expect(initial.record?.successItems).toBe(1);
  expect(initial.failureEvidence?.failedItems).toBe(2);
  expect(initial.failureEvidence?.effects.none).toBe(2);
  expect(initial.failureEvidence?.effects.partial).toBe(0);
  expect(initial.failureEvidence?.effects.uncertain).toBe(0);
  expect(initial.handling?.affectedItems).toBe(2);
  expect(initial.handling?.resolvedItems).toBe(0);

  // The records row publishes both original reasons and no completion claim.
  await connectOn(page, "/operations/automation");
  const recordReads = recordApiCalls(page);
  await page.getByRole("button", { name: "执行记录" }).click();
  const region = page.getByRole("region", {
    name: "自动化执行记录",
    exact: true,
  });
  await expect(region).toBeVisible();
  await page.getByLabel("定义").fill(DEFINITION_ID);
  await page.getByLabel("定义").press("Enter");
  const ownRow = region
    .getByRole("row")
    .filter({ hasText: "Subset records workspace" });
  const detailToggle = ownRow.getByRole("button", {
    name: "Subset records workspace",
    exact: true,
  });
  await detailToggle.click();
  await expect(detailToggle).toHaveAttribute("aria-expanded", "true");
  const detailId = await detailToggle.getAttribute("aria-controls");
  const ownDetails = page.locator(`[id="${detailId}"]`);
  // Slice 48 RO-4: the record badge reads the flow status — "已完成" — and
  // the statement carries the independent file facts.
  await expect(ownRow.getByText("已完成", { exact: true })).toBeVisible();
  await expect(
    ownDetails.getByText(/本次已结束。成功 1；失败 2。/),
  ).toBeVisible();
  await expect(
    ownDetails.getByText(/有 2 个文件未整理成功，具体原因在该任务的文件详情中/),
  ).toBeVisible();
  // Slice 48 RO-4: the retired failed-record 失败原因 section is gone;
  // the detail keeps the result/window and next-step headings.
  await expect(ownDetails.getByRole("heading")).toHaveCount(2);
  await expect(
    ownDetails.getByText(/后续处理|恢复|Storage failure|阶段：/),
  ).toHaveCount(0);

  for (const width of [1536, 390]) {
    await page.setViewportSize({ width, height: width === 1536 ? 1024 : 844 });
    const reminder = ownDetails.getByText(
      /有 2 个文件未整理成功，具体原因在该任务的文件详情中/,
    );
    await reminder.scrollIntoViewIfNeeded();
    await expect(reminder).toBeInViewport();
    const nextStep = ownDetails.getByText(
      "本次无需修复；文件结果不代表来源文件已全部处理",
    );
    await nextStep.scrollIntoViewIfNeeded();
    await expect(nextStep).toBeInViewport();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    ).toBe(true);
    await page.screenshot({
      fullPage: true,
      path: testInfo.outputPath(`records-technical-${width}.png`),
    });
  }
  expect(recordReads.every((request) => request.method === "GET")).toBe(true);

  // Both failures remain factual history. No unsupported technical recovery
  // control can hide one sibling or turn this partial run into success.
  await connectOn(page, `/operations?run=${taskId}&item=${recoverOnly}`);
  const recovery = page.getByRole("region", { name: "条目证据" });
  const result = recovery.getByRole("definition").filter({
    has: page.getByText("处理失败", { exact: true }),
  });
  await expect(result.getByText("处理失败", { exact: true })).toBeVisible();
  await expect(
    result.getByText("存储操作未完成。", { exact: true }),
  ).toBeVisible();
  await expect(
    recovery.getByRole("button", {
      name: /保存并重新分析|生成计划摘要|重试/,
    }),
  ).toHaveCount(0);
  expect(await evidence()).toEqual(initial);
  for (const itemId of failedItemIds) {
    const state = await (
      await page.request.get(
        `/__harness__/task-item-recovery-state?itemId=${itemId}`,
      )
    ).json();
    expect(state.sourceExists).toBe(true);
    expect(state.successSourceExists).toBe(false);
  }
});

test("the id-ordered task list retains real latest results", async ({
  page,
}) => {
  const api = recordApiCalls(page);
  // Two definitions, one of which is genuinely run once and one that is never
  // run. ID ordering must not hide the manual result or fabricate a result
  // for the never-run definition.
  const manualId = await publishDefinition(page, {
    sourceScope: "电影",
    name: "a-review-manual",
  });
  const discoveryId = await runOnceFromList(page, "a-review-manual");
  const executed = await page.request.post(
    `/__harness__/run-automation-run-once-worker?discoveryId=${discoveryId}`,
  );
  const executionBody = await executed.json();
  expect(executionBody.status, JSON.stringify(executionBody)).toBe("completed");
  expect(executionBody.taskId).toBeTruthy();

  // A second definition published *after* the manual run and never executed.
  const neverId = await publishDefinition(page, {
    sourceScope: "电影",
    name: "z-review-never",
  });
  const publishedIds = [manualId, neverId];
  for (let probe = 0; probe < 8; probe += 1) {
    if (
      publishedIds.some(
        (id, index) => index > 0 && id < publishedIds[index - 1],
      )
    ) {
      break;
    }
    publishedIds.push(
      await publishDefinition(page, {
        sourceScope: "电影",
        name: `m-review-probe-${probe}`,
      }),
    );
  }

  await connectOn(page, "/operations/automation?sort=latest");
  await expect(page.getByText("a-review-manual")).toBeVisible();
  await expect(page.getByText("z-review-never")).toBeVisible();
  // The manual definition publishes its real admitted result.
  const manualRow = page
    .getByRole("row")
    .filter({ hasText: "a-review-manual" });
  await expect(manualRow.getByText(/手动运行一次/)).toBeVisible();
  const neverRow = page.getByRole("row").filter({ hasText: "z-review-never" });
  await expect(neverRow.getByText("尚无执行")).toBeVisible();

  // Rows follow the exact generated ID order even when it differs from
  // publication order; every list read asks for that server ordering.
  await expect
    .poll(async () => {
      const rowIds = await page
        .locator("[data-automation-definition-row]")
        .evaluateAll((rows) =>
          rows.map((row) => row.getAttribute("data-automation-definition-row")),
        );
      return rowIds.join(",");
    })
    .toBe([...publishedIds].sort().join(","));
  expect(
    publishedIds.some((id, index) => index > 0 && id < publishedIds[index - 1]),
  ).toBe(true);
  const listCalls = api.filter(
    (call) =>
      call.method === "GET" &&
      call.path === "/api/operations/automation/task-definitions",
  );
  expect(listCalls.length).toBeGreaterThan(0);
  for (const call of listCalls) {
    const params = new URL(call.url).searchParams;
    expect(params.get("sort")).toBe("id");
    expect(params.get("limit")).toBe("20");
  }
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: "z-review-never" })
      .getByText("尚无执行"),
  ).toBeVisible();
  // The manual row still reports the real admitted result.
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: "a-review-manual" })
      .getByText(/手动运行一次/),
  ).toBeVisible();
});

test("a healthy empty history reads as no execution, not unavailable", async ({
  page,
}) => {
  // A definition identity with no admission of its own: earlier journeys in
  // this file execute other definition IDs, and admitted history belongs to
  // the definition that produced it.
  await publishDefinition(page, {
    sourceScope: "电影",
    name: "Never-run workspace",
  });
  // The reset above removed every other definition and this one has been
  // published but never executed: the durable admitted-run read succeeds and
  // is simply empty. That is a legitimate "no execution yet" state, never an
  // unreadable history and never a fabricated run.
  await connectOn(page, "/operations/automation");
  await expect(page.getByText("Never-run workspace")).toBeVisible();
  const ownRow = page
    .getByRole("row")
    .filter({ hasText: "Never-run workspace" });
  await expect(ownRow.getByText("尚无执行")).toBeVisible();
  await expect(ownRow.getByText("最近结果不可用")).toHaveCount(0);
  // The four cards stay available: an empty history is a real zero population,
  // not an unavailable read.
  await expect(
    page.getByRole("region", { name: "自动化统计" }).getByText(/已启用 \d+/),
  ).toBeVisible();
  await expect(page.getByText(/指标暂不可用/)).toHaveCount(0);
});

test("the success-rate card uses the completed-plus-failed Task-flow denominator", async ({
  page,
}, testInfo) => {
  const metricsRequest = async () => {
    const response = await page.request.get(
      "/api/operations/automation/metrics",
      { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
    );
    expect(response.ok()).toBe(true);
    return (await response.json()) as {
      readonly available: boolean;
      readonly monthToDateAdmitted: number;
      readonly evaluatedCount: number;
      readonly completedCount: number;
      readonly monthToDateFailed: number;
      readonly monthToDateCancelled: number;
      readonly monthToDateTerminal: number;
      readonly monthToDateActive: number;
      readonly successRate: number | null;
    };
  };

  const before = await metricsRequest();
  await publishDefinition(page, {
    sourceScope: "电影",
    name: "Success-rate workspace",
  });
  const discoveryId = await runOnceFromList(page, "Success-rate workspace");
  const executed = await page.request.post(
    `/__harness__/run-automation-run-once-worker?discoveryId=${discoveryId}`,
  );
  const executionBody = await executed.json();
  expect(executionBody.status, JSON.stringify(executionBody)).toBe("completed");

  const after = await metricsRequest();
  // One real Run once completed.  The evaluated denominator and completed
  // numerator both gain exactly one Task; cancelled/active work stays outside
  // the rate.  The rate is never derived from the all-ended population.
  expect(after.monthToDateAdmitted).toBe(before.monthToDateAdmitted + 1);
  expect(after.evaluatedCount).toBe(before.evaluatedCount + 1);
  expect(after.completedCount).toBe(before.completedCount + 1);
  expect(after.monthToDateFailed).toBe(before.monthToDateFailed);
  expect(after.monthToDateCancelled).toBe(before.monthToDateCancelled);
  expect(after.monthToDateTerminal).toBe(before.monthToDateTerminal + 1);
  expect(after.monthToDateActive).toBe(before.monthToDateActive);
  expect(after.successRate).not.toBeNull();
  expect(after.successRate as number).toBeCloseTo(
    after.completedCount / after.evaluatedCount,
    12,
  );

  await connectOn(page, "/operations/automation");
  const statistics = page.getByRole("region", { name: "自动化统计" });
  const denominatorText = new RegExp(
    `评估 ${after.evaluatedCount} 次 · 已结束 ${after.monthToDateTerminal} 次`,
  );
  const rateText = `${Math.round((after.successRate as number) * 100)}%`;

  for (const viewport of [
    { width: 1536, height: 1024, name: "desktop" },
    { width: 390, height: 844, name: "narrow" },
  ]) {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    const denominator = statistics.getByText(denominatorText);
    await expect(denominator).toBeVisible();
    await expect(statistics.getByText(rateText, { exact: true })).toBeVisible();
    await denominator.scrollIntoViewIfNeeded();
    await expect(denominator).toBeInViewport();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    ).toBe(true);
    await page.screenshot({
      fullPage: true,
      path: testInfo.outputPath(`automation-rate-${viewport.name}.png`),
    });
  }
});

test("the workspace keeps narrow and wide layouts usable", async ({
  page,
}, testInfo) => {
  await publishDefinition(page, {
    sourceScope: "电影",
    name: "Responsive workspace",
  });
  await connectOn(page, "/operations/automation");
  await expect(page.getByText("Responsive workspace")).toBeVisible();

  await page.setViewportSize({ width: 375, height: 720 });
  await expect(page.getByText("自动化任务数", { exact: true })).toBeVisible();
  await expect(page.getByText("Responsive workspace")).toBeVisible();
  await page.getByRole("main").screenshot({
    path: testInfo.outputPath("automation-workspace-narrow.png"),
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByText("自动化任务数", { exact: true })).toBeVisible();
  await page.getByRole("main").screenshot({
    path: testInfo.outputPath("automation-workspace-wide.png"),
  });

  // Slice47 moves the shared three-field form into System Settings; the
  // published target and actual consumer adoption remain visible there.
  await expect(page.getByRole("button", { name: "全局设置" })).toHaveCount(0);
  await page.getByRole("link", { name: "Configuration", exact: true }).click();
  const settingsPanel = page.getByRole("region", { name: "系统运行设置" });
  await expect(settingsPanel).toBeVisible();
  await settingsPanel.getByText("诊断标识", { exact: true }).click();
  await expect(settingsPanel.getByText("已发布目标")).toBeVisible();
  await expect(settingsPanel.getByLabel(/Worker 轮询间隔/)).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Worker 轮询采用情况" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/configuration$/);
});

test("[PATCH-20261215-1] 自动化任务列表失败重试保留操作员最后读到的行与偏移", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await publishDefinition(page, { name: "PATCH restore template" });
  const templateResponse = await page.request.get(
    "/api/operations/automation/task-definitions?sort=id&limit=10",
  );
  expect(templateResponse.ok()).toBe(true);
  const templateBody = (await templateResponse.json()) as Record<
    string,
    unknown
  >;
  await page.setViewportSize({ width: 1440, height: 620 });
  const writes: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/") && request.method() !== "GET") {
      writes.push(`${request.method()} ${url.pathname}`);
    }
  });
  const templateItems = templateBody.items as Record<string, unknown>[];
  expect(templateItems.length).toBeGreaterThan(0);
  const templateItem = templateItems[0]!;
  const oldId = String(templateItem.id ?? "");
  const cloneItem = (id: string, name: string): Record<string, unknown> => {
    const cloned = JSON.parse(
      JSON.stringify(templateItem).replaceAll(oldId, id),
    ) as Record<string, unknown>;
    cloned.id = id;
    cloned.name = name;
    return cloned;
  };
  const makeItem = (index: number, prefix = "auto-row") =>
    cloneItem(
      `${prefix}-${String(index).padStart(3, "0")}`,
      `Auto ${prefix} ${index}`,
    );
  const baseItems = Array.from({ length: 40 }, (_, index) => makeItem(index));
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
  let mode: Scenario = "first-click";
  let phase: "initial" | "restore" | "retry" = "initial";
  let failed = false;
  let dataset = baseItems;
  let hold: Promise<void> | undefined;
  let releaseHold: (() => void) | undefined;
  let prepend = false;
  const requests: { cursor: string | null }[] = [];
  await page.route(
    "**/api/operations/automation/task-definitions?*",
    async (route) => {
      const url = new URL(route.request().url());
      const cursor = url.searchParams.get("cursor");
      requests.push({ cursor });
      const userMode = userModes.has(mode);
      const afterScrollFailure = afterScrollFailureModes.has(mode);
      if (phase === "restore" && !userMode && !failed) {
        const failingCursor = mode.startsWith("second") ? "cursor-20" : null;
        if (cursor === failingCursor) {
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
      if (phase === "restore" && userMode && cursor === null && hold) {
        await hold;
      }
      if (prepend && phase === "retry" && cursor === null) {
        prepend = false;
        dataset = [
          makeItem(0, "aaa-row"),
          makeItem(1, "aaa-row"),
          makeItem(2, "aaa-row"),
          ...baseItems,
        ];
      }
      const start =
        cursor === null ? 0 : Number(cursor.slice("cursor-".length));
      if (!Number.isFinite(start) || start < 0 || start > dataset.length) {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "invalid_request" } }),
        });
        return;
      }
      const slice = dataset.slice(start, start + 20);
      const nextIndex = start + slice.length;
      const next = nextIndex < dataset.length ? `cursor-${nextIndex}` : null;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ...templateBody,
          items: slice,
          total: dataset.length,
          truncated: next !== null,
          next_cursor: next,
          previous_cursor:
            start > 0 ? `cursor-${Math.max(0, start - 20)}` : null,
          latestAdmittedRuns: {},
        }),
      });
    },
  );
  const visibleAnchor = () =>
    page.evaluate(() => {
      const nodes = Array.from(
        document.querySelectorAll<HTMLElement>(
          "tr[data-automation-definition-row]",
        ),
      );
      for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        if (rect.height > 0 && rect.bottom > 0) {
          return {
            id: node.getAttribute("data-automation-definition-row"),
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
      dataset = baseItems;
      prepend = !userMode;
      hold = undefined;
      releaseHold = undefined;
      await page.goto("/operations/automation");
      const rows = page.locator("tr[data-automation-definition-row]");
      await expect(rows).toHaveCount(20);
      const sentinel = page.locator(".mf-automation-load-sentinel");
      await sentinel.scrollIntoViewIfNeeded();
      await expect(rows).toHaveCount(40, { timeout: 8_000 });
      const anchor = rows.nth(userMode || afterScrollFailure ? 20 : 27);
      const anchorId = await anchor.getAttribute(
        "data-automation-definition-row",
      );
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
      await expect(page).toHaveURL(/\/operations\/automation$/);
      const configuration = page.getByRole("link", {
        name: "Configuration",
        exact: true,
      });
      if (userMode) {
        await expect(rows).toHaveCount(40);
        await expect(configuration).toBeFocused();
        await page.waitForTimeout(300);
        const beforeScroll = await page.evaluate(() => window.scrollY);
        if (nextMode === "wheel") {
          await page.mouse.move(700, 320);
          await page.mouse.wheel(0, -320);
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeLessThan(beforeScroll - 80);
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
        await expect(rows).toHaveCount(40);
        await page.waitForTimeout(280);
        const restoredAnchor = await visibleAnchor();
        expect(restoredAnchor?.id).toBe(userAnchor?.id);
        expect(
          Math.abs((restoredAnchor?.top ?? 0) - (userAnchor?.top ?? 0)),
        ).toBeLessThanOrEqual(4);
      } else if (afterScrollFailure) {
        await expect(rows).toHaveCount(40);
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
          await page.mouse.move(700, 320);
          await page.mouse.wheel(0, -320);
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeLessThan(beforeScroll - 80);
        }
        await page.waitForTimeout(450);
        const userAnchor = await visibleAnchor();
        expect(userAnchor).not.toBeNull();
        await expect(
          page.getByText("清单读取失败", { exact: true }),
        ).toBeVisible();
        await expect(rows).toHaveCount(0);
        phase = "retry";
        const beforeRetry = requests.length;
        await page
          .getByRole("button", { name: "重新读取", exact: true })
          .click();
        await expect(rows).toHaveCount(40, { timeout: 8_000 });
        await expect
          .poll(() => requests.slice(beforeRetry).map((item) => item.cursor))
          .toEqual([null, "cursor-20"]);
        const restored = page.locator(
          `tr[data-automation-definition-row="${userAnchor!.id}"]`,
        );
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
          page.getByText("清单读取失败", { exact: true }),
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
        await expect(rows).toHaveCount(40, { timeout: 8_000 });
        const restored = page.locator(
          `tr[data-automation-definition-row="${anchorId}"]`,
        );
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
          page.getByText("清单读取失败", { exact: true }),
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
        await expect(rows).toHaveCount(40, { timeout: 8_000 });
        await expect
          .poll(() => requests.slice(beforeRetry).map((item) => item.cursor))
          .toEqual([null, "cursor-20"]);
        const restored = page.locator(
          `tr[data-automation-definition-row="${anchorId}"]`,
        );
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
          "data-automation-definition-row",
          "aaa-row-000",
        );
      }
      await page.waitForTimeout(160);
      if (!userMode) {
        await page.reload();
        await expect(rows).toHaveCount(20);
        await expect(rows.first()).toHaveAttribute(
          "data-automation-definition-row",
          "aaa-row-000",
        );
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
      }
    }
  } finally {
    releaseHold?.();
    await page.unroute("**/api/operations/automation/task-definitions?*");
  }
  expect(writes).toEqual([]);
});

test("[PATCH-20261215-1] 自动化任务列表恢复定位保留滚动（桌面与窄屏减动效）", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await publishDefinition(page, {
    name: "PATCH automation return scroll template",
  });
  const templateResponse = await page.request.get(
    "/api/operations/automation/task-definitions?sort=id&limit=1",
  );
  expect(templateResponse.ok()).toBe(true);
  const templateBody = (await templateResponse.json()) as Record<
    string,
    unknown
  >;
  const templateItems = templateBody.items as Record<string, unknown>[];
  expect(templateItems.length).toBeGreaterThan(0);
  const templateItem = templateItems[0]!;
  const oldId = String(templateItem.id ?? "");
  const cloneItem = (id: string): Record<string, unknown> => {
    const cloned = JSON.parse(
      JSON.stringify(templateItem).replaceAll(oldId, id),
    ) as Record<string, unknown>;
    cloned.id = id;
    cloned.name = `Scroll task ${id}`;
    return cloned;
  };
  const realItems = templateItems.slice(0, 3);
  const dataset = [
    ...realItems,
    ...Array.from({ length: 40 - realItems.length }, (_, index) =>
      cloneItem(
        `scroll-row-${String(index + realItems.length).padStart(3, "0")}`,
      ),
    ),
  ];
  const definitionName = (id: string) =>
    String(dataset.find((item) => item.id === id)?.name ?? "");
  const firstCursor = "cursor-20";
  let requests: (string | null)[] = [];
  let resolved = 0;
  let hold: {
    readonly value: string | null;
    readonly fail: boolean;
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
    hold = { value, fail, markReached, promise };
    return {
      reached,
      release: () => {
        if (hold?.promise === promise) hold = null;
        releaseHold();
      },
    };
  };
  await page.route(
    "**/api/operations/automation/task-definitions?*",
    async (route) => {
      const url = new URL(route.request().url());
      const cursor = url.searchParams.get("cursor");
      requests.push(cursor);
      const waiting = hold;
      if (waiting !== null && waiting.value === cursor) {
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
        cursor === null
          ? 0
          : cursor.startsWith("cursor-")
            ? Number(cursor.slice("cursor-".length))
            : -1;
      if (!Number.isFinite(start) || start < 0 || start > dataset.length) {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "invalid_request" } }),
        });
        resolved += 1;
        return;
      }
      const slice = dataset.slice(start, start + 20);
      const nextIndex = start + slice.length;
      const next = nextIndex < dataset.length ? `cursor-${nextIndex}` : null;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ...templateBody,
          items: slice,
          total: dataset.length,
          truncated: next !== null,
          next_cursor: next,
          previous_cursor:
            start > 0 ? `cursor-${Math.max(0, start - 20)}` : null,
          latestAdmittedRuns: {},
        }),
      });
      resolved += 1;
    },
  );
  const writes: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      request.method() === "POST" &&
      url.pathname === "/api/operations/automation/definitions/schedule-preview"
    ) {
      return;
    }
    if (url.pathname.startsWith("/api/") && request.method() !== "GET") {
      writes.push(`${request.method()} ${url.pathname}`);
    }
  });
  const rowSelector = "tr[data-automation-definition-row]";
  const idAttribute = "data-automation-definition-row";
  const listUrl = "/operations/automation";
  const rows = page.locator(rowSelector);
  const capture = () =>
    captureVisibleInventoryRows(page, rowSelector, idAttribute);
  const resetAnchor = async () => {
    await rows
      .nth(27)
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
      await page.goto(listUrl);
      await expect(rows).toHaveCount(20);
      const sentinel = page.locator(".mf-automation-load-sentinel");
      await sentinel.scrollIntoViewIfNeeded();
      await expect(rows).toHaveCount(40, { timeout: 8_000 });
      await resetAnchor();
      const start = await capture();
      expect(start.rows.length).toBeGreaterThan(0);

      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === listUrl,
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

      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      await movePointer(viewport.width, viewport.height);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === listUrl,
      );
      await rows.nth(27).waitFor({ state: "attached", timeout: 5_000 });
      await page.mouse.wheel(0, -240);
      await expect
        .poll(async () => (await capture()).scrollY)
        .toBeLessThan(start.scrollY - 100);
      const immediateDuring = await capture();
      await page.waitForTimeout(480);
      const immediateSettled = await capture();
      expectRequests();
      expectSameVisibleInventoryRows(immediateSettled, stableScroll);
      expectSameVisibleInventoryRows(immediateDuring, immediateSettled, 4);

      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      const controlGate = armHold(firstCursor);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === listUrl,
      );
      await controlGate.reached;
      await expect(rows).toHaveCount(40);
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
        (url) => `${url.pathname}${url.search}` === listUrl,
      );
      await duringGate.reached;
      await expect(rows).toHaveCount(40);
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

      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      const pageControlGate = armHold(firstCursor);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === listUrl,
      );
      await pageControlGate.reached;
      await expect(rows).toHaveCount(40);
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
        (url) => `${url.pathname}${url.search}` === listUrl,
      );
      await pageDuringGate.reached;
      await expect(rows).toHaveCount(40);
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

      const verifyOpenedCard = async (page: Page, focus: FocusedRowControl) => {
        await page.keyboard.press("Enter");
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        await expect(dialog.getByLabel(/任务名称/)).toHaveValue(
          definitionName(focus.rowId),
        );
        await expect(
          page.getByRole("dialog", { name: "编辑自动化任务" }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
      };

      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      const afterFocusGate = armHold(firstCursor);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === listUrl,
      );
      await afterFocusGate.reached;
      await expect(rows).toHaveCount(40);
      afterFocusGate.release();
      await waitReleased();
      expectRequests();
      const afterFocus = await focusRowControlByTab(
        page,
        rowSelector,
        idAttribute,
      );
      const afterKeyboard = await captureKeyboardInventoryState(
        page,
        rowSelector,
        idAttribute,
      );
      expect(afterKeyboard.focus).toEqual(afterFocus);
      expect(afterKeyboard.focus?.fullyVisible).toBe(true);
      await verifyOpenedCard(page, afterFocus);

      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      const duringFocusGate = armHold(firstCursor);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === listUrl,
      );
      await duringFocusGate.reached;
      await expect(rows).toHaveCount(40);
      const duringFocus = await focusRowControlByTab(
        page,
        rowSelector,
        idAttribute,
      );
      const duringKeyboard = await captureKeyboardInventoryState(
        page,
        rowSelector,
        idAttribute,
      );
      await page.waitForTimeout(190);
      duringFocusGate.release();
      await waitReleased();
      expectRequests();
      const duringKeyboardSettled = await captureKeyboardInventoryState(
        page,
        rowSelector,
        idAttribute,
      );
      expectSameKeyboardInventoryState(duringKeyboardSettled, afterKeyboard);
      expectSameKeyboardInventoryState(duringKeyboard, afterKeyboard, 4);
      await verifyOpenedCard(page, duringFocus);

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
          rowSelector,
          idAttribute,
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

      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      const firstFailGate = armHold(null, true);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === listUrl,
      );
      await expect(rows).toHaveCount(40);
      await firstFailGate.reached;
      const firstFailFocus = await focusRowControlByTab(
        page,
        rowSelector,
        idAttribute,
      );
      const firstFailMoved = await captureKeyboardInventoryState(
        page,
        rowSelector,
        idAttribute,
      );
      await page.waitForTimeout(190);
      firstFailGate.release();
      await expect(
        page.getByText("清单读取失败", { exact: true }),
      ).toBeVisible();
      await expect(rows).toHaveCount(0);
      expect(requests).toEqual([null]);
      await verifyRetryKeepsKeyboardPosition(firstFailMoved, firstFailFocus);

      await resetAnchor();
      requests = [];
      resolved = 0;
      await enterSettingsFromInventory(page);
      const secondFailGate = armHold(firstCursor, true);
      await page.goBack();
      await page.waitForURL(
        (url) => `${url.pathname}${url.search}` === listUrl,
      );
      await secondFailGate.reached;
      await expect(rows).toHaveCount(40);
      const secondFailFocus = await focusRowControlByTab(
        page,
        rowSelector,
        idAttribute,
      );
      const secondFailMoved = await captureKeyboardInventoryState(
        page,
        rowSelector,
        idAttribute,
      );
      await page.waitForTimeout(190);
      secondFailGate.release();
      await expect(
        page.getByText("清单读取失败", { exact: true }),
      ).toBeVisible();
      await expect(rows).toHaveCount(0);
      expect(requests).toEqual([null, firstCursor]);
      await verifyRetryKeepsKeyboardPosition(secondFailMoved, secondFailFocus);
    }
  } finally {
    await page
      .unroute("**/api/operations/automation/task-definitions?*")
      .catch(() => undefined);
  }
  expect(writes).toEqual([]);
});
