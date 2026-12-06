import { expect, test, type Locator, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";
import {
  expectRailAboveForm,
  expectRailBesideForm,
} from "./centered-card-layout";

const VIEWER_TOKEN = "e2e-viewer-token";
const READ_ONLY_TOKEN = "e2e-readonly-token";
const LIMITED_TOKEN = "e2e-limited-token";

function apiRequestsOf(page: Page): Array<{ url: string; method: string }> {
  const seen: Array<{ url: string; method: string }> = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/")
    ) {
      seen.push({ url: request.url(), method: request.method() });
    }
  });
  return seen;
}

async function connectAs(page: Page, token: string): Promise<void> {
  await page.goto("/");
  await submitSignIn(page, accountForToken(token));
}

async function openFiles(
  page: Page,
  token = VIEWER_TOKEN,
  search = "",
  expectTable = true,
): Promise<void> {
  await page.goto("/resourcelib/files" + search);
  await submitSignIn(page, accountForToken(token));
  await expect(
    page.getByRole("heading", { name: "文件", exact: true }),
  ).toBeVisible();
  if (expectTable) await expect(page.getByRole("table")).toBeVisible();
}

/** Open one directory through its visible table row button. */
async function openDirectory(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name, exact: true }).click();
}

/** Enter the Files-owned dialog at its overview, then one exact file detail. */
async function openOrganizeOverviewFile(card: Locator): Promise<void> {
  const overview = card.getByRole("region", { name: "本次整理概览" });
  await expect(overview).toBeVisible({ timeout: 30_000 });
  await overview
    .getByRole("button", { name: /^查看 / })
    .first()
    .click();
}

test("the shell 文件 entry opens ResourceLibrary Files at its new address", async ({
  page,
}) => {
  await connectAs(page, VIEWER_TOKEN);
  await page.getByRole("link", { name: "Files" }).click();
  await expect(page).toHaveURL(/\/resourcelib\/files$/);
  await expect(
    page.getByRole("heading", { name: "文件", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "FileIndex" })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Files", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("link", { name: "Open FileIndex catalog" }),
  ).toHaveCount(0);
  await expect(page.getByText(VIEWER_TOKEN)).toHaveCount(0);
});

test("shared shell keeps Files usable at the supported narrow viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 760, height: 900 });
  await openFiles(page);

  const menu = page.getByRole("button", { name: "Open menu" });
  await expect(menu).toBeVisible();
  await menu.click();
  await expect(page.getByRole("link", { name: "Files" })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    )
    .toBe(true);
});

test("ResourceLibrary edit is prefilled, immutable-ID, recoverable and atomically activated", async ({
  page,
}) => {
  await page.request.post("/__test__/reset-resource-library");
  const puts: Array<Record<string, unknown>> = [];
  page.on("request", async (request) => {
    if (
      request.method() === "PUT" &&
      request.url().includes("/api/resource-libraries/resources")
    ) {
      puts.push(request.postDataJSON() as Record<string, unknown>);
    }
  });
  await openFiles(page);
  await page.getByRole("button", { name: "资源库操作 Resources" }).click();
  await page.getByRole("menuitem", { name: "编辑资源库" }).click();
  const drawer = page.getByRole("dialog", { name: "编辑资源库" });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByLabel("资源库 ID *")).toBeDisabled();
  await expect(drawer.getByLabel("资源库 ID *")).toHaveValue("resources");
  await expect(drawer.getByLabel("名称 *")).toHaveValue("Resources");
  await drawer.getByLabel("名称 *").fill("Edited Resources");
  await drawer.getByRole("button", { name: "下一步" }).click();
  await expect(drawer.getByLabel("资源库根路径 *")).toHaveValue("");
  await drawer.getByRole("button", { name: "下一步" }).click();
  await expect(
    drawer.getByRole("button", { name: "保存并激活" }),
  ).toBeVisible();
  await drawer.screenshot({
    path: "test-results/resource-library-edit-drawer.png",
  });
  await drawer.getByRole("button", { name: "保存并激活" }).click();
  await expect(drawer).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Edited Resources", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "资源库操作 Edited Resources" }),
  ).toBeFocused();
  expect(puts).toHaveLength(1);
  expect(puts[0]).toMatchObject({
    resourceLibraryId: "resources",
    expectedVersion: 3,
  });
});

test("ResourceLibrary Add and Edit keep the step rail and one form viewport at both widths", async ({
  page,
}) => {
  await page.request.post("/__test__/reset-resource-library");
  await page.setViewportSize({ width: 1440, height: 900 });
  await openFiles(page);

  const addTrigger = page.getByRole("button", { name: "+ 添加资源库" });
  await addTrigger.click();
  const add = page.getByRole("dialog", { name: "添加资源库" });
  await expect(add.getByLabel("名称 *")).toBeVisible();
  await expectRailBesideForm(add);
  await add.getByRole("button", { name: "取消" }).click();
  await expect(add).toHaveCount(0);
  await expect(addTrigger).toBeFocused();

  // The Edit card keeps its exact prefill on the same geometry, and the
  // narrow card puts the rail directly above that body in reading order.
  const menuTrigger = page.getByRole("button", {
    name: "资源库操作 Resources",
  });
  await menuTrigger.click();
  await page.getByRole("menuitem", { name: "编辑资源库" }).click();
  const edit = page.getByRole("dialog", { name: "编辑资源库" });
  await expect(edit.getByLabel("名称 *")).toHaveValue("Resources");
  await expectRailBesideForm(edit);

  // The real step rail moves the same measured body and back without losing
  // the prefill.
  await edit.getByRole("button", { name: "下一步" }).click();
  await expect(edit.getByRole("heading", { name: "存储位置" })).toBeVisible();
  await expectRailBesideForm(edit);
  await edit.getByRole("button", { name: "1 基本信息" }).click();
  await expect(edit.getByLabel("名称 *")).toHaveValue("Resources");

  await page.setViewportSize({ width: 390, height: 560 });
  await expectRailAboveForm(edit);
  await edit.getByRole("button", { name: "下一步" }).click();
  await expect(edit.getByRole("heading", { name: "存储位置" })).toBeVisible();
  await expectRailAboveForm(edit);
  await edit.getByRole("button", { name: "1 基本信息" }).click();
  await expect(edit.getByLabel("名称 *")).toHaveValue("Resources");
  await edit.getByRole("button", { name: "取消" }).click();
  await expect(edit).toHaveCount(0);
  await expect(menuTrigger).toBeFocused();
});

test("ResourceLibrary edit projection failure is visible and never retried automatically", async ({
  page,
}) => {
  await page.request.post(
    "/__test__/reset-resource-library?editProjectionFail=1",
  );
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/resource-libraries/resources/edit")) {
      reads.push(request.url());
    }
  });
  await openFiles(page);
  await page.getByRole("button", { name: "资源库操作 Resources" }).click();
  await page.getByRole("menuitem", { name: "编辑资源库" }).click();
  const card = page.getByRole("dialog", { name: "编辑资源库" });
  await expect(card.getByRole("alert")).toContainText("未执行任何更改");
  await expect(
    card.getByRole("button", { name: "刷新 Active 状态" }),
  ).toBeVisible();
  await expect(card.getByRole("button", { name: "重新读取" })).toBeVisible();
  // The failed read offers no candidate and no Save.
  await expect(card.getByLabel("名称 *")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "保存并激活" })).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(reads).toHaveLength(1);
});

test("ResourceLibrary edit uses Storage choices from the exact edit Active, not cached status", async ({
  page,
}) => {
  await page.request.post(
    "/__test__/reset-resource-library?editStorage=active-new-storage",
  );
  await openFiles(page);
  await page.getByRole("button", { name: "资源库操作 Resources" }).click();
  await page.getByRole("menuitem", { name: "编辑资源库" }).click();
  const drawer = page.getByRole("dialog", { name: "编辑资源库" });
  await drawer.getByRole("button", { name: "下一步" }).click();
  await expect(drawer.getByLabel("Storage *")).toHaveValue(
    "active-new-storage",
  );
  await expect(
    drawer.getByLabel("Storage *").locator("option:checked"),
  ).toHaveText(/Active New Storage/);
  await expect(drawer.getByLabel("Storage *")).not.toHaveValue("local-media");
});

test("ResourceLibrary edit fails visibly when its exact Storage binding cannot be represented", async ({
  page,
}) => {
  await page.request.post(
    "/__test__/reset-resource-library?editStorageMissing=1",
  );
  await openFiles(page);
  await page.getByRole("button", { name: "资源库操作 Resources" }).click();
  await page.getByRole("menuitem", { name: "编辑资源库" }).click();
  const card = page.getByRole("dialog", { name: "编辑资源库" });
  await expect(card.getByRole("alert")).toContainText("无法在编辑表单中表示");
  await expect(card.getByLabel("名称 *")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "保存并激活" })).toHaveCount(0);
});

test("ResourceLibrary edit save failure retains input and disable offers configuration recovery", async ({
  page,
}) => {
  await page.setViewportSize({ width: 760, height: 900 });
  await page.request.post("/__test__/reset-resource-library?editSaveFail=1");
  let puts = 0;
  page.on("request", (request) => {
    if (
      request.method() === "PUT" &&
      request.url().includes("/resource-libraries/resources")
    ) {
      puts += 1;
    }
  });
  await openFiles(page);
  const trigger = page.getByRole("button", { name: "资源库操作 Resources" });
  await trigger.click();
  await page.getByRole("menuitem", { name: "编辑资源库" }).click();
  let drawer = page.getByRole("dialog", { name: "编辑资源库" });
  await drawer.getByLabel("名称 *").fill("Retained Resource");
  await drawer.getByRole("button", { name: "下一步" }).click();
  await drawer.getByRole("button", { name: "下一步" }).click();
  await drawer.getByRole("button", { name: "保存并激活" }).click();
  await expect(drawer.getByRole("alert")).toContainText("Active 配置已变化");
  await expect(drawer.getByText("Retained Resource")).toBeVisible();
  await page.waitForTimeout(500);
  expect(puts).toBe(1);
  await drawer.getByRole("button", { name: "取消" }).click();
  await expect(trigger).toBeFocused();

  await trigger.click();
  await page.getByRole("menuitem", { name: "编辑资源库" }).click();
  drawer = page.getByRole("dialog", { name: "编辑资源库" });
  await drawer.getByLabel("状态").uncheck();
  await drawer.getByRole("button", { name: "下一步" }).click();
  await drawer.getByRole("button", { name: "下一步" }).click();
  await drawer.getByRole("button", { name: "保存并激活" }).click();
  await expect(page.getByText(/当前为停用状态/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "前往配置启用" }),
  ).toBeFocused();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    )
    .toBe(true);
});

test("Files route rejects limited principals without leaking the token", async ({
  page,
}) => {
  const apiRequests = apiRequestsOf(page);
  await page.goto("/resourcelib/files");
  await submitSignIn(page, accountForToken(LIMITED_TOKEN));
  await expect(page.getByRole("heading", { name: "Forbidden" })).toBeVisible();
  await expect(page.getByText(LIMITED_TOKEN)).toHaveCount(0);
  expect(apiRequests.every((request) => request.method === "GET")).toBe(true);
});

test("Files success state presents the reference composition with live Storage rows", async ({
  page,
}) => {
  const apiRequests = apiRequestsOf(page);
  await openFiles(page);

  // Reference hierarchy: ResourceLibrary card strip, directory pane,
  // breadcrumb, toolbar, table, selection footer and pagination.  Two enabled
  // libraries render the directly visible card strip; the first eligible
  // library is selected without any hard-coded default.  The retired
  // informational banner leaves no band or placeholder behind.
  const strip = page.locator(".mf-library-strip");
  await expect(page.getByText(/当前显示的是资源库中的文件/)).toHaveCount(0);
  await expect(page.locator(".mf-files-banner")).toHaveCount(0);
  await expect(strip).toBeVisible();
  await expect(
    strip.getByRole("button", { name: "Resources", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    strip.getByRole("button", { name: "source", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".mf-library-root-summary").getByText("/", { exact: true }),
  ).toBeVisible();
  // No in-page directory tree: the released width holds the file pane only.
  await expect(page.getByRole("heading", { name: "目录" })).toHaveCount(0);
  await expect(page.getByRole("table")).toBeVisible();
  await expect(
    page.getByRole("row", { name: "文件条目 Movies" }),
  ).toBeVisible();

  // Physical rows come from the live Storage read, with the bounded physical
  // columns.  The Files page presents physical file facts and explicit actions:
  // 识别结果 and 整理状态 are not Files page concepts.
  await expect(
    page.getByRole("columnheader", { name: "选择全部" }),
  ).toBeVisible();
  for (const column of ["名称", "类型", "大小", "修改时间"]) {
    await expect(
      page.getByRole("columnheader", { name: new RegExp(column) }),
    ).toBeVisible();
  }
  await expect(page.getByRole("columnheader")).toHaveCount(5);
  await expect(
    page.getByRole("columnheader", { name: "识别结果" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("columnheader", { name: "整理状态" }),
  ).toHaveCount(0);
  await expect(page.getByText("识别结果")).toHaveCount(0);
  await expect(page.getByText("整理状态")).toHaveCount(0);
  await expect(page.getByText("待整理")).toHaveCount(0);
  // The controlled menu retains Organize for an eligible ResourceLibrary file.
  await page
    .getByRole("row", { name: /sample\.mkv/ })
    .click({ button: "right", position: { x: 40, y: 20 } });
  await expect(page.getByRole("menuitem", { name: "整理" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("row", { name: "文件条目 Movies" }),
  ).toBeVisible();
  await expect(page.getByText(/sample\.mkv/)).toBeVisible();
  await expect(page.getByText("共 7 个项目")).toBeVisible();
  await expect(
    page.getByText("已选择 0 个文件", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "批量整理" })).toBeDisabled();

  // The browser never touches FileIndex for the physical listing and every
  // read is a bounded GET.
  expect(
    apiRequests.every(
      (request) =>
        request.method === "GET" && !request.url.includes("file-index"),
    ),
  ).toBe(true);
});

test("read-only Files allows selecting and browsing without write commands", async ({
  page,
}) => {
  const apiRequests = apiRequestsOf(page);
  await openFiles(page, READ_ONLY_TOKEN);
  const row = page.getByRole("row", { name: "文件条目 sample.mkv" });
  await row.getByRole("checkbox").check();
  await expect(row.getByRole("checkbox")).toBeChecked();
  await expect(
    page.getByText("已选择 1 个文件（1.5 GB）", { exact: true }),
  ).toBeVisible();
  for (const name of [
    "新建文件夹",
    "新建文本文件",
    "批量整理",
    "复制",
    "移动",
    "删除",
  ]) {
    await expect(
      page.getByRole("button", { name, exact: true }),
    ).toBeDisabled();
  }
  await row.click({ button: "right", position: { x: 40, y: 20 } });
  await expect(page.getByRole("menuitem", { name: "整理" })).toHaveCount(0);
  await openDirectory(page, "Movies");
  await expect(
    page.getByText("已选择 0 个文件", { exact: true }),
  ).toBeVisible();
  expect(apiRequests.every(({ method }) => method === "GET")).toBe(true);
});

test("directory navigation, breadcrumb return, refresh and selection reset", async ({
  page,
}) => {
  const apiRequests = apiRequestsOf(page);
  await openFiles(page);

  await openDirectory(page, "Movies");
  await expect(
    page.getByRole("row", { name: "文件条目 Avatar (2009)" }),
  ).toBeVisible();
  await expect(
    page.getByRole("row", { name: /Behind\.The\.Scenes\.mkv/ }),
  ).toBeVisible();

  // Select a file, then open a directory: the bounded selection must clear.
  await page
    .getByRole("checkbox", { name: "选择 Behind.The.Scenes.mkv" })
    .check();
  await expect(page.getByText("已选择 1 个文件")).toBeVisible();
  await openDirectory(page, "Avatar (2009)");
  await expect(
    page.getByText("已选择 0 个文件", { exact: true }),
  ).toBeVisible();

  // The breadcrumb keeps visited ancestors reachable: return to Movies and
  // open its sibling through the visible row.
  await page
    .getByRole("navigation", { name: "资源库面包屑" })
    .getByRole("button", { name: "Movies", exact: true })
    .click();
  await expect(
    page.getByRole("row", { name: "文件条目 Inception (2010)" }),
  ).toBeVisible();

  // Breadcrumb home returns to the ResourceLibrary root.
  await page.getByRole("button", { name: "返回资源库根目录" }).click();
  await expect(page.getByText(/sample\.mkv/)).toBeVisible();

  // Refresh re-reads the same directory and keeps the read GET-only.
  await page.getByRole("button", { name: /刷新/ }).click();
  await expect(page.getByText(/sample\.mkv/)).toBeVisible();
  expect(apiRequests.every((request) => request.method === "GET")).toBe(true);
  expect(
    apiRequests.every((request) => !request.url.includes("file-index")),
  ).toBe(true);
});

test("focused ResourceLibrary folder activation enters the folder instead of opening its row menu", async ({
  page,
}) => {
  await openFiles(page);
  const folder = page
    .getByRole("row", { name: /文件条目 Movies/ })
    .getByRole("button", { name: "Movies" });

  await folder.focus();
  await page.keyboard.press("Enter");

  await expect(
    page.getByRole("row", { name: /文件条目 Behind\.The\.Scenes\.mkv/ }),
  ).toBeVisible();
  await expect(page.getByRole("menu", { name: /条目操作 Movies/ })).toHaveCount(
    0,
  );
});

test("row selection, selected-row styling and clear selection", async ({
  page,
}) => {
  const apiRequests = apiRequestsOf(page);
  await openFiles(page);

  const sampleRow = page.getByRole("row", { name: /sample\.mkv/ });
  await sampleRow.getByRole("checkbox").check();
  await expect(sampleRow).toHaveClass(/is-selected/);
  await expect(page.getByText(/已选择 1 个文件/)).toBeVisible();
  await expect(page.getByRole("button", { name: "批量整理" })).toBeEnabled();

  // Select-all covers the complete bounded live listing, including
  // directories and the backend-ineligible file, then clear returns to the
  // empty selection.
  await page.getByRole("checkbox", { name: "选择全部" }).check();
  await expect(page.getByText(/已选择 7 个项目/)).toBeVisible();
  await page.getByRole("button", { name: "取消选择" }).click();
  await expect(
    page.getByText("已选择 0 个文件", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "批量整理" })).toBeDisabled();
  // Selection is a zero-mutation interaction: nothing is submitted.
  expect(apiRequests.every((request) => request.method === "GET")).toBe(true);
});

test("general selection excludes ineligible rows from the durable Organize admission", async ({
  page,
}) => {
  const admissionBodies: string[] = [];
  const previewBodies: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    if (request.url().includes("/files/discoveries")) {
      admissionBodies.push(request.postData() ?? "");
    }
    if (request.url().includes("/api/operations/previews")) {
      previewBodies.push(request.postData() ?? "");
    }
  });
  await resetFakeOrganize(page);
  await openFiles(page);

  const readmeRow = page.getByRole("row", { name: /readme\.txt/ });
  await readmeRow.getByRole("checkbox").check();
  await expect(readmeRow.getByRole("checkbox")).toBeChecked();
  await expect(page.getByText("已选择 1 个文件")).toBeVisible();
  await expect(page.getByText(/可进入整理分析 0 个/)).toBeVisible();
  await expect(page.getByRole("button", { name: "批量整理" })).toBeDisabled();

  // A mixed general selection stays visible, but only the backend-admitted
  // eligible file enters the durable Organize intent.
  const sampleRow = page.getByRole("row", { name: /sample\.mkv/ });
  await sampleRow.getByRole("checkbox").check();
  await expect(page.getByText("已选择 2 个文件")).toBeVisible();
  await expect(page.getByText(/可进入整理分析 1 个/)).toBeVisible();
  await page.getByRole("button", { name: "批量整理" }).click();
  // Slice53: the one preparation card opens over this unchanged Files page.
  // The admitted discovery identity enters this route's URL, so a reload or
  // reconnect reopens exactly this preparation instead of a duplicate.
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(
    /\/resourcelib\/files\?.*organizeDiscovery=organize-discovery-e2e-001/,
  );
  await openOrganizeOverviewFile(card);
  await expect(
    card.getByRole("heading", { name: /第 1 \/ 1 个/ }),
  ).toBeVisible();
  expect(admissionBodies).toHaveLength(1);
  expect(admissionBodies[0]).toContain('"paths":["sample.mkv"]');
  expect(admissionBodies[0]).not.toContain("readme.txt");
  // The retired single-file Preview admission is no longer used by Files.
  expect(previewBodies).toHaveLength(0);
  // The background library, directory and selection never moved.
  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByText(/已选择 2 个文件/)).toBeVisible();
  await card.getByRole("button", { name: "关闭整理弹窗" }).click();
  await expect(page.getByRole("dialog", { name: "整理所选文件" })).toHaveCount(
    0,
  );
  await expect(page).toHaveURL(/\/resourcelib\/files/);
  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByText(/已选择 2 个文件/)).toBeVisible();
});

test("a folder selection starts the bounded discovery journey instead of a direct intent", async ({
  page,
}) => {
  const discoveryBodies: string[] = [];
  const admissionBodies: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    if (request.url().includes("/files/discoveries")) {
      discoveryBodies.push(request.postData() ?? "");
    }
    if (request.url().includes("/files/organize")) {
      admissionBodies.push(request.postData() ?? "");
    }
  });
  await resetFakeOrganize(page);
  await openFiles(page);

  // A directory is a bounded discovery scope: the row menu offers Organize and
  // the batch action counts it as an admissible selection.
  const moviesRow = page.getByRole("row", { name: /Movies/ });
  await moviesRow.getByRole("checkbox").check();
  // Every selected row is an admitted Organize scope, so the batch action is
  // enabled and no ineligible-remainder hint is shown.
  await expect(page.getByText(/已选择 1 个文件夹/)).toBeVisible();
  await expect(page.getByRole("button", { name: "批量整理" })).toBeEnabled();
  await page.getByRole("button", { name: "批量整理" }).click();

  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(
    /\/resourcelib\/files\?.*organizeDiscovery=organize-discovery-e2e-001/,
  );
  expect(discoveryBodies).toHaveLength(1);
  expect(discoveryBodies[0]).toContain('"paths":["Movies"]');
  expect(discoveryBodies[0]).toContain('"autoPrepare":true');
  // The folder/mixed preparation never uses the direct file-only intent
  // admission; the linked exact plan summary opens inside the same card.
  expect(admissionBodies).toHaveLength(0);
  await expect(card.getByRole("region", { name: "本次整理概览" })).toBeVisible({
    timeout: 30_000,
  });
  // Zero mutation is advertised truthfully in the card's own wording.
  await expect(card.getByText(/分析与翻页不会修改文件/)).toBeVisible();
  await expect(card.getByRole("button", { name: /整批复核/ })).toBeVisible();
});

test("a mixed folder and file selection enters one bounded discovery", async ({
  page,
}) => {
  const discoveryBodies: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/files/discoveries")
    ) {
      discoveryBodies.push(request.postData() ?? "");
    }
  });
  await resetFakeOrganize(page);
  await openFiles(page);

  await page.getByRole("checkbox", { name: "选择 Movies" }).check();
  await page.getByRole("checkbox", { name: "选择 sample.mkv" }).check();
  await expect(page.getByText(/已选择 2 个项目/)).toBeVisible();
  await page.getByRole("button", { name: "批量整理" }).click();

  await expect(
    page.getByRole("dialog", { name: "整理所选文件" }),
  ).toBeVisible();
  await expect(page).toHaveURL(
    /\/resourcelib\/files\?.*organizeDiscovery=organize-discovery-e2e-001/,
  );
  expect(discoveryBodies).toHaveLength(1);
  expect(discoveryBodies[0]).toContain("Movies");
  expect(discoveryBodies[0]).toContain("sample.mkv");
});

test("a folder row Organize action admits exactly that discovery scope", async ({
  page,
}) => {
  const discoveryBodies: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/files/discoveries")
    ) {
      discoveryBodies.push(request.postData() ?? "");
    }
  });
  await resetFakeOrganize(page);
  await openFiles(page);

  await page
    .getByRole("row", { name: /Movies/ })
    .click({ button: "right", position: { x: 40, y: 20 } });
  await page.getByRole("menuitem", { name: "整理" }).click();
  await expect(
    page.getByRole("dialog", { name: "整理所选文件" }),
  ).toBeVisible();
  await expect(page).toHaveURL(
    /\/resourcelib\/files\?.*organizeDiscovery=organize-discovery-e2e-001/,
  );
  expect(discoveryBodies).toHaveLength(1);
  expect(discoveryBodies[0]).toContain('"paths":["Movies"]');
});

test("the same-page preparation links the summary and confirms one exact subset", async ({
  page,
}) => {
  await resetFakeOrganize(page);
  await openFiles(page);
  await page.getByRole("checkbox", { name: "选择 Movies" }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card.getByRole("region", { name: "本次整理概览" })).toBeVisible({
    timeout: 30_000,
  });

  // The card reviews one exact zero-mutation plan first, then offers one
  // compact batch review of the exact subset before the single confirmation.
  await card.getByRole("button", { name: /整批复核/ }).click();
  await expect(page.getByRole("region", { name: "整批复核" })).toBeVisible();
  const batchSummary = card.locator(".mf-organize-batch-summary");
  // The Files host states its own exact selected scope and zero-mutation
  // promise before the single confirmation.
  await expect(
    batchSummary.locator("> div").filter({ hasText: "本次确认" }).locator("dt"),
  ).toHaveText("本次确认");
  await expect(
    batchSummary.locator("> div").filter({ hasText: "本次确认" }).locator("dd"),
  ).toHaveText("1");
  await expect(
    card.getByText(
      "确认后只提交下列已选文件。目标路径、操作和对来源的影响以本页所示方案为准。",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "确认整理 1 项" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "确认整理 1 项" }).click();

  // The proved admission closes the preparation card and opens the shared
  // detail for the exact Task over the original Files directory.
  await expect(page).toHaveURL(
    /\/resourcelib\/files\?.*run=organize-task-e2e-001/,
  );
  await expect(card).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "文件", exact: true }),
  ).toBeVisible();
});

test("the Files URL preparation identity reconnects the same card with no duplicate admission", async ({
  page,
}) => {
  const admissionBodies: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/files/discoveries")
    ) {
      admissionBodies.push(request.postData() ?? "");
    }
  });
  await resetFakeOrganize(page);
  await openFiles(page);
  await page.getByRole("checkbox", { name: "选择 Movies" }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(
    /\/resourcelib\/files\?.*organizeDiscovery=organize-discovery-e2e-001/,
  );

  // A full browser reload keeps the server session; the Files route carried
  // the exact durable preparation identity, so the same preparation reopens
  // without the Explore home and without re-submitting the admission.
  await page.reload();
  await expect(page.getByRole("heading", { name: "登录" })).toHaveCount(0);
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(
    /\/resourcelib\/files\?.*organizeDiscovery=organize-discovery-e2e-001/,
  );
  await openOrganizeOverviewFile(card);
  await expect(
    card.getByRole("heading", { name: /第 1 \/ 1 个/ }),
  ).toBeVisible();
  expect(admissionBodies).toHaveLength(1);
});

test("a matching open preparation reuses one durable record instead of a duplicate", async ({
  page,
}) => {
  await resetFakeOrganize(page);
  await openFiles(page);
  await page.getByRole("checkbox", { name: "选择 Movies" }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible();
  // Closing only leaves this card: the background Files selection survives.
  await card.getByRole("button", { name: "关闭整理弹窗" }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByRole("table")).toBeVisible();
  const moviesCheckbox = page.getByRole("checkbox", {
    name: "选择 Movies",
  });
  if (!(await moviesCheckbox.isChecked())) {
    await moviesCheckbox.check();
  }
  await page.getByRole("button", { name: "批量整理" }).click();

  // The fake reconciles an identical open scope to the same durable record;
  // the card reopens over the same Files page with the same preparation
  // identity, never a second, different one.
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(
    /\/resourcelib\/files\?.*organizeDiscovery=organize-discovery-e2e-001/,
  );
});

test("a budget-limited preparation refuses to freeze and offers the narrowing recovery", async ({
  page,
}) => {
  await resetFakeResourceLibraries(page, "?discoveryLimit=1");
  await resetFakeOrganize(page);
  await openFiles(page);
  await page.getByRole("checkbox", { name: "选择 Movies" }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(
    page.getByRole("dialog", { name: "整理所选文件" }),
  ).toBeVisible();

  // The honest incomplete outcome: the truncated prefix is never offered as
  // an executable subset, and the same preparation states the reason and the
  // only legal next action.
  await expect(
    page.getByRole("heading", { name: "未能完整检查所选目录", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("发现范围不完整", { exact: true })).toBeVisible();
  await expect(
    page.getByText(
      "遍历达到范围限制，本次未产生可确认方案，也未变更媒体。回到文件页缩小范围。",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /确认整理/ })).toHaveCount(0);
});

test("the row Organize action admits the existing durable intent for one eligible file", async ({
  page,
}) => {
  const admissionBodies: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/files/discoveries")
    ) {
      admissionBodies.push(request.postData() ?? "");
    }
  });
  await resetFakeOrganize(page);
  await openFiles(page);

  // The row action admits exactly one eligible regular file through the same
  // in-context preparation workspace.
  await page
    .getByRole("row", { name: /sample\.mkv/ })
    .click({ button: "right", position: { x: 40, y: 20 } });
  await page.getByRole("menuitem", { name: "整理" }).click();
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(
    /\/resourcelib\/files\?.*organizeDiscovery=organize-discovery-e2e-001/,
  );
  expect(admissionBodies).toHaveLength(1);
  expect(admissionBodies[0]).toContain('"paths":["sample.mkv"]');

  // Closing the card returns to the exact originating Files context, with the
  // directory listing intact behind it.
  await card.getByRole("button", { name: "关闭整理弹窗" }).click();
  await expect(card).toHaveCount(0);
  await expect(page).toHaveURL(/\/resourcelib\/files/);
  await expect(page.getByRole("table")).toBeVisible();
});

test("the selection footer admits one bounded multi-file intent", async ({
  page,
}) => {
  const admissionBodies: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/files/discoveries")
    ) {
      admissionBodies.push(request.postData() ?? "");
    }
  });
  await resetFakeOrganize(page);
  await openFiles(page);

  // The selection footer admits a bounded multi-file selection in one ordered
  // request; the card reviews the exact linked subset over that same page.
  await page.getByRole("checkbox", { name: "选择 sample.mkv" }).check();
  await page
    .getByRole("checkbox", { name: "选择 Avatar.2009.1080p.mkv" })
    .check();
  await expect(page.getByText("已选择 2 个文件")).toBeVisible();
  await page.getByRole("button", { name: "批量整理" }).click();
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible();
  expect(admissionBodies).toHaveLength(1);
  expect(admissionBodies[0]).toContain(
    '"paths":["sample.mkv","Avatar.2009.1080p.mkv"]',
  );
  await expect(card.getByRole("region", { name: "本次整理概览" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    card.getByRole("button", { name: "关闭整理弹窗" }),
  ).toBeVisible();
});

test("a rejected Organize admission keeps Files context, selection and a safe retry", async ({
  page,
}) => {
  await resetFakeResourceLibraries(page, "?organizeFail=source_missing");
  const admissionBodies: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/files/discoveries")
    ) {
      admissionBodies.push(request.postData() ?? "");
    }
  });
  await openFiles(page);

  const sampleRow = page.getByRole("row", { name: /sample\.mkv/ });
  await sampleRow.getByRole("checkbox").check();
  await page.getByRole("button", { name: "批量整理" }).click();

  // The failure is explained on the Files item, the ResourceLibrary and
  // directory context survive and the selection is not silently replaced.
  await expect(page.getByText(/所选文件夹或文件已不存在/)).toBeVisible();
  await expect(page).toHaveURL(/\/resourcelib\/files/);
  await expect(sampleRow.getByRole("checkbox")).toBeChecked();
  await expect(page.getByText(/已选择 1 个文件/)).toBeVisible();
  expect(admissionBodies).toHaveLength(1);
  expect(admissionBodies[0]).toContain('"paths":["sample.mkv"]');
});

test("list and grid presentation switch and bounded pagination", async ({
  page,
}) => {
  await openFiles(page);

  // Grid presentation renders the same live entries without a table.
  await page.getByRole("button", { name: "网格视图" }).click();
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.getByText(/sample\.mkv/)).toBeVisible();
  await page.getByRole("button", { name: "列表视图" }).click();
  await expect(page.getByRole("table")).toBeVisible();
  // Bounded pagination: next page uses the server cursor, previous returns.
  await expect(page.getByText("共 7 个项目")).toBeVisible();
  await expect(page.getByRole("button", { name: "上一页" })).toBeDisabled();
  await page.getByRole("button", { name: "下一页" }).click();
  await expect(page.getByText("共 7 个项目")).toBeVisible();
  await page.getByRole("button", { name: "上一页" }).click();
  await expect(page.getByRole("button", { name: "上一页" })).toBeDisabled();
});

test("empty and recoverable failure states preserve the Files context", async ({
  page,
}) => {
  await openFiles(page);

  // Enter a directory the fake Storage reports as empty.
  await openDirectory(page, "Others");
  await expect(
    page.getByText(/此目录为空。可以刷新或返回上一级目录。/),
  ).toBeVisible();

  // Returning to the root keeps the page context and the read GET-only.
  await page.getByRole("button", { name: "返回资源库根目录" }).click();
  await expect(page.getByText(/sample\.mkv/)).toBeVisible();
});

test("not-found directory failure keeps the bounded recovery affordances", async ({
  page,
}) => {
  const apiRequests = apiRequestsOf(page);
  await openFiles(page, VIEWER_TOKEN, "?path=missing", false);
  await expect(
    page.getByRole("heading", { name: "Directory not found" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "返回资源库根目录" }),
  ).toBeVisible();
  expect(apiRequests.every((request) => request.method === "GET")).toBe(true);
});

test("unavailable and malformed reads keep page context and safe retry", async ({
  page,
}) => {
  const apiRequests = apiRequestsOf(page);
  await openFiles(page, VIEWER_TOKEN, "?path=unavailable", false);
  await expect(
    page.getByRole("heading", { name: "Storage read failed" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "重试" })).toBeVisible();
  await page.goto("/resourcelib/files?path=malformed");
  await submitSignIn(page, accountForToken(VIEWER_TOKEN));
  await expect(
    page.getByRole("heading", { name: "文件", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "文件读取不可用" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Refresh" })).toBeVisible();
  expect(apiRequests.every((request) => request.method === "GET")).toBe(true);
});

test("invalid URL path is rejected locally without a Storage browse request", async ({
  page,
}) => {
  const apiRequests = apiRequestsOf(page);
  await openFiles(page, VIEWER_TOKEN, "?path=../outside", false);
  await expect(page.getByRole("heading", { name: "路径无效" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "返回资源库根目录" }),
  ).toBeVisible();
  expect(
    apiRequests.some((request) =>
      request.url.includes("/api/resource-libraries/"),
    ),
  ).toBe(false);
});

test("ResourceLibrary Save keeps the old Active on failure and retries once safely", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const response = await fetch(
      "/__test__/reset-resource-library?failOnce=1",
      {
        method: "POST",
      },
    );
    if (!response.ok) throw new Error("resource-library fake reset failed");
  });
  const apiRequests = apiRequestsOf(page);
  await openFiles(page);

  await page.getByRole("button", { name: "+ 添加资源库" }).click();
  await page.getByLabel("名称 *").fill("E2E New Library");
  await page.getByLabel("资源库 ID *").fill("new-e2e-library");
  await page.getByRole("button", { name: "下一步" }).click();
  await page.getByLabel("资源库根路径 *").fill("media/new");
  await page.getByRole("button", { name: "下一步" }).click();
  await page.getByRole("button", { name: "保存" }).click();

  // The checked-activation failure is recoverable: the same confirmation
  // step and values remain, and the old Active is explicitly reported.
  await expect(page.getByRole("heading", { name: "确认" })).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("旧 Active 仍在使用");
  await expect(page.getByText("E2E New Library")).toBeVisible();
  await expect(page.getByText("new-e2e-library")).toBeVisible();
  await expect(page.getByRole("button", { name: "保存" })).toBeEnabled();

  // The explicit retry succeeds and then refreshes authoritative status and
  // live Files state. No workflow or Storage mutation is fabricated.
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page.getByRole("heading", { name: "添加资源库" })).toHaveCount(
    0,
  );
  // Two enabled libraries now render the card strip with the saved library
  // selected, and the root/path summary resolves from the same selection.
  await expect(
    page
      .locator(".mf-library-card-select")
      .filter({ hasText: "E2E New Library" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page
      .locator(".mf-library-root-summary")
      .getByText("/media/new", { exact: true }),
  ).toBeVisible();

  const savePosts = apiRequests.filter(
    (request) =>
      request.method === "POST" &&
      request.url.includes("/api/resource-libraries"),
  );
  expect(savePosts).toHaveLength(2);
  expect(
    apiRequests.every(
      (request) =>
        request.method === "GET" ||
        request.url.includes("/api/resource-libraries"),
    ),
  ).toBe(true);
});

test("controlled 1536x1024 success-state evidence screenshot", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 1024 });
  await openFiles(page);

  // Recreate the reference state: browse Movies -> Avatar (2009) and select
  // the video file so the selected row and footer counts are visible.
  await openDirectory(page, "Movies");
  await openDirectory(page, "Avatar (2009)");
  await expect(page.getByText(/Avatar\.2009\.1080p\.mkv/)).toBeVisible();
  await page
    .getByRole("checkbox", { name: "选择 Avatar.2009.1080p.mkv" })
    .check();
  await expect(page.getByText(/已选择 1 个文件/)).toBeVisible();

  await page.getByRole("button", { name: "+ 添加资源库" }).click();
  const card = page.getByRole("dialog", { name: "添加资源库" });
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: "1 基本信息" })).toBeVisible();

  await page.screenshot({
    path: "test-results/files-success-1536x1024.png",
    fullPage: false,
    // The shared card's entrance is short; capture the settled state.
    animations: "disabled",
  });
  await expect(page.getByText(/已选择 1 个文件/)).toBeVisible();
});

test("refresh stops presenting a directory removed outside MediaFlow", async ({
  page,
}) => {
  await resetFakeResourceLibraries(page);
  const apiRequests = apiRequestsOf(page);
  await openFiles(page);

  // A live read shows the nested directory as a real table row.
  await openDirectory(page, "Movies");
  await expect(
    page.getByRole("row", { name: "文件条目 Avatar (2009)" }),
  ).toBeVisible();
  await page.getByRole("checkbox", { name: "选择 Avatar (2009)" }).check();
  await expect(page.getByText(/已选择 1 个文件夹/)).toBeVisible();

  // The directory is deleted outside the Web page.
  await page.evaluate(
    async (target) => {
      const response = await fetch(target, { method: "POST" });
      if (!response.ok) throw new Error("external directory removal failed");
    },
    `/__test__/remove-directory?path=${encodeURIComponent("Movies/Avatar (2009)")}`,
  );

  // 刷新 re-reads live Storage: the removed directory is gone from the
  // listing, its stale selection is cleared, and surviving entries stay.
  await page.getByRole("button", { name: /刷新/ }).click();
  await expect(
    page.getByRole("row", { name: "文件条目 Avatar (2009)" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("checkbox", { name: "选择 Avatar (2009)" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("row", { name: "文件条目 Inception (2010)" }),
  ).toBeVisible();
  await expect(page.getByText(/已选择 0 个/)).toBeVisible();

  // The refresh stayed the existing bounded GET-only read with no FileIndex
  // authority and no mutation request.
  expect(apiRequests.every((request) => request.method === "GET")).toBe(true);
  expect(
    apiRequests.every((request) => !request.url.includes("file-index")),
  ).toBe(true);
});

const FAKE_RESET = "/__test__/reset-resource-library";
const FAKE_RESET_ORGANIZE = "/__test__/reset-organize";

test("a live directory whose exact name ends with a space stays distinguishable and opens", async ({
  page,
}) => {
  const apiRequests = apiRequestsOf(page);
  // Live Storage in this session really contains the directory `电影/SSH `
  // (one trailing ASCII space) and no directory named `电影/SSH`.  The Files
  // journey must keep that exact identity through the model boundary, the
  // presentation and the navigation: opening the entry has to request the
  // exact encoded path and open the live directory instead of producing a
  // false not-found.
  await resetFakeResourceLibraries(page, "?libraries=1&whitespace=1");
  await openFiles(page);

  // The live root contains the parent directory; enter it.
  await openDirectory(page, "电影");

  // The table row makes the invisible boundary character explicit while
  // rendering the server value itself unchanged.
  const exactRow = page.getByRole("row", {
    name: /SSH\s?（名称结尾包含空格）/,
  });
  await expect(exactRow).toBeVisible();
  await expect(exactRow.locator(".mf-ws-value")).toHaveText("SSH ");
  await expect(
    exactRow.getByRole("checkbox", { name: /选择 SSH\s?（名称结尾包含空格）/ }),
  ).toBeVisible();

  // The operator opens the exact live directory from its visible row.
  await exactRow.getByRole("button", { name: /SSH/ }).click();
  await expect(page.getByText(/inside\.mkv/)).toBeVisible();
  await expect(page.getByText("路径无效")).toHaveCount(0);
  // No bounded not-found state was fabricated for a directory that exists.
  await expect(
    page.getByRole("heading", { name: "Directory not found" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "文件读取不可用" }),
  ).toHaveCount(0);

  // The navigation requested the exact encoded ResourceLibrary-relative path
  // and never a trimmed sibling path.
  const readPaths = apiRequests
    .map((request) => new URL(request.url).searchParams.get("path"))
    .filter((value): value is string => value !== null);
  expect(readPaths).toContain("电影/SSH ");
  expect(readPaths).not.toContain("电影/SSH");
  expect(
    apiRequests.some((request) =>
      request.url.includes(
        "path=" +
          new URLSearchParams({ path: "电影/SSH " }).toString().slice(5),
      ),
    ),
  ).toBe(true);

  // The breadcrumb for the exact directory keeps the same identity.
  const exactCrumb = page
    .getByRole("navigation", { name: "资源库面包屑" })
    .getByRole("button", { name: /SSH\s?（名称结尾包含空格）/ });
  await expect(exactCrumb).toBeVisible();
  await expect(exactCrumb.locator(".mf-ws-value")).toHaveText("SSH ");

  // Opening and browsing stayed the existing bounded GET-only read: no
  // FileIndex authority, no mutation and no automatic alternate-path retry.
  expect(apiRequests.every((request) => request.method === "GET")).toBe(true);
  expect(
    apiRequests.every((request) => !request.url.includes("file-index")),
  ).toBe(true);
});

test("the trimmed sibling path is genuinely absent, keeping the real not-found state", async ({
  page,
}) => {
  // Counterpart to the exact-identity test: in this live Storage the trimmed
  // path really does not exist, so a request for it must still receive the
  // existing bounded not-found state with its recovery affordance.  This
  // proves the regression test cannot pass merely because the fake answers
  // every path.
  await resetFakeResourceLibraries(page, "?libraries=1&whitespace=1");
  await openFiles(
    page,
    VIEWER_TOKEN,
    "?resourceLibraryId=lib-a&path=" + encodeURIComponent("电影/SSH"),
    false,
  );
  await expect(
    page.getByRole("heading", { name: "Directory not found" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "返回资源库根目录" }),
  ).toBeVisible();
});

/**
 * Pin one deterministic manual-Organize fake session for this test: the
 * admission evidence and the admitted item paths stay isolated from every
 * other (possibly parallel) worker.
 */
async function resetFakeOrganize(page: Page): Promise<void> {
  await page.goto("/");
  await page.evaluate(async (target) => {
    const reset = await fetch(target, { method: "POST" });
    if (!reset.ok) throw new Error("organize fake reset failed");
  }, FAKE_RESET_ORGANIZE);
}

async function resetFakeResourceLibraries(
  page: Page,
  query = "",
): Promise<void> {
  await page.goto("/");
  // The fake server binds its fixture state to a session cookie; the Set-Cookie
  // on this bootstrap request pins the session for the whole test.
  await page.evaluate(async (target) => {
    const reset = await fetch(target, { method: "POST" });
    if (!reset.ok) throw new Error("resource-library fake reset failed");
  }, FAKE_RESET + query);
}

test.beforeEach(async ({ page }) => {
  // The fake's mutable command/delete/transfer state is bound to its session
  // cookie. Pin a fresh session before any request observer or user command so
  // this suite never falls back to the shared default bucket.
  await resetFakeResourceLibraries(page);
});

test("normal entry keeps the Add ResourceLibrary drawer closed", async ({
  page,
}) => {
  const apiRequests = apiRequestsOf(page);
  await page.goto("/resourcelib/files");
  await submitSignIn(page, accountForToken(VIEWER_TOKEN));
  await expect(
    page.getByRole("heading", { name: "文件", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByRole("heading", { name: "添加资源库" })).toHaveCount(
    0,
  );

  // Only explicit activation opens the drawer; Cancel restores the normal
  // layout and keeps the invocation control usable again.
  await page.getByRole("button", { name: "+ 添加资源库" }).click();
  await expect(page.getByRole("heading", { name: "添加资源库" })).toBeVisible();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("heading", { name: "添加资源库" })).toHaveCount(
    0,
  );
  expect(apiRequests.every((request) => request.method === "GET")).toBe(true);
});

test("zero-library Active configuration renders the full-width empty state", async ({
  page,
}) => {
  const apiRequests = apiRequestsOf(page);
  await resetFakeResourceLibraries(page, "?empty=1");
  await openFiles(page, VIEWER_TOKEN, "", false);

  await expect(
    page.getByText("尚未添加资源库。添加后即可在这里浏览和整理文件。"),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "尚未添加资源库" }),
  ).toBeVisible();
  await expect(
    page.getByText("请先添加一个资源库，选择存储位置和文件根路径。"),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "+ 添加资源库" })).toHaveCount(
    2,
  );
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.getByLabel("目录", { exact: true })).toHaveCount(0);

  // No ResourceLibrary-scoped request without an exact enabled library.
  expect(
    apiRequests.some((request) =>
      /\/api\/resource-libraries\/[^/]+\/files/.test(request.url),
    ),
  ).toBe(false);
});

test("card strip fills the width, overflow popover promotes the selection", async ({
  page,
}) => {
  await resetFakeResourceLibraries(page, "?libraries=5");
  await openFiles(page);

  const strip = page.locator(".mf-library-strip");
  for (const name of ["资源库A", "资源库B", "资源库C"]) {
    await expect(
      strip.getByRole("button", { name, exact: true }),
    ).toBeVisible();
  }
  const more = page.getByRole("button", { name: "更多资源库" });
  await expect(more).toBeVisible();
  await more.click();

  const popover = page.getByRole("dialog", { name: "更多资源库" });
  await expect(popover).toBeVisible();
  await expect(popover.getByRole("button", { name: /资源库D/ })).toBeVisible();
  await popover.getByRole("button", { name: /资源库D/ }).click();
  await expect(popover).toHaveCount(0);

  // The overflow selection is promoted into the visible card row and the
  // previously visible overflow candidate returns to the popover.
  await expect(
    page
      .locator(".mf-library-strip")
      .getByRole("button", { name: "资源库D", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page
      .locator(".mf-library-root-summary")
      .getByText("/library-d", { exact: true }),
  ).toBeVisible();
});

test("create folder and rename complete through the direct command dialogs", async ({
  page,
}) => {
  await openFiles(page);

  await page.getByRole("button", { name: "新建文件夹" }).click();
  const createDialog = page.getByRole("dialog", { name: "新建文件夹" });
  await createDialog.getByLabel("名称").fill("bad/name");
  await page.getByRole("button", { name: "创建" }).click();
  await expect(page.getByRole("alert")).toContainText("单个安全文件名");

  await createDialog.getByLabel("名称").fill("E2E 新目录");
  await page.getByRole("button", { name: "创建" }).click();
  await expect(page.getByRole("dialog", { name: "新建文件夹" })).toHaveCount(0);

  const row = page.getByRole("row", { name: /readme\.txt/ });
  await row.click({ button: "right", position: { x: 40, y: 20 } });
  await page.getByRole("menuitem", { name: "重命名" }).click();
  const renameInput = page.getByLabel("新名称");
  await expect(renameInput).toHaveValue("readme.txt");
  await renameInput.fill("renamed-by-e2e.txt");
  await page.getByRole("button", { name: "重命名", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "重命名" })).toHaveCount(0);
});

test("bounded text edit saves through the stale-safe editor", async ({
  page,
}) => {
  await resetFakeResourceLibraries(page, "?textStale=1");
  await openFiles(page);

  const row = page.getByRole("row", { name: /readme\.txt/ });
  await row.click({ button: "right", position: { x: 40, y: 20 } });
  await page.getByRole("menuitem", { name: "编辑" }).click();
  const editor = page.getByRole("dialog", { name: /编辑文本/ });
  const textarea = editor.getByLabel(/编辑 readme\.txt/);
  await expect(textarea).toHaveValue(/fake bounded text/);
  await textarea.fill("operator edits");
  await editor.getByRole("button", { name: "保存" }).click();

  // The backend stale rejection keeps the edited content and explains the
  // safe recovery without overwriting the newer server version.
  await expect(page.getByText(/文件在打开后已发生变化/).first()).toBeVisible();
  await expect(textarea).toHaveValue("operator edits");
  await editor.getByRole("button", { name: "关闭", exact: true }).click();
});

test("bounded delete shows the impact summary and requires one confirmation", async ({
  page,
}) => {
  const commandBodies: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/files/commands")
    ) {
      commandBodies.push(request.postData() ?? "");
    }
  });
  await openFiles(page);

  await page.getByRole("checkbox", { name: "选择 Movies" }).check();
  const impactResponsePromise = page.waitForResponse((response) =>
    response.url().includes("/files/delete-impact"),
  );
  await page.getByRole("button", { name: "删除", exact: true }).click();
  const impactDocument = (await (await impactResponsePromise).json()) as {
    scopeDigest: string;
  };
  const dialog = page.getByRole("dialog", { name: "删除确认" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/即将永久删除/)).toBeVisible();
  await expect(dialog.getByText(/2 个文件夹/)).toBeVisible();

  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  const result = page.getByRole("dialog", { name: "删除结果" });
  await expect(result).toBeVisible();
  await expect(result.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText(/删除已完成 3 项/)).toBeVisible();
  await page
    .getByRole("dialog", { name: "删除结果" })
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  expect(commandBodies).toHaveLength(1);
  expect(impactDocument.scopeDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(
    (JSON.parse(commandBodies[0] ?? "{}") as { confirmationDigest: string })
      .confirmationDigest,
  ).toBe(impactDocument.scopeDigest);
});

test("unreferenced ResourceLibrary removal is confirmed and keeps Storage truth", async ({
  page,
}) => {
  await resetFakeResourceLibraries(page, "?libraries=1");
  await openFiles(page);

  await page.getByRole("button", { name: "资源库操作 资源库A" }).click();
  await page.getByRole("menuitem", { name: "删除资源库" }).click();
  const dialog = page.getByRole("dialog", { name: "删除资源库" });
  await expect(
    dialog.getByText(/未发现自动化任务或整理规则引用/),
  ).toBeVisible();
  await expect(
    dialog.getByText(
      "只会删除 MediaFlow 中的资源库配置。不会删除 Storage 中的任何文件或文件夹。",
    ),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByRole("button", { name: "资源库操作 资源库A" }).click();
  await page.getByRole("menuitem", { name: "删除资源库" }).click();
  await dialog.getByRole("button", { name: "删除资源库", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "删除资源库" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "资源库A" })).toHaveCount(0);
});

test("referenced ResourceLibrary removal stays blocked with bounded evidence", async ({
  page,
}) => {
  await openFiles(page);

  // Two base libraries render the strip: select the `source` card, then open
  // that card's own action menu.
  await page
    .locator(".mf-library-strip")
    .getByRole("button", { name: "source", exact: true })
    .click();
  await expect(
    page
      .locator(".mf-library-root-summary")
      .getByText("/media/incoming", { exact: true }),
  ).toBeVisible();
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/") &&
      request.method() !== "GET"
    ) {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  await page.getByRole("button", { name: "资源库操作 source" }).click();
  await page.getByRole("menuitem", { name: "删除资源库" }).click();
  const dialog = page.getByRole("dialog", { name: "删除资源库" });
  await expect(dialog.getByText(/仍被 1/)).toBeVisible();
  await expect(dialog.getByText("识别配置 · A", { exact: true })).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "删除资源库", exact: true }),
  ).toBeDisabled();
  await expect(
    dialog.getByRole("button", {
      name: "前往自动化管理处理自动化定义引用",
    }),
  ).toHaveCount(0);

  // The reference opens the current read-only recognition inventory, not
  // the retired recognition-rule section or /review handoff.
  await dialog.getByRole("button", { name: "前往识别配置查看引用" }).click();
  await expect(page).toHaveURL(/\/rules$/);
  await expect(
    page.getByRole("heading", { name: "整理规则", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "查看 Normal Movie · A" }).click();
  const config = page.getByRole("dialog", { name: "查看识别配置" });
  await expect(config.getByLabel("ID", { exact: true })).toHaveValue("A");
  await config.getByRole("button", { name: "关闭查看" }).click();
  await expect(page).toHaveURL(/\/rules$/);
  expect(writes).toEqual([]);
  await page.goBack();
  await expect(page).toHaveURL(/\/resourcelib\/files/);
  await expect(
    page
      .locator(".mf-library-root-summary")
      .getByText("/media/incoming", { exact: true }),
  ).toBeVisible();
});

test("automation-only ResourceLibrary references open the current Automation management entry", async ({
  page,
}) => {
  await resetFakeResourceLibraries(page, "?references=automation");
  await openFiles(page);
  await page
    .locator(".mf-library-strip")
    .getByRole("button", { name: "source", exact: true })
    .click();
  await expect(
    page
      .locator(".mf-library-root-summary")
      .getByText("/media/incoming", { exact: true }),
  ).toBeVisible();
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/") &&
      request.method() !== "GET"
    ) {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });

  await page.getByRole("button", { name: "资源库操作 source" }).click();
  await page.getByRole("menuitem", { name: "删除资源库" }).click();
  const dialog = page.getByRole("dialog", { name: "删除资源库" });
  await expect(
    dialog.getByText(/自动化定义 · automation-def-e2e-001/),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "删除资源库", exact: true }),
  ).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: "前往识别配置查看引用" }),
  ).toHaveCount(0);

  await dialog
    .getByRole("button", {
      name: "前往自动化管理处理自动化定义引用",
    })
    .click();
  await expect(page).toHaveURL(/\/operations\/automation$/);
  await expect(
    page.getByRole("heading", { name: "自动化", exact: true, level: 2 }),
  ).toBeVisible();
  const row = page.getByRole("row", { name: /Nightly automation/ });
  await expect(row).toBeVisible();
  await expect(row.getByRole("button", { name: "编辑" })).toBeVisible();
  expect(writes).toEqual([]);

  await page.goBack();
  await expect(page).toHaveURL(/\/resourcelib\/files/);
  await expect(
    page
      .locator(".mf-library-root-summary")
      .getByText("/media/incoming", { exact: true }),
  ).toBeVisible();
});

test("mixed ResourceLibrary references expose both current management entries", async ({
  page,
}) => {
  await resetFakeResourceLibraries(page, "?references=mixed");
  await openFiles(page);
  await page
    .locator(".mf-library-strip")
    .getByRole("button", { name: "source", exact: true })
    .click();
  await expect(
    page
      .locator(".mf-library-root-summary")
      .getByText("/media/incoming", { exact: true }),
  ).toBeVisible();
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/") &&
      request.method() !== "GET"
    ) {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });

  await page.getByRole("button", { name: "资源库操作 source" }).click();
  await page.getByRole("menuitem", { name: "删除资源库" }).click();
  const dialog = page.getByRole("dialog", { name: "删除资源库" });
  await expect(dialog.getByText(/仍被 2/)).toBeVisible();
  await expect(dialog.getByText("识别配置 · A", { exact: true })).toBeVisible();
  await expect(
    dialog.getByText(/自动化定义 · automation-def-e2e-001/),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "删除资源库", exact: true }),
  ).toBeDisabled();

  await dialog.getByRole("button", { name: "前往识别配置查看引用" }).click();
  await expect(page).toHaveURL(/\/rules$/);
  await page.getByRole("button", { name: "查看 Normal Movie · A" }).click();
  const config = page.getByRole("dialog", { name: "查看识别配置" });
  await expect(config.getByLabel("ID", { exact: true })).toHaveValue("A");
  await config.getByRole("button", { name: "关闭查看" }).click();
  await expect(page).toHaveURL(/\/rules$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/resourcelib\/files/);
  await expect(
    page
      .locator(".mf-library-root-summary")
      .getByText("/media/incoming", { exact: true }),
  ).toBeVisible();

  await page.getByRole("button", { name: "资源库操作 source" }).click();
  await page.getByRole("menuitem", { name: "删除资源库" }).click();
  const automationDialog = page.getByRole("dialog", { name: "删除资源库" });
  await automationDialog
    .getByRole("button", {
      name: "前往自动化管理处理自动化定义引用",
    })
    .click();
  await expect(page).toHaveURL(/\/operations\/automation$/);
  const row = page.getByRole("row", { name: /Nightly automation/ });
  await expect(row).toBeVisible();
  await expect(row.getByRole("button", { name: "编辑" })).toBeVisible();
  expect(writes).toEqual([]);

  await page.goBack();
  await expect(page).toHaveURL(/\/resourcelib\/files/);
  await expect(
    page
      .locator(".mf-library-root-summary")
      .getByText("/media/incoming", { exact: true }),
  ).toBeVisible();
});

test("a stale removal confirmation keeps the dialog open with a re-review action", async ({
  page,
}) => {
  await resetFakeResourceLibraries(page, "?libraries=1");
  await openFiles(page);

  await page.getByRole("button", { name: "资源库操作 资源库A" }).click();
  await page.getByRole("menuitem", { name: "删除资源库" }).click();
  const dialog = page.getByRole("dialog", { name: "删除资源库" });
  await expect(
    dialog.getByText(/未发现自动化任务或整理规则引用/),
  ).toBeVisible();
  // Submit a confirmation bound to a stale revision identity: the backend
  // refuses it, the prior Active stays authoritative and the dialog offers
  // the explicit re-preview action instead of closing as a success.
  await page.evaluate(() => {
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (
        init?.method === "DELETE" &&
        String(input).endsWith("/api/resource-libraries/lib-a")
      ) {
        const body = JSON.parse(String(init.body));
        return originalFetch(input, {
          ...init,
          body: JSON.stringify({
            ...body,
            expectedRevisionId: "rev-e2e-stale",
            expectedVersion: 1,
            expectedDigest: "digest-e2e-stale",
          }),
        });
      }
      return originalFetch(input, init);
    };
  });
  await dialog.getByRole("button", { name: "删除资源库", exact: true }).click();
  await expect(dialog.getByText(/删除确认已过期|本次删除未执行/)).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "重新获取预览并重审" }),
  ).toBeVisible();
  await expect(
    dialog.getByText(/未发现自动化任务或整理规则引用/),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The refused removal keeps the library configured.
  await expect(
    page.getByRole("button", { name: "资源库A" }).first(),
  ).toBeVisible();
});

test("every non-menu point of a ResourceLibrary card selects it and the menu never does", async ({
  page,
}) => {
  await openFiles(page);
  const strip = page.locator(".mf-library-strip");
  await expect(strip).toBeVisible();

  const selection = strip.getByRole("button", { name: "source", exact: true });
  await expect(selection).toBeVisible();
  // The selection control covers the complete card geometry, so the corners
  // and padding edges — the previous pointer dead zones — all select.
  const card = selection.locator(
    "xpath=ancestor::div[contains(@class,'mf-library-card')]",
  );
  const box = (await card.boundingBox())!;
  expect(box).not.toBeNull();
  const points: Array<[number, number]> = [
    [box.x + 6, box.y + 6],
    [box.x + box.width - 6, box.y + 6],
    [box.x + 6, box.y + box.height - 6],
    [box.x + box.width / 2, box.y + 6],
    [box.x + 6, box.y + box.height / 2],
  ];
  // A pre-condition: the hit target resolves to the selection control itself.
  for (const [x, y] of points) {
    const hit = await page.evaluate(
      ([px, py]) =>
        (document.elementFromPoint(px, py) as Element | null)?.closest(
          ".mf-library-card-select",
        )?.tagName ?? null,
      [x, y],
    );
    expect(hit).toBe("BUTTON");
  }
  // Selecting from any non-menu point of the card: one click selects exactly
  // once and the `…` sibling appears without switching anything.
  await selection.click();
  await expect(selection).toHaveAttribute("aria-pressed", "true");

  // The selected card's `…` action never switches the library.
  const menuTrigger = card.locator(".mf-card-more");
  await expect(menuTrigger).toBeVisible();
  await menuTrigger.click();
  const menu = page.getByRole("menu", { name: /资源库操作 source/ });
  await expect(menu).toBeVisible();
  await expect(selection).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(selection).toHaveAttribute("aria-pressed", "true");
});

test("the bounded multi-selection Delete encodes repeated path values end to end", async ({
  page,
}) => {
  const impactUrls: string[] = [];
  const commandBodies: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes("/files/delete-impact")) impactUrls.push(url);
    if (request.method() === "POST" && url.includes("/files/commands")) {
      commandBodies.push(request.postData() ?? "");
    }
  });
  await page.request.post("/__test__/reset-resource-library");
  await openFiles(page);

  // One directory plus one file: two confirmed top-level paths in one request.
  await page.getByRole("checkbox", { name: "选择 Movies" }).check();
  await page.getByRole("checkbox", { name: "选择 readme.txt" }).check();
  const impactResponsePromise = page.waitForResponse((response) =>
    response.url().includes("/files/delete-impact"),
  );
  await page.getByRole("button", { name: "删除", exact: true }).click();
  const impactDocument = (await (await impactResponsePromise).json()) as {
    scopeDigest: string;
  };
  const dialog = page.getByRole("dialog", { name: "删除确认" });
  await expect(dialog.getByText(/即将永久删除/)).toBeVisible();
  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "删除结果" })).toBeVisible();
  await expect(page.getByText(/删除已完成 4 项/)).toBeVisible();
  await page
    .getByRole("dialog", { name: "删除结果" })
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  expect(impactUrls).toHaveLength(1);
  const query = new URL(impactUrls[0]).search;
  expect(query).toContain("path=Movies");
  expect(query).toContain("path=readme.txt");
  expect(commandBodies).toHaveLength(1);
  expect(impactDocument.scopeDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(
    (JSON.parse(commandBodies[0] ?? "{}") as { confirmationDigest: string })
      .confirmationDigest,
  ).toBe(impactDocument.scopeDigest);
});

test("a ten-row directory scrolls to the final row with an unclipped portal menu", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 1024 });
  await openFiles(page);

  await openDirectory(page, "TV");
  await expect(page.getByText("共 12 个项目")).toBeVisible();
  const viewport = page.locator(".mf-files-table-scroll");
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const element = document.querySelector(
          ".mf-files-table-scroll",
        ) as HTMLElement | null;
        if (element === null) return null;
        return { scroll: element.scrollHeight, client: element.clientHeight };
      }),
    )
    .toEqual({ scroll: expect.any(Number), client: expect.any(Number) });
  const geometry = await page.evaluate(() => {
    const element = document.querySelector(
      ".mf-files-table-scroll",
    ) as HTMLElement | null;
    if (element === null) return null;
    const style = window.getComputedStyle(element);
    return {
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      overflowY: style.overflowY,
      minHeight: style.minHeight,
    };
  });
  expect(geometry).not.toBeNull();
  expect(geometry!.overflowY).toBe("auto");
  expect(geometry!.minHeight).toBe("0px");
  expect(geometry!.scrollHeight).toBeGreaterThan(geometry!.clientHeight);

  // Wheel to the bottom: the viewport itself scrolls, not the page.
  await viewport.hover();
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const element = document.querySelector(
          ".mf-files-table-scroll",
        ) as HTMLElement | null;
        if (element === null) return -1;
        element.scrollTop = element.scrollHeight;
        return element.scrollTop;
      }),
    )
    .toBeGreaterThan(0);
  for (let index = 0; index < 4; index += 1) {
    await page.mouse.wheel(0, 400);
  }
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const viewport = document.querySelector(
          ".mf-files-table-scroll",
        ) as HTMLElement | null;
        const trigger = viewport
          ? ([...viewport.querySelectorAll("tr[data-row-menu]")].at(
              -1,
            ) as HTMLElement | null)
          : null;
        if (viewport === null || trigger === null) return false;
        const row = trigger.closest("tr") as HTMLElement;
        const rowRect = row.getBoundingClientRect();
        const viewportRect = viewport.getBoundingClientRect();
        return (
          rowRect.bottom <= viewportRect.bottom + 1 &&
          rowRect.top >= viewportRect.top + 1
        );
      }),
    )
    .toBe(true);
  await expect(page.getByText("共 12 个项目")).toBeVisible();

  // The bottom-row menu renders through the portal layer above the clipping
  // context and every action is hit-testable on screen.
  await page
    .getByRole("row", { name: /文件条目 Show\.S01E12\.mkv/ })
    .click({ button: "right", position: { x: 40, y: 20 } });
  const menu = page.getByRole("menu", { name: "条目操作 Show.S01E12.mkv" });
  await expect(menu).toBeVisible();
  const menuGeometry = await menu.evaluate((element) => {
    const style = window.getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      position: style.position,
      parent: element.parentElement?.tagName ?? "",
      top: rect.top,
      bottom: rect.bottom,
      height: rect.height,
    };
  });
  expect(menuGeometry.parent).toBe("BODY");
  expect(menuGeometry.position).toBe("fixed");
  expect(menuGeometry.top).toBeGreaterThanOrEqual(0);
  expect(menuGeometry.bottom).toBeLessThanOrEqual(1024);
  expect(menuGeometry.height).toBeGreaterThan(0);
  for (const item of ["复制", "移动", "重命名", "删除"]) {
    const entry = menu.getByRole("menuitem", { name: item });
    await expect(entry).toBeVisible();
    const box = (await entry.boundingBox())!;
    const hit = await page.evaluate(
      ([px, py]) =>
        (document.elementFromPoint(px, py) as Element | null)?.closest(
          ".mf-row-menu-portal",
        )?.tagName ?? null,
      [box.x + box.width / 2, box.y + box.height / 2],
    );
    expect(hit).toBe("DIV");
  }
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  // Focus returns to the exact invoking row control.
  await expect(
    page.getByRole("row", { name: /文件条目 Show\.S01E12\.mkv/ }),
  ).toBeFocused();
});

test("copy completes through the live destination picker with one confirmed submission", async ({
  page,
}) => {
  const impactUrls: string[] = [];
  const transferBodies: string[] = [];
  const projectionUrls: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes("/files/transfer-impact")) impactUrls.push(url);
    if (request.method() === "POST" && url.includes("/files/transfers")) {
      transferBodies.push(request.postData() ?? "");
    }
    if (request.method() === "GET" && /files\/transfers\/task-/.test(url)) {
      projectionUrls.push(url);
    }
  });
  await openFiles(page);

  await page
    .getByRole("row", { name: /文件条目 sample\.mkv/ })
    .click({ button: "right", position: { x: 40, y: 20 } });
  await page.getByRole("menuitem", { name: "复制" }).click();
  const dialog = page.getByRole("dialog", { name: "复制到…" });
  await expect(dialog).toBeVisible();
  // The picker is live-Storage authoritative and zero-mutation: navigating the
  // destination tree issues bounded reads and no mutation request.
  await expect(dialog.getByText(/到所选资源库/)).toBeVisible();
  await expect(dialog.getByText("目标：/（根目录）")).toBeVisible();
  await dialog
    .getByRole("listbox", { name: "目标子目录" })
    .getByRole("option", { name: "Movies", exact: true })
    .click();
  await expect(dialog.getByText("目标：/Movies")).toBeVisible();
  await dialog.getByRole("button", { name: "复制", exact: true }).click();

  // Admission returns the durable queued identity immediately: the dialog
  // switches to the progress view and follows the queued -> running ->
  // terminal projection without any raw Task-ID copy/paste or execution-token
  // ceremony.
  const progressDialog = page.getByRole("dialog", { name: "复制进度" });
  await expect(progressDialog).toBeVisible({ timeout: 5_000 });
  await expect(progressDialog.getByText(/传输完成/)).toBeVisible({
    timeout: 10_000,
  });
  await progressDialog
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  expect(impactUrls).toHaveLength(1);
  expect(impactUrls[0]).toContain("operation=copy");
  expect(impactUrls[0]).toContain("toPath=Movies");
  expect(transferBodies).toHaveLength(1);
  expect(transferBodies[0]).toContain(
    '"manifestDigest":"t1.fake-manifest-sample.mkv-resources-Movies-copy-fail"',
  );
  expect(transferBodies[0]).toContain('"conflictMode":"fail"');
  // The Web followed the durable transfer projection by polling.
  expect(projectionUrls.length).toBeGreaterThan(0);
});

test("copy dialog keeps keyboard focus inside and returns it to the files selection bar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 560 });
  await openFiles(page);
  await page.getByRole("checkbox", { name: "选择 sample.mkv" }).check();
  const trigger = page.getByRole("button", { name: "复制", exact: true });
  await expect(trigger).toBeEnabled();
  await trigger.scrollIntoViewIfNeeded();
  await trigger.focus();
  const backgroundScroll = await page.evaluate(() => window.scrollY);
  await page.keyboard.press("Enter");

  const dialog = page.getByRole("dialog", { name: "复制到…" });
  await expect(dialog).toBeVisible();
  const close = dialog.getByRole("button", { name: "关闭复制到…" });
  const submit = dialog.getByRole("button", { name: "复制", exact: true });
  // The dialog opens on its first control; Tab from the footer submit wraps to
  // that first control and Shift+Tab from it returns to the submit. Neither
  // reaches the page behind the dialog.
  await expect(close).toBeFocused();
  await submit.focus();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(submit).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(backgroundScroll);
  // The body remains a keyboard-reachable scroll stop; Page Down moves it
  // without moving the list behind the dialog.
  const body = dialog.getByRole("region", { name: "弹窗正文" });
  await body.focus();
  const bodyScrollBefore = await body.evaluate((element) => element.scrollTop);
  await page.keyboard.press("PageDown");
  await expect
    .poll(() => body.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(bodyScrollBefore);
  expect(await page.evaluate(() => window.scrollY)).toBe(backgroundScroll);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  // Focus return uses preventScroll: the selection bar control stays where the
  // operator left it and remains visible in the narrow viewport.
  const box = await trigger.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(560);
  expect(await page.evaluate(() => window.scrollY)).toBe(backgroundScroll);
  await expect(
    page.getByRole("checkbox", { name: "选择 sample.mkv" }),
  ).toBeChecked();
});

test("copy progress hands keyboard focus to its scrolling body and returns it on close", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 560 });
  const submissions: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/files/transfers") &&
      !request.url().includes("impact")
    ) {
      submissions.push(request.url());
    }
  });
  await openFiles(page);
  for (const name of ["选择 Movies", "选择 readme.txt", "选择 sample.mkv"]) {
    await page.getByRole("checkbox", { name }).check();
  }
  const trigger = page.getByRole("button", { name: "复制", exact: true });
  await expect(trigger).toBeEnabled();
  await trigger.scrollIntoViewIfNeeded();
  await trigger.focus();
  const backgroundScroll = await page.evaluate(() => window.scrollY);
  await page.keyboard.press("Enter");

  const picker = page.getByRole("dialog", { name: "复制到…" });
  await expect(picker).toBeVisible();
  const submit = picker.getByRole("button", { name: "复制", exact: true });
  await submit.focus();
  await page.keyboard.press("Enter");

  // Admission replaces the picker with the progress in this same card and
  // hands keyboard focus to the progress body: Page Down reads the result
  // instead of the page behind the modal.
  const progress = page.getByRole("dialog", { name: "复制进度" });
  await expect(progress).toBeVisible({ timeout: 5_000 });
  const body = progress.getByRole("region", { name: "弹窗正文" });
  await expect(body).toBeFocused();
  await expect(progress.getByText(/传输完成 3 项/)).toBeVisible({
    timeout: 10_000,
  });
  expect(
    await body.evaluate((element) => element.scrollHeight),
  ).toBeGreaterThan(await body.evaluate((element) => element.clientHeight));
  expect(await body.evaluate((element) => element.scrollTop)).toBe(0);
  await page.keyboard.press("PageDown");
  await expect
    .poll(() => body.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await expect(body).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(backgroundScroll);

  // Closing restores the invoking selection-bar control without moving the
  // list behind it, and the single admission is never replayed.
  await page.keyboard.press("Escape");
  await expect(progress).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(backgroundScroll);
  const box = await trigger.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(560);
  expect(submissions).toHaveLength(1);
});

test("Delete in one browser context does not change another context's Copy journey", async ({
  browser,
}) => {
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  try {
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    const deleteCommands: string[] = [];
    const impactsB: string[] = [];
    const transfersB: string[] = [];
    const projectionsB: string[] = [];
    pageA.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().includes("/files/commands")
      ) {
        deleteCommands.push(request.postData() ?? "");
      }
    });
    pageB.on("request", (request) => {
      const url = request.url();
      if (url.includes("/files/transfer-impact")) impactsB.push(url);
      if (request.method() === "POST" && url.includes("/files/transfers"))
        transfersB.push(request.postData() ?? "");
      if (request.method() === "GET" && /files\/transfers\/task-/.test(url))
        projectionsB.push(url);
    });

    await resetFakeResourceLibraries(pageA);
    await resetFakeResourceLibraries(pageB);
    await openFiles(pageA);
    await openFiles(pageB);

    await pageA.getByRole("checkbox", { name: "选择 Movies" }).check();
    const deleteImpact = pageA.waitForResponse((response) =>
      response.url().includes("/files/delete-impact"),
    );
    await pageA.getByRole("button", { name: "删除", exact: true }).click();
    const impact = (await (await deleteImpact).json()) as {
      scopeDigest: string;
    };
    const deleteDialog = pageA.getByRole("dialog", { name: "删除确认" });
    await expect(deleteDialog.getByText(/即将永久删除/)).toBeVisible();
    await deleteDialog
      .getByRole("button", { name: "删除", exact: true })
      .click();
    await expect(pageA.getByRole("dialog", { name: "删除结果" })).toBeVisible();
    await expect(pageA.getByText(/删除已完成 3 项/)).toBeVisible();
    await pageA
      .getByRole("dialog", { name: "删除结果" })
      .getByRole("button", { name: "关闭", exact: true })
      .click();
    expect(deleteCommands).toHaveLength(1);
    expect(impact.scopeDigest).toMatch(/^[a-f0-9]{64}$/);

    // The other session retains its independent source listing and context.
    await expect(
      pageB.getByRole("row", { name: "文件条目 Movies" }),
    ).toBeVisible();
    await pageB
      .getByRole("row", { name: /文件条目 sample\.mkv/ })
      .click({ button: "right", position: { x: 40, y: 20 } });
    await pageB.getByRole("menuitem", { name: "复制" }).click();
    const dialog = pageB.getByRole("dialog", { name: "复制到…" });
    await expect(dialog).toBeVisible();
    await dialog
      .getByRole("listbox", { name: "目标子目录" })
      .getByRole("option", { name: "Movies", exact: true })
      .click();
    await expect(dialog.getByText("目标：/Movies")).toBeVisible();
    await dialog.getByRole("button", { name: "复制", exact: true }).click();
    const progress = pageB.getByRole("dialog", { name: "复制进度" });
    await expect(progress.getByText(/传输完成/)).toBeVisible({
      timeout: 10_000,
    });
    await progress.getByRole("button", { name: "关闭", exact: true }).click();

    expect(impactsB).toHaveLength(1);
    expect(impactsB[0]).toContain("toPath=Movies");
    expect(transfersB).toHaveLength(1);
    expect(transfersB[0]).toContain('"operation":"copy"');
    expect(transfersB[0]).toContain('"destinationDirectory":"Movies"');
    expect(transfersB[0]).toContain('"conflictMode":"fail"');
    expect(projectionsB.length).toBeGreaterThan(0);
    expect(
      projectionsB.every((url) => url.includes("task-e2e-transfer-1")),
    ).toBe(true);
  } finally {
    await contextA.close();
    await contextB.close();
  }
});

test("move exposes the compound cross-storage truth and per-item outcomes", async ({
  page,
}) => {
  await openFiles(page);
  await page
    .getByRole("row", { name: /文件条目 sample\.mkv/ })
    .click({ button: "right", position: { x: 40, y: 20 } });
  await page.getByRole("menuitem", { name: "移动" }).click();
  const dialog = page.getByRole("dialog", { name: "移动到…" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/复制→校验→删除来源/)).toBeVisible();
  // A cross-Storage destination is selectable and the submission carries the
  // backend-issued conflict choice and manifest digest.
  await dialog
    .getByRole("combobox", { name: "目标资源库" })
    .selectOption({ label: "source" });
  await dialog.getByRole("button", { name: "移动", exact: true }).click();
  // The admitted transfer is followed through the durable projection; the
  // fake Worker drives it to the terminal partial aggregate.
  const moveProgress = page.getByRole("dialog", { name: "移动进度" });
  await expect(moveProgress).toBeVisible({ timeout: 5_000 });
  // A Move admitted from the picker hands keyboard focus to its progress body
  // in the same card.
  await expect(
    moveProgress.getByRole("region", { name: "弹窗正文" }),
  ).toBeFocused();
  await expect(moveProgress.getByText(/传输部分完成/)).toBeVisible({
    timeout: 10_000,
  });
  await moveProgress.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("Task52.2 ResourceLibrary refresh keeps one reserved busy state without pushing the rows", async ({
  page,
}) => {
  const requests = apiRequestsOf(page);
  await openFiles(page);
  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  const slot = page.locator(".mf-files-refresh-slot");
  await expect(slot).toBeVisible();
  const rowsBefore = await table.boundingBox();
  const slotBefore = await slot.boundingBox();
  expect(rowsBefore).not.toBeNull();
  const filesReads = () =>
    requests.filter((request) =>
      request.url.includes("/api/resource-libraries/"),
    ).length;

  // A fast re-read: the refresh really repeats (read count grows), yet no
  // transient busy line appears and the table never moves.
  const readsBefore = filesReads();
  await page.getByRole("button", { name: /刷新/ }).click();
  await expect.poll(filesReads).toBeGreaterThan(readsBefore);
  await expect(page.getByText("正在刷新当前目录...")).toHaveCount(0);
  const rowsAfterQuick = await table.boundingBox();
  expect(rowsAfterQuick?.y).toBeCloseTo(rowsBefore?.y ?? 0, 1);

  // A slow re-read: one stable busy line fades into the reserved slot while
  // the already-read rows stay readable and exactly where they were.
  await page.route(
    /\/api\/resource-libraries\/[^/]+\/files(?:\?|$)/,
    async (route) => {
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 1_300));
      await route.fulfill({ response });
    },
  );
  await page.getByRole("button", { name: /刷新/ }).click();
  await expect(page.getByText("正在刷新当前目录...")).toBeVisible();
  await expect(page.getByRole("row", { name: /sample\.mkv/ })).toBeVisible();
  const rowsDuringSlow = await table.boundingBox();
  expect(rowsDuringSlow?.y).toBeCloseTo(rowsBefore?.y ?? 0, 1);
  const slotDuringSlow = await slot.boundingBox();
  expect(slotDuringSlow?.y).toBeCloseTo(slotBefore?.y ?? 0, 1);

  // When the read lands the line leaves for good — again without shifting a
  // single row.
  await expect(page.getByText("正在刷新当前目录...")).toHaveCount(0);
  const rowsAfterSlow = await table.boundingBox();
  expect(rowsAfterSlow?.y).toBeCloseTo(rowsBefore?.y ?? 0, 1);
  expect(
    requests.every(
      (request) => request.method === "GET" || request.method === "HEAD",
    ),
  ).toBe(true);
});
