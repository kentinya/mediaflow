import { expect, test, type Locator, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";
import {
  expectAutomationHandoff,
  observeAutomationHandoff,
} from "./submission-presentation";

/**
 * Real-Python browser proof for the definition-bound Automation Run once
 * (Task 43.2).
 *
 * This spec runs against `playwright.python.automation.config.ts`, which starts
 * `scripts/operations_inventory_harness.py`: one Python process serving the
 * built V2 artifact and the real `MediaFlowApi` over one temporary SQLite
 * runtime database with a real checked Active configuration, real Local Storage
 * and a synthetic metadata provider. Every command the browser issues travels
 * through the real application authority, so the assertions read durable truth
 * rather than a Node fake.
 *
 * Proven journey: a published `automatic-organization` definition runs once
 * *without a file picker* — the backend derives the whole scope from the
 * definition — freezes a complete bounded manifest and stores an exact
 * zero-mutation Preview; a disabled schedule is runnable once and the run never
 * enables the schedule, issues an independent authority or advances due state;
 * the manifest is durable across a real runtime restart. No production media,
 * credential,
 * external Storage or Provider is involved; the token is a throwaway harness
 * value.
 */

const ADMIN_TOKEN = "harness-admin-token";
let DEFINITION_ID = "harness-run-once";

async function connectOn(
  page: Page,
  path: string,
  token = ADMIN_TOKEN,
): Promise<void> {
  await page.goto(path);
  await submitSignIn(page, accountForToken(token));
}

interface RunOnceState {
  readonly found: boolean;
  readonly discoveryId?: string;
  readonly status?: string;
  readonly primarySourceCount?: number;
  readonly sources?: Array<string | null>;
  readonly intentId?: string | null;
  readonly frozen?: boolean;
  readonly definitionId?: string | null;
  readonly sourceScope?: string | null;
  readonly effectivePrimaryLimit?: number | null;
  readonly scopePath?: string | null;
  readonly items?: Array<{ readonly path: string; readonly status: string }>;
}

interface LifecycleState {
  readonly activeRevisionId: string | null;
  readonly definitions: Array<{
    readonly id: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly mode: string;
  }>;
  readonly authority: { readonly status: string } | null;
}

async function runOnceState(
  page: Page,
  discoveryId: string,
): Promise<RunOnceState> {
  const response = await page.request.get(
    `/__harness__/automation-run-once-state?discoveryId=${encodeURIComponent(discoveryId)}`,
  );
  return (await response.json()) as RunOnceState;
}

async function lifecycleState(page: Page): Promise<LifecycleState> {
  const response = await page.request.get(
    "/__harness__/automation-lifecycle-state",
  );
  return (await response.json()) as LifecycleState;
}

const SETTINGS_PATH = "/api/operations/automation/settings";

interface EngineSettings {
  readonly target: {
    readonly revisionId: string;
    readonly digest: string;
    readonly values: Record<string, number>;
  } | null;
}

async function engineSettings(page: Page): Promise<EngineSettings> {
  const response = await page.request.get(SETTINGS_PATH, {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()) as EngineSettings;
}

async function expectSharedFileLimit(
  page: Page,
  dialog: Locator,
): Promise<void> {
  const { target } = await engineSettings(page);
  const limit = target!.values["automation.maximumFilesPerRun"];
  await expect(
    dialog.getByText(`${limit} 个主文件`, { exact: true }),
  ).toBeVisible();
}

/** Restore the published runtime values this journey lowered. */
async function restoreEngineSettings(
  page: Page,
  values: Record<string, number>,
): Promise<void> {
  const current = await engineSettings(page);
  const response = await page.request.put(SETTINGS_PATH, {
    headers: {
      Authorization: `Bearer ${ADMIN_TOKEN}`,
      "Content-Type": "application/json",
    },
    data: {
      settings: values,
      expectedRevisionId: current.target!.revisionId,
      expectedDigest: current.target!.digest,
      submissionId: `e2e-task66-5-restore-${Date.now()}`,
    },
  });
  expect(response.status()).toBe(201);
  expect((await engineSettings(page)).target!.values).toEqual(values);
}

/** The durable organizing Tasks the shared queue currently holds. */
async function organizingTaskIds(page: Page): Promise<string[]> {
  const response = await page.request.get(
    "/api/operations/tasks?command=organize&limit=100",
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(response.ok()).toBe(true);
  const document = (await response.json()) as {
    items: Array<{ task_id: string }>;
  };
  return document.items.map((item) => item.task_id);
}

interface RefusalEntryProbe {
  readonly exitingFrames: number;
  readonly maxOpacityDuringExit: number | null;
  readonly maxOpacityAfterExit: number;
  readonly animationStartedDuringExit: boolean;
}

/**
 * Sample the result notice's own opacity while the submitted card still exits.
 *
 * The notice stays invisible for the card's 200 ms exit and
 * only then fades it in, so the two never enter at the same time.
 */
async function probeRefusalEntry(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state: {
      exitingFrames: number;
      maxOpacityDuringExit: number | null;
      maxOpacityAfterExit: number;
      animationStartedDuringExit: boolean;
    } = {
      exitingFrames: 0,
      maxOpacityDuringExit: null,
      maxOpacityAfterExit: 0,
      animationStartedDuringExit: false,
    };
    (window as unknown as { __refusalEntry: typeof state }).__refusalEntry =
      state;
    const exitingCard = () =>
      document.querySelector(
        ".mf-modal-layer-exiting, .mf-automation-create-layer-exiting",
      ) !== null;
    document.addEventListener(
      "animationstart",
      (event) => {
        if (
          (event as AnimationEvent).animationName !== "automation-success-enter"
        )
          return;
        state.animationStartedDuringExit = exitingCard();
      },
      true,
    );
    const sample = () => {
      const toast = document.querySelector(".mf-automation-success-toast");
      if (toast !== null && exitingCard()) {
        state.exitingFrames += 1;
        state.maxOpacityDuringExit = Math.max(
          state.maxOpacityDuringExit ?? 0,
          Number(getComputedStyle(toast).opacity),
        );
      } else if (toast !== null && state.exitingFrames > 0) {
        state.maxOpacityAfterExit = Math.max(
          state.maxOpacityAfterExit,
          Number(getComputedStyle(toast).opacity),
        );
      }
      if (state.maxOpacityAfterExit < 1) window.requestAnimationFrame(sample);
    };
    window.requestAnimationFrame(sample);
  });
}

/** Assert the notice stayed invisible through the exit, then faded in. */
async function expectNoticeAfterCardExit(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      (
        window as unknown as {
          __refusalEntry?: { maxOpacityAfterExit: number };
        }
      ).__refusalEntry?.maxOpacityAfterExit === 1,
  );
  const entry = await page.evaluate(
    () =>
      (
        window as unknown as {
          __refusalEntry: RefusalEntryProbe;
        }
      ).__refusalEntry,
  );
  expect(entry.exitingFrames).toBeGreaterThan(0);
  expect(entry.maxOpacityDuringExit).toBe(0);
  expect(entry.animationStartedDuringExit).toBe(false);
}

function recordApiCalls(page: Page): { method: string; path: string }[] {
  const api: { method: string; path: string }[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) {
      api.push({ method: request.method(), path: url.pathname });
    }
  });
  return api;
}

async function publishRunOnceDefinition(
  page: Page,
  options: {
    readonly sourceScope?: string;
    readonly libraryId?: string;
    readonly name?: string;
  } = {},
): Promise<void> {
  const name = options.name ?? "Harness run once";
  await connectOn(page, "/operations/automation/lifecycle");
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toBeVisible();
  await page.getByLabel(/任务名称/).fill(name);
  if (options.libraryId === undefined) {
    await page.getByLabel(/资源库/).selectOption({ index: 1 });
  } else {
    await page.getByLabel(/资源库/).selectOption(options.libraryId);
  }
  if (options.sourceScope !== undefined) {
    await page.getByLabel("来源范围").selectOption("subdirectory");
    await page.getByLabel("来源子目录").fill(options.sourceScope);
  }
  // The retained automatic-organization intent is fixed: no mode selector is
  // rendered and no removed mode can be chosen.
  await expect(page.getByLabel("Run mode")).toHaveCount(0);
  await page.getByRole("button", { name: "创建任务" }).click();
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    `已创建「${name}」`,
  );
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toHaveCount(0);
  const state = await lifecycleState(page);
  const created = state.definitions.find((item) => item.name === name);
  if (!created)
    throw new Error("created definition missing from harness state");
  DEFINITION_ID = created.id;
}

async function saveDefinitionInterval(
  page: Page,
  definitionId: string,
): Promise<void> {
  await connectOn(page, `/operations/automation/lifecycle/${definitionId}`);
  await page.getByLabel("执行间隔").fill("32400");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/automation(\?.*)?$/);
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已保存",
  );
}

async function openLifecycleEdit(page: Page): Promise<void> {
  await connectOn(page, `/operations/automation/lifecycle/${DEFINITION_ID}`);
  await expect(
    page.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
}

async function openAutomationList(page: Page): Promise<void> {
  await connectOn(page, "/operations/automation");
  await expect(
    page.getByRole("heading", { name: "自动化", exact: true, level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByRole("table", { name: "自动化任务", exact: true }),
  ).toBeVisible();
}

function definitionRow(page: Page, name = "Harness run once") {
  return page.getByRole("row").filter({ hasText: name });
}

async function confirmRunOnce(page: Page): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "确认运行一次" });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "取消", exact: true }),
  ).toBeFocused();
  expect(
    await page
      .locator(".mf-automation-create-background")
      .evaluate((element) => (element as HTMLElement).inert),
  ).toBe(true);
  await dialog.getByRole("button", { name: "确认运行" }).click();
}

/** One real list click; returns the exact Task identity linked by the list. */
async function runOnceFromList(
  page: Page,
  name = "Harness run once",
): Promise<string> {
  await openAutomationList(page);
  return submitRunOnceFromList(page, name);
}

async function submitRunOnceFromList(
  page: Page,
  name = "Harness run once",
): Promise<string> {
  const row = definitionRow(page, name);
  const admission = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/run-once") &&
      response.status() === 202,
  );
  await row.getByRole("button", { name: "运行一次" }).click();
  await confirmRunOnce(page);
  const response = await admission;
  const body = (await response.json()) as { taskId?: string };
  const taskId = body.taskId;
  if (!taskId) throw new Error("admitted list link has no Task identity");
  expect(taskId).toMatch(/^[0-9a-f-]{36}$/);
  await expect(
    page.locator(".mf-automation-success-toast").getByRole("status"),
  ).toHaveText("已受理");
  expect(page.url()).toContain("/operations/automation");
  return taskId;
}

test.beforeEach(async ({ page }) => {
  // Every test starts from a known definition population, reset through the
  // real managed publication boundary rather than a database edit.
  await page.request.post("/__harness__/reset-automation-definitions");
  // A real Move execution genuinely relocates a source file, so restore the
  // deterministic harness media as well: every test then starts from the same
  // known population instead of inheriting a previous test's effect.
  await page.request.post("/__harness__/restore-source-media");
});

test("Task Center shows a new Run once on return without waiting for polling and keeps progress readable", async ({
  page,
}, testInfo) => {
  await publishRunOnceDefinition(page, { sourceScope: "电影" });
  await connectOn(page, "/operations");
  const inventory = page.getByRole("table", { name: "运行清单" });
  await expect(inventory).toBeVisible();
  await expect(inventory).not.toHaveAttribute("aria-busy", "true");
  await page.getByRole("link", { name: "Automation", exact: true }).click();
  const taskId = await submitRunOnceFromList(page);
  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  const task = page.locator(`#mf-task-center-run-${taskId}`);
  const row = page.getByRole("row").filter({ has: task });
  await expect(
    row.getByRole("cell", { name: "等待开始" }).getByText("—"),
  ).toBeVisible({ timeout: 3_000 });

  const worker = page.request.post(
    `/__harness__/run-automation-run-once-worker?discoveryId=${taskId}&observeProgress=1`,
  );
  const detail = page.getByRole("dialog", { name: "运行详情" });
  const progress = detail.getByRole("region", { name: "处理进度" });
  try {
    await expect(
      row.getByRole("cell", { name: "1", exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("running-list.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    const compactRow = page.getByRole("listitem").filter({ has: task });
    await expect(compactRow.locator("dd").first()).toHaveText("1");
    await page.screenshot({
      path: testInfo.outputPath("running-list-narrow.png"),
    });
    await page.setViewportSize({ width: 1280, height: 720 });
    await task.click();
    await expect(progress.getByText("已处理 1 个文件")).toBeVisible();
    await expect(progress.getByText(/1 \/ 2|不可用/)).toHaveCount(0);
    await expect(detail).toHaveCSS("opacity", "1");
    await page.screenshot({
      path: testInfo.outputPath("running-desktop.png"),
      animations: "disabled",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(progress.getByText("已处理 1 个文件")).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("running-narrow.png"),
      animations: "disabled",
    });
  } finally {
    await page.request.post(
      `/__harness__/release-automation-progress?taskId=${taskId}`,
    );
    expect(await (await worker).json()).toMatchObject({ status: "completed" });
  }
  await expect(progress.getByText("2 / 2 个主文件")).toBeVisible();
  await detail.getByRole("button", { name: "关闭详情" }).click();
  await expect(
    page.getByRole("listitem").filter({ has: task }).locator("dd").first(),
  ).toHaveText("2 / 2");
  await expect(task).toBeFocused();
});

test("saved Metadata waits for the running batch after analysis returns 409", async ({
  page,
}, testInfo) => {
  const seeded = await page.request.post(
    "/__harness__/seed-recovery-feedback-scope",
  );
  expect(seeded.ok()).toBe(true);
  const { scope, files } = (await seeded.json()) as {
    scope: string;
    files: string[];
  };
  const [filename] = files;
  const sourcePath = `${scope}/${filename}`;
  const readFiles = async () =>
    (
      await page.request.get(
        `/__harness__/manual-file-state?file=${encodeURIComponent(sourcePath)}`,
      )
    ).json();
  await publishRunOnceDefinition(page, { sourceScope: scope });
  const taskId = await runOnceFromList(page);
  const workerPath = `/__harness__/run-automation-run-once-worker?discoveryId=${taskId}`;
  const statePath = `/__harness__/automation-run-once-state?discoveryId=${taskId}`;
  const readState = async () =>
    (await page.request.get(statePath)).json() as Promise<{
      status: string;
      items: { itemId: string; path: string; status: string }[];
    }>;
  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  const worker = page.request.post(`${workerPath}&observeProgress=1`);
  const detail = page.getByRole("dialog", { name: "运行详情" });
  let itemId: string;
  const posts: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() === "POST" &&
      /\/(recovery\/(decision|continue)|execute)$/.test(path)
    ) {
      posts.push(path);
    }
  });
  const expandItem = () =>
    detail
      .locator(".mf-run-item-row")
      .filter({ hasText: filename })
      .getByRole("button", { name: "查看证据" });
  try {
    await expect
      .poll(async () => await readState())
      .toMatchObject({
        status: "running",
        items: expect.arrayContaining([
          expect.objectContaining({
            path: sourcePath,
            status: "waiting_metadata",
          }),
          expect.objectContaining({ status: "success" }),
          expect.objectContaining({ status: "processing" }),
        ]),
      });
    const item = (await readState()).items.find(
      (value) => value.path === sourcePath,
    );
    itemId = item!.itemId;
    await page.locator(`#mf-task-center-run-${taskId}`).click();
    await expandItem().click();
    const recovery = detail.getByRole("region", { name: "条目审核与恢复" });
    const candidate = recovery.getByRole("radio", { name: /351694/ });
    await candidate.check();
    const recoveryPath = `/api/tasks/${taskId}/items/${itemId}/recovery`;
    const save = page.waitForResponse((response) =>
      response.url().endsWith(`${recoveryPath}/decision`),
    );
    const analysis = page.waitForResponse((response) =>
      response.url().endsWith(`${recoveryPath}/continue`),
    );
    await recovery
      .getByRole("button", { name: "保存并重新分析", exact: true })
      .click();
    expect((await save).status()).toBe(200);
    const refused = await analysis;
    expect(refused.status()).toBe(409);
    await expect(
      recovery.getByText("元数据已保存", { exact: true }),
    ).toBeVisible();
    await expect(
      recovery.getByText("等待原批次重新分析", { exact: true }),
    ).toBeVisible();
    await expect(candidate).toHaveCount(0);
    await expect(
      recovery.getByRole("button", { name: /保存并重新分析|^重新分析$/ }),
    ).toHaveCount(0);
    expect(posts).toEqual([
      `${recoveryPath}/decision`,
      `${recoveryPath}/continue`,
    ]);
    expect(await readFiles()).toEqual({
      sourceExists: true,
      destinationTargets: [],
    });
    await page.screenshot({
      path: testInfo.outputPath("waiting-desktop.png"),
      animations: "disabled",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      recovery.getByText("等待原批次重新分析", { exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("waiting-narrow.png"),
      animations: "disabled",
    });
  } finally {
    await page.request.post(
      `/__harness__/release-automation-progress?taskId=${taskId}`,
    );
    await worker;
  }
  expect((await page.request.post(workerPath)).ok()).toBe(true);
  const summary = detail.getByRole("region", { name: "新计划摘要" });
  await expect(summary).toBeVisible();
  await expect(summary.getByText(/西游记之大圣归来/).first()).toBeVisible();
  await expect(detail.getByText("恢复未完成", { exact: true })).toHaveCount(0);
  await expect(
    detail.locator(".mf-run-item-row").filter({ hasText: filename }),
  ).toContainText("待确认");
  expect((await readState()).items).toEqual(
    expect.arrayContaining([
      { itemId, path: sourcePath, status: "waiting_confirm" },
      ...files.slice(1).map((file) =>
        expect.objectContaining({
          path: `${scope}/${file}`,
          status: "success",
        }),
      ),
    ]),
  );
  expect(await readFiles()).toEqual({
    sourceExists: true,
    destinationTargets: [],
  });
  expect(posts).toHaveLength(2);
  const confirm = summary.getByRole("button", { name: /确认.*整理/ });
  await expect(confirm).toBeEnabled();
  await page.screenshot({
    path: testInfo.outputPath("confirmation-narrow.png"),
    animations: "disabled",
  });
  const confirmation = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/execute"),
  );
  await confirm.click();
  expect((await confirmation).status()).toBe(202);
  expect(await readFiles()).toEqual({
    sourceExists: true,
    destinationTargets: [],
  });
  expect((await page.request.post(workerPath)).ok()).toBe(true);
  await expect.poll(readFiles).toEqual({
    sourceExists: false,
    destinationTargets: [expect.stringContaining("tmdbid-351694")],
  });
  expect(posts).toHaveLength(3);
});

test("a disabled published definition runs once from the list without a file picker", async ({
  page,
}, testInfo) => {
  const api = recordApiCalls(page);
  await publishRunOnceDefinition(page, { sourceScope: "电影" });
  await openLifecycleEdit(page);
  // The retired edit card no longer offers a Run once command; the workspace
  // list behind the card keeps the ordinary Run once entry.
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "运行一次" }),
  ).toHaveCount(0);
  const before = await lifecycleState(page);
  await openAutomationList(page);
  const row = definitionRow(page);
  await row.scrollIntoViewIfNeeded();
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.screenshot({
    path: testInfo.outputPath("list-run-once-desktop.png"),
    fullPage: true,
  });
  const runButton = row.getByRole("button", { name: "运行一次" });
  await runButton.focus();
  await expect(runButton).toBeFocused();
  await page.setViewportSize({ width: 380, height: 844 });
  await page.screenshot({
    path: testInfo.outputPath("list-run-once-narrow.png"),
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.setViewportSize({ width: 1536, height: 1024 });
  await runButton.focus();
  await expect(runButton).toBeFocused();

  // Keep the real request/response pair but make the in-flight state visible
  // long enough to inspect the actual submission feedback.
  await page.route(
    "**/api/operations/automation/definitions/*/run-once",
    async (route) => {
      if (route.request().method() === "POST") {
        await new Promise((resolve) => setTimeout(resolve, 450));
      }
      await route.continue();
    },
  );
  await page.keyboard.press("Enter");
  const confirmation = page.getByRole("dialog", { name: "确认运行一次" });
  await expect(confirmation).toBeVisible();
  await expect(
    confirmation.getByRole("button", { name: "取消", exact: true }),
  ).toBeFocused();
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(0);
  const admission = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/run-once"),
  );
  await observeAutomationHandoff(page);
  await confirmation.getByRole("button", { name: "确认运行" }).click();
  await expect(
    confirmation.getByRole("button", { name: "确认运行" }),
  ).toBeDisabled();
  await expect(row.locator('[id^="automation-run-once-entry-"]')).toHaveText(
    "运行一次",
  );
  await expect(row.getByText("正在提交，请稍候。")).toHaveCount(0);
  expect(page.url()).toContain("/operations/automation");
  await page.screenshot({
    path: testInfo.outputPath("list-run-once-submitting.png"),
    fullPage: true,
  });
  const response = await admission;
  const admitted = (await response.json()) as { taskId?: string };
  const id = admitted.taskId ?? "";
  await expect(
    page.locator(".mf-automation-success-toast").getByRole("status"),
  ).toHaveText("已受理");
  await expectAutomationHandoff(page, { tableAlreadyPresent: true });
  await expect(page.getByRole("button", { name: "查看本次任务" })).toHaveCount(
    0,
  );
  await page.screenshot({
    path: testInfo.outputPath("list-run-once-admitted.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 380, height: 844 });
  await page.locator(".mf-run-table-wrap").evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  await page.screenshot({
    path: testInfo.outputPath("list-run-once-narrow-admitted.png"),
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.setViewportSize({ width: 1536, height: 1024 });
  expect(id).toMatch(/[0-9a-f-]{36}/);
  await page.unroute("**/api/operations/automation/definitions/*/run-once");

  const workerResponse = await page.request.post(
    `/__harness__/run-automation-run-once-worker?discoveryId=${id}`,
  );
  expect(await workerResponse.json()).toMatchObject({
    advanced: true,
    status: "completed",
  });
  const state = await runOnceState(page, id);
  expect(state.found).toBe(true);
  expect(state.primarySourceCount).toBeGreaterThan(0);
  expect((await lifecycleState(page)).activeRevisionId).toBe(
    before.activeRevisionId,
  );
  expect((await lifecycleState(page)).definitions[0]?.enabled).toBe(false);
  await connectOn(page, `/operations/automation/run-once/${id}`);
  await expect(
    page.getByRole("heading", { name: "运行一次整理任务" }),
  ).toBeVisible();
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(1);
  expect(
    api.some(
      (call) =>
        call.path.endsWith("/execute") || call.path.endsWith("/finalize"),
    ),
  ).toBe(false);
});

test("[Task66.4] list feedback distinguishes a proved refusal from an unknown submission", async ({
  page,
}, testInfo) => {
  await publishRunOnceDefinition(page, { sourceScope: "电影" });
  await openAutomationList(page);
  const row = definitionRow(page);
  let posts = 0;
  await page.route(
    "**/api/operations/automation/definitions/*/run-once",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      posts += 1;
      if (posts === 1) {
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "definition_changed",
              message: "the saved definition changed",
              details: {
                nextAction: "review the saved definition before a new command",
              },
            },
          }),
        });
        return;
      }
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "unavailable", message: "temporary boundary failure" },
        }),
      });
    },
  );

  await row.getByRole("button", { name: "运行一次" }).click();
  await confirmRunOnce(page);
  const toast = page
    .locator(".mf-automation-success-toast")
    .getByRole("status");
  await expect(toast).toHaveText("未运行：配置已更新。请从任务列表重新确认。");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("list-run-once-refused.png"),
    fullPage: true,
  });

  await row.getByRole("button", { name: "运行一次" }).click();
  await confirmRunOnce(page);
  await expect(toast).toHaveText("操作超时，请以实际页面为准", {
    timeout: 12_000,
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(row.getByRole("button", { name: "查看提交结果" })).toHaveCount(
    0,
  );
  expect(posts).toBe(2);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("[Task66.4] a late Run once success after the deadline adds no list read", async ({
  page,
}, testInfo) => {
  await publishRunOnceDefinition(page, { sourceScope: "电影" });
  await openAutomationList(page);
  const api = recordApiCalls(page);
  const before = await lifecycleState(page);
  let releasePost!: () => void;
  const gate = new Promise<void>((resolve) => {
    releasePost = resolve;
  });
  await page.route(
    "**/api/operations/automation/definitions/*/run-once",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      await gate;
      await route.continue();
    },
  );
  const row = definitionRow(page);
  await row.getByRole("button", { name: "运行一次" }).click();
  await confirmRunOnce(page);
  const toast = page
    .locator(".mf-automation-success-toast")
    .getByRole("status");
  await expect(toast).toHaveText("操作超时，请以实际页面为准", {
    timeout: 12_000,
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const listReadsAtTimeout = api.filter(
    (call) =>
      call.method === "GET" &&
      call.path.endsWith("/api/operations/automation/task-definitions"),
  ).length;

  const lateAdmission = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/run-once") &&
      response.status() === 202,
  );
  releasePost();
  const body = (await (await lateAdmission).json()) as { taskId?: string };
  expect(body.taskId).toMatch(/^[0-9a-f-]{36}$/);
  await page.waitForTimeout(500);
  expect(
    api.filter(
      (call) =>
        call.method === "GET" &&
        call.path.endsWith("/api/operations/automation/task-definitions"),
    ).length,
  ).toBe(listReadsAtTimeout);
  await expect(toast).toHaveText("操作超时，请以实际页面为准");
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(1);

  // The late service success is durable, but the page keeps the timeout result
  // until the operator explicitly refreshes the current inventory.
  const state = await runOnceState(page, body.taskId!);
  expect(state.found).toBe(true);
  const after = await lifecycleState(page);
  expect(after.activeRevisionId).toBe(before.activeRevisionId);

  await page.reload();
  await expect(
    page.getByRole("table", { name: "自动化任务", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "执行记录", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "自动化执行记录", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "任务列表", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "自动化任务列表", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("list-run-once-late-success.png"),
    fullPage: true,
  });
});

test("[Task66.4] a defined change before opening Run once reuses the pending list read", async ({
  browser,
  page,
}) => {
  await publishRunOnceDefinition(page, { sourceScope: "电影" });
  await openAutomationList(page);
  const row = definitionRow(page);
  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await saveDefinitionInterval(peer, DEFINITION_ID);

  const api = recordApiCalls(page);
  let releaseRead!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let heldReads = 0;
  await page.route(
    "**/api/operations/automation/task-definitions?*",
    async (route) => {
      heldReads += 1;
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
    },
  );
  await row.getByRole("button", { name: "运行一次" }).click();
  const failed = page.getByRole("dialog", { name: "读取失败" });
  await expect(failed.getByText("加载失败")).toBeVisible();
  await expect(
    failed.getByText("任务或配置已更新；关闭后从任务列表重新打开。"),
  ).toBeVisible();
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(0);
  await failed.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(failed).toHaveCount(0);

  // The list reply is still held, so the row is stale. Reopening must reuse
  // that in-flight read and wait on the same opening card.
  await row.getByRole("button", { name: "运行一次" }).click();
  await page.waitForTimeout(100);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Moving to the other tab during the silent opening cancels it. The late
  // list reply may only update the list; it must not mount the card there.
  await page.getByRole("button", { name: "执行记录", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "自动化执行记录", exact: true }),
  ).toBeVisible();
  releaseRead();
  await page.waitForTimeout(300);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "任务列表", exact: true }).click();
  await expect(
    page.getByRole("cell", { name: "每隔 32400 秒", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(heldReads).toBe(1);
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(0);
  await page.unroute("**/api/operations/automation/task-definitions?*");
  await peerContext.close();
});

test("[PATCH-20261215-1] [Task66.4] a timed-out Run once reopening keeps the timeout card for a late read", async ({
  browser,
  page,
}) => {
  await publishRunOnceDefinition(page, { sourceScope: "电影" });
  await openAutomationList(page);
  const row = definitionRow(page);
  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await saveDefinitionInterval(peer, DEFINITION_ID);

  const api = recordApiCalls(page);
  let releaseRead!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let heldReads = 0;
  await page.route(
    "**/api/operations/automation/task-definitions?*",
    async (route) => {
      heldReads += 1;
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
    },
  );
  await row.getByRole("button", { name: "运行一次" }).click();
  const failed = page.getByRole("dialog", { name: "读取失败" });
  await expect(failed.getByText("加载失败")).toBeVisible();
  await failed.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(failed).toHaveCount(0);

  await row.getByRole("button", { name: "运行一次" }).click();
  const loading = page
    .getByRole("dialog", { name: "确认运行一次" })
    .getByText("加载中");
  await expect(loading).toBeVisible();
  await page.waitForTimeout(600);
  await expect(loading).toBeVisible();
  const timedOut = page.getByRole("dialog", { name: "读取失败" });
  await expect(timedOut.getByText("加载超时")).toBeVisible({
    timeout: 12_000,
  });
  releaseRead();
  await expect(
    row.getByRole("cell", { name: "每隔 32400 秒", exact: true }),
  ).toBeVisible();
  await expect(timedOut.getByText("加载超时")).toBeVisible();
  expect(heldReads).toBe(1);
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(0);
  await timedOut.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(timedOut).toHaveCount(0);

  await row.getByRole("button", { name: "运行一次" }).click();
  const dialog = page.getByRole("dialog", { name: "确认运行一次" });
  await expectSharedFileLimit(page, dialog);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(0);
  await page.unroute("**/api/operations/automation/task-definitions?*");
  await peerContext.close();
});

test("[PATCH-20261215-1] [Task66.4] a stale Run once card reads the updated inventory on conflict", async ({
  browser,
  page,
}, testInfo) => {
  await publishRunOnceDefinition(page, { sourceScope: "电影" });
  await openAutomationList(page);
  const row = definitionRow(page);
  await row.getByRole("button", { name: "运行一次" }).click();
  const dialog = page.getByRole("dialog", { name: "确认运行一次" });
  await expectSharedFileLimit(page, dialog);

  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await saveDefinitionInterval(peer, DEFINITION_ID);
  const afterSave = await lifecycleState(page);

  let releasePost!: () => void;
  const gate = new Promise<void>((resolve) => {
    releasePost = resolve;
  });
  await page.route(
    "**/api/operations/automation/definitions/*/run-once",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      await gate;
      await route.continue();
    },
  );
  const api = recordApiCalls(page);
  const listRead = page.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      request.url().includes("/task-definitions?") &&
      request.url().includes("sort=id"),
  );
  const refused = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/run-once"),
  );
  await dialog.getByRole("button", { name: "确认运行" }).click();
  await expect(
    dialog.getByRole("button", { name: "正在提交", exact: true }),
  ).toHaveAttribute("aria-busy", "true");
  releasePost();
  expect((await refused).status()).toBe(409);
  expect(
    await Promise.race([
      listRead.then(() => true),
      page.waitForTimeout(1_000).then(() => false),
    ]),
  ).toBe(true);
  await expect(
    page.getByText("未运行：配置已更新。请从任务列表重新确认。"),
  ).toBeVisible();
  const refusalAt = Date.now();
  await expect(dialog).toHaveCount(0);
  const createEntry = page.getByRole("button", {
    name: "新建自动化任务",
    exact: true,
  });
  for (const viewport of [
    { width: 1482, height: 460 },
    { width: 390, height: 520 },
  ] as const) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(250);
    const toastBox = await page
      .locator(".mf-automation-success-toast")
      .boundingBox();
    const createBox = await createEntry.boundingBox();
    expect(toastBox).not.toBeNull();
    expect(createBox).not.toBeNull();
    const overlaps =
      toastBox!.x < createBox!.x + createBox!.width &&
      toastBox!.x + toastBox!.width > createBox!.x &&
      toastBox!.y < createBox!.y + createBox!.height &&
      toastBox!.y + toastBox!.height > createBox!.y;
    expect(overlaps).toBe(false);
    await expect(page.locator(".mf-automation-success-close")).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath(
        `run-once-refusal-${viewport.width}x${viewport.height}.png`,
      ),
      fullPage: true,
    });
  }
  await expect(
    row.getByRole("cell", { name: "每隔 32400 秒", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".mf-automation-success-toast")).toHaveCount(0, {
    timeout: 6_000,
  });
  const refusalVisibleFor = Date.now() - refusalAt;
  expect(refusalVisibleFor).toBeGreaterThan(3_000);
  expect(refusalVisibleFor).toBeLessThan(5_500);
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(1);
  const afterRun = await lifecycleState(page);
  expect(afterRun.activeRevisionId).toBe(afterSave.activeRevisionId);
  expect(afterRun.definitions).toHaveLength(1);
  await page.unroute("**/api/operations/automation/definitions/*/run-once");
  await peerContext.close();
});

test("[PATCH-20261215-1] [Task66.5] a full organizing queue shows the closable notice and admits no Task", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1482, height: 460 });
  await publishRunOnceDefinition(page, { sourceScope: "电影" });
  // One waiting organizing Task already occupies the isolated fixture queue.
  const seeded = await page.request.post("/__harness__/seed-queued-task");
  expect(seeded.ok()).toBe(true);
  const seededTask = (await seeded.json()) as {
    taskId: string;
    status: string;
  };
  expect(seededTask.status).toBe("pending");
  const queuedBefore = await organizingTaskIds(page);
  expect(queuedBefore).toContain(seededTask.taskId);

  // The administrator lowers the shared organizing queue limit in System
  // Settings; the form Save is the real publication boundary.
  const before = await engineSettings(page);
  try {
    await connectOn(page, "/configuration");
    const panel = page.getByRole("region", { name: "系统运行设置" });
    await expect(panel).toBeVisible();
    await panel.getByLabel(/整理任务队列上限|并行任务上限/).fill("1");
    await panel.getByRole("button", { name: "保存设置" }).click();
    await expect(panel.getByText(/已发布新的目标值/)).toBeVisible();
    expect(
      (await engineSettings(page)).target!.values[
        "automation.maximumActiveJobs"
      ],
    ).toBe(1);

    await openAutomationList(page);
    const row = definitionRow(page);
    const api = recordApiCalls(page);
    const refused = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/run-once"),
    );
    await row.getByRole("button", { name: "运行一次" }).click();
    const dialog = page.getByRole("dialog", { name: "确认运行一次" });
    await expectSharedFileLimit(page, dialog);
    await probeRefusalEntry(page);
    await dialog.getByRole("button", { name: "确认运行" }).click();
    // The real admission boundary refuses the full queue and admits no Task.
    const refusal = await refused;
    expect(refusal.status()).toBe(409);
    const body = (await refusal.json()) as {
      error?: { code?: string };
      taskId?: string;
    };
    expect(body.error?.code).toBe("queue_full");
    expect(body.taskId).toBeUndefined();

    const notice = page.locator(".mf-automation-success-toast");
    await expect(notice.getByRole("status")).toHaveText(
      "当前整理任务已满，本次提交未受理。",
    );
    const noticeAt = Date.now();
    // The fixed draft's error notice: wide, an explicit mark and the keyboard
    // close control, never the compact lifecycle row. It never enters over the
    // exiting confirmation card; it fades in only after that card is gone.
    await expect(notice).not.toHaveClass(/is-lifecycle/);
    await expect(notice.locator(".mf-automation-success-icon")).toHaveText("!");
    await expectNoticeAfterCardExit(page);
    const close = page.getByRole("button", { name: "关闭提示" });
    await expect(close).toBeVisible();
    await expect(close).not.toBeFocused();
    await expect(dialog).toHaveCount(0);
    await page.waitForTimeout(250);
    const box = await notice.boundingBox();
    expect(box).not.toBeNull();
    expect(Math.round(box!.width)).toBe(335);
    expect(Math.round(box!.height)).toBe(54);
    expect(Math.round(1482 - (box!.x + box!.width))).toBe(18);
    expect(Math.round(box!.y)).toBe(70);
    await page.screenshot({
      path: testInfo.outputPath("run-once-queue-full-notice.png"),
      fullPage: true,
    });

    // One POST, no request-evidence read and no new admitted Task.
    expect(
      api.filter(
        (call) => call.method === "POST" && call.path.endsWith("/run-once"),
      ),
    ).toHaveLength(1);
    expect(
      api.filter(
        (call) => call.method === "GET" && call.path.endsWith("/run-once"),
      ),
    ).toHaveLength(0);
    expect(await organizingTaskIds(page)).toEqual(queuedBefore);
    // Without hover or focus the notice leaves on its own at about six seconds.
    await expect(notice).toHaveCount(0, { timeout: 8_000 });
    const visibleFor = Date.now() - noticeAt;
    expect(visibleFor).toBeGreaterThan(5_000);
    expect(visibleFor).toBeLessThan(7_500);

    // The same row stays usable and a cancelled card writes nothing.
    await expect(row.getByRole("button", { name: "运行一次" })).toBeEnabled();
    await row.getByRole("button", { name: "运行一次" }).click();
    const reopened = page.getByRole("dialog", { name: "确认运行一次" });
    await expect(
      reopened.getByRole("button", { name: "取消", exact: true }),
    ).toBeFocused();
    await reopened.getByRole("button", { name: "取消", exact: true }).click();
    await expect(reopened).toHaveCount(0);
    expect(
      api.filter(
        (call) => call.method === "POST" && call.path.endsWith("/run-once"),
      ),
    ).toHaveLength(1);
  } finally {
    await restoreEngineSettings(page, before.target!.values);
  }
});

test("[PATCH-20261215-1] [Task66.5] a removed Run once target shows the closable notice and returns focus to the list", async ({
  browser,
  page,
}, testInfo) => {
  await publishRunOnceDefinition(page, { sourceScope: "电影" });
  await openAutomationList(page);
  const row = definitionRow(page);
  const runOnceEntry = row.getByRole("button", { name: "运行一次" });
  await runOnceEntry.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "确认运行一次" });
  await expect(
    dialog.getByRole("button", { name: "取消", exact: true }),
  ).toBeFocused();

  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await openAutomationList(peer);
  const peerRow = definitionRow(peer);
  await peerRow.getByRole("button", { name: "移除", exact: true }).click();
  const peerDialog = peer.getByRole("alertdialog", {
    name: "移除自动化任务",
  });
  await peerDialog.getByRole("button", { name: "确认移除" }).click();
  await expect(peer.getByText(/已移除/)).toBeVisible();

  const api = recordApiCalls(page);
  const listRead = page.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      request.url().includes("/task-definitions?") &&
      request.url().includes("sort=id"),
  );
  const refused = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/run-once"),
  );
  const confirm = dialog.getByRole("button", { name: "确认运行" });
  await confirm.focus();
  await probeRefusalEntry(page);
  await page.keyboard.press("Enter");
  // The real API proves the absence: one 404 refusal that names no Task.
  const refusal = await refused;
  expect(refusal.status()).toBe(404);
  expect(await refusal.json()).toMatchObject({
    error: { code: "run_once_rejected" },
  });
  expect(
    await Promise.race([
      listRead.then(() => true),
      page.waitForTimeout(1_000).then(() => false),
    ]),
  ).toBe(true);
  const notice = page.locator(".mf-automation-success-toast");
  await expect(
    page.getByText("这项任务已不存在，本次提交未受理。"),
  ).toBeVisible();
  // The fixed draft shows this refusal as the wide, closable error notice that
  // enters only after the exiting card is gone.
  await expect(notice).not.toHaveClass(/is-lifecycle/);
  await expect(notice.locator(".mf-automation-success-icon")).toHaveText("!");
  await expectNoticeAfterCardExit(page);
  const close = page.getByRole("button", { name: "关闭提示" });
  await expect(close).toBeVisible();
  await page.setViewportSize({ width: 1482, height: 460 });
  await page.waitForTimeout(250);
  const box = await notice.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box).not.toBeNull();
  expect(Math.round(box!.width)).toBe(335);
  expect(Math.round(box!.height)).toBe(54);
  expect(Math.round(viewport.width - (box!.x + box!.width))).toBe(18);
  expect(Math.round(box!.y)).toBe(70);
  await page.screenshot({
    path: testInfo.outputPath("run-once-removed-notice.png"),
    fullPage: true,
  });
  await expect(dialog).toHaveCount(0);
  await expect(row).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "新建自动化任务", exact: true }),
  ).toBeFocused();
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(1);
  expect(
    api.filter(
      (call) => call.method === "GET" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(0);
  await close.click();
  await expect(notice).toHaveCount(0);
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(1);
  await peerContext.close();
});

test("[Task66.4] a timed-out Run once reopening keeps its card when the task is gone", async ({
  browser,
  page,
}) => {
  await publishRunOnceDefinition(page, {
    sourceScope: "电影",
    name: "Harness target",
  });
  await publishRunOnceDefinition(page, {
    sourceScope: "电影",
    name: "Harness neighbor",
  });
  await openAutomationList(page);
  const targetRow = definitionRow(page, "Harness target");
  const neighborRow = definitionRow(page, "Harness neighbor");
  const looper = definitionRow(page, "Harness target");

  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await openAutomationList(peer);
  const peerRow = definitionRow(peer, "Harness target");
  await peerRow.getByRole("button", { name: "移除", exact: true }).click();
  const peerDialog = peer.getByRole("alertdialog", {
    name: "移除自动化任务",
  });
  await peerDialog.getByRole("button", { name: "确认移除" }).click();
  await expect(peer.getByText(/已移除/)).toBeVisible();

  const api = recordApiCalls(page);
  let releaseRead!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let heldReads = 0;
  await page.route(
    "**/api/operations/automation/task-definitions?*",
    async (route) => {
      heldReads += 1;
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
    },
  );
  await targetRow.getByRole("button", { name: "运行一次" }).click();
  const failed = page.getByRole("dialog", { name: "读取失败" });
  await expect(failed.getByText("加载失败")).toBeVisible();
  await failed.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(failed).toHaveCount(0);

  await looper.getByRole("button", { name: "运行一次" }).click();
  await expect(
    page.getByRole("dialog", { name: "确认运行一次" }).getByText("加载中"),
  ).toBeVisible();
  const timedOut = page.getByRole("dialog", { name: "读取失败" });
  await expect(timedOut.getByText("加载超时")).toBeVisible({
    timeout: 12_000,
  });
  releaseRead();
  await expect(targetRow).toHaveCount(0);
  await expect(timedOut.getByText("加载超时")).toBeVisible();
  await expect(neighborRow).toBeVisible();
  await timedOut.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(timedOut).toHaveCount(0);
  await expect(
    neighborRow.getByRole("button", { name: "运行一次" }),
  ).toBeFocused();
  expect(heldReads).toBe(1);
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(0);
  await peerContext.close();
});

test("[PATCH-20261215-1] [Task66.4] closing a stale Run once opening focuses the neighboring row", async ({
  browser,
  page,
}) => {
  await publishRunOnceDefinition(page, {
    sourceScope: "电影",
    name: "Harness target",
  });
  await publishRunOnceDefinition(page, {
    sourceScope: "电影",
    name: "Harness neighbor",
  });
  await openAutomationList(page);
  const targetRow = definitionRow(page, "Harness target");
  const neighborRow = definitionRow(page, "Harness neighbor");
  const api = recordApiCalls(page);

  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await openAutomationList(peer);
  const peerRow = definitionRow(peer, "Harness target");
  await peerRow.getByRole("button", { name: "移除", exact: true }).click();
  const peerDialog = peer.getByRole("alertdialog", {
    name: "移除自动化任务",
  });
  await peerDialog.getByRole("button", { name: "确认移除" }).click();
  await expect(peer.getByText(/已移除/)).toBeVisible();

  const runOnceEntry = targetRow.getByRole("button", { name: "运行一次" });
  await runOnceEntry.focus();
  await page.keyboard.press("Enter");
  const failed = page.getByRole("dialog", { name: "读取失败" });
  await expect(failed.getByText("加载失败")).toBeVisible();
  await expect(targetRow).toHaveCount(0);
  await expect(
    failed.getByRole("button", { name: "关闭运行确认", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(failed).toHaveCount(0);
  await expect(neighborRow).toBeVisible();
  await expect(
    neighborRow.getByRole("button", { name: "运行一次" }),
  ).toBeFocused();
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(0);
  await peerContext.close();
});

test("[PATCH-20261215-1] [Task66.5] a removed Run once target focuses the neighboring row", async ({
  browser,
  page,
}) => {
  await publishRunOnceDefinition(page, {
    sourceScope: "电影",
    name: "Harness target",
  });
  await publishRunOnceDefinition(page, {
    sourceScope: "电影",
    name: "Harness neighbor",
  });
  await openAutomationList(page);
  const targetRow = definitionRow(page, "Harness target");
  const neighborRow = definitionRow(page, "Harness neighbor");
  const runOnceEntry = targetRow.getByRole("button", { name: "运行一次" });
  await runOnceEntry.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "确认运行一次" });
  await expect(
    dialog.getByRole("button", { name: "取消", exact: true }),
  ).toBeFocused();

  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await openAutomationList(peer);
  const peerRow = definitionRow(peer, "Harness target");
  await peerRow.getByRole("button", { name: "移除", exact: true }).click();
  const peerDialog = peer.getByRole("alertdialog", {
    name: "移除自动化任务",
  });
  await peerDialog.getByRole("button", { name: "确认移除" }).click();
  await expect(peer.getByText(/已移除/)).toBeVisible();

  const listRead = page.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      request.url().includes("/task-definitions?") &&
      request.url().includes("sort=id"),
  );
  const refused = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/run-once"),
  );
  const confirm = dialog.getByRole("button", { name: "确认运行" });
  await confirm.focus();
  await page.keyboard.press("Enter");
  expect((await refused).status()).toBe(404);
  expect(
    await Promise.race([
      listRead.then(() => true),
      page.waitForTimeout(1_000).then(() => false),
    ]),
  ).toBe(true);
  await expect(
    page.getByText("这项任务已不存在，本次提交未受理。"),
  ).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(targetRow).toHaveCount(0);
  await expect(neighborRow).toBeVisible();
  await expect(
    neighborRow.getByRole("button", { name: "运行一次" }),
  ).toBeFocused();
  await peerContext.close();
});

test("[PATCH-20261215-1] [Task66.4] a held Run once paints only its button, then admits exactly one Task", async ({
  page,
}, testInfo) => {
  await publishRunOnceDefinition(page, { sourceScope: "电影" });
  await openAutomationList(page);
  const api = recordApiCalls(page);
  const before = await lifecycleState(page);
  let releasePost!: () => void;
  const gate = new Promise<void>((resolve) => {
    releasePost = resolve;
  });
  await page.route(
    "**/api/operations/automation/definitions/*/run-once",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      await gate;
      await route.continue();
    },
  );
  const row = definitionRow(page);
  await row.getByRole("button", { name: "运行一次" }).click();
  const dialog = page.getByRole("dialog", { name: "确认运行一次" });
  await expect(dialog.getByText("电影", { exact: true })).toBeVisible();
  await expectSharedFileLimit(page, dialog);
  await expect(
    dialog.getByRole("button", { name: "取消", exact: true }),
  ).toBeFocused();
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(0);
  const box = await dialog.evaluate((element) => ({
    width: (element as HTMLElement).offsetWidth,
    height: (element as HTMLElement).offsetHeight,
  }));
  const admission = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/run-once") &&
      response.status() === 202,
  );
  await dialog.getByRole("button", { name: "确认运行" }).click();
  await expect(
    dialog.getByRole("button", { name: "正在提交", exact: true }),
  ).toHaveAttribute("aria-busy", "true");
  const steady = await dialog.evaluate((element) => ({
    width: (element as HTMLElement).offsetWidth,
    height: (element as HTMLElement).offsetHeight,
  }));
  expect(steady.width).toBe(box.width);
  expect(steady.height).toBe(box.height);
  const listRead = page.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      request.url().includes("/task-definitions?") &&
      request.url().includes("sort=id"),
  );
  releasePost();
  const body = (await (await admission).json()) as { taskId?: string };
  expect(body.taskId).toMatch(/^[0-9a-f-]{36}$/);
  expect(
    await Promise.race([
      listRead.then(() => true),
      page.waitForTimeout(1_000).then(() => false),
    ]),
  ).toBe(true);
  await expect(dialog).toBeVisible();
  await expect(
    page.locator(".mf-automation-success-toast").getByRole("status"),
  ).toHaveText("已受理");
  await expect(
    page.locator(".mf-automation-success-toast .mf-automation-success-close"),
  ).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(1);
  const after = await lifecycleState(page);
  expect(after.activeRevisionId).toBe(before.activeRevisionId);
  expect(after.definitions[0]?.enabled).toBe(false);
  await page.screenshot({
    path: testInfo.outputPath("list-run-once-held-admitted.png"),
    fullPage: true,
  });
});

test("a repeated list Run once shows its own lost reply and reconciles that Task", async ({
  page,
}, testInfo) => {
  const api = recordApiCalls(page);
  await publishRunOnceDefinition(page, { sourceScope: "电影" });
  // The first admission is real and its success hint is still displayed when
  // the operator explicitly submits the same row again.
  const firstTask = await runOnceFromList(page);
  const row = definitionRow(page);
  await expect(
    page.locator(".mf-automation-success-toast").getByRole("status"),
  ).toHaveText("已受理");

  // The backend really admits the second Task; only the reply is replaced with
  // a 503 at the browser boundary, so this is the genuine lost-response entry.
  let secondTask = "";
  await page.route(
    "**/api/operations/automation/definitions/*/run-once",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      expect(response.status()).toBe(202);
      secondTask = ((await response.json()) as { taskId: string }).taskId;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "unavailable", message: "reply lost at the boundary" },
        }),
      });
    },
  );
  const verified = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      response.url().includes("/run-once?admissionRequestId=") &&
      response.status() === 200,
  );
  await row.getByRole("button", { name: "运行一次" }).click();
  await confirmRunOnce(page);
  expect(((await (await verified).json()) as { taskId: string }).taskId).toBe(
    secondTask,
  );
  expect(secondTask).not.toBe(firstTask);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.locator(".mf-automation-success-toast").getByRole("status"),
  ).toHaveText("已受理");
  await expect(page.getByRole("button", { name: "查看本次任务" })).toHaveCount(
    0,
  );
  const state = await runOnceState(page, secondTask);
  expect(state.found).toBe(true);
  expect(state.discoveryId).toBe(secondTask);
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(2);
  await page.screenshot({
    path: testInfo.outputPath("list-run-once-repeat-reconciled.png"),
    fullPage: true,
  });
});

test("a non-empty library root whole-scope run once executes its real media", async ({
  page,
}) => {
  await publishRunOnceDefinition(page, {
    libraryId: "incoming",
    name: "Harness incoming whole",
  });
  const id = await runOnceFromList(page, "Harness incoming whole");
  const before = await lifecycleState(page);
  const worker = await page.request.post(
    `/__harness__/run-automation-run-once-worker?discoveryId=${id}`,
  );
  expect(await worker.json()).toMatchObject({
    advanced: true,
    status: "completed",
  });
  const state = await runOnceState(page, id);
  expect(state.found).toBe(true);
  expect(state.status).toBe("completed");
  // The durable Task carries the exact Storage-relative whole-library root,
  // never the trailing-slash form the Worker would reject.
  expect(state.scopePath).toBe("Incoming");
  expect(state.sourceScope).toBeNull();
  expect(state.primarySourceCount).toBe(1);
  expect(state.sources).toEqual(["Incoming/Incoming.2020.mkv"]);
  const after = await lifecycleState(page);
  expect(after.activeRevisionId).toBe(before.activeRevisionId);
  expect(after.definitions[0]?.enabled).toBe(false);
});

test("the exact Run once remains durable across restart without replay", async ({
  page,
}) => {
  const api = recordApiCalls(page);
  await publishRunOnceDefinition(page, { sourceScope: "电影" });
  const id = await runOnceFromList(page);
  await page.request.post(
    `/__harness__/run-automation-run-once-worker?discoveryId=${id}`,
  );
  const before = await runOnceState(page, id);
  await page.request.post("/__harness__/restart");
  await connectOn(page, `/operations/automation/run-once/${id}`);
  await expect(
    page.getByRole("heading", { name: "运行一次整理任务" }),
  ).toBeVisible();
  const after = await runOnceState(page, id);
  expect(after.discoveryId).toBe(before.discoveryId);
  expect(
    api.filter(
      (call) => call.method === "POST" && call.path.endsWith("/run-once"),
    ),
  ).toHaveLength(1);
});

for (const technicalSibling of [false, true]) {
  test(`Run once preserves a successful sibling while one conflict item is recovered${technicalSibling ? " with an independent technical failure" : ""}`, async ({
    page,
  }) => {
    if (technicalSibling)
      await page.request.post("/__harness__/seed-run-once-two-failure-scope");
    await page.request.post("/__harness__/seed-run-once-mixed-scope");
    await publishRunOnceDefinition(page, { sourceScope: "电影" });
    const id = await runOnceFromList(page);
    const worker = await page.request.post(
      `/__harness__/run-automation-run-once-worker?discoveryId=${id}${technicalSibling ? "&failureFixture=third" : ""}`,
    );
    expect(await worker.json()).toMatchObject({
      advanced: true,
      status: "running",
    });
    const state = await (
      await page.request.get(
        `/__harness__/automation-run-once-state?discoveryId=${id}`,
      )
    ).json();
    const conflict = state.items.find(
      (v: { status: string }) => v.status === "waiting_confirm",
    );
    const success = state.items.find(
      (v: { status: string }) => v.status === "success",
    );
    expect(conflict).toBeTruthy();
    expect(success).toBeTruthy();
    const evidence = async () =>
      (
        await page.request.get(
          `/__harness__/automation-record-evidence?definitionId=${DEFINITION_ID}&runId=${state.taskId}`,
        )
      ).json();
    const initial = await evidence();
    expect(initial.record.status).toBe("running");
    expect(initial.record.successItems).toBe(1);
    expect(initial.record.executionFinishedAt).toBeTruthy();
    const before = await (
      await page.request.get(
        `/__harness__/task-item-recovery-state?itemId=${conflict.itemId}`,
      )
    ).json();
    await connectOn(
      page,
      `/operations?run=${state.taskId}&item=${conflict.itemId}`,
    );
    const recovery = page.getByRole("region", { name: "条目审核与恢复" });
    await expect(
      recovery.getByRole("heading", { name: "处理目标冲突" }),
    ).toBeVisible();
    await recovery
      .getByRole("radio", { name: "保留原目标，另存新文件" })
      .check();
    const continued = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/recovery/continue"),
    );
    await recovery.getByRole("button", { name: "保存并重新分析" }).click();
    expect((await continued).status()).toBe(202);
    const analyzed = await page.request.post(
      `/__harness__/run-task-item-recovery-worker?itemId=${conflict.itemId}`,
    );
    const analyzedBody = await analyzed.json();
    expect(analyzedBody, JSON.stringify(analyzedBody)).toMatchObject({
      ran: true,
      taskId: state.taskId,
      analysisCompleted: true,
    });
    const afterAnalysis = await evidence();
    expect(afterAnalysis.population).toEqual(initial.population);
    expect(afterAnalysis.total).toBe(initial.total);
    expect(afterAnalysis.record.successItems).toBe(initial.record.successItems);
    await page.request.post("/__harness__/register-manual-worker");
    const summary = recovery.getByRole("region", { name: "新计划摘要" });
    await expect(summary).toBeVisible();
    const detail = page.getByRole("dialog", { name: "运行详情" });
    await expect(
      detail.getByRole("link", { name: "继续整理", exact: true }),
    ).toHaveCount(0);
    const confirmed = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /operations\/organize\/previews\/[^/]+\/execute$/.test(
          new URL(response.url()).pathname,
        ),
    );
    await summary.getByRole("button", { name: /确认继续整理 1 项/ }).click();
    const confirmation = await confirmed;
    expect(
      confirmation.status(),
      JSON.stringify(await confirmation.json()),
    ).toBe(202);
    const recovered = await page.request.post("/__harness__/run-manual-worker");
    const recoveredBody = await recovered.json();
    expect(recoveredBody, JSON.stringify(recoveredBody)).toMatchObject({
      completed: true,
    });
    const after = await (
      await page.request.get(
        `/__harness__/task-item-recovery-state?itemId=${conflict.itemId}`,
      )
    ).json();
    expect(after.sourceExists).toBe(false);
    expect(after.successItemStatus).toBe("success");
    expect(after.successResultId).toBe(before.successResultId);
    expect(after.successSourceExists).toBe(false);
    const final = await evidence();
    expect(final.population).toEqual(initial.population);
    expect(final.total).toBe(initial.total);
    expect(final.record.successItems).toBe(2);
    // Slice 48 RO-4: the same Task's current flow status updates with the
    // legal continuation (completed in both variants — the resolved conflict
    // organizes and the technical sibling is a settled file fact) while the
    // frozen original stage window never moves.
    expect(final.record.status).toBe("completed");
    expect(final.record.executionStartedAt).toBe(
      initial.record.executionStartedAt,
    );
    expect(final.record.executionFinishedAt).toBe(
      initial.record.executionFinishedAt,
    );
    if (technicalSibling) {
      // Slice 48: the independent technical failure stays an unresolved file
      // fact on the same Task; the flow itself completed (never the retired
      // partial_success aggregate).
      expect(final.record.status).toBe("completed");
      const failed = state.items.find(
        (v: { status: string }) => v.status === "failed",
      );
      expect(failed).toBeTruthy();
      const untouched = await (
        await page.request.get(
          `/__harness__/task-item-recovery-state?itemId=${failed.itemId}`,
        )
      ).json();
      expect(untouched.sourceExists).toBe(true);
    }
  });
}

test("Run once uses the shared configured file limit", async ({ page }) => {
  const fixture = await page.request.post(
    "/__harness__/seed-run-once-mixed-scope?conflict=0",
  );
  expect(fixture.ok()).toBe(true);
  await publishRunOnceDefinition(page, { sourceScope: "电影" });
  const prior = (await engineSettings(page)).target!.values;
  try {
    await connectOn(page, "/configuration");
    const settings = page.getByRole("region", { name: "系统运行设置" });
    await settings.getByLabel("单次整理文件上限").fill("1");
    await settings.getByRole("button", { name: "保存设置" }).click();
    await expect(settings.getByText(/已发布新的目标值/)).toBeVisible();

    await openAutomationList(page);
    const row = page.locator(
      `[data-automation-definition-row="${DEFINITION_ID}"]`,
    );
    await row.getByRole("button", { name: "运行一次", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "确认运行一次" });
    await expect(dialog.getByText("1 个主文件", { exact: true })).toBeVisible();
    const admitted = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/run-once"),
    );
    await dialog.getByRole("button", { name: "确认运行", exact: true }).click();
    const response = await admitted;
    expect(response.status()).toBe(202);
    const { taskId: id } = (await response.json()) as { taskId: string };
    expect((await runOnceState(page, id)).effectivePrimaryLimit).toBe(1);
    const result = await page.request.post(
      `/__harness__/run-automation-run-once-worker?discoveryId=${id}&failureFixture=first`,
    );
    expect(await result.json()).toMatchObject({
      advanced: true,
      status: "completed",
    });
    expect((await runOnceState(page, id)).items).toMatchObject([
      { path: "电影/One.2001.mkv", status: "failed" },
    ]);

    const nextId = await runOnceFromList(page);
    const next = await page.request.post(
      `/__harness__/run-automation-run-once-worker?discoveryId=${nextId}`,
    );
    expect(await next.json()).toMatchObject({
      advanced: true,
      status: "completed",
    });
    expect((await runOnceState(page, nextId)).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "电影/One.2001.mkv",
          status: "skipped",
        }),
        expect.objectContaining({
          path: "电影/Two.2002.mkv",
          status: "success",
        }),
      ]),
    );
  } finally {
    await restoreEngineSettings(page, prior);
  }
});

test("Run once history shows the saved analysis without an overflow policy notice", async ({
  page,
}) => {
  await publishRunOnceDefinition(page, { sourceScope: "电影" });
  const seeded = await page.request.post(
    `/__harness__/seed-automation-run-once-analysis?definitionId=${DEFINITION_ID}`,
  );
  expect(seeded.ok()).toBe(true);
  const { discoveryId } = (await seeded.json()) as { discoveryId: string };
  const before = await organizingTaskIds(page);

  await connectOn(page, `/operations/automation/occurrences/${DEFINITION_ID}`);
  await page.getByRole("link", { name: "Historical analysis" }).click();
  await expect(page).toHaveURL(
    `/operations/automation/run-once/${discoveryId}`,
  );
  const scope = page.getByRole("region", { name: "定义范围" });
  await expect(scope.getByText("电影", { exact: true })).toBeVisible();
  await expect(scope.getByText("本次可执行上限")).toBeVisible();
  await expect(
    page.getByText("这是保留的历史分析记录。", { exact: false }),
  ).toBeVisible();
  await expect(scope.getByText(/超出上限时/)).toHaveCount(0);
  expect(await organizingTaskIds(page)).toEqual(before);
});
