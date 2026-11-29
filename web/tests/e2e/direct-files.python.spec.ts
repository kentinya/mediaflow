import {
  expect,
  test,
  type Page,
  type Route,
  type TestInfo,
} from "@playwright/test";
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
  await expect(page.getByRole("button", { name: "网格视图" })).toBeVisible();
  await page.getByRole("button", { name: "网格视图" }).click();
  await expect(page.locator(".mf-files-grid")).toBeVisible();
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
  const worker = await page.request.post("/__harness__/register-files-worker");
  expect(worker.ok()).toBe(true);
  expect(await worker.json()).toMatchObject({ registered: true });
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    )
    .toBe(true);
}

async function deleteOverInsecureLanHttp(
  page: Page,
  kind: "resource" | "media",
  filename: string,
  loseResponse: boolean,
): Promise<void> {
  const libraryId = kind === "resource" ? "source" : "movies";
  const requestBodies: Array<{ requestId: string; paths: string[] }> = [];
  const statusReads: string[] = [];
  const requestPattern = "**/files/commands";

  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/files/commands")
    ) {
      const body = request.postDataJSON() as {
        operation?: unknown;
        requestId?: unknown;
        paths?: unknown;
      };
      if (
        body.operation === "delete" &&
        typeof body.requestId === "string" &&
        Array.isArray(body.paths) &&
        body.paths.every((path): path is string => typeof path === "string")
      ) {
        requestBodies.push({ requestId: body.requestId, paths: body.paths });
      }
    }
    if (
      request.method() === "GET" &&
      request.url().includes("/files/deletes/")
    ) {
      statusReads.push(request.url());
    }
  });

  await page.route(requestPattern, async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    const body = route.request().postDataJSON() as {
      operation?: unknown;
      requestId?: unknown;
      paths?: unknown;
    };
    if (body.operation === "delete") {
      const saved = await page.evaluate(
        ({ selectedKind, selectedLibraryId }) => {
          const key = `mediaflow.files.delete-admission:v1:${selectedKind}:${encodeURIComponent(selectedLibraryId)}`;
          const raw = window.sessionStorage.getItem(key);
          return raw === null ? null : JSON.parse(raw);
        },
        { selectedKind: kind, selectedLibraryId: libraryId },
      );
      expect(saved).toMatchObject({
        requestId: body.requestId,
        paths: body.paths,
      });
      if (
        loseResponse &&
        Array.isArray(body.paths) &&
        body.paths.includes(filename)
      ) {
        const request = route.request();
        const upstream = new URL(request.url());
        const host = upstream.host;
        // The browser maps this host to loopback. Playwright's HTTP client
        // connects directly, so route to the fixture and preserve the host.
        upstream.hostname = "127.0.0.1";
        const admitted = await route.fetch({
          url: upstream.toString(),
          headers: { ...(await request.allHeaders()), host },
        });
        expect(admitted.status()).toBe(202);
        await route.abort("failed");
        return;
      }
    }
    await route.continue();
  });

  const tile = page.getByLabel(`文件条目 ${filename}`, { exact: true });
  await expect(tile).toBeVisible();
  // Keyboard focus can scroll an off-screen tile and close the anchored menu.
  // Bring the real target into the viewport before invoking its context menu.
  await tile.scrollIntoViewIfNeeded();
  await expect(tile).toBeInViewport();
  await tile.focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menu").getByRole("menuitem", { name: "删除" }).click();
  const confirmation = page.getByRole("dialog", { name: "删除确认" });
  await expect(confirmation.getByText(/即将永久删除/)).toBeVisible();
  await confirmation.getByRole("button", { name: "删除", exact: true }).click();

  const progress = page.getByRole("dialog", { name: "删除进度" });
  await expect(progress).toBeVisible();
  await expect.poll(() => requestBodies.length).toBe(1);
  const requestId = requestBodies[0]?.requestId;
  expect(requestId).toMatch(
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i,
  );
  await expect
    .poll(() =>
      statusReads.some((url) => url.endsWith(`/files/deletes/${requestId}`)),
    )
    .toBe(true);

  if (loseResponse) {
    await expect(progress.getByText(/删除任务已持久化/)).toBeVisible();
    await expect(
      progress.getByRole("button", { name: "删除", exact: true }),
    ).toHaveCount(0);
  }

  const stateBefore = await page.request.get("/__harness__/files-state");
  expect(stateBefore.ok()).toBe(true);
  const before = (await stateBefore.json()) as Record<string, boolean>;
  const fixturePrefix = kind === "resource" ? "resource" : "media";
  const fixtureSuffix = loseResponse ? "HttpUnknownDelete" : "HttpDelete";
  expect(before[`${fixturePrefix}${fixtureSuffix}Exists`]).toBe(true);

  const worker = await page.request.post("/__harness__/run-files-worker");
  expect(worker.ok()).toBe(true);
  expect(await worker.json()).toMatchObject({ ran: true, status: "completed" });
  const result = page.getByRole("dialog", { name: "删除结果" });
  if (loseResponse) {
    const readsBeforeRecovery = statusReads.length;
    // Reconnect through the native page after the lost response. The saved
    // session binding must read the original Task identity without replaying
    // its Delete POST.
    const recoveryPath =
      kind === "resource"
        ? "/resourcelib/files?resourceLibraryId=source"
        : "/medialib/files?mediaLibraryId=movies";
    await page.goto(
      new URL(recoveryPath, "http://mediaflow.review.test:4185").toString(),
    );
    await submitSignIn(page, accountForToken(ADMIN_TOKEN));
    await expect(
      page.getByRole("heading", {
        name: kind === "resource" ? "文件" : "媒体库",
        exact: true,
      }),
    ).toBeVisible();
    await expect
      .poll(() => statusReads.length)
      .toBeGreaterThan(readsBeforeRecovery);
  } else if (!(await result.isVisible().catch(() => false))) {
    const pendingDialog = page.getByRole("dialog", { name: "删除进度" });
    if (await pendingDialog.isVisible().catch(() => false)) {
      await pendingDialog
        .getByRole("button", { name: "关闭", exact: true })
        .click();
    }
    const checkStatus = page.getByRole("button", {
      name: "查看删除状态",
      exact: true,
    });
    await expect(checkStatus).toBeVisible();
    await checkStatus.click();
  }
  await expect(result).toBeVisible();
  await expect(result.getByText(/删除已完成 1 项/)).toBeVisible();
  await result.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(tile).toHaveCount(0);

  const stateAfter = await page.request.get("/__harness__/files-state");
  const after = (await stateAfter.json()) as Record<string, boolean>;
  expect(after[`${fixturePrefix}${fixtureSuffix}Exists`]).toBe(false);
  expect(requestBodies).toHaveLength(1);
  await page.unroute(requestPattern);
}

async function deleteThroughNativePage(
  page: Page,
  testInfo: TestInfo,
  kind: "resource" | "media",
): Promise<void> {
  const filename =
    kind === "resource"
      ? "Browser-Delete-Resource.txt"
      : "Browser-Delete-Media.txt";
  const tile = page.getByLabel(`文件条目 ${filename}`, { exact: true });
  await expect(tile).toBeVisible();
  await tile.scrollIntoViewIfNeeded();
  await expect(tile).toBeInViewport();
  await tile.focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.getByRole("menu").getByRole("menuitem", { name: "删除" }).click();

  const confirmation = page.getByRole("dialog", { name: "删除确认" });
  await expect(confirmation).toBeVisible();
  await expect(confirmation.getByText(/即将永久删除/)).toBeVisible();
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/files/commands")
    ) {
      mutations.push(request.url());
    }
  });
  await confirmation.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "删除进度" })).toBeVisible();
  await expect.poll(() => mutations.length).toBe(1);
  await expect(tile).toBeVisible();

  const beforeWorker = await page.request.get("/__harness__/files-state");
  expect(beforeWorker.ok()).toBe(true);
  const beforeState = (await beforeWorker.json()) as {
    resourceExists: boolean;
    mediaExists: boolean;
  };
  expect(
    beforeState[kind === "resource" ? "resourceExists" : "mediaExists"],
  ).toBe(true);

  const worker = await page.request.post("/__harness__/run-files-worker");
  expect(worker.ok()).toBe(true);
  expect(await worker.json()).toMatchObject({ ran: true, status: "completed" });
  const result = page.getByRole("dialog", { name: "删除结果" });
  await expect(result).toBeVisible();
  await expect(result.getByText(/删除已完成 1 项/)).toBeVisible();
  await result.screenshot({
    path: testInfo.outputPath(`${kind}-delete-result.png`),
  });
  await result.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(tile).toHaveCount(0);
  expect(mutations).toHaveLength(1);

  const afterWorker = await page.request.get("/__harness__/files-state");
  const afterState = (await afterWorker.json()) as {
    resourceExists: boolean;
    mediaExists: boolean;
  };
  expect(
    afterState[kind === "resource" ? "resourceExists" : "mediaExists"],
  ).toBe(false);
}

async function renameThroughNativePage(
  page: Page,
  kind: "resource" | "media",
): Promise<void> {
  const prefix = kind === "resource" ? "Resource" : "Media";
  const submissions: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/files/commands")
    ) {
      submissions.push(request.url());
    }
  });

  for (const [from, to] of [
    [`Browser-Rename-${prefix}.txt`, `Browser-Renamed-${prefix}.txt`],
    [
      `Browser-Rename-${prefix}-Directory`,
      `Browser-Renamed-${prefix}-Directory`,
    ],
  ]) {
    const tile = page.getByLabel(`文件条目 ${from}`, { exact: true });
    await expect(tile).toBeVisible();
    await tile.scrollIntoViewIfNeeded();
    await expect(tile).toBeInViewport();
    await tile.focus();
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menu")).toBeVisible();
    await page
      .getByRole("menu")
      .getByRole("menuitem", { name: "重命名" })
      .click();
    const dialog = page.getByRole("dialog", { name: "重命名" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("新名称").fill(to);
    await dialog.getByRole("button", { name: "重命名", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByLabel(`文件条目 ${to}`, { exact: true }),
    ).toBeVisible();
    expect(submissions).toHaveLength(from.endsWith(".txt") ? 1 : 2);
  }
}

async function batchDeleteThroughNativePage(
  page: Page,
  kind: "resource" | "media",
): Promise<void> {
  const prefix = kind === "resource" ? "Resource" : "Media";
  await page.getByRole("button", { name: "列表视图" }).click();
  await expect(page.getByRole("checkbox", { name: "选择全部" })).toBeVisible();
  for (const name of [
    `Browser-Batch-${prefix}-One.txt`,
    `Browser-Batch-${prefix}-Two.txt`,
    `Browser-Recursive-${prefix}-Directory`,
  ]) {
    await page.getByRole("checkbox", { name: `选择 ${name}` }).check();
  }

  const submissions: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/files/commands")
    ) {
      submissions.push(request.url());
    }
  });
  const footer = page.locator("footer.mf-files-footer");
  await footer.getByRole("button", { name: "删除", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "删除确认" });
  await expect(confirmation).toBeVisible();
  await expect(confirmation.getByText(/即将永久删除/)).toBeVisible();
  await confirmation.getByRole("button", { name: "删除", exact: true }).click();
  const progress = page.getByRole("dialog", { name: "删除进度" });
  await expect(progress).toBeVisible();
  await expect.poll(() => submissions.length).toBe(1);

  const before = await page.request.get("/__harness__/files-state");
  expect(before.ok()).toBe(true);
  const beforeState = (await before.json()) as Record<string, boolean>;
  for (const key of [
    `${kind}BatchOneExists`,
    `${kind}BatchTwoExists`,
    `${kind}RecursiveExists`,
  ]) {
    expect(beforeState[key]).toBe(true);
  }

  const worker = await page.request.post("/__harness__/run-files-worker");
  expect(worker.ok()).toBe(true);
  expect(await worker.json()).toMatchObject({ ran: true, status: "completed" });
  const result = page.getByRole("dialog", { name: "删除结果" });
  await expect(result).toBeVisible();
  await expect(result.getByText(/删除已完成 4 项/)).toBeVisible();
  await result.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "选择全部" })).toBeVisible();
  for (const name of [
    `Browser-Batch-${prefix}-One.txt`,
    `Browser-Batch-${prefix}-Two.txt`,
    `Browser-Recursive-${prefix}-Directory`,
  ]) {
    await expect(
      page.getByRole("checkbox", { name: `选择 ${name}` }),
    ).toHaveCount(0);
  }
  const after = await page.request.get("/__harness__/files-state");
  const afterState = (await after.json()) as Record<string, boolean>;
  for (const key of [
    `${kind}BatchOneExists`,
    `${kind}BatchTwoExists`,
    `${kind}RecursiveExists`,
  ]) {
    expect(afterState[key]).toBe(false);
  }
  expect(submissions).toHaveLength(1);
}

async function crossStorageMoveThroughNativePage(
  page: Page,
  testInfo: TestInfo,
  kind: "resource" | "media",
): Promise<void> {
  const prefix = kind === "resource" ? "Resource" : "Media";
  const filenames = [
    `Browser-Move-${prefix}.txt`,
    `Browser-Move-${prefix}-Second.txt`,
  ];
  await page.getByRole("button", { name: "列表视图" }).click();
  for (const filename of filenames) {
    await page.getByRole("checkbox", { name: `选择 ${filename}` }).check();
  }
  const footer = page.locator("footer.mf-files-footer");
  await footer.getByRole("button", { name: "移动", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "移动到…" });
  await expect(dialog).toBeVisible();
  const destination = kind === "resource" ? "destination" : "archive";
  await dialog
    .getByLabel(kind === "resource" ? "目标资源库" : "目标媒体库")
    .selectOption(destination);
  await expect(
    dialog.getByRole("listbox", { name: "目标子目录" }),
  ).toBeVisible();
  const submissions: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/files/transfers") &&
      !request.url().includes("/impact")
    ) {
      submissions.push(request.url());
    }
  });
  await dialog.getByRole("button", { name: "移动", exact: true }).click();
  const progress = page.getByRole("dialog", { name: "移动进度" });
  await expect(progress).toBeVisible();
  // Admission hands keyboard focus to the progress body in this same card, so
  // the operator keeps reading and scrolling the real transfer result.
  await expect(
    progress.getByRole("region", { name: "弹窗正文" }),
  ).toBeFocused();
  await expect(progress.getByText(/传输已确认并排队等待执行/)).toBeVisible();
  await expect.poll(() => submissions.length).toBe(1);

  const sourceKeys =
    kind === "resource"
      ? ["resourceMoveSource", "resourceMoveSecondSource"]
      : ["mediaMoveSource", "mediaMoveSecondSource"];
  const targetKeys =
    kind === "resource"
      ? ["resourceMoveTarget", "resourceMoveSecondTarget"]
      : ["mediaMoveTarget", "mediaMoveSecondTarget"];
  const fingerprintKeys =
    kind === "resource"
      ? [
          "resourceMoveFingerprintAvailable",
          "resourceMoveSecondFingerprintAvailable",
        ]
      : [
          "mediaMoveFingerprintAvailable",
          "mediaMoveSecondFingerprintAvailable",
        ];
  const before = await page.request.get("/__harness__/files-state");
  const beforeState = (await before.json()) as Record<string, unknown>;
  for (const key of sourceKeys) expect(beforeState[key]).toBe(true);
  for (const key of targetKeys) expect(beforeState[key]).toBe(false);
  for (const key of fingerprintKeys) expect(beforeState[key]).toBe(false);

  const gatedStart = await page.request.post(
    "/__harness__/start-gated-files-worker",
  );
  expect(gatedStart.ok()).toBe(true);
  expect(await gatedStart.json()).toMatchObject({ started: true });
  await expect(progress.getByText(/传输正在执行/)).toBeVisible();
  // Pause and resume-from-pause are retired for ordinary Copy/Move, so the
  // progress dialog offers no such action while the real Worker is running.
  await expect(progress.getByRole("button", { name: "请求暂停" })).toHaveCount(
    0,
  );
  await expect(progress.getByRole("button", { name: "继续传输" })).toHaveCount(
    0,
  );
  const released = await page.request.post(
    "/__harness__/release-gated-files-worker",
  );
  expect(released.ok()).toBe(true);
  expect(await released.json()).toMatchObject({
    released: true,
    ran: true,
    status: "completed",
  });
  await expect(progress.getByText(/传输完成 2 项/)).toBeVisible();
  await expect(progress.getByText(/已复制并校验目标，来源已删除/)).toHaveCount(
    2,
  );
  await progress.screenshot({
    path: testInfo.outputPath(`${kind}-cross-storage-move-result.png`),
  });
  const after = await page.request.get("/__harness__/files-state");
  const afterState = (await after.json()) as Record<string, boolean>;
  for (const key of sourceKeys) expect(afterState[key]).toBe(false);
  for (const key of targetKeys) expect(afterState[key]).toBe(true);
  expect(submissions).toHaveLength(1);
  await progress.getByRole("button", { name: "关闭", exact: true }).click();
  for (const filename of filenames) {
    await expect(
      page.getByRole("checkbox", { name: `选择 ${filename}` }),
    ).toHaveCount(0);
  }
}

test("ResourceLibrary Files confirms once, waits for the real Worker, and refreshes", async ({
  page,
}, testInfo) => {
  await openFiles(page, "resource");
  await deleteThroughNativePage(page, testInfo, "resource");
});

test("ResourceLibrary Files renames a file and directory through real Python commands", async ({
  page,
}) => {
  await openFiles(page, "resource");
  await renameThroughNativePage(page, "resource");
});

test("ResourceLibrary Files durably deletes a selected batch including a directory", async ({
  page,
}) => {
  await openFiles(page, "resource");
  await batchDeleteThroughNativePage(page, "resource");
});

test("ResourceLibrary Files moves across Storage without fingerprints", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await openFiles(page, "resource");
  await crossStorageMoveThroughNativePage(page, testInfo, "resource");
});

test("MediaLibrary Files confirms once, waits for the real Worker, and refreshes", async ({
  page,
}, testInfo) => {
  await openFiles(page, "media");
  await deleteThroughNativePage(page, testInfo, "media");
});

test("MediaLibrary Files renames a file and directory through real Python commands", async ({
  page,
}) => {
  await openFiles(page, "media");
  await renameThroughNativePage(page, "media");
});

test("MediaLibrary Files durably deletes a selected batch including a directory", async ({
  page,
}) => {
  await openFiles(page, "media");
  await batchDeleteThroughNativePage(page, "media");
});

test("MediaLibrary Files moves across Storage without fingerprints", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await openFiles(page, "media");
  await crossStorageMoveThroughNativePage(page, testInfo, "media");
});

for (const kind of ["resource", "media"] as const) {
  test(`${kind === "resource" ? "ResourceLibrary" : "MediaLibrary"} Delete works over non-localhost HTTP and reads back a lost admission`, async ({
    page,
  }) => {
    await openFiles(page, kind, "http://mediaflow.review.test:4185");
    const browserCrypto = await page.evaluate(() => ({
      origin: window.location.origin,
      secureContext: window.isSecureContext,
      randomUUID: typeof window.crypto.randomUUID,
      getRandomValues: typeof window.crypto.getRandomValues,
    }));
    expect(browserCrypto).toEqual({
      origin: "http://mediaflow.review.test:4185",
      secureContext: false,
      randomUUID: "undefined",
      getRandomValues: "function",
    });

    const prefix = kind === "resource" ? "Resource" : "Media";
    await deleteOverInsecureLanHttp(
      page,
      kind,
      `Browser-Delete-HTTP-${prefix}.txt`,
      false,
    );
    await deleteOverInsecureLanHttp(
      page,
      kind,
      `Browser-Delete-HTTP-Unknown-${prefix}.txt`,
      true,
    );
  });
}

/**
 * 当前页面操作状态: one library page must be able to reopen its own durable
 * ordinary operations after the browser hint is gone, after a real API restart
 * and with independent per-operation outcomes.  Every command is admitted
 * through the page's own toolbar/footer controls; nothing is seeded by
 * inventing an entry point.
 */
async function statusBatchDeleteThroughNativePage(
  page: Page,
  kind: "resource" | "media",
): Promise<void> {
  // This journey's own two files only: another journey's batch Delete must
  // never consume the fixtures that prove independent outcomes here.
  await page.getByRole("button", { name: "列表视图" }).click();
  await expect(page.getByRole("checkbox", { name: "选择全部" })).toBeVisible();
  for (const suffix of ["StatusOne", "StatusTwo"]) {
    await page
      .getByRole("checkbox", {
        name: `选择 Browser-${suffix}-${kind === "resource" ? "Resource" : "Media"}.txt`,
      })
      .check();
  }
  const submissions: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/files/commands")
    ) {
      submissions.push(request.url());
    }
  });
  const footer = page.locator("footer.mf-files-footer");
  await footer.getByRole("button", { name: "删除", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "删除确认" });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "删除进度" })).toBeVisible();
  await expect.poll(() => submissions.length).toBe(1);
  const worker = await page.request.post("/__harness__/run-files-worker");
  expect(worker.ok()).toBe(true);
  expect(await worker.json()).toMatchObject({ ran: true, status: "completed" });
  const result = page.getByRole("dialog", { name: "删除结果" });
  await expect(result).toBeVisible();
  await expect(result.getByText(/删除已完成 2 项/)).toBeVisible();
  await result.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "选择全部" })).toBeVisible();
  // The real filesystem proves the independent effects.
  const after = await page.request.get("/__harness__/files-state");
  expect(after.ok()).toBe(true);
  const state = (await after.json()) as Record<string, boolean>;
  const prefix = kind === "resource" ? "resource" : "media";
  expect(state[`${prefix}StatusOneExists`]).toBe(false);
  expect(state[`${prefix}StatusTwoExists`]).toBe(false);
}

async function createFolderThroughNativePage(
  page: Page,
  kind: "resource" | "media",
  suffix = "",
): Promise<string> {
  const name = `Browser-Status-${kind === "resource" ? "Resource" : "Media"}${suffix}`;
  await page.getByRole("button", { name: "新建文件夹" }).click();
  const dialog = page.getByRole("dialog", { name: "新建文件夹" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("名称").fill(name);
  await dialog.getByRole("button", { name: "创建", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  // The grid tile carries the exact entry identity for both kinds.
  await expect(
    page.getByLabel(`文件条目 ${name}`, { exact: true }),
  ).toBeVisible();
  return name;
}

async function readOperationStatus(
  page: Page,
  testInfo: TestInfo,
  kind: "resource" | "media",
): Promise<void> {
  const listUrl = `/api/${
    kind === "resource" ? "resource-libraries/source" : "media-libraries/movies"
  }/file-operations`;
  const dialog = page.getByRole("dialog", { name: /当前页面操作状态/ });
  const authHeaders = { Authorization: `Bearer ${ADMIN_TOKEN}` };

  // Two independent ordinary operations of this same library, both admitted
  // through real page controls: one synchronous creation and one durable
  // Worker-owned batch Delete.
  await createFolderThroughNativePage(page, kind);
  await statusBatchDeleteThroughNativePage(page, kind);

  const open = page.getByRole("button", { name: "当前页面操作状态" });
  await expect(open).toBeVisible();
  await open.click();
  await expect(dialog).toBeVisible();

  // The creation is not hidden behind the Delete: both keep their own identity.
  const createEntry = dialog.getByRole("button", { name: /操作 新建文件夹/ });
  await expect(createEntry.first()).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: /操作 删除/ }).first(),
  ).toBeVisible();

  // Selecting an operation reads its exact durable detail: stage, source,
  // destination and the real item result.
  await createEntry.first().click();
  const selected = dialog.getByLabel("所选操作状态");
  await expect(selected).toBeVisible();
  await expect(selected.getByText("新建文件夹", { exact: true })).toBeVisible();
  await expect(selected.getByText(/成功 1 \/ 失败 0/)).toBeVisible();
  await expect(selected.getByText(/共 1 项/)).toBeVisible();
  // The terminal creation advertises no further control.
  await expect(selected.getByRole("button", { name: "请求暂停" })).toHaveCount(
    0,
  );
  await dialog.screenshot({
    path: testInfo.outputPath(`${kind}-operation-status-detail.png`),
  });

  // A narrow viewport keeps the same centered dialog usable and unclipped.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "关闭", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath(`${kind}-operation-status-narrow.png`),
    fullPage: false,
  });
  await page.setViewportSize({ width: 1536, height: 1024 });
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  // Closing the dialog neither cancels nor replays anything: the durable list
  // is unchanged, and a fresh page reads it again with no browser hint.
  const beforeRestart = await page.request.get(listUrl, {
    headers: authHeaders,
  });
  expect(beforeRestart.ok()).toBe(true);
  const beforeDocument = (await beforeRestart.json()) as { total: number };
  expect(beforeDocument.total).toBeGreaterThanOrEqual(2);

  const restart = await page.request.post("/__harness__/restart");
  expect(restart.ok()).toBe(true);
  expect(await restart.json()).toMatchObject({ restarted: true });

  await page.reload();
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  await expect(
    page.getByRole("heading", {
      name: kind === "resource" ? "文件" : "媒体库",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "当前页面操作状态" }).click();
  const reopened = page.getByRole("dialog", { name: /当前页面操作状态/ });
  await expect(reopened).toBeVisible();
  await expect(
    reopened.getByRole("button", { name: /操作 新建文件夹/ }).first(),
  ).toBeVisible();
  await expect(
    reopened.getByRole("button", { name: /操作 删除/ }).first(),
  ).toBeVisible();
  const afterRestart = await page.request.get(listUrl, {
    headers: authHeaders,
  });
  expect(afterRestart.ok()).toBe(true);
  expect(await afterRestart.json()).toMatchObject({
    total: beforeDocument.total,
  });
  await reopened.getByRole("button", { name: "关闭", exact: true }).click();
}

test("ResourceLibrary Files reopens its own durable operation status", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await openFiles(page, "resource");
  await readOperationStatus(page, testInfo, "resource");
});

test("MediaLibrary Files reopens its own durable operation status", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await openFiles(page, "media");
  await readOperationStatus(page, testInfo, "media");
});

/**
 * A mixed/uncertain batch: the operator selects two real files, the isolated
 * harness refuses exactly one *actual* LocalStorage Delete, and the production
 * Worker records the durable outcome.  The local status dialog must name the
 * refused file, its bounded evidence and one safe next action — and must do so
 * again after a real API/SQLite reopen with no browser hint.
 */
async function mixedBatchLocalEvidence(
  page: Page,
  testInfo: TestInfo,
  kind: "resource" | "media",
): Promise<void> {
  const prefix = kind === "resource" ? "Resource" : "Media";
  const listUrl = `/api/${
    kind === "resource" ? "resource-libraries/source" : "media-libraries/movies"
  }/file-operations`;
  const authHeaders = { Authorization: `Bearer ${ADMIN_TOKEN}` };
  const keep = `Browser-Mixed-Keep-${prefix}.txt`;
  const remove = `Browser-Mixed-Remove-${prefix}.txt`;

  const armed = await page.request.post("/__harness__/arm-files-delete-fault", {
    data: { name: keep },
  });
  expect(armed.ok()).toBe(true);
  expect(await armed.json()).toMatchObject({ armed: true });

  await page.getByRole("button", { name: "列表视图" }).click();
  await expect(page.getByRole("checkbox", { name: "选择全部" })).toBeVisible();
  for (const name of [keep, remove]) {
    await page.getByRole("checkbox", { name: `选择 ${name}` }).check();
  }
  const footer = page.locator("footer.mf-files-footer");
  await footer.getByRole("button", { name: "删除", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "删除确认" });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "删除进度" })).toBeVisible();

  const worker = await page.request.post("/__harness__/run-files-worker");
  expect(worker.ok()).toBe(true);
  const result = page.getByRole("dialog", { name: "删除结果" });
  await expect(result).toBeVisible();
  // The real filesystem proves the independent effects before the UI is read.
  const stateAfter = await page.request.get("/__harness__/files-state");
  const stateDocument = (await stateAfter.json()) as Record<string, unknown>;
  expect(stateDocument[`${kind}MixedKeepExists`]).toBe(true);
  expect(stateDocument[`${kind}MixedRemoveExists`]).toBe(false);
  await result.getByRole("button", { name: "关闭", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: /当前页面操作状态/ });
  await page.getByRole("button", { name: "当前页面操作状态" }).click();
  await expect(dialog).toBeVisible();
  const deleteEntry = dialog.getByRole("button", { name: /操作 删除/ }).first();
  await expect(deleteEntry).toBeVisible();
  await deleteEntry.click();
  const selected = dialog.getByLabel("所选操作状态");
  await expect(selected).toBeVisible();
  // Per-item evidence: both files are identifiable, the refused one keeps its
  // bounded explanation and its own next action, and the successful sibling is
  // not hidden behind it.  The refusal here happens before any Storage write,
  // so the durable effect is provably "nothing changed" rather than uncertain.
  const keepItem = selected
    .locator("li", { has: page.getByText(keep, { exact: true }) })
    .first();
  const removeItem = selected
    .locator("li", { has: page.getByText(remove, { exact: true }) })
    .first();
  await expect(keepItem).toBeVisible();
  await expect(removeItem).toBeVisible();
  await expect(keepItem).toContainText("失败");
  await expect(keepItem).toContainText("来源保留");
  await expect(keepItem).toContainText(/不会自动重试/);
  await expect(removeItem).toContainText("成功");
  await expect(removeItem).toContainText("已完成变更");
  // The operation-level next action explains the mixed outcome.
  await expect(selected.getByText(/确认哪些条目失败或部分完成/)).toBeVisible();
  // The operation's recorded effect describes every admitted item, so it is
  // never "verified complete" just because this page's items look settled.
  const aggregateFact = selected
    .getByText("已记录影响")
    .locator("xpath=following-sibling::dd[1]");
  await expect(aggregateFact).not.toHaveText("已核实完成");
  await dialog.screenshot({
    path: testInfo.outputPath(`${kind}-mixed-operation-evidence.png`),
  });
  await page.setViewportSize({ width: 1536, height: 1024 });
  await expect(dialog).toBeVisible();
  // A real 1536×1024 viewport capture, not an element clip: the modal must stay
  // centered and unclipped at the required desktop size.
  await page.screenshot({
    path: testInfo.outputPath(`${kind}-mixed-operation-evidence-desktop.png`),
    fullPage: false,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const beforeRestart = await page.request.get(listUrl, {
    headers: authHeaders,
  });
  expect(beforeRestart.ok()).toBe(true);
  const beforeTotal = ((await beforeRestart.json()) as { total: number }).total;
  expect(beforeTotal).toBeGreaterThanOrEqual(1);

  // Real API/repository reopen over the same SQLite file, then a fresh page
  // with no remembered Task ID: the same per-item evidence must be readable.
  const restart = await page.request.post("/__harness__/restart");
  expect(restart.ok()).toBe(true);
  await page.reload();
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  await expect(
    page.getByRole("heading", {
      name: kind === "resource" ? "文件" : "媒体库",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "当前页面操作状态" }).click();
  const reopened = page.getByRole("dialog", { name: /当前页面操作状态/ });
  await expect(reopened).toBeVisible();
  const reopenedDelete = reopened
    .getByRole("button", { name: /操作 删除/ })
    .first();
  await expect(reopenedDelete).toBeVisible();
  await reopenedDelete.click();
  const reopenedSelected = reopened.getByLabel("所选操作状态");
  const reopenedKeep = reopenedSelected
    .locator("li", { has: page.getByText(keep, { exact: true }) })
    .first();
  await expect(reopenedKeep).toBeVisible();
  await expect(reopenedKeep).toContainText("失败");
  await expect(reopenedKeep).toContainText(/不会自动重试/);
  await expect(
    reopenedSelected
      .locator("li", { has: page.getByText(remove, { exact: true }) })
      .first(),
  ).toContainText("已完成变更");
  // Nothing was replayed by reading: the refused source is still present and
  // the successful source is still gone.
  const stateReopened = await page.request.get("/__harness__/files-state");
  const reopenedDocument = (await stateReopened.json()) as Record<
    string,
    unknown
  >;
  expect(reopenedDocument[`${kind}MixedKeepExists`]).toBe(true);
  expect(reopenedDocument[`${kind}MixedRemoveExists`]).toBe(false);
  const afterRestart = await page.request.get(listUrl, {
    headers: authHeaders,
  });
  expect(await afterRestart.json()).toMatchObject({ total: beforeTotal });
  await reopened.getByRole("button", { name: "关闭", exact: true }).click();
  const cleared = await page.request.post(
    "/__harness__/arm-files-delete-fault",
    {
      data: {},
    },
  );
  expect(await cleared.json()).toMatchObject({ armed: false });
}

test("ResourceLibrary Files keeps a mixed batch's per-item evidence", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await openFiles(page, "resource");
  await mixedBatchLocalEvidence(page, testInfo, "resource");
});

test("MediaLibrary Files keeps a mixed batch's per-item evidence", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await openFiles(page, "media");
  await mixedBatchLocalEvidence(page, testInfo, "media");
});

/**
 * Every admitted item of a large directory Delete stays locally reachable.
 *
 * One selected directory legitimately admits one item per child (121 for the
 * harness's 120-file directory).  The harness refuses exactly one *actual*
 * Storage Delete of a child near the end of the listing, so its durable result
 * settles beyond the first local item page.  The operator must reach it from
 * the local dialog — and again after a real API/SQLite reopen — with no Task
 * Center detour.
 */
async function bulkDirectoryLocalEvidence(
  page: Page,
  testInfo: TestInfo,
  kind: "resource" | "media",
): Promise<void> {
  const prefix = kind === "resource" ? "Resource" : "Media";
  const library = kind === "resource" ? "source" : "movies";
  const listUrl = `/api/${
    kind === "resource" ? "resource-libraries/source" : "media-libraries/movies"
  }/file-operations`;
  const authHeaders = { Authorization: `Bearer ${ADMIN_TOKEN}` };
  const folder = `Browser-Bulk-${prefix}-Directory`;
  const refused = "bulk-117.txt";

  const armed = await page.request.post("/__harness__/arm-files-delete-fault", {
    data: { bulkName: refused },
  });
  expect(armed.ok()).toBe(true);
  expect(await armed.json()).toMatchObject({ bulkArmed: true });

  await page.getByRole("button", { name: "列表视图" }).click();
  await expect(page.getByRole("checkbox", { name: "选择全部" })).toBeVisible();
  await page.getByRole("checkbox", { name: `选择 ${folder}` }).check();
  const footer = page.locator("footer.mf-files-footer");
  await footer.getByRole("button", { name: "删除", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "删除确认" });
  await expect(confirmation).toBeVisible();
  await expect(confirmation.getByText(/120/)).toBeVisible();
  await confirmation.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "删除进度" })).toBeVisible();
  const worker = await page.request.post("/__harness__/run-files-worker");
  expect(worker.ok()).toBe(true);
  const result = page.getByRole("dialog", { name: "删除结果" });
  await expect(result).toBeVisible();
  await result.getByRole("button", { name: "关闭", exact: true }).click();
  // The real filesystem proves the refused child survived and its siblings did
  // not: the durable outcome is not fabricated by the browser.
  const stateAfter = await page.request.get("/__harness__/files-state");
  const stateDocument = (await stateAfter.json()) as {
    resourceBulkSurvivingFiles: string[];
    mediaBulkSurvivingFiles: string[];
  };
  expect(
    kind === "resource"
      ? stateDocument.resourceBulkSurvivingFiles
      : stateDocument.mediaBulkSurvivingFiles,
  ).toEqual([refused]);

  await page.getByRole("button", { name: "当前页面操作状态" }).click();
  const dialog = page.getByRole("dialog", { name: /当前页面操作状态/ });
  await expect(dialog).toBeVisible();
  const deleteEntry = dialog.getByRole("button", { name: /操作 删除/ }).first();
  await expect(deleteEntry).toBeVisible();
  await deleteEntry.click();
  const selected = dialog.getByLabel("所选操作状态");
  await expect(selected).toBeVisible();
  // The operation really owns 121 admitted items, and the local read starts
  // with one bounded page rather than the whole result.
  await expect(selected.getByText(/已显示 50 \/ 121 项逐项证据/)).toBeVisible();
  // The whole-operation effect is folded over all 121 items, so it is decided by
  // the refused child wherever it settled — never "verified complete" just
  // because this page's items succeeded.  Loading more items must not change it.
  const certaintyFact = selected
    .getByText("已记录影响")
    .locator("xpath=following-sibling::dd[1]");
  await expect(certaintyFact).not.toHaveText("已核实完成");
  await expect(certaintyFact).not.toHaveText("无变更");
  const aggregateBefore = (await certaintyFact.textContent()) ?? "";
  const more = selected.getByRole("button", { name: "加载更多逐项结果" });
  await expect(more).toBeVisible();
  await more.click();
  await expect(
    selected.getByText(/已显示 100 \/ 121 项逐项证据/),
  ).toBeVisible();
  await selected.getByRole("button", { name: "加载更多逐项结果" }).click();
  // The complete admitted population is now locally reachable, including the
  // refused child wherever the durable ordering placed it.
  await expect(
    selected.getByText(/已显示 121 \/ 121 项逐项证据/),
  ).toBeVisible();
  // Loading the remaining items changed the item list, not the operation's
  // recorded effect.
  await expect(certaintyFact).toHaveText(aggregateBefore);
  const refusedItem = selected
    .locator("li.mf-operation-item", { has: page.getByText(/bulk-117\.txt$/) })
    .first();
  await expect(refusedItem).toBeVisible();
  await expect(refusedItem).toContainText(/失败|效果不确定/);
  await expect(
    selected.getByRole("button", { name: "加载更多逐项结果" }),
  ).toHaveCount(0);
  await dialog.screenshot({
    path: testInfo.outputPath(`${kind}-bulk-directory-evidence.png`),
  });
  await page.setViewportSize({ width: 1536, height: 1024 });
  await expect(dialog).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath(`${kind}-bulk-directory-evidence-desktop.png`),
    fullPage: false,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();

  // A real API/SQLite reopen over the same file, then a fresh page with no
  // remembered Task ID: the same 121 items are still reachable.
  const beforeRestart = await page.request.get(listUrl, {
    headers: authHeaders,
  });
  const beforeTotal = ((await beforeRestart.json()) as { total: number }).total;
  const restart = await page.request.post("/__harness__/restart");
  expect(restart.ok()).toBe(true);
  await page.reload();
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  await expect(
    page.getByRole("heading", {
      name: kind === "resource" ? "文件" : "媒体库",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "当前页面操作状态" }).click();
  const reopened = page.getByRole("dialog", { name: /当前页面操作状态/ });
  await expect(reopened).toBeVisible();
  await reopened
    .getByRole("button", { name: /操作 删除/ })
    .first()
    .click();
  const reopenedSelected = reopened.getByLabel("所选操作状态");
  await expect(reopenedSelected).toBeVisible();
  await reopenedSelected
    .getByRole("button", { name: "加载更多逐项结果" })
    .click();
  await reopenedSelected
    .getByRole("button", { name: "加载更多逐项结果" })
    .click();
  await expect(
    reopenedSelected.getByText(/已显示 121 \/ 121 项逐项证据/),
  ).toBeVisible();
  await expect(
    reopenedSelected
      .locator("li.mf-operation-item", {
        has: page.getByText(/bulk-117\.txt$/),
      })
      .first(),
  ).toBeVisible();
  const afterRestart = await page.request.get(listUrl, {
    headers: authHeaders,
  });
  expect(await afterRestart.json()).toMatchObject({ total: beforeTotal });
  // Reading replayed nothing: the refused child is still there.
  const stateReopened = await page.request.get("/__harness__/files-state");
  const reopenedDocument = (await stateReopened.json()) as {
    resourceBulkSurvivingFiles: string[];
    mediaBulkSurvivingFiles: string[];
  };
  expect(
    kind === "resource"
      ? reopenedDocument.resourceBulkSurvivingFiles
      : reopenedDocument.mediaBulkSurvivingFiles,
  ).toEqual([refused]);
  await reopened.getByRole("button", { name: "关闭", exact: true }).click();
  await page.request.post("/__harness__/arm-files-delete-fault", { data: {} });
  expect(library).not.toBe("");
}

/**
 * A queued operation converges in the *same open* panel when the real Worker
 * finishes it.
 *
 * B reproduced the defect this covers: the operator confirms a directory
 * Delete, opens 当前页面操作状态 while it is still queued (成功 0 / 待处理 N,
 * 效果未知), the real Worker completes it, and — after clicking 加载更多逐项结果 —
 * the panel still showed the queued stage, the queued counts and the queued
 * items while polling had already stopped.  Nothing here fabricates a product
 * payload: the operation is admitted through the page's own Delete command, the
 * durable change comes from the production Worker over temporary Storage, and
 * only the *reading* is observed.
 */
async function liveSnapshotConvergence(
  page: Page,
  testInfo: TestInfo,
  kind: "resource" | "media",
): Promise<void> {
  const prefix = kind === "resource" ? "Resource" : "Media";
  const folder = `Browser-Live-${prefix}-Directory`;
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/files/")) {
      mutations.push(request.url());
    }
  });

  await page.getByRole("button", { name: "列表视图" }).click();
  await expect(page.getByRole("checkbox", { name: "选择全部" })).toBeVisible();
  await page.getByRole("checkbox", { name: `选择 ${folder}` }).check();
  const footer = page.locator("footer.mf-files-footer");
  await footer.getByRole("button", { name: "删除", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "删除确认" });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "删除", exact: true }).click();
  const progress = page.getByRole("dialog", { name: "删除进度" });
  await expect(progress).toBeVisible();
  const admitted = mutations.length;
  expect(admitted).toBe(1);

  // Put the progress dialog into the background without waiting for the Worker:
  // the operation is still queued, so the durable stage really is pending.
  await progress.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(progress).toHaveCount(0);
  // The header entry has exactly this accessible name; the guidance link inside
  // a result dialog has different wording.
  await page
    .getByRole("button", { name: "当前页面操作状态", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: /当前页面操作状态/ });
  await expect(dialog).toBeVisible();
  const deleteEntry = dialog.getByRole("button", { name: /操作 删除/ }).first();
  await expect(deleteEntry).toBeVisible();
  await deleteEntry.click();
  const selected = dialog.getByLabel("所选操作状态");
  await expect(selected).toBeVisible();
  const stageFact = selected
    .getByText("阶段")
    .locator("xpath=following-sibling::dd[1]");
  const countsFact = selected
    .getByText("项目结果")
    .locator("xpath=following-sibling::dd[1]");
  const certaintyFact = selected
    .getByText("已记录影响")
    .locator("xpath=following-sibling::dd[1]");
  await expect(stageFact).toContainText("排队等待 Worker");
  await expect(countsFact).toContainText("成功 0");
  await expect(certaintyFact).toHaveText("效果未知");
  // A queued Task's backend-advertised control is Cancel; Pause is only offered
  // for a running Task.  The panel must offer exactly what the backend allows.
  await expect(selected.getByRole("button", { name: "取消" })).toBeVisible();
  await expect(selected.getByRole("button", { name: "请求暂停" })).toHaveCount(
    0,
  );
  await page.screenshot({
    path: testInfo.outputPath(`${kind}-live-operation-queued.png`),
    fullPage: false,
  });

  // The production Worker really executes the admitted Delete.
  const worker = await page.request.post("/__harness__/run-files-worker");
  expect(worker.ok()).toBe(true);
  expect(await worker.json()).toMatchObject({ ran: true, status: "completed" });
  const stateAfter = await page.request.get("/__harness__/files-state");
  const stateDocument = (await stateAfter.json()) as {
    resourceLiveSurvivingFiles: string[];
    mediaLiveSurvivingFiles: string[];
    resourceLiveDirectoryExists: boolean;
    mediaLiveDirectoryExists: boolean;
  };
  const surviving =
    kind === "resource"
      ? stateDocument.resourceLiveSurvivingFiles
      : stateDocument.mediaLiveSurvivingFiles;
  expect(surviving).toEqual([]);

  // The item list really starts as one bounded page of the whole operation.
  await expect(selected.getByText(/已显示 50 \/ 61 项逐项证据/)).toBeVisible();
  // B's exact trigger: the operator continues the item list right after the
  // real Worker finished and before the next scheduled poll.  That continuation
  // already reports the terminal operation, so the panel must not keep showing
  // the older queued snapshot — and it must not stop updating either.
  const more = selected.getByRole("button", { name: "加载更多逐项结果" });
  await expect(more).toBeVisible();
  await more.click();
  // The same open panel now reports the real terminal state: stage,
  // whole-operation counts, effect certainty, next action and the items already
  // read while the operation was still queued.
  await expect(stageFact).toContainText("已完成", { timeout: 20_000 });
  await expect(countsFact).toContainText("成功 61");
  await expect(countsFact).toContainText("待处理 0");
  await expect(certaintyFact).toHaveText("已核实完成");
  await expect(selected.getByText(/已无待处理条目/)).toBeVisible();
  await expect(selected.getByText("排队中", { exact: true })).toHaveCount(0);
  // The control projection moved with the state: a finished operation offers no
  // cancel or pause button.
  await expect(selected.getByRole("button", { name: "取消" })).toHaveCount(0);
  await expect(selected.getByRole("button", { name: "请求暂停" })).toHaveCount(
    0,
  );
  await expect(
    selected.getByText(/后端未对该操作和当前账号提供任何可用的/),
  ).toBeVisible();
  // Every admitted item stays reachable: the continued page completed the
  // whole admitted population.
  await expect(selected.getByText("已显示 61 / 61 项逐项证据")).toBeVisible();
  await expect(selected.getByText("排队中", { exact: true })).toHaveCount(0);
  await dialog.screenshot({
    path: testInfo.outputPath(`${kind}-live-operation-converged.png`),
  });
  // The whole-operation facts of the converged state, captured directly so the
  // evidence is not hidden by the dialog's own scroll position.
  await selected.locator("dl.mf-operation-facts").screenshot({
    path: testInfo.outputPath(`${kind}-live-operation-converged-facts.png`),
  });
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.screenshot({
    path: testInfo.outputPath(`${kind}-live-operation-converged-desktop.png`),
    fullPage: false,
  });
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  // Reading converged the panel; it never admitted or replayed a command, and
  // the real directory is gone exactly once.
  expect(mutations).toHaveLength(admitted);
  const finalState = await page.request.get("/__harness__/files-state");
  expect(await finalState.json()).toMatchObject({
    ...(kind === "resource"
      ? { resourceLiveDirectoryExists: false }
      : { mediaLiveDirectoryExists: false }),
  });
}

test("ResourceLibrary Files converges an open queued operation when the Worker finishes it", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await openFiles(page, "resource");
  await liveSnapshotConvergence(page, testInfo, "resource");
});

test("MediaLibrary Files converges an open queued operation when the Worker finishes it", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await openFiles(page, "media");
  await liveSnapshotConvergence(page, testInfo, "media");
});

test("ResourceLibrary Files reaches every item of a large directory Delete", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await openFiles(page, "resource");
  await bulkDirectoryLocalEvidence(page, testInfo, "resource");
});

test("MediaLibrary Files reaches every item of a large directory Delete", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await openFiles(page, "media");
  await bulkDirectoryLocalEvidence(page, testInfo, "media");
});

/**
 * A long directory stays reachable through its own grid viewport, the short
 * directory above it has no rail, and the narrow footer remains outside the
 * bounded body.
 */
async function gridViewportJourney(
  page: Page,
  kind: "resource" | "media",
): Promise<void> {
  const transferPosts: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().endsWith("/files/transfers")
    ) {
      transferPosts.push(request.url());
    }
  });

  await openFiles(page, kind);
  await page.setViewportSize({ width: 1024, height: 600 });
  const prefix = kind === "resource" ? "Resource" : "Media";
  const folder = `Browser-Grid-${prefix}-Directory`;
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
  const gridScroll = await grid.evaluate((element) => element.scrollTop);

  const footer = page.locator("footer.mf-files-footer");
  const copy = footer.getByRole("button", { name: "复制", exact: true });
  await expect(copy).toBeEnabled();
  await copy.click();
  const dialog = page.getByRole("dialog", { name: "复制到…" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(copy).toBeFocused();
  expect(await grid.evaluate((element) => element.scrollTop)).toBe(gridScroll);
  expect(transferPosts).toHaveLength(0);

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
      name: kind === "resource" ? "返回资源库根目录" : "返回媒体库根目录",
    })
    .click();
  await page
    .getByRole("button", {
      name: `Browser-Grid-${prefix}-Short-Directory`,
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

  // At 390x560 the pane grows with its content, so the footer is reachable by
  // the page scroll and its Copy entry returns focus on Escape.
  await page.setViewportSize({ width: 390, height: 560 });
  const item = page.getByRole("checkbox", { name: "选择 grid-short.txt" });
  await item.check();
  const narrowFooter = page.locator("footer.mf-files-footer");
  await narrowFooter.scrollIntoViewIfNeeded();
  await expect(narrowFooter).toBeInViewport();
  const narrowCopy = narrowFooter.getByRole("button", {
    name: "复制",
    exact: true,
  });
  await expect(narrowCopy).toBeEnabled();
  await narrowCopy.click();
  const narrowDialog = page.getByRole("dialog", { name: "复制到…" });
  await expect(narrowDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(narrowDialog).toHaveCount(0);
  await expect(narrowCopy).toBeFocused();
  const narrowBox = await narrowCopy.boundingBox();
  expect(narrowBox).not.toBeNull();
  expect(narrowBox!.y).toBeGreaterThanOrEqual(0);
  expect(narrowBox!.y + narrowBox!.height).toBeLessThanOrEqual(560);
  expect(transferPosts).toHaveLength(0);
}

test("ResourceLibrary Files keeps a long grid and its footer inside one viewport", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gridViewportJourney(page, "resource");
});

test("MediaLibrary Files keeps a long grid and its footer inside one viewport", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gridViewportJourney(page, "media");
});

/**
 * A cancelled folder Move keeps its recorded known effects locally.
 *
 * The harness gates the real Storage move so the transfer reaches the shared
 * cooperative boundary after three children already moved.  The operator
 * cancels, and the local status read must name those moved children — never
 * one opaque directory with an aggregate "no change".  The retired resume
 * route must not replay the remaining child.
 */
test("ResourceLibrary Files keeps a cancelled folder Move's known effects locally", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await openFiles(page, "resource");
  const folder = "Browser-Paused-Move-Resource-Directory";
  await page.getByRole("button", { name: "列表视图" }).click();
  await expect(page.getByRole("checkbox", { name: "选择全部" })).toBeVisible();
  await page.getByRole("checkbox", { name: `选择 ${folder}` }).check();
  const footer = page.locator("footer.mf-files-footer");
  await footer.getByRole("button", { name: "移动", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "移动到…" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("目标资源库").selectOption("destination");
  await expect(
    dialog.getByRole("listbox", { name: "目标子目录" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "移动", exact: true }).click();
  const progress = page.getByRole("dialog", { name: "移动进度" });
  await expect(progress).toBeVisible();
  const gated = await page.request.post(
    "/__harness__/start-gated-files-worker",
    { data: { mode: "move" } },
  );
  expect(gated.ok()).toBe(true);
  // Pause/Continue are retired for ordinary File operations; cancellation is
  // the remaining cooperative control at this safe boundary.
  await expect(progress.getByRole("button", { name: "请求暂停" })).toHaveCount(
    0,
  );
  await expect(progress.getByRole("button", { name: "继续传输" })).toHaveCount(
    0,
  );
  // The real cancel route records the operator's stop intent while the Worker
  // is gated.  Pause/Continue are not offered at all; cancellation remains the
  // cooperative control that preserves already-recorded effects.
  const runningOperations = await page.request.get(
    "/api/resource-libraries/source/file-operations",
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  const runningDocument = (await runningOperations.json()) as {
    items: { taskId: string; command: string; status: string }[];
  };
  const running = runningDocument.items.find(
    (entry) => entry.command === "files_transfer" && entry.status === "running",
  );
  expect(running).toBeTruthy();
  const runningDetail = await page.request.get(
    `/api/resource-libraries/source/files/operations/${running?.taskId}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  const runningDetailDocument = (await runningDetail.json()) as {
    version: string;
  };
  const cancelledResponse = await page.request.post(
    `/api/tasks/${running?.taskId}/cancel`,
    {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      data: { expectedUpdatedAt: runningDetailDocument.version },
    },
  );
  expect(cancelledResponse.status()).toBe(200);
  const released = await page.request.post(
    "/__harness__/release-gated-files-worker",
  );
  expect(released.ok()).toBe(true);
  expect(await released.json()).toMatchObject({
    released: true,
    status: "cancelled",
  });
  await expect(progress.getByText(/已取消/)).toBeVisible();
  const cancelledState = await page.request.get("/__harness__/files-state");
  const cancelledDocument = (await cancelledState.json()) as Record<
    string,
    unknown
  >;
  const moved = cancelledDocument["resourcePausedMoveMoved"] as string[];
  expect(moved.length).toBe(3);
  // The cancelled transfer is terminal and keeps its own durable record.
  await progress.getByRole("button", { name: "关闭", exact: true }).click();

  // The local header entry — not the transfer dialog — must show the moved
  // children of the paused item.
  await page.getByRole("button", { name: "当前页面操作状态" }).click();
  const status = page.getByRole("dialog", { name: /当前页面操作状态/ });
  await expect(status).toBeVisible();
  // The cancelled transfer is identified by its durable command family and
  // exact source/destination evidence.
  await status
    .getByRole("button", { name: /操作 复制\/移动/ })
    .first()
    .click();
  const selected = status.getByLabel("所选操作状态");
  await expect(selected).toBeVisible();
  // The aggregate certainty names the partial known effect: it is not "no
  // change" even though the remaining child was never executed.
  const certaintyFact = selected
    .getByText("已记录影响")
    .locator("xpath=following-sibling::dd[1]");
  await expect(certaintyFact).toHaveText("部分已变更（其余尚未完成）");
  const item = selected
    .locator("li.mf-operation-item", {
      has: page.getByText(new RegExp(`^${folder}$`)),
    })
    .first();
  await expect(item).toBeVisible();
  for (const name of moved) {
    // Each moved child keeps its own source-relative path and its own effect.
    await expect(
      item.locator("li.mf-operation-child", {
        has: page.getByText(`${folder}/${name}`, { exact: true }),
      }),
    ).toBeVisible();
  }
  await expect(item.getByText(/已记录的子项（4 项）/)).toBeVisible();
  // An element capture of the item proves the recorded children are really
  // rendered (the tall dialog body scrolls, so a viewport shot would clip them).
  await item.screenshot({
    path: testInfo.outputPath("resource-paused-move-item-evidence.png"),
  });
  await status.screenshot({
    path: testInfo.outputPath("resource-paused-move-known-effects.png"),
  });
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.screenshot({
    path: testInfo.outputPath("resource-paused-move-known-effects-desktop.png"),
    fullPage: false,
  });
  await status.getByRole("button", { name: "关闭", exact: true }).click();

  // The retired resume route is an ordinary unknown route for the cancelled
  // transfer; the remaining child is never replayed.
  const operations = await page.request.get(
    "/api/resource-libraries/source/file-operations",
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  const operationsDocument = (await operations.json()) as {
    items: { taskId: string; command: string; status: string }[];
  };
  const cancelled = operationsDocument.items.find(
    (entry) =>
      entry.command === "files_transfer" && entry.status === "cancelled",
  );
  expect(cancelled).toBeTruthy();
  const detail = await page.request.get(
    `/api/resource-libraries/source/files/operations/${cancelled?.taskId}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  const detailDocument = (await detail.json()) as { version: string };
  const refused = await page.request.post(
    `/api/tasks/${cancelled?.taskId}/resume`,
    {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      data: { expectedUpdatedAt: detailDocument.version },
    },
  );
  expect(refused.status()).toBe(404);
  const refusal = await refused.json();
  expect(refusal.error.code).toBe("not_found");
  const worker = await page.request.post("/__harness__/run-files-worker");
  expect(worker.ok()).toBe(true);
  const finalState = await page.request.get("/__harness__/files-state");
  const finalDocument = (await finalState.json()) as {
    resourcePausedMoveMoved: string[];
    resourcePausedMoveRemaining: string[];
  };
  expect(finalDocument.resourcePausedMoveMoved).toHaveLength(3);
  expect(finalDocument.resourcePausedMoveRemaining).toHaveLength(3);
});

/**
 * A disabled historical origin: the operations were admitted in a library that
 * the next published Active no longer enables.  Its work must stay reachable
 * from the header entry — the live library list no longer contains it, so the
 * bounded origin index is what keeps the exact historical scope selectable
 * instead of silently inspecting another enabled library.
 */
/**
 * A failed first detail read reaches the bounded failure/recovery UI.
 *
 * The operation really exists (created through the page), the history list keeps
 * working, and only the detail GET is aborted at the browser transport
 * boundary — the exact shape B reproduced, where the panel stayed on
 * 正在读取… with no alert and no re-read action.  Restoring the transport must
 * read the same selected operation again without any mutation.
 */
async function detailReadFailureEvidence(
  page: Page,
  testInfo: TestInfo,
  kind: "resource" | "media",
): Promise<void> {
  // A distinct name from the shared status journey: this test runs after it on
  // the same temporary fixture, and a duplicate directory would be refused by
  // the real command rather than created.
  const name = await createFolderThroughNativePage(page, kind, "-ReadFault");
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") mutations.push(request.url());
  });
  let aborted = 0;
  const handler = async (route: Route) => {
    aborted += 1;
    await route.abort("failed");
  };
  await page.route("**/files/operations/*", handler);

  await page.getByRole("button", { name: "当前页面操作状态" }).click();
  const dialog = page.getByRole("dialog", { name: /当前页面操作状态/ });
  await expect(dialog).toBeVisible();
  const entry = dialog.getByRole("button", { name: /操作 新建文件夹/ }).first();
  await expect(entry).toBeVisible();
  await entry.click();
  const selected = dialog.getByLabel("所选操作状态");
  // The read really failed more than once (the page polls a non-terminal read),
  // and the failure — not an endless loading hint — is what the operator sees.
  await expect.poll(() => aborted).toBeGreaterThan(1);
  const alert = selected.getByRole("alert");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText(/无法连接服务|运行数据库不可用/);
  await expect(
    selected.getByText("正在读取该操作的持久状态…", { exact: true }),
  ).toHaveCount(0);
  const retry = selected.getByRole("button", { name: "重新读取该操作" });
  await expect(retry).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath(`${kind}-detail-read-failure.png`),
    fullPage: false,
  });

  // Restoring the transport lets the same explicitly re-read operation show its
  // real durable evidence: the folder really was created.
  await page.unroute("**/files/operations/*", handler);
  await retry.click();
  await expect(selected.getByText(/成功 1 \/ 失败 0/)).toBeVisible();
  await expect(
    selected.getByText(name, { exact: false }).first(),
  ).toBeVisible();
  // Reading, failing and re-reading submitted no command.
  expect(mutations).toEqual([]);
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

test("ResourceLibrary Files recovers from a failed first detail read", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await openFiles(page, "resource");
  await detailReadFailureEvidence(page, testInfo, "resource");
});

test("MediaLibrary Files recovers from a failed first detail read", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  await openFiles(page, "media");
  await detailReadFailureEvidence(page, testInfo, "media");
});

test.describe("disabled origin stays inspectable", () => {
  test("ResourceLibrary Files reaches a disabled origin's work", async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const headers = { Authorization: `Bearer ${ADMIN_TOKEN}` };
    const origin = "b-review-history";

    // A real unreferenced ResourceLibrary, added through the supported Add
    // command, so it can legally be disabled later.
    const added = await page.request.post(
      "/__harness__/add-unreferenced-origin",
      {
        data: { libraryId: origin, name: "B review history" },
      },
    );
    expect(added.ok()).toBe(true);
    expect(await added.json()).toMatchObject({ added: true });

    await openFiles(page, "resource");
    // The origin is browsable while enabled: select it and create real work.
    await page.getByRole("button", { name: "B review history" }).click();
    await expect(
      page.getByRole("heading", { name: "文件", exact: true }),
    ).toBeVisible();
    await createFolderThroughNativePage(page, "resource");
    const before = await page.request.get(
      `/api/resource-libraries/${origin}/file-operations`,
      { headers },
    );
    expect(before.ok()).toBe(true);
    const beforeTotal = ((await before.json()) as { total: number }).total;
    expect(beforeTotal).toBeGreaterThanOrEqual(1);

    const disabled = await page.request.post(
      "/__harness__/disable-resource-library",
      { data: { libraryId: origin } },
    );
    const disabledBody = await disabled.text();
    expect(disabledBody, disabledBody).toContain('"disabled": true');

    // The live page no longer offers the library, but its durable history is
    // intact and the origin index still names it.
    await page.reload();
    await submitSignIn(page, accountForToken(ADMIN_TOKEN));
    await expect(
      page.getByRole("heading", { name: "文件", exact: true }),
    ).toBeVisible();
    const history = await page.request.get(
      `/api/resource-libraries/${origin}/file-operations`,
      { headers },
    );
    expect(history.ok()).toBe(true);
    expect(await history.json()).toMatchObject({ total: beforeTotal });

    const origins = await page.request.get(
      "/api/resource-libraries/operation-origins",
      { headers },
    );
    expect(origins.ok()).toBe(true);
    const originsDocument = (await origins.json()) as {
      items: { resourceLibraryId: string }[];
    };
    expect(
      originsDocument.items.map((item) => item.resourceLibraryId),
    ).toContain(origin);

    await page.getByRole("button", { name: "当前页面操作状态" }).click();
    const dialog = page.getByRole("dialog", { name: /当前页面操作状态/ });
    await expect(dialog).toBeVisible();
    const selector = dialog.getByLabel("历史操作所属库");
    await expect(selector).toBeVisible();
    await selector.selectOption(origin);
    await expect(
      dialog.getByRole("button", { name: /操作 新建文件夹/ }).first(),
    ).toBeVisible();
    await dialog.screenshot({
      path: testInfo.outputPath("resource-disabled-origin-history.png"),
    });
    await page.setViewportSize({ width: 1536, height: 1024 });
    await expect(dialog).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("resource-disabled-origin-history-desktop.png"),
      fullPage: false,
    });
    // Reading the disabled origin's history created nothing and re-enabled
    // nothing: the backend still reports it disabled and the operation count is
    // unchanged.
    const afterRead = await page.request.get(
      `/api/resource-libraries/${origin}/file-operations`,
      { headers },
    );
    expect(await afterRead.json()).toMatchObject({ total: beforeTotal });
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();

    // The exact ordinary Task's Task-detail deep link resolves back to this
    // disabled origin's local inspection — through the ONE shared resolver,
    // which reads the persisted kind.  Following it reopens local inspection
    // with no mutation and no live library rebinding.
    const operations = await page.request.get(
      `/api/resource-libraries/${origin}/file-operations`,
      { headers },
    );
    const operationsDocument = (await operations.json()) as {
      items: { taskId: string }[];
    };
    const taskId = operationsDocument.items[0].taskId;
    const resolved = await page.request.get(
      `/api/files/operation-origin/${taskId}`,
      { headers },
    );
    expect(resolved.ok()).toBe(true);
    expect(await resolved.json()).toMatchObject({
      matched: true,
      libraryKind: "resource",
      resourceLibraryId: origin,
      sideEffects: "none",
    });
    const deepLink = `/resourcelib/files?resourceLibraryId=${origin}&operationTaskId=${taskId}`;
    await page.goto(new URL(deepLink, "http://127.0.0.1:4185").toString());
    await submitSignIn(page, accountForToken(ADMIN_TOKEN));
    const reopened = page.getByRole("dialog", { name: /当前页面操作状态/ });
    await expect(reopened).toBeVisible();
    await expect(
      reopened.getByRole("button", { name: /操作 新建文件夹/ }).first(),
    ).toBeVisible();
    // The exact operation is selected from the deep link, not from a guess.
    await expect(reopened.getByLabel("所选操作状态")).toBeVisible();
    await reopened.screenshot({
      path: testInfo.outputPath("resource-disabled-origin-deep-link.png"),
    });
    await reopened.getByRole("button", { name: "关闭", exact: true }).click();
  });
});

/** Real-API file names of one library directory, for a zero-change proof. */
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

test("Task52.2 both Files pages keep one reserved refresh state over real reads, and a normal command runs once", async ({
  page,
}) => {
  const DELAY =
    /\/api\/(?:resource-libraries\/[^/]+|media-libraries\/[^/]+)\/files(?:\?|$)/;

  for (const kind of ["resource", "media"] as const) {
    await openFiles(page, kind);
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
  }

  // One ordinary command through the real dialog runs exactly once; the
  // post-command update and a following manual refresh are presentation-only
  // reads that never re-send the command.
  const commands: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().includes("/files/commands")
    ) {
      commands.push(request.url());
    }
  });
  await openFiles(page, "resource");
  await createFolderThroughNativePage(page, "resource", "-Refresh");
  expect(commands).toHaveLength(1);
  await expect(page.getByText("正在刷新当前目录...")).toHaveCount(0);
  await page.getByRole("button", { name: /刷新/ }).click();
  await expect(
    page.getByLabel(`文件条目 Browser-Status-Resource-Refresh`, {
      exact: true,
    }),
  ).toBeVisible();
  expect(commands).toHaveLength(1);
});
