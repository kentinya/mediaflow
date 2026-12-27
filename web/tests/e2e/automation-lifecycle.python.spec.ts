import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";
import {
  expectAutomationHandoff,
  expectQuietSuccessExit,
  expectSubmittedPresentation,
  markSubmissionField,
  observeAutomationHandoff,
  sampleSubmissionCard,
  startExitSampler,
  stopExitSampler,
  type SubmissionSelectors,
} from "./submission-presentation";

/**
 * Real-Python browser proof for the native Automation definition lifecycle
 * (Task 43.1).
 *
 * This spec runs against `playwright.python.automation.config.ts`, which starts
 * `scripts/operations_inventory_harness.py`: one Python process serving the
 * built V2 artifact and the real `MediaFlowApi` over one temporary SQLite
 * runtime database with a real checked Active configuration. Every command the
 * browser issues travels through the real managed configuration authority, so
 * the assertions read durable truth rather than a Node fake. The spec owns an
 * isolated harness because each publication advances the authoritative Active
 * revision, which by design invalidates the build-time snapshot pins other
 * journeys seed once; sharing one harness would couple unrelated journeys to
 * this spec's ordering.
 *
 * Proven journeys: one checked create Save publishes an Active successor that a
 * second read confirms; edit/enable/copy/removal are separate explicit commands
 * with their own durable outcomes; a new definition is published disabled; a
 * removal revokes live unattended authority while retaining its audit; and reads
 * and schedule calculation are zero-side-effect. No production media,
 * credential, Storage adapter, Provider or external service is involved; the
 * token is a throwaway harness value.
 */

const ADMIN_TOKEN = "harness-admin-token";
let DEFINITION_ID = "harness-automation";

/**
 * Deep-link continuation: the unauthenticated visitor lands on the exact
 * durable route, connects once and continues there. The token is memory-only,
 * so a full page load never carries it.
 */
async function connectOn(
  page: Page,
  path: string,
  token = ADMIN_TOKEN,
): Promise<void> {
  await page.goto(path);
  await submitSignIn(page, accountForToken(token));
}

/**
 * Complete the account sign-in before a measured read-only segment begins.
 * The login POST belongs to the entry journey, not to the page being proved.
 */
async function connect(page: Page, token = ADMIN_TOKEN): Promise<void> {
  await page.goto("/");
  await submitSignIn(page, accountForToken(token));
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
}

interface HarnessState {
  readonly activeRevisionId: string | null;
  readonly definitions: Array<{
    readonly id: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly mode: string;
    readonly resourceLibraryId: string;
    readonly itemLimit?: number;
    readonly intervalSeconds?: number;
  }>;
  readonly authority: { readonly status: string } | null;
  readonly occurrenceTotal: number;
}

async function harnessState(
  page: Page,
  definitionId?: string,
): Promise<HarnessState> {
  const query =
    definitionId === undefined
      ? ""
      : `?definitionId=${encodeURIComponent(definitionId)}`;
  const response = await page.request.get(
    `/__harness__/automation-lifecycle-state${query}`,
  );
  return (await response.json()) as HarnessState;
}

/** Record every product API request the page issues (methods included). */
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

async function openLifecycleNew(page: Page): Promise<void> {
  await connectOn(page, "/operations/automation/lifecycle");
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toBeVisible();
  await expect(page.getByLabel(/任务名称/)).toBeVisible();
  // The card opens over the ordinary list; the shared shell adds no second
  // location line (and no reserved space) above that same background.
  await expect(page.locator(".mf-page-context")).toHaveCount(0);
}

/** Continue to one durable definition route without losing shell authority. */
async function openLifecycle(page: Page, definitionId: string): Promise<void> {
  await connectOn(page, `/operations/automation/lifecycle/${definitionId}`);
  await expect(
    page.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
  await expect(page.locator(".mf-page-context")).toHaveCount(0);
}

async function fillCreateForm(
  page: Page,
  options: { readonly sourceScope?: string; readonly name?: string } = {},
): Promise<void> {
  await page.getByLabel(/任务名称/).fill(options.name ?? "Harness automation");
  await page.getByLabel(/资源库/).selectOption({ index: 1 });
  if (options.sourceScope !== undefined) {
    await page.getByLabel("来源范围").selectOption("subdirectory");
    await page.getByLabel("来源子目录").fill(options.sourceScope);
  }
}

/**
 * Submit the create card, wait for the successful close and read the generated
 * identity from durable truth. The backlog of lifecycle tests must use the real
 * ID the backend published, not a client-made guess.
 */
async function saveCreatedDefinition(
  page: Page,
  name = "Harness automation",
): Promise<void> {
  await page.getByRole("button", { name: "创建任务" }).click();
  await expect(
    page.getByText(`已创建「${name}」`, { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toHaveCount(0);
  const state = await harnessState(page);
  const created = state.definitions[0]?.id;
  if (!created)
    throw new Error("created definition missing from harness state");
  DEFINITION_ID = created;
}

async function publishNewDefinition(
  page: Page,
  options: { readonly sourceScope?: string; readonly name?: string } = {},
): Promise<void> {
  await openLifecycleNew(page);
  await fillCreateForm(page, options);
  await saveCreatedDefinition(page, options.name);
}

/**
 * Publish the shared enablement choice through one explicit Save.
 *
 * The switch itself only changes the form choice; this Save is the same
 * checked publication the create card uses.
 */
async function saveEnabledChoice(page: Page, enabled: boolean): Promise<void> {
  if (enabled) await page.getByLabel("启用定时计划").check();
  else await page.getByLabel("启用定时计划").uncheck();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/automation(\?.*)?$/);
  await expect(
    page.getByText(enabled ? /已保存并启用/ : /已保存.*当前停用/),
  ).toBeVisible();
}

/**
 * Copy one saved definition from its list row, where Copy sits next to 编辑.
 * Returns the new copy's durable identity.
 */
async function openCopyCard(page: Page, sourceName: string) {
  const sourceRow = page
    .getByRole("row")
    .filter({ has: page.getByText(sourceName, { exact: true }) });
  await sourceRow.getByRole("button", { name: "复制", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "复制自动化任务" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel(/任务名称/)).toHaveValue(/（副本）/);
  return dialog;
}

async function copyDefinitionFromList(
  page: Page,
  sourceName = "Harness automation",
): Promise<string> {
  const before = (await harnessState(page)).definitions.map((item) => item.id);
  await connectOn(page, "/operations/automation");
  const dialog = await openCopyCard(page, sourceName);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText(/已保存停用副本/)).toBeVisible();
  const after = (await harnessState(page)).definitions.map((item) => item.id);
  const added = after.filter((id) => !before.includes(id));
  if (added.length !== 1)
    throw new Error(`expected exactly one copied definition, saw ${added}`);
  return added[0] as string;
}

/**
 * Hold one real Copy response without changing the command: the request is
 * still travelling, so the observed card is the product's in-flight state.
 */
async function holdCopyResponse(page: Page) {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/copy", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  });
  return () => release?.();
}

/**
 * Publish one ordinary saved edit through the real Python command boundary.
 * Used as the "other tab" concurrent publication in the Copy recovery cases.
 */
async function saveIntervalHours(
  page: Page,
  definitionId: string,
  hours: number,
): Promise<void> {
  await openLifecycle(page, definitionId);
  await page.getByLabel("执行间隔").fill(String(hours * 3600));
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/automation(\?.*)?$/);
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已保存",
  );
}

interface NoticeLifetime {
  readonly enteredAt: number | null;
  readonly removedAt: number | null;
}

/** Sample the visible window of the next compact refusal notice. */
async function probeNoticeLifetime(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state: { enteredAt: number | null; removedAt: number | null } = {
      enteredAt: null,
      removedAt: null,
    };
    (window as unknown as { __noticeLifetime: typeof state }).__noticeLifetime =
      state;
    document.addEventListener(
      "animationstart",
      (event) => {
        if (
          (event as AnimationEvent).animationName !== "automation-success-enter"
        )
          return;
        if (state.enteredAt !== null) return;
        state.enteredAt = performance.now();
      },
      true,
    );
    const sample = () => {
      if (state.enteredAt === null) {
        window.requestAnimationFrame(sample);
        return;
      }
      if (document.querySelector(".mf-automation-success-toast") === null) {
        state.removedAt = performance.now();
        return;
      }
      window.requestAnimationFrame(sample);
    };
    window.requestAnimationFrame(sample);
  });
}

/** Assert the four second window counted from the visible notice. */
async function expectNoticeWindow(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      (
        window as unknown as {
          __noticeLifetime?: { removedAt: number | null };
        }
      ).__noticeLifetime?.removedAt != null,
  );
  const state = await page.evaluate(
    () =>
      (window as unknown as { __noticeLifetime: NoticeLifetime })
        .__noticeLifetime,
  );
  expect(state.enteredAt).not.toBeNull();
  const shownFor = state.removedAt! - state.enteredAt!;
  expect(shownFor).toBeGreaterThan(3_900);
  expect(shownFor).toBeLessThan(4_600);
}

async function removeDefinitionFromList(
  page: Page,
  name: string,
): Promise<void> {
  await connectOn(page, "/operations/automation");
  const row = page
    .getByRole("row")
    .filter({ has: page.getByText(name, { exact: true }) });
  await row.getByRole("button", { name: "移除", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "移除自动化任务" });
  await expect(
    dialog.getByRole("button", { name: "关闭移除确认", exact: true }),
  ).toBeFocused();
  await dialog.getByRole("button", { name: "确认移除" }).click();
  await expect(page.getByText(/已移除/)).toBeVisible();
}

/** Read the exact Active fence each Copy POST submitted. */
function recordCopyBodies(page: Page): Array<Record<string, unknown>> {
  const bodies: Array<Record<string, unknown>> = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/copy")) {
      const data = request.postData();
      if (data !== null)
        bodies.push(JSON.parse(data) as Record<string, unknown>);
    }
  });
  return bodies;
}

/**
 * Forward the original Copy to the real API, require an actual successful
 * publication, then lose only the response. The pending UI appears before
 * the command settles, so it is not a barrier for a later publication.
 */
async function dropCopyResponse(page: Page) {
  const isCopyPost = (request: { method(): string; url(): string }) =>
    request.method() === "POST" && request.url().endsWith("/copy");
  await page.route("**/copy", async (route) => {
    if (!isCopyPost(route.request())) return route.continue();
    const response = await route.fetch();
    expect(response.status(), "the original Copy was published").toBe(200);
    await route.abort();
  });
  const request = page.waitForEvent("requestfailed", { predicate: isCopyPost });
  return { request };
}

test.beforeEach(async ({ page }) => {
  // Every test starts from a known definition population, reset through the
  // real managed publication boundary rather than a database edit.
  await page.request.post("/__harness__/reset-automation-definitions");
});

test("one checked Save publishes the definition and a reload confirms durable truth", async ({
  page,
}) => {
  const api = recordApiCalls(page);
  await publishNewDefinition(page);

  const state = await harnessState(page);
  expect(state.definitions.map((item) => item.id)).toEqual([DEFINITION_ID]);
  expect(state.definitions[0]?.enabled).toBe(false);
  expect(state.definitions[0]?.resourceLibraryId).toBe("source");

  // The ordinary list consumes the real Python contract while disabled.
  // Reading does not depend on an independent grant or start work.
  await connectOn(page, "/operations/automation");
  const row = page
    .getByRole("row")
    .filter({ has: page.getByText("Harness automation", { exact: true }) });
  await expect(row).toBeVisible();
  await expect(row.getByText("停用", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "打开" })).toHaveCount(0);
  expect((await harnessState(page)).occurrenceTotal).toBe(0);

  // The published definition is durable across a real runtime restart, and the
  // create was one POST against the focused publication route.
  await page.request.post("/__harness__/restart");
  const after = await harnessState(page);
  expect(after.activeRevisionId).toBe(state.activeRevisionId);
  expect(after.definitions.map((item) => item.id)).toEqual([DEFINITION_ID]);
  expect(
    api.some(
      (call) =>
        call.method === "POST" &&
        call.path === "/api/operations/automation/definitions",
    ),
  ).toBe(true);
});

test("[PATCH-20261215-1] a Rules save preserves the inventory New Automation entry", async ({
  page,
}) => {
  // Rules publishes the domain spelling `move`, while imported policies may
  // still use MOVE. Exercise the real publisher, API projection and list link.
  const path = "/api/operations/rules/objects/organizePolicies/A";
  const headers = { Authorization: `Bearer ${ADMIN_TOKEN}` };
  const projectionResponse = await page.request.get(path, { headers });
  expect(projectionResponse.ok()).toBe(true);
  const projection = await projectionResponse.json();
  const save = await page.request.put(path, {
    headers,
    data: {
      object: projection.object,
      expectedRevisionId: projection.active.revisionId,
      expectedVersion: projection.active.revisionSequence,
      expectedDigest: projection.active.digest,
    },
  });
  expect(save.ok()).toBe(true);
  const saved = await (await page.request.get(path, { headers })).json();
  expect(saved.object.operation).toBe("move");

  const before = await harnessState(page);
  await connect(page);
  const api = recordApiCalls(page);
  await page.goto("/operations/automation");
  await page
    .getByRole("button", { name: "新建自动化任务", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toBeVisible();
  await expect(page.getByLabel(/任务名称/)).toBeVisible();
  expect(api.every((call) => call.method === "GET")).toBe(true);
  const after = await harnessState(page);
  expect(after.activeRevisionId).toBe(before.activeRevisionId);
  expect(after.definitions).toEqual(before.definitions);
  expect(after.occurrenceTotal).toBe(before.occurrenceTotal);

  await fillCreateForm(page);
  await saveCreatedDefinition(page);
  expect((await harnessState(page)).definitions[0]?.enabled).toBe(false);
});

test("opening the form and previewing upcoming times create nothing", async ({
  page,
}) => {
  await connect(page);
  const api = recordApiCalls(page);
  await openLifecycleNew(page);
  await fillCreateForm(page);

  // Preview is automatic after the required candidate fields are present; no
  // extra explicit step or client-side due calculation is introduced.
  await expect(page.getByText(/每隔 1 小时（3600 秒）/)).toBeVisible();
  await expect(page.getByText(/下次运行预览/)).toBeVisible();

  const state = await harnessState(page);
  expect(state.definitions).toEqual([]);
  expect(state.occurrenceTotal).toBe(0);
  // Only reads and the zero-mutation preview travelled; nothing published.
  expect(
    api.every(
      (call) =>
        call.method === "GET" || call.path.endsWith("/schedule-preview"),
    ),
  ).toBe(true);
});

test("one submission with the explicit choice creates and enables the definition", async ({
  page,
}) => {
  // V2-AUTO-013: the create card's enablement choice defaults off; selecting
  // it once changes the primary action and completes create+enable through the
  // same checked publication. The durable truth, not the local toggle, is what
  // the list and the edit card then show.
  const api = recordApiCalls(page);
  await openLifecycleNew(page);
  await fillCreateForm(page);

  // Off by default: the primary action is the plain create.
  await expect(page.getByLabel("启用定时计划")).not.toBeChecked();
  await expect(page.getByRole("button", { name: "创建任务" })).toBeVisible();

  // The single explicit selection changes the action and the promise it makes.
  await page.getByLabel("启用定时计划").check();
  await expect(page.getByText(/保存时将同时启用/)).toBeVisible();
  await expect(page.getByRole("button", { name: "创建并启用" })).toBeVisible();
  await page.getByRole("button", { name: "创建并启用" }).click();
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已创建并启用「Harness automation」",
  );
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toHaveCount(0);

  // Exactly one create command carried the explicit choice; publication is
  // durable and enabled, and enabling itself admitted no work.
  const creates = api.filter(
    (call) =>
      call.method === "POST" &&
      call.path === "/api/operations/automation/definitions",
  );
  expect(creates).toHaveLength(1);
  const state = await harnessState(page);
  expect(state.definitions).toHaveLength(1);
  expect(state.definitions[0]?.enabled).toBe(true);
  expect(state.occurrenceTotal).toBe(0);
  DEFINITION_ID = state.definitions[0]?.id ?? "";

  // The saved definition's edit card reads the enabled state back from truth.
  await openLifecycle(page, DEFINITION_ID);
  await expect(page.getByLabel("启用定时计划")).toBeChecked();
});

test("[PATCH-20261215-1] edit, enable, copy and removal are separate durable commands", async ({
  page,
}) => {
  await publishNewDefinition(page);

  await openLifecycle(page, DEFINITION_ID);

  // A focused edit republishes the definition without a separate Draft step,
  // and the confirmed Save returns to the original list.
  await page.getByLabel(/任务名称/).fill("Harness automation renamed");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/automation(\?.*)?$/);
  await expect(
    page.locator(".mf-automation-success-toast").getByText(/已保存/),
  ).toBeVisible();
  let state = await harnessState(page);
  expect(state.definitions[0]?.name).toBe("Harness automation renamed");
  expect(state.definitions[0]?.enabled).toBe(false);

  // Re-opening continues from the saved values; the shared switch changes only
  // the form choice and the explicit Save makes the definition eligible. That
  // Save starts no work.
  await openLifecycle(page, DEFINITION_ID);
  await expect(page.getByLabel(/任务名称/)).toHaveValue(
    "Harness automation renamed",
  );
  await saveEnabledChoice(page, true);
  state = await harnessState(page);
  expect(state.definitions[0]?.enabled).toBe(true);
  expect(state.occurrenceTotal).toBe(0);

  // Continue through another Save: the operator disables and renames in the
  // same checked publication.
  await openLifecycle(page, DEFINITION_ID);
  await page.getByLabel(/任务名称/).fill("Harness automation saved again");
  await saveEnabledChoice(page, false);
  state = await harnessState(page);
  expect(state.definitions[0]?.name).toBe("Harness automation saved again");
  expect(state.definitions[0]?.enabled).toBe(false);

  // Enabling stays available after any save: the definition can be enabled
  // regardless of its initial creation choice.
  await openLifecycle(page, DEFINITION_ID);
  await saveEnabledChoice(page, true);
  state = await harnessState(page);
  expect(state.definitions[0]?.enabled).toBe(true);
  expect(state.occurrenceTotal).toBe(0);

  // The list owns Copy next to 编辑. One click publishes a new disabled
  // definition with no authority and leaves the source unchanged.
  const copyId = await copyDefinitionFromList(
    page,
    "Harness automation saved again",
  );
  state = await harnessState(page);
  expect(state.definitions.map((item) => item.id).sort()).toEqual([
    DEFINITION_ID,
    copyId,
  ]);
  expect(state.definitions.find((item) => item.id === copyId)?.enabled).toBe(
    false,
  );
  expect(
    state.definitions.find((item) => item.id === DEFINITION_ID)?.enabled,
  ).toBe(true);

  // Removal requires an explicit confirmation and then stops the definition.
  await removeDefinitionFromList(
    page,
    "Harness automation saved again（副本）",
  );
  state = await harnessState(page);
  expect(state.definitions.map((item) => item.id)).toEqual([DEFINITION_ID]);
});

test("[PATCH-20261215-1] removal stops the enabled definition, revokes historical authority and retains its audit", async ({
  page,
}) => {
  await openLifecycleNew(page);
  await fillCreateForm(page);
  const occurrencesBefore = (await harnessState(page)).occurrenceTotal;
  // Automatic organization is the only mode unattended authority may bind, and
  // the form renders it as fixed intent with no selector at all.
  await expect(page.getByLabel("Run mode")).toHaveCount(0);
  await saveCreatedDefinition(page);

  // The current scheduling intent is the checked Enabled definition itself: it
  // has no separate grant/authorization step in the normal flow.
  await openLifecycle(page, DEFINITION_ID);
  await saveEnabledChoice(page, true);
  await expect(
    page.getByRole("button", { name: "Grant unattended authority" }),
  ).toHaveCount(0);

  // The published Enabled definition is the actual execution intent; removal
  // stops future scheduling while retained history stays durable.
  let state = await harnessState(page);
  expect(state.definitions[0]?.enabled).toBe(true);
  expect(state.authority?.status).toBe("active");

  await removeDefinitionFromList(page, "Harness automation");

  state = await harnessState(page, DEFINITION_ID);
  expect(state.definitions).toEqual([]);
  expect(state.authority?.status).toBe("none");
  // A real subsequent Scheduler tick emits nothing for the removed definition.
  const tick = await page.request.post(
    `/__harness__/run-automation-scheduler-tick?definitionId=${encodeURIComponent(DEFINITION_ID)}`,
  );
  const tickBody = (await tick.json()) as {
    emitted?: string[];
    occurrenceTotal?: number;
  };
  expect(tickBody.emitted).toEqual([]);
  expect(tickBody.occurrenceTotal).toBe(occurrencesBefore);
});

test("disabling a plan stops new and queued work with a readable reason", async ({
  page,
}) => {
  // The operator's actual disable entry is the shared edit card.  A published
  // enabled plan first emits one real Scheduler occurrence; disabling then
  // stops further admission and lets the production Worker stop that already
  // queued occurrence at its execution boundary.
  const name = "Stopped schedule record";
  await publishNewDefinition(page, { name });
  await openLifecycle(page, DEFINITION_ID);
  await saveEnabledChoice(page, true);
  const firstTick = await page.request.post(
    `/__harness__/run-automation-scheduler-tick?definitionId=${encodeURIComponent(DEFINITION_ID)}`,
  );
  const firstBody = (await firstTick.json()) as {
    emitted?: string[];
    occurrenceTotal?: number;
  };
  expect(firstBody.emitted).toContain(DEFINITION_ID);
  expect(firstBody.occurrenceTotal).toBe(1);

  await openLifecycle(page, DEFINITION_ID);
  await saveEnabledChoice(page, false);

  // The list says the plan is disabled and no longer offers a live next-run
  // time; the actual Scheduler emits nothing further.
  await connectOn(page, "/operations/automation");
  const row = page
    .getByRole("row")
    .filter({ has: page.getByText(name, { exact: true }) });
  // The state cell carries the state alone; the long explanation that used to
  // stack under it no longer squeezes the neighbouring columns.
  await expect(
    row.getByRole("cell", { name: "停用", exact: true }),
  ).toBeVisible();
  await expect(row.getByText("—", { exact: true })).toBeVisible();
  const secondTick = await page.request.post(
    `/__harness__/run-automation-scheduler-tick?definitionId=${encodeURIComponent(DEFINITION_ID)}`,
  );
  const secondBody = (await secondTick.json()) as {
    emitted?: string[];
    occurrenceTotal?: number;
  };
  expect(secondBody.emitted).toEqual([]);
  expect(secondBody.occurrenceTotal).toBe(1);

  // The already queued occurrence still runs once; the Worker stops it before
  // any file work and records the disabled reason on the original Task.
  const worked = await page.request.post(
    `/__harness__/run-automation-definition-worker?definitionId=${encodeURIComponent(DEFINITION_ID)}`,
  );
  const workedBody = (await worked.json()) as {
    ran?: boolean;
    taskStatus?: string;
    taskId?: string;
  };
  expect(workedBody.ran, JSON.stringify(workedBody)).toBe(true);
  expect(workedBody.taskStatus).toBe("failed");

  // The execution record shows the reason, the real effect and the next action.
  await connectOn(page, "/operations/automation?tab=records");
  const region = page.getByRole("region", {
    name: "自动化执行记录",
    exact: true,
  });
  const recordRow = region
    .getByRole("row")
    .filter({ has: page.getByRole("button", { name, exact: true }) });
  const detailToggle = recordRow.getByRole("button", {
    name,
    exact: true,
  });
  const detailId = await detailToggle.getAttribute("aria-controls");
  await detailToggle.click();
  const detail = page.locator(`[id="${detailId}"]`);
  await expect(
    detail.getByText("本次运行对应的自动化已停用", { exact: true }),
  ).toBeVisible();
  await expect(
    detail.getByText(
      "本次因自动化已停用，在开始处理文件前停止；没有产生文件效果。",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    detail.getByText(
      /在自动化列表确认计划当前状态；启用后只受理新的执行，这个原任务不会重跑/,
    ),
  ).toBeVisible();

  // Re-enabling admits a new occurrence only; the stopped original Task stays
  // failed and its record remains readable.
  await openLifecycle(page, DEFINITION_ID);
  await saveEnabledChoice(page, true);
  const thirdTick = await page.request.post(
    `/__harness__/run-automation-scheduler-tick?definitionId=${encodeURIComponent(DEFINITION_ID)}`,
  );
  const thirdBody = (await thirdTick.json()) as {
    emitted?: string[];
    occurrenceTotal?: number;
  };
  expect(thirdBody.emitted).toContain(DEFINITION_ID);
  expect(thirdBody.occurrenceTotal).toBe(2);
  await connectOn(page, "/operations/automation?tab=records");
  await expect(
    page
      .getByRole("region", { name: "自动化执行记录", exact: true })
      .getByRole("row")
      .filter({
        has: page.getByRole("button", {
          name,
          exact: true,
        }),
      })
      .getByRole("cell", { name: "失败", exact: true }),
  ).toBeVisible();
});

test("re-enabling before the queued worker keeps the stop reason on the original task", async ({
  page,
}) => {
  // The operator disables the plan after a real occurrence was admitted, then
  // re-enables it before the Worker claims that original Task. The published
  // disabled revision is still the reason the original Task stops; the current
  // Enabled plan only admits a separate new occurrence.
  const name = "Re-enabled schedule record";
  await publishNewDefinition(page, { name });
  await openLifecycle(page, DEFINITION_ID);
  await saveEnabledChoice(page, true);
  const firstTick = await page.request.post(
    `/__harness__/run-automation-scheduler-tick?definitionId=${encodeURIComponent(DEFINITION_ID)}`,
  );
  const firstBody = (await firstTick.json()) as {
    emitted?: string[];
    occurrenceTotal?: number;
  };
  expect(firstBody.emitted).toContain(DEFINITION_ID);
  expect(firstBody.occurrenceTotal).toBe(1);

  await openLifecycle(page, DEFINITION_ID);
  await saveEnabledChoice(page, false);
  const disabledTick = await page.request.post(
    `/__harness__/run-automation-scheduler-tick?definitionId=${encodeURIComponent(DEFINITION_ID)}`,
  );
  const disabledBody = (await disabledTick.json()) as {
    emitted?: string[];
    occurrenceTotal?: number;
  };
  expect(disabledBody.emitted).toEqual([]);
  expect(disabledBody.occurrenceTotal).toBe(1);

  // Re-enable through the same edit card. No Scheduler tick runs before the
  // Worker claims, so this occurrence is the one admitted before the disable.
  await openLifecycle(page, DEFINITION_ID);
  await saveEnabledChoice(page, true);

  const worked = await page.request.post(
    `/__harness__/run-automation-definition-worker?definitionId=${encodeURIComponent(DEFINITION_ID)}`,
  );
  const workedBody = (await worked.json()) as {
    ran?: boolean;
    taskStatus?: string;
    taskId?: string;
  };
  expect(workedBody.ran, JSON.stringify(workedBody)).toBe(true);
  expect(workedBody.taskStatus).toBe("failed");
  const originalTaskId = workedBody.taskId;
  if (!originalTaskId) throw new Error("stopped Task has no durable identity");

  // The real records read proves the confirmed published-disable reason, the
  // zero file effect and the next scheduled run direction.
  await connectOn(page, "/operations/automation?tab=records");
  const recordsResponse = await page.request.get(
    `/api/operations/automation/records?definition=${encodeURIComponent(DEFINITION_ID)}`,
  );
  expect(recordsResponse.ok()).toBe(true);
  const records = (await recordsResponse.json()) as {
    total: number;
    items: Array<{
      handoff?: {
        taskCenter?: { runId?: string | null } | null;
      } | null;
      result?: { status?: string; successItems?: number } | null;
      recordOutcome?: {
        failureReason?: string | null;
        nextStep?: string | null;
        statement?: string | null;
      } | null;
      failureStage?: { category?: string | null } | null;
    }>;
  };
  expect(records.total).toBe(1);
  const originalRecord = records.items.find(
    (item) => item.handoff?.taskCenter?.runId === originalTaskId,
  );
  expect(originalRecord?.result?.status).toBe("failed");
  expect(originalRecord?.result?.successItems).toBe(0);
  expect(originalRecord?.failureStage?.category).toBe("schedule_disabled");
  expect(originalRecord?.recordOutcome?.failureReason).toBe(
    "本次运行因计划停用而停止",
  );
  expect(originalRecord?.recordOutcome?.nextStep).toBe(
    "在自动化列表确认计划当前状态；启用后的下一次定时执行会单独受理，这个原任务保留在执行记录中",
  );
  expect(originalRecord?.recordOutcome?.statement).toBe(
    "本次因自动化已停用，在开始处理文件前停止；没有产生文件效果。",
  );

  // The execution detail renders that same reason and next action.
  const region = page.getByRole("region", {
    name: "自动化执行记录",
    exact: true,
  });
  const recordRow = region
    .getByRole("row")
    .filter({ has: page.getByRole("button", { name, exact: true }) });
  const detailToggle = recordRow.getByRole("button", {
    name,
    exact: true,
  });
  const detailId = await detailToggle.getAttribute("aria-controls");
  await detailToggle.click();
  const detail = page.locator(`[id="${detailId}"]`);
  await expect(
    detail.getByText("本次运行因计划停用而停止", { exact: true }),
  ).toBeVisible();
  await expect(
    detail.getByText(
      "本次因自动化已停用，在开始处理文件前停止；没有产生文件效果。",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    detail.getByText(
      "在自动化列表确认计划当前状态；启用后的下一次定时执行会单独受理，这个原任务保留在执行记录中",
      { exact: true },
    ),
  ).toBeVisible();

  // The next Scheduler tick admits a fresh occurrence with its own Task. The
  // stopped original keeps its failed record and is never replayed.
  const nextTick = await page.request.post(
    `/__harness__/run-automation-scheduler-tick?definitionId=${encodeURIComponent(DEFINITION_ID)}`,
  );
  const nextBody = (await nextTick.json()) as {
    emitted?: string[];
    occurrenceTotal?: number;
  };
  expect(nextBody.emitted).toContain(DEFINITION_ID);
  expect(nextBody.occurrenceTotal).toBe(2);

  const afterTickResponse = await page.request.get(
    `/api/operations/automation/records?definition=${encodeURIComponent(DEFINITION_ID)}`,
  );
  expect(afterTickResponse.ok()).toBe(true);
  const afterTick = (await afterTickResponse.json()) as {
    total: number;
    items: Array<{
      handoff?: {
        taskCenter?: { runId?: string | null } | null;
      } | null;
      recordOutcome?: { status?: string } | null;
    }>;
  };
  expect(afterTick.total).toBe(2);
  const taskIds = afterTick.items.map(
    (item) => item.handoff?.taskCenter?.runId ?? null,
  );
  expect(taskIds).toContain(originalTaskId);
  const freshIds = taskIds.filter(
    (taskId) => taskId !== null && taskId !== originalTaskId,
  );
  expect(freshIds).toHaveLength(1);
  expect(
    afterTick.items.find(
      (item) => item.handoff?.taskCenter?.runId === originalTaskId,
    )?.recordOutcome?.status,
  ).toBe("failed");

  // The operator disables the same plan again from its list row. The old
  // execution detail must no longer tell them to wait for a run this disabled
  // plan will not admit: it keeps the original stop reason and effects and
  // points at the list for the plan's current state.
  await connectOn(page, "/operations/automation");
  const planRow = page
    .getByRole("row")
    .filter({ has: page.getByText(name, { exact: true }) });
  await planRow.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
  await page.getByLabel("启用定时计划").uncheck();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/automation(\?.*)?$/);
  await expect(
    page.locator(".mf-automation-success-toast").getByText(/已保存/),
  ).toBeVisible();
  await expect(
    planRow.getByRole("cell", { name: "停用", exact: true }),
  ).toBeVisible();
  const disabledAgainTick = await page.request.post(
    `/__harness__/run-automation-scheduler-tick?definitionId=${encodeURIComponent(DEFINITION_ID)}`,
  );
  const disabledAgainBody = (await disabledAgainTick.json()) as {
    emitted?: string[];
    occurrenceTotal?: number;
  };
  expect(disabledAgainBody.emitted).toEqual([]);
  expect(disabledAgainBody.occurrenceTotal).toBe(2);

  await connectOn(page, "/operations/automation?tab=records");
  const recordsRegion = page.getByRole("region", {
    name: "自动化执行记录",
    exact: true,
  });
  const failedRecordRow = recordsRegion
    .getByRole("row")
    .filter({
      has: page.getByRole("button", {
        name,
        exact: true,
      }),
    })
    .filter({ has: page.getByRole("cell", { name: "失败", exact: true }) });
  await expect(failedRecordRow).toHaveCount(1);
  const oldDetailToggle = failedRecordRow.getByRole("button", {
    name,
    exact: true,
  });
  const oldDetailId = await oldDetailToggle.getAttribute("aria-controls");
  await oldDetailToggle.click();
  const oldDetail = page.locator(`[id="${oldDetailId}"]`);
  await expect(
    oldDetail.getByText("本次运行因计划停用而停止", { exact: true }),
  ).toBeVisible();
  await expect(
    oldDetail.getByText(
      "本次因自动化已停用，在开始处理文件前停止；没有产生文件效果。",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    oldDetail.getByText(
      "在自动化列表确认计划当前状态；启用后的下一次定时执行会单独受理，这个原任务保留在执行记录中",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    oldDetail.getByText("计划已重新启用", { exact: false }),
  ).toHaveCount(0);
});

test("[PATCH-20261215-1] retained occurrence history stays readable after removal", async ({
  page,
}) => {
  // P1-3 regression: the operator's occurrence history resolves a removed
  // definition from durable pinned evidence and leaves through the supported
  // execution-records list, never through a retired definition page.
  await publishNewDefinition(page);

  // A real Scheduler tick emits one due occurrence for the published,
  // enabled definition through the production emission boundary.
  await page.request.post("/__harness__/reset-automation-definitions");
  await publishNewDefinition(page);
  await openLifecycle(page, DEFINITION_ID);
  await saveEnabledChoice(page, true);
  const tick = await page.request.post(
    `/__harness__/run-automation-scheduler-tick?definitionId=${encodeURIComponent(DEFINITION_ID)}`,
  );
  const tickBody = (await tick.json()) as {
    emitted?: string[];
    occurrenceTotal?: number;
  };
  expect(tickBody.emitted).toContain(DEFINITION_ID);

  // The operator's existing occurrences route reads the emitted history.
  await connectOn(page, `/operations/automation/occurrences/${DEFINITION_ID}`);
  await expect(
    page.getByRole("heading", { name: /occurrences/i }),
  ).toBeVisible();

  // After removal the exact same history route still resolves the durable
  // occurrence through historical evidence.
  await removeDefinitionFromList(page, "Harness automation");
  let state = await harnessState(page, DEFINITION_ID);
  expect(state.definitions).toEqual([]);
  expect(state.occurrenceTotal).toBe(1);

  await connectOn(page, `/operations/automation/occurrences/${DEFINITION_ID}`);
  await expect(
    page.getByRole("heading", { name: /occurrences/i }),
  ).toBeVisible();

  // The removed definition's retained occurrence history still resolves the
  // exact pinned evidence and leaves through the supported records list.
  await expect(page.getByText("Pinned revision")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Back to execution records" }),
  ).toHaveAttribute("href", "/operations/automation?tab=records");
  state = await harnessState(page, DEFINITION_ID);
  expect(state.definitions).toEqual([]);
  expect(state.occurrenceTotal).toBe(1);
});

test("navigating to the copy route never applies the origin's unsaved input", async ({
  page,
}) => {
  // P1-1 regression: open the origin, change its Name without saving, then
  // navigate to another lifecycle card. A Save there publishes that
  // definition, never the origin's retained input.
  await publishNewDefinition(page);

  // Publish a real copy through the list row command first, so the second
  // route exists.
  const copyId = await copyDefinitionFromList(page);

  // Open the origin again, change its Name without saving.
  await openLifecycle(page, DEFINITION_ID);
  await page.getByLabel(/任务名称/).fill("Unsaved origin name");
  // Navigate to the copy route without saving the origin.
  await openLifecycle(page, copyId);
  // The copy route shows the copy's own loaded values, not the origin's
  // retained name.
  await expect(page.getByLabel(/任务名称/)).toHaveValue(
    "Harness automation（副本）",
  );
  await expect(page.getByLabel(/任务名称/)).not.toHaveValue(
    "Unsaved origin name",
  );
  // Saving publishes the copy's own values under the copy identity and
  // returns to the list.
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/automation(\?.*)?$/);
  const state = await harnessState(page);
  const copy = state.definitions.find((item) => item.id === copyId);
  expect(copy).toBeDefined();
  expect(copy?.name).not.toBe("Unsaved origin name");
  const origin = state.definitions.find((item) => item.id === DEFINITION_ID);
  expect(origin).toBeDefined();
  expect(origin?.name).toBe("Harness automation");
});

test("[PATCH-20261215-1] [Task66.3] a concurrent peer publication is surfaced before a stale Save can publish", async ({
  browser,
}) => {
  // P1 regression: open the definition in one tab, change only its Name
  // without saving. A second real browser tab publishes a legitimate focused
  // edit. Back in the first tab, the explicit Save is refused by the newer
  // Active; the page re-reads the current state (without resubmitting), the
  // retained input stays visible and the page truthfully reports the stale
  // candidate. Save stays blocked until the deliberate re-adoption loads the
  // current durable values with their own fence.
  const first = await browser.newContext();
  const page = await first.newPage();
  await publishNewDefinition(page);

  await openLifecycle(page, DEFINITION_ID);
  await page.getByLabel(/任务名称/).fill("Unsaved operator name");

  // A second real tab publishes a legitimate focused edit.
  const second = await browser.newContext();
  const peer = await second.newPage();
  await connectOn(peer, `/operations/automation/lifecycle/${DEFINITION_ID}`);
  await expect(
    peer.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
  await peer.getByLabel("执行间隔").fill("32400");
  await peer.getByRole("button", { name: "保存", exact: true }).click();
  await expect(peer).toHaveURL(/\/operations\/automation(\?.*)?$/);
  await second.close();

  // Back in the first tab, the explicit Save is refused by the peer's newer
  // Active. The card then re-reads the current state; it does not resubmit.
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText(/配置已更新，未保存/)).toBeVisible();
  // The retained input is still shown — no silent value replacement.
  await expect(page.getByLabel(/任务名称/)).toHaveValue(
    "Unsaved operator name",
  );
  await expect(
    page.getByRole("button", { name: "保存", exact: true }),
  ).toBeDisabled();
  // The footer review is read-only. Because the definition itself changed,
  // it keeps the operator's name, reports the change and points at a fresh
  // open instead of writing the older interval back.
  await page.getByRole("button", { name: "重新读取" }).click();
  await expect(page.getByText("当前配置已被修改")).toBeVisible();
  await expect(page.getByRole("group", { name: "提交反馈" })).toContainText(
    "本次输入不会覆盖新配置。请关闭后从清单重新打开。",
  );
  await expect(page.getByLabel(/任务名称/)).toHaveValue(
    "Unsaved operator name",
  );
  await expect(
    page.getByRole("button", { name: "保存", exact: true }),
  ).toBeDisabled();
  const state = await harnessState(page);
  expect(state.definitions[0]?.intervalSeconds).toBe(32400);
  await first.close();
});

test("[PATCH-20261215-1] [Task66.5] a peer removal closes the stale edit with the compact unsaved notice", async ({
  browser,
}) => {
  const page = await browser.newPage();
  await publishNewDefinition(page);
  const targetId = DEFINITION_ID;
  await openLifecycle(page, targetId);
  await page.getByLabel(/任务名称/).fill("电影夜间整理");

  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await removeDefinitionFromList(peer, "Harness automation");
  await peerContext.close();
  const before = await harnessState(page);

  let puts = 0;
  page.on("request", (request) => {
    if (
      request.method() === "PUT" &&
      request.url().includes(`/definitions/${targetId}`)
    )
      puts += 1;
  });
  const refused = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().includes(`/definitions/${targetId}`),
  );
  await probeNoticeLifetime(page);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  // The real command is refused once and publishes nothing.
  expect((await refused).status()).toBe(404);
  const notice = page.locator(".mf-automation-success-toast");
  await expect(notice.getByRole("status")).toHaveText(
    "未保存：要编辑的任务已被移除。",
  );
  // The fixed draft's compact refusal: right-top ×, no close control. The
  // Run once card-exit entry delay belongs to those two refusals only.
  await expect(notice).toHaveClass(/is-lifecycle/);
  await expect(notice).not.toHaveClass(/is-card-exit-entry/);
  await expect(notice.locator(".mf-automation-success-icon")).toHaveText("×");
  await expect(page.locator(".mf-automation-success-close")).toHaveCount(0);
  // Measure the settled placement, not a mid-entry frame.
  await notice.evaluate((node) =>
    Promise.all(
      node
        .getAnimations()
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
  const box = await notice.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box).not.toBeNull();
  expect(Math.round(viewport.width - (box!.x + box!.width))).toBe(12);
  expect(Math.round(box!.y)).toBe(12);
  await expect(
    page.getByRole("heading", { name: "编辑自动化任务" }),
  ).toHaveCount(0);
  // The current list is read again: the removed definition's row is gone and
  // the list shows its real empty state.
  const list = page.getByRole("region", { name: "自动化任务列表" });
  await expect(list).toBeVisible();
  await expect(list.getByText("还没有自动化任务")).toBeVisible();
  await expect(notice).toHaveCount(0, { timeout: 6_000 });
  await expectNoticeWindow(page);
  // Keyboard continues from the current list entry.
  await page
    .getByRole("button", { name: "新建自动化任务", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toBeVisible();
  expect(puts).toBe(1);
  const state = await harnessState(page);
  expect(state.definitions).toHaveLength(0);
  expect(state.activeRevisionId).toBe(before.activeRevisionId);
  await page.close();
});

test("[PATCH-20261215-1] [Task66.5] a peer removal closes the stale copy with the compact unsaved notice", async ({
  browser,
}) => {
  const page = await browser.newPage();
  await publishNewDefinition(page);
  await connectOn(page, "/operations/automation");
  const copy = await openCopyCard(page, "Harness automation");
  await copy.getByLabel(/任务名称/).fill("未保存的副本名");

  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await removeDefinitionFromList(peer, "Harness automation");
  await peerContext.close();
  const before = await harnessState(page);

  const api = recordApiCalls(page);
  const refused = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/copy"),
  );
  await probeNoticeLifetime(page);
  await copy.getByRole("button", { name: "保存", exact: true }).click();
  // The real Copy is refused once and publishes no copy.
  expect((await refused).status()).toBe(404);
  const notice = page.locator(".mf-automation-success-toast");
  await expect(notice.getByRole("status")).toHaveText(
    "未保存：复制源已被移除。",
  );
  await expect(notice).toHaveClass(/is-lifecycle/);
  await expect(notice).not.toHaveClass(/is-card-exit-entry/);
  await expect(notice.locator(".mf-automation-success-icon")).toHaveText("×");
  await expect(page.locator(".mf-automation-success-close")).toHaveCount(0);
  // Measure the settled placement, not a mid-entry frame.
  await notice.evaluate((node) =>
    Promise.all(
      node
        .getAnimations()
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
  const box = await notice.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box).not.toBeNull();
  expect(Math.round(viewport.width - (box!.x + box!.width))).toBe(12);
  expect(Math.round(box!.y)).toBe(12);
  await expect(copy).toHaveCount(0);
  // The list is read again: the removed source row is gone and the list shows
  // its real empty state.
  const list = page.getByRole("region", { name: "自动化任务列表" });
  await expect(list).toBeVisible();
  await expect(list.getByText("还没有自动化任务")).toBeVisible();
  await expect(notice).toHaveCount(0, { timeout: 6_000 });
  await expectNoticeWindow(page);
  expect(
    api.filter((call) => call.method === "POST" && call.path.endsWith("/copy")),
  ).toHaveLength(1);
  // Keyboard continues from the current list entry.
  await page
    .getByRole("button", { name: "新建自动化任务", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "新建自动化任务" }),
  ).toBeVisible();
  const state = await harnessState(page);
  expect(state.definitions).toHaveLength(0);
  expect(state.activeRevisionId).toBe(before.activeRevisionId);
  await page.close();
});

test("[PATCH-20261215-1] [Task66.3] an unrelated new definition keeps the edit draft and needs no write to review", async ({
  browser,
}) => {
  const page = await browser.newPage();
  await publishNewDefinition(page);
  const targetId = DEFINITION_ID;
  await openLifecycle(page, targetId);
  await page.getByLabel(/任务名称/).fill("电影夜间整理");
  let puts = 0;
  page.on("request", (request) => {
    if (
      request.method() === "PUT" &&
      request.url().includes(`/definitions/${targetId}`)
    )
      puts += 1;
  });

  // A peer publishes an unrelated definition while this edit card is open.
  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await publishNewDefinition(peer);
  await peerContext.close();

  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText(/配置已更新，未保存/)).toBeVisible();
  await expect(page.getByLabel(/任务名称/)).toHaveValue("电影夜间整理");
  await page.getByRole("button", { name: "重新读取" }).click();
  await expect(page.getByLabel(/任务名称/)).toHaveValue("电影夜间整理");
  await expect(
    page.getByRole("button", { name: "保存", exact: true }),
  ).toBeEnabled();
  // The review itself wrote nothing; only the deliberate Save after it did.
  expect(puts).toBe(1);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/automation(\?.*)?$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const state = await harnessState(page);
  expect(state.definitions).toHaveLength(2);
  const target = state.definitions.find((item) => item.id === targetId);
  expect(target?.name).toBe("电影夜间整理");
  expect(target?.itemLimit).toBe(100);
  expect(puts).toBe(2);
  await page.close();
});

test("[Task66.3] re-login keeps the name draft without replaying the peer's value", async ({
  browser,
}) => {
  const seedContext = await browser.newContext();
  await publishNewDefinition(await seedContext.newPage());
  await seedContext.close();
  const loserContext = await browser.newContext();
  const loser = await loserContext.newPage();
  await connectOn(loser, `/operations/automation/lifecycle/${DEFINITION_ID}`);
  await expect(
    loser.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
  await expect(loser.getByLabel("执行间隔")).toHaveValue("3600");
  await loser.getByLabel(/任务名称/).fill("电影夜间整理");

  let loserPuts = 0;
  loser.on("request", (request) => {
    if (
      request.method() === "PUT" &&
      request.url().includes("/api/operations/automation/definitions/")
    )
      loserPuts += 1;
  });
  await loser.route(
    "**/api/operations/automation/definitions/*",
    async (route) => {
      if (route.request().method() !== "PUT") {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "unauthorized" } }),
      });
    },
  );
  await loser.getByRole("button", { name: "保存", exact: true }).click();
  await expect(loser).toHaveURL(/\/$/);
  expect(loserPuts).toBe(1);

  // The peer changes only the execution interval while the operator signs in.
  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await connectOn(peer, `/operations/automation/lifecycle/${DEFINITION_ID}`);
  await expect(
    peer.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
  await peer.getByLabel("执行间隔").fill("32400");
  await peer.getByRole("button", { name: "保存", exact: true }).click();
  await expect(peer).toHaveURL(/\/operations\/automation(\?.*)?$/);
  await peerContext.close();

  // A real new sign-in returns to this exact card. The name draft survives;
  // the untouched interval is taken from the latest published definition.
  await loserContext.clearCookies();
  await submitSignIn(loser, "admin");
  await expect(
    loser.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
  await expect(loser.getByLabel(/任务名称/)).toHaveValue("电影夜间整理");
  await expect(loser.getByLabel("执行间隔")).toHaveValue("32400");
  await expect(loser.getByText("当前配置已被修改")).toBeVisible();
  await expect(
    loser.getByRole("button", { name: "保存", exact: true }),
  ).toBeDisabled();
  const state = await harnessState(loser);
  expect(state.definitions[0]?.name).toBe("Harness automation");
  expect(state.definitions[0]?.intervalSeconds).toBe(32400);
  expect(loserPuts).toBe(1);
  await loserContext.close();
});

test("[PATCH-20261215-1] [Task66.3] a dropped same-value 409 is settled by its own request evidence", async ({
  browser,
}) => {
  const seedContext = await browser.newContext();
  await publishNewDefinition(await seedContext.newPage());
  await seedContext.close();
  const loserContext = await browser.newContext();
  const loser = await loserContext.newPage();
  const winnerContext = await browser.newContext();
  const winner = await winnerContext.newPage();
  await connectOn(loser, `/operations/automation/lifecycle/${DEFINITION_ID}`);
  await connectOn(winner, `/operations/automation/lifecycle/${DEFINITION_ID}`);
  await expect(
    loser.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
  await expect(
    winner.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
  await expect(loser.getByLabel("执行间隔")).toHaveValue("3600");
  await expect(winner.getByLabel("执行间隔")).toHaveValue("3600");

  await winner.getByLabel(/任务名称/).fill("Same value");
  let winnerPuts = 0;
  winner.on("request", (request) => {
    if (request.method() === "PUT") winnerPuts += 1;
  });
  await winner.getByRole("button", { name: "保存", exact: true }).click();
  await expect(winner).toHaveURL(/\/operations\/automation(\?.*)?$/);
  expect(winnerPuts).toBe(1);

  await loser.getByLabel(/任务名称/).fill("Same value");
  let loserPuts = 0;
  let loserIntentReads = 0;
  loser.on("request", (request) => {
    if (request.method() === "PUT") loserPuts += 1;
    if (request.url().includes("/publication-intent")) loserIntentReads += 1;
  });
  await loser.route(
    "**/api/operations/automation/definitions/*",
    async (route) => {
      if (route.request().method() !== "PUT") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      expect(response.status()).toBe(409);
      await route.abort();
    },
  );
  await loser.getByRole("button", { name: "保存", exact: true }).click();
  await expect(loser.getByText(/配置已更新，未保存/)).toBeVisible({
    timeout: 10_000,
  });
  // The dropped refusal is proved by this exact request identity, never by
  // the peer's matching value. The card keeps the input and offers the same
  // read-only review entry instead of resubmitting.
  expect(loserPuts).toBe(1);
  expect(loserIntentReads).toBe(1);
  await expect(loser.getByRole("button", { name: "重新读取" })).toBeVisible();
  await expect(loser.getByLabel(/任务名称/)).toHaveValue("Same value");
  const state = await harnessState(loser);
  expect(state.definitions).toHaveLength(1);
  expect(state.definitions[0]?.name).toBe("Same value");
  await loserContext.close();
  await winnerContext.close();
});

test("[PATCH-20261215-1] a committed create with a lost response reconciles automatically without a second create", async ({
  page,
}) => {
  // P1 regression: the checked create commits durably but only its response is
  // lost. The create card retains the exact submitted command and ID; after a
  // real reload the operator reconciles that command from durable evidence.
  // Reconciliation must not create a second definition, a sibling publication
  // or any organizing work.
  await openLifecycleNew(page);
  await fillCreateForm(page);
  // Other journeys share this isolated harness; the create itself must not add
  // any scheduled occurrence.
  const occurrencesBefore = (await harnessState(page)).occurrenceTotal;
  await page.route("**/api/operations/automation/definitions", (route) => {
    if (route.request().method() !== "POST") {
      void route.continue();
      return;
    }
    // Drop only the create response: the backend still commits the definition.
    void route.fetch().then(() => route.abort());
  });
  await page.getByRole("button", { name: "创建任务" }).click();
  await expect(page.getByText(/已创建「Harness automation」/)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  let state = await harnessState(page);
  expect(state.definitions).toHaveLength(1);
  DEFINITION_ID = state.definitions[0]?.id ?? "";
  expect(DEFINITION_ID).toMatch(/^automation-[0-9a-f]{24}$/);
  expect(state.occurrenceTotal).toBe(occurrencesBefore);

  // The ordinary edit card continues with a permitted edit and enable,
  // each publishing a real successor rather than replaying the reconciled
  // create.
  await openLifecycle(page, DEFINITION_ID);
  await page.getByLabel(/任务名称/).fill("Harness automation reconciled");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/operations\/automation(\?.*)?$/);
  await openLifecycle(page, DEFINITION_ID);
  await saveEnabledChoice(page, true);
  state = await harnessState(page);
  expect(state.definitions.map((item) => item.id)).toEqual([DEFINITION_ID]);
  expect(state.definitions[0]?.name).toBe("Harness automation reconciled");
  expect(state.definitions[0]?.enabled).toBe(true);
  // Neither reconciliation nor the later edit/enable emitted scheduled work.
  expect(state.occurrenceTotal).toBe(occurrencesBefore);
});

test("[PATCH-20261215-1] a confirmed Copy keeps the submitted card steady and highlights the row after readback", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await connectOn(page, "/operations/automation");
  await page.setViewportSize({ width: 390, height: 520 });
  const copyBodies = recordCopyBodies(page);
  const listReads = recordApiCalls(page);
  const release = await holdCopyResponse(page);
  const sourceRow = () =>
    page
      .getByRole("row")
      .filter({ has: page.getByText("Harness automation", { exact: true }) });
  const entry = sourceRow().getByRole("button", { name: "复制", exact: true });
  await entry.scrollIntoViewIfNeeded();
  await entry.focus();
  const tableViewport = page.locator(".mf-run-table-wrap");
  const horizontalOffset = await tableViewport.evaluate(
    (table) => table.scrollLeft,
  );
  expect(horizontalOffset).toBeGreaterThan(0);
  const sourceTop = await sourceRow().evaluate(
    (row) => row.getBoundingClientRect().top,
  );
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "复制自动化任务" });
  await expect(dialog.getByLabel(/任务名称/)).toHaveValue(
    "Harness automation（副本）",
  );
  await dialog.getByLabel(/任务名称/).fill("A new saved copy");

  const copySelectors: SubmissionSelectors = {
    field: "#automation-create-name",
    body: ".mf-automation-create-scroll",
  };
  await markSubmissionField(page, copySelectors);
  const beforeSubmit = await sampleSubmissionCard(page, copySelectors);
  expect(beforeSubmit.primaryText).toBe("保存");

  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  // The submitted form stays mounted without progress or reconciliation UI.
  await expect(dialog.getByRole("button", { name: "保存" })).toBeDisabled();
  const inFlight = await sampleSubmissionCard(page, copySelectors);
  expectSubmittedPresentation(beforeSubmit, inFlight);
  await expect(dialog.getByText(/复制结果待核对/)).toHaveCount(0);
  await expect(page.getByText("正在保存…", { exact: true })).toHaveCount(0);
  // The submitted copy owns its exact values: a late keystroke is refused by
  // the real control instead of being accepted and discarded on success.
  await expect(dialog.getByLabel(/任务名称/)).toBeDisabled();
  await expect(dialog.getByLabel("执行间隔")).toBeDisabled();
  await expect(dialog.getByLabel(/任务名称/)).toHaveValue("A new saved copy");
  await dialog.getByLabel(/任务名称/).click({ force: true });
  await page.keyboard.type("迟到的改名");
  await expect(dialog.getByLabel(/任务名称/)).toHaveValue("A new saved copy");
  expect(copyBodies).toHaveLength(1);

  let releaseRead!: () => void;
  const holdRead = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  await page.route(
    "**/api/operations/automation/task-definitions?*",
    async (route) => {
      const response = await route.fetch();
      await holdRead;
      await route.fulfill({ response });
    },
  );

  await startExitSampler(page);
  await observeAutomationHandoff(page);
  release();
  const newCopy = page.getByRole("cell", { name: /A new saved copy/ });
  try {
    await expect(page.locator(".mf-automation-success-toast")).toContainText(
      "已保存停用副本",
    );
    await expect(dialog).toHaveCount(0);
    await expect(sourceRow()).toBeVisible();
    await expect(newCopy).toHaveCount(0);
    expect(
      Math.abs(
        (await sourceRow().evaluate((row) => row.getBoundingClientRect().top)) -
          sourceTop,
      ),
    ).toBeLessThanOrEqual(1);
  } finally {
    releaseRead();
  }
  await expect(newCopy).toBeVisible();
  await expect(page.getByRole("row").filter({ has: newCopy })).toHaveAttribute(
    "data-updated",
    "true",
  );
  await expect(sourceRow()).not.toHaveAttribute("data-updated", "true");
  await expectAutomationHandoff(page, { tableAlreadyPresent: true });
  expect(
    listReads.filter(
      (call) =>
        call.method === "GET" &&
        call.path === "/api/operations/automation/task-definitions",
    ),
  ).toHaveLength(1);
  await expect(
    page
      .getByRole("row")
      .filter({ has: newCopy })
      .locator("[data-automation-edit-entry]"),
  ).toBeFocused();
  expect(await tableViewport.evaluate((table) => table.scrollLeft)).toBe(
    horizontalOffset,
  );

  // The confirmed Save leaves through the same card exit as Cancel: the
  // submitted words stay, the action is never re-enabled and no in-card
  // success block replaces the form.
  expectQuietSuccessExit(
    await stopExitSampler(page),
    "保存",
    "副本固定停用，不继承运行授权。",
  );
  expect(copyBodies).toHaveLength(1);
  const state = await harnessState(page);
  expect(state.definitions.map((item) => item.id).sort()).toEqual([
    DEFINITION_ID,
    `${DEFINITION_ID}-copy`,
  ]);
  // A copy follows its visible source row rather than moving to the top.
  await expect(
    page.locator("[data-automation-definition-row]").nth(1),
  ).toContainText("A new saved copy");
  await expect(sourceRow()).toBeVisible();
});

test("[PATCH-20261215-1] copy inserts after its source without resizing the existing row or columns", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await connectOn(page, "/operations/automation");
  const dialog = await openCopyCard(page, "Harness automation");
  const copyBodies = recordCopyBodies(page);
  const name = "Z A descriptive copy for weekly automatic media organization";
  const table = page.locator('table[aria-label="自动化任务"]');
  const layout = () =>
    table.evaluate((element, sourceId) => {
      const row = element.querySelector(
        `[data-automation-definition-row="${sourceId}"]`,
      )!;
      return {
        widths: Array.from(element.querySelectorAll("th"), (cell) =>
          Math.round(cell.getBoundingClientRect().width),
        ),
        rowTop: Math.round(row.getBoundingClientRect().top),
        rowHeight: Math.round(row.getBoundingClientRect().height),
      };
    }, DEFINITION_ID);
  const before = await layout();
  await dialog.getByLabel(/任务名称/).fill(name);
  await observeAutomationHandoff(page);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已保存停用副本",
  );
  await expect(dialog).toHaveCount(0);
  await expectAutomationHandoff(page, { tableAlreadyPresent: true });
  const copy = table.getByText(name, { exact: true });
  await expect(copy).toBeVisible();
  const after = await layout();
  expect(after.widths).toEqual(before.widths);
  expect(after.rowHeight).toBe(before.rowHeight);
  expect(after.rowTop).toBe(before.rowTop);
  const sourceRow = table.locator(
    `[data-automation-definition-row="${DEFINITION_ID}"]`,
  );
  const copyRowTop = await copy.evaluate(
    (label) => label.closest("tr")!.getBoundingClientRect().top,
  );
  expect(copyRowTop).toBeGreaterThan(after.rowTop);
  const followingRowText = await sourceRow.evaluate(
    (row) => row.nextElementSibling?.textContent ?? "",
  );
  expect(followingRowText).toContain(name);
  const bounds = await copy.evaluate((label) => {
    const cell = label.closest("td")!;
    const range = document.createRange();
    range.selectNodeContents(label);
    const text = range.getBoundingClientRect();
    return text.right <= cell.getBoundingClientRect().right;
  });
  expect(bounds).toBe(true);
  await table
    .getByRole("row")
    .filter({ hasText: name })
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  await expect(page.getByLabel(/任务名称/)).toHaveValue(name);
  expect(copyBodies).toHaveLength(1);
  const state = await harnessState(page);
  expect(state.definitions.map((item) => item.id).sort()).toEqual([
    DEFINITION_ID,
    `${DEFINITION_ID}-copy`,
  ]);
});

test("[PATCH-20261215-1] a reduced-motion Copy returns to the list through the same success path", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await connectOn(page, "/operations/automation");
  const dialog = await openCopyCard(page, "Harness automation");
  const copyBodies = recordCopyBodies(page);
  await observeAutomationHandoff(page);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已保存停用副本",
  );
  await expect(dialog).toHaveCount(0);
  await expectAutomationHandoff(page, {
    tableAlreadyPresent: true,
    reducedMotion: true,
  });
  // With animation suppressed the shared exit finishes immediately, so the
  // card never lingers or unmounts without its handoff; the copy follows its
  // source row in the sorted inventory.
  await expect(
    page.locator("[data-automation-definition-row]").nth(1),
  ).toContainText("Harness automation（副本）");
  expect(copyBodies).toHaveLength(1);
  const state = await harnessState(page);
  expect(state.definitions.map((item) => item.id).sort()).toEqual([
    DEFINITION_ID,
    `${DEFINITION_ID}-copy`,
  ]);
});

test("[Task66.4] a run-once receipt keeps the compact delayed toast entrance", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await connectOn(page, "/operations/automation");
  const row = page.getByRole("row").filter({
    has: page.getByText("Harness automation", { exact: true }),
  });
  const admission = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/run-once") &&
      response.status() === 202,
  );
  await row.getByRole("button", { name: "运行一次", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "确认运行一次" });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "取消", exact: true }),
  ).toBeFocused();
  await dialog.getByRole("button", { name: "确认运行" }).click();
  await admission;

  const toast = page.locator(".mf-automation-success-toast");
  await expect(toast.getByRole("status")).toHaveText("已受理");
  // The lifecycle result mounts with the shared 160 ms delayed entrance; the
  // compact success row keeps no manual close control.
  await expect(toast).toHaveCSS("animation-delay", "0.16s");
  await page.waitForTimeout(230);
  const opacity = await toast.evaluate((element) =>
    Number(
      element.ownerDocument.defaultView!.getComputedStyle(element).opacity,
    ),
  );
  expect(opacity).toBeGreaterThan(0.1);
  await expect(toast.getByRole("button", { name: "关闭提示" })).toHaveCount(0);
  const shownAt = Date.now();
  await expect(toast).toHaveCount(0, { timeout: 6_000 });
  const visibleFor = Date.now() - shownAt;
  expect(visibleFor).toBeGreaterThan(3_000);
  expect(visibleFor).toBeLessThan(5_500);
});

test("[PATCH-20261215-1] [Task66.3] a narrow save result uses the fixed toast placement and text width", async ({
  page,
}) => {
  await connectOn(page, "/operations/automation");
  await page.setViewportSize({ width: 390, height: 520 });
  const name = "周末电影整理和节假日期间的原盘电影归档任务";
  await page
    .getByRole("button", { name: "新建自动化任务", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "新建自动化任务" });
  await dialog.getByLabel(/任务名称/).fill(name);
  await dialog.getByLabel(/资源库/).selectOption({ index: 1 });
  let writes = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname ===
        "/api/operations/automation/definitions"
    )
      writes += 1;
  });
  await dialog.getByRole("button", { name: "创建任务", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const toast = page.locator(".mf-automation-success-toast");
  await expect(toast).toContainText(name);
  await page.waitForTimeout(230);
  const measured = await toast.evaluate((element) => {
    const content = element.querySelector<HTMLElement>(
      ".mf-automation-success-content",
    );
    const rect = element.getBoundingClientRect();
    const contentRect = content?.getBoundingClientRect();
    return {
      viewport: [window.innerWidth, window.innerHeight],
      position: [rect.x, rect.y, rect.width, rect.height],
      contentWidth: contentRect?.width ?? 0,
      closeButton:
        element
          .querySelector<HTMLElement>(".mf-automation-success-close")
          ?.getBoundingClientRect().width ?? 0,
    };
  });
  expect(measured.viewport).toEqual([390, 520]);
  expect(measured.position[0]).toBeCloseTo(12, 0);
  expect(measured.position[1]).toBeCloseTo(12, 0);
  expect(measured.position[2]).toBeCloseTo(366, 0);
  expect(measured.contentWidth).toBeGreaterThanOrEqual(303);
  expect(measured.contentWidth).toBeLessThanOrEqual(307);
  expect(measured.closeButton).toBe(0);
  expect(writes).toBe(1);
  const state = await harnessState(page);
  expect(state.definitions.some((item) => item.name === name)).toBe(true);
  await expect(
    page.locator("[data-automation-definition-row]").filter({
      has: page.getByText(name, { exact: true }),
    }),
  ).toHaveCount(1);
});

test("[PATCH-20261215-1] [Task66.3] a confirmed save stops receipt reads and hands off the current list read", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await openLifecycle(page, DEFINITION_ID);
  await page.getByLabel(/任务名称/).fill("电影凌晨整理");
  const events: { operation: string; time: number }[] = [];
  const startedAt = Date.now();
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      path.endsWith("/publication-intent") ||
      (path === "/api/operations/automation/task-definitions" &&
        request.method() === "GET") ||
      request.method() === "PUT"
    ) {
      events.push({
        operation: path.endsWith("/publication-intent")
          ? "核对"
          : request.method(),
        time: Date.now() - startedAt,
      });
    }
  });
  page.on("response", (response) => {
    if (
      response.url().includes("/api/operations/automation/definitions") &&
      response.request().method() === "PUT"
    ) {
      events.push({
        operation: `保存回执 ${response.status()}`,
        time: Date.now() - startedAt,
      });
    }
  });
  await page.route(
    "**/api/operations/automation/definitions/*",
    async (route) => {
      if (route.request().method() !== "PUT") {
        await route.continue();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 850));
      await route.fulfill({ response: await route.fetch() });
    },
  );
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("正在保存", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "编辑自动化任务" }),
  ).toHaveCount(0);
  const row = page.getByRole("row").filter({
    has: page.getByText("电影凌晨整理", { exact: true }),
  });
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute("data-updated", "true");
  const acknowledged = events.find((event) =>
    event.operation.startsWith("保存回执 200"),
  );
  expect(acknowledged).toBeDefined();
  expect(
    events.filter(
      (event) => event.operation === "核对" && event.time > acknowledged!.time,
    ),
  ).toEqual([]);
  expect(events.filter((event) => event.operation === "PUT")).toHaveLength(1);
  const state = await harnessState(page);
  expect(state.definitions[0]?.name).toBe("电影凌晨整理");
});

test("[Task66.3] a newer save is distinguished from the confirmed earlier save", async ({
  browser,
  page,
}) => {
  await publishNewDefinition(page);
  await openLifecycle(page, DEFINITION_ID);
  await page.getByLabel(/任务名称/).fill("电影整理");
  await page.getByLabel("启用定时计划").check();
  let release!: () => void;
  let sent!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const published = new Promise<void>((resolve) => {
    sent = resolve;
  });
  await page.route(
    "**/api/operations/automation/definitions/*",
    async (route) => {
      if (route.request().method() !== "PUT") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      sent();
      await gate;
      await route.fulfill({ response });
    },
  );
  await page.route("**/publication-intent", async (route) => {
    await gate;
    await route.continue();
  });

  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await published;
  try {
    await openLifecycle(peer, DEFINITION_ID);
    await peer.getByLabel(/任务名称/).fill("剧集整理");
    await peer.getByLabel("启用定时计划").uncheck();
    await peer.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      peer.getByRole("row").filter({
        has: peer.getByText("剧集整理", { exact: true }),
      }),
    ).toBeVisible();
  } finally {
    release();
    await peerContext.close();
  }

  await expect(
    page.getByRole("heading", { name: "编辑自动化任务" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("row").filter({
      has: page.getByText("剧集整理", { exact: true }),
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("row").filter({
      has: page.getByText("电影整理", { exact: true }),
    }),
  ).toHaveCount(0);
  const state = await harnessState(page);
  expect(
    state.definitions.find((item) => item.name === "剧集整理")?.enabled,
  ).toBe(false);
  await expect(page.getByRole("status")).toContainText("剧集整理");
});

test("[PATCH-20261215-1] [Task66.3] paints only the save button for a slow save and keeps the card steady", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await connectOn(page, "/operations/automation");
  const row = page.getByRole("row").filter({
    has: page.getByText("Harness automation", { exact: true }),
  });
  await row.getByRole("button", { name: "编辑", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "编辑自动化任务" });
  await expect(dialog).toBeVisible();
  const save = dialog.locator('[data-automation-edit-primary="true"]');
  await expect(save).toHaveAttribute("aria-label", "保存");
  await dialog.getByLabel("执行间隔").fill("32400");

  // The real backend receives and commits this exact one write; only its
  // response delivery is slowed so the mid-command state is observable.
  await page.route(
    "**/api/operations/automation/definitions/*",
    async (route) => {
      if (route.request().method() !== "PUT") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 700));
      await route.fulfill({ response });
    },
  );
  // Measure the settled card, not its 200ms opening entrance.
  await page.waitForTimeout(400);
  const before = await save.boundingBox();
  expect(Math.round(before?.width ?? 0)).toBe(114);
  const cardBefore = await dialog.boundingBox();
  const startedAt = Date.now();
  await save.click();
  // The silent first half second keeps the button's ordinary presentation.
  await expect(save).not.toHaveAttribute("data-pending");
  await expect(save).toHaveAttribute("data-pending", "true", {
    timeout: 2_000,
  });
  const progressShownAt = Date.now();
  expect(progressShownAt - startedAt).toBeLessThan(1_500);
  const during = await save.boundingBox();
  const cardDuring = await dialog.boundingBox();
  expect(Math.abs((before?.width ?? 0) - (during?.width ?? 0))).toBeLessThan(2);
  expect(Math.abs((before?.height ?? 0) - (during?.height ?? 0))).toBeLessThan(
    2,
  );
  expect(
    Math.abs((cardBefore?.height ?? 0) - (cardDuring?.height ?? 0)),
  ).toBeLessThan(2);
  // Only the main button carries the mark and its words; the form itself does
  // not grow a progress banner.
  await expect(save).toHaveAttribute("aria-busy", "true");
  await expect(save).toHaveAttribute("aria-label", "正在保存");
  await expect(dialog.getByText("正在保存")).toBeVisible();

  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已保存",
    { timeout: 4_000 },
  );
  expect(Date.now() - progressShownAt).toBeGreaterThanOrEqual(480);
  await expect(dialog).toHaveCount(0);
  const state = await harnessState(page);
  expect(state.definitions[0]?.intervalSeconds).toBe(32400);
});

test("[PATCH-20261215-1] [Task66.3] releases a lost Copy at the deadline and refresh reads only the current list", async ({
  page,
}) => {
  // The Copy command commits durably but only its response is lost. Within its
  // eight second window the card reads the original request's own evidence and
  // then closes. A later refresh reads only the current inventory: it does not
  // reconcile the released request, does not replay it and shows the real copy
  // that is present.
  await publishNewDefinition(page);

  await connectOn(page, "/operations/automation");
  // Drop only the Copy response: the backend still executes the command.
  const copyBodies = recordCopyBodies(page);
  let verifyReads = 0;
  page.on("request", (request) => {
    if (request.url().includes("/copy-intent?")) verifyReads += 1;
  });
  const verifyPath = "**/api/operations/automation/definitions/*/copy-intent?*";
  await page.route(verifyPath, (route) => route.abort());
  const dropped = await dropCopyResponse(page);
  const dialog = await openCopyCard(page, "Harness automation");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  const submitted = (await dropped.request).postDataJSON() as {
    object: { id: string; name: string };
  };
  const copyId = submitted.object.id;
  expect(copyId).toBe(`${DEFINITION_ID}-copy`);
  expect((await harnessState(page)).definitions).toContainEqual(
    expect.objectContaining({
      id: copyId,
      name: submitted.object.name,
      enabled: false,
    }),
  );
  await expect(page.getByText("操作超时，请以实际页面为准")).toBeVisible({
    timeout: 10_000,
  });
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(/已核对：已复制/)).toHaveCount(0);
  await page.unroute(verifyPath);
  const readsBeforeReload = verifyReads;
  await page.reload();
  await expect(page.getByText(/已核对：已复制/)).toHaveCount(0);
  await expect.poll(() => verifyReads).toBe(readsBeforeReload);
  await expect(
    page.locator("[data-automation-definition-row]").first(),
  ).toHaveAttribute("data-automation-definition-row", DEFINITION_ID);
  await expect(
    page.locator("[data-automation-definition-row]").nth(1),
  ).toHaveAttribute("data-automation-definition-row", copyId);
  await expect(page.getByRole("button", { name: "核对复制结果" })).toHaveCount(
    0,
  );
  expect(copyBodies).toHaveLength(1);
  const state = await harnessState(page);
  expect(state.definitions.map((item) => item.id).sort()).toEqual([
    DEFINITION_ID,
    `${DEFINITION_ID}-copy`,
  ]);
});

test("[Task66.3] a released Copy is not reconciled after later command history and reload", async ({
  page,
}) => {
  // A real Copy commits durably; ordinary focused publications then push its
  // command row past a full evidence page. The released request keeps no
  // occupancy: a refresh reads only the current inventory and shows the
  // definition's present name, without claiming this request's outcome or
  // allocating another copy.
  await publishNewDefinition(page);

  await connectOn(page, "/operations/automation");
  // Drop only the Copy response: the backend still executes the command.
  const copyBodies = recordCopyBodies(page);
  let verifyReads = 0;
  page.on("request", (request) => {
    if (request.url().includes("/copy-intent?")) verifyReads += 1;
  });
  const verifyPath = "**/api/operations/automation/definitions/*/copy-intent?*";
  await page.route(verifyPath, (route) => route.abort());
  const dropped = await dropCopyResponse(page);
  const dialog = await openCopyCard(page, "Harness automation");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  const submitted = (await dropped.request).postDataJSON() as {
    object: { id: string; name: string };
  };
  const copyId = submitted.object.id;
  expect(copyId).toBe(`${DEFINITION_ID}-copy`);
  expect((await harnessState(page)).definitions).toContainEqual(
    expect.objectContaining({
      id: copyId,
      name: submitted.object.name,
      enabled: false,
    }),
  );
  await expect(page.getByText("操作超时，请以实际页面为准")).toBeVisible({
    timeout: 10_000,
  });
  await expect(dialog).toHaveCount(0);
  await page.unroute(verifyPath);

  // Crowd the durable command trail with real focused publications past a full
  // evidence page. This travels the same production command service the
  // browser uses; only the number of steps is impractical to click.
  const crowd = await page.request.post(
    "/__harness__/crowd-automation-command-trail?edits=260",
  );
  const crowdBody = (await crowd.json()) as {
    published?: number;
    target?: string;
  };
  expect(crowdBody.published).toBe(260);
  expect(crowdBody.target).toBe(copyId);
  const crowded = await harnessState(page);
  expect(crowded.definitions.map((item) => item.id)).toContain(
    `${DEFINITION_ID}-copy`,
  );

  // A real reload reads only the current inventory: no receipt read, no
  // "副本曾保存为" claim and no second copy.
  const readsBeforeReload = verifyReads;
  await page.reload();
  await connectOn(page, "/operations/automation");
  await expect(page.getByText(/副本曾保存为/)).toHaveCount(0);
  await expect.poll(() => verifyReads).toBe(readsBeforeReload);
  await expect(
    page.getByRole("row").filter({ hasText: "Harness crowd 259" }),
  ).toHaveAttribute("data-automation-definition-row", copyId);
  expect(copyBodies).toHaveLength(1);

  const state = await harnessState(page);
  expect(state.definitions.map((item) => item.id).sort()).toEqual([
    DEFINITION_ID,
    `${DEFINITION_ID}-copy`,
  ]);
});

test("[PATCH-20261215-1] a second lost Copy after a successful copy shows the current unknown and reconciles the second copy", async ({
  page,
}) => {
  await publishNewDefinition(page);
  const before = await harnessState(page);
  const copyBodies = recordCopyBodies(page);
  await connectOn(page, "/operations/automation");
  const firstDialog = await openCopyCard(page, "Harness automation");
  await firstDialog.getByLabel(/任务名称/).fill("First backup");
  await firstDialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByText("已保存停用副本「First backup」。"),
  ).toBeVisible();
  const afterFirst = await harnessState(page);
  const firstCopy = afterFirst.definitions
    .map((item) => item.id)
    .find((id) => id !== DEFINITION_ID);
  if (!firstCopy) throw new Error("first copy missing from harness state");

  // Drop only the second Copy response: the backend still commits it.
  const dropped = await dropCopyResponse(page);
  const secondDialog = await openCopyCard(page, "Harness automation");
  await secondDialog.getByLabel(/任务名称/).fill("Second backup");
  await secondDialog.getByRole("button", { name: "保存", exact: true }).click();
  const submitted = (await dropped.request).postDataJSON() as {
    object: { id: string; name: string };
  };
  expect(submitted.object.name).toBe("Second backup");
  await expect(
    page.getByText("已保存停用副本「Second backup」。"),
  ).toBeVisible();
  await expect(secondDialog).toHaveCount(0);
  const secondRow = page.getByRole("row").filter({
    has: page.getByText("Second backup", { exact: true }),
  });
  await expect(secondRow).toBeVisible();
  await expect(secondRow).toHaveAttribute("data-updated", "true");
  const afterSecond = await harnessState(page);
  const secondCopy = afterSecond.definitions
    .map((item) => item.id)
    .find((id) => id !== DEFINITION_ID && id !== firstCopy);
  if (!secondCopy) throw new Error("second copy missing from harness state");
  expect(secondCopy).not.toBe(firstCopy);
  expect(secondCopy).toBe(submitted.object.id);
  expect(
    afterSecond.definitions.find((item) => item.id === DEFINITION_ID)
      ?.intervalSeconds,
  ).toBe(3600);
  expect(
    afterSecond.definitions.find((item) => item.id === secondCopy)
      ?.intervalSeconds,
  ).toBe(3600);
  expect(copyBodies).toHaveLength(2);
  expect(copyBodies[0]?.expectedRevisionId).toBe(before.activeRevisionId);
  expect(copyBodies[1]?.expectedRevisionId).toBe(afterFirst.activeRevisionId);
  await page
    .locator(`[data-automation-definition-row="${secondCopy}"]`)
    .getByRole("button", { name: "编辑" })
    .click();
  await expect(page).toHaveURL(/\/operations\/automation(\?.*)?$/);
  const reopened = page.getByRole("dialog", { name: "编辑自动化任务" });
  await expect(reopened.getByLabel("执行间隔")).toHaveValue("3600");
  await expect(reopened.getByLabel("来源范围")).toHaveValue("root");
  await expect(reopened.getByLabel("启用定时计划")).not.toBeChecked();
});

for (const scope of ["root", "subdirectory"] as const) {
  test(`[PATCH-20261215-1] [Task66.3] a lost Copy receipt hands off the confirmed ${scope} copy`, async ({
    page,
  }) => {
    await publishNewDefinition(
      page,
      scope === "subdirectory" ? { sourceScope: "Live" } : {},
    );
    const copyName = scope === "root" ? "全库整理备份" : "子目录整理备份";
    await connectOn(page, "/operations/automation");
    const dialog = await openCopyCard(page, "Harness automation");
    await dialog.getByLabel(/任务名称/).fill(copyName);
    if (scope === "subdirectory") {
      await dialog.getByLabel("来源范围").selectOption("subdirectory");
      await dialog.getByLabel("来源子目录").fill("Live");
    }
    let writes = 0;
    await page.route("**/copy", async (route) => {
      writes += 1;
      const saved = await route.fetch();
      expect(saved.status()).toBe(200);
      await route.abort();
    });
    const intent = page.waitForResponse((response) =>
      response.url().includes("/copy-intent?"),
    );
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    const proof = await (await intent).json();
    expect(proof.currentDefinitionState).toBe("current");
    await expect(dialog).toHaveCount(0);
    const row = page.getByRole("row").filter({
      has: page.getByText(copyName, { exact: true }),
    });
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("data-updated", "true");
    await expect(page.getByRole("status")).toContainText(
      `已保存停用副本「${copyName}」。`,
    );
    expect(writes).toBe(1);
    const reopened = page.getByRole("dialog", { name: "编辑自动化任务" });
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(reopened).toBeVisible();
    await expect(reopened.getByLabel("执行间隔")).toHaveValue("3600");
    await expect(reopened.getByLabel("来源范围")).toHaveValue(scope);
    await expect(reopened.getByLabel("启用定时计划")).not.toBeChecked();
    if (scope === "subdirectory")
      await expect(reopened.getByLabel("来源子目录")).toHaveValue("Live");
  });
}

test("[PATCH-20261215-1] [Task66.3] a review keeps the edit typed while its read is in flight", async ({
  browser,
  page,
}) => {
  await publishNewDefinition(page);
  await openLifecycle(page, DEFINITION_ID);
  const name = page.getByLabel(/任务名称/);
  await name.fill("周末电影整理");
  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await publishNewDefinition(peer);
  await peerContext.close();

  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/api/operations/automation/definitions/*",
    async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
    },
  );
  let writes = 0;
  page.on("request", (request) => {
    if (request.method() === "PUT") writes += 1;
  });
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("button", { name: "重新读取" })).toBeVisible();
  const read = page.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      new URL(request.url()).pathname.startsWith(
        "/api/operations/automation/definitions/",
      ),
  );
  await page.getByRole("button", { name: "重新读取" }).click();
  await read;
  await name.fill("周末电影整理新版");
  expect(await name.inputValue()).toBe("周末电影整理新版");
  release();

  await expect(
    page.getByRole("button", { name: "保存", exact: true }),
  ).toBeEnabled();
  await expect(name).toHaveValue("周末电影整理新版");
  expect(writes).toBe(1);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const state = await harnessState(page);
  expect(
    state.definitions.some((item) => item.name === "周末电影整理新版"),
  ).toBe(true);
});

for (const change of ["enable", "unrelated"] as const) {
  test(`[PATCH-20261215-1] [Task66.3] a review compares the copy source itself (${change})`, async ({
    browser,
    page,
  }) => {
    await publishNewDefinition(page);
    await connectOn(page, "/operations/automation");
    const dialog = await openCopyCard(page, "Harness automation");
    await dialog.getByLabel(/任务名称/).fill("Harness backup");
    const peerContext = await browser.newContext();
    const peer = await peerContext.newPage();
    await connectOn(peer, "/operations/automation");
    if (change === "unrelated") {
      await publishNewDefinition(peer);
    } else {
      const sourceRow = peer.getByRole("row").filter({
        has: peer.getByText("Harness automation", { exact: true }),
      });
      await sourceRow
        .getByRole("button", { name: "编辑", exact: true })
        .click();
      const source = peer.getByRole("dialog", { name: "编辑自动化任务" });
      await source.getByLabel("启用定时计划").check();
      await source.getByRole("button", { name: "保存", exact: true }).click();
      await expect(peer).toHaveURL(/\/operations\/automation(\?.*)?$/);
      await expect(sourceRow.getByText("启用", { exact: true })).toBeVisible();
    }
    await peerContext.close();

    let writes = 0;
    page.on("response", (response) => {
      if (response.url().endsWith("/copy")) writes += 1;
    });
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      dialog.getByRole("button", { name: "重新读取" }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "重新读取" }).click();
    await expect(dialog.getByLabel(/任务名称/)).toHaveValue("Harness backup");
    if (change === "unrelated") {
      await expect(
        dialog.getByRole("button", { name: "保存", exact: true }),
      ).toBeEnabled();
      await dialog.getByRole("button", { name: "保存", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(
        page.getByRole("row").filter({
          has: page.getByText("Harness backup", { exact: true }),
        }),
      ).toBeVisible();
    } else {
      await expect(dialog.getByText("当前配置已被修改")).toBeVisible();
      expect(await dialog.innerText()).toContain("重新打开");
      await expect(
        dialog.getByRole("button", { name: "保存", exact: true }),
      ).toBeDisabled();
    }
    expect(writes).toBe(change === "unrelated" ? 2 : 1);
  });
}

for (const action of ["edit", "copy"] as const) {
  test(`[PATCH-20261215-1] [Task66.3] an interrupted ${action} review keeps the card and can be retried`, async ({
    browser,
    page,
  }) => {
    await publishNewDefinition(page);
    let dialog: ReturnType<Page["getByRole"]>;
    if (action === "edit") {
      await connectOn(
        page,
        `/operations/automation/lifecycle/${DEFINITION_ID}`,
      );
      dialog = page.getByRole("dialog", { name: "编辑自动化任务" });
      await expect(dialog).toBeVisible();
    } else {
      await connectOn(page, "/operations/automation");
      dialog = await openCopyCard(page, "Harness automation");
    }
    await dialog.getByLabel(/任务名称/).fill("Recovered review");
    const peerContext = await browser.newContext();
    const peer = await peerContext.newPage();
    await publishNewDefinition(peer);
    await peerContext.close();

    let writes = 0;
    page.on("request", (request) => {
      if (["PUT", "POST"].includes(request.method())) writes += 1;
    });
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      dialog.getByRole("button", { name: "重新读取" }),
    ).toBeVisible();
    await page.route(
      action === "edit"
        ? "**/api/operations/automation/definitions/*"
        : "**/copy-candidate",
      async (route) => {
        if (action === "edit" && route.request().method() !== "GET") {
          await route.continue();
          return;
        }
        await route.abort("connectionreset");
      },
      { times: 1 },
    );
    await dialog.getByRole("button", { name: "重新读取" }).click();
    await expect(dialog.getByText("暂无法核对")).toBeVisible();
    await expect(dialog.getByLabel(/任务名称/)).toHaveValue("Recovered review");
    await expect(
      dialog.getByRole("button", { name: "保存", exact: true }),
    ).toBeDisabled();
    await dialog.getByRole("button", { name: "重新读取" }).click();
    await expect(
      dialog.getByRole("button", { name: "保存", exact: true }),
    ).toBeEnabled();
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("row").filter({
        has: page.getByText("Recovered review", { exact: true }),
      }),
    ).toBeVisible();
    expect(writes).toBe(2);
  });
}

test("[PATCH-20261215-1] [Task66.3] a lost Copy receipt reports a peer interval change without highlighting", async ({
  browser,
  page,
}) => {
  await publishNewDefinition(page);
  await connectOn(page, "/operations/automation");
  const dialog = await openCopyCard(page, "Harness automation");
  await dialog.getByLabel(/任务名称/).fill("Limit backup");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let writes = 0;
  await page.route("**/copy", async (route) => {
    writes += 1;
    const saved = await route.fetch();
    expect(saved.status()).toBe(200);
    await route.abort();
  });
  await page.route("**/copy-intent?*", async (route) => {
    await gate;
    await route.continue();
  });
  const intent = page.waitForRequest((request) =>
    request.url().includes("/copy-intent?"),
  );
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await intent;

  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  try {
    await connectOn(peer, "/operations/automation");
    const peerRow = peer
      .getByRole("row")
      .filter({ has: peer.getByText("Limit backup", { exact: true }) });
    await expect(peerRow).toBeVisible();
    await peerRow.getByRole("button", { name: "编辑", exact: true }).click();
    const peerDialog = peer.getByRole("dialog", {
      name: "编辑自动化任务",
    });
    await expect(peerDialog).toBeVisible();
    await peerDialog.getByLabel("执行间隔").fill("32400");
    await peerDialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      peerRow.getByRole("cell", { name: "每隔 32400 秒", exact: true }),
    ).toBeVisible();
  } finally {
    release();
    await peerContext.close();
  }

  await expect(dialog).toHaveCount(0);
  const row = page.getByRole("row").filter({
    has: page.getByText("Limit backup", { exact: true }),
  });
  await expect(row).toBeVisible();
  await expect(
    row.getByRole("cell", { name: "每隔 32400 秒", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toContainText("设置随后有变");
  await expect(row).not.toHaveAttribute("data-updated", "true");
  expect(writes).toBe(1);
});

test("a later authority read never pairs with an older displayed row", async ({
  page,
  context,
}) => {
  await publishNewDefinition(page);
  const before = await harnessState(page);
  let releaseAuthority!: () => void;
  const authorityGate = new Promise<void>((resolve) => {
    releaseAuthority = resolve;
  });
  let heldOnce = false;
  // The list read may finish first; the authority read is held until another
  // tab has published a newer Active.
  await page.route(
    "**/api/operations/automation/definitions",
    async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      if (!heldOnce) {
        heldOnce = true;
        await authorityGate;
      }
      await route.continue();
    },
  );
  const copyBodies = recordCopyBodies(page);
  await connectOn(page, "/operations/automation");
  const sourceRow = () =>
    page
      .getByRole("row")
      .filter({ has: page.getByText("Harness automation", { exact: true }) });
  await expect(
    sourceRow().getByRole("cell", { name: "每隔 3600 秒", exact: true }),
  ).toBeVisible();
  await expect(
    sourceRow().getByRole("button", { name: "复制", exact: true }),
  ).toHaveCount(0);

  const otherTab = await context.newPage();
  await saveIntervalHours(otherTab, DEFINITION_ID, 9);
  await otherTab.close();
  const saved = await harnessState(page);
  expect(saved.activeRevisionId).not.toBe(before.activeRevisionId);
  releaseAuthority();
  await expect(
    sourceRow().getByRole("button", { name: "复制", exact: true }),
  ).toBeVisible();
  // The row still shows the configuration this operator read.
  await expect(
    sourceRow().getByRole("cell", { name: "每隔 3600 秒", exact: true }),
  ).toBeVisible();

  const dialog = await openCopyCard(page, "Harness automation");
  await expect(dialog.getByLabel("执行间隔")).toHaveValue("32400");
  expect(copyBodies).toHaveLength(0);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText(/已保存停用副本/)).toBeVisible();
  expect(copyBodies).toHaveLength(1);
  expect(copyBodies[0]?.expectedRevisionId).toBe(saved.activeRevisionId);
  const afterCopy = await harnessState(page);
  expect(
    afterCopy.definitions.find((item) => item.id === DEFINITION_ID)
      ?.intervalSeconds,
  ).toBe(32400);
  const copy = afterCopy.definitions.find((item) => item.id !== DEFINITION_ID);
  expect(copy?.intervalSeconds).toBe(32400);
});

test("[PATCH-20261215-1] [Task66.4] a rejected tab never claims another removal and settles its own refusal", async ({
  page,
  context,
}) => {
  await publishNewDefinition(page);
  await expect(page.getByText(/已创建/)).toBeVisible();
  const row = page
    .getByRole("row")
    .filter({ has: page.getByText("Harness automation", { exact: true }) });
  const other = await context.newPage();
  await connectOn(other, "/operations/automation");
  const otherRow = other
    .getByRole("row")
    .filter({ has: other.getByText("Harness automation", { exact: true }) });
  await row.getByRole("button", { name: "移除", exact: true }).click();
  await otherRow.getByRole("button", { name: "移除", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "移除自动化任务" });
  const otherDialog = other.getByRole("alertdialog", {
    name: "移除自动化任务",
  });
  await expect(dialog.getByRole("button", { name: "确认移除" })).toBeEnabled();
  await expect(
    otherDialog.getByRole("button", { name: "确认移除" }),
  ).toBeEnabled();

  const isDelete = (request: { method(): string; url(): string }) =>
    request.method() === "DELETE" &&
    new URL(request.url()).pathname.startsWith(
      "/api/operations/automation/definitions/",
    );
  let firstDeletes = 0;
  let secondDeletes = 0;
  page.on("request", (request) => {
    if (isDelete(request)) firstDeletes += 1;
  });
  let requestB: Record<string, unknown> | undefined;
  let secondDeleteStatus = 0;
  await other.route(
    "**/api/operations/automation/definitions/*",
    async (route) => {
      if (!isDelete(route.request())) return route.continue();
      secondDeletes += 1;
      const response = await route.fetch();
      secondDeleteStatus = response.status();
      requestB = route.request().postDataJSON() as Record<string, unknown>;
      await route.abort();
    },
  );
  const responseA = page.waitForResponse((response) =>
    isDelete(response.request()),
  );
  const otherListRead = other.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      request.url().includes("/task-definitions?") &&
      request.url().includes("sort=id"),
  );
  const lostB = other.waitForEvent("requestfailed", {
    predicate: isDelete,
  });
  await dialog.getByRole("button", { name: "确认移除" }).click();
  const removed = await responseA;
  expect(removed.status()).toBe(200);
  const requestA = removed.request().postDataJSON() as Record<string, unknown>;
  await expect(page.getByText(/已移除/)).toBeVisible();
  await otherDialog.getByRole("button", { name: "确认移除" }).click();
  await lostB;
  expect(
    await Promise.race([
      otherListRead.then(() => true),
      other.waitForTimeout(1_000).then(() => false),
    ]),
  ).toBe(true);
  expect(secondDeletes).toBe(1);
  expect(secondDeleteStatus).toBe(404);
  expect(requestA?.expectedRevisionId).toBe(requestB?.expectedRevisionId);
  expect(requestA?.requestId).toBeTruthy();
  expect(requestB?.requestId).toBeTruthy();
  expect(requestA?.requestId).not.toBe(requestB?.requestId);

  // The refusal reply was lost, but this exact request's refused command is
  // durable evidence: the card closes with its own refusal and never claims
  // the other tab's successful removal.
  await expect(
    other.getByText("未移除：对象已被其他操作移除。请刷新清单后重新选择。"),
  ).toBeVisible();
  await expect(otherDialog).toHaveCount(0);
  await expect(other.getByText(/已移除「/)).toHaveCount(0);
  await expect(otherRow).toHaveCount(0);
  await expect(
    other.getByRole("button", { name: "新建自动化任务", exact: true }),
  ).toBeFocused();
  expect(firstDeletes).toBe(1);
  expect(secondDeletes).toBe(1);
  const after = await harnessState(page);
  expect(after.definitions).toHaveLength(0);
});

test("reopening Copy after a conflict reads the current source and authority", async ({
  page,
  context,
}) => {
  await publishNewDefinition(page);
  const before = await harnessState(page);
  const copyBodies = recordCopyBodies(page);
  await connectOn(page, "/operations/automation");
  const staleDialog = await openCopyCard(page, "Harness automation");

  const otherTab = await context.newPage();
  await saveIntervalHours(otherTab, DEFINITION_ID, 9);
  await otherTab.close();
  const saved = await harnessState(page);
  expect(saved.activeRevisionId).not.toBe(before.activeRevisionId);

  await staleDialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    staleDialog.getByText("配置已更新，未保存", { exact: true }),
  ).toBeVisible();
  expect(copyBodies).toHaveLength(1);
  expect(copyBodies[0]?.expectedRevisionId).toBe(before.activeRevisionId);
  await staleDialog
    .getByRole("button", { name: "关闭复制自动化任务", exact: true })
    .click();
  // The operator reopens the card; it reads the new source and authority.
  const freshDialog = await openCopyCard(page, "Harness automation");
  await expect(freshDialog.getByLabel("执行间隔")).toHaveValue("32400");
  await freshDialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText(/已保存停用副本/)).toBeVisible();
  expect(copyBodies).toHaveLength(2);
  expect(copyBodies[1]?.expectedRevisionId).toBe(saved.activeRevisionId);
  const afterCopy = await harnessState(page);
  const copy = afterCopy.definitions.find((item) => item.id !== DEFINITION_ID);
  expect(copy?.intervalSeconds).toBe(32400);
});

test("retained history shows the published configuration, never an open Draft", async ({
  page,
}) => {
  // P1 regression: publish and enable a definition, emit a real occurrence,
  // and leave a compatible open successor Draft with an unpublished name.
  // After removal the occurrence history must show the published revision —
  // never the Draft candidate.
  //
  // A real due occurrence needs a fresh due-state row: the harness resets
  // definitions through the production publication boundary and the
  // definition is created once more, exactly like the existing
  // retained-history journey.
  await page.request.post("/__harness__/reset-automation-definitions");
  await publishNewDefinition(page);
  await openLifecycle(page, DEFINITION_ID);
  await saveEnabledChoice(page, true);
  const tick = await page.request.post(
    `/__harness__/run-automation-scheduler-tick?definitionId=${encodeURIComponent(DEFINITION_ID)}`,
  );
  const tickBody = (await tick.json()) as { emitted?: string[] };
  expect(tickBody.emitted).toContain(DEFINITION_ID);

  // Leave an open successor Draft with an unpublished name, then remove the
  // published definition. The occurrence history still resolves the pinned
  // published revision, never the Draft candidate.
  const draft = await page.request.post(
    "/__harness__/open-automation-definition-draft",
  );
  expect(draft.ok()).toBe(true);
  const draftBody = (await draft.json()) as { readonly draftName?: string };
  expect(draftBody.draftName).toBe("NEVER PUBLISHED browser draft");

  await removeDefinitionFromList(page, "Harness automation");

  await connectOn(page, `/operations/automation/occurrences/${DEFINITION_ID}`);
  await expect(
    page.getByRole("heading", { name: "Automation occurrences" }),
  ).toBeVisible();
  await expect(page.getByText("Pinned revision")).toBeVisible();
  await expect(page.getByText(/NEVER PUBLISHED browser draft/)).toHaveCount(0);
});

test("corrupt published evidence is reported as unavailable, never a draft or absence", async ({
  page,
}) => {
  // P1 regression: remove a published definition, retain a same-ID open Draft
  // with an unpublished name, then corrupt only the superseded published
  // revision's definition section while keeping its revision ID, stored digest
  // and positive activation audit. Every affected browser route must render the
  // unavailable state — never the never-published Draft candidate,
  // never a false 404 — and the durable Draft must stay inspectable for
  // explicit correction.
  await publishNewDefinition(page);

  // A real open successor Draft whose candidate carries a different name.
  const draft = await page.request.post(
    "/__harness__/open-automation-definition-draft",
  );
  expect(draft.ok()).toBe(true);
  const draftBody = (await draft.json()) as {
    draftRevisionId?: string;
    draftName?: string;
  };
  expect(draftBody.draftRevisionId).toBeTruthy();
  expect(draftBody.draftName).toBe("NEVER PUBLISHED browser draft");

  await removeDefinitionFromList(page, "Harness automation");

  // Intact evidence still resolves the real published occurrence history.
  await connectOn(page, `/operations/automation/occurrences/${DEFINITION_ID}`);
  await expect(
    page.getByRole("heading", { name: "Automation occurrences" }),
  ).toBeVisible();
  await expect(page.getByText(/Active revision/)).toBeVisible();

  const corrupted = await page.request.post(
    `/__harness__/corrupt-automation-published-history?definitionId=${encodeURIComponent(DEFINITION_ID)}`,
  );
  expect(corrupted.ok()).toBe(true);

  // The state-backed edit route and occurrence history report the bounded
  // unavailable state instead of the unpublished Draft candidate or a false
  // absence.
  await connectOn(page, `/operations/automation/lifecycle/${DEFINITION_ID}`);
  const editCard = page.getByRole("dialog", { name: "读取失败" });
  await expect(editCard.getByText("加载失败")).toBeVisible();
  await expect(
    editCard.getByRole("button", { name: "关闭", exact: true }),
  ).toBeVisible();
  await expect(editCard.getByLabel(/任务名称/)).toHaveCount(0);
  await expect(editCard.getByText(/NEVER PUBLISHED browser draft/)).toHaveCount(
    0,
  );

  // The occurrences route fails closed identically rather than claiming the
  // removed definition never existed.
  await connectOn(page, `/operations/automation/occurrences/${DEFINITION_ID}`);
  await expect(
    page.getByRole("heading", { name: "Operations unavailable" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: /Record not found/ }),
  ).toHaveCount(0);
  await expect(page.getByText(/NEVER PUBLISHED browser draft/)).toHaveCount(0);
});

test("the row edit entry opens the same card over the list and protects unsaved input", async ({
  page,
}) => {
  // B49.2-01: the row 编辑 opens the shared Chinese card over the list
  // background — not a standalone long page. Unchanged input closes directly;
  // edited input shows the pinned continue/discard choice; discarding returns
  // to the same list context and re-opening shows the saved values again.
  await publishNewDefinition(page);

  await connectOn(page, "/operations/automation?sort=name");
  const rowFor = (name: string) =>
    page
      .getByRole("row")
      .filter({ has: page.getByText(name, { exact: true }) });
  await rowFor("Harness automation")
    .getByRole("button", { name: "编辑" })
    .click();
  await expect(
    page.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
  // The list is the visible background of the card.
  await expect(
    page.getByRole("heading", { name: "自动化", exact: true }),
  ).toBeAttached();
  await expect(
    page.getByText("配置和管理自动化任务，定时扫描、识别并整理媒体文件。"),
  ).toBeAttached();

  // Unchanged input closes directly.
  await page.getByRole("button", { name: "取消" }).click();
  await expect(
    page.getByRole("heading", { name: "编辑自动化任务" }),
  ).toHaveCount(0);
  await expect(page).toHaveURL(/\/operations\/automation$/);

  // Edited input is protected by the same pinned choice as creation.
  await rowFor("Harness automation")
    .getByRole("button", { name: "编辑" })
    .click();
  await expect(
    page.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
  await page.getByLabel(/任务名称/).fill("未保存的编辑名称");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("alertdialog", { name: /放弃未保存的修改/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(page.getByLabel(/任务名称/)).toHaveValue("未保存的编辑名称");
  await expect(page.locator(".mf-form-exit-confirmation")).toHaveCount(0);

  // Discarding returns to the preserved list context; nothing was published.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "放弃并关闭" }).click();
  await expect(page).toHaveURL(/\/operations\/automation$/);
  await expect(
    page.getByRole("heading", { name: "编辑自动化任务" }),
  ).toHaveCount(0);
  const state = await harnessState(page);
  expect(state.definitions[0]?.name).toBe("Harness automation");

  // Re-opening backfills the exact saved values; a confirmed Save returns to
  // the list and marks the row.
  await rowFor("Harness automation")
    .getByRole("button", { name: "编辑" })
    .click();
  await expect(page.getByLabel(/任务名称/)).toHaveValue("Harness automation");
  await page.getByLabel(/任务名称/).fill("卡片保存返回");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/automation$/);
  await expect(page.getByText(/已保存「卡片保存返回」/)).toBeVisible();
  const saved = await harnessState(page);
  expect(saved.definitions.map((item) => item.name)).toContain("卡片保存返回");
  // The same definition can be edited again after the confirmed save.
  await rowFor("卡片保存返回").getByRole("button", { name: "编辑" }).click();
  await expect(page.getByLabel(/任务名称/)).toHaveValue("卡片保存返回");
});

test("[Task66.3] a submitting save blocks accidental departure; an unknown outcome stays reconcilable", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await page.setViewportSize({ width: 390, height: 520 });
  await openLifecycle(page, DEFINITION_ID);

  // While the save is in flight the card cannot be left: route navigation and
  // the close gesture wait for the real outcome.
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/api/operations/automation/definitions/*",
    async (route) => {
      if (route.request().method() !== "PUT") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
    },
  );
  // No trusted evidence may settle the command before the held reply either:
  // this segment proves the in-flight card, not the reconciliation handoff.
  await page.route("**/publication-intent", async (route) => {
    await gate;
    await route.continue();
  });
  await page.getByLabel(/任务名称/).fill("提交中离开");
  // Scroll the card's own body so a re-render that resets reading position
  // becomes visible in the in-flight sample.
  await page.locator(".mf-automation-create-scroll").evaluate((element) => {
    element.scrollTop = Math.min(
      120,
      element.scrollHeight - element.clientHeight,
    );
  });
  const editSelectors: SubmissionSelectors = {
    field: "#automation-create-name",
    body: ".mf-automation-create-scroll",
    attention: "[data-automation-edit-attention]",
  };
  await markSubmissionField(page, editSelectors);
  const beforeSubmit = await sampleSubmissionCard(page, editSelectors);
  expect(beforeSubmit.bodyScrollTop).toBeGreaterThan(0);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  // The card keeps the submitted fields and body while only the main button
  // carries the shared progress state after the silent half second.
  const primary = page.locator('[data-automation-edit-primary="true"]');
  await expect(primary).toHaveAttribute("data-pending", "true", {
    timeout: 2_000,
  });
  await expect(primary).toHaveAttribute("aria-label", "正在保存");
  await expect(page.getByText("正在保存", { exact: true })).toBeVisible();
  await expect(page.getByText("发布结果待核对")).toHaveCount(0);
  await expect(page.getByText("保存暂不可用")).toHaveCount(0);
  await expect(page.getByLabel(/任务名称/)).toHaveValue("提交中离开");
  // Escape and a browser back cannot abandon the in-flight save; the close
  // gesture is disabled while the command is in flight.
  await expect(page.getByRole("button", { name: "取消" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
  // This edit card was loaded directly from its durable route, so browser back
  // is a document navigation the in-page route blocker cannot intercept. The
  // card still protects the in-flight command through the browser's leave
  // prompt; dismissing it keeps the exact card and command.
  const leavePrompt = page.waitForEvent("dialog");
  void page.evaluate(() => window.history.back()).catch(() => null);
  const dialog = await leavePrompt;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await expect(
    page.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
  await startExitSampler(page);
  release?.();

  // The confirmed outcome releases the block and returns to the list. The
  // exit keeps the submitted words, never re-enables the action and inserts
  // no in-card success block.
  await expect(page).toHaveURL(/\/operations\/automation(\?.*)?$/);
  await expect(
    page.locator(".mf-automation-success-toast").getByText(/已保存/),
  ).toBeVisible();
  const frames = await stopExitSampler(page);
  expect(frames.some((frame) => frame.dialog)).toBe(true);
  expect(frames.some((frame) => !frame.dialog)).toBe(true);
  const visible = frames.filter((frame) => frame.dialog);
  // Once progress is painted, the whole exit keeps the progress label and
  // spinner; the submitted words stay hidden until the card unmounts.
  expect(frames.some((frame) => frame.primaryText === "正在保存")).toBe(true);
  expect(visible.every((frame) => frame.primaryText === "正在保存")).toBe(true);
  expect(
    visible.every(
      (frame) =>
        frame.primaryDisabled === true &&
        frame.footerNote ===
          "保存发布后返回自动化列表；运行一次请在任务列表对已保存的定义发起。",
    ),
  ).toBe(true);
  const saved = await harnessState(page);
  expect(saved.definitions[0]?.name).toBe("提交中离开");

  let putCount = 0;
  await page.route(
    "**/api/operations/automation/definitions/*",
    async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      putCount += 1;
      await route.fetch();
      await route.abort();
    },
  );
  await openLifecycle(page, DEFINITION_ID);
  await page.getByLabel(/任务名称/).fill("自动核对保存名称");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText(/已保存「自动核对保存名称」/)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const durable = await harnessState(page);
  expect(durable.definitions[0]?.name).toBe("自动核对保存名称");
  expect(putCount).toBe(1);
});

test("the edit card fits a narrow viewport and stays keyboard operable", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await connectOn(page, "/operations/automation");
  await page.getByRole("button", { name: "编辑", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const box = await dialog.evaluate((element) => ({
    width: (element as HTMLElement).offsetWidth,
    height: (element as HTMLElement).offsetHeight,
  }));
  expect(box).not.toBeNull();
  expect(box?.width ?? 0).toBeLessThanOrEqual(390);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  // Keyboard focus stays inside the card while tabbing.
  for (let index = 0; index < 25; index += 1) {
    await page.keyboard.press("Tab");
  }
  expect(
    await page.evaluate(
      () => document.activeElement?.closest('[role="dialog"]') !== null,
    ),
  ).toBe(true);

  // The unsaved-close choice appears inside the narrow card and is operable.
  await page.getByLabel(/任务名称/).fill("窄屏编辑");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("alertdialog", { name: /放弃未保存的修改/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "放弃并关闭" }).click();
  await expect(
    page.getByRole("heading", { name: "编辑自动化任务" }),
  ).toHaveCount(0);
});

test("[PATCH-20261215-1] re-editing right after an enabled save keeps the saved values and fence", async ({
  page,
}) => {
  // B49.2-03: enable and save from the row edit card, then immediately edit the
  // same definition again and change only its Name. The card's backfill and the
  // fence it submits are one read, so the second Save can never publish the
  // previous projection's fields onto the newer Active and silently disable the
  // definition the operator just enabled.
  await publishNewDefinition(page);

  interface Submitted {
    readonly object: Record<string, unknown>;
    readonly expectedRevisionId: string;
  }
  const writes: Submitted[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      request.method() === "PUT" &&
      url.pathname === `/api/operations/automation/definitions/${DEFINITION_ID}`
    ) {
      writes.push(request.postDataJSON() as Submitted);
    }
  });

  await connectOn(page, "/operations/automation?sort=name");
  const rowFor = (text: string) =>
    page
      .getByRole("row")
      .filter({ has: page.getByText(text, { exact: true }) });
  const openRowEdit = async (text: string) => {
    await rowFor(text).getByRole("button", { name: "编辑" }).click();
    await expect(
      page.getByRole("heading", { name: "编辑自动化任务" }),
    ).toBeVisible();
  };

  const listReads = recordApiCalls(page);
  const isListRead = (call: { method: string; path: string }) =>
    call.method === "GET" &&
    call.path === "/api/operations/automation/task-definitions";
  // One checked Save enables the definition and changes its interval.
  await openRowEdit("Harness automation");
  await page.getByLabel(/任务名称/).fill("启用后的定义");
  await page.getByLabel("执行间隔").fill("25200");
  await page.getByLabel("启用定时计划").check();
  await observeAutomationHandoff(page);
  const readsBeforeSave = listReads.filter(isListRead).length;
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/automation$/);
  await expect(page.getByText(/已保存并启用/)).toBeVisible();
  await expect(
    rowFor("启用后的定义").getByRole("button", { name: "编辑" }),
  ).toBeFocused();
  await expectAutomationHandoff(page, { tableAlreadyPresent: true });
  expect(listReads.filter(isListRead).length - readsBeforeSave).toBe(1);
  let state = await harnessState(page);
  expect(
    state.definitions.find((item) => item.id === DEFINITION_ID),
  ).toMatchObject({
    name: "启用后的定义",
    enabled: true,
    intervalSeconds: 25200,
  });
  const fenceAfterFirstSave = state.activeRevisionId;

  // Cached fields do not open the card while the fresh projection is held.
  let releaseProjection!: () => void;
  const projectionGate = new Promise<void>((resolve) => {
    releaseProjection = resolve;
  });
  await page.route(
    `**/api/operations/automation/definitions/${DEFINITION_ID}`,
    async (route) => {
      if (route.request().method() === "GET") await projectionGate;
      await route.continue();
    },
  );
  await rowFor("启用后的定义").getByRole("button", { name: "编辑" }).click();
  await expect(page).toHaveURL(/\/operations\/automation(\?.*)?$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  releaseProjection();
  await expect(
    page.getByRole("heading", { name: "编辑自动化任务" }),
  ).toBeVisible();
  expect(await page.getByLabel(/任务名称/).inputValue()).toBe("启用后的定义");
  expect(await page.getByLabel("执行间隔").inputValue()).toBe("25200");
  expect(await page.getByLabel("启用定时计划").isChecked()).toBe(true);
  // Only the Name changes; the saved enablement and interval must stay intact.
  await page.getByLabel(/任务名称/).fill("只改名称（慢读）");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/automation$/);
  await expect(page.getByText(/已保存.*当前启用/)).toBeVisible();
  state = await harnessState(page);
  expect(
    state.definitions.find((item) => item.id === DEFINITION_ID),
  ).toMatchObject({
    name: "只改名称（慢读）",
    enabled: true,
    intervalSeconds: 25200,
  });
  const fenceAfterSecondSave = state.activeRevisionId;
  // Finish the deliberately delayed read before removing its handler; this
  // preserves the slow-read race without letting teardown handle its route.
  await page.unrouteAll({ behavior: "wait" });

  // The same journey on a normal read: re-open, change only the Name, save.
  await openRowEdit("只改名称（慢读）");
  expect(await page.getByLabel(/任务名称/).inputValue()).toBe(
    "只改名称（慢读）",
  );
  expect(await page.getByLabel("执行间隔").inputValue()).toBe("25200");
  await expect(page.getByLabel("启用定时计划")).toBeChecked();
  await page.getByLabel(/任务名称/).fill("只改名称（正常读）");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/operations\/automation$/);
  state = await harnessState(page);
  expect(
    state.definitions.find((item) => item.id === DEFINITION_ID),
  ).toMatchObject({
    name: "只改名称（正常读）",
    enabled: true,
    intervalSeconds: 25200,
  });

  // Every command carried the confirmed definition, and each fence is the exact
  // Active the previous confirmed save produced — never the older read.
  expect(writes).toHaveLength(3);
  expect(writes.map((write) => write.object.enabled)).toEqual([
    true,
    true,
    true,
  ]);
  expect(writes.slice(1).map((write) => write.object.intervalSeconds)).toEqual([
    25200, 25200,
  ]);
  expect(writes[1]?.expectedRevisionId).toBe(fenceAfterFirstSave);
  expect(writes[2]?.expectedRevisionId).toBe(fenceAfterSecondSave);
  expect(fenceAfterFirstSave).not.toBe(fenceAfterSecondSave);
});

test("[PATCH-20261215-1] scrolls to the oldest task and removes the last row without an early list change", async ({
  page,
}) => {
  const { removableName } = await seedTwoPages(page);
  const row = page.locator("[data-automation-definition-row]").last();
  await expect(row).toContainText(removableName);
  await row.scrollIntoViewIfNeeded();
  await row.getByRole("button", { name: "移除", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "移除自动化任务" });
  await expect(dialog.getByText(/配置引用/)).toHaveCount(0);
  await observeAutomationHandoff(page);
  await dialog.getByRole("button", { name: "确认移除" }).click();
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已移除",
  );
  await expectAutomationHandoff(page, { tableAlreadyPresent: true });
  await expect(page.locator("[data-automation-definition-row]")).toHaveCount(
    20,
  );
  await expect(page.getByText(removableName, { exact: true })).toHaveCount(0);
  await expect(page).not.toHaveURL(/cursor=/);
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});

async function publishChecked(
  page: Page,
  candidate: Record<string, unknown>,
  edit = false,
): Promise<void> {
  const headers = { Authorization: `Bearer ${ADMIN_TOKEN}` };
  const authority = await (
    await page.request.get("/api/operations/automation/definitions", {
      headers,
    })
  ).json();
  const response = await page.request.fetch(
    edit
      ? `/api/operations/automation/definitions/${candidate.id}`
      : "/api/operations/automation/definitions",
    {
      method: edit ? "PUT" : "POST",
      headers,
      data: {
        object: candidate,
        expectedRevisionId: authority.active.revisionId,
        expectedVersion: authority.active.revisionSequence,
        expectedDigest: authority.active.digest,
      },
    },
  );
  expect(response.status(), await response.text()).toBe(200);
}

/**
 * Fill page one and leave one removable definition alone on page two, then
 * read that page through the ordinary list navigation.
 *
 * Returns the removable row's own name so each case submits its own removal
 * against the same real inventory.
 */
async function seedTwoPages(
  page: Page,
): Promise<{ readonly removableName: string }> {
  await publishNewDefinition(page);
  const created = (await harnessState(page)).definitions.find(
    (item) => item.id === DEFINITION_ID,
  );
  if (!created)
    throw new Error("created definition missing from harness state");
  const object = {
    id: created.id,
    name: created.name,
    enabled: created.enabled,
    resourceLibraryId: created.resourceLibraryId,
    mode: created.mode,
    intervalSeconds: created.intervalSeconds,
    itemLimit: created.itemLimit,
  };
  await publishChecked(page, { ...object, name: "Zulu paged removal" }, true);
  for (let index = 0; index < 20; index += 1) {
    await publishChecked(page, {
      ...object,
      id: `page-fixture-${index}`,
      name: `A Fixture ${index}`,
    });
  }
  await connectOn(page, "/operations/automation");
  const rows = page.locator("[data-automation-definition-row]");
  await expect(rows).toHaveCount(20);
  await expect(page.getByRole("button", { name: "下一页" })).toHaveCount(0);
  await expect(page.getByText(/共 .* 个自动化任务/)).toHaveCount(0);
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows).toHaveCount(21);
  // Sorted by raw ID: the automation-* row is first, the lexicographically
  // last fixture (page-fixture-9) is the final row on the second batch.
  await expect(rows.first()).toContainText("Zulu paged removal");
  await expect(rows.last()).toContainText("A Fixture 9");
  DEFINITION_ID = "page-fixture-9";
  return { removableName: "A Fixture 9" };
}

test("[PATCH-20261215-1] [Task66.3] a saved task beyond the first list page is verified by identity", async ({
  browser,
  page,
}) => {
  const { removableName } = await seedTwoPages(page);
  const rows = page.locator("[data-automation-definition-row]");
  const lastRow = rows.last();
  await lastRow.scrollIntoViewIfNeeded();
  await expect(rows).toHaveCount(21);
  await expect(lastRow).toContainText(removableName);
  const targetId = await lastRow.getAttribute("data-automation-definition-row");
  if (targetId === null) throw new Error("paged row identity missing");
  await lastRow.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/automation(\?.*)?$/);
  const editAddress = `/operations/automation/lifecycle/${targetId}`;

  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await peer.goto(editAddress);
  await submitSignIn(peer, "admin");
  const dialog = peer.getByRole("dialog", { name: "编辑自动化任务" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/任务名称/).fill("周末电影整理");
  await dialog.getByLabel("执行间隔").fill("32400");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();

  await expect(peer.getByText(/当前不在任务列表/)).toHaveCount(0);
  await expect(peer.locator(".mf-automation-success-toast")).toContainText(
    "已保存「周末电影整理」",
  );
  // The saved out-of-page row is supplemented by exact identity on the same
  // Active, so the complete 21-row inventory is present without a new page.
  const peerRows = peer.locator("[data-automation-definition-row]");
  await expect(peerRows).toHaveCount(21);
  const savedRow = peer.getByRole("row").filter({
    has: peer.getByText("周末电影整理", { exact: true }),
  });
  await expect(savedRow).toBeVisible();
  await expect(
    savedRow.getByRole("cell", { name: "每隔 32400 秒", exact: true }),
  ).toBeVisible();
  await savedRow.getByRole("button", { name: "编辑", exact: true }).click();
  const reopened = peer.getByRole("dialog", { name: "编辑自动化任务" });
  await expect(reopened.getByLabel(/任务名称/)).toHaveValue("周末电影整理");
  await expect(reopened.getByLabel("执行间隔")).toHaveValue("32400");
  await peerContext.close();
});

test("[PATCH-20261215-1] [Task66.3] late paged readback does not replace a newer save result", async ({
  browser,
  page,
}) => {
  const { removableName } = await seedTwoPages(page);
  const source = page.getByRole("row").filter({
    has: page.getByText(removableName, { exact: true }),
  });
  await source.getByRole("button", { name: "编辑", exact: true }).click();
  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await peer.goto(`/operations/automation/lifecycle/${DEFINITION_ID}`);
  await submitSignIn(peer, "admin");
  const dialog = peer.getByRole("dialog", { name: "编辑自动化任务" });
  await expect(dialog.getByLabel(/任务名称/)).toHaveValue(removableName);

  const endpoint = `/api/operations/automation/definitions/${DEFINITION_ID}`;
  const rowEndpoint = `/api/operations/automation/task-definitions/${DEFINITION_ID}`;
  let writes = 0;
  peer.on("request", (request) => {
    if (request.method() === "PUT") writes += 1;
  });
  let firstWrites = 0;
  let held = false;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await peer.route(
    (url) => url.pathname === endpoint || url.pathname === rowEndpoint,
    async (route) => {
      if (route.request().method() === "PUT") firstWrites += 1;
      if (route.request().method() === "GET" && firstWrites === 1 && !held) {
        const response = await route.fetch();
        expect(response.ok(), await response.text()).toBe(true);
        held = true;
        await gate;
        await route.fulfill({ response });
        return;
      }
      await route.continue();
    },
  );
  try {
    await dialog.getByLabel(/任务名称/).fill("周末电影整理");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => held).toBe(true);

    const firstRow = peer.getByRole("row").filter({
      has: peer.getByText("A Fixture 19", { exact: true }),
    });
    await firstRow.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(dialog.getByLabel(/任务名称/)).toHaveValue("A Fixture 19");
    await dialog.getByLabel(/任务名称/).fill("每天整理剧集");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const toast = peer.locator(".mf-automation-success-toast");
    await expect(toast).toContainText("已保存「每天整理剧集」");
    const newerRow = peer.getByRole("row").filter({
      has: peer.getByText("每天整理剧集", { exact: true }),
    });
    await expect(newerRow).toHaveAttribute("data-updated", "true");

    const completed = peer.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === rowEndpoint &&
        response.request().method() === "GET",
    );
    release();
    await completed;
    await peer.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(toast).toContainText("已保存「每天整理剧集」");
    await expect(toast).not.toContainText("周末电影整理");
    await expect(newerRow).toHaveAttribute("data-updated", "true");
    const state = await harnessState(peer);
    expect(state.definitions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "周末电影整理" }),
        expect.objectContaining({ name: "每天整理剧集" }),
      ]),
    );
    expect(firstWrites).toBe(1);
    expect(writes).toBe(2);
  } finally {
    release();
    await peerContext.close();
  }
});

test("[PATCH-20261215-1] [Task66.3] late paged readback keeps a newer save timeout", async ({
  browser,
  page,
}) => {
  const { removableName } = await seedTwoPages(page);
  const source = page.getByRole("row").filter({
    has: page.getByText(removableName, { exact: true }),
  });
  await source.getByRole("button", { name: "编辑", exact: true }).click();
  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await peer.goto(`/operations/automation/lifecycle/${DEFINITION_ID}`);
  await submitSignIn(peer, "admin");
  const dialog = peer.getByRole("dialog", { name: "编辑自动化任务" });
  await expect(dialog.getByLabel(/任务名称/)).toHaveValue(removableName);

  const endpoint = `/api/operations/automation/definitions/${DEFINITION_ID}`;
  const rowEndpoint = `/api/operations/automation/task-definitions/${DEFINITION_ID}`;
  let firstWrites = 0;
  let held = false;
  let releaseFirst: () => void = () => {};
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  await peer.route(
    (url) => url.pathname === endpoint || url.pathname === rowEndpoint,
    async (route) => {
      if (route.request().method() === "PUT") firstWrites += 1;
      if (route.request().method() === "GET" && firstWrites === 1 && !held) {
        const response = await route.fetch();
        expect(response.ok(), await response.text()).toBe(true);
        held = true;
        await firstGate;
        await route.fulfill({ response });
        return;
      }
      await route.continue();
    },
  );

  let releaseSecond: () => void = () => {};
  const secondGate = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });
  let secondWrites = 0;
  let secondCommitted = () => {};
  const committed = new Promise<void>((resolve) => {
    secondCommitted = resolve;
  });
  let receiptReads = 0;
  try {
    await dialog.getByLabel(/任务名称/).fill("周末电影整理");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => held).toBe(true);

    const firstRow = peer.getByRole("row").filter({
      has: peer.getByText("A Fixture 19", { exact: true }),
    });
    const nextId = await firstRow.getAttribute(
      "data-automation-definition-row",
    );
    if (!nextId) throw new Error("second row identity missing");
    const nextEndpoint = `/api/operations/automation/definitions/${nextId}`;
    await peer.route(
      (url) => url.pathname === nextEndpoint,
      async (route) => {
        if (route.request().method() !== "PUT") {
          await route.continue();
          return;
        }
        secondWrites += 1;
        const response = await route.fetch();
        expect(response.ok(), await response.text()).toBe(true);
        secondCommitted();
        await secondGate;
        await route.fulfill({ response });
      },
    );
    await peer.route("**/publication-intent", async (route) => {
      receiptReads += 1;
      await route.abort("connectionreset");
    });

    await firstRow.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(dialog.getByLabel(/任务名称/)).toHaveValue("A Fixture 19");
    await dialog.getByLabel(/任务名称/).fill("每天整理剧集");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await committed;
    const toast = peer.locator(".mf-automation-success-toast");
    const timeout = "操作超时，请以实际页面为准";
    await expect(toast).toContainText(timeout, { timeout: 10_000 });
    await expect(dialog).toHaveCount(0);
    const readsAtTimeout = receiptReads;

    const completed = peer.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === rowEndpoint &&
        response.request().method() === "GET",
    );
    releaseFirst();
    await completed;
    await peer.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(toast).toContainText(timeout);
    await expect(toast).not.toContainText("周末电影整理");
    expect(receiptReads).toBe(readsAtTimeout);
    const state = await harnessState(peer);
    expect(state.definitions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "周末电影整理" }),
        expect.objectContaining({ name: "每天整理剧集" }),
      ]),
    );
    expect(firstWrites).toBe(1);
    expect(secondWrites).toBe(1);
  } finally {
    releaseFirst();
    releaseSecond();
    await peerContext.close();
  }
});

test("[PATCH-20261215-1] [Task66.3] paged readback recovery verifies the saved row by identity", async ({
  browser,
  page,
}) => {
  const { removableName } = await seedTwoPages(page);
  const source = page.getByRole("row").filter({
    has: page.getByText(removableName, { exact: true }),
  });
  await source.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(page.getByLabel(/任务名称/)).toHaveValue(removableName);

  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await peer.goto(`/operations/automation/lifecycle/${DEFINITION_ID}`);
  await submitSignIn(peer, "admin");
  const dialog = peer.getByRole("dialog", { name: "编辑自动化任务" });
  const rows = peer.locator("[data-automation-definition-row]");
  await expect(rows).toHaveCount(20);
  await expect(dialog.getByLabel(/任务名称/)).toHaveValue(removableName);

  const endpoint = `/api/operations/automation/definitions/${DEFINITION_ID}`;
  const rowEndpoint = `/api/operations/automation/task-definitions/${DEFINITION_ID}`;
  let writes = 0;
  let dropped = 0;
  await peer.route(
    (url) => url.pathname === endpoint || url.pathname === rowEndpoint,
    async (route) => {
      if (route.request().method() === "PUT") writes += 1;
      if (route.request().method() === "GET" && writes === 1 && dropped === 0) {
        dropped += 1;
        await route.abort("connectionreset");
        return;
      }
      await route.continue();
    },
  );

  await dialog.getByLabel(/任务名称/).fill("周末电影整理");
  await dialog.getByLabel("执行间隔").fill("32400");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const toast = peer.locator(".mf-automation-success-toast");
  await expect(toast).toContainText("已保存「周末电影整理」");
  expect(dropped).toBe(1);
  expect(writes).toBe(1);
  await expect(peer.getByText("清单读取失败", { exact: true })).toBeVisible();
  const retry = peer.getByRole("button", {
    name: "重新读取",
    exact: true,
  });
  await expect(retry).toBeVisible();
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(peer.getByText("清单读取失败", { exact: true })).toHaveCount(0);

  const state = await harnessState(peer);
  const saved = state.definitions.find((row) => row.id === DEFINITION_ID);
  expect(saved).toMatchObject({ name: "周末电影整理", intervalSeconds: 32400 });
  await expect(rows).toHaveCount(21);
  await expect(rows.first()).toContainText("Zulu paged removal");
  const updated = peer.getByRole("row").filter({
    has: peer.getByText("周末电影整理", { exact: true }),
  });
  await expect(
    updated.getByRole("cell", { name: "每隔 32400 秒", exact: true }),
  ).toBeVisible();
  await updated.getByRole("button", { name: "编辑", exact: true }).click();
  await expect(dialog.getByLabel(/任务名称/)).toHaveValue("周末电影整理");
  await expect(dialog.getByLabel("执行间隔")).toHaveValue("32400");
  expect(writes).toBe(1);
  await peerContext.close();
});

test("[PATCH-20261215-1] removal readback blocks the workspace and late answers never replay", async ({
  page,
}) => {
  // The whole workspace keeps its old rows while the post-removal read runs:
  // mouse and keyboard activation are dropped, release never replays a queued
  // switch, and an explicit new activation then switches with only one DELETE.
  const { removableName } = await seedTwoPages(page);
  let releaseRead = (): void => {};
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let held = false;
  await page.route(
    "**/api/operations/automation/task-definitions?*",
    async (route) => {
      const request = route.request();
      if (
        held ||
        request.method() !== "GET" ||
        new URL(request.url()).searchParams.has("cursor")
      ) {
        await route.continue();
        return;
      }
      held = true;
      const response = await route.fetch();
      await readGate;
      await route.fulfill({ response });
    },
  );

  let deletes = 0;
  page.on("request", (request) => {
    if (request.method() === "DELETE") deletes += 1;
  });
  const row = page
    .getByRole("row")
    .filter({ has: page.getByText(removableName, { exact: true }) });
  await row.getByRole("button", { name: "移除", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "移除自动化任务" });
  const removed = page.waitForResponse(
    (response) => response.request().method() === "DELETE",
  );
  await dialog.getByRole("button", { name: "确认移除" }).click();
  expect((await removed).status()).toBe(200);
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已移除",
  );

  const recordsTab = page.getByRole("button", {
    name: "执行记录",
    exact: true,
  });
  await recordsTab.click();
  await expect(page).not.toHaveURL(/tab=records/);
  await expect(
    page.getByRole("region", { name: "自动化执行记录", exact: true }),
  ).toHaveCount(0);
  await recordsTab.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await expect(page).not.toHaveURL(/tab=records/);
  expect(new URL(page.url()).searchParams.get("tab")).not.toBe("records");

  releaseRead();
  await expect(
    page.getByRole("row").filter({ hasText: removableName }),
  ).toHaveCount(0);
  await page.waitForTimeout(150);
  await expect(page).not.toHaveURL(/tab=records/);
  expect(new URL(page.url()).searchParams.get("tab")).not.toBe("records");
  expect(deletes).toBe(1);

  await recordsTab.click();
  await expect(page).toHaveURL(/tab=records/);
  await expect(
    page.getByRole("region", { name: "自动化执行记录", exact: true }),
  ).toBeVisible();
  expect(new URL(page.url()).searchParams.get("tab")).toBe("records");
  expect(deletes).toBe(1);
  await page.unrouteAll({ behavior: "wait" });
});

test("[PATCH-20261215-1] an allowed departure is not pulled back by a late removal read", async ({
  page,
}) => {
  const { removableName } = await seedTwoPages(page);
  let releaseRead = (): void => {};
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let held = false;
  await page.route(
    "**/api/operations/automation/task-definitions?*",
    async (route) => {
      const request = route.request();
      if (
        held ||
        request.method() !== "GET" ||
        new URL(request.url()).searchParams.has("cursor")
      ) {
        await route.continue();
        return;
      }
      held = true;
      const response = await route.fetch();
      await readGate;
      await route.fulfill({ response });
    },
  );
  let deletes = 0;
  page.on("request", (request) => {
    if (request.method() === "DELETE") deletes += 1;
  });
  const row = page
    .getByRole("row")
    .filter({ has: page.getByText(removableName, { exact: true }) });
  await row.getByRole("button", { name: "移除", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "移除自动化任务" });
  const removed = page.waitForResponse(
    (response) => response.request().method() === "DELETE",
  );
  await dialog.getByRole("button", { name: "确认移除" }).click();
  expect((await removed).status()).toBe(200);
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已移除",
  );

  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  await expect(page).toHaveURL(/\/operations$/);
  releaseRead();
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/\/operations$/);
  await expect(
    page.getByRole("region", { name: "自动化执行记录", exact: true }),
  ).toHaveCount(0);
  expect(deletes).toBe(1);
  await page.unrouteAll({ behavior: "wait" });
});

test("[PATCH-20261215-1] settings return restores the task list range and rereads from the first batch", async ({
  page,
}) => {
  await seedTwoPages(page);
  const rows = page.locator("[data-automation-definition-row]");
  await expect(rows).toHaveCount(21);
  const visibleAnchor = async () => numbers(page);
  await expect
    .poll(async () => (await visibleAnchor()).count)
    .toBeGreaterThan(0);
  const beforeAnchor = await visibleAnchor();
  const taskRequests: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      request.method() === "GET" &&
      url.pathname === "/api/operations/automation/task-definitions"
    ) {
      taskRequests.push(url);
    }
  });
  await page.getByRole("link", { name: "Configuration" }).first().click();
  await expect(
    page.getByRole("heading", { name: "系统设置", exact: true }),
  ).toBeVisible();
  await page.waitForTimeout(100);
  await page.goBack();
  await expect(rows).toHaveCount(21);
  await expect.poll(() => taskRequests.length).toBeGreaterThanOrEqual(2);
  expect(taskRequests[0]?.searchParams.has("cursor")).toBe(false);
  expect(taskRequests[1]?.searchParams.has("cursor")).toBe(true);
  await expect(rows).toHaveCount(21);
  expect(await rows.first().isVisible()).toBe(true);
  await expect
    .poll(async () => {
      const after = await visibleAnchor();
      return (
        after.id === beforeAnchor.id &&
        Math.abs(after.top - beforeAnchor.top) <= 2
      );
    })
    .toBe(true);
});

async function numbers(page: Page): Promise<{
  readonly count: number;
  readonly id: string;
  readonly top: number;
}> {
  return page.evaluate(() => {
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>(
        "[data-automation-definition-row]",
      ),
    );
    const visible = rows.find((row) => row.getBoundingClientRect().bottom > 0);
    const rect = visible?.getBoundingClientRect();
    return {
      count: rows.length,
      id: visible?.dataset.automationDefinitionRow ?? "",
      top: Math.round(rect?.top ?? 0),
    };
  });
}

test("[PATCH-20261215-1] the removal return lands on a rendered list control", async ({
  page,
}) => {
  // P1 (fix loop 7) regression on the real backend: the row button that opened
  // the removal card is gone with the row, so the card's exit cannot be the
  // return. Without a real list read the page keeps no focus at all; the
  // operator continues from the control the refreshed list renders.
  const { removableName } = await seedTwoPages(page);
  let deletes = 0;
  page.on("request", (request) => {
    if (request.method() === "DELETE") deletes += 1;
  });
  const row = page
    .getByRole("row")
    .filter({ has: page.getByText(removableName, { exact: true }) });
  await row.getByRole("button", { name: "移除", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "移除自动化任务" });
  let release!: () => void;
  const holdReceipt = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/api/operations/automation/definitions/*",
    async (route) => {
      if (route.request().method() !== "DELETE") return route.continue();
      const response = await route.fetch();
      await holdReceipt;
      await route.fulfill({ response });
    },
  );
  await observeAutomationHandoff(page);
  const removed = page.waitForResponse(
    (response) => response.request().method() === "DELETE",
  );
  const confirm = dialog.getByRole("button", { name: "确认移除" });
  try {
    await confirm.click();
    await expect(confirm).toBeDisabled();
    await expect(
      dialog.getByText(removableName, { exact: true }),
    ).toBeVisible();
    await expect(dialog.getByText("移除结果待核对")).toHaveCount(0);
  } finally {
    release();
  }
  expect((await removed).status()).toBe(200);
  await expect(page.getByText(/已移除/)).toBeVisible();
  await expectAutomationHandoff(page, { tableAlreadyPresent: true });

  // The list really re-read and returned to a page it can serve, and focus
  // continues on a row action that page renders.
  const region = page.getByRole("region", { name: "自动化任务列表" });
  await expect(region.getByText("A Fixture 0", { exact: true })).toBeVisible();
  await expect(
    region.locator("[data-automation-remove-entry]:focus"),
  ).toHaveCount(1);
  expect(deletes).toBe(1);
});

test("[PATCH-20261215-1] [Task66.4] removal cancels without a DELETE and paints only its button on success", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await connectOn(page, "/operations/automation");
  const row = page
    .getByRole("row")
    .filter({ has: page.getByText("Harness automation", { exact: true }) });
  let deletes = 0;
  page.on("request", (request) => {
    if (request.method() === "DELETE") deletes += 1;
  });
  await row.getByRole("button", { name: "移除", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "移除自动化任务" });
  await expect(
    dialog.getByText("Harness automation", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByText(
      "移除后停止后续定时运行；已完成文件操作、执行记录与审计保留。",
    ),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "关闭移除确认", exact: true }),
  ).toBeFocused();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(deletes).toBe(0);

  let releaseDelete!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseDelete = resolve;
  });
  await page.route(
    "**/api/operations/automation/definitions/*",
    async (route) => {
      if (route.request().method() !== "DELETE") return route.continue();
      await gate;
      await route.continue();
    },
  );
  await row.getByRole("button", { name: "移除", exact: true }).click();
  const reopened = page.getByRole("alertdialog", {
    name: "移除自动化任务",
  });
  const box = await reopened.evaluate((element) => ({
    width: (element as HTMLElement).offsetWidth,
    height: (element as HTMLElement).offsetHeight,
  }));
  expect(box).toEqual({ width: 424, height: 194 });
  await expect(reopened.getByRole("button", { name: "确认移除" })).toHaveClass(
    /mf-button-danger/,
  );
  const removed = page.waitForResponse(
    (response) => response.request().method() === "DELETE",
  );
  await reopened.getByRole("button", { name: "确认移除" }).click();
  await expect(
    reopened.getByRole("button", { name: "正在移除", exact: true }),
  ).toHaveAttribute("aria-busy", "true");
  const steady = await reopened.evaluate((element) => ({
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
  releaseDelete();
  expect((await removed).status()).toBe(200);
  expect(
    await Promise.race([
      listRead.then(() => true),
      page.waitForTimeout(1_000).then(() => false),
    ]),
  ).toBe(true);
  await expect(reopened).toBeVisible();
  await expect(page.getByText("已移除「Harness automation」。")).toBeVisible();
  await expect(page.locator(".mf-automation-success-toast")).toHaveCSS(
    "animation-delay",
    "0.16s",
  );
  await expect(
    page.locator(".mf-automation-success-toast .mf-automation-success-close"),
  ).toHaveCount(0);
  await expect(reopened).toHaveCount(0);
  await expect(row).toHaveCount(0);
  expect(deletes).toBe(1);
  await page.unrouteAll({ behavior: "wait" });
});

test("[PATCH-20261215-1] [Task66.4] a second tab's direct removal reply reports the object already removed", async ({
  browser,
  page,
}) => {
  await publishNewDefinition(page);
  await connectOn(page, "/operations/automation");
  const row = page
    .getByRole("row")
    .filter({ has: page.getByText("Harness automation", { exact: true }) });
  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await connectOn(peer, "/operations/automation");
  const peerRow = peer
    .getByRole("row")
    .filter({ has: peer.getByText("Harness automation", { exact: true }) });
  const before = await harnessState(page);
  const isDelete = (request: { method(): string; url(): string }) =>
    request.method() === "DELETE" &&
    new URL(request.url()).pathname.startsWith(
      "/api/operations/automation/definitions/",
    );
  let firstDeletes = 0;
  let peerDeletes = 0;
  page.on("request", (request) => {
    if (isDelete(request)) firstDeletes += 1;
  });
  peer.on("request", (request) => {
    if (isDelete(request)) peerDeletes += 1;
  });

  await row.getByRole("button", { name: "移除", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "移除自动化任务" });
  await expect(dialog.getByRole("button", { name: "确认移除" })).toBeEnabled();
  await peerRow.getByRole("button", { name: "移除", exact: true }).click();
  const peerDialog = peer.getByRole("alertdialog", {
    name: "移除自动化任务",
  });
  await expect(
    peerDialog.getByRole("button", { name: "确认移除" }),
  ).toBeEnabled();

  await dialog.getByRole("button", { name: "确认移除" }).click();
  await expect(page.getByText("已移除「Harness automation」。")).toBeVisible();

  const refused = peer.waitForResponse(
    (response) => response.request().method() === "DELETE",
  );
  const peerListRead = peer.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      request.url().includes("/task-definitions?") &&
      request.url().includes("sort=id"),
  );
  await peerDialog.getByRole("button", { name: "确认移除" }).click();
  expect((await refused).status()).toBe(404);
  expect(
    await Promise.race([
      peerListRead.then(() => true),
      peer.waitForTimeout(1_000).then(() => false),
    ]),
  ).toBe(true);
  await expect(
    peer.getByText("未移除：对象已被其他操作移除。请刷新清单后重新选择。"),
  ).toBeVisible();
  await expect(peerDialog).toHaveCount(0);
  await expect(peerRow).toHaveCount(0);
  await expect(
    peer.getByRole("button", { name: "新建自动化任务", exact: true }),
  ).toBeFocused();
  expect(firstDeletes).toBe(1);
  expect(peerDeletes).toBe(1);
  const after = await harnessState(page);
  expect(after.definitions).toHaveLength(0);
  expect(after.activeRevisionId).not.toBe(before.activeRevisionId);
  await peerContext.close();
});

test("[PATCH-20261215-1] [Task66.4] a stale removal card reads the updated inventory on conflict", async ({
  browser,
  page,
}) => {
  await publishNewDefinition(page);
  await connectOn(page, "/operations/automation");
  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  await connectOn(peer, "/operations/automation");
  const peerRow = peer
    .getByRole("row")
    .filter({ has: peer.getByText("Harness automation", { exact: true }) });
  await peerRow.getByRole("button", { name: "移除", exact: true }).click();
  const peerDialog = peer.getByRole("alertdialog", {
    name: "移除自动化任务",
  });
  await expect(
    peerDialog.getByRole("button", { name: "确认移除" }),
  ).toBeEnabled();

  await saveIntervalHours(page, DEFINITION_ID, 9);
  const refused = peer.waitForResponse(
    (response) => response.request().method() === "DELETE",
  );
  const peerListRead = peer.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      request.url().includes("/task-definitions?") &&
      request.url().includes("sort=id"),
  );
  await peerDialog.getByRole("button", { name: "确认移除" }).click();
  expect((await refused).status()).toBe(409);
  expect(
    await Promise.race([
      peerListRead.then(() => true),
      peer.waitForTimeout(1_000).then(() => false),
    ]),
  ).toBe(true);
  await expect(
    peer.getByText("未移除：配置已更新。请刷新清单后重新确认。"),
  ).toBeVisible();
  await expect(peerDialog).toHaveCount(0);
  await expect(
    peerRow.getByRole("cell", { name: "每隔 32400 秒", exact: true }),
  ).toBeVisible();
  await expect(
    peerRow.getByRole("button", { name: "移除", exact: true }),
  ).toBeFocused();
  const after = await harnessState(page);
  expect(after.definitions).toHaveLength(1);
  await peerContext.close();
});

test("[Task66.4] both confirmation cards keep their footer geometry at contract viewports", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await connectOn(page, "/operations/automation");
  const viewports = [
    { width: 1536, height: 1024 },
    { width: 390, height: 520 },
    { width: 1482, height: 460 },
  ] as const;
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    const row = page
      .getByRole("row")
      .filter({ has: page.getByText("Harness automation", { exact: true }) });
    await row.getByRole("button", { name: "移除", exact: true }).click();
    const removal = page.getByRole("alertdialog", {
      name: "移除自动化任务",
    });
    const removalBox = await removal.evaluate((element) => ({
      width: (element as HTMLElement).offsetWidth,
      height: (element as HTMLElement).offsetHeight,
    }));
    expect(removalBox.height).toBe(194);
    expect(removalBox.width).toBe(
      Math.min(424, viewport.width - (viewport.width <= 420 ? 8 : 48)),
    );
    const removeConfirm = removal.getByRole("button", { name: "确认移除" });
    await expect(removeConfirm).toHaveClass(/mf-button-danger/);
    expect(
      await removeConfirm.evaluate(
        (element) => (element as HTMLElement).offsetWidth,
      ),
    ).toBeGreaterThanOrEqual(114);
    await removal.getByRole("button", { name: "取消", exact: true }).click();
    await expect(removal).toHaveCount(0);

    await row.getByRole("button", { name: "运行一次", exact: true }).click();
    const runOnce = page.getByRole("dialog", { name: "确认运行一次" });
    const runBox = await runOnce.evaluate((element) => ({
      width: (element as HTMLElement).offsetWidth,
      height: (element as HTMLElement).offsetHeight,
    }));
    expect(runBox.width).toBe(viewport.width <= 420 ? viewport.width - 8 : 520);
    const runConfirm = runOnce.getByRole("button", { name: "确认运行" });
    const runButton = runOnce.locator(".mf-automation-run-once-submit");
    const runCancel = runOnce.getByRole("button", {
      name: "取消",
      exact: true,
    });
    const measure = (locator: typeof runButton) =>
      locator.evaluate((element) => {
        const button = element as HTMLElement;
        return {
          width: button.offsetWidth,
          height: button.offsetHeight,
          cancelLeft: button.parentElement?.querySelector<HTMLElement>(
            ".mf-button-secondary",
          )?.offsetLeft,
        };
      });
    if (viewport.width > 420) {
      expect(
        await runConfirm.evaluate(
          (element) => (element as HTMLElement).offsetWidth,
        ),
      ).toBeGreaterThanOrEqual(114);
      await runCancel.click();
      await expect(runOnce).toHaveCount(0);
    } else {
      const idle = await measure(runButton);
      expect(idle.width).toBe(83);
      expect(idle.height).toBe(39);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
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
      const admission = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().endsWith("/run-once") &&
          response.status() === 202,
      );
      await runConfirm.click();
      await expect(runButton).toHaveAttribute("aria-label", "正在提交");
      const waiting = await measure(runButton);
      expect(waiting.width).toBe(83);
      expect(waiting.height).toBe(39);
      expect(waiting.cancelLeft).toBe(idle.cancelLeft);
      releasePost();
      await admission;
      await expect(
        page.locator(".mf-automation-success-toast").getByRole("status"),
      ).toHaveText("已受理");
      await expect(runOnce).toHaveCount(0);
      await page.unroute("**/api/operations/automation/definitions/*/run-once");
    }
  }
});

test("[Task66.4] a lost removal receipt closes by the deadline and refresh reads only the current list", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await connectOn(page, "/operations/automation");
  const row = page
    .getByRole("row")
    .filter({ has: page.getByText("Harness automation", { exact: true }) });
  const api = recordApiCalls(page);
  const intentPath =
    "**/api/operations/automation/definitions/*/removal-intent?*";
  await page.route(intentPath, (route) => route.abort());
  let releaseDelete!: () => void;
  const deleteGate = new Promise<void>((resolve) => {
    releaseDelete = resolve;
  });
  await page.route(
    "**/api/operations/automation/definitions/*",
    async (route) => {
      if (route.request().method() !== "DELETE") return route.continue();
      const response = await route.fetch();
      await deleteGate;
      await route.fulfill({ response });
    },
  );
  await row.getByRole("button", { name: "移除", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("button", { name: "确认移除" }).click();
  await expect(
    dialog.getByRole("button", { name: "正在移除", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("操作超时，请以实际页面为准")).toBeVisible({
    timeout: 10_000,
  });
  await expect(dialog).toHaveCount(0);
  await expect(row).toBeVisible();
  const listReadsAtTimeout = api.filter(
    (call) =>
      call.method === "GET" &&
      call.path.endsWith("/api/operations/automation/task-definitions"),
  ).length;
  const lateRemoval = page.waitForResponse(
    (response) => response.request().method() === "DELETE",
  );
  releaseDelete();
  expect((await lateRemoval).status()).toBe(200);
  await page.waitForTimeout(500);
  expect(
    api.filter(
      (call) =>
        call.method === "GET" &&
        call.path.endsWith("/api/operations/automation/task-definitions"),
    ).length,
  ).toBe(listReadsAtTimeout);
  await expect(page.getByText("操作超时，请以实际页面为准")).toBeVisible();
  expect(api.filter((call) => call.method === "DELETE")).toHaveLength(1);

  await page.unroute(intentPath);
  let intentReads = 0;
  page.on("request", (request) => {
    if (request.url().includes("/removal-intent?")) intentReads += 1;
  });
  await page.reload();
  await expect(page.getByText("还没有自动化任务")).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(page.getByText(/已核对：已移除/)).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(intentReads).toBe(0);
  expect(api.filter((call) => call.method === "DELETE")).toHaveLength(1);
  expect((await harnessState(page)).definitions).toHaveLength(0);

  // The current list really is the removed population, also after the two
  // workspace tabs have been visited.
  await page.getByRole("button", { name: "执行记录", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "自动化执行记录", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "任务列表", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "自动化任务列表", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("还没有自动化任务")).toBeVisible();
  await expect(row).toHaveCount(0);
});

test("[PATCH-20261215-1] [Task66.1] a confirmed edit survives a failed list re-read and is verified on retry", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await connectOn(page, "/operations/automation");
  const row = page.getByRole("row").filter({ hasText: "Harness automation" });
  await row.getByRole("button", { name: "编辑", exact: true }).click();
  await page.getByLabel("执行间隔").fill("32400");
  const rowBox = await row.boundingBox();
  let failList = 1;
  const listPath =
    "**/api/operations/automation/task-definitions?sort=id&limit=20";
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT") writes.push(request.url());
  });
  await page.route(listPath, async (route) => {
    if (failList > 0) {
      failList -= 1;
      await route.fulfill({
        status: 503,
        json: { error: { code: "service_unavailable" } },
      });
      return;
    }
    await route.continue();
  });
  try {
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.locator(".mf-automation-success-toast").getByText(/已保存/),
    ).toBeVisible();
    await expect(page.getByText("清单读取失败", { exact: true })).toBeVisible();
    const retained = page
      .getByRole("row")
      .filter({ hasText: "Harness automation" });
    await expect(retained).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "自动化统计" }),
    ).toBeVisible();
    expect(rowBox).not.toBeNull();

    await expect(
      page
        .getByRole("row")
        .filter({ hasText: "Harness automation" })
        .getByRole("cell", { name: "每隔 32400 秒", exact: true }),
    ).toBeVisible({ timeout: 5_000 });
    await expect(page.getByText("清单读取失败", { exact: true })).toHaveCount(
      0,
    );
    await expect(
      page
        .getByRole("row")
        .filter({ hasText: "Harness automation" })
        .getByRole("button", { name: "编辑", exact: true }),
    ).toBeFocused();
    expect(writes).toHaveLength(1);
  } finally {
    await page.unroute(listPath);
  }
});

test("[PATCH-20261215-1] [Task66.1] automation entries keep one compact card and only reopen after a successful read", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await connectOn(page, "/operations/automation");
  await page.clock.install();
  const row = page
    .getByRole("row")
    .filter({ has: page.getByText("Harness automation", { exact: true }) });
  const api = recordApiCalls(page);
  await expect(
    row.getByRole("button", { name: "复制", exact: true }),
  ).toBeVisible();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  for (const { entry, title, closeLabel, path, role } of [
    {
      entry: page.getByRole("button", { name: "新建自动化任务", exact: true }),
      title: "新建自动化任务",
      closeLabel: "关闭新建自动化任务",
      path: "**/api/operations/automation/definitions",
      role: "dialog",
    },
    {
      entry: row.getByRole("button", { name: "编辑", exact: true }),
      title: "编辑自动化任务",
      closeLabel: "关闭编辑自动化任务",
      path: `**/api/operations/automation/definitions/${DEFINITION_ID}`,
      role: "dialog",
    },
    {
      entry: row.getByRole("button", { name: "复制", exact: true }),
      title: "复制自动化任务",
      closeLabel: "关闭复制自动化任务",
      path: "**/definitions/*/copy-candidate",
      role: "dialog",
    },
    {
      entry: row.getByRole("button", { name: "运行一次", exact: true }),
      title: "确认运行一次",
      closeLabel: "关闭运行确认",
      path: "**/operations/automation/definitions",
      role: "dialog",
    },
    {
      entry: row.getByRole("button", { name: "移除", exact: true }),
      title: "移除自动化任务",
      closeLabel: "关闭移除确认",
      path: "**/definitions/*/removal-impact",
      role: "alertdialog",
    },
  ] as const) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(path, async (route) => {
      await gate;
      await route.fulfill({
        status: 503,
        json: { error: { code: "configuration_unavailable" } },
      });
    });
    try {
      const requested = page.waitForRequest(path);
      await entry.click();
      await requested;
      await expect(page.getByText("加载中", { exact: true })).toHaveCount(0);
      const box = await entry.boundingBox();
      await page.clock.fastForward(600);
      const compact = page.getByRole("dialog", {
        name: title,
        exact: true,
      });
      await expect(compact.getByText("加载中", { exact: true })).toBeVisible();
      await expect(
        compact.getByRole("button", { name: closeLabel, exact: true }),
      ).toBeFocused();
      expect(await entry.boundingBox()).toEqual(box);
      await expect(
        page.locator(".mf-automation-create-background"),
      ).toHaveAttribute("inert");
    } finally {
      release();
    }
    await page.clock.fastForward(2_100);
    const failed = page.getByRole("dialog", { name: "读取失败" });
    await expect(failed.getByText("加载失败")).toBeVisible();
    await expect(
      failed.getByRole("button", { name: "关闭", exact: true }),
    ).toBeVisible();
    await failed.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(failed).toHaveCount(0);
    await expect(page).toHaveURL(/\/operations\/automation$/);
    await expect(entry).toBeFocused();
    await page.unroute(path);

    await entry.click();
    const card = page.getByRole(role, { name: title });
    await expect(card).toBeVisible();
    if (title === "确认运行一次") {
      await expect(
        card.getByRole("button", { name: "取消", exact: true }),
      ).toBeFocused();
    } else {
      await expect(
        card.getByRole("button", { name: closeLabel, exact: true }),
      ).toBeFocused();
    }
    await card.getByRole("button", { name: "取消", exact: true }).click();
    await expect(card).toHaveCount(0);
  }
  expect(pageErrors).toEqual([]);
  expect(
    api.filter(
      (call) =>
        call.method !== "GET" && !call.path.endsWith("/schedule-preview"),
    ),
  ).toHaveLength(0);
});

interface HandoffFrame {
  readonly width: number;
  readonly height: number;
  readonly headerHeight: number;
  readonly headerOpacity: number;
  readonly spinY: number | null;
  readonly surfaces: number;
  readonly focused: string;
}

async function installHandoffSampler(page: Page): Promise<void> {
  await page.evaluate(() => {
    const frames: HandoffFrame[] = [];
    const started = performance.now();
    const tick = () => {
      const card = document.querySelector<HTMLElement>(
        ".mf-automation-create-dialog",
      );
      const header = card?.querySelector<HTMLElement>(
        ".mf-automation-create-header",
      );
      const spinner = document.querySelector<HTMLElement>(
        ".mf-card-opening-spinner",
      );
      if (card && header) {
        const cardRect = card.getBoundingClientRect();
        const spinnerRect = spinner?.getBoundingClientRect();
        frames.push({
          width: Math.round(cardRect.width),
          height: Math.round(cardRect.height),
          headerHeight: Math.round(header.getBoundingClientRect().height),
          headerOpacity: Number(
            getComputedStyle(header.firstElementChild!).opacity,
          ),
          spinY: spinnerRect
            ? Math.round(spinnerRect.top - cardRect.top)
            : null,
          surfaces: document.querySelectorAll(".mf-card-opening-surface")
            .length,
          focused: (document.activeElement as HTMLElement | null)?.id ?? "",
        });
      }
      if (performance.now() - started < 3_000) {
        window.requestAnimationFrame(tick);
      }
    };
    window.requestAnimationFrame(tick);
    (window as unknown as { __handoffFrames: HandoffFrame[] }).__handoffFrames =
      frames;
  });
}

async function readHandoffFrames(page: Page): Promise<HandoffFrame[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __handoffFrames: HandoffFrame[] })
        .__handoffFrames,
  );
}

test("[PATCH-20261215-1] [Task66.1] slow create, edit and copy hand the settled card to the task name", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await connectOn(page, "/operations/automation");
  const row = page
    .getByRole("row")
    .filter({ has: page.getByText("Harness automation", { exact: true }) });
  const routes = [
    {
      entry: page.getByRole("button", { name: "新建自动化任务", exact: true }),
      title: "新建自动化任务",
      path: "**/api/operations/automation/definitions",
    },
    {
      entry: row.getByRole("button", { name: "编辑", exact: true }),
      title: "编辑自动化任务",
      path: `**/api/operations/automation/definitions/${DEFINITION_ID}`,
    },
    {
      entry: row.getByRole("button", { name: "复制", exact: true }),
      title: "复制自动化任务",
      path: "**/definitions/*/copy-candidate",
    },
  ] as const;
  for (const motion of ["no-preference", "reduce"] as const) {
    await page.emulateMedia({ reducedMotion: motion });
    for (const target of routes) {
      await page.route(target.path, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        await new Promise((resolve) => setTimeout(resolve, 700));
        await route.continue();
      });
      try {
        await target.entry.click();
        const compact = page.getByRole("dialog", {
          name: target.title,
          exact: true,
        });
        await expect(
          compact.getByText("加载中", { exact: true }),
        ).toBeVisible();
        await installHandoffSampler(page);
        const name = page.getByLabel(/任务名称/);
        await expect(name).toBeVisible();
        await expect(
          compact.getByRole("button", {
            name: `关闭${target.title}`,
            exact: true,
          }),
        ).toBeFocused();
        await page.waitForTimeout(400);
        const frames = (await readHandoffFrames(page)).filter(
          (frame) => frame.width > 0,
        );
        expect(frames.length).toBeGreaterThan(0);
        expect(Math.max(...frames.map((frame) => frame.surfaces))).toBe(1);
        const spins = frames
          .map((frame) => frame.spinY)
          .filter((value): value is number => value !== null);
        expect(spins.length).toBeGreaterThan(0);
        expect(Math.min(...spins)).toBeGreaterThanOrEqual(55);
        expect(Math.max(...spins)).toBeLessThanOrEqual(90);
        if (motion === "no-preference") {
          expect(
            frames.some(
              (frame) => frame.headerOpacity > 0 && frame.headerOpacity < 1,
            ),
          ).toBe(true);
          expect(frames.at(-1)?.headerOpacity).toBe(1);
        }
        await page.getByRole("button", { name: "取消", exact: true }).click();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(target.entry).toBeFocused();
      } finally {
        await page.unroute(target.path);
      }
    }
  }
});

test("[Task66.1] a definite copy read failure hands off before the deadline while its peer still reads", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await connectOn(page, "/operations/automation");
  const row = page
    .getByRole("row")
    .filter({ has: page.getByText("Harness automation", { exact: true }) });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/api/operations/automation/definitions",
    async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      await held;
      await route.continue();
    },
  );
  await page.route("**/definitions/*/copy-candidate", async (route) => {
    // Let the shared compact card paint before the definite failure arrives;
    // the peer authority read stays unanswered past the same point.
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.fulfill({
      status: 503,
      json: { error: { code: "configuration_unavailable" } },
    });
  });
  try {
    await row.getByRole("button", { name: "复制", exact: true }).click();
    const compact = page.getByRole("dialog", {
      name: "复制自动化任务",
      exact: true,
    });
    await expect(compact.getByText("加载中", { exact: true })).toBeVisible();
    const failure = page.getByRole("dialog", { name: "读取失败", exact: true });
    await expect(failure.getByText("加载失败")).toBeVisible();
    await expect(failure.getByText("加载超时")).toHaveCount(0);
    await failure.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(failure).toHaveCount(0);
    await expect(
      row.getByRole("button", { name: "复制", exact: true }),
    ).toBeFocused();
  } finally {
    release();
  }
  await page.unroute("**/api/operations/automation/definitions");
  await page.unroute("**/definitions/*/copy-candidate");

  // The same entry opens again from the row after the failed read.
  await row.getByRole("button", { name: "复制", exact: true }).click();
  const reopened = page.getByRole("dialog", {
    name: "复制自动化任务",
    exact: true,
  });
  await expect(reopened).toBeVisible();
  await reopened.getByRole("button", { name: "取消", exact: true }).click();
  await expect(reopened).toHaveCount(0);
});

test("[PATCH-20261215-1] [Task66.1] slow row editing keeps one compact card, times out and never opens on a late reply", async ({
  page,
}) => {
  await publishNewDefinition(page);
  await connectOn(page, "/operations/automation");
  await page.clock.install();
  const edit = page
    .getByRole("row")
    .filter({ has: page.getByText("Harness automation", { exact: true }) })
    .getByRole("button", { name: "编辑", exact: true });
  const anyDialog = page.getByRole("dialog");
  const compact = page.getByRole("dialog", {
    name: "编辑自动化任务",
    exact: true,
  });
  const failure = page.getByRole("dialog", { name: "读取失败", exact: true });
  const target = `**/api/operations/automation/definitions/${DEFINITION_ID}`;
  const requests = recordApiCalls(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let lateReply!: () => void;
  const finished = new Promise<void>((resolve) => {
    lateReply = resolve;
  });
  await page.route(
    target,
    async (route) => {
      const response = await route.fetch();
      await held;
      // The deadline aborts the browser request. The server can still have
      // finished the read, but its late result must not open an editor.
      await route.fulfill({ response }).catch(() => {});
      lateReply();
    },
    { times: 1 },
  );
  try {
    const started = page.waitForRequest(target);
    await edit.click();
    await started;
    await edit.click();
    await page.clock.fastForward(400);
    await expect(page.getByText("加载中", { exact: true })).toHaveCount(0);
    await page.clock.fastForward(200);
    await expect(compact.getByText("加载中", { exact: true })).toBeVisible();
    await page.clock.fastForward(3_000);
    await expect(compact.getByText("加载中", { exact: true })).toBeVisible();
    expect(
      requests.filter((call) =>
        call.path.endsWith(`/definitions/${DEFINITION_ID}`),
      ),
    ).toHaveLength(1);
    await page.clock.fastForward(5_000);
    await expect(failure.getByText("加载超时")).toBeVisible();
    release();
    await finished;
    await expect(failure.getByText("加载超时")).toBeVisible();
    await failure.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(anyDialog).toHaveCount(0);
  } finally {
    release();
  }

  // A genuinely slow successful read still opens the complete form.
  let allowSuccess!: () => void;
  const successGate = new Promise<void>((resolve) => {
    allowSuccess = resolve;
  });
  await page.route(
    target,
    async (route) => {
      await successGate;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    const started = page.waitForRequest(target);
    await edit.click();
    await started;
    await page.clock.fastForward(3_000);
    await expect(compact.getByText("加载中", { exact: true })).toBeVisible();
  } finally {
    allowSuccess();
  }
  await expect(page.getByLabel(/任务名称/)).toHaveValue("Harness automation");
  await expect(
    page.getByRole("dialog", { name: "编辑自动化任务" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(anyDialog).toHaveCount(0);

  // Navigating within the workspace cancels the old entry as well.
  let releaseAbandoned!: () => void;
  const abandoned = new Promise<void>((resolve) => {
    releaseAbandoned = resolve;
  });
  await page.route(target, () => abandoned, { times: 1 });
  try {
    const started = page.waitForRequest(target);
    await edit.click();
    await started;
    await page.clock.fastForward(600);
    await expect(compact.getByText("加载中", { exact: true })).toBeVisible();
    // An idle browser Back discards the opening and returns to the previous
    // page; Forward returns to the list without reopening the card or reading
    // its form again.
    await page.goBack();
    await expect(page).toHaveURL(/\/explore$/);
    await expect(anyDialog).toHaveCount(0);
    await page.clock.fastForward(8_000);
    await expect(anyDialog).toHaveCount(0);
  } finally {
    releaseAbandoned();
  }
});

test("token admitted work and enabled plans survive revocation from Settings", async ({
  page,
}) => {
  await page.request.post("/__harness__/restore-source-media");
  await connectOn(page, "/configuration?panel=tokens");
  const panel = page.getByRole("region", { name: "API 令牌" });
  await panel.getByLabel("令牌名称").fill("automation-script");
  await panel.getByLabel("权限").selectOption("admin");
  await expect(panel.getByLabel("权限")).toHaveAccessibleDescription(
    "可修改业务配置、确认并执行文件操作、启用定时计划和运行一次。",
  );
  await panel.getByRole("button", { name: "签发令牌" }).click();
  const plaintext = (await panel.getByLabel("新令牌明文").innerText()).trim();
  const headers = { Authorization: `Bearer ${plaintext}` };
  await panel.getByRole("button", { name: "我已保存" }).click();

  const status = await page.request.get("/api/configuration/status", {
    headers,
  });
  expect(status.status()).toBe(200);
  const { active } = (await status.json()) as {
    active: {
      revisionId: string;
      revisionSequence?: number;
      version: number;
      digest: string;
    };
  };
  const definitionId = "browser-token-automation";
  const name = "Token automation";
  const definitionPath = `/api/operations/automation/task-definitions/${definitionId}`;
  const created = await page.request.post(
    "/api/operations/automation/definitions",
    {
      headers,
      data: {
        expectedRevisionId: active.revisionId,
        expectedVersion: active.revisionSequence ?? active.version,
        expectedDigest: active.digest,
        object: {
          id: definitionId,
          name,
          mode: "automatic-organization",
          resourceLibraryId: "source",
          sourceScope: "电影",
          intervalSeconds: 3600,
          itemLimit: 5,
        },
        enabled: true,
      },
    },
  );
  expect(created.status()).toBe(200);
  expect((await harnessState(page, definitionId)).occurrenceTotal).toBe(0);
  const schedulerPath = `/__harness__/run-automation-scheduler-tick?definitionId=${definitionId}`;
  const scheduled = await page.request.post(schedulerPath);
  expect(await scheduled.json()).toMatchObject({
    emitted: [definitionId],
    occurrenceTotal: 1,
  });
  const once = await page.request.post(`${definitionPath}/run-once`, {
    headers,
    data: { admissionRequestId: globalThis.crypto.randomUUID() },
  });
  expect(once.status()).toBe(202);
  const { taskId } = (await once.json()) as { taskId: string };
  const detail = await page.request.get(definitionPath);
  const { definition } = (await detail.json()) as {
    definition: { nextRunAt: string | null };
  };
  expect(definition.nextRunAt).not.toBeNull();

  await panel
    .getByRole("button", { name: "吊销令牌 automation-script" })
    .click();
  const revoke = page.getByRole("alertdialog", { name: "吊销 API 令牌" });
  await expect(
    revoke.getByText(/已受理任务保留原授权，已启用计划保持启用/),
  ).toBeVisible();
  await revoke
    .getByRole("button", { name: "确认吊销 automation-script" })
    .click();
  await expect(
    panel.getByText("已吊销 automation-script", { exact: true }),
  ).toBeVisible();
  await expect(
    panel
      .getByRole("row", { name: /automation-script/ })
      .getByLabel("令牌状态 已吊销"),
  ).toBeVisible();
  expect((await page.request.get(definitionPath, { headers })).status()).toBe(
    401,
  );

  await page.goto("/operations/automation");
  const row = page
    .getByRole("row")
    .filter({ has: page.getByText(name, { exact: true }) });
  await expect(
    row.getByRole("cell", { name: "启用", exact: true }),
  ).toBeVisible();
  const observed = await page.request.get(definitionPath);
  expect((await observed.json()).definition.nextRunAt).toBe(
    definition.nextRunAt,
  );

  const worked = await page.request.post(
    `/__harness__/run-automation-run-once-worker?discoveryId=${taskId}`,
  );
  const result = (await worked.json()) as {
    taskId: string;
    status: string;
    successItemIds: string[];
  };
  expect(result.taskId).toBe(taskId);
  expect(result.status).toBe("completed");
  expect(result.successItemIds.length).toBeGreaterThan(0);

  await page.goto("/operations/automation?tab=records");
  const records = page.getByRole("region", {
    name: "自动化执行记录",
    exact: true,
  });
  await expect(
    records
      .getByRole("row")
      .filter({ hasText: name })
      .filter({ hasText: "完成" }),
  ).toHaveCount(1);

  await page.goto(`/operations/automation/lifecycle/${definitionId}`);
  await saveEnabledChoice(page, false);
  await expect(
    row.getByRole("cell", { name: "停用", exact: true }),
  ).toBeVisible();
  const tick = await page.request.post(schedulerPath);
  expect(await tick.json()).toMatchObject({ emitted: [], occurrenceTotal: 1 });
  const stopped = await page.request.post(
    `/__harness__/run-automation-definition-worker?definitionId=${definitionId}`,
  );
  expect(await stopped.json()).toMatchObject({
    ran: true,
    taskStatus: "failed",
  });
});

test("[PATCH-20261215-1] [Task63.5] creates and enables an automation for SMB without deployment credentials", async ({
  page,
}) => {
  const headers = { Authorization: `Bearer ${ADMIN_TOKEN}` };
  const storageId = "task635-smb";
  const resourceLibraryId = "task635-smb-source";
  const storageAuthority = await page.request.get("/api/storages", { headers });
  expect(storageAuthority.ok()).toBe(true);
  const { active } = await storageAuthority.json();
  const storage = await page.request.post("/api/storages", {
    headers,
    data: {
      storageId,
      name: "Offline SMB",
      type: "smb",
      rootPath: "media",
      enabled: true,
      readOnly: true,
      options: {
        host: "nas.invalid",
        share: "media",
        usernameEnv: "MF_TASK635_BROWSER_SMB_USER",
        passwordEnv: "MF_TASK635_BROWSER_SMB_PASSWORD",
      },
      expectedRevisionId: active.revisionId,
      expectedVersion: active.revisionSequence,
      expectedDigest: active.digest,
    },
  });
  expect(storage.status()).toBe(200);
  const library = await page.request.post("/api/resource-libraries", {
    headers,
    data: {
      resourceLibraryId,
      name: "Offline SMB source",
      storageId,
      storagePath: "incoming",
      enabled: true,
    },
  });
  expect(library.status()).toBe(200);

  await connectOn(page, "/operations/automation");
  const api = recordApiCalls(page);
  await page
    .getByRole("button", { name: "新建自动化任务", exact: true })
    .click();
  await page.getByLabel(/任务名称/).fill("Offline SMB automation");
  await page.getByLabel(/资源库/).selectOption(resourceLibraryId);
  await page.getByLabel("启用定时计划").check();
  await page.getByRole("button", { name: "创建并启用" }).click();
  await expect(page.locator(".mf-automation-success-toast")).toContainText(
    "已创建并启用「Offline SMB automation」",
  );

  const published = await harnessState(page);
  expect(published.definitions).toHaveLength(1);
  expect(published.definitions[0]).toMatchObject({
    enabled: true,
    name: "Offline SMB automation",
    resourceLibraryId,
  });
  expect(published.occurrenceTotal).toBe(0);
  expect(api.filter(({ method }) => method === "POST")).toEqual([
    { method: "POST", path: "/api/operations/automation/definitions" },
  ]);

  const readback = await page.request.get(
    `/api/operations/automation/definitions/${published.definitions[0]!.id}`,
    { headers },
  );
  expect(readback.status()).toBe(200);
  expect(await readback.json()).toMatchObject({
    active: { revisionId: published.activeRevisionId },
    definition: { enabled: true, resourceLibraryId },
  });
});
