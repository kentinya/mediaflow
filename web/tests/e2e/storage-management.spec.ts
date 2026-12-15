import { expect, test, type Locator, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";
import {
  expectContentSizedDecisionCard,
  selectStoredScheme,
} from "./form-exit-geometry";

/**
 * Built-artifact browser proof for the V2 Storage management journey
 * (Slice 39, Task 39.1).
 *
 * It runs against the built V2 artifact plus the local fake API only: no
 * production credentials, media, Storage or external providers are involved.
 * Every token below is a throwaway non-secret value. The fake mirrors the
 * authoritative Python contract proved by tests/test_v2_storage_operations.py:
 * exact-Active bounded inventory, secret-free projections, reference breakdown
 * including disabled dependents, and the explicit zero-mutation Connection/Read
 * check with backend-authoritative RBAC.
 */

const VIEWER_TOKEN = "e2e-viewer-token";
const READ_ONLY_TOKEN = "e2e-readonly-token";

async function connect(page: Page, token: string = VIEWER_TOKEN) {
  await page.goto("/");
  await submitSignIn(page, accountForToken(token));
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
}

/** Reset the per-session Storage fixture so each test starts deterministically. */
async function resetStorage(page: Page, query = "") {
  await page.request.post(`/__test__/reset-storage${query}`);
  const noActive =
    new URLSearchParams(query.startsWith("?") ? query.slice(1) : query).get(
      "noActive",
    ) === "1";
  await page.request.post(
    `/__test__/reset-rules${noActive ? "?noActive=1" : ""}`,
  );
}

/**
 * In-app navigation keeps the memory-only API token alive (V2-AUTH-002); a
 * full `page.goto` reload intentionally drops it, which the dedicated deep
 * entry test below proves separately.
 */
async function openStorageManagement(page: Page) {
  const menuButton = page.getByRole("button", { name: "Open menu" });
  if (await menuButton.isVisible()) {
    await menuButton.click();
  }
  await page
    .getByRole("link", { name: "Storage management", exact: true })
    .click();
  await expect(page).toHaveURL(/\/storage$/);
  await expect(page.getByRole("heading", { name: "存储管理" })).toBeVisible();
}

/**
 * Reload this same tab: the memory-only entry token drops, so the session
 * cookie restores the account and the Storage workspace reloads in place.
 */
async function reloadStorageManagement(page: Page) {
  await page.reload();
  const heading = page.getByRole("heading", { name: "存储管理" });
  const signIn = page.getByRole("heading", { name: "登录" });
  await expect(heading.or(signIn).first()).toBeVisible();
  if (await signIn.isVisible()) {
    await submitSignIn(page, accountForToken(VIEWER_TOKEN));
  }
  await expect(heading).toBeVisible();
}

/** The 查看 action for one storage row. */
function viewRow(page: Page, name: string): Locator {
  return page.getByRole("button", { name: `查看 ${name}` });
}

/** The 编辑 action for one storage row. */
function editRow(page: Page, name: string): Locator {
  return page.getByRole("button", { name: `编辑 ${name}` });
}

/** The four-step Add/Edit drawer. */
function storageDrawer(page: Page, storageId?: string): Locator {
  return page.getByRole("dialog", {
    name: storageId === undefined ? "添加存储" : `编辑存储 ${storageId}`,
  });
}

/** Walk the Local Add form from step 1 to the confirmation step. */
async function fillLocalAdd(
  drawer: Locator,
  id: string,
  rootPath: string,
  name = "新的本地存储",
) {
  await drawer.getByLabel("名称 *").fill(name);
  await drawer.getByLabel("存储 ID *").fill(id);
  await drawer.getByRole("button", { name: "下一步" }).click();
  await drawer.getByLabel("根路径 *").fill(rootPath);
  await drawer.getByRole("button", { name: "下一步" }).click();
  await drawer.getByRole("button", { name: "下一步" }).click();
}

async function fillCopy(drawer: Locator, id: string, name: string) {
  await expect(drawer.getByLabel("存储 ID *")).not.toHaveValue("");
  await drawer.getByLabel("名称 *").fill(name);
  await drawer.getByLabel("存储 ID *").fill(id);
  await drawer.getByRole("button", { name: "下一步" }).click();
  await drawer.getByRole("button", { name: "下一步" }).click();
  await expect(drawer.getByRole("checkbox", { name: /状态/ })).toBeDisabled();
  await expect(
    drawer.getByRole("checkbox", { name: /状态/ }),
  ).not.toBeChecked();
  await drawer.getByRole("button", { name: "下一步" }).click();
}

async function expectWithinViewport(page: Page, locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    .toBe(true);
}

/** Back/Next navigation keeps entered input, and only explicit Save submits. */
async function expectStepRail(drawer: Locator) {
  await expect(
    drawer.getByRole("button", { name: /1\s*基本信息/ }),
  ).toBeVisible();
  await expect(
    drawer.getByRole("button", { name: /2\s*连接配置/ }),
  ).toBeVisible();
  await expect(
    drawer.getByRole("button", { name: /3\s*高级设置/ }),
  ).toBeVisible();
  await expect(drawer.getByRole("button", { name: /4\s*确认/ })).toBeVisible();
}

test.describe("Storage management", () => {
  test("inventory renders the prescribed workspace after authentication", async ({
    page,
  }) => {
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);

    // Shared shell marks only 存储管理 active; System Settings keeps its own
    // route and is never marked active here.
    await expect(
      page.getByRole("link", { name: "Storage management", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("link", { name: "Configuration", exact: true }),
    ).not.toHaveAttribute("aria-current", "page");

    // Prescribed header title/subtitle.
    await expect(page.getByRole("heading", { name: "存储管理" })).toBeVisible();
    await expect(
      page.getByText(
        "管理系统中的存储位置,用于访问本地文件或者各类云存储服务。",
      ),
    ).toBeVisible();

    // The provider count summary is gone as a block: no display-only list, no
    // replacement filter entry and no placeholder above the table.
    await expect(page.getByRole("list", { name: "存储类型汇总" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: "全部类型" })).toHaveCount(0);

    // Six columns in Contract order.
    const headerCells = page.locator("table thead th");
    const headerCount = await headerCells.count();
    const columns: (string | null)[] = [];
    for (let index = 0; index < headerCount; index += 1) {
      columns.push(await headerCells.nth(index).textContent());
    }
    expect(columns).toEqual([
      "名称",
      "类型",
      "根路径 / 位置",
      "状态",
      "引用情况",
      "操作",
    ]);

    // Name is above the stable ID in the first cell.
    const firstRow = page.getByRole("row").nth(1);
    await expect(firstRow.getByText("本地媒体")).toBeVisible();
    await expect(firstRow.getByText("local-media")).toBeVisible();
    // Enabled state is shown; the disabled Storage stays visible for this
    // principal and read-only intent is a separate tag.
    await expect(firstRow.getByText("已启用")).toBeVisible();
    const disabledRow = page.getByRole("row").filter({ hasText: "r2-archive" });
    await expect(disabledRow).toBeVisible();
    await expect(disabledRow.getByText("只读")).toBeVisible();

    // The Add action is available to this managing principal, and the drawer
    // is closed on normal entry (Task 39.2): it opens only on explicit intent.
    const addButton = page.getByRole("button", { name: "+ 添加存储" });
    await expect(addButton).toBeEnabled();
    await expect(page.getByRole("dialog", { name: "添加存储" })).toHaveCount(0);
    // Every row keeps 查看 then 编辑 in the operation cell.
    await expect(
      firstRow.getByRole("button", { name: "编辑 本地媒体" }),
    ).toBeEnabled();

    // Page load started no recursive read: only the inventory document was
    // requested for the workspace itself.
    const storageReads = await page.evaluate(() => {
      const entries = performance.getEntriesByType(
        "resource",
      ) as PerformanceResourceTiming[];
      return entries
        .map((entry) => entry.name)
        .filter((name) => name.includes("/storage-management/"));
    });
    expect(
      storageReads.every(
        (name) =>
          name.endsWith("/inventory") || name.endsWith("/storage/local-media"),
      ),
    ).toBe(true);
  });

  test("[PATCH-20261213-1] announces the save when the card exits and marks the row after its held readback", async ({
    page,
  }) => {
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);

    let releaseRead: () => void = () => {};
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let saveReturned = false;
    let heldRead = false;
    await page.route(
      /\/api\/operations\/storage-management\/inventory.*$/,
      async (route) => {
        if (saveReturned && !heldRead) {
          heldRead = true;
          await readGate;
        }
        await route.continue();
      },
    );

    await editRow(page, "本地媒体").click();
    const drawer = storageDrawer(page, "local-media");
    await drawer.getByLabel("名称 *").fill("读回后更名存储");
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();
    const siblingBefore = await page
      .getByRole("row")
      .filter({ hasText: "NAS 媒体" })
      .boundingBox();
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname === "/api/storages/local-media",
    );
    await drawer.getByRole("button", { name: "保存", exact: true }).click();
    await saved;
    saveReturned = true;
    await expect(drawer).toHaveCount(0);

    // The exit finished while the real list read is still pending: the
    // confirmed write is announced once, and the previous rows stay in place.
    await expect(
      page.getByText("已保存存储「读回后更名存储」。"),
    ).toBeVisible();
    await expect(page.locator("tr[data-updated='true']")).toHaveCount(0);
    await expect.poll(() => heldRead).toBe(true);
    const siblingWhileReading = await page
      .getByRole("row")
      .filter({ hasText: "NAS 媒体" })
      .boundingBox();
    expect(siblingWhileReading?.y).toBe(siblingBefore?.y);

    releaseRead();
    await expect(
      page.getByRole("row").filter({ hasText: "读回后更名存储" }),
    ).toHaveAttribute("data-updated", "true");
    await expect(page.locator("tr[data-updated='true']")).toHaveCount(1);
    await page.unroute(/\/api\/operations\/storage-management\/inventory.*$/);
  });

  test("[PATCH-20261213-1] moves a read failure during the exit into the list area with one list-only retry", async ({
    page,
  }) => {
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);
    const paused = await page.addStyleTag({
      content:
        ".mf-modal-layer-exiting > .mf-modal-backdrop { animation-play-state: paused; }",
    });
    const gate = () => {
      let release: () => void = () => {};
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { promise, release };
    };
    const read = gate();
    const silentRefresh = gate();
    let saveReturned = false;
    let failedReads = 0;
    let heldRead = false;
    let writes = 0;
    await page.route(
      /\/api\/operations\/storage-management\/inventory.*$/,
      async (route) => {
        if (!saveReturned) return route.continue();
        failedReads += 1;
        if (failedReads === 1) {
          heldRead = true;
          await read.promise;
        } else if (failedReads === 2) {
          await silentRefresh.promise;
        }
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "service_unavailable" } }),
        });
      },
    );
    page.on("request", (request) => {
      if (
        request.method() === "PUT" &&
        new URL(request.url()).pathname === "/api/storages/local-media"
      ) {
        writes += 1;
        saveReturned = true;
      }
    });
    await editRow(page, "本地媒体").click();
    const drawer = storageDrawer(page, "local-media");
    await drawer.getByLabel("名称 *").fill("失败读回仍通知");
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "保存", exact: true }).click();
    await expect.poll(() => heldRead).toBe(true);

    // The read fails while the card is still leaving: the list it started
    // from stays, and no separate read notice appears.
    read.release();
    await expect.poll(() => failedReads).toBe(1);
    await expect(
      page.getByRole("row").filter({ hasText: "本地媒体" }),
    ).toBeVisible();
    await expect(page.getByText("暂时无法读取存储清单。")).toHaveCount(0);
    await expect(page.getByText("读取清单失败")).toHaveCount(0);
    await expect(page.getByText("读取清单超时")).toHaveCount(0);

    // The exit completion announces the confirmed write once and hands the
    // list area the failure; its one retry appears when the silent refresh
    // has settled.
    await paused.evaluate((style) => (style as HTMLStyleElement).remove());
    await expect(storageDrawer(page, "local-media")).toHaveCount(0);
    await expect(
      page.getByText("已保存存储「失败读回仍通知」。"),
    ).toBeVisible();
    await expect(page.getByText("清单读取失败", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("row").filter({ hasText: "本地媒体" }),
    ).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "存储管理" })).toBeVisible();
    silentRefresh.release();
    await expect.poll(() => failedReads).toBe(2);
    const retry = page.getByRole("button", { name: "重新读取" });
    await expect(retry).toBeEnabled();
    await expect(page.getByText("读取清单失败")).toHaveCount(0);
    await expect(page.getByText("读取清单超时")).toHaveCount(0);

    // Only the list is read again; the confirmed write is never replayed.
    await page.unroute(/\/api\/operations\/storage-management\/inventory.*$/);
    await retry.click();
    await expect(
      page.getByRole("row").filter({ hasText: "失败读回仍通知" }),
    ).toBeVisible();
    await expect(page.getByText("暂时无法读取存储清单。")).toHaveCount(0);
    expect(writes).toBe(1);
  });

  test("[PATCH-20261213-1] shows the list failure and one list-only retry after a first 504", async ({
    page,
  }) => {
    await resetStorage(page);
    let reads = 0;
    await page.route(
      /\/api\/operations\/storage-management\/inventory.*$/,
      async (route) => {
        reads += 1;
        if (reads === 1) {
          await route.fulfill({
            status: 504,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "gateway_timeout" } }),
          });
          return;
        }
        await route.continue();
      },
    );
    await connect(page);
    await openStorageManagement(page);
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.isNavigationRequest() || request.method() !== "GET") {
        requests.push(`${request.method()} ${new URL(request.url()).pathname}`);
      }
    });

    // The first read fails: the page header stays, the table position shows
    // the failure, and the retry repeats only the list read.
    await expect(page.getByText("暂时无法读取存储清单。")).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(0);
    const add = page.getByRole("button", { name: "+ 添加存储" });
    await expect(add).toBeDisabled();
    await expect(add).toHaveAttribute(
      "title",
      "暂时无法读取存储清单，暂不能添加存储。",
    );
    await expect(page.getByText("存储管理不可用")).toHaveCount(0);
    await page.getByRole("button", { name: "重新读取" }).click();

    await expect(
      page.getByRole("row").filter({ hasText: "本地媒体" }),
    ).toBeVisible();
    await expect(page.getByText("暂时无法读取存储清单。")).toHaveCount(0);
    await expect(add).toBeEnabled();
    expect(reads).toBe(2);
    expect(requests).toEqual([]);
    await page.unroute(/\/api\/operations\/storage-management\/inventory.*$/);
  });

  test("[PATCH-20261213-1] waits past eight seconds for the readback and updates on its success", async ({
    page,
  }) => {
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);
    let releaseRead: () => void = () => {};
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let saveReturned = false;
    let heldRead = false;
    let writes = 0;
    await page.route(
      /\/api\/operations\/storage-management\/inventory.*$/,
      async (route) => {
        if (!saveReturned) return route.continue();
        heldRead = true;
        await readGate;
        await route.continue();
      },
    );
    page.on("request", (request) => {
      if (
        request.method() === "PUT" &&
        new URL(request.url()).pathname === "/api/storages/local-media"
      ) {
        writes += 1;
        saveReturned = true;
      }
    });
    await editRow(page, "本地媒体").click();
    const drawer = storageDrawer(page, "local-media");
    await drawer.getByLabel("名称 *").fill("挂起八秒读回");
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();
    await page.clock.install();
    await drawer.getByRole("button", { name: "保存", exact: true }).click();
    await expect(storageDrawer(page, "local-media")).toHaveCount(0);
    await expect.poll(() => heldRead).toBe(true);

    // The exit announces the confirmed write and the list keeps its rows
    // while the real read is still in flight.
    await expect(page.getByText("已保存存储「挂起八秒读回」。")).toBeVisible();
    await expect(
      page.getByRole("row").filter({ hasText: "本地媒体" }),
    ).toBeVisible();
    await page.clock.fastForward(8_100);
    await expect(page.getByText("正在读回清单", { exact: true })).toBeVisible();
    await expect(page.getByText("读取清单超时")).toHaveCount(0);
    await expect(page.getByText("操作超时，请以实际页面为准")).toHaveCount(0);
    await expect(page.getByText("清单读取失败")).toHaveCount(0);
    await expect(
      page.getByRole("row").filter({ hasText: "本地媒体" }),
    ).toHaveCount(0);

    // The late read still updates the list, without replaying the write.
    releaseRead();
    const updated = page.getByRole("row").filter({ hasText: "挂起八秒读回" });
    await expect(updated).toHaveCount(1);
    await expect(updated).toHaveAttribute("data-updated", "true");
    await expect(page.getByText("正在读回清单", { exact: true })).toHaveCount(
      0,
    );
    expect(writes).toBe(1);
  });

  test("[PATCH-20261213-1] keeps the shared exit at 160 ms with a 100 ms card and the backdrop fading in its last 80 ms", async ({
    page,
  }) => {
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);
    await page.getByRole("button", { name: "查看 本地媒体" }).click();
    const detail = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await expect(detail).toBeVisible();
    const paused = await page.addStyleTag({
      content:
        ".mf-modal-layer-exiting .mf-modal-card," +
        ".mf-modal-layer-exiting .mf-modal-backdrop { animation-play-state: paused; }",
    });
    await detail.getByRole("button", { name: "关闭存储详情" }).click();
    const timing = await page.evaluate(() => {
      const read = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector);
        const animation = element?.getAnimations()[0];
        const effect = animation?.effect as KeyframeEffect | null;
        const value = effect?.getTiming();
        return {
          duration: typeof value?.duration === "number" ? value.duration : null,
          delay: value?.delay ?? null,
        };
      };
      return {
        exiting: document.querySelector(".mf-modal-layer-exiting") !== null,
        card: read(".mf-modal-card"),
        backdrop: read(".mf-modal-backdrop"),
      };
    });
    expect(timing.exiting).toBe(true);
    expect(timing.card.duration).toBe(100);
    expect(timing.backdrop.duration).toBe(80);
    expect(timing.backdrop.delay).toBe(80);
    await paused.evaluate((style) => (style as HTMLStyleElement).remove());
    await expect(page.locator(".mf-modal-layer")).toHaveCount(0);
  });

  test("[PATCH-20261213-1] legal over-limit inventory keeps reading batches as the operator reaches the bottom", async ({
    page,
  }) => {
    await resetStorage(page, "?overLimit=1");

    // Hold the next batch before the workspace can ask for it.
    let releaseNext: () => void = () => {};
    const nextGate = new Promise<void>((resolve) => {
      releaseNext = resolve;
    });
    const isContinuation = (url: URL) =>
      url.pathname.endsWith("/api/operations/storage-management/inventory") &&
      url.searchParams.has("after");
    await page.route(isContinuation, async (route) => {
      await nextGate;
      await route.continue();
    });
    const inventoryRequests: URL[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.pathname.endsWith("/api/operations/storage-management/inventory")
      ) {
        inventoryRequests.push(url);
      }
    });
    await connect(page);
    await openStorageManagement(page);

    // No provider count summary or explicit paging control sits above the list.
    await expect(page.getByRole("list", { name: "存储类型汇总" })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("button", { name: "继续显示更多" }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "返回第一页" })).toHaveCount(
      0,
    );
    await expect(page.getByText(/已应用类型筛选/)).toHaveCount(0);
    await expect(page.getByRole("table")).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

    // The list continues itself near the bottom. A held next batch keeps every
    // row already read in place and shows only its own bounded wait.
    await expect(page.getByText("正在加载更多存储。")).toBeVisible();
    await expect(
      page.getByRole("row").filter({ hasText: "本地存储 000" }),
    ).toBeVisible();
    releaseNext();
    await expect(
      page.getByRole("row").filter({ hasText: "OpenList 后续页" }),
    ).toBeVisible();
    await expect(page.getByText("正在加载更多存储。")).toHaveCount(0);
    await page.unroute(isContinuation);

    // The Web surface never sends the API-only type filter or keyword.
    expect(inventoryRequests.length).toBeGreaterThan(0);
    for (const request of inventoryRequests) {
      expect(request.searchParams.has("family")).toBe(false);
      expect(request.searchParams.has("q")).toBe(false);
    }

    // A Storage reached from a later batch is inspectable in full, and closing
    // the detail keeps both read batches in place.
    await page.getByRole("button", { name: "查看 OpenList 后续页" }).click();
    const drawer = page.getByRole("dialog", {
      name: "存储详情 OpenList 后续页",
    });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText("openlist-beyond-page")).toBeVisible();
    await drawer.getByRole("button", { name: "关闭存储详情" }).click();
    await expect(drawer).toHaveCount(0);
    await expect(
      page.getByRole("row").filter({ hasText: "本地存储 000" }),
    ).toBeVisible();
    await expect(
      page.getByRole("row").filter({ hasText: "OpenList 后续页" }),
    ).toBeVisible();
  });

  test("[PATCH-20261213-1] a failed next batch keeps the read rows and rereads the same cursor", async ({
    page,
  }) => {
    await resetStorage(page, "?overLimit=1");
    const isContinuation = (url: URL) =>
      url.pathname.endsWith("/api/operations/storage-management/inventory") &&
      url.searchParams.has("after");
    const cursors: (string | null)[] = [];
    let failedOnce = false;
    await page.route(isContinuation, async (route) => {
      cursors.push(new URL(route.request().url()).searchParams.get("after"));
      if (!failedOnce) {
        failedOnce = true;
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "service_unavailable" } }),
        });
        return;
      }
      await route.continue();
    });
    await connect(page);
    await openStorageManagement(page);
    await expect(page.getByRole("table")).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

    // The failed batch keeps every read row and its own retry; the page never
    // falls back to the shared unavailable boundary.
    await expect(
      page.getByText("后续存储读取失败，已读取的存储仍可查看。"),
    ).toBeVisible();
    await expect(page.getByText("存储管理不可用")).toHaveCount(0);
    await expect(page.getByRole("table")).toBeVisible();
    await expect(
      page.getByRole("row").filter({ hasText: "本地存储 000" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "重新读取" })).toHaveCount(0);

    // The batch retry continues from the original cursor and appends its rows.
    await page.getByRole("button", { name: "重新加载" }).click();
    await expect(
      page.getByRole("row").filter({ hasText: "OpenList 后续页" }),
    ).toBeVisible();
    await expect(
      page.getByRole("row").filter({ hasText: "本地存储 000" }),
    ).toBeVisible();
    await expect(
      page.getByText("后续存储读取失败，已读取的存储仍可查看。"),
    ).toHaveCount(0);
    expect(cursors).toHaveLength(2);
    expect(cursors[0]).toBe(cursors[1]);
    expect(cursors[0]).not.toBeNull();
    await page.unroute(isContinuation);
  });

  test("shared topbar is account-only and inventory requests omit the keyword", async ({
    page,
  }) => {
    const inventoryRequests: URL[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.pathname.endsWith("/api/operations/storage-management/inventory")
      ) {
        inventoryRequests.push(url);
      }
    });

    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);

    const topbar = page.locator(".mf-shell-topbar");
    await expect(topbar.getByRole("searchbox")).toHaveCount(0);
    await expect(
      topbar.getByRole("button", { name: "Account menu" }),
    ).toBeVisible();

    // The shared topbar carries no keyword field and no type control narrows
    // the inventory; the workspace read omits both API-only query parameters.
    await expect(page.getByRole("button", { name: "全部类型" })).toHaveCount(0);
    await expect(
      page.getByRole("row").filter({ hasText: "NAS 媒体" }),
    ).toBeVisible();
    await expect(
      page.getByRole("row").filter({ hasText: "本地媒体" }),
    ).toBeVisible();

    await expect.poll(() => inventoryRequests.length).toBeGreaterThan(0);
    expect(
      inventoryRequests.every(
        (requestUrl) =>
          !requestUrl.searchParams.has("q") &&
          !requestUrl.searchParams.has("family"),
      ),
    ).toBe(true);

    // The shared topbar stays account-only when another main page opens.
    await page.getByRole("link", { name: "Files", exact: true }).click();
    await expect(page).toHaveURL(/\/resourcelib\/files/);
    await expect(
      page.locator(".mf-shell-topbar").getByRole("searchbox"),
    ).toHaveCount(0);
    await expect(page.getByRole("searchbox")).toHaveCount(0);
  });

  test("unfiltered storage inventory lists every type without a type filter", async ({
    page,
  }) => {
    const inventoryRequests: URL[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.pathname.endsWith("/api/operations/storage-management/inventory")
      ) {
        inventoryRequests.push(url);
      }
    });
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);

    // Every configured type is in the same bounded inventory and no clear-
    // filter entry exists.
    await expect(page.getByRole("list", { name: "存储类型汇总" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: "全部类型" })).toHaveCount(0);
    await expect(
      page.getByRole("row").filter({ hasText: "本地媒体" }),
    ).toBeVisible();
    await expect(
      page.getByRole("row").filter({ hasText: "NAS 媒体" }),
    ).toBeVisible();
    await expect(
      page.getByRole("row").filter({ hasText: "R2 归档" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "编辑 R2 归档" }),
    ).toBeVisible();

    expect(inventoryRequests).toHaveLength(1);
    expect(inventoryRequests[0].searchParams.has("family")).toBe(false);
    expect(inventoryRequests[0].searchParams.has("q")).toBe(false);
  });

  test("a short window keeps the unfiltered table and actions reachable", async ({
    page,
  }) => {
    await resetStorage(page);
    await page.setViewportSize({ width: 390, height: 520 });
    await connect(page);
    await openStorageManagement(page);

    await expect(page.getByRole("list", { name: "存储类型汇总" })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("button", { name: "+ 添加存储" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "查看 本地媒体" }),
    ).toBeVisible();
    await expect(page.getByRole("searchbox")).toHaveCount(0);
  });

  test("detail inspects references including disabled dependents", async ({
    page,
  }) => {
    const checks: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        request.method() === "POST" &&
        url.pathname.includes("/api/operations/storage-management/storage/")
      ) {
        checks.push(url.pathname);
      }
    });
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);

    await viewRow(page, "本地媒体").click();
    const drawer = page.getByRole("dialog", {
      name: "存储详情 本地媒体",
    });
    await expect(drawer).toBeVisible();

    await expect(drawer.getByText("引用情况")).toBeVisible();
    await expect(drawer.getByText("Sources", { exact: true })).toBeVisible();
    await expect(drawer.getByText("source", { exact: true })).toBeVisible();
    await expect(drawer.getByText("Movies", { exact: true })).toBeVisible();
    await expect(drawer.getByText("movies", { exact: true })).toBeVisible();
    await expect(drawer.getByText("已停用", { exact: true })).toBeVisible();
    await expect(
      drawer.getByText("/media/incoming", { exact: true }),
    ).toBeVisible();
    await expect(drawer.getByText("移动", { exact: true })).toBeVisible();
    expect(checks).toEqual([
      "/api/operations/storage-management/storage/local-media/check",
    ]);
    await expect(
      drawer.getByRole("button", { name: "运行只读检查" }),
    ).toHaveCount(0);
    await expect(
      drawer.getByRole("heading", { name: "连接/读取检查" }),
    ).toHaveCount(0);

    await drawer.getByRole("button", { name: /关闭存储详情/ }).click();
    await expect(drawer).toHaveCount(0);
  });

  test("detail keeps the approved desktop two-column layout and stacks when narrow", async ({
    page,
  }) => {
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    await viewRow(page, "本地媒体").click();
    const drawer = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await expect(drawer.getByText("基本信息")).toBeVisible();
    await expect(drawer.getByText("引用情况")).toBeVisible();
    const geometry = () =>
      drawer.locator(".mf-storage-detail-grid").evaluate((grid) => {
        const [left, right] = [...grid.children].map((child) =>
          child.getBoundingClientRect(),
        );
        return {
          sameRow: Math.abs(left.top - right.top) < 1,
          columnGap: Math.round(right.left - left.right),
        };
      });
    const desktop = await geometry();
    expect(desktop.sameRow).toBe(true);
    expect(desktop.columnGap).toBeGreaterThan(0);

    // The narrow view stacks the two sections while the fixed header keeps
    // the close control and the body keeps its single scroll.
    await page.setViewportSize({ width: 390, height: 520 });
    const narrow = await geometry();
    expect(narrow.sameRow).toBe(false);
    await expect(
      drawer.getByRole("button", { name: /关闭存储详情/ }),
    ).toBeVisible();

    await drawer.getByRole("button", { name: /关闭存储详情/ }).click();
    await expect(drawer).toHaveCount(0);
  });

  test("a proxy-hidden check receipt stays unknown and reconciles without a second POST", async ({
    page,
  }) => {
    const checks: string[] = [];
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);
    let hidReceipt = false;
    await page.route(
      /\/api\/operations\/storage-management\/storage\/local-media\/check$/,
      async (route) => {
        checks.push(route.request().postData() ?? "");
        if (!hidReceipt) {
          hidReceipt = true;
          // The server runs and persists the check; the proxy replaces only
          // its receipt with an HTML 502.
          const upstream = await route.fetch();
          if (!upstream.ok()) throw new Error("upstream check failed");
          await route.fulfill({
            status: 502,
            contentType: "text/html",
            body: "<p>Bad Gateway</p>",
          });
          return;
        }
        await route.continue();
      },
    );

    await viewRow(page, "本地媒体").click();
    const first = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await expect(first.getByText("暂未收到读取结果")).toBeVisible();
    expect(checks).toHaveLength(1);
    await first.getByRole("button", { name: /关闭存储详情/ }).click();
    await expect(first).toHaveCount(0);

    // Reopening reconciles through its own detail read: the persisted
    // evidence explains the outcome and no second check is sent.
    const secondDetail = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          "/api/operations/storage-management/storage/local-media" &&
        response.request().method() === "GET",
    );
    await viewRow(page, "本地媒体").click();
    const second = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await secondDetail;
    await expect(second.getByText("基本信息")).toBeVisible();
    await expect(second.getByText("暂未收到读取结果")).toHaveCount(0);
    await expect(second.getByRole("alert")).toHaveCount(0);
    expect(checks).toHaveLength(1);
  });

  test("an explicitly unsafe check result keeps its resend limit across a real reload", async ({
    page,
  }) => {
    const checks: string[] = [];
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);

    let unsafeEvidence: Record<string, unknown> | null = null;
    await page.route(
      (url) =>
        url.pathname ===
        "/api/operations/storage-management/storage/local-media/check",
      async (route) => {
        checks.push(route.request().postData() ?? "");
        if (unsafeEvidence !== null) {
          await route.continue();
          return;
        }
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const upstream = (await response.json()) as Record<string, unknown>;
        unsafeEvidence = {
          ...upstream,
          status: "failed",
          failureCategory: "read_only_violation",
          retrySafe: false,
          message: "guard rejected an attempted write",
          nextAction: "repair the adapter, then re-view",
          operations: [],
        };
        await route.fulfill({ response, json: unsafeEvidence });
      },
    );
    await page.route(
      (url) =>
        url.pathname ===
        "/api/operations/storage-management/storage/local-media",
      async (route) => {
        const response = await route.fetch();
        if (unsafeEvidence === null) {
          await route.fulfill({ response });
          return;
        }
        const body = (await response.json()) as {
          storage: { latestCheck: unknown };
        };
        body.storage.latestCheck = unsafeEvidence;
        await route.fulfill({ response, json: body });
      },
    );

    await viewRow(page, "本地媒体").click();
    const first = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await expect(first.getByText("暂未收到读取结果")).toBeVisible();
    expect(checks).toHaveLength(1);
    await first.getByRole("button", { name: /关闭存储详情/ }).click();
    await expect(first).toHaveCount(0);

    // The view's own read-only reconciliation states the conclusion while
    // the resend limit stays in force for this exact Active.
    await viewRow(page, "本地媒体").click();
    const second = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await expect(second.getByText("存储读取检查未完成")).toBeVisible();
    expect(checks).toHaveLength(1);
    await second.getByRole("button", { name: /关闭存储详情/ }).click();
    await expect(second).toHaveCount(0);

    // A real reload of this same tab: the retained restriction survives, so
    // the same account, Storage and Active send zero additional POSTs —
    // reopening keeps stating the same conclusion.
    await reloadStorageManagement(page);
    await viewRow(page, "本地媒体").click();
    const reloaded = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await expect(reloaded.getByText("存储读取检查未完成")).toBeVisible();
    await page.waitForTimeout(600);
    expect(checks).toHaveLength(1);
    await reloaded.getByRole("button", { name: /关闭存储详情/ }).click();
    await expect(reloaded).toHaveCount(0);
    await viewRow(page, "本地媒体").click();
    const again = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await expect(again.getByText("存储读取检查未完成")).toBeVisible();
    await page.waitForTimeout(600);
    expect(checks).toHaveLength(1);
    await again.getByRole("button", { name: /关闭存储详情/ }).click();
    await expect(again).toHaveCount(0);

    // Entering a different Active lifts the limit: the next view binds its
    // one check to the successor version.
    await page.request.post("/__test__/advance-storage-active");
    await reloadStorageManagement(page);
    await viewRow(page, "本地媒体").click();
    await expect.poll(() => checks.length).toBe(2);
    expect(JSON.parse(checks[1] ?? "{}")).toMatchObject({
      expectedVersion: 3,
    });
  });

  test("a reopened view receives the authoritative read-back of its shared check", async ({
    page,
  }) => {
    let posts = 0;
    let detailReads = 0;
    let accepted: () => void = () => {};
    const acceptedPromise = new Promise<void>((resolve) => {
      accepted = resolve;
    });
    let release: () => void = () => {};
    const releasePromise = new Promise<void>((resolve) => {
      release = resolve;
    });
    let releaseDetail = () => {};
    const pendingReadback = new Promise<void>((resolve) => {
      releaseDetail = resolve;
    });
    await resetStorage(page);
    await page.setViewportSize({ width: 390, height: 520 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await connect(page);
    await openStorageManagement(page);
    await page.route(
      (url) =>
        url.pathname ===
        "/api/operations/storage-management/storage/local-media/check",
      async (route) => {
        posts += 1;
        accepted();
        await releasePromise;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.fulfill({ response });
      },
    );
    await page.route(
      (url) =>
        url.pathname ===
        "/api/operations/storage-management/storage/local-media",
      async (route) => {
        detailReads += 1;
        if (detailReads === 3) await pendingReadback;
        await route.continue();
      },
    );

    await viewRow(page, "本地媒体").click();
    const first = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await expect(first.getByText("暂无适配器能力声明")).toBeVisible();
    await acceptedPromise;
    await first.getByRole("button", { name: /关闭存储详情/ }).click();
    await expect(first).toHaveCount(0);

    // The reopened card reuses the one in-flight check and still shows its
    // own pre-check read of the authoritative detail.
    await viewRow(page, "本地媒体").click();
    const second = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await expect(second.getByText("暂无适配器能力声明")).toBeVisible();
    const snapshot = () =>
      second.evaluate((dialog) =>
        [dialog, ...dialog.querySelectorAll(".mf-storage-detail-section")].map(
          (element) => {
            const { x, y, width, height } = element.getBoundingClientRect();
            return { x, y, width, height };
          },
        ),
      );
    const checking = await snapshot();
    const progress = second.getByText(/正在读取存储|正在检查连接|正在核对/);
    try {
      await expect(progress).toHaveCount(0);
      release();
      await expect.poll(() => detailReads).toBe(3);
      await expect(progress).toHaveCount(0);
      expect(await snapshot()).toEqual(checking);
    } finally {
      release();
      releaseDetail();
    }

    // The read-back of that single check reaches the card that is open now:
    // the declared capabilities appear without a second POST.
    await expect(second.getByText("移动", { exact: true })).toBeVisible();
    await expect(second.getByText("暂无适配器能力声明")).toHaveCount(0);
    await expect(progress).toHaveCount(0);
    expect(posts).toBe(1);
    expect(detailReads).toBe(3);
  });

  test("a check read-back that finds the Storage removed warns and rereads the inventory", async ({
    page,
    context,
  }) => {
    const checks: string[] = [];
    let inventoryReads = 0;
    let accepted: () => void = () => {};
    const acceptedPromise = new Promise<void>((resolve) => {
      accepted = resolve;
    });
    let release: () => void = () => {};
    const releasePromise = new Promise<void>((resolve) => {
      release = resolve;
    });
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        request.method() === "POST" &&
        url.pathname.endsWith("/storage/openlist-media/check")
      ) {
        checks.push(url.pathname);
      }
      if (
        request.method() === "GET" &&
        url.pathname === "/api/operations/storage-management/inventory"
      ) {
        inventoryReads += 1;
      }
    });
    await page.route(
      (url) =>
        url.pathname ===
        "/api/operations/storage-management/storage/openlist-media/check",
      async (route) => {
        // The check completes against the object that still exists here.
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        accepted();
        await releasePromise;
        await route.fulfill({ response });
      },
    );

    await viewRow(page, "OpenList 媒体").click();
    const card = page.getByRole("dialog", { name: "存储详情 OpenList 媒体" });
    await expect(card.getByText("基本信息")).toBeVisible();
    await acceptedPromise;

    // A second tab removes the unreferenced Storage through the real row
    // menu while this check is in flight.
    const second = await context.newPage();
    await second.goto("/");
    await submitSignIn(second, accountForToken(VIEWER_TOKEN));
    await openStorageManagement(second);
    await second.getByLabel("更多操作 OpenList 媒体").click();
    await second.getByRole("menuitem", { name: "移除配置" }).click();
    const remove = second.getByRole("alertdialog", {
      name: "移除存储配置 OpenList 媒体",
    });
    await expect(
      remove.getByRole("button", { name: "确认移除" }),
    ).toBeEnabled();
    await remove.getByRole("button", { name: "确认移除" }).click();
    await expect(viewRow(second, "OpenList 媒体")).toHaveCount(0);
    expect(
      (
        await second.request.get(
          "/api/operations/storage-management/storage/openlist-media",
        )
      ).status(),
    ).toBe(404);
    await second.close();

    const inventoryBeforeReadback = inventoryReads;
    const readback = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          "/api/operations/storage-management/storage/openlist-media" &&
        response.request().method() === "GET",
    );
    release();
    expect((await readback).status()).toBe(404);

    // The open card states the exact not-found and the original filtered
    // inventory rereads, so closing cannot reselect the removed row.
    await expect(card.getByRole("alert")).toContainText("存储已不在当前配置中");
    await expect
      .poll(() => inventoryReads)
      .toBeGreaterThan(inventoryBeforeReadback);
    await expect(viewRow(page, "OpenList 媒体")).toHaveCount(0);
    await card.getByRole("button", { name: /关闭存储详情/ }).click();
    await expect(card).toHaveCount(0);
    await expect(viewRow(page, "OpenList 媒体")).toHaveCount(0);
    expect(checks).toHaveLength(1);
  });

  test("the view card sizes to its content while shared detail cards keep the Base width", async ({
    page,
  }) => {
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    await viewRow(page, "本地媒体").click();
    const drawer = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await expect(drawer.getByText("基本信息")).toBeVisible();
    await expect
      .poll(() =>
        drawer.evaluate((element) =>
          Math.round(element.getBoundingClientRect().width),
        ),
      )
      .toBe(780);
    // Content-adaptive height: a short shell never keeps the fixed 88dvh
    // (792px at this viewport) blank body.
    const shortHeight = await drawer.evaluate((element) =>
      Math.round(element.getBoundingClientRect().height),
    );
    expect(shortHeight).toBeLessThan(792);
    await expect(
      drawer.getByRole("button", { name: /关闭存储详情/ }),
    ).toBeVisible();
    await drawer.getByRole("button", { name: /关闭存储详情/ }).click();
    await expect(drawer).toHaveCount(0);

    // Copy reuses the full Storage form geometry rather than the retired
    // two-field detail card.
    await page.getByLabel("更多操作 本地媒体").click();
    await page.getByRole("menuitem", { name: "复制" }).click();
    const copy = page.getByRole("dialog", { name: "复制存储" });
    await expect(copy.getByLabel("存储 ID *")).toHaveValue("local-media-copy");
    await expect
      .poll(() =>
        copy.evaluate((element) =>
          Math.round(element.getBoundingClientRect().width),
        ),
      )
      .toBe(780);
    await copy.getByRole("button", { name: /关闭复制存储/ }).click();
    await expect(copy).toHaveCount(0);
  });

  test("the view card caps at the viewport and scrolls its body in a short window", async ({
    page,
  }) => {
    const longName = "本地媒体与长期归档存储名称用于验证矮窗换行";
    await resetStorage(page);
    await page.setViewportSize({ width: 1440, height: 560 });
    await connect(page);
    await openStorageManagement(page);
    await page.route(
      /\/api\/operations\/storage-management\/storage\/local-media$/,
      async (route) => {
        const response = await route.fetch();
        const payload = (await response.json()) as {
          storage: {
            name: string;
            references: {
              total: number;
              resourceLibraries: number;
              mediaLibraries: number;
            };
          };
          references: {
            total: number;
            truncated: boolean;
            resourceLibraries: unknown[];
            mediaLibraries: unknown[];
          };
        };
        payload.storage.name = longName;
        payload.storage.references.total = 12;
        payload.storage.references.resourceLibraries = 0;
        payload.storage.references.mediaLibraries = 12;
        payload.references.total = 12;
        payload.references.truncated = false;
        payload.references.resourceLibraries = [];
        payload.references.mediaLibraries = Array.from(
          { length: 12 },
          (_value, index) => ({
            id: `ml-${index}`,
            name: `长媒体库名称条目 ${index}`,
            enabled: index % 2 === 0,
            path: `library/collection/entry_${index}`,
          }),
        );
        await route.fulfill({ response, json: payload });
      },
    );

    await viewRow(page, "本地媒体").click();
    const detail = page.getByRole("dialog", {
      name: `存储详情 ${longName}`,
    });
    await expect(detail.getByText("基本信息")).toBeVisible();
    // With this overflowing body, the unified reference cap is exactly
    // 100dvh - 36px once the entrance animation finishes.
    await expect
      .poll(async () => Math.round((await detail.boundingBox())?.height ?? 0))
      .toBe(560 - 36);
    const body = detail.getByRole("region", { name: "存储详情正文" });
    await expect
      .poll(() =>
        body.evaluate((element) => element.scrollHeight > element.clientHeight),
      )
      .toBe(true);
    await body.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect
      .poll(() => body.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    const close = detail.getByRole("button", { name: /关闭存储详情/ });
    await expect(close).toBeVisible();
    const closeBox = await close.boundingBox();
    expect((closeBox?.y ?? 9999) + (closeBox?.height ?? 0)).toBeLessThanOrEqual(
      560,
    );
    await close.click();
    await expect(detail).toHaveCount(0);
    await expect(viewRow(page, "本地媒体")).toBeFocused();
  });

  test("each view sends one exact Active check while disabled storage stays read-only", async ({
    page,
  }) => {
    const checks: { path: string; body: unknown }[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        request.method() === "POST" &&
        url.pathname.includes("/api/operations/storage-management/storage/")
      ) {
        checks.push({ path: url.pathname, body: request.postDataJSON() });
      }
    });
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);
    expect(checks).toEqual([]);

    await viewRow(page, "本地媒体").click();
    const drawer = page.getByRole("dialog", {
      name: "存储详情 本地媒体",
    });
    await expect(drawer.getByText("移动", { exact: true })).toBeVisible();
    await expect.poll(() => checks.length).toBe(1);
    expect(checks[0]?.path).toBe(
      "/api/operations/storage-management/storage/local-media/check",
    );
    expect(checks[0]?.body).toEqual({
      expectedRevisionId: "storage-active-rev-e2e-001",
      expectedVersion: 2,
    });
    await expect(drawer.getByText(/连接\/读取检查结果/)).toHaveCount(0);

    await drawer.getByRole("button", { name: /关闭存储详情/ }).click();
    await expect(drawer).toHaveCount(0);
    await viewRow(page, "R2 归档").click();
    const disabledDrawer = page.getByRole("dialog", {
      name: "存储详情 R2 归档",
    });
    await expect(disabledDrawer.getByText("凭据引用")).toBeVisible();
    await expect(
      disabledDrawer.getByText("缺失", { exact: true }),
    ).toBeVisible();
    expect(checks).toHaveLength(1);
  });

  test("read check failure is actionable and secret-free", async ({ page }) => {
    await resetStorage(page, "?failCheck=1");
    await page.setViewportSize({ width: 390, height: 520 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await connect(page);
    await openStorageManagement(page);

    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      /\/api\/operations\/storage-management\/storage\/nas-media\/check$/,
      async (route) => {
        await pending;
        await route.continue();
      },
    );
    await viewRow(page, "NAS 媒体").click();
    const drawer = page.getByRole("dialog", {
      name: "存储详情 NAS 媒体",
    });
    const facts = drawer.getByRole("region", { name: "存储详情正文" });
    const before = await facts.boundingBox();
    release();
    const problem = drawer.getByRole("alert", { name: "存储详情问题" });
    await expect(
      problem.getByText("无法读取存储根目录", { exact: true }),
    ).toBeVisible();
    await expect(problem.getByText(/请核对根路径和读取权限/)).toBeVisible();
    expect(await facts.boundingBox()).toEqual(before);
    await expect(facts.getByRole("alert")).toHaveCount(0);
    // Failure copy is secret-free: no credential material or raw payload.
    await expect(drawer.getByText(/MF_NAS_PASSWORD=(.*)/)).toHaveCount(0);
    await expect(drawer.getByText(/Bearer /)).toHaveCount(0);
  });

  test("lost check response is reconciled by detail reads without another POST", async ({
    page,
  }) => {
    const checks: string[] = [];
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);
    await page.route(
      /\/api\/operations\/storage-management\/storage\/local-media\/check$/,
      async (route) => {
        checks.push(route.request().postData() ?? "");
        await route.fetch();
        await route.abort("connectionreset");
      },
    );

    await viewRow(page, "本地媒体").click();
    const first = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await expect(first.getByText("暂未收到读取结果")).toBeVisible();
    expect(checks).toHaveLength(1);
    await first.getByRole("button", { name: "关闭存储详情" }).click();
    await expect(first).toHaveCount(0);

    await viewRow(page, "本地媒体").click();
    const reconciled = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await expect(reconciled.getByText("基本信息")).toBeVisible();
    await expect(reconciled.getByText("暂未收到读取结果")).toHaveCount(0);
    expect(checks).toHaveLength(1);
  });

  test("Active conflict rereads the list and the next view uses the successor", async ({
    page,
  }) => {
    const versions: number[] = [];
    let advanced = false;
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);
    await page.route(
      /\/api\/operations\/storage-management\/storage\/local-media\/check$/,
      async (route) => {
        versions.push(route.request().postDataJSON().expectedVersion);
        if (!advanced) {
          advanced = true;
          await page.request.post("/__test__/advance-storage-active");
        }
        await route.continue();
      },
    );

    await viewRow(page, "本地媒体").click();
    const stale = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await expect(stale.getByText("存储配置已更新")).toBeVisible();
    await expect.poll(() => versions.length).toBe(1);
    await stale.getByRole("button", { name: "关闭存储详情" }).click();
    await expect(stale).toHaveCount(0);

    await viewRow(page, "本地媒体").click();
    const current = page.getByRole("dialog", { name: "存储详情 本地媒体" });
    await expect(current.getByText("存储配置已更新")).toHaveCount(0);
    await expect.poll(() => versions.length).toBe(2);
    expect(versions).toEqual([2, 3]);
  });

  test("[Task64.2] duplicate Copy keeps input and verifies the current source on conflict", async ({
    page,
  }) => {
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);
    const row = page.getByRole("row").filter({ hasText: "本地媒体" });
    await row.getByLabel(/更多操作/).click();
    await row.getByRole("menuitem", { name: "复制" }).click();
    const copy = page.getByRole("dialog", { name: "复制存储" });
    await fillCopy(copy, "local-media", "Retained Stale Copy");
    await copy.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      copy
        .getByRole("alert", { name: "保存结果" })
        .getByText("此标识符已存在，请换一个。"),
    ).toBeVisible();
    await copy.getByRole("button", { name: /基本信息/ }).click();
    await fillCopy(copy, "retained-copy-recheck", "Retained Stale Copy");

    const advanced = await page.evaluate(async () => {
      const authority = await fetch("/api/storages").then((response) =>
        response.json(),
      );
      const response = await fetch("/api/storages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storageId: "other-writer",
          name: "Other Writer",
          type: "local",
          rootPath: "/media/other-writer",
          enabled: true,
          readOnly: false,
          options: {},
          expectedRevisionId: authority.active.revisionId,
          expectedVersion: authority.active.revisionSequence,
          expectedDigest: authority.active.digest,
        }),
      });
      return response.status;
    });
    expect(advanced).toBe(200);
    await copy.getByRole("button", { name: "保存", exact: true }).click();
    await expect(copy.getByText(/复制源或当前 Active 已变化/)).toBeVisible();
    await expect(
      copy.getByRole("button", { name: "保存", exact: true }),
    ).toBeDisabled();

    const writes: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (
        path.startsWith("/api/") &&
        !["GET", "HEAD"].includes(request.method())
      ) {
        writes.push(`${request.method()} ${path}`);
      }
    });
    const sourceRead = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === "/api/storages/local-media/edit",
    );
    await copy.getByRole("button", { name: "重新读取" }).click();
    expect((await sourceRead).status()).toBe(200);
    await expect(
      copy.getByRole("button", { name: "保存", exact: true }),
    ).toBeEnabled();
    await expect(copy.getByText(/复制源或当前 Active 已变化/)).toHaveCount(0);
    await expect(
      copy.getByText("Retained Stale Copy", { exact: true }),
    ).toBeVisible();
    await expect(copy.getByText("retained-copy-recheck")).toBeVisible();
    expect(writes).toEqual([]);
  });

  test("Copy, Disable and Remove complete from the real More menu with short success messages", async ({
    page,
  }) => {
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);

    const smbRow = page.getByRole("row").filter({ hasText: "NAS 媒体" });
    await smbRow.getByLabel(/更多操作/).click();
    await smbRow.getByRole("menuitem", { name: "复制" }).click();
    const copy = page.getByRole("dialog", { name: "复制存储" });
    await fillCopy(copy, "nas-disabled-copy", "NAS 停用副本");
    await copy.getByRole("button", { name: "保存", exact: true }).click();
    const copyToast = page.getByText("已复制存储「NAS 停用副本」。");
    await expect(copyToast).toBeVisible();
    await page.setViewportSize({ width: 320, height: 700 });
    await expectWithinViewport(page, copyToast);

    const writes: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" || request.method() === "DELETE") {
        if (new URL(request.url()).pathname.startsWith("/api/storages/")) {
          writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
        }
      }
    });
    const openListRow = page
      .getByRole("row")
      .filter({ hasText: "OpenList 媒体" });
    await openListRow.getByLabel(/更多操作/).click();
    await openListRow.getByRole("menuitem", { name: "停用" }).click();
    const disable = page.getByRole("dialog", {
      name: "停用存储 OpenList 媒体",
    });
    await expect(
      disable.getByRole("button", { name: "确认停用" }),
    ).toBeEnabled();
    expect(writes).toEqual([]);
    await disable.getByRole("button", { name: "确认停用" }).click();
    const disableToast = page.getByText("已停用「OpenList 媒体」。");
    await expect(disableToast).toBeVisible();
    await expectWithinViewport(page, disableToast);

    await openListRow.getByLabel(/更多操作/).click();
    await openListRow.getByRole("menuitem", { name: "移除配置" }).click();
    const remove = page.getByRole("alertdialog", {
      name: "移除存储配置 OpenList 媒体",
    });
    await expect(
      remove.getByRole("button", { name: "确认移除" }),
    ).toBeEnabled();
    expect(writes).toEqual(["POST /api/storages/openlist-media/disable"]);
    await remove.getByRole("button", { name: "确认移除" }).click();
    const removeToast = page.getByText("已移除「OpenList 媒体」的配置。");
    await expect(removeToast).toBeVisible();
    await expectWithinViewport(page, removeToast);
    expect(writes).toEqual([
      "POST /api/storages/openlist-media/disable",
      "DELETE /api/storages/openlist-media",
    ]);
  });

  test("[Task64.3] Enable, Disable and Remove confirmation cards stay compact and centered", async ({
    page,
  }) => {
    await resetStorage(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await connect(page);
    await openStorageManagement(page);

    const decisions = [
      {
        row: "R2 归档",
        menuItem: "启用",
        card: "启用存储 R2 归档",
        role: "dialog" as const,
      },
      {
        row: "OpenList 媒体",
        menuItem: "停用",
        card: "停用存储 OpenList 媒体",
        role: "dialog" as const,
      },
      {
        row: "R2 归档",
        menuItem: "移除配置",
        card: "移除存储配置 R2 归档",
        role: "alertdialog" as const,
      },
    ];

    for (const decision of decisions) {
      const row = page.getByRole("row").filter({ hasText: decision.row });
      await row.getByLabel(`更多操作 ${decision.row}`).click();
      await row.getByRole("menuitem", { name: decision.menuItem }).click();
      const card = page.getByRole(decision.role, { name: decision.card });
      await expect(card).toBeVisible();
      await expect(card.getByRole("button", { name: "取消" })).toBeEnabled();
      await card.evaluate(async (element) => {
        await Promise.all(
          element
            .getAnimations()
            .map((animation) => animation.finished.catch(() => undefined)),
        );
      });

      const geometry = await card.evaluate((element) => {
        const body = element.querySelector<HTMLElement>(
          '[role="region"][aria-label="存储操作确认正文"]',
        );
        const box = element.getBoundingClientRect();
        return {
          width: box.width,
          height: box.height,
          centerDelta: Math.abs(
            box.top + box.height / 2 - window.innerHeight / 2,
          ),
          hasScrollingBody:
            body instanceof HTMLElement &&
            body.classList.contains("mf-modal-body-scroll"),
        };
      });
      expect(geometry.width).toBeLessThanOrEqual(522);
      expect(geometry.height).toBeLessThan(620);
      expect(geometry.centerDelta).toBeLessThanOrEqual(2);
      expect(geometry.hasScrollingBody).toBe(true);

      await card.getByRole("button", { name: "取消" }).click();
      await expect(card).toHaveCount(0);
    }
  });

  for (const scenario of [
    { scheme: "light", width: 1440, height: 900 },
    { scheme: "dark", width: 390, height: 520 },
  ] as const) {
    test(`[Task64.3] lifecycle feedback keeps confirmation and inventory steady at ${scenario.width}px (${scenario.scheme})`, async ({
      page,
    }) => {
      await resetStorage(page);
      await page.setViewportSize(scenario);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await selectStoredScheme(page, scenario.scheme);
      await connect(page);
      await openStorageManagement(page);

      const row = page.getByRole("row").filter({ hasText: "OpenList 媒体" });
      const more = row.getByLabel("更多操作 OpenList 媒体");
      const detailPath =
        /\/api\/operations\/storage-management\/storage\/openlist-media$/;
      const listPath = /\/api\/operations\/storage-management\/inventory.*$/;
      const decisions = [
        {
          menu: "停用",
          title: "停用存储",
          label: "确认停用",
          role: "dialog",
          command: /\/api\/storages\/openlist-media\/disable$/,
          method: "POST",
          before: "已启用",
          after: "已停用",
          toast: "已停用「OpenList 媒体」。",
        },
        {
          menu: "启用",
          title: "启用存储",
          label: "确认启用",
          role: "dialog",
          command: /\/api\/storages\/openlist-media\/enable$/,
          method: "POST",
          before: "已停用",
          after: "已启用",
          toast: "已启用「OpenList 媒体」。",
        },
        {
          menu: "移除配置",
          title: "移除存储配置",
          label: "确认移除",
          role: "alertdialog",
          command: /\/api\/storages\/openlist-media$/,
          method: "DELETE",
          before: "已启用",
          after: null,
          toast: "已移除「OpenList 媒体」的配置。",
        },
      ] as const;

      const holdResponse = () => {
        let release = () => {};
        const promise = new Promise<void>((resolve) => {
          release = resolve;
        });
        return { promise, release };
      };

      for (const decision of decisions) {
        const card = page.getByRole(decision.role, {
          name: `${decision.title} OpenList 媒体`,
        });
        const confirm = card.locator(".mf-storage-lifecycle-confirm");
        const pendingLabel = decision.label.replace("确认", "正在");
        const snapshot = () =>
          card.evaluate((element) => {
            const sample = (node: Element) => {
              const rect = node.getBoundingClientRect();
              const style = getComputedStyle(node);
              return {
                box: [rect.x, rect.y, rect.width, rect.height],
                text: node.textContent,
                color: style.color,
                background: style.backgroundColor,
                border: style.borderColor,
                opacity: style.opacity,
              };
            };
            return [
              sample(element),
              ...Array.from(
                element.querySelectorAll(
                  ".mf-modal-body, .mf-modal-footer, button",
                ),
                sample,
              ),
            ];
          });
        const detail = holdResponse();
        const write = holdResponse();
        const readback = holdResponse();
        const silentRefresh = holdResponse();
        let readingDetail = false;
        let writes = 0;
        let readingList = false;
        let listReads = 0;
        let failRead = decision.menu === "停用";
        await page.route(detailPath, async (route) => {
          readingDetail = true;
          await detail.promise;
          await route.continue();
        });
        await page.route(decision.command, async (route) => {
          expect(route.request().method()).toBe(decision.method);
          writes += 1;
          await write.promise;
          await route.continue();
        });
        await page.route(listPath, async (route) => {
          readingList = true;
          await readback.promise;
          listReads += 1;
          if (failRead) {
            failRead = false;
            await route.fulfill({
              status: 503,
              json: { error: { code: "service_unavailable" } },
            });
            return;
          }
          if (decision.menu === "停用" && listReads === 2) {
            await silentRefresh.promise;
          }
          await route.continue();
        });
        try {
          await more.click();
          const entry = row.getByRole("menuitem", { name: decision.menu });
          await entry.press("Enter");
          await expect.poll(() => readingDetail).toBe(true);
          await expect(card).toHaveCount(0);
          await expect(more).toHaveText("更多");
          await expect(more).not.toHaveAttribute("aria-disabled");
          await expect(page.locator(".mf-modal-layer")).toHaveCount(0);
          expect(writes).toBe(0);
          detail.release();

          await expect(confirm).toBeEnabled();
          await expect(confirm).toHaveAccessibleName(decision.label);
          await expect(card.getByText("当前位置")).toBeVisible();
          await confirm.focus();
          const ready = await snapshot();
          await page.keyboard.press("Enter");
          await expect.poll(() => writes).toBe(1);
          await expect(confirm).toBeDisabled();
          await expect(
            card.getByRole("button", { name: "取消" }),
          ).toBeDisabled();
          await expect(confirm).not.toHaveAttribute("aria-busy");
          expect(await snapshot()).toEqual(ready);
          await expect(confirm).toHaveAccessibleName(pendingLabel);
          await expect(confirm).toHaveAttribute("aria-busy", "true");
          expect(await snapshot()).toEqual(ready);
          await expect(more).toHaveText("更多");
          await expect(more).not.toHaveAttribute("aria-disabled");
          await page.keyboard.press("Enter");
          await page.keyboard.press("Escape");
          await expect(card).toBeVisible();
          write.release();

          const toast = page.getByText(decision.toast, { exact: true });
          await expect(card).toHaveCount(0);
          if (decision.after !== null) await expect(more).toBeFocused();
          await expect.poll(() => readingList).toBe(true);
          await expect(
            row.getByText(decision.before, { exact: true }),
          ).toBeVisible();
          readback.release();
          if (decision.menu === "停用") {
            // The exit still announces the confirmed write; the failed list
            // read replaces the table with the in-page failure and its
            // list-only retry, even while the silent refresh is still held.
            await expect(toast).toBeVisible();
            await expectWithinViewport(page, toast);
            await expect(
              page.getByText("清单读取失败", { exact: true }),
            ).toBeVisible();
            await expect(row).toHaveCount(0);
            await expect(
              page.getByRole("button", { name: "重新读取" }),
            ).toBeVisible();
            await expect(page.getByText("读取清单失败")).toHaveCount(0);
            await expect(page.getByText("读取清单超时")).toHaveCount(0);
            // One silent refresh recovers the real row for the next decision
            // and adds no second notice.
            silentRefresh.release();
            await expect(
              row.getByText(decision.after, { exact: true }),
            ).toBeVisible();
            await expect(page.getByText("暂时无法读取存储清单。")).toHaveCount(
              0,
            );
            await expect(page.getByText("读取清单失败")).toHaveCount(0);
          } else {
            await expect(toast).toBeVisible();
            await expectWithinViewport(page, toast);
          }
          if (decision.after === null) {
            await expect(row).toHaveCount(0);
          } else {
            await expect(
              row.getByText(decision.after, { exact: true }),
            ).toBeVisible();
          }
          expect(writes).toBe(1);
        } finally {
          detail.release();
          write.release();
          readback.release();
          silentRefresh.release();
          await page.unroute(detailPath);
          await page.unroute(decision.command);
          await page.unroute(listPath);
        }
      }
    });
  }

  test("[Task64.3] removal stays steady until eight seconds and shows only the timeout notice after exit", async ({
    page,
  }) => {
    await resetStorage(page);
    await page.setViewportSize({ width: 390, height: 520 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await connect(page);
    await openStorageManagement(page);
    const row = page.getByRole("row").filter({ hasText: "OpenList 媒体" });
    const neighbor = page.getByRole("row").filter({ hasText: "OpenList 根" });
    const more = row.getByLabel("更多操作 OpenList 媒体");
    await more.click();
    await row.getByRole("menuitem", { name: "移除配置" }).click();
    const remove = page.getByRole("alertdialog", {
      name: "移除存储配置 OpenList 媒体",
    });
    const confirm = remove.getByRole("button", { name: "确认移除" });
    await expect(confirm).toBeEnabled();
    const columns = page.getByRole("columnheader");
    const headers = await columns.allTextContents();
    const neighborTop = (await neighbor.boundingBox())!.y;
    const warning = page.getByText("操作超时，请以实际页面为准");
    const paused = await page.addStyleTag({
      content:
        ".mf-modal-layer-exiting > .mf-modal-backdrop { animation-play-state: paused; }",
    });
    let writes = 0;
    let finishWrite = () => {};
    const heldWrite = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    await page.route("**/api/storages/openlist-media", async (route) => {
      writes += 1;
      await heldWrite;
      await route.abort("connectionreset");
    });

    await page.clock.install();
    // Advance off real time so the deadline is measured from the actual click.
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    try {
      await confirm.click({ force: true });
      await expect.poll(() => writes).toBe(1);
      await page.clock.runFor(499);
      await expect(confirm).toBeVisible();
      await expect(confirm).not.toHaveAttribute("aria-busy");
      await page.clock.runFor(1);
      await expect(
        remove.getByRole("button", { name: "正在移除" }),
      ).toHaveAttribute("aria-busy", "true");
      await page.clock.runFor(7_499);
      await expect(remove).toBeVisible();
      await expect(remove.getByRole("alert")).toHaveCount(0);
      await expect(warning).toHaveCount(0);
      await expect(page.locator(".mf-modal-layer-exiting")).toHaveCount(0);
      await page.clock.runFor(1);
      await expect(page.locator(".mf-modal-layer-exiting")).toHaveCount(1);
      await expect(warning).toHaveCount(0);
      expect((await neighbor.boundingBox())!.y).toBe(neighborTop);
    } finally {
      finishWrite();
      await paused.evaluate((style) => (style as HTMLStyleElement).remove());
      await page.clock.resume();
    }

    await expect(remove).toHaveCount(0);
    await expect(warning).toBeVisible();
    await expectWithinViewport(page, warning);
    await expect(more).toBeFocused();
    await expect(row.getByText("已启用", { exact: true })).toBeVisible();
    expect(await columns.allTextContents()).toEqual(headers);
    expect((await neighbor.boundingBox())!.y).toBe(neighborTop);
    await expect(page.getByText("移除待确认")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "核对移除结果" }),
    ).toHaveCount(0);
    await expect(page.getByText(/^已核对：/)).toHaveCount(0);
    expect(writes).toBe(1);
  });

  test("[Task64.3] lifecycle feedback reveals the disabled status after the card has faded", async ({
    page,
  }) => {
    await resetStorage(page);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await connect(page);
    await openStorageManagement(page);
    const row = page.locator(".mf-storage-table tr").filter({
      hasText: "OpenList 媒体",
    });
    await row.getByLabel("更多操作 OpenList 媒体").click();
    await row.getByRole("menuitem", { name: "停用" }).click();
    const card = page.getByRole("dialog", { name: "停用存储 OpenList 媒体" });
    const paused = await page.addStyleTag({
      content:
        ".mf-modal-layer-exiting > .mf-modal-backdrop { animation-play-state: paused; }",
    });
    const writes: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "POST" && path.startsWith("/api/storages/")) {
        writes.push(path);
      }
    });
    const readback = page.waitForResponse(
      /\/api\/operations\/storage-management\/inventory.*$/,
    );
    await card.getByRole("button", { name: "确认停用" }).click();
    expect((await readback).ok()).toBe(true);
    await expect(page.getByText("已停用「OpenList 媒体」。")).toHaveCount(0);
    // Hold the exit past the normal animation length while the list rereads.
    await page.waitForTimeout(250);
    await expect(card).toHaveCount(1);
    await expect(row.getByText("已启用", { exact: true })).toBeVisible();
    await expect(row.getByText("已停用", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/正在更新清单/)).toHaveCount(0);
    await paused.evaluate((style) => (style as HTMLStyleElement).remove());
    await expect(card).toHaveCount(0);
    await expect(page.getByText("已停用「OpenList 媒体」。")).toBeVisible();
    await expect(row.getByText("已停用", { exact: true })).toBeVisible();
    expect(writes).toEqual(["/api/storages/openlist-media/disable"]);
  });

  for (const scenario of [
    { scheme: "light", width: 390 },
    { scheme: "dark", width: 320 },
  ] as const) {
    test(`[Task64.3] lifecycle card wraps a long current location at ${scenario.width}px (${scenario.scheme})`, async ({
      page,
    }, testInfo) => {
      await resetStorage(page);
      await page.setViewportSize({ width: scenario.width, height: 520 });
      await selectStoredScheme(page, scenario.scheme);
      await connect(page);
      await openStorageManagement(page);
      const longPath =
        "/media" +
        (
          "/collection_without_breaks_" + "NESTED_ARCHIVE_NAME_".repeat(8)
        ).repeat(5) +
        "/final";
      await page.route(
        /\/api\/operations\/storage-management\/storage\/openlist-media$/,
        async (route) => {
          const response = await route.fetch();
          const payload = (await response.json()) as {
            storage: { location: { rootPath: string } };
          };
          payload.storage.location.rootPath = longPath;
          await route.fulfill({ response, json: payload });
        },
      );

      const row = page.getByRole("row").filter({ hasText: "OpenList 媒体" });
      await row.getByLabel("更多操作 OpenList 媒体").click();
      await row.getByRole("menuitem", { name: "移除配置" }).click();
      const remove = page.getByRole("alertdialog", {
        name: "移除存储配置 OpenList 媒体",
      });
      await expect(remove).toBeVisible();
      const location = remove.getByText(longPath, { exact: true });
      await expect(location).toBeVisible();
      const geometry = await location.evaluate((element) => {
        const card = element.closest(".mf-modal-card");
        if (!(card instanceof HTMLElement)) return null;
        const value = element.getBoundingClientRect();
        const frame = card.getBoundingClientRect();
        const style = getComputedStyle(element);
        const lineHeight =
          Number.parseFloat(style.lineHeight) ||
          Number.parseFloat(style.fontSize);
        return {
          insideCard:
            value.left >= frame.left - 2 && value.right <= frame.right + 2,
          noOwnOverflow: element.scrollWidth <= element.clientWidth + 1,
          wrapped: value.height > lineHeight * 1.5,
        };
      });
      expect(geometry).toEqual({
        insideCard: true,
        noOwnOverflow: true,
        wrapped: true,
      });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(scenario.width);
      const body = remove.getByRole("region", {
        name: "存储操作确认正文",
      });
      await expect
        .poll(() =>
          body.evaluate(
            (element) => element.scrollHeight > element.clientHeight,
          ),
        )
        .toBe(true);
      await expect(
        remove.getByRole("button", { name: "确认移除" }),
      ).toBeVisible();
      await expect(remove.getByRole("button", { name: "取消" })).toBeVisible();
      await page.screenshot({
        animations: "disabled",
        path: testInfo.outputPath(
          `storage-lifecycle-${scenario.scheme}-${scenario.width}.png`,
        ),
      });
      await remove.getByRole("button", { name: "取消" }).click();
    });
  }

  for (const scenario of [
    { scheme: "light", width: 390 },
    { scheme: "dark", width: 320 },
  ] as const) {
    test(`[Task64.3] blocking lifecycle references wrap at ${scenario.width}px (${scenario.scheme})`, async ({
      page,
    }) => {
      await resetStorage(page);
      await page.setViewportSize({ width: scenario.width, height: 420 });
      await selectStoredScheme(page, scenario.scheme);
      await connect(page);
      await openStorageManagement(page);

      const longReferenceName = "ArchiveLibraryNameWithoutSpaces".repeat(5);
      const longReferenceId =
        "MediaLibraryReferenceWithoutSeparators12345678901234567890";
      const longDisabledReferenceId =
        "MediaLibraryDisabledReferenceWithoutSeparators12345678901234";
      await page.route(
        /\/api\/operations\/storage-management\/storage\/local-media$/,
        async (route) => {
          const response = await route.fetch();
          const payload = (await response.json()) as {
            references: {
              resourceLibraries: Array<{
                id: string;
                name: string;
                enabled: boolean;
                path: string;
              }>;
              mediaLibraries: unknown[];
            };
          };
          payload.references.resourceLibraries = [
            {
              id: longReferenceId,
              name: longReferenceName,
              enabled: true,
              path: "incoming",
            },
          ];
          payload.references.mediaLibraries = [
            {
              id: longDisabledReferenceId,
              name: longReferenceName,
              enabled: false,
              path: "Movies",
            },
          ];
          await route.fulfill({ response, json: payload });
        },
      );

      const row = page.getByRole("row").filter({ hasText: "本地媒体" });
      const openAction = async (menuItem: "停用" | "移除配置") => {
        await row.getByLabel(/更多操作/).click();
        await row.getByRole("menuitem", { name: menuItem }).click();
      };
      const assertBlockedReferences = async (
        card: Locator,
        removing: boolean,
        expectedIds: readonly string[],
      ) => {
        const problem = card.getByRole("alert", { name: "存储操作问题" });
        await expect(
          card.getByRole("heading", { name: "仍有启用的库引用" }),
        ).toBeVisible();
        await expect(
          card.getByText(
            removing
              ? /解除全部引用，包括已停用的库/
              : /改绑到其他已启用的存储/,
          ),
        ).toBeVisible();
        await expect(problem).toHaveCount(0);
        const body = card.getByRole("region", { name: "存储库引用" });
        const references = card.getByRole("listitem");
        await expect(references).toHaveCount(expectedIds.length);
        for (const [index, expectedId] of expectedIds.entries()) {
          const reference = references.nth(index);
          await expect(reference).toContainText(longReferenceName);
          await expect(reference).toContainText(expectedId);
          const geometry = await reference.evaluate((element) => {
            const body = element.closest<HTMLElement>('[role="region"]');
            const value = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            const lineHeight =
              Number.parseFloat(style.lineHeight) ||
              Number.parseFloat(style.fontSize);
            return {
              bodyWidth: body?.clientWidth ?? -1,
              bodyScrollWidth: body?.scrollWidth ?? -1,
              wraps: value.height > lineHeight * 1.5,
            };
          });
          expect(geometry.bodyScrollWidth).toBeLessThanOrEqual(
            geometry.bodyWidth + 1,
          );
          expect(geometry.wraps).toBe(true);
        }
        if (removing) {
          await expect
            .poll(() =>
              body.evaluate(
                (element) => element.scrollHeight > element.clientHeight,
              ),
            )
            .toBe(true);
        }
        await expect(
          card.getByRole("button", {
            name: removing ? "确认移除" : "确认停用",
          }),
        ).toHaveCount(0);
        const cancel = card.getByRole("button", { name: "关闭", exact: true });
        await expect(cancel).toBeEnabled();
        await cancel.click();
        await expect(card).toHaveCount(0);
      };

      await openAction("停用");
      await assertBlockedReferences(
        page.getByRole("alertdialog", { name: "仍有启用的库引用 本地媒体" }),
        false,
        [longReferenceId],
      );

      await openAction("移除配置");
      await assertBlockedReferences(
        page.getByRole("alertdialog", {
          name: "仍有启用的库引用 本地媒体",
        }),
        true,
        [longReferenceId, longDisabledReferenceId],
      );
    });
  }

  test("setup state without an Active configuration shows the real unavailable state", async ({
    page,
  }) => {
    await resetStorage(page, "?noActive=1");
    await connect(page);
    await openStorageManagement(page);

    await expect(page.getByText("存储配置暂不可用")).toBeVisible();
    await expect(page.getByText(/没有可显示的存储清单/)).toBeVisible();
    // No fabricated table or rows appear behind the setup state.
    await expect(page.getByRole("table")).toHaveCount(0);
    // An explicit refresh is offered.
    await expect(page.getByRole("button", { name: "刷新" })).toBeEnabled();
    // The existing configuration troubleshooting entry uses one fixed
    // same-origin route with an allowlisted return target.
    await expect(
      page.getByRole("link", { name: "打开配置页面排查" }),
    ).toHaveAttribute("href", "/configuration?returnTo=storage");
  });

  test("[Task63.1] Storage and Settings read the empty startup Active without writes", async ({
    page,
  }) => {
    await resetStorage(page);
    await page.request.post("/__test__/reset-rules?startup=1");
    await connect(page);
    await openStorageManagement(page);
    const empty = page.getByText("当前 Active 配置中没有存储对象。");
    await expect(empty).toBeVisible();

    const writes: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/") && request.method() !== "GET") {
        writes.push(`${request.method()} ${path}`);
      }
    });
    await page.getByRole("link", { name: "Configuration" }).click();
    await page.getByRole("button", { name: "配置工具" }).click();
    await expect(page.getByRole("region", { name: "导入配置" })).toBeVisible();
    await expect(page.getByLabel("配置状态摘要")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "初始化为空配置" }),
    ).toHaveCount(0);
    await openStorageManagement(page);
    await expect(empty).toBeVisible();
    await expect(page.getByText("存储配置暂不可用")).toHaveCount(0);
    expect(writes).toEqual([]);
  });

  test("configuration troubleshooting navigation and return start no configuration or media work", async ({
    page,
  }) => {
    const mutations: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (
        ["POST", "PUT", "DELETE", "PATCH"].includes(request.method()) &&
        !path.startsWith("/api/auth/")
      ) {
        mutations.push(`${request.method()} ${path}`);
      }
    });
    await resetStorage(page, "?noActive=1");
    await connect(page);
    await openStorageManagement(page);

    await page.getByRole("link", { name: "打开配置页面排查" }).click();
    await expect(page).toHaveURL(/\/configuration\?returnTo=storage$/);
    await page.getByRole("link", { name: "返回上一页" }).click();
    await expect(page).toHaveURL(/\/storage$/);
    // Reading the recovery state and navigating to it issues no configuration
    // command, so it can never create a duplicate Draft, repeat a Save,
    // activate, or start a scan, Task or Storage write.
    expect(mutations).toEqual([]);
  });

  test("bounded-page Copy review resolves the source by exact ID", async ({
    page,
  }) => {
    await resetStorage(page, "?overLimit=1");
    await connect(page);
    await openStorageManagement(page);
    // Reaching the bottom appends the beyond-page SMB source; no keyword or
    // type request is involved in the bounded-page Copy journey.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const row = page.getByRole("row").filter({ hasText: "NAS 后续页" });
    await expect(row).toBeVisible();
    await row.getByLabel(/更多操作/).click();
    await row.getByRole("menuitem", { name: "复制" }).click();
    const copy = page.getByRole("dialog", { name: "复制存储" });
    await fillCopy(copy, "bounded-copy", "Bounded Copy");
    await page.evaluate(async () => {
      await fetch("/__test__/advance-storage-active", { method: "POST" });
    });
    await copy.getByRole("button", { name: "保存", exact: true }).click();
    await expect(copy.getByText(/复制源或当前 Active 已变化/)).toBeVisible();
    await copy.getByRole("button", { name: "重新读取" }).click();
    await expect(
      copy.getByRole("button", { name: "保存", exact: true }),
    ).toBeEnabled();
    await expect(copy.getByText("bounded-copy")).toBeVisible();
  });

  test("read-only principal can inspect details without a check request", async ({
    page,
  }) => {
    const checks: string[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().includes("/api/operations/storage-management/storage/")
      ) {
        checks.push(new URL(request.url()).pathname);
      }
    });
    await resetStorage(page);
    await connect(page, READ_ONLY_TOKEN);
    await openStorageManagement(page);

    // Inventory is visible to the read-only principal.
    await expect(
      page.getByRole("row").filter({ hasText: "本地媒体" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "+ 添加存储" }),
    ).toBeDisabled();

    await viewRow(page, "本地媒体").click();
    const drawer = page.getByRole("dialog", {
      name: "存储详情 本地媒体",
    });
    await expect(drawer.getByText("基本信息")).toBeVisible();
    await expect(
      drawer.getByRole("button", { name: "运行只读检查" }),
    ).toHaveCount(0);
    expect(checks).toEqual([]);
  });

  test("unauthenticated deep entry continues to the Storage management workspace", async ({
    page,
  }) => {
    await resetStorage(page);
    await page.goto("/storage");
    await expect(page).toHaveURL(/\/$/);
    await submitSignIn(page, accountForToken(VIEWER_TOKEN));
    await expect(page).toHaveURL(/\/storage$/);
    await expect(page.getByRole("heading", { name: "存储管理" })).toBeVisible();
  });

  test("narrow layout keeps the table and check reachable by keyboard", async ({
    page,
  }) => {
    await resetStorage(page);
    await page.setViewportSize({ width: 700, height: 900 });
    await connect(page);
    await openStorageManagement(page);

    // The table scrolls horizontally inside its own region at narrow width,
    // and the shared topbar carries no keyword field.
    await expect(page.getByRole("table")).toBeVisible();
    await expect(page.getByRole("searchbox")).toHaveCount(0);

    // Keyboard: no provider summary block stands in the tab order, Tab reaches
    // the table's own actions, and 查看 works without a positive tabindex.
    await expect(page.getByRole("list", { name: "存储类型汇总" })).toHaveCount(
      0,
    );

    // Detail + check remain reachable from the keyboard at narrow width.
    await viewRow(page, "本地媒体").focus();
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog", {
      name: "存储详情 本地媒体",
    });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText("移动", { exact: true })).toBeVisible();
    await expect(
      drawer.getByRole("button", { name: "运行只读检查" }),
    ).toHaveCount(0);
    await drawer.getByRole("button", { name: "关闭存储详情" }).focus();
    await page.keyboard.press("Enter");
    await expect(drawer).toHaveCount(0);
    await expect(viewRow(page, "本地媒体")).toBeFocused();
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`detail keeps long content scrollable at 390x520 (${scheme})`, async ({
      page,
    }) => {
      await resetStorage(page);
      await page.setViewportSize({ width: 390, height: 520 });
      await selectStoredScheme(page, scheme);
      await connect(page);
      await openStorageManagement(page);
      const longName = "本地媒体与长期归档存储名称用于验证窄屏换行";
      await page.route(
        /\/api\/operations\/storage-management\/storage\/local-media$/,
        async (route) => {
          const response = await route.fetch();
          const payload = (await response.json()) as {
            storage: {
              name: string;
              location: { rootPath: string };
              references: {
                total: number;
                mediaLibraries: number;
                truncated: boolean;
              };
            };
            references: {
              total: number;
              truncated: boolean;
              resourceLibraries: unknown[];
              mediaLibraries: unknown[];
            };
          };
          payload.storage.name = longName;
          payload.storage.location.rootPath +=
            "/collection/long_directory_name_without_separators_for_wrapping";
          payload.storage.references.total = 9;
          payload.storage.references.mediaLibraries = 8;
          payload.storage.references.truncated = true;
          payload.references.total = 9;
          payload.references.truncated = true;
          payload.references.mediaLibraries = [
            {
              id: "long-media-library-identifier",
              name: "纪录片与海外剧集长媒体库名称",
              enabled: false,
              path: "library/collection/long_directory_name_without_separators_for_wrapping",
            },
          ];
          await route.fulfill({ response, json: payload });
        },
      );

      const invoker = viewRow(page, "本地媒体");
      await invoker.click();
      const detail = page.getByRole("dialog", {
        name: `存储详情 ${longName}`,
      });
      await expect(detail).toBeVisible();
      await expect(detail.getByText("共 9 项")).toBeVisible();
      await expect(
        detail.getByText("当前列出 2 项，其余 7 项未展示。"),
      ).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute(
        "data-appearance-scheme",
        scheme,
      );
      const body = detail.getByRole("region", { name: "存储详情正文" });
      await expect
        .poll(() =>
          body.evaluate(
            (element) => element.scrollHeight > element.clientHeight,
          ),
        )
        .toBe(true);
      await body.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await expect
        .poll(() => body.evaluate((element) => element.scrollTop))
        .toBeGreaterThan(0);
      const close = detail.getByRole("button", { name: "关闭存储详情" });
      await expect(close).toBeVisible();
      const closeBox = await close.boundingBox();
      expect(closeBox).not.toBeNull();
      expect(closeBox?.y ?? -1).toBeGreaterThanOrEqual(0);
      expect((closeBox?.y ?? 0) + (closeBox?.height ?? 0)).toBeLessThan(520);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(390);
      await page.screenshot({
        path: `test-results/storage-detail-${scheme}-390x520.png`,
      });
      await close.focus();
      await page.keyboard.press("Escape");
      await expect(detail).toHaveCount(0);
      await expect(invoker).toBeFocused();
    });
  }

  // -------------------------------------------------------------------------
  // Task 39.2 — typed Add/Edit through the four-step drawer and checked Save.

  test("add drawer opens on explicit intent at step 1 and stays closed otherwise", async ({
    page,
  }) => {
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);

    // Normal entry leaves the drawer closed; the inventory is the context.
    await expect(storageDrawer(page)).toHaveCount(0);
    await expect(page.getByRole("table")).toBeVisible();

    await page.getByRole("button", { name: "+ 添加存储" }).click();
    const drawer = storageDrawer(page);
    await expect(drawer).toBeVisible();
    await expectStepRail(drawer);
    await expect(
      drawer.getByRole("heading", { name: "添加存储" }),
    ).toBeVisible();

    // Step 1 carries exactly 名称 → 存储 ID → 存储类型, in that order.
    const stepOne = drawer.locator(".mf-files-drawer-panel");
    const labels = await stepOne
      .locator("label:not(.mf-files-toggle)")
      .allTextContents();
    expect(labels.slice(0, 3)).toEqual(["名称 *", "存储 ID *", "存储类型 *"]);
    // The prescribed provider choices are typed, not a JSON editor.
    await expect(
      drawer.getByRole("combobox", { name: "存储类型 *" }),
    ).toBeVisible();
    for (const choice of [
      "本地存储",
      "SMB",
      "OpenList",
      "AWS S3",
      "Cloudflare R2",
      "S3 兼容",
    ]) {
      await expect(
        drawer
          .getByRole("combobox", { name: "存储类型 *" })
          .locator(
            `option[value="${
              choice === "本地存储"
                ? "local"
                : choice === "SMB"
                  ? "smb"
                  : choice === "OpenList"
                    ? "openlist"
                    : choice === "AWS S3"
                      ? "s3"
                      : choice === "Cloudflare R2"
                        ? "r2"
                        : "s3-compatible"
            }"]`,
          ),
      ).toHaveCount(1);
    }
    // No notes input or notes copy anywhere in the form.
    await expect(drawer.getByText(/备注/)).toHaveCount(0);

    // Cancel restores focus to the invoking control without saving.
    await drawer.getByRole("button", { name: "取消" }).click();
    await expect(storageDrawer(page)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "+ 添加存储" }),
    ).toBeFocused();
  });

  test("[Task64.2] add publishes one checked Active successor and refreshes the inventory", async ({
    page,
  }) => {
    await resetStorage(page);
    const posts: Array<Record<string, unknown>> = [];
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().endsWith("/api/storages")
      ) {
        posts.push(request.postDataJSON() as Record<string, unknown>);
      }
    });
    await connect(page);
    await openStorageManagement(page);
    await page.getByRole("button", { name: "+ 添加存储" }).click();
    const drawer = storageDrawer(page);
    await fillLocalAdd(drawer, "local-added", "/media/added", "新增本地");

    // The confirmation step is a secret-free summary of the intended object.
    await expect(drawer.getByText("新增本地")).toBeVisible();
    await expect(drawer.getByText("/media/added")).toBeVisible();
    await expect(drawer.getByText(/本地存储/)).toBeVisible();

    await drawer.getByRole("button", { name: "保存", exact: true }).click();
    await expect(storageDrawer(page)).toHaveCount(0);

    // The refreshed list shows the object from the published successor Active.
    const row = page.getByRole("row").filter({ hasText: "local-added" });
    await expect(row).toBeVisible();
    await expect(row.getByText("新增本地")).toBeVisible();
    await expect(row.getByText("本地存储")).toBeVisible();

    expect(posts).toHaveLength(1);
    expect(posts[0]).toEqual({
      submissionId: expect.stringMatching(
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
      ),
      expectedRevisionId: "storage-active-rev-e2e-001",
      expectedVersion: 2,
      expectedDigest: "e2e-digest-3",
      storageId: "local-added",
      name: "新增本地",
      type: "local",
      rootPath: "/media/added",
      readOnly: false,
      enabled: true,
      options: {},
    });
    // Authority travels internally; the operator never copies it into a field.
    expect(JSON.stringify(posts[0])).not.toMatch(/token|claim|fence/);
    expect(posts[0].expectedRevisionId).toBe("storage-active-rev-e2e-001");
  });

  test("provider variation changes the typed connection fields", async ({
    page,
  }) => {
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);
    await page.getByRole("button", { name: "+ 添加存储" }).click();
    const drawer = storageDrawer(page);
    await drawer.getByLabel("名称 *").fill("NAS 新增");
    await drawer.getByLabel("存储 ID *").fill("nas-added");
    await drawer.getByLabel("存储类型 *").selectOption("smb");
    await drawer.getByRole("button", { name: "下一步" }).click();

    // Only SMB-valid connection fields render.
    await expect(drawer.getByLabel("主机地址")).toBeVisible();
    await expect(drawer.getByLabel("共享名称")).toBeVisible();
    await expect(drawer.getByLabel("用户名环境变量")).toBeVisible();
    await expect(drawer.getByLabel("密码环境变量")).toBeVisible();
    await expect(drawer.getByLabel("存储桶")).toHaveCount(0);
    await expect(drawer.getByLabel("服务地址")).toHaveCount(0);
    // Credential entry is a reference name, never a value.
    await expect(
      drawer.getByText(/只填写部署注入的环境变量名,绝不填写凭据值/).first(),
    ).toBeVisible();

    await drawer.getByLabel("主机地址").fill("nas2.example");
    await drawer.getByLabel("共享名称").fill("share2");
    await drawer.getByLabel("用户名环境变量").fill("MF_NAS_USER");
    await drawer.getByLabel("密码环境变量").fill("MF_NAS_PASSWORD");
    await drawer.getByRole("button", { name: "下一步" }).click();
    // Advanced step exposes state plus supported timeout/concurrency settings.
    await expect(drawer.getByRole("checkbox", { name: /启用/ })).toBeChecked();
    await expect(drawer.getByLabel("连接超时(秒)")).toBeVisible();
    await expect(drawer.getByLabel("最大并发")).toBeVisible();

    // Switching provider replaces the option set instead of mixing providers.
    await drawer.getByRole("button", { name: /基本信息/ }).click();
    await drawer.getByLabel("存储类型 *").selectOption("s3-compatible");
    await drawer.getByRole("button", { name: "下一步" }).click();
    await expect(drawer.getByLabel("存储桶")).toBeVisible();
    await expect(drawer.getByLabel("端点 *")).toBeVisible();
    await expect(drawer.getByLabel("主机地址")).toHaveCount(0);

    // A missing required provider field blocks the step with a field error.
    await drawer.getByRole("button", { name: "下一步" }).click();
    await expect(drawer.getByText("存储桶 不能为空")).toBeVisible();
    await drawer.getByLabel("存储桶").fill("bucket-2");
    await drawer.getByLabel("端点 *").fill("not-a-url");
    await drawer.getByRole("button", { name: "下一步" }).click();
    await expect(
      drawer.getByText(/端点.*必须是不含凭据的完整 http\(s\) 地址/),
    ).toBeVisible();
  });

  test("edit is prefilled from one exact Active object with an immutable ID", async ({
    page,
  }) => {
    await resetStorage(page);
    const puts: Array<Record<string, unknown>> = [];
    page.on("request", (request) => {
      if (
        request.method() === "PUT" &&
        request.url().includes("/api/storages/")
      ) {
        puts.push(request.postDataJSON() as Record<string, unknown>);
      }
    });
    await connect(page);
    await openStorageManagement(page);
    await editRow(page, "NAS 媒体").click();
    const drawer = storageDrawer(page, "nas-media");
    await expect(drawer).toBeVisible();
    await expect(
      drawer.getByRole("heading", { name: "编辑存储" }),
    ).toBeVisible();

    // The immutable ID is visible and read-only.
    const idInput = drawer.getByLabel("存储 ID *");
    await expect(idInput).toHaveValue("nas-media");
    await expect(idInput).toBeDisabled();
    // Prefilled provider connection values come from the Active object.
    await drawer.getByRole("button", { name: "下一步" }).click();
    await expect(drawer.getByLabel("主机地址")).toHaveValue("nas.example");
    await expect(drawer.getByLabel("密码环境变量")).toHaveValue(
      "MF_NAS_PASSWORD",
    );
    await drawer.getByLabel("主机地址").fill("nas-renamed.example");
    await drawer.getByRole("button", { name: "下一步" }).click();
    await expect(drawer.getByLabel("最大并发")).toHaveValue("4");
    await drawer.getByRole("button", { name: "下一步" }).click();
    // The confirmation step is a bounded, secret-free summary.
    await expect(drawer.getByText(/nas-renamed.example/)).toBeVisible();
    await expect(
      drawer
        .getByText(/凭据由部署注入环境变量|环境变量 MF_NAS_PASSWORD/)
        .first(),
    ).toBeVisible();
    // No credential value ever appears in the page.
    await expect(page.getByText(/MF_NAS_PASSWORD=(?!)/)).toHaveCount(0);

    await drawer.getByRole("button", { name: "保存", exact: true }).click();
    await expect(storageDrawer(page, "nas-media")).toHaveCount(0);
    await expect(
      page.getByRole("row").filter({ hasText: "nas-renamed.example" }),
    ).toBeVisible();
    await expect(page.getByText("已保存存储「NAS 媒体」。")).toBeVisible();
    await expect(page.getByRole("button", { name: "知道了" })).toHaveCount(0);

    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({
      storageId: "nas-media",
      type: "smb",
      // The optimistic identity is backend-managed, carried automatically.
      expectedRevisionId: "storage-active-rev-e2e-001",
      expectedVersion: 2,
      expectedDigest: "e2e-digest-3",
    });
    const options = puts[0]?.options as Record<string, unknown>;
    expect(options.host).toBe("nas-renamed.example");
    // The unexposed option was preserved by omission, never cleared.
    expect(options.pageSize).toBeUndefined();
  });

  test("[Task64.2] a failed Save keeps correctable input and the prior Active state", async ({
    page,
  }) => {
    await resetStorage(page, "?saveFail=persistence");
    const posts: number[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().endsWith("/api/storages")
      ) {
        posts.push(1);
      }
    });
    await connect(page);
    await openStorageManagement(page);
    await page.getByRole("button", { name: "+ 添加存储" }).click();
    const drawer = storageDrawer(page);
    await fillLocalAdd(drawer, "local-fail", "/media/fail", "失败重试");
    await drawer.getByRole("button", { name: "保存", exact: true }).click();

    const saveLayer = drawer.getByRole("alert", { name: "保存结果" });
    await expect(saveLayer).toBeVisible();
    await expect(
      saveLayer.getByText("保存失败", { exact: true }),
    ).toBeVisible();
    await expect(
      saveLayer.getByText(
        "新配置写入失败，本次未生效。请联系部署管理员检查配置数据库的写入权限和磁盘空间，修复后在此卡再次保存。",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      drawer.getByRole("button", { name: "保存", exact: true }),
    ).toHaveAttribute("aria-label", "保存");
    await expect(
      drawer.getByRole("button", { name: "保存", exact: true }),
    ).toBeEnabled();
    // No automatic replay of a known failed Save.
    expect(posts).toHaveLength(1);

    await saveLayer.getByRole("button", { name: "关闭保存提示" }).click();
    await expect(saveLayer).toHaveCount(0);
    // Closing the notice leaves the rejected candidate available for review.
    await drawer.getByRole("button", { name: /基本信息/ }).click();
    await expect(drawer.getByLabel("名称 *")).toHaveValue("失败重试");
    await expect(drawer.getByLabel("存储 ID *")).toHaveValue("local-fail");

    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "保存", exact: true }).click();
    await expect(storageDrawer(page)).toHaveCount(0);
    await expect(
      page.getByRole("row").filter({ hasText: "local-fail" }),
    ).toBeVisible();
    expect(posts).toHaveLength(2);
  });

  for (const scenario of [
    {
      name: "add",
      action: "添加存储",
      primary: "保存",
      width: 1280,
      height: 900,
    },
    {
      name: "edit",
      action: "编辑存储 local-media",
      primary: "保存",
      width: 390,
      height: 520,
    },
  ] as const) {
    test(`[Task64.2] storage feedback keeps the ${scenario.name} card and its confirmation in place`, async ({
      page,
    }) => {
      await resetStorage(page, "?saveFail=persistence");
      await page.setViewportSize({
        width: scenario.width,
        height: scenario.height,
      });
      await connect(page);
      await openStorageManagement(page);
      if (scenario.name === "add") {
        await page.getByRole("button", { name: "+ 添加存储" }).click();
        const add = storageDrawer(page);
        await fillLocalAdd(add, "stable-feedback", "/media/stable", "稳定反馈");
      } else {
        await editRow(page, "本地媒体").click();
        const edit = page.getByRole("dialog", {
          name: "编辑存储 local-media",
        });
        await edit.getByRole("button", { name: "下一步" }).click();
        await edit.getByRole("button", { name: "下一步" }).click();
        await edit.getByRole("button", { name: "下一步" }).click();
      }
      const drawer = page.getByRole("dialog", { name: scenario.action });

      const writes: string[] = [];
      page.on("request", (request) => {
        if (
          ["POST", "PUT"].includes(request.method()) &&
          request.url().includes("/api/storages")
        ) {
          writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
        }
      });
      let release: () => void = () => {};
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      let arrived: () => void = () => {};
      const requestArrived = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      await page.route(/\/api\/storages(?:\/[^/?]+)?$/, async (route) => {
        if (!["POST", "PUT"].includes(route.request().method())) {
          await route.continue();
          return;
        }
        arrived();
        await hold;
        await route.continue();
      });

      const geometry = () =>
        drawer.evaluate((dialog, label) => {
          const buttons = [...dialog.querySelectorAll("footer button")];
          const primary =
            buttons.find(
              (button) => button.getAttribute("aria-label") === label,
            ) ?? buttons[buttons.length - 1];
          const box = dialog.getBoundingClientRect();
          const body = dialog.querySelector(".mf-files-drawer-body");
          const summary = dialog.querySelector(".mf-files-drawer-summary");
          const footer = dialog.querySelector(".mf-modal-footer");
          const title = dialog.querySelector(".mf-modal-header h2");
          const formTop = body?.getBoundingClientRect().top ?? 0;
          const summaryBox = summary?.getBoundingClientRect();
          return {
            label: primary.getAttribute("aria-label"),
            width: Math.round(primary.getBoundingClientRect().width),
            color: getComputedStyle(primary).color,
            background: getComputedStyle(primary).backgroundColor,
            bodyTop: Math.round(formTop - box.top),
            bodyHeight: body?.clientHeight ?? 0,
            // Absolute page position of the confirmation summary the operator
            // is reading, independent of where the overlay sits.
            summaryTop: summaryBox ? Math.round(summaryBox.top) : null,
            footerTop: Math.round(
              (footer?.getBoundingClientRect().top ?? 0) - box.top,
            ),
            titleTop: Math.round(
              (title?.getBoundingClientRect().top ?? 0) - box.top,
            ),
          };
        }, scenario.primary);

      const before = await geometry();
      await drawer
        .getByRole("button", { name: scenario.primary, exact: true })
        .click();
      await requestArrived;
      const pending = await geometry();
      const working = drawer.getByRole("button", { name: "正在保存" });
      await expect(working).toHaveAttribute("aria-busy", "true");
      expect({ ...(await geometry()), label: scenario.primary }).toEqual(
        before,
      );
      release();
      const failure = drawer.locator(".mf-storage-save-layer");
      await expect(failure).toBeVisible();
      await expect(failure).toContainText("保存失败");
      await expect(drawer.getByText(/保存中/)).toHaveCount(0);
      const after = await geometry();

      // The action neither renames nor resizes itself, and the card, its
      // confirmation summary and the footer never move across the states.
      expect(pending.label).toBe(scenario.primary);
      expect(after.label).toBe(scenario.primary);
      expect(pending).toMatchObject({
        width: before.width,
        color: before.color,
        background: before.background,
        bodyTop: before.bodyTop,
        bodyHeight: before.bodyHeight,
        summaryTop: before.summaryTop,
        footerTop: before.footerTop,
        titleTop: before.titleTop,
      });
      expect(after).toMatchObject({
        bodyTop: before.bodyTop,
        bodyHeight: before.bodyHeight,
        summaryTop: before.summaryTop,
        footerTop: before.footerTop,
        titleTop: before.titleTop,
      });
      // One explicit submission sends exactly one original request.
      expect(writes).toHaveLength(1);
      await expect(
        drawer.getByRole("button", { name: scenario.primary, exact: true }),
      ).toBeEnabled();
      await page.unroute(/\/api\/storages(?:\/[^/?]+)?$/);
    });
  }

  test("storage feedback keeps the inventory position and reads the published row back", async ({
    page,
  }) => {
    await resetStorage(page);
    const puts: string[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "PUT" &&
        request.url().includes("/api/storages")
      ) {
        puts.push(new URL(request.url()).pathname);
      }
    });
    await connect(page);
    await openStorageManagement(page);
    const row = page.getByRole("row").filter({ hasText: "NAS 媒体" });
    const columnsBefore = await page
      .locator("table thead th")
      .evaluateAll((cells) =>
        cells.map((cell) => Math.round(cell.getBoundingClientRect().width)),
      );
    await editRow(page, "NAS 媒体").click();
    const drawer = storageDrawer(page, "nas-media");
    await drawer.getByLabel("名称 *").fill("NAS 媒体读回名称");
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "保存", exact: true }).click();
    await expect(storageDrawer(page, "nas-media")).toHaveCount(0);

    // One short upper-right confirmation, independent of the list reread.
    const toast = page.getByText("已保存存储「NAS 媒体读回名称」。");
    await expect(toast).toBeVisible();
    await expect(page.getByRole("button", { name: "知道了" })).toHaveCount(0);
    await expect(
      page.getByRole("row").filter({ hasText: "NAS 媒体读回名称" }),
    ).toBeVisible();
    // The published row is highlighted once and then settles.
    await expect(page.locator("tr[data-updated='true']")).toHaveCount(1);
    await expect(page.locator("tr[data-updated='true']")).toHaveCount(0, {
      timeout: 5_000,
    });
    const columnsAfter = await page
      .locator("table thead th")
      .evaluateAll((cells) =>
        cells.map((cell) => Math.round(cell.getBoundingClientRect().width)),
      );
    expect(columnsAfter).toEqual(columnsBefore);
    expect(puts).toHaveLength(1);
    expect(row).toBeVisible();
  });

  for (const action of [
    "add",
    "edit",
    "copy",
    "edit with fast reply",
    "edit without motion",
  ] as const) {
    test(`[Task64.2] storage feedback waits for the ${action} save exit before highlighting`, async ({
      page,
    }) => {
      const adding = action === "add";
      const copying = action === "copy";
      const fast = action === "edit with fast reply";
      const reducedMotion = action === "edit without motion";
      await page.emulateMedia({
        reducedMotion: reducedMotion ? "reduce" : "no-preference",
      });
      await resetStorage(page);
      await connect(page);
      await openStorageManagement(page);
      const name = adding
        ? "平稳退场新增"
        : copying
          ? "平稳退场副本"
          : "平稳退场编辑";
      const source = page.getByRole("row").filter({ hasText: "本地媒体" });
      const drawer = copying
        ? page.getByRole("dialog", { name: "复制存储" })
        : adding
          ? storageDrawer(page)
          : storageDrawer(page, "local-media");
      if (adding) {
        await page.getByRole("button", { name: "+ 添加存储" }).click();
        await fillLocalAdd(drawer, "smooth-add", "/media/stable", name);
      } else if (copying) {
        await source.getByLabel(/更多操作/).click();
        await source.getByRole("menuitem", { name: "复制" }).click();
        await fillCopy(drawer, "smooth-copy", name);
      } else {
        await editRow(page, "本地媒体").click();
        await drawer.getByLabel("名称 *").fill(name);
        for (let step = 1; step < 4; step++) {
          await drawer.getByRole("button", { name: "下一步" }).click();
        }
      }

      // Keep the write pending and pause only the real CSS backdrop exit.
      // The readback must not update the visible table while the backdrop
      // is still opaque, even if the card animation itself finishes.
      const paused = await page.addStyleTag({
        content:
          ".mf-modal-layer-exiting > .mf-modal-backdrop { animation-play-state: paused; }",
      });
      let releaseWrite: () => void = () => {};
      const pending = new Promise<void>((resolve) => {
        releaseWrite = resolve;
      });
      const path = adding
        ? "/api/storages"
        : copying
          ? "/api/storages/local-media/copy"
          : "/api/storages/local-media";
      const method = adding || copying ? "POST" : "PUT";
      let writes = 0;
      await page.route(`**${path}`, async (route) => {
        if (route.request().method() === method) {
          writes += 1;
          await pending;
        }
        await route.continue();
      });
      const backgroundControls = page.locator(
        "#mf-add-storage-button, #mf-edit-storage-local-media",
      );
      const background = () =>
        backgroundControls.evaluateAll((controls) =>
          controls.map((control) => ({
            inert: control.closest("[inert]") !== null,
            disabled: control.matches(":disabled"),
            color: getComputedStyle(control).color,
            background: getComputedStyle(control).backgroundColor,
          })),
        );
      const before = await background();
      expect(before).toHaveLength(2);
      expect(
        before.every((control) => control.inert && !control.disabled),
      ).toBe(true);
      const arrived = page.waitForRequest(
        (request) =>
          request.method() === method &&
          new URL(request.url()).pathname === path,
      );
      const readback = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
          "/api/operations/storage-management/inventory",
      );
      const saveLabel = "保存";
      const primary = drawer.getByRole("button", {
        name: saveLabel,
        exact: true,
      });
      const progress = drawer.getByRole("button", {
        name: "正在保存",
        exact: true,
      });
      if (fast) {
        await page.clock.install();
        await page.clock.pauseAt(new Date(Date.now() + 1000));
        await primary.press("Enter");
      } else {
        await primary.click();
      }
      await arrived;
      const during = await background();
      if (!fast) {
        await expect(progress).toHaveAttribute("aria-busy", "true");
        await expect(
          progress.locator(".mf-storage-form-submit-progress"),
        ).toHaveCSS("opacity", "1");
      }
      releaseWrite();
      expect(during).toEqual(before);

      const toast = page.getByText(
        `已${adding ? "添加" : copying ? "复制" : "保存"}存储「${name}」。`,
      );
      const row = page
        .locator(".mf-storage-table tbody tr")
        .filter({ hasText: name });
      const backdrop = page.locator(
        ".mf-modal-layer-exiting > .mf-modal-backdrop",
      );
      expect((await readback).ok()).toBe(true);
      if (!reducedMotion) {
        await expect(toast).toHaveCount(0);
        await expect(backdrop).toHaveCSS("opacity", "1");
        if (fast) {
          await expect(primary).toBeDisabled();
          await expect(progress).toHaveCount(0);
        } else {
          await expect(progress).toHaveAttribute("aria-busy", "true");
          await expect(
            progress.locator(".mf-storage-form-submit-idle"),
          ).toHaveCSS("opacity", "0");
          await expect(
            progress.locator(".mf-storage-form-submit-spinner"),
          ).toHaveCSS("animation-name", "mf-card-opening-spin");
        }
        // Longer than the previous 160ms timeout, while the animation is paused.
        await page.waitForTimeout(250);
        await expect(backdrop).toHaveCSS("opacity", "1");
        await expect(drawer).toHaveCount(1);
        await expect(row).toHaveCount(0);
        await expect(page.locator("tr[data-updated='true']")).toHaveCount(0);
        await paused.evaluate((style) => (style as HTMLStyleElement).remove());
      }
      if (fast) await page.clock.resume();
      await expect(drawer).toHaveCount(0);
      await expect(backdrop).toHaveCount(0);
      await expect(toast).toBeVisible();
      await expect(page.locator(".mf-storage-success-feedback")).toHaveCSS(
        "top",
        "70px",
      );
      await expect(row).toHaveAttribute("data-updated", "true");
      await expect(page.locator("tr[data-updated='true']")).toHaveCount(1);
      expect(writes).toBe(1);
    });
  }

  test("[Task64.2] storage feedback highlights the published row after a held list reread", async ({
    page,
  }) => {
    await resetStorage(page);
    const puts: string[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "PUT" &&
        request.url().includes("/api/storages")
      ) {
        puts.push(new URL(request.url()).pathname);
      }
    });
    await connect(page);
    await openStorageManagement(page);
    const columnsBefore = await page
      .locator("table thead th")
      .evaluateAll((cells) =>
        cells.map((cell) => Math.round(cell.getBoundingClientRect().width)),
      );

    // Hold the real inventory reread that follows the Save until the short
    // success message has already gone.
    let releaseRead: () => void = () => {};
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let heldOnce = false;
    await page.route(
      /\/api\/operations\/storage-management\/inventory.*$/,
      async (route) => {
        if (heldOnce) {
          await route.continue();
          return;
        }
        heldOnce = true;
        await readGate;
        await route.continue();
      },
    );

    await editRow(page, "NAS 媒体").click();
    const drawer = storageDrawer(page, "nas-media");
    await drawer.getByLabel("名称 *").fill("NAS 媒体慢读名称");
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "保存", exact: true }).click();
    await expect(storageDrawer(page, "nas-media")).toHaveCount(0);

    // The exit announces the confirmed write; the previous row stays in place
    // and no row is inserted optimistically while the read is held.
    const toast = page.getByText("已保存存储「NAS 媒体慢读名称」。");
    await expect(toast).toBeVisible();
    await expect(page.locator("tr[data-updated='true']")).toHaveCount(0);
    await expect(
      page.getByRole("row").filter({ hasText: "NAS 媒体" }),
    ).toBeVisible();

    // The held read then updates the list and marks the real row in place.
    releaseRead();
    const updated = page
      .getByRole("row")
      .filter({ hasText: "NAS 媒体慢读名称" });
    await expect(updated).toHaveCount(1);
    await expect(updated).toHaveAttribute("data-updated", "true");
    await expect(page.locator("tr[data-updated='true']")).toHaveCount(1);
    await expect(
      page.getByRole("row").filter({ hasText: "本地媒体" }),
    ).toBeVisible();
    const columnsAfter = await page
      .locator("table thead th")
      .evaluateAll((cells) =>
        cells.map((cell) => Math.round(cell.getBoundingClientRect().width)),
      );
    expect(columnsAfter).toEqual(columnsBefore);
    expect(puts).toHaveLength(1);
    await expect(page.locator("tr[data-updated='true']")).toHaveCount(0, {
      timeout: 5_000,
    });
    await page.unroute(/\/api\/operations\/storage-management\/inventory.*$/);
  });

  test("[PATCH-20261213-1] a failed post-save readback shows the list failure and one list-only retry", async ({
    page,
  }) => {
    await resetStorage(page, "?overLimit=1");
    await page.setViewportSize({ width: 390, height: 520 });
    const writes: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        ["POST", "PUT", "DELETE"].includes(request.method()) &&
        url.pathname.startsWith("/api/storages")
      ) {
        writes.push(`${request.method()} ${url.pathname}`);
      }
    });
    await connect(page);
    const reads: URL[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.pathname.endsWith("/api/operations/storage-management/inventory")
      ) {
        reads.push(url);
      }
    });
    await openStorageManagement(page);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(
      page.getByRole("row").filter({ hasText: "本地存储 101" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "返回第一页" })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("button", { name: "继续显示更多" }),
    ).toHaveCount(0);

    const geometry = () =>
      page.evaluate(() => {
        const table = document.querySelector<HTMLElement>(
          "table.mf-storage-table",
        );
        const tableBox = table?.getBoundingClientRect();
        return {
          tableTop:
            tableBox === undefined
              ? null
              : Math.round(tableBox.top + window.scrollY),
          windowScrollY: Math.round(window.scrollY),
        };
      });

    // Hold the real inventory reread that follows the Save, then fail it and
    // its one bounded retry.
    let releaseRead: () => void = () => {};
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let saveReturned = false;
    let failedReads = 0;
    await page.route(
      /\/api\/operations\/storage-management\/inventory.*$/,
      async (route) => {
        if (saveReturned) {
          failedReads += 1;
          if (failedReads === 1) await readGate;
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "service_unavailable" } }),
          });
          return;
        }
        await route.continue();
      },
    );

    await editRow(page, "本地存储 101").click();
    const drawer = storageDrawer(page, "local-101");
    await drawer.getByLabel("名称 *").fill("末页读回名称");
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();
    const before = await geometry();
    expect(before.tableTop).not.toBeNull();
    page.on("response", (response) => {
      if (
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname === "/api/storages/local-101"
      ) {
        saveReturned = true;
      }
    });
    await drawer.getByRole("button", { name: "保存", exact: true }).click();
    await expect(storageDrawer(page, "local-101")).toHaveCount(0);

    // The exit announces the confirmed write; every row read stays in place
    // while the real list read is held.
    await expect(page.getByText("已保存存储「末页读回名称」。")).toBeVisible();
    await expect(
      page.getByRole("row").filter({ hasText: "本地存储 101" }),
    ).toBeVisible();
    const waiting = await geometry();
    expect(waiting).toEqual(before);

    releaseRead();
    // The explicit failure replaces only the table with the list area's own
    // failure and its list-only retry; the page header stays.
    await expect(page.getByText("清单读取失败", { exact: true })).toBeVisible({
      timeout: 5_000,
    });
    await expect(page.getByText("读取清单失败")).toHaveCount(0);
    await expect(page.getByText("读取清单超时")).toHaveCount(0);
    await expect(
      page.getByRole("row").filter({ hasText: "本地存储 101" }),
    ).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "存储管理" })).toBeVisible();

    // Only the list read was repeated; the confirmed write was never resent.
    await expect.poll(() => failedReads).toBe(2);
    await page.unroute(/\/api\/operations\/storage-management\/inventory.*$/);
    await page.getByRole("button", { name: "重新读取" }).click();
    await expect(
      page.getByRole("row").filter({ hasText: "末页读回名称" }),
    ).toBeVisible();
    await expect(page.getByText("暂时无法读取存储清单。")).toHaveCount(0);
    await expect(
      page.getByRole("row").filter({ hasText: "本地存储 000" }),
    ).toBeVisible();
    expect(reads.some((url) => url.searchParams.has("after"))).toBe(true);
    for (const read of reads) {
      expect(read.searchParams.has("family")).toBe(false);
    }
    expect(writes).toEqual(["PUT /api/storages/local-101"]);
  });

  test("[Task64.2] a stale Active rejection asks for a refresh instead of overwriting", async ({
    page,
  }) => {
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);
    // The Edit form captures the exact Active identity it was opened against.
    await editRow(page, "NAS 媒体").click();
    const drawer = storageDrawer(page, "nas-media");
    await expect(drawer.getByLabel("名称 *")).toHaveValue("NAS 媒体");
    await drawer.getByLabel("名称 *").fill("过期编辑");
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();
    await drawer.getByRole("button", { name: "下一步" }).click();

    // Another writer publishes a successor Active while this candidate is
    // being reviewed, so the captured identity is now stale.
    const advanced = await page.evaluate(async () => {
      const authority = await fetch("/api/storages").then((response) =>
        response.json(),
      );
      const response = await fetch("/api/storages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storageId: "other-writer",
          name: "Other Writer",
          type: "local",
          rootPath: "/media/other-writer",
          enabled: true,
          readOnly: false,
          options: {},
          expectedRevisionId: authority.active.revisionId,
          expectedVersion: authority.active.revisionSequence,
          expectedDigest: authority.active.digest,
        }),
      });
      return response.status;
    });
    expect(advanced).toBe(200);
    await drawer.getByRole("button", { name: "保存", exact: true }).click();

    await expect(
      drawer.getByText(/Active 配置在打开表单后已变化,本次候选未保存/),
    ).toBeVisible();
    // Verify the new Active before resubmitting retained input; never silently rebase.
    await expect(
      drawer.getByRole("button", { name: "保存", exact: true }),
    ).toBeDisabled();
    await drawer.getByRole("button", { name: "重新读取" }).click();
    await expect(
      drawer.getByRole("button", { name: "保存", exact: true }),
    ).toBeEnabled();
    await drawer.getByRole("button", { name: /基本信息/ }).click();
    await expect(drawer.getByLabel("名称 *")).toHaveValue("过期编辑");

    // Refreshing the authority re-reads the current Active, then re-opening
    // the form binds to the new identity and the same intent publishes.
    await drawer.getByRole("button", { name: "取消" }).click();
    await page
      .getByRole("alertdialog", { name: "放弃未保存的修改？" })
      .getByRole("button", { name: "放弃并关闭" })
      .click();
    await editRow(page, "NAS 媒体").click();
    const refreshed = storageDrawer(page, "nas-media");
    await refreshed.getByLabel("名称 *").fill("刷新后编辑");
    await refreshed.getByRole("button", { name: "下一步" }).click();
    await refreshed.getByRole("button", { name: "下一步" }).click();
    await refreshed.getByRole("button", { name: "下一步" }).click();
    await refreshed.getByRole("button", { name: "保存", exact: true }).click();
    await expect(storageDrawer(page, "nas-media")).toHaveCount(0);
    await expect(
      page.getByRole("row").filter({ hasText: "刷新后编辑" }),
    ).toBeVisible();
  });

  test("[Task64.2] an unknown Add closes without requiring manual verification", async ({
    page,
  }) => {
    await resetStorage(page, "?saveFail=unknown");
    const submits: number[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().endsWith("/api/storages")
      ) {
        submits.push(1);
      }
    });
    await connect(page);
    await openStorageManagement(page);
    await page.getByRole("button", { name: "+ 添加存储" }).click();
    const drawer = storageDrawer(page);
    await fillLocalAdd(drawer, "local-unknown", "/media/unknown", "未知结果");
    await page.clock.install();
    await drawer.getByRole("button", { name: "保存", exact: true }).click();
    await page.clock.fastForward(8100);

    await expect(page.getByText("操作超时，请以实际页面为准")).toBeVisible();
    await expect(drawer).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "核实当前状态" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("row").filter({ hasText: "local-unknown" }),
    ).toHaveCount(0);
    expect(submits).toHaveLength(1);
  });

  test("a read-only principal gets no usable mutation control", async ({
    page,
  }) => {
    await resetStorage(page);
    await connect(page, READ_ONLY_TOKEN);
    await openStorageManagement(page);

    await expect(
      page.getByRole("button", { name: "+ 添加存储" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "+ 添加存储" }),
    ).toHaveAttribute("title", /没有管理存储的权限/);
    const edit = page.getByRole("button", { name: "编辑 NAS 媒体" });
    await expect(edit).toBeDisabled();
    // A disabled action never opens a drawer.
    await edit.click({ force: true });
    await expect(page.getByRole("dialog", { name: /编辑存储/ })).toHaveCount(0);
  });

  test("setup state offers no false Add surface and fails truthfully", async ({
    page,
  }) => {
    await resetStorage(page, "?noActive=1");
    await connect(page);
    await openStorageManagement(page);
    await expect(page.getByText("存储配置暂不可用")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "+ 添加存储" }),
    ).toBeDisabled();
    // No fabricated table appears behind the handoff state.
    await expect(page.getByRole("table")).toHaveCount(0);
  });

  test("a read-only principal gets administrator guidance, not a setup control", async ({
    page,
  }) => {
    await resetStorage(page, "?noActive=1");
    await connect(page, READ_ONLY_TOKEN);
    await openStorageManagement(page);

    // The viewer gets the same configuration troubleshooting entry and is
    // never shown a control it cannot use.
    await expect(page.getByText("存储配置暂不可用")).toBeVisible();
    await expect(page.getByRole("link", { name: "去完成设置" })).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "打开配置页面排查" }),
    ).toHaveAttribute("href", "/configuration?returnTo=storage");
    await expect(
      page.getByRole("button", { name: "+ 添加存储" }),
    ).toBeDisabled();
  });

  test("a saved empty provider root stays readable beside the other entries", async ({
    page,
  }) => {
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);

    // The object whose stored root is the provider service root is listed, and
    // the workspace is not reported as unreadable. Before the correction this
    // exact configuration made the whole page show 存储管理不可用.
    const row = page.getByRole("row").filter({ hasText: "OpenList 根" });
    await expect(row).toBeVisible();
    await expect(page.getByText("存储管理不可用")).toHaveCount(0);
    // The provider root is labelled truthfully and stays distinguishable from
    // the explicit "/" the other OpenList entry stores.
    await expect(
      row.getByText("https://openlist.example / 提供商根目录"),
    ).toBeVisible();
    const slashRow = page.getByRole("row").filter({ hasText: "OpenList 媒体" });
    await expect(slashRow.getByText("/Media")).toBeVisible();
    // Every other configured Storage is still listed.
    await expect(page.getByText("本地媒体")).toBeVisible();
    await expect(page.getByText("NAS 媒体")).toBeVisible();
    await expect(page.getByText("R2 归档")).toBeVisible();
  });

  test("a saved empty provider root round-trips through Edit and reload", async ({
    page,
  }) => {
    await resetStorage(page);
    await connect(page);
    await openStorageManagement(page);

    await editRow(page, "OpenList 根").click();
    const drawer = storageDrawer(page, "openlist-root");
    await expect(drawer).toBeVisible();
    // The immutable ID is prefilled and the empty provider root is preserved
    // rather than guessed as "/" or dropped.
    await expect(drawer.getByLabel("名称 *")).toHaveValue("OpenList 根");
    await drawer.getByRole("button", { name: "下一步" }).click();
    await expect(drawer.getByLabel("根路径 *")).toHaveValue("");
    await drawer.getByRole("button", { name: /1\s*基本信息/ }).click();
    await expect(drawer.getByLabel("存储 ID *")).toHaveValue("openlist-root");

    // A reload re-reads the same Active and the row is still readable.
    await page.reload();
    await connect(page);
    await openStorageManagement(page);
    await expect(
      page.getByRole("row").filter({ hasText: "OpenList 根" }),
    ).toBeVisible();
    await expect(page.getByText("存储管理不可用")).toHaveCount(0);
  });

  test("controlled 1536x1024 visual evidence with drawer step 1 open and closed", async ({
    page,
  }) => {
    await resetStorage(page);
    await page.setViewportSize({ width: 1536, height: 1024 });
    await connect(page);
    await openStorageManagement(page);

    // Closed state: title/subtitle, Add action, six columns.
    await page.screenshot({
      path: "test-results/storage-closed-1536x1024.png",
    });
    await expect(page.getByRole("heading", { name: "存储管理" })).toBeVisible();
    await expect(page.getByRole("list", { name: "存储类型汇总" })).toHaveCount(
      0,
    );

    // Open state at step 1: right drawer with left step rail and bottom actions.
    await page.getByRole("button", { name: "+ 添加存储" }).click();
    const drawer = storageDrawer(page);
    await expect(drawer).toBeVisible();
    await expect(
      drawer.getByRole("button", { name: /基本信息/ }),
    ).toBeVisible();
    await expect(drawer.getByRole("button", { name: "下一步" })).toBeVisible();
    await expect(drawer.getByRole("button", { name: "取消" })).toBeVisible();
    await page.screenshot({
      path: "test-results/storage-drawer-step1-1536x1024.png",
    });

    // Name/ID remain readable while the drawer shares the desktop workspace.
    const nameCell = page.locator(".mf-storage-name-cell").first();
    const nameBounds = await nameCell.boundingBox();
    expect(nameBounds?.width).toBeGreaterThan(150);
    await expect(nameCell.getByText("本地媒体", { exact: true })).toBeVisible();
    await expect(
      nameCell.getByText("local-media", { exact: true }),
    ).toBeVisible();

    // Composition guides from the Contract reference size.
    const geometry = await page.evaluate(() => {
      const rail = document.querySelector(".mf-shell-rail, nav");
      const topbar = document.querySelector(".mf-shell-topbar, header");
      const panel = document.querySelector(".mf-storage-drawer");
      const box = (element: Element | null) => {
        if (element === null) return null;
        const rect = element.getBoundingClientRect();
        return {
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
      };
      return {
        rail: box(rail),
        topbar: box(topbar),
        drawer: box(panel),
      };
    });
    expect(geometry.drawer?.width).toBeGreaterThan(360);
    if (geometry.topbar !== null) {
      expect(geometry.topbar.height).toBeLessThan(120);
    }

    // A long provider form keeps the footer reachable while the body scrolls.
    await drawer.getByLabel("存储类型 *").selectOption("s3-compatible");
    await drawer.getByLabel("名称 *").fill("长表单证据");
    await drawer.getByLabel("存储 ID *").fill("long-form-evidence");
    await drawer.getByRole("button", { name: "下一步" }).click();
    await expect(drawer.getByLabel("存储桶")).toBeVisible();
    await expect(drawer.getByRole("button", { name: "下一步" })).toBeVisible();
    await page.screenshot({
      path: "test-results/storage-drawer-long-form-1536x1024.png",
    });

    await drawer.getByRole("button", { name: "关闭添加存储" }).click();
    await page
      .getByRole("alertdialog", { name: "放弃未保存的修改？" })
      .getByRole("button", { name: "放弃并关闭" })
      .click();
    await expect(storageDrawer(page)).toHaveCount(0);
    // Discarding restores the invoking entry exactly once, like a clean close.
    await expect(
      page.getByRole("button", { name: "+ 添加存储" }),
    ).toBeFocused();
  });

  test("keyboard focus round trip through the step rail and drawer", async ({
    page,
  }) => {
    await resetStorage(page);
    await page.setViewportSize({ width: 1000, height: 800 });
    await connect(page);
    await openStorageManagement(page);

    // Keyboard-only: reach Add, walk the rail, then use the shared close
    // decision without leaving the keyboard.
    await page.getByRole("button", { name: "+ 添加存储" }).focus();
    await page.keyboard.press("Enter");
    const drawer = storageDrawer(page);
    await expect(drawer).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.activeElement?.classList.contains("mf-modal-close"),
        ),
      )
      .toBe(true);

    await drawer.getByLabel("名称 *").fill("键盘新增");
    await drawer.getByLabel("存储 ID *").fill("keyboard-add");
    await drawer.getByRole("button", { name: "下一步" }).click();
    const root = drawer.getByLabel("根路径 *");
    await root.fill("/media/keyboard");
    await root.evaluate((element) =>
      (element as HTMLInputElement).setSelectionRange(1, 4),
    );

    // The first Escape only reaches the independent decision card; focus
    // stays there instead of jumping back to the invoking row action.
    const confirmation = page.getByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    await page.keyboard.press("Escape");
    await expect(confirmation).toBeVisible();
    await expect(
      confirmation.getByRole("button", { name: "继续编辑", exact: true }),
    ).toBeFocused();
    await expect(
      page.getByRole("button", { name: "+ 添加存储" }),
    ).not.toBeFocused();

    // Escape on the decision card means Continue: the same step, draft field
    // and text selection return without any save.
    await page.keyboard.press("Escape");
    await expect(confirmation).toHaveCount(0);
    await expect(drawer).toBeVisible();
    await expect(
      drawer.getByRole("button", { name: /2\s*连接配置/ }).locator(".."),
    ).toHaveClass(/is-active/);
    await expect
      .poll(() =>
        root.evaluate((element) => ({
          value: (element as HTMLInputElement).value,
          start: (element as HTMLInputElement).selectionStart,
          end: (element as HTMLInputElement).selectionEnd,
          focused: element === document.activeElement,
        })),
      )
      .toEqual({
        value: "/media/keyboard",
        start: 1,
        end: 4,
        focused: true,
      });

    // Only the explicit discard action closes the card and returns focus to
    // the invoking Add button; nothing was saved.
    await page.keyboard.press("Escape");
    await expect(confirmation).toBeVisible();
    await expect(
      confirmation.getByRole("button", { name: "继续编辑", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    const discard = confirmation.getByRole("button", {
      name: "放弃并关闭",
    });
    await expect(discard).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(drawer).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() => document.activeElement?.getAttribute("id") ?? ""),
      )
      .toBe("mf-add-storage-button");
    await expect(
      page.getByRole("row").filter({ hasText: "keyboard-add" }),
    ).toHaveCount(0);
  });

  for (const scenario of [
    { scheme: "light", width: 390, height: 844 },
    { scheme: "dark", width: 390, height: 520 },
    // Both decisions must fit even in a short viewport.
    { scheme: "light", width: 390, height: 200 },
  ] as const) {
    test(`PATCH-20261129-4 放弃未保存 keeps the Storage decision card compact and reachable (${scenario.scheme} ${scenario.width}x${scenario.height})`, async ({
      page,
    }) => {
      await resetStorage(page);
      await page.setViewportSize({
        width: scenario.width,
        height: scenario.height,
      });
      await selectStoredScheme(page, scenario.scheme);
      const writes: string[] = [];
      page.on("request", (request) => {
        if (
          request.url().includes("/api/") &&
          !request.url().includes("/api/auth/") &&
          request.method() !== "GET"
        ) {
          writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
        }
      });

      await connect(page);
      await openStorageManagement(page);
      await expect(page.locator("html")).toHaveAttribute(
        "data-appearance-scheme",
        scenario.scheme,
      );
      const trigger = page.getByRole("button", { name: "+ 添加存储" });
      await trigger.click();
      const drawer = storageDrawer(page);
      await expect(drawer).toBeVisible();
      await drawer.getByLabel("名称 *").fill("窄屏确认");
      await drawer.getByLabel("存储 ID *").fill("narrow-confirm");
      await drawer.getByRole("button", { name: "下一步" }).click();
      const root = drawer.getByLabel("根路径 *");
      await root.fill("/media/narrow-confirm");
      await root.evaluate((element) =>
        (element as HTMLInputElement).setSelectionRange(2, 6),
      );
      await drawer.getByRole("button", { name: "取消", exact: true }).click();

      const confirmation = await expectContentSizedDecisionCard(
        page,
        scenario.height,
      );
      await expect(
        confirmation.getByRole("button", { name: "继续编辑", exact: true }),
      ).toBeFocused();
      await confirmation
        .getByRole("button", { name: "继续编辑", exact: true })
        .click();
      await expect(confirmation).toHaveCount(0);
      await expect(drawer).toBeVisible();
      await expect(
        drawer.getByRole("button", { name: /2\s*连接配置/ }).locator(".."),
      ).toHaveClass(/is-active/);
      await expect
        .poll(() =>
          root.evaluate((element) => ({
            value: (element as HTMLInputElement).value,
            start: (element as HTMLInputElement).selectionStart,
            end: (element as HTMLInputElement).selectionEnd,
            focused: element === document.activeElement,
          })),
        )
        .toEqual({
          value: "/media/narrow-confirm",
          start: 2,
          end: 6,
          focused: true,
        });

      // Reopen the same decision and discard explicitly; the entry returns to
      // focus and the draft never becomes a save command.
      await drawer.getByRole("button", { name: "取消", exact: true }).click();
      await expect(confirmation).toBeVisible();
      await confirmation.getByRole("button", { name: "放弃并关闭" }).click();
      await expect(drawer).toHaveCount(0);
      await expect(trigger).toBeFocused();
      expect(writes).toEqual([]);
    });
  }
});
