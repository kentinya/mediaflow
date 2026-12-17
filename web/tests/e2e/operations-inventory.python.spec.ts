import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Locator,
  type Response as PlaywrightResponse,
  type Page,
} from "@playwright/test";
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
 * Real-Python browser proof for the unified run inventory (Task 42.1) and the
 * selected-run detail journey (Task 42.2).
 *
 * This spec runs against `playwright.python.config.ts`, which starts
 * `scripts/operations_inventory_harness.py`: one Python process serving the
 * built V2 artifact and the real `MediaFlowApi` over one temporary SQLite
 * runtime database. Every seeded run was created by a real supported
 * producer (remote Task admission, the production Task coordinator and the
 * scheduler's admission method), and the Worker claim below runs the real
 * resident Task engine. The rich detail population (items, Results,
 * operational logs, captured evidence) is written through the repository's
 * own write paths, so every 任务详情/操作记录 assertion reads durable rows.
 * No production media, credential, Storage adapter, Provider or external
 * service is involved; the token is a throwaway harness value.
 *
 * Proven journeys: admission→Task claim with stable run counts and
 * preserved identity, server-side filtered selection/return, Worker-waiting
 * evidence before a Worker runs, durable historical identity after a real
 * restart of the runtime database, side-effect-free reads (the landing only
 * ever issues GET requests), and the bounded detail read — progress
 * accounting, server-filtered items, one item's evidence, the exactly-linked
 * record stream, the result package download, and URL-owned tab/filter state
 * that survives reload and history navigation.
 *
 * Tests run sequentially in declaration order against one harness database;
 * the Worker-claim proof runs last so the one Task it advances cannot change
 * another journey's expected population.
 */

const TOKEN = "harness-viewer-token";
const ADMIN_TOKEN = "harness-admin-token";
const BASE = "http://127.0.0.1:4183";
const TASK45_RECOVERY_EVIDENCE = "test-results/task45.3-recovery-evidence";
/** The four runs seeded by real producers through supported admission paths. */
// The real population read at suite start, so an earlier real-Python spec's
// completed runs are part of the truth instead of a hard-coded offset.
let seededRunTotal = 4;

test.beforeAll(async ({ request }) => {
  const response = await request.get(`${BASE}/api/operations/runs`, {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  expect(response.ok()).toBe(true);
  const population = (await response.json()) as { readonly total: number };
  seededRunTotal = population.total;
});

/** The exact persisted scope of the rich detail run created by the harness. */
const RICH_RUN_SCOPE = "Movies/Harness/Failed";

async function connect(page: Page, token = TOKEN): Promise<void> {
  await page.goto("/");
  await submitSignIn(page, accountForToken(token));
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
}

async function reconnectAtCurrentRoute(
  page: Page,
  token: string,
): Promise<void> {
  // A still-valid server session restores the route directly; after an
  // explicit sign-out the same helper submits the real login form.
  const signIn = page.getByLabel("账号");
  const authenticated = page.getByRole("button", { name: "Account menu" });
  await expect(signIn.or(authenticated).first()).toBeVisible();
  await submitSignIn(page, accountForToken(token));
}

/** Record every product API request the page issues (methods included). */
function recordApiCalls(
  page: Page,
): { method: string; path: string; search: string }[] {
  const api: { method: string; path: string; search: string }[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) {
      api.push({
        method: request.method(),
        path: url.pathname,
        search: url.search,
      });
    }
  });
  return api;
}

async function openInventory(page: Page): Promise<void> {
  const selectedDetail = page.getByRole("dialog", { name: "运行详情" });
  if ((await selectedDetail.count()) > 0) {
    await selectedDetail.getByRole("button", { name: "关闭详情" }).click();
    await expect(selectedDetail).toHaveCount(0);
  }
  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  await expect(page).toHaveURL(/\/operations$/);
  await expect(
    page.getByRole("heading", { name: "任务中心", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("table")).toBeVisible();
}

/** Enter the Files-owned dialog at its overview, then one exact file detail. */
async function openFilesOverviewFile(
  card: Locator,
  filename?: string,
): Promise<void> {
  const overview = card.getByRole("region", { name: "本次整理概览" });
  await expect(overview).toBeVisible({ timeout: 30_000 });
  const button =
    filename === undefined
      ? overview.getByRole("button", { name: /^查看 / }).first()
      : overview.getByRole("button", { name: `查看 ${filename}` });
  await button.click();
}

type NativeRecoveryKind =
  | "recognition"
  | "metadata"
  | "metadata_correction"
  | "classification"
  | "conflict"
  | "conflict_overwrite";

type NativeConfirmationScenario = "normal" | "late" | "explicit" | "race";

type NativeRecoverySeed = {
  readonly runId: string;
  readonly taskId: string;
  readonly itemId: string;
  readonly sourcePath: string;
  readonly providerId: string;
  readonly targetPath: string;
};

async function seedNativeRecovery(
  request: APIRequestContext,
  kind: NativeRecoveryKind,
  variant?: string,
): Promise<NativeRecoverySeed> {
  const query = new URLSearchParams({ kind });
  if (variant !== undefined) query.set("variant", variant);
  const response = await request.post(
    `${BASE}/__harness__/seed-task-item-recovery?${query.toString()}`,
  );
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as NativeRecoverySeed;
}

async function openNativeRecovery(
  page: Page,
  seeded: NativeRecoverySeed,
): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 720 });
  await connect(page, ADMIN_TOKEN);
  await openInventory(page);
  const filter = seeded.sourcePath.startsWith("Classification")
    ? "分类"
    : seeded.sourcePath.startsWith("Conflict")
      ? "冲突"
      : seeded.sourcePath.startsWith("Recovery")
        ? "识别"
        : "元数据";
  await page.getByRole("button", { name: "需要处理", exact: true }).click();
  const problemFiles = page.getByRole("region", { name: "问题文件" });
  await expect(problemFiles).toBeVisible();
  await problemFiles
    .getByRole("group", { name: "问题类型" })
    .getByRole("button", { name: new RegExp(`^${filter}`) })
    .click();
  const sourceFileName =
    seeded.sourcePath.split("/").at(-1) ?? seeded.sourcePath;
  const sourceItem = problemFiles
    .getByRole("listitem")
    .filter({ hasText: sourceFileName });
  await expect(sourceItem).toHaveCount(1);
  await sourceItem.getByRole("button").click();
  const recovery = page
    .getByRole("dialog", { name: "运行详情" })
    .getByRole("region", { name: "条目审核与恢复" });
  await expect(recovery).toBeVisible();
}

async function chooseNativeRecoveryDecision(
  page: Page,
  recovery: Locator,
  seeded: NativeRecoverySeed,
  kind: NativeRecoveryKind,
  outcome: "capacity_full" | "lost_response" | null = null,
): Promise<void> {
  if (kind === "metadata_correction") {
    const searchResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/tasks/${seeded.taskId}/items/${seeded.itemId}/recovery/metadata-search`,
    );
    await recovery.getByRole("button", { name: "搜索元数据" }).click();
    expect((await searchResponse).status()).toBe(200);
    await recovery
      .getByRole("radio", { name: new RegExp(`${seeded.providerId}$`) })
      .check();
  } else if (kind === "metadata") {
    await recovery
      .getByRole("radio", { name: new RegExp(`${seeded.providerId}$`) })
      .check();
  } else if (kind === "classification") {
    await recovery.getByRole("radio").first().check();
  } else if (kind === "conflict") {
    await recovery
      .getByRole("radio", { name: "保留原目标，另存新文件" })
      .check();
  } else if (kind === "conflict_overwrite") {
    await recovery.getByRole("radio", { name: "按许可替换现有目标" }).check();
    await recovery
      .getByRole("checkbox", {
        name: "我选择按许可覆盖此目标，执行前再次核对实际影响",
      })
      .check();
  } else {
    await recovery.getByRole("radio", { name: /Special/ }).check();
  }

  const decisionResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/tasks/${seeded.taskId}/items/${seeded.itemId}/recovery/decision`,
  );
  const continuationResponse =
    outcome === "lost_response"
      ? null
      : page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname ===
              `/api/tasks/${seeded.taskId}/items/${seeded.itemId}/recovery/continue`,
        );
  await recovery.getByRole("button", { name: "保存并重新分析" }).click();
  expect((await decisionResponse).status()).toBe(200);
  if (continuationResponse !== null) {
    expect((await continuationResponse).status()).toBe(
      outcome === "capacity_full" ? 409 : 202,
    );
  } else {
    await expect(recovery.getByText(/请求响应未送达/).first()).toBeVisible();
    const reread = recovery.getByRole("button", {
      name: "重新读取条目",
      exact: true,
    });
    await reread.click();
    await expect(reread).toHaveCount(0);
  }
}

/** Confirm one real native summary, including its lost-response recovery. */
async function confirmNativeRecovery(
  page: Page,
  request: APIRequestContext,
  recovery: Locator,
  confirm: Locator,
  seeded: NativeRecoverySeed,
  scenario: NativeConfirmationScenario,
): Promise<void> {
  const executePath = /\/api\/operations\/organize\/previews\/[^/]+\/execute$/;
  if (scenario === "normal") {
    const summary = recovery.getByRole("region", { name: "新计划摘要" });
    const evidencePath = `${BASE}/api/operations/runs/${seeded.runId}/items/${seeded.itemId}`;
    let releaseExecute = () => {};
    let releaseEvidence = () => {};
    const executeGate = new Promise<void>((resolve) => {
      releaseExecute = resolve;
    });
    const evidenceGate = new Promise<void>((resolve) => {
      releaseEvidence = resolve;
    });
    await page.route(executePath, async (route) => {
      await executeGate;
      await route.continue();
    });
    await page.route(evidencePath, async (route) => {
      await evidenceGate;
      await route.continue();
    });
    const confirmResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        executePath.test(new URL(response.url()).pathname),
    );
    try {
      const geometry = () =>
        summary.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const scroller = element.closest(".mf-modal-body-scroll");
          return {
            y: rect.top + (scroller?.scrollTop ?? 0),
            height: rect.height,
          };
        });
      const before = await geometry();
      const confirmSize = () =>
        confirm.evaluate((element) => {
          const { width, height } = element.getBoundingClientRect();
          return { width, height };
        });
      const beforeSize = await confirmSize();
      await confirm.click();
      await expect(confirm).toBeDisabled();
      await expect(confirm).toHaveAttribute("aria-busy", "true");
      expect(await confirmSize()).toEqual(beforeSize);
      await expect(recovery.getByText("操作请求仍在进行")).toHaveCount(0);
      const submitting = await geometry();
      expect(Math.abs(submitting.y - before.y)).toBeLessThan(2);
      expect(Math.abs(submitting.height - before.height)).toBeLessThan(2);
      releaseExecute();

      const confirmed = await confirmResponse;
      expect(confirmed.status()).toBe(202);
      const confirmation = (await confirmed.json()) as {
        readonly taskId: string;
        readonly executionId: string;
      };
      expect(confirmation.taskId).toBe(seeded.taskId);
      const detail = page.getByRole("dialog", { name: "运行详情" });
      await expect(
        detail.getByRole("heading", { name: "已受理，等待执行" }),
      ).toBeVisible();
      await expect(confirm).toBeDisabled();
      await expect(summary.getByText("已受理", { exact: true })).toHaveCount(0);
      expect(
        Math.abs((await geometry()).height - submitting.height),
      ).toBeLessThan(2);
      releaseEvidence();
      await expect(summary).toHaveCount(0);
      await expect(
        detail.getByRole("region", { name: "条目证据" }),
      ).toContainText("执行请求已受理，正在等待后台安排。");
      await expect(
        detail.getByText("恢复操作状态", { exact: true }),
      ).toHaveCount(0);
    } finally {
      releaseExecute();
      releaseEvidence();
      await page.unroute(evidencePath);
      await page.unroute(executePath);
    }
    return;
  }

  let admissionReads = 0;
  const onAdmission = (response: PlaywrightResponse) => {
    const url = new URL(response.url());
    if (
      response.request().method() === "GET" &&
      /\/api\/operations\/organize\/previews\/[^/]+\/admission$/.test(
        url.pathname,
      )
    ) {
      admissionReads += 1;
    }
  };
  page.on("response", onAdmission);
  const executionIds = async (): Promise<string[]> => {
    const state = (await (
      await request.get(
        `${BASE}/__harness__/task-item-recovery-state?itemId=${seeded.itemId}`,
      )
    ).json()) as { readonly executionIds: string[] };
    return state.executionIds;
  };
  let executeAttempts = 0;
  let originalUpstream: Promise<APIResponse | null> | null = null;
  // Reading through a closure keeps the declared type at the assertion site:
  // TypeScript cannot see that the route handler already assigned it.
  const upstream = (): Promise<APIResponse | null> | null => originalUpstream;
  let markSecondStarted: (() => void) | undefined;
  let releaseSecond: (() => void) | undefined;
  const secondStarted = new Promise<void>((resolve) => {
    markSecondStarted = resolve;
  });
  const secondMayContinue = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });
  if (scenario === "late" || scenario === "race") {
    const armed = await request.post(
      `${BASE}/__harness__/arm-execute-admission`,
    );
    expect(armed.ok()).toBeTruthy();
  }
  await page.route(executePath, async (route) => {
    executeAttempts += 1;
    if (scenario === "explicit" && executeAttempts === 1) {
      // This request never reaches the real service. The browser still has
      // the exact retained identity and may explicitly confirm it later.
      await route.abort("failed");
      return;
    }
    if (executeAttempts === 1) {
      originalUpstream = route.fetch().catch(() => null);
      await expect
        .poll(async () => {
          const state = await (
            await request.get(`${BASE}/__harness__/execute-admission-state`)
          ).json();
          return state.reached;
        })
        .toBe(true);
      // The real request is paused before admission; only its browser response
      // is lost. Separate admission GETs can now prove there is no record yet.
      await route.abort("connectionreset");
      return;
    }
    if (scenario === "race") {
      markSecondStarted?.();
      await secondMayContinue;
    }
    await route.continue();
  });
  const secondResponse =
    scenario === "late"
      ? null
      : page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            executePath.test(new URL(response.url()).pathname),
        );

  try {
    await confirm.click();
    await expect
      .poll(() => admissionReads, { timeout: 10_000 })
      .toBeGreaterThanOrEqual(2);
    expect(await executionIds()).toHaveLength(0);
    await expect(recovery.getByText(/本次确认暂未确认/)).toBeVisible();
    await expect(recovery.getByText(/本次确认未获受理/)).toHaveCount(0);
    // The automatic read owns the waiting confirmation. No manual
    // reconciliation entry may compete with it or restart the same read.
    await expect(
      recovery.getByRole("button", { name: /重新读取条目后再继续/ }),
    ).toHaveCount(0);
    expect(executeAttempts).toBe(1);
    const sameBatch = recovery.getByRole("button", {
      name: "确认同一批（1 项）",
    });
    await expect(sameBatch).toBeEnabled();

    if (scenario === "late") {
      await request.post(`${BASE}/__harness__/release-execute-admission`);
      await expect.poll(executionIds).toHaveLength(1);
      const original = await upstream();
      if (original !== null) expect(original.status()).toBe(202);
    } else {
      if (scenario === "race") {
        await sameBatch.click();
        await secondStarted;
        // Let the delayed original win before the explicit request reaches
        // admission. The backend must fold/refuse the loser without a second
        // durable execution, and the panel must reconcile either response.
        await request.post(`${BASE}/__harness__/release-execute-admission`);
        await expect.poll(executionIds).toHaveLength(1);
        const original = await upstream();
        if (original !== null) expect(original.status()).toBe(202);
        releaseSecond?.();
      } else {
        await sameBatch.click();
      }
      const response = await secondResponse!;
      expect([202, 409]).toContain(response.status());
      if (response.status() === 202) {
        expect(await response.json()).toMatchObject({ taskId: seeded.taskId });
      }
      await expect.poll(executionIds).toHaveLength(1);
    }

    await expect(
      page.getByRole("region", { name: "条目证据" }).getByText("当前结果"),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(new RegExp(`run=${seeded.taskId}`));
    await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
    expect(await executionIds()).toHaveLength(1);
    expect(executeAttempts).toBe(scenario === "late" ? 1 : 2);
  } finally {
    if (scenario === "late" || scenario === "race") {
      await request.post(`${BASE}/__harness__/release-execute-admission`);
    }
    releaseSecond?.();
    await page.unroute(executePath);
    page.off("response", onAdmission);
  }
}

async function finishNativeRecovery(
  page: Page,
  request: APIRequestContext,
  recovery: Locator,
  seeded: NativeRecoverySeed,
  kind: NativeRecoveryKind,
  confirmationScenario: NativeConfirmationScenario,
): Promise<void> {
  const analysis = await (
    await request.post(
      `${BASE}/__harness__/run-task-item-recovery-worker?itemId=${seeded.itemId}`,
    )
  ).json();
  expect(analysis).toMatchObject({ ran: true, analysisCompleted: true });
  let state = await (
    await request.get(
      `${BASE}/__harness__/task-item-recovery-state?itemId=${seeded.itemId}`,
    )
  ).json();
  expect(state).toMatchObject({ taskId: seeded.taskId, sourceExists: true });
  const providerCallsAfterAnalysis = state.providerCalls;
  if (seeded.targetPath) {
    expect(state.conflictTargetPreserved).toBe(true);
  }
  await request.post(`${BASE}/__harness__/register-manual-worker`);
  const summary = page.getByRole("region", { name: "新计划摘要" });
  const prepare = recovery.getByRole("button", {
    name: "生成计划摘要并在此确认",
  });
  await expect(summary.or(prepare)).toBeVisible();
  if (await prepare.isVisible()) await prepare.click();
  await expect(summary).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "状态与流程" })
      .getByRole("heading", { name: "等待确认", exact: true }),
  ).toBeVisible();
  await expect(summary.getByText("等待明确确认")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "继续整理", exact: true }),
  ).toHaveCount(0);
  await expect(summary.getByRole("button", { name: "刷新" })).toHaveCount(0);
  await expect(summary).toContainText(seeded.sourcePath);
  state = await (
    await request.get(
      `${BASE}/__harness__/task-item-recovery-state?itemId=${seeded.itemId}`,
    )
  ).json();
  expect(state.sourceExists).toBe(true);
  expect(state.providerCalls).toBe(providerCallsAfterAnalysis);
  if (seeded.targetPath) {
    expect(state.conflictTargetPreserved).toBe(true);
  }

  await expect(
    recovery.getByRole("button", { name: "保存并重新分析" }),
  ).toHaveCount(0);
  if (kind === "metadata") {
    await page.reload();
    await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
    await expect(summary).toBeVisible();
    await expect(
      recovery.getByRole("button", { name: "保存并重新分析" }),
    ).toHaveCount(0);
  }
  const confirm = summary.getByRole("button", { name: /确认继续整理 1 项/ });
  await confirm.scrollIntoViewIfNeeded();
  await expect(confirm).toBeVisible();
  mkdirSync("test-results/PATCH-20261111-2", { recursive: true });
  await page.screenshot({
    path: `test-results/PATCH-20261111-2/${kind}-${confirmationScenario}.png`,
    fullPage: true,
    animations: "disabled",
  });
  if (kind === "conflict_overwrite") {
    await expect(confirm).toBeDisabled();
    await summary
      .getByRole("checkbox", {
        name: "按已审阅的方案替换 1 个已有目标",
      })
      .check();
    await expect(confirm).toBeEnabled();
  }
  await confirmNativeRecovery(
    page,
    request,
    recovery,
    confirm,
    seeded,
    confirmationScenario,
  );
  // The operator stays in the exact Task detail that confirmed the subset.
  await expect(page).not.toHaveURL(/organize\/execution/);
  const worker = await (
    await request.post(`${BASE}/__harness__/run-manual-worker`)
  ).json();
  expect(worker).toMatchObject({ completed: true });
  state = await (
    await request.get(
      `${BASE}/__harness__/task-item-recovery-state?itemId=${seeded.itemId}`,
    )
  ).json();
  expect(state.taskId).toBe(seeded.taskId);
  expect(state.sourceExists).toBe(false);
  expect(state.sourceResultHistory.length).toBeGreaterThan(0);
  expect(state.sourceResultHistory.at(-1).status).toBe("SUCCESS");
  const detail = page.getByRole("dialog", { name: "运行详情" });
  const evidence = detail.getByRole("region", { name: "条目证据" });
  await expect(
    detail.getByRole("heading", {
      name: "流程已完成（恢复成功）",
      exact: true,
    }),
  ).toBeVisible();
  await expect(detail.getByRole("region", { name: "处理进度" })).toHaveText(
    "处理进度1 / 1 个主文件",
  );
  await expect(
    evidence.getByText("移动已验证，目标文件可用。原位置已移除。"),
  ).toBeVisible();
  await expect(
    detail.locator(".mf-run-item-row-open .mf-run-item-status"),
  ).toHaveText("已验证成功");
  // The file finishing must not re-open recovery, remount the dialog, or
  // replace the selected file's evidence with an execution-route handoff.
  await expect(detail.getByRole("region", { name: "新计划摘要" })).toHaveCount(
    0,
  );
  await expect(
    detail.getByText(/常驻 Worker 将执行已确认的精确子集/),
  ).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`run=${seeded.taskId}`));
  if (confirmationScenario !== "normal") {
    expect(state.executionIds).toHaveLength(1);
    expect(state.sourceResultHistory).toHaveLength(1);
  }
  if (kind === "conflict") {
    expect(state.conflictTargetPreserved).toBe(true);
  }
  if (kind === "conflict_overwrite") {
    expect(state.conflictTargetPreserved).toBe(false);
  }
}

async function expectSingleFileRecoveryFlow(page: Page): Promise<void> {
  const flow = page
    .getByRole("dialog", { name: "运行详情" })
    .getByRole("region", { name: "状态与流程" });
  await expect(flow.getByRole("heading")).toHaveText("等待处理");
  await expect(
    flow.getByText("在下方展开对应文件的证据，查看原因和可用操作。", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(flow.getByRole("region", { name: "处理进度" })).toHaveText(
    "处理进度0 / 1 个主文件",
  );
  await expect(flow.getByText("当前业务问题")).toHaveCount(0);
}

async function runNativeRecoveryJourney(
  page: Page,
  request: APIRequestContext,
  kind: NativeRecoveryKind,
  heading: RegExp,
  options: {
    readonly variant?: string;
    readonly confirmation?: NativeConfirmationScenario;
  } = {},
): Promise<NativeRecoverySeed> {
  const seeded = await seedNativeRecovery(request, kind, options.variant);
  await openNativeRecovery(page, seeded);
  const nativeDetail = page.getByRole("dialog", { name: "运行详情" });
  const recovery = nativeDetail.getByRole("region", {
    name: "条目审核与恢复",
  });
  await expect(recovery.getByRole("heading", { name: heading })).toBeVisible();
  await expectSingleFileRecoveryFlow(page);
  // The row retains the persisted checkpoint reason. The expanded evidence
  // leads with the file's identity and the approved decision heading.
  const problemReason: Readonly<Record<NativeRecoveryKind, string>> = {
    recognition: "识别结果需要确认",
    metadata: "元数据候选需要确认",
    metadata_correction: "元数据搜索需要修正",
    classification: "分类目标需要确认",
    conflict: "目标冲突需要处理",
    conflict_overwrite: "目标冲突需要处理",
  };
  const nativeItems = nativeDetail.getByRole("region", { name: "主条目" });
  // The compact row names the file; its full source path stays in evidence.
  const nativeFileName =
    seeded.sourcePath.split("/").at(-1) ?? seeded.sourcePath;
  const nativeRow = nativeItems
    .locator(".mf-run-item-row")
    .filter({ hasText: nativeFileName })
    .first();
  await expect(nativeRow).toBeVisible();
  await expect(nativeRow.locator(".mf-run-item-summary")).toHaveText(
    problemReason[kind],
  );
  await expect(
    nativeRow.getByRole("button", { name: "查看证据" }),
  ).toBeVisible();
  await expect(
    nativeDetail
      .getByRole("region", { name: "条目证据" })
      .getByRole("heading", { name: nativeFileName, exact: true }),
  ).toBeVisible();
  await expect(
    recovery.getByRole("button", { name: "保存并重新分析" }),
  ).toBeDisabled();
  const metadataSearches: string[] = [];
  page.on("request", (requestValue) => {
    const url = new URL(requestValue.url());
    if (url.pathname.endsWith("/recovery/metadata-search")) {
      metadataSearches.push(url.pathname);
    }
  });
  const calls = recordApiCalls(page);
  if (kind === "classification")
    await page.setViewportSize({ width: 390, height: 844 });
  const outcome =
    kind === "recognition"
      ? "capacity_full"
      : kind === "metadata_correction"
        ? "lost_response"
        : null;
  const continuationPath = `/api/tasks/${seeded.taskId}/items/${seeded.itemId}/recovery/continue`;
  if (outcome !== null) {
    await page.route(
      `**${continuationPath}`,
      async (route) => {
        if (outcome === "capacity_full") {
          // Python integration separately proves real full-capacity persistence.
          await route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "capacity_full" } }),
          });
        } else {
          const response = await route.fetch();
          expect(response.status()).toBe(202);
          await route.abort("failed");
        }
      },
      { times: 1 },
    );
  }
  await chooseNativeRecoveryDecision(page, recovery, seeded, kind, outcome);
  if (outcome === "capacity_full") {
    await expect(recovery.getByText(/共享队列已满/)).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    const retry = recovery.getByRole("button", {
      name: "保存并重新分析",
    });
    await expect(retry).toBeEnabled();
    await retry.scrollIntoViewIfNeeded();
    mkdirSync("test-results/PATCH-20261111-2", { recursive: true });
    await page.screenshot({
      path: "test-results/PATCH-20261111-2/capacity-full.png",
      animations: "disabled",
    });
    const admitted = page.waitForResponse(
      (response) => new URL(response.url()).pathname === continuationPath,
    );
    await retry.click();
    expect((await admitted).status()).toBe(202);
    // The accepted same-Task analysis now owns the saved action position; the
    // old retry-shaped checkpoint must not expose a second analysis button.
    await expect(recovery.getByText("正在重新分析")).toBeVisible();
    await expect(
      recovery.getByRole("button", { name: "保存并重新分析" }),
    ).toHaveCount(0);
    await expect(recovery.getByText("继续此条目的安全分析")).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 720 });
  }
  await expect(recovery.getByText("正在重新分析")).toBeVisible();
  await expectSingleFileRecoveryFlow(page);
  const confirmationScenario = options.confirmation ?? "normal";
  await finishNativeRecovery(
    page,
    request,
    recovery,
    seeded,
    kind,
    confirmationScenario,
  );
  expect(
    calls.filter(
      (call) =>
        call.method === "POST" && call.path.endsWith("/recovery/continue"),
    ),
  ).toHaveLength(outcome === "capacity_full" ? 2 : 1);
  expect(
    calls.filter(
      (call) =>
        call.method === "POST" && call.path.endsWith("/recovery/decision"),
    ),
  ).toHaveLength(1);
  if (kind === "metadata_correction") {
    expect(metadataSearches).toHaveLength(1);
  }
  if (confirmationScenario !== "normal") {
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" &&
          /\/operations\/organize\/previews\/[^/]+\/execute$/.test(call.path),
      ),
    ).toHaveLength(confirmationScenario === "late" ? 1 : 2);
  }
  return seeded;
}

/**
 * Open ResourceLibrary Files and choose the organizing source there.
 *
 * Task46.3 RO-2: Files is the only normal entry for a new file-selection-based
 * organizing request.  The Task Center no longer offers a creation CTA, an
 * independent library picker or a discovery section, so every real organizing
 * journey in this spec begins here.
 */
async function openOrganizingSource(
  page: Page,
  resourceLibraryId: string = "source",
): Promise<void> {
  // Files is the only entry that selects live files.  Navigating in-app keeps
  // the authenticated shell, and the exact library is then chosen on the page's
  // own library strip (never a second independent picker entry point).
  await page.getByRole("link", { name: "Files", exact: true }).click();
  await expect(page).toHaveURL(/\/resourcelib\/files/);
  if (resourceLibraryId !== "") {
    await page
      .getByRole("button", { name: new RegExp(resourceLibraryId) })
      .first()
      .click();
  }
  // The library page no longer has an in-page directory tree; the live table
  // is the browsing surface.
  await expect(page.getByRole("table")).toBeVisible();
}

/** The server-reported run total rendered beside the bounded page. */
/** The server-reported run total currently rendered beside the page. */
async function currentRunTotal(page: Page): Promise<number> {
  const text = await page.getByText(/第 1 页起共 \d+ 条/).textContent();
  const match = text?.match(/共 (\d+) 条/);
  return Number(match?.[1] ?? NaN);
}

async function expectRunTotal(page: Page, expected: number): Promise<void> {
  if (expected === 0) {
    await expect(
      page.getByRole("heading", { name: /没有匹配的运行|还没有运行记录/ }),
    ).toBeVisible();
    return;
  }
  await expect(
    page.getByText(new RegExp(`第 1 页起共 ${expected} 条`)),
  ).toBeVisible();
}

/**
 * Isolate and select the one real `manual_organize` run whose durable detail
 * population (six items, two Results, two operational logs, one captured
 * evidence row) the Task 42.2 journey reads, then wait for its overview panel.
 */
async function selectRichRun(
  page: Page,
  checkFileResults = false,
): Promise<void> {
  // The rich run is terminal. Select its exact persisted scope from the ended
  // population; no lifecycle view retains the removed command filter.
  await page
    .getByRole("navigation", { name: "任务中心视图" })
    .getByRole("button", { name: "已结束", exact: true })
    .click();
  await expect(page.getByLabel("操作类型", { exact: true })).toHaveCount(0);
  await expect(page).not.toHaveURL(/command=/);
  const richRow = page.getByRole("row").filter({ hasText: RICH_RUN_SCOPE });
  await expect(richRow).toHaveCount(1);
  if (checkFileResults) {
    await expect(
      richRow.getByRole("cell", {
        name: "成功 1；有文件效果尚不清楚；有文件结果未记录",
        exact: true,
      }),
    ).toBeVisible();
  }
  await richRow.getByRole("button").first().click();
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  await expect(page).toHaveURL(/run=/);
}

test("the inventory renders real producer runs with truthful labels", async ({
  page,
}) => {
  await connect(page);
  await openInventory(page);

  // Two real API-admitted Jobs and two coordinator-created Tasks appear as
  // four runs: pre-Task pending admissions and standalone Tasks both visible.
  await expectRunTotal(page, seededRunTotal);
  // Both admitted Jobs are the one supported organize command; the rich detail
  // Task records the manual organize command. The retired Scan/Preview work
  // kinds no longer exist, so no run carries their labels.
  await expect(page.getByRole("cell", { name: /^整理/ }).first()).toBeVisible();
  await expect(
    page.getByRole("cell", { name: /^手动整理/ }).first(),
  ).toBeVisible();
  await expect(page.getByText("预览", { exact: true })).toHaveCount(0);
  await expect(page.getByText("扫描", { exact: true })).toHaveCount(0);
  // The definition-pinned Job carries the scheduled trigger; the API-admitted
  // Job carries the automation trigger; standalone Tasks are manual.
  await expect(page.getByText("计划任务").first()).toBeVisible();
  await expect(page.getByText("自动化").first()).toBeVisible();
  await expect(page.getByText("手动").first()).toBeVisible();
  // The four first-level views share one horizontal navigation row, and the
  // summary is over the whole authorized population.
  const views = page.getByRole("navigation", { name: "任务中心视图" });
  for (const label of ["全部任务", "进行中", "需要处理", "已结束"]) {
    await expect(
      views.getByRole("button", { name: label, exact: true }),
    ).toBeVisible();
  }
  await expect(
    views.getByRole("button", { name: "冲突处理", exact: true }),
  ).toHaveCount(0);
  await expect(
    views.getByRole("button", { name: "失败恢复", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("任务总数").first()).toBeVisible();

  // Slice46 RO-4: the retired global Worker/resident block and its exclusive
  // readiness reads are gone; the center still reads its own inventory.
  await expect(page.getByText(/Worker 就绪/)).toHaveCount(0);
  await expect(page.getByText(/Worker 未就绪/)).toHaveCount(0);
  await expect(page.getByText(/常驻服务状态/)).toHaveCount(0);
  // Task46.3 RO-2: the center's new-organize CTA, independent library picker,
  // manual-action and discovery sections are removed.  New file-selection work
  // starts from ResourceLibrary Files, so none of them may render here.
  await expect(page.getByRole("heading", { name: "手动操作" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "整理发现" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "新建整理任务" })).toHaveCount(0);

  // Privacy: neither the harness's host database path, an absolute host root
  // nor the throwaway token ever reaches the DOM.
  const html = await page.content();
  expect(html).not.toContain("/tmp/");
  expect(html).not.toContain("sqlite3");
  expect(html).not.toContain(TOKEN);
});

test("reads are side-effect free: only GET requests leave the landing", async ({
  page,
}) => {
  await connect(page);
  const api = recordApiCalls(page);
  await openInventory(page);

  // Select one run and wait for the system's next inventory read.
  await page.getByRole("table").getByRole("button").first().click();
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  await page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/operations/runs" &&
      response.request().method() === "GET",
  );

  expect(api.length).toBeGreaterThan(0);
  const mutations = api.filter((entry) => entry.method !== "GET");
  expect(mutations).toEqual([]);
});

test("server-side filtered selection and return keep the list context", async ({
  page,
}) => {
  await connect(page);
  await openInventory(page);

  // The ended view keeps its lifecycle population and exact selected detail.
  const views = page.getByRole("navigation", { name: "任务中心视图" });
  await views.getByRole("button", { name: "已结束", exact: true }).click();
  await expect(page).toHaveURL(/view=ended/);
  const failedRow = page.getByRole("row").filter({ hasText: RICH_RUN_SCOPE });
  await expect(failedRow).toHaveCount(1);
  await expect(page).toHaveURL(/view=ended/);

  // Select the failed run into its bounded overview of durable facts.
  await failedRow.getByRole("button").first().click();
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  await expect(detail.getByText(/失败/).first()).toBeVisible();
  await detail.getByRole("button", { name: "操作记录", exact: true }).click();
  await detail.getByText("任务信息与技术诊断").click();
  await expect(detail.getByText("触发方式")).toBeVisible();

  // Closing returns to the same filtered list; the reset clears the filters,
  // and the full All view still reopens the complete population — every step
  // was a bounded server-side read.
  await detail.getByRole("button", { name: "关闭详情" }).click();
  await expect(page.getByRole("dialog", { name: "运行详情" })).toHaveCount(0);
  await views.getByRole("button", { name: "全部任务", exact: true }).click();
  await expectRunTotal(page, seededRunTotal);
});

test("historical identity survives a real restart of the runtime database", async ({
  page,
  request,
}) => {
  await connect(page);
  await openInventory(page);
  await expectRunTotal(page, seededRunTotal);

  const before = await page
    .getByRole("table")
    .getByRole("button")
    .allInnerTexts();
  expect(before.length).toBeGreaterThan(0);

  // Restart the runtime database + API object over the same durable file.
  const restart = await request.post(`${BASE}/__harness__/restart`);
  expect(restart.ok()).toBeTruthy();

  // The next inventory poll rereads the same durable population: every run identity,
  // label, trigger and scope is byte-for-byte the same, because the inventory
  // never backfills display evidence from a current Active configuration.
  await page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/operations/runs" &&
      response.request().method() === "GET",
  );
  await expectRunTotal(page, seededRunTotal);
  const after = await page
    .getByRole("table")
    .getByRole("button")
    .allInnerTexts();
  expect(after).toEqual(before);
});

test("the selected run follows automatic reads and history navigation", async ({
  page,
}) => {
  const admitted = await page.request.post(
    `${BASE}/__harness__/seed-queued-task`,
  );
  expect(admitted.ok()).toBeTruthy();
  const queued = (await admitted.json()) as { readonly taskId: string };
  seededRunTotal += 1;
  const api = recordApiCalls(page);
  await connect(page);
  await openInventory(page);

  const overviewReads = () =>
    api.filter(
      (entry) =>
        entry.method === "GET" &&
        entry.path.startsWith("/api/operations/runs/"),
    ).length;

  // Select a real non-terminal run: the seeded pending admission stays
  // pending until a Worker claims it, so its overview keeps polling.
  const activeRow = page.getByRole("row").filter({ hasText: "待处理" }).first();
  await expect(activeRow).toBeVisible();
  await activeRow.getByRole("button").first().click();
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  expect(overviewReads()).toBeGreaterThanOrEqual(1);

  // Bounded polling: the selected overview is re-read while its state is
  // non-terminal (first read on selection, second read ~5s later).
  await expect
    .poll(overviewReads, { timeout: 6500, intervals: [250] })
    .toBeGreaterThanOrEqual(2);

  // Closing and reopening the exact run leaves the automatic read active.
  const beforeRefresh = overviewReads();
  await detail.getByRole("button", { name: "关闭详情" }).click();
  await expect(detail).toHaveCount(0);
  await expect(
    page
      .locator(".mf-operations-inventory > header")
      .getByRole("button", { name: "刷新", exact: true }),
  ).toHaveCount(0);
  await activeRow.getByRole("button").first().click();
  await expect(detail).toBeVisible();
  await expect
    .poll(overviewReads, { timeout: 10000, intervals: [250] })
    .toBeGreaterThan(beforeRefresh);

  // Selecting pushed a history entry: browser Back restores the list entry
  // (same URL, no selection) instead of leaving the route.
  await expect(page).toHaveURL(/run=/);
  await page.goBack();
  await expect(page).not.toHaveURL(/run=/);
  await expect(page.getByRole("dialog", { name: "运行详情" })).toHaveCount(0);
  await expect(page.getByRole("table")).toBeVisible();

  // At a desktop width the selection opens the centered modal card over the
  // full-width list, never a block stacked under or beside the list.
  await page.setViewportSize({ width: 1440, height: 900 });
  await activeRow.getByRole("button").first().click();
  const desktopDetail = page.getByRole("dialog", { name: "运行详情" });
  await expect(desktopDetail).toBeVisible();
  await expect(page.locator(".mf-run-has-detail")).toHaveCount(0);
  const cardBox = await desktopDetail.boundingBox();
  expect(cardBox).not.toBeNull();
  const card = cardBox as NonNullable<typeof cardBox>;
  expect(Math.abs(card.x + card.width / 2 - 1440 / 2)).toBeLessThanOrEqual(2);
  await expect(
    desktopDetail.getByRole("button", { name: "关闭详情" }),
  ).toBeVisible();
  const cancelled = await page.request.post(
    `${BASE}/api/tasks/${queued.taskId}/cancel`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(cancelled.ok()).toBeTruthy();
});

// -- Task 42.2: native run detail, progress and operation evidence ----------

test("the selected run detail reads progress, filtered items, evidence and records", async ({
  page,
  request,
}) => {
  const api = recordApiCalls(page);
  await connect(page);
  await openInventory(page);
  await selectRichRun(page, true);

  const detail = page.getByRole("dialog", { name: "运行详情" });

  // 任务详情 (the default tab) publishes the durable flow first, then the
  // processed range, then the independent file outcomes. The removed
  // accounting/tutorial paragraphs are not printed.
  await expect(detail.getByRole("button", { name: "任务详情" })).toBeVisible();
  await expect(
    detail
      .getByRole("region", { name: "状态与流程" })
      .getByRole("heading", { name: "任务流程失败" }),
  ).toBeVisible();
  const progress = detail.getByRole("region", { name: "处理进度" });
  // The two waiting/pending items are not processed files, even though the
  // enclosing Task flow failed.
  await expect(progress.getByText("4 / 6 个主文件")).toBeVisible();
  const fileResults = detail.getByRole("region", { name: "文件结果" });
  // The Task failure does not become a file failure. The missing Result,
  // unconfirmed effect and ordinary skip remain visible on their exact rows.
  await expect(fileResults.getByText("成功1", { exact: true })).toBeVisible();
  await expect(fileResults.getByText("失败0", { exact: true })).toBeVisible();
  await expect(
    fileResults.getByText(
      /其他结果|目标文件结果尚未确认|文件处理已结束，结果未记录/,
    ),
  ).toHaveCount(0);
  await expect(detail.getByText(/口径:整理计数/)).toHaveCount(0);
  await expect(detail.getByText(/效果确定性\(基于已读结果\)/)).toHaveCount(0);
  await expect(detail.getByText(/成功含义/)).toHaveCount(0);

  // The primary-item table renders every seeded durable item, with the
  // server-reported page-independent population totals beneath it.
  const items = detail.getByRole("region", { name: "主条目" });
  await expect(items.locator(".mf-run-item-row")).toHaveCount(6);
  await expect(items.getByText("Arrival.2016.2160p.mkv")).toBeVisible();
  await expect(items.getByText("Dune.2021.2160p.mkv")).toBeVisible();
  await expect(items.getByText("共 6 条")).toBeVisible();

  // Each compact row reads its own durable checkpoint effect. A verified
  // success, a success whose attempt stayed unverified, and an ordinary skip
  // never show the terminal replay restriction as an attention reason.
  const arrivalRow = items
    .locator(".mf-run-item-row")
    .filter({ hasText: "Arrival.2016.2160p.mkv" });
  const uncertainRow = items
    .locator(".mf-run-item-row")
    .filter({ hasText: "Blade.Runner.1982.1080p.mkv" });
  const skippedRow = items
    .locator(".mf-run-item-row")
    .filter({ hasText: "Sample.2020.WEB-DL.mkv" });
  const missingRow = items
    .locator(".mf-run-item-row")
    .filter({ hasText: "Dune.2021.2160p.mkv" });
  await expect(
    missingRow.getByText("文件结果缺失", { exact: true }),
  ).toBeVisible();
  await expect(arrivalRow.getByText("已验证成功")).toBeVisible();
  await expect(uncertainRow.getByText("效果未确认")).toBeVisible();
  await expect(
    uncertainRow.getByText("查看证据核对目标与已记录效果"),
  ).toBeVisible();
  await expect(skippedRow.getByText("已跳过")).toBeVisible();
  for (const row of [arrivalRow, uncertainRow, skippedRow]) {
    await expect(row.getByText(/已结束的条目不再提供重放/)).toHaveCount(0);
  }

  // An ordinary skip is its own settled result, not a missing Result row.
  await skippedRow.getByRole("button", { name: "查看证据" }).click();
  const skippedEvidence = detail.getByRole("region", { name: "条目证据" });
  await expect(
    skippedEvidence.getByRole("heading", {
      name: "文件证据：Sample.2020.WEB-DL.mkv",
    }),
  ).toBeVisible();
  await expect(
    skippedEvidence.locator(".mf-run-evidence-facts").getByText("已跳过"),
  ).toBeVisible();

  // A status filter is submitted to the server and kept in the URL, while
  // the whole-run totals stay page- and filter-independent.
  await items.getByLabel("状态筛选").selectOption("success");
  await expect(page).toHaveURL(/istat=success/);
  await expect
    .poll(
      () =>
        api.filter(
          (entry) =>
            entry.path.endsWith("/items") &&
            entry.search.includes("status=success"),
        ).length,
    )
    .toBeGreaterThan(0);
  await expect(items.locator(".mf-run-item-row")).toHaveCount(2);
  await expect(items.getByText("匹配 2 / 共 6 条")).toBeVisible();

  // One exact item's durable evidence: the checkpoint facts, its persisted
  // Result, the captured pipeline evidence and the plan-linked operational
  // log — all read through persisted IDs, never recomputed.
  await items.getByRole("button", { name: "查看证据" }).first().click();
  await expect(page).toHaveURL(/item=/);
  const evidence = detail.getByRole("region", { name: "条目证据" });
  await expect(
    evidence.getByRole("heading", {
      name: "文件证据：Arrival.2016.2160p.mkv",
    }),
  ).toBeVisible();
  const readableResult = evidence.locator(".mf-run-evidence-facts");
  await expect(
    readableResult.getByText(/已验证，目标文件可用。/),
  ).toBeVisible();
  // The compact facts state the verified operation separately from the outcome.
  await expect(
    readableResult.getByText(/ · (成功后原位置移除|原文件保留)/),
  ).toBeVisible();
  await expect(readableResult.getByText("目标", { exact: true })).toBeVisible();
  // This repository-written historical fixture has no reviewed manual plan;
  // its captured analysis remains in diagnostics without an empty basis block.
  await expect(evidence.getByText("处理依据", { exact: true })).toHaveCount(0);
  // The technical records stay reachable inside the diagnostics group.
  await evidence.getByText("技术诊断").click();
  await expect(evidence.getByText("计划与分析证据(1)")).toBeVisible();
  await expect(evidence.getByText("精确关联日志(1)")).toBeVisible();

  // Collapsing from deep in a long evidence block clamps the existing
  // scroll position to the shorter body's range, rather than resetting it.
  const originalViewport = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 460 });
  const arrivalToggle = arrivalRow.getByRole("button", { name: "查看证据" });
  const previousScroll = await arrivalToggle.evaluate((button) => {
    button.focus({ preventScroll: true });
    const scroller = button.closest<HTMLElement>(".mf-modal-body-scroll")!;
    scroller.scrollTop = scroller.scrollHeight;
    return scroller.scrollTop;
  });
  await arrivalToggle.press("Enter");
  await expect(evidence).toHaveCount(0);
  const { scrollTop, maxScroll } = await detail
    .locator(".mf-modal-body-scroll")
    .evaluate((node) => ({
      scrollTop: node.scrollTop,
      maxScroll: node.scrollHeight - node.clientHeight,
    }));
  expect(previousScroll).toBeGreaterThan(0);
  expect(maxScroll).toBeGreaterThan(0);
  expect(
    Math.abs(scrollTop - Math.min(previousScroll, maxScroll)),
  ).toBeLessThanOrEqual(1);
  await expect(arrivalToggle).toBeFocused();
  await page.setViewportSize(originalViewport);

  // The historical unconfirmed success keeps its own attempt and target in
  // the same evidence host instead of being read as a confirmed success.
  await uncertainRow.getByRole("button", { name: "查看证据" }).click();
  const uncertainEvidence = detail.getByRole("region", { name: "条目证据" });
  await expect(
    uncertainEvidence.getByRole("heading", {
      name: "文件证据：Blade.Runner.1982.1080p.mkv",
    }),
  ).toBeVisible();
  await expect(
    uncertainEvidence
      .locator(".mf-run-evidence-facts")
      .getByText("目标文件结果尚未确认", { exact: true }),
  ).toBeVisible();
  await expect(
    uncertainEvidence
      .locator(".mf-run-evidence-facts")
      .getByText("Movies/Blade Runner 1982/Blade Runner 1982.mkv"),
  ).toBeVisible();
  await expect(uncertainEvidence.getByText(/ · 已尝试,未验证/)).toBeVisible();

  // 操作记录 pages exactly-linked records on the server: the seeded
  // operational log, both Results and the captured evidence row.
  await detail.getByRole("button", { name: "操作记录" }).click();
  await expect(page).toHaveURL(/tab=records/);
  await expect(
    detail.getByRole("button", { name: "操作记录" }),
  ).toHaveAttribute("aria-current", "page");
  const records = detail.getByRole("region", {
    name: "操作记录",
    exact: true,
  });
  await expect(records.locator(".mf-run-record")).toHaveCount(5);
  await expect(
    records.getByRole("button", { name: /刷新|查看条目/ }),
  ).toHaveCount(0);
  await expect(records.getByText("organizer.execution_result")).toBeVisible();
  // The kind labels also exist as options of the type filter, so the proof
  // names the rendered record rows, not the hidden option nodes.
  await expect(
    records.locator(".mf-run-record-kind", { hasText: "运行日志" }).first(),
  ).toBeVisible();
  await expect(
    records.locator(".mf-run-record-kind", { hasText: "执行结果" }).first(),
  ).toBeVisible();
  await expect(
    records.locator(".mf-run-record-kind", { hasText: "分析与计划" }).first(),
  ).toBeVisible();
  await expect(records.getByText(/共 5 条记录/)).toBeVisible();

  // The record kind filter is a server-side read bound into the URL.
  await records.getByLabel("类型筛选").selectOption("log");
  await expect(page).toHaveURL(/rkind=log/);
  await expect
    .poll(
      () =>
        api.filter(
          (entry) =>
            entry.path.endsWith("/records") &&
            entry.search.includes("kind=log"),
        ).length,
    )
    .toBeGreaterThan(0);
  await expect(records.getByText("organizer.execution_result")).toBeVisible();
  await expect(records.getByText("匹配 2 条记录")).toBeVisible();

  // Every read of this journey — overview, items, records and item evidence —
  // is a side-effect-free GET; no verb can admit, continue or retry work.
  const detailReads = api.filter((entry) =>
    entry.path.startsWith("/api/operations/runs/"),
  );
  expect(detailReads.length).toBeGreaterThan(0);
  expect(detailReads.filter((entry) => entry.method !== "GET")).toEqual([]);

  // Browser Back returns to the filtered list with the run deselected: every
  // detail-state change replaced the selected history entry instead of
  // adding one of its own.
  await page.goBack();
  await expect(page).not.toHaveURL(/run=/);
  await expect(page.getByRole("dialog", { name: "运行详情" })).toHaveCount(0);
  // The ended population is read from the same server the page reads, so an
  // earlier real-Python spec's terminal runs are part of the truth.
  const endedPopulation = (await (
    await request.get(`${BASE}/api/operations/runs?view=ended`, {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    })
  ).json()) as { readonly total: number };
  await expectRunTotal(page, endedPopulation.total);
});

test("the eligible run exports its bounded result package as a real download", async ({
  page,
}) => {
  const api = recordApiCalls(page);
  await connect(page);
  await openInventory(page);
  await selectRichRun(page);

  const detail = page.getByRole("dialog", { name: "运行详情" });
  // A standalone Task run anchors on its own Task ID, so the task-scoped
  // result package resolves from the selected run's durable link.
  const runId = new URL(page.url()).searchParams.get("run");
  expect(runId).toBeTruthy();

  const downloadPromise = page.waitForEvent("download");
  await detail.getByRole("button", { name: "导出结果 JSON" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(`mediaflow-results-${runId}.json`);
  const packagePath = await download.path();
  expect(packagePath).toBeTruthy();

  // The downloaded file is the backend's own `mediaflow.results.v1` package:
  // bounded rows, a truthful ordering and a digest over results + source.
  const payload = JSON.parse(
    readFileSync(packagePath as string, "utf8"),
  ) as ResultPackage;
  expect(payload.packageKind).toBe("mediaflow.results.v1");
  expect(payload.packageSchemaVersion).toBe(1);
  expect(payload.truncated).toBe(false);
  expect(payload.source.scope).toBe("task");
  expect(payload.source.taskId).toBe(runId);
  expect(payload.source.ordering).toBe("created_at_asc,result_id_asc");
  expect(payload.results).toHaveLength(2);
  expect(payload.results.map((row) => row.effectCertainty)).toEqual([
    "verified_complete",
    "attempted_unverified",
  ]);
  expect(typeof payload.results[0].resultId).toBe("string");
  expect(typeof payload.packageDigest).toBe("string");
  expect(payload.packageDigest.length).toBeGreaterThan(16);

  // The browser states exactly what it downloaded, and the export read —
  // like every other run-detail read — is a side-effect-free GET.
  await expect(detail.getByText(/已导出 2 条结果的完整结果包/)).toBeVisible();
  const exportReads = api.filter((entry) => entry.path.endsWith("/export"));
  expect(exportReads.length).toBeGreaterThan(0);
  expect(exportReads.filter((entry) => entry.method !== "GET")).toEqual([]);
});

/** The wire shape of the downloaded `mediaflow.results.v1` result package. */
type ResultPackage = {
  readonly packageKind: string;
  readonly packageSchemaVersion: number;
  readonly truncated: boolean;
  readonly packageDigest: string;
  readonly source: {
    readonly scope: string;
    readonly taskId: string;
    readonly taskCommand: string;
    readonly ordering: string;
    readonly limit: number;
  };
  readonly results: readonly {
    readonly resultId: string;
    readonly itemId: string;
    readonly effectCertainty: string;
    readonly uncertainEffects: readonly string[];
  }[];
};

test("an indeterminate run states an unknown total instead of inventing one", async ({
  page,
}) => {
  await connect(page);
  await openInventory(page);

  // Both non-terminal standalone runs have not admitted any durable item
  // yet, so the backend publishes an honest indeterminate progress — never a
  // fabricated denominator or success percentage.
  await page
    .getByRole("navigation", { name: "任务中心视图" })
    .getByRole("button", { name: "进行中", exact: true })
    .click();
  await expect(page.getByLabel("状态", { exact: true })).toHaveCount(0);
  await expect(page).not.toHaveURL(/status=/);
  // Earlier real-Python specs (including a live manual organize Task with a
  // waiting sibling) are part of this inventory population. Select the seeded
  // non-terminal standalone run by its own zero-item evidence instead of
  // assuming the newest running row is the indeterminate fixture.
  const runningRow = page
    .getByRole("row")
    .filter({ hasText: "进行中" })
    .filter({ hasText: "0 / 0 项" })
    .first();
  await expect(runningRow).toBeVisible();
  await runningRow.getByRole("button").first().click();
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();

  const progress = detail.getByRole("region", { name: "处理进度" });
  await expect(progress.getByText(/总数未知/)).toBeVisible();
  // No fabricated denominator or success percentage is printed.
  await expect(progress.getByText(/已处理/)).toHaveCount(0);
});

test("the detail tab and filter context survives a reload through auth continuation", async ({
  page,
}) => {
  await connect(page);
  await openInventory(page);
  await selectRichRun(page);

  const detail = page.getByRole("dialog", { name: "运行详情" });
  await detail.getByRole("button", { name: "操作记录" }).click();
  await expect(page).toHaveURL(/tab=records/);
  const records = detail.getByRole("region", {
    name: "操作记录",
    exact: true,
  });
  await records.getByLabel("类型筛选").selectOption("log");
  await expect(page).toHaveURL(/rkind=log/);
  await expect(records.getByText("organizer.execution_result")).toBeVisible();

  // A held session restores the exact detail context (run, tab and record
  // kind filter) on refresh without a credential prompt.
  const restoredUrl = page.url();
  await page.reload();
  await reconnectAtCurrentRoute(page, TOKEN);

  await expect(page).toHaveURL(/\/operations/);
  await expect(page).toHaveURL(/view=ended/);
  await expect(page).not.toHaveURL(/command=/);
  await expect(page).toHaveURL(/run=/);
  await expect(page).toHaveURL(/tab=records/);
  await expect(page).toHaveURL(/rkind=log/);

  const restored = page.getByRole("dialog", { name: "运行详情" });
  await expect(restored).toBeVisible();
  await expect(page.getByLabel("类型筛选")).toHaveValue("log");
  const restoredRecords = restored.getByRole("region", {
    name: "操作记录",
    exact: true,
  });
  await expect(
    restoredRecords.getByText("organizer.execution_result"),
  ).toBeVisible();
  await expect(restoredRecords.getByText("匹配 2 条记录")).toBeVisible();

  // Explicitly end the session, then reopen the same deep link: the current
  // sign-in page keeps the allowlisted destination and restores the exact
  // detail context after the real credential submission.
  await restored.getByRole("button", { name: "关闭详情" }).click();
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.goto(restoredUrl);
  await expect(page.getByLabel("账号")).toBeVisible();
  await submitSignIn(page, accountForToken(TOKEN));
  await expect(page).toHaveURL(/run=/);
  await expect(page).toHaveURL(/tab=records/);
  await expect(page).toHaveURL(/rkind=log/);
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  await expect(page.getByLabel("类型筛选")).toHaveValue("log");
});

test("a real Manual Organize Worker run keeps its reviewed plan through detail, export and restart", async ({
  page,
  request,
}) => {
  await connect(page);
  const api = recordApiCalls(page);
  await openInventory(page);
  await expectRunTotal(page, seededRunTotal);

  // The isolated Python harness admits an exact ResourceLibrary file Preview
  // through the real API, then completes its MOVE with the production manual
  // execution Worker. No TaskItem, Result or reviewed plan is hand-seeded.
  const admitted = await request.post(
    `${BASE}/__harness__/run-manual-organize`,
  );
  expect(admitted.ok()).toBeTruthy();
  const run = (await admitted.json()) as {
    readonly runId: string;
    readonly taskId: string;
    readonly itemId: string;
    readonly executionId: string;
    readonly previewId: string;
    readonly status: string;
  };
  expect(run.runId).toBe(run.taskId);
  expect(run.status).toBe("completed");

  // Select the exact new Task through the visible run inventory and inspect
  // the single durable item/result written by the actual Worker execution.
  await page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/operations/runs" &&
      response.request().method() === "GET",
  );
  // Slice46 RO-4: this journey starts from the analysis-only
  // `/files/organize` preparation.  That preparation is *not* organizing work
  // of its own, so the center shows only the admitted execution Task: exactly
  // one new organizing row.
  await expectRunTotal(page, seededRunTotal + 1);
  const row = page.getByRole("row").filter({ hasText: "One.2001.mkv" });
  await expect(row).toHaveCount(1);
  await row.getByRole("button").first().click();
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  const items = detail.getByRole("region", { name: "主条目" });
  await expect(items.locator(".mf-run-item-row")).toHaveCount(1);
  await expect(items.getByText("One.2001.mkv")).toBeVisible();

  const evidenceResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      response
        .url()
        .includes(`/operations/runs/${run.runId}/items/${run.itemId}`),
  );
  await items.getByRole("button", { name: "查看证据" }).click();
  const response = await evidenceResponse;
  expect(response.ok()).toBeTruthy();
  const evidence = (await response.json()) as {
    readonly planEvidence: {
      readonly available: boolean;
      readonly previewId: string;
      readonly executionId: string;
      readonly completedOperations: readonly string[];
      readonly plan: {
        readonly recognitionType: string;
        readonly mediaIdentity: {
          readonly provider: string;
          readonly providerId: string;
        };
        readonly policies: {
          readonly metadataPolicyId: string;
          readonly namingPolicyId: string;
          readonly classificationPolicyId: string;
        };
      };
    };
    readonly results: readonly {
      readonly cleanup_status: string;
      readonly recognition_type: string;
      readonly effect_certainty: string;
    }[];
  };
  expect(evidence.planEvidence.available).toBe(true);
  expect(evidence.planEvidence.previewId).toBe(run.previewId);
  expect(evidence.planEvidence.executionId).toBe(run.executionId);
  expect(evidence.planEvidence.completedOperations).toEqual([
    "CREATE_DIRECTORY",
    "MOVE",
  ]);
  expect(evidence.planEvidence.plan.recognitionType).toBe("C");
  expect(evidence.planEvidence.plan.mediaIdentity).toEqual({
    provider: "tmdb",
    providerId: "101",
    mediaType: "movie",
    title: "One",
    originalTitle: null,
    episodeTitle: null,
    matchedBy: "candidate_matcher",
    recognitionTypeId: "C",
    year: 2001,
    season: null,
    episode: null,
    episodes: [],
    genres: ["Animation"],
    countries: ["JP"],
    languages: [],
  });
  expect(evidence.planEvidence.plan.policies).toMatchObject({
    metadataPolicyId: "C",
    namingPolicyId: "A",
    classificationPolicyId: "A",
  });
  expect(evidence.results).toHaveLength(1);
  expect(evidence.results[0]).toMatchObject({
    cleanup_status: "disabled",
    recognition_type: "C",
    effect_certainty: "verified_complete",
  });

  const itemEvidence = detail.getByRole("region", { name: "条目证据" });
  await expect(
    itemEvidence.getByText("移动已验证，目标文件可用。原位置已移除。", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(itemEvidence.getByText(/执行记录 1（.*）：成功/)).toBeHidden();
  // The successful Worker result states recognition, match, naming and the
  // Movies/Anime classification reason in the processing basis.
  await itemEvidence.getByText("处理依据", { exact: true }).click();
  await expect(
    itemEvidence.getByText("从文件名识别为《One》 (2001)；识别类型 C"),
  ).toBeVisible();
  await expect(
    itemEvidence.getByText("匹配 tmdb #101，One (2001)，电影，匹配分 100"),
  ).toBeVisible();
  await expect(
    itemEvidence.getByText(
      "目录 One (2001) [tmdbid-101]；文件名 One (2001).mkv",
    ),
  ).toBeVisible();
  await expect(
    itemEvidence.getByText(
      "媒体库 movies，相对路径 Movies/Anime；规则 japanese-animation 命中；依据 媒体类型 电影、类型 Animation、国家/地区 JP",
    ),
  ).toBeVisible();
  // The same long names and classification basis stay readable on a narrow
  // screen without introducing page-level horizontal overflow.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    itemEvidence.getByText(
      "媒体库 movies，相对路径 Movies/Anime；规则 japanese-animation 命中；依据 媒体类型 电影、类型 Animation、国家/地区 JP",
    ),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1280, height: 900 });
  // A successful item has no failure reason, empty control block or standing
  // technical-failure tutorial; its terminal no-replay token stays technical.
  await expect(itemEvidence.getByText("需处理原因")).toHaveCount(0);
  await expect(itemEvidence.getByText(/技术失败条目/)).toHaveCount(0);
  // The settled file has no recovery loading or action area.
  await expect(
    itemEvidence.getByRole("region", { name: "条目审核与恢复" }),
  ).toHaveCount(0);
  await expect(itemEvidence.getByText(/没有待处理操作/)).toHaveCount(0);
  await itemEvidence.getByText("技术诊断", { exact: true }).click();
  await expect(
    itemEvidence
      .getByRole("region", { name: "最近一次执行" })
      .getByText(/未启用\(本次执行没有获得源目录清理授权\)/),
  ).toBeVisible();
  await expect(
    itemEvidence.getByText(/已结束的条目不再提供重放/),
  ).toBeVisible();
  await expect(
    itemEvidence.getByRole("heading", { name: "持久审核计划(已捕获)" }),
  ).toBeVisible();
  // The reviewed-plan block states the persisted step list in business terms.
  await expect(
    itemEvidence.getByText("创建目录（CREATE_DIRECTORY）、移动（MOVE）", {
      exact: true,
    }),
  ).toBeVisible();

  // The native export resolves this exact standalone Task and downloads its
  // persisted one-item package through the existing result-package authority.
  const downloadPromise = page.waitForEvent("download");
  await detail.getByRole("button", { name: "导出结果 JSON" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(
    `mediaflow-results-${run.taskId}.json`,
  );
  const packagePath = await download.path();
  expect(packagePath).toBeTruthy();
  const resultPackage = JSON.parse(
    readFileSync(packagePath as string, "utf8"),
  ) as ResultPackage;
  expect(resultPackage.packageKind).toBe("mediaflow.results.v1");
  expect(resultPackage.source.scope).toBe("task");
  expect(resultPackage.source.taskId).toBe(run.taskId);
  expect(resultPackage.results).toHaveLength(1);
  expect(resultPackage.results[0].itemId).toBe(run.itemId);

  // Result records remain visible in their own tab, independent of whether
  // any operational log was emitted for this manual execution.
  await detail.getByRole("button", { name: "操作记录" }).click();
  const records = detail.getByRole("region", { name: "操作记录", exact: true });
  await expect(
    records.locator(".mf-run-record-kind", { hasText: "执行结果" }).first(),
  ).toBeVisible();
  await expect(records.getByText(/^共 1 条记录 · 结果 1/)).toBeVisible();
  await detail.getByRole("button", { name: "任务详情" }).click();
  const restoredItems = detail.getByRole("region", { name: "主条目" });
  await expect(
    restoredItems.getByRole("button", { name: "查看证据" }),
  ).toHaveAttribute("aria-expanded", "true");

  // Restart the actual Python runtime over the same SQLite file, reload the
  // browser's exact item context through authentication continuation, and
  // prove the reviewed plan and result still come from durable history.
  const restart = await request.post(`${BASE}/__harness__/restart`);
  expect(restart.ok()).toBeTruthy();
  await page.reload();
  await reconnectAtCurrentRoute(page, TOKEN);
  await expect(page).toHaveURL(new RegExp(`run=${run.runId}`));
  await expect(page).toHaveURL(new RegExp(`item=${run.itemId}`));
  const reloadedDetail = page.getByRole("dialog", { name: "运行详情" });
  await expect(reloadedDetail).toBeVisible();
  const reloadedEvidence = reloadedDetail.getByRole("region", {
    name: "条目证据",
  });
  // The same durable plan still explains the completed file after restart.
  await reloadedEvidence.getByText("处理依据", { exact: true }).click();
  await expect(
    reloadedEvidence.getByText("从文件名识别为《One》 (2001)；识别类型 C"),
  ).toBeVisible();
  await expect(
    reloadedEvidence.getByText(
      "媒体库 movies，相对路径 Movies/Anime；规则 japanese-animation 命中；依据 媒体类型 电影、类型 Animation、国家/地区 JP",
    ),
  ).toBeVisible();
  await reloadedEvidence.getByText("技术诊断").click();
  await expect(
    reloadedEvidence.getByRole("heading", { name: "持久审核计划(已捕获)" }),
  ).toBeVisible();
  await expect(
    reloadedEvidence.getByText("创建目录（CREATE_DIRECTORY）、移动（MOVE）", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    reloadedEvidence.getByText(/未启用\(本次执行没有获得源目录清理授权\)/),
  ).toBeVisible();

  // Every product API call made by the browser during the inspection, export
  // and post-restart refresh is a GET; the harness command above is outside
  // the product API and uses only temporary files/storage.
  expect(api.length).toBeGreaterThan(0);
  expect(api.filter((entry) => entry.method !== "GET")).toEqual([]);
});

test("new task selection reconciles a lost admission, completes in the Worker, and restores the selected run", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const api = recordApiCalls(page);
  const registered = await request.post(
    `${BASE}/__harness__/register-manual-worker`,
  );
  expect(registered.ok()).toBeTruthy();

  await connect(page, ADMIN_TOKEN);
  await openInventory(page);
  // Read the durable inventory rather than relying on another test to have
  // admitted a task in this process.
  const initialPopulation = await request.get(`${BASE}/api/operations/runs`, {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  expect(initialPopulation.ok()).toBeTruthy();
  await expectRunTotal(page, (await initialPopulation.json()).total);
  // Ordinary sidebar Files navigation has no implicit Task Center return.
  // The admitted execution offers its own exact linked-task entry below.
  // Task46.3 RO-2: the organizing journey starts from ResourceLibrary Files,
  // not from a task-center creation CTA.
  await openOrganizingSource(page);

  // This file exists only in the harness's temporary live Local Storage. The
  // browser selects it from the actual ResourceLibrary listing; no FileIndex
  // identifier is submitted as source authority.
  await page.getByRole("checkbox", { name: "选择 Three.2003.mkv" }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  // Every selection now opens the one preparation card over Files: the
  // resident Worker runs the bounded walk and the complete analysis, then the
  // exact plan appears in that same card.
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible();
  // Drive the real resident bounded-discovery Worker to completion: the walk
  // freezes its reviewed sources and the complete analysis links the exact
  // Preview.  The browser only polls the same durable state.
  await expect(page).toHaveURL(/organizeDiscovery=/);
  for (let step = 0; step < 20; step += 1) {
    const advanced = await request.post(
      `${BASE}/__harness__/run-discovery-worker`,
    );
    const body = (await advanced.json()) as {
      readonly advanced: boolean;
      readonly status?: string;
      readonly previewId?: string | null;
    };
    if (body.advanced && body.previewId != null) break;
  }
  await openFilesOverviewFile(card, "Three.2003.mkv");
  await expect(
    card.getByRole("heading", { name: /第 1 \/ 1 个/ }),
  ).toBeVisible();
  const recognition = card.locator('select[aria-label^="识别类型 "]');
  await card.getByText("规则与方案证据", { exact: true }).click();
  await card.getByText("修正识别或作品", { exact: true }).click();
  await expect(recognition.first()).toBeVisible({ timeout: 15_000 });
  await recognition.first().selectOption("C");
  await card.getByRole("button", { name: "保存并重新分析" }).click();
  await expect(
    card.getByRole("heading", { name: "正在重新分析", exact: true }),
  ).toBeVisible();
  for (let step = 0; step < 20; step += 1) {
    const advanced = await request.post(
      `${BASE}/__harness__/run-discovery-worker`,
    );
    const body = (await advanced.json()) as {
      readonly advanced: boolean;
      readonly previewId?: string | null;
    };
    if (body.advanced && body.previewId != null) break;
  }
  const reanalyzedOverview = card.getByRole("region", {
    name: "本次整理概览",
  });
  await expect(reanalyzedOverview).toBeVisible({ timeout: 30_000 });
  await expect(
    reanalyzedOverview.getByRole("button", { name: "查看 Three.2003.mkv" }),
  ).toContainText("可确认");

  const beforePreview = await request.get(
    `${BASE}/__harness__/manual-file-state`,
  );
  expect(await beforePreview.json()).toEqual({
    sourceExists: true,
    destinationTargets: [],
  });
  expect(
    await (await request.get(`${BASE}/__harness__/manual-file-state`)).json(),
  ).toEqual({ sourceExists: true, destinationTargets: [] });

  // Simulate only the browser losing a real successful API response: the
  // Playwright proxy fetches the production API request, lets it commit its
  // durable admission, then aborts the client response.
  let droppedExecuteResponse = false;
  await page.route(
    /\/api\/operations\/organize\/previews\/[^/]+\/execute$/,
    async (route) => {
      if (droppedExecuteResponse) {
        await route.continue();
        return;
      }
      droppedExecuteResponse = true;
      await route.fetch();
      await route.abort("connectionreset");
    },
  );
  await page.getByRole("button", { name: /整批复核/ }).click();
  await page.getByRole("button", { name: "确认整理 1 项" }).click();
  // The retained original request is read automatically and hands off the
  // exact Task; no manual reconciliation button exists.
  await expect(page).toHaveURL(/\/resourcelib\/files\?.*run=/, {
    timeout: 30_000,
  });
  const runId = new URL(page.url()).searchParams.get("run");
  expect(runId).toBeTruthy();
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  await expect(page.getByRole("button", { name: /核对提交结果/ })).toHaveCount(
    0,
  );
  const exactExecutePosts = () =>
    api.filter(
      (entry) =>
        entry.method === "POST" &&
        entry.path.match(/\/operations\/organize\/previews\/[^/]+\/execute$/),
    );
  expect(exactExecutePosts()).toHaveLength(1);
  expect(
    api.filter(
      (entry) =>
        entry.method === "GET" &&
        entry.path.match(/\/operations\/organize\/previews\/[^/]+\/admission$/),
    ).length,
  ).toBeGreaterThanOrEqual(1);
  expect(
    await (await request.get(`${BASE}/__harness__/manual-file-state`)).json(),
  ).toEqual({ sourceExists: true, destinationTargets: [] });

  // An auth continuation after a full reload returns to the same bounded
  // Files context and exact selected run without replaying Execute.
  await page.reload();
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await expect(page).toHaveURL(new RegExp(`run=${runId}`));
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();

  const workerRun = await request.post(`${BASE}/__harness__/run-manual-worker`);
  expect(workerRun.ok()).toBeTruthy();
  expect(await workerRun.json()).toMatchObject({
    completed: true,
    taskId: runId,
    status: "completed",
    itemCount: 1,
  });
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(
    detail.getByRole("region", { name: "状态与流程" }),
  ).toContainText(/流程已完成/);
  await expect(detail).toBeVisible();
  const items = detail.getByRole("region", { name: "主条目" });
  await expect(items.getByText("Three.2003.mkv")).toBeVisible();
  const evidenceResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      response.url().includes(`/operations/runs/${runId}/items/`),
  );
  await items.getByRole("button", { name: "查看证据" }).click();
  const evidence = await (await evidenceResponse).json();
  expect(evidence.planEvidence).toMatchObject({
    available: true,
    plan: {
      recognitionType: "C",
      mediaIdentity: { provider: "tmdb", providerId: "103", title: "Three" },
      policies: {
        metadataPolicyId: "C",
        namingPolicyId: "A",
        classificationPolicyId: "A",
      },
    },
    completedOperations: ["CREATE_DIRECTORY", "MOVE"],
  });
  expect(
    await (await request.get(`${BASE}/__harness__/manual-file-state`)).json(),
  ).toMatchObject({
    sourceExists: false,
    destinationTargets: expect.arrayContaining([
      expect.stringContaining("Three"),
    ]),
  });
  expect(exactExecutePosts()).toHaveLength(1);

  // Restart the actual SQLite/API runtime. The same admitted Task, C/A policy
  // evidence and completed Worker result remain selected and inspectable.
  const restart = await request.post(`${BASE}/__harness__/restart`);
  expect(restart.ok()).toBeTruthy();
  await page.reload();
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await expect(page).toHaveURL(new RegExp(`run=${runId}`));
  const restored = page.getByRole("dialog", { name: "运行详情" });
  await expect(restored).toBeVisible();
  const restoredEvidence = restored.getByRole("region", { name: "条目证据" });
  // The captured plan now lives inside the collapsed technical diagnostics;
  // the operator opens that disclosure before reading it. Do not expand it by
  // default or move the plan back into the primary body.
  await restoredEvidence.getByText("技术诊断").click();
  await expect(
    restoredEvidence.getByRole("heading", { name: "持久审核计划(已捕获)" }),
  ).toBeVisible();
  // RecognitionType C still resolves through the A naming/classification
  // policies after the restart; the plan is read from durable history.
  await expect(
    restoredEvidence.getByText(/Metadata C · Naming A · Classification A/),
  ).toBeVisible();
  // The completed steps stay the ones captured with that reviewed plan.
  await expect(
    restoredEvidence.getByText("创建目录（CREATE_DIRECTORY）、移动（MOVE）", {
      exact: true,
    }),
  ).toBeVisible();
  const html = await page.content();
  expect(html).not.toContain("/tmp/");
  expect(html).not.toContain(ADMIN_TOKEN);
  expect(exactExecutePosts()).toHaveLength(1);
});

test("the opened item reconciles the exact sibling subset admission it did not select", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  // B55.5-01: after Files admits the pair, both files get their own recognition
  // decision and zero-mutation analysis on the same Task.  The operator opens
  // one file's summary, deselects that file, confirms only its sibling, and the
  // browser loses the real 202.  The admitted sibling is the durable fact; the
  // opened file's own summary stays prepared and must never keep the original
  // request locked as unknown.
  const api = recordApiCalls(page);
  await request.post(`${BASE}/__harness__/register-manual-worker`);
  await connect(page, ADMIN_TOKEN);
  await openInventory(page);

  await openOrganizingSource(page);
  await page.getByRole("checkbox", { name: "选择 Fifteenth.2015.mkv" }).check();
  await page.getByRole("checkbox", { name: "选择 Sixteenth.2016.mkv" }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const discoveryId = new URL(page.url()).searchParams.get("organizeDiscovery");
  expect(discoveryId).toBeTruthy();
  const exactDiscoveryId = discoveryId as string;
  const driveDiscovery = async (passes = 20) => {
    // Each call advances one real bounded pass of this exact preparation;
    // naming the discovery keeps a later reopened correction from being
    // starved by another durable preparation in the harness.
    for (let step = 0; step < passes; step += 1) {
      await request.post(
        `${BASE}/__harness__/run-discovery-worker?discoveryId=${encodeURIComponent(
          exactDiscoveryId,
        )}`,
      );
    }
  };
  await driveDiscovery();

  // The Task Center Task is the one Files admitted; the browser reads its
  // exact identity from the product discovery record instead of guessing a
  // newest row.
  const discoveryResponse = await request.get(
    `${BASE}/api/operations/organize/discoveries/${discoveryId}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(discoveryResponse.ok()).toBeTruthy();
  const discovery = (await discoveryResponse.json()) as {
    readonly organizeTaskId: string | null;
  };
  const taskId = discovery.organizeTaskId;
  expect(taskId).toBeTruthy();
  await page.goto(`${BASE}/operations?run=${taskId}`);
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  const items = detail.getByRole("region", { name: "主条目" });
  const evidence = detail.getByRole("region", { name: "条目证据" });
  const openEvidence = async (filename: string) => {
    const row = items
      .locator(".mf-run-item-row")
      .filter({ hasText: filename })
      .getByRole("button", { name: "查看证据" });
    await expect(row).toBeVisible();
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
    await expect(evidence).toBeVisible();
  };
  const saveRecognition = async () => {
    const recovery = detail.getByRole("region", { name: "条目审核与恢复" });
    await expect(
      recovery.getByRole("heading", { name: "选择识别类型" }),
    ).toBeVisible();
    await recovery.getByRole("radio", { name: "Normal Movie" }).check();
    const decision = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/recovery/decision"),
    );
    await recovery.getByRole("button", { name: "保存并重新分析" }).click();
    expect((await decision).status()).toBe(200);
    await detail
      .getByRole("region", { name: "主条目" })
      .getByRole("button", { expanded: true })
      .click();
  };
  await openEvidence("Fifteenth.2015.mkv");
  // Task 59.2 AC-06: the current decision is the body of the expanded item;
  // a historical empty target no longer occupies the space above it.
  await expect(evidence.getByLabel("识别决策")).toBeVisible();
  await expect(
    evidence.getByRole("heading", { name: "选择识别类型" }),
  ).toBeVisible();
  await expect(evidence.getByText("没有已记录的目标文件")).toHaveCount(0);
  await saveRecognition();
  await openEvidence("Sixteenth.2016.mkv");
  await saveRecognition();
  await driveDiscovery();

  // Both zero-mutation analyses are complete; the exact new summaries now
  // wait for confirmation in evidence, not the top-level Files continuation.
  await page.reload();
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await expect(
    detail.getByRole("heading", { name: "等待确认", exact: true }),
  ).toBeVisible();
  await expect(
    detail.getByRole("link", { name: "继续整理", exact: true }),
  ).toHaveCount(0);
  await expect(detail.getByText(/点击右上角「继续整理」/)).toHaveCount(0);
  await openEvidence("Fifteenth.2015.mkv");
  const summary = detail.getByRole("region", { name: "新计划摘要" });
  await expect(summary).toBeVisible({ timeout: 30_000 });
  // The new summary carries the exact source/target itself; the historical
  // empty target never reappears above it.
  await expect(evidence.getByText("没有已记录的目标文件")).toHaveCount(0);
  await summary
    .getByRole("checkbox", { name: "选择 Fifteenth.2015.mkv" })
    .uncheck();
  await expect(
    summary.getByRole("button", { name: "确认继续整理 1 项" }),
  ).toBeEnabled();

  let droppedExecuteResponse = false;
  let committed: {
    readonly executionId: string;
    readonly taskId: string;
    readonly previewId: string;
    readonly intentVersion: number;
    readonly selectedItemIds: readonly string[];
  } | null = null;
  await page.route(
    /\/api\/operations\/organize\/previews\/[^/]+\/execute$/,
    async (route) => {
      if (droppedExecuteResponse) {
        await route.continue();
        return;
      }
      droppedExecuteResponse = true;
      const response = await route.fetch();
      expect(response.status()).toBe(202);
      committed = (await response.json()) as typeof committed;
      await route.abort("connectionreset");
    },
  );
  const exactExecutePosts = () =>
    api.filter(
      (entry) =>
        entry.method === "POST" &&
        entry.path.match(/\/operations\/organize\/previews\/[^/]+\/execute$/),
    );
  // The server keeps the real admission; only the automatic read-only check
  // is held so the pending state is observable. That automatic check owns
  // the retained confirmation: no manual reconciliation entry may compete
  // with it or restart the same read while the original request may be in
  // flight.
  let holdAdmissionReads = true;
  await page.route(
    /\/api\/operations\/organize\/previews\/[^/]+\/admission(?:\?|$)/,
    async (route) => {
      if (holdAdmissionReads) {
        await route.abort("failed");
        return;
      }
      await route.continue();
    },
  );
  await summary.getByRole("button", { name: "确认继续整理 1 项" }).click();
  await expect(detail.getByText(/本次确认暂未确认/)).toBeVisible();
  await expect(
    detail.getByRole("button", { name: /重新读取条目后再继续/ }),
  ).toHaveCount(0);
  expect(exactExecutePosts()).toHaveLength(1);
  expect(committed).not.toBeNull();
  expect(committed!.taskId).toBe(taskId);
  expect(committed!.selectedItemIds).toHaveLength(1);

  // AC-4: the unknown outcome must survive a full reload and re-auth, and the
  // automatic check must resume by itself.  The rebuilt page restores the
  // original request identity from the principal-scoped session instead of
  // falling back to a fresh confirmation over both files.
  await page.reload();
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  const restoredDetail = page.getByRole("dialog", { name: "运行详情" });
  await expect(restoredDetail).toBeVisible();
  await openEvidence("Fifteenth.2015.mkv");
  await expect(restoredDetail.getByText(/本次确认暂未确认/)).toBeVisible();
  await expect(
    restoredDetail.getByRole("button", { name: /重新读取条目后再继续/ }),
  ).toHaveCount(0);
  await expect(
    restoredDetail
      .getByRole("region", { name: "新计划摘要" })
      .getByRole("button", { name: /确认继续整理|正在提交/ }),
  ).toBeDisabled();
  expect(exactExecutePosts()).toHaveLength(1);

  // Releasing the read lets the watch prove the durable admission of this
  // exact Preview, version, selected sibling and effect options without a
  // click and without another Execute, even though the opened file itself was
  // left out and keeps its prepared summary.
  const releasedAdmissionRead = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname ===
        `/api/operations/organize/previews/${committed!.previewId}/admission` &&
      response.status() === 200,
  );
  holdAdmissionReads = false;
  const releasedAdmission = await releasedAdmissionRead;
  expect(new URL(releasedAdmission.url()).search).toBe(
    `?itemIds=${committed!.selectedItemIds.join(",")}&expectedIntentVersion=${committed!.intentVersion}&allowOverwrite=false&allowSourceCleanup=false`,
  );
  await expect(
    restoredDetail.getByText(/原执行 .* 已归属 Task/).first(),
  ).toBeVisible({ timeout: 20_000 });
  const restoredAdmissionReads = api.filter(
    (entry) =>
      entry.method === "GET" &&
      entry.path.endsWith("/admission") &&
      entry.search ===
        `?itemIds=${committed!.selectedItemIds.join(",")}&expectedIntentVersion=${committed!.intentVersion}&allowOverwrite=false&allowSourceCleanup=false`,
  );
  expect(restoredAdmissionReads.length).toBeGreaterThanOrEqual(1);
  await expect(restoredDetail.getByText(new RegExp(taskId!))).toBeVisible();
  await expect(restoredDetail.getByText(/本次确认已经受理/)).toBeVisible();
  await expect(
    restoredDetail.getByRole("button", { name: /重新读取条目后再继续/ }),
  ).toHaveCount(0);
  await expect(
    restoredDetail
      .getByRole("region", { name: "新计划摘要" })
      .getByRole("button", { name: /确认继续整理/ }),
  ).toBeEnabled();
  expect(exactExecutePosts()).toHaveLength(1);
  await page.unroute(
    /\/api\/operations\/organize\/previews\/[^/]+\/admission(?:\?|$)/,
  );

  // Closing and reopening the evidence keeps the known admission fact in the
  // exact item session instead of resubmitting it.
  await restoredDetail
    .getByRole("region", { name: "主条目" })
    .getByRole("button", { expanded: true })
    .click();
  await openEvidence("Fifteenth.2015.mkv");
  await expect(restoredDetail.getByText(/本次确认已经受理/)).toBeVisible();
  expect(exactExecutePosts()).toHaveLength(1);

  // The real Worker completes only the admitted sibling; the opened file is
  // untouched and both effects stay attributed to the original Task.
  const worker = await request.post(`${BASE}/__harness__/run-manual-worker`);
  expect(worker.ok()).toBeTruthy();
  const workerBody = (await worker.json()) as {
    readonly completed: boolean;
    readonly taskId?: string;
  };
  expect(workerBody).toMatchObject({ completed: true });
  expect(workerBody.taskId).toBe(taskId);
  expect(
    await (
      await request.get(
        `${BASE}/__harness__/manual-file-state?file=Sixteenth.2016.mkv`,
      )
    ).json(),
  ).toMatchObject({ sourceExists: false });
  expect(
    await (
      await request.get(
        `${BASE}/__harness__/manual-file-state?file=Fifteenth.2015.mkv`,
      )
    ).json(),
  ).toMatchObject({ sourceExists: true });

  // A reconnect after the admitted sibling progressed reads the same durable
  // state: no replay, and the exact original admission still resolves.
  await page.reload();
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  const reloadedDetail = page.getByRole("dialog", { name: "运行详情" });
  await expect(reloadedDetail).toBeVisible();
  const recoveryFlow = reloadedDetail.getByRole("region", {
    name: "状态与流程",
  });
  await expect(
    recoveryFlow.getByRole("heading", { name: "等待确认", exact: true }),
  ).toBeVisible();
  await expect(
    recoveryFlow.getByRole("region", { name: "处理进度" }),
  ).toHaveText("处理进度1 / 2 个主文件");
  await expect(recoveryFlow.getByText(/恢复成功/)).toHaveCount(0);
  expect(exactExecutePosts()).toHaveLength(1);
  const admissionParams = new URLSearchParams({
    itemIds: committed!.selectedItemIds.join(","),
    expectedIntentVersion: String(committed!.intentVersion),
    allowOverwrite: "false",
    allowSourceCleanup: "false",
  });
  const admissionResponse = await request.get(
    `${BASE}/api/operations/organize/previews/${committed!.previewId}/admission?${admissionParams.toString()}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(admissionResponse.ok()).toBeTruthy();
  expect(await admissionResponse.json()).toMatchObject({
    outcome: "known",
    executionId: committed!.executionId,
    taskId,
    selectedItemIds: committed!.selectedItemIds,
  });

  // Correct and re-analyze the still-pending opened file on the same Files
  // card.  The newer summary never replaces or replays the original admitted
  // sibling execution.
  await page.goto(
    `${BASE}/resourcelib/files?resourceLibraryId=source&organizeDiscovery=${discoveryId}`,
  );
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  const reopenedCard = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(reopenedCard).toBeVisible({ timeout: 30_000 });
  await expect(reopenedCard.getByText(/已有受理的兄弟项/)).toBeVisible();
  await openFilesOverviewFile(reopenedCard, "Fifteenth.2015.mkv");
  await expect(
    reopenedCard.getByText("Fifteenth.2015.mkv", { exact: true }),
  ).toBeVisible();
  await reopenedCard.getByText("规则与方案证据", { exact: true }).click();
  await reopenedCard.getByText("修正识别或作品", { exact: true }).click();
  const reopenedSelect = reopenedCard.locator(
    'select[aria-label^="识别类型 "]',
  );
  const reopenedCurrentType = await reopenedSelect.inputValue();
  const reopenedOtherType = (
    await reopenedSelect
      .locator("option")
      .evaluateAll((nodes) =>
        nodes.map((node) => (node as HTMLOptionElement).value),
      )
  ).find((value) => value !== "" && value !== reopenedCurrentType);
  expect(reopenedOtherType).toBeTruthy();
  await reopenedSelect.selectOption(reopenedOtherType!);
  await expect(
    reopenedCard.getByRole("button", { name: "保存并重新分析" }),
  ).toBeEnabled({ timeout: 30_000 });
  await reopenedCard.getByRole("button", { name: "保存并重新分析" }).click();
  await driveDiscovery();
  await expect(
    reopenedCard.getByRole("heading", { name: "本次整理概览" }),
  ).toBeVisible({
    timeout: 30_000,
  });
  const updatedOverview = reopenedCard.getByRole("region", {
    name: "本次整理概览",
  });
  await expect(
    updatedOverview.getByText("需要处理新的作品搜索修正问题", { exact: true }),
  ).toBeVisible();
  await expect(
    updatedOverview.getByText(
      "原决定已保存。新的分析发现「Fifteenth.2015.mkv」需要继续处理，可从本行打开。",
      { exact: true },
    ),
  ).toBeVisible();
  expect(exactExecutePosts()).toHaveLength(1);
  const admissionAfterRework = await request.get(
    `${BASE}/api/operations/organize/previews/${committed!.previewId}/admission?${admissionParams.toString()}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(admissionAfterRework.ok()).toBeTruthy();
  expect(await admissionAfterRework.json()).toMatchObject({
    outcome: "known",
    executionId: committed!.executionId,
    taskId,
    selectedItemIds: committed!.selectedItemIds,
  });
});

test("a selected execution never blocks the unselected sibling's correction and re-analysis", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  // RO-2 P1 (B blocker 1): two genuinely ready plans, one confirmed, the
  // sibling must remain correctable and re-analyzable on the same card
  // without re-including the completed item.
  const api = recordApiCalls(page);
  await request.post(`${BASE}/__harness__/register-manual-worker`);
  await connect(page, ADMIN_TOKEN);
  await openInventory(page);

  await openOrganizingSource(page);
  await request.post(`${BASE}/__harness__/register-manual-worker`);
  await page.getByRole("checkbox", { name: "选择 Ninth.2009.mkv" }).check();
  await page.getByRole("checkbox", { name: "选择 Tenth.2010.mkv" }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const discoveryId = new URL(page.url()).searchParams.get("organizeDiscovery");
  for (let step = 0; step < 20; step += 1) {
    const advanced = await request.post(
      `${BASE}/__harness__/run-discovery-worker`,
    );
    const body = (await advanced.json()) as {
      readonly advanced: boolean;
      readonly previewId?: string | null;
    };
    if (body.advanced && body.previewId != null) break;
  }
  await openFilesOverviewFile(card, "Ninth.2009.mkv");
  await expect(
    card.getByRole("heading", { name: /第 1 \/ 2 个/ }),
  ).toBeVisible();

  // Confirm exactly the Ninth item by leaving its sibling out of this batch.
  await card.getByRole("button", { name: "下一项" }).click();
  await expect(
    card.getByRole("heading", { name: /第 2 \/ 2 个/ }),
  ).toBeVisible();
  await card.getByRole("checkbox", { name: /纳入 Tenth\.2010\.mkv/ }).uncheck();
  await card.getByRole("button", { name: "返回整理概览" }).click();
  await expect(
    card.getByRole("region", { name: "本次整理概览" }),
  ).toBeVisible();
  await card.getByRole("button", { name: /整批复核/ }).click();
  await expect(
    card
      .locator(".mf-organize-batch-summary")
      .locator("> div")
      .filter({ hasText: "本次确认" })
      .locator("dd"),
  ).toHaveText("1");
  await page.getByRole("button", { name: "确认整理 1 项" }).click();
  await expect(page).toHaveURL(/\/resourcelib\/files\?.*run=/);
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  const worker = await request.post(`${BASE}/__harness__/run-manual-worker`);
  expect(worker.ok()).toBeTruthy();
  expect(await worker.json()).toMatchObject({ completed: true, itemCount: 1 });
  expect(
    await (
      await request.get(
        `${BASE}/__harness__/manual-file-state?file=Ninth.2009.mkv`,
      )
    ).json(),
  ).toMatchObject({ sourceExists: false });
  expect(
    await (
      await request.get(
        `${BASE}/__harness__/manual-file-state?file=Tenth.2010.mkv`,
      )
    ).json(),
  ).toEqual({ sourceExists: true, destinationTargets: [] });

  // Re-open the same preparation: the admitted sibling is shown as already
  // accepted, and the unselected sibling stays correctable.
  await page.goto(
    `${BASE}/resourcelib/files?resourceLibraryId=source&organizeDiscovery=${discoveryId}`,
  );
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByText(/已有受理的兄弟项/)).toBeVisible();
  await openFilesOverviewFile(card, "Tenth.2010.mkv");
  await expect(
    card.getByRole("heading", { name: /第 2 \/ 2 个/ }),
  ).toBeVisible();

  // Correct the unselected sibling's RecognitionType on this card; the
  // analysis must only review the remaining item and succeed.
  const recognition = card.locator('select[aria-label^="识别类型 "]');
  await card.getByText("规则与方案证据", { exact: true }).click();
  const correction = card.getByText("修正识别或作品", { exact: true });
  await expect(correction).toBeVisible();
  await correction.click();
  await recognition.selectOption("C");
  await card.getByRole("button", { name: "保存并重新分析" }).click();
  await expect(
    card.getByRole("heading", { name: "正在重新分析", exact: true }),
  ).toBeVisible();
  for (let step = 0; step < 20; step += 1) {
    const advanced = await request.post(
      `${BASE}/__harness__/run-discovery-worker`,
    );
    const body = (await advanced.json()) as {
      readonly advanced: boolean;
      readonly previewId?: string | null;
    };
    if (body.advanced && body.previewId != null) break;
  }
  const reanalyzedOverview = card.getByRole("region", {
    name: "本次整理概览",
  });
  await expect(reanalyzedOverview).toBeVisible({ timeout: 30_000 });
  await expect(
    reanalyzedOverview.getByRole("heading", { name: "整理方案已更新" }),
  ).toBeVisible();
  await expect(
    reanalyzedOverview.getByRole("button", { name: "查看 Tenth.2010.mkv" }),
  ).toContainText("可确认");
  // No second execution was admitted by the correction/re-analysis.
  expect(
    api.filter(
      (entry) =>
        entry.method === "POST" &&
        entry.path.match(/\/operations\/organize\/previews\/[^/]+\/execute$/),
    ),
  ).toHaveLength(1);
});

test("a brand-new ambiguous source can be corrected and executed on the same page", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  // RO-2 P1 (B blocker 2): a brand-new source with no prior Result/choice/
  // review and two genuinely tied provider candidates.  The preparation must
  // ground both candidates for a same-page choice, reject an invented one,
  // produce a truly executable new summary and execute only the confirmed item.
  const api = recordApiCalls(page);
  await request.post(`${BASE}/__harness__/register-manual-worker`);
  await connect(page, ADMIN_TOKEN);
  await openInventory(page);

  await openOrganizingSource(page);
  await request.post(`${BASE}/__harness__/register-manual-worker`);
  await page.getByRole("checkbox", { name: "选择 Eleventh.2011.mkv" }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  for (let step = 0; step < 20; step += 1) {
    const advanced = await request.post(
      `${BASE}/__harness__/run-discovery-worker`,
    );
    const body = (await advanced.json()) as {
      readonly advanced: boolean;
      readonly previewId?: string | null;
    };
    if (body.advanced && body.previewId != null) break;
  }
  await openFilesOverviewFile(card, "Eleventh.2011.mkv");
  await expect(
    card.getByRole("heading", { name: /第 1 \/ 1 个/ }),
  ).toBeVisible();
  // The ambiguous item is not executable and offers its real candidates.
  await expect(card.getByRole("heading", { name: "确认作品" })).toBeVisible();
  await card.getByRole("button", { name: "返回整理概览" }).click();
  await expect(
    card.getByRole("region", { name: "本次整理概览" }),
  ).toBeVisible();
  await expect(
    card.getByRole("button", { name: "整批复核 · 0 项" }),
  ).toBeDisabled();
  await openFilesOverviewFile(card, "Eleventh.2011.mkv");
  expect(
    await (
      await request.get(
        `${BASE}/__harness__/manual-file-state?file=Eleventh.2011.mkv`,
      )
    ).json(),
  ).toEqual({ sourceExists: true, destinationTargets: [] });

  // Both grounded candidates are offered once on the exact current TaskItem;
  // the older intent identity select is not mounted as a second, independently
  // writable choice for the same file.
  await expect(card.getByRole("heading", { name: "确认作品" })).toBeVisible();
  const candidates = card.getByRole("radio", { name: /TMDB #/i });
  await expect(candidates).toHaveCount(2);
  const selectedCandidate = card.getByRole("radio", { name: /TMDB #911/i });
  await expect(card.getByRole("radio", { name: /TMDB #111/i })).toBeVisible();
  await expect(selectedCandidate).toBeVisible();
  await expect(card.locator('select[aria-label^="元数据身份 "]')).toHaveCount(
    0,
  );

  // Choose one grounded candidate; the same-page analysis produces a real
  // executable summary.
  await selectedCandidate.check();
  const decision = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/recovery\/decision$/.test(new URL(response.url()).pathname),
  );
  const continuation = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/recovery\/continue$/.test(new URL(response.url()).pathname),
  );
  await card.getByRole("button", { name: "保存并重新分析" }).click();
  expect((await decision).ok()).toBe(true);
  expect((await continuation).ok()).toBe(true);
  for (let step = 0; step < 20; step += 1) {
    const advanced = await request.post(
      `${BASE}/__harness__/run-discovery-worker`,
    );
    const body = (await advanced.json()) as {
      readonly advanced: boolean;
      readonly previewId?: string | null;
    };
    if (body.advanced && body.previewId != null) break;
  }
  const reanalyzedOverview = card.getByRole("region", {
    name: "本次整理概览",
  });
  await expect(reanalyzedOverview).toBeVisible({ timeout: 30_000 });
  await expect(
    reanalyzedOverview.getByRole("heading", { name: "整理方案已更新" }),
  ).toBeVisible();
  await expect(
    reanalyzedOverview.getByRole("button", { name: "查看 Eleventh.2011.mkv" }),
  ).toContainText("可确认");
  // Nothing has mutated before the explicit confirmation.
  expect(
    await (
      await request.get(
        `${BASE}/__harness__/manual-file-state?file=Eleventh.2011.mkv`,
      )
    ).json(),
  ).toEqual({ sourceExists: true, destinationTargets: [] });

  await card.getByRole("button", { name: /整批复核/ }).click();
  await page.getByRole("button", { name: "确认整理 1 项" }).click();
  await expect(page).toHaveURL(/\/resourcelib\/files\?.*run=/);
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  const worker = await request.post(`${BASE}/__harness__/run-manual-worker`);
  expect(worker.ok()).toBeTruthy();
  expect(await worker.json()).toMatchObject({ completed: true, itemCount: 1 });
  // Exactly the chosen identity's item executed; the source really moved.
  expect(
    await (
      await request.get(
        `${BASE}/__harness__/manual-file-state?file=Eleventh.2011.mkv`,
      )
    ).json(),
  ).toMatchObject({
    sourceExists: false,
    destinationTargets: expect.arrayContaining([
      expect.stringContaining("Eleventh"),
    ]),
  });
  expect(
    api.filter(
      (entry) =>
        entry.method === "POST" &&
        entry.path.match(/\/operations\/organize\/previews\/[^/]+\/execute$/),
    ),
  ).toHaveLength(1);
});

test("a real standalone pipeline run keeps its durable steps through detail and restart", async ({
  page,
  request,
}) => {
  // Task 42.2 P1: the reviewer's repro runs the supported non-Manual
  // `organize --execute` assembly (PersistentTaskCoordinator →
  // MediaOrganizerService → OrganizerExecutor). Such a run has no reviewed
  // Manual plan — `planEvidence` is legitimately unavailable — yet its
  // executor persisted CREATE_DIRECTORY/MOVE on the checkpoint and the
  // Result.  查看证据 must state those durable steps natively.
  await connect(page);
  const api = recordApiCalls(page);
  await openInventory(page);
  // Read the population that actually exists in this run instead of assuming
  // how many earlier journeys ran first; the new pipeline run must add exactly
  // one organizing row (a Files admission publishes one Task, and Slice46 RO-4
  // no longer counts the analysis-only preparation as a second row).
  const totalBeforePipeline = await currentRunTotal(page);
  expect(totalBeforePipeline).toBeGreaterThan(0);

  const executed = await request.post(
    `${BASE}/__harness__/run-standalone-pipeline`,
  );
  expect(executed.ok()).toBeTruthy();
  const run = (await executed.json()) as {
    readonly runId: string;
    readonly taskId: string;
    readonly itemId: string;
    readonly status: string;
    readonly sourcePath: string;
  };
  expect(run.status).toBe("completed");

  await page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/operations/runs" &&
      response.request().method() === "GET",
  );
  // This standalone `organize --execute` shape publishes one Task and no
  // separate analysis run, so exactly one more run appears.
  await expectRunTotal(page, totalBeforePipeline + 1);

  // Select the exact new source from the ended population. Command filtering
  // has left the page; the returned Task identity still has to match exactly.
  await page
    .getByRole("navigation", { name: "任务中心视图" })
    .getByRole("button", { name: "已结束", exact: true })
    .click();
  await expect(page.getByLabel("操作类型", { exact: true })).toHaveCount(0);
  await expect(page).not.toHaveURL(/command=/);
  const row = page.getByRole("row").filter({ hasText: run.sourcePath });
  await expect(row).toHaveCount(1);
  await row.getByRole("button").first().click();
  await expect
    .poll(() => new URL(page.url()).searchParams.get("run"))
    .toBe(run.runId);
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();

  const items = detail.getByRole("region", { name: "主条目" });
  await expect(items.locator(".mf-run-item-row")).toHaveCount(1);
  await expect(
    items.getByText(run.sourcePath.split("/").at(-1) ?? run.sourcePath),
  ).toBeVisible();

  // The same bounded, side-effect-free item-evidence read — no provider,
  // planner or Storage re-run — carries the durable step lists.
  const evidenceResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      response
        .url()
        .includes(`/operations/runs/${run.runId}/items/${run.itemId}`),
  );
  await items.getByRole("button", { name: "查看证据" }).click();
  const response = await evidenceResponse;
  expect(response.ok()).toBeTruthy();
  const evidence = (await response.json()) as {
    readonly planEvidence: {
      readonly available: boolean;
      readonly reason?: string;
    };
    readonly checkpoint: {
      readonly effects: {
        readonly certainty: string;
        readonly completed_operations: readonly string[];
      };
    };
    readonly results: readonly {
      readonly completed_operations: readonly string[];
      readonly effect_certainty: string;
      readonly cleanup_status: string;
    }[];
  };
  expect(evidence.planEvidence).toEqual({
    available: false,
    reason: "no_reviewed_manual_execution_plan",
  });
  expect(evidence.checkpoint.effects.completed_operations).toEqual([
    "CREATE_DIRECTORY",
    "MOVE",
  ]);
  expect(evidence.results[0]).toMatchObject({
    completed_operations: ["CREATE_DIRECTORY", "MOVE"],
    effect_certainty: "verified_complete",
    cleanup_status: "disabled",
  });

  const itemEvidence = detail.getByRole("region", { name: "条目证据" });
  await expect(
    itemEvidence.getByText("移动已验证，目标文件可用。原位置已移除。", {
      exact: true,
    }),
  ).toBeVisible();
  await itemEvidence.getByText("技术诊断").click();
  // The reviewed-plan section keeps its honest unavailability…
  await expect(
    itemEvidence.getByRole("heading", { name: "持久审核计划(不可用)" }),
  ).toBeVisible();
  await expect(
    itemEvidence.getByText(/没有可展示的持久审核计划/),
  ).toBeVisible();
  // …and the durable steps the P1 hid behind "—" are now stated natively.
  await expect(
    itemEvidence.getByText("持久执行步骤(检查点与结果聚合)"),
  ).toBeVisible();
  // The durable Result states its own persisted steps in business terms.
  await expect(
    itemEvidence.getByText(
      "已完成：创建目录（CREATE_DIRECTORY）、移动（MOVE）",
    ),
  ).toBeVisible();
  // The captured operation section renders its bounded step lists instead
  // of collapsing arrays to "—" (createdDirectories was the `—` the reviewer
  // pointed at).
  await expect(
    itemEvidence.getByText(
      /createdDirectories=Movies\/Movies\/Anime\/Two \(2002\) \[tmdbid-102\]/,
    ),
  ).toBeVisible();
  await expect(
    itemEvidence.getByText(/completedOperations=CREATE_DIRECTORY、MOVE/),
  ).toBeVisible();
  // The cleanup truth from the Result row stays explained.
  await expect(
    itemEvidence.getByText(/源目录：未启用\(本次执行没有获得源目录清理授权\)/),
  ).toBeVisible();

  // Reopening the disclosure preserves the same durable execution facts.
  const diagnostics = itemEvidence.getByText("技术诊断", { exact: true });
  await diagnostics.click();
  await diagnostics.click();
  await expect(
    itemEvidence.getByText("创建目录（CREATE_DIRECTORY）、移动（MOVE）", {
      exact: true,
    }),
  ).not.toHaveCount(0);

  // Restart the real Python runtime over the same SQLite file and return
  // through the authentication continuation: the steps still come from
  // durable history.
  const restart = await request.post(`${BASE}/__harness__/restart`);
  expect(restart.ok()).toBeTruthy();
  await page.reload();
  await reconnectAtCurrentRoute(page, TOKEN);
  await expect(page).toHaveURL(new RegExp(`run=${run.runId}`));
  await expect(page).toHaveURL(new RegExp(`item=${run.itemId}`));
  const reloadedEvidence = page
    .getByRole("dialog", { name: "运行详情" })
    .getByRole("region", { name: "条目证据" });
  await expect(reloadedEvidence.getByText(run.sourcePath)).toBeVisible();
  await expect(
    reloadedEvidence.getByText("创建目录（CREATE_DIRECTORY）、移动（MOVE）", {
      exact: true,
    }),
  ).not.toHaveCount(0);
  await reloadedEvidence.getByText("技术诊断").click();
  await expect(
    reloadedEvidence.getByText(/createdDirectories=Movies\/Movies\/Anime/),
  ).toBeVisible();
  await expect(
    reloadedEvidence.getByRole("heading", { name: "持久审核计划(不可用)" }),
  ).toBeVisible();

  // Privacy: no host temp path leaks into the DOM.
  const html = await page.content();
  expect(html).not.toContain("/tmp/");

  // Every product API call is a GET; the harness commands are outside the
  // product API and only ever touched temporary files.
  expect(api.length).toBeGreaterThan(0);
  expect(api.filter((entry) => entry.method !== "GET")).toEqual([]);
});

test("ordinary Files navigation opens the exact linked run through auth and restart", async ({
  page,
  request,
}) => {
  // Sidebar Files is an ordinary entry. After admission, the execution page's
  // real linked-task action opens its exact run; no return origin is invented.
  const api = recordApiCalls(page);
  await request.post(`${BASE}/__harness__/register-manual-worker`);
  await connect(page, ADMIN_TOKEN);

  // The default entry: the sidebar link, no filters, no selected run.
  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "任务中心", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/operations$/);
  // The rendered total is the server's own authorized population.  Read the
  // same durable population through the product API instead of assuming a
  // sequence-dependent offset: the assertion is then that the page states the
  // real total, which is what AC-T3 is actually about.
  const population = (await (
    await request.get(`${BASE}/api/operations/runs`, {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    })
  ).json()) as { readonly total: number };
  await expectRunTotal(page, population.total);

  // Task46.3 RO-2: the Task Center no longer offers a creation CTA, an
  // independent library picker or a discovery section.
  await expect(page.getByRole("link", { name: "新建整理任务" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: /整理发现/ })).toHaveCount(0);
  // The Worker heartbeat window is bounded, so the real Worker is registered
  // exactly before the operator continues into the real Files journey.
  await request.post(`${BASE}/__harness__/register-manual-worker`);
  // The ordinary sidebar journey clears any Task Center origin.
  await openOrganizingSource(page);

  // Select the live file from the actual ResourceLibrary listing.
  await page.getByRole("checkbox", { name: "选择 Four.2004.mkv" }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  // Ordinary Files preparation has no task-center return context.
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(page).not.toHaveURL(/returnOps=/);
  await expect(page).toHaveURL(/organizeDiscovery=/);
  for (let step = 0; step < 20; step += 1) {
    const advanced = await request.post(
      `${BASE}/__harness__/run-discovery-worker`,
    );
    const body = (await advanced.json()) as {
      readonly advanced: boolean;
      readonly previewId?: string | null;
    };
    if (body.advanced && body.previewId != null) break;
  }
  await openFilesOverviewFile(card, "Four.2004.mkv");
  await expect(
    card.getByRole("heading", { name: /第 1 \/ 1 个/ }),
  ).toBeVisible();
  const recognition = card.locator('select[aria-label^="识别类型 "]');
  await card.getByText("规则与方案证据", { exact: true }).click();
  await card.getByText("修正识别或作品", { exact: true }).click();
  await expect(recognition.first()).toBeVisible({ timeout: 15_000 });
  // The correction re-enters the durable analysis stage; the resident Worker
  // links the new exact plan under the same pinned configuration.
  await recognition.first().selectOption("C");
  await card.getByRole("button", { name: "保存并重新分析" }).click();
  await expect(
    card.getByRole("heading", { name: "正在重新分析", exact: true }),
  ).toBeVisible();
  for (let step = 0; step < 20; step += 1) {
    const advanced = await request.post(
      `${BASE}/__harness__/run-discovery-worker`,
    );
    const body = (await advanced.json()) as {
      readonly advanced: boolean;
      readonly previewId?: string | null;
    };
    if (body.advanced && body.previewId != null) break;
  }
  const reanalyzedOverview = card.getByRole("region", {
    name: "本次整理概览",
  });
  await expect(reanalyzedOverview).toBeVisible({ timeout: 30_000 });
  await expect(
    reanalyzedOverview.getByRole("button", { name: "查看 Four.2004.mkv" }),
  ).toContainText("可确认");

  // The card hands the proved admission to the existing exact run selection.
  await card.getByRole("button", { name: /整批复核/ }).click();
  await page.getByRole("button", { name: "确认整理 1 项" }).click();
  await expect(page).toHaveURL(/\/resourcelib\/files\?.*run=/);
  const runId = new URL(page.url()).searchParams.get("run");
  expect(runId).toBeTruthy();
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  expect(
    api.filter(
      (entry) =>
        entry.method === "POST" &&
        entry.path.match(/\/operations\/organize\/previews\/[^/]+\/execute$/),
    ),
  ).toHaveLength(1);

  // The retired receiving address is an ordinary not-found address: there is
  // no guidance shell, library picker, redirect or preparation request, and
  // visiting it creates no work.
  await page.goto(`${BASE}/operations/organize/new`);
  await expect(
    page.getByRole("heading", { name: "Route not found" }),
  ).toBeVisible();
  await expect(page.getByText("从资源库文件页开始整理")).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "source" })).toHaveCount(0);
  // Nothing was created by visiting that address (the admitted run itself is
  // the only population change this journey made, and it predates the visit).
  expect(
    (
      await (
        await request.get(`${BASE}/api/operations/runs`, {
          headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
        })
      ).json()
    ).total,
  ).toBe(population.total + 1);
  // Return to the exact admitted run before proving the continuation.
  await page.goto(`${BASE}/operations?run=${runId}`);
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);

  // Reconnect preserves the explicitly selected run without replay.
  await page.reload();
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await expect(page).toHaveURL(new RegExp(`run=${runId}`));
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();

  // The real Worker completes the admitted run; the selected detail shows
  // its durable C identity with the A downstream policies.
  const workerRun = await request.post(`${BASE}/__harness__/run-manual-worker`);
  expect(workerRun.ok()).toBeTruthy();
  expect(await workerRun.json()).toMatchObject({
    completed: true,
    taskId: runId,
    status: "completed",
    itemCount: 1,
  });
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(
    detail.getByRole("region", { name: "状态与流程" }),
  ).toContainText(/流程已完成/);
  const items = detail.getByRole("region", { name: "主条目" });
  await expect(items.getByText("Four.2004.mkv")).toBeVisible();
  const evidenceResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      response.url().includes(`/operations/runs/${runId}/items/`),
  );
  await items.getByRole("button", { name: "查看证据" }).click();
  const evidence = await (await evidenceResponse).json();
  expect(evidence.planEvidence).toMatchObject({
    available: true,
    plan: {
      recognitionType: "C",
      mediaIdentity: { provider: "tmdb", providerId: "104", title: "Four" },
      policies: {
        metadataPolicyId: "C",
        namingPolicyId: "A",
        classificationPolicyId: "A",
      },
    },
    completedOperations: ["CREATE_DIRECTORY", "MOVE"],
  });
  expect(
    await (
      await request.get(
        `${BASE}/__harness__/manual-file-state?file=Four.2004.mkv`,
      )
    ).json(),
  ).toMatchObject({
    sourceExists: false,
    destinationTargets: expect.arrayContaining([
      expect.stringContaining("Four"),
    ]),
  });

  // A real runtime restart preserves the exact selected run (AC-T5).
  const restart = await request.post(`${BASE}/__harness__/restart`);
  expect(restart.ok()).toBeTruthy();
  await page.reload();
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await expect(page).toHaveURL(new RegExp(`run=${runId}`));
  const restored = page.getByRole("dialog", { name: "运行详情" });
  await expect(restored).toBeVisible();
  // The same bounded item region as before the restart, so the assertion
  // addresses exactly the run's primary item and not the detail's other
  // (source identity / storage) mentions of the same filename.
  await expect(
    restored
      .getByRole("region", { name: "主条目" })
      .getByRole("button", { name: /^Four\.2004\.mkv，/ }),
  ).toBeVisible();

  // Privacy and bounded reads: no raw token or temp path appears, and the
  // journey issued exactly one Execute POST with no replay.
  const finalHtml = await page.content();
  expect(finalHtml).not.toContain(ADMIN_TOKEN);
  expect(finalHtml).not.toContain("/tmp/");
  expect(
    api.filter(
      (entry) =>
        entry.method === "POST" &&
        entry.path.match(/\/operations\/organize\/previews\/[^/]+\/execute$/),
    ),
  ).toHaveLength(1);
});

test("the retired remaining-scope entry rejects without inspecting a historical pin", async ({
  page,
  request,
}) => {
  mkdirSync(TASK45_RECOVERY_EVIDENCE, { recursive: true });
  const created = await (
    await request.post(
      `${BASE}/__harness__/seed-authority-refusal?missingPin=1`,
    )
  ).json();
  const taskId = created.taskId as string;
  expect(taskId).toBeTruthy();
  expect(created.taskSnapshotId).not.toBe(created.activeSnapshotId);
  const before = await (
    await request.get(`${BASE}/__harness__/authority-state?taskId=${taskId}`)
  ).json();
  expect(before).toMatchObject({
    available: true,
    taskSnapshotId: created.taskSnapshotId,
    activeSnapshotId: created.activeSnapshotId,
    scope: "AuthorityMissingPin",
    sourceFiles: { "BrokenPinA.2017.mkv": true, "BrokenPinB.2018.mkv": true },
    destinationFiles: [],
  });

  await connect(page, ADMIN_TOKEN);
  await openInventory(page);
  const row = page.getByRole("row").filter({ hasText: "AuthorityMissingPin" });
  await expect(row).toHaveCount(1);
  await row.getByRole("button").first().click();
  const detail = page.getByRole("dialog", { name: "运行详情" });
  const controls = detail.getByRole("region", { name: "运行控制" });
  await expect(
    controls.getByRole("button", { name: "继续剩余范围" }),
  ).toHaveCount(0);
  await expect(
    controls.getByRole("button", { name: "在当前界面生成剩余范围摘要" }),
  ).toHaveCount(0);
  await expect(
    controls.getByRole("list", { name: "不可用的运行控制" }),
  ).toHaveCount(0);
  // The retired remaining-scope entrance is now an ordinary unknown route:
  // it creates no Preview, authorization or continuation under any historical
  // pin and leaves the recorded Task authority exactly as it was.
  const refusedPreview = await request.post(
    `${BASE}/api/tasks/${taskId}/remaining-scope-previews`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(refusedPreview.status()).toBe(404);
  const refusal = await refusedPreview.json();
  expect(refusal.error.code).toBe("not_found");
  await expect(detail.getByRole("region", { name: "新计划摘要" })).toHaveCount(
    0,
  );
  expect(
    await (
      await request.get(`${BASE}/__harness__/authority-state?taskId=${taskId}`)
    ).json(),
  ).toMatchObject({
    scope: "AuthorityMissingPin",
    sourceFiles: { "BrokenPinA.2017.mkv": true, "BrokenPinB.2018.mkv": true },
    destinationFiles: [],
  });
});

test("a mixed run never offers its technical or unknown-era siblings for batch recovery", async ({
  page,
  request,
}) => {
  // B46.4-03: the run-level four-type responsibility must not leak into a
  // per-item batch selection.  The mixed fixture has real Recognition and
  // Conflict problems beside a zero-effect Storage permission failure, a
  // successful sibling and an unknown-effect sibling.  Only the four-type
  // items may ever owe a center action.
  const seeded = (await (
    await request.post(`${BASE}/__harness__/seed-task-center-problems`)
  ).json()) as {
    readonly mixedTaskId: string;
    readonly mixedRecognitionItemIds: readonly string[];
    readonly mixedFailureItemId: string;
    readonly mixedSuccessItemId: string;
    readonly mixedUnknownItemId: string;
    readonly mixedConflictItemId: string;
  };
  await connect(page);
  // Read the exact run so the technical siblings are in the same file list.
  await page.goto(`${BASE}/operations?run=${seeded.mixedTaskId}`);
  const detail = page.getByRole("dialog", { name: "运行详情" });
  const items = detail.getByRole("region", { name: "主条目" });
  const technicalRow = items.locator(
    `.mf-run-item-row[data-run-item="${seeded.mixedFailureItemId}"]`,
  );
  await expect(technicalRow).toHaveCount(1);
  await expect(
    technicalRow.getByLabel(
      `选择 ${seeded.mixedFailureItemId} 进行单项分析恢复`,
    ),
  ).toHaveCount(0);
  await expect(
    items.getByLabel(`选择 ${seeded.mixedUnknownItemId} 进行单项分析恢复`),
  ).toHaveCount(0);
  await expect(
    items.getByLabel(`选择 ${seeded.mixedSuccessItemId} 进行单项分析恢复`),
  ).toHaveCount(0);
  await expect(
    items.getByText(/repair the destination Storage permission/),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: /继续所选分析/ })).toHaveCount(
    0,
  );

  // The technical item's factual detail stays readable without a generic
  // repair/retry/verification invitation.
  await technicalRow.getByRole("button", { name: "查看证据" }).click();
  // The upper evidence states the concrete failure reason. The technical item
  // is factual history, not a standing "technical failure" tutorial.
  const itemEvidence = detail.getByRole("region", { name: "条目证据" });
  await expect(
    itemEvidence.getByText("目标存储拒绝操作。", { exact: true }),
  ).toBeVisible();
  const recovery = detail.getByRole("region", { name: "条目审核与恢复" });
  await expect(recovery).toHaveCount(0);
  // The raw persisted server guidance stays available on demand inside the
  // closed technical diagnostics; it is not a visible standing repair
  // invitation in the panel's primary body.
  await expect(
    itemEvidence
      .getByText(
        "repair the destination Storage permission, then re-check this item",
      )
      .first(),
  ).toBeHidden();
  await itemEvidence.getByText("技术诊断").click();
  await expect(
    itemEvidence.getByText(
      "repair the destination Storage permission, then re-check this item",
    ),
  ).toHaveCount(1);
  await expect(
    itemEvidence.getByText(
      "repair the destination Storage permission, then re-check this item",
    ),
  ).toBeVisible();
  await expect(
    recovery.getByRole("button", { name: "保存并重新分析" }),
  ).toHaveCount(0);
  await expect(
    recovery.getByRole("button", { name: "生成计划摘要并在此确认" }),
  ).toHaveCount(0);
  // The same mixed run is still a real Recognition/Conflict center entry.
  const run = await (
    await request.get(`${BASE}/api/operations/runs/${seeded.mixedTaskId}`, {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    })
  ).json();
  expect(run.attention).toBe(true);
  expect(run.problem_types.sort()).toEqual(["conflict", "recognition"]);
});

test("the retired batch continuation is a bounded refusal while the center offers no generic recovery", async ({
  page,
  request,
}) => {
  // The independent Job batch continuation is retired.  A center row still
  // reads its own per-item facts read-only, and the old administrative batch
  // route answers one bounded refusal without admitting work or touching the
  // selected sources.
  const seededResponse = await request.post(
    `${BASE}/__harness__/seed-task-item-recovery-batch`,
  );
  expect(seededResponse.ok()).toBeTruthy();
  const seeded = (await seededResponse.json()) as {
    readonly runId: string;
    readonly taskId: string;
    readonly batchEligibleItemId: string;
    readonly staleItemId: string;
  };

  await connect(page, ADMIN_TOKEN);
  await openInventory(page);
  const sourceRun = page.getByRole("row").filter({ hasText: "Batch" });
  await expect(sourceRun).toHaveCount(1);
  await sourceRun.getByRole("button").first().click();
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  await expect(
    detail
      .getByRole("region", { name: "主条目" })
      .getByRole("region", { name: "批量失败分析恢复" }),
  ).toHaveCount(0);
  await expect(
    page.getByLabel(`选择 ${seeded.batchEligibleItemId} 进行单项分析恢复`),
  ).toHaveCount(0);

  const before = await (
    await request.get(`${BASE}/__harness__/task-item-recovery-batch-state`)
  ).json();
  const batch = await request.post(
    `${BASE}/api/tasks/${seeded.taskId}/recovery/continue-batch`,
    {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      data: {
        items: [
          {
            itemId: seeded.batchEligibleItemId,
            expectedCheckpointVersion: before.checkpointVersion ?? "",
          },
          { itemId: seeded.staleItemId, expectedCheckpointVersion: "" },
        ],
      },
    },
  );
  expect(batch.status()).toBe(404);
  const refusal = await batch.json();
  expect(refusal.error.code).toBe("not_found");

  const after = await (
    await request.get(`${BASE}/__harness__/task-item-recovery-batch-state`)
  ).json();
  expect(after.itemStatuses).toEqual(before.itemStatuses);
  expect(after.sourceExists).toEqual(before.sourceExists);

  await expect(
    detail.getByRole("region", { name: "主条目" }).getByRole("button", {
      name: "刷新",
      exact: true,
    }),
  ).toHaveCount(0);
  expect(before.sourceExists["Batch/C/BatchEligible.2007.mkv"]).toBe(true);
});

test("the exact undecided batch item is reachable read-only without a generic retry", async ({
  page,
  request,
}) => {
  const seededResponse = await request.post(
    `${BASE}/__harness__/seed-task-item-recovery-batch`,
  );
  expect(seededResponse.ok()).toBeTruthy();
  const seeded = (await seededResponse.json()) as {
    readonly runId: string;
    readonly taskId: string;
    readonly batchEligibleItemId: string;
  };
  await connect(page, ADMIN_TOKEN);
  await openInventory(page);
  const sourceRun = page.getByRole("row").filter({ hasText: "Batch" });
  await expect(sourceRun).toHaveCount(1);
  await sourceRun.getByRole("button").first().click();
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  const items = detail.getByRole("region", { name: "主条目" });
  await expect(items).toBeVisible();
  // The exact item's durable technical failure is inspectable, and its panel is
  // read-only: no continue/retry affordance, no batch control.
  const itemRow = items.locator(
    `.mf-run-item-row[data-run-item="${seeded.batchEligibleItemId}"]`,
  );
  await expect(itemRow).toHaveCount(1);
  await itemRow.getByRole("button", { name: "查看证据" }).click();
  // The interrupted analysis is factual technical history: read-only, with its
  // concrete zero-effect failure reason and no standing tutorial.
  const itemEvidence = detail.getByRole("region", { name: "条目证据" });
  await expect(
    itemEvidence.getByText("安全分析中断。", { exact: true }),
  ).toBeVisible();
  const recovery = detail.getByRole("region", { name: "条目审核与恢复" });
  await expect(recovery).toHaveCount(0);
  await expect(
    recovery.getByRole("button", { name: "保存并重新分析" }),
  ).toHaveCount(0);
  // The same durable batch still exists for the administrative boundary.
  const state = await (
    await request.get(`${BASE}/__harness__/task-item-recovery-batch-state`)
  ).json();
  expect(state.itemStatuses.success).toBe("success");
  expect(state.sourceExists["Batch/C/BatchSingle.2006.mkv"]).toBe(true);
});

/**
 * Slice 45 RO-1/RO-3 — the nine sibling task-center views and the exact
 * Task/type problem file list.
 *
 * The mixed problem population is created by `POST /__harness__/seed-task-center-problems`
 * through the real production services (RecognitionReviewService,
 * ClassificationReviewService, MetadataCorrectionService and a real failed
 * TaskItem). This journey drives only the browser: the nine views, their
 * complete-population summary, the overlapping cross-Task recovery lists and
 * the exact per-type file list are all server queries the page issues.
 */
test("the four views and the exact Attention problem files work natively", async ({
  page,
  request,
}) => {
  const seeded = (await (
    await request.post(`${BASE}/__harness__/seed-task-center-problems`)
  ).json()) as {
    readonly mixedTaskId: string;
    readonly mixedRecognitionItemIds: readonly string[];
    readonly mixedFailureItemId: string;
    readonly classificationTaskId: string;
    readonly metadataTaskId: string;
  };
  expect(seeded.mixedTaskId).toBeTruthy();
  const recognitionRead = await request.get(
    `${BASE}/api/operations/problem-items?problem=recognition&limit=100`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(recognitionRead.ok()).toBeTruthy();
  const recognitionPage = (await recognitionRead.json()) as {
    readonly items: readonly {
      readonly run: { readonly task_id: string };
      readonly item: { readonly source_path: string };
    }[];
  };
  const mixedRecognitionFiles = recognitionPage.items
    .filter((entry) => entry.run.task_id === seeded.mixedTaskId)
    .map(
      (entry) =>
        entry.item.source_path.split("/").at(-1) ?? entry.item.source_path,
    );
  expect(mixedRecognitionFiles).toHaveLength(2);

  await connect(page);
  const api = recordApiCalls(page);
  await openInventory(page);

  const views = page.getByRole("navigation", { name: "任务中心视图" });
  for (const label of ["全部任务", "进行中", "需要处理", "已结束"]) {
    await expect(
      views.getByRole("button", { name: label, exact: true }),
    ).toBeVisible();
  }
  for (const label of [
    "识别恢复",
    "元数据恢复",
    "分类恢复",
    "冲突处理",
    "失败恢复",
  ]) {
    await expect(
      views.getByRole("button", { name: label, exact: true }),
    ).toHaveCount(0);
  }

  await views.getByRole("button", { name: "需要处理", exact: true }).click();
  await expect(page).toHaveURL(/view=attention/);
  const inbox = page.getByRole("region", { name: "问题文件" });
  const typeFilters = inbox.getByRole("group", { name: "问题类型" });
  await expect(
    typeFilters.getByRole("button", { name: /^全部/ }),
  ).toBeVisible();
  await typeFilters.getByRole("button", { name: /^识别/ }).click();
  await expect(page).toHaveURL(/problemType=recognition/);
  await expect(
    inbox.getByRole("region").filter({ hasText: "TaskCenter/Mixed" }),
  ).toBeVisible();
  for (const fileName of mixedRecognitionFiles) {
    await expect(inbox.getByText(fileName).first()).toBeVisible();
  }
  await expect(inbox.getByText(/mixed-failure/)).toHaveCount(0);
  expect(
    api.some(
      (entry) =>
        entry.path.endsWith("/problem-items") &&
        entry.search.includes("problem=recognition"),
    ),
  ).toBe(true);

  await typeFilters.getByRole("button", { name: /^分类/ }).click();
  await expect(page).toHaveURL(/problemType=classification/);
  await expect(
    inbox.getByRole("region").filter({ hasText: "TaskCenter/Classified" }),
  ).toBeVisible();
  await typeFilters.getByRole("button", { name: /^元数据/ }).click();
  await expect(page).toHaveURL(/problemType=metadata/);
  await expect(
    inbox.getByRole("region").filter({ hasText: "TaskCenter/Metadata" }),
  ).toBeVisible();

  // The mixed Task's technical failures stay read-only history in All and
  // its own detail, never a fifth recovery type or an Attention file.
  await views.getByRole("button", { name: "全部任务", exact: true }).click();
  const mixedHistoryRow = page
    .getByRole("row")
    .filter({ hasText: "TaskCenter/Mixed" });
  await expect(mixedHistoryRow).toHaveCount(1);
  await mixedHistoryRow.getByRole("button", { name: /详情/ }).first().click();
  const mixedDetail = page.getByRole("dialog", { name: "运行详情" });
  await expect(mixedDetail).toBeVisible();
  await expect(
    mixedDetail.getByText(/UnknownEffect\.mkv/).first(),
  ).toBeVisible();
  await mixedDetail.getByRole("button", { name: "关闭详情" }).click();

  // The conflict filter counts the primary file once even when its attached
  // subtitle has its own durable conflict.
  await views.getByRole("button", { name: "需要处理", exact: true }).click();
  const conflictFilter = page
    .getByRole("region", { name: "问题文件" })
    .getByRole("group", { name: "问题类型" })
    .getByRole("button", { name: /^冲突/ });
  await expect(conflictFilter).toBeVisible();
  await conflictFilter.click();
  await expect(page).toHaveURL(/problemType=conflict/);
  await expect(
    page
      .getByRole("region", { name: "问题文件" })
      .getByText(/1 个文件/)
      .first(),
  ).toBeVisible();
  expect(api.filter((entry) => entry.method !== "GET")).toEqual([]);
});

test("Task59.5 / Attention filters and opens the exact problem file", async ({
  page,
  request,
}) => {
  const seeded = await request.post(
    `${BASE}/__harness__/seed-task-center-problems`,
  );
  expect(seeded.ok()).toBeTruthy();
  const problemRead = await request.get(
    `${BASE}/api/operations/problem-items?limit=100`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(problemRead.ok()).toBeTruthy();
  const problemPage = (await problemRead.json()) as {
    readonly items: readonly {
      readonly run: { readonly run_id: string };
      readonly item: { readonly item_id: string; readonly source_path: string };
    }[];
    readonly problem_file_counts: Record<string, number>;
  };
  expect(problemPage.items.length).toBeGreaterThan(0);
  const first = problemPage.items[0]!;
  const fileName =
    first.item.source_path.split("/").at(-1) ?? first.item.source_path;

  await connect(page);
  await openInventory(page);
  await page.getByRole("button", { name: "需要处理", exact: true }).click();
  const inbox = page.getByRole("region", { name: "问题文件" });
  await expect(inbox).toBeVisible();
  const typeFilters = inbox.getByRole("group", { name: "问题类型" });
  for (const [label, key] of [
    ["全部", null],
    ["识别", "recognition"],
    ["元数据", "metadata"],
    ["分类", "classification"],
    ["冲突", "conflict"],
  ] as const) {
    const button = typeFilters.getByRole("button", {
      name: new RegExp(`^${label}`),
    });
    await expect(button).toBeVisible();
    if (key !== null) {
      await expect(button).toContainText(
        String(problemPage.problem_file_counts[key]),
      );
    }
  }
  await expect(inbox.getByText(fileName).first()).toBeVisible();
  const row = inbox
    .getByRole("listitem")
    .filter({ hasText: fileName })
    .first()
    .getByRole("button");
  await row.click();
  await expect(page).toHaveURL(new RegExp("run=" + first.run.run_id));
  await expect(page).toHaveURL(new RegExp("item=" + first.item.item_id));
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  await expect(
    page
      .getByRole("dialog", { name: "运行详情" })
      .getByRole("region", { name: "条目审核与恢复" }),
  ).toBeVisible();
  await page
    .getByRole("dialog", { name: "运行详情" })
    .getByRole("button", { name: "关闭详情" })
    .click();
  await expect(page).toHaveURL(/view=attention/);
  await expect(
    page.getByRole("region", { name: "问题文件" }).getByText(fileName).first(),
  ).toBeVisible();
});

test("dated views and 21-file recovery pages preserve exact evidence context", async ({
  page,
  request,
}) => {
  const seeded = (await (
    await request.post(`${BASE}/__harness__/seed-task-center-problem-page`)
  ).json()) as { readonly taskId: string; readonly itemCount: number };
  expect(seeded.itemCount).toBe(21);
  // The aggregate read covers the complete authorized date scope, including
  // the other durable metadata problem this browser suite already seeded.
  const metadataRead = await request.get(
    `${BASE}/api/operations/problem-items?problem=metadata&limit=100`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(metadataRead.ok()).toBeTruthy();
  const metadataTotal = (await metadataRead.json()).total as number;
  expect(metadataTotal).toBeGreaterThanOrEqual(seeded.itemCount);

  await connect(page);
  await openInventory(page);
  await page.getByRole("button", { name: "需要处理", exact: true }).click();
  const inbox = page.getByRole("region", { name: "问题文件" });
  await inbox
    .getByRole("group", { name: "问题类型" })
    .getByRole("button", { name: /^元数据/ })
    .click();
  await expect(page).toHaveURL(/problemType=metadata/);
  const group = inbox
    .getByRole("region")
    .filter({ hasText: "TaskCenter/PagedMetadata" });
  await expect(group).toBeVisible();
  await expect(
    inbox.getByText(new RegExp(`${metadataTotal} 个文件`)).first(),
  ).toBeVisible();
  await expect(inbox.getByRole("button", { name: "下一页" })).toBeEnabled();
  await inbox.getByRole("button", { name: "下一页" }).click();
  await expect(page).toHaveURL(/problemCursor=/);
  const secondPageItem = inbox
    .getByRole("listitem")
    .filter({ hasText: "Metadata" })
    .first()
    .getByRole("button");
  await expect(secondPageItem).toBeVisible();
  const secondPageLabel = await secondPageItem.getAttribute("aria-label");
  const secondPageFileName = (secondPageLabel ?? "").split("，")[0];
  expect(secondPageFileName).not.toBe("");

  // A memory-only-token reload must restore the exact filters and cursor.
  await page.reload();
  await reconnectAtCurrentRoute(page, TOKEN);
  await expect(page).toHaveURL(/view=attention/);
  await expect(page).toHaveURL(/problemType=metadata/);
  await expect(page).toHaveURL(/problemCursor=/);
  const restoredInbox = page.getByRole("region", { name: "问题文件" });
  await expect(
    restoredInbox.getByText(secondPageFileName).first(),
  ).toBeVisible();

  // Both paging buttons follow the server's own cursors: the second page
  // offers the way back, and the first page returned backwards still offers
  // the next page the server minted for the same collection.
  const nextPage = restoredInbox.getByRole("button", { name: "下一页" });
  const previousPage = restoredInbox.getByRole("button", { name: "上一页" });
  await expect(nextPage).toBeDisabled();
  await expect(previousPage).toBeEnabled();
  await previousPage.click();
  await expect(page).toHaveURL(/problemDir=backward/);
  await expect(nextPage).toBeEnabled();
  await expect(restoredInbox.getByText(secondPageFileName).first()).toHaveCount(
    0,
  );
  await nextPage.click();
  await expect(page).toHaveURL(/problemDir=forward/);
  await expect(
    restoredInbox.getByText(secondPageFileName).first(),
  ).toBeVisible();
  await expect(nextPage).toBeDisabled();
  // The narrow layout states the current filter's file count, never a
  // differently scoped task count beside it.
  await page.setViewportSize({ width: 390, height: 844 });
  const inboxHead = await restoredInbox.locator("header").first().innerText();
  expect(inboxHead).toContain(`${metadataTotal} 个文件`);
  expect(inboxHead).not.toContain("个任务");
  await page.setViewportSize({ width: 1440, height: 900 });

  // The whole file row opens the exact Task detail with that file's evidence;
  // closing returns to the same filter and page.
  await restoredInbox
    .getByRole("listitem")
    .filter({ hasText: secondPageFileName })
    .first()
    .getByRole("button")
    .click();
  await expect(page).toHaveURL(new RegExp("run=" + seeded.taskId));
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  await page
    .getByRole("dialog", { name: "运行详情" })
    .getByRole("button", { name: "关闭详情" })
    .click();
  await expect(page).toHaveURL(/view=attention/);
  await expect(page).toHaveURL(/problemType=metadata/);
  await expect(page).toHaveURL(/problemCursor=/);
  await expect(
    page
      .getByRole("region", { name: "问题文件" })
      .getByText(secondPageFileName)
      .first(),
  ).toBeVisible();

  // A new creation day narrows this same metadata population: only the dates
  // change, the type stays selected, the old page cursor is dropped and an
  // empty range remains visibly empty. Clearing returns to page one of the
  // same filter with its real count and server paging.
  await page.getByLabel("开始日期").fill("2999-01-01");
  await expect(page).toHaveURL(/from=2999-01-01/);
  await expect(page).toHaveURL(/problemType=metadata/);
  await expect(page).not.toHaveURL(/problemCursor=/);
  await expect(
    page.getByRole("heading", { name: "当前日期范围没有问题文件" }),
  ).toBeVisible();
  await page
    .getByRole("region", { name: "运行筛选" })
    .getByRole("button", { name: "清除", exact: true })
    .click();
  await expect(page).toHaveURL(/problemType=metadata/);
  await expect(page).not.toHaveURL(/from=|problemCursor=/);
  await expect(
    page
      .getByRole("region", { name: "问题文件" })
      .getByText(new RegExp(`${metadataTotal} 个文件`))
      .first(),
  ).toBeVisible();
  const resetInbox = page.getByRole("region", { name: "问题文件" });
  await expect(
    resetInbox.getByRole("button", { name: "上一页" }),
  ).toBeDisabled();
  await expect(
    resetInbox.getByRole("button", { name: "下一页" }),
  ).toBeEnabled();
});

test("a committed per-run problem link keeps its exact Task, type and page", async ({
  page,
  request,
}) => {
  const seeded = (await (
    await request.post(`${BASE}/__harness__/seed-task-center-problem-page`)
  ).json()) as { readonly taskId: string; readonly itemCount: number };
  expect(seeded.itemCount).toBe(21);

  // The committed link shape names the Task and its own problem-item page.
  const firstRead = await request.get(
    `${BASE}/api/operations/runs/${encodeURIComponent(seeded.taskId)}/problem-items?problem=metadata&limit=20`,
    { headers: { Authorization: `Bearer ${TOKEN}` } },
  );
  expect(firstRead.ok()).toBeTruthy();
  const firstPage = (await firstRead.json()) as {
    readonly next_cursor: string | null;
  };
  expect(firstPage.next_cursor).toBeTruthy();
  const secondRead = await request.get(
    `${BASE}/api/operations/runs/${encodeURIComponent(seeded.taskId)}/problem-items?problem=metadata&limit=20&cursor=${encodeURIComponent(firstPage.next_cursor ?? "")}`,
    { headers: { Authorization: `Bearer ${TOKEN}` } },
  );
  expect(secondRead.ok()).toBeTruthy();
  const secondPage = (await secondRead.json()) as {
    readonly items: readonly {
      readonly item_id: string;
      readonly source_path: string;
    }[];
  };
  expect(secondPage.items).toHaveLength(1);
  const secondFile = secondPage.items[0]!.source_path.split("/").at(-1) ?? "";
  const secondItemId = secondPage.items[0]!.item_id;
  expect(secondFile).not.toBe("");

  await connect(page);
  const api = recordApiCalls(page);
  await page.goto(
    `/operations?view=metadata&problemRun=${encodeURIComponent(seeded.taskId)}&problemCursor=${encodeURIComponent(firstPage.next_cursor ?? "")}&problemDir=forward`,
  );
  // The memory-only credential does not survive a direct address; the same
  // link returns the exact Task, type and page after the explicit sign-in.
  await reconnectAtCurrentRoute(page, TOKEN);
  const panel = page.getByRole("region", { name: "问题文件处理" });
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(panel.getByText(secondFile).first()).toBeVisible();
  await expect(page).toHaveURL(/problemRun=/);
  await expect(page).toHaveURL(/problemCursor=/);
  // The submitted cursor keeps its own Task/type collection; the aggregate
  // collection is never handed a cursor it would refuse.
  expect(
    api.filter(
      (entry) =>
        entry.method === "GET" &&
        entry.path === `/api/operations/runs/${seeded.taskId}/problem-items` &&
        new URLSearchParams(entry.search).get("problem") === "metadata" &&
        new URLSearchParams(entry.search).get("cursor") ===
          firstPage.next_cursor,
    ).length,
  ).toBeGreaterThan(0);
  expect(
    api.filter(
      (entry) =>
        entry.method === "GET" &&
        entry.path === "/api/operations/problem-items" &&
        new URLSearchParams(entry.search).get("cursor") !== null,
    ),
  ).toHaveLength(0);

  // A memory-only reload restores the same authentication, Task, type and
  // page instead of restarting the list.
  await page.reload();
  await reconnectAtCurrentRoute(page, TOKEN);
  const restoredPanel = page.getByRole("region", { name: "问题文件处理" });
  await expect(restoredPanel).toBeVisible({ timeout: 30_000 });
  await expect(restoredPanel.getByText(secondFile).first()).toBeVisible();

  // The exact file opens the same Task's evidence and closing returns to this
  // page, not to the list's first page.
  await restoredPanel
    .getByRole("button", { name: "查看该文件证据与恢复记录" })
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp("item=" + secondItemId));
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  const recovery = detail.getByRole("region", { name: "条目审核与恢复" });
  await expect(
    recovery.getByRole("heading", { name: "确认作品" }),
  ).toBeVisible();
  await expect(recovery.getByRole("radio")).toHaveCount(2);
  await detail.getByRole("button", { name: "关闭详情" }).click();
  await expect(detail).toHaveCount(0);
  await expect(page).toHaveURL(/problemRun=/);
  await expect(page).toHaveURL(/problemCursor=/);
  await expect(
    page
      .getByRole("region", { name: "问题文件处理" })
      .getByText(secondFile)
      .first(),
  ).toBeVisible();

  // At 390 px the per-run panel is the scroll container for the long first
  // page. A row from the middle opens its exact detail without remounting the
  // panel; closing and browser Back return to the same row, page cursor and
  // scroll offset.
  await page.setViewportSize({ width: 390, height: 700 });
  const pagedPanel = page.getByRole("region", { name: "问题文件处理" });
  await pagedPanel.getByRole("button", { name: "上一页" }).click();
  await expect(page).toHaveURL(/problemDir=backward/);
  await expect(page).toHaveURL(/problemRun=/);
  const returnRow = pagedPanel
    .getByRole("listitem")
    .filter({ hasText: "Metadata16.mkv" })
    .getByRole("button");
  await expect(returnRow).toBeVisible();
  await pagedPanel.evaluate((element) => {
    element.scrollTop = 0;
  });
  await returnRow.evaluate((element) =>
    element.scrollIntoView({ block: "center" }),
  );
  const scrollBefore = await pagedPanel.evaluate(
    (element) => element.scrollTop,
  );
  expect(scrollBefore).toBeGreaterThan(0);
  await returnRow.focus();
  await page.keyboard.press("Enter");
  const reopened = page.getByRole("dialog", { name: "运行详情" });
  await expect(reopened).toBeVisible();
  await expect(page).toHaveURL(new RegExp("item="));
  await expect(pagedPanel).toBeVisible();
  expect(await pagedPanel.evaluate((element) => element.scrollTop)).toBe(
    scrollBefore,
  );
  await reopened.getByRole("button", { name: "关闭详情" }).click();
  await expect(reopened).toHaveCount(0);
  await expect(returnRow).toBeFocused();
  expect(await pagedPanel.evaluate((element) => element.scrollTop)).toBe(
    scrollBefore,
  );
  await expect(page).toHaveURL(/problemRun=/);
  await expect(page).toHaveURL(/problemDir=backward/);

  await returnRow.press("Enter");
  await expect(reopened).toBeVisible();
  await page.goBack();
  await expect(reopened).toHaveCount(0);
  await expect(returnRow).toBeFocused();
  expect(await pagedPanel.evaluate((element) => element.scrollTop)).toBe(
    scrollBefore,
  );
  await expect(page).toHaveURL(/problemRun=/);
  await expect(page).toHaveURL(/problemDir=backward/);

  // No read in this whole journey handed the per-run cursor to the aggregate
  // collection, including while the run detail was open over the panel.
  expect(
    api.filter(
      (entry) =>
        entry.method === "GET" &&
        entry.path === "/api/operations/problem-items" &&
        new URLSearchParams(entry.search).get("cursor") !== null,
    ),
  ).toHaveLength(0);
});

test("a refused problem-file cursor offers the same filter's first page", async ({
  page,
  request,
}) => {
  await connect(page);
  const seeded = (await (
    await request.post(`${BASE}/__harness__/seed-task-center-problem-page`)
  ).json()) as { readonly taskId: string };
  // A cursor minted for the per-run collection is not valid for the aggregate
  // collection; the read is refused and the page offers an explicit reset.
  const legacyRead = await request.get(
    `${BASE}/api/operations/runs/${encodeURIComponent(seeded.taskId)}/problem-items?problem=metadata&limit=20`,
    { headers: { Authorization: `Bearer ${TOKEN}` } },
  );
  expect(legacyRead.ok()).toBeTruthy();
  const legacy = (await legacyRead.json()) as {
    readonly next_cursor: string | null;
  };
  expect(legacy.next_cursor).toBeTruthy();
  await page.goto(
    `/operations?view=attention&problemType=metadata&problemCursor=${encodeURIComponent(legacy.next_cursor ?? "")}&problemDir=forward`,
  );
  await reconnectAtCurrentRoute(page, TOKEN);
  const failure = page.getByRole("heading", {
    name: "问题文件暂时不可用",
    exact: true,
  });
  await expect(failure).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "回到第一页" }).click();
  await expect(page).not.toHaveURL(/problemCursor=/);
  await expect(page).toHaveURL(/view=attention/);
  await expect(page).toHaveURL(/problemType=metadata/);
  const inbox = page.getByRole("region", { name: "问题文件" });
  await expect(
    inbox.getByText(new RegExp("TaskCenter\\/PagedMetadata")).first(),
  ).toBeVisible({ timeout: 30_000 });
  await expect(inbox.getByRole("button", { name: "上一页" })).toBeDisabled();
});

test("the four views survive authentication continuation and a real restart", async ({
  page,
  request,
}) => {
  const seeded = await request.post(
    `${BASE}/__harness__/seed-task-center-problems`,
  );
  expect(seeded.ok()).toBeTruthy();
  const conflictRead = await request.get(
    `${BASE}/api/operations/problem-items?problem=conflict&limit=100`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(conflictRead.ok()).toBeTruthy();
  const conflictPage = (await conflictRead.json()) as {
    readonly items: readonly {
      readonly run: { readonly run_id: string };
      readonly item: { readonly item_id: string; readonly source_path: string };
    }[];
  };
  expect(conflictPage.items.length).toBeGreaterThan(0);
  const conflictFile = conflictPage.items[0]!;
  const conflictName = conflictFile.item.source_path.split("/").at(-1) ?? "";

  await connect(page);
  await openInventory(page);
  await page.getByRole("button", { name: "需要处理", exact: true }).click();
  const inbox = page.getByRole("region", { name: "问题文件" });
  await inbox
    .getByRole("group", { name: "问题类型" })
    .getByRole("button", { name: /^冲突/ })
    .click();
  await expect(page).toHaveURL(/problemType=conflict/);
  await inbox
    .getByRole("listitem")
    .filter({ hasText: conflictName })
    .first()
    .getByRole("button")
    .click();
  await expect(page).toHaveURL(new RegExp("run=" + conflictFile.run.run_id));
  await expect(page).toHaveURL(new RegExp("item=" + conflictFile.item.item_id));

  // The API token is memory-only: a reload returns to the entry boundary
  // while the exact view, problem type and selected file travel as the
  // allowlisted continuation destination.
  await page.reload();
  await reconnectAtCurrentRoute(page, TOKEN);
  await expect(page).toHaveURL(/view=attention/);
  await expect(page).toHaveURL(/problemType=conflict/);
  await expect(page).toHaveURL(new RegExp("run=" + conflictFile.run.run_id));
  await expect(page).toHaveURL(new RegExp("item=" + conflictFile.item.item_id));
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();

  // A real runtime restart over the same SQLite file keeps the same durable
  // problem and exact file context.
  const restart = await request.post(`${BASE}/__harness__/restart`);
  expect(restart.ok()).toBeTruthy();
  await page.reload();
  await reconnectAtCurrentRoute(page, TOKEN);
  await expect(page).toHaveURL(/problemType=conflict/);
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  await page
    .getByRole("dialog", { name: "运行详情" })
    .getByRole("button", { name: "关闭详情" })
    .click();
  await expect(page.getByRole("region", { name: "问题文件" })).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "问题文件" })
      .getByText(/1 个文件/)
      .first(),
  ).toBeVisible();
});

test("a visible terminal inventory discovers new work and shows live progress", async ({
  page,
  request,
}) => {
  const seededResponse = await request.post(
    `${BASE}/__harness__/seed-inventory-poll-population`,
  );
  expect(seededResponse.ok()).toBeTruthy();
  const seeded = (await seededResponse.json()) as {
    readonly runningTaskId: string;
    readonly terminalFailures: readonly { readonly taskId: string }[];
  };
  expect(seeded.terminalFailures).toHaveLength(3);

  await connect(page);
  const api = recordApiCalls(page);
  await openInventory(page);

  // The real repository row has one processed DryRun item and one item in
  // the organizing stage. Inventory renders those bounded facts directly.
  await page.getByRole("button", { name: "进行中", exact: true }).click();
  await expect(page).toHaveURL(/view=running/);
  const runningRow = page
    .getByRole("table")
    .getByRole("row")
    .filter({ hasText: "Movies/Inventory Live Running" });
  await expect(runningRow).toHaveCount(1);
  await expect(runningRow.getByRole("cell").nth(3)).toHaveText("执行整理");
  await expect(runningRow.getByRole("cell").nth(4)).toHaveText("1 / 2 项");

  await page
    .getByRole("navigation", { name: "任务中心视图" })
    .getByRole("button", { name: "已结束", exact: true })
    .click();
  const beforeResponse = await request.get(
    `${BASE}/api/operations/runs?view=ended`,
    { headers: { Authorization: `Bearer ${TOKEN}` } },
  );
  const beforeTotal = (await beforeResponse.json()).total as number;
  await expectRunTotal(page, beforeTotal);

  const inventoryReads = () =>
    api.filter(
      (entry) =>
        entry.method === "GET" &&
        entry.path === "/api/operations/runs" &&
        new URLSearchParams(entry.search).get("view") === "ended",
    ).length;
  const readsBeforeAppend = inventoryReads();
  expect(readsBeforeAppend).toBeGreaterThan(0);

  // This separate harness action persists another real terminal Task while
  // the browser remains on the same page. The product performs only bounded
  // GET reads; it discovers the changed total without a user refresh.
  const appended = await request.post(
    `${BASE}/__harness__/append-inventory-poll-failure`,
  );
  expect(appended.ok()).toBeTruthy();
  const appendedRun = (await appended.json()) as { readonly taskId: string };
  expect(appendedRun.taskId).toBeTruthy();
  await expectRunTotal(page, beforeTotal + 1);
  await expect(
    page
      .getByRole("table")
      .getByRole("row")
      .filter({ hasText: "Movies/Inventory Poll 04" }),
  ).toHaveCount(1);
  expect(inventoryReads()).toBeGreaterThan(readsBeforeAppend);
  await expect(page).toHaveURL(/view=ended/);
  expect(api.filter((entry) => entry.method !== "GET")).toEqual([]);
});

test("unknown routes and fresh organization retain real elapsed stability and exact confirmation", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  await connect(page, ADMIN_TOKEN);
  const calls = recordApiCalls(page);
  for (const width of [1536, 380]) {
    await page.setViewportSize({ width, height: width === 380 ? 720 : 1024 });
    for (const old of ["new?scopeKind=bucket&fileId=old", "old-task"]) {
      await page.goto("/operations/scan/" + old);
      await expect(
        page.getByRole("heading", { name: "Route not found" }),
      ).toBeVisible();
      const next = page.getByRole("link", {
        name: "Return to Explore",
        exact: true,
      });
      await next.focus();
      await expect(next).toBeFocused();
      await expect(next).toBeInViewport();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBeTruthy();
      await page.screenshot({
        path:
          TASK45_RECOVERY_EVIDENCE +
          "/not-found-" +
          width +
          "-" +
          (old.startsWith("new") ? "new" : "detail") +
          ".png",
        fullPage: true,
      });
      await next.click();
      await expect(page).toHaveURL(/\/explore$/);
    }
  }
  expect(
    calls.filter(
      (call) => call.path.includes("/scans") || call.method !== "GET",
    ),
  ).toEqual([]);
  const before = await (
    await request.get(BASE + "/__harness__/retirement-state")
  ).json();
  await request.post(BASE + "/__harness__/register-manual-worker");
  await page.goto("/resourcelib/files?resourceLibraryId=retirement&path=");
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await page
    .getByRole("checkbox", { name: "选择 Thirteenth.2013.mkv" })
    .check();
  await page
    .getByRole("checkbox", { name: "选择 Fourteenth.2014.mkv" })
    .check();
  await page.getByRole("button", { name: "批量整理" }).click();
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const retirementDiscoveryId = new URL(page.url()).searchParams.get(
    "organizeDiscovery",
  );
  expect(retirementDiscoveryId).toBeTruthy();
  const advanceRetirement = async () =>
    await (
      await request.post(
        BASE +
          "/__harness__/run-discovery-worker?discoveryId=" +
          encodeURIComponent(retirementDiscoveryId as string),
      )
    ).json();
  const first = await advanceRetirement();
  expect(first.status).toBe("waiting_stability");
  await expect(
    card.getByRole("heading", { name: "正在等待来源文件稳定" }),
  ).toBeVisible();
  await page.screenshot({
    path: TASK45_RECOVERY_EVIDENCE + "/retirement-wait-380.png",
    fullPage: true,
  });
  const unchanged = await (
    await request.get(BASE + "/__harness__/retirement-state")
  ).json();
  // A Files 整理 command admits exactly one durable organizing Task before any
  // rule/metadata/target readiness exists, so `tasks` is the one count this
  // journey is *expected* to add.  Everything else stays untouched, and a
  // repeated Worker pass over a still-unstable scope creates no further work.
  expect(unchanged.counts.tasks).toBe(before.counts.tasks + 1);
  expect(unchanged.counts.automation_jobs).toBe(before.counts.automation_jobs);
  expect(unchanged.counts.manual_execution_authorizations).toBe(
    before.counts.manual_execution_authorizations,
  );
  expect(unchanged.targets).toEqual([]);
  expect(unchanged.observations).toHaveLength(2);
  await request.post(BASE + "/__harness__/retirement-change");
  // Real test-side time; the product browser never drives an observation loop.
  await new Promise((resolve) => setTimeout(resolve, 3100));
  const changed = await advanceRetirement();
  expect(changed.status).toBe("waiting_stability");
  const afterChange = await (
    await request.get(BASE + "/__harness__/retirement-state")
  ).json();
  // A changed source inside a still-waiting scope creates no further durable
  // work: the same single admitted Task is the only count difference, and no
  // destination/target was touched.
  expect(afterChange.counts).toEqual(unchanged.counts);
  expect(afterChange.targets).toEqual([]);
  expect((await advanceRetirement()).advanced).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 3100));
  for (let step = 0; step < 20; step += 1) {
    const advanced = await advanceRetirement();
    if (advanced.previewId) break;
    await page.waitForTimeout(500);
  }
  await openFilesOverviewFile(card, "Thirteenth.2013.mkv");
  await card
    .getByRole("checkbox", { name: /纳入 Thirteenth\.2013\.mkv/ })
    .uncheck();
  await card.getByRole("button", { name: "返回整理概览" }).click();
  await expect(
    card.getByRole("region", { name: "本次整理概览" }),
  ).toBeVisible();
  await card.getByRole("button", { name: /整批复核/ }).click();
  await expect(
    page.getByRole("button", { name: "确认整理 1 项" }),
  ).toBeEnabled();
  await page.screenshot({
    path: TASK45_RECOVERY_EVIDENCE + "/retirement-summary-380.png",
    fullPage: true,
  });
  // Reviewing the exact summary mutates nothing: the durable work is still the
  // one organizing Task the Files command admitted, and no execution authority
  // has been consumed yet.
  expect(
    (await (await request.get(BASE + "/__harness__/retirement-state")).json())
      .counts,
  ).toEqual(unchanged.counts);
  await page.getByRole("button", { name: "确认整理 1 项" }).click();
  await expect(page).toHaveURL(/\/resourcelib\/files\?.*run=/);
  const executed = await (
    await request.post(BASE + "/__harness__/run-manual-worker")
  ).json();
  expect(executed).toMatchObject({ completed: true, itemCount: 1 });
  const final = await (
    await request.get(BASE + "/__harness__/retirement-state")
  ).json();
  expect(final.targets).toHaveLength(1);
  expect(
    final.sources.filter((name: string) => name.endsWith(".mkv")),
  ).toHaveLength(1);
  await page.screenshot({
    path: TASK45_RECOVERY_EVIDENCE + "/retirement-result-380.png",
    fullPage: true,
  });
});

/**
 * Task55.1 / Slice55 RO-1: the retired V1 static product and the old V2
 * Library/Task/Job/Automation addresses are ordinary unknown routes against
 * the real Python application. The current library and System Settings entries
 * remain the only continuation, and an ordinary file Task still opens through
 * its own library page without replay.
 */
test("Task55.1 retired Web addresses are ordinary not-found while current entries stay reachable", async ({
  page,
  request,
}) => {
  const command = await request.post(
    BASE + "/api/resource-libraries/source/files/commands",
    {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      data: {
        operation: "create_directory",
        parentPath: "",
        name: "legacy-origin-proof",
      },
    },
  );
  expect(command.status()).toBeLessThan(300);
  const admitted = (await command.json()) as { taskId?: string };
  expect(typeof admitted.taskId).toBe("string");
  const ordinaryTaskId = admitted.taskId as string;

  const origin = await request.get(
    BASE + `/api/files/operation-origin/${encodeURIComponent(ordinaryTaskId)}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(origin.status()).toBe(200);
  expect(await origin.json()).toMatchObject({
    matched: true,
    taskId: ordinaryTaskId,
    libraryKind: "resource",
    libraryId: "source",
    sideEffects: "none",
  });

  // The retired navigation addresses serve the current entry document so the
  // browser renders its ordinary not-found view. Old V1 asset paths stay
  // missing, and all static requests remain GET-only.
  for (const path of ["/ui", "/ui/"]) {
    const response = await request.get(BASE + path);
    expect(response.status(), path).toBe(200);
    const body = await response.text();
    expect(body).not.toContain("MediaFlow Operator");
    expect(body).not.toContain("data-view=");
  }
  for (const path of ["/ui/app.js", "/ui/style.css"]) {
    const response = await request.get(BASE + path);
    expect(response.status(), path).toBe(404);
  }
  const v1Post = await request.post(BASE + "/ui", { data: {} });
  expect(v1Post.status()).toBe(405);

  const api = recordApiCalls(page);
  for (const path of [
    "/review",
    "/review?returnTab=definitions",
    "/library",
    "/library/files",
    `/operations/tasks/${ordinaryTaskId}`,
    "/operations/tasks",
    "/operations/jobs",
    "/operations/jobs/job-005",
    "/operations/automation/new",
    "/operations/automation/definition/proof-definition",
    "/operations/automation/editor/proof-definition",
    "/operations/organize/new",
  ]) {
    await page.goto(path);
    await expect(
      page.getByRole("heading", { name: "Route not found" }),
    ).toBeVisible();
    await expect(page.getByLabel("账号")).toHaveCount(0);
    await expect(page.getByText("此页面已迁移")).toHaveCount(0);
    await expect(page.getByText(/没有提交任何命令/)).toHaveCount(0);
  }
  // The shared authentication boundary confirms the current session on every
  // entry, but no retired address reads a business collection or submits a
  // command.
  expect(
    api.filter(
      (call) => call.method !== "GET" || call.path !== "/api/auth/status",
    ),
  ).toEqual([]);

  // Browser refresh/back on a retired address keeps the same ordinary
  // not-found/auth behavior and never reopens the removed page.
  await page.goto("/operations");
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await expect(
    page.getByRole("heading", { name: "任务中心", exact: true }),
  ).toBeVisible();
  await page.goto("/review?returnTab=definitions");
  await expect(
    page.getByRole("heading", { name: "Route not found" }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Route not found" }),
  ).toBeVisible();
  await page.goBack();
  if (await page.getByLabel("账号").isVisible()) {
    await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  }
  await expect(page).toHaveURL(/\/operations$/);
  await expect(
    page.getByRole("heading", { name: "任务中心", exact: true }),
  ).toBeVisible();

  // The real ordinary Task remains inspectable through its current owning
  // library page, carrying only its exact selected operation identity.
  await page.goto(
    `/resourcelib/files?resourceLibraryId=source&operationTaskId=${ordinaryTaskId}`,
  );
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await expect(
    page.getByRole("heading", { name: "文件", exact: true }),
  ).toBeVisible();
  const operations = page.getByRole("dialog", { name: /当前页面操作状态/ });
  await expect(operations).toBeVisible();
  await expect(
    operations.getByRole("heading", { name: "所选操作" }),
  ).toBeVisible();

  // System Settings is the formal current configuration entry.
  await page.goto("/configuration");
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await expect(
    page.getByRole("heading", { name: "系统设置", exact: true }),
  ).toBeVisible();
});

test("Task55.1 tab=settings is an ordinary unknown Automation tab", async ({
  page,
}) => {
  await page.goto("/operations/automation?tab=settings");
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  const api = recordApiCalls(page);
  await expect(
    page.getByRole("heading", { name: "自动化", exact: true, level: 2 }),
  ).toBeVisible();
  // The retired tab has no dedicated recognition, allowlist or redirect: the
  // ordinary Automation list fallback stays on its own route, the unknown tab
  // is dropped by the same bounded continuation as any unknown tab, and no
  // settings form is read or written.
  await expect(page).toHaveURL(/\/operations\/automation$/);
  expect(
    api.filter((call) => call.path.includes("/api/system/settings")),
  ).toEqual([]);
  expect(api.filter((call) => call.method !== "GET")).toEqual([]);
});

/**
 * Task55.1 / Slice55 RO-1: the real existing mixed references that block a
 * ResourceLibrary removal lead to the current management surface for each
 * referenced kind. The fixture includes recognition configurations and automation
 * definitions, so the dialog must expose both destinations. Reading either destination
 * changes nothing and browser Back keeps the exact library context.
 */
test("Task55.1 mixed ResourceLibrary references open their current management entries", async ({
  page,
}) => {
  const writes: string[] = [];

  await page.goto("/resourcelib/files?resourceLibraryId=source");
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  page.on("request", (request) => {
    if (request.url().includes("/api/") && request.method() !== "GET") {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  await expect(
    page.getByRole("heading", { name: "文件", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("table")).toBeVisible();

  await page
    .getByRole("button", { name: "资源库操作 Unified media source" })
    .click();
  const previewRead = page.waitForResponse((response) =>
    response.url().endsWith("/api/resource-libraries/source/removal-preview"),
  );
  await page.getByRole("menuitem", { name: "删除资源库" }).click();
  const dialog = page.getByRole("dialog", { name: "删除资源库" });
  const preview = await previewRead;
  expect(preview.ok()).toBe(true);
  const { references } = (await preview.json()) as {
    references: { total: number };
  };
  expect(references.total).toBeGreaterThanOrEqual(3);
  await expect(
    dialog.getByText(
      `该资源库仍被 ${references.total} 个托管配置对象引用，不能删除：`,
    ),
  ).toBeVisible();
  await expect(dialog.getByText("识别配置 · A", { exact: true })).toBeVisible();
  await expect(
    dialog.getByText(/自动化定义 · harness-scheduled/),
  ).toBeVisible();
  await expect(
    dialog.getByText(/自动化定义 · harness-continuation/),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "删除资源库", exact: true }),
  ).toBeDisabled();

  await dialog.getByRole("button", { name: "前往识别配置查看引用" }).click();
  await expect(page).toHaveURL(/\/rules$/);
  await expect(
    page.getByRole("heading", { name: "整理规则", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "查看 Normal Movie · A" }).click();
  const config = page.getByRole("dialog", { name: "查看识别配置" });
  await expect(config.getByLabel("ID", { exact: true })).toHaveValue("A");
  await config.getByText("条件组 1", { exact: false }).first().click();
  const group = config.locator(".mf-unified-entry[open]");
  await expect(
    group.getByRole("combobox", { name: "字段", exact: true }).first(),
  ).toHaveValue("resource_library_id");
  await expect(
    group.getByRole("combobox", { name: "运算符", exact: true }).first(),
  ).toHaveValue("equals");
  await expect(group.getByLabel("值", { exact: true }).first()).toHaveValue(
    "source",
  );
  await config.getByRole("button", { name: "关闭查看" }).click();
  await expect(page).toHaveURL(/\/rules$/);
  await page.goBack();
  await expect(page).toHaveURL(
    /\/resourcelib\/files\?resourceLibraryId=source$/,
  );
  await expect(
    page.locator(".mf-library-root-summary").getByText("/", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "资源库操作 Unified media source" }),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "资源库操作 Unified media source" })
    .click();
  await page.getByRole("menuitem", { name: "删除资源库" }).click();
  const automationDialog = page.getByRole("dialog", { name: "删除资源库" });
  await automationDialog
    .getByRole("button", {
      name: "前往自动化管理处理自动化定义引用",
    })
    .click();
  await expect(page).toHaveURL(/\/operations\/automation$/);
  await expect(
    page.getByRole("heading", { name: "自动化", exact: true, level: 2 }),
  ).toBeVisible();
  const definitionRow = page.getByRole("row", {
    name: /Harness scheduled review/,
  });
  await expect(definitionRow).toBeVisible();
  await expect(
    definitionRow.getByRole("button", { name: "编辑" }),
  ).toBeVisible();
  expect(writes).toEqual([]);

  await page.goBack();
  await expect(page).toHaveURL(
    /\/resourcelib\/files\?resourceLibraryId=source$/,
  );
  await expect(
    page.locator(".mf-library-root-summary").getByText("/", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "资源库操作 Unified media source" }),
  ).toBeVisible();
});

// -- PATCH-20261029-3: All-view creation-time range only --------------------

type TimeFilterSeed = {
  readonly targetDate: string;
  readonly previousDate: string;
  readonly nextDate: string;
  readonly targetTotal: number;
  readonly singleDayTotal: number;
  readonly taskIds: readonly string[];
  readonly firstSource: string;
  readonly lastSource: string;
  readonly previousSource: string;
  readonly nextSource: string;
};

async function seedTimeFilterPopulation(
  request: APIRequestContext,
): Promise<TimeFilterSeed> {
  const response = await request.post(
    `${BASE}/__harness__/seed-time-filter-population`,
  );
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as TimeFilterSeed;
}

async function allViewPopulationTotal(
  request: APIRequestContext,
): Promise<number> {
  const response = await request.get(`${BASE}/api/operations/runs`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  expect(response.ok()).toBeTruthy();
  return ((await response.json()) as { readonly total: number }).total;
}

test("time filter: a local day includes both boundaries and clears to all", async ({
  page,
  request,
}) => {
  const seeded = await seedTimeFilterPopulation(request);
  const defaultTotal = await allViewPopulationTotal(request);
  await connect(page);
  await openInventory(page);

  // The All view has no shell keyword box, search submit, source, status or
  // command control; only the local creation-day range remains.
  await expect(page.getByRole("searchbox")).toHaveCount(0);
  await expect(page.getByLabel("来源", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("状态", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("操作类型", { exact: true })).toHaveCount(0);
  await expectRunTotal(page, defaultTotal);

  await page.getByLabel("开始日期").fill(seeded.targetDate);
  await page.getByLabel("结束日期").fill(seeded.targetDate);
  await expect(page).toHaveURL(new RegExp(`from=${seeded.targetDate}`));
  await expect(page).toHaveURL(new RegExp(`to=${seeded.targetDate}`));
  await expectRunTotal(page, seeded.targetTotal);

  // The newest fixture row is the final microsecond of the selected local day;
  // the oldest is exactly local midnight and sits on the second server page.
  await expect(
    page.getByRole("row").filter({ hasText: seeded.lastSource }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "下一页" }).click();
  await expect(page).toHaveURL(/cursor=/);
  await expect(
    page.getByRole("row").filter({ hasText: seeded.firstSource }),
  ).toHaveCount(1);

  // Each side of the range remains independently usable. A to-only past day
  // and a from-only future day each select exactly their own real row.
  await page.getByLabel("开始日期").fill("");
  await expect(page).not.toHaveURL(/from=/);
  await page.getByLabel("结束日期").fill(seeded.previousDate);
  await expectRunTotal(page, seeded.singleDayTotal);
  await expect(
    page.getByRole("row").filter({ hasText: seeded.previousSource }),
  ).toHaveCount(1);

  await page.getByLabel("结束日期").fill("");
  await page.getByLabel("开始日期").fill("2999-01-01");
  await expect(
    page.getByRole("heading", { name: "没有匹配的运行" }),
  ).toBeVisible();
  await expect(
    page.getByRole("row").filter({ hasText: seeded.previousSource }),
  ).toHaveCount(0);

  // Clearing the time returns to the complete authorized population and
  // drops the cursor from the previous range.
  await page
    .getByRole("region", { name: "运行筛选" })
    .getByRole("button", { name: "清除", exact: true })
    .click();
  await expect(page).not.toHaveURL(/from=|to=|cursor=/);
  await expectRunTotal(page, defaultTotal);
});

test("time filter: pages, returns from detail, and survives reconnect", async ({
  page,
  request,
}) => {
  const seeded = await seedTimeFilterPopulation(request);
  await connect(page);
  await openInventory(page);

  await page.getByLabel("开始日期").fill(seeded.targetDate);
  await page.getByLabel("结束日期").fill(seeded.targetDate);
  await expectRunTotal(page, seeded.targetTotal);
  await page.getByRole("button", { name: "下一页" }).click();
  await expect(page).toHaveURL(/cursor=/);
  const firstRow = page
    .getByRole("row")
    .filter({ hasText: seeded.firstSource });
  await expect(firstRow).toHaveCount(1);

  // Selecting the exact run opens its durable overview; closing it returns to
  // the same time range and server page, not page one or another range.
  await firstRow.getByRole("button").first().click();
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  await expect(page).toHaveURL(/run=/);
  await page
    .getByRole("dialog", { name: "运行详情" })
    .getByRole("button", { name: "关闭详情" })
    .click();
  await expect(page).toHaveURL(/cursor=/);
  await expect(
    page.getByRole("row").filter({ hasText: seeded.firstSource }),
  ).toHaveCount(1);

  // The memory-only token and URL state are restored through the real
  // reconnect boundary with the same local dates and page.
  await page.reload();
  await reconnectAtCurrentRoute(page, TOKEN);
  await expect(page).toHaveURL(new RegExp(`from=${seeded.targetDate}`));
  await expect(page).toHaveURL(new RegExp(`to=${seeded.targetDate}`));
  await expect(page).toHaveURL(/cursor=/);
  await expect(page.getByLabel("开始日期")).toHaveValue(seeded.targetDate);
  await expect(
    page.getByRole("row").filter({ hasText: seeded.firstSource }),
  ).toHaveCount(1);

  // A changed range starts from its own first page; the old cursor is never
  // replayed against the new population.
  await page.getByLabel("结束日期").fill("");
  await page.getByLabel("开始日期").fill(seeded.nextDate);
  await page.getByLabel("结束日期").fill(seeded.nextDate);
  await expect(page).not.toHaveURL(/cursor=/);
  await expectRunTotal(page, seeded.singleDayTotal);
  await expect(
    page.getByRole("row").filter({ hasText: seeded.nextSource }),
  ).toHaveCount(1);
});

test("time filter: an old All link never keeps its removed hidden filters", async ({
  page,
  request,
}) => {
  const seeded = await seedTimeFilterPopulation(request);
  const defaultTotal = await allViewPopulationTotal(request);
  await connect(page);

  // An old bookmark carries the removed keyword/source/status/command/
  // attention conditions and one exact run identity. Reconnecting preserves
  // the run but reads the complete time-only population.
  await page.goto(
    "/operations?q=NoSuchRun&status=failed" +
      "&source=TaskCenter%2FTimeFilter&command=manual_organize" +
      `&attention=true&run=${seeded.taskIds[0]}`,
  );
  await reconnectAtCurrentRoute(page, TOKEN);
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`run=${seeded.taskIds[0]}`));
  await expect(page).not.toHaveURL(/q=|status=|source=|command=|attention=/);
  await expectRunTotal(page, defaultTotal);
  await expect(page.getByLabel("来源", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("状态", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("操作类型", { exact: true })).toHaveCount(0);

  await page
    .getByRole("dialog", { name: "运行详情" })
    .getByRole("button", { name: "关闭详情" })
    .click();
  await expect(page.getByRole("dialog", { name: "运行详情" })).toHaveCount(0);
  const views = page.getByRole("navigation", { name: "任务中心视图" });
  for (const label of ["进行中", "需要处理", "已结束"]) {
    await views.getByRole("button", { name: label, exact: true }).click();
    await expect(
      page.locator(".mf-run-filter-bar").getByRole("searchbox"),
    ).toHaveCount(0);
    await expect(page.getByLabel("开始日期")).toBeVisible();
    await expect(page.getByLabel("来源", { exact: true })).toHaveCount(0);
  }
});

test("time filter: running, ended and business views preserve their own dated population and evidence", async ({
  page,
  request,
}) => {
  const seeded = await seedTimeFilterPopulation(request);
  // The native recovery journey above resolves its cached metadata seed.
  // Reuse the paging fixture, leaving its candidate decisions pending.
  const businessResponse = await request.post(
    `${BASE}/__harness__/seed-task-center-problem-page`,
  );
  expect(businessResponse.ok()).toBeTruthy();
  const business = (await businessResponse.json()) as {
    readonly taskId: string;
    readonly itemCount: number;
  };
  expect(business.itemCount).toBe(21);
  const source = "TaskCenter/PagedMetadata";
  await connect(page, ADMIN_TOKEN);
  const api = recordApiCalls(page);
  await openInventory(page);
  const views = page.getByRole("navigation", { name: "任务中心视图" });
  for (const [view, label] of [
    ["running", "进行中"],
    ["ended", "已结束"],
  ] as const) {
    await views.getByRole("button", { name: label, exact: true }).click();
    const baseline = await request.get(
      `${BASE}/api/operations/runs?view=${view}`,
      { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
    );
    const total = (await baseline.json()).total as number;
    await expectRunTotal(page, total);
    await page.getByLabel("开始日期").fill(seeded.targetDate);
    await page.getByLabel("结束日期").fill(seeded.targetDate);
    const params = await page.evaluate(() => {
      const from = (
        document.querySelector("#run-from-filter") as HTMLInputElement
      ).value;
      const start = new Date(`${from}T00:00:00`).toISOString();
      const end = new Date(`${from}T23:59:59.999`)
        .toISOString()
        .replace(".999Z", ".999999Z");
      return { start, end };
    });
    const actual = await request.get(
      `${BASE}/api/operations/runs?${new URLSearchParams({ view, from: params.start, to: params.end })}`,
      { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
    );
    await expectRunTotal(page, (await actual.json()).total);
    await page
      .getByRole("region", { name: "运行筛选" })
      .getByRole("button", { name: "清除", exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`view=${view}`));
    await expectRunTotal(page, total);
  }
  // Attention keeps the same visible date range and restores its problem-file
  // list after clearing it; the aggregate list has its own exact total.
  await views.getByRole("button", { name: "需要处理", exact: true }).click();
  await expect(page).toHaveURL(/view=attention/);
  await page.getByLabel("开始日期").fill(seeded.targetDate);
  await expect(page).toHaveURL(new RegExp(`from=${seeded.targetDate}`));
  await page
    .getByRole("region", { name: "运行筛选" })
    .getByRole("button", { name: "清除", exact: true })
    .click();
  await expect(page).toHaveURL(/view=attention/);
  await expect(page.getByRole("region", { name: "问题文件" })).toBeVisible();

  // A bookmark produced by the former metadata view keeps its exact problem
  // context while removed list limits disappear before the first read.
  const metadataRead = await request.get(
    `${BASE}/api/operations/problem-items?problem=metadata&limit=100`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(metadataRead.ok()).toBeTruthy();
  const metadataPage = (await metadataRead.json()) as {
    readonly items: readonly {
      readonly run: { readonly run_id: string };
      readonly item: { readonly item_id: string; readonly source_path: string };
    }[];
  };
  const metadataFile = metadataPage.items[0];
  expect(metadataFile).toBeDefined();
  if (metadataFile === undefined) {
    throw new Error("the metadata fixture was not returned");
  }
  const metadataName = metadataFile.item.source_path.split("/").at(-1) ?? "";
  expect(metadataName).not.toBe("");
  await page.goto(
    `/operations?${new URLSearchParams({ view: "metadata", source, q: source, status: "failed", problemType: "metadata" })}`,
  );
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await expect(page).not.toHaveURL(/source=|q=|status=/);
  await expect(page).toHaveURL(/view=metadata/);
  const inbox = page.getByRole("region", { name: "问题文件" });
  const file = inbox.getByRole("listitem").filter({ hasText: metadataName });
  await expect(file).toHaveCount(1);
  await file.getByRole("button").click();
  await expect(page).toHaveURL(new RegExp(`run=${metadataFile.run.run_id}`));
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "关闭详情" }).click();
  await expect(page).toHaveURL(/view=metadata/);
  await expect(inbox).toBeVisible();
  expect(api.filter((entry) => entry.method !== "GET")).toEqual([]);
});

test("inventory polling keeps the current list and selection readable while a read is pending", async ({
  page,
  request,
}) => {
  await seedTimeFilterPopulation(request);
  await connect(page);
  await openInventory(page);
  await expect(page.getByRole("table", { name: "运行清单" })).toBeVisible();
  await page.getByRole("table").getByRole("button").first().click();
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  const selectedRunId = new URL(page.url()).searchParams.get("run");
  await detail.getByRole("button", { name: "关闭详情" }).click();
  await expect(detail).toHaveCount(0);
  const context = page.url();
  const header = page.locator(".mf-operations-inventory > header");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const reading = new Promise<void>((resolve) => {
    started = resolve;
  });
  let reads = 0;
  await page.route(/\/api\/operations\/runs\?/, async (route) => {
    reads += 1;
    started();
    await gate;
    await route.continue();
  });
  // The existing five-second poll, reached without clicking any command.
  await reading;
  await expect(
    header.getByRole("button", { name: "刷新", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("table", { name: "运行清单" })).toBeVisible();
  await expect(detail).toHaveCount(0);
  await expect(page).toHaveURL(context);
  expect(reads).toBe(1);
  release();
  await expect(
    header.getByRole("button", { name: "刷新", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("table", { name: "运行清单" })).toBeVisible();
  await page.getByRole("table").getByRole("button").first().click();
  await expect(detail).toBeVisible();
  expect(new URL(page.url()).searchParams.get("run")).toBe(selectedRunId);
});

for (const status of [503, 403, 401]) {
  test(`inventory polling: a read failure ${status} replaces stale content safely`, async ({
    page,
  }) => {
    await connect(page);
    const api = recordApiCalls(page);
    await openInventory(page);
    await expect(page.getByRole("table")).toBeVisible();
    await page.route(/\/api\/operations\/runs\?/, (route) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code:
              status === 401
                ? "unauthorized"
                : status === 403
                  ? "forbidden"
                  : "service_unavailable",
          },
        }),
      }),
    );
    await expect(
      page
        .locator(".mf-operations-inventory > header")
        .getByRole("button", { name: "刷新", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole("table")).toHaveCount(0);
    if (status === 401)
      await expect(
        page.getByText("Not authorized", { exact: true }),
      ).toBeVisible();
    else if (status === 403)
      await expect(page.getByText("Forbidden", { exact: true })).toBeVisible();
    else
      await expect(
        page.getByText("Operations unavailable", { exact: true }),
      ).toBeVisible();
    expect(api.filter((entry) => entry.method !== "GET")).toEqual([]);
  });
}

test("a real Worker claim advances a queued Task without changing the total", async ({
  page,
  request,
}) => {
  const seeded = await request.post(`${BASE}/__harness__/seed-queued-task`);
  expect(seeded.ok()).toBeTruthy();
  const queued = (await seeded.json()) as { readonly taskId: string };
  expect(queued.taskId).toBeTruthy();
  await connect(page);
  await openInventory(page);
  const totalText = page.getByText(/第 1 页起共 \d+ 条/);
  const beforeTotal = await totalText.innerText();
  const pendingBefore = await page
    .getByRole("row")
    .filter({ hasText: "待处理" })
    .count();
  expect(pendingBefore).toBeGreaterThan(0);

  // Run the real resident Task engine over one queued Task.
  const linkage = await request.post(
    `${BASE}/__harness__/run-worker?taskId=${queued.taskId}`,
  );
  expect(linkage.ok()).toBeTruthy();
  const linked = await linkage.json();
  expect(linked.ran).toBe(true);
  expect(linked.linked).toBe(true);
  expect(linked.taskId).toBeTruthy();
  expect(linked.status).not.toBe("pending");
  expect(linked).not.toHaveProperty("jobId");

  // The next inventory poll rereads the same population: the claimed Task is the
  // same run (counted once), so the total is unchanged while exactly one run
  // leaves the queue and takes its machine stage.
  await page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/operations/runs" &&
      response.request().method() === "GET",
  );
  await expect(totalText).toHaveText(beforeTotal);
  await expect(page.getByRole("row").filter({ hasText: "待处理" })).toHaveCount(
    pendingBefore - 1,
  );

  // The exact durable Task read agrees with the center's processing state.
  const durable = await request.get(`${BASE}/api/tasks/${linked.taskId}`, {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  expect(durable.ok()).toBeTruthy();
  expect((await durable.json()).status).toBe(linked.status);

  // Slice46 RO-4: the center no longer renders the retired global Worker
  // block, so no readiness text appears even with a registered Worker.
  await expect(page.getByText(/Worker 就绪/)).toHaveCount(0);
  await expect(page.getByText(/常驻服务状态/)).toHaveCount(0);
});

test("PATCH-20261111-2 / PATCH-20261112-1 native recognition recovery keeps the same Task through summary and effect", async ({
  page,
  request,
}) => {
  await runNativeRecoveryJourney(page, request, "recognition", /选择识别类型/);
});

test("PATCH-20261111-2 native Metadata candidate recovery keeps the same Task through summary and effect", async ({
  page,
  request,
}) => {
  await runNativeRecoveryJourney(page, request, "metadata", /确认作品/);
});

test("PATCH-20261111-2 native Metadata correction searches explicitly before the same-Task summary", async ({
  page,
  request,
}) => {
  await runNativeRecoveryJourney(
    page,
    request,
    "metadata_correction",
    /修正作品搜索/,
  );
});

test("PATCH-20261120-3 native Classification recovery reconciles a late original admission", async ({
  page,
  request,
}) => {
  await runNativeRecoveryJourney(
    page,
    request,
    "classification",
    /选择分类目标/,
    { variant: "Late", confirmation: "late" },
  );
});

test("PATCH-20261120-3 native Classification recovery explicitly confirms a request that never arrived", async ({
  page,
  request,
}) => {
  await runNativeRecoveryJourney(
    page,
    request,
    "classification",
    /选择分类目标/,
    { variant: "Explicit", confirmation: "explicit" },
  );
});

test("PATCH-20261120-3 native Classification recovery admits one execution when the late original races an explicit confirmation", async ({
  page,
  request,
}) => {
  await runNativeRecoveryJourney(
    page,
    request,
    "classification",
    /选择分类目标/,
    { variant: "Race", confirmation: "race" },
  );
});

test("PATCH-20261111-2 native conflict recovery renames while preserving the existing target", async ({
  page,
  request,
}) => {
  await runNativeRecoveryJourney(page, request, "conflict", /处理目标冲突/);
});

test("PATCH-20261111-2 policy-permitted overwrite still needs exact same-page destructive consent", async ({
  page,
  request,
}) => {
  await runNativeRecoveryJourney(
    page,
    request,
    "conflict_overwrite",
    /处理目标冲突/,
  );
});

for (const kind of ["resource", "media"] as const) {
  test(`[Task63.2] ${kind} Files add and edit before the directory exists`, async ({
    page,
  }) => {
    const isResource = kind === "resource";
    const label = isResource ? "资源库" : "媒体库";
    const namespace = `${kind}-libraries`;
    const id = `offline-${kind}`;
    const addedName = `未挂载的${label}`;
    const editedName = `已修改的${label}`;
    const root = `missing-${crypto.randomUUID()}`;
    const storageId = isResource ? "source-storage" : "media-target";
    const headers = { Authorization: `Bearer ${ADMIN_TOKEN}` };
    const calls = recordApiCalls(page);
    const libraryApi = `/api/${namespace}/${id}`;
    const rootRead = (response: PlaywrightResponse) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === `${libraryApi}/files` &&
      !new URL(response.url()).searchParams.has("path");
    await page.goto(isResource ? "/resourcelib/files" : "/medialib/files");
    await submitSignIn(page, accountForToken(ADMIN_TOKEN));
    await page.getByRole("button", { name: `+ 添加${label}` }).click();
    const add = page.getByRole("dialog", { name: `添加${label}` });
    await add.getByLabel("名称 *").fill(addedName);
    await add.getByLabel(`${label} ID *`).fill(id);
    await add.getByRole("button", { name: "下一步" }).click();
    await add.getByLabel("Storage *").selectOption(storageId);
    await add.getByLabel(`${label}根路径 *`).fill(root);
    await add.getByRole("button", { name: "下一步" }).click();

    const added = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/${namespace}`,
    );
    await add.getByRole("button", { name: "保存", exact: true }).click();
    expect((await added).status()).toBe(200);
    await expect(add).toHaveCount(0);
    await expect(
      page.getByText(/未在 .+ 找到该目录|存储暂不可用，无法读取/),
    ).toBeVisible();

    // Restore the missing directory inside the harness's temporary Storage.
    const storage = await page.request.get(`/api/storages/${storageId}/edit`, {
      headers,
    });
    expect(storage.ok()).toBe(true);
    const storageRoot = (await storage.json()).storage.rootPath;
    const oldFolder = "old-root-only";
    mkdirSync(join(storageRoot, root, oldFolder), { recursive: true });
    await page.reload();

    const openEdit = async (name: string) => {
      await page.getByRole("button", { name: `${label}操作 ${name}` }).click();
      await page.getByRole("menuitem", { name: `编辑${label}` }).click();
      return page.getByRole("dialog", { name: `编辑${label}` });
    };
    const oldRow = page.getByRole("row", { name: `文件条目 ${oldFolder}` });
    if (!isResource) await expect(oldRow).toBeVisible();
    const edit = await openEdit(addedName);
    await expect(edit.getByLabel("名称 *")).toHaveValue(addedName);
    await edit.getByLabel("名称 *").fill(editedName);
    await edit.getByRole("button", { name: "下一步" }).click();
    const editedRoot = `edit-${root}`;
    await expect(edit.getByLabel(`${label}根路径 *`)).toHaveValue(root);
    await edit.getByLabel(`${label}根路径 *`).fill(editedRoot);
    await edit.getByRole("button", { name: "下一步" }).click();
    const edited = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname === libraryApi,
    );
    const readMissingRoot = isResource ? null : page.waitForResponse(rootRead);
    await edit.getByRole("button", { name: /保存/ }).click();
    expect((await edited).status()).toBe(200);
    await expect(edit).toHaveCount(0);

    const current = await page.request.get(`${libraryApi}/edit`, {
      headers,
    });
    expect(current.ok()).toBe(true);
    expect(
      (await current.json())[isResource ? "resourceLibrary" : "mediaLibrary"],
    ).toMatchObject({
      id,
      name: editedName,
      [isResource ? "storagePath" : "rootPath"]: editedRoot,
    });
    if (isResource) await page.reload();
    else {
      expect((await readMissingRoot)?.status()).toBe(404);
      await expect(oldRow).toHaveCount(0);
    }
    await expect(
      page.getByText(/未在 .+ 找到该目录|存储暂不可用，无法读取/),
    ).toBeVisible();
    if (isResource) return;

    const newFolder = "new-root-only";
    mkdirSync(join(storageRoot, editedRoot, newFolder, "inside-new-folder"), {
      recursive: true,
    });
    const retry = page.waitForResponse(rootRead);
    await page.getByRole("button", { name: "重试", exact: true }).click();
    expect((await retry).status()).toBe(200);
    await expect(oldRow).toHaveCount(0);
    const libraryWrites = () =>
      calls.filter(
        ({ method, path }) => method !== "GET" && path === libraryApi,
      );
    expect(libraryWrites()).toHaveLength(1);

    await page.getByRole("button", { name: newFolder, exact: true }).click();
    const nestedRow = page.getByRole("row", {
      name: "文件条目 inside-new-folder",
    });
    await expect(nestedRow).toBeVisible();
    const rename = await openEdit(editedName);
    const renamedName = "只改名的媒体库";
    await rename.getByLabel("名称 *").fill(renamedName);
    await rename.getByRole("button", { name: "下一步" }).click();
    await rename.getByRole("button", { name: "下一步" }).click();
    await rename.getByRole("button", { name: /保存/ }).click();
    await expect(rename).toHaveCount(0);
    await expect(
      page.getByRole("button", {
        name: `媒体库操作 ${renamedName}`,
      }),
    ).toBeVisible();
    await expect(page).toHaveURL(/[?&]path=new-root-only(?:&|$)/);
    await expect(nestedRow).toBeVisible();
    expect(libraryWrites()).toHaveLength(2);
  });
}

test("[Task63.2] a matching publication from another request does not confirm a lost library Save", async ({
  page,
  request,
}) => {
  await page.goto("/medialib/files?mediaLibraryId=movies");
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  await page.getByRole("button", { name: "媒体库操作 Movies" }).click();
  await page.getByRole("menuitem", { name: "编辑媒体库" }).click();
  const edit = page.getByRole("dialog", { name: "编辑媒体库" });
  const name = "另一请求发布的媒体库";
  await edit.getByLabel("名称 *").fill(name);
  await edit.getByRole("button", { name: "下一步" }).click();
  await edit.getByRole("button", { name: "下一步" }).click();

  let browserWrites = 0;
  await page.route(/\/api\/media-libraries\/movies$/, async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    browserWrites += 1;
    // The browser's write never reaches the API; a separate client publishes
    // the same intent through the existing API before the operator reads back.
    const other = await request.put("/api/media-libraries/movies", {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      data: route.request().postDataJSON(),
    });
    expect(other.status()).toBe(200);
    await route.abort("failed");
  });
  await edit.getByRole("button", { name: /保存/ }).click();
  await expect(edit.getByText("保存结果待核对")).toBeVisible();
  await edit.getByRole("button", { name: "重新读取" }).click();
  await expect(edit.getByText(/原请求结果仍未确认/)).toBeVisible();
  expect(browserWrites).toBe(1);
});

test("[Task63.2] new Files work takes the published snapshot while admitted work keeps its pin", async ({
  page,
  request,
}) => {
  const headers = { Authorization: `Bearer ${ADMIN_TOKEN}` };
  const restored = await request.post("/__harness__/restore-source-media");
  expect(restored.ok()).toBe(true);
  const worker = await request.post("/__harness__/register-manual-worker");
  expect(worker.ok()).toBe(true);
  await connect(page, ADMIN_TOKEN);

  const readTask = async (id: string) => {
    const response = await request.get(`/api/tasks/${id}`, { headers });
    expect(response.ok()).toBe(true);
    return (await response.json()) as {
      configuration_snapshot_id: string;
      configuration_snapshot_digest: string;
    };
  };
  const admit = async (filename: string) => {
    await openOrganizingSource(page);
    await page.getByRole("checkbox", { name: `选择 ${filename}` }).check();
    await page.getByRole("button", { name: "批量整理" }).click();
    await expect(page).toHaveURL(/organizeDiscovery=/);
    const id = new URL(page.url()).searchParams.get("organizeDiscovery");
    const response = await request.get(
      `/api/operations/organize/discoveries/${id}`,
      { headers },
    );
    expect(response.ok()).toBe(true);
    const { organizeTaskId } = await response.json();
    expect(organizeTaskId).toBeTruthy();
    await page
      .getByRole("dialog", { name: "整理所选文件" })
      .getByRole("button", { name: "关闭整理弹窗" })
      .click();
    return organizeTaskId as string;
  };

  const originalTask = await admit("Three.2003.mkv");
  const current = await request.get("/api/storages/source-storage/edit", {
    headers,
  });
  expect(current.ok()).toBe(true);
  const { active, storage } = await current.json();
  const pin = {
    configuration_snapshot_id: active.revisionId,
    configuration_snapshot_digest: active.digest,
  };
  expect(await readTask(originalTask)).toMatchObject(pin);

  const saved = await request.post("/api/storages", {
    headers,
    data: {
      storageId: "task63-pin-storage",
      name: "新快照测试存储",
      type: "local",
      rootPath: join(storage.rootPath, `missing-${crypto.randomUUID()}`),
      enabled: true,
      readOnly: false,
      options: {},
      expectedRevisionId: active.revisionId,
      expectedVersion: active.revisionSequence,
      expectedDigest: active.digest,
    },
  });
  expect(saved.status()).toBe(200);
  const next = (await saved.json()).active;
  expect(next.revisionId).not.toBe(active.revisionId);
  expect(await readTask(originalTask)).toMatchObject(pin);

  // Free the single organizing slot through the real Task cancellation API.
  const cancelled = await request.post(`/api/tasks/${originalTask}/cancel`, {
    headers,
  });
  expect(cancelled.ok()).toBe(true);
  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  const newTask = await admit("Two.2002.mkv");
  expect(newTask).not.toBe(originalTask);
  expect(await readTask(newTask)).toMatchObject({
    configuration_snapshot_id: next.revisionId,
    configuration_snapshot_digest: next.digest,
  });
  expect(await readTask(originalTask)).toMatchObject(pin);
  const finished = await request.post(`/api/tasks/${newTask}/cancel`, {
    headers,
  });
  expect(finished.ok()).toBe(true);
});

test("[PATCH-20261215-1] [Task63.3] Notifications saves and reads back a changed endpoint after a real signature test", async ({
  page,
  browser,
}) => {
  const api = recordApiCalls(page);
  await connect(page, ADMIN_TOKEN);
  const definitionsRead = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname ===
        "/api/operations/notifications/webhooks",
  );
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  const response = await definitionsRead;
  expect(response.status()).toBe(200);
  const document = (await response.json()) as {
    readonly supportedEvents: readonly string[];
    readonly items: readonly {
      readonly actions: { readonly edit: { readonly available: boolean } };
    }[];
  };
  expect(document.supportedEvents).toEqual([
    "task.completed",
    "task.failed",
    "task.cancelled",
    "schedule.emitted",
  ]);
  expect(document.items[0].actions.edit.available).toBe(true);
  await expect(
    page.getByRole("heading", { name: "通知", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("通知定义暂时不可用")).toHaveCount(0);
  await expect(page.getByText("operations-webhook").first()).toBeVisible();

  const sourceRow = page.locator("#notification-definition-operations-webhook");
  // The signed test is an explicit row action for the displayed definition;
  // it never moves into or substitutes the editable form.
  await sourceRow
    .getByRole("button", { name: "发送测试", exact: true })
    .click();
  const testCard = page.getByRole("dialog", {
    name: "发送测试 operations-webhook",
  });
  await testCard.getByRole("button", { name: "发送测试", exact: true }).click();
  await expect(page.getByText("测试发送成功。", { exact: true })).toBeVisible();
  expect(
    api.filter(
      (entry) =>
        entry.method === "POST" &&
        entry.path ===
          "/api/operations/notifications/webhooks/operations-webhook/test",
    ),
  ).toHaveLength(1);

  await sourceRow
    .getByRole("button", { name: "编辑定义", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "编辑 Webhook operations-webhook",
  });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "发送签名测试" }),
  ).toHaveCount(0);
  await dialog.locator("summary").filter({ hasText: "超时与重试" }).click();
  const address = dialog.getByLabel("HTTPS 接收地址");
  const originalEndpoint = await address.inputValue();
  const attempts = dialog.getByLabel("最大尝试次数");
  await expect(attempts).toBeVisible();
  await attempts.fill("7");

  const endpoint = "https://example.invalid/hooks/edited-after-test";
  await address.fill(endpoint);

  const publish = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "PUT" &&
      new URL(candidate.url()).pathname.startsWith(
        "/api/configuration/revisions/",
      ) &&
      new URL(candidate.url()).pathname.endsWith(
        "/objects/webhooks/operations-webhook",
      ),
  );
  await dialog.getByRole("button", { name: "保存" }).click();
  const published = await publish;
  expect(published.status()).toBe(200);
  expect(published.request().postDataJSON()).not.toHaveProperty(
    "testEvidenceId",
  );
  const active = await published.json();
  const read = await page.request.get(
    "/api/operations/notifications/webhooks/operations-webhook",
  );
  expect(await read.json()).toMatchObject({
    activeConfiguration: { revisionId: active.revisionId },
    webhook: { url: endpoint, maxAttempts: 7 },
  });
  // The settled save closes the card onto the same list, states one short
  // notice and marks the row the real read returned.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("已保存 Webhook「operations-webhook」。", { exact: true }),
  ).toBeVisible();
  expect(
    api.filter(
      (entry) =>
        entry.method === "POST" &&
        entry.path ===
          "/api/operations/notifications/webhooks/operations-webhook/test",
    ),
  ).toHaveLength(1);
  expect(
    api.filter(
      (entry) =>
        entry.method === "PUT" &&
        entry.path.endsWith("/objects/webhooks/operations-webhook"),
    ),
  ).toHaveLength(1);

  const card = page
    .locator(".mf-notification-list-card")
    .filter({ hasText: "operations-webhook" })
    .first();
  await card.locator("summary", { hasText: "诊断信息" }).click();
  await expect(card.getByText(/最大尝试 7 次/)).toBeVisible();

  // A read-only principal sees the same published definition but no edit
  // entry; the browser cannot render an action the backend did not offer.
  const viewerContext = await browser.newContext();
  const viewerPage = await viewerContext.newPage();
  try {
    await connect(viewerPage, TOKEN);
    await viewerPage
      .getByRole("link", { name: "Notifications", exact: true })
      .click();
    await expect(
      viewerPage.getByRole("heading", { name: "通知", exact: true }),
    ).toBeVisible();
    await expect(
      viewerPage.getByRole("button", { name: "编辑定义", exact: true }),
    ).toHaveCount(0);
    await expect(
      viewerPage.getByRole("button", { name: "编辑定义（不可用）" }),
    ).toBeVisible();
  } finally {
    await viewerContext.close();
  }
  // Later delivery fixtures pin the original shared receiver.
  await card.getByRole("button", { name: "编辑定义", exact: true }).click();
  const restoreDialog = page.getByRole("dialog", {
    name: "编辑 Webhook operations-webhook",
  });
  await restoreDialog.getByLabel("HTTPS 接收地址").fill(originalEndpoint);
  const restored = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "PUT" &&
      new URL(candidate.url()).pathname.endsWith(
        "/objects/webhooks/operations-webhook",
      ),
  );
  await restoreDialog
    .getByRole("button", { name: "保存", exact: true })
    .click();
  expect((await restored).status()).toBe(200);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("已保存 Webhook「operations-webhook」。", { exact: true }),
  ).toBeVisible();
  expect(api.filter((entry) => entry.path.startsWith("/api/jobs"))).toEqual([]);
});

test("[PATCH-20261215-1] [Task63.5] Notifications creates, edits and enables a Webhook without a signing key", async ({
  page,
}, testInfo) => {
  const api = recordApiCalls(page);
  const webhookId = "missing-signing-key-webhook";
  const signingEnv = "MEDIAFLOW_TASK63_UNSET_SIGNING_KEY";
  const readActive = async () => {
    const response = await page.request.get(
      "/api/operations/notifications/webhooks",
    );
    expect(response.ok()).toBe(true);
    return await response.json();
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await connect(page, ADMIN_TOKEN);
  await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  const before = await readActive();
  await page.getByRole("button", { name: "新建 Webhook" }).click();
  const dialog = page.getByRole("dialog", { name: "新建 Webhook" });
  await dialog.getByLabel("标识符").fill(webhookId);
  const url = "https://example.invalid/hooks/missing-signing-key";
  await dialog.getByLabel("HTTPS 接收地址").fill(url);
  await dialog.getByLabel("密钥环境变量").fill(signingEnv);
  await dialog.getByRole("checkbox").first().check();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText(`已新建 Webhook「${webhookId}」。`, { exact: true }),
  ).toBeVisible();
  const findWebhook = (data: Awaited<ReturnType<typeof readActive>>) =>
    data.items.find((item: { id: string }) => item.id === webhookId);
  const created = await readActive();
  expect(created.activeConfiguration).not.toEqual(before.activeConfiguration);
  expect(findWebhook(created)).toMatchObject({ enabled: true, url });

  await page
    .locator(`#notification-definition-${webhookId}`)
    .getByRole("button", { name: "查看定义", exact: true })
    .click();
  const detail = page.getByRole("dialog", { name: `Webhook ${webhookId}` });
  await expect(detail).toBeVisible();
  // The definition card has no direct toggle: enabling and disabling belong to
  // the list row's own confirmation (Task 65.3).
  await expect(
    detail.getByRole("button", { name: "启用定义", exact: true }),
  ).toHaveCount(0);
  await expect(
    detail.getByRole("button", { name: "停用定义", exact: true }),
  ).toHaveCount(0);
  const published = await readActive();
  expect(findWebhook(published)).toMatchObject({ enabled: true });
  await page.screenshot({
    path: testInfo.outputPath("missing-signing-key-enabled.png"),
  });

  await detail.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .locator(`#notification-definition-${webhookId}`)
    .getByRole("button", { name: "编辑定义", exact: true })
    .click();
  const edit = page.getByRole("dialog", { name: `编辑 Webhook ${webhookId}` });
  const editedUrl = url + "-edited";
  await edit.getByLabel("HTTPS 接收地址").fill(editedUrl);
  await edit.getByRole("switch", { name: "启用 Webhook" }).uncheck();
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText(`已保存 Webhook「${webhookId}」。`, { exact: true }),
  ).toBeVisible();
  const changed = await readActive();
  expect(changed.activeConfiguration).not.toEqual(
    published.activeConfiguration,
  );
  expect(findWebhook(changed)).toMatchObject({
    enabled: false,
    url: editedUrl,
  });

  expect(
    api.filter(
      ({ method, path }) => method === "POST" && path.endsWith("/test"),
    ),
  ).toHaveLength(0);
});

test("[PATCH-20261215-1] [Task63.3] the Notification editor verifies a lost apply response after reconnect without republishing", async ({
  page,
}) => {
  let publishRequests = 0;
  let reconcileReads = 0;
  let firstReconcileSeen: (() => void) | null = null;
  const firstReconcile = new Promise<void>((resolve) => {
    firstReconcileSeen = resolve;
  });
  await page.route(
    "**/api/configuration/revisions/*/objects/webhooks/operations-webhook",
    async (route) => {
      if (route.request().method() !== "PUT") {
        await route.continue();
        return;
      }
      publishRequests += 1;
      // The real Python server accepts and publishes the request; only the
      // browser response is lost.
      const published = await route.fetch();
      expect(published.status()).toBe(200);
      await route.abort("failed");
    },
  );
  await page.route("**/api/system/settings/reconcile?**", async (route) => {
    reconcileReads += 1;
    if (reconcileReads === 1) {
      firstReconcileSeen?.();
      firstReconcileSeen = null;
      await route.abort("failed");
      return;
    }
    await route.continue();
  });

  await connect(page, ADMIN_TOKEN);
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  await page
    .locator("#notification-definition-operations-webhook")
    .getByRole("button", { name: "编辑定义", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "编辑 Webhook operations-webhook",
  });
  await expect(dialog).toBeVisible();
  await dialog.locator("summary").filter({ hasText: "超时与重试" }).click();
  const attempts = dialog.getByLabel("最大尝试次数");
  await attempts.fill("8");
  await dialog.getByRole("button", { name: "保存" }).click();
  await firstReconcile;

  // The first read could not prove this request yet; the card keeps its input
  // locked and the reply is not guessed from the form. Only the request's own
  // retained identity is read again, and the sent write is never repeated.
  await expect(dialog.getByRole("button", { name: "保存" })).toBeDisabled();
  expect(publishRequests).toBe(1);
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 9_000 });
  await expect(
    page.getByText("已保存 Webhook「operations-webhook」。", { exact: true }),
  ).toBeVisible();
  expect(reconcileReads).toBeGreaterThanOrEqual(2);
  expect(publishRequests).toBe(1);
  const card = page
    .locator(".mf-notification-list-card")
    .filter({ hasText: "operations-webhook" })
    .first();
  await card.locator("summary", { hasText: "诊断信息" }).click();
  await expect(card.getByText(/最大尝试 8 次/)).toBeVisible();
});

test("[PATCH-20261215-1] [Task65.2] a lost creation receipt is reconciled by its own request inside the eight second window", async ({
  page,
}) => {
  const webhookId = "reload-webhook";
  let publishRequests = 0;
  let reconcileReads = 0;
  let firstReconcileSeen: (() => void) | null = null;
  const firstReconcile = new Promise<void>((resolve) => {
    firstReconcileSeen = resolve;
  });
  await page.route(
    "**/api/configuration/revisions/*/objects/webhooks",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      publishRequests += 1;
      // The real Python server publishes the definition; only the browser
      // response is lost.
      const published = await route.fetch();
      expect(published.status()).toBe(200);
      await route.abort("failed");
    },
  );
  await page.route("**/api/system/settings/reconcile?**", async (route) => {
    reconcileReads += 1;
    if (reconcileReads === 1) {
      firstReconcileSeen?.();
      firstReconcileSeen = null;
      await route.abort("failed");
      return;
    }
    await route.continue();
  });

  await connect(page, ADMIN_TOKEN);
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  await page.getByRole("button", { name: "新建 Webhook" }).click();
  await page.getByLabel("标识符").fill(webhookId);
  await page
    .getByLabel("HTTPS 接收地址")
    .fill("https://example.invalid/hooks/reload");
  await page.getByLabel("密钥环境变量").fill("MEDIAFLOW_WEBHOOK_SECRET");
  await page.getByRole("checkbox").first().check();
  await page.getByRole("button", { name: "保存" }).click();
  await firstReconcile;

  // The reply was lost. Only this request's own identity is read, and the card
  // keeps the input locked until that answer arrives; nothing is republished.
  await expect(page.getByRole("button", { name: "保存" })).toBeDisabled();
  expect(publishRequests).toBe(1);

  // The reconciled answer closes the card, shows the create short notice and
  // reads the real inventory; the created row is the definition the server
  // published, and a newly created definition is placed first.
  await expect(page).toHaveURL(/\/operations\/notifications$/, {
    timeout: 8_000,
  });
  await expect(
    page.getByText(`已新建 Webhook「${webhookId}」。`, { exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(`#notification-definition-${webhookId}`),
  ).toHaveClass(/mf-inventory-row-updated/);
  await expect(page.locator(".mf-notification-list-card").first()).toHaveId(
    `notification-definition-${webhookId}`,
  );
  expect(reconcileReads).toBeGreaterThanOrEqual(2);
  expect(publishRequests).toBe(1);

  // A reload of the list reads current state; it neither replays the write nor
  // restores the old receipt notice.
  await page.reload();
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  await expect(
    page.locator(`#notification-definition-${webhookId}`),
  ).toBeVisible();
  await expect(
    page.getByText(`已新建 Webhook「${webhookId}」。`, { exact: true }),
  ).toHaveCount(0);
  expect(publishRequests).toBe(1);
});

function webhookFormScrollTop(card: Locator) {
  return card
    .locator(".mf-notification-form-scroll")
    .evaluate((scroll) => scroll.scrollTop);
}

async function expectWebhookSaveConflict(card: Locator, scrollTop: number) {
  const feedback = card.getByRole("alert").filter({
    hasText: "配置已更新，未保存",
  });
  await expect(feedback).toHaveCSS("opacity", "1");
  await expect(feedback).toBeInViewport({ ratio: 1 });
  await expect(
    feedback.getByText("输入已保留。请先核对当前配置。", { exact: true }),
  ).toBeInViewport({ ratio: 1 });
  await expect(
    feedback.getByRole("button", { name: "关闭提示" }),
  ).toBeFocused();
  await expect(
    card.getByRole("button", { name: "重新读取", exact: true }),
  ).toBeInViewport({ ratio: 1 });
  await expect(
    card.getByRole("button", { name: "保存", exact: true }),
  ).toBeDisabled();
  const form = card.locator(".mf-notification-form-scroll");
  const [feedbackBox, formBox] = await Promise.all([
    feedback.boundingBox(),
    form.boundingBox(),
  ]);
  const topGap = feedbackBox!.y - formBox!.y;
  expect(topGap).toBeGreaterThanOrEqual(0);
  expect(topGap).toBeLessThan(24);
  expect(await webhookFormScrollTop(card)).toBe(scrollTop);
}

test("[PATCH-20261215-1] [Task63.3] recovers a concurrent Webhook creation conflict with the same identifier", async ({
  page,
  browser,
}, testInfo) => {
  const webhookId = "library-alerts";
  const recoveryId = "library-alerts-second";
  const originalEndpoint = "https://example.invalid/hooks/winner";
  const retainedEndpoint = "https://example.invalid/hooks/concurrent";
  const firstApi = recordApiCalls(page);
  const secondContext = await browser.newContext();
  try {
    await page.setViewportSize({ width: 1280, height: 380 });
    await openWebhooks(page);
    await page.getByRole("button", { name: "新建 Webhook" }).click();
    await expect(page).toHaveURL(/\/operations\/notifications$/);
    await page.getByLabel("标识符").fill(webhookId);
    await page.getByLabel("HTTPS 接收地址").fill(retainedEndpoint);
    await page.getByLabel("密钥环境变量").fill("MEDIAFLOW_WEBHOOK_SECRET");
    await page.getByRole("checkbox").first().check();
    await page.locator("summary").filter({ hasText: "超时与重试" }).click();
    await page.getByLabel("最大尝试次数").fill("7");
    const card = page.getByRole("dialog", { name: "新建 Webhook" });
    await card.getByLabel("最大重试间隔（秒）").scrollIntoViewIfNeeded();
    const scrollTop = await webhookFormScrollTop(card);
    expect(scrollTop).toBeGreaterThan(0);

    // Publish a Webhook from a second browser before saving the first form.
    const secondPage = await secondContext.newPage();
    const secondApi = recordApiCalls(secondPage);
    await connect(secondPage, ADMIN_TOKEN);
    await secondPage
      .getByRole("link", { name: "Notifications", exact: true })
      .click();
    await secondPage.getByRole("button", { name: "新建 Webhook" }).click();
    await secondPage.getByLabel("标识符").fill(webhookId);
    await secondPage.getByLabel("HTTPS 接收地址").fill(originalEndpoint);
    await secondPage
      .getByLabel("密钥环境变量")
      .fill("MEDIAFLOW_WEBHOOK_SECRET");
    await secondPage.getByRole("checkbox").first().check();
    const winner = secondPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/objects/webhooks"),
    );
    await secondPage.getByRole("button", { name: "保存", exact: true }).click();
    const winnerResponse = await winner;
    expect(winnerResponse.status()).toBe(200);
    await expect(secondPage.getByRole("dialog")).toHaveCount(0);
    await expect(
      secondPage.getByText(`已新建 Webhook「${webhookId}」。`, { exact: true }),
    ).toBeVisible();

    const refused = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /\/api\/configuration\/revisions\/[^/]+\/objects\/webhooks$/.test(
          new URL(response.url()).pathname,
        ),
    );
    await page.getByRole("button", { name: "保存", exact: true }).click();
    const refusal = await refused;
    expect(refusal.status()).toBe(409);
    expect(await refusal.json()).toMatchObject({
      error: { code: "configuration_version_conflict" },
    });
    expect(refusal.url()).toBe(winnerResponse.url());
    expect(refusal.request().postDataJSON().expectedVersion).toBe(
      winnerResponse.request().postDataJSON().expectedVersion,
    );
    await expectWebhookSaveConflict(card, scrollTop);
    await card.screenshot({ path: testInfo.outputPath("new-conflict.png") });

    // Only the winner published; the losing form keeps its own receiver.
    const refusedList = await page.request.get(
      "/api/operations/notifications/webhooks",
    );
    expect(refusedList.ok()).toBe(true);
    const winnerRevision = (await winnerResponse.json()).revisionId;
    const refusedState = (await refusedList.json()) as {
      readonly activeConfiguration: { readonly revisionId: string };
      readonly items: readonly { readonly id: string; readonly url: string }[];
    };
    expect(refusedState.activeConfiguration.revisionId).toBe(winnerRevision);
    expect(
      refusedState.items.filter((item) => item.id === webhookId),
    ).toMatchObject([{ id: webhookId, url: originalEndpoint }]);
    await expect(page.getByLabel("标识符")).toHaveValue(webhookId);
    await expect(page.getByLabel("HTTPS 接收地址")).toHaveValue(
      retainedEndpoint,
    );
    await expect(page.getByLabel("密钥环境变量")).toHaveValue(
      "MEDIAFLOW_WEBHOOK_SECRET",
    );
    await expect(page.getByLabel("最大尝试次数")).toHaveValue("7");
    await expect(page.getByText("✓ 已通过")).toHaveCount(0);
    // The explicit read is one bounded GET of the current Active and does not
    // write the definition or silently retest against a guessed baseline.
    const writesAfterConflict: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.pathname.startsWith("/api/") &&
        !["GET", "HEAD", "OPTIONS"].includes(request.method())
      ) {
        writesAfterConflict.push(`${request.method()} ${url.pathname}`);
      }
    });
    const refreshed = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname ===
          "/api/operations/notifications/webhooks",
    );
    await card
      .getByRole("button", { name: "重新读取", exact: true })
      .press("Enter");
    expect((await refreshed).status()).toBe(200);
    await expect(
      page.getByText("已核对当前配置", { exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await expect(card.getByRole("button", { name: "关闭提示" })).toHaveCount(0);
    expect(writesAfterConflict).toEqual([]);
    await expect(page.getByLabel("最大尝试次数")).toHaveValue("7");
    const idField = page.getByLabel("标识符");
    const duplicate = page.getByText("标识符已被占用。请更换标识符，再保存。", {
      exact: true,
    });
    await expect(duplicate).toBeVisible();
    await expect(idField).toHaveAttribute("aria-invalid", "true");
    const save = page.getByRole("button", { name: "保存", exact: true });
    await expect(save).toBeEnabled();
    await expect(idField).toBeFocused();
    expect(writesAfterConflict).toEqual([]);
    // Clicking Save sends the duplicate once; the backend refuses it and the
    // closable overlay takes focus on its × before returning to the ID field.
    const duplicateReply = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/objects/webhooks"),
    );
    await save.click();
    expect((await duplicateReply).status()).toBe(409);
    const duplicateAlert = card.getByRole("alert");
    await expect(duplicateAlert).toContainText("标识符已存在");
    const closeDuplicate = duplicateAlert.getByRole("button", {
      name: "关闭提示",
    });
    await expect(closeDuplicate).toBeFocused();
    await duplicate.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath("duplicate-webhook-identifier.png"),
    });
    await closeDuplicate.click();
    await expect(duplicateAlert).toHaveCount(0);
    await expect(idField).toBeFocused();
    await expect(idField).toBeInViewport({ ratio: 1 });
    await expect(save).toBeEnabled();
    await expect(page.getByLabel("HTTPS 接收地址")).toHaveValue(
      retainedEndpoint,
    );
    await expect(page.getByLabel("密钥环境变量")).toHaveValue(
      "MEDIAFLOW_WEBHOOK_SECRET",
    );
    await expect(page.getByRole("checkbox").first()).toBeChecked();
    await idField.fill(recoveryId);
    await expect(save).toBeEnabled();
    expect(writesAfterConflict).toHaveLength(1);
    expect(writesAfterConflict[0]).toMatch(/^POST .*\/objects\/webhooks$/);
    expect(
      firstApi.filter(
        (call) =>
          call.method === "POST" && call.path.endsWith("/objects/webhooks"),
      ),
    ).toHaveLength(2);

    const published = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /\/api\/configuration\/revisions\/[^/]+\/objects\/webhooks$/.test(
          new URL(response.url()).pathname,
        ),
    );
    await save.click();
    const recovered = await published;
    expect(recovered.status()).toBe(200);
    expect(recovered.request().postDataJSON()).toMatchObject({
      object: {
        id: recoveryId,
        url: retainedEndpoint,
        secretEnv: "MEDIAFLOW_WEBHOOK_SECRET",
        events: ["task.completed"],
        maxAttempts: 7,
      },
    });
    expect(writesAfterConflict).toHaveLength(2);
    expect(writesAfterConflict[1]).toMatch(/^POST .*\/objects\/webhooks$/);
    await expect(page).toHaveURL(/\/operations\/notifications$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByText(`已新建 Webhook「${recoveryId}」。`, { exact: true }),
    ).toBeVisible();
    await expect(
      page.locator(`#notification-definition-${recoveryId}`),
    ).toHaveCount(1);
    const publishedList = await page.request.get(
      "/api/operations/notifications/webhooks",
    );
    expect(publishedList.ok()).toBe(true);
    const after = (await publishedList.json()) as typeof refusedState;
    expect(after.activeConfiguration.revisionId).toBe(
      (await recovered.json()).revisionId,
    );
    expect(after.items.filter((item) => item.id === webhookId)).toMatchObject([
      { id: webhookId, url: originalEndpoint },
    ]);
    expect(after.items.filter((item) => item.id === recoveryId)).toMatchObject([
      { id: recoveryId, url: retainedEndpoint },
    ]);
    expect(
      [...firstApi, ...secondApi].filter(
        ({ method, path }) => method === "POST" && path.endsWith("/test"),
      ),
    ).toEqual([]);
  } finally {
    await secondContext.close();
  }
});

test("[Task65.3] a Webhook toggle with a withheld reply is confirmed by its own request", async ({
  page,
  request,
}) => {
  const target = "withheld-reply-webhook";
  await keepWebhookVisible(request, [target]);
  await publishWebhook(
    request,
    (await activeWebhooks(request)).activeConfiguration,
    target,
  );
  const api = recordApiCalls(page);
  let writes = 0;
  let releaseReply!: () => void;
  const heldReply = new Promise<void>((resolve) => {
    releaseReply = resolve;
  });
  const writePath = `**/api/configuration/revisions/*/objects/webhooks/${target}/enable`;
  // The real server applies the one write; only the browser reply is withheld
  // beyond the reconciliation window requirement.
  await page.route(writePath, async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    writes += 1;
    const applied = await route.fetch();
    expect(applied.status()).toBe(200);
    await heldReply;
    await route.abort("failed");
  });
  try {
    await openWebhooks(page);
    const row = webhookRow(page, target);
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "启用", exact: true }).click();
    const card = page.getByRole("dialog", { name: `启用定义 ${target}` });
    await card.getByRole("button", { name: "确认启用", exact: true }).click();
    // The retained request identity proves the applied write inside the
    // window, so the card leaves with the applied statement, not a timeout.
    await expect(
      page.getByText(`「${target}」已启用`, { exact: true }),
    ).toBeVisible({ timeout: 7_000 });
    await expect(card).toHaveCount(0);
    await expect(
      page.getByText("操作超时，请以实际页面为准", { exact: true }),
    ).toHaveCount(0);
    await expect(webhookRow(page, target)).toContainText("已启用");
    expect(writes).toBe(1);
    expect(
      api.filter(
        ({ method, path }) =>
          method === "GET" && path === "/api/system/settings/reconcile",
      ).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      api.filter(
        ({ method, path }) =>
          method !== "GET" &&
          path.endsWith(`/objects/webhooks/${target}/enable`),
      ),
    ).toHaveLength(1);
  } finally {
    // The route stays registered until this pending reply is aborted; an
    // early unroute would let the browser see a second, unanswered request.
    releaseReply();
    await page.waitForTimeout(50);
  }
});

test("[Task65.3] a withheld reply with a definite refusal is confirmed by its own receipt", async ({
  page,
  request,
}) => {
  const target = "withheld-refusal-webhook";
  const sibling = "withheld-refusal-sibling";
  await keepWebhookVisible(request, [target, sibling]);
  await publishWebhook(
    request,
    (await activeWebhooks(request)).activeConfiguration,
    target,
  );
  await publishWebhook(
    request,
    (await activeWebhooks(request)).activeConfiguration,
    sibling,
  );
  const api = recordApiCalls(page);
  let writes = 0;
  let releaseReply!: () => void;
  const heldReply = new Promise<void>((resolve) => {
    releaseReply = resolve;
  });
  const writePath = `**/api/configuration/revisions/*/objects/webhooks/${target}/enable`;
  await page.route(writePath, async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    writes += 1;
    const refused = await route.fetch();
    expect(refused.status()).toBe(409);
    await heldReply;
    await route.abort("failed");
  });
  try {
    await openWebhooks(page);
    const row = webhookRow(page, target);
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "启用", exact: true }).click();
    const card = page.getByRole("dialog", { name: `启用定义 ${target}` });
    // Another publication moves the Active after the card captured its
    // baseline but before the confirmation is sent.
    await publishWebhook(
      request,
      (await activeWebhooks(request)).activeConfiguration,
      "withheld-refusal-winner",
    );
    const winner = (await activeWebhooks(request)).activeConfiguration;
    await card.getByRole("button", { name: "确认启用", exact: true }).click();
    // The direct refusal never reaches the browser; its own retained receipt
    // states the same definite outcome and the card leaves.
    await expect(
      page.getByText("配置已被更新，本次未启用。请核对最新清单后重新选择。", {
        exact: true,
      }),
    ).toBeVisible({ timeout: 7_000 });
    await expect(card).toHaveCount(0);
    await expect(
      page.getByText("操作超时，请以实际页面为准", { exact: true }),
    ).toHaveCount(0);
    await expect(webhookRow(page, target)).toContainText("已停用");
    await expect(webhookRow(page, "withheld-refusal-winner")).toBeVisible();
    expect((await activeWebhooks(request)).activeConfiguration).toEqual(winner);
    expect(writes).toBe(1);
    expect(
      api.filter(
        ({ method, path }) =>
          method === "GET" && path === "/api/system/settings/reconcile",
      ).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      api.filter(
        ({ method, path }) =>
          method !== "GET" &&
          path.endsWith(`/objects/webhooks/${target}/enable`),
      ),
    ).toHaveLength(1);
  } finally {
    // The route stays registered until this pending reply is aborted; an
    // early unroute would let the browser see a second, unanswered request.
    releaseReply();
    await page.waitForTimeout(50);
  }
});

test("[Task65.3] an unconfirmed withheld reply times out and later visits only read", async ({
  page,
  request,
}) => {
  const target = "withheld-unknown-webhook";
  await keepWebhookVisible(request, [target]);
  await publishWebhook(
    request,
    (await activeWebhooks(request)).activeConfiguration,
    target,
  );
  const api = recordApiCalls(page);
  let writes = 0;
  let releaseReply!: () => void;
  const heldReply = new Promise<void>((resolve) => {
    releaseReply = resolve;
  });
  const writePath = `**/api/configuration/revisions/*/objects/webhooks/${target}/enable`;
  const reconcilePath = "**/api/system/settings/reconcile?**";
  await page.route(writePath, async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    writes += 1;
    const applied = await route.fetch();
    expect(applied.status()).toBe(200);
    await heldReply;
    await route.abort("failed");
  });
  // Nothing can prove this exact request during the window.
  await page.route(reconcilePath, (route) => route.abort("failed"));
  try {
    await openWebhooks(page);
    const row = webhookRow(page, target);
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "启用", exact: true }).click();
    const card = page.getByRole("dialog", { name: `启用定义 ${target}` });
    await card.getByRole("button", { name: "确认启用", exact: true }).click();
    await expect(
      page.getByText("操作超时，请以实际页面为准", { exact: true }),
    ).toBeVisible({ timeout: 10_000 });
    await expect(card).toHaveCount(0);
    expect(writes).toBe(1);
    const readsAtClose = api.filter(
      ({ method, path }) =>
        method === "GET" && path === "/api/system/settings/reconcile",
    ).length;
    expect(readsAtClose).toBeGreaterThanOrEqual(1);

    // A later visit only reads the current list; no old receipt is consulted
    // and the sent write is not replayed.
    await page.unroute(reconcilePath);
    await page.reload();
    await expect(webhookRow(page, target)).toContainText("已启用");
    // Reopening a fresh confirmation reads only the current row and sends
    // nothing until an explicit confirmation.
    await webhookRow(page, target)
      .getByRole("button", { name: "停用", exact: true })
      .click();
    const reopened = page.getByRole("dialog", {
      name: `停用定义 ${target}`,
    });
    await expect(reopened).toBeVisible();
    await reopened.getByRole("button", { name: "取消", exact: true }).click();
    await expect(reopened).toHaveCount(0);
    expect(
      api.filter(
        ({ method, path }) =>
          method === "GET" && path === "/api/system/settings/reconcile",
      ).length,
    ).toBe(readsAtClose);
    expect(writes).toBe(1);
    expect(
      api.filter(
        ({ method, path }) =>
          method !== "GET" &&
          path.endsWith(`/objects/webhooks/${target}/enable`),
      ),
    ).toHaveLength(1);
  } finally {
    // The route stays registered until this pending reply is aborted; an
    // early unroute would let the browser see a second, unanswered request.
    releaseReply();
    await page.waitForTimeout(50);
  }
});

test("[Task65.3] an in-app Back during the sent command keeps the card and its own result", async ({
  page,
  request,
}) => {
  const target = "back-during-command-webhook";
  await keepWebhookVisible(request, [target]);
  await publishWebhook(
    request,
    (await activeWebhooks(request)).activeConfiguration,
    target,
  );
  const api = recordApiCalls(page);
  let writes = 0;
  let releaseReply!: () => void;
  const heldReply = new Promise<void>((resolve) => {
    releaseReply = resolve;
  });
  const writePath = `**/api/configuration/revisions/*/objects/webhooks/${target}/enable`;
  // The real server applies the one write; its browser reply is withheld while
  // the operator presses an in-app Back.
  await page.route(writePath, async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    writes += 1;
    const applied = await route.fetch();
    expect(applied.status()).toBe(200);
    await heldReply;
    await route.abort("failed");
  });
  try {
    await openWebhooks(page);
    const row = webhookRow(page, target);
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "启用", exact: true }).click();
    const card = page.getByRole("dialog", { name: `启用定义 ${target}` });
    await expect(card).toBeVisible();
    await card.getByRole("button", { name: "确认启用", exact: true }).click();
    // The sent command holds this in-app Back: the list and its card stay, so
    // the one write is still reconciled and reported where it was submitted.
    await page.goBack();
    await page.waitForTimeout(300);
    expect(new URL(page.url()).pathname).toBe("/operations/notifications");
    await expect(card).toBeVisible();
    await expect(
      page.getByText("操作超时，请以实际页面为准", { exact: true }),
    ).toHaveCount(0);
    // The retained request identity proves the applied write; the card leaves
    // with the applied statement and the list is read back.
    await expect(
      page.getByText(`「${target}」已启用`, { exact: true }),
    ).toBeVisible({ timeout: 7_000 });
    await expect(card).toHaveCount(0);
    await expect(webhookRow(page, target)).toContainText("已启用");
    await expect(
      webhookRow(page, target).getByRole("button", {
        name: "停用",
        exact: true,
      }),
    ).toBeFocused();
    expect(writes).toBe(1);
    expect(
      api.filter(
        ({ method, path }) =>
          method !== "GET" &&
          path.endsWith(`/objects/webhooks/${target}/enable`),
      ),
    ).toHaveLength(1);

    // Once the card has settled, Back is an ordinary navigation again.
    await page.goBack();
    await expect(page).toHaveURL(/^(?!.*\/operations\/notifications$).*$/);
  } finally {
    releaseReply();
    await page.waitForTimeout(50);
  }
});

test("[PATCH-20261215-1] [Task65.3] a confirmed toggle keeps its known success when the inventory read fails", async ({
  page,
  request,
}) => {
  const target = "readback-failed-webhook";
  await keepWebhookVisible(request, [target]);
  await publishWebhook(
    request,
    (await activeWebhooks(request)).activeConfiguration,
    target,
  );
  const api = recordApiCalls(page);
  await openWebhooks(page);
  const row = webhookRow(page, target);
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "启用", exact: true }).click();
  const card = page.getByRole("dialog", { name: `启用定义 ${target}` });
  const readPattern = `**${WEBHOOK_LIST}`;
  await page.route(readPattern, (route) => route.abort("failed"));
  const accepted = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith(
        `/objects/webhooks/${target}/enable`,
      ),
  );
  try {
    await card.getByRole("button", { name: "确认启用", exact: true }).click();
    expect((await accepted).status()).toBe(200);
    // The known success is stated; the unreadable list stays marked as the
    // previous read and only offers the read-only manual retry.
    await expect(
      page.getByText(`「${target}」已启用`, { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("清单读取失败", { exact: true })).toBeVisible();
    // The list this command changed cannot be placed by a failed read: its
    // previous rows are not presented as the current inventory.
    await expect(webhookRow(page, target)).toHaveCount(0);
    expect(
      api.filter(
        ({ method, path }) =>
          method === "GET" && path === "/api/system/settings/reconcile",
      ),
    ).toHaveLength(0);

    await page.unroute(readPattern);
    await page.getByRole("button", { name: "重新读取", exact: true }).click();
    await expect(webhookRow(page, target)).toContainText("已启用");
    await expect(page.getByText("清单读取失败", { exact: true })).toHaveCount(
      0,
    );
    expect(
      api.filter(
        ({ method, path }) =>
          method !== "GET" &&
          path.endsWith(`/objects/webhooks/${target}/enable`),
      ),
    ).toHaveLength(1);
  } finally {
    await page.unroute(readPattern);
  }
});

for (const { scheme, viewport } of [
  { scheme: "dark", viewport: { width: 390, height: 520 } },
  { scheme: "light", viewport: { width: 390, height: 520 } },
  { scheme: "light", viewport: { width: 1280, height: 380 } },
] as const) {
  test(`[PATCH-20261215-1] [Task63.3] two editors keep the losing input until an explicit save against the winner (${scheme} ${viewport.width}×${viewport.height})`, async ({
    page,
    browser,
  }, testInfo) => {
    const secondContext = await browser.newContext();
    try {
      const secondPage = await secondContext.newPage();
      const openEditor = async (tab: Page) => {
        await tab
          .locator("#notification-definition-operations-webhook")
          .getByRole("button", { name: "编辑定义", exact: true })
          .click();
        return tab.getByRole("dialog", {
          name: "编辑 Webhook operations-webhook",
        });
      };
      const submitEditor = async (tab: Page, card: Locator) => {
        const response = tab.waitForResponse(
          (candidate) =>
            candidate.request().method() === "PUT" &&
            new URL(candidate.url()).pathname.endsWith(
              "/objects/webhooks/operations-webhook",
            ),
        );
        await card.getByRole("button", { name: "保存", exact: true }).click();
        return await response;
      };
      if (viewport.height === 380) {
        await page.emulateMedia({ reducedMotion: "reduce" });
      }
      await connect(page, ADMIN_TOKEN);
      await page.goto("/configuration");
      await page.getByRole("button", { name: "外观设置", exact: true }).click();
      await page
        .getByRole("radio", {
          name: scheme === "dark" ? /影院深色/ : /通透浅色/,
        })
        .check();
      await expect(page.locator("html")).toHaveAttribute(
        "data-appearance-scheme",
        scheme,
      );
      await page.setViewportSize(viewport);
      await connect(secondPage, ADMIN_TOKEN);
      await enterWebhooks(page);
      await enterWebhooks(secondPage);
      const api = recordApiCalls(page);
      const editor = await openEditor(page);
      const secondEditor = await openEditor(secondPage);
      for (const card of [editor, secondEditor]) {
        await card.locator("summary").filter({ hasText: "超时与重试" }).click();
      }
      const attempts = editor.getByLabel("最大尝试次数");
      const baselineAttempts = Number(await attempts.inputValue());
      const localAttempts = baselineAttempts === 6 ? 7 : 6;
      const remoteAttempts = baselineAttempts === 9 ? 10 : 9;
      await attempts.fill(String(localAttempts));
      await secondEditor
        .getByLabel("最大尝试次数")
        .fill(String(remoteAttempts));
      const winner = await submitEditor(secondPage, secondEditor);
      expect(winner.status()).toBe(200);
      await editor.getByLabel("最大重试间隔（秒）").scrollIntoViewIfNeeded();
      const scrollTop = await webhookFormScrollTop(editor);
      expect(scrollTop).toBeGreaterThan(0);
      const rejected = await submitEditor(page, editor);
      expect(rejected.status()).toBe(409);
      expect(rejected.url()).toBe(winner.url());
      expect(rejected.request().postDataJSON().expectedVersion).toBe(
        winner.request().postDataJSON().expectedVersion,
      );
      await expectWebhookSaveConflict(editor, scrollTop);
      await expect(attempts).toHaveValue(String(localAttempts));
      await editor.screenshot({
        path: testInfo.outputPath("edit-conflict.png"),
      });
      const close = editor.getByRole("button", { name: "关闭提示" });
      const check = editor.getByRole("button", {
        name: "重新读取",
        exact: true,
      });
      const save = editor.getByRole("button", { name: "保存", exact: true });
      await close.press("Enter");
      await expect(close).toHaveCount(0);
      await expect(check).toBeFocused();
      await expect(save).toBeDisabled();
      expect(await webhookFormScrollTop(editor)).toBe(scrollTop);
      // The explicit check reads the current definition once and never writes.
      // The winner changed this same definition, so the card keeps the input and
      // states that it must be closed and reopened from the inventory instead of
      // silently saving over the newer values.
      const beforeCheck = api.length;
      const readCurrent = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname ===
            `${WEBHOOK_LIST}/operations-webhook`,
      );
      await check.press("Enter");
      expect((await readCurrent).status()).toBe(200);
      await expect(
        editor.getByText(/当前定义已被修改，本次输入不会覆盖新配置/),
      ).toBeInViewport({ ratio: 1 });
      await expect(save).toBeDisabled();
      await expect(attempts).toHaveValue(String(localAttempts));
      expect(await webhookFormScrollTop(editor)).toBe(scrollTop);
      expect(
        api.slice(beforeCheck).filter(({ method }) => method !== "GET"),
      ).toEqual([]);
      await editor.screenshot({
        path: testInfo.outputPath("edit-conflict-checked.png"),
        animations: "disabled",
      });
      expect(api.filter(({ method }) => method === "PUT")).toHaveLength(1);
      await editor.getByRole("button", { name: "取消", exact: true }).click();
      await page
        .getByRole("button", { name: "放弃并关闭", exact: true })
        .click();
      await expect(page.getByRole("dialog")).toHaveCount(0);

      // Reopened from the inventory, the same operator can apply the reviewed
      // value against the winner's Active with exactly one more explicit save.
      const reopened = await openEditor(page);
      await reopened
        .locator("summary")
        .filter({ hasText: "超时与重试" })
        .click();
      const reopenedAttempts = reopened.getByLabel("最大尝试次数");
      await expect(reopenedAttempts).toHaveValue(String(remoteAttempts));
      await reopenedAttempts.fill(String(localAttempts));
      const saved = await submitEditor(page, reopened);
      expect(saved.status()).toBe(200);
      const winningRevision = await winner.json();
      expect(new URL(saved.url()).pathname).toContain(
        `/revisions/${winningRevision.revisionId}/`,
      );
      expect(saved.request().postDataJSON().expectedVersion).toBe(
        winningRevision.version,
      );
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(
        page.getByText("已保存 Webhook「operations-webhook」。", {
          exact: true,
        }),
      ).toBeVisible();
      const read = await page.request.get(
        "/api/operations/notifications/webhooks/operations-webhook",
      );
      expect(read.ok()).toBe(true);
      expect(await read.json()).toMatchObject({
        activeConfiguration: { revisionId: (await saved.json()).revisionId },
        webhook: { maxAttempts: localAttempts },
      });
      expect(
        api.filter(
          ({ method, path }) => method === "POST" && path.endsWith("/test"),
        ),
      ).toHaveLength(0);
    } finally {
      await secondContext.close();
    }
  });
}

for (const [mode, duplicate] of [
  ["edit", false],
  ["new", false],
  ["copy", false],
  ["copy", true],
] as const) {
  test(`[PATCH-20261215-1] [Task65.2] keyboard checks then explicitly saves ${mode}${duplicate ? " with a concurrently taken ID" : " after an unrelated publication"}`, async ({
    page,
    browser,
  }, testInfo) => {
    const source = "operations-webhook";
    const requestedId =
      mode === "edit"
        ? source
        : `review-${mode}-${duplicate ? "duplicate" : "kept"}`;
    const target = duplicate ? `${requestedId}-corrected` : requestedId;
    const otherId = duplicate ? requestedId : `review-other-${mode}`;
    const otherContext = await browser.newContext();
    try {
      await page.setViewportSize({ width: 390, height: 520 });
      await openWebhooks(page);
      const title =
        mode === "new"
          ? "新建 Webhook"
          : `${mode === "edit" ? "编辑" : "复制"} Webhook ${source}`;
      const card = page.getByRole("dialog", { name: title });
      if (mode === "new") {
        await openNewWebhook(page, requestedId);
      } else {
        await webhookRow(page, source)
          .getByRole("button", {
            name: mode === "edit" ? "编辑定义" : "复制",
            exact: true,
          })
          .click();
      }
      const id = card.getByLabel("标识符");
      if (mode === "copy") await id.fill(requestedId);
      await card.locator("summary").filter({ hasText: "超时与重试" }).click();
      const attempts = card.getByLabel("最大尝试次数");
      const kept = (await attempts.inputValue()) === "7" ? "8" : "7";
      await attempts.fill(kept);
      await card.getByLabel("最大重试间隔（秒）").scrollIntoViewIfNeeded();
      const scrollTop = await webhookFormScrollTop(card);
      expect(scrollTop).toBeGreaterThan(0);

      const otherPage = await otherContext.newPage();
      await openWebhooks(otherPage);
      const other = await openNewWebhook(otherPage, otherId);
      const published = otherPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname.endsWith("/objects/webhooks"),
      );
      await other.getByRole("button", { name: "保存", exact: true }).click();
      const otherResult = await published;
      expect(otherResult.status()).toBe(200);
      const checkedBaseline = (await otherResult.json()) as WebhookBaseline;
      await expect(webhookRow(otherPage, otherId)).toBeVisible();

      const calls = recordApiCalls(page);
      const suffix =
        mode === "new"
          ? "/objects/webhooks"
          : `/objects/webhooks/${source}${mode === "copy" ? "/copy" : ""}`;
      const saveResponse = () =>
        page.waitForResponse(
          (response) =>
            response.request().method() ===
              (mode === "edit" ? "PUT" : "POST") &&
            new URL(response.url()).pathname.endsWith(suffix),
        );
      const save = card.getByRole("button", { name: "保存", exact: true });
      const rejected = saveResponse();
      await save.click();
      expect((await rejected).status()).toBe(409);
      await expectWebhookSaveConflict(card, scrollTop);
      const beforeCheck = calls.length;
      const check = card.getByRole("button", {
        name: "重新读取",
        exact: true,
      });
      await check.press("Enter");
      const notice = page.getByText("已核对当前配置", { exact: true });
      await expect(notice).toBeInViewport({ ratio: 1 });
      const noticeBox = await notice.boundingBox();
      expect(noticeBox!.y).toBeGreaterThanOrEqual(70);
      expect(noticeBox!.y).toBeLessThan(120);
      expect(noticeBox!.x).toBeGreaterThan(page.viewportSize()!.width / 2);
      await expect(check).toHaveCount(0);
      await expect(card.getByRole("button", { name: "关闭提示" })).toHaveCount(
        0,
      );
      await expect(attempts).toHaveValue(kept);
      await expect(id).toHaveValue(requestedId);
      const checkCalls = calls.slice(beforeCheck);
      expect(checkCalls.map(({ method, path }) => [method, path])).toEqual([
        ["GET", mode === "new" ? WEBHOOK_LIST : `${WEBHOOK_LIST}/${source}`],
        ...(mode === "copy" ? [["GET", `${WEBHOOK_LIST}/${requestedId}`]] : []),
      ]);
      if (duplicate) {
        await expect(save).toBeEnabled();
        await expect(id).toBeFocused();
        await expect(id).toBeInViewport({ ratio: 1 });
        await expect(id).toHaveAttribute("aria-invalid", "true");
        await expect(
          card.getByText("此标识符已存在，请换一个。", { exact: true }),
        ).toBeInViewport({ ratio: 1 });
      } else {
        await expect(save).toBeFocused();
        await expect(save).toBeEnabled();
        expect(await webhookFormScrollTop(card)).toBe(scrollTop);
        await expect(attempts).toBeInViewport({ ratio: 1 });
      }
      await page.screenshot({
        path: testInfo.outputPath(
          `checked-${mode}${duplicate ? "-duplicate" : ""}.png`,
        ),
        animations: "disabled",
      });
      if (duplicate) {
        await id.fill(target);
        await expect(id).toHaveAttribute("aria-invalid", "false");
        await expect(save).toBeEnabled();
      }
      const retried = saveResponse();
      await save.press("Enter");
      const saved = await retried;
      expect(saved.status()).toBe(200);
      expect(new URL(saved.url()).pathname).toBe(
        `${webhookObjects(checkedBaseline)}${suffix.slice("/objects/webhooks".length)}`,
      );
      expect(saved.request().postDataJSON()).toMatchObject({
        expectedVersion: checkedBaseline.version,
        object: { id: target, maxAttempts: Number(kept) },
      });
      await expect(card).toHaveCount(0);
      await expect(notice).toHaveCount(0);
      await expect(webhookRow(page, target)).toBeVisible();
      await expect(
        page.getByText(
          mode === "edit"
            ? `已保存 Webhook「${target}」。`
            : mode === "new"
              ? `已新建 Webhook「${target}」。`
              : `已保存停用副本「${target}」。`,
          { exact: true },
        ),
      ).toBeInViewport();
      expect(
        calls.slice(beforeCheck).filter(({ method }) => method !== "GET"),
      ).toEqual([
        expect.objectContaining({
          method: mode === "edit" ? "PUT" : "POST",
          path: new URL(saved.url()).pathname,
        }),
      ]);
    } finally {
      await otherContext.close();
    }
  });
}

test("[PATCH-20261215-1] [Task63.3] recovers a concurrent Webhook creation conflict at Save", async ({
  page,
  browser,
}) => {
  const webhookId = "test-stage-conflict-webhook";
  const secondContext = await browser.newContext();
  try {
    // The refusal was reported on the narrow entry, so this journey proves the
    // in-card recovery at the same 390px width.
    await page.setViewportSize({ width: 390, height: 844 });
    await connect(page, ADMIN_TOKEN);
    await page.getByRole("button", { name: "Open menu" }).click();
    await page
      .getByRole("link", { name: "Notifications", exact: true })
      .click();
    await expect(page).toHaveURL(/\/operations\/notifications$/);
    await page.getByRole("button", { name: "新建 Webhook" }).click();
    await expect(page).toHaveURL(/\/operations\/notifications$/);
    await page.getByLabel("标识符").fill(webhookId);
    await page
      .getByLabel("HTTPS 接收地址")
      .fill("https://example.invalid/hooks/test-stage-conflict");
    await page.getByLabel("密钥环境变量").fill("MEDIAFLOW_WEBHOOK_SECRET");
    await page.getByRole("checkbox").first().check();
    await page.locator("summary").filter({ hasText: "超时与重试" }).click();
    await page.getByLabel("最大尝试次数").fill("6");

    // A second real browser session publishes ordinary log retention after the
    // create form and its Active baseline were read, but before Save. No
    // browser route substitutes the refusal.
    const secondPage = await secondContext.newPage();
    await connect(secondPage, ADMIN_TOKEN);
    await secondPage.goto("/configuration");
    await expect(
      secondPage.getByRole("heading", { name: "系统设置", exact: true }),
    ).toBeVisible();
    await secondPage
      .getByRole("navigation", { name: "设置分区" })
      .getByRole("button", { name: "常规设置", exact: true })
      .click();
    await secondPage.getByRole("button", { name: "日志", exact: true }).click();
    const retention = secondPage.getByLabel("日志保留天数");
    const current = Number(await retention.inputValue());
    await retention.fill(String(current < 3650 ? current + 1 : current - 1));
    await secondPage.getByRole("button", { name: "应用更改" }).click();
    await expect(
      secondPage.getByText("更改已应用", { exact: true }),
    ).toBeVisible();

    const save = page.getByRole("button", { name: "保存", exact: true });
    const refused = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/objects/webhooks"),
    );
    await save.click();
    const refusedResponse = await refused;
    expect(refusedResponse.status()).toBe(409);
    await expect(page.getByRole("alert")).toContainText("配置已更新，未保存");

    // The refusal created nothing and kept the whole form, including the
    // advanced fields. Only the explicit read may follow.
    const refusedList = await page.request.get(
      "/api/operations/notifications/webhooks",
    );
    expect(refusedList.ok()).toBe(true);
    const refusedItems = (
      (await refusedList.json()) as {
        readonly items: readonly { readonly id: string }[];
      }
    ).items;
    expect(refusedItems.map((item) => item.id)).not.toContain(webhookId);
    await expect(page.getByLabel("标识符")).toHaveValue(webhookId);
    await expect(page.getByLabel("HTTPS 接收地址")).toHaveValue(
      "https://example.invalid/hooks/test-stage-conflict",
    );
    await expect(page.getByLabel("密钥环境变量")).toHaveValue(
      "MEDIAFLOW_WEBHOOK_SECRET",
    );
    await expect(page.getByLabel("最大尝试次数")).toHaveValue("6");
    await expect(page.getByRole("checkbox").first()).toBeChecked();
    await expect(save).toBeDisabled();

    const writesAfterRefusal: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.pathname.startsWith("/api/") &&
        !["GET", "HEAD", "OPTIONS"].includes(request.method())
      ) {
        writesAfterRefusal.push(`${request.method()} ${url.pathname}`);
      }
    });
    const refreshed = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname ===
          "/api/operations/notifications/webhooks",
    );
    await page.getByRole("button", { name: "重新读取" }).first().click();
    const refreshedResponse = await refreshed;
    expect(refreshedResponse.status()).toBe(200);
    const refreshedPayload = (await refreshedResponse.json()) as {
      readonly activeConfiguration?: { readonly version?: number };
    };
    await expect(
      page.getByText("已核对当前配置", { exact: true }),
    ).toBeVisible();
    expect(writesAfterRefusal).toEqual([]);
    await expect(page.getByLabel("最大尝试次数")).toHaveValue("6");
    await expect(save).toBeEnabled();

    const published = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /\/api\/configuration\/revisions\/[^/]+\/objects\/webhooks$/.test(
          new URL(response.url()).pathname,
        ),
    );
    await save.click();
    const publishedResponse = await published;
    expect(publishedResponse.status()).toBe(200);
    expect(writesAfterRefusal).toHaveLength(1);
    expect(writesAfterRefusal[0]).toMatch(/^POST .*\/objects\/webhooks$/);
    const publishRequest = (await publishedResponse
      .request()
      .postDataJSON()) as {
      readonly expectedVersion?: number;
    };
    expect(publishRequest.expectedVersion).toBe(
      refreshedPayload.activeConfiguration?.version,
    );
    await expect(page).toHaveURL(/\/operations\/notifications$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByText(`已新建 Webhook「${webhookId}」。`, { exact: true }),
    ).toBeVisible();
    await expect(
      page.locator(".mf-notification-list-card").filter({ hasText: webhookId }),
    ).toHaveCount(1);
    const publishedList = await page.request.get(
      "/api/operations/notifications/webhooks",
    );
    expect(publishedList.ok()).toBe(true);
    const publishedItems = (
      (await publishedList.json()) as {
        readonly items: readonly { readonly id: string }[];
      }
    ).items;
    expect(publishedItems.filter((item) => item.id === webhookId)).toHaveLength(
      1,
    );
  } finally {
    await secondContext.close();
  }
});

test("[PATCH-20261215-1] a settled Task publishes one outbox delivery the delivery pages read", async ({
  page,
  request,
}) => {
  // B47.4-01: the producer writes a structured event identity
  // (`task:<taskId>:<status>`), so the delivery list/detail must accept the
  // real value instead of only a colon-free token. This journey runs the real
  // resident Task engine over the remaining definition-pinned Task: its
  // terminal commit is the durable boundary that publishes the outbox row.
  const api = recordApiCalls(page);
  // Leave the fixture's own definition-bound Task queued for this journey;
  // the real resident Task engine claims and completes it through its
  // definition pin, and that terminal commit publishes the outbox row.
  const worker = await request.post(`${BASE}/__harness__/run-worker`);
  expect(worker.ok()).toBeTruthy();
  const settled = (await worker.json()) as {
    readonly ran: boolean;
    readonly taskId: string;
    readonly status: string;
  };
  expect(settled.ran).toBe(true);
  expect(settled.status).toBe("completed");
  const eventId = `task:${settled.taskId}:completed`;

  const readDeliveries = async () => {
    const response = await request.get(`${BASE}/api/notifications?limit=100`, {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    expect(response.ok()).toBeTruthy();
    return (await response.json()) as {
      readonly items: readonly {
        readonly deliveryId: string;
        readonly webhookId: string;
        readonly eventId: string;
        readonly eventType: string;
        readonly status: string;
      }[];
    };
  };
  const published = (await readDeliveries()).items.filter(
    (item) => item.eventId === eventId,
  );
  // One event creates one delivery per subscribed Webhook.  The original
  // operations Webhook is always present; an earlier Notification journey may
  // have published a second enabled subscription in the shared fixture.
  const webhookIds = published.map((item) => item.webhookId);
  expect(new Set(webhookIds).size).toBe(webhookIds.length);
  expect(webhookIds).toContain("operations-webhook");
  const delivery = published.find(
    (item) => item.webhookId === "operations-webhook",
  );
  if (delivery === undefined) {
    throw new Error("the settled Task has no operations-Webhook delivery");
  }
  expect(delivery).toMatchObject({
    webhookId: "operations-webhook",
    eventType: "task.completed",
    status: "pending",
  });
  const taskBefore = (await (
    await request.get(`${BASE}/api/tasks/${settled.taskId}`, {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    })
  ).json()) as {
    readonly status: string;
    readonly completed_at: string | null;
    readonly items: readonly unknown[];
  };
  expect(taskBefore.status).toBe("completed");

  await connect(page, ADMIN_TOKEN);
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  const listRead = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === "/api/notifications",
  );
  await page.getByRole("link", { name: "投递记录", exact: true }).click();
  expect((await listRead).status()).toBe(200);
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
  await expect(
    page.getByRole("region", { name: "投递记录", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("通知投递记录暂时不可用")).toHaveCount(0);
  // The technical event identity stays available on the same row's
  // diagnostics while the detail card carries the durable delivery state.
  const deliveryRow = page.locator(
    `#notification-delivery-${delivery.deliveryId}`,
  );
  await deliveryRow.locator("summary", { hasText: "诊断信息" }).click();
  await expect(
    deliveryRow.getByText(`task.completed（${eventId}）`, {
      exact: true,
    }),
  ).toBeVisible();
  await deliveryRow
    .getByRole("button", { name: "查看投递", exact: true })
    .click();
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
  const deliveryDialog = page.getByRole("dialog", {
    name: `投递 ${delivery.deliveryId}`,
  });
  await expect(deliveryDialog).toBeVisible();
  await expect(deliveryDialog.getByText("待投递").first()).toBeVisible();

  // Opening this delivery read its exact detail once and was side-effect free:
  // the outbox keeps its one row for the original outcome and the settled Task
  // is never re-run. Retired detail URLs and refresh controls do not return.
  expect(
    api.filter(
      (entry) =>
        entry.method === "GET" &&
        entry.path ===
          `/api/operations/notifications/deliveries/${delivery.deliveryId}`,
    ).length,
  ).toBeGreaterThanOrEqual(1);
  await expect(
    deliveryDialog.getByRole("button", { name: "读取最新投递", exact: true }),
  ).toHaveCount(0);
  await deliveryDialog
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const retained = (await readDeliveries()).items.filter(
    (item) => item.eventId === eventId,
  );
  expect(retained).toHaveLength(published.length);
  expect(new Set(retained.map((item) => item.deliveryId))).toEqual(
    new Set(published.map((item) => item.deliveryId)),
  );
  const taskAfter = (await (
    await request.get(`${BASE}/api/tasks/${settled.taskId}`, {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    })
  ).json()) as {
    readonly status: string;
    readonly completed_at: string | null;
    readonly items: readonly unknown[];
  };
  expect(taskAfter.status).toBe("completed");
  expect(taskAfter.completed_at).toBe(taskBefore.completed_at);
  expect(taskAfter.items).toEqual(taskBefore.items);
  expect(api.filter((entry) => entry.path.startsWith("/api/jobs"))).toEqual([]);
});

test("Task52.2 the task center handoff waits on the real inventory read without blocking the shell", async ({
  page,
}) => {
  await connect(page);
  const api = recordApiCalls(page);

  // Slow only the page's own run-inventory read so the real waiting state is
  // observable on this real Python API boundary. The interception count at
  // the end proves the injection really applied to the landing's read; the
  // handler is kept registered until the delayed response lands, so the page
  // really waits through its own read instead of being released early.
  let intercepted = 0;
  await page.route(/\/api\/operations\/runs\?/, async (route) => {
    intercepted += 1;
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 2_400));
    await route.fulfill({ response });
  });

  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  await expect(page).toHaveURL(/\/operations$/);
  await expect(
    page.getByRole("heading", { name: "任务中心", exact: true }),
  ).toBeVisible();
  // Navigation and the page chrome are usable immediately: only the list
  // region waits, and it waits with one stable, explicit state.
  await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
  await expect(page.getByRole("region", { name: "运行筛选" })).toBeVisible();
  await expect(page.getByText("正在加载运行清单")).toBeVisible();

  await expect(page.getByRole("table", { name: "运行清单" })).toBeVisible();
  await page.unroute(/\/api\/operations\/runs\?/);
  await expect(page.getByText("正在加载运行清单")).toHaveCount(0);
  await expect(page.locator("[data-main-page='operations']")).toHaveCount(1);
  expect(
    api.every((call) => call.method === "GET" || call.method === "HEAD"),
  ).toBe(true);
  expect(intercepted).toBeGreaterThan(0);
});

test("PATCH-20261113-3 initial manual preparation remains reachable in place from Task Center", async ({
  page,
  request,
}) => {
  // PATCH-20261109-1 AC-3: the Files page no longer keeps an organizing
  // record list, so the admitted Task Center detail must reopen the exact
  // preparation the operator left.  The real Files selection, resident
  // discovery Worker, exact confirmation and manual execution Worker are the
  // same supported fixtures the other Files journeys use.  This appended
  // sequential journey restores the deterministic synthetic sources and the
  // known earlier outputs first, so an earlier MOVE of the same movie can
  // never turn the reviewed target into an unrelated destination conflict.
  const api = recordApiCalls(page);
  const restored = await request.post(
    `${BASE}/__harness__/restore-source-media`,
  );
  expect(restored.ok()).toBeTruthy();
  await request.post(`${BASE}/__harness__/register-manual-worker`);
  await connect(page, ADMIN_TOKEN);
  await openOrganizingSource(page);

  await page.getByRole("checkbox", { name: "选择 Two.2002.mkv" }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const discoveryId = new URL(page.url()).searchParams.get("organizeDiscovery");
  expect(discoveryId).toBeTruthy();

  // Drive the real resident bounded-discovery Worker to its exact summary.
  // This is the durable preparation state the Task Center must reopen.
  for (let step = 0; step < 20; step += 1) {
    const advanced = await request.post(
      `${BASE}/__harness__/run-discovery-worker`,
    );
    const body = (await advanced.json()) as {
      readonly advanced: boolean;
      readonly previewId?: string | null;
    };
    if (body.advanced && body.previewId != null) break;
  }
  await expect(card.getByRole("region", { name: "本次整理概览" })).toBeVisible({
    timeout: 30_000,
  });
  // Deliberately leave the preparation unconfirmed.
  await expect(card.getByRole("button", { name: /整批复核/ })).toBeVisible();

  // The real API proves which organizing Task this exact preparation owns;
  // the browser journey below then finds that same Task through its normal
  // Task Center detail rather than through a guessed record.
  const discoveryResponse = await request.get(
    `${BASE}/api/operations/organize/discoveries/${discoveryId}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(discoveryResponse.ok()).toBeTruthy();
  const discovery = (await discoveryResponse.json()) as {
    readonly organizeTaskId?: string | null;
  };
  expect(discovery.organizeTaskId).toBeTruthy();
  const taskId = discovery.organizeTaskId as string;

  // Leave through the ordinary close action, then the Task Center entry.
  await card.getByRole("button", { name: "关闭整理弹窗" }).click();
  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "任务中心", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/operations$/);
  // The just-admitted Task is the newest run in the real inventory.
  await page
    .getByRole("table")
    .getByRole("row")
    .nth(1)
    .getByRole("button")
    .first()
    .click();
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("run")).toBe(taskId);

  // A reload and auth continuation keep the exact selected run and its
  // durable preparation entry; the browser carries no preparation memory.
  await page.reload();
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await expect(page).toHaveURL(new RegExp(`run=${taskId}`));
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  // Task 59.2 AC-04/AC-05: the durable waiting item and its still-continuable
  // Files preparation lead the first card; `running` is not an execution claim.
  await expect(detail.getByRole("heading", { name: "等待确认" })).toBeVisible();
  await expect(
    detail.getByText("点击右上角「继续整理」，核对 1 个文件的方案。"),
  ).toBeVisible();
  const waitingProgress = detail.getByRole("region", { name: "处理进度" });
  await expect(waitingProgress.getByText("0 / 1 个主文件")).toBeVisible();
  await expect(waitingProgress.getByRole("progressbar")).toHaveCount(0);
  await expect(
    detail.getByText("执行已受理，文件结果由后端独立记录。"),
  ).toHaveCount(0);
  const continueLink = detail.getByRole("link", { name: "继续整理" });
  await expect(continueLink).toBeVisible();
  const continueHref = await continueLink.getAttribute("href");
  expect(continueHref).toBeTruthy();

  // The continue link is the task center's own bounded address: exact Task +
  // closed marker, with no discovery/library identity in the browser URL.
  const continueUrl = new URL(continueHref as string, BASE);
  expect(continueUrl.pathname).toBe("/operations");
  expect(continueUrl.searchParams.get("run")).toBe(taskId);
  expect(continueUrl.searchParams.get("dialog")).toBe("organize");
  expect(continueUrl.searchParams.get("discoveryId")).toBeNull();
  expect(continueUrl.searchParams.get("resourceLibraryId")).toBeNull();

  // Task 59.2: the task-level actions live in the shared tab toolbar with the
  // export, in continue → cancel → export reading and keyboard order. The
  // still-unconfirmed task has no results yet, so export stays unavailable
  // with its own explanation.
  const toolbar = detail.getByRole("navigation", {
    name: "运行详情与操作记录",
  });
  const cancelButton = toolbar.getByRole("button", { name: "取消运行" });
  await expect(cancelButton).toBeVisible();
  const exportButton = toolbar.getByRole("button", { name: "导出结果 JSON" });
  await expect(exportButton).toBeDisabled();
  await expect(toolbar.getByText("此任务尚无可导出的结果记录。")).toBeVisible();
  expect(
    await toolbar.evaluate((nav) =>
      Array.from(nav.querySelectorAll("button, a")).map((element) =>
        (element.textContent ?? "").trim(),
      ),
    ),
  ).toEqual(["任务详情", "操作记录", "继续整理", "取消运行", "导出结果 JSON"]);

  const actions = toolbar.locator(".mf-run-tab-actions");
  const detailTab = toolbar.getByRole("button", { name: "任务详情" });
  const recordsTab = toolbar.getByRole("button", { name: "操作记录" });
  const originalViewport = page.viewportSize();
  const screenshot = async (name: string) => {
    await page.screenshot({
      path: `test-results/task59.2-toolbar-${name}.png`,
      fullPage: false,
    });
  };

  // Desktop: the two tabs stay left, the task actions and export share their
  // right-hand row.
  const detailTabBox = await detailTab.boundingBox();
  const continueBox = await continueLink.boundingBox();
  const cancelBox = await cancelButton.boundingBox();
  const exportBox = await exportButton.boundingBox();
  expect(detailTabBox).not.toBeNull();
  expect(continueBox).not.toBeNull();
  expect(cancelBox).not.toBeNull();
  expect(exportBox).not.toBeNull();
  expect(
    Math.abs((continueBox?.y ?? 0) - (detailTabBox?.y ?? 0)),
  ).toBeLessThanOrEqual(4);
  expect(continueBox?.x ?? 0).toBeLessThan(cancelBox?.x ?? 0);
  expect(cancelBox?.x ?? 0).toBeLessThan(exportBox?.x ?? 0);
  expect(continueBox?.x ?? 0).toBeGreaterThan(detailTabBox?.x ?? 0);
  await screenshot("desktop-detail");

  // 操作记录 reads the same toolbar on desktop.
  await recordsTab.click();
  await expect(recordsTab).toHaveAttribute("aria-current", "page");
  await expect(continueLink).toBeVisible();
  await expect(cancelButton).toBeVisible();
  await screenshot("desktop-records");

  for (const viewport of [
    { width: 390, height: 844, name: "390x844" },
    { width: 390, height: 520, name: "390x520" },
  ]) {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    const tabsBox = await detailTab.boundingBox();
    const groupBox = await actions.boundingBox();
    expect(tabsBox).not.toBeNull();
    expect(groupBox).not.toBeNull();
    // The whole group drops under the tabs instead of squeezing beside them.
    expect(groupBox?.y ?? 0).toBeGreaterThan(
      (tabsBox?.y ?? 0) + (tabsBox?.height ?? 0) - 1,
    );
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1,
      ),
    ).toBe(true);
    await screenshot(`${viewport.name}-records`);
    await detailTab.click();
    await expect(detailTab).toHaveAttribute("aria-current", "page");
    await expect(continueLink).toBeVisible();
    await screenshot(`${viewport.name}-detail`);
    await recordsTab.click();
  }
  if (originalViewport !== null) {
    await page.setViewportSize(originalViewport);
  }
  // Task 59.2: continue from 操作记录 with its real 运行日志 filter. Closing
  // the hosted card must return to this same Task, tab, filter and entry.
  await recordsTab.click();
  await expect(recordsTab).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveURL(/tab=records/);
  const recordsRegion = detail.getByRole("region", {
    name: "操作记录",
    exact: true,
  });
  await recordsRegion.getByLabel("类型筛选").selectOption("log");
  await expect(page).toHaveURL(/rkind=log/);

  // The list behind the detail stays mounted. Record its exact position so
  // opening the continuation can be checked as a stable background, not only
  // as a final pathname.
  const listTable = page.getByRole("table", { name: "运行清单" });
  const listBoxBefore = await listTable.boundingBox();
  const beforeNavigationPosts = api.filter(
    (entry) => entry.method === "POST",
  ).length;
  await continueLink.click();
  const reviewDialog = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(reviewDialog).toBeVisible({ timeout: 30_000 });
  await expect(
    reviewDialog.getByRole("heading", { name: /第 1 \/ 1 个/ }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(reviewDialog.getByText("Two.2002.mkv").first()).toBeVisible();
  // The in-place continuation keeps the Slice Base body: its current-file
  // header, the source-library fact and the "current plan" section, not the
  // Files overview layout.
  await expect(
    reviewDialog.getByText("当前文件", { exact: true }),
  ).toBeVisible();
  await expect(reviewDialog.getByText(/来源库：/)).toBeVisible();
  await expect(
    reviewDialog.getByRole("region", { name: "当前方案" }),
  ).toBeVisible();
  await expect(reviewDialog.getByText("整理方案", { exact: true })).toHaveCount(
    0,
  );
  await reviewDialog.getByRole("button", { name: /整批复核/ }).click();
  const originalBatch = reviewDialog.getByRole("region", {
    name: "整批复核",
  });
  await expect(
    originalBatch.getByRole("heading", { name: "整批复核" }),
  ).toBeVisible();
  await expect(originalBatch.getByText("等待明确确认")).toBeVisible();
  await expect(
    originalBatch.getByText("本次确认", { exact: true }),
  ).toBeVisible();
  await expect(
    originalBatch.getByText("未纳入", { exact: true }),
  ).toBeVisible();
  await expect(
    originalBatch.getByText("关联附件", { exact: true }),
  ).toBeVisible();
  await expect(
    reviewDialog.getByRole("region", { name: "来源与目标" }),
  ).toContainText("Two.2002.mkv");
  await reviewDialog.getByRole("button", { name: "返回逐项复核" }).click();
  await expect(
    reviewDialog.getByRole("heading", { name: /第 1 \/ 1 个/ }),
  ).toBeVisible();

  // The main path never leaves the task center: same route, exact Task and
  // no independent receiving-page content or intermediate frame.
  expect(new URL(page.url()).pathname).toBe("/operations");
  const opened = new URL(page.url());
  expect(opened.searchParams.get("run")).toBe(taskId);
  expect(opened.searchParams.get("dialog")).toBe("organize");
  expect(opened.searchParams.get("discoveryId")).toBeNull();
  await expect(page.getByText("逐文件整理准备")).toHaveCount(0);
  await expect(page.getByText("从资源库文件页开始整理")).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeAttached();
  await expect(listTable).toBeAttached();
  await expect(
    page.getByRole("heading", { name: "任务中心", exact: true }),
  ).toBeAttached();
  const listBoxOpen = await listTable.boundingBox();
  expect(listBoxBefore).not.toBeNull();
  expect(listBoxOpen).not.toBeNull();
  // The list keeps its exact reading column behind the card.
  expect(
    Math.abs((listBoxOpen?.x ?? 0) - (listBoxBefore?.x ?? 0)),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs((listBoxOpen?.width ?? 0) - (listBoxBefore?.width ?? 0)),
  ).toBeLessThanOrEqual(1);
  const preparationAddress = page.url();
  expect(api.filter((entry) => entry.method === "POST").length).toBe(
    beforeNavigationPosts,
  );

  // B-01: an unsaved per-file correction survives the existing five-second
  // Task-detail poll answering 503. The open card is not replaced by the
  // unavailable notice, and recovering the same read keeps the selection.
  await reviewDialog.getByText("修正识别或作品", { exact: true }).click();
  const recognition = reviewDialog.locator('select[aria-label^="识别类型 "]');
  await expect(recognition).toBeVisible({ timeout: 15_000 });
  await recognition.selectOption("B");
  await expect(recognition).toHaveValue("B");

  const overviewRoute = new RegExp(`/api/operations/runs/${taskId}$`);
  let failNextOverviewRead = false;
  let failedOverviewReads = 0;
  await page.route(overviewRoute, async (route) => {
    if (!failNextOverviewRead) {
      await route.continue();
      return;
    }
    failNextOverviewRead = false;
    failedOverviewReads += 1;
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "unavailable" } }),
    });
  });
  failNextOverviewRead = true;
  await expect(reviewDialog.getByText("任务详情暂时无法读取")).toBeVisible({
    timeout: 12_000,
  });
  expect(failedOverviewReads).toBe(1);
  await expect(reviewDialog).toBeVisible();
  await expect(recognition).toHaveValue("B");
  await expect(
    page.getByRole("dialog", { name: "无法继续这次整理" }),
  ).toHaveCount(0);
  // The background read produced no discard prompt, command or background
  // replacement; the list keeps its exact reading column behind the card.
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  const listBoxFailed = await listTable.boundingBox();
  expect(listBoxFailed).not.toBeNull();
  expect(
    Math.abs((listBoxFailed?.x ?? 0) - (listBoxBefore?.x ?? 0)),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs((listBoxFailed?.width ?? 0) - (listBoxBefore?.width ?? 0)),
  ).toBeLessThanOrEqual(1);
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeAttached();
  expect(api.filter((entry) => entry.method === "POST").length).toBe(
    beforeNavigationPosts,
  );

  // Recover only the failed read; the same mounted card and its selection
  // remain. The deliberate discard below is the operator's own choice, not a
  // side effect of the background failure.
  await reviewDialog.getByRole("button", { name: "重新读取任务" }).click();
  await expect(reviewDialog.getByText("任务详情暂时无法读取")).toHaveCount(0);
  await expect(recognition).toHaveValue("B");
  await page.unroute(overviewRoute);
  // The recovered background read rebuilt the detail body under the card, so
  // the original continue link was replaced by the same Task's new one.
  await expect(page).toHaveURL(new RegExp(`run=${taskId}`));
  expect(new URL(page.url()).searchParams.get("dialog")).toBe("organize");
  expect(new URL(page.url()).searchParams.get("tab")).toBe("records");
  expect(new URL(page.url()).searchParams.get("rkind")).toBe("log");
  await reviewDialog.getByRole("button", { name: "关闭整理弹窗" }).click();
  const discard = page.getByRole("alertdialog");
  await expect(discard.locator("p, .mf-modal-body")).toHaveCount(0);
  await discard.getByRole("button", { name: "放弃并关闭" }).click();
  await expect(discard).toHaveCount(0);
  await expect(reviewDialog).toHaveCount(0);
  // Closing restores the same Task, tab, filter, list column and the exact
  // continuation entry that opened the card, even though the recovered read
  // re-rendered that entry while the card was on top.
  await expect(page).toHaveURL(new RegExp(`run=${taskId}`));
  await expect
    .poll(() => new URL(page.url()).searchParams.get("dialog"))
    .toBeNull();
  expect(new URL(page.url()).searchParams.get("tab")).toBe("records");
  expect(new URL(page.url()).searchParams.get("rkind")).toBe("log");
  await expect(recordsTab).toHaveAttribute("aria-current", "page");
  await expect(recordsRegion.getByLabel("类型筛选")).toHaveValue("log");
  await expect(listTable).toBeAttached();
  const listBoxRecovered = await listTable.boundingBox();
  expect(listBoxRecovered).not.toBeNull();
  expect(
    Math.abs((listBoxRecovered?.x ?? 0) - (listBoxBefore?.x ?? 0)),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs((listBoxRecovered?.width ?? 0) - (listBoxBefore?.width ?? 0)),
  ).toBeLessThanOrEqual(1);
  const restoredContinue = detail.getByRole("link", { name: "继续整理" });
  await expect(restoredContinue).toBeFocused();
  expect(api.filter((entry) => entry.method === "POST").length).toBe(
    beforeNavigationPosts,
  );
  // The restored entry is keyboard-reachable in place and opens the same plan.
  await page.keyboard.press("Enter");
  await expect(reviewDialog).toBeVisible({ timeout: 30_000 });
  await expect(
    reviewDialog.getByRole("heading", { name: /第 1 \/ 1 个/ }),
  ).toBeVisible({ timeout: 30_000 });
  expect(api.filter((entry) => entry.method === "POST").length).toBe(
    beforeNavigationPosts,
  );

  // Task59.1: the same in-place continuation must read a lost per-file
  // analysis result back into the file the operator acted on. The real API
  // accepts the MOVE -> COPY correction and the real Worker publishes the
  // exact new plan; only this browser's copy of the analyze response is lost.
  const inPlaceFile = "Two.2002.mkv";
  const inPlaceFileState = async () =>
    (await (
      await request.get(
        `${BASE}/__harness__/manual-file-state?file=${inPlaceFile}`,
      )
    ).json()) as {
      readonly sourceExists: boolean;
      readonly destinationTargets: readonly string[];
    };
  const beforeInPlaceAnalysis = await inPlaceFileState();
  const analyzePosts = () =>
    api.filter(
      (entry) =>
        entry.method === "POST" &&
        /\/operations\/organize\/discoveries\/[^/]+\/analyze$/.test(entry.path),
    );
  expect(analyzePosts()).toHaveLength(0);

  await reviewDialog.getByText("修正识别或作品", { exact: true }).click();
  const inPlaceRecognition = reviewDialog.getByLabel(`识别类型 ${inPlaceFile}`);
  await expect(inPlaceRecognition).toBeVisible({ timeout: 15_000 });
  await inPlaceRecognition.selectOption({ label: "Copy fixture" });
  let lostAnalysisResponses = 0;
  await page.route(
    /\/api\/operations\/organize\/discoveries\/[^/]+\/analyze$/,
    async (route) => {
      if (lostAnalysisResponses > 0) {
        await route.continue();
        return;
      }
      lostAnalysisResponses += 1;
      // The production API really admits this analysis and the Worker will
      // publish its plan; the browser loses only this response.
      await route.fetch();
      await route.abort("failed");
    },
  );
  await reviewDialog.getByRole("button", { name: "保存并重新分析" }).click();
  const lockedAnalysis = reviewDialog.getByRole("button", {
    name: /正在核对分析结果|等待新的零变更方案/,
  });
  await expect(lockedAnalysis).toBeVisible({ timeout: 15_000 });
  await expect(lockedAnalysis).toBeDisabled();
  // The real accepted response was lost, so no second analysis may be sent
  // while the same preparation is being read back.
  expect(analyzePosts()).toHaveLength(1);
  expect(await inPlaceFileState()).toEqual(beforeInPlaceAnalysis);

  for (let step = 0; step < 20; step += 1) {
    const advanced = await request.post(
      `${BASE}/__harness__/run-discovery-worker?discoveryId=${encodeURIComponent(
        discoveryId as string,
      )}`,
    );
    expect(advanced.ok()).toBe(true);
    const body = (await advanced.json()) as {
      readonly advanced: boolean;
      readonly previewId?: string | null;
    };
    if (body.advanced && body.previewId != null) break;
    await page.waitForTimeout(1_700);
  }
  // The new plan ends the wait on this same file: the real COPY operation,
  // the real target and a usable inclusion control, with no Files overview
  // inside the task center and no navigation.
  await expect(
    reviewDialog.getByText(/已重新分析并读回当前方案：现在可以纳入本次整理/),
  ).toBeVisible({ timeout: 30_000 });
  await expect(reviewDialog.getByText("复制 · 来源保留").first()).toBeVisible();
  const inPlaceInclusion = reviewDialog.getByRole("checkbox", {
    name: `纳入 ${inPlaceFile}`,
  });
  await expect(inPlaceInclusion).toBeEnabled();
  await expect(inPlaceInclusion).toBeChecked();
  await expect(
    reviewDialog.getByRole("region", { name: "本次整理概览" }),
  ).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe("/operations");
  expect(new URL(page.url()).searchParams.get("run")).toBe(taskId);
  expect(analyzePosts()).toHaveLength(1);
  expect(await inPlaceFileState()).toEqual(beforeInPlaceAnalysis);

  // The original card still reviews the exact scope it is about to confirm.
  await reviewDialog.getByRole("button", { name: /整批复核/ }).click();
  const inPlaceBatch = reviewDialog.getByRole("region", {
    name: "来源与目标",
  });
  await expect(inPlaceBatch).toBeVisible();
  await expect(inPlaceBatch).toContainText(inPlaceFile);
  await expect(inPlaceBatch).toContainText("复制");
  await expect(inPlaceBatch).toContainText("来源文件保留");
  await expect(inPlaceBatch).toContainText("Two (2002)");
  expect(analyzePosts()).toHaveLength(1);
  expect(
    api.filter(
      (entry) =>
        entry.method === "POST" &&
        /\/previews\/[^/]+\/execute$/.test(entry.path),
    ),
  ).toEqual([]);
  expect(await inPlaceFileState()).toEqual(beforeInPlaceAnalysis);
  await reviewDialog.getByRole("button", { name: "返回逐项复核" }).click();
  await expect(
    reviewDialog.getByRole("heading", { name: /第 1 \/ 1 个/ }),
  ).toBeVisible();
  await page.unroute(
    /\/api\/operations\/organize\/discoveries\/[^/]+\/analyze$/,
  );
  // The one saved choice and its one analysis are the only submissions this
  // correction made; every later browse, reload and re-authentication must
  // add none.
  const afterInPlaceAnalysisPosts = api.filter(
    (entry) => entry.method === "POST",
  ).length;
  expect(afterInPlaceAnalysisPosts).toBe(beforeNavigationPosts + 2);

  // Open/settle frames at the acceptance viewports; the page must not overflow
  // horizontally at the narrow or short size.
  mkdirSync("test-results/PATCH-20261113-3", { recursive: true });
  await page.screenshot({
    path: "test-results/PATCH-20261113-3/host-1440.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(reviewDialog).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: "test-results/PATCH-20261113-3/host-390.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1280, height: 600 });
  await expect(reviewDialog).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: "test-results/PATCH-20261113-3/host-short.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 900 });

  // Escape closes only the topmost hosted card, returns to the same detail and
  // restores focus to the exact continue entry; reopening reads the same
  // durable preparation again.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "整理所选文件" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("dialog")).toBeNull();
  expect(new URL(page.url()).searchParams.get("run")).toBe(taskId);
  await expect(
    page
      .getByRole("dialog", { name: "运行详情" })
      .getByRole("link", { name: "继续整理" }),
  ).toBeFocused();
  // The 操作记录 acceptance above is complete; the remaining baseline journey
  // continues from the detail tab this fixture originally reviewed.
  await detailTab.click();
  await expect(detailTab).toHaveAttribute("aria-current", "page");
  await page
    .getByRole("dialog", { name: "运行详情" })
    .getByRole("link", { name: "继续整理" })
    .click();
  await expect(page.getByRole("dialog", { name: "整理所选文件" })).toBeVisible({
    timeout: 30_000,
  });
  expect(new URL(page.url()).searchParams.get("dialog")).toBe("organize");

  // Browser Back closes only the hosted card and Forward restores the same
  // exact Task/marker without leaving the task center or selecting another
  // Task.
  await page.goBack();
  await expect(page.getByRole("dialog", { name: "整理所选文件" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("run")).toBe(taskId);
  expect(new URL(page.url()).searchParams.get("dialog")).toBeNull();
  await page.goForward();
  await expect(page.getByRole("dialog", { name: "整理所选文件" })).toBeVisible({
    timeout: 30_000,
  });
  expect(new URL(page.url()).searchParams.get("run")).toBe(taskId);
  expect(new URL(page.url()).searchParams.get("dialog")).toBe("organize");

  // A real reload and re-authentication restore the same Task and live
  // preparation in place; the browser carries no preparation identity.
  await page.reload();
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await expect(page).toHaveURL(new RegExp(`run=${taskId}`));
  expect(new URL(page.url()).searchParams.get("dialog")).toBe("organize");
  await expect(page.getByRole("dialog", { name: "整理所选文件" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    page
      .getByRole("dialog", { name: "整理所选文件" })
      .getByRole("heading", { name: /第 1 \/ 1 个/ }),
  ).toBeVisible({ timeout: 30_000 });
  expect(new URL(page.url()).searchParams.get("discoveryId")).toBeNull();
  expect(api.filter((entry) => entry.method === "POST").length).toBe(
    afterInPlaceAnalysisPosts,
  );

  // Confirm that same review exactly once.  The proven admission clears the
  // hosted marker, selects the exact returned Task and refreshes its detail.
  const executePosts = () =>
    api.filter(
      (entry) =>
        entry.method === "POST" &&
        entry.path.match(/\/operations\/organize\/previews\/[^/]+\/execute$/),
    );
  const executeResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/api\/operations\/organize\/previews\/[^/]+\/execute$/.test(
        new URL(response.url()).pathname,
      ),
  );
  await page
    .getByRole("dialog", { name: "整理所选文件" })
    .getByRole("button", { name: /整批复核/ })
    .click();
  const confirm = page.getByRole("button", { name: "确认整理 1 项" });
  await expect(confirm).toBeEnabled();
  const executePath = /\/api\/operations\/organize\/previews\/[^/]+\/execute$/;
  let releaseExecute = () => {};
  let releaseDetail = () => {};
  const executeGate = new Promise<void>((resolve) => {
    releaseExecute = resolve;
  });
  const detailGate = new Promise<void>((resolve) => {
    releaseDetail = resolve;
  });
  await page.route(executePath, async (route) => {
    await executeGate;
    await route.continue();
  });
  await page.route(overviewRoute, async (route) => {
    await detailGate;
    await route.continue();
  });
  try {
    await confirm.click();
    await expect(reviewDialog.getByText("正在提交整理…")).toBeVisible();
    await expect(
      reviewDialog.getByRole("region", { name: "整批复核" }),
    ).toHaveCount(0);
    releaseExecute();
    expect((await executeResponse).ok()).toBeTruthy();
    await expect(page).toHaveURL(new RegExp(`run=${taskId}`));
    await expect(reviewDialog).toHaveCount(0);
    await expect(detail.getByText("正在加载运行详情")).toBeVisible();
    await expect(
      detail.getByRole("heading", { name: "等待确认", exact: true }),
    ).toHaveCount(0);
  } finally {
    releaseExecute();
    releaseDetail();
    await page.unroute(executePath);
    await page.unroute(overviewRoute);
  }
  await expect(
    page.getByRole("heading", { name: "任务中心", exact: true }),
  ).toBeVisible();
  await expect(detail).toBeVisible();
  expect(new URL(page.url()).searchParams.get("dialog")).toBeNull();
  expect(executePosts()).toHaveLength(1);

  // The real Worker completes the one admitted execution under that Task.
  const workerRun = await request.post(`${BASE}/__harness__/run-manual-worker`);
  expect(workerRun.ok()).toBeTruthy();
  expect(await workerRun.json()).toMatchObject({
    completed: true,
    taskId,
    status: "completed",
    itemCount: 1,
  });
  // The confirmed correction copies the file: the source stays and exactly
  // the reviewed target appears, so the new plan's operation is the one the
  // real Worker executed.
  const copiedInPlace = await inPlaceFileState();
  expect(copiedInPlace.sourceExists).toBe(true);
  expect(copiedInPlace.destinationTargets).toHaveLength(1);
  expect(copiedInPlace.destinationTargets[0]).toContain("Two (2002)");

  // The open detail polls the original Task and reads its completed flow.
  const completedDetail = page.getByRole("dialog", { name: "运行详情" });
  await expect(
    completedDetail.getByRole("heading", { name: "流程已完成", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  // PATCH-20261111-5: an ended Task detail no longer repeats a "文件整理准备"
  // heading, ending notice, empty action area or either old navigation entry.
  // The real flow, file result and history evidence remain the detail.
  await expect(
    completedDetail.getByRole("region", { name: "文件整理准备" }),
  ).toHaveCount(0);
  await expect(completedDetail.getByText("文件整理准备")).toHaveCount(0);
  await expect(
    completedDetail.getByText("本次整理已结束。如需再次整理，请从文件页发起。"),
  ).toHaveCount(0);
  await expect(
    completedDetail.getByRole("link", { name: "查看只读摘要" }),
  ).toHaveCount(0);
  await expect(
    completedDetail.getByRole("link", { name: "从文件页重新发起" }),
  ).toHaveCount(0);
  await expect(
    completedDetail.getByRole("link", { name: "继续整理" }),
  ).toHaveCount(0);
  await expect(page.getByRole("table", { name: "运行清单" })).toBeVisible();
  mkdirSync("test-results/PATCH-20261113-3", { recursive: true });
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.screenshot({
    path: "test-results/PATCH-20261113-3/ended-task-detail-1536.png",
    animations: "disabled",
  });

  // The old organizer address keeps the same Task and removes its marker.
  const endedReads: string[] = [];
  const recordEndedReads = (request: import("@playwright/test").Request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() === "GET" &&
      /\/organize\/(discoveries|intents|previews)\//.test(path)
    ) {
      endedReads.push(path);
    }
  };
  page.on("request", recordEndedReads);
  await page.goto(preparationAddress);
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/operations" &&
      url.searchParams.get("run") === taskId &&
      !url.searchParams.has("dialog"),
  );
  await expect(page.getByRole("dialog", { name: "整理所选文件" })).toHaveCount(
    0,
  );
  await expect(
    completedDetail.getByRole("button", { name: "操作记录" }),
  ).toHaveAttribute("aria-current", "page");
  await completedDetail.getByRole("button", { name: "任务详情" }).click();
  await expect(
    completedDetail.getByRole("heading", { name: "流程已完成", exact: true }),
  ).toBeVisible();
  await expect(
    completedDetail.getByRole("button", { name: /Two\.2002\.mkv/ }).first(),
  ).toBeVisible();
  expect(endedReads).toEqual([]);
  page.off("request", recordEndedReads);
  // Reopening and viewing the admitted result submitted nothing.
  expect(executePosts()).toHaveLength(1);
});

test("Task 59.6 hides Continue during Task Center preparation and recognition recovery", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const api = recordApiCalls(page);
  const restored = await request.post(
    `${BASE}/__harness__/restore-source-media`,
  );
  expect(restored.ok()).toBeTruthy();
  await request.post(`${BASE}/__harness__/register-manual-worker`);
  await connect(page, ADMIN_TOKEN);
  await openOrganizingSource(page);

  await page
    .getByRole("checkbox", { name: "选择 Task59Reopen.2049.mkv" })
    .check();
  await page.getByRole("button", { name: "批量整理" }).click();
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const discoveryId = new URL(page.url()).searchParams.get("organizeDiscovery");
  expect(discoveryId).toBeTruthy();

  // Leave the exact admitted preparation before any Worker pass.
  await expect(card.getByText(/已受理，等待后台处理|检查所选范围/)).toBeVisible(
    { timeout: 15_000 },
  );
  await card.getByRole("button", { name: "关闭整理弹窗" }).click();
  await expect(card).toHaveCount(0);

  const discoveryResponse = await request.get(
    `${BASE}/api/operations/organize/discoveries/${encodeURIComponent(
      discoveryId as string,
    )}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(discoveryResponse.ok()).toBeTruthy();
  const discovery = (await discoveryResponse.json()) as {
    readonly status: string;
    readonly organizeTaskId?: string | null;
  };
  expect(["queued", "running", "waiting_stability"]).toContain(
    discovery.status,
  );
  const taskId = discovery.organizeTaskId;
  expect(taskId).toBeTruthy();
  const organizePosts = () =>
    api.filter(
      (call) =>
        call.method !== "GET" &&
        (call.path.includes("/operations/organize/") ||
          call.path.endsWith("/files/discoveries")),
    );
  const postsBeforeReopen = organizePosts();
  expect(postsBeforeReopen).toHaveLength(1);

  await page.goto(`${BASE}/operations?run=${taskId}`);
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible({ timeout: 30_000 });
  const continueLink = detail.getByRole("link", { name: "继续整理" });
  const preparationHeadings: Record<string, string> = {
    queued: "准备已受理，正在排队",
    running: "正在检查所选文件",
    waiting_stability: "正在等待来源文件稳定",
  };
  await expect(
    detail.getByRole("heading", {
      name: preparationHeadings[discovery.status],
    }),
  ).toBeVisible();
  await expect(continueLink).toHaveCount(0);
  await expect(detail.getByText(/点击右上角「继续整理」/)).toHaveCount(0);

  // An existing exact hosted address still reads the admitted preparation.
  await page.goto(`${BASE}/operations?run=${taskId}&dialog=organize`);
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);

  const reopened = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(reopened).toBeVisible({ timeout: 30_000 });
  // The hosted first screen is the same shared preparation region and reads
  // this Task's current durable stage. No second admission is submitted.
  const stageTitles: Record<string, string> = {
    queued: "已受理，等待后台处理",
    running: "检查所选范围",
    waiting_stability: "正在等待来源文件稳定",
  };
  const title = stageTitles[discovery.status];
  expect(title).toBeTruthy();
  await expect(
    reopened.getByText(title as string, { exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(reopened.getByText("第 1 步，共 2 步")).toBeVisible();
  await expect(reopened.getByText("来源资源库")).toBeVisible();
  await expect(reopened.getByText("受理范围")).toBeVisible();
  await expect(reopened.getByText("准备进度")).toBeVisible();
  await expect(
    reopened.getByText(/已找到 \d+ 个主文件|尚未产生主文件数量/),
  ).toBeVisible();
  await expect(reopened.getByText("此阶段无媒体变更")).toBeVisible();
  expect(organizePosts()).toEqual(postsBeforeReopen);

  // The shared first screen keeps the original title, background, close and
  // real facts at desktop, 390 px and a short viewport. Reduced motion keeps
  // the real stage without spinning the preparation indicator.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const spinner = reopened.locator(".mf-organize-preparation-spinner");
  await expect(spinner).toHaveCount(1);
  expect(
    await spinner.evaluate(
      (element) => getComputedStyle(element).animationName,
    ),
  ).toBe("none");
  for (const viewport of [
    { width: 1440, height: 900, name: "desktop" },
    { width: 390, height: 844, name: "390x844" },
    { width: 390, height: 520, name: "390x520" },
  ]) {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    await expect(reopened).toBeVisible();
    await expect(
      reopened.getByRole("heading", { name: "整理所选文件" }),
    ).toBeVisible();
    await expect(
      reopened.getByRole("button", { name: "关闭整理弹窗" }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTruthy();
    await page.screenshot({
      path: `test-results/task59.4-preparation-${viewport.name}.png`,
      fullPage: false,
    });
  }
  await page.emulateMedia({ reducedMotion: "no-preference" });

  await reopened.getByRole("button", { name: /^关闭$/ }).click();
  await expect(reopened).toHaveCount(0);
  // The task detail stays on the same Task while the Worker analyzes the
  // unrecognized fixture. That business wait still uses the file evidence.
  await expect(detail).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`run=${taskId}`));
  await expect(continueLink).toHaveCount(0);
  for (let step = 0; step < 20; step += 1) {
    const advanced = await request.post(
      `${BASE}/__harness__/run-discovery-worker?discoveryId=${encodeURIComponent(
        discoveryId as string,
      )}`,
    );
    expect(advanced.ok()).toBe(true);
    const state = (await advanced.json()) as {
      readonly previewId?: string | null;
    };
    if (state.previewId != null) break;
  }
  await expect(
    detail.getByRole("heading", { name: "等待处理", exact: true }),
  ).toBeVisible();
  await expect(continueLink).toHaveCount(0);
  await expect(detail.getByText(/点击右上角「继续整理」/)).toHaveCount(0);
  await detail
    .getByRole("button", { name: /Task59Reopen\.2049\.mkv.*查看证据/ })
    .click();
  await expect(
    detail.getByRole("button", { name: "保存并重新分析" }),
  ).toBeVisible();
  await expect(reopened).toHaveCount(0);
  expect(organizePosts()).toEqual(postsBeforeReopen);
});

test("[PATCH-20261215-1] [Task65.5] the dead-letter delivery the browser requeues keeps its original identity and receiver", async ({
  page,
  request,
}) => {
  // Task 58.2 RO-4: the retained Notification delivery-recovery assertion moved
  // from a standalone script to this real-Python chain.  The harness seeds the
  // delivery through the production publisher + Notification Worker (its local
  // transport fails the first bounded attempts), so the row the browser opens
  // reached dead-letter through the ordinary retry path.
  const seeded = await request.post(
    `${BASE}/__harness__/seed-dead-letter-delivery`,
  );
  expect(seeded.ok()).toBeTruthy();
  const seededDelivery = (await seeded.json()) as {
    readonly deliveryId: string;
    readonly webhookId: string;
    readonly eventId: string;
    readonly status: string;
    readonly failedAttempts: number;
  };
  expect(seededDelivery.status).toBe("dead-letter");
  expect(seededDelivery.failedAttempts).toBeGreaterThan(0);

  await connect(page, ADMIN_TOKEN);
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  await page.getByRole("link", { name: "投递记录", exact: true }).click();
  // The unified delivery list carries no filter toolbar and shows every
  // status; an old filtered link is cleaned and never selects a st.
  await expect(page.getByRole("combobox", { name: "投递状态" })).toHaveCount(0);
  await page.goto("/operations/notifications/deliveries");
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
  await expect(page.getByRole("combobox", { name: "投递状态" })).toHaveCount(0);
  // The exact durable row, opened from the unified list, never another card.
  const deliveryCard = page.locator(
    `#notification-delivery-${seededDelivery.deliveryId}`,
  );
  await expect(deliveryCard).toBeVisible();
  await deliveryCard
    .getByRole("button", { name: "查看投递", exact: true })
    .click();
  const deliveryDialog = page.getByRole("dialog", {
    name: `投递 ${seededDelivery.deliveryId}`,
  });
  await expect(deliveryDialog).toBeVisible();
  await expect(
    deliveryDialog.getByText("接收端返回 HTTP 400", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    deliveryDialog.getByText(seededDelivery.webhookId, { exact: true }),
  ).toBeVisible();

  // The footer action opens the fixed confirmation card; only its explicit
  // confirm submits the exact status and update time this card displayed.
  await deliveryDialog.getByRole("button", { name: "重新入队" }).click();
  const confirmation = page.getByRole("dialog", {
    name: `重新入队 ${seededDelivery.deliveryId}`,
  });
  await expect(confirmation).toBeVisible();
  await expect(
    confirmation.getByText("接收端可能收到重复通知。", { exact: true }),
  ).toBeVisible();
  await confirmation.getByRole("button", { name: "确认重新入队" }).click();
  await expect(
    page.getByText("已将投递重新入队。", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The recovered delivery returns to pending with the same identity and stays
  // visible in the unified list.
  await expect(
    page.locator(`#notification-delivery-${seededDelivery.deliveryId}`),
  ).toContainText("待投递");

  // The formal API confirms the same durable delivery ID, event and receiving
  // Webhook, back at one fresh pending attempt against the original target.
  const detail = await request.get(
    `${BASE}/api/operations/notifications/deliveries/${seededDelivery.deliveryId}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(detail.ok()).toBeTruthy();
  const recovered = (await detail.json()) as {
    readonly deliveryId: string;
    readonly webhookId: string;
    readonly eventId: string;
    readonly status: string;
    readonly attempts: number;
    readonly retrySafe: boolean;
    readonly recovery: { readonly availableActions: readonly string[] };
  };
  expect(recovered.deliveryId).toBe(seededDelivery.deliveryId);
  expect(recovered.webhookId).toBe(seededDelivery.webhookId);
  expect(recovered.eventId).toBe(seededDelivery.eventId);
  expect(recovered.status).toBe("pending");
  expect(recovered.attempts).toBe(0);
  expect(recovered.retrySafe).toBe(true);
  expect(recovered.recovery.availableActions).toEqual([]);
});

test("[PATCH-20261215-1] [Task65.1] the Notification inventory opens a definition in one bounded card and returns focus to its entry", async ({
  page,
}, testInfo) => {
  const api = recordApiCalls(page);
  await connect(page, ADMIN_TOKEN);
  const listRead = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname ===
        "/api/operations/notifications/webhooks",
  );
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  expect((await listRead).status()).toBe(200);

  // The ordinary Webhook list carries no refresh or filter toolbar: the design
  // shows the definitions and their actions directly.
  await expect(page.getByRole("button", { name: "刷新" })).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "通知分区" }).getByRole("link"),
  ).toHaveCount(2);
  const entry = page.locator("#notification-definition-operations-webhook");
  await expect(entry).toBeVisible();

  // A fast read opens the complete card directly: no compact mark flashes.
  const detailRead = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname ===
        "/api/operations/notifications/webhooks/operations-webhook",
  );
  const view = entry.getByRole("button", { name: "查看定义", exact: true });
  await view.click();
  expect((await detailRead).status()).toBe(200);
  const dialog = page.getByRole("dialog", {
    name: "Webhook operations-webhook",
  });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("加载中")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "通知", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("notification-definition-open.png"),
  });

  // Closing returns focus to the same entry of the still-mounted list.
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  await expect(view).toBeFocused();

  // The whole card journey only ever read.
  expect(
    api.filter(
      (call) =>
        call.method !== "GET" && /notifications|webhooks/.test(call.path),
    ),
  ).toEqual([]);
});

test("[PATCH-20261215-1] [Task65.1] a slow and a failed definition read show the same close-only card and reopen from the entry", async ({
  page,
}, testInfo) => {
  const definitionPath =
    "/api/operations/notifications/webhooks/operations-webhook";
  let releaseDetail!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseDetail = resolve;
  });
  await page.route(`**${definitionPath}`, async (route) => {
    await gate;
    await route.continue();
  });
  await connect(page, ADMIN_TOKEN);
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  const entry = page.locator("#notification-definition-operations-webhook");
  await expect(entry).toBeVisible();
  await entry.getByRole("button", { name: "查看定义", exact: true }).click();

  // Inside the first half second nothing is mounted: the list keeps its
  // keyboard and scroll, and no card layer or scroll lock exists yet.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // After 0.5 seconds the compact card is the one visible card.
  const compact = page.getByRole("dialog", {
    name: "Webhook operations-webhook",
  });
  await expect(compact.getByRole("status")).toHaveText("加载中", {
    timeout: 4_000,
  });
  await page.screenshot({
    path: testInfo.outputPath("notification-definition-compact.png"),
  });
  releaseDetail();
  const settled = page.getByRole("dialog", {
    name: "Webhook operations-webhook",
  });
  await expect(settled.getByText("HTTPS 接收地址")).toBeVisible({
    timeout: 6_000,
  });
  await page.unroute(`**${definitionPath}`);
  await settled.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // An explicit read failure is the same close-only card with no command.
  await page.route(
    `**${definitionPath}`,
    async (route) => {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "service_unavailable" } }),
      });
    },
    { times: 1 },
  );
  await entry.getByRole("button", { name: "查看定义", exact: true }).click();
  const failed = page.getByRole("dialog", {
    name: "Webhook operations-webhook",
  });
  await expect(failed.getByRole("alert")).toHaveText("加载失败", {
    timeout: 6_000,
  });
  await expect(
    failed.getByRole("button", { name: "发送签名测试" }),
  ).toHaveCount(0);
  await expect(failed.getByRole("button", { name: "启用定义" })).toHaveCount(0);
  await expect(
    failed.getByRole("button", { name: "编辑定义", exact: true }),
  ).toHaveCount(0);
  await failed.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  await expect(
    entry.getByRole("button", { name: "查看定义", exact: true }),
  ).toBeFocused();

  // Reopening the same entry reads again and shows the settled card.
  const reopened = entry.getByRole("button", { name: "查看定义", exact: true });
  await reopened.click();
  const recovered = page.getByRole("dialog", {
    name: "Webhook operations-webhook",
  });
  await expect(recovered.getByText("HTTPS 接收地址")).toBeVisible({
    timeout: 6_000,
  });
  await recovered.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("[PATCH-20261215-1] [PATCH-20261214-1] loading, failure and timeout keep one 424x194 Notification card", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 520 });
  const detailPath =
    "/api/operations/notifications/webhooks/operations-webhook";
  let mode: "loading" | "failed" | "timeout" = "loading";
  await page.route(`**${detailPath}`, async (route) => {
    if (mode === "failed") {
      await new Promise((resolve) => setTimeout(resolve, 700));
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "service_unavailable" } }),
      });
      return;
    }
    if (mode === "loading") {
      await new Promise((resolve) => setTimeout(resolve, 1_200));
    } else {
      await new Promise((resolve) => setTimeout(resolve, 8_600));
    }
    await route.continue().catch(() => undefined);
  });
  await openWebhooks(page);
  const entry = page.locator("#notification-definition-operations-webhook");
  const view = entry.getByRole("button", { name: "查看定义", exact: true });
  await expect(view).toBeVisible();

  const boxes: Record<string, unknown> = {};
  for (const current of ["loading", "failed", "timeout"] as const) {
    mode = current;
    await view.click();
    const card = page.getByRole("dialog", {
      name: "Webhook operations-webhook",
    });
    await expect(card.getByRole("status")).toHaveText("加载中", {
      timeout: 4_000,
    });
    const mark = current === "loading" ? "status" : "alert";
    if (current !== "loading") {
      await expect(card.getByRole(mark)).toHaveText(
        current === "failed" ? "加载失败" : "加载超时",
        { timeout: 10_000 },
      );
    }
    await page.waitForTimeout(300);
    const box = await card.evaluate((node) => {
      const frame = node.getBoundingClientRect();
      const heading = node
        .querySelector<HTMLElement>(".mf-modal-header h2")
        ?.getBoundingClientRect();
      const close = node
        .querySelector<HTMLElement>(".mf-modal-footer .mf-button")
        ?.getBoundingClientRect();
      const body = node
        .querySelector<HTMLElement>(".mf-card-opening-body")
        ?.getBoundingClientRect();
      const detail = node
        .querySelector<HTMLElement>(".mf-card-opening-detail")
        ?.getBoundingClientRect();
      return {
        width: Math.round(frame.width),
        height: Math.round(frame.height),
        headingTop: Math.round((heading?.top ?? 0) - frame.top),
        closeBottom: Math.round(frame.bottom - (close?.bottom ?? frame.bottom)),
        detailInside:
          detail === undefined ||
          body === undefined ||
          (detail.top >= body.top && detail.bottom <= body.bottom),
      };
    });
    boxes[current] = box;
    if (current === "failed") {
      // The one bounded reason stays readable inside the fixed box.
      await expect(
        card.getByText("通知服务暂时不可用", { exact: true }),
      ).toBeVisible();
    }
    expect(box.detailInside).toBe(true);
    await card.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(view).toBeFocused();
  }
  await page.unroute(`**${detailPath}`);
  for (const current of ["loading", "failed", "timeout"]) {
    expect(boxes[current]).toMatchObject({
      width: 358,
      height: 194,
      headingTop:
        boxes.loading && (boxes.loading as { headingTop: number }).headingTop,
      closeBottom:
        boxes.loading && (boxes.loading as { closeBottom: number }).closeBottom,
    });
  }
  await page.screenshot({
    path: testInfo.outputPath("notification-compact-three-states.png"),
  });
});

test("[PATCH-20261215-1] [PATCH-20261210-1] a slow opening keeps its mark and wrapped failure reason inside the card", async ({
  page,
}, testInfo) => {
  // The short window is the smallest accepted card height: the loading label
  // must keep its full original band through the handoff.
  await page.setViewportSize({ width: 1280, height: 380 });
  const detailPath =
    "/api/operations/notifications/webhooks/operations-webhook";
  let releaseDetail!: () => void;
  let gate = new Promise<void>((resolve) => {
    releaseDetail = resolve;
  });
  let holdNext = true;
  let failNext = false;
  await page.route(`**${detailPath}`, async (route) => {
    if (holdNext) {
      holdNext = false;
      await gate;
    }
    if (failNext) {
      failNext = false;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "service_unavailable" } }),
      });
      return;
    }
    await route.continue().catch(() => undefined);
  });
  await connect(page, ADMIN_TOKEN);
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  const entry = page.locator("#notification-definition-operations-webhook");
  const view = entry.getByRole("button", { name: "查看定义", exact: true });
  await expect(view).toBeVisible();
  await view.click();
  const card = page.getByRole("dialog", {
    name: "Webhook operations-webhook",
  });
  await expect(card.getByRole("status")).toHaveText("加载中", {
    timeout: 4_000,
  });
  // The painted loading mark, including its label, is wholly inside the one
  // compact body instead of being centred through a clipped band.
  const loadingBox = await card.evaluate((node) => {
    const body = node.querySelector<HTMLElement>(".mf-card-opening-body");
    const mark = node.querySelector<HTMLElement>(".mf-card-opening-mark");
    if (body === null || mark === null) return null;
    const bodyBox = body.getBoundingClientRect();
    const markBox = mark.getBoundingClientRect();
    return {
      bodyHeight: Math.round(bodyBox.height),
      markHeight: Math.round(markBox.height),
      top: Math.round(markBox.top - bodyBox.top),
      bottom: Math.round(bodyBox.bottom - markBox.bottom),
    };
  });
  expect(loadingBox).not.toBeNull();
  expect(loadingBox?.top ?? -1).toBeGreaterThanOrEqual(0);
  expect(loadingBox?.bottom ?? -1).toBeGreaterThanOrEqual(0);
  expect(loadingBox?.markHeight ?? 0).toBeLessThanOrEqual(
    loadingBox?.bodyHeight ?? 0,
  );
  await page.screenshot({
    path: testInfo.outputPath("notification-opening-compact-mark.png"),
  });

  // Sample the same card through the slow handoff: the old mark fades in
  // place, the body arrives, and the settled footer enters with it.
  await page.evaluate(() => {
    type Frame = {
      t: number;
      height: number;
      bodyHeight: number;
      markInside: boolean;
      content: boolean;
      footerIn: boolean;
    };
    const frames: Frame[] = [];
    (window as unknown as { patchOpeningFrames: Frame[] }).patchOpeningFrames =
      frames;
    const started = performance.now();
    const sample = () => {
      const card = document.querySelector<HTMLElement>(".mf-modal-card");
      if (card !== null) {
        const body = card.querySelector<HTMLElement>(".mf-card-opening-body");
        const mark = card.querySelector<HTMLElement>(".mf-card-opening-mark");
        const bodyBox = body?.getBoundingClientRect() ?? null;
        const markBox = mark?.getBoundingClientRect() ?? null;
        frames.push({
          t: Math.round(performance.now() - started),
          height: Math.round(card.getBoundingClientRect().height),
          bodyHeight: Math.round(bodyBox?.height ?? 0),
          markInside:
            markBox === null ||
            bodyBox === null ||
            (markBox.top >= bodyBox.top - 1 &&
              markBox.bottom <= bodyBox.bottom + 1),
          content: card.querySelector(".mf-notification-card-scroll") !== null,
          footerIn:
            card.querySelector(".mf-modal-footer.mf-card-opening-footer-in") !==
            null,
        });
      }
      if (performance.now() - started < 3_000) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  releaseDetail();
  await expect(card.getByText("HTTPS 接收地址")).toBeVisible({
    timeout: 6_000,
  });
  await page.waitForTimeout(400);
  const settledHeight = await card.evaluate((node) =>
    Math.round(node.getBoundingClientRect().height),
  );
  const frames = await page.evaluate(
    () =>
      (
        window as unknown as {
          patchOpeningFrames: {
            t: number;
            height: number;
            bodyHeight: number;
            markInside: boolean;
            content: boolean;
            footerIn: boolean;
          }[];
        }
      ).patchOpeningFrames,
  );
  expect(frames.every((frame) => frame.markInside)).toBe(true);
  expect(frames.some((frame) => frame.content && frame.footerIn)).toBe(true);
  expect(
    frames.some(
      (frame) => frame.height > 200 && frame.height < settledHeight - 1,
    ),
  ).toBe(true);
  expect(frames.at(-1)?.content).toBe(true);
  expect(frames.at(-1)?.footerIn).toBe(true);
  expect(frames.at(-1)?.markInside).toBe(true);
  expect(frames.at(-1)?.height).toBe(settledHeight);
  // The read card follows its real content instead of filling the viewport.
  const contentGap = await card.evaluate((node) => {
    const footer = node.querySelector("footer");
    const content = node.querySelector(".mf-notification-card-scroll");
    const last = content?.lastElementChild;
    if (footer === null || content === null || last == null) return null;
    return Math.round(
      footer.getBoundingClientRect().top - last.getBoundingClientRect().bottom,
    );
  });
  expect(contentGap).not.toBeNull();
  expect(contentGap ?? 99).toBeLessThan(30);
  await card.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // A real read failure keeps the same 424x194 compact shell and fits its one
  // reason inside that box; the title and the close control never move.
  holdNext = true;
  failNext = true;
  gate = new Promise<void>((resolve) => {
    releaseDetail = resolve;
  });
  await view.click();
  const failedCard = page.getByRole("dialog", {
    name: "Webhook operations-webhook",
  });
  await expect(failedCard.getByRole("status")).toHaveText("加载中", {
    timeout: 4_000,
  });
  // Sample every frame through the failure handoff and past the leaving
  // mark's removal. The card must take its final failure height once, keep the
  // loading mark in its original body band, and never clip either mark.
  await page.evaluate(() => {
    type Frame = {
      t: number;
      height: number;
      leaving: boolean;
      error: boolean;
      loadingClip: number;
      errorClip: number;
      detailClip: number;
    };
    const frames: Frame[] = [];
    (window as unknown as { patchFailureFrames: Frame[] }).patchFailureFrames =
      frames;
    const started = performance.now();
    const clip = (rect: DOMRect | undefined, body: DOMRect): number =>
      rect === undefined
        ? 0
        : Math.round(
            Math.max(0, body.top - rect.top, rect.bottom - body.bottom),
          );
    const sample = () => {
      const card = document.querySelector<HTMLElement>(".mf-modal-card");
      if (card !== null) {
        const body = card
          .querySelector<HTMLElement>(".mf-card-opening-body")
          ?.getBoundingClientRect();
        const leaving = card.querySelector<HTMLElement>(
          ".mf-card-opening-status.is-leaving",
        );
        const loadingLabel = leaving
          ?.querySelector<HTMLElement>(".mf-card-opening-label")
          ?.getBoundingClientRect();
        const error = card
          .querySelector<HTMLElement>(".mf-card-opening-error")
          ?.getBoundingClientRect();
        const detail = card.querySelector<HTMLElement>(
          ".mf-card-opening-detail",
        );
        const detailBox = detail?.getBoundingClientRect();
        if (body !== undefined) {
          frames.push({
            t: Math.round(performance.now() - started),
            height: Math.round(card.getBoundingClientRect().height),
            leaving: leaving !== null,
            error: error !== undefined,
            loadingClip: clip(loadingLabel, body),
            errorClip: clip(error, body),
            detailClip: clip(detailBox, body),
          });
        }
      }
      if (performance.now() - started < 2_500) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  releaseDetail();
  await expect(failedCard.getByRole("alert")).toHaveText("加载失败", {
    timeout: 6_000,
  });
  await expect(
    failedCard.getByText("通知服务暂时不可用", { exact: true }),
  ).toBeVisible();
  await page.waitForTimeout(700);
  const failureFrames = await page.evaluate(
    () =>
      (
        window as unknown as {
          patchFailureFrames: {
            t: number;
            height: number;
            leaving: boolean;
            error: boolean;
            loadingClip: number;
            errorClip: number;
            detailClip: number;
          }[];
        }
      ).patchFailureFrames,
  );
  expect(failureFrames.some((frame) => frame.error)).toBe(true);
  expect(
    failureFrames.every(
      (frame) =>
        frame.loadingClip <= 0 && frame.errorClip <= 0 && frame.detailClip <= 0,
    ),
  ).toBe(true);
  const failedHeights = failureFrames
    .filter((frame) => frame.error)
    .map((frame) => frame.height);
  expect(
    Math.max(...failedHeights) - Math.min(...failedHeights),
  ).toBeLessThanOrEqual(1);
  // The last sampled frame is after the leaving mark is gone and still holds
  // the same final box: no late shrink or jump.
  expect(failureFrames.at(-1)?.leaving).toBe(false);
  expect(failureFrames.at(-1)?.height).toBe(failedHeights[0]);
  const failureBox = await failedCard.evaluate((node) => {
    const body = node.querySelector<HTMLElement>(".mf-card-opening-body");
    const surface = node.querySelector<HTMLElement>(".mf-card-opening-surface");
    const mark = node.querySelector<HTMLElement>(".mf-card-opening-mark");
    const detail = node.querySelector<HTMLElement>(".mf-card-opening-detail");
    if (body === null || surface === null || mark === null || detail === null) {
      return null;
    }
    const bodyBox = body.getBoundingClientRect();
    const surfaceBox = surface.getBoundingClientRect();
    const markBox = mark.getBoundingClientRect();
    const detailBox = detail.getBoundingClientRect();
    const content = node.querySelector<HTMLElement>(".mf-card-opening-content");
    const status = node.querySelector<HTMLElement>(
      ".mf-card-opening-status:not(.is-leaving)",
    );
    return {
      bodyHeight: Math.round(bodyBox.height),
      surfaceHeight: Math.round(surfaceBox.height),
      contentHeight: Math.round(content?.getBoundingClientRect().height ?? 0),
      statusHeight: Math.round(status?.getBoundingClientRect().height ?? 0),
      cardHeight: Math.round(node.getBoundingClientRect().height),
      markTop: Math.round(markBox.top - surfaceBox.top),
      markBottom: Math.round(surfaceBox.bottom - markBox.bottom),
      detailBottom: Math.round(surfaceBox.bottom - detailBox.bottom),
      detailText: detail.textContent,
    };
  });
  expect(failureBox).not.toBeNull();
  expect(failureBox?.cardHeight ?? 0).toBe(194);
  expect(failureBox?.markTop ?? -1).toBeGreaterThanOrEqual(0);
  expect(failureBox?.markBottom ?? -1).toBeGreaterThanOrEqual(0);
  expect(failureBox?.detailBottom ?? -1).toBeGreaterThanOrEqual(0);
  await page.screenshot({
    path: testInfo.outputPath("notification-opening-failure.png"),
  });
  await failedCard.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.unroute(`**${detailPath}`);
});

test("[PATCH-20261215-1] [PATCH-20261214-1] the complete create form keeps the design's 666x552 box and footer", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openWebhooks(page);
  await page.getByRole("button", { name: "新建 Webhook" }).click();
  const card = page.getByRole("dialog", { name: "新建 Webhook" });
  await expect(card.getByLabel("标识符")).toBeVisible();
  await page.waitForTimeout(550);
  const box = await card.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.round(box!.width)).toBe(666);
  expect(Math.round(box!.height)).toBe(552);
  const footer = await card
    .getByRole("button", { name: "保存", exact: true })
    .boundingBox();
  expect(footer).not.toBeNull();
  // The design's footer action sits on the same lower band of that box.
  expect(Math.round(footer!.y - box!.y)).toBe(498);
  expect(Math.round(box!.y + box!.height - (footer!.y + footer!.height))).toBe(
    15,
  );
  await page.screenshot({
    path: testInfo.outputPath("notification-form-666x552.png"),
    animations: "disabled",
  });
});

test("[PATCH-20261215-1] [Task65.1] a slow edit grows the same card into its form and keeps focus inside", async ({
  page,
}, testInfo) => {
  const detailPath =
    "/api/operations/notifications/webhooks/operations-webhook";
  await connect(page, ADMIN_TOKEN);
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  const entry = page.locator("#notification-definition-operations-webhook");
  const edit = entry.getByRole("button", { name: "编辑定义", exact: true });
  await expect(edit).toBeVisible();

  await page.emulateMedia({ reducedMotion: "no-preference" });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  await page.route(`**${detailPath}`, async (route) => {
    reads += 1;
    if (reads === 1) await held;
    await route.continue().catch(() => undefined);
  });

  // Sample every frame of the one card from the click: its width, whether the
  // real form is mounted, where the keyboard focus lives, and whether the
  // shared 280ms handoff is playing.
  await page.evaluate(() => {
    const samples: {
      t: number;
      width: number;
      ready: boolean;
      focusedInside: boolean;
      handoff: boolean;
    }[] = [];
    (window as unknown as { openingFrames: typeof samples }).openingFrames =
      samples;
    const started = performance.now();
    const sample = () => {
      const card = document.querySelector<HTMLElement>(".mf-modal-card");
      if (card !== null) {
        samples.push({
          t: Math.round(performance.now() - started),
          width: Math.round(card.getBoundingClientRect().width),
          ready: card.querySelector("#notification-edit-url") !== null,
          focusedInside: card.contains(document.activeElement),
          handoff: card.getAnimations().some((animation) => {
            const timing = animation.effect?.getTiming();
            return timing?.duration === 280;
          }),
        });
      }
      if (performance.now() - started < 4_200) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  try {
    await edit.click();
    const compact = page.getByRole("dialog", { name: "编辑 Webhook 定义" });
    await expect(compact.getByRole("status")).toHaveText("加载中", {
      timeout: 4_000,
    });
    // The compact card owns the keyboard while it waits.
    await expect
      .poll(() =>
        compact.evaluate((node) => node.contains(document.activeElement)),
      )
      .toBe(true);
    release();
    const settled = page.getByRole("dialog", {
      name: "编辑 Webhook operations-webhook",
    });
    await expect(settled.locator("#notification-edit-url")).toBeVisible({
      timeout: 6_000,
    });
    await expect(
      settled.getByRole("button", { name: "取消", exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("notification-editor-slow-ready.png"),
    });
    // The form keeps the same dialog element: no second card replaced it.
    expect(await settled.evaluate((node) => node.isConnected)).toBe(true);
    expect(
      await page.evaluate(() => {
        const card = document.querySelector(".mf-modal-card");
        return card !== null && card.querySelector("#notification-edit-url");
      }),
    ).toBeTruthy();

    const frames = await page.evaluate(
      () =>
        (
          window as unknown as {
            openingFrames: {
              t: number;
              width: number;
              ready: boolean;
              focusedInside: boolean;
              handoff: boolean;
            }[];
          }
        ).openingFrames,
    );
    const ready = frames.filter((frame) => frame.ready);
    expect(ready.length).toBeGreaterThan(0);
    // The settled form grew from the compact box through intermediate widths
    // instead of jumping to its 666px width.
    expect(
      ready.some((frame) => frame.width > 435 && frame.width < 655),
      JSON.stringify(ready.slice(0, 20)),
    ).toBe(true);
    expect(ready.some((frame) => frame.handoff)).toBe(true);
    // The focus is inside the card at every painted frame, including the very
    // first settled one where the compact close control is removed.
    expect(ready.every((frame) => frame.focusedInside)).toBe(true);
    expect(frames.filter((frame) => !frame.focusedInside)).toEqual([]);

    // Closing returns focus to the same entry of the preserved list.
    await settled.getByRole("button", { name: "取消", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(edit).toBeFocused();
  } finally {
    release();
    await page.unroute(`**${detailPath}`);
  }

  // Under reduced motion the same card opens without the growth animation and
  // still lands the focus inside the settled form.
  await page.emulateMedia({ reducedMotion: "reduce" });
  let reduceRelease!: () => void;
  const reduceHeld = new Promise<void>((resolve) => {
    reduceRelease = resolve;
  });
  await page.route(`**${detailPath}`, async (route) => {
    await reduceHeld;
    await route.continue().catch(() => undefined);
  });
  try {
    await edit.click();
    // A previous successful read keeps this card's title while its own new
    // read is still pending; the loading mark identifies the stage.
    const reducing = page.getByRole("dialog");
    await expect(reducing.getByRole("status")).toHaveText("加载中", {
      timeout: 4_000,
    });
    reduceRelease();
    const reduced = page.getByRole("dialog");
    await expect(reduced.locator("#notification-edit-url")).toBeVisible({
      timeout: 6_000,
    });
    expect(
      await reduced.evaluate((node) =>
        node
          .closest(".mf-modal-layer")
          ?.querySelector(".mf-modal-card")
          ?.getAnimations()
          .some((animation) => animation.effect?.getTiming().duration === 280),
      ),
    ).toBe(false);
    await expect
      .poll(() =>
        reduced.evaluate((node) => node.contains(document.activeElement)),
      )
      .toBe(true);
    await reduced.getByRole("button", { name: "取消", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    reduceRelease();
    await page.unroute(`**${detailPath}`);
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
});

test("[PATCH-20261215-1] [Task65.1] an editor read failure, a timed-out reopen, and a silent-stage Escape keep the one bounded card", async ({
  page,
}, testInfo) => {
  const detailPath =
    "/api/operations/notifications/webhooks/operations-webhook";
  await connect(page, ADMIN_TOKEN);
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  const entry = page.locator("#notification-definition-operations-webhook");
  const edit = entry.getByRole("button", { name: "编辑定义", exact: true });
  await expect(edit).toBeVisible();

  // A definite 503 is a failed read: the same close-only card, no claim that
  // the definition is absent, and no writable form.
  await page.route(
    `**${detailPath}`,
    async (route) => {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "service_unavailable" } }),
      });
    },
    { times: 1 },
  );
  await edit.click();
  // The opening card carries the route's own title until the read settles.
  const failed = page.getByRole("dialog", { name: "编辑 Webhook 定义" });
  await expect(failed.getByRole("alert")).toContainText("加载失败", {
    timeout: 6_000,
  });
  await expect(
    failed.getByText("当前生效配置不包含这个 Webhook 定义。"),
  ).toHaveCount(0);
  await expect(failed.getByRole("button", { name: "保存" })).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("notification-editor-read-failed.png"),
  });
  await failed.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  await expect(edit).toBeFocused();
  await page.unroute(`**${detailPath}`);

  // A read that never answers times out after eight seconds; closing the
  // timed-out card and reopening the same entry starts its own new GET.
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  await page.route(`**${detailPath}`, async (route) => {
    reads += 1;
    if (reads === 1) await held;
    await route.continue().catch(() => undefined);
  });
  try {
    await edit.click();
    const timedOut = page.getByRole("dialog", { name: "编辑 Webhook 定义" });
    await expect(timedOut.getByRole("status")).toHaveText("加载中", {
      timeout: 4_000,
    });
    await expect(timedOut.getByRole("alert")).toHaveText("加载超时", {
      timeout: 9_000,
    });
    await timedOut.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(edit).toBeFocused();
    await edit.click();
    const reopened = page.getByRole("dialog", {
      name: "编辑 Webhook operations-webhook",
    });
    await expect(reopened.getByLabel("HTTPS 接收地址")).toBeVisible({
      timeout: 6_000,
    });
    // The second GET completed while the abandoned first one never answered.
    expect(reads).toBe(2);
    await reopened.getByRole("button", { name: "取消", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    release();
    await page.unroute(`**${detailPath}`);
  }

  // Escape inside the silent first half second ends the opening in place: no
  // card paints, the list keeps its focus, and no write is issued.
  const api = recordApiCalls(page);
  let releaseSilent!: () => void;
  const silent = new Promise<void>((resolve) => {
    releaseSilent = resolve;
  });
  await page.route(`**${detailPath}`, async (route) => {
    await silent;
    await route.continue().catch(() => undefined);
  });
  try {
    const view = entry.getByRole("button", { name: "查看定义", exact: true });
    await view.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/operations\/notifications$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/operations\/notifications$/);
    await page.waitForTimeout(650);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(view).toBeFocused();
    expect(
      api.filter(
        (call) =>
          call.method !== "GET" && /notifications|webhooks/.test(call.path),
      ),
    ).toEqual([]);
  } finally {
    releaseSilent();
    await page.unroute(`**${detailPath}`);
  }
});

test("[PATCH-20261215-1] [Task65.5] a completed recovery readback does not leak into a later first read", async ({
  page,
}) => {
  const seeded = await page.request.post(
    `${BASE}/__harness__/seed-dead-letter-delivery`,
  );
  expect(seeded.ok()).toBeTruthy();
  const seededDelivery = (await seeded.json()) as {
    readonly deliveryId: string;
  };

  await connect(page, ADMIN_TOKEN);
  await page.goto("/operations/notifications/deliveries");
  const row = page.locator(
    `#notification-delivery-${seededDelivery.deliveryId}`,
  );
  await expect(row.getByText("死信", { exact: true })).toBeVisible();
  await row.getByRole("button", { name: "查看投递", exact: true }).click();
  await page
    .getByRole("dialog", { name: `投递 ${seededDelivery.deliveryId}` })
    .getByRole("button", { name: "重新入队" })
    .click();
  const confirmation = page.getByRole("dialog", {
    name: `重新入队 ${seededDelivery.deliveryId}`,
  });
  await confirmation.getByRole("button", { name: "确认重新入队" }).click();
  await expect(
    page.getByText("已将投递重新入队。", { exact: true }),
  ).toBeVisible();
  // The first readback succeeds and presents the recovered row with its new
  // pending state; the statement belongs only to that read.
  await expect(row.getByText("待投递", { exact: true })).toBeVisible();
  await expect(
    page.getByText(/本次恢复已确认：已将投递重新入队。/),
  ).toHaveCount(0);

  // Leave through the Webhook tab and come back so the new visit's first
  // delivery read fails. It shows its own retry and never revives the old
  // recovery statement.
  await page.getByRole("link", { name: "Webhook", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  let failFirstList = true;
  await page.route("**/api/notifications?*", async (route) => {
    if (failFirstList) {
      failFirstList = false;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "service_unavailable" } }),
      });
      return;
    }
    await route.continue().catch(() => undefined);
  });
  try {
    await page.getByRole("link", { name: "投递记录", exact: true }).click();
    await expect(page.getByRole("button", { name: "重新读取" })).toBeVisible();
    await expect(
      page.getByText(/本次恢复已确认：已将投递重新入队。/),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "重新读取" }).click();
    await expect(row.getByText("待投递", { exact: true })).toBeVisible();
    await expect(
      page.getByText(/本次恢复已确认：已将投递重新入队。/),
    ).toHaveCount(0);
  } finally {
    await page.unroute("**/api/notifications?*");
  }
});

test("[PATCH-20261215-1] [Task65.5] a lost recovery receipt keeps the timeout unknown while the old list reads back", async ({
  page,
}, testInfo) => {
  const seeded = await page.request.post(
    `${BASE}/__harness__/seed-dead-letter-delivery`,
  );
  expect(seeded.ok()).toBeTruthy();
  const seededDelivery = (await seeded.json()) as {
    readonly deliveryId: string;
  };

  await connect(page, ADMIN_TOKEN);
  await page.goto("/operations/notifications/deliveries");
  const row = page.locator(
    `#notification-delivery-${seededDelivery.deliveryId}`,
  );
  await expect(row.getByText("死信", { exact: true })).toBeVisible();
  await row.getByRole("button", { name: "查看投递", exact: true }).click();
  const detail = page.getByRole("dialog", {
    name: `投递 ${seededDelivery.deliveryId}`,
  });
  await detail.getByRole("button", { name: "重新入队" }).click();
  const confirmation = page.getByRole("dialog", {
    name: `重新入队 ${seededDelivery.deliveryId}`,
  });

  let responseReady!: () => void;
  const responseFetched = new Promise<void>((resolve) => {
    responseReady = resolve;
  });
  let releaseReceipt!: () => void;
  const receiptHeld = new Promise<void>((resolve) => {
    releaseReceipt = resolve;
  });
  let posts = 0;
  await page.route(
    `**/api/notifications/${seededDelivery.deliveryId}/requeue`,
    async (route) => {
      posts += 1;
      // The server really applies the recovery; its browser receipt is held
      // past the eight second deadline and only then released.
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      responseReady();
      await receiptHeld;
      await route.fulfill({ response });
    },
  );

  let failListRead = true;
  const listRequests: string[] = [];
  await page.route("**/api/notifications?*", async (route) => {
    listRequests.push(route.request().url());
    if (failListRead) {
      failListRead = false;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "service_unavailable" } }),
      });
      return;
    }
    await route.continue().catch(() => undefined);
  });

  try {
    await confirmation.getByRole("button", { name: "确认重新入队" }).click();
    await responseFetched;
    // The receipt never settles the request; the card closes at eight seconds
    // with the fixed timeout statement.
    await expect(
      page.getByText("本次恢复未确认：操作超时，请以实际页面为准", {
        exact: true,
      }),
    ).toBeVisible({ timeout: 12_000 });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // The list GET is still in flight: no old row is presented while this
    // filter is rebuilt, and this request's outcome stays unknown.
    await expect(
      page.getByText("正在读回投递清单", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("本次恢复未确认：操作超时，请以实际页面为准", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(row).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath("notification-timeout-list-pending.png"),
    });

    // The failed read keeps the same unknown statement in the retry region.
    await expect(
      page.getByText("投递清单读取失败", { exact: true }),
    ).toBeVisible({ timeout: 5_000 });
    await expect(
      page.getByText("本次恢复未确认：操作超时，请以实际页面为准", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(row).toHaveCount(0);
    // The failed list never claims a confirmed recovery result.
    await expect(page.getByText(/本次恢复结果已确认/)).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath("notification-timeout-list-failed.png"),
    });

    // A read-only retry shows the real current row. It does not turn the
    // unknown original request into a success.
    await page.getByRole("button", { name: "重新读取" }).click();
    // The timeout statement ends with this condition's successful readback.
    await expect(page.getByRole("button", { name: "重新读取" })).toHaveCount(0);
    await expect(
      page.getByText("本次恢复未确认：操作超时，请以实际页面为准", {
        exact: true,
      }),
    ).toHaveCount(0);

    // A later independent filter read never shows that timeout statement
    // again, even when the new read fails.
    let failNextList = true;
    await page.route("**/api/notifications?*", async (route) => {
      if (failNextList) {
        failNextList = false;
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "service_unavailable" } }),
        });
        return;
      }
      await route.continue().catch(() => undefined);
    });
    try {
      await page.getByRole("link", { name: "Webhook", exact: true }).click();
      await expect(page).toHaveURL(/\/operations\/notifications$/);
      await page.getByRole("link", { name: "投递记录", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "重新读取" }),
      ).toBeVisible();
      await expect(
        page.getByText("本次恢复未确认：操作超时，请以实际页面为准", {
          exact: true,
        }),
      ).toHaveCount(0);
      await page.getByRole("button", { name: "重新读取" }).click();
      await expect(row.getByText("待投递", { exact: true })).toBeVisible();
      await expect(
        page.getByText("本次恢复未确认：操作超时，请以实际页面为准", {
          exact: true,
        }),
      ).toHaveCount(0);
    } finally {
      await page.unroute("**/api/notifications?*");
    }

    // A late receipt changes neither the timeout conclusion nor the write
    // count, and it never replays a recovery.
    releaseReceipt();
    await page.waitForTimeout(300);
    await expect(
      page.getByText("已将投递重新入队。", { exact: true }),
    ).toHaveCount(0);
    expect(posts).toBe(1);
    expect(listRequests.length).toBeGreaterThanOrEqual(2);
  } finally {
    releaseReceipt();
    await page.unroute(
      `**/api/notifications/${seededDelivery.deliveryId}/requeue`,
    );
    await page.unroute("**/api/notifications?*");
  }
  const current = await page.request.get(
    `${BASE}/api/operations/notifications/deliveries/${seededDelivery.deliveryId}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(await current.json()).toMatchObject({
    deliveryId: seededDelivery.deliveryId,
    status: "pending",
    attempts: 0,
  });
});

test("[PATCH-20261215-1] [Task65.5] expired-lease recovery keeps its identity, rejects a stale confirm and discards a late worker result", async ({
  page,
  request,
}, testInfo) => {
  const seeded = await request.post(
    `${BASE}/__harness__/seed-expired-lease-delivery`,
  );
  expect(seeded.ok()).toBeTruthy();
  const expired = (await seeded.json()) as {
    readonly deliveryId: string;
    readonly webhookId: string;
    readonly eventId: string;
    readonly status: string;
    readonly attempts: number;
  };
  expect(expired.status).toBe("delivering");
  expect(expired.attempts).toBe(1);

  await connect(page, ADMIN_TOKEN);
  await page.goto("/operations/notifications/deliveries");
  const row = page.locator(`#notification-delivery-${expired.deliveryId}`);
  await expect(row).toBeVisible();
  const open = row.getByRole("button", { name: "查看投递", exact: true });
  await open.click();
  const detail = page.getByRole("dialog", {
    name: `投递 ${expired.deliveryId}`,
  });
  await expect(
    detail.getByText(/投递租约已过期/, { exact: false }).first(),
  ).toBeVisible();
  const api = recordApiCalls(page);

  // Opening and cancelling the confirmation sends no command and returns focus
  // to the original list entry. A held Enter repeats while the card itself has
  // focus and cannot fall through to the recovery command.
  const recoveryAction = detail.getByRole("button", {
    name: "恢复过期租约",
  });
  await recoveryAction.focus();
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  const confirmation = page.getByRole("dialog", {
    name: `恢复过期租约 ${expired.deliveryId}`,
  });
  await expect(confirmation).toBeVisible();
  await page.keyboard.up("Enter");
  await expect(confirmation).toBeFocused();
  await expect(
    confirmation.getByText("原请求可能已到达接收端。恢复后可能重复投递。", {
      exact: true,
    }),
  ).toBeVisible();
  await confirmation.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(open).toBeFocused();
  expect(api.filter((call) => call.method !== "GET")).toEqual([]);

  // The explicit confirmation keeps the same delivery ID and attempt count.
  await open.click();
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "恢复过期租约" }).click();
  await confirmation.getByRole("button", { name: "确认恢复" }).click();
  await expect(
    page.getByText("已恢复过期租约。", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.locator(`#notification-delivery-${expired.deliveryId}`),
  ).toBeVisible();
  await expect(
    page
      .locator(`#notification-delivery-${expired.deliveryId}`)
      .getByText("待投递", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("notification-expired-lease-recovered.png"),
  });
  const recoveredResponse = await request.get(
    `${BASE}/api/operations/notifications/deliveries/${expired.deliveryId}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  const recovered = (await recoveredResponse.json()) as {
    readonly deliveryId: string;
    readonly webhookId: string;
    readonly eventId: string;
    readonly status: string;
    readonly attempts: number;
  };
  expect(recovered).toMatchObject({
    deliveryId: expired.deliveryId,
    webhookId: expired.webhookId,
    eventId: expired.eventId,
    status: "pending",
    attempts: 1,
  });

  // A stale confirmation stays on its card. The other session already moved
  // the same delivery; the read-only check then shows that it changed.
  const dead = await request.post(
    `${BASE}/__harness__/seed-dead-letter-delivery`,
  );
  const deadDelivery = (await dead.json()) as { readonly deliveryId: string };
  await page.goto("/operations/notifications/deliveries");
  await page
    .locator(`#notification-delivery-${deadDelivery.deliveryId}`)
    .getByRole("button", { name: "查看投递", exact: true })
    .click();
  const deadDetail = page.getByRole("dialog", {
    name: `投递 ${deadDelivery.deliveryId}`,
  });
  await deadDetail.getByRole("button", { name: "重新入队" }).click();
  const staleConfirmation = page.getByRole("dialog", {
    name: `重新入队 ${deadDelivery.deliveryId}`,
  });
  const deadDocument = await request.get(
    `${BASE}/api/operations/notifications/deliveries/${deadDelivery.deliveryId}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  const deadState = (await deadDocument.json()) as {
    readonly status: string;
    readonly updatedAt: string;
  };
  const otherSession = await request.post(
    `${BASE}/api/notifications/${deadDelivery.deliveryId}/requeue`,
    {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      data: {
        expectedStatus: deadState.status,
        expectedUpdatedAt: deadState.updatedAt,
      },
    },
  );
  expect(otherSession.ok()).toBeTruthy();
  await staleConfirmation.getByRole("button", { name: "确认重新入队" }).click();
  await expect(
    staleConfirmation.getByText("投递状态或租约已变化，未恢复", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    staleConfirmation.getByRole("button", { name: "确认重新入队" }),
  ).toBeDisabled();
  await staleConfirmation.getByRole("button", { name: "核对当前投递" }).click();
  await expect(
    staleConfirmation.getByText("当前投递已变化，未恢复", { exact: true }),
  ).toBeVisible();
  await expect(
    staleConfirmation.getByRole("button", { name: "确认重新入队" }),
  ).toBeDisabled();
  await staleConfirmation.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // One held real Worker attempt returns HTTP 503 only after the operator has
  // recovered its expired lease. Its late result must not rewrite the current
  // pending attempt.
  const held = await request.post(
    `${BASE}/__harness__/start-held-delivery-attempt`,
  );
  expect(held.ok()).toBeTruthy();
  const heldDelivery = (await held.json()) as {
    readonly deliveryId: string;
    readonly status: string;
    readonly attempts: number;
  };
  expect(heldDelivery.status).toBe("delivering");
  await page.goto("/operations/notifications/deliveries");
  await page
    .locator(`#notification-delivery-${heldDelivery.deliveryId}`)
    .getByRole("button", { name: "查看投递", exact: true })
    .click();
  const heldDetail = page.getByRole("dialog", {
    name: `投递 ${heldDelivery.deliveryId}`,
  });
  await heldDetail.getByRole("button", { name: "恢复过期租约" }).click();
  const heldConfirmation = page.getByRole("dialog", {
    name: `恢复过期租约 ${heldDelivery.deliveryId}`,
  });
  await heldConfirmation.getByRole("button", { name: "确认恢复" }).click();
  await expect(
    page.getByText("已恢复过期租约。", { exact: true }),
  ).toBeVisible();
  const released = await request.post(
    `${BASE}/__harness__/release-held-delivery-attempt`,
  );
  expect(released.ok()).toBeTruthy();
  expect((await released.json()) as object).toMatchObject({
    deliveryId: heldDelivery.deliveryId,
    status: "pending",
    attempts: 1,
    failureCategory: null,
    responseStatus: null,
  });
  const pendingAfterLateResult = await request.get(
    `${BASE}/api/operations/notifications/deliveries/${heldDelivery.deliveryId}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(await pendingAfterLateResult.json()).toMatchObject({
    deliveryId: heldDelivery.deliveryId,
    status: "pending",
    attempts: 1,
    failureCategory: null,
    responseStatus: null,
  });

  // The second order: a new attempt is delivered with HTTP 204 before the old
  // attempt returns its 503. The delivered receipt and attempt count survive.
  const secondHeld = await request.post(
    `${BASE}/__harness__/start-held-delivery-attempt`,
  );
  const secondHeldDelivery = (await secondHeld.json()) as {
    readonly deliveryId: string;
    readonly status: string;
  };
  expect(secondHeldDelivery.status).toBe("delivering");
  await page.goto("/operations/notifications/deliveries");
  await page
    .locator(`#notification-delivery-${secondHeldDelivery.deliveryId}`)
    .getByRole("button", { name: "查看投递", exact: true })
    .click();
  const secondDetail = page.getByRole("dialog", {
    name: `投递 ${secondHeldDelivery.deliveryId}`,
  });
  await secondDetail.getByRole("button", { name: "恢复过期租约" }).click();
  const secondConfirmation = page.getByRole("dialog", {
    name: `恢复过期租约 ${secondHeldDelivery.deliveryId}`,
  });
  await secondConfirmation.getByRole("button", { name: "确认恢复" }).click();
  await expect(
    page.getByText("已恢复过期租约。", { exact: true }),
  ).toBeVisible();
  const delivered = await request.post(
    `${BASE}/__harness__/run-delivery-worker?deliveryId=${encodeURIComponent(
      secondHeldDelivery.deliveryId,
    )}`,
  );
  expect(delivered.ok()).toBeTruthy();
  expect(await delivered.json()).toMatchObject({
    processed: true,
    deliveryId: secondHeldDelivery.deliveryId,
    status: "delivered",
    attempts: 2,
    responseStatus: 204,
  });
  const secondReleased = await request.post(
    `${BASE}/__harness__/release-held-delivery-attempt`,
  );
  expect(secondReleased.ok()).toBeTruthy();
  expect(await secondReleased.json()).toMatchObject({
    deliveryId: secondHeldDelivery.deliveryId,
    status: "delivered",
    attempts: 2,
    failureCategory: null,
    responseStatus: 204,
  });
  const deliveredAfterLateResult = await request.get(
    `${BASE}/api/operations/notifications/deliveries/${secondHeldDelivery.deliveryId}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(await deliveredAfterLateResult.json()).toMatchObject({
    deliveryId: secondHeldDelivery.deliveryId,
    status: "delivered",
    attempts: 2,
    failureCategory: null,
    responseStatus: 204,
  });
  await page.screenshot({
    path: testInfo.outputPath("notification-late-worker-result.png"),
  });
});

test("[PATCH-20261215-1] [PATCH-20261210-1] expired-lease recovery shrinks the detail card into its confirmation over one backdrop", async ({
  page,
}, testInfo) => {
  const seeded = await page.request.post(
    `${BASE}/__harness__/seed-expired-lease-delivery`,
  );
  expect(seeded.ok()).toBeTruthy();
  const expired = (await seeded.json()) as {
    readonly deliveryId: string;
  };
  await connect(page, ADMIN_TOKEN);
  await page.goto("/operations/notifications/deliveries");
  const row = page.locator(`#notification-delivery-${expired.deliveryId}`);
  await expect(row).toBeVisible();
  const open = row.getByRole("button", { name: "查看投递", exact: true });
  await open.click();
  const detail = page.getByRole("dialog", {
    name: `投递 ${expired.deliveryId}`,
  });
  await expect(
    detail.getByText("投递租约已过期，原请求可能已到达接收端。", {
      exact: true,
    }),
  ).toBeVisible();
  const detailHeight = await detail.evaluate((node) =>
    Math.round(node.getBoundingClientRect().height),
  );

  await page.evaluate(() => {
    type Frame = {
      t: number;
      dialogs: number;
      backdrops: number;
      height: number;
      title: string;
      focused: boolean;
      opacity: number[];
      visual: boolean;
      visualHeight: number | null;
      visualOpacity: number;
      anims: number[];
    };
    const frames: Frame[] = [];
    (
      window as unknown as { patchRecoveryFrames: Frame[] }
    ).patchRecoveryFrames = frames;
    const started = performance.now();
    const sample = () => {
      const card = document.querySelector<HTMLElement>(
        ".mf-modal-layer:not([hidden]) .mf-modal-card",
      );
      const visualCard = document.querySelector<HTMLElement>(
        ".mf-modal-visual-exit .mf-modal-card",
      );
      const visual = visualCard !== null;
      const backdrops = [
        ...document.querySelectorAll<HTMLElement>(".mf-modal-backdrop"),
      ].filter((node) => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0;
      });
      frames.push({
        t: Math.round(performance.now() - started),
        dialogs: document.querySelectorAll('[role="dialog"]').length,
        backdrops: backdrops.length,
        height:
          card === null ? 0 : Math.round(card.getBoundingClientRect().height),
        title: card?.querySelector("h2")?.textContent ?? "",
        focused: card?.contains(document.activeElement) ?? false,
        opacity: card
          ? [
              card.querySelector(".mf-modal-header h2"),
              card.querySelector(".mf-modal-body"),
              card.querySelector(".mf-modal-footer"),
            ].map((node) =>
              node === null
                ? 1
                : Number.parseFloat(getComputedStyle(node).opacity),
            )
          : [1, 1, 1],
        visual,
        visualHeight:
          visualCard === null
            ? null
            : Math.round(visualCard.getBoundingClientRect().height),
        visualOpacity:
          visualCard === null
            ? 1
            : Number.parseFloat(getComputedStyle(visualCard).opacity),
        anims:
          card
            ?.getAnimations()
            .filter((animation) => animation.playState === "running")
            .map((animation) =>
              Number(animation.effect?.getTiming().duration ?? 0),
            ) ?? [],
      });
      if (performance.now() - started < 800) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await detail.getByRole("button", { name: "恢复过期租约" }).click();
  const confirmation = page.getByRole("dialog", {
    name: `恢复过期租约 ${expired.deliveryId}`,
  });
  await expect(confirmation).toBeVisible();
  await page.waitForTimeout(110);
  await page.screenshot({
    path: testInfo.outputPath("notification-recovery-handoff-mid.png"),
    animations: "allow",
  });
  await page.waitForTimeout(390);
  const frames = await page.evaluate(
    () =>
      (
        window as unknown as {
          patchRecoveryFrames: {
            t: number;
            dialogs: number;
            backdrops: number;
            height: number;
            title: string;
            focused: boolean;
            opacity: number[];
            visual: boolean;
            visualHeight: number | null;
            visualOpacity: number;
            anims: number[];
          }[];
        }
      ).patchRecoveryFrames,
  );
  const confirmationHeight = await confirmation.evaluate((node) =>
    Math.round(node.getBoundingClientRect().height),
  );
  expect(confirmationHeight).toBeLessThan(detailHeight);
  // One card and one continuous backdrop are painted through the handoff.
  expect(
    frames
      .filter((frame) => frame.height > 0)
      .every((frame) => frame.dialogs >= 1 && frame.backdrops >= 1),
  ).toBe(true);
  expect(
    frames.some(
      (frame) =>
        frame.height > confirmationHeight + 2 &&
        frame.height < detailHeight - 2,
    ),
  ).toBe(true);
  // The old content lives inside the one shrinking frame, so both boxes are
  // identical whenever the display-only layer is visible.
  expect(
    frames
      .filter((frame) => frame.visual)
      .every((frame) => frame.visualHeight === frame.height),
  ).toBe(true);
  const transitionFrames = frames.filter((frame) => frame.visual);
  // Each content layer is either fully hidden or fully readable; the swap is
  // one frame, never a partial or mixed opacity.
  expect(
    transitionFrames.every(
      (frame) =>
        frame.opacity.every((value) => value === 0) ||
        frame.opacity.every((value) => value === 1),
    ),
  ).toBe(true);
  expect(
    transitionFrames.some(
      (frame) =>
        frame.visualOpacity > 0.8 &&
        frame.opacity.every((value) => value === 0),
    ),
  ).toBe(true);
  expect(
    transitionFrames.some(
      (frame) =>
        frame.visualOpacity === 0 &&
        frame.opacity.every((value) => value === 1),
    ),
  ).toBe(true);
  // Old and new text never reach a readable opacity on the same frame.
  expect(
    transitionFrames.every(
      (frame) =>
        Math.max(...frame.opacity) <= 0.2 || frame.visualOpacity <= 0.2,
    ),
  ).toBe(true);
  // While the confirmation content has not entered, the old content is still
  // readable instead of leaving a near-blank frame.
  expect(
    transitionFrames
      .filter((frame) => frame.opacity.every((value) => value === 0))
      .every((frame) => frame.visualOpacity > 0.2),
  ).toBe(true);
  expect(frames.at(-1)?.title).toBe("恢复过期租约");
  expect(frames.at(-1)?.visual).toBe(false);
  // Focus is moved to the confirmation card, not left on the closed detail.
  await expect
    .poll(() =>
      confirmation.evaluate((node) => node.contains(document.activeElement)),
    )
    .toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("notification-recovery-handoff.png"),
  });
  await confirmation.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(open).toBeFocused();

  // Reduced motion presents the same confirmation directly, with no 280ms
  // box handoff replay.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open.click();
  const reducedDetail = page.getByRole("dialog", {
    name: `投递 ${expired.deliveryId}`,
  });
  await expect(
    reducedDetail.getByText("投递租约已过期，原请求可能已到达接收端。", {
      exact: true,
    }),
  ).toBeVisible();
  await reducedDetail.getByRole("button", { name: "恢复过期租约" }).click();
  const reducedConfirmation = page.getByRole("dialog", {
    name: `恢复过期租约 ${expired.deliveryId}`,
  });
  await expect(reducedConfirmation).toBeVisible();
  expect(
    await reducedConfirmation.evaluate((node) => {
      const card = node
        .closest(".mf-modal-layer")
        ?.querySelector<HTMLElement>(".mf-modal-card");
      return (
        card
          ?.getAnimations()
          .map((animation) => animation.effect?.getTiming().duration) ?? []
      );
    }),
  ).not.toContain(280);
  await reducedConfirmation.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });

  // Requeue keeps its original direct card switch: no 280ms box handoff and no
  // display-only exiting layer.
  const dead = await page.request.post(
    `${BASE}/__harness__/seed-dead-letter-delivery`,
  );
  expect(dead.ok()).toBeTruthy();
  const deadDelivery = (await dead.json()) as {
    readonly deliveryId: string;
  };
  await page.goto("/operations/notifications/deliveries");
  await page
    .locator(`#notification-delivery-${deadDelivery.deliveryId}`)
    .getByRole("button", { name: "查看投递", exact: true })
    .click();
  const deadDetail = page.getByRole("dialog", {
    name: `投递 ${deadDelivery.deliveryId}`,
  });
  await expect(
    deadDetail.getByText("接收端返回 HTTP 400", { exact: true }).first(),
  ).toBeVisible();
  await page.evaluate(() => {
    type Frame = { anims: number[]; visual: boolean; title: string };
    const frames: Frame[] = [];
    (window as unknown as { patchRequeueFrames: Frame[] }).patchRequeueFrames =
      frames;
    const started = performance.now();
    const sample = () => {
      const card = document.querySelector<HTMLElement>(
        ".mf-modal-layer:not([hidden]) .mf-modal-card",
      );
      frames.push({
        anims:
          card
            ?.getAnimations()
            .filter((animation) => animation.playState === "running")
            .map((animation) =>
              Number(animation.effect?.getTiming().duration ?? 0),
            ) ?? [],
        visual:
          document.querySelector<HTMLElement>(
            ".mf-modal-visual-exit .mf-modal-card",
          ) !== null,
        title: card?.querySelector("h2")?.textContent ?? "",
      });
      if (performance.now() - started < 450) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await deadDetail.getByRole("button", { name: "重新入队" }).click();
  const deadConfirmation = page.getByRole("dialog", {
    name: `重新入队 ${deadDelivery.deliveryId}`,
  });
  await expect(deadConfirmation).toBeVisible();
  await page.waitForTimeout(500);
  const requeueFrames = await page.evaluate(
    () =>
      (
        window as unknown as {
          patchRequeueFrames: {
            anims: number[];
            visual: boolean;
            title: string;
          }[];
        }
      ).patchRequeueFrames,
  );
  expect(requeueFrames.length).toBeGreaterThan(0);
  expect(requeueFrames.every((frame) => !frame.anims.includes(280))).toBe(true);
  expect(requeueFrames.every((frame) => frame.visual === false)).toBe(true);
  expect(requeueFrames.at(-1)?.title).toBe("重新入队");
  await deadConfirmation.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("[PATCH-20261215-1] [Task65.5] a confirmed recovery keeps its known success when the list read fails and shows the worker's real HTTP 204", async ({
  page,
}, testInfo) => {
  const seeded = await page.request.post(
    `${BASE}/__harness__/seed-dead-letter-delivery`,
  );
  expect(seeded.ok()).toBeTruthy();
  const seededDelivery = (await seeded.json()) as {
    readonly deliveryId: string;
  };

  await connect(page, ADMIN_TOKEN);
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  await page.getByRole("link", { name: "投递记录", exact: true }).click();
  const row = page.locator(
    `#notification-delivery-${seededDelivery.deliveryId}`,
  );
  // The list's latest result is the recorded receiver response, once.
  await expect(
    row.getByText("接收端返回 HTTP 400", { exact: true }),
  ).toBeVisible();
  await expect(row.getByText("HTTP 400", { exact: true })).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("notification-delivery-list-latest-result.png"),
  });
  await row.getByRole("button", { name: "查看投递", exact: true }).click();
  const card = page.getByRole("dialog", {
    name: `投递 ${seededDelivery.deliveryId}`,
  });
  await expect(
    card.getByText("接收端返回 HTTP 400", { exact: true }).first(),
  ).toBeVisible();
  await card.getByRole("button", { name: "重新入队" }).click();
  const confirmation = page.getByRole("dialog", {
    name: `重新入队 ${seededDelivery.deliveryId}`,
  });
  await expect(confirmation).toBeVisible();

  // Fail this recovery's list readback after the write has already succeeded.
  // The known success must survive and the retained list must be labelled as
  // the last read; its retry is read-only.
  let failListRead = true;
  const listRequests: string[] = [];
  await page.route("**/api/notifications?*", async (route) => {
    listRequests.push(route.request().url());
    if (failListRead) {
      failListRead = false;
      // Hold the readback past the four second short notice. The list must
      // keep saying that it is reading the recovered page, then keep this
      // request's confirmed result in the failed-read region.
      await new Promise((resolve) => setTimeout(resolve, 4_300));
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "service_unavailable" } }),
      });
      return;
    }
    await route.continue().catch(() => undefined);
  });
  const api = recordApiCalls(page);
  try {
    await confirmation.getByRole("button", { name: "确认重新入队" }).click();
    await expect(
      page.getByText("正在读回投递清单", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("本次恢复已确认：已将投递重新入队。", { exact: true }),
    ).toBeVisible();
    // The list this recovery changed is rebuilt before it is presented.
    await expect(row).toHaveCount(0);
    await expect(
      page.getByText("投递清单读取失败", { exact: true }),
    ).toBeVisible({ timeout: 8_000 });
    // The four second short notice is gone; the failed read region still
    // carries this request's confirmed recovery result.
    await expect(
      page.getByText("已将投递重新入队。", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText("本次恢复已确认：已将投递重新入队。", { exact: true }),
    ).toBeVisible();
    await expect(row).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath(
        "notification-delivery-stale-after-requeue.png",
      ),
    });
    await page.getByRole("button", { name: "重新读取" }).click();
    await expect(
      page.getByText("投递清单读取失败", { exact: true }),
    ).toHaveCount(0);
    // The same durable row is now pending; the retained dead-letter page is
    // replaced by this read, not by the command's own statement.
    await expect(row.getByText("待投递", { exact: true })).toBeVisible();
  } finally {
    await page.unroute("**/api/notifications?*");
  }
  expect(listRequests.length).toBeGreaterThanOrEqual(2);

  // The real Notification Worker sends the requeued delivery to the controlled
  // receiver, which answers HTTP 204. A normal list and detail read then show
  // that exact durable receipt, not only the "已投递" status.
  await page.evaluate(async () => {
    await fetch("/__harness__/seed-dead-letter-delivery", { method: "POST" });
  });
  await expect
    .poll(
      async () => {
        const response = await page.request.get(
          `${BASE}/api/operations/notifications/deliveries/${seededDelivery.deliveryId}`,
          { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
        );
        const detail = (await response.json()) as {
          readonly status: string;
          readonly responseStatus: number | null;
        };
        return { status: detail.status, responseStatus: detail.responseStatus };
      },
      { timeout: 20_000 },
    )
    .toEqual({ status: "delivered", responseStatus: 204 });
  await page.goto("/operations/notifications/deliveries");
  const deliveredRow = page.locator(
    `#notification-delivery-${seededDelivery.deliveryId}`,
  );
  await expect(deliveredRow.getByText("已投递", { exact: true })).toBeVisible();
  await expect(
    deliveredRow.getByText("HTTP 204", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("notification-delivery-latest-http.png"),
  });
  // The whole read and recovery journey issued exactly one write: the explicit
  // requeue. The failed and retried list reads only sent GET.
  expect(
    api.filter(
      (call) =>
        call.method !== "GET" && call.path.startsWith("/api/notifications/"),
    ),
  ).toHaveLength(1);
});

test("[PATCH-20261215-1] [Task65.1] the unified delivery page opens one delivery and returns to the same page, position and focus", async ({
  page,
  request,
}, testInfo) => {
  const seeded = await page.request.post(
    `${BASE}/__harness__/seed-dead-letter-delivery`,
  );
  expect(seeded.ok()).toBeTruthy();
  const seededDelivery = (await seeded.json()) as {
    readonly deliveryId: string;
    readonly status: string;
  };
  expect(seededDelivery.status).toBe("dead-letter");
  // Mix a pending delivery into the same unified list and select the target by ID.
  const otherSeed = await request.post(
    `${BASE}/__harness__/seed-dead-letter-delivery`,
  );
  const otherDelivery = (await otherSeed.json()) as {
    readonly deliveryId: string;
  };
  const otherDetail = await request.get(
    `${BASE}/api/operations/notifications/deliveries/${otherDelivery.deliveryId}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  const otherState = (await otherDetail.json()) as {
    readonly status: string;
    readonly updatedAt: string;
  };
  const moved = await request.post(
    `${BASE}/api/notifications/${otherDelivery.deliveryId}/requeue`,
    {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      data: {
        expectedStatus: otherState.status,
        expectedUpdatedAt: otherState.updatedAt,
      },
    },
  );
  expect(moved.ok()).toBeTruthy();

  await connect(page, ADMIN_TOKEN);
  await page.goto("/operations/notifications/deliveries");
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
  await expect(page.getByRole("combobox", { name: "投递状态" })).toHaveCount(0);
  const list = page.getByRole("region", { name: "投递记录", exact: true });
  await expect(list).toBeVisible();
  await page.mouse.wheel(0, 200);
  await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".mf-shell-main");
    if (scroller !== null) scroller.scrollTop = 120;
  });
  const scrolledTop = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".mf-shell-main");
    return scroller === null ? 0 : scroller.scrollTop;
  });

  const card = page.locator(
    `#notification-delivery-${seededDelivery.deliveryId}`,
  );
  await expect(card).toBeVisible();
  const open = card.getByRole("button", { name: "查看投递", exact: true });
  await open.click();
  const dialog = page.getByRole("dialog", {
    name: `投递 ${seededDelivery.deliveryId}`,
  });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText("接收端返回 HTTP 400", { exact: true }).first(),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("notification-delivery-open.png"),
  });

  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
  await expect(page.getByRole("combobox", { name: "投递状态" })).toHaveCount(0);
  await expect(open).toBeFocused();
  // Closing restores the same scroll position of the preserved list.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>(".mf-shell-main");
        return scroller === null ? 0 : scroller.scrollTop;
      }),
    )
    .toBe(scrolledTop);
});

test("[PATCH-20261215-1] [Task65.1] a delivery list appends each forward batch and keeps one detail on the current range", async ({
  page,
}, testInfo) => {
  // One batch holds 20 deliveries; 45 real dead letters cover three bounded
  // batches even on an isolated fixture with no earlier deliveries.
  for (let index = 0; index < 45; index += 1) {
    const seeded = await page.request.post(
      `${BASE}/__harness__/seed-dead-letter-delivery`,
    );
    expect(seeded.ok()).toBeTruthy();
  }
  await connect(page, ADMIN_TOKEN);
  const api = recordApiCalls(page);
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  await page.getByRole("link", { name: "投递记录", exact: true }).click();
  const list = page.getByRole("region", { name: "投递记录", exact: true });
  await expect(list).toBeVisible();
  const cards = list.getByRole("listitem");
  await expect(cards).toHaveCount(20);
  const firstId = await cards.first().getAttribute("id");
  // The shared database may already hold earlier deliveries; this journey
  // only requires more than one 20-row batch and forward order.

  // Reading toward the bottom appends the next batch in server order; there is
  // no page control or status toolbar.
  await expect(page.getByRole("combobox", { name: "投递状态" })).toHaveCount(0);
  expect(await page.getByRole("button", { name: "下一页" }).count()).toBe(0);
  expect(await page.getByRole("button", { name: "上一页" }).count()).toBe(0);
  await page.evaluate(() => {
    const scroller = document.scrollingElement ?? document.documentElement;
    scroller.scrollTop = scroller.scrollHeight;
  });
  await expect.poll(() => cards.count()).toBeGreaterThanOrEqual(40);
  const readIds = () =>
    cards.evaluateAll((items) =>
      items.map((item) => item.getAttribute("id") ?? ""),
    );
  const beforeOpenIds = await readIds();
  expect(beforeOpenIds.length).toBeGreaterThanOrEqual(40);
  expect(beforeOpenIds[0]).toBe(firstId);

  // One delivery opened from the second batch's last row returns to the same
  // row. Opening it may already expose the next tail and append the third
  // batch; every earlier id keeps its server order and the focused entry stays
  // the same record.
  const secondBatchLast = cards.nth(39);
  const lastId = await secondBatchLast.getAttribute("id");
  const open = secondBatchLast.getByRole("button", {
    name: "查看投递",
    exact: true,
  });
  await open.click();
  const dialog = page.getByRole("dialog", { name: /^投递 / });
  await expect(dialog.getByText("最近结果", { exact: true })).toBeVisible();
  await expect(dialog.getByText("更新时间", { exact: true })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("appended-delivery-detail.png"),
    animations: "disabled",
  });
  await dialog.getByRole("button", { name: /^(取消|关闭)$/ }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(open).toBeFocused();
  await expect(secondBatchLast).toHaveAttribute("id", lastId!);
  if ((await cards.count()) <= 40) {
    await page.evaluate(() => {
      const scroller = document.scrollingElement ?? document.documentElement;
      scroller.scrollTop = scroller.scrollHeight;
    });
    await expect.poll(() => cards.count()).toBeGreaterThan(40);
  }
  const afterOpenIds = await readIds();
  expect(afterOpenIds.slice(0, beforeOpenIds.length)).toEqual(beforeOpenIds);
  expect(new Set(afterOpenIds).size).toBe(afterOpenIds.length);

  // The list keeps its server order without any filter state.
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
  await expect(cards.first()).toHaveAttribute("id", firstId!);
  expect(
    api.filter(
      (call) =>
        call.method !== "GET" && call.path.startsWith("/api/notifications"),
    ),
  ).toEqual([]);
});

test("[PATCH-20261214-1] a held forward batch keeps the read rows and their scroll", async ({
  page,
  request,
}) => {
  const headers = { Authorization: `Bearer ${ADMIN_TOKEN}` };
  const existing = await readAllDeliveries(request, "dead-letter");
  for (const item of existing) {
    const cleared = await request.post(
      `${BASE}/api/notifications/${item.deliveryId}/requeue`,
      {
        headers,
        data: {
          expectedStatus: item.status,
          expectedUpdatedAt: item.updatedAt,
        },
      },
    );
    expect(cleared.ok()).toBeTruthy();
  }
  for (let index = 0; index < 41; index += 1) {
    const seeded = await page.request.post(
      `${BASE}/__harness__/seed-dead-letter-delivery`,
    );
    expect(seeded.ok()).toBeTruthy();
  }
  await connect(page, ADMIN_TOKEN);
  await page.goto("/operations/notifications/deliveries");
  const list = page.getByRole("region", { name: "投递记录", exact: true });
  const cards = list.getByRole("listitem");
  await expect(cards).toHaveCount(20);

  let releaseTail!: () => void;
  const tailGate = new Promise<void>((resolve) => {
    releaseTail = resolve;
  });
  let tailStarted!: () => void;
  const tailReached = new Promise<void>((resolve) => {
    tailStarted = resolve;
  });
  let held = true;
  await page.route("**/api/notifications?*", async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    if (cursor !== null && held) {
      held = false;
      tailStarted();
      await tailGate;
    }
    await route.continue().catch(() => undefined);
  });
  const bottom = () =>
    page.evaluate(() => {
      const scroller = document.scrollingElement ?? document.documentElement;
      scroller.scrollTop = scroller.scrollHeight;
      return scroller.scrollTop;
    });
  await bottom();
  await tailReached;
  await expect(page.getByText("正在读取更多投递…")).toBeVisible();
  // The first 20 rows and the reading position survive the pending batch.
  await expect(cards).toHaveCount(20);
  expect(await bottom()).toBeGreaterThan(0);
  releaseTail();
  await expect(cards).toHaveCount(40);
  // The third batch still appends from the new tail cursor.
  await bottom();
  await expect.poll(() => cards.count()).toBeGreaterThan(40);
  await page.unroute("**/api/notifications?*");
});

test("[PATCH-20261215-1] [PATCH-20261214-1] a recovered delivery leaves the read range open for the forward tail", async ({
  page,
  request,
}) => {
  const headers = { Authorization: `Bearer ${ADMIN_TOKEN}` };
  const existing = await readAllDeliveries(request, "dead-letter");
  for (const item of existing) {
    const cleared = await request.post(
      `${BASE}/api/notifications/${item.deliveryId}/requeue`,
      {
        headers,
        data: {
          expectedStatus: item.status,
          expectedUpdatedAt: item.updatedAt,
        },
      },
    );
    expect(cleared.ok()).toBeTruthy();
  }
  for (let index = 0; index < 41; index += 1) {
    const seeded = await page.request.post(
      `${BASE}/__harness__/seed-dead-letter-delivery`,
    );
    expect(seeded.ok()).toBeTruthy();
  }
  await connect(page, ADMIN_TOKEN);
  await page.goto("/operations/notifications/deliveries");
  const list = page.getByRole("region", { name: "投递记录", exact: true });
  const cards = list.getByRole("listitem");
  await expect(cards).toHaveCount(20);
  const first = cards.first();
  const deliveryId = (await first.getAttribute("id"))!.replace(
    "notification-delivery-",
    "",
  );
  await first.getByRole("button", { name: "查看投递", exact: true }).click();
  const detail = page.getByRole("dialog", { name: `投递 ${deliveryId}` });
  await detail.getByRole("button", { name: "重新入队" }).click();
  const confirmation = page.getByRole("dialog", {
    name: `重新入队 ${deliveryId}`,
  });
  await confirmation.getByRole("button", { name: "确认重新入队" }).click();
  await expect(
    page.getByText("已将投递重新入队。", { exact: true }),
  ).toBeVisible();
  // The rebuilt first batch is the browsed range; the recovered row is updated
  // in place with its new pending state and keeps the focus.
  await expect(cards).toHaveCount(20);
  const recovered = page.locator(`#notification-delivery-${deliveryId}`);
  await expect(recovered.getByText("待投递", { exact: true })).toBeVisible();
  await expect(
    recovered.getByRole("button", { name: "查看投递", exact: true }),
  ).toBeFocused();

  let tailReads = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.pathname === "/api/notifications" &&
      url.searchParams.has("cursor")
    ) {
      tailReads += 1;
    }
  });
  await page.evaluate(() => {
    const scroller = document.scrollingElement ?? document.documentElement;
    scroller.scrollTop = scroller.scrollHeight;
  });
  await expect(cards).toHaveCount(40);
  expect(tailReads).toBeGreaterThanOrEqual(1);
});

async function resetDeadLetters(page: Page): Promise<void> {
  const list = await readAllDeliveries(page.request, "dead-letter");
  for (const item of list) {
    const cleared = await page.request.post(
      `${BASE}/api/notifications/${item.deliveryId}/requeue`,
      {
        headers: WEBHOOK_ADMIN,
        data: {
          expectedStatus: item.status,
          expectedUpdatedAt: item.updatedAt,
        },
      },
    );
    expect(cleared.ok()).toBeTruthy();
  }
}
async function seedDeadLetterCount(page: Page, count: number): Promise<void> {
  await resetDeadLetters(page);
  for (let index = 0; index < count; index += 1) {
    const seeded = await page.request.post(
      `${BASE}/__harness__/seed-dead-letter-delivery`,
    );
    expect(seeded.ok()).toBeTruthy();
  }
}
async function scrollToBottom(page: Page): Promise<void> {
  await page.evaluate(() => {
    const scroller = document.scrollingElement ?? document.documentElement;
    scroller.scrollTop = scroller.scrollHeight;
  });
}
async function recoverRow(page: Page, row: Locator): Promise<string> {
  const id = (await row.getAttribute("id"))!.replace(
    "notification-delivery-",
    "",
  );
  await row.getByRole("button", { name: "查看投递", exact: true }).click();
  const detail = page.getByRole("dialog", { name: `投递 ${id}` });
  await detail.getByRole("button", { name: "重新入队" }).click();
  await page
    .getByRole("dialog", { name: `重新入队 ${id}` })
    .getByRole("button", { name: "确认重新入队" })
    .click();
  await expect(
    page.getByText("已将投递重新入队。", { exact: true }),
  ).toBeVisible();
  return id;
}

test("[PATCH-20261215-1] [PATCH-20261214-1] a recovery keeps the two browsed batches and the retained row", async ({
  page,
}, testInfo) => {
  await seedDeadLetterCount(page, 41);
  await connect(page, ADMIN_TOKEN);
  await page.goto("/operations/notifications/deliveries");
  const list = page.getByRole("region", { name: "投递记录", exact: true });
  const cards = list.getByRole("listitem");
  await expect(cards).toHaveCount(20);
  await scrollToBottom(page);
  await expect(cards).toHaveCount(40);
  const firstId = (await cards.first().getAttribute("id"))!.replace(
    "notification-delivery-",
    "",
  );
  const beforeScroll = await page.evaluate(
    () => (document.scrollingElement ?? document.documentElement).scrollTop,
  );
  expect(beforeScroll).toBeGreaterThan(0);
  await recoverRow(page, cards.first());
  // Both browsed batches are read back before the result is located; the
  // retained row itself keeps the focus and the reading position.
  await expect(cards).toHaveCount(40);
  await expect(
    page.locator(`#notification-delivery-${firstId}`).getByRole("button", {
      name: "查看投递",
      exact: true,
    }),
  ).toBeFocused();
  await page.screenshot({
    path: testInfo.outputPath("delivery-recovery-retained-row.png"),
  });
});

test("[PATCH-20261215-1] [PATCH-20261214-1] a recovery row keeps its identity and focus in the rebuilt range", async ({
  page,
}, testInfo) => {
  await seedDeadLetterCount(page, 41);
  await connect(page, ADMIN_TOKEN);
  await page.goto("/operations/notifications/deliveries");
  const list = page.getByRole("region", { name: "投递记录", exact: true });
  const cards = list.getByRole("listitem");
  await expect(cards).toHaveCount(20);
  await scrollToBottom(page);
  await expect(cards).toHaveCount(40);
  const targetId = (await cards.nth(26).getAttribute("id"))!.replace(
    "notification-delivery-",
    "",
  );
  await recoverRow(page, cards.nth(26));
  // The rebuilt browsed range keeps the recovered row visible in place with
  // its new pending state and focuses it without jumping to the first row.
  await expect(cards).toHaveCount(40);
  const recovered = page.locator(`#notification-delivery-${targetId}`);
  await expect(recovered.getByText("待投递", { exact: true })).toBeVisible();
  const recoveredLink = recovered.getByRole("button", {
    name: "查看投递",
    exact: true,
  });
  await expect(recoveredLink).toBeFocused();
  await expect(recoveredLink).toBeInViewport({ ratio: 1 });
  await page.screenshot({
    path: testInfo.outputPath("delivery-recovery-retained-row-identity.png"),
  });
});

test("[PATCH-20261215-1] [PATCH-20261214-1] a held first read-back draws no false empty list", async ({
  page,
}, testInfo) => {
  await seedDeadLetterCount(page, 21);
  await connect(page, ADMIN_TOKEN);
  await page.goto("/operations/notifications/deliveries");
  const list = page.getByRole("region", { name: "投递记录", exact: true });
  const cards = list.getByRole("listitem");
  await expect(cards).toHaveCount(20);
  await scrollToBottom(page);
  await expect.poll(() => cards.count()).toBeGreaterThan(20);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = true;
  await page.route("**/api/notifications?*", async (route) => {
    if (held) {
      held = false;
      await gate;
    }
    await route.continue().catch(() => undefined);
  });
  await page.evaluate(() => {
    const target = window as unknown as { emptySeen?: boolean };
    target.emptySeen = false;
    const observer = new MutationObserver(() => {
      if (document.querySelector(".mf-notification-empty")) {
        target.emptySeen = true;
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  await recoverRow(page, cards.first());
  // Before the shared reveal this region is reserved, not "no deliveries".
  await expect(
    page.getByText("正在读回投递清单", { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as unknown as { emptySeen?: boolean }).emptySeen,
    ),
  ).toBe(false);
  release();
  await expect.poll(() => cards.count()).toBeGreaterThan(20);
  expect(
    await page.evaluate(
      () => (window as unknown as { emptySeen?: boolean }).emptySeen,
    ),
  ).toBe(false);
  await page.unroute("**/api/notifications?*");
  await page.screenshot({
    path: testInfo.outputPath("delivery-readback-reserved-region.png"),
  });
});

/* Controlled delivery list documents for the PATCH-20261215-1 cursor/restore
   journeys. The outer Python harness still owns the real session, route tree,
   assets and API writes; only the list read is bounded here to keep the exact
   batch population reproducible. */
function syntheticDeliveryItem(
  id: string,
  index: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const statuses = [
    "pending",
    "delivering",
    "retry",
    "delivered",
    "dead-letter",
  ];
  return {
    deliveryId: id,
    webhookId: "e2e-webhook",
    eventType: "task.failed",
    eventId: `task:${id}:failed`,
    status: statuses[index % statuses.length],
    attempts: index % 4,
    failureCategory: index % 5 === 4 ? "http_400" : null,
    responseStatus: index % 5 === 4 ? 400 : null,
    nextAttemptAt: "2026-12-17T00:24:00Z",
    createdAt: "2026-12-17T00:20:00Z",
    updatedAt: "2026-12-17T00:24:00Z",
    deliveredAt: null,
    ...overrides,
  };
}

function syntheticDeliveryItems(
  count: number,
  offset = 0,
): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, index) => {
    const order = offset + index;
    return syntheticDeliveryItem(
      `delivery-mixed-${String(order).padStart(3, "0")}`,
      order,
    );
  });
}

function syntheticDeliveryPage(
  cursor: string | null,
  items: readonly Record<string, unknown>[],
  pageSize = 20,
): { body: Record<string, unknown>; next: string | null } {
  const start =
    cursor === null
      ? 0
      : cursor.startsWith("cursor-mixed-")
        ? Number(cursor.slice("cursor-mixed-".length))
        : -1;
  if (start < 0 || start > items.length) {
    return {
      body: { error: { code: "invalid_request", message: "bad cursor" } },
      next: null,
    };
  }
  const slice = items.slice(start, start + pageSize);
  const nextIndex = start + slice.length;
  const next = nextIndex < items.length ? `cursor-mixed-${nextIndex}` : null;
  return {
    body: {
      limit: pageSize,
      status: null,
      items: slice,
      previous_cursor:
        start > 0 ? `cursor-mixed-${Math.max(0, start - pageSize)}` : null,
      next_cursor: next,
    },
    next,
  };
}

test("[PATCH-20261215-1] delivery first read is one request after session restore and keeps its failure for one manual retry", async ({
  page,
}) => {
  const listRequests: string[] = [];
  let failNext = false;
  await page.route("**/api/notifications?*", async (route) => {
    const url = route.request().url();
    listRequests.push(url);
    if (failNext) {
      failNext = false;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "service_unavailable" } }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        limit: 20,
        status: null,
        items: [syntheticDeliveryItem("delivery-first-read", 0)],
        previous_cursor: null,
        next_cursor: null,
      }),
    });
  });
  await connect(page, ADMIN_TOKEN);
  const path = "/operations/notifications/deliveries";
  const region = page.getByRole("region", { name: "投递记录", exact: true });
  const settle = async (action: () => Promise<unknown>) => {
    const before = listRequests.length;
    await action();
    await expect(region).toBeVisible();
    await page.waitForTimeout(180);
    return listRequests.length - before;
  };

  expect(await settle(() => page.goto(path))).toBe(1);
  expect(await settle(() => page.reload())).toBe(1);
  for (const search of [
    "?status=dead-letter",
    "?status=",
    "?status=unknown&status=pending",
  ]) {
    expect(await settle(() => page.goto(path + search))).toBe(1);
    await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
  }
  expect(
    await settle(async () => {
      await page.goto("/operations/notifications");
      await page.getByRole("link", { name: "投递记录", exact: true }).click();
    }),
  ).toBe(1);

  const signOut = await page.request.post("/api/auth/logout", {
    headers: { Origin: new URL(page.url()).origin },
    data: {},
  });
  expect(signOut.status()).toBe(200);
  expect(
    await settle(async () => {
      await page.goto(`${path}?status=dead-letter`);
      await submitSignIn(page, "admin");
    }),
  ).toBe(1);
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);

  failNext = true;
  const beforeFailure = listRequests.length;
  await page.goto(path);
  const retry = page.getByRole("button", { name: "重新读取", exact: true });
  await expect(retry).toBeVisible();
  await page.waitForTimeout(180);
  expect(listRequests.length - beforeFailure).toBe(1);
  await expect(
    page.locator("#notification-delivery-delivery-first-read"),
  ).toHaveCount(0);
  const beforeRetry = listRequests.length;
  await retry.click();
  await expect(
    page.locator("#notification-delivery-delivery-first-read"),
  ).toBeVisible();
  await page.waitForTimeout(180);
  expect(listRequests.length - beforeRetry).toBe(1);
  await page.unroute("**/api/notifications?*");
});

test("[PATCH-20261215-1] delivery settings returns rebuild only the browsed batches and continue from the next server cursor", async ({
  page,
}) => {
  const items = syntheticDeliveryItems(61);
  const requests: (string | null)[] = [];
  await page.route("**/api/notifications?*", async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    requests.push(cursor);
    const pageRead = syntheticDeliveryPage(cursor, items);
    await route.fulfill({
      status:
        cursor !== null && !cursor.startsWith("cursor-mixed-") ? 400 : 200,
      contentType: "application/json",
      body: JSON.stringify(pageRead.body),
    });
  });
  await connect(page, ADMIN_TOKEN);
  await page.goto("/operations/notifications/deliveries");
  const rows = page.locator("li[id^=notification-delivery-]");
  await expect(rows).toHaveCount(20);
  await scrollToBottom(page);
  await expect(rows).toHaveCount(40);
  const anchor = rows.nth(27);
  const anchorId = await anchor.getAttribute("id");
  await anchor.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(260);
  const anchorTop = await anchor.evaluate(
    (node) => node.getBoundingClientRect().top,
  );
  const allIds = () =>
    rows.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("id")));
  const twoBatchIds = await allIds();

  for (let visit = 0; visit < 2; visit += 1) {
    const before = requests.length;
    await page
      .getByRole("link", { name: "Configuration", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "系统设置", exact: true }),
    ).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
    await expect(rows).toHaveCount(40);
    await expect
      .poll(() => requests.slice(before))
      .toEqual([null, "cursor-mixed-20"]);
    await page.waitForTimeout(220);
    expect(requests.slice(before)).toEqual([null, "cursor-mixed-20"]);
    expect(await allIds()).toEqual(twoBatchIds);
    expect(
      Math.abs(
        (await anchor.evaluate((node) => node.getBoundingClientRect().top)) -
          anchorTop,
      ),
    ).toBeLessThanOrEqual(3);
  }

  // The query cache is stale after five seconds; the next tail still asks
  // only for the following cursor instead of rereading the restored batch.
  await page.waitForTimeout(5_200);
  let before = requests.length;
  await scrollToBottom(page);
  await expect(rows).toHaveCount(60);
  await expect.poll(() => requests.slice(before)).toEqual(["cursor-mixed-40"]);
  await page.waitForTimeout(160);
  expect(requests.slice(before)).toEqual(["cursor-mixed-40"]);

  before = requests.length;
  await scrollToBottom(page);
  await expect(rows).toHaveCount(61);
  await expect.poll(() => requests.slice(before)).toEqual(["cursor-mixed-60"]);
  await page.waitForTimeout(160);
  expect(requests.slice(before)).toEqual(["cursor-mixed-60"]);
  const completeIds = await allIds();
  expect(new Set(completeIds).size).toBe(61);

  // The final batch has no continuation: touching the bottom issues nothing.
  before = requests.length;
  await scrollToBottom(page);
  await page.waitForTimeout(260);
  expect(requests.slice(before)).toEqual([]);

  // Returning with three browsed batches rebuilds exactly those batches in
  // order and still stops at the real end.
  const beforeReturn = requests.length;
  await page.getByRole("link", { name: "Configuration", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "系统设置", exact: true }),
  ).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
  await expect(rows).toHaveCount(61);
  await expect
    .poll(() => requests.slice(beforeReturn))
    .toEqual([null, "cursor-mixed-20", "cursor-mixed-40", "cursor-mixed-60"]);
  await page.waitForTimeout(220);
  expect(requests.slice(beforeReturn)).toEqual([
    null,
    "cursor-mixed-20",
    "cursor-mixed-40",
    "cursor-mixed-60",
  ]);
  expect(await allIds()).toEqual(completeIds);
  before = requests.length;
  await scrollToBottom(page);
  await page.waitForTimeout(260);
  expect(requests.slice(before)).toEqual([]);
  expect(await page.locator("#" + anchorId!).count()).toBe(1);
  await page.unroute("**/api/notifications?*");
});

test("[PATCH-20261215-1] delivery restore keeps the operator's last read row across click, keyboard and failure", async ({
  page,
}) => {
  test.setTimeout(120_000);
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
  let scenario: Scenario = "first-click";
  let items = syntheticDeliveryItems(61);
  let phase = "initial";
  let failed = false;
  let releaseHold: (() => void) | undefined;
  let hold: Promise<void> | undefined;
  let prependOnRetry = false;
  const requests: (string | null)[] = [];
  await page.route("**/api/notifications?*", async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    requests.push(cursor);
    const userMode = userModes.has(scenario);
    const afterScrollFailure = afterScrollFailureModes.has(scenario);
    if (phase === "restore" && !userMode && !failed) {
      const failingCursor = scenario.startsWith("second")
        ? "cursor-mixed-20"
        : null;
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
    if (
      prependOnRetry &&
      phase === "retry" &&
      (cursor === null || cursor === "cursor-mixed-20")
    ) {
      items = [
        ...[0, 1, 2].map((index) =>
          syntheticDeliveryItem(`prepended-${index}`, index),
        ),
        ...syntheticDeliveryItems(61),
      ];
      prependOnRetry = false;
    }
    const pageRead = syntheticDeliveryPage(cursor, items);
    await route.fulfill({
      status:
        cursor !== null && !cursor.startsWith("cursor-mixed-") ? 400 : 200,
      contentType: "application/json",
      body: JSON.stringify(pageRead.body),
    });
  });
  await page.setViewportSize({ width: 1440, height: 620 });
  await connect(page, ADMIN_TOKEN);
  const writes: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/") && request.method() !== "GET") {
      writes.push(`${request.method()} ${url.pathname}`);
    }
  });
  const visibleAnchor = () =>
    page.evaluate(() => {
      const nodes = Array.from(
        document.querySelectorAll<HTMLElement>(
          "li[id^=notification-delivery-]",
        ),
      );
      for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        if (rect.height > 0 && rect.bottom > 0) {
          return { id: node.id, top: rect.top };
        }
      }
      return null;
    });
  const loadRows = async () => {
    await page.goto("/operations/notifications/deliveries");
    const rows = page.locator("li[id^=notification-delivery-]");
    await expect(rows).toHaveCount(20);
    await scrollToBottom(page);
    await expect(rows).toHaveCount(40);
    return rows;
  };
  const activationKey = (mode: Scenario): "click" | "space" | "enter" =>
    mode.endsWith("-space")
      ? "space"
      : mode.endsWith("-enter")
        ? "enter"
        : "click";

  for (const mode of [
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
    scenario = mode;
    phase = "initial";
    failed = false;
    const userMode = userModes.has(mode);
    const afterScrollFailure = afterScrollFailureModes.has(mode);
    prependOnRetry = !userMode;
    items = syntheticDeliveryItems(61);
    const rows = await loadRows();
    const anchorIndex = userMode || afterScrollFailure ? 20 : 27;
    const anchor = rows.nth(anchorIndex);
    const anchorId = await anchor.getAttribute("id");
    const anchorBlock = userMode || afterScrollFailure ? "start" : "center";
    await anchor.evaluate(
      (node, block: ScrollLogicalPosition) => node.scrollIntoView({ block }),
      anchorBlock,
    );
    await page.waitForTimeout(260);
    const originalTop = await anchor.evaluate(
      (node) => node.getBoundingClientRect().top,
    );
    const originalScroll = await page.evaluate(() => window.scrollY);
    expect(originalScroll).toBeGreaterThan(0);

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
    await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
    const configuration = page.getByRole("link", {
      name: "Configuration",
      exact: true,
    });

    if (userMode) {
      await expect(rows).toHaveCount(40);
      await expect(configuration).toBeFocused();
      await page.waitForTimeout(300);
      const beforeScroll = await page.evaluate(() => window.scrollY);
      if (mode === "wheel") {
        await page.mouse.move(720, 320);
        await page.mouse.wheel(0, -320);
        await expect
          .poll(() => page.evaluate(() => window.scrollY))
          .toBeLessThan(beforeScroll - 80);
      } else {
        if (mode === "arrow") {
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("ArrowDown");
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeGreaterThan(beforeScroll + 30);
        } else if (mode === "space") {
          await page.keyboard.press("Space");
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeGreaterThan(beforeScroll + 100);
        } else if (mode === "shift-space") {
          await page.keyboard.press("Shift+Space");
          await expect
            .poll(() => page.evaluate(() => window.scrollY))
            .toBeLessThan(beforeScroll - 100);
        } else if (mode === "pagedown") {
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
      if (mode === "first-arrow-fail") {
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        await expect
          .poll(() => page.evaluate(() => window.scrollY))
          .toBeGreaterThan(beforeScroll + 30);
      } else {
        await page.mouse.move(720, 320);
        await page.mouse.wheel(0, -320);
        await expect
          .poll(() => page.evaluate(() => window.scrollY))
          .toBeLessThan(beforeScroll - 80);
      }
      await page.waitForTimeout(450);
      const userAnchor = await visibleAnchor();
      expect(userAnchor).not.toBeNull();
      const retry = page.getByRole("button", {
        name: "重新读取",
        exact: true,
      });
      await expect(retry).toBeVisible();
      await expect(rows).toHaveCount(0);
      phase = "retry";
      const beforeRetry = requests.length;
      await retry.click();
      await expect(rows).toHaveCount(40);
      await expect
        .poll(() => requests.slice(beforeRetry))
        .toEqual([null, "cursor-mixed-20"]);
      const restored = page.locator(`#${userAnchor!.id}`);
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
    } else if (mode === "first-nomove") {
      const retry = page.getByRole("button", {
        name: "重新读取",
        exact: true,
      });
      await expect(retry).toBeVisible();
      await expect(rows).toHaveCount(0);
      await retry.focus();
      await page.keyboard.press("ArrowUp");
      phase = "retry";
      await page.keyboard.press("Space");
      await expect(rows).toHaveCount(40);
      const restored = page.locator(`#${anchorId}`);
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
      const retry = page.getByRole("button", { name: "重新读取", exact: true });
      await expect(retry).toBeVisible();
      await expect(rows).toHaveCount(0);
      const beforeRetry = requests.length;
      phase = "retry";
      const activation = activationKey(mode);
      if (activation === "space") {
        await retry.focus();
        await page.keyboard.press("Space");
      } else if (activation === "enter") {
        await retry.focus();
        await page.keyboard.press("Enter");
      } else {
        await retry.click();
      }
      await expect(rows).toHaveCount(40);
      await expect
        .poll(() => requests.slice(beforeRetry))
        .toEqual([null, "cursor-mixed-20"]);
      const retriedIds = await rows.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("id")),
      );
      expect(new Set(retriedIds).size).toBe(40);
      expect(retriedIds.slice(0, 3)).toEqual([
        "notification-delivery-prepended-0",
        "notification-delivery-prepended-1",
        "notification-delivery-prepended-2",
      ]);
      await expect(page.locator("#" + anchorId!)).toBeVisible();
      await expect
        .poll(async () =>
          Math.abs(
            (await page
              .locator("#" + anchorId!)
              .evaluate((node) => node.getBoundingClientRect().top)) -
              originalTop,
          ),
        )
        .toBeLessThanOrEqual(3);
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    }
    await page.waitForTimeout(160);
    if (!userMode) {
      // Full reload starts a fresh list from the first batch; the temporary
      // return anchor is gone and the prepended current rows come first.
      await page.reload();
      await expect(rows).toHaveCount(20);
      await expect(rows.first()).toHaveAttribute(
        "id",
        "notification-delivery-prepended-0",
      );
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    }
  }
  expect(writes).toEqual([]);
  await page.unroute("**/api/notifications?*");
});

test("[PATCH-20261215-1] [PATCH-20261214-2][Task65.1] read-only cards keep their facts without the retired diagnostics", async ({
  page,
}) => {
  const seeded = await page.request.post(
    `${BASE}/__harness__/seed-dead-letter-delivery`,
  );
  expect(seeded.ok()).toBeTruthy();
  const seededDelivery = (await seeded.json()) as {
    readonly deliveryId: string;
  };
  for (const viewport of [
    { width: 390, height: 520 },
    { width: 1280, height: 380 },
  ]) {
    await page.setViewportSize(viewport);
    await connect(page, ADMIN_TOKEN);
    const calls = recordApiCalls(page);
    const menu = page.getByRole("button", { name: "Open menu" });
    if (await menu.isVisible()) await menu.click();
    await page
      .getByRole("link", { name: "Notifications", exact: true })
      .click();
    const entry = page.locator("#notification-definition-operations-webhook");
    await entry.getByRole("button", { name: "查看定义", exact: true }).click();
    const view = page.getByRole("dialog", {
      name: "Webhook operations-webhook",
    });
    await expect(
      view.getByText("HTTPS 接收地址", { exact: true }),
    ).toBeVisible();
    await expect(view.getByText("订阅事件", { exact: true })).toBeVisible();
    await expect(view.getByText("请求超时", { exact: true })).toBeVisible();
    await expect(view).not.toContainText("诊断信息");
    await expect(
      view.getByRole("button", { name: "读取最新定义", exact: true }),
    ).toHaveCount(0);
    await expect(page).toHaveURL(/\/operations\/notifications$/);
    await view.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await page.getByRole("link", { name: "投递记录", exact: true }).click();
    const row = page.locator(
      `#notification-delivery-${seededDelivery.deliveryId}`,
    );
    await row.getByRole("button", { name: "查看投递", exact: true }).click();
    const delivery = page.getByRole("dialog", {
      name: `投递 ${seededDelivery.deliveryId}`,
    });
    await expect(delivery.getByText("最近结果", { exact: true })).toBeVisible();
    await expect(delivery).toContainText("接收端返回 HTTP 400");
    await expect(delivery).not.toContainText("诊断信息");
    await expect(
      delivery.getByRole("button", { name: "读取最新投递", exact: true }),
    ).toHaveCount(0);
    await delivery
      .getByRole("button", { name: "关闭通知卡片", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  }
});

test("[PATCH-20261215-1] [Task65.2] Notifications copies a Webhook through the editable form and writes only the reviewed copy", async ({
  page,
}) => {
  const api = recordApiCalls(page);
  const sourceId = "operations-webhook";
  const copyId = "operations-webhook-reviewed-copy";
  const copyUrl = "https://example.invalid/hooks/reviewed-copy";
  const readDefinitions = async () => {
    const response = await page.request.get(
      "/api/operations/notifications/webhooks",
    );
    expect(response.ok()).toBe(true);
    return (await response.json()) as {
      readonly activeConfiguration: { readonly revisionId: string } | null;
      readonly items: readonly {
        readonly id: string;
        readonly enabled: boolean;
        readonly url: string;
      }[];
    };
  };
  await connect(page, ADMIN_TOKEN);
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  const before = await readDefinitions();
  const beforeSource = before.items.find((item) => item.id === sourceId);
  expect(beforeSource).toBeDefined();
  const writesBefore = api.filter((call) => call.method !== "GET").length;

  // The list entry opens the editable copy form and fills it from the source.
  await page
    .locator(`#notification-definition-${sourceId}`)
    .getByRole("button", { name: "复制", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: `复制 Webhook ${sourceId}`,
  });
  await expect(dialog).toBeVisible();
  const identifier = dialog.getByLabel("标识符");
  await expect(identifier).toHaveValue(`${sourceId}-copy`);
  await expect(
    dialog.getByRole("switch", { name: "启用 Webhook" }),
  ).toBeDisabled();
  // Opening the card wrote nothing.
  expect(api.filter((call) => call.method !== "GET").length).toBe(writesBefore);

  // Change the identity, endpoint and events, then save explicitly.
  await identifier.fill(copyId);
  const events = dialog.getByRole("checkbox");
  const eventCount = await events.count();
  for (let index = 0; index < eventCount; index += 1) {
    const box = events.nth(index);
    if (await box.isChecked()) await box.uncheck();
  }
  await dialog.getByRole("checkbox").first().check();
  const address = dialog.getByLabel("HTTPS 接收地址");
  await address.fill(copyUrl);
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(address).toBeFocused();
  await expect(address).toHaveValue(copyUrl);
  await expect(identifier).toHaveValue(copyId);
  expect(api.filter((call) => call.method !== "GET")).toHaveLength(
    writesBefore,
  );
  expect(await readDefinitions()).toEqual(before);

  const save = dialog.getByRole("button", { name: "保存", exact: true });
  for (
    let tab = 0;
    tab < 20 &&
    !(await save.evaluate((button) => document.activeElement === button));
    tab += 1
  ) {
    await page.keyboard.press("Tab");
  }
  await expect(save).toBeFocused();

  const publish = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith(
        `/objects/webhooks/${sourceId}/copy`,
      ),
  );
  await page.keyboard.press("Enter");
  const published = await publish;
  expect(published.status()).toBe(200);
  const body = published.request().postDataJSON() as {
    readonly newId?: string;
    readonly expectedVersion?: number;
    readonly object?: { readonly id?: string; readonly enabled?: boolean };
  };
  expect(body.newId).toBe(copyId);
  expect(body.object).toMatchObject({ id: copyId, enabled: false });
  expect(typeof body.expectedVersion).toBe("number");

  // Saving closes the card, shows the short notice and reads the real list.
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText(`已保存停用副本「${copyId}」。`, { exact: true }),
  ).toBeVisible();
  const after = await readDefinitions();
  expect(after.activeConfiguration).not.toEqual(before.activeConfiguration);
  const copied = after.items.find((item) => item.id === copyId);
  expect(copied).toMatchObject({ enabled: false, url: copyUrl });
  // The source definition keeps the values it was read with: only the Active
  // identity of the projection moves with the new publication.
  const afterSource = after.items.find((item) => item.id === sourceId);
  expect(afterSource).toMatchObject({
    enabled: beforeSource?.enabled,
    url: beforeSource?.url,
  });
  expect(
    api.filter(
      (call) =>
        call.method !== "GET" &&
        call.path.endsWith(`/objects/webhooks/${sourceId}/copy`),
    ),
  ).toHaveLength(1);
  expect(
    api.filter((call) => call.method === "POST" && call.path.endsWith("/test")),
  ).toHaveLength(0);
  expect(api.filter((call) => call.path.startsWith("/api/jobs"))).toEqual([]);
  await expect(page.locator(`#notification-definition-${copyId}`)).toHaveClass(
    /mf-inventory-row-updated/,
  );
  // The published copy is placed directly after its source, both read back.
  await expect(
    page.locator(
      `#notification-definition-${sourceId} + #notification-definition-${copyId}`,
    ),
  ).toHaveCount(1);

  // A reloaded inventory reads the current Active only: no old notice and no
  // second copy request.
  await page.reload();
  await reconnectAtCurrentRoute(page, ADMIN_TOKEN);
  await expect(page).toHaveURL(/\/operations\/notifications$/);
  await expect(
    page.locator(`#notification-definition-${copyId}`),
  ).toBeVisible();
  await expect(
    page.getByText(`已保存停用副本「${copyId}」。`, { exact: true }),
  ).toHaveCount(0);
  expect(
    api.filter(
      (call) =>
        call.method !== "GET" &&
        call.path.endsWith(`/objects/webhooks/${sourceId}/copy`),
    ),
  ).toHaveLength(1);
});

const WEBHOOK_LIST = "/api/operations/notifications/webhooks";
const WEBHOOK_ADMIN = { Authorization: `Bearer ${ADMIN_TOKEN}` };

type DeliveryRecord = {
  readonly deliveryId: string;
  readonly status: string;
  readonly updatedAt: string;
};

/** Read every durable delivery through the real bounded cursor pages. */
async function readAllDeliveries(
  request: APIRequestContext,
  status?: string,
): Promise<DeliveryRecord[]> {
  const items: DeliveryRecord[] = [];
  let cursor: string | null = null;
  for (;;) {
    const query = new URLSearchParams({ limit: "100" });
    if (status !== undefined) query.set("status", status);
    if (cursor !== null) query.set("cursor", cursor);
    const response = await request.get(
      `${BASE}/api/notifications?${query.toString()}`,
      { headers: WEBHOOK_ADMIN },
    );
    expect(response.ok()).toBeTruthy();
    const page = (await response.json()) as {
      readonly items: readonly DeliveryRecord[];
      readonly next_cursor: string | null;
    };
    items.push(...page.items);
    if (page.next_cursor === null) break;
    cursor = page.next_cursor;
  }
  return items;
}

type WebhookBaseline = { revisionId: string; version: number };

async function activeWebhooks(request: APIRequestContext) {
  const response = await request.get(WEBHOOK_LIST, { headers: WEBHOOK_ADMIN });
  expect(response.ok()).toBe(true);
  return (await response.json()) as {
    activeConfiguration: WebhookBaseline;
    items: { id: string; enabled: boolean }[];
  };
}

function webhookObjects(active: WebhookBaseline) {
  return `/api/configuration/revisions/${active.revisionId}/objects/webhooks`;
}

async function publishWebhook(
  request: APIRequestContext,
  active: WebhookBaseline,
  id: string,
  options: { readonly url?: string; readonly enabled?: boolean } = {},
): Promise<WebhookBaseline> {
  const response = await request.post(webhookObjects(active), {
    headers: WEBHOOK_ADMIN,
    data: {
      expectedVersion: active.version,
      object: {
        id,
        url: options.url ?? `https://example.invalid/hooks/${id}`,
        secretEnv: "MEDIAFLOW_WEBHOOK_SECRET",
        events: ["task.completed"],
        enabled: options.enabled ?? false,
        timeoutSeconds: 10,
        maxAttempts: 5,
        baseRetrySeconds: 5,
        maxRetrySeconds: 300,
      },
    },
  });
  expect(response.status()).toBe(200);
  return (await response.json()) as WebhookBaseline;
}

/**
 * The fixed design's own confirmation record: `media-notify` receiving at the
 * HTTPS address shown in the pinned preview. Each layout case reuses the same
 * definition and only makes sure it is enabled.
 */
async function ensureDesignWebhook(
  request: APIRequestContext,
  id: string,
  url: string,
): Promise<void> {
  const listing = await activeWebhooks(request);
  const existing = listing.items.find((item) => item.id === id);
  if (existing === undefined) {
    await publishWebhook(request, listing.activeConfiguration, id, {
      url,
      enabled: true,
    });
    return;
  }
  if (existing.enabled) return;
  const current = (await activeWebhooks(request)).activeConfiguration;
  const response = await request.post(
    `${webhookObjects(current)}/${id}/enable`,
    {
      headers: WEBHOOK_ADMIN,
      data: { expectedVersion: current.version },
    },
  );
  expect(response.status()).toBe(200);
}

/**
 * Keep one harness definition inside the bounded inventory page.
 *
 * A previous journey fills the 100-row page with its own fixtures, so a later
 * definition published at the end would fall outside the page the browser
 * reads. The old rows are removed through the same checked DELETE command the
 * product uses, so this fixture never invents a second removal path.
 */
async function keepWebhookVisible(
  request: APIRequestContext,
  keep: readonly string[],
): Promise<void> {
  // The shared sequence may already hold almost the whole 100-row page. This
  // journey only needs its own rows plus the standing fixture, so prune well
  // below the bound and never remove the fixture later tests read.
  const retained = [...keep, "operations-webhook"];
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const page = await activeWebhooks(request);
    if (page.items.length <= 96) return;
    const victims = page.items
      .map((item) => item.id)
      .filter((id) => !retained.includes(id))
      .slice(0, Math.max(1, page.items.length - 96));
    if (victims.length === 0) return;
    for (const id of victims) {
      const current = (await activeWebhooks(request)).activeConfiguration;
      const removed = await request.delete(`${webhookObjects(current)}/${id}`, {
        headers: WEBHOOK_ADMIN,
        data: { expectedVersion: current.version },
      });
      expect([200, 404]).toContain(removed.status());
    }
  }
  throw new Error("the harness inventory could not be bounded");
}

async function openWebhooks(page: Page) {
  await connect(page, ADMIN_TOKEN);
  await enterWebhooks(page);
}

async function enterWebhooks(page: Page) {
  const menu = page.getByRole("button", { name: "Open menu" });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/notifications$/);
}

function webhookRow(page: Page, id: string) {
  return page.locator(`#notification-definition-${id}`);
}

async function openNewWebhook(page: Page, id: string) {
  await page.getByRole("button", { name: "新建 Webhook" }).click();
  const form = page.getByRole("dialog", { name: "新建 Webhook" });
  await form.getByLabel("标识符").fill(id);
  await form
    .getByLabel("HTTPS 接收地址")
    .fill(`https://example.invalid/hooks/${id}`);
  await form.getByLabel("密钥环境变量").fill("MEDIAFLOW_WEBHOOK_SECRET");
  await form.getByRole("checkbox").first().check();
  return form;
}

async function startWebhookRollbackHarness(request: APIRequestContext) {
  const root = resolve(process.cwd(), "..");
  const python = join(root, ".venv", "bin", "python");
  const dir = await mkdtemp(join(tmpdir(), "mediaflow-webhook-rollback-"));
  const database = join(dir, "operations.sqlite3");
  const port = "4218";
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(
    python,
    [
      join(root, "scripts", "operations_inventory_harness.py"),
      "--port",
      port,
      "--database",
      database,
    ],
    { cwd: root, stdio: ["ignore", "ignore", "inherit"] },
  );
  const exited = once(server, "exit");
  const executeSql = (sql: string) =>
    promisify(execFile)(python, [
      "-c",
      "import sqlite3, sys; sqlite3.connect(sys.argv[1]).execute(sys.argv[2])",
      database,
      sql,
    ]);
  const close = async () => {
    server.kill();
    await exited;
    await rm(dir, { recursive: true, force: true });
  };
  try {
    await expect
      .poll(async () => {
        try {
          return (await request.get(`${base}/__harness__/health`)).ok();
        } catch {
          return false;
        }
      })
      .toBe(true);
    return { base, executeSql, close };
  } catch (error) {
    await close();
    throw error;
  }
}

test.describe("Webhook save failure recovery", () => {
  let harness: Awaited<ReturnType<typeof startWebhookRollbackHarness>>;
  test.beforeAll(async ({ request }) => {
    harness = await startWebhookRollbackHarness(request);
  });
  test.afterAll(async () => {
    await harness?.close();
  });

  for (const { mode, rollback, scheme, short } of [
    { mode: "new", rollback: true, scheme: "light", short: false },
    { mode: "edit", rollback: true, scheme: "dark", short: false },
    { mode: "copy", rollback: true, scheme: "light", short: true },
  ] as const) {
    const failure = rollback ? "SQLite rollback" : "session storage refusal";
    test(`[Task65.2] ${mode} shows ${failure} at the scroll end in ${scheme} ${short ? "short" : "narrow"} view`, async ({
      page,
    }, testInfo) => {
      const { base, executeSql } = harness;
      const source = "operations-webhook";
      const target =
        mode === "edit"
          ? source
          : `save-recovery-${mode}-${rollback ? "db" : "browser"}`;
      const read = async (path: string) => {
        const response = await page.request.get(`${base}${path}`, {
          headers: WEBHOOK_ADMIN,
        });
        expect(response.ok()).toBe(true);
        return response.json();
      };
      const inventory = () => read(WEBHOOK_LIST);
      const definition = async (id: string) =>
        (await read(`${WEBHOOK_LIST}/${id}`)).webhook;

      await page.goto(base);
      await submitSignIn(page, accountForToken(ADMIN_TOKEN));
      await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
      await page.goto(`${base}/configuration`);
      await page.getByRole("button", { name: "外观设置", exact: true }).click();
      await page
        .getByRole("radio", {
          name: scheme === "dark" ? /影院深色/ : /通透浅色/,
        })
        .check();
      await expect(page.locator("html")).toHaveAttribute(
        "data-appearance-scheme",
        scheme,
      );
      await page.setViewportSize(
        short ? { width: 1280, height: 380 } : { width: 390, height: 520 },
      );
      await enterWebhooks(page);

      if (mode === "new") {
        await openNewWebhook(page, target);
      } else {
        await webhookRow(page, source)
          .getByRole("button", {
            name: mode === "edit" ? "编辑定义" : "复制",
            exact: true,
          })
          .click();
      }
      const title =
        mode === "new"
          ? "新建 Webhook"
          : `${mode === "edit" ? "编辑" : "复制"} Webhook ${source}`;
      const card = page.getByRole("dialog", { name: title });
      const save = card.getByRole("button", { name: "保存", exact: true });
      const identifier = card.getByLabel("标识符");
      const address = card.getByLabel("HTTPS 接收地址");
      const attempts = card.getByLabel("最大尝试次数", { exact: true });
      const receiver = `https://example.invalid/hooks/${target}-${rollback ? "db" : "browser"}`;
      if (mode === "copy") await identifier.fill(target);
      await address.fill(receiver);
      await card.locator("summary", { hasText: "超时与重试" }).click();
      await attempts.fill("7");
      const scroll = card.locator(".mf-notification-form-scroll");
      await scroll.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      const offset = await webhookFormScrollTop(card);
      expect(offset).toBeGreaterThan(0);
      await expect(card.getByLabel("最大重试间隔（秒）")).toBeInViewport({
        ratio: 1,
      });

      const before = await inventory();
      const sourceBefore = await definition(source);
      const path = `${webhookObjects(before.activeConfiguration)}${mode === "new" ? "" : `/${source}${mode === "copy" ? "/copy" : ""}`}`;
      const method = mode === "edit" ? "PUT" : "POST";
      const calls = recordApiCalls(page);
      const writes = () => calls.filter((call) => call.method !== "GET");
      const saveReply = () =>
        page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === path &&
            response.request().method() === method,
        );
      const restoreSql = "DROP TRIGGER IF EXISTS fail_webhook_activation";
      const restoreStorage = rollback
        ? null
        : await page.evaluateHandle(() => {
            const set = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
              if (
                this === sessionStorage &&
                key.startsWith("mediaflow.notification.apply-pending:")
              ) {
                throw new DOMException("fixture quota", "QuotaExceededError");
              }
              set.call(this, key, value);
            };
            return () => {
              Storage.prototype.setItem = set;
            };
          });
      try {
        if (rollback) {
          await executeSql(`
            CREATE TRIGGER fail_webhook_activation
            BEFORE INSERT ON configuration_change_audits
            WHEN NEW.action = 'activate'
            BEGIN SELECT RAISE(ABORT, 'fixture activation audit failure'); END
          `);
        }
        const pending = rollback ? saveReply() : null;
        await save.click();
        if (pending !== null) {
          const refused = await pending;
          expect(refused.status()).toBe(503);
          expect(await refused.json()).toMatchObject({
            error: {
              code: "webhook_persistence_failed",
              details: { durableState: "active_preserved" },
            },
          });
        }
        const feedback = card.getByRole("alert").filter({
          hasText: rollback ? "本次未保存" : "本次未提交，没有写入",
        });
        const detail = feedback.getByText(
          rollback
            ? /配置写入已回滚，原配置仍生效。.*恢复配置数据库写入/
            : /浏览器无法保存核对信息。.*恢复此站点的会话存储/,
        );
        const close = feedback.getByRole("button", { name: "关闭提示" });
        await expect(feedback).toHaveCSS("opacity", "1");
        await expect(feedback).toBeInViewport({ ratio: 1 });
        await expect(detail).toBeInViewport({ ratio: 1 });
        await expect(close).toBeFocused();
        if (!rollback && mode === "edit") {
          await save.click();
          await expect(close).toBeFocused();
        }
        await expect(identifier).toHaveValue(target);
        await expect(address).toHaveValue(receiver);
        await expect(attempts).toHaveValue("7");
        expect(await webhookFormScrollTop(card)).toBe(offset);
        const after = await inventory();
        expect(after.activeConfiguration).toEqual(before.activeConfiguration);
        expect(after.items).toEqual(before.items);
        expect(await definition(source)).toEqual(sourceBefore);
        expect(writes()).toEqual(
          rollback ? [{ method, path, search: "" }] : [],
        );
        await page.screenshot({
          path: testInfo.outputPath(
            `${mode}-${rollback ? "rollback" : "preflight"}.png`,
          ),
          animations: "disabled",
        });

        if (rollback) await executeSql(restoreSql);
        else await restoreStorage!.evaluate((restore) => restore());
        await page.keyboard.press("Enter");
        await expect(feedback).toHaveCount(0);
        const recheck = card.getByRole("button", {
          name: "重新读取",
          exact: true,
        });
        await expect(recheck).toBeVisible();
        await expect(recheck).toBeFocused();
        expect(await webhookFormScrollTop(card)).toBe(offset);
        expect(writes()).toHaveLength(rollback ? 1 : 0);

        const checkedRead = page.waitForResponse(
          (response) =>
            response.request().method() === "GET" &&
            (mode === "new"
              ? new URL(response.url()).pathname === WEBHOOK_LIST
              : new URL(response.url()).pathname ===
                `${WEBHOOK_LIST}/${source}`),
        );
        await page.keyboard.press("Enter");
        expect((await checkedRead).status()).toBe(200);
        await expect(save).toBeEnabled();
        await expect(save).toBeFocused();

        const accepted = saveReply();
        await page.keyboard.press("Enter");
        expect((await accepted).status()).toBe(200);
        await expect(card).toHaveCount(0);
        await expect(webhookRow(page, target)).toBeVisible();
        expect((await inventory()).activeConfiguration.revisionId).not.toBe(
          before.activeConfiguration.revisionId,
        );
        expect(await definition(target)).toMatchObject({
          url: receiver,
          maxAttempts: 7,
        });
        expect(writes()).toEqual(
          Array.from({ length: rollback ? 2 : 1 }, () => ({
            method,
            path,
            search: "",
          })),
        );
      } finally {
        if (rollback) await executeSql(restoreSql);
        else await restoreStorage!.dispose();
      }
    });
  }
});

for (const mode of ["new", "copy"] as const) {
  test(`[PATCH-20261215-1] [Task65.2] ${mode} keeps Save clickable for a locally invalid timeout in collapsed settings`, async ({
    page,
    request,
  }, testInfo) => {
    const source = "operations-webhook";
    const target = `local-timeout-${mode}`;
    const before = await activeWebhooks(request);
    const definition = async (id: string) => {
      const response = await request.get(`${WEBHOOK_LIST}/${id}`, {
        headers: WEBHOOK_ADMIN,
      });
      expect(response.ok()).toBe(true);
      const {
        id: webhookId,
        url,
        secretEnv,
        events,
        enabled,
        timeoutSeconds,
        maxAttempts,
        baseRetrySeconds,
        maxRetrySeconds,
      } = (await response.json()).webhook;
      return {
        id: webhookId,
        url,
        secretEnv,
        events,
        enabled,
        timeoutSeconds,
        maxAttempts,
        baseRetrySeconds,
        maxRetrySeconds,
      };
    };
    const original = await definition(source);
    await page.setViewportSize({ width: 390, height: 520 });
    await openWebhooks(page);
    await expect(page.locator("html")).toHaveAttribute(
      "data-appearance-scheme",
      "dark",
    );

    const calls = recordApiCalls(page);
    const writes = () => calls.filter((call) => call.method !== "GET");
    if (mode === "new") {
      await openNewWebhook(page, target);
    } else {
      await webhookRow(page, source)
        .getByRole("button", { name: "复制", exact: true })
        .click();
    }
    const card = page.getByRole("dialog", {
      name: mode === "new" ? "新建 Webhook" : `复制 Webhook ${source}`,
    });
    const identifier = card.getByLabel("标识符");
    await identifier.fill("not a valid id");
    await identifier.press("Tab");
    const save = card.getByRole("button", { name: "保存", exact: true });
    // Format errors keep the primary action clickable; the click stays in
    // the card, locates the field and writes nothing.
    await expect(save).toBeEnabled();
    await expect(identifier).toHaveAttribute("aria-invalid", "true");
    await save.click();
    await expect(identifier).toBeFocused();
    await expect(identifier).toHaveAttribute("aria-invalid", "true");
    expect(writes()).toEqual([]);
    await identifier.fill(target);
    await expect(save).toBeEnabled();

    const summary = card.locator("summary").filter({ hasText: "超时与重试" });
    const advanced = summary.locator("..");
    const timeout = card.getByLabel("请求超时（秒）", { exact: true });
    await summary.press("Enter");
    await timeout.fill("0");
    await summary.press("Enter");
    await expect(advanced).not.toHaveAttribute("open");
    await expect(save).toBeInViewport({ ratio: 1 });
    await expect(save).toBeEnabled();
    expect(writes()).toEqual([]);
    expect(await activeWebhooks(request)).toEqual(before);
    await page.screenshot({
      path: testInfo.outputPath(`${mode}-local-invalid-collapsed.png`),
      animations: "disabled",
    });

    await page.keyboard.press("Enter");
    await expect(advanced).toHaveAttribute("open", "");
    await page.keyboard.press("Tab");
    await expect(timeout).toBeFocused();
    await expect(timeout).toHaveValue("0");
    await expect(timeout).toHaveAttribute("aria-invalid", "true");
    const range = "超时必须在 0.1 到 120 秒之间";
    await expect(timeout).toHaveAccessibleDescription(range);
    const hint = card.getByText(range, { exact: true });
    await hint.scrollIntoViewIfNeeded();
    await expect(hint).toBeInViewport({ ratio: 1 });
    await expect(timeout).toBeInViewport({ ratio: 1 });
    await expect(timeout).toBeFocused();
    await expect(save).toBeEnabled();
    await page.screenshot({
      path: testInfo.outputPath(`${mode}-local-invalid-field.png`),
      animations: "disabled",
    });

    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText("10");
    await expect(timeout).toHaveAttribute("aria-invalid", "false");
    await expect(save).toBeEnabled();
    expect(writes()).toEqual([]);
    const path = `${webhookObjects(before.activeConfiguration)}${mode === "copy" ? `/${source}/copy` : ""}`;
    const reply = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === path &&
        response.request().method() === "POST",
    );
    await save.press("Enter");
    expect((await reply).status()).toBe(200);
    await expect(card).toHaveCount(0);
    await expect(webhookRow(page, target)).toBeVisible();
    const after = await activeWebhooks(request);
    expect(after.activeConfiguration.revisionId).not.toBe(
      before.activeConfiguration.revisionId,
    );
    const enabled = mode === "new";
    expect(after.items.filter(({ id }) => id === target)).toEqual([
      expect.objectContaining({ id: target, enabled }),
    ]);
    expect(await definition(target)).toMatchObject({
      timeoutSeconds: 10,
      enabled,
    });
    expect(await definition(source)).toEqual(original);
    expect(writes()).toEqual([{ method: "POST", path, search: "" }]);
  });
}

for (const { mode, dropReply } of [
  { mode: "edit", dropReply: false },
  { mode: "new", dropReply: false },
  { mode: "copy", dropReply: false },
  { mode: "edit", dropReply: true },
] as const) {
  test(`[PATCH-20261215-1] [PATCH-20261214-2][Task65.2] ${mode} associates a rejected timeout with its field before explicit correction${dropReply ? " after a lost reply" : ""}`, async ({
    page,
    request,
  }, testInfo) => {
    const target = `repair-timeout-${mode}${dropReply ? "-receipt" : ""}`;
    const source = mode === "edit" ? target : "operations-webhook";
    const initial = (await activeWebhooks(request)).activeConfiguration;
    if (mode === "edit") await publishWebhook(request, initial, source);
    const before = await activeWebhooks(request);
    const readDefinition = async (id: string) => {
      const response = await request.get(`${WEBHOOK_LIST}/${id}`, {
        headers: WEBHOOK_ADMIN,
      });
      expect(response.ok()).toBe(true);
      return (await response.json()).webhook;
    };
    const original = await readDefinition(source);

    await connect(page, ADMIN_TOKEN);
    if (mode === "copy") {
      await page.goto("/configuration");
      await page.getByRole("button", { name: "外观设置", exact: true }).click();
      await page.getByRole("radio", { name: /通透浅色/ }).check();
    }
    await expect(page.locator("html")).toHaveAttribute(
      "data-appearance-scheme",
      mode === "copy" ? "light" : "dark",
    );
    await page.setViewportSize(
      mode === "copy"
        ? { width: 1280, height: 380 }
        : { width: 390, height: 520 },
    );
    await enterWebhooks(page);
    if (mode === "new") {
      await openNewWebhook(page, target);
    } else {
      await webhookRow(page, source)
        .getByRole("button", {
          name: mode === "edit" ? "编辑定义" : "复制",
          exact: true,
        })
        .click();
    }
    const card = page.getByRole("dialog", {
      name:
        mode === "new"
          ? "新建 Webhook"
          : `${mode === "edit" ? "编辑" : "复制"} Webhook ${source}`,
    });
    const identifier = card.getByLabel("标识符");
    if (mode === "copy") await identifier.fill(target);
    const address = card.getByLabel("HTTPS 接收地址");
    const receiver = `https://example.invalid/hooks/${target}-retained`;
    await address.fill(receiver);
    const advanced = card.locator("details").filter({ hasText: "超时与重试" });
    const summary = advanced.locator("summary");
    await summary.click();
    const timeout = card.getByLabel("请求超时（秒）", { exact: true });
    await timeout.fill("0.05");
    if (mode === "copy") await summary.click();
    else await card.getByLabel("最大重试间隔（秒）").scrollIntoViewIfNeeded();
    const save = card.getByRole("button", { name: "保存", exact: true });
    const path = `${webhookObjects(before.activeConfiguration)}${mode === "new" ? "" : `/${source}${mode === "copy" ? "/copy" : ""}`}`;
    const method = mode === "edit" ? "PUT" : "POST";
    const calls = recordApiCalls(page);
    const writes = () => calls.filter((call) => call.method !== "GET");
    const reply = () =>
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === path &&
          response.request().method() === method,
      );
    const receiptRead = dropReply
      ? page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
            "/api/system/settings/reconcile",
        )
      : null;
    let rejectedWrite:
      { status: number; error: unknown; submissionId: string } | undefined;
    if (dropReply) {
      await page.route(
        path,
        async (route) => {
          const actual = await route.fetch();
          rejectedWrite = {
            status: actual.status(),
            error: (await actual.json()).error,
            submissionId: route.request().postDataJSON().submissionId,
          };
          await route.abort("connectionreset");
        },
        { times: 1 },
      );
    }
    const pending = dropReply ? null : reply();
    await save.press("Enter");
    if (pending !== null) {
      const response = await pending;
      rejectedWrite = {
        status: response.status(),
        error: (await response.json()).error,
        submissionId: response.request().postDataJSON().submissionId,
      };
    }
    const reconciled = await receiptRead;
    expect(rejectedWrite?.status).toBe(400);
    expect(rejectedWrite?.error).toMatchObject({
      code: "invalid_request",
      details: { field: "timeoutSeconds" },
    });
    const submissionId = rejectedWrite!.submissionId;
    const receipt =
      reconciled ??
      (await page.request.get(
        `/api/system/settings/reconcile?submissionId=${submissionId}`,
      ));
    expect(receipt.ok()).toBe(true);
    expect(await receipt.json()).toMatchObject({
      state: "NOT_COMMITTED",
      webhookReceipt: {
        code: "invalid_request",
        field: "timeoutSeconds",
        objectId: target,
      },
    });

    const message = "请求超时必须在 0.1 至 120 秒之间。";
    const feedback = card.getByRole("alert").filter({ hasText: "本次未保存" });
    const close = feedback.getByRole("button", { name: "关闭提示" });
    await expect(feedback).toHaveCSS("opacity", "1");
    await expect(
      feedback.getByText(`${message} 输入已保留。`, { exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await expect(close).toBeFocused();
    await expect(advanced).toHaveAttribute("open", "");
    await expect(timeout).toHaveValue("0.05");
    await expect(timeout).toHaveAttribute("aria-invalid", "true");
    await expect(timeout).toHaveAccessibleDescription(message);
    await expect(save).toBeEnabled();
    expect(await activeWebhooks(request)).toEqual(before);
    expect(await readDefinition(source)).toEqual(original);
    expect(writes()).toEqual([{ method, path, search: "" }]);
    await page.screenshot({
      path: testInfo.outputPath(`${mode}-timeout-refusal.png`),
      animations: "disabled",
    });

    await page.keyboard.press("Enter");
    await expect(feedback).toHaveCount(0);
    await expect(timeout).toBeFocused();
    await expect(timeout).toBeInViewport({ ratio: 1 });
    await expect(timeout).toHaveAccessibleDescription(message);
    await expect(card.getByText(message, { exact: true })).toBeInViewport({
      ratio: 1,
    });
    await page.keyboard.press("Shift+Tab");
    await expect(summary).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(timeout).toBeFocused();
    await page.screenshot({
      path: testInfo.outputPath(`${mode}-timeout-field.png`),
      animations: "disabled",
    });
    await expect(address).toHaveValue(receiver);
    await expect(identifier).toHaveValue(target);
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText("0.1");
    await expect(timeout).toHaveAttribute("aria-invalid", "false");
    await expect(timeout).not.toHaveAttribute("aria-describedby");
    await expect(save).toBeEnabled();
    expect(writes()).toHaveLength(1);
    const accepted = reply();
    await save.press(mode === "copy" ? "Space" : "Enter");
    const saved = await accepted;
    expect(saved.status()).toBe(200);
    expect(saved.request().postDataJSON().submissionId).not.toBe(submissionId);
    await expect(card).toHaveCount(0);
    await expect(webhookRow(page, target)).toBeVisible();
    expect(await readDefinition(target)).toMatchObject({
      url: receiver,
      timeoutSeconds: 0.1,
    });
    expect(
      (await activeWebhooks(request)).activeConfiguration.revisionId,
    ).not.toBe(before.activeConfiguration.revisionId);
    expect(writes()).toEqual(
      Array.from({ length: 2 }, () => ({ method, path, search: "" })),
    );
  });
}

interface WebhookSaveFrame {
  label: string | null;
  fill: string;
  color: string;
  focused: boolean;
}

interface WebhookSaveMotion {
  silentFrame?: WebhookSaveFrame;
  progressFrame?: WebhookSaveFrame;
  progress?: number;
  confirmed?: number;
  readback?: number;
  exit?: { at: number; locked: boolean; duration: number | undefined };
  removed?: number;
}

async function watchWebhookSave(saveButton: Locator, observeHandoff = false) {
  const page = saveButton.page();
  await saveButton.evaluate(
    (save: HTMLButtonElement, observeNetwork: boolean) => {
      const body = document.body as HTMLElement & {
        webhookSaveMotion: WebhookSaveMotion;
      };
      const element = save.closest(".mf-modal-card")!;
      const layer = save.closest(".mf-modal-layer")!;
      const motion = (body.webhookSaveMotion = {} as WebhookSaveMotion);
      const readFrame = (): WebhookSaveFrame => {
        const style = getComputedStyle(save);
        return {
          label: save.getAttribute("aria-label"),
          fill: style.backgroundColor,
          color: style.color,
          focused: document.activeElement === save,
        };
      };
      let start = 0;
      save.addEventListener(
        "click",
        () => {
          start = performance.now();
        },
        {
          capture: true,
          once: true,
        },
      );
      if (observeNetwork) {
        const previousFetch = window.fetch;
        window.fetch = async (input, init) => {
          const requestUrl =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          const method =
            init?.method ?? (input instanceof Request ? input.method : "GET");
          const url = new URL(requestUrl, window.location.href);
          const requestStart = performance.now();
          const response = await previousFetch(input, init);
          const requestEnd = performance.now();
          if (start > 0 && requestStart >= start) {
            if (
              response.ok &&
              ((method !== "GET" &&
                url.pathname.includes("/objects/webhooks")) ||
                (method === "GET" &&
                  url.pathname === "/api/system/settings/reconcile"))
            ) {
              motion.confirmed ??= requestEnd - start;
            } else if (
              method === "GET" &&
              url.pathname === "/api/operations/notifications/webhooks"
            ) {
              motion.readback ??= requestStart - start;
            }
          }
          return response;
        };
        (
          window as unknown as { __restoreWebhookFetch?: () => void }
        ).__restoreWebhookFetch = () => {
          window.fetch = previousFetch;
        };
      }
      const observer = new MutationObserver(() => {
        if (!start) return;
        const at = performance.now() - start;
        const unavailable =
          save.getAttribute("aria-disabled") === "true" || save.disabled;
        if (save.getAttribute("aria-busy") === "true") {
          motion.progress ??= at;
          motion.progressFrame ??= readFrame();
        } else if (unavailable) {
          motion.silentFrame ??= readFrame();
        }
        if (
          layer.classList.contains("mf-modal-layer-exiting") &&
          !motion.exit
        ) {
          motion.exit = {
            at,
            locked:
              unavailable &&
              [...element.querySelectorAll("input, button")].every(
                (control) => control === save || control.matches(":disabled"),
              ),
            duration: element
              .getAnimations()
              .find(
                (animation) =>
                  animation instanceof CSSAnimation &&
                  animation.animationName === "mf-automation-create-exit",
              )
              ?.effect?.getTiming().duration as number | undefined,
          };
        }
        if (!layer.isConnected) {
          motion.removed = at;
          observer.disconnect();
        }
      });
      observer.observe(body, {
        attributes: true,
        childList: true,
        subtree: true,
      });
    },
    observeHandoff,
  );
  return () =>
    page.locator("body").evaluate((body) => {
      const restrained = window as unknown as {
        __restoreWebhookFetch?: () => void;
      };
      restrained.__restoreWebhookFetch?.();
      delete restrained.__restoreWebhookFetch;
      return (body as HTMLElement & { webhookSaveMotion: WebhookSaveMotion })
        .webhookSaveMotion;
    });
}

function expectWebhookExit(motion: WebhookSaveMotion) {
  expect(motion.exit).toMatchObject({ locked: true, duration: 200 });
  expect(motion.removed! - motion.exit!.at).toBeGreaterThanOrEqual(175);
}

async function expectNextWebhookCard(
  card: Locator,
  title: string,
  previousNotice: Locator,
) {
  await expect(
    card.getByRole("heading", { name: title, exact: true }),
  ).toBeInViewport({
    ratio: 1,
  });
  await expect(
    card.getByRole("button", { name: "关闭通知卡片" }),
  ).toBeInViewport({
    ratio: 1,
  });
  expect(await previousNotice.count()).toBe(0);
}

for (const scheme of ["dark", "light"] as const) {
  for (const viewport of [
    { width: 1280, height: 800, label: "desktop" },
    { width: 390, height: 520, label: "narrow" },
    { width: 1280, height: 380, label: "short" },
  ] as const) {
    test(`[PATCH-20261215-1] [Task65.2] three Webhook forms share the ${scheme} ${viewport.label} layout and exit before Active readback`, async ({
      page,
      request,
    }, testInfo) => {
      const slow = viewport.label === "narrow";
      const reduced = scheme === "light" && viewport.label === "short";
      await page.emulateMedia({
        reducedMotion: reduced ? "reduce" : "no-preference",
      });
      await connect(page, ADMIN_TOKEN);
      await page.goto("/configuration");
      await page.getByRole("button", { name: "外观设置", exact: true }).click();
      await page
        .getByRole("radio", {
          name: scheme === "dark" ? /影院深色/ : /通透浅色/,
        })
        .check();
      await expect(page.locator("html")).toHaveAttribute(
        "data-appearance-scheme",
        scheme,
      );
      await page.setViewportSize(viewport);
      await enterWebhooks(page);

      const calls = recordApiCalls(page);
      const writes = () =>
        calls.filter(
          (call) =>
            call.method !== "GET" && call.path.includes("/objects/webhooks"),
        );
      if (slow) {
        await page.route(
          /\/api\/configuration\/revisions\/[^/]+\/objects\/webhooks(?:\/.*)?$/,
          async (route) => {
            if (!["PUT", "POST"].includes(route.request().method()))
              return route.continue();
            const response = await route.fetch();
            // Only the reply is held; the actual SQLite-backed API performs the write.
            await new Promise((release) => setTimeout(release, 1_200));
            await route.fulfill({ response });
          },
        );
      }

      const id = `form-${scheme}-${viewport.label}`;
      const originalUrl = `https://example.invalid/hooks/${id}`;
      const editedUrl = `${originalUrl}-edited`;
      const notices = {
        new: page.getByText(`已新建 Webhook「${id}」。`, { exact: true }),
        edit: page.getByText(`已保存 Webhook「${id}」。`, { exact: true }),
        copy: page.getByText(`已保存停用副本「${id}-copy」。`, { exact: true }),
      };
      for (const mode of ["new", "edit", "copy"] as const) {
        const targetId = mode === "copy" ? `${id}-copy` : id;
        const row = webhookRow(page, id);
        const opener = row.getByRole("button", {
          name: mode === "edit" ? "编辑定义" : "复制",
          exact: true,
        });
        const card =
          mode === "new"
            ? await openNewWebhook(page, id)
            : page.getByRole("dialog", {
                name: `${mode === "edit" ? "编辑" : "复制"} Webhook ${id}`,
              });
        const address = card.getByLabel("HTTPS 接收地址");
        const url =
          mode === "edit"
            ? editedUrl
            : mode === "copy"
              ? `${originalUrl}-copy`
              : originalUrl;
        if (mode !== "new") {
          const previousNotice = notices[mode === "edit" ? "new" : "edit"];
          await expect(previousNotice).toBeVisible();
          await opener.click();
          await expectNextWebhookCard(
            card,
            mode === "edit" ? "编辑定义" : "复制 Webhook",
            previousNotice,
          );
          await address.fill(url);
        }
        await expect(card.getByLabel("标识符")).toHaveValue(targetId);
        const footer = card.locator(".mf-modal-footer");
        const cancel = footer.getByRole("button", {
          name: "取消",
          exact: true,
        });
        const save = footer.getByRole("button", { name: "保存", exact: true });
        await expect(cancel).toBeInViewport({ ratio: 1 });
        await expect(save).toBeInViewport({ ratio: 1 });
        const switchControl = card.getByRole("switch", {
          name: "启用 Webhook",
        });
        if (mode === "copy") {
          await expect(footer.getByText("副本固定停用。")).toBeInViewport({
            ratio: 1,
          });
          await expect(switchControl).toBeDisabled();
          await expect(switchControl).not.toBeChecked();
        }
        const summary = card.locator("summary", { hasText: "超时与重试" });
        await expect(card.getByLabel("最大尝试次数")).toBeHidden();
        const scrolls =
          viewport.label === "short" ||
          (viewport.label === "narrow" && mode === "copy");
        if (!scrolls) {
          await expect(summary).toBeInViewport({ ratio: 1 });
          await expect(switchControl).toBeInViewport({ ratio: 1 });
        }
        const checkboxes = card.getByRole("checkbox");
        if (viewport.label !== "short") {
          await expect(checkboxes.last()).toBeInViewport({ ratio: 1 });
        }
        const events = await checkboxes.evaluateAll((boxes) =>
          boxes.map((box) => {
            const rect = box.closest("label")!.getBoundingClientRect();
            return { x: rect.x, y: rect.y };
          }),
        );
        expect(events).toHaveLength(4);
        expect(events[0].x).toBeCloseTo(events[2].x);
        expect(events[1].x).toBeCloseTo(events[3].x);
        expect(events[0].x).toBeLessThan(events[1].x);
        expect(events[0].y).toBeCloseTo(events[1].y);
        expect(events[0].y).toBeLessThan(events[2].y);
        expect(events[2].y).toBeCloseTo(events[3].y);
        const [identifier, secret] = await card
          .getByLabel(/^(标识符|密钥环境变量)$/)
          .evaluateAll((fields) =>
            fields.map((field) => {
              const { x, y } = field.getBoundingClientRect();
              return { x, y };
            }),
          );
        if (mode === "copy" && viewport.label === "narrow") {
          expect(identifier.x).toBeCloseTo(secret.x);
          expect(identifier.y).toBeLessThan(secret.y);
        } else {
          expect(identifier.y).toBeCloseTo(secret.y);
          expect(identifier.x).toBeLessThan(secret.x);
        }
        await page.screenshot({
          path: testInfo.outputPath(`${mode}-form.png`),
        });

        if (scrolls) {
          await summary.press("Space");
          await expect(card.getByLabel("最大尝试次数")).toBeVisible();
          await card.getByLabel("最大重试间隔（秒）").focus();
          await expect(
            card.locator(".mf-notification-card-scroll"),
          ).not.toHaveJSProperty("scrollTop", 0);
          await expect(save).toBeInViewport({ ratio: 1 });
          await expect(cancel).toBeInViewport({ ratio: 1 });
          await summary.press("Space");
        }
        const readMotion = await watchWebhookSave(save, slow);
        const writesBefore = writes().length;
        if (slow) {
          const before = await activeWebhooks(request);
          await address.click();
          await page.keyboard.press("Enter");
          await expect(card).toBeVisible();
          await expect(address).toBeFocused();
          await expect(address).toHaveValue(url);
          await expect(save).toBeEnabled();
          expect(writes()).toHaveLength(writesBefore);
          expect(await activeWebhooks(request)).toEqual(before);

          for (
            let tab = 0;
            tab < 20 &&
            !(await save.evaluate(
              (button) => document.activeElement === button,
            ));
            tab += 1
          ) {
            await page.keyboard.press("Tab");
          }
          await expect(save).toBeFocused();
          await page.keyboard.press(mode === "edit" ? "Space" : "Enter");
          for (const key of ["Tab", "Shift+Tab"]) {
            await page.keyboard.press(key);
            await expect(save).toBeFocused();
          }
          await page.keyboard.press("Enter");
          const waiting = footer.getByRole("button", {
            name: "正在保存",
            exact: true,
          });
          await expect(waiting).toBeFocused();
          for (const key of ["Tab", "Shift+Tab"]) {
            await page.keyboard.press(key);
            await expect(waiting).toBeFocused();
          }
          await page.keyboard.press("Space");
          await expect(cancel).toBeDisabled();
          await expect(address).toBeDisabled();
          await page.keyboard.press("Escape");
          await expect(card).toBeVisible();
          await page.screenshot({
            path: testInfo.outputPath(`${mode}-waiting.png`),
          });
        } else {
          await save.press("Enter");
        }
        await expect(card).toHaveCount(0);
        if (slow) {
          await expect(
            webhookRow(page, targetId).getByText(url, { exact: true }),
          ).toBeVisible();
        }
        const motion = await readMotion();
        await testInfo.attach(`${mode}-save-motion`, {
          body: JSON.stringify(motion),
          contentType: "application/json",
        });
        if (reduced) {
          expect(motion.exit).toBeUndefined();
          expect(motion.removed).toBeDefined();
        } else {
          expectWebhookExit(motion);
        }
        if (slow) {
          const waitingPaletteAndFocus = {
            fill: "rgb(74, 57, 174)",
            color: "rgb(255, 255, 255)",
            focused: true,
          };
          expect(motion.silentFrame).toEqual({
            ...waitingPaletteAndFocus,
            label: "保存",
          });
          expect(motion.progressFrame).toEqual({
            ...waitingPaletteAndFocus,
            label: "正在保存",
          });
          expect(motion.progress).toBeGreaterThanOrEqual(480);
          expect(motion.confirmed).toBeDefined();
          expect(motion.readback).toBeDefined();
          // The painted progress button owns the shared 500 ms minimum from
          // its first visible frame; the receipt does not wait another 500 ms,
          // and confirmation starts the current list read at once.
          expect(motion.exit!.at - motion.progress!).toBeGreaterThanOrEqual(
            480,
          );
          // No second 500 ms wait starts from the confirmation; the painted
          // progress owns its minimum from its first visible frame.
          expect(motion.exit!.at - motion.progress!).toBeLessThan(700);
          expect(motion.readback!).toBeGreaterThanOrEqual(motion.confirmed!);
          expect(motion.readback! - motion.confirmed!).toBeLessThan(300);
        }
        const saved = webhookRow(page, targetId);
        await expect(saved.getByText(url, { exact: true })).toBeVisible();
        expect(writes()).toHaveLength(writesBefore + 1);
        expect(writes().at(-1)?.method).toBe(mode === "edit" ? "PUT" : "POST");
        if (mode === "edit") {
          await expect(
            saved.getByText(originalUrl, { exact: true }),
          ).toHaveCount(0);
        } else if (mode === "copy") {
          await expect(row.getByText(editedUrl, { exact: true })).toBeVisible();
          await expect(
            saved.getByText("已停用", { exact: true }),
          ).toBeVisible();
        }
        await expect(
          mode === "edit"
            ? opener
            : saved.getByRole("button", { name: "查看定义" }),
        ).toBeFocused();
        await expect(notices[mode]).toBeVisible();
        await page.screenshot({
          path: testInfo.outputPath(`${mode}-saved.png`),
        });
      }
      const copyView = webhookRow(page, `${id}-copy`).getByRole("button", {
        name: "查看定义",
        exact: true,
      });
      await expect(notices.copy).toBeVisible();
      await copyView.press("Enter");
      const detail = page.getByRole("dialog", { name: `Webhook ${id}-copy` });
      await expectNextWebhookCard(detail, "查看定义", notices.copy);
      await detail.getByRole("button", { name: "关闭通知卡片" }).click();
      await expect(detail).toHaveCount(0);
      await expect(copyView).toBeFocused();
      expect(await notices.copy.count()).toBe(0);
      expect(writes()).toHaveLength(3);
      expect(
        calls.filter(
          (call) => call.method === "POST" && call.path.endsWith("/test"),
        ),
      ).toHaveLength(0);
    });
  }
}

for (const mode of ["edit", "copy"] as const) {
  test(`[PATCH-20261215-1] [Task65.2] ${mode} of a concurrently removed definition closes without saving`, async ({
    page,
    request,
  }) => {
    const id = `concurrently-removed-${mode}`;
    const targetId = mode === "copy" ? `${id}-reviewed` : id;
    const initial = await activeWebhooks(request);
    const active = await publishWebhook(
      request,
      initial.activeConfiguration,
      id,
    );
    const path = `${webhookObjects(active)}/${id}`;
    const writes = recordApiCalls(page);
    const actionLabel = mode === "edit" ? "编辑" : "复制";
    await openWebhooks(page);
    await webhookRow(page, id)
      .getByRole("button", {
        name: mode === "edit" ? "编辑定义" : "复制",
        exact: true,
      })
      .click();
    const card = page.getByRole("dialog", {
      name: `${actionLabel} Webhook ${id}`,
    });
    if (mode === "copy") await card.getByLabel("标识符").fill(targetId);
    await card
      .getByLabel("HTTPS 接收地址")
      .fill("https://example.invalid/hooks/removed-input");
    const deleted = await request.delete(path, {
      headers: WEBHOOK_ADMIN,
      data: { expectedVersion: active.version },
    });
    expect(deleted.status()).toBe(200);
    const removed = (await deleted.json()) as WebhookBaseline;

    const writePath = mode === "copy" ? `${path}/copy` : path;
    if (mode === "copy") {
      await page.route(`**${writePath}`, async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(409);
        expect((await response.json()).error.code).toBe(
          "webhook_definition_not_found",
        );
        await route.abort("failed");
      });
    }
    const save = card.getByRole("button", { name: "保存", exact: true });
    const reply =
      mode === "edit"
        ? page.waitForResponse(
            (response) =>
              response.request().method() === "PUT" &&
              new URL(response.url()).pathname === writePath,
          )
        : null;
    const readMotion = await watchWebhookSave(save);
    await save.click();
    if (reply !== null) {
      const response = await reply;
      expect(response.status()).toBe(409);
      expect((await response.json()).error.code).toBe(
        "webhook_definition_not_found",
      );
    }
    await expect(
      page.getByText(
        `${mode === "edit" ? "编辑对象" : "复制源"}已被移除，本次未保存。`,
        { exact: true },
      ),
    ).toBeVisible();
    await expect(card).toHaveCount(0);
    expectWebhookExit(await readMotion());
    await expect(webhookRow(page, id)).toHaveCount(0);
    const after = await activeWebhooks(request);
    expect(after.activeConfiguration.revisionId).toBe(removed.revisionId);
    expect(after.items.some((item) => item.id === targetId)).toBe(false);
    expect(writes.filter((call) => call.path === writePath)).toHaveLength(1);
    expect(
      writes.filter((call) => call.path === "/api/system/settings/reconcile"),
    ).toHaveLength(mode === "edit" ? 0 : 1);
  });
}

for (const { mode, change } of [
  { mode: "new", change: null },
  { mode: "edit", change: null },
  { mode: "copy", change: null },
  { mode: "new", change: "identifier" },
  { mode: "copy", change: "source" },
] as const) {
  test(`[PATCH-20261215-1] [PATCH-20261214-2][Task65.2] a real 401 returns ${mode} through formal sign-in and requires explicit review${change ? ` after a concurrent ${change} change` : ""}`, async ({
    page,
    request,
  }, testInfo) => {
    const id = `relogin-${mode}${change ? `-${change}` : ""}`;
    const baseline = (await activeWebhooks(request)).activeConfiguration;
    const active =
      mode === "new" ? baseline : await publishWebhook(request, baseline, id);
    const writePath = (revision: WebhookBaseline) =>
      `${webhookObjects(revision)}${mode === "new" ? "" : `/${id}${mode === "copy" ? "/copy" : ""}`}`;
    const method = mode === "edit" ? "PUT" : "POST";
    const target = mode === "copy" ? `${id}-reviewed` : id;
    const receiver = `https://example.invalid/hooks/${target}-input`;
    const calls = recordApiCalls(page);
    await page.setViewportSize({ width: 390, height: 520 });
    await openWebhooks(page);
    const opener = webhookRow(page, id).getByRole("button", {
      name: mode === "edit" ? "编辑定义" : "复制",
      exact: true,
    });
    if (mode === "new") {
      await openNewWebhook(page, id);
    } else {
      await opener.click();
    }
    const title =
      mode === "new"
        ? "新建 Webhook"
        : `${mode === "edit" ? "编辑" : "复制"} Webhook ${id}`;
    const card = page.getByRole("dialog", { name: title });
    const identifier = card.getByLabel("标识符");
    const url = card.getByLabel("HTTPS 接收地址");
    const attempts = card.getByLabel("最大尝试次数");
    const advanced = card.locator("summary").filter({ hasText: "超时与重试" });
    const lastRetryField = card.getByLabel("最大重试间隔（秒）");
    if (mode === "copy") await identifier.fill(target);
    await url.fill(receiver);
    await advanced.click();
    await attempts.fill("7");
    await lastRetryField.scrollIntoViewIfNeeded();
    expect(await webhookFormScrollTop(card)).toBeGreaterThan(0);
    const signOut = await page.request.post("/api/auth/logout", {
      headers: { Origin: new URL(page.url()).origin },
      data: {},
    });
    expect(signOut.status()).toBe(200);

    const reply = (revision: WebhookBaseline) =>
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === writePath(revision) &&
          response.request().method() === method,
      );
    const save = card.getByRole("button", { name: "保存", exact: true });
    const denied = reply(active);
    await save.click();
    expect((await denied).status()).toBe(401);
    await expect(page.getByLabel("账号", { exact: true })).toBeVisible();
    let checked = active;
    const updatedSourceUrl =
      "https://example.invalid/hooks/relogin-copy-source-updated";
    if (change === "identifier") {
      checked = await publishWebhook(request, active, target);
    } else if (change === "source") {
      const sourceResponse = await request.get(`${WEBHOOK_LIST}/${id}`, {
        headers: WEBHOOK_ADMIN,
      });
      expect(sourceResponse.ok()).toBe(true);
      const sourceRead = (await sourceResponse.json()).webhook;
      const updated = await request.put(`${webhookObjects(active)}/${id}`, {
        headers: WEBHOOK_ADMIN,
        data: {
          expectedVersion: active.version,
          object: {
            id,
            url: updatedSourceUrl,
            secretEnv: sourceRead.secretEnv,
            events: sourceRead.events,
            enabled: true,
            timeoutSeconds: sourceRead.timeoutSeconds,
            maxAttempts: sourceRead.maxAttempts,
            baseRetrySeconds: sourceRead.baseRetrySeconds,
            maxRetrySeconds: sourceRead.maxRetrySeconds,
          },
        },
      });
      expect(updated.status()).toBe(200);
      checked = (await updated.json()) as WebhookBaseline;
    }
    await submitSignIn(page, accountForToken(ADMIN_TOKEN));
    await expect(identifier).toHaveValue(target);
    await expect(url).toHaveValue(receiver);
    // The retained input restores the advanced block exactly as it was left
    // open, so this continuation must not toggle it shut.
    await expect(
      card.locator("details.mf-notification-advanced"),
    ).toHaveAttribute("open", "");
    await expect(attempts).toHaveValue("7");
    await lastRetryField.scrollIntoViewIfNeeded();
    const viewport = card.locator(".mf-notification-form-scroll");
    const readScroll = () =>
      viewport.evaluate((element) => ({
        top: element.scrollTop,
        height: element.clientHeight,
        content: element.scrollHeight,
      }));
    const beforeScroll = await readScroll();
    expect(beforeScroll.top).toBeGreaterThan(0);

    const restored = card.getByRole("alert").filter({ hasText: "已重新登录" });
    const close = restored.getByRole("button", { name: "关闭提示" });
    const check = card.getByRole("button", {
      name: "重新读取",
      exact: true,
    });
    await expect(restored).toBeInViewport({ ratio: 1 });
    await expect(save).toBeDisabled();
    await close.press("Enter");
    await expect(check).toBeFocused();
    const beforeCheck = calls.length;
    const readPath = mode === "new" ? WEBHOOK_LIST : `${WEBHOOK_LIST}/${id}`;
    const refreshed = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === readPath &&
        response.request().method() === "GET",
    );
    await page.keyboard.press("Enter");
    expect((await refreshed).status()).toBe(200);
    const notice = page.getByText("已核对当前配置", { exact: true });
    if (change === "source") {
      // The source still exists but changed. The retained card refills its
      // latest settings, keeps the copy identity and returns to the top for
      // explicit review; it does not save by itself.
      await expect(notice).toBeInViewport({ ratio: 1 });
      await expect(card.getByText(/复制源已更新/)).toBeVisible();
      await expect(url).toHaveValue(updatedSourceUrl);
      await expect(identifier).toHaveValue(target);
      await expect(card.getByText("副本固定停用。")).toBeVisible();
      await expect(save).toBeEnabled();
      expect(await webhookFormScrollTop(card)).toBe(0);
    } else {
      await expect(notice).toBeInViewport({ ratio: 1 });
      const bounds = await notice.boundingBox();
      expect(bounds!.y).toBeGreaterThanOrEqual(70);
      expect(bounds!.y).toBeLessThan(120);
      expect(bounds!.x).toBeGreaterThan(page.viewportSize()!.width / 2);
      await expect(check).toHaveCount(0);
      if (change === "identifier") {
        await expect(save).toBeEnabled();
        await expect(identifier).toBeFocused();
        await expect(identifier).toBeInViewport({ ratio: 1 });
        await expect(identifier).toHaveAttribute("aria-invalid", "true");
        await expect(card.getByText(/标识符已被占用/)).toBeInViewport({
          ratio: 1,
        });
      } else {
        await expect(save).toBeEnabled();
        await expect(save).toBeFocused();
        const afterScroll = await readScroll();
        expect(afterScroll.content).toBe(beforeScroll.content);
        // Removing the check button can unwrap the footer and let the body
        // show more of the form. Only that native limit may clamp the offset.
        expect(afterScroll.top).toBe(
          Math.min(beforeScroll.top, afterScroll.content - afterScroll.height),
        );
        await expect(attempts).toBeInViewport({ ratio: 1 });
      }
    }
    await expect(restored).toHaveCount(0);
    if (change === "source") {
      expect(
        calls.slice(beforeCheck).filter((call) => call.method !== "GET"),
      ).toEqual([]);
      await page.screenshot({
        path: testInfo.outputPath(`401-${mode}-source-checked.png`),
        animations: "disabled",
      });
      return;
    }
    await expect(attempts).toHaveValue("7");
    await expect(identifier).toHaveValue(target);
    await expect(url).toHaveValue(receiver);
    expect(
      calls.slice(beforeCheck).filter((call) => call.method !== "GET"),
    ).toEqual([]);
    expect(
      calls.filter(
        (call) => call.path === writePath(active) && call.method === method,
      ),
    ).toHaveLength(1);
    expect(
      calls.filter((call) => call.path === "/api/system/settings/reconcile"),
    ).toHaveLength(0);
    await page.screenshot({
      path: testInfo.outputPath(
        `401-${mode}${change ? `-${change}` : ""}-checked.png`,
      ),
      animations: "disabled",
    });

    const savedId = change === "identifier" ? `${target}-corrected` : target;
    const accepted = reply(checked);
    if (change === "identifier") {
      await identifier.fill(savedId);
      await expect(save).toBeEnabled();
      await save.press("Enter");
    } else {
      await page.keyboard.press("Enter");
    }
    const saved = await accepted;
    expect(saved.status()).toBe(200);
    expect(saved.request().postDataJSON()).toMatchObject({
      expectedVersion: checked.version,
      object: { id: savedId, maxAttempts: 7, url: receiver },
    });
    await expect(card).toHaveCount(0);
    await expect(notice).toHaveCount(0);
    await expect(webhookRow(page, savedId)).toContainText(receiver);
    expect(
      calls.slice(beforeCheck).filter((call) => call.method !== "GET"),
    ).toEqual([expect.objectContaining({ method, path: writePath(checked) })]);
  });
}

test("[PATCH-20261214-1] a confirmed save states its result while the list read is still pending", async ({
  page,
}) => {
  const id = "held-readback-webhook";
  let saved = false;
  let releaseList!: () => void;
  const listGate = new Promise<void>((resolve) => {
    releaseList = resolve;
  });
  let listStarted!: () => void;
  const listReached = new Promise<void>((resolve) => {
    listStarted = resolve;
  });
  page.on("response", (response) => {
    if (
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/objects/webhooks") &&
      response.status() === 200
    ) {
      saved = true;
    }
  });
  await page.route(
    "**/api/operations/notifications/webhooks",
    async (route) => {
      if (route.request().method() !== "GET" || !saved) {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      listStarted();
      await listGate;
      await route.fulfill({ response }).catch(() => undefined);
    },
  );
  await openWebhooks(page);
  const card = await openNewWebhook(page, id);
  await card
    .getByLabel("HTTPS 接收地址")
    .fill("https://example.invalid/hooks/held");
  await card.getByLabel("密钥环境变量").fill("MEDIAFLOW_WEBHOOK_SECRET");
  await card.getByRole("checkbox").first().check();
  await card.getByRole("button", { name: "保存", exact: true }).click();
  await listReached;
  // The request's own result is already stated; the pending list read only
  // owns its own region and never withholds that result.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText(`已新建 Webhook「${id}」。`, { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("正在读回清单", { exact: true })).toBeVisible();
  releaseList();
  await expect(webhookRow(page, id)).toBeVisible({ timeout: 8_000 });
  await page.unroute("**/api/operations/notifications/webhooks");
});

test("[PATCH-20261215-1] [Task65.2] failed readback keeps known success; manual retry restores ordinary rows without replaying the highlight", async ({
  page,
  request,
}) => {
  const id = "save-with-stale-inventory";
  const source = (await activeWebhooks(request)).items[0].id;
  const calls = recordApiCalls(page);
  await openWebhooks(page);
  await expect(webhookRow(page, source)).toBeVisible();
  const card = await openNewWebhook(page, id);
  const readPattern = `**${WEBHOOK_LIST}`;
  await page.route(readPattern, (route) => route.abort("failed"));
  await card.getByRole("button", { name: "保存", exact: true }).click();
  const toast = page.getByText(`已新建 Webhook「${id}」。`, { exact: true });
  await expect(toast).toBeVisible();
  const rect = await toast.boundingBox();
  expect(rect?.y).toBeGreaterThanOrEqual(70);
  expect(rect?.y).toBeLessThan(120);
  expect(rect?.x).toBeGreaterThan(page.viewportSize()!.width / 2);
  await expect(page.getByText("清单读取失败", { exact: true })).toBeVisible();
  // A list this save changed is not presented from its previous rows.
  await expect(webhookRow(page, source)).toHaveCount(0);
  await expect(webhookRow(page, id)).toHaveCount(0);
  await page.unroute(readPattern);
  await page.getByRole("button", { name: "重新读取", exact: true }).click();
  await expect(webhookRow(page, id)).toBeVisible();
  await expect(webhookRow(page, id)).not.toHaveClass(
    /mf-inventory-row-updated/,
  );
  await expect(page.getByText("清单读取失败", { exact: true })).toHaveCount(0);
  expect(
    calls.filter(
      (call) =>
        call.method === "POST" && call.path.endsWith("/objects/webhooks"),
    ),
  ).toHaveLength(1);
});

test("[PATCH-20261215-1] [PATCH-20261214-2][Task65.2] changing only source enablement refills the copy in place", async ({
  page,
  request,
}, testInfo) => {
  const id = "copy-enable-source";
  const active = await publishWebhook(
    request,
    (await activeWebhooks(request)).activeConfiguration,
    id,
  );
  const path = `${webhookObjects(active)}/${id}`;
  const calls = recordApiCalls(page);
  await page.setViewportSize({ width: 390, height: 520 });
  await openWebhooks(page);
  const copy = webhookRow(page, id).getByRole("button", {
    name: "复制",
    exact: true,
  });
  await copy.click();
  const card = page.getByRole("dialog", { name: `复制 Webhook ${id}` });
  const url = card.getByLabel("HTTPS 接收地址");
  await url.fill("https://example.invalid/hooks/copy-enable-review");
  await card.locator("summary").filter({ hasText: "超时与重试" }).click();
  const attempts = card.getByLabel("最大尝试次数");
  await attempts.fill("7");
  await card.getByLabel("最大重试间隔（秒）").scrollIntoViewIfNeeded();
  const scrollTop = await webhookFormScrollTop(card);
  expect(scrollTop).toBeGreaterThan(0);
  const enabled = await request.post(`${path}/enable`, {
    headers: WEBHOOK_ADMIN,
    data: { expectedVersion: active.version },
  });
  expect(enabled.status()).toBe(200);
  const save = card.getByRole("button", { name: "保存", exact: true });
  const refused = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `${path}/copy`,
  );
  await save.click();
  expect((await refused).status()).toBe(409);
  await expectWebhookSaveConflict(card, scrollTop);
  await card.screenshot({ path: testInfo.outputPath("copy-conflict.png") });
  const beforeCheck = calls.length;
  await card.getByRole("button", { name: "重新读取", exact: true }).click();
  await expect(card.getByText(/复制源已更新/)).toBeInViewport({ ratio: 1 });
  expect(
    calls.slice(beforeCheck).filter(({ method }) => method !== "GET"),
  ).toEqual([]);
  expect(await webhookFormScrollTop(card)).toBe(0);
  await expect(attempts).toHaveValue("5");
  await expect(url).toHaveValue(`https://example.invalid/hooks/${id}`);
  await expect(card.getByText("副本固定停用。")).toBeVisible();
  await expect(save).toBeEnabled();
  expect(
    calls.filter(
      (call) => call.method === "POST" && call.path === `${path}/copy`,
    ),
  ).toHaveLength(1);
});

test("[Task65.2] a late save reply cannot reopen the card or replace the receipt answer", async ({
  page,
}) => {
  const id = "late-webhook-reply";
  const calls = recordApiCalls(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/api/configuration/revisions/*/objects/webhooks",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      await gate;
      await route.fulfill({ response });
    },
  );
  try {
    await openWebhooks(page);
    const card = await openNewWebhook(page, id);
    const save = card.getByRole("button", { name: "保存", exact: true });
    const readMotion = await watchWebhookSave(save);
    await save.click();
    // The browser has no direct reply, but the write is already committed and
    // its own receipt is readable: this request is confirmed as applied, the
    // card leaves with the real notice and the real definition is read back.
    await expect(
      page.getByText(`已新建 Webhook「${id}」。`, { exact: true }),
    ).toBeVisible({ timeout: 7_000 });
    const motion = await readMotion();
    expectWebhookExit(motion);
    expect(motion.exit?.at).toBeLessThan(7_500);
    await expect(card).toHaveCount(0);
    await expect(
      page.getByText("操作超时，请以实际页面为准", { exact: true }),
    ).toHaveCount(0);
    await expect(webhookRow(page, id)).toBeVisible();
    expect(
      calls.filter((call) => call.path === "/api/system/settings/reconcile")
        .length,
    ).toBeGreaterThanOrEqual(1);

    // The withheld reply arrives afterwards: it must not reopen the card, add
    // a second notice or write again.
    const delivered = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/objects/webhooks"),
    );
    release();
    expect((await delivered).status()).toBe(200);
    await expect(card).toHaveCount(0);
    await expect(
      page.getByText(`已新建 Webhook「${id}」。`, { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("操作超时，请以实际页面为准", { exact: true }),
    ).toHaveCount(0);
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" && call.path.endsWith("/objects/webhooks"),
      ),
    ).toHaveLength(1);
  } finally {
    release();
  }
});

test("[Task65.2] an unreachable receipt still times out, stops reading and replays nothing", async ({
  page,
}) => {
  const id = "unreachable-receipt-webhook";
  const calls = recordApiCalls(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The real server commits the definition, while neither the direct reply nor
  // the request's own receipt can reach the browser inside the window.
  await page.route(
    "**/api/configuration/revisions/*/objects/webhooks",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      await gate;
      await route.fulfill({ response });
    },
  );
  const reconcilePattern = "**/api/system/settings/reconcile?**";
  await page.route(reconcilePattern, (route) => route.abort("failed"));
  try {
    await openWebhooks(page);
    const card = await openNewWebhook(page, id);
    const save = card.getByRole("button", { name: "保存", exact: true });
    const readMotion = await watchWebhookSave(save);
    await save.click();
    await expect(
      page.getByText("操作超时，请以实际页面为准", { exact: true }),
    ).toBeVisible({ timeout: 11_000 });
    const motion = await readMotion();
    expectWebhookExit(motion);
    expect(motion.exit?.at).toBeGreaterThanOrEqual(7_950);
    await expect(page).toHaveURL(/\/operations\/notifications$/);
    await expect(card).toHaveCount(0);
    const readsAtClose = calls.filter(
      (call) => call.path === "/api/system/settings/reconcile",
    ).length;
    expect(readsAtClose).toBeGreaterThanOrEqual(1);

    // The withheld reply arrives afterwards. It neither reopens the card nor
    // adds a success notice, and the old receipt is not read again.
    const delivered = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/objects/webhooks"),
    );
    release();
    expect((await delivered).status()).toBe(200);
    await expect(card).toHaveCount(0);
    await expect(page.getByText(`已新建 Webhook「${id}」。`)).toHaveCount(0);
    await expect(
      page.getByText("操作超时，请以实际页面为准", { exact: true }),
    ).toBeVisible();
    expect(
      calls.filter((call) => call.path === "/api/system/settings/reconcile"),
    ).toHaveLength(readsAtClose);
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" && call.path.endsWith("/objects/webhooks"),
      ),
    ).toHaveLength(1);
  } finally {
    release();
  }
});

test("[PATCH-20261214-2][Task65.2] the definition list continues its bounded batches by cursor", async ({
  page,
  request,
}) => {
  const current = await activeWebhooks(request);
  let active = current.activeConfiguration;
  for (let index = current.items.length; index < 105; index += 1) {
    active = await publishWebhook(
      request,
      active,
      `paged-webhook-${String(index).padStart(3, "0")}`,
    );
  }
  const calls = recordApiCalls(page);
  await openWebhooks(page);
  await expect(page.locator(".mf-notification-list-card")).toHaveCount(100);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect
    .poll(() => page.locator(".mf-notification-list-card").count(), {
      timeout: 10_000,
    })
    .toBeGreaterThanOrEqual(105);
  await expect(webhookRow(page, "paged-webhook-104")).toBeVisible();
  expect(
    calls.filter(
      (call) =>
        call.method === "GET" &&
        call.path === WEBHOOK_LIST &&
        call.search.includes("after="),
    ).length,
  ).toBeGreaterThanOrEqual(1);
  expect(
    calls.filter((call) => call.method === "GET" && call.path === WEBHOOK_LIST)
      .length,
  ).toBeLessThanOrEqual(2);
  const ids = await page
    .locator(".mf-notification-list-card")
    .evaluateAll((nodes) => nodes.map((node) => node.id));
  expect(new Set(ids).size).toBe(ids.length);
});

test("[PATCH-20261215-1] [Task65.2] readback locates the saved copy even when the inventory is full", async ({
  page,
  request,
}) => {
  const current = await activeWebhooks(request);
  let active = current.activeConfiguration;
  for (let index = current.items.length; index < 100; index += 1) {
    active = await publishWebhook(request, active, `bounded-webhook-${index}`);
  }
  const filled = await activeWebhooks(request);
  expect(filled.items).toHaveLength(100);
  // Copy the first, top-of-list row so opening it does not touch the bottom
  // continuation; the new copy still sorts beyond the first loaded page.
  const source = filled.items[0].id;
  const calls = recordApiCalls(page);
  const target = "zz-bounded-inventory-copy";
  await openWebhooks(page);
  await webhookRow(page, source)
    .getByRole("button", { name: "复制", exact: true })
    .click();
  const card = page.getByRole("dialog", { name: `复制 Webhook ${source}` });
  await card.getByLabel("标识符").fill(target);
  await card.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByText(`已保存停用副本「${target}」。`, { exact: true }),
  ).toBeVisible();
  await expect(webhookRow(page, target)).toHaveClass(
    /mf-inventory-row-updated/,
  );
  await expect(
    page.locator(
      `#notification-definition-${source} + #notification-definition-${target}`,
    ),
  ).toHaveCount(1);
  await expect(
    webhookRow(page, target).getByRole("button", { name: "查看定义" }),
  ).toBeFocused();
  await expect(page.locator(".mf-notification-list-card")).toHaveCount(100);
  expect(
    calls.filter(
      (call) =>
        call.method === "GET" && call.path === `${WEBHOOK_LIST}/${target}`,
    ),
  ).toHaveLength(1);
  const detail = await request.get(`${WEBHOOK_LIST}/${target}`, {
    headers: WEBHOOK_ADMIN,
  });
  expect(detail.ok()).toBe(true);
  expect((await detail.json()).webhook).toMatchObject({
    id: target,
    enabled: false,
  });
  expect(
    (await activeWebhooks(request)).items.some((item) => item.id === target),
  ).toBe(false);

  // A fresh list page reads only its first bounded batch, so the next copy
  // again falls outside the page and requires the exact same-Active detail.
  await page.reload();
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  await expect(
    page.getByRole("heading", { name: "通知", exact: true }),
  ).toBeVisible();
  await expect(webhookRow(page, source)).toBeVisible();
  const removedBeforeRead = "zz-bounded-copy-removed-before-read";
  await page.route(`**${WEBHOOK_LIST}/${removedBeforeRead}`, async (route) => {
    const latest = (await activeWebhooks(request)).activeConfiguration;
    const deleted = await request.delete(
      `${webhookObjects(latest)}/${removedBeforeRead}`,
      {
        headers: WEBHOOK_ADMIN,
        data: { expectedVersion: latest.version },
      },
    );
    expect(deleted.status()).toBe(200);
    await route.continue();
  });
  await webhookRow(page, source)
    .getByRole("button", { name: "复制", exact: true })
    .click();
  await card.getByLabel("标识符").fill(removedBeforeRead);
  const currentRead = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
      `${WEBHOOK_LIST}/${removedBeforeRead}`,
  );
  await card.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByText(`已保存停用副本「${removedBeforeRead}」。`, { exact: true }),
  ).toBeVisible();
  expect((await currentRead).status()).toBe(404);
  await expect(webhookRow(page, removedBeforeRead)).toHaveCount(0);
  await expect(page.locator(".mf-notification-list-card")).toHaveCount(100);
});

test("[PATCH-20261215-1] [Task65.3] Notifications enables, disables and deletes one Webhook from its own row", async ({
  page,
  request,
}, testInfo) => {
  const api = recordApiCalls(page);
  const target = "inline-action-webhook";
  await keepWebhookVisible(request, [target]);
  const published = await publishWebhook(
    request,
    (await activeWebhooks(request)).activeConfiguration,
    target,
  );
  expect(published.version).toBeGreaterThan(0);
  await openWebhooks(page);
  const row = webhookRow(page, target);
  await expect(row).toBeVisible();
  const writes = () =>
    api.filter(
      ({ method, path }) =>
        method !== "GET" && path.includes("/objects/webhooks"),
    );

  // The row carries the design's six entries, including its own toggle and
  // delete beside the existing view/edit/copy entries.
  const group = row.getByRole("group", { name: `${target} 的操作` });
  await expect(
    group.getByRole("button", { name: "查看定义", exact: true }),
  ).toBeVisible();
  await expect(
    group.getByRole("button", { name: "编辑定义", exact: true }),
  ).toBeVisible();
  await expect(
    group.getByRole("button", { name: "复制", exact: true }),
  ).toBeVisible();
  await expect(
    group.getByRole("button", { name: "启用", exact: true }),
  ).toBeVisible();
  await expect(
    group.getByRole("button", { name: "删除", exact: true }),
  ).toBeVisible();
  expect(writes()).toHaveLength(0);

  // Enabling opens one confirmation naming the identifier and the receiver,
  // and writes nothing until the operator confirms it.
  await group.getByRole("button", { name: "启用", exact: true }).click();
  const enableCard = page.getByRole("dialog", { name: `启用定义 ${target}` });
  await expect(enableCard).toBeVisible();
  await expect(enableCard).toContainText(target);
  await expect(enableCard).toContainText(
    `https://example.invalid/hooks/${target}`,
  );
  await page.screenshot({
    path: testInfo.outputPath("notification-enable-confirm.png"),
    animations: "disabled",
  });
  expect(writes()).toHaveLength(0);
  await enableCard.getByRole("button", { name: "取消", exact: true }).click();
  await expect(enableCard).toHaveCount(0);
  expect(writes()).toHaveLength(0);
  await expect(
    group.getByRole("button", { name: "启用", exact: true }),
  ).toBeFocused();

  const enabled = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith(
        `/objects/webhooks/${target}/enable`,
      ),
  );
  await group.getByRole("button", { name: "启用", exact: true }).click();
  await enableCard
    .getByRole("button", { name: "确认启用", exact: true })
    .click();
  expect((await enabled).status()).toBe(200);
  await expect(enableCard).toHaveCount(0);
  await expect(
    page.getByText(`「${target}」已启用`, { exact: true }),
  ).toBeVisible();
  await expect(webhookRow(page, target)).toContainText("已启用");
  // The settled row's opposite action holds focus for the next decision.
  await expect(
    webhookRow(page, target).getByRole("button", { name: "停用", exact: true }),
  ).toBeFocused();
  expect(writes()).toHaveLength(1);

  // Disabling is the same one confirmation and the same single write.
  await webhookRow(page, target)
    .getByRole("button", { name: "停用", exact: true })
    .click();
  const disableCard = page.getByRole("dialog", { name: `停用定义 ${target}` });
  // The toggle confirmation carries only the identity and the two actions.
  await expect(disableCard).toContainText(target);
  await expect(
    disableCard.locator(".mf-notification-confirm-statement"),
  ).toHaveCount(0);
  const disabled = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith(
        `/objects/webhooks/${target}/disable`,
      ),
  );
  await disableCard
    .getByRole("button", { name: "确认停用", exact: true })
    .click();
  expect((await disabled).status()).toBe(200);
  await expect(disableCard).toHaveCount(0);
  await expect(
    page.getByText(`「${target}」已停用`, { exact: true }),
  ).toBeVisible();
  await expect(
    webhookRow(page, target).getByRole("button", { name: "启用", exact: true }),
  ).toBeFocused();
  expect(writes()).toHaveLength(2);
  expect(
    (await activeWebhooks(request)).items.find((item) => item.id === target),
  ).toMatchObject({ enabled: false });

  // Deleting states what the removal keeps, and changes only the inventory.
  await webhookRow(page, target)
    .getByRole("button", { name: "删除", exact: true })
    .click();
  const deleteCard = page.getByRole("alertdialog", {
    name: `删除定义 ${target}`,
  });
  await expect(deleteCard).toBeVisible();
  await expect(deleteCard).toContainText(
    "删除后，该 Webhook 将停止接收新通知。已有投递记录仍可查看。",
  );
  await page.screenshot({
    path: testInfo.outputPath("notification-delete-confirm.png"),
    animations: "disabled",
  });
  expect(writes()).toHaveLength(2);
  const deleted = page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" &&
      new URL(response.url()).pathname.endsWith(`/objects/webhooks/${target}`),
  );
  await deleteCard
    .getByRole("button", { name: "确认删除", exact: true })
    .click();
  expect((await deleted).status()).toBe(200);
  await expect(deleteCard).toHaveCount(0);
  await expect(
    page.getByText(`「${target}」已删除`, { exact: true }),
  ).toBeVisible();
  await expect(webhookRow(page, target)).toHaveCount(0);
  expect(writes()).toHaveLength(3);
  expect(
    (await activeWebhooks(request)).items.some((item) => item.id === target),
  ).toBe(false);

  // No test request, delivery, media write or Task came out of the three
  // configuration commands.
  expect(
    api.filter(
      ({ method, path }) =>
        method !== "GET" &&
        !path.includes("/objects/webhooks") &&
        path.includes("/notifications"),
    ),
  ).toEqual([]);
  expect(api.filter(({ path }) => path.startsWith("/api/jobs"))).toEqual([]);
  expect(api.filter(({ path }) => path.startsWith("/api/tasks"))).toEqual([]);

  // The definition card offers no bypass and the delivery records stay
  // readable after the removal.
  await page.getByRole("link", { name: "投递记录", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
  await expect(
    page.getByRole("heading", { name: "通知", exact: true }),
  ).toBeVisible();
  expect(writes()).toHaveLength(3);
});

test("[Task65.3] a competing publication closes the pending confirmation without applying", async ({
  page,
  request,
  browser,
}, testInfo) => {
  const api = recordApiCalls(page);
  const target = "concurrent-inline-webhook";
  const sibling = "concurrent-inline-sibling";
  await keepWebhookVisible(request, [target, sibling]);
  await publishWebhook(
    request,
    (await activeWebhooks(request)).activeConfiguration,
    target,
  );
  await publishWebhook(
    request,
    (await activeWebhooks(request)).activeConfiguration,
    sibling,
  );
  await openWebhooks(page);
  const row = webhookRow(page, target);
  await expect(row).toBeVisible();
  // The first administrator reads the current list and opens the confirmation.
  await row.getByRole("button", { name: "启用", exact: true }).click();
  const card = page.getByRole("dialog", { name: `启用定义 ${target}` });
  await expect(card).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("notification-confirm-conflict.png"),
    animations: "disabled",
  });

  // A second formal sign-in publishes from its own list while the first card
  // is still open, moving the Active away from the first card's baseline.
  const secondContext = await browser.newContext();
  try {
    const secondPage = await secondContext.newPage();
    await connect(secondPage, ADMIN_TOKEN);
    await enterWebhooks(secondPage);
    const siblingRow = webhookRow(secondPage, sibling);
    await expect(siblingRow).toBeVisible();
    await siblingRow.getByRole("button", { name: "启用", exact: true }).click();
    const awarded = secondPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith(
          `/objects/webhooks/${sibling}/enable`,
        ),
    );
    await secondPage
      .getByRole("dialog", { name: `启用定义 ${sibling}` })
      .getByRole("button", { name: "确认启用", exact: true })
      .click();
    expect((await awarded).status()).toBe(200);
    await expect(
      secondPage.getByText(`「${sibling}」已启用`, { exact: true }),
    ).toBeVisible();
    await expect(
      webhookRow(secondPage, sibling).getByRole("button", {
        name: "停用",
        exact: true,
      }),
    ).toBeFocused();
  } finally {
    await secondContext.close();
  }
  const winner = (await activeWebhooks(request)).activeConfiguration;

  const refused = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith(
        `/objects/webhooks/${target}/enable`,
      ),
  );
  await card.getByRole("button", { name: "确认启用", exact: true }).click();
  expect((await refused).status()).toBe(409);
  // The card leaves, the list states once that this request did not apply,
  // reads the current list and returns to the row for a fresh decision.
  await expect(card).toHaveCount(0);
  await expect(
    page.getByText("配置已被更新，本次未启用。请核对最新清单后重新选择。", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    webhookRow(page, target).getByRole("button", {
      name: "启用",
      exact: true,
    }),
  ).toBeFocused();
  await expect(webhookRow(page, target)).toContainText("已停用");
  await expect(webhookRow(page, sibling)).toContainText("已启用");
  // The winner is preserved and the refused write is never repeated.
  expect((await activeWebhooks(request)).activeConfiguration).toEqual(winner);
  expect(
    api.filter(
      ({ method, path }) =>
        method !== "GET" && path.endsWith(`/objects/webhooks/${target}/enable`),
    ),
  ).toHaveLength(1);
  expect(
    api.filter(
      ({ method, path }) =>
        method !== "GET" && path.startsWith("/api/notifications"),
    ),
  ).toEqual([]);
  expect(
    api.filter(
      ({ method, path }) =>
        method === "GET" && path === "/api/operations/notifications/webhooks",
    ).length,
  ).toBeGreaterThanOrEqual(2);
});

test("[Task65.3] a competing removal is not reported as this request's success", async ({
  page,
  request,
  browser,
}, testInfo) => {
  const api = recordApiCalls(page);
  const target = "concurrent-delete-webhook";
  const sibling = "concurrent-delete-sibling";
  await keepWebhookVisible(request, [target, sibling]);
  await publishWebhook(
    request,
    (await activeWebhooks(request)).activeConfiguration,
    target,
  );
  await publishWebhook(
    request,
    (await activeWebhooks(request)).activeConfiguration,
    sibling,
  );
  await openWebhooks(page);
  const row = webhookRow(page, target);
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "删除", exact: true }).click();
  const card = page.getByRole("alertdialog", { name: `删除定义 ${target}` });
  await expect(card).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("notification-delete-conflict.png"),
    animations: "disabled",
  });

  const secondContext = await browser.newContext();
  try {
    const secondPage = await secondContext.newPage();
    await connect(secondPage, ADMIN_TOKEN);
    await enterWebhooks(secondPage);
    const removedRow = webhookRow(secondPage, target);
    await expect(removedRow).toBeVisible();
    await removedRow.getByRole("button", { name: "删除", exact: true }).click();
    const removed = secondPage.waitForResponse(
      (response) =>
        response.request().method() === "DELETE" &&
        new URL(response.url()).pathname.endsWith(
          `/objects/webhooks/${target}`,
        ),
    );
    await secondPage
      .getByRole("alertdialog", { name: `删除定义 ${target}` })
      .getByRole("button", { name: "确认删除", exact: true })
      .click();
    expect((await removed).status()).toBe(200);
    await expect(
      secondPage.getByText(`「${target}」已删除`, { exact: true }),
    ).toBeVisible();
    await expect(webhookRow(secondPage, target)).toHaveCount(0);
  } finally {
    await secondContext.close();
  }
  const winner = (await activeWebhooks(request)).activeConfiguration;

  const refused = page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" &&
      new URL(response.url()).pathname.endsWith(`/objects/webhooks/${target}`),
  );
  await card.getByRole("button", { name: "确认删除", exact: true }).click();
  expect((await refused).status()).toBe(409);
  await expect(card).toHaveCount(0);
  await expect(
    page.getByText("配置已被更新，本次未删除。请核对最新清单后重新选择。", {
      exact: true,
    }),
  ).toBeVisible();
  // The other administrator's removal is not presented as this request's
  // success, and the first request is never replayed.
  await expect(
    page.getByText(`「${target}」已删除`, { exact: true }),
  ).toHaveCount(0);
  await expect(webhookRow(page, target)).toHaveCount(0);
  await expect(webhookRow(page, sibling)).toBeVisible();
  expect((await activeWebhooks(request)).activeConfiguration).toEqual(winner);
  expect(
    (await activeWebhooks(request)).items.some((item) => item.id === target),
  ).toBe(false);
  expect(
    api.filter(
      ({ method, path }) =>
        method === "DELETE" && path.endsWith(`/objects/webhooks/${target}`),
    ),
  ).toHaveLength(1);
  expect(
    api.filter(
      ({ method, path }) =>
        method !== "GET" && path.startsWith("/api/notifications"),
    ),
  ).toEqual([]);
  // With the removed row gone, focus stays inside the usable list.
  expect(
    await page.evaluate(() =>
      Boolean(
        document
          .getElementById("notification-definitions-background")
          ?.contains(document.activeElement),
      ),
    ),
  ).toBe(true);
});

test("[Task65.3] a slow toggle keeps its sent progress label through the shared exit", async ({
  page,
  request,
}) => {
  const target = "slow-exit-webhook";
  await keepWebhookVisible(request, [target]);
  await publishWebhook(
    request,
    (await activeWebhooks(request)).activeConfiguration,
    target,
    { enabled: true },
  );
  const api = recordApiCalls(page);
  let writes = 0;
  const writePath = `**/api/configuration/revisions/*/objects/webhooks/${target}/disable`;
  // The real server applies the one write; its reply arrives after the
  // command's own progress was painted.
  await page.route(writePath, async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    writes += 1;
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    await route.fulfill({ response });
  });
  try {
    await openWebhooks(page);
    const row = webhookRow(page, target);
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "停用", exact: true }).click();
    const card = page.getByRole("dialog", { name: `停用定义 ${target}` });
    await expect(card).toBeVisible();
    await page.evaluate(() => {
      const frames: {
        pending: boolean;
        exiting: boolean;
        label: string | null;
      }[] = [];
      (
        window as unknown as { __confirmFrames: typeof frames }
      ).__confirmFrames = frames;
      const tick = () => {
        const layer = document
          .querySelector(".mf-notification-confirm-card")
          ?.closest(".mf-modal-layer");
        const button = layer?.querySelector<HTMLElement>(
          ".mf-modal-footer .mf-command-button",
        );
        if (layer !== null && layer !== undefined && button) {
          frames.push({
            pending: button.hasAttribute("data-pending"),
            exiting: layer.classList.contains("mf-modal-layer-exiting"),
            label: button.getAttribute("aria-label"),
          });
          requestAnimationFrame(tick);
        }
      };
      requestAnimationFrame(tick);
    });
    await card.getByRole("button", { name: "确认停用", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "正在停用", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(`「${target}」已停用`, { exact: true }),
    ).toBeVisible({ timeout: 8_000 });
    await expect(card).toHaveCount(0);

    // Every painted exit frame still carries the command that was sent; the
    // button never switches back to its idle label before the card disappears.
    const frames = await page.evaluate(
      () =>
        (
          window as unknown as {
            __confirmFrames?: {
              pending: boolean;
              exiting: boolean;
              label: string | null;
            }[];
          }
        ).__confirmFrames ?? [],
    );
    expect(frames.some((frame) => frame.pending)).toBe(true);
    const exiting = frames.filter((frame) => frame.exiting);
    expect(exiting.length).toBeGreaterThan(0);
    expect(
      exiting.every((frame) => frame.pending && frame.label === "正在停用"),
    ).toBe(true);

    // One write, the real read-back and the settled row.
    expect(writes).toBe(1);
    await expect(webhookRow(page, target)).toContainText("已停用");
    await expect(
      webhookRow(page, target).getByRole("button", {
        name: "启用",
        exact: true,
      }),
    ).toBeFocused();
    expect(
      api.filter(
        ({ method, path }) =>
          method !== "GET" &&
          path.endsWith(`/objects/webhooks/${target}/disable`),
      ),
    ).toHaveLength(1);
  } finally {
    await page.unroute(writePath);
  }
});

for (const { scheme, viewport } of [
  { scheme: "dark", viewport: { width: 1280, height: 900, label: "desktop" } },
  { scheme: "light", viewport: { width: 1280, height: 900, label: "desktop" } },
  { scheme: "dark", viewport: { width: 390, height: 520, label: "narrow" } },
  { scheme: "light", viewport: { width: 390, height: 520, label: "narrow" } },
  { scheme: "dark", viewport: { width: 1280, height: 380, label: "short" } },
  { scheme: "light", viewport: { width: 1280, height: 380, label: "short" } },
] as const) {
  test(`[Task65.3] the confirmation card reads as one column in ${scheme} ${viewport.label} view`, async ({
    page,
    request,
  }, testInfo) => {
    // The pinned design's own record and receiver address: the same data in
    // both themes at the desktop, 390x520 and short viewports.
    const target = "media-notify";
    const endpoint = "https://notify.example.invalid/mediaflow";
    const longTarget = `long-address-${scheme}-${viewport.label}`;
    const longEndpoint = `https://notify.example.invalid/${"archive/".repeat(8)}mediaflow`;
    const narrow = viewport.width === 390;
    const expectedWidth = narrow ? 382 : 462;
    const expectedToggleHeight = narrow ? 207 : 232;
    const expectedDeleteHeight = narrow ? 259 : 264;
    await keepWebhookVisible(request, [target, longTarget]);
    await ensureDesignWebhook(request, target, endpoint);
    await publishWebhook(
      request,
      (await activeWebhooks(request)).activeConfiguration,
      longTarget,
      { url: longEndpoint, enabled: true },
    );
    await page.goto("/");
    await submitSignIn(page, accountForToken(ADMIN_TOKEN));
    await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
    await page.goto("/configuration");
    await page.getByRole("button", { name: "外观设置", exact: true }).click();
    await page
      .getByRole("radio", { name: scheme === "dark" ? /影院深色/ : /通透浅色/ })
      .check();
    await expect(page.locator("html")).toHaveAttribute(
      "data-appearance-scheme",
      scheme,
    );
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    const api = recordApiCalls(page);
    const writes = () =>
      api.filter(
        ({ method, path }) =>
          method !== "GET" && path.includes("/objects/webhooks"),
      );
    const endpointShape = (card: typeof row) =>
      card.locator(".mf-notification-endpoint").evaluate((element) => {
        const style = getComputedStyle(element);
        const lineHeight = Number.parseFloat(style.lineHeight);
        return {
          lines: Math.round(
            element.getBoundingClientRect().height / lineHeight,
          ),
          clipped: element.scrollWidth > element.clientWidth + 1,
        };
      });
    const expectDesignHeight = (
      box: { readonly height: number } | null,
      expected: number,
    ) => {
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(expected - 1);
      expect(box!.height).toBeLessThanOrEqual(expected + 1);
    };
    await enterWebhooks(page);
    const row = webhookRow(page, target);
    await expect(row).toBeVisible();
    await expect(row).toContainText(endpoint);
    // The design's six in-line entries sit in the row's one action column in
    // this exact order: view, edit, signed test, copy, the state toggle and
    // delete. The signed test is a row command, not a definition-card bypass.
    const group = row.getByRole("group", { name: `${target} 的操作` });
    await expect(group.locator("a, button")).toHaveCount(6);
    const entriesLocator = group.locator("a, button");
    expect(await entriesLocator.allTextContents()).toEqual([
      "查看定义",
      "编辑定义",
      "发送测试",
      "复制",
      "停用",
      "删除",
    ]);
    // Two rows of three equal buttons at every width; icons stay on the
    // desktop layout and disappear on narrower ones, as the fixed design.
    const boxes = await entriesLocator.evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return {
          x: Math.round(box.x),
          y: Math.round(box.y),
          width: Math.round(box.width),
        };
      }),
    );
    expect(boxes).toHaveLength(6);
    const firstRowY = boxes[0]!.y;
    const secondRowY = boxes[3]!.y;
    expect(secondRowY).toBeGreaterThan(firstRowY);
    for (const index of [1, 2]) {
      expect(boxes[index]!.y).toBe(firstRowY);
      expect(boxes[index + 3]!.y).toBe(secondRowY);
    }
    expect(new Set(boxes.map((box) => box.width)).size).toBe(1);
    const icons = group.locator(".mf-notification-action-icon");
    await expect(icons).toHaveCount(6);
    if (narrow) {
      await expect(icons.first()).toBeHidden();
      await expect(icons.last()).toBeHidden();
    } else {
      await expect(icons.first()).toBeVisible();
      await expect(
        group
          .getByRole("button", { name: "发送测试", exact: true })
          .locator(".mf-notification-action-icon"),
      ).toBeVisible();
    }
    // The design's toggle card is just the identity, its one-line address and
    // the two actions; no extra explanation is added above those fixed buttons.
    await group.getByRole("button", { name: "停用", exact: true }).click();
    const toggleCard = page.getByRole("dialog", { name: `停用定义 ${target}` });
    await expect(toggleCard).toBeVisible();
    await expect(toggleCard).toHaveCSS("opacity", "1");
    await expect(toggleCard).toContainText(endpoint);
    await expect(
      toggleCard.locator(".mf-notification-confirm-statement"),
    ).toHaveCount(0);
    const toggleBox = await toggleCard.boundingBox();
    expectDesignHeight(toggleBox, expectedToggleHeight);
    expect(Math.round(toggleBox!.width)).toBe(expectedWidth);
    expect(await endpointShape(toggleCard)).toEqual({
      lines: 1,
      clipped: false,
    });
    await page.screenshot({
      path: testInfo.outputPath(
        `notification-toggle-${scheme}-${viewport.label}.png`,
      ),
      animations: "disabled",
    });
    await toggleCard.getByRole("button", { name: "取消", exact: true }).click();
    await expect(toggleCard).toHaveCount(0);
    expect(writes()).toEqual([]);

    // The removal keeps its design statement and the same geometry.
    await group.getByRole("button", { name: "删除", exact: true }).click();
    const card = page.getByRole("alertdialog", { name: `删除定义 ${target}` });
    await expect(card).toBeVisible();
    await expect(card).toHaveCSS("opacity", "1");
    await expect(card).toContainText(target);
    await expect(card).toContainText(endpoint);
    await expect(card).toContainText(
      "删除后，该 Webhook 将停止接收新通知。已有投递记录仍可查看。",
    );
    expect(await endpointShape(card)).toEqual({ lines: 1, clipped: false });
    const box = await card.boundingBox();
    expectDesignHeight(box, expectedDeleteHeight);
    expect(Math.round(box!.width)).toBe(expectedWidth);
    // The destructive confirmation starts on its non-destructive close entry,
    // never on the removal itself.
    await expect(
      card.getByRole("button", { name: "关闭确认卡片", exact: true }),
    ).toBeFocused();
    await expect(
      card.getByRole("button", { name: "确认删除", exact: true }),
    ).not.toBeFocused();
    // The dangerous action stays reachable with Tab.
    await page.keyboard.press("Tab");
    await expect(
      card.getByRole("button", { name: "取消", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      card.getByRole("button", { name: "确认删除", exact: true }),
    ).toBeFocused();
    // The whole card stays inside the viewport with both actions reachable.
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 1);
    await expect(
      card.getByRole("button", { name: "确认删除", exact: true }),
    ).toBeInViewport();
    await expect(
      card.getByRole("button", { name: "取消", exact: true }),
    ).toBeInViewport();
    await page.screenshot({
      path: testInfo.outputPath(
        `notification-confirm-${scheme}-${viewport.label}.png`,
      ),
      animations: "disabled",
    });
    // Keyboard: Tab stays inside the one card and Escape leaves it untouched.
    const focusables = card.locator("button:not(:disabled)");
    expect(await focusables.count()).toBeGreaterThanOrEqual(2);
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(
      webhookRow(page, target).getByRole("button", {
        name: "删除",
        exact: true,
      }),
    ).toBeFocused();
    await expect(webhookRow(page, target)).toContainText("已启用");
    // Reopening from the same keyboard entry keeps the close entry focused.
    await page.keyboard.press("Enter");
    const reopened = page.getByRole("alertdialog", {
      name: `删除定义 ${target}`,
    });
    await expect(reopened).toBeVisible();
    await expect(
      reopened.getByRole("button", { name: "关闭确认卡片", exact: true }),
    ).toBeFocused();
    await expect(
      reopened.getByRole("button", { name: "确认删除", exact: true }),
    ).not.toBeFocused();
    await page.keyboard.press("Escape");
    await expect(reopened).toHaveCount(0);
    await expect(
      webhookRow(page, target).getByRole("button", {
        name: "删除",
        exact: true,
      }),
    ).toBeFocused();

    // A longer HTTPS receiver than the design's sample still wraps inside the
    // same card instead of widening it or hiding the two actions.
    const longRow = webhookRow(page, longTarget);
    await expect(longRow).toBeVisible();
    await longRow.getByRole("button", { name: "停用", exact: true }).click();
    const longCard = page.getByRole("dialog", {
      name: `停用定义 ${longTarget}`,
    });
    await expect(longCard).toBeVisible();
    await expect(longCard).toHaveCSS("opacity", "1");
    const longEndpointShape = await endpointShape(longCard);
    expect(longEndpointShape.lines).toBeGreaterThan(1);
    expect(longEndpointShape.clipped).toBe(false);
    const longBox = await longCard.boundingBox();
    expect(Math.round(longBox!.width)).toBe(expectedWidth);
    await expect(
      longCard.getByRole("button", { name: "确认停用", exact: true }),
    ).toBeInViewport();
    await expect(
      longCard.getByRole("button", { name: "取消", exact: true }),
    ).toBeInViewport();
    await longCard.getByRole("button", { name: "取消", exact: true }).click();
    await expect(longCard).toHaveCount(0);
  });
}

test("[Task65.4] the row sends one version-bound signed test and changes no delivery", async ({
  page,
  request,
}) => {
  const headers = { Authorization: `Bearer ${ADMIN_TOKEN}` };
  await request.post(`${BASE}/__harness__/reset-webhook-requests`);
  const inventoryBefore = (await (
    await request.get(`${BASE}/api/operations/notifications/webhooks`, {
      headers,
    })
  ).json()) as {
    readonly activeConfiguration: {
      readonly revisionId: string;
      readonly version: number;
    };
    readonly items: readonly {
      readonly id: string;
      readonly url: string;
      readonly actions: { readonly test: { readonly available: boolean } };
    }[];
  };
  const target = inventoryBefore.items.find(
    (item) => item.id === "operations-webhook",
  )!;
  expect(target.actions.test.available).toBe(true);
  const deliveriesBefore = (await (
    await request.get(`${BASE}/api/notifications?limit=200`, { headers })
  ).json()) as { readonly total: number };
  const api = recordApiCalls(page);
  await connect(page, ADMIN_TOKEN);
  await enterWebhooks(page);
  const row = webhookRow(page, "operations-webhook");
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "发送测试", exact: true }).click();
  const confirmation = page.getByRole("dialog", {
    name: "发送测试 operations-webhook",
  });
  await expect(
    confirmation.getByText("operations-webhook", { exact: true }),
  ).toBeVisible();
  await expect(
    confirmation.getByText(target.url, { exact: true }),
  ).toBeVisible();
  await confirmation
    .getByRole("button", { name: "发送测试", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("测试发送成功。", { exact: true })).toBeVisible();

  // The controlled receiver holds exactly one probe. Its URL, HMAC signature,
  // timestamp and body all identify the one explicit test and its definition.
  const sent = (await (
    await request.get(`${BASE}/__harness__/webhook-requests`)
  ).json()) as {
    readonly requests: readonly {
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: string;
    }[];
  };
  expect(sent.requests).toHaveLength(1);
  const probe = sent.requests[0]!;
  expect(probe.url).toBe(target.url);
  expect(probe.headers["X-MediaFlow-Webhook"]).toBe("operations-webhook");
  expect(probe.headers["X-MediaFlow-Signature"]).toMatch(
    /^sha256=[0-9a-f]{64}$/,
  );
  expect(probe.headers["X-MediaFlow-Timestamp"]).toMatch(/^\d+$/);
  const body = JSON.parse(probe.body) as {
    readonly type: string;
    readonly testId: string;
    readonly timestamp: string;
  };
  expect(body.type).toBe("webhook.test");
  expect(probe.headers["X-MediaFlow-Test"]).toBe(body.testId);
  expect(body.timestamp).not.toBe("");

  const inventoryAfter = (await (
    await request.get(`${BASE}/api/operations/notifications/webhooks`, {
      headers,
    })
  ).json()) as {
    readonly activeConfiguration: {
      readonly revisionId: string;
      readonly version: number;
    };
  };
  expect(inventoryAfter.activeConfiguration).toEqual(
    inventoryBefore.activeConfiguration,
  );
  const deliveriesAfter = (await (
    await request.get(`${BASE}/api/notifications?limit=200`, { headers })
  ).json()) as { readonly total: number };
  expect(deliveriesAfter.total).toBe(deliveriesBefore.total);
  expect(
    api.filter(
      (entry) =>
        entry.method === "POST" &&
        entry.path ===
          "/api/operations/notifications/webhooks/operations-webhook/test",
    ),
  ).toHaveLength(1);
  expect(
    api.filter(
      (entry) =>
        entry.method !== "GET" &&
        entry.method !== "HEAD" &&
        entry.path.startsWith("/api/configuration/"),
    ),
  ).toEqual([]);
  expect(
    api.filter(
      (entry) =>
        entry.method === "POST" && entry.path.startsWith("/api/notifications"),
    ),
  ).toEqual([]);
  expect(
    api.filter(
      (entry) =>
        entry.method === "POST" &&
        entry.path.startsWith("/api/operations/runs"),
    ),
  ).toEqual([]);
});

test("[Task65.4] a receiver refusal is stated as a sent request without changing the Active", async ({
  page,
  request,
}) => {
  const headers = { Authorization: `Bearer ${ADMIN_TOKEN}` };
  await request.post(`${BASE}/__harness__/reset-webhook-requests`);
  await request.post(`${BASE}/__harness__/webhook-response?status=403`);
  try {
    const before = (await (
      await request.get(`${BASE}/api/operations/notifications/webhooks`, {
        headers,
      })
    ).json()) as {
      readonly activeConfiguration: {
        readonly revisionId: string;
        readonly version: number;
      };
    };
    await connect(page, ADMIN_TOKEN);
    await enterWebhooks(page);
    await webhookRow(page, "operations-webhook")
      .getByRole("button", { name: "发送测试", exact: true })
      .click();
    const confirmation = page.getByRole("dialog", {
      name: "发送测试 operations-webhook",
    });
    await confirmation
      .getByRole("button", { name: "发送测试", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText(/接收端返回 HTTP 403/)).toBeVisible();
    await expect(page.getByText(/请求已送达接收端/)).toBeVisible();
    const sent = (await (
      await request.get(`${BASE}/__harness__/webhook-requests`)
    ).json()) as { readonly requests: readonly unknown[] };
    expect(sent.requests).toHaveLength(1);
    const after = (await (
      await request.get(`${BASE}/api/operations/notifications/webhooks`, {
        headers,
      })
    ).json()) as {
      readonly activeConfiguration: {
        readonly revisionId: string;
        readonly version: number;
      };
    };
    expect(after.activeConfiguration).toEqual(before.activeConfiguration);
  } finally {
    await request.post(`${BASE}/__harness__/reset-webhook-requests`);
  }
});

test("[PATCH-20261215-1] [Task65.4] a slow row test keeps the keyboard on its confirm button and sends once", async ({
  page,
  request,
}) => {
  await request.post(`${BASE}/__harness__/reset-webhook-requests`);
  await keepWebhookVisible(request, ["operations-webhook"]);
  await connect(page, ADMIN_TOKEN);
  await enterWebhooks(page);
  const row = webhookRow(page, "operations-webhook");
  const entry = row.getByRole("button", { name: "发送测试", exact: true });
  await entry.press("Enter");
  const card = page.getByRole("dialog", {
    name: "发送测试 operations-webhook",
  });
  const confirm = card.getByRole("button", {
    name: "发送测试",
    exact: true,
  });
  // Ready cards initially focus the header close control.
  await expect(
    card.getByRole("button", { name: "关闭确认卡片", exact: true }),
  ).toBeFocused();
  await confirm.focus();
  await page.route(
    "**/api/operations/notifications/webhooks/operations-webhook/test",
    async (route) => {
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 900));
      await route.fulfill({ response });
    },
  );
  await page.keyboard.press("Enter");
  const progress = card.getByRole("button", { name: "发送中" });
  await expect(progress).toBeVisible();
  await expect(page.getByText("测试发送成功。", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(entry).toBeFocused();
  const sent = (await (
    await request.get(`${BASE}/__harness__/webhook-requests`)
  ).json()) as { readonly requests: readonly unknown[] };
  expect(sent.requests).toHaveLength(1);
});

test("[Task65.4] a moved configuration is refused as the fixed short notice", async ({
  page,
  request,
}) => {
  await request.post(`${BASE}/__harness__/reset-webhook-requests`);
  await keepWebhookVisible(request, ["operations-webhook"]);
  const before = await activeWebhooks(request);
  const target = before.items.find((item) => item.id === "operations-webhook")!;
  await connect(page, ADMIN_TOKEN);
  await enterWebhooks(page);
  const row = webhookRow(page, "operations-webhook");
  await row.getByRole("button", { name: "发送测试", exact: true }).click();
  const card = page.getByRole("dialog", {
    name: "发送测试 operations-webhook",
  });
  await expect(card).toBeVisible();
  // Another session moves the same definition before this confirmation.
  const movedUrl = "https://example.invalid/hooks/moved-before-test";
  const active = (await activeWebhooks(request)).activeConfiguration;
  const moved = await request.put(
    `${webhookObjects(active)}/operations-webhook`,
    {
      headers: WEBHOOK_ADMIN,
      data: {
        expectedVersion: active.version,
        object: {
          id: "operations-webhook",
          url: movedUrl,
          secretEnv: "MEDIAFLOW_WEBHOOK_SECRET",
          events: [
            "task.completed",
            "task.failed",
            "task.cancelled",
            "schedule.emitted",
          ],
          enabled: target.enabled,
          timeoutSeconds: 10,
          maxAttempts: 5,
          baseRetrySeconds: 5,
          maxRetrySeconds: 300,
        },
      },
    },
  );
  expect(moved.status()).toBe(200);
  await card.getByRole("button", { name: "发送测试", exact: true }).click();
  await expect(card).toHaveCount(0);
  const shortNotice = page.locator(".mf-storage-success-toast", {
    hasText: "未发送测试：配置已更新。请刷新清单后重新确认。",
  });
  await expect(shortNotice).toBeVisible();
  await expect(page.locator(".mf-automation-success-toast")).toHaveCount(0);
  await expect(row).toContainText(movedUrl);
  await expect(
    row.getByRole("button", { name: "发送测试", exact: true }),
  ).toBeFocused();
  const sent = (await (
    await request.get(`${BASE}/__harness__/webhook-requests`)
  ).json()) as { readonly requests: readonly unknown[] };
  expect(sent.requests).toHaveLength(0);
});

test("[PATCH-20261215-1] [Task65.6] a late recovery read leaves a departed list and focus alone", async ({
  page,
  request,
}) => {
  const seeded = await request.post(
    `${BASE}/__harness__/seed-dead-letter-delivery`,
  );
  expect(seeded.ok()).toBeTruthy();
  const seededDelivery = (await seeded.json()) as {
    readonly deliveryId: string;
  };

  await connect(page, ADMIN_TOKEN);
  await page.goto("/operations/notifications/deliveries");
  const row = page.locator(
    `#notification-delivery-${seededDelivery.deliveryId}`,
  );
  await expect(row.getByText("死信", { exact: true })).toBeVisible();
  await row.getByRole("button", { name: "查看投递", exact: true }).click();
  const detail = page.getByRole("dialog", {
    name: `投递 ${seededDelivery.deliveryId}`,
  });
  await detail.getByRole("button", { name: "重新入队" }).click();
  const confirmation = page.getByRole("dialog", {
    name: `重新入队 ${seededDelivery.deliveryId}`,
  });

  let releaseOldRead!: () => void;
  const oldReadGate = new Promise<void>((resolve) => {
    releaseOldRead = resolve;
  });
  let holdOldRead = false;
  let oldReadStarted = false;
  await page.route("**/api/notifications?*", async (route) => {
    const url = new URL(route.request().url());
    if (
      holdOldRead &&
      route.request().method() === "GET" &&
      url.pathname === "/api/notifications"
    ) {
      oldReadStarted = true;
      await oldReadGate;
    }
    await route.continue().catch(() => undefined);
  });
  try {
    holdOldRead = true;
    await confirmation.getByRole("button", { name: "确认重新入队" }).click();
    await expect(
      page.getByText("已将投递重新入队。", { exact: true }),
    ).toBeVisible();
    await expect.poll(() => oldReadStarted).toBe(true);

    // Leave while the old list readback is still held.
    await page
      .getByRole("link", { name: "Configuration", exact: true })
      .click();
    await expect(page).toHaveURL(/\/configuration$/);
    releaseOldRead();
    await page.waitForTimeout(200);

    await page
      .getByRole("link", { name: "Notifications", exact: true })
      .click();
    await page.getByRole("link", { name: "投递记录", exact: true }).click();
    await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
    const pendingRow = page.locator(
      `#notification-delivery-${seededDelivery.deliveryId}`,
    );
    await expect(pendingRow.getByText("待投递", { exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByText("已将投递重新入队。", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "投递状态" })).toHaveCount(
      0,
    );
  } finally {
    releaseOldRead();
    await page.unroute("**/api/notifications?*");
  }
});

test("[PATCH-20261215-1] [Task65.6] a recovered last-page row keeps its recovery focus in the rebuilt range", async ({
  page,
  request,
}) => {
  const headers = { Authorization: `Bearer ${ADMIN_TOKEN}` };
  // The shared real database can already hold other dead letters. Requeue
  // them through the same supported command so this journey owns exactly the
  // bounded 21 rows it is about to seed.
  const existing = await readAllDeliveries(request, "dead-letter");
  for (const item of existing) {
    const cleared = await request.post(
      `${BASE}/api/notifications/${item.deliveryId}/requeue`,
      {
        headers,
        data: {
          expectedStatus: item.status,
          expectedUpdatedAt: item.updatedAt,
        },
      },
    );
    expect(cleared.ok()).toBeTruthy();
  }
  const seededIds: string[] = [];
  for (let index = 0; index < 21; index += 1) {
    const seeded = await request.post(
      `${BASE}/__harness__/seed-dead-letter-delivery`,
    );
    expect(seeded.ok()).toBeTruthy();
    const body = (await seeded.json()) as { readonly deliveryId: string };
    seededIds.push(body.deliveryId);
  }

  const api = recordApiCalls(page);
  await connect(page, ADMIN_TOKEN);
  await page.goto("/operations/notifications/deliveries");
  const list = page.getByRole("region", { name: "投递记录", exact: true });
  const cards = list.getByRole("listitem");
  await expect(cards).toHaveCount(20);
  // Read forward to the second batch instead of using a page control.
  await page.evaluate(() => {
    const scroller = document.scrollingElement ?? document.documentElement;
    scroller.scrollTop = scroller.scrollHeight;
  });
  const targetId = seededIds[0]!;
  const lastDeliveryId = targetId;
  const targetRow = page.locator(`#notification-delivery-${targetId}`);
  await expect(targetRow).toBeVisible();
  await targetRow
    .getByRole("button", { name: "查看投递", exact: true })
    .click();
  const detail = page.getByRole("dialog", { name: `投递 ${targetId}` });
  await detail.getByRole("button", { name: "重新入队" }).click();
  const confirmation = page.getByRole("dialog", {
    name: `重新入队 ${targetId}`,
  });
  await confirmation.getByRole("button", { name: "确认重新入队" }).click();
  await expect(
    page.getByText("已将投递重新入队。", { exact: true }),
  ).toBeVisible();

  // The browsed range is rebuilt; the recovered row stays visible with its
  // new pending state and keeps the focus, without a filter or page control.
  await expect(targetRow.getByText("待投递", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/operations\/notifications\/deliveries$/);
  await expect(page.getByRole("combobox", { name: "投递状态" })).toHaveCount(0);
  await expect(
    targetRow.getByRole("button", { name: "查看投递", exact: true }),
  ).toBeFocused();

  const recovered = await request.get(
    `${BASE}/api/operations/notifications/deliveries/${lastDeliveryId}`,
    { headers },
  );
  expect(recovered.ok()).toBeTruthy();
  expect(await recovered.json()).toMatchObject({
    deliveryId: lastDeliveryId,
    status: "pending",
    attempts: 0,
  });
  expect(
    api.filter(
      (call) =>
        call.method === "POST" &&
        call.path === `/api/notifications/${lastDeliveryId}/requeue`,
    ),
  ).toHaveLength(1);
});

test("[PATCH-20261214-2] a failed definition continuation keeps read rows and retries its exact cursor", async ({
  page,
  request,
}) => {
  await keepWebhookVisible(request, []);
  let active = (await activeWebhooks(request)).activeConfiguration;
  let count = (await activeWebhooks(request)).items.length;
  while (count < 102) {
    active = await publishWebhook(
      request,
      active,
      `patch-tail-${String(count).padStart(3, "0")}`,
    );
    count += 1;
  }
  const calls = recordApiCalls(page);
  await openWebhooks(page);
  await expect(page.locator(".mf-notification-list-card")).toHaveCount(100);
  let failed = false;
  const cursors: string[] = [];
  await page.route(
    (url) => url.pathname === WEBHOOK_LIST && url.searchParams.has("after"),
    async (route) => {
      cursors.push(new URL(route.request().url()).searchParams.get("after")!);
      if (!failed) {
        failed = true;
        await route.fulfill({
          status: 503,
          json: { error: { code: "service_unavailable" } },
        });
        return;
      }
      await route.continue();
    },
  );
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(
    page.getByRole("button", { name: "重新加载", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".mf-notification-list-card")).toHaveCount(100);
  await page.getByRole("button", { name: "重新加载", exact: true }).click();
  await expect(page.locator(".mf-notification-list-card")).toHaveCount(102);
  expect(cursors.length).toBeGreaterThanOrEqual(2);
  expect(cursors[1]).toBe(cursors[0]);
  const ids = await page
    .locator(".mf-notification-list-card")
    .evaluateAll((rows) => rows.map((row) => row.id));
  expect(new Set(ids).size).toBe(102);
  expect(
    calls.filter(
      (call) =>
        call.method === "GET" &&
        call.path === WEBHOOK_LIST &&
        call.search === "" &&
        call.path === WEBHOOK_LIST,
    ).length,
  ).toBeLessThanOrEqual(1);
  await page.unroute(
    (url) => url.pathname === WEBHOOK_LIST && url.searchParams.has("after"),
  );
});

test("[PATCH-20261215-1] [PATCH-20261214-2] missing Webhook edit and copy entries hold the old list until their failure card exits", async ({
  page,
  request,
}) => {
  await keepWebhookVisible(request, [
    "missing-edit-check",
    "missing-copy-check",
  ]);
  let active = (await activeWebhooks(request)).activeConfiguration;
  const existing = new Set(
    (await activeWebhooks(request)).items.map((item) => item.id),
  );
  if (!existing.has("missing-edit-check")) {
    active = await publishWebhook(request, active, "missing-edit-check");
  }
  if (!existing.has("missing-copy-check")) {
    await publishWebhook(request, active, "missing-copy-check");
  }
  const open = async () => {
    const context = await page
      .context()
      .browser()!
      .newContext({
        baseURL: BASE,
        viewport: { width: 1280, height: 800 },
      });
    const second = await context.newPage();
    await openWebhooks(second);
    await expect(webhookRow(second, "missing-edit-check")).toBeVisible();
    await expect(webhookRow(second, "missing-copy-check")).toBeVisible();
    return { context, second };
  };
  const editPage = await open();
  await openWebhooks(page);
  await expect(webhookRow(page, "missing-edit-check")).toBeVisible();
  await expect(webhookRow(page, "missing-copy-check")).toBeVisible();

  let current = (await activeWebhooks(request)).activeConfiguration;
  for (const id of ["missing-edit-check", "missing-copy-check"]) {
    const removed = await request.delete(`${webhookObjects(current)}/${id}`, {
      headers: WEBHOOK_ADMIN,
      data: { expectedVersion: current.version },
    });
    expect(removed.status()).toBe(200);
    current = (await activeWebhooks(request)).activeConfiguration;
  }

  const editReads = recordApiCalls(page);
  await webhookRow(page, "missing-edit-check")
    .getByRole("button", { name: "编辑定义", exact: true })
    .click();
  const editDialog = page.getByRole("dialog");
  await expect(editDialog.getByText("加载失败", { exact: true })).toBeVisible();
  await expect(
    editDialog.getByText("这个 Webhook 定义已不在当前配置中"),
  ).toBeVisible();
  await expect(webhookRow(page, "missing-edit-check")).toHaveCount(1);
  await expect
    .poll(
      () =>
        editReads.filter(
          (call) =>
            call.method === "GET" &&
            call.path === WEBHOOK_LIST &&
            call.search === "",
        ).length,
    )
    .toBe(1);
  await editDialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(editDialog).toHaveCount(0);
  await expect(webhookRow(page, "missing-edit-check")).toHaveCount(0);
  expect(
    editReads.filter(
      (call) =>
        call.method === "GET" &&
        call.path === WEBHOOK_LIST &&
        call.search === "",
    ).length,
  ).toBe(1);

  const copyReads = recordApiCalls(editPage.second);
  await webhookRow(editPage.second, "missing-copy-check")
    .getByRole("button", { name: "复制", exact: true })
    .click();
  const copyDialog = editPage.second.getByRole("dialog");
  await expect(copyDialog.getByText("加载失败", { exact: true })).toBeVisible();
  await expect(copyDialog.getByText("复制源已不在当前配置中")).toBeVisible();
  await expect(webhookRow(editPage.second, "missing-copy-check")).toHaveCount(
    1,
  );
  await expect
    .poll(
      () =>
        copyReads.filter(
          (call) =>
            call.method === "GET" &&
            call.path === WEBHOOK_LIST &&
            call.search === "",
        ).length,
    )
    .toBe(1);
  await copyDialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(copyDialog).toHaveCount(0);
  await expect(webhookRow(editPage.second, "missing-copy-check")).toHaveCount(
    0,
  );
  await editPage.context.close();
});

test("[PATCH-20261215-1] [PATCH-20261214-2] a confirmed save's single silent readback adopts the current list", async ({
  page,
  request,
}) => {
  await keepWebhookVisible(request, []);
  const id = "silent-readback-webhook";
  const calls = recordApiCalls(page);
  let saved = false;
  let readbackReads = 0;
  page.on("response", (response) => {
    if (
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/objects/webhooks") &&
      response.status() === 200
    ) {
      saved = true;
    }
  });
  await page.route(
    (url) => url.pathname === WEBHOOK_LIST,
    async (route) => {
      if (route.request().method() !== "GET" || !saved) {
        await route.continue();
        return;
      }
      readbackReads += 1;
      if (readbackReads === 1) {
        await route.fulfill({
          status: 503,
          json: { error: { code: "service_unavailable" } },
        });
        return;
      }
      await route.continue();
    },
  );
  await openWebhooks(page);
  const card = await openNewWebhook(page, id);
  await card.getByRole("button", { name: "保存", exact: true }).click();
  const notice = page.getByText(`已新建 Webhook「${id}」。`, { exact: true });
  await expect(notice).toBeVisible();
  await expect(page.getByText("清单读取失败", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "重新读取", exact: true }),
  ).toBeVisible();
  // The one silent read restores the real list without an explicit retry.
  await expect(webhookRow(page, id)).toBeVisible({ timeout: 8_000 });
  await expect(page.getByText("清单读取失败", { exact: true })).toHaveCount(0);
  await expect(notice).toHaveCount(1);
  expect(readbackReads).toBe(2);
  expect(
    calls.filter(
      (call) =>
        call.method === "POST" && call.path.endsWith("/objects/webhooks"),
    ),
  ).toHaveLength(1);
});

test("[PATCH-20261215-1] [PATCH-20261214-2] a failed manual readback retry schedules no further automatic read", async ({
  page,
  request,
}) => {
  await keepWebhookVisible(request, []);
  const id = "manual-retry-readback-webhook";
  const calls = recordApiCalls(page);
  let saved = false;
  let readbackReads = 0;
  page.on("response", (response) => {
    if (
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/objects/webhooks") &&
      response.status() === 200
    ) {
      saved = true;
    }
  });
  await page.route(
    (url) => url.pathname === WEBHOOK_LIST,
    async (route) => {
      if (route.request().method() !== "GET" || !saved) {
        await route.continue();
        return;
      }
      readbackReads += 1;
      if (readbackReads <= 3) {
        await route.fulfill({
          status: 503,
          json: { error: { code: "service_unavailable" } },
        });
        return;
      }
      await route.continue();
    },
  );
  await openWebhooks(page);
  const card = await openNewWebhook(page, id);
  await card.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByText(`已新建 Webhook「${id}」。`, { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("清单读取失败", { exact: true })).toBeVisible();
  // First readback and its one automatic readback fail, then one explicit
  // manual retry fails too.
  await expect.poll(() => readbackReads).toBe(2);
  await page.getByRole("button", { name: "重新读取", exact: true }).click();
  await expect.poll(() => readbackReads).toBe(3);
  await expect(page.getByText("清单读取失败", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "重新读取", exact: true }),
  ).toBeEnabled();
  await page.waitForTimeout(1_200);
  expect(readbackReads).toBe(3);
  await expect(page.getByText("清单读取失败", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "重新读取", exact: true }).click();
  await expect(webhookRow(page, id)).toBeVisible({ timeout: 8_000 });
  await expect(page.getByText("清单读取失败", { exact: true })).toHaveCount(0);
  expect(readbackReads).toBe(4);
  expect(
    calls.filter(
      (call) =>
        call.method === "POST" && call.path.endsWith("/objects/webhooks"),
    ),
  ).toHaveLength(1);
});

for (const mode of ["new", "copy"] as const) {
  for (const readback of ["success", "failure"] as const) {
    test(`[PATCH-20261215-1] [PATCH-20261214-2] ${mode} save keeps its form feedback during a slow ${readback} list readback`, async ({
      page,
      request,
    }) => {
      const source = `feedback-source-${readback}`;
      const target =
        mode === "new" ? `feedback-new-${readback}` : `${source}-copy`;
      await keepWebhookVisible(request, [source]);
      if (
        mode === "copy" &&
        !(await activeWebhooks(request)).items.some(
          (item) => item.id === source,
        )
      ) {
        await publishWebhook(
          request,
          (await activeWebhooks(request)).activeConfiguration,
          source,
        );
      }
      const calls = recordApiCalls(page);
      await openWebhooks(page);
      let card: Locator;
      if (mode === "new") {
        card = await openNewWebhook(page, target);
      } else {
        await webhookRow(page, source)
          .getByRole("button", { name: "复制", exact: true })
          .click();
        card = page.getByRole("dialog", { name: `复制 Webhook ${source}` });
        await expect(card.getByLabel("标识符")).toHaveValue(target);
      }
      const writePattern = (url: URL) =>
        mode === "new"
          ? url.pathname.endsWith("/objects/webhooks")
          : url.pathname.endsWith(`/objects/webhooks/${source}/copy`);
      await page.route(writePattern, async (route) => {
        if (route.request().method() !== "POST") {
          await route.continue();
          return;
        }
        const response = await route.fetch();
        await new Promise((resolve) => setTimeout(resolve, 650));
        await route.fulfill({ response }).catch(() => undefined);
      });
      let armed = false;
      let readbackReads = 0;
      let readbackSettled = false;
      await page.route(
        (url) => url.pathname === WEBHOOK_LIST,
        async (route) => {
          if (route.request().method() !== "GET" || !armed) {
            await route.continue();
            return;
          }
          readbackReads += 1;
          if (readback === "failure") {
            readbackSettled = true;
            await route.fulfill({
              status: 503,
              json: { error: { code: "service_unavailable" } },
            });
            return;
          }
          const response = await route.fetch();
          readbackSettled = true;
          await route.fulfill({ response });
        },
      );
      armed = true;
      await card.getByRole("button", { name: "保存", exact: true }).click();
      await expect(
        card.getByRole("button", { name: "正在保存", exact: true }),
      ).toBeVisible();
      await expect(
        card.getByText("标识符已被占用。请更换标识符，再保存。", {
          exact: true,
        }),
      ).toHaveCount(0);
      await expect(
        card.getByText("此标识符已存在，请换一个。", { exact: true }),
      ).toHaveCount(0);
      await expect(card.getByText("最新读取失败", { exact: true })).toHaveCount(
        0,
      );
      await expect.poll(() => readbackReads).toBe(1);
      await expect.poll(() => readbackSettled).toBe(true);

      await expect(card).toHaveCount(0);
      const notice =
        mode === "new"
          ? `已新建 Webhook「${target}」。`
          : `已保存停用副本「${target}」。`;
      const toast = page.getByText(notice, { exact: true });
      await expect(toast).toBeVisible();
      await expect(toast).toHaveCount(1);
      if (readback === "failure") {
        await expect(
          page.getByText("清单读取失败", { exact: true }),
        ).toBeVisible();
      } else {
        await expect(webhookRow(page, target)).toBeVisible();
      }
      expect(
        calls.filter(
          (call) =>
            call.method === "POST" && call.path.includes("/objects/webhooks"),
        ),
      ).toHaveLength(1);
    });
  }
}

for (const timing of ["before", "after"] as const) {
  test(`[PATCH-20261215-1] [PATCH-20261214-2] a missing readback failure ${timing} the card exits is shown after an earlier save`, async ({
    page,
    request,
  }) => {
    const target = `missing-failure-${timing}`;
    const savedId = `missing-prior-save-${timing}`;
    await keepWebhookVisible(request, [target, savedId]);
    if (
      !(await activeWebhooks(request)).items.some((item) => item.id === target)
    ) {
      await publishWebhook(
        request,
        (await activeWebhooks(request)).activeConfiguration,
        target,
      );
    }
    const calls = recordApiCalls(page);
    await openWebhooks(page);
    await expect(webhookRow(page, target)).toBeVisible();
    const card = await openNewWebhook(page, savedId);
    await card.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.getByText(`已新建 Webhook「${savedId}」。`, { exact: true }),
    ).toBeVisible();
    await expect(webhookRow(page, savedId)).toBeVisible({ timeout: 8_000 });

    const current = (await activeWebhooks(request)).activeConfiguration;
    const removed = await request.delete(
      `${webhookObjects(current)}/${target}`,
      {
        headers: WEBHOOK_ADMIN,
        data: { expectedVersion: current.version },
      },
    );
    expect(removed.status()).toBe(200);

    let armed = false;
    let missingReads = 0;
    let releaseFailure!: () => void;
    const failureGate = new Promise<void>((resolve) => {
      releaseFailure = resolve;
    });
    const readbackRoute = async (
      route: Parameters<Parameters<typeof page.route>[1]>[0],
    ) => {
      if (route.request().method() !== "GET" || !armed) {
        await route.continue();
        return;
      }
      missingReads += 1;
      if (timing === "after") await failureGate;
      await route.fulfill({
        status: 503,
        json: { error: { code: "service_unavailable" } },
      });
    };
    const matchReadback = (url: URL) => url.pathname === WEBHOOK_LIST;
    await page.route(matchReadback, readbackRoute);
    armed = true;
    await webhookRow(page, target)
      .getByRole("button", { name: "查看定义", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("加载失败", { exact: true })).toBeVisible();
    await expect(
      dialog.getByText("这个 Webhook 定义已不在当前配置中"),
    ).toBeVisible();
    await expect(webhookRow(page, target)).toHaveCount(1);
    await expect.poll(() => missingReads).toBe(1);
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    if (timing === "after") {
      await expect(webhookRow(page, target)).toHaveCount(1);
      releaseFailure();
    }
    await expect(page.getByText("清单读取失败", { exact: true })).toBeVisible();
    await expect(webhookRow(page, target)).toHaveCount(0);
    armed = false;
    await page.getByRole("button", { name: "重新读取", exact: true }).click();
    await expect(webhookRow(page, savedId)).toBeVisible();
    await expect(page.getByText("清单读取失败", { exact: true })).toHaveCount(
      0,
    );
    await expect(webhookRow(page, target)).toHaveCount(0);
    expect(missingReads).toBe(1);
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" && call.path.endsWith("/objects/webhooks"),
      ),
    ).toHaveLength(1);
    await page.unroute(matchReadback, readbackRoute);
  });
}

test("[PATCH-20261215-1] [PATCH-20261214-2] a copy opening fails when the source Active changed before its suggestion lookup", async ({
  page,
  request,
}) => {
  const source = "copy-active-source";
  await keepWebhookVisible(request, [source]);
  if (
    !(await activeWebhooks(request)).items.some((item) => item.id === source)
  ) {
    await publishWebhook(
      request,
      (await activeWebhooks(request)).activeConfiguration,
      source,
    );
  }
  await openWebhooks(page);
  await expect(webhookRow(page, source)).toBeVisible();
  const sourcePath = `${WEBHOOK_LIST}/${source}`;
  await page.route(
    (url) => url.pathname === sourcePath,
    async (route) => {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      await publishWebhook(
        request,
        (await activeWebhooks(request)).activeConfiguration,
        "copy-active-newer",
      );
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  const copy = webhookRow(page, source).getByRole("button", {
    name: "复制",
    exact: true,
  });
  await copy.click();
  const failed = page.getByRole("dialog");
  await expect(failed.getByText("加载失败", { exact: true })).toBeVisible();
  await expect(failed.getByText("无法确认可用的副本标识符")).toBeVisible();
  await expect(failed.getByLabel("标识符")).toHaveCount(0);
  await failed.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await copy.click();
  const reopened = page.getByRole("dialog", { name: `复制 Webhook ${source}` });
  await expect(reopened.getByLabel("标识符")).toHaveValue(`${source}-copy`);
});

test("[PATCH-20261215-1] delivery return scroll keeps operator movement on desktop and narrow reduced motion", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const seeded = await page.request.post(
    `${BASE}/__harness__/seed-dead-letter-delivery`,
  );
  expect(seeded.ok()).toBeTruthy();
  const seededId = ((await seeded.json()) as { readonly deliveryId: string })
    .deliveryId;
  const items = [
    syntheticDeliveryItem(seededId, 0),
    ...syntheticDeliveryItems(60, 1),
  ];
  const firstCursor = "cursor-mixed-20";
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
  await page.route("**/api/notifications?*", async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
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
    const pageRead = syntheticDeliveryPage(cursor, items);
    await route.fulfill({
      status:
        cursor !== null && !cursor.startsWith("cursor-mixed-") ? 400 : 200,
      contentType: "application/json",
      body: JSON.stringify(pageRead.body),
    });
    resolved += 1;
  });
  await connect(page, ADMIN_TOKEN);
  const writes: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/") && request.method() !== "GET") {
      writes.push(`${request.method()} ${url.pathname}`);
    }
  });
  const rowSelector = "li[id^=notification-delivery-]";
  const idAttribute = "id";
  const listUrl = "/operations/notifications/deliveries";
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
      await scrollToBottom(page);
      await expect(rows).toHaveCount(40);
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
        const deliveryId = focus.rowId.replace(/^notification-delivery-/, "");
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        await expect(
          page.getByRole("dialog", { name: `投递 ${deliveryId}` }),
        ).toBeVisible();
        await expect(dialog).toContainText(deliveryId);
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
        page.getByRole("button", { name: "重新读取", exact: true }),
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
        page.getByRole("button", { name: "重新读取", exact: true }),
      ).toBeVisible();
      await expect(rows).toHaveCount(0);
      expect(requests).toEqual([null, firstCursor]);
      await verifyRetryKeepsKeyboardPosition(secondFailMoved, secondFailFocus);
    }
  } finally {
    await page.unroute("**/api/notifications?*").catch(() => undefined);
  }
  expect(writes).toEqual([]);
});
