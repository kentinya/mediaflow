import { describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";
import { renderApp } from "../../../tests/utils";
import {
  CHECK_PASSED,
  INVENTORY_PATH,
  STORAGE_BEYOND_PAGE,
  STORAGE_LOCAL,
  STORAGE_OPENLIST_ROOT,
  STORAGE_OPENLIST_SLASH,
  STORAGE_R2,
  TOKEN,
  detailEvidence,
  detailPayload,
  errorPayload,
  installStorageManagementTestHooks,
  inventoryPayload,
  jsonResponse,
  lastInventoryUrl,
  observeStorageListEnd,
  overLimitInventoryPayload,
  setupRequiredInventory,
  storageCheckPosts,
  stubInventory,
} from "./storage-management-test-fixtures";

installStorageManagementTestHooks();

describe("Storage management journey", () => {
  it("renders the prescribed header and six-column table without a type summary", async () => {
    stubInventory([STORAGE_LOCAL, STORAGE_R2]);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    expect(
      await screen.findByRole("heading", { name: "存储管理" }),
    ).toBeVisible();
    expect(
      screen.getByText(
        "管理系统中的存储位置,用于访问本地文件或者各类云存储服务。",
      ),
    ).toBeVisible();
    // Shared shell marks only 存储管理 active; System Settings keeps its own item.
    expect(
      screen.getByRole("link", { name: "Storage management" }),
    ).toHaveAttribute("aria-current", "page");
    expect(
      screen.getByRole("link", { name: "Configuration" }),
    ).not.toHaveAttribute("aria-current");

    // The provider count summary is gone as one block, with no replacement
    // entry and no placeholder between the header and the table.
    expect(screen.queryByRole("list", { name: "存储类型汇总" })).toBeNull();
    expect(screen.queryByRole("button", { name: "全部类型" })).toBeNull();

    const table = await screen.findByRole("list", { name: "存储清单" });
    const firstRow = within(table).getAllByRole("listitem")[0];
    expect(within(firstRow).getByText("Local source")).toBeVisible();
    expect(within(firstRow).getByText("local-source")).toBeVisible();
    expect(within(firstRow).getByText("已启用")).toBeVisible();
    expect(within(firstRow).queryByText("本地存储")).toBeNull();
    expect(within(firstRow).queryByText(/资源库 1|媒体库 1/)).toBeNull();
    expect(within(firstRow).getByRole("button", { name: "查看 Local source" }));
  });

  it("renders every bounded entry without a shared keyword request", async () => {
    const fetchMock = stubInventory([STORAGE_LOCAL, STORAGE_R2]);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("heading", { name: "存储管理" });
    const table = await screen.findByRole("list", { name: "存储清单" });
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(within(table).getByText("Local source")).toBeVisible();
    expect(within(table).getByText("R2 media")).toBeVisible();
    expect(lastInventoryUrl(fetchMock)).toBe(INVENTORY_PATH);
  });

  it("continues the unfiltered inventory near the bottom without paging controls", async () => {
    const triggerContinuation = observeStorageListEnd();
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (!url.startsWith(INVENTORY_PATH)) {
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }
      const params = new URL(url, "http://test").searchParams;
      const after = params.get("after");
      if (after === null) {
        return jsonResponse(overLimitInventoryPayload());
      }
      const last = inventoryPayload([STORAGE_BEYOND_PAGE]) as Record<
        string,
        unknown
      >;
      return jsonResponse({
        ...last,
        total: 105,
        matched: 1,
        returned: 1,
        nextAfter: null,
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("heading", { name: "存储管理" });
    await screen.findByRole("list", { name: "存储清单" });

    // No provider summary, type filter or explicit paging control remains.
    expect(screen.queryByRole("list", { name: "存储类型汇总" })).toBeNull();
    expect(screen.queryByRole("button", { name: "继续显示更多" })).toBeNull();
    expect(screen.queryByRole("button", { name: "返回第一页" })).toBeNull();
    expect(screen.queryByText(/当前显示 4 \/ 105 个存储/)).toBeNull();
    expect(lastInventoryUrl(fetchMock)).toBe(INVENTORY_PATH);

    // Approaching the bottom appends the next bounded batch in place.
    await triggerContinuation();
    await waitFor(() =>
      expect(lastInventoryUrl(fetchMock)).toContain("after=local-3"),
    );
    expect(await screen.findByText(STORAGE_BEYOND_PAGE.name)).toBeVisible();
    // The rows already read stay visible beside the appended batch.
    expect(screen.getByText("Local 0")).toBeVisible();
    expect(screen.queryByRole("button", { name: "继续显示更多" })).toBeNull();
    expect(screen.queryByRole("button", { name: "返回第一页" })).toBeNull();

    // The Web surface asks only for the bounded cursor, never a keyword or
    // family contract owned by another API client.
    const inventoryRequests = (fetchMock.mock.calls as unknown as [string][])
      .map(([requestUrl]) => String(requestUrl))
      .filter((requestUrl) => requestUrl.startsWith(INVENTORY_PATH));
    expect(
      inventoryRequests.every((requestUrl) => {
        const search = new URL(requestUrl, "http://test").searchParams;
        return !search.has("q") && !search.has("family");
      }),
    ).toBe(true);
  });

  it("browses the complete unfiltered inventory and never sends a family query", async () => {
    const fetchMock = stubInventory([STORAGE_LOCAL, STORAGE_R2]);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("heading", { name: "存储管理" });
    await screen.findByRole("list", { name: "存储清单" });

    // No provider summary, pressed control, keyboard stop or "all types" entry
    // exists, while both rows stay managed from the table.
    expect(screen.queryByRole("list", { name: "存储类型汇总" })).toBeNull();
    expect(screen.queryByRole("button", { name: "全部类型" })).toBeNull();
    expect(
      within(screen.getAllByRole("listitem")[0]).getByText("Local source"),
    ).toBeVisible();
    expect(
      within(screen.getAllByRole("listitem")[1]).getByText("R2 media"),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "编辑 R2 media" })).toBeVisible();

    const requests = (fetchMock.mock.calls as unknown as [string][])
      .map(([requestUrl]) => String(requestUrl))
      .filter((requestUrl) => requestUrl.startsWith(INVENTORY_PATH));
    expect(requests).toEqual([INVENTORY_PATH]);
    expect(
      requests.every(
        (requestUrl) =>
          !new URL(requestUrl, "http://test").searchParams.has("family"),
      ),
    ).toBe(true);
  });

  it("keeps read rows while the next batch is still slow", async () => {
    const triggerContinuation = observeStorageListEnd();
    let releaseNext: () => void = () => {};
    const nextGate = new Promise<void>((resolve) => {
      releaseNext = resolve;
    });
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (!url.startsWith(INVENTORY_PATH)) {
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }
      const after = new URL(url, "http://test").searchParams.get("after");
      if (after !== null) {
        await nextGate;
        return jsonResponse({
          ...(inventoryPayload([STORAGE_BEYOND_PAGE]) as Record<
            string,
            unknown
          >),
          total: 5,
          matched: 1,
          returned: 1,
          nextAfter: null,
        });
      }
      return jsonResponse(overLimitInventoryPayload());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("heading", { name: "存储管理" });
    await screen.findByRole("list", { name: "存储清单" });

    await triggerContinuation();
    await waitFor(() =>
      expect(lastInventoryUrl(fetchMock)).toContain("after=local-3"),
    );

    // The read rows stay in place and the slow batch gets one stable line.
    expect(screen.getByText("Local 0")).toBeVisible();
    expect(await screen.findByText("正在加载更多存储。")).toBeVisible();
    expect(screen.queryByText(STORAGE_BEYOND_PAGE.name)).toBeNull();

    releaseNext();
    expect(await screen.findByText(STORAGE_BEYOND_PAGE.name)).toBeVisible();
    expect(screen.getByText("Local 0")).toBeVisible();
    expect(screen.queryByText("正在加载更多存储。")).toBeNull();
  });

  it("keeps earlier rows when the last batch is emptied by its own removals", async () => {
    const triggerContinuation = observeStorageListEnd();
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (!url.startsWith(INVENTORY_PATH)) {
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }
      const after = new URL(url, "http://test").searchParams.get("after");
      if (after === null) {
        return jsonResponse(overLimitInventoryPayload());
      }
      // The last page is genuinely empty after its only object was removed,
      // while the configured Active still holds the earlier objects.
      return jsonResponse({
        ...(inventoryPayload([]) as Record<string, unknown>),
        total: 4,
        matched: 0,
        returned: 0,
        nextAfter: null,
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("list", { name: "存储清单" });
    await triggerContinuation();
    await waitFor(() =>
      expect(lastInventoryUrl(fetchMock)).toContain("after=local-3"),
    );

    // The empty batch adds nothing and offers no false Add guidance; every row
    // read before it stays in place.
    expect(screen.getByText("Local 0")).toBeVisible();
    expect(screen.queryByText("没有存储")).toBeNull();
    expect(screen.queryByRole("button", { name: "返回第一页" })).toBeNull();
    expect(screen.queryByRole("button", { name: "继续显示更多" })).toBeNull();
  });

  it("keeps the read rows when one continuation batch fails and rereads its cursor", async () => {
    const triggerContinuation = observeStorageListEnd();
    const cursors: (string | null)[] = [];
    let continuationReads = 0;
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (!url.startsWith(INVENTORY_PATH)) {
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }
      const after = new URL(url, "http://test").searchParams.get("after");
      cursors.push(after);
      if (after === null) {
        return jsonResponse(overLimitInventoryPayload());
      }
      continuationReads += 1;
      if (continuationReads === 1) {
        return jsonResponse(errorPayload("service_unavailable"), 503);
      }
      return jsonResponse({
        ...(inventoryPayload([STORAGE_BEYOND_PAGE]) as Record<string, unknown>),
        total: 105,
        matched: 1,
        returned: 1,
        nextAfter: null,
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("list", { name: "存储清单" });
    await triggerContinuation();
    // A failed batch keeps every read row and offers that batch's own retry;
    // the page never falls back to the shared unavailable boundary.
    expect(
      await screen.findByText("后续存储读取失败，已读取的存储仍可查看。"),
    ).toBeVisible();
    expect(screen.queryByText("存储管理不可用")).toBeNull();
    expect(screen.getByText("Local 0")).toBeVisible();
    expect(screen.queryByRole("button", { name: "重新读取" })).toBeNull();

    // The retry reads the next batch from the original cursor and appends it.
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText(STORAGE_BEYOND_PAGE.name)).toBeVisible();
    expect(screen.getByText("Local 0")).toBeVisible();
    expect(
      screen.queryByText("后续存储读取失败，已读取的存储仍可查看。"),
    ).toBeNull();
    expect(continuationReads).toBe(2);
    expect(cursors.filter((cursor) => cursor === "local-3")).toHaveLength(2);
  });

  it("offers Add guidance only when the whole configuration has no Storage", async () => {
    stubInventory([]);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    expect(await screen.findByText("没有存储")).toBeVisible();
    expect(screen.queryByRole("button", { name: "返回第一页" })).toBeNull();
    expect(screen.queryByRole("button", { name: "继续显示更多" })).toBeNull();
    expect(screen.getByRole("button", { name: "+ 添加存储" })).toBeEnabled();
  });

  it("keeps an already-saved empty provider root readable beside other entries", async () => {
    // The operator-facing regression: this exact Active configuration used to
    // make the whole workspace unreadable, showing "存储管理不可用" even though
    // the save itself had succeeded.
    const fetchMock = stubInventory([
      STORAGE_LOCAL,
      STORAGE_OPENLIST_ROOT,
      STORAGE_OPENLIST_SLASH,
    ]);
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(
          inventoryPayload([
            STORAGE_LOCAL,
            STORAGE_OPENLIST_ROOT,
            STORAGE_OPENLIST_SLASH,
          ]),
        );
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("heading", { name: "存储管理" });
    await screen.findByRole("list", { name: "存储清单" });
    // The valid Local row is still listed: the empty root hid nothing.
    expect(screen.getByText("Local source")).toBeVisible();
    expect(screen.getByText("OpenList root")).toBeVisible();
    expect(
      screen.getByRole("list", { name: "存储清单" }),
    ).not.toHaveTextContent(/openlist\.example|提供商根目录/);
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    // No malformed-inventory banner anywhere on the page.
    expect(screen.queryByText("存储管理不可用")).toBeNull();
  });

  it("keeps the provider root in the prefilled Edit form of a saved empty root", async () => {
    const fetchMock = stubInventory([STORAGE_OPENLIST_ROOT]);
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_OPENLIST_ROOT]));
      }
      if (url === "/api/storages/openlist-root/edit") {
        return jsonResponse({
          storage: {
            id: "openlist-root",
            name: "OpenList root",
            type: "openlist",
            // The stored value is exactly the empty provider root.
            rootPath: "",
            readOnly: true,
            enabled: false,
            options: {
              baseUrl: "https://openlist.example",
              tokenEnv: "OPENLIST_TOKEN",
            },
            secretReadiness: [
              { field: "tokenEnv", env: "OPENLIST_TOKEN", state: "UNSET" },
            ],
          },
          active: {
            revisionId: "rev-1",
            version: 3,
            revisionSequence: 2,
            status: "active",
            digest: "digest-1",
          },
          sideEffects: "none",
        });
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("list", { name: "存储清单" });
    await userEvent.click(
      screen.getByRole("button", { name: "编辑 OpenList root" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 openlist-root",
    });
    await userEvent.click(
      within(drawer).getByRole("button", { name: /2\s*连接配置/ }),
    );
    const root = await within(drawer).findByLabelText("根路径 *");
    // The empty provider root is prefilled, not blanked, guessed or rewritten
    // to `/`.
    expect(root).toHaveValue("");
  });

  it("keeps an OpenList `/` root as stored in the prefilled Edit form", async () => {
    const fetchMock = stubInventory([STORAGE_OPENLIST_SLASH]);
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_OPENLIST_SLASH]));
      }
      if (url === "/api/storages/openlist-slash/edit") {
        return jsonResponse({
          storage: {
            id: "openlist-slash",
            name: "OpenList slash",
            type: "openlist",
            // The operator stored `/`; the list labels it as the provider root
            // but the form keeps the exact stored characters.
            rootPath: "/",
            readOnly: true,
            enabled: false,
            options: {
              baseUrl: "https://openlist.example",
              tokenEnv: "OPENLIST_TOKEN",
            },
            secretReadiness: [
              { field: "tokenEnv", env: "OPENLIST_TOKEN", state: "UNSET" },
            ],
          },
          active: {
            revisionId: "rev-1",
            version: 3,
            revisionSequence: 2,
            status: "active",
            digest: "digest-1",
          },
          sideEffects: "none",
        });
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("list", { name: "存储清单" });
    await userEvent.click(
      screen.getByRole("button", { name: "编辑 OpenList slash" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 openlist-slash",
    });
    await userEvent.click(
      within(drawer).getByRole("button", { name: /2\s*连接配置/ }),
    );
    const root = await within(drawer).findByLabelText("根路径 *");
    expect(root).toHaveValue("/");
  });

  it("shows a configuration-unavailable state instead of a manual initialization entry", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          setupRequiredInventory({
            setup: {
              setupRequired: true,
              managedActivation: false,
              recoveryRequired: false,
              health: "SETUP_REQUIRED",
              setupPath: "/configuration",
            },
          }),
        ),
      ),
    );
    authStore.setToken(TOKEN);
    renderApp("/storage");
    expect(await screen.findByText("存储配置暂不可用")).toBeVisible();
    expect(screen.getByText(/当前没有可用的存储配置/)).toBeVisible();
    // The page never asks the administrator to initialize configuration by
    // hand; it keeps the existing configuration troubleshooting entry.
    expect(screen.queryByText(/初始化空配置/)).toBeNull();
    expect(screen.queryByRole("link", { name: "去完成设置" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "打开配置页面排查" }),
    ).toHaveAttribute("href", "/configuration");
  });

  it("gives a read-only administrator the same configuration troubleshooting entry", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          setupRequiredInventory({
            canStartSetup: false,
            canManage: false,
          }),
        ),
      ),
    );
    authStore.setToken(TOKEN);
    renderApp("/storage");
    expect(await screen.findByText("存储配置暂不可用")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "打开配置页面排查" }),
    ).toHaveAttribute("href", "/configuration");
    // No mutation surface is offered to a viewer.
    expect(screen.getByRole("button", { name: "+ 添加存储" })).toBeDisabled();
  });

  it("keeps an existing-but-unavailable Active distinct from an empty Active", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          setupRequiredInventory({
            reason: "unavailable",
            setup: {
              setupRequired: false,
              managedActivation: true,
              recoveryRequired: true,
              health: "UNAVAILABLE",
              setupPath: "/configuration",
            },
          }),
        ),
      ),
    );
    authStore.setToken(TOKEN);
    renderApp("/storage");
    expect(await screen.findByText("存储配置暂不可用")).toBeVisible();
    expect(screen.getByText(/已激活的配置快照暂不可用/)).toBeVisible();
    expect(screen.queryByText("没有存储")).toBeNull();
    expect(screen.queryByRole("link", { name: "去完成设置" })).toBeNull();
  });

  it("keeps a malformed Active distinct from an unavailable one", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          setupRequiredInventory({
            reason: "malformed",
            setup: {
              setupRequired: false,
              managedActivation: true,
              recoveryRequired: false,
              health: "UNAVAILABLE",
              setupPath: "/configuration",
            },
          }),
        ),
      ),
    );
    authStore.setToken(TOKEN);
    renderApp("/storage");
    expect(await screen.findByText("配置快照无法解析")).toBeVisible();
    // The read did not change anything, and the state says so.
    expect(screen.getByText(/已有配置未被本次读取修改/)).toBeVisible();
    expect(screen.queryByRole("link", { name: "去完成设置" })).toBeNull();
  });

  it("keeps configuration troubleshooting read-only and starts no configuration work", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      calls.push([String(input), init]);
      return jsonResponse(setupRequiredInventory());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const setupLink = await screen.findByRole("link", {
      name: "打开配置页面排查",
    });
    expect(setupLink).toHaveAttribute("href", "/configuration");
    // Re-rendering the recovery state only re-reads the inventory; it never
    // issues a Draft, validation, activation or Storage command.
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => {
      expect(
        calls.filter(([url]) => url.startsWith("/api/storages")),
      ).toHaveLength(0);
    });
    for (const [url, init] of calls) {
      expect(`${init?.method ?? "GET"} ${url}`).toMatch(/^GET /);
    }
  });

  it("shows references and runs one automatic zero-mutation check per view", async () => {
    const fetchMock = stubInventory([STORAGE_LOCAL]);
    // Install the detail/check handlers before opening the detail so the first
    // detail read already answers with the exact-Active document.
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/check") && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        expect(Object.keys(body).sort()).toEqual([
          "expectedRevisionId",
          "expectedVersion",
        ]);
        expect(body.expectedVersion).toBe(2);
        expect(body).not.toHaveProperty("expectedDigest");
        return jsonResponse(CHECK_PASSED);
      }
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source")) {
        return jsonResponse(detailPayload(STORAGE_LOCAL));
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("list", { name: "存储清单" });
    await userEvent.click(
      screen.getByRole("button", { name: "查看 Local source" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });
    expect(within(drawer).getByText("引用情况")).toBeVisible();
    // 基本信息 names the stored object itself, and the card keeps one 关闭
    // action in its footer for the whole reading journey.
    expect(within(drawer).getByText("存储")).toBeVisible();
    expect(within(drawer).getByText(/Local source · 本地存储/)).toBeVisible();
    expect(within(drawer).getByRole("button", { name: "关闭" })).toBeVisible();
    expect(within(drawer).getByText("Source")).toBeVisible();
    expect(within(drawer).getByText("source")).toBeVisible();
    expect(within(drawer).getByText("Movies")).toBeVisible();
    expect(within(drawer).getByText("movies")).toBeVisible();
    expect(within(drawer).getByText("已停用")).toBeVisible();
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(
          ([url, init]) =>
            String(url).endsWith("/storage/local-source/check") &&
            (init as RequestInit | undefined)?.method === "POST",
        ),
      ).toHaveLength(1),
    );
    expect(
      within(drawer).queryByRole("button", { name: "运行只读检查" }),
    ).toBeNull();
    expect(
      within(drawer).queryByRole("heading", { name: "连接/读取检查" }),
    ).toBeNull();
    expect(within(drawer).queryByText(/连接\/读取检查结果/)).toBeNull();
    await userEvent.click(
      within(drawer).getByRole("button", { name: "关闭存储详情" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(
      screen.getByRole("button", { name: "查看 Local source" }),
    );
    await screen.findByRole("dialog", { name: "存储详情 Local source" });
    await waitFor(() => expect(storageCheckPosts(fetchMock)).toHaveLength(2));
  });

  it("renders the truthful unavailable state when no Active configuration exists", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(setupRequiredInventory())),
    );
    authStore.setToken(TOKEN);
    renderApp("/storage");
    expect(await screen.findByText("存储配置暂不可用")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "打开配置页面排查" }),
    ).toHaveAttribute("href", "/configuration");
  });

  it("distinguishes a healthy empty inventory from an unavailable configuration", async () => {
    stubInventory([]);
    authStore.setToken(TOKEN);
    renderApp("/storage");
    expect(
      await screen.findByText(
        "当前 Active 配置中没有存储对象。可以添加一个存储。",
      ),
    ).toBeVisible();
    expect(screen.queryByText("存储配置暂不可用")).toBeNull();
    expect(screen.queryByText(/类型筛选/)).toBeNull();
    expect(screen.getByRole("button", { name: "+ 添加存储" })).toBeEnabled();
  });

  it("surfaces a failed check with an actionable, secret-free recovery", async () => {
    const fetchMock = stubInventory([STORAGE_LOCAL]);
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await screen.findByRole("list", { name: "存储清单" });
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.endsWith("/check")) {
        return jsonResponse({
          ...CHECK_PASSED,
          status: "failed",
          current: true,
          failureCategory: "permission_denied",
          message: "Storage root read permission was denied",
          nextAction: "grant read/list permission, then retry",
          operations: [],
        });
      }
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      return jsonResponse(detailPayload(STORAGE_LOCAL));
    });
    await userEvent.click(
      screen.getByRole("button", { name: "查看 Local source" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });
    await within(drawer).findByText("无法读取存储根目录");
    expect(within(drawer).getByText(/请核对根路径和读取权限/)).toBeVisible();
    expect(within(drawer).queryByText(/Storage root read/)).toBeNull();
  });

  it("closes a failed detail read and runs one check after reopening View", async () => {
    let detailReads = 0;
    let resolveRetry: (response: Response) => void = () => {};
    const pendingRetry = new Promise<Response>((resolve) => {
      resolveRetry = resolve;
    });
    const fetchMock = stubInventory([STORAGE_LOCAL]);
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source/check")) {
        return jsonResponse(CHECK_PASSED);
      }
      if (url.endsWith("/storage/local-source")) {
        detailReads += 1;
        if (detailReads === 1) {
          return jsonResponse({ error: { code: "unavailable" } }, 500);
        }
        return detailReads === 2
          ? pendingRetry
          : jsonResponse(detailPayload(STORAGE_LOCAL));
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const view = await screen.findByRole("button", {
      name: "查看 Local source",
    });
    await userEvent.click(view);
    const failed = await screen.findByRole("dialog", { name: "查看存储" });
    expect(storageCheckPosts(fetchMock)).toHaveLength(0);
    const close = within(failed).getByRole("button", { name: "关闭" });
    expect(within(failed).getAllByRole("button")).toEqual([
      within(failed).getByRole("button", { name: "关闭查看存储" }),
      close,
    ]);
    expect(within(failed).getByRole("alert")).toHaveTextContent("加载失败");
    await userEvent.click(close);
    await waitFor(() => expect(failed).not.toBeInTheDocument());
    expect(view).toHaveFocus();
    expect(detailReads).toBe(1);
    await userEvent.click(view);
    expect(detailReads).toBe(2);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(storageCheckPosts(fetchMock)).toHaveLength(0);
    resolveRetry(jsonResponse(detailPayload(STORAGE_LOCAL)));
    await screen.findByRole("dialog", { name: "存储详情 Local source" });
    await waitFor(() => expect(storageCheckPosts(fetchMock)).toHaveLength(1));
    expect(storageCheckPosts(fetchMock)[0]?.[1]).toMatchObject({
      method: "POST",
    });
  });

  it("does not check disabled storage or a principal without check permission", async () => {
    const fetchMock = stubInventory([STORAGE_OPENLIST_ROOT, STORAGE_LOCAL]);
    let currentId = "openlist-root";
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        const canManage = currentId === "openlist-root";
        return jsonResponse({
          ...(inventoryPayload([
            STORAGE_OPENLIST_ROOT,
            STORAGE_LOCAL,
          ]) as Record<string, unknown>),
          canManage,
        });
      }
      if (url.endsWith(`/storage/${currentId}`)) {
        const storage =
          currentId === "openlist-root" ? STORAGE_OPENLIST_ROOT : STORAGE_LOCAL;
        return jsonResponse(
          detailPayload(storage, {
            actions: {
              check: {
                available: false,
                reason: "manage_configuration is required",
                method: null,
                path: null,
                sideEffects: "none",
                durableOutcome: null,
                nextAction: "use a principal with manage_configuration",
              },
            },
          }),
        );
      }
      return jsonResponse(CHECK_PASSED);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "查看 OpenList root" }),
    );
    await screen.findByRole("dialog", { name: "存储详情 OpenList root" });
    expect(storageCheckPosts(fetchMock, "openlist-root")).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "关闭存储详情" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    currentId = "local-source";
    await userEvent.click(
      screen.getByRole("button", { name: "查看 Local source" }),
    );
    await screen.findByRole("dialog", { name: "存储详情 Local source" });
    expect(storageCheckPosts(fetchMock)).toHaveLength(0);
  });

  it("updates declared capabilities from the authoritative detail after checking", async () => {
    let checked = false;
    let releaseCheck: (response: Response) => void = () => {};
    const checkResponse = new Promise<Response>((resolve) => {
      releaseCheck = resolve;
    });
    const unknownCapabilities = {
      ...STORAGE_LOCAL,
      capabilities: Object.fromEntries(
        Object.keys(STORAGE_LOCAL.capabilities).map((key) => [key, false]),
      ),
      capabilitiesKnown: false,
      writeCapabilitySource: "unknown",
    };
    const fetchMock = stubInventory([STORAGE_LOCAL]);
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source/check")) {
        checked = true;
        return checkResponse;
      }
      if (url.endsWith("/storage/local-source")) {
        return jsonResponse(
          detailPayload(checked ? STORAGE_LOCAL : unknownCapabilities),
        );
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "查看 Local source" }),
    );
    const card = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });
    expect(within(card).getByText("暂无适配器能力声明")).toBeVisible();
    releaseCheck(jsonResponse(CHECK_PASSED));
    await within(card).findByText("移动");
    expect(within(card).queryByText("暂无适配器能力声明")).toBeNull();
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
  });

  it("refuses a detail from a different Active and rereads the current filter", async () => {
    const fetchMock = stubInventory([STORAGE_LOCAL]);
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source")) {
        return jsonResponse(
          detailPayload(STORAGE_LOCAL, {
            activeConfiguration: {
              revisionId: "rev-2",
              version: 4,
              revisionSequence: 3,
              status: "active",
            },
          }),
        );
      }
      return jsonResponse(CHECK_PASSED);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "查看 Local source" }),
    );
    const card = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });
    await within(card).findByText("存储配置已更新");
    expect(storageCheckPosts(fetchMock)).toHaveLength(0);
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([url]) =>
          String(url).startsWith(INVENTORY_PATH),
        ).length,
      ).toBeGreaterThanOrEqual(2),
    );
  });

  it("warns and rereads the original filter when the check read-back sees a successor Active", async () => {
    let resolveCheck: (response: Response) => void = () => {};
    const checkResponse = new Promise<Response>((resolve) => {
      resolveCheck = resolve;
    });
    let detailReads = 0;
    let inventoryReads = 0;
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        inventoryReads += 1;
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source/check")) return checkResponse;
      if (url.endsWith("/storage/local-source")) {
        detailReads += 1;
        return jsonResponse(
          detailReads === 1
            ? detailPayload(STORAGE_LOCAL)
            : detailPayload(STORAGE_LOCAL, {
                activeConfiguration: {
                  revisionId: "rev-2",
                  version: 4,
                  revisionSequence: 3,
                  status: "active",
                },
              }),
        );
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await screen.findByRole("heading", { name: "存储管理" });
    await waitFor(() => expect(inventoryReads).toBeGreaterThanOrEqual(1));

    await userEvent.click(
      screen.getByRole("button", { name: "查看 Local source" }),
    );
    const card = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });
    await waitFor(() => expect(storageCheckPosts(fetchMock)).toHaveLength(1));
    const inventoryBeforeReadback = inventoryReads;

    // The check completes on the old Active, but its detail read-back has
    // already observed a successor published in between.
    resolveCheck(jsonResponse(CHECK_PASSED));
    await within(card).findByText("存储配置已更新");
    await waitFor(() =>
      expect(inventoryReads).toBeGreaterThan(inventoryBeforeReadback),
    );
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
  });

  it("reconciles old or missing evidence without another check until newer proof arrives", async () => {
    const oldEvidence = detailEvidence("2026-12-01T08:00:00Z");
    const newEvidence = detailEvidence("2026-12-01T08:01:00Z");
    let evidence: ReturnType<typeof detailEvidence> | null = oldEvidence;
    const fetchMock = stubInventory([STORAGE_LOCAL]);
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source/check")) {
        throw new Error("controlled lost response");
      }
      if (url.endsWith("/storage/local-source")) {
        return jsonResponse(
          detailPayload({ ...STORAGE_LOCAL, latestCheck: evidence }),
        );
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const view = async () => {
      await userEvent.click(
        await screen.findByRole("button", { name: "查看 Local source" }),
      );
      return screen.findByRole("dialog", { name: "存储详情 Local source" });
    };
    const close = async () => {
      await userEvent.click(
        screen.getByRole("button", { name: "关闭存储详情" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    };

    const first = await view();
    await within(first).findByText("暂未收到读取结果");
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
    await close();

    const old = await view();
    await within(old).findByText("暂未收到读取结果");
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
    await close();

    evidence = null;
    const missing = await view();
    await within(missing).findByText("暂未收到读取结果");
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
    await close();

    evidence = newEvidence;
    const current = await view();
    await waitFor(() =>
      expect(within(current).queryByText("暂未收到读取结果")).toBeNull(),
    );
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
  });

  it("reconciles a server-marked unsafe result before any later check", async () => {
    const failedEvidence = {
      ...detailEvidence("2026-12-01T08:02:00Z", "failed"),
      retrySafe: false,
    };
    let checked = false;
    const fetchMock = stubInventory([STORAGE_LOCAL]);
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source/check")) {
        checked = true;
        return jsonResponse({
          ...CHECK_PASSED,
          status: "failed",
          failureCategory: "unknown",
          retrySafe: false,
        });
      }
      if (url.endsWith("/storage/local-source")) {
        return jsonResponse(
          detailPayload({
            ...STORAGE_LOCAL,
            latestCheck: checked ? failedEvidence : null,
          }),
        );
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "查看 Local source" }),
    );
    const first = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });
    await within(first).findByText("暂未收到读取结果");
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
    await userEvent.click(
      within(first).getByRole("button", { name: "关闭存储详情" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await userEvent.click(
      screen.getByRole("button", { name: "查看 Local source" }),
    );
    const reconciled = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });
    await within(reconciled).findByText("无法读取存储根目录");
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);

    // The unsafe record keeps its resend limit: reopening again only
    // reconciles through the view's own detail read and never POSTs.
    await userEvent.click(
      within(reconciled).getByRole("button", { name: "关闭存储详情" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(
      screen.getByRole("button", { name: "查看 Local source" }),
    );
    const blocked = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });
    await within(blocked).findByText("无法读取存储根目录");
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
    // The resend limit is a live restriction, not a finished failure: the
    // retained record stays so a reload of this tab inherits it instead of
    // admitting a second check for the same account, Storage and Active.
    expect(JSON.stringify(window.sessionStorage)).toContain(
      "mediaflow.storage.detail-check",
    );
  });

  it("keeps a proxy-hidden check receipt unknown and reconciles it without a second check", async () => {
    let checked = 0;
    let evidence: ReturnType<typeof detailEvidence> | null = null;
    const fetchMock = stubInventory([STORAGE_LOCAL]);
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source/check")) {
        checked += 1;
        if (checked === 1) {
          // The server completed the check and persisted its evidence, but
          // the proxy replaced the receipt with an HTML 502.
          evidence = detailEvidence("2026-12-01T08:05:00Z");
          return new Response("<p>Bad Gateway</p>", {
            status: 502,
            headers: { "Content-Type": "text/html" },
          });
        }
        return jsonResponse(CHECK_PASSED);
      }
      if (url.endsWith("/storage/local-source")) {
        // The evidence lives inside the Storage body, like the real detail
        // document (`payload.storage.latestCheck`).
        return jsonResponse(
          detailPayload({ ...STORAGE_LOCAL, latestCheck: evidence }),
        );
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const view = async () => {
      await userEvent.click(
        await screen.findByRole("button", { name: "查看 Local source" }),
      );
      return screen.findByRole("dialog", { name: "存储详情 Local source" });
    };
    const close = async () => {
      await userEvent.click(
        screen.getByRole("button", { name: "关闭存储详情" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    };

    const first = await view();
    await within(first).findByText("暂未收到读取结果");
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
    await close();

    // Reopening reconciles through its own detail read: the persisted
    // evidence explains the outcome and no second check is sent.
    const second = await view();
    await within(second).findByText("基本信息");
    await waitFor(() =>
      expect(within(second).queryByText("暂未收到读取结果")).toBeNull(),
    );
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
  });

  it("admits no new check when the detail already holds an unsafe record for this Active", async () => {
    // The server recorded an outcome it forbids re-running for this exact
    // Active — for example evidence written by another tab of the same
    // account. A fresh View must adopt it as its conclusion instead of
    // POSTing again.
    const unsafeEvidence = {
      ...detailEvidence("2026-12-01T09:00:00Z", "failed"),
      failureCategory: "read_only_violation",
      retrySafe: false,
    };
    const fetchMock = stubInventory([STORAGE_LOCAL]);
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source")) {
        return jsonResponse(
          detailPayload({ ...STORAGE_LOCAL, latestCheck: unsafeEvidence }),
        );
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const view = async () => {
      await userEvent.click(
        await screen.findByRole("button", { name: "查看 Local source" }),
      );
      return screen.findByRole("dialog", { name: "存储详情 Local source" });
    };
    const close = async () => {
      await userEvent.click(
        screen.getByRole("button", { name: "关闭存储详情" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    };

    const first = await view();
    await within(first).findByText("存储读取检查未完成");
    expect(storageCheckPosts(fetchMock)).toHaveLength(0);
    await close();

    const second = await view();
    await within(second).findByText("存储读取检查未完成");
    expect(storageCheckPosts(fetchMock)).toHaveLength(0);
    expect(JSON.stringify(window.sessionStorage)).toContain(
      "mediaflow.storage.detail-check",
    );
  });

  it("hands the check read-back to the card reopened while the check is in flight", async () => {
    let resolveCheck: (response: Response) => void = () => {};
    const checkResponse = new Promise<Response>((resolve) => {
      resolveCheck = resolve;
    });
    let checkCompleted = false;
    let detailReads = 0;
    const unknownCapabilities = {
      ...STORAGE_LOCAL,
      capabilities: Object.fromEntries(
        Object.keys(STORAGE_LOCAL.capabilities).map((key) => [key, false]),
      ),
      capabilitiesKnown: false,
      writeCapabilitySource: "unknown",
    };
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source/check")) {
        return checkResponse;
      }
      if (url.endsWith("/storage/local-source")) {
        detailReads += 1;
        return jsonResponse(
          detailPayload(checkCompleted ? STORAGE_LOCAL : unknownCapabilities),
        );
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const view = async () => {
      await userEvent.click(
        await screen.findByRole("button", { name: "查看 Local source" }),
      );
      return screen.findByRole("dialog", { name: "存储详情 Local source" });
    };
    const close = async () => {
      await userEvent.click(
        screen.getByRole("button", { name: "关闭存储详情" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    };

    const first = await view();
    await within(first).findByText("暂无适配器能力声明");
    await waitFor(() => expect(storageCheckPosts(fetchMock)).toHaveLength(1));
    await close();

    // The reopened card reuses the one in-flight check and still shows its
    // own pre-check read.
    const second = await view();
    expect(within(second).getByText("基本信息")).toBeVisible();
    expect(within(second).queryByText("正在读取存储")).toBeNull();
    await within(second).findByText("暂无适配器能力声明");

    checkCompleted = true;
    resolveCheck(jsonResponse(CHECK_PASSED));

    // The authoritative read-back of that single check reaches the card that
    // is open now: the declared capabilities appear without a second POST.
    await within(second).findByText("移动");
    expect(within(second).queryByText("暂无适配器能力声明")).toBeNull();
    expect(within(second).queryByText("正在读取存储")).toBeNull();
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
    expect(detailReads).toBe(3);
  });

  it("warns the reopened card and rereads the filter when the read-back sees a successor Active", async () => {
    let resolveCheck: (response: Response) => void = () => {};
    const checkResponse = new Promise<Response>((resolve) => {
      resolveCheck = resolve;
    });
    let successor = false;
    let inventoryReads = 0;
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        inventoryReads += 1;
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source/check")) {
        return checkResponse;
      }
      if (url.endsWith("/storage/local-source")) {
        return jsonResponse(
          successor
            ? detailPayload(STORAGE_LOCAL, {
                activeConfiguration: {
                  revisionId: "rev-2",
                  version: 4,
                  revisionSequence: 3,
                  status: "active",
                },
              })
            : detailPayload(STORAGE_LOCAL),
        );
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const view = async () => {
      await userEvent.click(
        await screen.findByRole("button", { name: "查看 Local source" }),
      );
      return screen.findByRole("dialog", { name: "存储详情 Local source" });
    };
    const close = async () => {
      await userEvent.click(
        screen.getByRole("button", { name: "关闭存储详情" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    };

    const first = await view();
    expect(within(first).getByText("基本信息")).toBeVisible();
    expect(within(first).queryByText("正在读取存储")).toBeNull();
    await waitFor(() => expect(storageCheckPosts(fetchMock)).toHaveLength(1));
    await close();

    // The successor is published while the reopened card still reads the
    // Active the in-flight check was bound to.
    const second = await view();
    expect(within(second).getByText("基本信息")).toBeVisible();
    expect(within(second).queryByText("正在读取存储")).toBeNull();
    const inventoryBeforeReadback = inventoryReads;
    successor = true;
    resolveCheck(jsonResponse(CHECK_PASSED));

    await within(second).findByText("存储配置已更新");
    await waitFor(() =>
      expect(inventoryReads).toBeGreaterThan(inventoryBeforeReadback),
    );
    // The old receipt never triggers a check for the successor version.
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
  });

  it("warns and rereads the inventory when the check read-back finds the Storage removed", async () => {
    let removed = false;
    let resolveCheck: (response: Response) => void = () => {};
    const checkResponse = new Promise<Response>((resolve) => {
      resolveCheck = resolve;
    });
    let inventoryReads = 0;
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        inventoryReads += 1;
        return jsonResponse(inventoryPayload(removed ? [] : [STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source/check")) {
        return checkResponse;
      }
      if (url.endsWith("/storage/local-source")) {
        if (removed) {
          return jsonResponse({ error: { code: "not_found" } }, 404);
        }
        return jsonResponse(detailPayload(STORAGE_LOCAL));
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "查看 Local source" }),
    );
    const card = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });
    await waitFor(() => expect(storageCheckPosts(fetchMock)).toHaveLength(1));
    const inventoryBeforeReadback = inventoryReads;

    // Another session removes the unreferenced Storage while this check is
    // in flight; the check itself already completed against the old object.
    removed = true;
    resolveCheck(jsonResponse(CHECK_PASSED));

    await within(card).findByText("存储已不在当前配置中");
    await waitFor(() =>
      expect(inventoryReads).toBeGreaterThan(inventoryBeforeReadback),
    );
    // The refreshed original filter no longer offers the removed row, so
    // closing cannot reselect it.
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "查看 Local source" }),
      ).toBeNull(),
    );
    await userEvent.click(
      within(card).getByRole("button", { name: "关闭存储详情" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.queryByRole("button", { name: "查看 Local source" }),
    ).toBeNull();
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
  });

  it("keeps narrow-screen and keyboard operation reachable", async () => {
    stubInventory([STORAGE_LOCAL]);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("list", { name: "存储清单" });
    // No provider summary block stands between the header and the table, while
    // the table's 查看 action stays operable and the topbar keeps no keyword
    // input.
    expect(screen.queryByRole("list", { name: "存储类型汇总" })).toBeNull();
    const viewButton = screen.getByRole("button", {
      name: "查看 Local source",
    });
    expect(viewButton.tagName).toBe("BUTTON");
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByText("备注")).toBeNull();
  });
});
