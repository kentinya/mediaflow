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

  const menu = page.getByRole("button", { name: "打开菜单" });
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
  await expect(page.locator(".mf-files-table tbody tr")).toHaveCount(7);
  await expect(page.getByRole("button", { name: "批量整理" })).toHaveCount(0);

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
  await expect(page.getByText("当前账号没有整理权限")).toBeVisible();
  for (const name of ["新建文件夹", "新建文本文件", "复制", "移动", "删除"]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
      0,
    );
  }
  await expect(page.getByRole("button", { name: "批量整理" })).toBeDisabled();
  await row.click({ button: "right", position: { x: 40, y: 20 } });
  await expect(page.getByRole("menuitem", { name: "整理" })).toHaveCount(0);
  await openDirectory(page, "Movies");
  await expect(page.getByRole("button", { name: "批量整理" })).toHaveCount(0);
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
  await expect(
    page.locator(".mf-files-table tbody tr.is-selected"),
  ).toHaveCount(1);
  await openDirectory(page, "Avatar (2009)");
  await expect(page.getByRole("button", { name: "批量整理" })).toHaveCount(0);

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
  await page.evaluate(() => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  });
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
  await expect(
    page.locator(".mf-files-table tbody tr.is-selected"),
  ).toHaveCount(1);
  await expect(page.getByRole("button", { name: "批量整理" })).toBeEnabled();

  // Select-all covers the complete bounded live listing, including
  // directories and the backend-ineligible file, then clear returns to the
  // empty selection.
  const selectAll = page.getByRole("checkbox", { name: "选择全部" });
  await selectAll.check();
  await expect(
    page.locator(".mf-files-table tbody tr.is-selected"),
  ).toHaveCount(7);
  await selectAll.uncheck();
  await expect(sampleRow.getByRole("checkbox")).not.toBeChecked();
  await expect(page.getByRole("button", { name: "批量整理" })).toHaveCount(0);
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
  await expect(
    page.locator(".mf-files-table tbody tr.is-selected"),
  ).toHaveCount(1);
  await expect(page.getByText(/所选项目无法整理/)).toBeVisible();
  await expect(page.getByRole("button", { name: "批量整理" })).toBeDisabled();

  // A mixed general selection stays visible, but only the backend-admitted
  // eligible file enters the durable Organize intent.
  const sampleRow = page.getByRole("row", { name: /sample\.mkv/ });
  await sampleRow.getByRole("checkbox").check();
  await expect(
    page.locator(".mf-files-table tbody tr.is-selected"),
  ).toHaveCount(2);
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
  await expect(
    page.locator(".mf-files-table tbody tr.is-selected"),
  ).toHaveCount(2);
  await card.getByRole("button", { name: "关闭整理弹窗" }).click();
  await expect(page.getByRole("dialog", { name: "整理所选文件" })).toHaveCount(
    0,
  );
  await expect(page).toHaveURL(/\/resourcelib\/files/);
  await expect(page.getByRole("table")).toBeVisible();
  await expect(
    page.locator(".mf-files-table tbody tr.is-selected"),
  ).toHaveCount(2);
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
  await expect(
    page.locator(".mf-files-table tbody tr.is-selected"),
  ).toHaveCount(1);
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

test("both initial Organize stages stay visible for at least 700 ms", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await resetFakeOrganize(page);
  await openFiles(page);
  await page.getByRole("checkbox", { name: "选择 Movies" }).check();

  const timing = await page.evaluateHandle(() => {
    const times: {
      submitting?: number;
      submissionEnded?: number;
      secondStep?: number;
      secondStepEnded?: number;
      submittingFacts: string[];
    } = { submittingFacts: [] };
    const observer = new MutationObserver(() => {
      const heading = document.querySelector(".mf-organize-preparation-title");
      if (heading?.textContent === "正在提交整理申请") {
        times.submitting ??= performance.now();
        const facts = document.querySelector(".mf-organize-preparation-facts");
        const factsText = facts?.textContent ?? "";
        if (!times.submittingFacts.includes(factsText)) {
          times.submittingFacts.push(factsText);
        }
      } else if (times.submitting !== undefined) {
        times.submissionEnded ??= performance.now();
      }
      if (heading?.textContent === "正在读取整理方案") {
        times.secondStep ??= performance.now();
      } else if (times.secondStep !== undefined) {
        times.secondStepEnded ??= performance.now();
      }
      if (document.querySelector('[aria-label="本次整理概览"]') !== null) {
        observer.disconnect();
      }
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    return times;
  });
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(
    page.getByRole("region", { name: "本次整理概览" }),
  ).toBeVisible();
  const {
    submitting,
    submissionEnded,
    secondStep,
    secondStepEnded,
    submittingFacts,
  } = await timing.jsonValue();
  expect(submitting).toBeDefined();
  expect(submissionEnded).toBeDefined();
  expect(secondStep).toBeDefined();
  expect(secondStepEnded).toBeDefined();
  expect(submissionEnded! - submitting!).toBeGreaterThanOrEqual(700);
  expect(secondStepEnded! - secondStep!).toBeGreaterThanOrEqual(700);
  expect(submittingFacts).toHaveLength(1);
  expect(submittingFacts[0]).toContain("等待受理结果");
});

test("the Organize scope stays visible while the first preparation read is pending", async ({
  page,
}) => {
  await resetFakeOrganize(page);
  await openFiles(page);
  await page.getByRole("checkbox", { name: "选择 Movies" }).check();

  let releasePreparation: () => void = () => {};
  const preparationPending = new Promise<void>((resolve) => {
    releasePreparation = resolve;
  });
  await page.route(
    "**/api/operations/organize/discoveries/*",
    async (route) => {
      await preparationPending;
      await route.continue();
    },
  );
  try {
    await page.getByRole("button", { name: "批量整理" }).click();
    const dialog = page.getByRole("dialog", { name: "整理所选文件" });
    await expect(
      dialog.getByRole("heading", { name: "正在读取准备状态" }),
    ).toBeVisible();
    await expect(
      dialog.getByText("1 个所选条目", { exact: true }),
    ).toBeVisible();
    await dialog.getByText("查看确切路径（1 项）").click();
    await expect(dialog.getByText("Movies", { exact: true })).toBeVisible();
  } finally {
    releasePreparation();
  }
  await expect(
    page.getByRole("region", { name: "本次整理概览" }),
  ).toBeVisible();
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
  await expect(
    page.locator(".mf-files-table tbody tr.is-selected"),
  ).toHaveCount(2);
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
  const submitFeedback = await page.evaluateHandle(() => {
    const feedback = {
      spinnerStart: 0,
      spinnerEnd: 0,
      showedInterimPage: false,
      hidReview: false,
      showedAlreadyAdmittedWarning: false,
    };
    const observer = new MutationObserver(() => {
      if (document.querySelector(".mf-organize-handoff") !== null) {
        feedback.showedInterimPage = true;
      }
      const spinner = document.querySelector(
        ".mf-organize-confirm-button[data-pending]",
      );
      if (spinner !== null) {
        feedback.spinnerStart ||= performance.now();
        if (document.querySelector(".mf-organize-batch-review") === null) {
          feedback.hidReview = true;
        }
        const stage = spinner
          .closest(".mf-organize-dialog")
          ?.querySelector(".mf-organize-stage");
        if (stage?.textContent?.includes("所选范围包含已受理条目")) {
          feedback.showedAlreadyAdmittedWarning = true;
        }
      } else if (feedback.spinnerStart > 0) {
        feedback.spinnerEnd = performance.now();
        observer.disconnect();
      }
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-pending"],
    });
    return feedback;
  });
  await page.getByRole("button", { name: "确认整理 1 项" }).click();

  // The proved admission closes the preparation card and opens the shared
  // detail for the exact Task over the original Files directory.
  await expect(page).toHaveURL(
    /\/resourcelib\/files\?.*run=organize-task-e2e-001/,
  );
  await expect(card).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();
  const feedback = await submitFeedback.jsonValue();
  expect(feedback.spinnerStart).toBeGreaterThan(0);
  expect(feedback.spinnerEnd - feedback.spinnerStart).toBeGreaterThanOrEqual(
    500,
  );
  expect(feedback.showedInterimPage).toBe(false);
  expect(feedback.hidReview).toBe(false);
  expect(feedback.showedAlreadyAdmittedWarning).toBe(false);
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

test("the floating batch action admits one bounded multi-file intent", async ({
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

  // The floating batch action admits a bounded multi-file selection in one ordered
  // request; the card reviews the exact linked subset over that same page.
  await page.getByRole("checkbox", { name: "选择 sample.mkv" }).check();
  await page
    .getByRole("checkbox", { name: "选择 Avatar.2009.1080p.mkv" })
    .check();
  await expect(
    page.locator(".mf-files-table tbody tr.is-selected"),
  ).toHaveCount(2);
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
  await expect(
    page.locator(".mf-files-table tbody tr.is-selected"),
  ).toHaveCount(1);
  expect(admissionBodies).toHaveLength(1);
  expect(admissionBodies[0]).toContain('"paths":["sample.mkv"]');
});

test("empty and recoverable failure states preserve the Files context", async ({
  page,
}) => {
  await openFiles(page);

  // Enter a directory the fake Storage reports as empty.
  await openDirectory(page, "Others");
  await expect(
    page.getByText(/此目录为空。可以返回上一级目录。/),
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
  const libraryName = page.getByLabel("名称 *", { exact: true });
  await libraryName.click();
  await libraryName.pressSequentially("E2E New Library");
  await expect(libraryName).toBeFocused();
  await expect(libraryName).toHaveCSS("outline-style", "none");
  await page.getByLabel("资源库 ID *").fill("new-e2e-library");
  await page.keyboard.press("Shift+Tab");
  await expect(libraryName).toBeFocused();
  await expect(libraryName).toHaveCSS("outline-style", "solid");
  await expect(libraryName).toHaveCSS("outline-width", "1px");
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
  // the video file so the selected row and floating batch action are visible.
  await openDirectory(page, "Movies");
  await openDirectory(page, "Avatar (2009)");
  await expect(page.getByText(/Avatar\.2009\.1080p\.mkv/)).toBeVisible();
  await page
    .getByRole("checkbox", { name: "选择 Avatar.2009.1080p.mkv" })
    .check();
  await expect(
    page.locator(".mf-files-table tbody tr.is-selected"),
  ).toHaveCount(1);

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
  await expect(
    page.locator(".mf-files-table tbody tr.is-selected"),
  ).toHaveCount(1);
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
  await expect(
    page.locator(".mf-files-table tbody tr.is-selected"),
  ).toHaveCount(1);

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
  await page.evaluate(() => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  });
  await expect(
    page.getByRole("row", { name: "文件条目 Avatar (2009)" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("checkbox", { name: "选择 Avatar (2009)" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("row", { name: "文件条目 Inception (2010)" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "批量整理" })).toHaveCount(0);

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
    page.getByRole("heading", { name: "自动化", exact: true, level: 1 }),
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

test("selecting a resource library keeps the card row and card dimensions stable", async ({
  page,
}) => {
  const strip = page.locator(".mf-library-strip");
  const dimensions = () =>
    strip.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      cards: Array.from(
        element.querySelectorAll(".mf-library-card"),
        (card) => {
          const { width, height } = card.getBoundingClientRect();
          return { width, height };
        },
      ),
    }));

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await openFiles(page);
    const previous = strip.getByRole("button", {
      name: "Resources",
      exact: true,
    });
    const target = page.getByRole("button", { name: "source", exact: true });
    await expect(previous).toHaveAttribute("aria-pressed", "true");
    const before = await dimensions();
    if (width === 390) {
      await strip.getByRole("button", { name: "更多资源库" }).click();
    }
    await target.click();
    await expect(
      strip.getByRole("button", { name: "source", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(await dimensions()).toEqual(before);
  }
});

test("a ten-row directory scrolls to the final row with an unclipped portal menu", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1536, height: 1024 });
  await openFiles(page);

  await openDirectory(page, "TV");
  await expect(page.locator(".mf-files-table tbody tr")).toHaveCount(12);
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
  await expect(page.locator(".mf-files-table tbody tr")).toHaveCount(12);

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
  const entry = menu.getByRole("menuitem", { name: "整理" });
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
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  // Focus returns to the exact invoking row control.
  await expect(
    page.getByRole("row", { name: /文件条目 Show\.S01E12\.mkv/ }),
  ).toBeFocused();
});
