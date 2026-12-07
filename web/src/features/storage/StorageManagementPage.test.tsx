import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";
import { renderApp } from "../../../tests/utils";

/**
 * Component/router proof for the V2 Storage management journey (Slice 39,
 * Task 39.1). Payloads mirror the real Python contract proved by
 * `tests/test_v2_storage_operations.py`. No production service is involved.
 */

const TOKEN = "storage-page-token";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const STORAGE_LOCAL = {
  id: "local-source",
  name: "Local source",
  type: "local",
  family: "local",
  enabled: true,
  readOnly: false,
  location: { kind: "local", rootPath: "/media/incoming" },
  capabilities: {
    can_move: true,
    can_copy: true,
    can_delete: true,
    can_hard_link: true,
    can_soft_link: false,
  },
  capabilitiesKnown: true,
  writeCapabilitySource: "configured_storage_abstraction",
  writeCapabilityProbe: "not_run",
  secretReadiness: [],
  references: {
    total: 2,
    items: [],
    truncated: false,
    resourceLibraries: 1,
    mediaLibraries: 1,
    countedInBreakdown: 2,
  },
};

/**
 * A saved, disabled, unreferenced OpenList object rooted at the provider
 * service root. The backend stores and projects `rootPath: ""` verbatim, so this
 * is the response shape a real checked Save produces.
 */
const STORAGE_OPENLIST_ROOT = {
  id: "openlist-root",
  name: "OpenList root",
  type: "openlist",
  family: "openlist",
  enabled: false,
  readOnly: true,
  location: {
    kind: "remote",
    rootPath: "",
    endpoint: "https://openlist.example",
  },
  capabilities: {
    can_move: false,
    can_copy: false,
    can_delete: false,
    can_hard_link: false,
    can_soft_link: false,
  },
  capabilitiesKnown: false,
  writeCapabilitySource: "unknown",
  writeCapabilityProbe: "not_run",
  secretReadiness: [
    { field: "tokenEnv", env: "OPENLIST_TOKEN", state: "UNSET" },
  ],
  references: {
    total: 0,
    items: [],
    truncated: false,
    resourceLibraries: 0,
    mediaLibraries: 0,
    countedInBreakdown: 0,
  },
};

/** An OpenList object whose service root was saved as an explicit `/`. */
const STORAGE_OPENLIST_SLASH = {
  ...STORAGE_OPENLIST_ROOT,
  id: "openlist-slash",
  name: "OpenList slash",
  location: { ...STORAGE_OPENLIST_ROOT.location, rootPath: "/" },
};

const STORAGE_R2 = {
  id: "r2-media",
  name: "R2 media",
  type: "r2",
  family: "s3",
  enabled: true,
  readOnly: true,
  location: {
    kind: "remote",
    rootPath: "media",
    bucket: "media",
    endpoint: "https://r2.example",
  },
  capabilities: {
    can_move: false,
    can_copy: false,
    can_delete: false,
    can_hard_link: false,
    can_soft_link: false,
  },
  capabilitiesKnown: true,
  writeCapabilitySource: "configured_storage_abstraction",
  writeCapabilityProbe: "not_run",
  secretReadiness: [
    { field: "accessKeyEnv", env: "MF_R2_ACCESS", state: "SET" },
  ],
  references: {
    total: 0,
    items: [],
    truncated: false,
    resourceLibraries: 0,
    mediaLibraries: 0,
    countedInBreakdown: 0,
  },
};

/**
 * A valid Active Storage that only exists beyond the first bounded page of an
 * over-limit configuration. The provider filter and explicit continuation
 * must still reach it through the server-applied query.
 */
const STORAGE_BEYOND_PAGE = {
  id: "local-beyond-page",
  name: "Local beyond page",
  type: "local",
  family: "local",
  enabled: true,
  readOnly: false,
  location: { kind: "local", rootPath: "/media/beyond-page" },
  capabilities: {
    can_move: true,
    can_copy: true,
    can_delete: true,
    can_hard_link: true,
    can_soft_link: false,
  },
  capabilitiesKnown: false,
  writeCapabilitySource: "unknown",
  writeCapabilityProbe: "not_run",
  secretReadiness: [],
  references: {
    total: 0,
    items: [],
    truncated: false,
    resourceLibraries: 0,
    mediaLibraries: 0,
    countedInBreakdown: 0,
  },
};

/**
 * The settled setup authority for an instance that already has a managed
 * Active: first setup is closed, and the fixed V1 route is still advertised
 * for the recovery paths that need it.
 */
const SETTLED_SETUP = {
  setupRequired: false,
  managedActivation: true,
  recoveryRequired: false,
  health: "HEALTHY",
  setupPath: "/configuration",
};

function inventoryPayload(items: unknown[]): unknown {
  return {
    available: true,
    reason: null,
    authority: "MANAGED",
    active: {
      revisionId: "rev-1",
      version: 3,
      revisionSequence: 2,
      status: "active",
    },
    items,
    total: items.length,
    matched: items.length,
    truncated: false,
    returned: items.length,
    hasMore: false,
    nextAfter: null,
    families: items.some(
      (item) => (item as { family?: string }).family === "s3",
    )
      ? { local: 1, s3: 1 }
      : { local: items.length },
    canManage: true,
    canStartSetup: true,
    setup: SETTLED_SETUP,
  };
}

const INVENTORY_PATH = "/api/operations/storage-management/inventory";

/**
 * The read a management-only instance with no managed runtime returns: setup
 * is genuinely outstanding, no Draft exists yet, and the fixed V1 route is the
 * recovery path. `canStartSetup` is the backend-authoritative permission.
 */
function setupRequiredInventory(
  overrides: Record<string, unknown> = {},
): unknown {
  return {
    available: false,
    reason: "no_active",
    authority: null,
    active: null,
    items: [],
    total: 0,
    matched: 0,
    truncated: false,
    returned: 0,
    hasMore: false,
    nextAfter: null,
    families: {},
    canManage: false,
    canStartSetup: true,
    setup: {
      setupRequired: true,
      managedActivation: false,
      recoveryRequired: false,
      health: "SETUP_REQUIRED",
      setupPath: "/configuration",
    },
    actions: {
      check: {
        available: false,
        reason: "no managed Active configuration exists",
        method: "POST",
        path: null,
        sideEffects: "none",
        durableOutcome: null,
        nextAction: "complete managed configuration setup",
        requiresConfirmation: false,
      },
    },
    ...overrides,
  };
}

/** A legal over-limit Active inventory: one bounded page of six Local rows. */
function overLimitInventoryPayload(): unknown {
  const items = Array.from({ length: 4 }, (_value, index) => ({
    ...STORAGE_LOCAL,
    id: `local-${index}`,
    name: `Local ${index}`,
  }));
  return {
    ...(inventoryPayload(items) as Record<string, unknown>),
    total: 105,
    matched: 105,
    returned: 4,
    truncated: true,
    hasMore: true,
    nextAfter: "local-3",
    families: { local: 102, smb: 1, openlist: 1, s3: 1 },
  };
}

/** Detail references are per-library entries, unlike the inventory counts. */
const REFERENCE_ENTRIES: Record<
  string,
  {
    resourceLibraries: unknown[];
    mediaLibraries: unknown[];
    total: number;
    truncated: boolean;
  }
> = {
  "local-source": {
    resourceLibraries: [
      { id: "source", name: "Source", enabled: true, path: "Media" },
    ],
    mediaLibraries: [
      { id: "movies", name: "Movies", enabled: false, path: "Archive" },
    ],
    total: 2,
    truncated: false,
  },
  "r2-media": {
    resourceLibraries: [],
    mediaLibraries: [],
    total: 0,
    truncated: false,
  },
};

function detailPayload(storage: unknown, extra: Record<string, unknown> = {}) {
  return {
    storage,
    references: REFERENCE_ENTRIES[(storage as { id: string }).id] ?? {
      resourceLibraries: [],
      mediaLibraries: [],
      total: 0,
      truncated: false,
    },
    latestCheck: null,
    activeConfiguration: {
      revisionId: "rev-1",
      version: 3,
      revisionSequence: 2,
      status: "active",
    },
    actions: {
      check: {
        available: true,
        reason: null,
        method: "POST",
        path:
          "/api/operations/storage-management/storage/" +
          (storage as { id: string }).id +
          "/check",
        sideEffects: "none",
        durableOutcome: "bounded evidence persisted",
        nextAction: "run the read-only check",
      },
    },
    writeCapabilityNote: "a read check never proves write access",
    ...extra,
  };
}

const CHECK_PASSED = {
  storageId: "local-source",
  status: "passed",
  current: true,
  stale: false,
  staleReason: null,
  operations: ["stat:root", "list:root"],
  attemptedOperations: ["stat:root", "list:root"],
  failureCategory: null,
  message: null,
  nextAction: "review the read-only evidence",
  sideEffects: "none",
  retrySafe: true,
  capabilityProbe: "not_run",
};

function storageCheckPosts(
  fetchMock: ReturnType<typeof vi.fn>,
  storageId = "local-source",
): unknown[][] {
  return fetchMock.mock.calls.filter(
    ([url, init]) =>
      String(url).endsWith(`/storage/${storageId}/check`) &&
      (init as RequestInit | undefined)?.method === "POST",
  ) as unknown[][];
}

function detailEvidence(checkedAt: string, status = "passed") {
  return {
    revisionId: "rev-1",
    revisionVersion: 3,
    status,
    checkedAt,
    actor: "operator",
    storageId: STORAGE_LOCAL.id,
    storageType: STORAGE_LOCAL.type,
    readOnly: STORAGE_LOCAL.readOnly,
    capabilities: STORAGE_LOCAL.capabilities,
    operations: status === "passed" ? ["stat:root", "list:root"] : [],
    attemptedOperations: ["stat:root", "list:root"],
    secretReadiness: [],
    durationMs: 4,
    failureCategory: status === "passed" ? null : "permission_denied",
    message: null,
    nextAction: null,
    stale: false,
    current: true,
    staleReason: null,
    sideEffects: "none",
    retrySafe: true,
  };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  cleanup();
  authStore.clearToken();
  authStore.clearIntendedPath();
  vi.unstubAllGlobals();
});

function stubInventory(items: unknown[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: string) => {
    const url = String(input);
    if (url.startsWith(INVENTORY_PATH)) {
      return jsonResponse(inventoryPayload(items));
    }
    return jsonResponse({ error: { code: "not_found" } }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function lastInventoryUrl(fetchMock: ReturnType<typeof vi.fn>): string {
  const calls = fetchMock.mock.calls as unknown as [string][];
  const match = [...calls]
    .reverse()
    .find(([url]) => String(url).startsWith(INVENTORY_PATH));
  return String(match?.[0] ?? "");
}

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

    // Six columns in Contract order, with name above ID in the first cell.
    const table = screen.getByRole("table");
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((header) => header.textContent)).toEqual([
      "名称",
      "类型",
      "根路径 / 位置",
      "状态",
      "引用情况",
      "操作",
    ]);
    const firstRow = within(table).getAllByRole("row")[1];
    expect(within(firstRow).getByText("Local source")).toBeVisible();
    expect(within(firstRow).getByText("local-source")).toBeVisible();
    // The type column still carries the provider identity.
    expect(within(firstRow).getByText("本地存储")).toBeVisible();
    // Enabled state is shown but the write probe note is honest.
    expect(within(firstRow).getByText("已启用")).toBeVisible();
    expect(within(firstRow).getByText("资源库 1")).toBeVisible();
    expect(within(firstRow).getByText("媒体库 1")).toBeVisible();
    expect(within(firstRow).getByRole("button", { name: "查看 Local source" }));
  });

  it("renders every bounded entry without a shared keyword request", async () => {
    const fetchMock = stubInventory([STORAGE_LOCAL, STORAGE_R2]);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("heading", { name: "存储管理" });
    const table = await screen.findByRole("table");
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.getAllByRole("row")).toHaveLength(3);
    expect(within(table).getByText("Local source")).toBeVisible();
    expect(within(table).getByText("R2 media")).toBeVisible();
    expect(lastInventoryUrl(fetchMock)).toBe(INVENTORY_PATH);
  });

  it("discloses truncation, pages the unfiltered inventory and returns to the first page", async () => {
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
      // The explicit continuation returns the last configured Storage.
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
    await screen.findByRole("table");

    // No provider summary block and no type filter entry exist above the list.
    expect(screen.queryByRole("list", { name: "存储类型汇总" })).toBeNull();

    // Truncation is disclosed honestly instead of implying a complete list.
    const scopeNote = await screen.findByText(/当前显示 4 \/ 105 个存储/);
    expect(scopeNote).toBeVisible();
    expect(screen.getByText(/Active 配置中共有 105/)).toBeVisible();
    expect(lastInventoryUrl(fetchMock)).toBe(INVENTORY_PATH);

    // Explicit bounded continuation reaches the object beyond the page.
    await userEvent.click(screen.getByRole("button", { name: "继续显示更多" }));
    await waitFor(() => {
      expect(lastInventoryUrl(fetchMock)).toContain("after=local-3");
      expect(
        within(screen.getAllByRole("row")[1]).getByText(
          STORAGE_BEYOND_PAGE.name,
        ),
      ).toBeVisible();
    });

    // The continuation page is the complete remaining set, so the truncation
    // disclosure honestly disappears instead of implying there is more.
    await waitFor(() => {
      expect(screen.queryByText(/当前显示 4 \/ 105 个存储/)).toBeNull();
    });

    // The last page has no further page but keeps the cursor decided return to
    // the first batch, so a Storage reached from it is never a one-way trip.
    const returnToFirst = screen.getByRole("button", { name: "返回第一页" });
    expect(screen.getAllByRole("row")).toHaveLength(2);
    await userEvent.click(returnToFirst);
    expect(await screen.findByText("Local 0")).toBeVisible();
    expect(lastInventoryUrl(fetchMock)).toBe(INVENTORY_PATH);
    expect(screen.queryByRole("button", { name: "返回第一页" })).toBeNull();

    // The dashboard never reintroduced the independent API keyword or family
    // contracts: the Web surface asks only for the bounded page cursor.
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
    await screen.findByRole("table");

    // No provider summary, pressed control, keyboard stop or "all types" entry
    // exists, while both rows stay managed from the table.
    expect(screen.queryByRole("list", { name: "存储类型汇总" })).toBeNull();
    expect(screen.queryByRole("button", { name: "全部类型" })).toBeNull();
    expect(
      within(screen.getAllByRole("row")[1]).getByText("Local source"),
    ).toBeVisible();
    expect(
      within(screen.getAllByRole("row")[2]).getByText("R2 media"),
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

  it("labels the previous page while a continuation read is pending", async () => {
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
    await screen.findByRole("table");

    await userEvent.click(screen.getByRole("button", { name: "继续显示更多" }));

    // The previous page stays readable and is labelled as a pending update
    // instead of being presented as the continuation's own result.
    expect(await screen.findByText("正在更新清单。")).toBeVisible();
    expect(screen.getByText("Local 0")).toBeVisible();
    expect(screen.queryByText(STORAGE_BEYOND_PAGE.name)).toBeNull();

    releaseNext();
    expect(await screen.findByText(STORAGE_BEYOND_PAGE.name)).toBeVisible();
    expect(screen.queryByText("正在更新清单。")).toBeNull();
    expect(lastInventoryUrl(fetchMock)).toContain("after=local-3");
  });

  it("returns to the first page from a last page emptied by its own removals", async () => {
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

    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", { name: "继续显示更多" }));
    await waitFor(() =>
      expect(lastInventoryUrl(fetchMock)).toContain("after=local-3"),
    );

    // The empty page offers no false Add guidance, but the cursor still makes
    // the first page reachable.
    await waitFor(() => expect(screen.queryByRole("table")).toBeNull());
    expect(screen.queryByText("没有存储")).toBeNull();
    const returnToFirst = screen.getByRole("button", { name: "返回第一页" });
    expect(screen.queryByRole("button", { name: "继续显示更多" })).toBeNull();

    await userEvent.click(returnToFirst);
    expect(await screen.findByText("Local 0")).toBeVisible();
    expect(lastInventoryUrl(fetchMock)).toBe(INVENTORY_PATH);
    expect(screen.queryByRole("button", { name: "返回第一页" })).toBeNull();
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
    await screen.findByRole("table");
    // The valid Local row is still listed: the empty root hid nothing.
    expect(screen.getByText("Local source")).toBeVisible();
    expect(screen.getByText("OpenList root")).toBeVisible();
    // An empty root and a stored `/` name the same OpenList service root, so
    // the list shows that one truth for both entries instead of repeating a
    // `/` that reads like a subdirectory.
    expect(
      screen.getAllByText("https://openlist.example / 提供商根目录"),
    ).toHaveLength(2);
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

    await screen.findByRole("heading", { name: "存储管理" });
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

    await screen.findByRole("heading", { name: "存储管理" });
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

  it("offers the current initialization path instead of a resumable draft", async () => {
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
    expect(
      await screen.findByText(/请在现有配置页初始化空配置或导入完整配置/),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "去完成设置" })).toHaveAttribute(
      "href",
      "/configuration?returnTo=storage",
    );
  });

  it("gives a viewer administrator guidance instead of a setup control", async () => {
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
    expect(await screen.findByText(/没有管理配置的权限/)).toBeVisible();
    // The read-only principal is never shown a control it cannot use, but is
    // still told exactly where the workflow lives.
    expect(screen.queryByRole("link", { name: "去完成设置" })).toBeNull();
    expect(screen.getByRole("link", { name: "查看设置页面" })).toHaveAttribute(
      "href",
      "/configuration?returnTo=storage",
    );
    // No mutation surface is offered to a viewer.
    expect(screen.getByRole("button", { name: "+ 添加存储" })).toBeDisabled();
  });

  it("keeps an existing-but-unavailable Active distinct from first setup", async () => {
    // Repeating initialization would be wrong here: a managed Active was
    // already published, so this is a temporary unavailability.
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
    expect(await screen.findByText("已激活配置暂不可用")).toBeVisible();
    // The state states what did not happen; it never offers to start over.
    expect(screen.getByText(/这不是首次设置/)).toBeVisible();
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

  it("keeps navigation into setup read-only and starts no configuration work", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      calls.push([String(input), init]);
      return jsonResponse(setupRequiredInventory());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const setupLink = await screen.findByRole("link", { name: "去完成设置" });
    expect(setupLink).toHaveAttribute(
      "href",
      "/configuration?returnTo=storage",
    );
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

    await screen.findByRole("heading", { name: "存储管理" });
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

  it("renders the truthful setup handoff when no Active configuration exists", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(setupRequiredInventory())),
    );
    authStore.setToken(TOKEN);
    renderApp("/storage");
    expect(await screen.findByText("尚未完成首次设置")).toBeVisible();
    // The recovery handoff the empty state previously lacked: one explicit
    // action that continues the existing V1 setup workflow.
    const setupLink = screen.getByRole("link", { name: "去完成设置" });
    expect(setupLink).toHaveAttribute(
      "href",
      "/configuration?returnTo=storage",
    );
  });

  it("distinguishes a healthy empty inventory from the setup state", async () => {
    stubInventory([]);
    authStore.setToken(TOKEN);
    renderApp("/storage");
    expect(
      await screen.findByText(
        "当前 Active 配置中没有存储对象。可以添加一个存储。",
      ),
    ).toBeVisible();
    expect(screen.queryByText("尚未完成首次设置")).toBeNull();
    expect(screen.queryByText(/类型筛选/)).toBeNull();
    expect(screen.getByRole("button", { name: "+ 添加存储" })).toBeEnabled();
  });

  it("surfaces a failed check with an actionable, secret-free recovery", async () => {
    const fetchMock = stubInventory([STORAGE_LOCAL]);
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await screen.findByRole("heading", { name: "存储管理" });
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

    await screen.findByRole("heading", { name: "存储管理" });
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

// ---------------------------------------------------------------------------
// Task 39.2 — typed Add/Edit drawer through the checked Active Save command.

/** A third bounded Active Storage whose provider form has real fields. */
const STORAGE_SMB = {
  id: "nas-media",
  name: "NAS 媒体",
  type: "smb",
  rootPath: "media",
  family: "smb",
  enabled: true,
  readOnly: false,
  location: {
    kind: "remote",
    rootPath: "media",
    host: "nas.example",
    share: "media",
  },
  capabilities: {
    can_move: true,
    can_copy: true,
    can_delete: true,
    can_hard_link: false,
    can_soft_link: false,
  },
  capabilitiesKnown: false,
  writeCapabilitySource: "unknown",
  writeCapabilityProbe: "not_run",
  secretReadiness: [
    { field: "usernameEnv", env: "MF_NAS_USER", state: "SET" },
    { field: "passwordEnv", env: "MF_NAS_PASSWORD", state: "UNSET" },
  ],
  references: {
    total: 1,
    items: [],
    truncated: false,
    resourceLibraries: 1,
    mediaLibraries: 0,
    countedInBreakdown: 1,
  },
};

function commandInventoryPayload(
  items: unknown[],
  canManage = true,
  revisionId = "rev-1",
) {
  const families: Record<string, number> = {};
  for (const item of items) {
    const family = (item as { family: string }).family;
    families[family] = (families[family] ?? 0) + 1;
  }
  return {
    available: true,
    reason: null,
    authority: "MANAGED",
    active: {
      revisionId,
      version: 3,
      revisionSequence: 2,
      status: "active",
    },
    items,
    total: items.length,
    matched: items.length,
    truncated: false,
    returned: items.length,
    hasMore: false,
    nextAfter: null,
    families,
    canManage,
    canStartSetup: canManage,
    setup: SETTLED_SETUP,
  };
}

/** The edit-safe projection of the SMB row above. */
const SMB_EDIT_PROJECTION = {
  storage: {
    ...STORAGE_SMB,
    options: {
      host: "nas.example",
      share: "media",
      domain: "WORKGROUP",
      port: 445,
      usernameEnv: "MF_NAS_USER",
      passwordEnv: "MF_NAS_PASSWORD",
      connectTimeout: 30,
      operationTimeout: 60,
      maxConcurrency: 4,
      // A supported option the SMB form never exposes: it must survive.
      pageSize: 1000,
    },
  },
  active: {
    revisionId: "rev-1",
    version: 3,
    revisionSequence: 2,
    status: "active",
    digest: "digest-1",
  },
  sideEffects: "none",
};

function saveResponsePayload(storage: Record<string, unknown> = {}) {
  return {
    storage: {
      id: "nas-media",
      name: "NAS 媒体",
      type: "smb",
      rootPath: "media",
      readOnly: false,
      enabled: true,
      options: { host: "nas.example", share: "media" },
      secretReadiness: [
        { field: "passwordEnv", env: "MF_NAS_PASSWORD", state: "UNSET" },
      ],
      ...storage,
    },
    active: {
      revisionId: "rev-2",
      version: 4,
      revisionSequence: 3,
      status: "active",
      digest: "digest-2",
    },
    configuration: {
      authority: "MANAGED",
      revisionId: "rev-2",
      version: 4,
      digest: "digest-2",
    },
    sideEffects: "configuration_only",
    nextAction:
      "refresh the Active Storage inventory; the published successor is the configuration runtime consumes",
  };
}

function errorPayload(code: string, details: Record<string, unknown> = {}) {
  return {
    error: { code, message: "bounded secret-free message", details },
  };
}

function formWriteResponse(
  payload: unknown,
  status: number,
  init?: RequestInit,
) {
  const body = JSON.parse(String(init?.body ?? "{}")) as {
    submissionId?: string;
  };
  const { submissionId } = body;
  if (!submissionId) return jsonResponse(payload, status);
  const document = payload as {
    active?: { revisionId: string };
    error?: { code: string; details?: { reason?: string } };
  };
  if (status === 200 && document.active) {
    return jsonResponse({
      state: "COMMITTED",
      submissionId,
      revisionId: document.active.revisionId,
    });
  }
  if (
    document.error &&
    (status < 500 || document.error.code === "configuration_unavailable")
  ) {
    return jsonResponse(
      {
        state: "NOT_COMMITTED",
        submissionId,
        failure: {
          code: document.error.code,
          status,
          reason: document.error.details?.reason,
        },
      },
      status,
    );
  }
  return jsonResponse(payload, status);
}

/**
 * Serve the workspace reads plus the `/api/storages*` command surface.
 * `onSave` answers one POST/PUT with a [status, payload] pair.
 */
function stubWorkspace(options: {
  items?: unknown[];
  canManage?: boolean;
  editProjection?: unknown | (() => unknown | Promise<unknown>);
  authority?: unknown | (() => unknown);
  inventory?: unknown;
  detail?: unknown;
  onSave?: (
    method: "POST" | "PUT" | "DELETE",
    body: Record<string, unknown>,
  ) => [number, unknown] | Promise<[number, unknown]>;
}): ReturnType<typeof vi.fn> {
  let submittedTargetId: unknown;
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url === "/api/storages" && method === "GET") {
      return jsonResponse({
        active:
          (typeof options.authority === "function"
            ? options.authority()
            : options.authority) ?? SMB_EDIT_PROJECTION.active,
        sideEffects: "none",
      });
    }
    if (url.startsWith("/api/storages/") && url.endsWith("/edit")) {
      if (options.editProjection === null) {
        return jsonResponse(errorPayload("storage_not_found"), 404);
      }
      const projection =
        typeof options.editProjection === "function"
          ? await options.editProjection()
          : (options.editProjection ?? SMB_EDIT_PROJECTION);
      const projected = projection as { storage?: { id?: string } };
      return url.endsWith(`/${submittedTargetId}/edit`) &&
        projected?.storage?.id !== submittedTargetId
        ? jsonResponse(errorPayload("storage_not_found"), 404)
        : jsonResponse(projection);
    }
    if (url === "/api/storages" || url.startsWith("/api/storages/")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      if (body.submissionId) {
        submittedTargetId =
          (body.candidate as { storageId?: string } | undefined)?.storageId ??
          body.storageId;
      }
      const [status, payload] = await (options.onSave?.(
        method as "POST" | "PUT" | "DELETE",
        body,
      ) ?? [200, saveResponsePayload()]);
      return formWriteResponse(payload, status, init);
    }
    if (url.startsWith(INVENTORY_PATH)) {
      return jsonResponse(
        options.inventory ??
          commandInventoryPayload(
            options.items ?? [STORAGE_LOCAL, STORAGE_SMB],
            options.canManage ?? true,
          ),
      );
    }
    return jsonResponse(options.detail ?? detailPayload(STORAGE_LOCAL));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("Storage lifecycle actions", () => {
  async function finishCopySteps(copy: HTMLElement, id: string, name: string) {
    await userEvent.clear(within(copy).getByLabelText("存储 ID *"));
    await userEvent.type(within(copy).getByLabelText("存储 ID *"), id);
    await userEvent.clear(within(copy).getByLabelText("名称 *"));
    await userEvent.type(within(copy).getByLabelText("名称 *"), name);
    await userEvent.click(within(copy).getByRole("button", { name: "下一步" }));
    await userEvent.click(within(copy).getByRole("button", { name: "下一步" }));
    await userEvent.click(within(copy).getByRole("button", { name: "下一步" }));
  }

  it("opens Copy as the full four-step form over the current list", async () => {
    const fetchMock = stubWorkspace({ items: [STORAGE_SMB] });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const invoker = await screen.findByLabelText("更多操作 NAS 媒体");
    await userEvent.click(invoker);
    const menu = screen.getByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["复制", "停用", "移除配置"]);
    expect(
      within(menu).queryByRole("menuitem", { name: "运行只读检查" }),
    ).toBeNull();
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith("/storage/local-source/check") &&
          (init as RequestInit | undefined)?.method === "POST",
      ),
    ).toHaveLength(0);
    await userEvent.keyboard("{Escape}");

    await userEvent.click(invoker);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(invoker));

    await userEvent.click(invoker);
    await userEvent.click(screen.getByRole("menuitem", { name: "复制" }));
    const copy = await screen.findByRole("dialog", { name: "复制存储" });
    expect(await within(copy).findByLabelText("存储 ID *")).toHaveValue(
      "nas-media-copy",
    );
    expect(within(copy).getByLabelText("名称 *")).toHaveValue(
      "NAS 媒体（副本）",
    );
    await userEvent.click(within(copy).getByRole("button", { name: "下一步" }));
    expect(within(copy).getByLabelText("根路径 *")).toHaveValue("media");
    expect(within(copy).getByLabelText("主机地址")).toHaveValue("nas.example");
    await userEvent.click(within(copy).getByRole("button", { name: "下一步" }));
    expect(within(copy).getByRole("checkbox", { name: /状态/ })).toBeDisabled();
    expect(
      within(copy).getByRole("checkbox", { name: /状态/ }),
    ).not.toBeChecked();
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "复制存储" })).toBeNull(),
    );
    expect(document.activeElement).toBe(invoker);
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).startsWith("/api/storages") &&
          ["POST", "PUT", "DELETE"].includes(
            (init as RequestInit | undefined)?.method ?? "GET",
          ),
      ),
    ).toHaveLength(0);
  });

  it("uses an unoccupied copy ID found outside the visible inventory page", async () => {
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (
        url.startsWith(INVENTORY_PATH) &&
        url.includes("q=nas-media-copy-2")
      ) {
        return jsonResponse(commandInventoryPayload([]));
      }
      if (url.startsWith(INVENTORY_PATH) && url.includes("q=nas-media-copy")) {
        return jsonResponse(
          commandInventoryPayload([
            { ...STORAGE_SMB, id: "nas-media-copy", name: "Hidden Copy" },
          ]),
        );
      }
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(commandInventoryPayload([STORAGE_SMB]));
      }
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/nas-media/edit")) {
        return jsonResponse(SMB_EDIT_PROJECTION);
      }
      return jsonResponse(detailPayload(STORAGE_SMB));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("更多操作 NAS 媒体"));
    await userEvent.click(screen.getByRole("menuitem", { name: "复制" }));
    const copy = await screen.findByRole("dialog", { name: "复制存储" });

    expect(await within(copy).findByLabelText("存储 ID *")).toHaveValue(
      "nas-media-copy-2",
    );
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).includes("q=nas-media-copy-2"),
      ),
    ).toBe(true);
  });

  it("publishes one disabled typed copy and confirms with a short toast", async () => {
    let submitted: Record<string, unknown> | null = null;
    const fetchMock = stubWorkspace({
      items: [STORAGE_SMB],
      onSave: (_method, body) => {
        submitted = body;
        return [
          200,
          saveResponsePayload({
            id: "nas-copy",
            name: "NAS Copy",
            enabled: false,
          }),
        ];
      },
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await userEvent.click(await screen.findByLabelText("更多操作 NAS 媒体"));
    await userEvent.click(screen.getByRole("menuitem", { name: "复制" }));
    const copy = await screen.findByRole("dialog", { name: "复制存储" });
    await finishCopySteps(copy, "nas-copy", "NAS Copy");
    await userEvent.click(
      within(copy).getByRole("button", { name: "保存副本" }),
    );

    await waitFor(() => expect(submitted).not.toBeNull());
    expect(submitted).toMatchObject({
      candidate: {
        storageId: "nas-copy",
        name: "NAS Copy",
        type: "smb",
        rootPath: "media",
        enabled: false,
        options: {
          host: "nas.example",
          share: "media",
          usernameEnv: "MF_NAS_USER",
          passwordEnv: "MF_NAS_PASSWORD",
        },
      },
      expectedRevisionId: "rev-1",
      expectedVersion: 2,
      expectedDigest: "digest-1",
    });
    expect(await screen.findByText("已复制存储「NAS Copy」。")).toBeVisible();
    await waitFor(
      () => expect(screen.queryByText("已复制存储「NAS Copy」。")).toBeNull(),
      { timeout: 5000 },
    );
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith("/api/storages/nas-media/copy") &&
          (init as RequestInit | undefined)?.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it("confirms a new Storage once with a short toast and no banner", async () => {
    const fetchMock = stubWorkspace({
      items: [STORAGE_LOCAL],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "toast-added");
    await userEvent.click(form.getByRole("button", { name: "保存" }));

    // The confirmed receipt belongs to the values of the original click.
    expect(
      await screen.findByText("已添加存储「新的本地存储」。"),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "知道了" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "已保存" })).toBeNull();
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
    await waitFor(
      () =>
        expect(screen.queryByText("已添加存储「新的本地存储」。")).toBeNull(),
      { timeout: 5_000 },
    );
    expect(screen.queryByRole("heading", { name: "已保存" })).toBeNull();
  });

  it("keeps the confirmation and the footer stable while a Save is in flight", async () => {
    const held = deferredSave();
    const fetchMock = stubWorkspace({ onSave: () => held.result });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "stable-in-flight");
    const saveButton = form.getByRole("button", { name: "保存" });
    const summary = document.querySelector(".mf-files-drawer-summary");
    const summaryTop = summary?.getBoundingClientRect().top ?? 0;

    await userEvent.click(saveButton);
    // The in-flight primary action keeps its own text and width, stays
    // readable and simply refuses a second submission.
    expect(saveButton).toHaveTextContent("保存");
    expect(saveButton).not.toHaveTextContent("保存中");
    expect(saveButton).toBeEnabled();
    expect(saveButton).toHaveAttribute("aria-disabled", "true");
    expect(saveButton).not.toHaveAttribute("aria-busy");
    expect(
      document
        .querySelector(".mf-files-drawer-summary")
        ?.getBoundingClientRect().top ?? 0,
    ).toBe(summaryTop);

    held.release([200, saveResponsePayload({ name: "新的本地存储" })]);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull(),
    );
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("floats a known failure above the form and keeps the confirmed summary in place", async () => {
    const fetchMock = stubWorkspace({
      onSave: () => [400, errorPayload("invalid_request")],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "stable-failure");
    const summary = document.querySelector(".mf-files-drawer-summary");
    const summaryTop = summary?.getBoundingClientRect().top ?? 0;
    await userEvent.click(form.getByRole("button", { name: "保存" }));

    const failure = await form.findByLabelText("保存结果");
    expect(failure).toHaveClass("mf-storage-save-layer");
    expect(
      within(failure).getByText(/请修正名称、存储 ID、类型、根路径或连接参数/),
    ).toBeVisible();
    // The notice did not enter the scrolling body, so the confirmation did not
    // move and the footer kept the same enabled action text.
    expect(
      document
        .querySelector(".mf-files-drawer-summary")
        ?.getBoundingClientRect().top ?? 0,
    ).toBe(summaryTop);
    expect(form.getByRole("button", { name: "保存" })).toHaveTextContent(
      "保存",
    );
    expect(form.getByRole("button", { name: "保存" })).toBeEnabled();
    // Closing the notice keeps the input and the corrected candidate.
    await userEvent.click(
      within(failure).getByRole("button", { name: "关闭提示" }),
    );
    expect(form.queryByLabelText("保存结果")).toBeNull();
    await userEvent.click(form.getByRole("button", { name: /1\s*基本信息/ }));
    expect(form.getByLabelText("存储 ID *")).toHaveValue("stable-failure");
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("[Task64.2] closes a Copy after eight seconds even while its HTTP response is still held", async () => {
    let releaseSave: () => void = () => {};
    const saveGate = new Promise<[number, unknown]>((resolve) => {
      releaseSave = () => resolve([500, errorPayload("internal_error")]);
    });
    const fetchMock = stubWorkspace({
      items: [STORAGE_SMB],
      onSave: () => saveGate,
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await userEvent.click(await screen.findByLabelText("更多操作 NAS 媒体"));
    await userEvent.click(screen.getByRole("menuitem", { name: "复制" }));
    const copy = await screen.findByRole("dialog", { name: "复制存储" });
    await finishCopySteps(copy, "nas-copy-unknown", "NAS Copy Unknown");
    vi.useFakeTimers();
    fireEvent.click(within(copy).getByRole("button", { name: "保存副本" }));

    expect(
      within(copy).getByRole("button", { name: "保存副本" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(within(copy).queryByLabelText("保存结果")).toBeNull();
    expect(screen.queryByText("结果暂未确认，请刷新页面核对。")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8100);
    });
    vi.useRealTimers();
    const warning = screen.getByText("操作超时，请以实际页面为准");
    expect(warning.closest(".mf-storage-success-toast")).toHaveClass(
      "is-warning",
    );
    await waitFor(() => expect(copy).not.toBeInTheDocument());
    releaseSave();
    expect(screen.queryByText("有待核对的复制操作")).toBeNull();
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("updates only the correct page entry from the successor and highlights it once", async () => {
    let revision = "rev-1";
    let items: unknown[] = [STORAGE_SMB];
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/nas-media/edit")) {
        return jsonResponse(SMB_EDIT_PROJECTION);
      }
      if (url === "/api/storages/nas-media" && method === "PUT") {
        revision = "rev-2";
        items = [{ ...STORAGE_SMB, name: "NAS 媒体已更名" }];
        return formWriteResponse(
          saveResponsePayload({ name: "NAS 媒体已更名" }),
          200,
          init,
        );
      }
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(commandInventoryPayload(items, true, revision));
      }
      return jsonResponse(detailPayload(STORAGE_SMB));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const editTrigger = await screen.findByRole("button", {
      name: "编辑 NAS 媒体",
    });
    await userEvent.click(editTrigger);
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    await userEvent.clear(within(drawer).getByLabelText("名称 *"));
    await userEvent.type(
      within(drawer).getByLabelText("名称 *"),
      "NAS 媒体已更名",
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "保存并激活" }),
    );

    // Only after the reread returns the successor is the one changed row
    // marked; no optimistic row was inserted and no other row carries a mark.
    const updated = await screen.findByText("NAS 媒体已更名");
    const row = updated.closest("tr");
    expect(row).not.toBeNull();
    expect(row).toHaveAttribute("data-updated", "true");
    expect(document.querySelectorAll("[data-updated='true']")).toHaveLength(1);
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url) === "/api/storages/nas-media" &&
          (init as RequestInit | undefined)?.method === "PUT",
      ),
    ).toHaveLength(1);

    // The mark is one bounded beat, not a persistent decoration.
    await waitFor(
      () =>
        expect(document.querySelectorAll("[data-updated='true']")).toHaveLength(
          0,
        ),
      { timeout: 4_000 },
    );
  });

  it(
    "highlights the published row once when the reread lands after the success message",
    { timeout: 20_000 },
    async () => {
      let revision = "rev-1";
      let items: unknown[] = [STORAGE_SMB];
      let releaseReadback: () => void = () => {};
      let holdReadback = false;
      const readbackGate = new Promise<void>((resolve) => {
        releaseReadback = resolve;
      });
      const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url === "/api/storages" && method === "GET") {
          return jsonResponse({
            active: SMB_EDIT_PROJECTION.active,
            sideEffects: "none",
          });
        }
        if (url.endsWith("/api/storages/nas-media/edit")) {
          return jsonResponse(SMB_EDIT_PROJECTION);
        }
        if (url === "/api/storages/nas-media" && method === "PUT") {
          revision = "rev-2";
          items = [{ ...STORAGE_SMB, name: "NAS 媒体慢读名称" }];
          holdReadback = true;
          return formWriteResponse(
            saveResponsePayload({ name: "NAS 媒体慢读名称" }),
            200,
            init,
          );
        }
        if (url.startsWith(INVENTORY_PATH)) {
          if (holdReadback) await readbackGate;
          return jsonResponse(commandInventoryPayload(items, true, revision));
        }
        return jsonResponse(detailPayload(STORAGE_SMB));
      });
      vi.stubGlobal("fetch", fetchMock);
      authStore.setToken(TOKEN);
      renderApp("/storage");

      await userEvent.click(
        await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
      );
      const drawer = await screen.findByRole("dialog", {
        name: "编辑存储 nas-media",
      });
      await userEvent.clear(within(drawer).getByLabelText("名称 *"));
      await userEvent.type(
        within(drawer).getByLabelText("名称 *"),
        "NAS 媒体慢读名称",
      );
      await userEvent.click(
        within(drawer).getByRole("button", { name: "下一步" }),
      );
      await userEvent.click(
        within(drawer).getByRole("button", { name: "下一步" }),
      );
      await userEvent.click(
        within(drawer).getByRole("button", { name: "下一步" }),
      );
      await userEvent.click(
        within(drawer).getByRole("button", { name: "保存并激活" }),
      );

      // The success message keeps its own lifetime while the reread is still
      // pending: no optimistic row or progress text appears in the meantime.
      expect(
        await screen.findByText("已保存存储「NAS 媒体慢读名称」。"),
      ).toBeVisible();
      expect(screen.queryByText(/正在更新清单/)).toBeNull();
      expect(document.querySelectorAll("[data-updated='true']")).toHaveLength(
        0,
      );

      // The message is gone before the list lands; the row highlight is spent on
      // the readback itself, not on the write receipt.
      await waitFor(
        () =>
          expect(
            screen.queryByText("已保存存储「NAS 媒体慢读名称」。"),
          ).toBeNull(),
        { timeout: 6_000 },
      );
      expect(document.querySelectorAll("[data-updated='true']")).toHaveLength(
        0,
      );

      releaseReadback();
      const updated = await screen.findByText("NAS 媒体慢读名称");
      expect(updated.closest("tr")).toHaveAttribute("data-updated", "true");
      expect(document.querySelectorAll("[data-updated='true']")).toHaveLength(
        1,
      );
      expect(
        fetchMock.mock.calls.filter(
          ([url, init]) =>
            String(url) === "/api/storages/nas-media" &&
            (init as RequestInit | undefined)?.method === "PUT",
        ),
      ).toHaveLength(1);

      await waitFor(
        () =>
          expect(
            document.querySelectorAll("[data-updated='true']"),
          ).toHaveLength(0),
        { timeout: 5_000 },
      );
    },
  );

  it("keeps a confirmed success when the list reread is temporarily unavailable", async () => {
    let saveApplied = false;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/nas-media/edit")) {
        return jsonResponse(SMB_EDIT_PROJECTION);
      }
      if (url === "/api/storages/nas-media" && method === "PUT") {
        saveApplied = true;
        return formWriteResponse(
          saveResponsePayload({ name: "保存后读回失败" }),
          200,
          init,
        );
      }
      if (url.startsWith(INVENTORY_PATH)) {
        if (saveApplied) {
          return jsonResponse(errorPayload("service_unavailable"), 503);
        }
        return jsonResponse(commandInventoryPayload([STORAGE_SMB]));
      }
      return jsonResponse(detailPayload(STORAGE_SMB));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const editTrigger = await screen.findByRole("button", {
      name: "编辑 NAS 媒体",
    });
    await userEvent.click(editTrigger);
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    await userEvent.clear(within(drawer).getByLabelText("名称 *"));
    await userEvent.type(
      within(drawer).getByLabelText("名称 *"),
      "保存后读回失败",
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "保存并激活" }),
    );

    // The confirmed success keeps its own four-second message; the stale list
    // is labelled and only the list read is retried.
    expect(
      await screen.findByText("已保存存储「保存后读回失败」。"),
    ).toBeVisible();
    expect(await screen.findByText(/清单未更新，显示上次结果/)).toBeVisible();
    expect(screen.queryByText(/已保存存储「保存后读回失败」。/)).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(
          ([url, init]) =>
            String(url) === "/api/storages/nas-media" &&
            (init as RequestInit | undefined)?.method === "PUT",
        ),
      ).toHaveLength(1),
    );
  });

  it("leaves a middle page's paging block unmoved when its reread fails", async () => {
    // A page between the first and the last keeps both paging directions. The
    // failed reread must not remove that block: removing it collapsed the table
    // by the block's height and put it back on retry. Continuation is the one
    // direction that depends on the retained response, so it waits for a read
    // again while the cursor-decided return stays usable.
    let failReads = false;
    let saveApplied = false;
    let inventoryReads = 0;
    const savedName = "中间页新名称";
    const publication = saveResponsePayload({
      id: "local-mid",
      name: savedName,
      type: "local",
      rootPath: "/media/mid",
      options: {},
      secretReadiness: [],
    });
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/local-mid/edit")) {
        return jsonResponse({
          ...SMB_EDIT_PROJECTION,
          storage: {
            ...SMB_EDIT_PROJECTION.storage,
            id: "local-mid",
            name: "中间页存储",
            type: "local",
            rootPath: "/media/mid",
          },
        });
      }
      if (url === "/api/storages/local-mid" && method === "PUT") {
        saveApplied = true;
        failReads = true;
        return formWriteResponse(publication, 200, init);
      }
      if (url.startsWith(INVENTORY_PATH)) {
        inventoryReads += 1;
        const after = new URL(url, "http://test").searchParams.get("after");
        if (failReads) {
          return jsonResponse(errorPayload("service_unavailable"), 503);
        }
        if (after === null) {
          return jsonResponse(overLimitInventoryPayload());
        }
        const item =
          after === "local-3"
            ? {
                ...STORAGE_BEYOND_PAGE,
                id: "local-mid",
                name: saveApplied ? savedName : "中间页存储",
              }
            : { ...STORAGE_BEYOND_PAGE, id: "local-end", name: "末页存储" };
        return jsonResponse({
          ...(inventoryPayload([item]) as Record<string, unknown>),
          active: saveApplied ? publication.active : SMB_EDIT_PROJECTION.active,
          total: 6,
          matched: 1,
          returned: 1,
          truncated: after === "local-3",
          hasMore: after === "local-3",
          nextAfter: after === "local-3" ? "local-mid" : null,
        });
      }
      return jsonResponse(detailPayload(STORAGE_SMB));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", { name: "继续显示更多" }));
    expect(await screen.findByText("中间页存储")).toBeVisible();
    const continueButton = screen.getByRole("button", {
      name: "继续显示更多",
    });
    expect(screen.getByRole("button", { name: "返回第一页" })).toBeEnabled();
    const pagingBlock = continueButton.parentElement?.parentElement;
    expect(pagingBlock).not.toBeNull();

    await userEvent.click(
      await screen.findByRole("button", { name: "编辑 中间页存储" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 local-mid",
    });
    await userEvent.clear(within(drawer).getByLabelText("名称 *"));
    await userEvent.type(within(drawer).getByLabelText("名称 *"), savedName);
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "保存并激活" }),
    );

    // The failed reread keeps the same page and the same paging block in the
    // same place: the previous row stays readable but starts no command.
    expect(await screen.findByText(/清单未更新，显示上次结果/)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "继续显示更多" }).parentElement
        ?.parentElement,
    ).toBe(pagingBlock);
    expect(screen.getByRole("button", { name: "继续显示更多" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "返回第一页" })).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "编辑 中间页存储" }),
    ).toBeDisabled();
    const readsAtFailure = inventoryReads;

    failReads = false;
    await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
    // Recovery rereads only that page, puts the correct row in place and
    // restores both paging directions.
    const savedRow = await within(screen.getByRole("table")).findByText(
      savedName,
    );
    expect(savedRow.closest("tr")).toHaveAttribute("data-updated", "true");
    await waitFor(() =>
      expect(screen.queryByText(/清单未更新，显示上次结果/)).toBeNull(),
    );
    expect(inventoryReads).toBeGreaterThan(readsAtFailure);
    const rereads = (fetchMock.mock.calls as unknown as [string][])
      .map(([requestUrl]) => new URL(String(requestUrl), "http://test"))
      .filter(
        (requestUrl) =>
          requestUrl.pathname === INVENTORY_PATH &&
          requestUrl.searchParams.has("after"),
      );
    expect(
      rereads
        .slice(-(inventoryReads - readsAtFailure))
        .map((requestUrl) => requestUrl.searchParams.get("after")),
    ).toEqual(["local-3"]);
    expect(screen.getByRole("button", { name: "继续显示更多" })).toBeEnabled();
    expect(commandCalls(fetchMock, "PUT")).toHaveLength(1);

    // The recovered middle page still reaches the last page and returns.
    await userEvent.click(screen.getByRole("button", { name: "继续显示更多" }));
    expect(await screen.findByText("末页存储")).toBeVisible();
    expect(screen.queryByRole("button", { name: "继续显示更多" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "返回第一页" }));
    expect(await screen.findByText("Local 0")).toBeVisible();
    expect(lastInventoryUrl(fetchMock)).toBe(INVENTORY_PATH);
  });

  it("keeps a slow post-save reread silent and never inserts an optimistic row", async () => {
    let releaseRead: () => void = () => {};
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let saveApplied = false;
    let held = false;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/nas-media/edit")) {
        return jsonResponse(SMB_EDIT_PROJECTION);
      }
      if (url === "/api/storages/nas-media" && method === "PUT") {
        saveApplied = true;
        return formWriteResponse(
          saveResponsePayload({ name: "慢读后已保存" }),
          200,
          init,
        );
      }
      if (url.startsWith(INVENTORY_PATH)) {
        if (saveApplied) {
          if (!held) {
            held = true;
            await readGate;
          }
          return jsonResponse(
            commandInventoryPayload(
              [{ ...STORAGE_SMB, name: "慢读后已保存" }],
              true,
              "rev-2",
            ),
          );
        }
        return jsonResponse(commandInventoryPayload([STORAGE_SMB]));
      }
      return jsonResponse(detailPayload(STORAGE_SMB));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    await userEvent.clear(within(drawer).getByLabelText("名称 *"));
    await userEvent.type(
      within(drawer).getByLabelText("名称 *"),
      "慢读后已保存",
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "保存并激活" }),
    );

    // The four-second toast is independent of the list reread, and no row for
    // the confirmed successor exists before that read returns.
    expect(
      await screen.findByText("已保存存储「慢读后已保存」。"),
    ).toBeVisible();
    expect(screen.queryByText("慢读后已保存", { selector: "td *" })).toBeNull();
    expect(screen.queryByText("Local source")).toBeNull();
    await waitFor(() => expect(held).toBe(true));
    expect(screen.queryByText(/正在更新清单/)).toBeNull();

    releaseRead();
    const updated = await screen.findByText("慢读后已保存");
    expect(updated.closest("tr")).toHaveAttribute("data-updated", "true");
    expect(screen.queryByText(/正在更新清单/)).toBeNull();
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url) === "/api/storages/nas-media" &&
          (init as RequestInit | undefined)?.method === "PUT",
      ),
    ).toHaveLength(1);
  });

  it("shows no waiting line when the reread is fast", async () => {
    const fetchMock = stubWorkspace({
      items: [STORAGE_SMB],
      onSave: () => [200, saveResponsePayload({ name: "快速读取后已保存" })],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    await userEvent.clear(within(drawer).getByLabelText("名称 *"));
    await userEvent.type(
      within(drawer).getByLabelText("名称 *"),
      "快速读取后已保存",
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "保存并激活" }),
    );

    expect(
      await screen.findByText("已保存存储「快速读取后已保存」。"),
    ).toBeVisible();
    // A cached or fast reread never inserts the waiting line at all.
    expect(screen.queryByText("正在更新清单。")).toBeNull();
    expect(screen.queryByText("已保存，正在更新清单。")).toBeNull();
    expect(commandCalls(fetchMock, "PUT")).toHaveLength(1);
  });

  it("keeps the stale Active recovery available when its reason is dismissed", async () => {
    const fetchMock = stubWorkspace({
      onSave: () => [409, errorPayload("configuration_version_conflict")],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "notice-closed");
    await userEvent.click(form.getByRole("button", { name: "保存" }));

    const notice = await form.findByLabelText("保存结果");
    expect(notice).toBeVisible();
    await userEvent.click(
      within(notice).getByRole("button", { name: "关闭提示" }),
    );
    // Closing the ordinary notice removes its text but never unlocks a second
    // submission: the read-only verification entry stays reachable and the
    // retained input is untouched.
    expect(form.queryByText(/Active 配置在打开表单后已变化/)).toBeNull();
    expect(form.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(form.getByRole("button", { name: "重新读取" })).toBeVisible();
    await userEvent.click(form.getByRole("button", { name: /1\s*基本信息/ }));
    expect(form.getByLabelText("存储 ID *")).toHaveValue("notice-closed");
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("does not let a late page response replace the current page", async () => {
    let releaseFirst: () => void = () => {};
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const laterPage = {
      ...STORAGE_BEYOND_PAGE,
      id: "later-page-item",
      name: "Later page item",
    };
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (!url.startsWith(INVENTORY_PATH)) {
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }
      const after = new URL(url, "http://test").searchParams.get("after");
      if (after === "local-3") {
        await firstGate;
        return jsonResponse({
          ...(inventoryPayload([laterPage]) as Record<string, unknown>),
          nextAfter: null,
        });
      }
      return jsonResponse(overLimitInventoryPayload());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", { name: "继续显示更多" }));
    // Returning to the first page is the current selection; the late page
    // response belongs to an abandoned selection and must not appear.
    await waitFor(() =>
      expect(lastInventoryUrl(fetchMock)).toContain("after=local-3"),
    );
    releaseFirst();
    await waitFor(() => expect(screen.getByText(laterPage.name)).toBeVisible());
    expect(lastInventoryUrl(fetchMock)).toContain("after=local-3");
  });

  it("starts no row action from a list marked as not updated", async () => {
    let failReads = false;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/nas-media/edit")) {
        return jsonResponse(SMB_EDIT_PROJECTION);
      }
      if (url === "/api/storages/nas-media" && method === "PUT") {
        failReads = true;
        return formWriteResponse(
          saveResponsePayload({ name: "读回失败已保存" }),
          200,
          init,
        );
      }
      if (url.startsWith(INVENTORY_PATH)) {
        if (failReads) {
          return jsonResponse(errorPayload("service_unavailable"), 503);
        }
        return jsonResponse(commandInventoryPayload([STORAGE_SMB]));
      }
      return jsonResponse(detailPayload(STORAGE_SMB));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const editTrigger = await screen.findByRole("button", {
      name: "编辑 NAS 媒体",
    });
    expect(editTrigger).toBeEnabled();
    // One confirmed edit whose reread then fails leaves the previous page on
    // screen, explicitly labelled as not current.
    await userEvent.click(editTrigger);
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "保存并激活" }),
    );
    // A retained earlier page keeps its rows readable but starts no command:
    // every row action is disabled until the page is read again.
    expect(await screen.findByText(/清单未更新，显示上次结果/)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "编辑 NAS 媒体" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "查看 NAS 媒体" }),
    ).toBeDisabled();
    expect(screen.getByLabelText("更多操作 NAS 媒体")).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    failReads = false;
    await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await waitFor(() =>
      expect(screen.queryByText(/清单未更新，显示上次结果/)).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "编辑 NAS 媒体" })).toBeEnabled();
  });

  it("removes the type summary without adding a filter entry", async () => {
    stubWorkspace({ items: [STORAGE_LOCAL, STORAGE_R2] });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("table");
    expect(screen.queryByRole("list", { name: "存储类型汇总" })).toBeNull();
    expect(screen.queryByText("存储类型汇总")).toBeNull();
    expect(screen.queryByRole("button", { name: "全部类型" })).toBeNull();
    expect(screen.queryByText(/类型筛选/)).toBeNull();
    // The table's type column and the Add/Edit provider field still carry the
    // provider identity.
    expect(within(screen.getAllByRole("row")[2]).getByText("R2")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "+ 添加存储" }));
    const drawer = await screen.findByRole("dialog", { name: "添加存储" });
    expect(within(drawer).getByLabelText("存储类型 *")).toBeVisible();
  });

  it("[Task64.2] keeps duplicate copy input for correction", async () => {
    stubWorkspace({
      items: [STORAGE_SMB],
      onSave: () => [
        409,
        errorPayload("storage_duplicate", {
          nextAction: "choose a different Storage ID",
        }),
      ],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await userEvent.click(await screen.findByLabelText("更多操作 NAS 媒体"));
    await userEvent.click(screen.getByRole("menuitem", { name: "复制" }));
    const copy = await screen.findByRole("dialog", { name: "复制存储" });
    await finishCopySteps(copy, "nas-copy-failure", "NAS Copy Failure");
    await userEvent.click(
      within(copy).getByRole("button", { name: "保存副本" }),
    );
    // The affected dependency and one authored Chinese reason/next step are
    // shown; the backend category code and free-form English prose are not.
    expect(await within(copy).findByText(/该存储 ID 已存在/)).toBeVisible();
    expect(within(copy).getByText(/请更换 ID/)).toBeVisible();
    expect(within(copy).queryByText(/not_found/)).toBeNull();
    expect(
      within(copy).queryByText(/choose a different Storage ID/),
    ).toBeNull();
    await userEvent.click(
      within(copy).getByRole("button", { name: /1\s*基本信息/ }),
    );
    expect(within(copy).getByLabelText("存储 ID *")).toHaveValue(
      "nas-copy-failure",
    );
  });

  it("retains copy input when only deployment readiness changes during stale recovery and requires an explicit Save again", async () => {
    let stale = true;
    const fetchMock = stubWorkspace({
      items: [STORAGE_SMB],
      authority: () =>
        stale
          ? SMB_EDIT_PROJECTION.active
          : {
              ...SMB_EDIT_PROJECTION.active,
              revisionId: "rev-2",
              revisionSequence: 3,
              digest: "digest-2",
            },
      editProjection: () =>
        stale
          ? SMB_EDIT_PROJECTION
          : {
              ...SMB_EDIT_PROJECTION,
              active: {
                ...SMB_EDIT_PROJECTION.active,
                revisionId: "rev-2",
                revisionSequence: 3,
                digest: "digest-2",
              },
              storage: {
                ...SMB_EDIT_PROJECTION.storage,
                secretReadiness: STORAGE_SMB.secretReadiness.map((entry) => ({
                  ...entry,
                  state: "SET",
                })),
              },
            },
      onSave: () => {
        if (stale) {
          stale = false;
          return [
            409,
            errorPayload("storage_copy_stale", {
              durableState: "active_preserved",
              candidateState: "not_published",
              nextAction: "refresh and review the action again",
            }),
          ];
        }
        return [
          200,
          saveResponsePayload({
            id: "retained-copy",
            name: "Retained Copy",
            enabled: false,
          }),
        ];
      },
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await userEvent.click(await screen.findByLabelText("更多操作 NAS 媒体"));
    await userEvent.click(screen.getByRole("menuitem", { name: "复制" }));
    const copy = await screen.findByRole("dialog", { name: "复制存储" });
    await finishCopySteps(copy, "retained-copy", "Retained Copy");
    await userEvent.click(
      within(copy).getByRole("button", { name: "保存副本" }),
    );
    expect(
      await within(copy).findByText(/复制源或当前 Active 已变化/),
    ).toBeVisible();
    expect(
      within(copy).getByRole("button", { name: "保存副本" }),
    ).toBeDisabled();
    expect(within(copy).getByText("retained-copy")).toBeVisible();
    await userEvent.click(
      within(copy).getByRole("button", { name: "重新读取" }),
    );
    await waitFor(() =>
      expect(
        within(copy).getByRole("button", { name: "保存副本" }),
      ).toBeEnabled(),
    );
    expect(within(copy).queryByLabelText("保存结果")).toBeNull();
    await userEvent.click(
      within(copy).getByRole("button", { name: "保存副本" }),
    );
    expect(
      await screen.findByText("已复制存储「Retained Copy」。"),
    ).toBeVisible();
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith("/copy") && init?.method === "POST",
      ),
    ).toHaveLength(2);
  });

  it("[Task64.2] refills a changed copy source without replacing the current copy identity", async () => {
    let changed = false;
    const latestActive = {
      ...SMB_EDIT_PROJECTION.active,
      revisionId: "rev-2",
      revisionSequence: 3,
      digest: "digest-2",
    };
    const fetchMock = stubWorkspace({
      items: [STORAGE_SMB],
      authority: () => (changed ? latestActive : SMB_EDIT_PROJECTION.active),
      editProjection: () =>
        changed
          ? {
              ...SMB_EDIT_PROJECTION,
              active: latestActive,
              storage: {
                ...SMB_EDIT_PROJECTION.storage,
                rootPath: "media-updated",
              },
            }
          : SMB_EDIT_PROJECTION,
      onSave: () => {
        changed = true;
        return [409, errorPayload("storage_copy_stale")];
      },
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await userEvent.click(await screen.findByLabelText("更多操作 NAS 媒体"));
    await userEvent.click(screen.getByRole("menuitem", { name: "复制" }));
    const copy = await screen.findByRole("dialog", { name: "复制存储" });
    await finishCopySteps(copy, "copy-current-source", "Copy Current Source");
    await userEvent.click(
      within(copy).getByRole("button", { name: "保存副本" }),
    );
    await within(copy).findByText(/复制源或当前 Active 已变化/);
    await userEvent.click(
      within(copy).getByRole("button", { name: /基本信息/ }),
    );
    const name = within(copy).getByLabelText("名称 *");
    const id = within(copy).getByLabelText("存储 ID *");
    await userEvent.clear(name);
    await userEvent.type(name, "Edited After Rejection");
    await userEvent.clear(id);
    await userEvent.type(id, "edited-after-rejection");
    await userEvent.click(
      within(copy).getByRole("button", { name: "重新读取" }),
    );
    await waitFor(() =>
      expect(within(copy).queryByLabelText("保存结果")).toBeNull(),
    );
    expect(within(copy).getByLabelText("名称 *")).toHaveValue(
      "Edited After Rejection",
    );
    expect(within(copy).getByLabelText("存储 ID *")).toHaveValue(
      "edited-after-rejection",
    );
    expect(
      within(copy).queryByRole("button", {
        name: /采用当前源设置|保留我的输入/,
      }),
    ).toBeNull();
    await userEvent.click(within(copy).getByRole("button", { name: "下一步" }));
    expect(within(copy).getByLabelText("根路径 *")).toHaveValue(
      "media-updated",
    );
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith("/copy") && init?.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it("[Task64.2] verifies a copy from its original receipt without resubmitting", async () => {
    let applied = false;
    let copyPosts = 0;
    let submittedId: string | undefined;
    const activeIdentity = () =>
      applied
        ? {
            revisionId: "rev-2",
            version: 4,
            revisionSequence: 3,
            status: "active",
            digest: "digest-2",
          }
        : SMB_EDIT_PROJECTION.active;
    const sourceProjection = () => ({
      ...SMB_EDIT_PROJECTION,
      active: activeIdentity(),
    });
    const targetProjection = () => ({
      ...SMB_EDIT_PROJECTION,
      storage: {
        ...SMB_EDIT_PROJECTION.storage,
        id: "nas-copy-unknown",
        name: "NAS Copy Unknown",
        enabled: false,
      },
      active: activeIdentity(),
    });
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/operations/storage-management/submission?")) {
        const submissionId = new URL(url, "http://test").searchParams.get(
          "submissionId",
        );
        return jsonResponse(
          submissionId === submittedId
            ? { state: "COMMITTED", submissionId, revisionId: "rev-2" }
            : { state: "UNRESOLVED", submissionId },
        );
      }
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: activeIdentity(),
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/nas-media/edit")) {
        return applied
          ? jsonResponse(errorPayload("storage_not_found"), 404)
          : jsonResponse(sourceProjection());
      }
      if (url.endsWith("/api/storages/nas-copy-unknown/edit")) {
        return applied
          ? jsonResponse(targetProjection())
          : jsonResponse(errorPayload("storage_not_found"), 404);
      }
      if (url.endsWith("/api/storages/nas-media/copy") && method === "POST") {
        copyPosts += 1;
        applied = true;
        submittedId = JSON.parse(String(init?.body)).submissionId;
        return jsonResponse(errorPayload("internal_error"), 500);
      }
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(commandInventoryPayload([STORAGE_SMB]));
      }
      return jsonResponse(detailPayload(STORAGE_SMB));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("更多操作 NAS 媒体"));
    await userEvent.click(screen.getByRole("menuitem", { name: "复制" }));
    const copy = await screen.findByRole("dialog", { name: "复制存储" });
    await finishCopySteps(copy, "nas-copy-unknown", "NAS Copy Unknown");
    await userEvent.click(
      within(copy).getByRole("button", { name: "保存副本" }),
    );
    expect(
      await screen.findByText(
        "已核对：本次提交已生效。",
        {},
        { timeout: 3500 },
      ),
    ).toBeVisible();
    expect(screen.queryByText("操作超时，请以实际页面为准")).toBeNull();
    await waitFor(() => expect(copy).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "核对复制结果" })).toBeNull();
    expect(copyPosts).toBe(1);
  });

  it("[Task64.2] reconciles a copy after its source is removed", async () => {
    const beforeActive = SMB_EDIT_PROJECTION.active;
    const afterActive = {
      revisionId: "rev-2",
      version: 4,
      revisionSequence: 3,
      status: "active",
      digest: "digest-2",
    };
    let applied = false;
    let copyPosts = 0;
    let submittedId: string | undefined;
    const sourceProjection = {
      ...SMB_EDIT_PROJECTION,
      storage: {
        ...STORAGE_OPENLIST_ROOT,
        options: {
          baseUrl: "https://openlist.example",
          tokenEnv: "OPENLIST_TOKEN",
          connectTimeout: 10,
          requestTimeout: 13,
          maxConcurrency: 4,
          maxRetries: 2,
          pageSize: 100,
        },
      },
    };
    const targetProjection = () => ({
      ...sourceProjection,
      storage: {
        ...sourceProjection.storage,
        id: "openlist-copy",
        name: "OpenList copy",
        enabled: false,
        options: {
          ...sourceProjection.storage.options,
          requestTimeout: 60,
        },
      },
      active: afterActive,
    });
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/operations/storage-management/submission?")) {
        const submissionId = new URL(url, "http://test").searchParams.get(
          "submissionId",
        );
        return jsonResponse(
          submissionId === submittedId
            ? { state: "COMMITTED", submissionId, revisionId: "rev-2" }
            : { state: "UNRESOLVED", submissionId },
        );
      }
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: applied ? afterActive : beforeActive,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/openlist-root/edit")) {
        return applied
          ? jsonResponse(errorPayload("storage_not_found"), 404)
          : jsonResponse(sourceProjection);
      }
      if (url.endsWith("/api/storages/openlist-copy/edit")) {
        return applied
          ? jsonResponse(targetProjection())
          : jsonResponse(errorPayload("storage_not_found"), 404);
      }
      if (
        url.endsWith("/api/storages/openlist-root/copy") &&
        method === "POST"
      ) {
        copyPosts += 1;
        applied = true;
        submittedId = JSON.parse(String(init?.body)).submissionId;
        return jsonResponse(errorPayload("internal_error"), 500);
      }
      if (url.startsWith(INVENTORY_PATH)) {
        const inventory = commandInventoryPayload(
          applied ? [] : [STORAGE_OPENLIST_ROOT],
        ) as Record<string, unknown>;
        return jsonResponse({
          ...inventory,
          active: applied ? afterActive : beforeActive,
        });
      }
      return jsonResponse(
        detailPayload(STORAGE_OPENLIST_ROOT, {
          activeConfiguration: applied ? afterActive : beforeActive,
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByLabelText("更多操作 OpenList root"),
    );
    await userEvent.click(screen.getByRole("menuitem", { name: "复制" }));
    const copy = await screen.findByRole("dialog", { name: "复制存储" });
    await finishCopySteps(copy, "openlist-copy", "OpenList copy");
    await userEvent.click(
      within(copy).getByRole("button", { name: /3\s*高级设置/ }),
    );
    const requestTimeout = within(copy).getByLabelText(/请求超时/);
    expect(requestTimeout).toHaveValue("13");
    await userEvent.clear(requestTimeout);
    await userEvent.click(
      within(copy).getByRole("button", { name: /4\s*确认/ }),
    );
    await userEvent.click(
      within(copy).getByRole("button", { name: "保存副本" }),
    );
    expect(
      await screen.findByText(
        "已核对：本次提交已生效。",
        {},
        { timeout: 3500 },
      ),
    ).toBeVisible();
    expect(screen.queryByText("操作超时，请以实际页面为准")).toBeNull();
    await waitFor(() => expect(copy).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "核对复制结果" })).toBeNull();
    expect(copyPosts).toBe(1);
  });

  it("opens Stop on a centered card and sends one request only after confirmation", async () => {
    const fetchMock = stubWorkspace({
      items: [STORAGE_R2],
      editProjection: {
        ...SMB_EDIT_PROJECTION,
        storage: {
          ...SMB_EDIT_PROJECTION.storage,
          id: STORAGE_R2.id,
          name: STORAGE_R2.name,
          type: STORAGE_R2.type,
          rootPath: STORAGE_R2.location.rootPath,
          readOnly: STORAGE_R2.readOnly,
          options: {
            bucket: "media",
            endpoint: "https://r2.example",
            accessKeyEnv: "MF_R2_ACCESS",
            secretKeyEnv: "MF_R2_SECRET",
          },
          secretReadiness: STORAGE_R2.secretReadiness,
        },
      },
      detail: detailPayload(STORAGE_R2),
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("更多操作 R2 media"));
    await userEvent.click(screen.getByRole("menuitem", { name: "停用" }));
    const card = await screen.findByRole("dialog", {
      name: "停用存储 R2 media",
    });
    expect(card).toHaveClass("mf-storage-lifecycle-confirm-card");
    expect(
      within(card).getByRole("region", { name: "存储操作确认正文" }),
    ).toBeVisible();
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).endsWith("/api/storages/r2-media/disable") &&
          (init as RequestInit | undefined)?.method === "POST",
      ),
    ).toBe(false);
    await userEvent.click(
      within(card).getByRole("button", { name: "确认停用" }),
    );
    expect(await screen.findByText("已停用「R2 media」。")).toBeVisible();
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith("/api/storages/r2-media/disable") &&
          init?.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it("closes unresolved Enable without offering a manual verification button", async () => {
    const disabled = {
      ...STORAGE_R2,
      enabled: false,
      references: {
        ...STORAGE_R2.references,
        total: 0,
        resourceLibraries: 0,
        mediaLibraries: 0,
      },
    };
    const fetchMock = stubWorkspace({
      items: [disabled],
      detail: detailPayload(disabled),
      onSave: () => [500, errorPayload("internal_error")],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("更多操作 R2 media"));
    await userEvent.click(screen.getByRole("menuitem", { name: "启用" }));
    const card = await screen.findByRole("dialog", {
      name: "启用存储 R2 media",
    });
    vi.useFakeTimers();
    try {
      fireEvent.click(within(card).getByRole("button", { name: "确认启用" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_100);
      });
      expect(screen.getByText("操作超时，请以实际页面为准")).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(card).not.toBeInTheDocument());
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith("/api/storages/r2-media/enable") &&
          init?.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it("blocks disable and removal on current references without sending a command", async () => {
    const fetchMock = stubWorkspace({ items: [STORAGE_LOCAL] });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByLabelText("更多操作 Local source"),
    );
    await userEvent.click(screen.getByRole("menuitem", { name: "停用" }));
    const disable = await screen.findByRole("alertdialog", {
      name: "仍有启用的库引用 Local source",
    });
    expect(
      within(disable).queryByRole("button", { name: "确认停用" }),
    ).toBeNull();
    expect(within(disable).queryByRole("alert")).toBeNull();
    expect(within(disable).getByText(/Source.*已启用/)).toBeVisible();
    expect(within(disable).queryByText(/Movies/)).toBeNull();
    await userEvent.click(
      within(disable).getByRole("button", { name: /^关闭$/ }),
    );
    await waitFor(() => expect(disable).not.toBeInTheDocument());

    const row = await screen.findByLabelText("更多操作 Local source");
    await userEvent.click(row);
    await userEvent.click(screen.getByRole("menuitem", { name: "移除配置" }));
    const remove = await screen.findByRole("alertdialog", {
      name: "仍有启用的库引用 Local source",
    });
    expect(
      within(remove).queryByRole("button", { name: "确认移除" }),
    ).toBeNull();
    expect(within(remove).queryByRole("alert")).toBeNull();
    expect(within(remove).getByText(/Movies.*已停用/)).toBeVisible();
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).startsWith("/api/storages/") &&
          ["POST", "DELETE"].includes(
            (init as RequestInit | undefined)?.method ?? "GET",
          ),
      ),
    ).toBe(false);
  });

  it.each([
    {
      title: "仍有库引用",
      references: {
        total: 1,
        truncated: false,
        resourceLibraries: [],
        mediaLibraries: [
          { id: "movies", name: "Movies", enabled: false, path: "Archive" },
        ],
      },
      expected: /Movies.*已停用/,
    },
    {
      title: "库引用尚未核清",
      references: {
        total: 1,
        truncated: true,
        resourceLibraries: [],
        mediaLibraries: [],
      },
      expected: /引用清单不完整/,
    },
  ])(
    "blocks removal in one card and checks whether disable is allowed: $title",
    async ({ title, references, expected }) => {
      const fetchMock = stubWorkspace({
        items: [STORAGE_LOCAL],
        detail: detailPayload(STORAGE_LOCAL, { references }),
      });
      authStore.setToken(TOKEN);
      renderApp("/storage");
      await userEvent.click(
        await screen.findByLabelText("更多操作 Local source"),
      );
      await userEvent.click(screen.getByRole("menuitem", { name: "移除配置" }));
      const card = await screen.findByRole("alertdialog", {
        name: `${title} Local source`,
      });
      expect(within(card).getByText(expected)).toBeVisible();
      expect(
        within(card).queryByRole("button", { name: "确认移除" }),
      ).toBeNull();
      expect(
        within(card).getByRole("button", { name: /^关闭$/ }),
      ).toBeEnabled();
      expect(commandCalls(fetchMock, "DELETE")).toHaveLength(0);
      await userEvent.click(
        within(card).getByRole("button", { name: /^关闭$/ }),
      );
      await waitFor(() => expect(card).not.toBeInTheDocument());
      await userEvent.click(screen.getByLabelText("更多操作 Local source"));
      await userEvent.click(screen.getByRole("menuitem", { name: "停用" }));
      if (references.truncated) {
        const blocked = await screen.findByRole("alertdialog", {
          name: "库引用尚未核清 Local source",
        });
        expect(
          within(blocked).queryByRole("button", { name: "确认停用" }),
        ).toBeNull();
      } else {
        const disable = await screen.findByRole("dialog", {
          name: "停用存储 Local source",
        });
        expect(
          within(disable).getByRole("button", { name: "确认停用" }),
        ).toBeEnabled();
      }
      expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
    },
  );

  it("closes a failed enable read and still enables with truncated references", async () => {
    const disabled = {
      ...STORAGE_R2,
      enabled: false,
    };
    const truncatedReferences = {
      total: 3,
      resourceLibraries: [
        { id: "archive", name: "Archive", enabled: false, path: "Archive" },
      ],
      mediaLibraries: [],
      truncated: true,
    };
    let authorityAttempts = 0;
    let enablePosts = 0;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        authorityAttempts += 1;
        if (authorityAttempts === 1) {
          return jsonResponse(errorPayload("service_unavailable"), 503);
        }
        return jsonResponse({
          active: SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/r2-media/edit")) {
        return jsonResponse({
          ...SMB_EDIT_PROJECTION,
          storage: {
            ...SMB_EDIT_PROJECTION.storage,
            id: STORAGE_R2.id,
            name: STORAGE_R2.name,
            type: STORAGE_R2.type,
            rootPath: STORAGE_R2.location.rootPath,
            readOnly: STORAGE_R2.readOnly,
            enabled: false,
            options: {
              bucket: "media",
              endpoint: "https://r2.example",
              accessKeyEnv: "MF_R2_ACCESS",
              secretKeyEnv: "MF_R2_SECRET",
            },
            secretReadiness: STORAGE_R2.secretReadiness,
          },
        });
      }
      if (url.endsWith("/api/storages/r2-media/enable") && method === "POST") {
        enablePosts += 1;
        return formWriteResponse(
          saveResponsePayload({ enabled: true }),
          200,
          init,
        );
      }
      if (url.endsWith("/storage/r2-media") && method === "GET") {
        return jsonResponse(
          detailPayload(disabled, { references: truncatedReferences }),
        );
      }
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(commandInventoryPayload([disabled]));
      }
      return jsonResponse(detailPayload(disabled));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const more = await screen.findByLabelText("更多操作 R2 media");
    await userEvent.click(more);
    await userEvent.click(screen.getByRole("menuitem", { name: "启用" }));
    const failed = await screen.findByRole("dialog", {
      name: "启用存储 R2 media",
    });
    const close = within(failed).getByRole("button", { name: "关闭" });
    expect(within(failed).getAllByRole("button")).toEqual([
      within(failed).getByRole("button", { name: "关闭启用存储" }),
      close,
    ]);
    expect(within(failed).getByRole("alert")).toHaveTextContent("加载失败");
    await userEvent.click(close);
    await waitFor(() => expect(failed).not.toBeInTheDocument());
    expect(more).toHaveFocus();
    expect(enablePosts).toBe(0);
    expect(authorityAttempts).toBe(1);

    await userEvent.click(more);
    await userEvent.click(screen.getByRole("menuitem", { name: "启用" }));
    const enabled = await screen.findByRole("dialog", {
      name: "启用存储 R2 media",
    });
    expect(within(enabled).getByText(/共 3 项库引用/)).toBeVisible();
    expect(within(enabled).queryByText("仍有启用的库引用")).toBeNull();
    const confirmEnable = within(enabled).getByRole("button", {
      name: "确认启用",
    });
    await waitFor(() => expect(confirmEnable).toBeEnabled());
    await userEvent.click(confirmEnable);
    await waitFor(() => expect(enablePosts).toBe(1));
    expect(await screen.findByText("已启用「R2 media」。")).toBeVisible();
  });

  it("closes a slow missing lifecycle opening and retries only the failed list read", async () => {
    const current = {
      ...SMB_EDIT_PROJECTION.active,
      revisionId: "rev-2",
      version: 4,
      revisionSequence: 3,
      digest: "digest-2",
    };
    let finishProjection!: (response: Response) => void;
    const projection = new Promise<Response>((resolve) => {
      finishProjection = resolve;
    });
    let inventoryReads = 0;
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        inventoryReads += 1;
        if (inventoryReads === 2) {
          return jsonResponse(errorPayload("service_unavailable"), 503);
        }
        return jsonResponse(
          inventoryReads === 1
            ? commandInventoryPayload([STORAGE_R2, STORAGE_SMB])
            : { ...commandInventoryPayload([STORAGE_SMB]), active: current },
        );
      }
      if (url === "/api/storages") {
        return jsonResponse({
          active: current,
          sideEffects: "none",
        });
      }
      if (url === "/api/storages/r2-media/edit") return projection;
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const more = await screen.findByLabelText("更多操作 R2 media");
    await userEvent.click(more);
    await userEvent.click(screen.getByRole("menuitem", { name: "移除配置" }));
    const loading = await screen.findByRole("dialog", {
      name: "移除存储配置 R2 media",
    });
    expect(within(loading).getByText("加载中")).toBeVisible();
    finishProjection(jsonResponse(errorPayload("storage_not_found"), 404));
    expect(loading).toBeVisible();
    expect(inventoryReads).toBe(1);
    expect(
      await screen.findByText("存储已不在当前配置中。", {}, { timeout: 4_000 }),
    ).toBeVisible();
    expect(loading).not.toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(await screen.findByText(/清单未更新，显示上次结果/)).toBeVisible();
    expect(more).toBeVisible();
    expect(screen.getByRole("button", { name: "+ 添加存储" })).toHaveFocus();

    await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await waitFor(() => expect(more).not.toBeInTheDocument());
    expect(screen.queryByText(/清单未更新，显示上次结果/)).toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      expect.stringContaining(INVENTORY_PATH),
      "/api/storages",
      "/api/storages/r2-media/edit",
      expect.stringContaining(INVENTORY_PATH),
      expect.stringContaining(INVENTORY_PATH),
    ]);
  });

  it.each([
    "ready",
    "referenced",
    "already disabled",
    "projection drift",
    "detail drift",
    "detail unavailable",
  ] as const)(
    "opens Disable from an older inventory when the current reads are %s",
    async (scenario) => {
      const current = {
        ...SMB_EDIT_PROJECTION.active,
        revisionId: "rev-2",
        version: 4,
        revisionSequence: 3,
        digest: "digest-2",
      };
      const latest =
        scenario === "detail drift"
          ? {
              ...current,
              revisionId: "rev-3",
              version: 5,
              revisionSequence: 4,
              digest: "digest-3",
            }
          : current;
      const storage = {
        ...STORAGE_SMB,
        name: "当前媒体存储",
        enabled: scenario !== "already disabled",
      };
      const resourceLibraries =
        scenario === "referenced"
          ? [{ id: "archive", name: "归档库", enabled: true, path: "Archive" }]
          : [];
      const references = {
        resourceLibraries,
        mediaLibraries: [],
        total: resourceLibraries.length,
        truncated: false,
      };
      let inventoryReads = 0;
      const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        expect(init?.method ?? "GET").toBe("GET");
        if (url.startsWith(INVENTORY_PATH)) {
          return jsonResponse(
            ++inventoryReads === 1
              ? commandInventoryPayload([STORAGE_SMB])
              : { ...commandInventoryPayload([storage]), active: latest },
          );
        }
        if (url === "/api/storages") {
          return jsonResponse({ active: current, sideEffects: "none" });
        }
        if (url === "/api/storages/nas-media/edit") {
          return jsonResponse(
            scenario === "projection drift"
              ? SMB_EDIT_PROJECTION
              : {
                  ...SMB_EDIT_PROJECTION,
                  active: current,
                  storage: { ...SMB_EDIT_PROJECTION.storage, ...storage },
                },
          );
        }
        if (url === "/api/operations/storage-management/storage/nas-media") {
          if (scenario === "detail unavailable") {
            return jsonResponse(errorPayload("service_unavailable"), 503);
          }
          return jsonResponse(
            detailPayload(storage, { activeConfiguration: latest, references }),
          );
        }
        throw new Error(`Unexpected request: ${url}`);
      });
      vi.stubGlobal("fetch", fetchMock);
      authStore.setToken(TOKEN);
      renderApp("/storage");

      await userEvent.click(await screen.findByLabelText("更多操作 NAS 媒体"));
      await userEvent.click(screen.getByRole("menuitem", { name: "停用" }));
      if (scenario === "referenced") {
        const block = await screen.findByRole("alertdialog", {
          name: "仍有启用的库引用 当前媒体存储",
        });
        expect(within(block).getByText(/归档库/)).toBeVisible();
        expect(
          within(block).queryByRole("button", { name: "确认停用" }),
        ).toBeNull();
      } else if (scenario === "detail unavailable") {
        const failed = await screen.findByRole("dialog", {
          name: "停用存储 NAS 媒体",
        });
        expect(within(failed).getByRole("alert")).toHaveTextContent("加载失败");
        expect(
          within(failed).queryByRole("button", { name: "确认停用" }),
        ).toBeNull();
      } else {
        const drift =
          scenario === "projection drift" || scenario === "detail drift";
        const dialog = await screen.findByRole("dialog", {
          name: `停用存储 ${drift ? "NAS 媒体" : storage.name}`,
        });
        const confirm = within(dialog).getByRole("button", {
          name: "确认停用",
        });
        if (scenario === "ready") expect(confirm).toBeEnabled();
        else expect(confirm).toBeDisabled();
        if (drift)
          expect(
            within(dialog).getByText(/读取时当前配置已变化，本次没有提交/),
          ).toBeVisible();
        if (scenario === "already disabled") {
          expect(within(dialog).getByText(/无需再次提交/)).toBeVisible();
          expect(
            within(dialog).queryByRole("button", { name: "确认启用" }),
          ).toBeNull();
        }
      }
      await waitFor(() => expect(inventoryReads).toBe(2));
      expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
      expect(commandCalls(fetchMock, "DELETE")).toHaveLength(0);
    },
  );

  it("closes unresolved Disable with only the upper-right warning", async () => {
    const fetchMock = stubWorkspace({
      items: [STORAGE_R2],
      editProjection: {
        ...SMB_EDIT_PROJECTION,
        storage: {
          ...SMB_EDIT_PROJECTION.storage,
          id: STORAGE_R2.id,
          name: STORAGE_R2.name,
          type: STORAGE_R2.type,
          rootPath: STORAGE_R2.location.rootPath,
          readOnly: STORAGE_R2.readOnly,
          options: {
            bucket: "media",
            endpoint: "https://r2.example",
            accessKeyEnv: "MF_R2_ACCESS",
            secretKeyEnv: "MF_R2_SECRET",
          },
          secretReadiness: STORAGE_R2.secretReadiness,
        },
      },
      detail: detailPayload(STORAGE_R2),
      onSave: () => [500, errorPayload("internal_error")],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("更多操作 R2 media"));
    await userEvent.click(screen.getByRole("menuitem", { name: "停用" }));
    const card = await screen.findByRole("dialog", {
      name: "停用存储 R2 media",
    });
    vi.useFakeTimers();
    try {
      fireEvent.click(within(card).getByRole("button", { name: "确认停用" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_100);
      });
      expect(screen.getByText("操作超时，请以实际页面为准")).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(card).not.toBeInTheDocument());
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith("/api/storages/r2-media/disable") &&
          init?.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it.each([
    { from: false, target: "enable" as const },
    { from: true, target: "disable" as const },
  ])(
    "does not republish a $target after concurrent state change",
    async ({ from, target }) => {
      const beforeActive = SMB_EDIT_PROJECTION.active;
      const afterActive = {
        revisionId: "rev-2",
        version: 4,
        revisionSequence: 3,
        status: "active",
        digest: "digest-2",
      };
      let changed = false;
      let posts = 0;
      const row = { ...STORAGE_R2, enabled: from };
      const currentRow = () => ({ ...row, enabled: changed ? !from : from });
      const projection = () => ({
        ...SMB_EDIT_PROJECTION,
        storage: {
          ...SMB_EDIT_PROJECTION.storage,
          id: STORAGE_R2.id,
          name: STORAGE_R2.name,
          type: STORAGE_R2.type,
          rootPath: STORAGE_R2.location.rootPath,
          readOnly: STORAGE_R2.readOnly,
          enabled: currentRow().enabled,
          options: {
            bucket: "media",
            endpoint: "https://r2.example",
            accessKeyEnv: "MF_R2_ACCESS",
            secretKeyEnv: "MF_R2_SECRET",
          },
          secretReadiness: STORAGE_R2.secretReadiness,
        },
        active: changed ? afterActive : beforeActive,
      });
      const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url === "/api/storages" && method === "GET") {
          return jsonResponse({
            active: changed ? afterActive : beforeActive,
            sideEffects: "none",
          });
        }
        if (url.endsWith("/api/storages/r2-media/edit")) {
          return jsonResponse(projection());
        }
        if (
          url.endsWith(`/api/storages/r2-media/${target}`) &&
          method === "POST"
        ) {
          posts += 1;
          changed = true;
          return formWriteResponse(
            errorPayload(`storage_${target}_stale`),
            409,
            init,
          );
        }
        if (url.endsWith("/storage/r2-media")) {
          return jsonResponse(
            detailPayload(currentRow(), {
              activeConfiguration: changed ? afterActive : beforeActive,
            }),
          );
        }
        if (url.startsWith(INVENTORY_PATH)) {
          const inventory = commandInventoryPayload([currentRow()]) as Record<
            string,
            unknown
          >;
          return jsonResponse({
            ...inventory,
            active: changed ? afterActive : beforeActive,
          });
        }
        return jsonResponse(detailPayload(currentRow()));
      });
      vi.stubGlobal("fetch", fetchMock);
      authStore.setToken(TOKEN);
      renderApp("/storage");

      await userEvent.click(await screen.findByLabelText("更多操作 R2 media"));
      await userEvent.click(
        screen.getByRole("menuitem", {
          name: target === "enable" ? "启用" : "停用",
        }),
      );
      const card = await screen.findByRole("dialog", {
        name: `${target === "enable" ? "启用" : "停用"}存储 R2 media`,
      });
      await userEvent.click(
        within(card).getByRole("button", {
          name: target === "enable" ? "确认启用" : "确认停用",
        }),
      );
      expect(
        await screen.findByText(
          `${target === "enable" ? "启用" : "停用"}未完成：生效配置已变化，本次未生效。请核对更新后的清单再操作。`,
        ),
      ).toBeVisible();
      expect(card).not.toBeInTheDocument();
      const rowAfter = screen.getByRole("row", { name: /R2 media/ });
      expect(rowAfter).toHaveTextContent(from ? "已停用" : "已启用");
      expect(screen.queryByText(/^已核对：/)).toBeNull();
      expect(posts).toBe(1);
    },
  );

  it("reconciles a lost removal receipt by its submission ID without resending", async () => {
    const beforeActive = SMB_EDIT_PROJECTION.active;
    const afterActive = {
      revisionId: "rev-2",
      version: 4,
      revisionSequence: 3,
      status: "active",
      digest: "digest-2",
    };
    let applied = false;
    let deletePosts = 0;
    let submissionId: string;
    const projection = () => ({
      ...SMB_EDIT_PROJECTION,
      storage: {
        ...SMB_EDIT_PROJECTION.storage,
        id: STORAGE_R2.id,
        name: STORAGE_R2.name,
        type: STORAGE_R2.type,
        rootPath: STORAGE_R2.location.rootPath,
        readOnly: STORAGE_R2.readOnly,
        options: {
          bucket: "media",
          endpoint: "https://r2.example",
          accessKeyEnv: "MF_R2_ACCESS",
          secretKeyEnv: "MF_R2_SECRET",
        },
        secretReadiness: STORAGE_R2.secretReadiness,
      },
      active: applied ? afterActive : beforeActive,
    });
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: applied ? afterActive : beforeActive,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/r2-media/edit")) {
        return applied
          ? jsonResponse(errorPayload("storage_not_found"), 404)
          : jsonResponse(projection());
      }
      if (url === "/api/storages/r2-media" && method === "DELETE") {
        applied = true;
        deletePosts += 1;
        submissionId = JSON.parse(String(init?.body)).submissionId;
        return jsonResponse(errorPayload("internal_error"), 500);
      }
      if (url.includes("/storage-management/submission?") && method === "GET") {
        expect(url).toContain(`submissionId=${submissionId}`);
        return jsonResponse({
          state: "COMMITTED",
          submissionId,
          revisionId: afterActive.revisionId,
        });
      }
      if (url.endsWith("/storage/r2-media") && method === "GET") {
        return jsonResponse(detailPayload(STORAGE_R2));
      }
      if (url.startsWith(INVENTORY_PATH)) {
        const base = commandInventoryPayload(
          applied ? [] : [STORAGE_R2],
        ) as Record<string, unknown>;
        return jsonResponse({
          ...base,
          active: applied ? afterActive : beforeActive,
        });
      }
      return jsonResponse(detailPayload(STORAGE_R2));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("更多操作 R2 media"));
    await userEvent.click(screen.getByRole("menuitem", { name: "移除配置" }));
    const remove = await screen.findByRole("alertdialog", {
      name: "移除存储配置 R2 media",
    });
    vi.useFakeTimers();
    try {
      fireEvent.click(within(remove).getByRole("button", { name: "确认移除" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_600);
      });
      expect(screen.getByText("已核对：本次提交已生效。")).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => {
      expect(remove).not.toBeInTheDocument();
      expect(screen.queryByLabelText("更多操作 R2 media")).toBeNull();
    });
    expect(screen.queryByText("移除待确认")).toBeNull();
    expect(deletePosts).toBe(1);
  });

  it("does not turn a generic 404 into confirmed removal", async () => {
    let requestReturnedUnknown = false;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: requestReturnedUnknown
            ? {
                revisionId: "rev-2",
                version: 4,
                revisionSequence: 3,
                status: "active",
                digest: "digest-2",
              }
            : SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/r2-media/edit")) {
        if (requestReturnedUnknown) {
          return jsonResponse(errorPayload("not_found"), 404);
        }
        return jsonResponse({
          ...SMB_EDIT_PROJECTION,
          storage: {
            ...SMB_EDIT_PROJECTION.storage,
            id: STORAGE_R2.id,
            name: STORAGE_R2.name,
            enabled: STORAGE_R2.enabled,
          },
        });
      }
      if (url.endsWith("/api/storages/r2-media") && method === "DELETE") {
        requestReturnedUnknown = true;
        return jsonResponse(errorPayload("internal_error"), 500);
      }
      if (url.endsWith("/storage/r2-media") && method === "GET") {
        return requestReturnedUnknown
          ? jsonResponse(errorPayload("not_found"), 404)
          : jsonResponse(detailPayload(STORAGE_R2));
      }
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(commandInventoryPayload([STORAGE_R2]));
      }
      return jsonResponse(detailPayload(STORAGE_R2));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("更多操作 R2 media"));
    await userEvent.click(screen.getByRole("menuitem", { name: "移除配置" }));
    const remove = await screen.findByRole("alertdialog", {
      name: "移除存储配置 R2 media",
    });
    vi.useFakeTimers();
    try {
      fireEvent.click(within(remove).getByRole("button", { name: "确认移除" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_100);
      });
      expect(screen.getByText("操作超时，请以实际页面为准")).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(remove).not.toBeInTheDocument());
    expect(screen.queryByText(/^已核对：/)).toBeNull();
    expect(screen.queryByText("移除待确认")).toBeNull();
    expect(screen.getByRole("row", { name: /R2 media/ })).toHaveTextContent(
      "已启用",
    );
    expect(commandCalls(fetchMock, "DELETE")).toHaveLength(1);
  });

  it.each(["stale", "unavailable", "timeout"] as const)(
    "sends no write or receipt read when confirmation authority is %s",
    async (failure) => {
      let authorityReads = 0;
      let releaseRead: (response: Response) => void = () => {};
      const heldRead = new Promise<Response>((resolve) => {
        releaseRead = resolve;
      });
      const projection = {
        ...SMB_EDIT_PROJECTION,
        storage: {
          ...SMB_EDIT_PROJECTION.storage,
          id: STORAGE_R2.id,
          name: STORAGE_R2.name,
        },
      };
      const fetchMock = stubWorkspace({
        items: [STORAGE_R2],
        detail: detailPayload(STORAGE_R2),
        editProjection: projection,
      });
      const fetchWorkspace = fetchMock.getMockImplementation() as (
        input: string,
        init?: RequestInit,
      ) => Promise<Response>;
      fetchMock.mockImplementation(
        async (input: string, init?: RequestInit) => {
          if (
            input === "/api/storages" &&
            init?.method === "GET" &&
            ++authorityReads === 2
          ) {
            expect(init.cache).toBe("no-store");
            if (failure === "timeout") return heldRead;
            if (failure === "unavailable")
              return jsonResponse(
                errorPayload("configuration_unavailable"),
                503,
              );
            return jsonResponse({
              sideEffects: "none",
              active: {
                ...projection.active,
                revisionId: "rev-2",
                revisionSequence: 3,
                digest: "digest-2",
              },
            });
          }
          return fetchWorkspace(input, init);
        },
      );
      authStore.setToken(TOKEN);
      renderApp("/storage");
      const more = await screen.findByLabelText("更多操作 R2 media");
      await userEvent.click(more);
      await userEvent.click(screen.getByRole("menuitem", { name: "移除配置" }));
      const remove = await screen.findByRole("alertdialog", {
        name: "移除存储配置 R2 media",
      });
      const confirm = within(remove).getByRole("button", { name: "确认移除" });
      vi.useFakeTimers();
      try {
        fireEvent.click(confirm);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(
            failure === "timeout" ? 8_100 : 100,
          );
        });
        expect(screen.getByText(/本次未提交/)).toBeVisible();
        expect(remove).not.toBeInTheDocument();
        await act(async () => {
          releaseRead(
            jsonResponse({ active: projection.active, sideEffects: "none" }),
          );
          await vi.advanceTimersByTimeAsync(1);
        });
      } finally {
        vi.useRealTimers();
      }
      expect(authorityReads).toBe(2);
      expect(commandCalls(fetchMock, "DELETE")).toHaveLength(0);
      expect(
        fetchMock.mock.calls.some(([url]) =>
          String(url).includes("/submission?"),
        ),
      ).toBe(false);
      expect(more).toHaveFocus();
    },
  );
});

function commandCalls(
  fetchMock: ReturnType<typeof vi.fn>,
  method: "POST" | "PUT" | "DELETE",
): Array<Record<string, unknown>> {
  return (fetchMock.mock.calls as unknown as [string, RequestInit][])
    .filter(
      ([url, init]) =>
        String(url).startsWith("/api/storages") && init?.method === method,
    )
    .map(([, init]) => JSON.parse(String(init.body ?? "{}")));
}

async function openAddDrawer() {
  await userEvent.click(
    await screen.findByRole("button", { name: "+ 添加存储" }),
  );
  return screen.findByRole("dialog", { name: "添加存储" });
}

/** Step 1..3 walker for a Local Add: name/ID, root, then advanced defaults. */

async function fillLocalAdd(form: ReturnType<typeof within>, id = "new-local") {
  await userEvent.type(form.getByLabelText("名称 *"), "新的本地存储");
  await userEvent.type(form.getByLabelText("存储 ID *"), id);
  await userEvent.click(form.getByRole("button", { name: "下一步" }));
  await userEvent.type(form.getByLabelText("根路径 *"), "/media/new-local");
  await userEvent.click(form.getByRole("button", { name: "下一步" }));
  await userEvent.click(form.getByRole("button", { name: "下一步" }));
}

/** Hold the next command response until the test has observed the in-flight UI. */
function deferredSave(): {
  readonly result: Promise<[number, unknown]>;
  readonly release: (result: [number, unknown]) => void;
} {
  let release: (result: [number, unknown]) => void = () => {};
  const result = new Promise<[number, unknown]>((resolve) => {
    release = resolve;
  });
  return { result, release };
}

/** Click both backdrop routes the shared card exposes: the backdrop element
 * itself and the layer edge (the outer padding around the card). */
function dismissThroughBackdrop(card: HTMLElement) {
  const layer = card.closest(".mf-modal-layer");
  if (!(layer instanceof HTMLElement)) throw new Error("modal layer missing");
  const backdrop = layer.querySelector(".mf-modal-backdrop");
  if (!(backdrop instanceof HTMLElement)) throw new Error("backdrop missing");
  fireEvent.mouseDown(backdrop);
  fireEvent.mouseDown(layer);
}

describe("Storage Add/Edit drawer", () => {
  async function advanceEditToReview(form: HTMLElement, name?: string) {
    if (name !== undefined) {
      await userEvent.clear(within(form).getByLabelText("名称 *"));
      await userEvent.type(within(form).getByLabelText("名称 *"), name);
    }
    await userEvent.click(within(form).getByRole("button", { name: "下一步" }));
    await userEvent.click(within(form).getByRole("button", { name: "下一步" }));
    await userEvent.click(within(form).getByRole("button", { name: "下一步" }));
  }

  it("stays closed on normal entry and opens step 1 on explicit Add", async () => {
    stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await screen.findByRole("heading", { name: "存储管理" });
    expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull();

    const form = within(await openAddDrawer());
    // Prescribed four-step rail in Contract order.
    const steps = form.getAllByRole("listitem");
    expect(steps.map((step) => step.textContent?.replace(/\s/g, ""))).toEqual([
      "1基本信息",
      "2连接配置",
      "3高级设置",
      "4确认",
    ]);
    // Step 1 field order: 名称 → 存储 ID → 存储类型.
    expect(form.getAllByRole("textbox").map((input) => input.id)).toEqual([
      "mf-storage-name",
      "mf-storage-id",
    ]);
    expect(form.getByLabelText("存储类型 *")).toBeInTheDocument();
    // Keyboard focus moved into the drawer.
    expect(document.activeElement?.getAttribute("id")).toBe("mf-storage-name");
    // Storage has no notes input.
    expect(form.queryByLabelText(/备注/)).toBeNull();
    expect(form.queryByText("备注")).toBeNull();
  });

  it("keeps inventory context and restores focus to the invoker on Cancel", async () => {
    const fetchMock = stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    // The inventory stays visible as context beside the drawer.
    expect(screen.getByRole("table")).toBeVisible();

    await userEvent.click(form.getByRole("button", { name: "取消" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull(),
    );
    // The layer's unmount restores focus to the invoking entry, which lands in
    // the same commit that removes the card.
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("id")).toBe(
        "mf-add-storage-button",
      ),
    );
    expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
  });

  it("closes on Escape without submitting a candidate", async () => {
    const fetchMock = stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await userEvent.type(form.getByLabelText("名称 *"), "半成品");
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull(),
    );
    expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
  });

  it("keeps a pending Add and its single request when the backdrop is clicked", async () => {
    const deferred = deferredSave();
    const fetchMock = stubWorkspace({
      items: [STORAGE_LOCAL],
      onSave: () => deferred.result,
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "pending-add");
    await userEvent.click(form.getByRole("button", { name: "保存" }));

    const card = screen.getByRole("dialog", { name: "添加存储" });
    expect(card.querySelector(".mf-storage-form-submit")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(form.getByRole("button", { name: "取消" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    await userEvent.keyboard("{Escape}");
    dismissThroughBackdrop(card);
    expect(screen.getByRole("dialog", { name: "添加存储" })).toBeVisible();
    // The card stayed mounted with the submitted input; the command was sent
    // once and never replayed by the backdrop gesture.
    expect(form.getByText("新的本地存储")).toBeVisible();
    expect(form.getByText("pending-add")).toBeVisible();
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);

    deferred.release([200, saveResponsePayload({ id: "pending-add" })]);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull(),
    );
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("keeps a pending Edit open on backdrop clicks and shows a known rejection in place", async () => {
    const deferred = deferredSave();
    const fetchMock = stubWorkspace({
      onSave: () => deferred.result,
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await userEvent.click(
      await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
    );
    const form = within(
      await screen.findByRole("dialog", { name: "编辑存储 nas-media" }),
    );
    await userEvent.type(form.getByLabelText("名称 *"), " 保存中");
    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    await userEvent.click(form.getByRole("button", { name: "保存并激活" }));

    const card = screen.getByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    expect(card.querySelector(".mf-storage-form-submit")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(form.getByRole("button", { name: "取消" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    dismissThroughBackdrop(card);
    expect(
      screen.getByRole("dialog", { name: "编辑存储 nas-media" }),
    ).toBeVisible();
    expect(commandCalls(fetchMock, "PUT")).toHaveLength(1);

    deferred.release([
      409,
      errorPayload("storage_duplicate", {
        durableState: "active_preserved",
      }),
    ]);
    expect(await form.findByText(/该存储 ID 已存在/)).toBeVisible();
    // The rejected card remains with the retained input and no automatic PUT.
    await userEvent.click(form.getByRole("button", { name: /基本信息/ }));
    expect(form.getByLabelText("名称 *")).toHaveValue("NAS 媒体 保存中");
    expect(commandCalls(fetchMock, "PUT")).toHaveLength(1);
  });

  it("[Task64.2] ignores backdrop clicks during Add, then fades without keeping a recovery card", async () => {
    const deferred = deferredSave();
    const fetchMock = stubWorkspace({
      items: [STORAGE_LOCAL],
      onSave: () => deferred.result,
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "unknown-backdrop");
    vi.useFakeTimers();
    fireEvent.click(form.getByRole("button", { name: "保存" }));

    const card = screen.getByRole("dialog", { name: "添加存储" });
    expect(form.getByRole("button", { name: "保存" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    dismissThroughBackdrop(card);
    expect(screen.getByRole("dialog", { name: "添加存储" })).toBeVisible();

    deferred.release([500, errorPayload("internal_error")]);
    expect(form.queryByLabelText("保存结果")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8100);
    });
    vi.useRealTimers();
    expect(screen.getByText("操作超时，请以实际页面为准")).toBeVisible();
    await waitFor(() => expect(card).not.toBeInTheDocument());
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("blocks an invalid step instead of advancing", async () => {
    stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    expect(await form.findByText("请输入存储名称")).toBeVisible();

    await userEvent.type(form.getByLabelText("名称 *"), "坏的 ID");
    await userEvent.type(form.getByLabelText("存储 ID *"), "Bad ID");
    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    expect(await form.findByText(/存储 ID 仅支持小写字母/)).toBeVisible();
    // Still on step 1 with the entered values preserved.
    expect(form.getByLabelText("名称 *")).toHaveValue("坏的 ID");
    expect(form.queryByLabelText("根路径 *")).toBeNull();
  });

  it("prefills Edit from one exact Active object and preserves unexposed options", async () => {
    const fetchMock = stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await userEvent.click(
      await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    const form = within(drawer);
    // The immutable ID is visible and read-only.
    const idInput = form.getByLabelText("存储 ID *");
    expect(idInput).toBeDisabled();
    expect(idInput).toHaveValue("nas-media");
    expect(form.getByLabelText("名称 *")).toHaveValue("NAS 媒体");

    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    // Step 2 shows this provider's connection fields only.
    expect(form.getByLabelText("主机地址")).toHaveValue("nas.example");
    expect(form.getByLabelText("密码环境变量")).toHaveValue("MF_NAS_PASSWORD");
    expect(form.getByLabelText("端口")).toHaveValue("445");
    // A field from another provider never renders.
    expect(form.queryByLabelText("存储桶")).toBeNull();

    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    // Step 3 carries the state and supported advanced settings.
    expect(form.getByLabelText("最大并发")).toHaveValue("4");
    expect(form.getByLabelText("连接超时(秒)")).toHaveValue("30");

    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    // Step 4 is a bounded, secret-free summary.
    const summary = drawer.textContent ?? "";
    expect(summary).toContain("nas.example");
    expect(summary).toContain("MF_NAS_PASSWORD");
    expect(summary).toMatch(
      /表单未展示的\s*1\s*个受支持选项将按当前 Active 原样保留/,
    );
    expect(summary).toContain("MF_NAS_PASSWORD (UNSET)");
    expect(summary).not.toContain("部署尚未注入这些凭据引用");
    expect(summary).toContain(
      "保存只校验配置，不检查凭据或连接。保存后可用「查看」检查连接和读取。",
    );

    await userEvent.click(form.getByRole("button", { name: "保存并激活" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "编辑存储 nas-media" }),
      ).toBeNull(),
    );
    const puts = commandCalls(fetchMock, "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({
      storageId: "nas-media",
      type: "smb",
      expectedRevisionId: "rev-1",
      // The optimistic identity is the revisionSequence of the Active the form
      // opened, never a value the operator had to copy.
      expectedVersion: 2,
      expectedDigest: "digest-1",
    });
    // The prefill exposed the readiness state so an unset credential is an
    // actionable recovery before Save, not a silent failure afterwards.
    expect(
      (fetchMock.mock.calls as unknown as [string][]).some(([url]) =>
        String(url).endsWith("/api/storages/nas-media/edit"),
      ),
    ).toBe(true);
    // Only SMB-valid options travel; the unexposed option is preserved by
    // omission instead of being cleared.
    const sent = puts[0]?.options as Record<string, unknown>;
    expect(sent.pageSize).toBeUndefined();
    expect(sent.domain).toBe("WORKGROUP");
    // The refreshed list comes from the published successor authority.
    const inventoryCalls = (
      fetchMock.mock.calls as unknown as [string][]
    ).filter(([url]) => String(url).startsWith(INVENTORY_PATH));
    expect(inventoryCalls.length).toBeGreaterThan(1);
  });

  it.each([
    {
      enabled: true,
      name: "启用存储已编辑",
      message: "已保存存储「启用存储已编辑」。",
      expires: true,
    },
    {
      enabled: false,
      name: "停用存储已编辑",
      message: "已保存存储「停用存储已编辑」；保存为停用。",
      expires: false,
    },
  ])(
    "confirms an edited $enabled storage with one short toast",
    async ({ enabled, name, message, expires }) => {
      const savedStorage = { ...STORAGE_SMB, enabled };
      const fetchMock = stubWorkspace({
        items: [savedStorage],
        editProjection: {
          ...SMB_EDIT_PROJECTION,
          storage: {
            ...SMB_EDIT_PROJECTION.storage,
            enabled,
          },
        },
        onSave: () => [200, saveResponsePayload({ enabled, name })],
      });
      authStore.setToken(TOKEN);
      renderApp("/storage");

      const editTrigger = await screen.findByRole("button", {
        name: "编辑 NAS 媒体",
      });
      await userEvent.click(editTrigger);
      const drawer = await screen.findByRole("dialog", {
        name: "编辑存储 nas-media",
      });
      await advanceEditToReview(drawer, name);
      await userEvent.click(
        within(drawer).getByRole("button", { name: "保存并激活" }),
      );

      const toast = await screen.findByText(message);
      expect(toast.closest(".mf-storage-success-toast")).not.toBeNull();
      expect(screen.queryByRole("button", { name: "知道了" })).toBeNull();
      expect(commandCalls(fetchMock, "PUT")).toHaveLength(1);
      await waitFor(() => expect(editTrigger).toHaveFocus());
      if (expires) {
        await waitFor(() => expect(screen.queryByText(message)).toBeNull(), {
          timeout: 5_000,
        });
      }
    },
  );

  it("[Task64.2] closes unresolved Edit without showing a success toast", async () => {
    const fetchMock = stubWorkspace({
      onSave: () => [500, errorPayload("internal_error")],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    await advanceEditToReview(drawer, "未知编辑结果");
    vi.useFakeTimers();
    fireEvent.click(within(drawer).getByRole("button", { name: "保存并激活" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8100);
    });
    vi.useRealTimers();
    expect(screen.getByText("操作超时，请以实际页面为准")).toBeVisible();
    await waitFor(() => expect(drawer).not.toBeInTheDocument());
    expect(screen.queryByText(/已保存存储「/)).toBeNull();
    expect(commandCalls(fetchMock, "PUT")).toHaveLength(1);
  });

  it("retries only the list read after an Edit succeeds but its refresh fails", async () => {
    let inventoryReads = 0;
    let putCount = 0;
    const successMessage = "已保存存储「刷新失败后已保存」。";
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/nas-media/edit")) {
        return jsonResponse(SMB_EDIT_PROJECTION);
      }
      if (url.startsWith(INVENTORY_PATH)) {
        inventoryReads += 1;
        if (inventoryReads === 2) {
          return jsonResponse(errorPayload("service_unavailable"), 503);
        }
        return jsonResponse(commandInventoryPayload([STORAGE_SMB]));
      }
      if (url === "/api/storages/nas-media" && method === "PUT") {
        putCount += 1;
        return formWriteResponse(
          saveResponsePayload({ name: "刷新失败后已保存" }),
          200,
          init,
        );
      }
      return jsonResponse(errorPayload("not_found"), 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    await advanceEditToReview(drawer, "刷新失败后已保存");
    await userEvent.click(
      within(drawer).getByRole("button", { name: "保存并激活" }),
    );

    const toast = await screen.findByText(successMessage);
    expect(toast.closest(".mf-storage-success-toast")).not.toBeNull();
    // A failed reread keeps the same page and labels it as not current instead
    // of replacing the workspace with an unavailable boundary.
    expect(await screen.findByText(/清单未更新，显示上次结果/)).toBeVisible();
    expect(screen.getByRole("button", { name: "编辑 NAS 媒体" })).toBeVisible();
    expect(screen.queryByText("存储管理不可用")).toBeNull();
    expect(putCount).toBe(1);
    expect(inventoryReads).toBeGreaterThanOrEqual(2);
    await waitFor(() => expect(screen.queryByText(successMessage)).toBeNull(), {
      timeout: 5_000,
    });
    expect(screen.getByText(/清单未更新，显示上次结果/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "重新读取" }));

    expect(
      await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
    ).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByText(/清单未更新，显示上次结果/)).toBeNull(),
    );
    expect(inventoryReads).toBeGreaterThanOrEqual(3);
    // Only the list read was retried; the confirmed write is never replayed.
    expect(putCount).toBe(1);
  });

  it("keeps a failed Save correctable and never replays it automatically", async () => {
    const fetchMock = stubWorkspace({
      onSave: () => [
        409,
        errorPayload("storage_duplicate", {
          durableState: "active_preserved",
          nextAction: "choose a different Storage ID, then retry",
        }),
      ],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const drawer = await openAddDrawer();
    const form = within(drawer);
    await fillLocalAdd(form, "taken-id");
    await userEvent.click(form.getByRole("button", { name: "保存" }));

    expect(await form.findByText(/该存储 ID 已存在/)).toBeVisible();
    // The rejected candidate stays correctable and the drawer stays open; the
    // operator walks back to step 1 and fixes the named field.
    await userEvent.click(form.getByRole("button", { name: /基本信息/ }));
    expect(form.getByLabelText("名称 *")).toHaveValue("新的本地存储");
    expect(form.getByLabelText("存储 ID *")).toHaveValue("taken-id");
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("keeps Save blocked when explicit authority verification fails", async () => {
    const fetchMock = stubWorkspace({
      onSave: () => [409, errorPayload("configuration_version_conflict")],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "verify-failed");
    await userEvent.click(form.getByRole("button", { name: "保存" }));
    await form.findByRole("button", { name: "重新读取" });
    fetchMock.mockResolvedValueOnce(
      jsonResponse(errorPayload("configuration_unavailable"), 503),
    );
    await userEvent.click(form.getByRole("button", { name: "重新读取" }));
    expect(await form.findByText(/无法读取当前状态/)).toBeVisible();
    expect(form.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it.each([
    [403, errorPayload("forbidden"), /没有管理与激活存储配置的权限/],
    [400, errorPayload("invalid_request"), /请修正名称、存储 ID/],
    [422, errorPayload("storage_validation_failed"), /未通过完整校验/],
    [
      409,
      errorPayload("configuration_version_conflict"),
      /Active 配置在打开表单后已变化/,
    ],
    [
      503,
      errorPayload("configuration_unavailable", { reason: "active_missing" }),
      /没有已激活的托管配置/,
    ],
  ] as Array<[number, Record<string, unknown>, RegExp]>)(
    "maps failure %i to its recovery action",
    async (status, payload, pattern) => {
      stubWorkspace({ onSave: () => [status, payload] });
      authStore.setToken(TOKEN);
      renderApp("/storage");
      const form = within(await openAddDrawer());
      await fillLocalAdd(form, `case-${status}`);
      await userEvent.click(form.getByRole("button", { name: "保存" }));
      expect(await form.findByText(pattern)).toBeVisible();
      // Stale/unavailable authority requires explicit verification before resubmission.
      const needsVerification = [
        "configuration_version_conflict",
        "configuration_unavailable",
      ].includes((payload.error as { code: string }).code);
      if (needsVerification)
        expect(form.getByRole("button", { name: "保存" })).toBeDisabled();
      else expect(form.getByRole("button", { name: "保存" })).toBeEnabled();
    },
  );

  it("reports a failed Edit read without opening a form", async () => {
    const fetchMock = stubWorkspace({ editProjection: null });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const entry = await screen.findByRole("button", { name: "编辑 NAS 媒体" });
    await userEvent.click(entry);
    const failed = await screen.findByRole("dialog", { name: "编辑存储" });
    const close = within(failed).getByRole("button", { name: "关闭" });
    expect(screen.getAllByRole("dialog")).toEqual([failed]);
    expect(within(failed).getAllByRole("button")).toEqual([
      within(failed).getByRole("button", { name: "关闭编辑存储" }),
      close,
    ]);
    expect(within(failed).getByRole("alert")).toHaveTextContent("加载失败");
    await userEvent.click(close);
    await waitFor(() => expect(failed).not.toBeInTheDocument());
    expect(entry).toHaveFocus();
    expect(commandCalls(fetchMock, "PUT")).toHaveLength(0);
  });

  it("hides mutation intent behind a truthful disabled state for a viewer", async () => {
    stubWorkspace({ canManage: false });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await screen.findByRole("heading", { name: "存储管理" });
    const addButton = screen.getByRole("button", { name: "+ 添加存储" });
    expect(addButton).toBeDisabled();
    expect(addButton.getAttribute("title")).toMatch(/没有管理存储的权限/);
    const editButton = screen.getByRole("button", { name: "编辑 NAS 媒体" });
    expect(editButton).toBeDisabled();
    // A disabled action never opens the drawer.
    await userEvent.click(editButton);
    expect(screen.queryByRole("dialog", { name: /编辑存储/ })).toBeNull();
  });

  it("keeps Add/Edit reachable by keyboard in a narrow layout", async () => {
    stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await screen.findByRole("heading", { name: "存储管理" });
    const editButton = screen.getByRole("button", { name: "编辑 NAS 媒体" });
    expect(editButton.tagName).toBe("BUTTON");
    expect(editButton).not.toHaveAttribute("tabindex", "-1");
    await editButton.focus();
    await userEvent.keyboard("{Enter}");
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    const form = within(drawer);
    expect(document.activeElement?.getAttribute("id")).toBe("mf-storage-name");
    // Back/Next/Save stay reachable from the keyboard while the form scrolls.
    await userEvent.tab();
    await userEvent.tab();
    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    expect(form.getByLabelText("主机地址")).toBeInTheDocument();
    await userEvent.click(form.getByRole("button", { name: "上一步" }));
    expect(form.getByLabelText("名称 *")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Task 50.1 — centered cards, late-read fencing and row menu ergonomics.

describe("Storage centered cards and More menu", () => {
  it("cancels a pending detail with Escape without opening a loading card or posting a check", async () => {
    let resolveDetail: (response: Response) => void = () => {};
    const detail = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
    const fetchMock = stubInventory([STORAGE_LOCAL]);
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source")) return detail;
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const invoker = await screen.findByRole("button", {
      name: "查看 Local source",
    });
    await userEvent.click(invoker);
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).endsWith("/storage/local-source"),
      ),
    ).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    await userEvent.keyboard("{Escape}");
    await act(async () =>
      resolveDetail(jsonResponse(detailPayload(STORAGE_LOCAL))),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(invoker).toHaveFocus();
    expect(storageCheckPosts(fetchMock)).toHaveLength(0);
  });

  it("withdraws the pending detail check when another storage is viewed", async () => {
    let resolveDetail: (response: Response) => void = () => {};
    const detail = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
    const fetchMock = stubInventory([STORAGE_LOCAL, STORAGE_OPENLIST_ROOT]);
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(
          inventoryPayload([STORAGE_LOCAL, STORAGE_OPENLIST_ROOT]),
        );
      }
      if (url.endsWith("/storage/local-source")) return detail;
      if (url.endsWith(`/storage/${STORAGE_OPENLIST_ROOT.id}`)) {
        return jsonResponse(
          detailPayload({ ...STORAGE_OPENLIST_ROOT, enabled: false }),
        );
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "查看 Local source" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "查看 OpenList root" }),
    );
    const current = await screen.findByRole("dialog", {
      name: "存储详情 OpenList root",
    });
    await act(async () =>
      resolveDetail(jsonResponse(detailPayload(STORAGE_LOCAL))),
    );
    expect(current).toBeVisible();
    expect(
      screen.queryByRole("dialog", { name: "存储详情 Local source" }),
    ).toBeNull();
    expect(storageCheckPosts(fetchMock)).toHaveLength(0);
  });

  it("reuses an in-flight check on reopen and fences its late result after close", async () => {
    let resolveCheck: (response: Response) => void = () => {};
    const checkResponse = new Promise<Response>((resolve) => {
      resolveCheck = resolve;
    });
    let detailReads = 0;
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source/check")) return checkResponse;
      if (url.endsWith("/storage/local-source")) {
        detailReads += 1;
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
    await screen.findByRole("dialog", { name: "存储详情 Local source" });
    await waitFor(() => expect(storageCheckPosts(fetchMock)).toHaveLength(1));
    await userEvent.click(screen.getByRole("button", { name: "关闭存储详情" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await userEvent.click(
      screen.getByRole("button", { name: "查看 Local source" }),
    );
    const reopened = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });
    expect(within(reopened).getByText("基本信息")).toBeVisible();
    expect(within(reopened).queryByText("正在读取存储")).toBeNull();
    expect(detailReads).toBe(2);
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
    await userEvent.click(
      within(reopened).getByRole("button", { name: "关闭存储详情" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    resolveCheck(jsonResponse(CHECK_PASSED));
    await waitFor(() => expect(detailReads).toBe(3));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
  });

  it("does not let a late old-session response change the new account", async () => {
    let resolveCheck: (response: Response) => void = () => {};
    const checkResponse = new Promise<Response>((resolve) => {
      resolveCheck = resolve;
    });
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source/check")) return checkResponse;
      if (url.endsWith("/storage/local-source")) {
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
    await screen.findByRole("dialog", { name: "存储详情 Local source" });
    await waitFor(() => expect(storageCheckPosts(fetchMock)).toHaveLength(1));
    await userEvent.click(screen.getByRole("button", { name: "关闭存储详情" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    authStore.setToken("another-storage-principal");
    resolveCheck(jsonResponse({ error: { code: "unauthorized" } }, 401));
    await waitFor(() =>
      expect(authStore.getToken()).toBe("another-storage-principal"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
    expect(JSON.stringify(window.sessionStorage)).not.toContain(
      "mediaflow.storage.detail-check",
    );
  });

  it("lets a definitive 401 end the old request so the same account checks again", async () => {
    let checked = 0;
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source/check")) {
        checked += 1;
        if (checked === 1) {
          return jsonResponse({ error: { code: "unauthorized" } }, 401);
        }
        return jsonResponse(CHECK_PASSED);
      }
      if (url.endsWith("/storage/local-source")) {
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
    await waitFor(() => expect(checked).toBe(1));
    // The rejected principal ends the session; the card leaves with it.
    await waitFor(() => expect(authStore.isRejected()).toBe(true));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // The same account signs in again and returns to Storage through a fresh
    // route mount (the real re-entry journey): re-opening the same storage
    // runs a fresh check instead of inheriting the ended request's state.
    authStore.setToken(TOKEN);
    cleanup();
    renderApp("/storage");
    await userEvent.click(
      await screen.findByRole("button", { name: "查看 Local source" }),
    );
    const reopened = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });
    await waitFor(() => expect(storageCheckPosts(fetchMock)).toHaveLength(2));
    await within(reopened).findByText("基本信息");
    await waitFor(() =>
      expect(within(reopened).queryByText("正在读取存储")).toBeNull(),
    );
  });

  it("leaves the list interactive until the complete Add form is ready", async () => {
    let resolveAuthority: (response: Response) => void = () => {};
    const authority = new Promise<Response>((resolve) => {
      resolveAuthority = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url === "/api/storages" && method === "GET") return authority;
        if (url.startsWith(INVENTORY_PATH)) {
          return jsonResponse(commandInventoryPayload([STORAGE_LOCAL]));
        }
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }),
    );
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const entry = await screen.findByRole("button", { name: "+ 添加存储" });
    await userEvent.click(entry);
    // The first half second stays silent, with the list still interactive: no
    // layer, no scroll lock, no inert background and focus still on the entry.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(entry.closest("[inert]")).toBeNull();
    expect(entry).toBeEnabled();
    expect(document.body.style.overflow).toBe("");
    expect(entry).toHaveFocus();
    // A slower read then paints the same entry's compact loading card, and
    // only then does the card take the keyboard: its close control is focused
    // inside the card, with the list behind it no longer interactive.
    const loading = await screen.findByRole("dialog", { name: "添加存储" });
    expect(within(loading).getByRole("status")).toHaveTextContent("加载中");
    expect(
      within(loading).getByRole("button", { name: "关闭添加存储" }),
    ).toHaveFocus();
    expect(document.body.style.overflow).toBe("hidden");
    // The compact card owns the interaction now: the page behind it is the
    // same list, and no other dialog was created for this entry.
    expect(screen.getAllByRole("dialog")).toEqual([loading]);

    resolveAuthority(
      jsonResponse({
        active: SMB_EDIT_PROJECTION.active,
        sideEffects: "none",
      }),
    );
    const card = await screen.findByRole("dialog", { name: "添加存储" });
    // The compact mark keeps its own minimum before the same card hands over
    // to the complete form: one card, the same surface, the mark leaving and
    // the real form entering, and no second card.
    await within(card).findByLabelText("名称 *", undefined, {
      timeout: 4_000,
    });
    expect(screen.getAllByRole("dialog")).toEqual([card]);
    expect(card.querySelector(".mf-storage-card-grid")).not.toBeNull();
    await waitFor(() => expect(within(card).queryByText("加载中")).toBeNull(), {
      timeout: 1_500,
    });
  });

  it("discards a late edit projection after switching to another object", async () => {
    let resolveFirst: (response: Response) => void = () => {};
    const first = new Promise<Response>((resolve) => {
      resolveFirst = resolve;
    });
    const secondProjection = {
      ...SMB_EDIT_PROJECTION,
      storage: {
        ...STORAGE_OPENLIST_ROOT,
        options: {
          baseUrl: "https://openlist.example",
          tokenEnv: "OPENLIST_TOKEN",
        },
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.startsWith(INVENTORY_PATH)) {
          return jsonResponse(
            commandInventoryPayload([STORAGE_SMB, STORAGE_OPENLIST_ROOT]),
          );
        }
        if (url.endsWith("/storages/nas-media/edit")) return first;
        if (url.endsWith("/storages/openlist-root/edit")) {
          return jsonResponse(secondProjection);
        }
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }),
    );
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    await userEvent.click(
      screen.getByRole("button", { name: "编辑 OpenList root" }),
    );
    const secondCard = await screen.findByRole("dialog", {
      name: "编辑存储 openlist-root",
    });
    expect(within(secondCard).getByLabelText("名称 *")).toHaveValue(
      "OpenList root",
    );

    // The abandoned read resolves after the new object is ready: its values
    // and fence must never replace the current intent.
    resolveFirst(jsonResponse(SMB_EDIT_PROJECTION));
    await waitFor(() =>
      expect(within(secondCard).getByLabelText("名称 *")).toHaveValue(
        "OpenList root",
      ),
    );
    expect(
      screen.queryByRole("dialog", { name: "编辑存储 nas-media" }),
    ).toBeNull();
  });

  it("focuses the first More item and returns to the row entry on Escape", async () => {
    stubWorkspace({ items: [STORAGE_LOCAL] });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const invoker = await screen.findByLabelText("更多操作 Local source");
    await userEvent.click(invoker);
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "复制" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(invoker).toHaveFocus();
  });

  it("closes the detail card through the shared exit and returns to the invoker", async () => {
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source")) {
        return jsonResponse(detailPayload(STORAGE_LOCAL));
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const invoker = await screen.findByRole("button", {
      name: "查看 Local source",
    });
    await userEvent.click(invoker);
    const card = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });
    const detailReads = () =>
      (fetchMock.mock.calls as unknown as [string][]).filter(([url]) =>
        String(url).endsWith("/storage/local-source"),
      ).length;

    await userEvent.click(
      within(card).getByRole("button", { name: "关闭存储详情" }),
    );
    // A legal close first plays the shared exit: the card stays mounted on
    // the same locked background, and closing issues no further read.
    await waitFor(() =>
      expect(card.closest(".mf-modal-layer")).toHaveClass(
        "mf-modal-layer-exiting",
      ),
    );
    expect(
      screen.getByRole("dialog", { name: "存储详情 Local source" }),
    ).toBeVisible();
    expect(document.body.style.overflow).toBe("hidden");
    const readsBeforeExit = detailReads();

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.style.overflow).toBe("");
    expect(invoker).toHaveFocus();
    expect(detailReads()).toBe(readsBeforeExit);
  });

  it("closes the Add card through the shared exit on cancel without any command", async () => {
    const fetchMock = stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());

    await userEvent.click(form.getByRole("button", { name: "取消" }));
    const card = screen.getByRole("dialog", { name: "添加存储" });
    await waitFor(() =>
      expect(card.closest(".mf-modal-layer")).toHaveClass(
        "mf-modal-layer-exiting",
      ),
    );
    // An untouched Add form closes directly through the shared exit; there is
    // no draft decision to answer.
    expect(form.getByRole("button", { name: "取消" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull(),
    );
    // The layer's unmount restores focus to the invoking entry, which lands in
    // the same commit that removes the card.
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("id")).toBe(
        "mf-add-storage-button",
      ),
    );
    expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
  });

  it("hands an edited Add card to the independent confirmation", async () => {
    const fetchMock = stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    const name = form.getByLabelText("名称 *");
    await userEvent.type(name, "保留的存储名");
    await userEvent.click(form.getByRole("button", { name: "取消" }));

    const confirmation = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    expect(
      within(confirmation).getByRole("heading", { name: "放弃未保存的修改？" }),
    ).toBeVisible();
    expect(confirmation.querySelector("p, .mf-modal-body")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull();

    await userEvent.click(
      within(confirmation).getByRole("button", { name: "继续编辑" }),
    );
    const reopenedForm = within(
      await screen.findByRole("dialog", { name: "添加存储" }),
    );
    expect(reopenedForm.getByLabelText("名称 *")).toHaveValue("保留的存储名");

    await userEvent.clear(reopenedForm.getByLabelText("名称 *"));
    await userEvent.click(reopenedForm.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
  });

  it("keeps one checked Save while the successful close plays the shared exit", async () => {
    const deferred = deferredSave();
    const fetchMock = stubWorkspace({
      items: [STORAGE_LOCAL],
      onSave: () => deferred.result,
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "exit-save");
    await userEvent.click(form.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "保存" })).toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );

    deferred.release([200, saveResponsePayload({ id: "exit-save" })]);
    expect(await screen.findByText(/已添加存储/)).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull(),
    );
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("closes the detail card immediately under reduced motion", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.startsWith(INVENTORY_PATH)) {
          return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
        }
        if (url.endsWith("/storage/local-source")) {
          return jsonResponse(detailPayload(STORAGE_LOCAL));
        }
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }),
    );
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockReturnValue({ matches: true } as MediaQueryList),
    );
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const invoker = await screen.findByRole("button", {
      name: "查看 Local source",
    });
    await userEvent.click(invoker);
    const card = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });

    await userEvent.click(
      within(card).getByRole("button", { name: "关闭存储详情" }),
    );
    // The reduced-motion preference closes without waiting for the exit.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(invoker).toHaveFocus();
  });
});

describe("Storage More command boundary", () => {
  it("keeps the row visually unchanged during one explicit lifecycle command", async () => {
    const pending = deferredSave();
    let togglePosts = 0;
    stubWorkspace({
      items: [STORAGE_R2],
      editProjection: {
        ...SMB_EDIT_PROJECTION,
        storage: {
          ...SMB_EDIT_PROJECTION.storage,
          id: STORAGE_R2.id,
          name: STORAGE_R2.name,
          type: STORAGE_R2.type,
          rootPath: STORAGE_R2.location.rootPath,
          readOnly: STORAGE_R2.readOnly,
          options: {
            bucket: "media",
            endpoint: "https://r2.example",
            accessKeyEnv: "MF_R2_ACCESS",
            secretKeyEnv: "MF_R2_SECRET",
          },
          secretReadiness: STORAGE_R2.secretReadiness,
        },
      },
      detail: detailPayload(STORAGE_R2),
      onSave: (method) => {
        if (method === "POST") {
          togglePosts += 1;
          return pending.result;
        }
        return [200, saveResponsePayload()];
      },
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("更多操作 R2 media"));
    await userEvent.click(screen.getByRole("menuitem", { name: "停用" }));
    const card = await screen.findByRole("dialog", {
      name: "停用存储 R2 media",
    });
    const confirm = within(card).getByRole("button", { name: "确认停用" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await userEvent.click(confirm);
    await waitFor(() => expect(togglePosts).toBe(1));
    const summary = await screen.findByLabelText("更多操作 R2 media");
    expect(summary).toHaveTextContent("更多");
    expect(confirm).toHaveTextContent("确认停用");
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    expect(card).not.toHaveTextContent("提交中");
    expect(summary).not.toHaveAttribute("aria-disabled");
    expect(summary.closest("[inert]")).not.toBeNull();
    await userEvent.click(confirm);
    await userEvent.keyboard("{Escape}");
    expect(card).toBeVisible();
    expect(togglePosts).toBe(1);

    pending.release([
      200,
      saveResponsePayload({
        id: STORAGE_R2.id,
        name: STORAGE_R2.name,
        type: STORAGE_R2.type,
        enabled: false,
      }),
    ]);
    expect(await screen.findByText("已停用「R2 media」。")).toBeVisible();
    expect(summary).toHaveTextContent("更多");
    expect(togglePosts).toBe(1);
  });

  it("closes a rejected lifecycle confirmation and focuses its original entry", async () => {
    const fetchMock = stubWorkspace({
      items: [STORAGE_R2],
      detail: detailPayload(STORAGE_R2),
      onSave: () => [409, errorPayload("storage_disable_referenced")],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const more = await screen.findByLabelText("更多操作 R2 media");
    await userEvent.click(more);
    await userEvent.click(screen.getByRole("menuitem", { name: "停用" }));
    const card = await screen.findByRole("dialog", {
      name: "停用存储 R2 media",
    });
    await userEvent.click(
      within(card).getByRole("button", { name: "确认停用" }),
    );

    expect(
      await screen.findByText(/未停用：仍有启用的库引用此存储/),
    ).toBeVisible();
    expect(card).not.toBeInTheDocument();
    expect(more).toHaveFocus();
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith("/r2-media/disable") && init?.method === "POST",
      ),
    ).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Task 64.1 — one compact opening card for every read-only entry.

describe("Storage opening feedback", () => {
  const UNREFERENCED = { ...STORAGE_R2, enabled: true };

  it("shows no process in the first half second and hands the lifecycle card over in place", async () => {
    let resolveAuthority: (response: Response) => void = () => {};
    const authority = new Promise<Response>((resolve) => {
      resolveAuthority = resolve;
    });
    const fetchMock = stubWorkspace({
      items: [UNREFERENCED],
      detail: detailPayload(UNREFERENCED),
    });
    const innerFetch = fetchMock.getMockImplementation() as unknown as (
      input: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/storages" && (init?.method ?? "GET") === "GET") {
        return authority;
      }
      return innerFetch(input, init);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const more = await screen.findByLabelText("更多操作 R2 media");
    await userEvent.click(more);
    await userEvent.click(screen.getByRole("menuitem", { name: "停用" }));
    // Nothing is painted during the silent first half second.
    expect(screen.queryByRole("dialog")).toBeNull();

    // The same card reports the slow read and then the real confirmation.
    const loading = await screen.findByRole(
      "dialog",
      { name: "停用存储 R2 media" },
      { timeout: 3_000 },
    );
    expect(within(loading).getByRole("status")).toHaveTextContent("加载中");
    resolveAuthority(
      jsonResponse({
        active: SMB_EDIT_PROJECTION.active,
        sideEffects: "none",
      }),
    );
    await within(loading).findByRole(
      "button",
      { name: "确认停用" },
      { timeout: 4_000 },
    );
    expect(screen.getAllByRole("dialog")).toEqual([loading]);
    expect(within(loading).getByText(/共 \d+ 项库引用/)).toBeVisible();
  });

  it("lets a later entry replace a lifecycle opening that painted nothing", async () => {
    const fetchMock = stubWorkspace({
      items: [UNREFERENCED],
      detail: detailPayload(UNREFERENCED),
    });
    const innerFetch = fetchMock.getMockImplementation() as unknown as (
      input: string,
      init?: RequestInit,
    ) => Promise<Response>;
    // The lifecycle projection never answers, so its own card never paints.
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/storages/r2-media/edit")) {
        return new Promise<Response>(() => {});
      }
      return innerFetch(input, init);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const more = await screen.findByLabelText("更多操作 R2 media");
    await userEvent.click(more);
    await userEvent.click(screen.getByRole("menuitem", { name: "停用" }));
    // The silent stage mounts nothing, so the next entry can still replace it.
    expect(screen.queryByRole("dialog")).toBeNull();
    const add = await screen.findByRole("button", { name: "+ 添加存储" });
    await userEvent.click(add);

    // The Add form appears and remains the only card: the replaced intent
    // never paints a compact card or a confirmation over it.
    const form = await screen.findByRole(
      "dialog",
      { name: "添加存储" },
      { timeout: 3_000 },
    );
    expect(within(form).getByLabelText("名称 *")).toBeVisible();
    expect(screen.getAllByRole("dialog")).toEqual([form]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("returns a closed keyboard View to the entry it was opened from", async () => {
    const fetchMock = stubWorkspace({
      items: [UNREFERENCED],
      detail: detailPayload(UNREFERENCED),
    });
    const innerFetch = fetchMock.getMockImplementation() as unknown as (
      input: string,
      init?: RequestInit,
    ) => Promise<Response>;
    // The detail read is slow enough to paint the compact card.
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/storage/r2-media")) {
        await new Promise((resolveDone) => setTimeout(resolveDone, 900));
      }
      return innerFetch(input, init);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const view = await screen.findByRole("button", {
      name: "查看 R2 media",
    });
    const edit = screen.getByRole("button", { name: "编辑 R2 media" });
    view.focus();
    await userEvent.keyboard("{Enter}");
    // Silent stage: the list keeps its Tab order, so the entry this View was
    // opened from is not the focused control any more.
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.tab();
    expect(edit).toHaveFocus();

    const compact = await screen.findByRole(
      "dialog",
      { name: "查看存储" },
      { timeout: 3_000 },
    );
    expect(within(compact).getByRole("status")).toHaveTextContent("加载中");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The card was opened from 查看, not from whatever the list focused while
    // it was silent.
    expect(view).toHaveFocus();
  });

  it("reports a timed-out lifecycle read on the same compact card", async () => {
    const user = userEvent.setup();
    {
      const fetchMock = stubWorkspace({
        items: [UNREFERENCED],
        detail: detailPayload(UNREFERENCED),
      });
      const innerFetch = fetchMock.getMockImplementation() as unknown as (
        input: string,
        init?: RequestInit,
      ) => Promise<Response>;
      fetchMock.mockImplementation(
        async (input: string, init?: RequestInit) => {
          const url = String(input);
          if (url === "/api/storages" && (init?.method ?? "GET") === "GET") {
            return new Promise<Response>(() => {});
          }
          return innerFetch(input, init);
        },
      );
      authStore.setToken(TOKEN);
      renderApp("/storage");
      const more = await screen.findByLabelText("更多操作 R2 media");
      await user.click(more);
      await user.click(screen.getByRole("menuitem", { name: "停用" }));
      await waitFor(
        () =>
          expect(
            screen.getByRole("dialog", { name: "停用存储 R2 media" }),
          ).toBeInTheDocument(),
        { timeout: 3_000 },
      );
      // The shared opening deadline expires while everything else settles.
      await new Promise((resolveDone) => setTimeout(resolveDone, 8_200));
      const compact = screen.getByRole("dialog", {
        name: "停用存储 R2 media",
      });
      expect(within(compact).getByRole("alert")).toHaveTextContent("加载超时");
      await userEvent.click(
        within(compact).getByRole("button", { name: "关闭" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(more).toHaveFocus();
      expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
    }
  }, 15_000);

  it("returns the reference block of a removal to the More entry it came from", async () => {
    const fetchMock = stubWorkspace({ items: [STORAGE_LOCAL] });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const more = await screen.findByLabelText("更多操作 Local source");
    await userEvent.click(more);
    await userEvent.click(screen.getByRole("menuitem", { name: "移除配置" }));
    const blocked = await screen.findByRole("alertdialog", {
      name: "仍有启用的库引用 Local source",
    });
    expect(within(blocked).getByText(/Source.*已启用/)).toBeVisible();
    await userEvent.click(
      within(blocked).getByRole("button", { name: /^关闭$/ }),
    );
    await waitFor(() => expect(blocked).not.toBeInTheDocument());
    // The card is the removal opening, so the entry is the 更多 that started
    // it even though this row's removal never confirms.
    expect(more).toHaveFocus();
    expect(
      screen.getByRole("button", { name: "查看 Local source" }),
    ).not.toHaveFocus();
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).startsWith("/api/storages/") &&
          ["POST", "DELETE"].includes(
            (init as RequestInit | undefined)?.method ?? "GET",
          ),
      ),
    ).toBe(false);
  });

  it("returns a cancelled and a failed lifecycle card to its More entry", async () => {
    let authorityAttempts = 0;
    const fetchMock = stubWorkspace({
      items: [UNREFERENCED],
      detail: detailPayload(UNREFERENCED),
    });
    const innerFetch = fetchMock.getMockImplementation() as unknown as (
      input: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/storages" && (init?.method ?? "GET") === "GET") {
        authorityAttempts += 1;
        if (authorityAttempts === 2) {
          return jsonResponse(errorPayload("service_unavailable"), 503);
        }
      }
      return innerFetch(input, init);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const more = await screen.findByLabelText("更多操作 R2 media");
    await userEvent.click(more);
    await userEvent.click(screen.getByRole("menuitem", { name: "停用" }));
    const card = await screen.findByRole("dialog", {
      name: "停用存储 R2 media",
    });
    await userEvent.click(within(card).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(card).not.toBeInTheDocument());
    expect(more).toHaveFocus();

    await userEvent.click(more);
    await userEvent.click(screen.getByRole("menuitem", { name: "停用" }));
    const failed = await screen.findByRole("dialog", {
      name: "停用存储 R2 media",
    });
    await within(failed).findByRole("alert");
    expect(within(failed).getByRole("alert")).toHaveTextContent("加载失败");
    await userEvent.click(within(failed).getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(failed).not.toBeInTheDocument());
    expect(more).toHaveFocus();
  });

  it("keeps the closing Add card on its loading mark when the answer arrives", async () => {
    let resolveAuthority: (response: Response) => void = () => {};
    const authority = new Promise<Response>((resolve) => {
      resolveAuthority = resolve;
    });
    const fetchMock = stubWorkspace({
      items: [UNREFERENCED],
      detail: detailPayload(UNREFERENCED),
    });
    const innerFetch = fetchMock.getMockImplementation() as unknown as (
      input: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/storages" && (init?.method ?? "GET") === "GET") {
        return authority;
      }
      return innerFetch(input, init);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const entry = await screen.findByRole("button", { name: "+ 添加存储" });
    // A controlled clock separates the reveal point from the exit window: the
    // answer arrives while the compact card is still waiting for its minimum,
    // and the operator closes inside the last stretch of that wait.
    vi.useFakeTimers();
    try {
      fireEvent.click(entry);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      const compact = screen.getByRole("dialog", { name: "添加存储" });
      expect(within(compact).getByRole("status")).toHaveTextContent("加载中");
      await act(async () => {
        resolveAuthority(
          jsonResponse({
            active: SMB_EDIT_PROJECTION.active,
            sideEffects: "none",
          }),
        );
        await vi.advanceTimersByTimeAsync(1_800);
      });
      // The compact card has been up for almost its two seconds, and the
      // answer is waiting for that minimum.
      expect(screen.queryByLabelText("名称 *")).toBeNull();
      fireEvent.click(within(compact).getByRole("button", { name: "关闭" }));
      // The waiting answer reaches its handoff while the card is still fading
      // out. The withdrawn opening never turns it into the four-step form.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(140);
      });
      expect(screen.queryByLabelText("名称 *")).toBeNull();
      expect(screen.queryByRole("button", { name: "下一步" })).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    expect(screen.queryByLabelText("名称 *")).toBeNull();
    await waitFor(() => expect(entry).toHaveFocus());
    expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
  });

  it("keeps the closing View card on its loading mark when the detail arrives", async () => {
    let resolveDetail: (response: Response) => void = () => {};
    const detail = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
    const fetchMock = stubWorkspace({
      items: [UNREFERENCED],
      detail: detailPayload(UNREFERENCED),
    });
    const innerFetch = fetchMock.getMockImplementation() as unknown as (
      input: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/storage/r2-media")) return detail;
      return innerFetch(input, init);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const view = await screen.findByRole("button", { name: "查看 R2 media" });
    vi.useFakeTimers();
    try {
      fireEvent.click(view);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      const compact = screen.getByRole("dialog", { name: "查看存储" });
      expect(within(compact).getByRole("status")).toHaveTextContent("加载中");
      await act(async () => {
        resolveDetail(jsonResponse(detailPayload(UNREFERENCED)));
        await vi.advanceTimersByTimeAsync(1_800);
      });
      expect(screen.queryByText("基本信息")).toBeNull();
      fireEvent.click(within(compact).getByRole("button", { name: "关闭" }));
      // The detail reaches its handoff while the card is still fading out:
      // the loading mark never hands over to the facts.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(140);
      });
      expect(screen.queryByText("基本信息")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    expect(screen.queryByText("基本信息")).toBeNull();
    await waitFor(() => expect(view).toHaveFocus());
    expect(storageCheckPosts(fetchMock, UNREFERENCED.id)).toHaveLength(0);
  }, 10_000);

  it("uses the unified card shell for View and puts Cancel before Confirm with a danger Remove button", async () => {
    let viewReadStarted = false;
    let resolveDetail: (response: Response) => void = () => {};
    const pendingDetail = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
    const fetchMock = stubWorkspace({
      items: [UNREFERENCED, STORAGE_LOCAL],
      detail: detailPayload(UNREFERENCED),
    });
    const innerFetch = fetchMock.getMockImplementation() as unknown as (
      input: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`/storage/${UNREFERENCED.id}`) && !viewReadStarted) {
        viewReadStarted = true;
        return pendingDetail;
      }
      if (url.endsWith(`/storage/${STORAGE_LOCAL.id}`)) {
        return jsonResponse(detailPayload(STORAGE_LOCAL));
      }
      return innerFetch(input, init);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const view = await screen.findByRole("button", { name: "查看 R2 media" });
    vi.useFakeTimers();
    try {
      fireEvent.click(view);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      const compactView = screen.getByRole("dialog", { name: "查看存储" });
      expect(compactView).toHaveClass(
        "mf-rules-form-card",
        "mf-unified-card",
        "mf-storage-detail-card",
        "mf-card-opening-compact",
      );
      await act(async () => {
        resolveDetail(jsonResponse(detailPayload(UNREFERENCED)));
        await vi.advanceTimersByTimeAsync(2_100);
      });
    } finally {
      vi.useRealTimers();
    }
    const settledView = await screen.findByRole("dialog", {
      name: "存储详情 R2 media",
    });
    expect(settledView).toHaveClass(
      "mf-rules-form-card",
      "mf-unified-card",
      "mf-storage-detail-card",
    );
    expect(settledView).not.toHaveClass("mf-card-opening-compact");
    await userEvent.click(
      within(settledView).getByRole("button", { name: /^关闭$/ }),
    );
    await waitFor(() => expect(settledView).not.toBeInTheDocument());

    await userEvent.click(await screen.findByLabelText("更多操作 R2 media"));
    await userEvent.click(screen.getByRole("menuitem", { name: "停用" }));
    const disableCard = await screen.findByRole("dialog", {
      name: "停用存储 R2 media",
    });
    const disableFooterButtons = Array.from(
      disableCard.querySelectorAll(".mf-modal-footer button"),
    );
    expect(disableFooterButtons).toHaveLength(2);
    expect(disableFooterButtons[0]).toHaveAccessibleName("取消");
    expect(disableFooterButtons[1]).toHaveAccessibleName("确认停用");
    expect(disableFooterButtons[0]).toHaveClass("mf-button-secondary");
    expect(disableFooterButtons[1]).toHaveClass("mf-button-primary");
    await userEvent.click(disableFooterButtons[0] as HTMLElement);
    await waitFor(() => expect(disableCard).not.toBeInTheDocument());

    await userEvent.click(screen.getByLabelText("更多操作 R2 media"));
    await userEvent.click(screen.getByRole("menuitem", { name: "移除配置" }));
    const removeCard = await screen.findByRole("alertdialog", {
      name: "移除存储配置 R2 media",
    });
    const removeFooterButtons = Array.from(
      removeCard.querySelectorAll(".mf-modal-footer button"),
    );
    expect(removeFooterButtons).toHaveLength(2);
    expect(removeFooterButtons[0]).toHaveAccessibleName("取消");
    expect(removeFooterButtons[1]).toHaveAccessibleName("确认移除");
    expect(removeFooterButtons[0]).toHaveClass("mf-button-secondary");
    expect(removeFooterButtons[1]).toHaveClass("mf-button-danger");
    expect(removeFooterButtons[1]).not.toHaveClass("mf-button-secondary");
    await userEvent.click(removeFooterButtons[0] as HTMLElement);
    await waitFor(() => expect(removeCard).not.toBeInTheDocument());

    await userEvent.click(screen.getByLabelText("更多操作 Local source"));
    await userEvent.click(screen.getByRole("menuitem", { name: "停用" }));
    const blocked = await screen.findByRole("alertdialog", {
      name: "仍有启用的库引用 Local source",
    });
    const blockedButton = within(blocked).getByRole("button", {
      name: /^关闭$/,
    });
    expect(blockedButton).toHaveClass("mf-button-primary");
    await userEvent.click(blockedButton);
    await waitFor(() => expect(blocked).not.toBeInTheDocument());
    expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
    expect(commandCalls(fetchMock, "DELETE")).toHaveLength(0);
  }, 15_000);
});
