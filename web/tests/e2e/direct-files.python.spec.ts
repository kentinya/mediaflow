import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";

const ADMIN_TOKEN = "harness-admin-token";

async function openFiles(
  page: Page,
  kind: "resource" | "media",
  origin?: string,
): Promise<void> {
  await page.setViewportSize({ width: 760, height: 900 });
  const url =
    kind === "resource"
      ? "/resourcelib/files?resourceLibraryId=source"
      : "/medialib/files?mediaLibraryId=movies";
  await page.goto(origin === undefined ? url : new URL(url, origin).toString());
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  await expect(
    page.getByRole("heading", {
      name: kind === "resource" ? "文件" : "媒体库",
      exact: true,
    }),
  ).toBeVisible();
  if (kind === "resource") {
    await page.getByRole("button", { name: "网格视图" }).click();
    await expect(page.locator(".mf-files-grid")).toBeVisible();
  } else {
    await expect(page.getByRole("table")).toBeVisible();
  }
  if (origin === undefined) {
    const localCrypto = await page.evaluate(() => ({
      secureContext: window.isSecureContext,
      randomUUID: typeof window.crypto.randomUUID,
      getRandomValues: typeof window.crypto.getRandomValues,
    }));
    expect(localCrypto).toMatchObject({
      secureContext: true,
      randomUUID: "function",
      getRandomValues: "function",
    });
  }
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    )
    .toBe(true);
}

for (const kind of ["resource", "media"] as const) {
  test(`${kind} Files retires file commands and old operation selection`, async ({
    page,
  }) => {
    const businessRequests: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (
        /\/api\/(?:resource|media)-libraries\/[^/]+\/(?:files|file-operations)(?:\/|$)/.test(
          path,
        ) &&
        (request.method() !== "GET" ||
          /\/(?:file-operations|transfers|deletes|transfer-impact|delete-impact|text|rename-evidence)(?:\/|$)/.test(
            path,
          ))
      ) {
        businessRequests.push(`${request.method()} ${path}`);
      }
    });
    const url =
      kind === "resource"
        ? "/resourcelib/files?resourceLibraryId=source"
        : "/medialib/files?mediaLibraryId=movies";
    await page.goto(url + "&operationTaskId=retired-task");
    await submitSignIn(page, accountForToken(ADMIN_TOKEN));

    for (const view of kind === "resource"
      ? ["列表视图", "网格视图"]
      : [null]) {
      if (view !== null) await page.getByRole("button", { name: view }).click();
      const browse = page.getByRole("region", {
        name: kind === "resource" ? "文件浏览" : "媒体库文件浏览",
        exact: true,
      });
      if (kind === "resource") {
        const selection = browse
          .getByRole("checkbox", { name: /^选择 Browser-Rename-/ })
          .first();
        await selection.check();
        await expect(selection).toBeChecked();
        await expect(
          browse.getByRole("button", { name: "批量整理" }),
        ).toBeEnabled();
      } else {
        await expect(browse.getByRole("checkbox")).toHaveCount(0);
      }
      for (const label of [
        "新建文件夹",
        "新建文本文件",
        "复制",
        "移动",
        "删除",
        "重命名",
        "编辑",
        "当前页面操作状态",
      ]) {
        await expect(
          page.getByRole("button", { name: label, exact: true }),
        ).toHaveCount(0);
      }
      const suffix = kind === "resource" ? "Resource" : "Media";
      const entry = browse.getByLabel(`文件条目 Browser-Rename-${suffix}.txt`, {
        exact: true,
      });
      await entry.focus();
      await page.keyboard.press("Shift+F10");
      const fileMenu = page.getByRole("menu", {
        name: `条目操作 Browser-Rename-${suffix}.txt`,
        exact: true,
      });
      if (kind === "resource") {
        await expect(
          fileMenu.getByRole("menuitem", { name: "整理" }),
        ).toBeVisible();
        await expect(fileMenu.getByRole("menuitem")).toHaveCount(1);
        await page.keyboard.press("Escape");
      }
      await expect(fileMenu).toHaveCount(0);

      const folder = browse.getByLabel(
        `文件条目 Browser-Rename-${suffix}-Directory`,
        { exact: true },
      );
      await folder.focus();
      await page.keyboard.press("Shift+F10");
      const menu = page.getByRole("menu", {
        name: /Browser-Rename-.*-Directory/,
      });
      await expect(menu.getByRole("menuitem", { name: "打开" })).toBeVisible();
      if (kind === "resource") {
        await expect(
          menu.getByRole("menuitem", { name: "整理" }),
        ).toBeVisible();
      }
      await expect(
        menu.getByRole("menuitem", { name: /^(复制|移动|删除|重命名|编辑)$/ }),
      ).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
    }
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(businessRequests).toEqual([]);
  });
}

for (const kind of ["resource", "media"] as const) {
  test(`${kind} directory scroll appends and retries against live Storage`, async ({
    page,
  }) => {
    const resource = kind === "resource";
    await page.setViewportSize(
      resource ? { width: 1440, height: 900 } : { width: 390, height: 844 },
    );
    const path = resource ? "Browser-Scroll-Resource" : "Browser-Scroll-Media";
    const api = resource
      ? "/api/resource-libraries/source/files"
      : "/api/media-libraries/movies/files";
    const cursors: string[] = [];
    await page.route(`**${api}?*`, async (route) => {
      const query = new URL(route.request().url()).searchParams;
      const cursor = query.get("cursor");
      if (query.get("path") === path && cursor !== null) {
        cursors.push(cursor);
        if (cursors.length === 1) {
          await route.fulfill({
            status: 503,
            json: {
              error: {
                code: "storage_browser_connection_failed",
                details: { category: "connection_failed" },
              },
            },
          });
          return;
        }
      }
      await route.continue();
    });
    await page.goto(
      `${resource ? "/resourcelib/files?resourceLibraryId=source" : "/medialib/files?mediaLibraryId=movies"}&path=${path}`,
    );
    await submitSignIn(page, accountForToken(ADMIN_TOKEN));

    const first = page.getByRole("checkbox", { name: "选择 scroll-000.mkv" });
    const rows = page.getByRole("row", { name: /^文件条目 scroll-/ });
    if (resource) await first.check();
    await expect(rows).toHaveCount(50);
    expect(cursors).toEqual([]);
    const end = page.locator("[data-files-list-end]");
    await end.scrollIntoViewIfNeeded();
    const retry = page.getByRole("button", { name: "重试加载" });
    await expect(retry).toBeVisible();
    if (resource) await expect(first).toBeChecked();
    await retry.click();
    await expect(rows).toHaveCount(100);
    expect(cursors).toHaveLength(2);
    expect(cursors[1]).toBe(cursors[0]);
    await end.scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(112);
    if (resource) await expect(first).toBeChecked();
    await expect(end).toHaveCount(0);
    expect(cursors).toHaveLength(3);
    await expect(
      page.getByRole("button", { name: /^(上一页|下一页)$/ }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("row", { name: "文件条目 scroll-111.mkv" }),
    ).toHaveCount(1);
    if (resource) {
      await page.getByRole("button", { name: "刷新" }).click();
    } else {
      await page.evaluate(() => {
        window.dispatchEvent(new Event("offline"));
        window.dispatchEvent(new Event("online"));
      });
    }
    await expect.poll(() => cursors.length).toBe(5);
    await expect(rows).toHaveCount(112);
    if (resource) {
      await expect(first).not.toBeChecked();
      await page.getByRole("checkbox", { name: "选择全部" }).check();
      await expect(
        page.getByRole("button", { name: "批量整理" }),
      ).toBeDisabled();
      await expect(
        page.getByText("每次最多整理 100 个项目，请减少选择。"),
      ).toBeVisible();
    } else {
      await expect(page.getByRole("table").getByRole("checkbox")).toHaveCount(
        0,
      );
    }
  });
}

test("ResourceLibrary Files keeps a long grid inside one viewport", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFiles(page, "resource");
  await page.setViewportSize({ width: 1024, height: 600 });
  const folder = `Browser-Grid-Resource-Directory`;
  await page.getByRole("button", { name: folder, exact: true }).click();

  const grid = page.locator(".mf-files-grid-scroll");
  await expect(grid).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: "选择 grid-000.txt" }),
  ).toBeVisible();
  expect(
    await grid.evaluate((element) => element.scrollHeight),
  ).toBeGreaterThan(await grid.evaluate((element) => element.clientHeight));

  // Keyboard focus inside the grid scrolls that same body.
  const firstCard = page.getByLabel("文件条目 grid-000.txt", { exact: true });
  await firstCard.focus();
  await page.keyboard.press("PageDown");
  await expect
    .poll(() => grid.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  // PageDown is a short native scroll animation; let it settle before the
  // wheel measurement starts from a stable, explicitly reset top.
  await expect
    .poll(async () => {
      const before = await grid.evaluate((element) => element.scrollTop);
      await page.waitForTimeout(80);
      return before === (await grid.evaluate((element) => element.scrollTop));
    })
    .toBe(true);
  await grid.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect
    .poll(() => grid.evaluate((element) => element.scrollTop))
    .toBe(0);

  // The wheel moves the real grid body, not the page behind it, and the last
  // card of this bounded page stays selectable.
  const pageScroll = await page.evaluate(() => window.scrollY);
  await grid.hover({ position: { x: 40, y: 40 } });
  await page.mouse.wheel(0, 5000);
  await expect
    .poll(() => grid.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
  const lastFile = "grid-049.txt";
  const lastCard = page.getByLabel(`文件条目 ${lastFile}`, { exact: true });
  await expect(lastCard).toBeInViewport();
  // At 1024x600 the last card must be entirely inside the real grid viewport:
  // its name and its own checkbox were previously clipped by the short body,
  // and a click at the checkbox's own position hit the fixed select-all row.
  const lastCheckbox = lastCard.getByRole("checkbox");
  const viewportBox = await grid.boundingBox();
  const cardBox = await lastCard.boundingBox();
  const checkboxBox = await lastCheckbox.boundingBox();
  expect(viewportBox).not.toBeNull();
  expect(cardBox).not.toBeNull();
  expect(checkboxBox).not.toBeNull();
  expect(cardBox!.y).toBeGreaterThanOrEqual(viewportBox!.y - 0.5);
  expect(cardBox!.y + cardBox!.height).toBeLessThanOrEqual(
    viewportBox!.y + viewportBox!.height + 0.5,
  );
  expect(checkboxBox!.y).toBeGreaterThanOrEqual(viewportBox!.y - 0.5);
  expect(checkboxBox!.y + checkboxBox!.height).toBeLessThanOrEqual(
    viewportBox!.y + viewportBox!.height + 0.5,
  );
  await page.mouse.click(
    checkboxBox!.x + checkboxBox!.width / 2,
    checkboxBox!.y + checkboxBox!.height / 2,
  );
  await expect(lastCheckbox).toBeChecked();
  // The table keeps its existing bounded viewport over the same 50 rows.
  await page.getByRole("button", { name: "列表视图" }).click();
  const table = page.locator(".mf-files-table-scroll");
  await expect(table).toBeVisible();
  expect(
    await table.evaluate((element) => element.scrollHeight),
  ).toBeGreaterThan(await table.evaluate((element) => element.clientHeight));
  await table.hover({ position: { x: 40, y: 40 } });
  await page.mouse.wheel(0, 5000);
  await expect
    .poll(() => table.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await expect(
    page.getByRole("row", { name: `文件条目 ${lastFile}` }),
  ).toBeInViewport();

  // A short directory at 1440x900 does not create an unnecessary rail.
  await page
    .getByRole("button", {
      name: "返回资源库根目录",
    })
    .click();
  await page
    .getByRole("button", {
      name: `Browser-Grid-Resource-Short-Directory`,
      exact: true,
    })
    .click();
  await page.getByRole("button", { name: "网格视图" }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  const shortGrid = page.locator(".mf-files-grid-scroll");
  await expect(shortGrid).toBeVisible();
  await expect
    .poll(() =>
      shortGrid.evaluate(
        (element) => element.scrollHeight <= element.clientHeight,
      ),
    )
    .toBe(true);
  await expect(
    page
      .locator(".mf-files-pane > .mf-scroll-frame")
      .filter({ has: shortGrid })
      .locator(".mf-scroll-cue-y"),
  ).toHaveAttribute("data-available", "false");

  // At 390x560, the grid selection is reachable by normal page scroll.
  await page.setViewportSize({ width: 390, height: 560 });
  const item = page.getByRole("checkbox", { name: "选择 grid-short.txt" });
  await item.check();
  await expect(page.locator("footer.mf-files-footer")).toHaveCount(0);
  await item.uncheck();
  await expect(item).not.toBeChecked();
});

test("MediaLibrary sidebar entry waits for the real default directory", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  const explore = page.getByRole("region", { name: "探索" });
  await expect(explore).toBeVisible();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  await page.route("**/api/media-libraries/archive/files", async (route) => {
    reads += 1;
    await held;
    await route.continue();
  });
  const line = page.locator(".mf-shell-page-wait .mf-workspace-tab-wait");
  try {
    await page.getByRole("link", { name: "Library", exact: true }).click();
    await expect(line).toBeVisible();
    await expect(explore).toBeVisible();
    expect(reads).toBe(1);
    release();
    await expect(page.getByText(/此目录为空/)).toBeVisible();
    await expect(page).toHaveURL(/\/medialib\/files\?mediaLibraryId=archive$/);
    await expect(line).toHaveCount(0);
    expect(reads).toBe(1);
  } finally {
    release();
  }
});

test("MediaLibrary browser reload waits for the real root listing", async ({
  page,
}) => {
  await openFiles(page, "media");
  // A browser can reload the library landing URL before it has an explicit ID.
  await page.evaluate(() =>
    window.history.replaceState(window.history.state, "", "/medialib/files"),
  );
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const isRootRead = (url: URL) =>
    url.pathname === "/api/media-libraries/archive/files" &&
    !url.searchParams.has("path");
  await page.route(
    isRootRead,
    async (route) => {
      await held;
      await route.continue();
    },
    { times: 1 },
  );
  const rootRead = page.waitForRequest((request) =>
    isRootRead(new URL(request.url())),
  );
  const line = page.locator(".mf-shell-page-wait .mf-workspace-tab-wait");
  try {
    await page.reload();
    await rootRead;
    await expect(line).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "媒体库", exact: true }),
    ).toBeHidden();
    release();
    await expect(page.getByText(/此目录为空/)).toBeVisible();
    await expect(line).toBeHidden();
    await expect(page).toHaveURL(/\/medialib\/files\?mediaLibraryId=archive$/);
  } finally {
    release();
  }
});

test("MediaLibrary keeps a long list inside one viewport", async ({ page }) => {
  await openFiles(page, "media");
  await page.setViewportSize({ width: 1024, height: 600 });
  await page
    .getByRole("button", { name: "Browser-Grid-Media-Directory", exact: true })
    .click();
  const table = page.locator(".mf-files-table-scroll");
  const firstRow = page.getByRole("row", { name: "文件条目 grid-000.txt" });
  await firstRow.focus();
  await page.keyboard.press("PageDown");
  await expect
    .poll(() => table.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  // Let native PageDown scrolling settle before measuring wheel input.
  await expect
    .poll(async () => {
      const before = await table.evaluate((element) => element.scrollTop);
      await page.waitForTimeout(80);
      return before === (await table.evaluate((element) => element.scrollTop));
    })
    .toBe(true);
  const pageScroll = await page.evaluate(() => window.scrollY);
  await table.hover({ position: { x: 40, y: 40 } });
  await page.mouse.wheel(0, 5000);
  const lastRow = page.getByRole("row", { name: "文件条目 grid-049.txt" });
  await expect(lastRow).toBeInViewport();
  await lastRow.focus();
  await expect(lastRow).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
});

async function libraryFileNames(
  page: Page,
  namespace: "resource-libraries" | "media-libraries",
  libraryId: string,
  path: string,
): Promise<string[]> {
  const response = await page.request.get(
    `/api/${namespace}/${libraryId}/files?path=${encodeURIComponent(path)}&limit=100`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  const responseText = await response.text();
  expect(
    response.ok(),
    `${response.status()} ${responseText.slice(0, 300)}`,
  ).toBe(true);
  const document = JSON.parse(responseText) as {
    entries: Array<{ name: string }>;
  };
  return document.entries.map((entry) => entry.name);
}

test("both library edit cards accept a legal Active with an unnamed Storage and save only the name", async ({
  page,
}) => {
  const scenarios = [
    {
      kind: "resource" as const,
      namespace: "resource-libraries" as const,
      libraryId: "source",
      libraryKey: "resourceLibrary" as const,
      trigger: "资源库操作 Unified media source",
      editLabel: "编辑资源库",
      originalName: "Unified media source",
      newName: "Renamed unified source",
      expectedStorageId: "source-storage",
      expectedRoot: "",
    },
    {
      kind: "media" as const,
      namespace: "media-libraries" as const,
      libraryId: "movies",
      libraryKey: "mediaLibrary" as const,
      trigger: "媒体库操作 Movies",
      editLabel: "编辑媒体库",
      originalName: "Movies",
      newName: "Renamed movies",
      expectedStorageId: "media-target",
      expectedRoot: "Movies",
    },
  ];
  const headers = { Authorization: `Bearer ${ADMIN_TOKEN}` };

  for (const scenario of scenarios) {
    const url =
      scenario.kind === "resource"
        ? `/resourcelib/files?resourceLibraryId=${scenario.libraryId}`
        : `/medialib/files?mediaLibraryId=${scenario.libraryId}`;
    await page.goto(url);
    await submitSignIn(page, accountForToken(ADMIN_TOKEN));
    await expect(
      page.getByRole("heading", {
        name: scenario.kind === "resource" ? "文件" : "媒体库",
        exact: true,
      }),
    ).toBeVisible();
    const filesBefore = await libraryFileNames(
      page,
      scenario.namespace,
      scenario.libraryId,
      "",
    );

    await page.getByRole("button", { name: scenario.trigger }).click();
    await page.getByRole("menuitem", { name: scenario.editLabel }).click();
    const card = page.getByRole("dialog", { name: scenario.editLabel });
    await expect(card).toBeVisible();
    await expect(card.getByLabel("名称 *")).toHaveValue(scenario.originalName);
    await expect(
      card.getByLabel(
        scenario.kind === "resource" ? "资源库 ID *" : "媒体库 ID *",
      ),
    ).toBeDisabled();

    await card.getByLabel("名称 *").fill(scenario.newName);
    await card.getByRole("button", { name: "下一步" }).click();
    await expect(card.getByLabel("Storage *")).toHaveValue(
      scenario.expectedStorageId,
    );
    await expect(
      card.getByLabel("Storage *").locator('option[value="media-target"]'),
    ).toHaveText("media-target（media-target）");
    await card.getByRole("button", { name: "下一步" }).click();
    await card.getByRole("button", { name: "保存并激活" }).click();
    await expect(card).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: scenario.newName, exact: true }),
    ).toBeVisible();

    // The save published one real Active whose kind, ID, binding, root and
    // enabled state are preserved; only the explicitly edited name changed.
    const projection = await page.request.get(
      `/api/${scenario.namespace}/${scenario.libraryId}/edit`,
      { headers },
    );
    expect(projection.ok()).toBe(true);
    const document = (await projection.json()) as Record<
      string,
      Record<string, unknown>
    >;
    expect(document[scenario.libraryKey]).toMatchObject({
      id: scenario.libraryId,
      name: scenario.newName,
      enabled: true,
      storageId: scenario.expectedStorageId,
    });
    expect(
      document[scenario.libraryKey]?.[
        scenario.kind === "resource" ? "storagePath" : "rootPath"
      ],
    ).toBe(scenario.expectedRoot);

    // The edit only published configuration: the real Storage listing is the
    // same before and after, and the renamed library stays browsable by ID.
    const filesAfter = await libraryFileNames(
      page,
      scenario.namespace,
      scenario.libraryId,
      "",
    );
    expect(filesAfter).toEqual(filesBefore);
  }
});

/**
 * Task50.3 B50.3-02 recovery journeys.  Both library kinds publish through the
 * real Python API: the browser loses only the success response (the server
 * request completes), and a second window produces a real checked-Save
 * conflict.  The card must retain the submitted candidate, verify the exact
 * current Active and only then continue on explicit intent.
 */
type RecoveryKind = "resource" | "media";

const RECOVERY_KINDS: Record<
  RecoveryKind,
  {
    readonly pagePath: string;
    readonly namespace: "resource-libraries" | "media-libraries";
    readonly libraryKey: "resourceLibrary" | "mediaLibrary";
    readonly heading: string;
    readonly addLabel: string;
    readonly addDialog: string;
    readonly idLabel: string;
    readonly storageId: string;
    readonly rootLabel: string;
    readonly rootPath: string;
    readonly menuLabel: (name: string) => string;
    readonly editLabel: string;
    readonly pathField: "storagePath" | "rootPath";
  }
> = {
  resource: {
    pagePath: "/resourcelib/files?resourceLibraryId=source",
    namespace: "resource-libraries",
    libraryKey: "resourceLibrary",
    heading: "文件",
    addLabel: "+ 添加资源库",
    addDialog: "添加资源库",
    idLabel: "资源库 ID *",
    storageId: "source-storage",
    rootLabel: "资源库根路径 *",
    rootPath: "",
    menuLabel: (name) => `资源库操作 ${name}`,
    editLabel: "编辑资源库",
    pathField: "storagePath",
  },
  media: {
    pagePath: "/medialib/files?mediaLibraryId=movies",
    namespace: "media-libraries",
    libraryKey: "mediaLibrary",
    heading: "媒体库",
    addLabel: "+ 添加媒体库",
    addDialog: "添加媒体库",
    idLabel: "媒体库 ID *",
    storageId: "media-target",
    rootLabel: "媒体库根路径 *",
    rootPath: "Movies",
    menuLabel: (name) => `媒体库操作 ${name}`,
    editLabel: "编辑媒体库",
    pathField: "rootPath",
  },
};

async function openRecoveryLibraryPage(
  page: Page,
  kind: RecoveryKind,
  libraryId?: string,
): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 });
  const basePath =
    kind === "resource" ? "/resourcelib/files" : "/medialib/files";
  const selectedId = libraryId ?? (kind === "resource" ? "source" : "movies");
  const search =
    kind === "resource"
      ? `?resourceLibraryId=${selectedId}`
      : `?mediaLibraryId=${selectedId}`;
  await page.goto(basePath + search);
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  await expect(
    page.getByRole("heading", {
      name: RECOVERY_KINDS[kind].heading,
      exact: true,
    }),
  ).toBeVisible();
}

async function fillRecoveryAddCard(
  page: Page,
  kind: RecoveryKind,
  id: string,
  name: string,
): Promise<void> {
  const spec = RECOVERY_KINDS[kind];
  await page.getByRole("button", { name: spec.addLabel }).click();
  const card = page.getByRole("dialog", { name: spec.addDialog });
  await expect(card).toBeVisible();
  await card.getByLabel("名称 *").fill(name);
  await card.getByLabel(spec.idLabel).fill(id);
  await card.getByRole("button", { name: "下一步" }).click();
  await card.getByLabel("Storage *").selectOption(spec.storageId);
  await card.getByLabel(spec.rootLabel).fill(spec.rootPath);
  await card.getByRole("button", { name: "下一步" }).click();
}

async function readRecoveryProjection(
  page: Page,
  kind: RecoveryKind,
  id: string,
): Promise<Record<string, Record<string, unknown>>> {
  const spec = RECOVERY_KINDS[kind];
  const response = await page.request.get(`/api/${spec.namespace}/${id}/edit`, {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()) as Record<string, Record<string, unknown>>;
}

for (const kind of ["resource", "media"] as const) {
  test(`library save recovery: ${kind} Add and Edit survive a lost success body and a failed verification`, async ({
    page,
  }) => {
    const spec = RECOVERY_KINDS[kind];
    const id = `recovery-${kind}`;
    const addedName = `Recovery ${kind} library`;
    const editedName = `Recovered ${kind} edit`;
    let addPosts = 0;
    await page.route(new RegExp(`/api/${spec.namespace}$`), async (route) => {
      if (route.request().method() !== "POST") {
        await route.fallback();
        return;
      }
      addPosts += 1;
      // The real API publishes first; only the browser's success body is lost.
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      await route.abort("failed");
    });
    await openRecoveryLibraryPage(page, kind);
    await fillRecoveryAddCard(page, kind, id, addedName);
    const addCard = page.getByRole("dialog", { name: spec.addDialog });
    await addCard.getByRole("button", { name: "保存" }).click();

    // Unconfirmed, not "not saved": the candidate stays visible and Save is
    // gated on an explicit read.
    await expect(addCard.getByText("保存结果待核对")).toBeVisible();
    await expect(addCard.getByText(/可能已经发布/)).toBeVisible();
    await expect(addCard.getByText(/未被本次操作替换/)).toHaveCount(0);
    await expect(addCard.getByRole("button", { name: "保存" })).toBeDisabled();
    await expect(addCard.getByText(addedName, { exact: true })).toBeVisible();
    expect(addPosts).toBe(1);
    await addCard.getByRole("button", { name: "1 基本信息" }).click();
    await expect(addCard.getByLabel("名称 *")).toBeDisabled();
    const published = await readRecoveryProjection(page, kind, id);
    expect(published[spec.libraryKey]).toMatchObject({
      id,
      name: addedName,
      enabled: true,
      storageId: spec.storageId,
      [spec.pathField]: spec.rootPath,
    });

    await addCard.getByRole("button", { name: "核对当前配置" }).click();
    await expect(
      addCard.getByText(/已核对：当前 Active 中的.+已是本次提交的配置/),
    ).toBeVisible();
    // Verification only read; the Save command was never resent.
    expect(addPosts).toBe(1);
    await expect(addCard.getByLabel("名称 *")).toBeDisabled();
    await expect(addCard.getByRole("button", { name: "保存" })).toHaveCount(0);
    await addCard.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: spec.addDialog }),
    ).toHaveCount(0);
    await page.unroute(new RegExp(`/api/${spec.namespace}$`));

    // Edit with a lost success body, then close/reopen the retained candidate.
    let editReads = 0;
    let editPuts = 0;
    await page.route(
      new RegExp(`/api/${spec.namespace}/${id}/edit$`),
      async (route) => {
        editReads += 1;
        if (editReads === 2) {
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                code: "service_unavailable",
                message: "harness read fault",
              },
            }),
          });
          return;
        }
        await route.fallback();
      },
    );
    await page.route(
      new RegExp(`/api/${spec.namespace}/${id}$`),
      async (route) => {
        if (route.request().method() !== "PUT") {
          await route.fallback();
          return;
        }
        editPuts += 1;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.abort("failed");
      },
    );
    await page.getByRole("button", { name: spec.menuLabel(addedName) }).click();
    await page.getByRole("menuitem", { name: spec.editLabel }).click();
    const editCard = page.getByRole("dialog", { name: spec.editLabel });
    await expect(editCard.getByLabel("名称 *")).toHaveValue(addedName);
    await editCard.getByLabel("名称 *").fill(editedName);
    await editCard.getByRole("button", { name: "下一步" }).click();
    await editCard.getByRole("button", { name: "下一步" }).click();
    await editCard.getByRole("button", { name: "保存并激活" }).click();
    await expect(editCard.getByText("保存结果待核对")).toBeVisible();
    expect(editPuts).toBe(1);
    expect(editReads).toBe(1);
    await editCard.getByRole("button", { name: "1 基本信息" }).click();
    await expect(editCard.getByLabel("名称 *")).toBeDisabled();

    // Closing keeps the unconfirmed submission; reopening shows it again and
    // performs no new projection read or Save.
    await editCard.getByRole("button", { name: "取消" }).click();
    await expect(
      page.getByRole("dialog", { name: spec.editLabel }),
    ).toHaveCount(0);
    // The lost success body was only a browser-side loss: the real publication
    // already renamed the strip entry, so reopen that exact library.
    await page
      .getByRole("button", { name: spec.menuLabel(editedName) })
      .click();
    await page.getByRole("menuitem", { name: spec.editLabel }).click();
    const reopened = page.getByRole("dialog", { name: spec.editLabel });
    await expect(reopened.getByLabel("名称 *")).toHaveValue(editedName);
    await expect(reopened.getByLabel("名称 *")).toBeDisabled();
    await expect(reopened.getByText("保存结果待核对")).toBeVisible();
    expect(editPuts).toBe(1);
    expect(editReads).toBe(1);

    // A failed verification keeps the input and the pending state.
    await reopened.getByRole("button", { name: "核对当前配置" }).click();
    await expect(reopened.getByText(/无法核对当前配置/)).toBeVisible();
    await expect(reopened.getByText("保存结果待核对")).toBeVisible();
    await expect(reopened.getByLabel("名称 *")).toBeDisabled();

    // The real read proves the submitted candidate is already the Active.
    await reopened.getByRole("button", { name: "核对当前配置" }).click();
    await expect(
      reopened.getByText(/已核对：当前 Active 中的.+已是本次提交的配置/),
    ).toBeVisible();
    await expect(reopened.getByLabel("名称 *")).toBeDisabled();
    expect(editPuts).toBe(1);
    await expect(
      reopened.getByRole("button", { name: "保存并激活" }),
    ).toHaveCount(0);
    await reopened.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: spec.editLabel }),
    ).toHaveCount(0);
    const edited = await readRecoveryProjection(page, kind, id);
    expect(edited[spec.libraryKey]).toMatchObject({ id, name: editedName });
  });

  test(`library save recovery: ${kind} two windows read the competing Active before continuing`, async ({
    browser,
    page,
  }) => {
    const spec = RECOVERY_KINDS[kind];
    const id = `conflict-${kind}`;
    const addedName = `Conflict ${kind} library`;
    const winnerName = `Winner ${kind}`;
    const mineName = `Mine ${kind}`;
    await openRecoveryLibraryPage(page, kind);
    await fillRecoveryAddCard(page, kind, id, addedName);
    const addCard = page.getByRole("dialog", { name: spec.addDialog });
    await addCard.getByRole("button", { name: "保存" }).click();
    await expect(
      page.getByRole("dialog", { name: spec.addDialog }),
    ).toHaveCount(0);

    // A second real browser context reads the same Active revision.
    const otherContext = await browser.newContext({
      baseURL: "http://127.0.0.1:4185",
    });
    const other = await otherContext.newPage();
    await openRecoveryLibraryPage(other, kind, id);
    await page.getByRole("button", { name: spec.menuLabel(addedName) }).click();
    await page.getByRole("menuitem", { name: spec.editLabel }).click();
    const card = page.getByRole("dialog", { name: spec.editLabel });
    await expect(card.getByLabel("名称 *")).toHaveValue(addedName);
    await other
      .getByRole("button", { name: spec.menuLabel(addedName) })
      .click();
    await other.getByRole("menuitem", { name: spec.editLabel }).click();
    const otherCard = other.getByRole("dialog", { name: spec.editLabel });
    await expect(otherCard.getByLabel("名称 *")).toHaveValue(addedName);

    // The other window publishes first.
    await otherCard.getByLabel("名称 *").fill(winnerName);
    await otherCard.getByRole("button", { name: "下一步" }).click();
    await otherCard.getByRole("button", { name: "下一步" }).click();
    await otherCard.getByRole("button", { name: "保存并激活" }).click();
    await expect(
      other.getByRole("dialog", { name: spec.editLabel }),
    ).toHaveCount(0);

    const putStatuses: number[] = [];
    page.on("response", (response) => {
      if (
        response.request().method() === "PUT" &&
        response.url().endsWith(`/api/${spec.namespace}/${id}`)
      ) {
        putStatuses.push(response.status());
      }
    });
    await card.getByLabel("名称 *").fill(mineName);
    await card.getByRole("button", { name: "下一步" }).click();
    await card.getByRole("button", { name: "下一步" }).click();
    await card.getByRole("button", { name: "保存并激活" }).click();
    await expect(card.getByText("Active 已被其他变更替换")).toBeVisible();
    await expect(card.getByText(/本次候选未保存/)).toBeVisible();
    await expect(
      card.getByRole("button", { name: "保存并激活" }),
    ).toBeDisabled();
    // The local intent is retained, not replaced by the winning values.
    await expect(card.getByText(mineName, { exact: true })).toBeVisible();
    await card.getByRole("button", { name: "1 基本信息" }).click();
    await expect(card.getByLabel("名称 *")).toBeDisabled();
    await expect
      .poll(
        async () =>
          (await readRecoveryProjection(page, kind, id))[spec.libraryKey]?.[
            "name"
          ],
      )
      .toBe(winnerName);
    expect(putStatuses).toEqual([409]);

    // The explicit read states the winning values; only then can the retained
    // candidate be edited and saved against that exact Active identity.
    await card.getByRole("button", { name: "核对当前配置" }).click();
    await expect(
      card.getByText(new RegExp(`已核对当前 Active：名称“${winnerName}”`)),
    ).toBeVisible();
    await expect(card.getByLabel("名称 *")).toBeEnabled();
    await card.getByRole("button", { name: "下一步" }).click();
    await card.getByRole("button", { name: "下一步" }).click();
    await expect(
      card.getByRole("button", { name: "保存并激活" }),
    ).toBeEnabled();
    await card.getByRole("button", { name: "保存并激活" }).click();
    await expect(
      page.getByRole("dialog", { name: spec.editLabel }),
    ).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await readRecoveryProjection(page, kind, id))[spec.libraryKey]?.[
            "name"
          ],
      )
      .toBe(mineName);
    expect(putStatuses).toEqual([409, 200]);
    await otherContext.close();
  });
}

test("Task52.2 ResourceLibrary Files keeps one reserved refresh state over real reads", async ({
  page,
}) => {
  const DELAY = /\/api\/resource-libraries\/[^/]+\/files(?:\?|$)/;

  await openFiles(page, "resource");
  const slot = page.locator(".mf-files-refresh-slot");
  await expect(slot).toBeVisible();
  const content = page.locator(".mf-files-grid");
  await expect(content).toBeVisible();
  const contentBefore = await content.boundingBox();
  const slotBefore = await slot.boundingBox();
  expect(contentBefore).not.toBeNull();

  // The quick real refresh really repeats, yet no transient busy line is
  // inserted and nothing in the list moves.
  await page.getByRole("button", { name: /刷新/ }).click();
  await expect(content).toBeVisible();
  await expect(page.getByText("正在刷新当前目录...")).toHaveCount(0);
  expect((await content.boundingBox())?.y).toBeCloseTo(
    contentBefore?.y ?? 0,
    1,
  );

  // The slow real refresh (delayed through interception of the page's own
  // list read) shows one stable busy line in the reserved slot while the
  // current directory stays readable and stationary; it clears when the
  // read lands.
  await page.route(DELAY, async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    await route.fulfill({ response });
  });
  await page.getByRole("button", { name: /刷新/ }).click();
  await expect(page.getByText("正在刷新当前目录...")).toBeVisible();
  await expect(content).toBeVisible();
  expect((await content.boundingBox())?.y).toBeCloseTo(
    contentBefore?.y ?? 0,
    1,
  );
  expect((await slot.boundingBox())?.y).toBeCloseTo(slotBefore?.y ?? 0, 1);
  await expect(page.getByText("正在刷新当前目录...")).toHaveCount(0);
  expect((await content.boundingBox())?.y).toBeCloseTo(
    contentBefore?.y ?? 0,
    1,
  );
  await page.unroute(DELAY);
});
