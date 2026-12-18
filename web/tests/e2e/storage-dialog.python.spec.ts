import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";
import {
  expectRailAboveForm,
  expectRailBesideForm,
} from "./centered-card-layout";

/**
 * Focused real-Python browser proof for the Storage centered cards
 * (Slice50 RO-2 / V2-UX-007, Task50.1).
 *
 * The spec runs against the existing `playwright.python.config.ts` harness:
 * a production V2 build served by the real MediaFlow API over one temporary
 * SQLite runtime and temporary Local roots. It proves the three real entries
 * (查看/添加/编辑), exact checked Save readback, a rejected duplicate that keeps
 * the card and input, and that opening/viewing/more-menu interaction performs
 * no configuration or media command. It also proves the shared coordinated
 * exit of the three cards from their real close controls (normal motion and
 * reduced motion) with zero extra configuration or media command.
 * No production Storage, credential or external provider is used.
 */

const ADMIN_TOKEN = "harness-admin-token";

async function connectOn(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
}

async function openStorage(page: Page): Promise<void> {
  await connectOn(page, "/storage");
  await expect(page.getByRole("heading", { name: "存储管理" })).toBeVisible();
}

function card(page: Page, name: string) {
  return page.getByRole("dialog", { name, exact: true });
}

async function fillLocalCard(
  page: Page,
  values: {
    readonly id: string;
    readonly name: string;
    readonly rootPath: string;
  },
): Promise<void> {
  const form = card(page, "添加存储");
  await form.getByLabel("名称 *").fill(values.name);
  await form.getByLabel("存储 ID *").fill(values.id);
  await form.getByRole("button", { name: "下一步" }).click();
  await form.getByLabel("根路径 *").fill(values.rootPath);
  await form.getByRole("button", { name: "下一步" }).click();
  await form.getByRole("button", { name: "下一步" }).click();
}

test.beforeEach(async ({ page }) => {
  await page.request.post("/__harness__/restore-source-media");
});

test("[Task63.2][Task63.5] views, adds and edits a missing mount through centered cards", async ({
  page,
}) => {
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (
      ["POST", "PUT", "DELETE", "PATCH"].includes(request.method()) &&
      (request.url().includes("/api/storages") ||
        request.url().includes("/api/operations/storage-management"))
    ) {
      mutations.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  await openStorage(page);

  // 查看 reads fresh details and runs one bounded read-only check.
  const viewEntry = page.getByRole("button", { name: "查看 Source" });
  await viewEntry.click();
  const detail = card(page, "存储详情 Source");
  await expect(detail).toBeVisible();
  await expect(detail.getByText("引用情况")).toBeVisible();
  await expect(detail.getByText("基本信息", { exact: true })).toBeVisible();
  await expect(
    detail.getByRole("heading", { name: "连接/读取检查", exact: true }),
  ).toHaveCount(0);
  await expect(
    detail.getByRole("button", { name: "运行只读检查" }),
  ).toHaveCount(0);
  await expect.poll(() => mutations.length).toBe(1);
  expect(mutations).toEqual([
    "POST /api/operations/storage-management/storage/source-storage/check",
  ]);
  // The background list is not narrowed and the locked scrollbar is reserved.
  await expect(page.getByRole("list", { name: "存储清单" })).toBeVisible();
  const paddingWhileOpen = await page.evaluate(
    () => document.body.style.paddingRight,
  );
  expect(paddingWhileOpen === "" || /^\d+px$/.test(paddingWhileOpen)).toBe(
    true,
  );
  await detail.getByRole("button", { name: "关闭存储详情" }).click();
  await expect(detail).toHaveCount(0);
  await expect(viewEntry).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => document.body.style.overflow))
    .toBe("");
  expect(mutations).toEqual([
    "POST /api/operations/storage-management/storage/source-storage/check",
  ]);

  // 添加 opens the same centered card, saves one checked successor and reads
  // the durable row back.
  const storageId = "ui-card-local";
  const createdName = "浏览器存储卡";
  await page.getByRole("button", { name: "+ 添加存储" }).click();
  await expect(card(page, "添加存储")).toBeVisible();
  await expect(card(page, "添加存储").getByLabel("名称 *")).toBeVisible();
  await fillLocalCard(page, {
    id: storageId,
    name: createdName,
    rootPath: "/tmp",
  });
  const save = card(page, "添加存储").getByRole("button", {
    name: "保存",
    exact: true,
  });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(card(page, "添加存储")).toHaveCount(0);
  const row = page.getByRole("listitem").filter({ hasText: createdName });
  await expect(row).toBeVisible();
  await expect(row.getByText(storageId, { exact: true })).toBeVisible();
  const createCommands = mutations.filter((entry) =>
    entry.startsWith("POST /api/storages"),
  );
  expect(createCommands).toHaveLength(1);

  // 编辑 binds to the same object, keeps the immutable ID, and reads the new
  // name back from the real Active projection after Save.
  await row.getByRole("button", { name: `编辑 ${createdName}` }).click();
  const edit = card(page, `编辑存储 ${storageId}`);
  await expect(edit).toBeVisible();
  await expect(edit.getByLabel("存储 ID *")).toBeDisabled();
  await expect(edit.getByLabel("存储 ID *")).toHaveValue(storageId);
  await edit.getByLabel("名称 *").fill("浏览器存储卡已编辑");
  await edit.getByRole("button", { name: "下一步" }).click();
  const missingRoot = `/tmp/mediaflow-task63-2-${crypto.randomUUID()}`;
  await edit.getByLabel("根路径 *").fill(missingRoot);
  await edit.getByRole("button", { name: "下一步" }).click();
  await edit.getByRole("button", { name: "下一步" }).click();
  await expect(
    edit.getByText(
      "保存只校验配置，不检查凭据或连接。保存后可用「查看」检查连接和读取。",
    ),
  ).toBeVisible();
  const putBefore = mutations.filter((entry) =>
    entry.startsWith("PUT /api/storages"),
  ).length;
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  await expect(edit).toHaveCount(0);
  await expect(
    page.getByRole("listitem").filter({ hasText: "浏览器存储卡已编辑" }),
  ).toBeVisible();
  expect(
    mutations.filter((entry) => entry.startsWith("PUT /api/storages")).length,
  ).toBe(putBefore + 1);

  // Reopening reads the durable successor rather than reusing form memory.
  await page
    .getByRole("listitem")
    .filter({ hasText: "浏览器存储卡已编辑" })
    .getByRole("button", { name: "编辑 浏览器存储卡已编辑" })
    .click();
  const reopened = card(page, `编辑存储 ${storageId}`);
  await expect(reopened.getByLabel("名称 *")).toHaveValue("浏览器存储卡已编辑");
  await reopened.getByRole("button", { name: "下一步" }).click();
  await expect(reopened.getByLabel("根路径 *")).toHaveValue(missingRoot);
  await reopened.getByRole("button", { name: "取消" }).click();
  expect(mutations.filter((entry) => entry.endsWith("/check"))).toHaveLength(1);

  const check = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith(`/${storageId}/check`),
  );
  await page.getByRole("button", { name: "查看 浏览器存储卡已编辑" }).click();
  expect(await (await check).json()).toMatchObject({
    status: "failed",
    failureCategory: "not_found",
  });
  await expect(
    page.getByRole("dialog", { name: "存储详情 浏览器存储卡已编辑" }),
  ).toContainText(missingRoot);
});

test("[Task63.4][Task63.5] adds OpenList without a token and reads back its readiness", async ({
  page,
}) => {
  await openStorage(page);
  await page.getByRole("button", { name: "+ 添加存储" }).click();
  const form = card(page, "添加存储");
  const tokenEnv = "MF_TASK634_BROWSER_OPENLIST";
  const name = "未注入令牌的 OpenList";
  await form.getByLabel("名称 *").fill(name);
  await form.getByLabel("存储 ID *").fill("offline-openlist");
  await form.getByLabel("存储类型 *").selectOption("openlist");
  await form.getByRole("button", { name: "下一步" }).click();
  await form.getByLabel(/服务地址/).fill("https://storage.example.invalid");
  await form.getByLabel(/令牌环境变量/).fill(tokenEnv);
  await form.getByRole("button", { name: "下一步" }).click();
  await form.getByRole("button", { name: "下一步" }).click();
  await expect(
    form.getByText(/保存只校验配置，不检查凭据或连接/),
  ).toBeVisible();
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect(form).toHaveCount(0);
  const row = page.getByRole("listitem", { name: /offline-openlist/ });
  await expect(row).toContainText(name);
  await row.getByRole("button", { name: `编辑 ${name}` }).click();
  const edit = card(page, "编辑存储 offline-openlist");
  await edit.getByRole("button", { name: /4 确认/ }).click();
  await expect(
    edit.getByText(`凭据引用就绪: ${tokenEnv} (UNSET)`, { exact: false }),
  ).toBeVisible();
  await expect(edit.getByText(/部署尚未注入这些凭据引用/)).toHaveCount(0);
});

test("[Task63.5][Task64.2] SMB saves without credentials and View reports their absence", async ({
  page,
}) => {
  const usernameEnv = "MF_TASK63_MISSING_USER";
  const passwordEnv = "MF_TASK63_MISSING_PASSWORD";
  await page.setViewportSize({ width: 390, height: 840 });
  await openStorage(page);
  await page.getByRole("button", { name: "+ 添加存储" }).click();
  const form = card(page, "添加存储");
  await form.getByLabel("名称 *").fill("缺凭据的 SMB");
  await form.getByLabel("存储 ID *").fill("offline-smb");
  await form.getByLabel("存储类型 *").selectOption("smb");
  await form.getByRole("button", { name: "下一步" }).click();
  await form.getByLabel("根路径 *").fill("media");
  await form.getByLabel(/主机地址/).fill("nas.invalid");
  await form.getByLabel(/共享名称/).fill("movies");
  await form.getByLabel(/用户名环境变量/).fill(usernameEnv);
  await form.getByLabel(/密码环境变量/).fill(passwordEnv);
  await form.getByRole("button", { name: "下一步" }).click();
  await form.getByRole("button", { name: "下一步" }).click();
  await expect(
    form.getByText(
      "保存只校验配置，不检查凭据或连接。保存后可用「查看」检查连接和读取。",
    ),
  ).toBeVisible();
  const checks: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && path.endsWith("/offline-smb/check"))
      checks.push(path);
  });
  const published = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/storages",
  );
  await form.getByRole("button", { name: "保存", exact: true }).click();
  const response = await published;
  expect(response.status()).toBe(200);
  const { submissionId } = response.request().postDataJSON();
  expect(submissionId).toEqual(expect.any(String));
  const saved = await response.json();
  expect(saved).toMatchObject({
    state: "COMMITTED",
    submissionId,
    revisionId: expect.any(String),
  });
  await expect(form).toHaveCount(0);
  const row = page.getByRole("listitem", { name: /offline-smb/ });
  await expect(row).toContainText("缺凭据的 SMB");
  await expect(row.getByText("已启用", { exact: true })).toBeVisible();

  await row.getByRole("button", { name: "编辑 缺凭据的 SMB" }).click();
  const edit = card(page, "编辑存储 offline-smb");
  await edit.getByRole("button", { name: /2 连接配置/ }).click();
  await expect(edit.getByLabel(/用户名环境变量/)).toHaveValue(usernameEnv);
  await expect(edit.getByLabel(/密码环境变量/)).toHaveValue(passwordEnv);
  await edit.getByRole("button", { name: "关闭编辑存储" }).click();
  await expect(edit).toHaveCount(0);
  expect(checks).toHaveLength(0);

  const check = page.waitForResponse(
    (result) =>
      result.request().method() === "POST" &&
      new URL(result.url()).pathname.endsWith("/offline-smb/check"),
  );
  await row.getByRole("button", { name: "查看 缺凭据的 SMB" }).click();
  const checked = await check;
  expect(checked.request().postDataJSON()).toMatchObject({
    expectedRevisionId: saved.revisionId,
  });
  expect(await checked.json()).toMatchObject({
    status: "failed",
    failureCategory: "missing_secret",
  });
  const detail = card(page, "存储详情 缺凭据的 SMB");
  await expect(
    detail.getByRole("alert", { name: "存储详情问题" }),
  ).toContainText("请修正凭据引用或部署凭据，再重新查看。");
  for (const field of ["usernameEnv", "passwordEnv"]) {
    const readiness = detail.getByRole("listitem").filter({ hasText: field });
    await expect(readiness.getByText("缺失", { exact: true })).toBeVisible();
    await expect(readiness).toHaveText(new RegExp(`^${field}\\s*缺失$`));
  }
  expect(checks).toHaveLength(1);
});

test("[Task63.2][Task64.2] editing a referenced Storage cannot disable it", async ({
  page,
}) => {
  await openStorage(page);
  await page.getByRole("button", { name: "编辑 Source", exact: true }).click();
  const edit = card(page, "编辑存储 source-storage");
  await edit.getByRole("button", { name: "下一步" }).click();
  await edit.getByRole("button", { name: "下一步" }).click();
  await edit.getByRole("checkbox", { name: /启用/ }).uncheck();
  await edit.getByRole("button", { name: "下一步" }).click();
  const refused = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      new URL(response.url()).pathname === "/api/storages/source-storage",
  );
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  expect((await refused).status()).toBe(409);
  await expect(
    edit.getByText("未保存：仍有启用的库使用此存储，当前配置没有变化", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    edit.getByText("请恢复启用，或先改绑／停用对应的库。", { exact: true }),
  ).toBeVisible();
  const current = await page.request.get("/api/storages/source-storage/edit", {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  expect(current.ok()).toBe(true);
  expect((await current.json()).storage.enabled).toBe(true);
});

test("keeps Add and Edit rail and one form viewport aligned at both widths", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openStorage(page);

  const addTrigger = page.getByRole("button", { name: "+ 添加存储" });
  await addTrigger.click();
  const add = card(page, "添加存储");
  await expect(add.getByLabel("名称 *")).toBeVisible();
  await expectRailBesideForm(add);
  await add.getByRole("button", { name: "取消" }).click();
  await expect(add).toHaveCount(0);
  await expect(addTrigger).toBeFocused();

  // Edit reads the durable fixture and keeps the same geometry; the narrow
  // card stacks the rail directly above that body.
  const editTrigger = page.getByRole("button", { name: "编辑 Source" });
  await editTrigger.click();
  const edit = card(page, "编辑存储 source-storage");
  await expect(edit.getByLabel("名称 *")).toHaveValue("Source");
  await expectRailBesideForm(edit);

  // The step rail switches the same measured body and back.
  await edit.getByRole("button", { name: "下一步" }).click();
  await expect(edit.getByLabel("根路径 *")).toBeVisible();
  await expectRailBesideForm(edit);
  await edit.getByRole("button", { name: /1\s*基本信息/ }).click();
  await expect(edit.getByLabel("名称 *")).toHaveValue("Source");

  await page.setViewportSize({ width: 390, height: 560 });
  await expectRailAboveForm(edit);
  await edit.getByRole("button", { name: "下一步" }).click();
  await expect(edit.getByLabel("根路径 *")).toBeVisible();
  await expectRailAboveForm(edit);
  await edit.getByRole("button", { name: /1\s*基本信息/ }).click();
  await expect(edit.getByLabel("名称 *")).toHaveValue("Source");
  await edit.getByRole("button", { name: "取消" }).click();
  await expect(edit).toHaveCount(0);
  await expect(editTrigger).toBeFocused();
});

test("[Task64.2] keeps in-flight Add and Edit cards open on backdrop clicks", async ({
  page,
}) => {
  const commands: string[] = [];
  page.on("request", (request) => {
    if (
      ["POST", "PUT"].includes(request.method()) &&
      request.url().includes("/api/storages")
    ) {
      commands.push(request.method());
    }
  });
  await openStorage(page);

  const storageId = "ui-pending-save";
  const createdName = "保存中存储";
  let releaseAdd: () => void = () => {};
  const addGate = new Promise<void>((resolve) => {
    releaseAdd = resolve;
  });
  let addStarted: () => void = () => {};
  const addRequestStarted = new Promise<void>((resolve) => {
    addStarted = resolve;
  });
  await page.route(/\/api\/storages$/, async (route) => {
    if (route.request().method() === "POST") {
      addStarted();
      await addGate;
    }
    await route.continue();
  });

  await page.getByRole("button", { name: "+ 添加存储" }).click();
  const addCard = card(page, "添加存储");
  await fillLocalCard(page, {
    id: storageId,
    name: createdName,
    rootPath: "/tmp",
  });
  const addPrimary = addCard.getByRole("button", { name: "保存", exact: true });
  const addPrimaryBox = await addPrimary.boundingBox();
  await addPrimary.click();
  await addRequestStarted;
  await expect(addPrimary).toBeDisabled();
  const workingAdd = addCard.getByRole("button", { name: "正在保存" });
  await expect(workingAdd).toHaveAttribute("aria-busy", "true");
  const addPrimaryAfter = await workingAdd.boundingBox();
  expect(Math.round(addPrimaryAfter?.width ?? 0)).toBe(
    Math.round(addPrimaryBox?.width ?? 1),
  );
  await expect(addCard.getByRole("button", { name: "取消" })).toBeDisabled();
  // A real desktop backdrop click and a click in the layer gutter beside the
  // card must not dismiss the in-flight commit.
  await page.mouse.click(10, 10);
  await expect(addCard).toBeVisible();
  const addBox = await addCard.boundingBox();
  expect(addBox).not.toBeNull();
  await page.mouse.click((addBox?.x ?? 100) - 8, (addBox?.y ?? 100) + 24);
  await expect(addCard).toBeVisible();
  await expect(addCard.getByText(createdName)).toBeVisible();
  await expect(addCard.getByText(storageId, { exact: true })).toBeVisible();
  expect(commands.filter((method) => method === "POST")).toHaveLength(1);

  releaseAdd();
  await expect(addCard).toHaveCount(0);
  await expect(
    page.getByRole("listitem").filter({ hasText: createdName }),
  ).toBeVisible();
  expect(commands.filter((method) => method === "POST")).toHaveLength(1);
  await page.unroute(/\/api\/storages$/);

  // The narrow viewport keeps the same in-flight protection; the click lands
  // on the tiny real gutter around the full-width card.
  await page.setViewportSize({ width: 390, height: 844 });
  const row = page.getByRole("listitem").filter({ hasText: createdName });
  await row.getByRole("button", { name: `编辑 ${createdName}` }).click();
  const editCard = card(page, `编辑存储 ${storageId}`);
  await expect(editCard.getByLabel("名称 *")).toHaveValue(createdName);
  await editCard.getByLabel("名称 *").fill("保存中存储已编辑");
  await editCard.getByRole("button", { name: "下一步" }).click();
  await editCard.getByRole("button", { name: "下一步" }).click();
  await editCard.getByRole("button", { name: "下一步" }).click();

  let releaseEdit: () => void = () => {};
  const editGate = new Promise<void>((resolve) => {
    releaseEdit = resolve;
  });
  let editStarted: () => void = () => {};
  const editRequestStarted = new Promise<void>((resolve) => {
    editStarted = resolve;
  });
  await page.route(/\/api\/storages\/ui-pending-save$/, async (route) => {
    if (route.request().method() === "PUT") {
      editStarted();
      await editGate;
    }
    await route.continue();
  });
  const editPrimary = editCard.getByRole("button", {
    name: "保存",
    exact: true,
  });
  const editPrimaryBox = await editPrimary.boundingBox();
  await editPrimary.click();
  await editRequestStarted;
  await expect(editPrimary).toBeDisabled();
  const workingEdit = editCard.getByRole("button", { name: "正在保存" });
  await expect(workingEdit).toHaveAttribute("aria-busy", "true");
  const editPrimaryAfter = await workingEdit.boundingBox();
  expect(Math.round(editPrimaryAfter?.width ?? 0)).toBe(
    Math.round(editPrimaryBox?.width ?? 1),
  );
  await expect(editCard.getByRole("button", { name: "取消" })).toBeDisabled();
  await page.mouse.click(2, 2);
  await expect(editCard).toBeVisible();
  await expect(editCard.getByText("保存中存储已编辑")).toBeVisible();
  expect(commands.filter((method) => method === "PUT")).toHaveLength(1);

  releaseEdit();
  await expect(editCard).toHaveCount(0);
  await expect(
    page.getByRole("listitem").filter({ hasText: "保存中存储已编辑" }),
  ).toBeVisible();
  expect(commands.filter((method) => method === "PUT")).toHaveLength(1);
  await page.unroute(/\/api\/storages\/ui-pending-save$/);

  // A known rejection after the same backdrop gesture still lands in the
  // retained card with the exact submitted input and no automatic replay.
  const postsBeforeDuplicate = commands.filter(
    (method) => method === "POST",
  ).length;
  let releaseDuplicate: () => void = () => {};
  const duplicateGate = new Promise<void>((resolve) => {
    releaseDuplicate = resolve;
  });
  let duplicateStarted: () => void = () => {};
  const duplicateRequestStarted = new Promise<void>((resolve) => {
    duplicateStarted = resolve;
  });
  await page.route(/\/api\/storages$/, async (route) => {
    if (route.request().method() === "POST") {
      duplicateStarted();
      await duplicateGate;
    }
    await route.continue();
  });
  await page.getByRole("button", { name: "+ 添加存储" }).click();
  const duplicateCard = card(page, "添加存储");
  await fillLocalCard(page, {
    id: storageId,
    name: "重复遮罩存储",
    rootPath: "/tmp",
  });
  await duplicateCard
    .getByRole("button", { name: "保存", exact: true })
    .click();
  await duplicateRequestStarted;
  await expect(
    duplicateCard.getByRole("button", { name: "保存", exact: true }),
  ).toBeDisabled();
  await expect(
    duplicateCard.getByRole("button", { name: "取消" }),
  ).toBeDisabled();
  await page.mouse.click(2, 2);
  await expect(duplicateCard).toBeVisible();
  releaseDuplicate();
  await expect(
    duplicateCard
      .getByRole("alert", { name: "保存结果" })
      .getByText("此标识符已存在，请换一个。"),
  ).toBeVisible();
  await duplicateCard.getByRole("button", { name: /1\s*基本信息/ }).click();
  await expect(duplicateCard.getByLabel("名称 *")).toHaveValue("重复遮罩存储");
  await expect(duplicateCard.getByLabel("存储 ID *")).toHaveValue(storageId);
  expect(commands.filter((method) => method === "POST").length).toBe(
    postsBeforeDuplicate + 1,
  );
  await duplicateCard.getByRole("button", { name: "取消" }).click();
  await page.getByRole("button", { name: "放弃并关闭" }).click();
  await expect(duplicateCard).toHaveCount(0);
  await page.unroute(/\/api\/storages$/);
});

test("[Task64.2] storage feedback keeps a duplicate rejection inside the card and preserves the input", async ({
  page,
}) => {
  await openStorage(page);
  // Publish one exact storage first, then attempt the same ID again: the
  // duplicate rejection is deterministic regardless of test order.
  await page.getByRole("button", { name: "+ 添加存储" }).click();
  await fillLocalCard(page, {
    id: "ui-card-dup",
    name: "重复源",
    rootPath: "/tmp",
  });
  await card(page, "添加存储")
    .getByRole("button", { name: "保存", exact: true })
    .click();
  await expect(card(page, "添加存储")).toHaveCount(0);

  // The published row is read back from the durable Active and highlighted
  // once; the short message is independent of that read.
  await expect(page.getByText("已添加存储「重复源」。")).toBeVisible();
  const publishedRow = page.getByRole("listitem").filter({ hasText: "重复源" });
  await expect(publishedRow).toBeVisible();
  await expect(publishedRow).toHaveAttribute("data-updated", "true");
  await expect(
    page.locator("[data-storage-row][data-updated='true']"),
  ).toHaveCount(1);

  await page.getByRole("button", { name: "+ 添加存储" }).click();
  await fillLocalCard(page, {
    id: "ui-card-dup",
    name: "重复存储卡",
    rootPath: "/tmp",
  });
  const form = card(page, "添加存储");
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    form
      .getByRole("alert", { name: "保存结果" })
      .getByText("此标识符已存在，请换一个。"),
  ).toBeVisible();
  // The card stays open with the exact rejected input; going back to step 1
  // proves the entered values survived instead of being discarded or replayed.
  await form.getByRole("button", { name: /1\s*基本信息/ }).click();
  await expect(form.getByLabel("名称 *")).toHaveValue("重复存储卡");
  await expect(form.getByLabel("存储 ID *")).toHaveValue("ui-card-dup");
  await form.getByRole("button", { name: "取消" }).click();
  await page.getByRole("button", { name: "放弃并关闭" }).click();
  await expect(form).toHaveCount(0);

  // The earlier row settled and no longer carries the mark.
  await expect(
    page.locator("[data-storage-row][data-updated='true']"),
  ).toHaveCount(0);
});

test("unfiltered inventory continues near the bottom and starts no family read", async ({
  page,
}) => {
  const inventoryReads: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/api/operations/storage-management/inventory")) {
      inventoryReads.push(url);
    }
  });
  await openStorage(page);

  // No provider count summary, type filter or explicit paging control.
  await expect(page.getByRole("list", { name: "存储类型汇总" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "全部类型" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "继续显示更多" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("list", { name: "存储清单" })).toBeVisible();

  // Bringing the end into view continues a longer inventory in place; the
  // workspace never introduces a paging block, and a short list ends without
  // an extra batch.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(page.getByRole("list", { name: "存储清单" })).toBeVisible();
  await expect(page.getByRole("button", { name: "返回第一页" })).toHaveCount(0);
  await expect(page.getByText(/正在加载更多存储/)).toHaveCount(0);

  for (const read of inventoryReads) {
    expect(read.searchParams.has("family")).toBe(false);
    expect(read.searchParams.has("q")).toBe(false);
  }
});

test("[Task64.2] verifies the original Add, Edit and Copy when HTTP replies are missing", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openStorage(page);
  const id = "native-save-receipt";
  const name = "存储回执测试";
  const edited = "已更新存储回执测试";
  const copyName = "存储回执测试副本";
  const writes: string[] = [];
  let releaseEditReply = () => {};
  const delayedEditReply = new Promise<void>((resolve) => {
    releaseEditReply = resolve;
  });

  for (const [path, method] of [
    ["/api/storages", "POST"],
    [`/api/storages/${id}`, "PUT"],
    [`/api/storages/${id}/copy`, "POST"],
  ]) {
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== method) {
        await route.continue();
        return;
      }
      writes.push(`${method} ${path}`);
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      if (method === "PUT") {
        await delayedEditReply;
        await route.fulfill({ response });
      } else {
        await route.abort("connectionreset");
      }
    });
  }
  await page.getByRole("button", { name: "+ 添加存储" }).click();
  await fillLocalCard(page, { id, name, rootPath: "/tmp" });
  const adding = card(page, "添加存储");
  await adding.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByText(`已添加存储「${name}」。`, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ hasText: name }),
  ).toBeVisible();
  await expect(adding).toHaveCount(0);

  await page.getByRole("button", { name: `编辑 ${name}` }).click();
  const editing = card(page, `编辑存储 ${id}`);
  await editing.getByLabel("名称 *").fill(edited);
  for (let step = 1; step <= 3; step += 1) {
    await editing.getByRole("button", { name: "下一步" }).click();
  }
  const editReply = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith(`/api/storages/${id}`),
  );
  try {
    await editing.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.getByText(`已保存存储「${edited}」。`, { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("listitem").filter({ hasText: edited }),
    ).toBeVisible();
    await expect(editing).toHaveCount(0);
  } finally {
    releaseEditReply();
  }
  await editReply;
  await expect(page.getByText(`已保存存储「${edited}」。`)).toHaveCount(0);

  await page.getByLabel(`更多操作 ${edited}`).click();
  await page.getByRole("menuitem", { name: "复制" }).click();
  const copying = card(page, "复制存储");
  await copying.getByLabel("名称 *").fill(copyName);
  for (let step = 1; step <= 3; step += 1) {
    await copying.getByRole("button", { name: "下一步" }).click();
  }
  await copying.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByText(`已复制存储「${copyName}」。`, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ hasText: copyName }),
  ).toBeVisible();
  await expect(copying).toHaveCount(0);
  await expect(
    page.getByRole("listitem").filter({ hasText: copyName }),
  ).toContainText("已停用");
  expect(writes).toEqual([
    "POST /api/storages",
    `PUT /api/storages/${id}`,
    `POST /api/storages/${id}/copy`,
  ]);
});

for (const slow of [false, true]) {
  test(`[Task64.3] lifecycle feedback verifies a real removal after the reply is lost (${slow ? "slow" : "fast"} read)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 520 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openStorage(page);
    const id = slow ? "native-lifecycle-slow" : "native-lifecycle-local";
    const name = slow ? "慢读移除测试" : "启停移除测试";
    await page.getByRole("button", { name: "+ 添加存储" }).click();
    await fillLocalCard(page, { id, name, rootPath: "/tmp" });
    await card(page, "添加存储")
      .getByRole("button", { name: "保存", exact: true })
      .click();
    await expect(card(page, "添加存储")).toHaveCount(0);
    const row = page.getByRole("listitem").filter({ hasText: id });
    const more = row.getByLabel(`更多操作 ${name}`);
    const writes: string[] = [];
    page.on("request", (request) => {
      if (!["POST", "DELETE"].includes(request.method())) return;
      const path = new URL(request.url()).pathname;
      if (path.startsWith(`/api/storages/${id}`)) {
        writes.push(`${request.method()} ${path}`);
      }
    });

    const transitions = [
      ["停用", "已停用"],
      ["启用", "已启用"],
    ] as const;
    for (const [action, state] of slow ? [] : transitions) {
      const transitionPath = `**/api/storages/${id}/${action === "停用" ? "disable" : "enable"}`;
      await page.route(transitionPath, async (route) => {
        expect((await route.fetch()).ok()).toBe(true);
        await route.abort("connectionreset");
      });
      await more.click();
      await row.getByRole("menuitem", { name: action }).click();
      const confirmation = card(page, `${action}存储 ${name}`);
      await confirmation.getByRole("button", { name: `确认${action}` }).click();
      await expect(
        page.getByText(`已${action}「${name}」。`, { exact: true }),
      ).toBeVisible();
      await page.unroute(transitionPath);
      await expect(confirmation).toHaveCount(0);
      await expect(row.getByText(state, { exact: true })).toBeVisible();
    }

    const removalPath = `**/api/storages/${id}`;
    await page.route(removalPath, async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      await route.abort("connectionreset");
    });
    await more.click();
    await row.getByRole("menuitem", { name: "移除配置" }).click();
    const remove = page.getByRole("alertdialog", {
      name: `移除存储配置 ${name}`,
    });
    const confirm = remove.getByRole("button", { name: "确认移除" });
    const toast = page.getByText(`已移除「${name}」的配置。`, {
      exact: true,
    });
    await expect(confirm).toBeEnabled();
    const table = page.getByRole("list", { name: "存储清单" });
    const tableTop = (await table.boundingBox())!.y;
    const body = remove.getByRole("region", { name: "存储操作确认正文" });
    const confirmationFacts = await body.textContent();
    const submissionPath =
      /\/api\/operations\/storage-management\/submission\?submissionId=/;
    let releaseRead = () => {};
    const read = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let verifying = false;
    let submissionId: string;
    page.on("request", (request) => {
      if (
        request.method() === "DELETE" &&
        request.url().endsWith(`/api/storages/${id}`)
      )
        submissionId = request.postDataJSON().submissionId;
    });
    await page.route(submissionPath, async (route) => {
      verifying = true;
      expect(
        new URL(route.request().url()).searchParams.get("submissionId"),
      ).toBe(submissionId);
      if (slow) await read;
      await route.continue();
    });

    await confirm.click();
    try {
      await expect.poll(() => verifying).toBe(true);
      if (slow) {
        await expect(
          remove.getByRole("button", { name: "正在移除" }),
        ).toHaveAttribute("aria-busy", "true");
        await expect(remove.getByRole("alert")).toHaveCount(0);
        expect(await body.textContent()).toBe(confirmationFacts);
        expect((await table.boundingBox())!.y).toBe(tableTop);
        await expect(page.getByText(/已移除「/)).toHaveCount(0);
      }
    } finally {
      releaseRead();
    }
    await expect(remove).toHaveCount(0);
    await expect(row).toHaveCount(0);
    await expect(toast).toBeVisible();
    await expect(
      page.getByRole("button", { name: "核对移除结果" }),
    ).toHaveCount(0);
    await expect(page.getByText("移除待确认")).toHaveCount(0);
    expect(writes).toEqual([
      ...(slow
        ? []
        : [
            `POST /api/storages/${id}/disable`,
            `POST /api/storages/${id}/enable`,
          ]),
      `DELETE /api/storages/${id}`,
    ]);
  });
}

for (const recovery of [
  "reopen",
  "reopen-readback-failed",
  "reload",
] as const) {
  test(`[Task64.3] a timed-out removal reads current inventory on ${recovery} without resending`, async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openStorage(page);
    const id = `native-removal-${recovery}`;
    const name = "移除刷新测试";
    await page.getByRole("button", { name: "+ 添加存储" }).click();
    await fillLocalCard(page, { id, name, rootPath: "/tmp" });
    await card(page, "添加存储")
      .getByRole("button", { name: "保存", exact: true })
      .click();
    const row = page.getByRole("listitem").filter({ hasText: id });
    const more = row.getByLabel(`更多操作 ${name}`);
    await more.click();
    await row.getByRole("menuitem", { name: "移除配置" }).click();
    const remove = page.getByRole("alertdialog", {
      name: `移除存储配置 ${name}`,
    });
    const confirm = remove.getByRole("button", { name: "确认移除" });
    await expect(confirm).toBeEnabled();

    let deletes = 0;
    let committed = false;
    let releaseWrite = () => {};
    const heldWrite = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    await page.route(`**/api/storages/${id}`, async (route) => {
      deletes += 1;
      const response = await route.fetch();
      expect((await response.json()).state).toBe("COMMITTED");
      committed = true;
      await heldWrite;
      await route.fulfill({ response });
    });
    let verificationReads = 0;
    const submissionPath =
      /\/api\/operations\/storage-management\/submission\?submissionId=/;
    let releaseRead = () => {};
    const heldRead = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    await page.route(submissionPath, async (route) => {
      verificationReads += 1;
      await heldRead;
      await route.continue();
    });
    const lateWrite = page.waitForResponse(
      (response) =>
        response.request().method() === "DELETE" &&
        new URL(response.url()).pathname === `/api/storages/${id}`,
    );
    const toast = page.getByText("操作超时，请以实际页面为准");
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    try {
      await confirm.click({ force: true });
      await expect.poll(() => committed).toBe(true);
      await page.clock.runFor(1_000);
      await expect.poll(() => verificationReads).toBe(1);
      await page.clock.runFor(6_999);
      await expect(remove).toBeVisible();
      await expect(toast).toHaveCount(0);
      const readAborted = page.waitForEvent("requestfailed", (request) =>
        submissionPath.test(request.url()),
      );
      await page.clock.runFor(1);
      await readAborted;
      await expect(remove).toHaveCount(0);
      await expect(toast).toBeVisible();
      await expect(row).toBeVisible();
    } finally {
      releaseRead();
      releaseWrite();
      await page.clock.resume();
    }
    expect((await (await lateWrite).json()).state).toBe("COMMITTED");
    await expect(page.getByText(/^已核对：/)).toHaveCount(0);
    await expect(page.getByText(`已移除「${name}」的配置。`)).toHaveCount(0);
    const inventoryPath = "/api/operations/storage-management/inventory";
    let inventoryReads = 0;
    const requests: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "GET" && path === inventoryPath)
        inventoryReads += 1;
      if (request.isNavigationRequest() || request.method() !== "GET") {
        requests.push(`${request.method()} ${path}`);
      }
    });
    if (recovery !== "reload") {
      const failReadback = recovery === "reopen-readback-failed";
      if (failReadback) {
        await page.route(
          (url) => url.pathname === inventoryPath,
          (route) =>
            route.fulfill({
              status: 503,
              json: { error: { code: "service_unavailable" } },
            }),
          { times: 1 },
        );
      }
      const projection = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/storages/${id}/edit`,
      );
      await more.click();
      await row.getByRole("menuitem", { name: "移除配置" }).click();
      const missing = await projection;
      expect(missing.status()).toBe(404);
      expect((await missing.json()).error.code).toBe("storage_not_found");
      await expect(page.getByText("存储已不在当前配置中。")).toBeVisible();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await expect(
        page.getByRole("dialog", { name: `移除存储配置 ${name}` }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "+ 添加存储" }),
      ).toBeFocused();
      if (failReadback) {
        // The failed one-shot list refresh replaces the table with the list
        // area's own failure and its list-only retry.
        await expect(page.getByText("暂时无法读取存储清单。")).toBeVisible();
        await expect(row).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "重新读取" }),
        ).toBeVisible();
        await expect(page.getByText(/清单未更新，显示上次结果/)).toHaveCount(0);
      } else {
        await expect(row).toHaveCount(0);
      }
      expect(requests).toEqual([]);
      await page.screenshot({
        animations: "disabled",
        path: testInfo.outputPath("storage-removal-timeout-reopen.png"),
      });
    } else {
      await page.reload();
      await expect(
        page.getByRole("heading", { name: "存储管理" }),
      ).toBeVisible();
    }
    // The missing subject starts exactly one list read. When that read fails,
    // the list area shows its failure instead of the last read rows.
    expect(inventoryReads).toBe(1);
    if (recovery === "reopen-readback-failed") {
      await expect(row).toHaveCount(0);
      await expect(page.getByText("暂时无法读取存储清单。")).toBeVisible();
    } else {
      await expect(row).toHaveCount(0);
    }
    await expect(page.getByText(/^已核对：/)).toHaveCount(0);
    await expect(page.getByText(`已移除「${name}」的配置。`)).toHaveCount(0);
    expect(verificationReads).toBe(1);
    expect(deletes).toBe(1);
  });
}

test("[Task64.3] the first reopen after a timed-out removal uses the peer's Active", async ({
  page,
  browser,
}, testInfo) => {
  const id = "native-removal-reopen-present";
  const name = "仍在清单的周转盘";
  const peerId = "native-removal-peer-add";
  const peerName = "新归档盘";
  const secondary = await browser.newContext();
  let releaseWrite = () => {};
  const heldWrite = new Promise<void>((resolve) => {
    releaseWrite = resolve;
  });
  try {
    const other = await secondary.newPage();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await prepareStorageForConcurrentChange(page, other, id, name);
    const row = page.getByRole("listitem").filter({ hasText: id });
    const peer = page.getByRole("listitem").filter({ hasText: peerId });
    const remove = page.getByRole("alertdialog", {
      name: `移除存储配置 ${name}`,
    });
    const confirm = remove.getByRole("button", { name: "确认移除" });
    const openRemove = async () => {
      await row.getByLabel(`更多操作 ${name}`).click();
      await row.getByRole("menuitem", { name: "移除配置" }).click();
      await expect(remove).toBeVisible();
    };
    await openRemove();
    await expect(confirm).toBeEnabled();

    const path = `/api/storages/${id}`;
    const writes: Record<string, unknown>[] = [];
    await page.route(`**${path}`, async (route) => {
      writes.push(route.request().postDataJSON());
      if (writes.length === 1) await heldWrite;
      await route.continue();
    });
    const receiptReads: string[] = [];
    let inventoryReads = 0;
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith("/storage-management/submission")) {
        receiptReads.push(url.searchParams.get("submissionId")!);
      }
      if (url.pathname.endsWith("/storage-management/inventory")) {
        inventoryReads += 1;
      }
    });
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    try {
      await confirm.click({ force: true });
      await expect.poll(() => writes.length).toBe(1);
      await page.clock.runFor(1_000);
      await expect.poll(() => receiptReads.length).toBeGreaterThan(0);
      await page.clock.runFor(7_000);
      await expect(remove).toHaveCount(0);
      await expect(page.getByText("操作超时，请以实际页面为准")).toBeVisible();
    } finally {
      await page.clock.resume();
    }
    const originalReads = [...receiptReads];
    expect(new Set(originalReads)).toEqual(new Set([writes[0].submissionId]));

    await other.getByRole("button", { name: "+ 添加存储" }).click();
    await fillLocalCard(other, {
      id: peerId,
      name: peerName,
      rootPath: "/tmp",
    });
    await card(other, "添加存储")
      .getByRole("button", { name: "保存", exact: true })
      .click();
    await expect(
      other.getByRole("listitem").filter({ hasText: peerId }),
    ).toBeVisible();
    const { active } = await (await other.request.get("/api/storages")).json();
    expect(active.revisionId).not.toBe(writes[0].expectedRevisionId);
    await expect(peer).toHaveCount(0);
    expect(inventoryReads).toBe(0);

    await openRemove();
    expect(await confirm.isEnabled()).toBe(true);
    await expect(remove.getByText("已启用 · 共 0 项库引用")).toBeVisible();
    await expect(peer).toBeVisible();
    expect(inventoryReads).toBe(1);
    expect(writes).toHaveLength(1);
    expect(receiptReads).toEqual(originalReads);
    await page.screenshot({
      animations: "disabled",
      path: testInfo.outputPath(
        "storage-removal-reopened-on-current-active.png",
      ),
    });

    const waitForWrite = () =>
      page.waitForResponse(
        (response) =>
          response.request().method() === "DELETE" &&
          new URL(response.url()).pathname === path,
      );
    const original = waitForWrite();
    releaseWrite();
    const stale = await original;
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({
      state: "NOT_COMMITTED",
      failure: { code: "storage_remove_stale" },
    });
    await expect(confirm).toBeEnabled();
    await expect(
      page.getByText(/^未移除：|^移除未完成：|^已移除|^已核对：/),
    ).toHaveCount(0);
    expect(receiptReads).toEqual(originalReads);
    expect(writes).toHaveLength(1);

    const current = waitForWrite();
    await confirm.click();
    expect(await (await current).json()).toMatchObject({ state: "COMMITTED" });
    await expect(page.getByText(`已移除「${name}」的配置。`)).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(peer).toBeVisible();
    expect(writes).toHaveLength(2);
    expect(writes[1]).toMatchObject({
      expectedRevisionId: active.revisionId,
      expectedVersion: active.revisionSequence,
      expectedDigest: active.digest,
    });
    expect(writes[1].submissionId).not.toBe(writes[0].submissionId);
    expect(receiptReads.filter((id) => id === writes[0].submissionId)).toEqual(
      originalReads,
    );
  } finally {
    releaseWrite();
    await secondary.close();
  }
});

const failActivationAudit = `
  CREATE TRIGGER fail_storage_activation_audit
  BEFORE INSERT ON configuration_change_audits
  WHEN NEW.action = 'activate'
  BEGIN SELECT RAISE(ABORT, 'fixture activation audit failure'); END
`;
const restoreActivationAudit = "DROP TRIGGER fail_storage_activation_audit";

async function startStorageRollbackHarness(request: APIRequestContext) {
  const root = resolve(process.cwd(), "..");
  const python = join(root, ".venv", "bin", "python");
  const dir = await mkdtemp(join(tmpdir(), "mediaflow-storage-rollback-"));
  const database = join(dir, "operations.sqlite3");
  const media = join(dir, "media");
  const marker = join(media, "keep.mkv");
  const port = "4208";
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
          return (await request.get(`${base}/api/auth/status`)).ok();
        } catch {
          return false;
        }
      })
      .toBe(true);
    await mkdir(media);
    await writeFile(marker, "unchanged media");
    return { base, media, marker, executeSql, close };
  } catch (error) {
    await close();
    throw error;
  }
}

test("[Task64.3] SQLite publication rollback closes Remove with the known failure", async ({
  page,
  request,
}, testInfo) => {
  const { base, media, marker, executeSql, close } =
    await startStorageRollbackHarness(request);
  try {
    await connectOn(page, base);
    await page
      .getByRole("link", { name: "Storage management", exact: true })
      .click();
    await page.setViewportSize({ width: 390, height: 520 });
    const id = "native-removal-rollback";
    const name = "移除回滚测试";
    await page.getByRole("button", { name: "+ 添加存储" }).click();
    await fillLocalCard(page, { id, name, rootPath: media });
    await card(page, "添加存储")
      .getByRole("button", { name: "保存", exact: true })
      .click();
    const row = page.getByRole("listitem").filter({ hasText: id });
    const more = row.getByLabel(`更多操作 ${name}`);
    await expect(row).toBeVisible();

    // Fail the real SQLite audit INSERT, not the HTTP write or its response.
    await executeSql(failActivationAudit);
    const active = async () =>
      (await (await page.request.get(`${base}/api/storages`)).json()).active;
    const before = await active();
    const writes: string[] = [];
    const isRemoval = (url: string) =>
      new URL(url).pathname === `/api/storages/${id}`;
    page.on("request", (outgoing) => {
      if (outgoing.method() === "DELETE" && isRemoval(outgoing.url())) {
        writes.push(outgoing.postDataJSON().submissionId);
      }
    });
    const remove = page.getByRole("alertdialog", {
      name: `移除存储配置 ${name}`,
    });
    const confirm = remove.getByRole("button", { name: "确认移除" });
    const openRemove = async () => {
      await more.click();
      await page.getByRole("menuitem", { name: "移除配置" }).click();
      await expect(confirm).toBeEnabled();
    };

    await openRemove();
    const response = page.waitForResponse(
      (reply) =>
        reply.request().method() === "DELETE" && isRemoval(reply.url()),
    );
    await confirm.click();
    const rejected = await response;
    expect(rejected.status()).toBe(503);
    const receipt = await rejected.json();
    expect(receipt).toEqual({
      submissionId: writes[0],
      state: "NOT_COMMITTED",
      failure: { code: "storage_persistence_failed", status: 503 },
    });
    await expect(
      page.getByText(
        "移除未完成：配置写入失败，本次未生效。请检查配置存储状态。",
      ),
    ).toBeVisible();
    await expect(remove).toHaveCount(0);
    await expect(page.getByText("操作超时，请以实际页面为准")).toHaveCount(0);
    await expect(more).toBeFocused();
    await expect(row.getByText("已启用", { exact: true })).toBeVisible();
    expect(await active()).toEqual(before);
    expect(await readFile(marker, "utf8")).toBe("unchanged media");
    expect(writes).toHaveLength(1);
    await page.screenshot({
      animations: "disabled",
      path: testInfo.outputPath("storage-removal-rollback.png"),
    });

    await executeSql(restoreActivationAudit);
    await openRemove();
    expect(writes).toHaveLength(1);
    await confirm.click();
    await expect(page.getByText(`已移除「${name}」的配置。`)).toBeVisible();
    await expect(row).toHaveCount(0);
    expect(writes).toHaveLength(2);
    expect(writes[1]).not.toBe(writes[0]);
    expect(await readFile(marker, "utf8")).toBe("unchanged media");
  } finally {
    await close();
  }
});

for (const operation of ["add", "edit", "copy"] as const) {
  test(`[A64-01] SQLite publication rollback keeps the ${operation} form${operation === "copy" ? " after a lost write reply" : ""}`, async ({
    page,
    request,
  }, testInfo) => {
    const { base, media, marker, executeSql, close } =
      await startStorageRollbackHarness(request);
    try {
      const narrow = operation === "edit";
      await page.setViewportSize({ width: 1276, height: 858 });
      await connectOn(page, base);
      if (narrow) {
        await page
          .getByRole("link", { name: "Configuration", exact: true })
          .click();
        await page
          .getByRole("button", { name: "外观设置", exact: true })
          .click();
        await page.getByRole("radio", { name: /通透浅色/ }).click();
      }
      await page
        .getByRole("link", { name: "Storage management", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: "存储管理" }),
      ).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute(
        "data-appearance-scheme",
        narrow ? "light" : "dark",
      );
      if (narrow) await page.setViewportSize({ width: 390, height: 520 });
      const adding = operation === "add";
      const copying = operation === "copy";
      const sourceId = "source-storage";
      const targetId =
        operation === "edit" ? sourceId : `rollback-${operation}`;
      const input = {
        id: targetId,
        name: `保留输入 ${operation}`,
        rootPath: media,
      };
      const sourceRow = page
        .getByRole("listitem")
        .filter({ hasText: sourceId });
      const form = card(
        page,
        adding ? "添加存储" : copying ? "复制存储" : `编辑存储 ${sourceId}`,
      );
      if (adding) {
        await page.getByRole("button", { name: "+ 添加存储" }).click();
      } else if (copying) {
        await sourceRow.getByLabel("更多操作 Source").click();
        await sourceRow.getByRole("menuitem", { name: "复制" }).click();
      } else {
        await sourceRow.getByRole("button", { name: "编辑 Source" }).click();
      }
      await form.getByLabel("名称 *").fill(input.name);
      if (operation !== "edit") {
        await form.getByLabel("存储 ID *").fill(input.id);
      }
      const next = form.getByRole("button", { name: "下一步" });
      await next.click();
      await form.getByLabel("根路径 *").fill(input.rootPath);
      await next.click();
      await next.click();

      const active = async () =>
        (await (await page.request.get(`${base}/api/storages`)).json()).active;
      const before = await active();
      await executeSql(failActivationAudit);

      const writePath = adding
        ? "/api/storages"
        : `/api/storages/${sourceId}${copying ? "/copy" : ""}`;
      const writeMethod = operation === "edit" ? "PUT" : "POST";
      const writes: string[] = [];
      page.on("request", (outgoing) => {
        const path = new URL(outgoing.url()).pathname;
        if (path.startsWith("/api/storages") && outgoing.method() !== "GET") {
          expect([outgoing.method(), path]).toEqual([writeMethod, writePath]);
          writes.push(outgoing.postDataJSON().submissionId);
        }
      });
      let lostReply: { status: number; receipt: unknown } | undefined;
      if (copying) {
        await page.route(`**${writePath}`, async (route) => {
          if (route.request().method() !== writeMethod || writes.length !== 1)
            return route.continue();
          const upstream = await route.fetch();
          lostReply = {
            status: upstream.status(),
            receipt: await upstream.json(),
          };
          await route.abort("connectionreset");
        });
      }
      const reply = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return copying
          ? url.pathname === "/api/operations/storage-management/submission" &&
              url.searchParams.get("submissionId") === writes[0]
          : url.pathname === writePath &&
              response.request().method() === writeMethod;
      });
      const save = form.getByRole("button", {
        name: "保存",
        exact: true,
      });
      const success = page.getByText(
        `已${adding ? "添加" : copying ? "复制" : "保存"}存储「${input.name}」。`,
        { exact: true },
      );
      const formLayout = () =>
        form
          .locator(
            ".mf-files-drawer-steps, .mf-files-drawer-summary, .mf-modal-footer",
          )
          .evaluateAll((items) =>
            items.map((item) => item.getBoundingClientRect().toJSON()),
          );
      const layout = await formLayout();
      await save.click();
      const failure = form.getByRole("alert", { name: "保存结果" });
      await expect(failure).toBeVisible({ timeout: 7_000 });
      const title = failure.getByText("保存失败", { exact: true });
      const message = failure.getByText(
        "新配置写入失败，本次未生效。请联系部署管理员检查配置数据库的写入权限和磁盘空间，修复后在此卡再次保存。",
        { exact: true },
      );
      const dismiss = failure.getByRole("button", { name: "关闭保存提示" });
      for (const part of [
        failure.getByText("!", { exact: true }),
        title,
        message,
        dismiss,
      ]) {
        await expect(part).toBeInViewport({ ratio: 1 });
      }
      if (narrow) {
        expect(
          await message.evaluate((element) => {
            const text = document.createRange();
            text.selectNodeContents(element);
            return text.getClientRects().length;
          }),
        ).toBeGreaterThan(1);
      }
      expect(await formLayout()).toEqual(layout);
      const rejected = await reply;
      const receipt = {
        submissionId: writes[0],
        state: "NOT_COMMITTED",
        failure: { code: "storage_persistence_failed", status: 503 },
      };
      expect(rejected.status()).toBe(copying ? 200 : 503);
      expect(await rejected.json()).toEqual(receipt);
      if (copying) expect(lostReply).toEqual({ status: 503, receipt });
      expect(writes).toEqual([expect.any(String)]);
      await expect(
        form.getByRole("heading", { name: "确认", exact: true }),
      ).toBeVisible();
      for (const value of Object.values(input)) {
        await expect(form.getByText(value, { exact: true })).toBeVisible();
      }
      await expect(success).toHaveCount(0);
      await expect(page.getByText("操作超时，请以实际页面为准")).toHaveCount(0);
      await expect(
        page.getByRole("listitem").filter({ hasText: input.name }),
      ).toHaveCount(0);
      await expect(
        sourceRow.getByText("Source", { exact: true }),
      ).toBeVisible();
      expect(await active()).toEqual(before);
      expect(await readFile(marker, "utf8")).toBe("unchanged media");
      await page.screenshot({
        path: testInfo.outputPath(`storage-${operation}-rollback.png`),
      });
      await failure.screenshot({
        animations: "disabled",
        path: testInfo.outputPath(`storage-${operation}-notice.png`),
      });

      await dismiss.click();
      await expect(failure).toHaveCount(0);
      for (const value of Object.values(input)) {
        await expect(form.getByText(value, { exact: true })).toBeVisible();
      }
      await executeSql(restoreActivationAudit);
      expect(writes).toHaveLength(1);
      await save.click();
      await expect(form).toHaveCount(0);
      await expect(success).toBeVisible();
      const savedRow = page.getByRole("listitem").filter({ hasText: targetId });
      await expect(savedRow).toContainText(input.name);
      await expect(savedRow).not.toContainText(input.rootPath);
      await savedRow
        .getByRole("button", { name: `查看 ${input.name}` })
        .click();
      const details = card(page, `存储详情 ${input.name}`);
      await expect(
        details.getByText(input.rootPath, { exact: true }),
      ).toBeVisible();
      await details.getByRole("button", { name: "关闭存储详情" }).click();
      await expect(details).toHaveCount(0);
      if (copying) await expect(savedRow).toContainText("已停用");
      expect(writes).toHaveLength(2);
      expect(writes[1]).not.toBe(writes[0]);
      expect(await active()).not.toEqual(before);
      expect(await readFile(marker, "utf8")).toBe("unchanged media");
    } finally {
      await close();
    }
  });
}

test("[Task64.3] lifecycle feedback opens only the reference card for real reference blocks", async ({
  page,
}) => {
  await openStorage(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      path.startsWith("/api/storages/") &&
      ["POST", "DELETE"].includes(request.method())
    ) {
      writes.push(path);
    }
  });
  const more = page.getByLabel("更多操作 Source");
  for (const [action, confirmation, command] of [
    ["停用", "停用存储", "确认停用"],
    ["移除配置", "移除存储配置", "确认移除"],
  ]) {
    await more.click();
    await page.getByRole("menuitem", { name: action }).click();
    const blocked = page.getByRole("alertdialog", {
      name: "仍有启用的库引用 Source",
    });
    await expect(blocked).toBeVisible();
    await expect(blocked).toHaveClass(/mf-reference-block-card/);
    await expect(blocked.getByRole("heading")).toHaveCSS("font-size", "18px");
    const references = blocked.getByRole("region", { name: "存储库引用" });
    await expect(references).toHaveCSS("overflow-y", "auto");
    await expect(references).toHaveCSS("padding-inline-start", "14px");
    await expect(page.locator(".mf-modal-layer")).toHaveCount(1);
    await expect(
      blocked.getByText(/Retirement stability.*已启用/),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: confirmation })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: command })).toHaveCount(0);
    await expect(blocked.getByRole("alert")).toHaveCount(0);
    await blocked.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(blocked).toHaveCount(0);
    await expect(more).toBeFocused();
    // The focused entry opens the same card again from the keyboard.
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: action }).click();
    await expect(
      page.getByRole("alertdialog", { name: "仍有启用的库引用 Source" }),
    ).toBeVisible();
    await page
      .getByRole("alertdialog", { name: "仍有启用的库引用 Source" })
      .getByRole("button", { name: "关闭", exact: true })
      .click();
    await expect(blocked).toHaveCount(0);
    await expect(more).toBeFocused();
  }
  expect(writes).toEqual([]);
});

test("[PATCH-20261215-1] [Task64.3] lifecycle feedback finishes the backdrop fade before moving the list after a real removal", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openStorage(page);
  const id = "native-removal-exit";
  const name = "移除退场测试";
  await page.getByRole("button", { name: "+ 添加存储" }).click();
  await fillLocalCard(page, { id, name, rootPath: "/tmp" });
  await card(page, "添加存储")
    .getByRole("button", { name: "保存", exact: true })
    .click();
  await waitCardDetached(page);

  const row = page.locator("[data-storage-row]").filter({
    has: page.locator(`[id="mf-view-storage-${id}"]`),
  });
  await row.getByLabel(`更多操作 ${name}`).click();
  await row.getByRole("menuitem", { name: "移除配置" }).click();
  const remove = page.getByRole("alertdialog", {
    name: `移除存储配置 ${name}`,
  });
  const confirm = remove.getByRole("button", { name: "确认移除" });
  await expect(confirm).toBeEnabled();
  const writes: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "DELETE") writes.push(path);
  });

  // Observe the production CSS animations from the commit that starts the
  // exit. Detaching early cancels them instead of resolving their completion.
  const actualExit = await remove.evaluateHandle((element) => {
    const layer = element.parentElement!;
    const backdrop = layer.querySelector(".mf-modal-backdrop")!;
    return {
      finished: new Promise<string[]>((resolve) => {
        const observer = new MutationObserver(() => {
          if (!layer.classList.contains("mf-modal-layer-exiting")) return;
          observer.disconnect();
          const animations = [backdrop, element].flatMap((part) =>
            part.getAnimations(),
          );
          void Promise.allSettled(
            animations.map((animation) => animation.finished),
          ).then((results) => resolve(results.map((result) => result.status)));
        });
        observer.observe(layer, { attributeFilter: ["class"] });
      }),
    };
  });
  const neighbor = await row.evaluate(
    (element) =>
      (
        element.nextElementSibling ?? element.previousElementSibling
      )?.querySelector("[id^='mf-view-storage-']")?.id,
  );
  const following = page.locator("[data-storage-row]").filter({
    has: page.locator(`[id="${neighbor}"]`),
  });
  const firstTop = (await following.boundingBox())!.y;
  await startExitSampler(page, {
    removedId: id,
    followingActionId: neighbor!,
  });
  await confirm.click();
  const toast = page.getByText(`已移除「${name}」的配置。`);
  await expect(toast).toBeVisible();
  await waitCardDetached(page);
  expect(await actualExit.evaluate((exit) => exit.finished)).toEqual([
    "fulfilled",
    "fulfilled",
  ]);
  await expect(row).toHaveCount(0);
  await expect
    .poll(() => following.evaluate((element) => element.getAnimations().length))
    .toBe(0);
  const lastTop = (await following.boundingBox())!.y;
  const samples = await readExitSamples(page);
  await testInfo.attach("removal-exit-frames", {
    body: JSON.stringify(samples),
    contentType: "application/json",
  });
  expectExitPlayed(samples);
  expect(
    samples
      .filter((sample) => sample.exiting)
      .every(
        (sample) =>
          sample.removingRowPresent === true &&
          sample.followingRowTop === firstTop,
      ),
  ).toBe(true);
  expect(lastTop).toBeLessThan(firstTop);
  expect(
    samples.some(
      (sample) =>
        sample.followingRowTop !== undefined &&
        sample.followingRowTop > lastTop &&
        sample.followingRowTop < firstTop,
    ),
  ).toBe(true);
  await expect(page.locator(`[id="${neighbor}"]`)).toBeFocused();
  await expect(toast).toBeVisible();
  expect(writes).toEqual([`/api/storages/${id}`]);
});

for (const race of [
  {
    scenario: "removes the target before the confirmation read",
    suffix: "before-read",
    name: "确认读取前并发移除",
    message: "移除未完成：清单中已没有该存储，请查看更新后的清单。",
  },
  {
    scenario: "removes the target after the confirmation read",
    suffix: "after-read",
    name: "确认读取后并发移除",
    message: "移除未完成：清单中已没有该存储，请查看更新后的清单。",
  },
  {
    scenario: "adds another storage after the confirmation read",
    suffix: "changed-version",
    name: "确认读取后配置换版",
    message:
      "移除未完成：生效配置已变化，本次未生效。请核对更新后的清单再操作。",
  },
] as const) {
  test(`[PATCH-20261215-1] [Task64.3] a second session ${race.scenario}`, async ({
    page,
    browser,
  }, testInfo) => {
    const { suffix, name, message } = race;
    const id = `lifecycle-race-${suffix}`;
    const peerId = "lifecycle-race-peer";
    const beforeRead = suffix === "before-read";
    const missing = suffix === "after-read";
    const secondary = await browser.newContext();
    try {
      const other = await secondary.newPage();
      if (!beforeRead) {
        await page.setViewportSize({ width: 390, height: 520 });
      }
      await prepareStorageForConcurrentChange(page, other, id, name);
      if (!beforeRead) {
        await expect(page.locator("html")).toHaveAttribute(
          "data-appearance-scheme",
          "dark",
        );
      }
      const more = page.getByLabel(`更多操作 ${name}`);
      await more.click();
      await page.getByRole("menuitem", { name: "移除配置" }).click();
      const remove = page.getByRole("alertdialog", {
        name: `移除存储配置 ${name}`,
      });
      const confirm = remove.getByRole("button", { name: "确认移除" });
      await expect(confirm).toBeEnabled();
      let writes = 0;
      const receiptReads: string[] = [];
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (
          url.pathname.endsWith(`/storages/${id}`) &&
          request.method() === "DELETE"
        )
          writes += 1;
        if (url.pathname.endsWith("/storage-management/submission"))
          receiptReads.push(url.searchParams.get("submissionId")!);
      });
      let originalId = "";
      let controlledReceiptReads = 0;
      if (!beforeRead && missing) {
        await page.route(
          "**/api/operations/storage-management/submission?*",
          async (route) => {
            controlledReceiptReads += 1;
            const submissionId = new URL(
              route.request().url(),
            ).searchParams.get("submissionId");
            if (controlledReceiptReads === 1) {
              await route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                  state: "UNRESOLVED",
                  submissionId,
                }),
              });
              return;
            }
            await route.continue();
          },
        );
      }
      if (beforeRead) {
        await removeUnreferencedStorage(other, id, name);
      } else {
        await page.route(`**/api/storages/${id}`, async (route) => {
          originalId = route.request().postDataJSON().submissionId;
          if (missing) {
            await removeUnreferencedStorage(other, id, name);
          } else {
            await other.getByRole("button", { name: "+ 添加存储" }).click();
            await fillLocalCard(other, {
              id: peerId,
              name: "并发新增归档盘",
              rootPath: "/tmp",
            });
            await card(other, "添加存储")
              .getByRole("button", { name: "保存", exact: true })
              .click();
            await expect(
              other.getByRole("listitem").filter({ hasText: peerId }),
            ).toBeVisible();
          }
          const rejected = await route.fetch();
          expect(rejected.status()).toBe(missing ? 404 : 409);
          expect(await rejected.json()).toMatchObject({
            state: "NOT_COMMITTED",
            failure: {
              code: missing ? "storage_not_found" : "storage_remove_stale",
            },
          });
          if (missing) await route.abort("connectionreset");
          else await route.fulfill({ response: rejected });
        });
      }
      const presentation = await page.evaluateHandle(
        (message) => ({
          shownWithCard: new Promise<boolean>((resolve) => {
            const observer = new MutationObserver(() => {
              const feedback = document.querySelector(
                ".mf-storage-success-feedback.is-corner",
              );
              if (!feedback?.textContent?.includes(message)) return;
              observer.disconnect();
              resolve(document.querySelector(".mf-modal-layer") !== null);
            });
            observer.observe(document.body, { childList: true, subtree: true });
          }),
        }),
        message,
      );
      await confirm.click();
      await waitCardDetached(page);
      const toast = page.getByText(message, { exact: true });
      await expect(toast).toBeVisible();
      await expect(toast).toHaveCount(1);
      expect(await presentation.evaluate((state) => state.shownWithCard)).toBe(
        false,
      );
      const row = page.getByRole("listitem").filter({ hasText: id });
      if (beforeRead || missing) {
        await expect(row).toHaveCount(0);
      } else {
        await expect(row).toBeVisible();
        await expect(
          page.getByRole("listitem").filter({ hasText: peerId }),
        ).toBeVisible();
      }
      await expect(page.getByText(/^已核对：|^已移除/)).toHaveCount(0);
      expect(writes).toBe(1);
      if (!beforeRead && missing) {
        // Direct refusal dropped after an unresolved read: every lookup uses
        // the original submission, confirmation stops polling, and only one
        // DELETE travelled.
        expect(receiptReads.length).toBeGreaterThanOrEqual(2);
        expect(receiptReads.every((id) => id === originalId)).toBe(true);
        const confirmedReads = receiptReads.length;
        await page.waitForTimeout(1_200);
        expect(receiptReads).toHaveLength(confirmedReads);
        expect(controlledReceiptReads).toBeGreaterThanOrEqual(2);
      } else {
        // A direct reply settles the command; any lookup started before that
        // delayed reply used this exact submission and polling then stops.
        expect(receiptReads.length).toBeLessThanOrEqual(1);
        expect(
          receiptReads.every((id) => originalId === "" || id === originalId),
        ).toBe(true);
        const directReads = receiptReads.length;
        await page.waitForTimeout(1_200);
        expect(receiptReads).toHaveLength(directReads);
      }
      if (!beforeRead) {
        await page.screenshot({
          animations: "disabled",
          path: testInfo.outputPath(`refusal-dark-390x520-${suffix}.png`),
        });
      }
    } finally {
      await secondary.close();
    }
  });
}

test("[Task64.3] a rejected lifecycle write returns to the list after signing in again", async ({
  page,
}) => {
  await openStorage(page);
  const id = "lifecycle-session-expiry";
  const name = "启停登录恢复";
  await page.getByRole("button", { name: "+ 添加存储" }).click();
  await fillLocalCard(page, { id, name, rootPath: "/tmp" });
  await card(page, "添加存储")
    .getByRole("button", { name: "保存", exact: true })
    .click();
  const more = page.getByLabel(`更多操作 ${name}`);
  await more.click();
  await page.getByRole("menuitem", { name: "停用" }).click();
  const disable = card(page, `停用存储 ${name}`);
  const revision = (await (await page.request.get("/api/storages")).json())
    .active.revisionId;
  const path = `**/api/storages/${id}/disable`;
  let writes = 0;
  await page.route(path, async (route) => {
    writes += 1;
    const expired = await page.request.post("/api/auth/logout", {
      data: {},
      headers: { Origin: new URL(page.url()).origin },
    });
    expect(expired.ok()).toBe(true);
    const refused = await route.fetch();
    expect(refused.status()).toBe(401);
    await route.fulfill({ response: refused });
  });
  await disable.getByRole("button", { name: "确认停用" }).click();
  // A definite 401 goes directly to formal sign-in; no second "Sign in again"
  // control is required.
  await expect(page.getByText("本次未执行。")).toBeVisible();
  await submitSignIn(page, "admin");
  await expect(disable).toHaveCount(0);
  await expect(more).toBeVisible();
  await more.click();
  await page.getByRole("menuitem", { name: "停用" }).click();
  await expect(disable.getByRole("button", { name: "确认停用" })).toBeEnabled();
  expect(writes).toBe(1);
  expect(
    (await (await page.request.get("/api/storages")).json()).active.revisionId,
  ).toBe(revision);
});

test("[Task64.1] opens complete Add, Edit and Copy forms after closing a failed read and reopening", async ({
  page,
}) => {
  await openStorage(page);
  const add = page.getByRole("button", { name: "+ 添加存储" });
  const edit = page.getByRole("button", { name: "编辑 Source" });
  const more = page.getByLabel("更多操作 Source");
  const layer = page.locator(".mf-modal-layer");
  const table = page.locator('.mf-workspace-card-list[aria-label="存储清单"]');
  const background = () =>
    table.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        box: [rect.x, rect.y, rect.width, rect.height],
        scroll: window.scrollY,
        overflow: document.body.style.overflow,
        inert: element.closest("[inert]") !== null,
      };
    });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/storages") && request.method() !== "GET") {
      writes.push(request.method());
    }
  });

  for (const attempt of [
    {
      path: /\/api\/storages$/,
      entry: add,
      name: "添加存储",
      openingName: "添加存储",
      expectedName: "",
    },
    {
      path: /\/api\/storages\/source-storage\/edit$/,
      entry: edit,
      name: "编辑存储 source-storage",
      openingName: "编辑存储",
      expectedName: "Source",
    },
    {
      path: /\/api\/operations\/storage-management\/inventory\?q=source-storage-copy/,
      entry: more,
      name: "复制存储",
      openingName: "复制存储",
      expectedName: "Source（副本）",
    },
  ]) {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(attempt.path, async (route) => {
      await held;
      await route.fulfill({
        status: 503,
        json: { error: { code: "service_unavailable" } },
      });
    });
    const open = async () => {
      await attempt.entry.click();
      if (attempt.entry === more) {
        await page.getByRole("menuitem", { name: "复制" }).click();
      }
    };
    await attempt.entry.scrollIntoViewIfNeeded();
    const before = await background();
    try {
      const requested = page.waitForRequest(attempt.path);
      await open();
      await requested;
      // Inside the first half second the list keeps its exact geometry and
      // no process is painted for this entry.
      await expect(page.getByText(/正在读取|正在更新清单/)).toHaveCount(0);
      await expect(attempt.entry).toBeEnabled();
    } finally {
      release();
    }
    // The same entry's compact card reports the read failure in place, and
    // closing it returns to that entry.
    const failed = card(page, attempt.openingName);
    await expect(failed.getByRole("alert")).toHaveText("加载失败");
    await failed.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(layer).toHaveCount(0);
    await expect(attempt.entry).toBeFocused();
    expect(await background()).toEqual(before);
    await page.unroute(attempt.path);

    await open();
    const form = card(page, attempt.name);
    await expect(form.getByLabel("名称 *")).toHaveValue(attempt.expectedName, {
      timeout: 5_000,
    });
    await expect(layer).toHaveCount(1);
    if (attempt.entry === more) {
      await expect(form.getByLabel("存储 ID *")).toHaveValue(
        /^source-storage-copy/,
      );
      const next = form.getByRole("button", { name: "下一步" });
      await next.click();
      await next.click();
      const enabled = form.getByRole("checkbox", { name: /状态/ });
      await expect(enabled).toBeDisabled();
      await expect(enabled).not.toBeChecked();
    }
    await form.getByRole("button", { name: "取消" }).click();
    await expect(layer).toHaveCount(0);
    await expect(attempt.entry).toBeFocused();
  }
  expect(writes).toEqual([]);
});

test("[Task64.1] opens a complete detail after the read and discards a cancelled view", async ({
  page,
}) => {
  await openStorage(page);
  const path =
    /\/api\/operations\/storage-management\/storage\/source-storage$/;
  const checkPath =
    /\/api\/operations\/storage-management\/storage\/source-storage\/check$/;
  let releaseDetail = () => {};
  const pendingDetail = new Promise<void>((resolve) => {
    releaseDetail = resolve;
  });
  await page.route(path, () => pendingDetail, { times: 1 });
  let checks = 0;
  page.on("request", (request) => {
    if (checkPath.test(request.url()) && request.method() === "POST")
      checks += 1;
  });
  const view = page.getByRole("button", { name: "查看 Source" });
  const details = card(page, "存储详情 Source");
  const requested = page.waitForRequest(path);
  await view.click();
  await requested;
  const cancelled = page.waitForEvent("requestfailed", {
    predicate: (request) => path.test(request.url()),
  });
  try {
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await cancelled;
  } finally {
    releaseDetail();
  }

  // Clicking the same entry again issues a fresh detail read; the cancelled
  // response never created a card or admitted a check.
  await expect(details).toHaveCount(0);
  expect(checks).toBe(0);
  const completion = page.waitForResponse(checkPath);
  await view.click();
  await expect(details.getByText("基本信息", { exact: true })).toBeVisible();
  await expect(details.getByText("引用情况", { exact: true })).toBeVisible();
  await completion;
  expect(checks).toBe(1);
  await expect(details.getByRole("status")).toHaveCount(0);
  await details.getByRole("button", { name: "关闭存储详情" }).click();
  await expect(details).toHaveCount(0);
  await expect(view).toBeFocused();
});

test("More is keyboard reachable, row-anchored and returns focus on Escape", async ({
  page,
}) => {
  await openStorage(page);
  const invoker = page.getByLabel("更多操作 Source");
  await invoker.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "复制" })).toBeFocused();
  const menuBox = await menu.boundingBox();
  const viewport = page.viewportSize();
  expect(menuBox).not.toBeNull();
  expect(menuBox?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect(menuBox?.y ?? -1).toBeGreaterThanOrEqual(0);
  expect((menuBox?.x ?? 0) + (menuBox?.width ?? 0)).toBeLessThanOrEqual(
    viewport?.width ?? 0,
  );
  expect((menuBox?.y ?? 0) + (menuBox?.height ?? 0)).toBeLessThanOrEqual(
    viewport?.height ?? 0,
  );
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(invoker).toBeFocused();
});

interface ExitFrameSample {
  readonly at: number;
  readonly exiting: boolean;
  readonly cardOpacity: number | null;
  readonly backdropOpacity: number | null;
  readonly removingRowPresent?: boolean;
  readonly followingRowTop?: number;
}

interface ExitSampler {
  readonly samples: ExitFrameSample[];
}

/**
 * Record real animation frames from the shared modal card and backdrop, so a
 * missing or invisible exit becomes visible instead of being hidden by a
 * settled final screenshot. Removal also observes its row and a following row.
 */
async function startExitSampler(
  page: Page,
  movement?: { removedId: string; followingActionId: string },
): Promise<void> {
  await page.evaluate((movement) => {
    const samples: ExitFrameSample[] = [];
    const started = performance.now();
    const stopped = false;
    const tick = () => {
      const layer = document.querySelector<HTMLElement>(".mf-modal-layer");
      const card = document.querySelector<HTMLElement>(".mf-modal-card");
      const backdrop =
        document.querySelector<HTMLElement>(".mf-modal-backdrop");
      samples.push({
        at: performance.now() - started,
        exiting: layer?.classList.contains("mf-modal-layer-exiting") ?? false,
        cardOpacity:
          card === null ? null : Number(getComputedStyle(card).opacity),
        backdropOpacity:
          backdrop === null ? null : Number(getComputedStyle(backdrop).opacity),
        ...(movement === undefined
          ? {}
          : {
              removingRowPresent:
                document.getElementById(
                  `mf-view-storage-${movement.removedId}`,
                ) !== null,
              followingRowTop: document
                .getElementById(movement.followingActionId)
                ?.closest("[data-storage-row]")
                ?.getBoundingClientRect().top,
            }),
      });
      if (!stopped && performance.now() - started < 1_500) {
        requestAnimationFrame(tick);
      }
    };
    (window as unknown as { __exitSampler: ExitSampler }).__exitSampler = {
      samples,
    };
    requestAnimationFrame(tick);
  }, movement);
}

async function readExitSamples(page: Page): Promise<ExitFrameSample[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __exitSampler: ExitSampler }).__exitSampler
        .samples,
  );
}

/** The card is fully unmounted after its coordinated exit has finished. */
async function waitCardDetached(page: Page): Promise<void> {
  await page.locator(".mf-modal-layer").waitFor({ state: "detached" });
}

/**
 * The shared exit actually played: several frames show the exiting layer with
 * the card and backdrop fading from a visible opacity towards the background.
 */
function expectExitPlayed(samples: ExitFrameSample[]): void {
  const exiting = samples.filter((sample) => sample.exiting);
  expect(exiting.length).toBeGreaterThan(1);
  const first = exiting[0];
  const last = exiting[exiting.length - 1];
  expect(first.cardOpacity).not.toBeNull();
  expect(first.cardOpacity ?? 0).toBeGreaterThan(0);
  expect(last.cardOpacity ?? 1).toBeLessThan(first.cardOpacity ?? 1);
  expect(last.backdropOpacity ?? 1).toBeLessThan(first.backdropOpacity ?? 1);
}

function storageMutations(requests: string[]): string[] {
  return requests.filter(
    (entry) =>
      entry.startsWith("POST") ||
      entry.startsWith("PUT") ||
      entry.startsWith("DELETE"),
  );
}

test("[PATCH-20261213-1] rejection and reread overlays keep the message, actions and close control in one stable row", async ({
  page,
}) => {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 520 },
  ]) {
    await page.setViewportSize(viewport);
    await openStorage(page);
    await page.getByRole("button", { name: "+ 添加存储" }).click();
    const form = card(page, "添加存储");
    await fillLocalCard(page, {
      id: "source-storage",
      name: "浮层核对存储",
      rootPath: "/tmp",
    });
    await form.getByRole("button", { name: "保存", exact: true }).click();

    // A confirmed rejection keeps its reason and its close control in the
    // floating layer without moving the form or the footer.
    const rejected = form.locator(".mf-storage-save-layer");
    await expect(rejected.getByText(/此标识符已存在/)).toBeVisible();
    await expect(
      rejected.getByRole("button", { name: "关闭保存提示" }),
    ).toBeVisible();
    const rejectedBox = await rejected.boundingBox();
    const rejectedClose = await rejected
      .getByRole("button", { name: "关闭保存提示" })
      .boundingBox();
    expect(rejectedBox).not.toBeNull();
    expect(rejectedClose).not.toBeNull();
    expect(rejectedClose!.x + rejectedClose!.width).toBeLessThanOrEqual(
      rejectedBox!.x + rejectedBox!.width + 1,
    );
    expect(rejectedClose!.x).toBeGreaterThan(rejectedBox!.x + 24);

    await rejected.getByRole("button", { name: "关闭保存提示" }).click();
    await form.getByRole("button", { name: "取消" }).click();
    const discardRejected = page.getByRole("button", { name: "放弃并关闭" });
    await expect(discardRejected).toBeVisible();
    await discardRejected.click();
    await expect(form).toHaveCount(0);

    // A changed Active adds the explicit reread action beside the same close
    // control; both stay inside the layer at this viewport.
    await page.getByRole("button", { name: "+ 添加存储" }).click();
    const rereadForm = card(page, "添加存储");
    await fillLocalCard(page, {
      id: `overlay-read-${viewport.width}`,
      name: "浮层重读存储",
      rootPath: "/tmp",
    });
    await page.route("**/api/storages", async (route) => {
      if (route.request().method() === "POST") {
        const submitted = JSON.parse(route.request().postData() ?? "{}");
        await route.fulfill({
          status: 409,
          json: {
            state: "NOT_COMMITTED",
            submissionId: submitted.submissionId,
            failure: {
              status: 409,
              code: "configuration_version_conflict",
            },
          },
        });
        return;
      }
      await route.continue();
    });
    await rereadForm.getByRole("button", { name: "保存", exact: true }).click();
    const rereadLayer = rereadForm.locator(".mf-storage-form-feedback");
    await expect(
      rereadLayer.getByRole("button", { name: "重新读取" }),
    ).toBeEnabled();
    // The reread stage keeps the design's hierarchy: the independent icon,
    // one bold title and the reason below it.
    await expect(rereadLayer.getByText("!", { exact: true })).toBeVisible();
    const rereadTitle = rereadLayer.getByText("保存失败", { exact: true });
    await expect(rereadTitle).toHaveJSProperty("tagName", "STRONG");
    await expect(
      rereadLayer.getByText(/Active 配置在打开表单后已变化/),
    ).toBeVisible();
    await expect(
      rereadLayer.getByRole("button", { name: "关闭保存提示" }),
    ).toBeVisible();
    const layerBox = await rereadLayer.boundingBox();
    const actionBox = await rereadLayer
      .getByRole("button", { name: "重新读取" })
      .boundingBox();
    const closeBox = await rereadLayer
      .getByRole("button", { name: "关闭保存提示" })
      .boundingBox();
    expect(layerBox).not.toBeNull();
    expect(actionBox).not.toBeNull();
    expect(closeBox).not.toBeNull();
    // The design widths: 432px on the desktop card and 362px inside the
    // narrow card, inset evenly instead of filling the column.
    expect(Math.round(layerBox!.width)).toBe(
      viewport.width === 390 ? 362 : 432,
    );
    expect(actionBox!.y).toBeGreaterThan(layerBox!.y);
    expect(closeBox!.x).toBeGreaterThan(actionBox!.x + actionBox!.width - 1);
    expect(closeBox!.x + closeBox!.width).toBeLessThanOrEqual(
      layerBox!.x + layerBox!.width + 1,
    );
    expect(
      await rereadLayer.evaluate(
        (element) => element.scrollHeight <= element.clientHeight + 1,
      ),
    ).toBe(true);

    await rereadLayer.getByRole("button", { name: "关闭保存提示" }).click();
    await page.unroute("**/api/storages");
    await rereadForm.getByRole("button", { name: "取消" }).click();
    const discard = page.getByRole("button", { name: "放弃并关闭" });
    await expect(discard).toBeVisible();
    await discard.click();
    await expect(rereadForm).toHaveCount(0);
  }
});

test("closes view, add and edit cards through the shared visible exit", async ({
  page,
}) => {
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (
      ["POST", "PUT", "DELETE", "PATCH"].includes(request.method()) &&
      request.url().includes("/api/storages")
    ) {
      mutations.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  await page.setViewportSize({ width: 1536, height: 1024 });
  await openStorage(page);

  // 查看 closes from its real close control through the same visible exit as
  // the Automation baseline, then hands focus back to the invoking row entry.
  const viewEntry = page.getByRole("button", { name: "查看 Source" });
  await viewEntry.click();
  const detail = card(page, "存储详情 Source");
  await expect(detail).toBeVisible();
  await startExitSampler(page);
  await detail.getByRole("button", { name: "关闭存储详情" }).click();
  await waitCardDetached(page);
  expectExitPlayed(await readExitSamples(page));
  await expect(viewEntry).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => document.body.style.overflow))
    .toBe("");

  // 添加 cancels through the same exit with the invoking entry restored.
  const addEntry = page.getByRole("button", { name: "+ 添加存储" });
  await addEntry.click();
  const add = card(page, "添加存储");
  await expect(add).toBeVisible();
  await startExitSampler(page);
  await add.getByRole("button", { name: "取消" }).click();
  await waitCardDetached(page);
  expectExitPlayed(await readExitSamples(page));
  await expect(addEntry).toBeFocused();

  // 编辑 cancels through the same exit on the desktop viewport.
  const editEntry = page.getByRole("button", { name: "编辑 Source" });
  await editEntry.click();
  const edit = card(page, "编辑存储 source-storage");
  await expect(edit).toBeVisible();
  await startExitSampler(page);
  await edit.getByRole("button", { name: "取消" }).click();
  await waitCardDetached(page);
  expectExitPlayed(await readExitSamples(page));
  await expect(editEntry).toBeFocused();
  expect(storageMutations(mutations)).toEqual([]);

  // The narrow viewport keeps the same coordinated exit for the edit card.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(editEntry).toBeVisible();
  await editEntry.click();
  const narrowEdit = card(page, "编辑存储 source-storage");
  await expect(narrowEdit).toBeVisible();
  await startExitSampler(page);
  await narrowEdit.getByRole("button", { name: "取消" }).click();
  await waitCardDetached(page);
  expectExitPlayed(await readExitSamples(page));
  await expect(editEntry).toBeFocused();
  expect(storageMutations(mutations)).toEqual([]);
});

test("closes storage cards immediately under reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openStorage(page);

  const viewEntry = page.getByRole("button", { name: "查看 Source" });
  await viewEntry.click();
  const detail = card(page, "存储详情 Source");
  await expect(detail).toBeVisible();
  await startExitSampler(page);
  await detail.getByRole("button", { name: "关闭存储详情" }).click();
  await waitCardDetached(page);
  // The reduced-motion preference closes without a visible fade: no frame
  // shows the card or backdrop at a partial opacity.
  const samples = await readExitSamples(page);
  expect(
    samples.filter(
      (sample) =>
        (sample.cardOpacity !== null &&
          sample.cardOpacity > 0 &&
          sample.cardOpacity < 1) ||
        (sample.backdropOpacity !== null &&
          sample.backdropOpacity > 0 &&
          sample.backdropOpacity < 1),
    ),
  ).toEqual([]);
  await expect(viewEntry).toBeFocused();

  // The Add card closes immediately through the same preference.
  const addEntry = page.getByRole("button", { name: "+ 添加存储" });
  await addEntry.click();
  const add = card(page, "添加存储");
  await expect(add).toBeVisible();
  await add.getByRole("button", { name: "取消" }).click();
  await expect(add).toHaveCount(0);
  await expect(addEntry).toBeFocused();
});

test("reopening after a completed exit shows a fresh stable card", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 1024 });
  await openStorage(page);
  const viewEntry = page.getByRole("button", { name: "查看 Source" });
  await viewEntry.click();
  const detail = card(page, "存储详情 Source");
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "关闭存储详情" }).click();
  await waitCardDetached(page);
  // An immediate reopen after the finished exit starts a fresh card with the
  // real detail content again, and closes through the same path once more.
  await viewEntry.click();
  const reopened = card(page, "存储详情 Source");
  await expect(reopened).toBeVisible();
  await expect(reopened.getByText("引用情况")).toBeVisible();
  await reopened.getByRole("button", { name: "关闭存储详情" }).click();
  await expect(reopened).toHaveCount(0);
  await expect(viewEntry).toBeFocused();
});

test("a slow copy shares one eight-second opening deadline across its reads", async ({
  page,
}) => {
  await openStorage(page);
  await page.clock.install();
  const projection = /\/api\/storages\/source-storage\/edit$/;
  const lookup =
    /\/api\/operations\/storage-management\/inventory\?q=source-storage-copy/;
  const more = page.getByLabel("更多操作 Source");
  const layers = page.locator(".mf-modal-layer");
  const compact = card(page, "复制存储");
  let releaseProjection!: () => void;
  const first = new Promise<void>((resolve) => {
    releaseProjection = resolve;
  });
  let releaseLookup!: () => void;
  const second = new Promise<void>((resolve) => {
    releaseLookup = resolve;
  });
  await page.route(
    projection,
    async (route) => {
      await first;
      await route.continue();
    },
    { times: 1 },
  );
  await page.route(
    lookup,
    async (route) => {
      const response = await route.fetch();
      await second;
      await route.fulfill({ response }).catch(() => {});
    },
    { times: 1 },
  );

  try {
    const started = page.waitForRequest(projection);
    await more.click();
    await page.getByRole("menuitem", { name: "复制" }).click();
    await started;
    const box = await more.boundingBox();
    await page.clock.fastForward(450);
    // The first half second painted nothing at all.
    await expect(layers).toHaveCount(0);
    await page.clock.fastForward(4_500);
    // A slow read paints the same entry's compact loading card once.
    await expect(compact.getByRole("status")).toHaveText("加载中");
    expect(await more.boundingBox()).toEqual(box);
    const next = page.waitForRequest(lookup);
    releaseProjection();
    await next;
    await expect(compact.getByRole("status")).toHaveText("加载中");
    // The second read shares the first deadline: the same card reports the
    // timeout, and the late lookup answer never opens the copy form.
    await page.clock.fastForward(3_200);
    await expect(compact.getByRole("alert")).toHaveText("加载超时");
    await compact.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(layers).toHaveCount(0);
    await expect(more).toBeFocused();
  } finally {
    releaseProjection();
    releaseLookup();
  }
});

test("[PATCH-20261215-1] [Task64.1] opens one detail card fast, slow, failed and timed out", async ({
  page,
}) => {
  await openStorage(page);
  const path =
    /\/api\/operations\/storage-management\/storage\/source-storage$/;
  const checkPath =
    /\/api\/operations\/storage-management\/storage\/source-storage\/check$/;
  const view = page.getByRole("button", { name: "查看 Source" });
  const layers = page.locator(".mf-modal-layer");
  const compact = card(page, "查看存储");
  const checks: string[] = [];
  page.on("request", (request) => {
    if (checkPath.test(request.url()) && request.method() === "POST") {
      checks.push(request.url());
    }
  });

  // A fast read opens the complete detail directly, with no compact stage.
  const firstCheck = page.waitForResponse(checkPath);
  await view.click();
  const details = card(page, "存储详情 Source");
  await expect(details.getByText("基本信息", { exact: true })).toBeVisible();
  await expect(details.getByText("引用情况", { exact: true })).toBeVisible();
  await firstCheck;
  await expect(details.getByRole("status")).toHaveCount(0);
  await details.getByRole("button", { name: "关闭存储详情" }).click();
  await expect(layers).toHaveCount(0);
  await expect(view).toBeFocused();
  expect(checks).toHaveLength(1);

  // A slow read paints one compact loading card and hands the same card over
  // to the complete details after its minimum wait.
  let releaseSlow = () => {};
  const held = new Promise<void>((resolve) => {
    releaseSlow = resolve;
  });
  const slowHeld = page.waitForResponse(path);
  await page.route(
    path,
    async (route) => {
      await held;
      await route.continue();
    },
    { times: 1 },
  );
  const slowRequest = page.waitForRequest(path);
  const started = Date.now();
  await view.click();
  await slowRequest;
  await expect(compact.getByRole("status")).toHaveText("加载中");
  expect(Date.now() - started).toBeGreaterThanOrEqual(400);
  await page.screenshot({
    path: testInfoOutput(page, "detail-loading"),
  });
  releaseSlow();
  await slowHeld;
  await page.unroute(path);
  await expect(
    card(page, "存储详情 Source").getByText("基本信息", { exact: true }),
  ).toBeVisible({ timeout: 6_000 });
  expect(Date.now() - started).toBeGreaterThanOrEqual(1_000);
  await expect(page.locator("[data-modal-card]")).toHaveCount(1);
  await page.screenshot({
    path: testInfoOutput(page, "detail-handoff"),
    animations: "disabled",
  });
  await card(page, "存储详情 Source")
    .getByRole("button", { name: "关闭存储详情" })
    .click();
  await expect(layers).toHaveCount(0);

  // An explicit read failure is the same compact card with its failure mark;
  // closing it admits no check and reopening reads again.
  await page.route(
    path,
    async (route) => {
      await route.fulfill({
        status: 503,
        json: { error: { code: "service_unavailable" } },
      });
    },
    { times: 1 },
  );
  const beforeFailure = checks.length;
  await view.click();
  await expect(compact.getByRole("alert")).toHaveText("加载失败");
  await page.screenshot({
    path: testInfoOutput(page, "detail-failed"),
    animations: "disabled",
  });
  await expect(details.getByText("基本信息", { exact: true })).toHaveCount(0);
  await compact.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(layers).toHaveCount(0);
  await expect(view).toBeFocused();
  expect(checks).toHaveLength(beforeFailure);
});

test("[Task64.1] reports a detail read timeout and drops its late answer", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openStorage(page);
  await page.clock.install();
  const path =
    /\/api\/operations\/storage-management\/storage\/source-storage$/;
  let releaseLate = () => {};
  const held = new Promise<void>((resolve) => {
    releaseLate = resolve;
  });
  await page.route(path, async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response }).catch(() => {});
  });
  const view = page.getByRole("button", { name: "查看 Source" });
  const compact = card(page, "查看存储");
  await view.click();
  await page.clock.fastForward(8_100);
  await expect(compact.getByRole("alert")).toHaveText("加载超时");
  await page.screenshot({
    path: testInfoOutput(page, "detail-timeout"),
    animations: "disabled",
  });
  releaseLate();
  await page.unroute(path);
  await expect(compact.getByRole("alert")).toHaveText("加载超时");
  await compact.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.locator(".mf-modal-layer")).toHaveCount(0);
  await expect(view).toBeFocused();
});

/** Durable per-test screenshot path under the Playwright output directory. */
function testInfoOutput(page: Page, name: string): string {
  return `test-results/64-1-developer/${name}-${page.viewportSize()?.width ?? 0}.png`;
}

test("[Task64.1] keeps the compact opening card readable on narrow, short and light views", async ({
  page,
}, testInfo) => {
  await openStorage(page);
  const path =
    /\/api\/operations\/storage-management\/storage\/source-storage$/;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    path,
    async (route) => {
      await held;
      await route.continue();
    },
    { times: 1 },
  );
  const view = page.getByRole("button", { name: "查看 Source" });
  const compact = card(page, "查看存储");
  const request = page.waitForRequest(path);
  await view.click();
  await request;
  await expect(compact.getByRole("status")).toHaveText("加载中");

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 520 },
    { width: 390, height: 300 },
  ]) {
    await page.setViewportSize(viewport);
    const box = await compact.boundingBox();
    expect(box).not.toBeNull();
    expect((box?.width ?? 0) <= viewport.width).toBe(true);
    expect((box?.height ?? 0) <= viewport.height).toBe(true);
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
      viewport.width,
    );
    await page.screenshot({
      path: testInfo.outputPath(
        `compact-${viewport.width}x${viewport.height}.png`,
      ),
      animations: "disabled",
    });
    // One close control stays visible at every size.
    await expect(
      compact.getByRole("button", { name: "关闭", exact: true }),
    ).toBeVisible();
  }

  // Finish the held read before leaving this page, then compare the same
  // compact stage under the light appearance tokens.
  const settled = page.waitForResponse(path);
  release();
  await settled;
  await page.unroute(path);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/configuration?panel=appearance");
  await page.getByRole("radio", { name: /通透浅色/ }).click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-appearance-scheme",
    "light",
  );
  await page.goto("/storage");
  await expect(page.getByRole("heading", { name: "存储管理" })).toBeVisible();
  let releaseLight = () => {};
  const heldLight = new Promise<void>((resolve) => {
    releaseLight = resolve;
  });
  await page.route(path, async (route) => {
    await heldLight;
    await route.continue();
  });
  await page.getByRole("button", { name: "查看 Source" }).click();
  await expect(compact.getByRole("status")).toHaveText("加载中");
  await page.screenshot({
    path: testInfo.outputPath("compact-light.png"),
    animations: "disabled",
  });
  releaseLight();
  await expect(
    card(page, "存储详情 Source").getByText("基本信息", { exact: true }),
  ).toBeVisible({ timeout: 6_000 });
  await page.unroute(path);
});

async function chooseLifecycleAction(
  page: Page,
  more: Locator,
  action: "停用" | "移除配置",
): Promise<void> {
  await more.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "复制" })).toBeFocused();
  await page.keyboard.press("Tab");
  if (action === "移除配置") await page.keyboard.press("Tab");
  await expect(menu.getByRole("menuitem", { name: action })).toBeFocused();
  await page.keyboard.press("Enter");
}

async function escapeToMore(page: Page, more: Locator): Promise<void> {
  await page.keyboard.press("Escape");
  await waitCardDetached(page);
  await expect(more).toBeFocused();
}

test("[PATCH-20261215-1] [Task64.1] keeps the keyboard inside the referenced lifecycle card across opening outcomes", async ({
  page,
}) => {
  await openStorage(page);
  const path = /\/api\/storages\/source-storage\/edit$/;
  const more = page.getByLabel("更多操作 Source");
  const compact = card(page, "停用存储 Source");
  const dismiss = compact.getByRole("button", { name: "关闭", exact: true });
  const blocked = page.getByRole("alertdialog", {
    name: "仍有启用的库引用 Source",
  });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/api/storages")) {
      writes.push(request.method());
    }
  });

  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    path,
    async (route) => {
      const response = await route.fetch();
      await held;
      await route.fulfill({ response }).catch(() => {});
    },
    { times: 1 },
  );

  const started = Date.now();
  await chooseLifecycleAction(page, more, "停用");
  await expect(compact.getByRole("status")).toHaveText("加载中");
  expect(Date.now() - started).toBeGreaterThanOrEqual(400);
  await expect(
    compact.getByRole("button", { name: "关闭停用存储" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dismiss).toBeFocused();
  release();
  await expect(blocked.getByText(/本次未停用/)).toBeVisible({ timeout: 6_000 });
  expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  await expect(page.locator("[data-modal-card]")).toHaveCount(1);
  await expect(
    blocked.getByRole("button", { name: "关闭", exact: true }),
  ).toBeFocused();
  await escapeToMore(page, more);

  await page.route(
    path,
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: "service_unavailable" } },
      }),
    { times: 1 },
  );
  await chooseLifecycleAction(page, more, "停用");
  await expect(compact.getByRole("alert")).toHaveText("加载失败");
  await expect(
    compact.getByRole("button", { name: "关闭停用存储" }),
  ).toBeFocused();
  await escapeToMore(page, more);

  await page.clock.install();
  let releaseLate = () => {};
  const late = new Promise<void>((resolve) => {
    releaseLate = resolve;
  });
  await page.route(
    path,
    async (route) => {
      const response = await route.fetch();
      await late;
      await route.fulfill({ response }).catch(() => {});
    },
    { times: 1 },
  );
  const requested = page.waitForRequest(path);
  await chooseLifecycleAction(page, more, "停用");
  await requested;
  await page.clock.fastForward(8_100);
  await expect(compact.getByRole("alert")).toHaveText("加载超时");
  await expect(
    compact.getByRole("button", { name: "关闭停用存储" }),
  ).toBeFocused();
  releaseLate();
  await escapeToMore(page, more);

  // Reopen from the returned keyboard focus and let the fresh read finish fast.
  await chooseLifecycleAction(page, more, "停用");
  await expect(
    blocked.getByRole("button", { name: "关闭仍有启用的库引用" }),
  ).toBeFocused();
  await expect(blocked.getByRole("button", { name: "确认停用" })).toHaveCount(
    0,
  );
  await escapeToMore(page, more);
  expect(writes).toEqual([]);
});

/** Sample the one opening card frame by frame while a handoff plays. */
interface OpeningFrame {
  readonly t: number;
  readonly w: number | null;
  readonly h: number | null;
  readonly leaving: number | null;
  readonly entering: number | null;
  readonly cards: number;
}

async function sampleOpeningFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    const frames: unknown[] = [];
    const started = performance.now();
    const tick = () => {
      const opening = document.querySelector<HTMLElement>(
        ".mf-card-opening-surface",
      );
      const card = opening?.closest<HTMLElement>(".mf-modal-card");
      if (card !== null && card !== undefined) {
        const rect = card.getBoundingClientRect();
        const leaving = document.querySelector<HTMLElement>(
          ".mf-card-opening-status.is-leaving",
        );
        const entering = document.querySelector<HTMLElement>(
          ".mf-card-opening-content.is-entering",
        );
        frames.push({
          t: Math.round(performance.now() - started),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
          leaving:
            leaving === null ? null : Number(getComputedStyle(leaving).opacity),
          entering:
            entering === null
              ? null
              : Number(getComputedStyle(entering).opacity),
          cards: document.querySelectorAll(".mf-modal-card").length,
        });
      }
      if (performance.now() - started < 4_000) requestAnimationFrame(tick);
    };
    (window as unknown as { __openingFrames: unknown[] }).__openingFrames =
      frames;
    requestAnimationFrame(tick);
  });
}

async function readOpeningFrames(page: Page): Promise<OpeningFrame[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __openingFrames: OpeningFrame[] })
        .__openingFrames,
  );
}

function expectContinuousHandoff(frames: OpeningFrame[]) {
  const start = frames.findIndex((frame) => frame.leaving !== null);
  expect(start).toBeGreaterThan(0);
  const lastLoading = frames[start - 1];
  const firstHandoff = frames[start];
  expect(lastLoading.h).toBe(194);
  expect(firstHandoff.w!).toBeGreaterThanOrEqual(lastLoading.w!);
  expect(firstHandoff.h!).toBeGreaterThanOrEqual(lastLoading.h!);
  return { lastLoading, firstHandoff };
}

test("[Task64.1] hands one detail card over in place inside the 390x520 list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 520 });
  await openStorage(page);
  const path =
    /\/api\/operations\/storage-management\/storage\/source-storage$/;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    path,
    async (route) => {
      const response = await route.fetch();
      await held;
      await route.fulfill({ response }).catch(() => {});
    },
    { times: 1 },
  );

  const view = page.getByRole("button", { name: "查看 Source" });
  const compact = card(page, "查看存储");
  const requested = page.waitForRequest(path);
  await view.click();
  await requested;
  await expect(compact.getByRole("status")).toHaveText("加载中");
  const compactBox = await compact.boundingBox();
  expect(Math.round(compactBox?.height ?? 0)).toBe(194);
  await page.screenshot({
    path: testInfoOutput(page, "fix-detail-loading"),
  });

  await sampleOpeningFrames(page);
  release();
  await page.unroute(path);
  const details = card(page, "存储详情 Source");
  await expect(details.getByText("基本信息", { exact: true })).toBeVisible({
    timeout: 6_000,
  });
  await expect
    .poll(async () => (await readOpeningFrames(page)).length, {
      timeout: 8_000,
    })
    .toBeGreaterThan(0);
  await page.waitForTimeout(700);
  const frames = await readOpeningFrames(page);
  await test.info().attach("view-handoff-390x520", {
    body: JSON.stringify(expectContinuousHandoff(frames)),
    contentType: "application/json",
  });
  await expect(page.locator("[data-modal-card]")).toHaveCount(1);
  await page.screenshot({
    path: testInfoOutput(page, "fix-detail-settled"),
    animations: "disabled",
  });

  // The compact box grows into the settled one, the loading mark fades out
  // while the real content fades in, and only one card is ever mounted.
  // The compact box only grows once the read settles, and the sampling window
  // must cover that handoff, so keep the last frames for the handoff check.
  await page.screenshot({
    path: testInfoOutput(page, "fix-detail-handoff"),
    animations: "disabled",
  });
  const compactFrames = frames.filter((frame) => frame.leaving === null);
  const growing = frames.filter(
    (frame) => frame.h !== null && (frame.h ?? 0) > 194,
  );
  expect(compactFrames.length).toBeGreaterThan(0);
  expect(growing.length).toBeGreaterThan(3);
  expect(frames.some((frame) => (frame.leaving ?? 0) > 0)).toBe(true);
  expect(frames.every((frame) => frame.cards <= 1)).toBe(true);
  const heights = frames.map((frame) => frame.h ?? 0);
  expect(Math.max(...heights)).toBeGreaterThan(400);
  const widths = frames.map((frame) => frame.w ?? 0);
  expect(Math.max(...widths)).toBeGreaterThan((compactBox?.width ?? 0) + 4);

  // 基本信息 names the stored object and the card keeps its 关闭 footer in
  // both stages, above a list that is not narrowed.
  await expect(details.getByText("存储", { exact: true })).toBeVisible();
  await expect(details.getByText(/Source · 本地存储/)).toBeVisible();
  const footer = details.getByRole("button", { name: "关闭", exact: true });
  await expect(footer).toBeVisible();
  await expect(page.getByRole("list", { name: "存储清单" })).toBeVisible();
  const inventory = page.getByRole("list", { name: "存储清单" });
  const width = (await inventory.boundingBox())!.width;
  await footer.click();
  await page.locator(".mf-modal-layer").waitFor({ state: "detached" });
  await expect(view).toBeFocused();
  expect((await inventory.boundingBox())!.width).toBe(width);
});

test("[Task64.1] hands the Add, Edit and Copy forms over inside one growing card", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1274, height: 725 });
  await openStorage(page);
  const layers = page.locator(".mf-modal-layer");
  const attempts = [
    {
      path: /\/api\/storages$/,
      open: async () => {
        await page.getByRole("button", { name: "+ 添加存储" }).click();
      },
      name: "添加存储",
      opening: "添加存储",
      field: "名称 *",
    },
    {
      path: /\/api\/storages\/source-storage\/edit$/,
      open: async () => {
        await page.getByRole("button", { name: "编辑 Source" }).click();
      },
      name: "编辑存储 source-storage",
      opening: "编辑存储",
      field: "名称 *",
    },
    {
      path: /\/api\/operations\/storage-management\/inventory\?q=source-storage-copy/,
      open: async () => {
        await page.getByLabel("更多操作 Source").click();
        await page.getByRole("menuitem", { name: "复制" }).click();
      },
      name: "复制存储",
      opening: "复制存储",
      field: "名称 *",
    },
  ];

  for (const attempt of attempts) {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      attempt.path,
      async (route) => {
        const response = await route.fetch();
        await held;
        await route.fulfill({ response }).catch(() => {});
      },
      { times: 1 },
    );
    const requested = page.waitForRequest(attempt.path);
    await attempt.open();
    await requested;
    const compact = card(page, attempt.opening);
    const compactBox = await compact.boundingBox();
    expect(Math.round(compactBox?.width ?? 0)).toBe(424);
    expect(Math.round(compactBox?.height ?? 0)).toBe(194);
    await expect(compact.getByRole("status")).toHaveText("加载中");
    await sampleOpeningFrames(page);
    release();
    await page.unroute(attempt.path);

    const form = card(page, attempt.name);
    await expect(form.getByLabel(attempt.field)).toBeVisible({
      timeout: 6_000,
    });
    await page.waitForTimeout(700);
    const frames = await readOpeningFrames(page);
    await page.screenshot({
      path: testInfoOutput(page, `form-handoff-${attempt.opening}`),
      animations: "disabled",
    });
    // One card only, grown by its own box change: the compact 424x194 shell
    // reaches the approved 780x689 form through intermediate frames while the
    // loading mark leaves and the real form enters.
    await expect(layers).toHaveCount(1);
    expect(frames.length).toBeGreaterThan(3);
    expect(frames.every((frame) => frame.cards <= 1)).toBe(true);
    const heights = frames
      .map((frame) => frame.h ?? 0)
      .filter((height) => height > 0);
    expect(heights[heights.length - 1]).toBeGreaterThan(600);
    expect(
      new Set(heights.filter((height) => height > 194 && height < 600)).size,
    ).toBeGreaterThan(2);
    expect(frames.some((frame) => (frame.leaving ?? 0) > 0)).toBe(true);
    expect(frames.some((frame) => (frame.entering ?? 1) < 1)).toBe(true);
    const settled = await form.boundingBox();
    expect(Math.round(settled?.width ?? 0)).toBe(780);

    await form.getByRole("button", { name: "取消" }).click();
    await expect(layers).toHaveCount(0);
  }
});

test("[Task64.1] lets a later entry replace a lifecycle opening that painted nothing", async ({
  page,
}) => {
  await openStorage(page);
  // The lifecycle read is held for longer than the whole opening deadline, so
  // its own card never appears; the Add entry then replaces that intent.
  await page.route(
    /\/api\/storages\/source-storage\/edit$/,
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 9_000));
    },
    { times: 1 },
  );
  await page.getByLabel("更多操作 Source").click();
  await page.getByRole("menuitem", { name: "停用" }).click();
  await page.getByRole("button", { name: "+ 添加存储" }).click();
  const add = card(page, "添加存储");
  await expect(add.getByLabel("名称 *")).toBeVisible();
  await expect(add.getByRole("button", { name: "关闭添加存储" })).toBeFocused();
  // Whatever the replaced read answers afterwards, only the Add form exists.
  await page.waitForTimeout(4_500);
  await expect(page.locator("[data-modal-card]")).toHaveCount(1);
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(add.getByRole("button", { name: "关闭添加存储" })).toBeFocused();
  await add.getByRole("button", { name: "取消" }).click();
  await expect(page.locator(".mf-modal-layer")).toHaveCount(0);
});

test("[Task64.1] returns a closed keyboard View to the entry it was opened from", async ({
  page,
}) => {
  await openStorage(page);
  await page.route(
    /\/api\/operations\/storage-management\/storage\/source-storage$/,
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    },
    { times: 1 },
  );
  const view = page.getByRole("button", { name: "查看 Source" });
  await view.focus();
  await page.keyboard.press("Enter");
  // During the silent half second Tab still walks the list, so the entry this
  // View was opened from is no longer the focused control.
  await page.waitForTimeout(240);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "编辑 Source" })).toBeFocused();
  const compact = card(page, "查看存储");
  await expect(compact.getByRole("status")).toHaveText("加载中");
  await page.keyboard.press("Escape");
  await expect(page.locator(".mf-modal-layer")).toHaveCount(0);
  await expect(view).toBeFocused();
});

test("[Task64.1] keeps the Add and View card silent for the first half second", async ({
  page,
}) => {
  await openStorage(page);
  const addPath = /\/api\/storages$/;
  let releaseAdd = () => {};
  const addHeld = new Promise<void>((resolve) => {
    releaseAdd = resolve;
  });
  await page.route(
    addPath,
    async (route) => {
      const response = await route.fetch();
      await addHeld;
      await route.fulfill({ response }).catch(() => {});
    },
    { times: 1 },
  );

  // Enter on the entry: the silent stage takes no keyboard, no scroll lock and
  // no layer at all, so Tab still moves through the list.
  const addEntry = page.getByRole("button", { name: "+ 添加存储" });
  await addEntry.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(240);
  await expect(page.locator(".mf-modal-layer")).toHaveCount(0);
  expect(await page.evaluate(() => document.body.style.overflow)).toBe("");
  await expect(addEntry).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(addEntry).not.toBeFocused();

  // Once the compact card is painted it owns the keyboard from inside.
  const compact = card(page, "添加存储");
  await expect(compact.getByRole("status")).toHaveText("加载中");
  await expect(
    compact.getByRole("button", { name: "关闭添加存储" }),
  ).toBeFocused();
  expect(await page.evaluate(() => document.body.style.overflow)).toBe(
    "hidden",
  );
  await page.screenshot({ path: testInfoOutput(page, "fix-add-compact") });

  await page.keyboard.press("Escape");
  await page.locator(".mf-modal-layer").waitFor({ state: "detached" });
  await expect(addEntry).toBeFocused();
  releaseAdd();
  await expect
    .poll(() => page.evaluate(() => document.body.style.overflow))
    .toBe("");

  // The same rule reopens the card from its entry and settles into the form.
  await addEntry.click();
  const reopened = card(page, "添加存储");
  await reopened.getByLabel("名称 *").waitFor({ timeout: 6_000 });
  await page.waitForTimeout(300);
  await page.screenshot({
    path: testInfoOutput(page, "fix-add-settled"),
    animations: "disabled",
  });
  await reopened.getByRole("button", { name: "取消" }).click();
  await page.locator(".mf-modal-layer").waitFor({ state: "detached" });
  await expect(addEntry).toBeFocused();
});

test("[Task64.1] shows both OpenList service-root spellings as the provider root", async ({
  page,
}) => {
  await openStorage(page);
  const created: string[] = [];
  const save = async (id: string, name: string, rootPath: string) => {
    await page.getByRole("button", { name: "+ 添加存储" }).click();
    const form = card(page, "添加存储");
    await form.getByLabel("名称 *").fill(name);
    await form.getByLabel("存储 ID *").fill(id);
    await form.getByLabel("存储类型 *").selectOption("openlist");
    await form.getByRole("button", { name: "下一步" }).click();
    await form.getByLabel(/服务地址/).fill("https://openlist.example.invalid");
    await form.getByLabel(/令牌环境变量/).fill("MF_TASK641_OPENLIST");
    await form.getByLabel("根路径 *").fill(rootPath);
    await form.getByRole("button", { name: "下一步" }).click();
    await form.getByRole("button", { name: "下一步" }).click();
    const write = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/storages",
    );
    await form.getByRole("button", { name: "保存", exact: true }).click();
    expect((await write).status()).toBe(200);
    await expect(form).toHaveCount(0);
    created.push(id);
  };

  // Both writes publish without exposing the provider root in the inventory.
  await save("offline-openlist-empty", "OpenList 空根", "");
  const emptyRow = page.getByRole("listitem", {
    name: /offline-openlist-empty/,
  });
  await expect(emptyRow).not.toContainText("提供商根目录");

  await save("offline-openlist-slash", "OpenList 斜杠根", "/");
  const slashRow = page.getByRole("listitem", {
    name: /offline-openlist-slash/,
  });
  await expect(slashRow).not.toContainText("提供商根目录");

  // The Edit form keeps each stored value exactly, so a save round-trip never
  // rewrites the operator's input.
  for (const [id, name, stored] of [
    ["offline-openlist-empty", "OpenList 空根", ""],
    ["offline-openlist-slash", "OpenList 斜杠根", "/"],
  ] as const) {
    await page.getByRole("button", { name: `编辑 ${name}` }).click();
    const edit = card(page, `编辑存储 ${id}`);
    await edit.getByRole("button", { name: /2 连接配置/ }).click();
    await expect(edit.getByLabel("根路径 *")).toHaveValue(stored);
    await edit.getByRole("button", { name: "取消" }).click();
    await page.locator(".mf-modal-layer").waitFor({ state: "detached" });
  }
});

test("[PATCH-20261215-1] [Task64.1] keeps a closed opening card on its loading mark and reopens from the entry", async ({
  page,
}) => {
  await openStorage(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/api/storages")) {
      writes.push(request.method());
    }
  });

  for (const attempt of [
    {
      path: /\/api\/storages$/,
      entry: page.getByRole("button", { name: "+ 添加存储" }),
      opening: "添加存储",
      hasCheck: false,
      // The compact card and the settled form are the same card, so the
      // settled form's own grid is what proves the handoff happened.
      settledPattern: ".mf-storage-card-grid",
      reopen: async () => {
        const reopened = card(page, "添加存储");
        await expect(reopened.getByLabel("名称 *")).toBeVisible({
          timeout: 8_000,
        });
        await reopened.getByRole("button", { name: "取消" }).click();
      },
    },
    {
      path: /\/api\/operations\/storage-management\/storage\/source-storage$/,
      entry: page.getByRole("button", { name: "查看 Source" }),
      opening: "查看存储",
      hasCheck: true,
      settledPattern: ".mf-storage-detail-grid",
      reopen: async () => {
        // The same card is named 查看存储 while it reads and 存储详情 once the
        // detail settles; both are one dialog on the same surface.
        const reopened = page.locator(".mf-storage-detail-card");
        await expect(
          reopened.getByText("基本信息", { exact: true }),
        ).toBeVisible({ timeout: 8_000 });
        await reopened.getByRole("button", { name: "关闭存储详情" }).click();
      },
    },
  ]) {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(attempt.path, async (route) => {
      const response = await route.fetch();
      await held;
      await route.fulfill({ response }).catch(() => {});
    });
    let checks = 0;
    if (attempt.hasCheck) {
      page.on("request", (request) => {
        if (request.url().endsWith("/check") && request.method() === "POST") {
          checks += 1;
        }
      });
    }
    const started = Date.now();
    const requested = page.waitForRequest(attempt.path);
    await attempt.entry.click();
    await requested;
    const compact = card(page, attempt.opening);
    await expect(compact.getByRole("status")).toHaveText("加载中");

    // The answer arrives while the compact card still owes its minimum, which
    // ends about 1.02s after the entry was clicked. Close just before that
    // point, so the waiting handoff lands inside the card's own exit.
    const answered = page.waitForResponse(attempt.path);
    release();
    await answered;
    await page.waitForTimeout(Math.max(0, 880 - (Date.now() - started)));
    await expect(compact.getByRole("status")).toHaveText("加载中");
    await expect(page.locator(attempt.settledPattern)).toHaveCount(0);

    // Every frame from the close request until the card is gone records
    // whether the settled content was ever painted behind the exit.
    await page.evaluate((pattern) => {
      const frames: { layer: boolean; settled: boolean }[] = [];
      const tick = () => {
        frames.push({
          layer: document.querySelector(".mf-modal-layer") !== null,
          settled: document.querySelector(pattern) !== null,
        });
        if (frames.length < 240) requestAnimationFrame(tick);
      };
      (window as unknown as { __closeFrames: unknown[] }).__closeFrames =
        frames;
      requestAnimationFrame(tick);
    }, attempt.settledPattern);
    await compact.getByRole("button", { name: "关闭", exact: true }).click();
    await page.locator(".mf-modal-layer").waitFor({ state: "detached" });
    await page.waitForTimeout(120);
    const frames = await page.evaluate(
      () =>
        (
          window as unknown as {
            __closeFrames: { layer: boolean; settled: boolean }[];
          }
        ).__closeFrames,
    );
    expect(frames.filter((frame) => frame.layer).length).toBeGreaterThan(1);
    expect(frames.filter((frame) => frame.layer && frame.settled)).toEqual([]);
    await expect(attempt.entry).toBeFocused();
    await page.unroute(attempt.path);
    if (attempt.hasCheck) expect(checks).toBe(0);

    // The same entry reopens against the real service and reads its own data.
    await attempt.entry.click();
    await attempt.reopen();
    await expect(page.locator(".mf-modal-layer")).toHaveCount(0);
    await expect(attempt.entry).toBeFocused();
  }
  expect(writes).toEqual([]);
});

test("[Task64.1] aligns View and Lifecycle card surfaces to the reference across schemes and viewports", async ({
  page,
}, testInfo) => {
  const desktop = { width: 1274, height: 725 };
  const viewports = [
    desktop,
    { width: 390, height: 520 },
    { width: 390, height: 300 },
  ];
  await page.setViewportSize(desktop);
  await connectOn(page, "/explore");
  await page.getByRole("link", { name: "Storage management" }).click();
  await expect(page.getByRole("heading", { name: "存储管理" })).toBeVisible();

  // Use the real form and the same unreferenced S3 settings as the fixed draft.
  await page.getByRole("button", { name: "+ 添加存储" }).click();
  const add = card(page, "添加存储");
  await add.getByLabel("名称 *").fill("S3 周转区");
  await add.getByLabel("存储 ID *").fill("s3-staging");
  await add.getByLabel("存储类型 *").selectOption("s3");
  await add.getByRole("button", { name: "下一步" }).click();
  await add.getByLabel("根路径 *").fill("staging");
  await add.getByLabel("存储桶").fill("media-staging");
  await add.getByLabel("区域(可选)").fill("ap-east-1");
  await add.getByLabel("Access Key 环境变量").fill("MF_S3_ACCESS");
  await add.getByLabel("Secret Key 环境变量").fill("MF_S3_SECRET");
  await add.getByRole("button", { name: "下一步" }).click();
  await add.getByRole("button", { name: "下一步" }).click();
  await add.getByRole("button", { name: "保存", exact: true }).click();
  await waitCardDetached(page);
  const s3 = page.getByRole("listitem").filter({ hasText: "S3 周转区" });
  await expect(s3).toBeVisible();
  // Keep the fixture-creation toast out of the visual comparisons.
  await expect(page.getByText("已添加存储「S3 周转区」。")).toHaveCount(0, {
    timeout: 6_000,
  });
  await page.clock.install();

  const writesAfterCreate: string[] = [];
  page.on("request", (request) => {
    if (
      ["POST", "PUT", "DELETE", "PATCH"].includes(request.method()) &&
      request.url().includes("/api/storages")
    ) {
      writesAfterCreate.push(`${request.method()} ${request.url()}`);
    }
  });

  const detailPath =
    /\/api\/operations\/storage-management\/storage\/s3-staging$/;
  const view = page.getByRole("button", { name: "查看 S3 周转区" });
  const compact = card(page, "查看存储");
  const settled = card(page, "存储详情 S3 周转区");

  const measure = (dialog: typeof compact) =>
    dialog.evaluate((element) => {
      const header = element.querySelector(".mf-modal-header")!;
      const close = element.querySelector(".mf-modal-close")!;
      const footer = element.querySelector(".mf-modal-footer button")!;
      const size = (part: Element) => {
        const { width, height } = part.getBoundingClientRect();
        return [Math.round(width), Math.round(height)];
      };
      return {
        card: size(element),
        background: getComputedStyle(element).backgroundColor,
        headerHeight: size(header)[1],
        close: size(close),
        closeBorder: getComputedStyle(close).borderTopStyle,
        footer: size(footer),
      };
    });

  const expectViewChrome = async (
    dialog: typeof compact,
    viewport: typeof desktop,
    isCompact: boolean,
  ) => {
    const metrics = await measure(dialog);
    const scheme = await page
      .locator("html")
      .getAttribute("data-appearance-scheme");
    expect(metrics.background).toBe(
      scheme === "dark" ? "rgb(28, 37, 62)" : "rgb(248, 248, 255)",
    );
    expect(metrics.headerHeight).toBe(viewport === desktop ? 68 : 58);
    expect(metrics.close).toEqual([35, 35]);
    expect(metrics.closeBorder).toBe("solid");
    expect(metrics.footer).toEqual([77, 39]);
    if (isCompact) {
      expect(metrics.card).toEqual([viewport === desktop ? 424 : 358, 194]);
    } else {
      expect(metrics.card[0]).toBe(viewport === desktop ? 780 : 382);
      const clearance = viewport.height <= 425 ? 16 : 36;
      expect(metrics.card[1]).toBeLessThanOrEqual(viewport.height - clearance);
    }
  };

  for (const scheme of ["dark", "light"] as const) {
    const capture = async (state: string) => {
      const { width, height } = page.viewportSize()!;
      await page.mouse.move(1, 1);
      await page.screenshot({
        path: testInfo.outputPath(`${scheme}-${width}x${height}-${state}.png`),
        animations: "disabled",
      });
    };

    await page.setViewportSize(desktop);
    if (scheme === "light") {
      await page.goto("/configuration?panel=appearance");
      await page.getByRole("radio", { name: /通透浅色/ }).click();
      await page.getByRole("link", { name: "Storage management" }).click();
      await expect(s3).toBeVisible();
    }
    await expect(page.locator("html")).toHaveAttribute(
      "data-appearance-scheme",
      scheme,
    );

    await page.getByRole("button", { name: "+ 添加存储" }).click();
    await expect(add.getByLabel("名称 *")).toHaveValue("");
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await capture("add-local");
    }
    await add.getByRole("button", { name: "关闭添加存储" }).click();
    await waitCardDetached(page);

    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.setViewportSize(desktop);
    await page.route(
      detailPath,
      async (route) => {
        await held;
        await route.continue();
      },
      { times: 1 },
    );
    await view.click();
    await expect(compact.getByRole("status")).toHaveText("加载中");

    for (const [dialog, state] of [
      [compact, "view-loading"],
      [settled, "view-ready"],
    ] as const) {
      for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        await capture(state);
        await expectViewChrome(dialog, viewport, state === "view-loading");
      }
      if (state === "view-loading") {
        // Give the transition its original desktop start and end boxes.
        await page.setViewportSize(desktop);
        release();
        await expect(
          settled.getByText("基本信息", { exact: true }),
        ).toBeVisible({ timeout: 6_000 });
      }
    }

    await settled.getByRole("button", { name: "关闭", exact: true }).click();
    await waitCardDetached(page);
    await expect(view).toBeFocused();

    for (const [state, label] of [
      ["failure", "加载失败"],
      ["timeout", "加载超时"],
    ] as const) {
      await page.setViewportSize(desktop);
      let releaseLate = () => {};
      const late = new Promise<void>((resolve) => {
        releaseLate = resolve;
      });
      await page.route(
        detailPath,
        async (route) => {
          if (state === "failure") {
            await route.fulfill({
              status: 503,
              json: { error: { code: "service_unavailable" } },
            });
          } else {
            const response = await route.fetch();
            await late;
            await route.fulfill({ response }).catch(() => {});
          }
        },
        { times: 1 },
      );
      const requested = page.waitForRequest(detailPath);
      await view.click();
      await requested;
      if (state === "timeout") {
        await page.clock.fastForward(8_100);
        releaseLate();
      }
      await expect(compact.getByRole("alert")).toHaveText(label);
      for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        await capture(state);
        await expectViewChrome(compact, viewport, true);
      }
      await compact.getByRole("button", { name: "关闭", exact: true }).click();
      await waitCardDetached(page);
      await expect(view).toBeFocused();
    }

    for (const decision of [
      {
        row: "S3 周转区",
        menu: "停用",
        name: "停用存储 S3 周转区",
        role: "dialog",
        labels: ["取消", "确认停用"],
        file: "disable",
      },
      {
        row: "S3 周转区",
        menu: "移除配置",
        name: "移除存储配置 S3 周转区",
        role: "alertdialog",
        labels: ["取消", "确认移除"],
        file: "remove",
      },
      {
        row: "Source",
        menu: "停用",
        name: "仍有启用的库引用 Source",
        role: "alertdialog",
        labels: ["关闭"],
        file: "blocked",
      },
    ] as const) {
      const more = page.getByLabel(`更多操作 ${decision.row}`);
      const dialog = page.getByRole(decision.role, { name: decision.name });
      const close = dialog.locator(".mf-modal-close");
      if (decision.file === "disable") {
        const motionViewport = viewports[scheme === "dark" ? 1 : 2];
        await page.setViewportSize(motionViewport);
        let release = () => {};
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route(
          /\/api\/storages\/s3-staging\/edit$/,
          async (route) => {
            const response = await route.fetch();
            await held;
            await route.fulfill({ response });
          },
          { times: 1 },
        );
        await chooseLifecycleAction(page, more, decision.menu);
        await expect(dialog.getByRole("status")).toHaveText("加载中");
        await expect(close).toBeFocused();
        // Leave focus on the header in one run, and focus the footer in the
        // other. The footer is replaced by Cancel/Confirm at the handoff.
        if (scheme === "light") {
          await page.keyboard.press("Shift+Tab");
          await expect(
            dialog.getByRole("button", { name: "关闭", exact: true }),
          ).toBeFocused();
        }
        await sampleOpeningFrames(page);
        release();
        await expect(dialog.getByText("当前位置")).toBeVisible({
          timeout: 6_000,
        });
        const height = scheme === "dark" ? 296 : 292;
        await expect
          .poll(async () => (await readOpeningFrames(page)).at(-1)?.h)
          .toBe(height);
        const frames = await readOpeningFrames(page);
        const edges = expectContinuousHandoff(frames);
        expect(edges.lastLoading.w).toBe(382);
        expect(edges.firstHandoff.w).toBe(382);
        expect(
          frames.some(
            (frame) => (frame.h ?? 0) > 194 && (frame.h ?? 0) < height,
          ),
        ).toBe(true);
        expect(frames.every((frame) => frame.cards === 1)).toBe(true);
        await expect(close).toBeFocused();
        await testInfo.attach(`s3-handoff-${scheme}-${motionViewport.height}`, {
          body: JSON.stringify({ ...edges, frames }),
          contentType: "application/json",
        });
      } else {
        await page.setViewportSize(desktop);
        await chooseLifecycleAction(page, more, decision.menu);
        await expect(close).toBeFocused();
      }
      await expect(
        dialog.getByText(
          decision.file === "blocked" ? /本次未停用/ : "已启用 · 共 0 项库引用",
        ),
      ).toBeVisible();
      for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        await capture(decision.file);
        const geometry = await dialog.boundingBox();
        expect(geometry?.width).toBe(viewport === desktop ? 424 : 382);
        expect(geometry?.height).toBeLessThan(viewport.height);
        if (viewport === desktop && decision.file !== "blocked") {
          // The reference's settled confirmations are 232 and 233px tall.
          expect(geometry?.height).toBe(
            decision.file === "disable" ? 232 : 233,
          );
        }
        const buttons = dialog.locator(".mf-modal-footer").getByRole("button");
        await expect(buttons).toHaveCount(decision.labels.length);
        for (const [index, label] of decision.labels.entries()) {
          await expect(buttons.nth(index)).toHaveAccessibleName(label);
        }
        if (decision.file !== "blocked") {
          const confirm = buttons.nth(1);
          const idle = confirm.locator(".mf-storage-form-submit-idle");
          await expect(idle).toBeVisible();
          await expect(idle).toHaveCSS("opacity", "1");
          await expect(
            confirm.locator(".mf-storage-form-submit-progress"),
          ).toHaveCSS("opacity", "0");
        }
        if (decision.file === "remove") {
          const confirm = buttons.nth(1);
          const [fill, ink] =
            scheme === "dark"
              ? ["rgb(71, 38, 54)", "rgb(255, 190, 200)"]
              : ["rgb(255, 229, 236)", "rgb(142, 40, 59)"];
          await expect(confirm).toHaveCSS("background-color", fill);
          await expect(confirm).toHaveCSS("border-top-color", ink);
          await expect(confirm).toHaveCSS("color", ink);
        }
      }
      await escapeToMore(page, more);
      if (decision.file === "disable") {
        await chooseLifecycleAction(page, more, decision.menu);
        await expect(dialog.getByText("当前位置")).toBeVisible();
        await expect(close).toBeFocused();
        await escapeToMore(page, more);
      }
    }
  }
  expect(writesAfterCreate).toEqual([]);
});

test("[PATCH-20261214-2][Task64.2] a missing duplicate reply retains the original input from its receipt", async ({
  page,
}) => {
  await openStorage(page);
  await page.getByRole("button", { name: "+ 添加存储" }).click();
  await fillLocalCard(page, {
    id: "source-storage",
    name: "未发布的重复存储",
    rootPath: "/tmp",
  });
  let dispatched = 0;
  await page.route("**/api/storages", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    dispatched += 1;
    const response = await route.fetch();
    expect(response.status()).toBe(409);
    await route.abort("connectionreset");
  });
  const form = card(page, "添加存储");
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    form
      .getByRole("alert", { name: "保存结果" })
      .getByText("此标识符已存在，请换一个。"),
  ).toBeVisible();
  await expect(form.getByLabel("存储 ID *")).toHaveValue("source-storage");
  await expect(form.getByLabel("名称 *")).toHaveValue("未发布的重复存储");
  await form.getByRole("button", { name: "关闭保存提示" }).click();
  await expect(form.getByLabel("存储 ID *")).toBeFocused();
  await expect(
    page.getByRole("listitem").filter({ hasText: "未发布的重复存储" }),
  ).toHaveCount(0);
  expect(dispatched).toBe(1);
});

for (const { scheme, size, successTop, successRight } of [
  {
    scheme: "dark",
    size: { width: 1276, height: 858 },
    successTop: 70,
    successRight: 18,
  },
  {
    scheme: "light",
    size: { width: 390, height: 520 },
    successTop: 72,
    successRight: 12,
  },
]) {
  test(`[Task64.2] timeout and later explicit save use different positions (${scheme} ${size.width}×${size.height})`, async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1276, height: 858 });
    await openStorage(page);
    await page.goto("/configuration?panel=appearance");
    await page
      .getByRole("radio", {
        name: scheme === "dark" ? /影院深色/ : /通透浅色/,
      })
      .click();
    await page.getByRole("link", { name: "Storage management" }).click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-appearance-scheme",
      scheme,
    );
    await page.setViewportSize(size);
    const id = `native-timeout-race-${scheme}`;
    const savedName = "保存反馈复核";
    const savedRow = page.getByRole("listitem").filter({ hasText: id });
    const openAdd = async (name: string) => {
      await page.getByRole("button", { name: "+ 添加存储" }).click();
      await fillLocalCard(page, { id, name, rootPath: "/tmp" });
      return card(page, "添加存储");
    };
    const writes: { submissionId: string; expectedRevisionId: string }[] = [];
    let releaseOld = () => {};
    const held = new Promise<void>((resolve) => {
      releaseOld = resolve;
    });
    let oldStatus: number | undefined;
    let receiptReads = 0;
    await page.route(
      "**/api/operations/storage-management/submission?*",
      async (route) => {
        receiptReads += 1;
        // A missing receipt read cannot establish what the write did.
        await route.abort("connectionreset");
      },
    );
    await page.route("**/api/storages", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      writes.push(route.request().postDataJSON());
      if (writes.length !== 1) return route.continue();
      await held;
      const response = await route.fetch();
      oldStatus = response.status();
      await route.fulfill({ response });
    });
    const old = await openAdd("旧在途提交");
    await page.clock.install();
    await old.getByRole("button", { name: "保存", exact: true }).click();
    await expect.poll(() => receiptReads).toBeGreaterThan(0);
    await page.clock.fastForward(8100);
    await expect(old).toHaveCount(0);
    const feedback = page.locator(".mf-storage-success-feedback");
    const toast = feedback.getByRole("status");
    await expect(toast).toBeVisible();
    await expect(toast).toHaveText("操作超时，请以实际页面为准");
    await expect(feedback).toHaveCSS("top", "12px");
    await expect(feedback).toHaveCSS("right", "12px");
    await page.screenshot({ path: testInfo.outputPath("timeout.png") });
    const oldReads = receiptReads;

    try {
      const fresh = await openAdd(savedName);
      expect(writes).toHaveLength(1);
      await fresh.getByRole("button", { name: "保存", exact: true }).click();
      await expect(savedRow).toContainText(savedName);
      await expect(toast).toContainText(`已添加存储「${savedName}」。`);
      await expect(feedback).toHaveCSS("top", `${successTop}px`);
      await expect(feedback).toHaveCSS("right", `${successRight}px`);
      await page.screenshot({ path: testInfo.outputPath("success.png") });
      expect(writes).toHaveLength(2);
      expect(writes[0].submissionId).not.toBe(writes[1].submissionId);
      expect(writes[0].expectedRevisionId).toBe(writes[1].expectedRevisionId);
    } finally {
      releaseOld();
    }
    await expect.poll(() => oldStatus).toBe(409);
    await expect(
      page.getByRole("listitem").filter({ hasText: "旧在途提交" }),
    ).toHaveCount(0);
    await page.reload();
    await expect(savedRow).toContainText(savedName);
    await page.clock.fastForward(2000);
    expect(receiptReads).toBe(oldReads);
    expect(writes).toHaveLength(2);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText("操作超时，请以实际页面为准")).toHaveCount(0);
  });
}

test("[PATCH-20261214-2][Task64.2] real signed-out Save restores only the same administrator input after sign-in", async ({
  page,
}) => {
  await openStorage(page);
  await page.getByRole("button", { name: "+ 添加存储" }).click();
  await fillLocalCard(page, {
    id: "native-save-reauth",
    name: "登录恢复输入",
    rootPath: "/tmp",
  });
  const form = card(page, "添加存储");
  let writes = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/storages"))
      writes += 1;
  });
  const expired = await page.request.post("/api/auth/logout", {
    data: {},
    headers: { Origin: new URL(page.url()).origin },
  });
  expect(expired.ok()).toBe(true);
  const response = page.waitForResponse(
    (reply) =>
      reply.request().method() === "POST" &&
      reply.url().endsWith("/api/storages"),
  );
  await form.getByRole("button", { name: "保存", exact: true }).click();
  expect((await response).status()).toBe(401);
  // The rejected form command enters formal sign-in directly.
  await submitSignIn(page, "admin");
  await expect(form.getByText("登录恢复输入")).toBeVisible();
  const save = form.getByRole("button", { name: "保存", exact: true });
  await expect(save).toBeDisabled();
  await form.getByRole("button", { name: "重新读取" }).click();
  await expect(save).toBeEnabled();
  expect(writes).toBe(1);
  await save.click();
  await expect(
    page.getByRole("listitem").filter({ hasText: "登录恢复输入" }),
  ).toBeVisible();
  expect(writes).toBe(2);
});

async function prepareStorageForConcurrentChange(
  page: Page,
  other: Page,
  id: string,
  name: string,
) {
  await openStorage(page);
  await page.getByRole("button", { name: "+ 添加存储" }).click();
  await fillLocalCard(page, { id, name, rootPath: "/tmp" });
  await card(page, "添加存储")
    .getByRole("button", { name: "保存", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: `编辑 ${name}` }),
  ).toBeVisible();
  await openStorage(other);
}

async function finishStorageForm(form: Locator, name: string) {
  await form.getByLabel("名称 *").fill(name);
  for (let step = 1; step <= 3; step += 1) {
    await form.getByRole("button", { name: "下一步" }).click();
  }
}

async function removeUnreferencedStorage(page: Page, id: string, name: string) {
  const row = page.getByRole("listitem").filter({ hasText: id });
  await row.getByLabel(`更多操作 ${name}`).click();
  await row.getByRole("menuitem", { name: "移除配置" }).click();
  const removed = page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" &&
      new URL(response.url()).pathname === `/api/storages/${id}`,
  );
  await page
    .getByRole("alertdialog", { name: `移除存储配置 ${name}` })
    .getByRole("button", { name: "确认移除" })
    .click();
  expect((await removed).status()).toBe(200);
  await expect(row).toHaveCount(0);
}

for (const operation of ["edit", "copy"] as const) {
  test(`[Task64.2] ${operation} closes before rereading when another session removes its source before Save`, async ({
    page,
    browser,
  }) => {
    const copying = operation === "copy";
    const id = `native-removed-before-${operation}`;
    const name = copying ? "待复制的存储" : "待编辑的存储";
    const input = copying ? "未发布的副本" : "未发布的名称";
    const second = await browser.newContext();
    try {
      const other = await second.newPage();
      await prepareStorageForConcurrentChange(page, other, id, name);
      const row = page.getByRole("listitem").filter({ hasText: id });
      if (copying) {
        await row.getByLabel(`更多操作 ${name}`).click();
        await row.getByRole("menuitem", { name: "复制" }).click();
      } else {
        await row.getByRole("button", { name: `编辑 ${name}` }).click();
      }
      const form = card(page, copying ? "复制存储" : `编辑存储 ${id}`);
      await finishStorageForm(form, input);
      await removeUnreferencedStorage(other, id, name);
      await expect(row).toBeVisible();

      const writeMethod = copying ? "POST" : "PUT";
      const writePath = `/api/storages/${id}${copying ? "/copy" : ""}`;
      const writes: string[] = [];
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (path.startsWith("/api/storages") && request.method() !== "GET") {
          writes.push(`${request.method()} ${path}`);
        }
      });
      let submissionId: string | undefined;
      const receiptReads: (string | null)[] = [];
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname === "/api/operations/storage-management/submission")
          receiptReads.push(url.searchParams.get("submissionId"));
      });
      await page.route(`**${writePath}`, async (route) => {
        if (route.request().method() !== writeMethod) return route.continue();
        submissionId = route.request().postDataJSON().submissionId;
        const response = await route.fetch();
        expect(response.status()).toBe(404);
        expect(await response.json()).toMatchObject({
          state: "NOT_COMMITTED",
          failure: { code: "storage_not_found" },
        });
        if (copying) await route.abort("connectionreset");
        else await route.fulfill({ response });
      });
      const reads: string[] = [];
      await page.route(
        /\/api\/operations\/storage-management\/inventory(?:\?|$)/,
        async (route) => {
          // The confirmed close completes (card and shade) before the read.
          expect(await form.count()).toBe(0);
          expect(await page.locator(".mf-modal-backdrop").count()).toBe(0);
          reads.push(new URL(route.request().url()).search);
          if (!copying && reads.length === 1)
            await route.abort("connectionreset");
          else await route.continue();
        },
      );
      const message = copying
        ? "未保存：复制源已被移除。"
        : "未保存：要编辑的存储已被移除。";
      await form.getByRole("button", { name: "保存", exact: true }).click();
      await expect(page.getByText(message, { exact: true })).toBeVisible();
      await expect(
        page.getByRole("button", { name: "+ 添加存储" }),
      ).toBeFocused();
      await expect(
        page.getByRole("button", { name: "放弃并关闭" }),
      ).toHaveCount(0);
      if (copying) {
        await expect(row).toHaveCount(0);
      } else {
        // The aborted list refresh replaces the table with the list failure
        // and its one list-only retry.
        await expect(page.getByText("暂时无法读取存储清单。")).toBeVisible();
        await expect(row).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "重新读取" }),
        ).toBeVisible();
        await expect(page.getByText(/清单未更新，显示上次结果/)).toHaveCount(0);
      }
      await expect(page.getByText(input, { exact: true })).toHaveCount(0);
      await expect(
        page.locator("[data-storage-row][data-updated='true']"),
      ).toHaveCount(0);
      expect(writes).toEqual([`${writeMethod} ${writePath}`]);
      expect(submissionId).toBeTruthy();
      if (copying) expect(receiptReads).toContain(submissionId);
      expect(reads).toHaveLength(1);
      expect(new Set(reads).size).toBe(1);
    } finally {
      await second.close();
    }
  });
}

test("[Task64.2] a known Edit conflict stays in the form when the object is removed only after refusal", async ({
  page,
  browser,
}) => {
  const id = "native-removed-after-conflict";
  const name = "仍存在的编辑对象";
  const newer = "另一会话保存的名称";
  const input = "保留的编辑输入";
  const title = `编辑存储 ${id}`;
  const second = await browser.newContext();
  try {
    const other = await second.newPage();
    await prepareStorageForConcurrentChange(page, other, id, name);
    await page.getByRole("button", { name: `编辑 ${name}` }).click();
    const form = card(page, title);
    await finishStorageForm(form, input);

    await other.getByRole("button", { name: `编辑 ${name}` }).click();
    const otherForm = card(other, title);
    await finishStorageForm(otherForm, newer);
    await otherForm.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      other.getByRole("button", { name: `编辑 ${newer}` }),
    ).toBeVisible();

    const response = page.waitForResponse(
      (reply) =>
        reply.request().method() === "PUT" &&
        new URL(reply.url()).pathname === `/api/storages/${id}`,
    );
    const save = form.getByRole("button", { name: "保存", exact: true });
    await save.click();
    const refused = await response;
    expect(refused.status()).toBe(409);
    expect(await refused.json()).toMatchObject({
      state: "NOT_COMMITTED",
      failure: { code: "configuration_version_conflict" },
    });
    await expect(form.getByText(/Active 配置在打开表单后已变化/)).toBeVisible();
    await expect(form.getByText(input)).toBeVisible();
    await expect(save).toBeDisabled();

    await removeUnreferencedStorage(other, id, newer);
    await form.getByRole("button", { name: "重新读取" }).click();
    await expect(form.getByText(/要编辑的存储已不在当前配置中/)).toBeVisible();
    await expect(form.getByText(input)).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(page.getByText("未保存：要编辑的存储已被移除。")).toHaveCount(
      0,
    );
  } finally {
    await second.close();
  }
});

test("[Task64.2] a Copy reread refills the other session's OpenList settings without saving", async ({
  page,
  browser,
}) => {
  const sourceId = "native-copy-source-reread";
  const sourceName = "复制重读的本地源";
  const copyId = "native-copy-reread-result";
  const copyName = "核对最新设置的副本";
  const next = (form: Locator) =>
    form.getByRole("button", { name: "下一步" }).click();
  const configureOpenList = async (
    form: Locator,
    service: string,
    concurrency: string,
  ) => {
    await form.getByLabel("存储类型 *").selectOption("openlist");
    await next(form);
    await form.getByLabel(/服务地址/).fill(service);
    await form.getByLabel(/令牌环境变量/).fill("MF_COPY_REREAD_OPENLIST");
    await next(form);
    await form.getByLabel("最大并发").fill(concurrency);
    await next(form);
  };
  const second = await browser.newContext();
  try {
    const other = await second.newPage();
    await prepareStorageForConcurrentChange(page, other, sourceId, sourceName);
    await page.getByLabel(`更多操作 ${sourceName}`).click();
    await page.getByRole("menuitem", { name: "复制" }).click();
    const copy = card(page, "复制存储");
    await copy.getByLabel("名称 *").fill(copyName);
    await copy.getByLabel("存储 ID *").fill(copyId);
    await configureOpenList(copy, "https://draft.example.invalid", "");

    await other.getByRole("button", { name: `编辑 ${sourceName}` }).click();
    const edit = card(other, `编辑存储 ${sourceId}`);
    const service = "https://current.example.invalid";
    await configureOpenList(edit, service, "17");
    await edit.getByRole("button", { name: "保存", exact: true }).click();
    await expect(edit).toHaveCount(0);

    const writes: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (
        path.startsWith("/api/") &&
        !["GET", "HEAD"].includes(request.method())
      )
        writes.push(`${request.method()} ${path}`);
    });
    const writePath = `/api/storages/${sourceId}/copy`;
    const copyReply = () =>
      page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === writePath,
      );
    const save = copy.getByRole("button", { name: "保存", exact: true });
    const first = copyReply();
    await save.click();
    const stale = await first;
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({
      state: "NOT_COMMITTED",
      failure: { code: "storage_copy_stale" },
    });
    await expect(save).toBeDisabled();
    await expect(
      copy.getByText("请先重新读取当前配置。", { exact: true }),
    ).toBeVisible();

    const reread = copy.getByRole("button", { name: "重新读取" });
    await page.route(
      `**/api/storages/${sourceId}/edit`,
      (route) => route.abort("connectionreset"),
      { times: 1 },
    );
    await reread.click();
    await expect(
      copy.getByText("无法读取当前存储，请重新读取", { exact: true }),
    ).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(copy.getByText(copyName, { exact: true })).toBeVisible();
    await copy.getByRole("button", { name: "上一步" }).click();
    await expect(copy.getByLabel("最大并发")).toHaveValue("");
    expect(writes).toEqual([`POST ${writePath}`]);

    await reread.click();
    await expect(copy.getByLabel("名称 *")).toHaveValue(copyName);
    await expect(copy.getByLabel("存储 ID *")).toHaveValue(copyId);
    await expect(copy.getByLabel("存储类型 *")).toHaveValue("openlist");
    await expect(
      copy.getByRole("button", { name: /采用当前源设置|保留我的输入/ }),
    ).toHaveCount(0);
    await next(copy);
    await expect(copy.getByLabel(/服务地址/)).toHaveValue(service);
    await next(copy);
    await expect(copy.getByLabel("最大并发")).toHaveValue("17");
    await next(copy);
    expect(writes).toEqual([`POST ${writePath}`]);

    const secondReply = copyReply();
    await save.click();
    const published = await secondReply;
    expect(published.status()).toBe(200);
    expect(published.request().postDataJSON().candidate).toMatchObject({
      storageId: copyId,
      name: copyName,
      enabled: false,
      options: { maxConcurrency: 17 },
    });
    const row = page.getByRole("listitem").filter({ hasText: copyId });
    await expect(row).toContainText("已停用");
    await row.getByRole("button", { name: `编辑 ${copyName}` }).click();
    const saved = card(page, `编辑存储 ${copyId}`);
    await saved.getByRole("button", { name: /3 高级设置/ }).click();
    await expect(saved.getByLabel("最大并发")).toHaveValue("17");
    expect(writes).toEqual([`POST ${writePath}`, `POST ${writePath}`]);
  } finally {
    await second.close();
  }
});
