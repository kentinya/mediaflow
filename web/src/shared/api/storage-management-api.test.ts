import { afterEach, describe, expect, it, vi } from "vitest";
import {
  copyStorage,
  editStorage,
  fetchStorageEdit,
  readStorageFormSubmission,
  removeStorage,
  saveStorage,
  setStorageEnabled,
  submitStorageForm,
  submitStorageLifecycle,
} from "./storage-configuration-api";
import {
  fetchStorageCheckRun,
  fetchStorageDetail,
  fetchStorageInventory,
  StorageManagementApiError,
} from "./storage-management-api";
import { authStore } from "./auth-store";
import { newRequestId } from "./request-id";

/**
 * API boundary regressions for the V2 Storage management journey (Slice 39,
 * Tasks 39.1 and 39.2). Payloads mirror the real Python contract proved by
 * `tests/test_v2_storage_operations.py` and
 * `tests/test_storage_page_local_save.py`. No production service is involved.
 */

const inventoryPayload = {
  available: true,
  reason: null,
  authority: "MANAGED",
  active: {
    revisionId: "rev-1",
    version: 3,
    revisionSequence: 2,
    status: "active",
  },
  items: [
    {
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
    },
  ],
  total: 1,
  matched: 1,
  truncated: false,
  returned: 1,
  hasMore: false,
  nextAfter: null,
  families: { local: 1 },
  canManage: true,
  canStartSetup: true,
  setup: {
    setupRequired: false,
    managedActivation: true,
    recoveryRequired: false,
    health: "HEALTHY",
    setupPath: "/configuration",
  },
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * A real inventory projection containing an already-saved disabled OpenList
 * object rooted at the provider service root, alongside a valid Local entry.
 * The empty `rootPath` is what the backend stores and returns verbatim.
 */
const emptyRootInventoryPayload = {
  ...inventoryPayload,
  items: [
    {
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
    },
    inventoryPayload.items[0],
  ],
  total: 2,
  matched: 2,
  returned: 2,
  families: { local: 1, openlist: 1 },
};

afterEach(() => {
  authStore.clearToken();
  vi.unstubAllGlobals();
});

describe("Storage management API", () => {
  it("fetches the inventory with the browser session cookie", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(inventoryPayload));
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("inventory-token");
    const model = await fetchStorageInventory("inventory-token");
    expect(model.available).toBe(true);
    expect(model.items[0].id).toBe("local-source");
    const [url, init] = vi.mocked(fetchMock).mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("/api/operations/storage-management/inventory");
    expect(
      (init.headers as Record<string, string>).Authorization,
    ).toBeUndefined();
  });

  it("sends the bounded search, provider filter and continuation as a query", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(inventoryPayload));
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("inventory-token");
    // Search and the provider filter are applied by the backend over the
    // complete Active object set, so an over-limit configuration stays
    // findable; the cursor is the explicit bounded continuation.
    await fetchStorageInventory("inventory-token", {
      query: "  r2.example  ",
      family: "s3",
      after: "r2-media",
    });
    const [url] = vi.mocked(fetchMock).mock.calls[0] as unknown as [string];
    expect(url).toBe(
      "/api/operations/storage-management/inventory" +
        "?q=r2.example&family=s3&after=r2-media",
    );
    // An empty selection keeps the exact original request path.
    fetchMock.mockClear();
    await fetchStorageInventory("inventory-token", {});
    const [plain] = vi.mocked(fetchMock).mock.calls[0] as unknown as [string];
    expect(plain).toBe("/api/operations/storage-management/inventory");
  });

  it("clamps the bounded page limit and drops unset optional fields", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(inventoryPayload));
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("inventory-token");
    await fetchStorageInventory("inventory-token", {
      query: "   ",
      family: null,
      limit: 1000,
      after: "",
    });
    const [url] = vi.mocked(fetchMock).mock.calls[0] as unknown as [string];
    expect(url).toBe("/api/operations/storage-management/inventory?limit=100");
  });

  it("decodes a saved OpenList object with an empty provider root", async () => {
    // The regression this corrects: this exact backend response used to be
    // reported as an unreadable Storage workspace, which hid the valid Local
    // entry with it and read like a failed Save.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(emptyRootInventoryPayload)),
    );
    const model = await fetchStorageInventory("inventory-token");
    expect(model.items.map((item) => item.id)).toEqual([
      "openlist-root",
      "local-source",
    ]);
    expect(model.items[0].location.rootPath).toBe("");
    expect(model.items[0].enabled).toBe(false);
  });

  it("decodes the same empty root in the detail projection", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          storage: emptyRootInventoryPayload.items[0],
          references: {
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
          actions: {},
          writeCapabilityNote: "A read check does not test write access.",
        }),
      ),
    );
    const detail = await fetchStorageDetail("inventory-token", "openlist-root");
    expect(detail.storage.location.rootPath).toBe("");
    expect(detail.storage.name).toBe("OpenList root");
  });

  it("surfaces the setup handoff an administrator can continue", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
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
          actions: {},
        }),
      ),
    );
    const model = await fetchStorageInventory("inventory-token");
    expect(model.available).toBe(false);
    expect(model.setup.setupRequired).toBe(true);
    // The permission is backend-authoritative: the page may not invent the
    // ability to start setup for a principal that cannot.
    expect(model.canStartSetup).toBe(true);
    expect(model.setup.setupPath).toBe("/configuration");
  });

  it("still reports an unrelated malformed response as malformed", async () => {
    // Accepting the provider root must not weaken the rest of the shape.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({ ...emptyRootInventoryPayload, total: "two" }),
      ),
    );
    await expect(
      fetchStorageInventory("inventory-token"),
    ).rejects.toBeInstanceOf(StorageManagementApiError);
  });

  it("maps 401/403 to the typed boundary error without leaking details", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: { code: "forbidden" } }, 403)),
    );
    await expect(fetchStorageInventory("t")).rejects.toBeInstanceOf(
      StorageManagementApiError,
    );
    await expect(fetchStorageInventory("t")).rejects.toMatchObject({
      category: "forbidden",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: { code: "unauthorized" } }, 401)),
    );
    await expect(fetchStorageInventory("t")).rejects.toMatchObject({
      category: "unauthorized",
    });
  });

  it("maps malformed inventory payloads to the malformed category", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ available: "yes" })),
    );
    await expect(fetchStorageInventory("t")).rejects.toMatchObject({
      category: "malformed",
    });
  });

  it("fetches a bounded Storage detail by ID", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        storage: inventoryPayload.items[0],
        references: {
          resourceLibraries: [
            { id: "source", name: "Source", enabled: true, path: "Media" },
          ],
          mediaLibraries: [],
          total: 1,
          truncated: false,
        },
        latestCheck: null,
        activeConfiguration: inventoryPayload.active,
        actions: {
          check: {
            available: true,
            reason: null,
            method: "POST",
            path: "/api/operations/storage-management/storage/local-source/check",
            sideEffects: "none",
            durableOutcome: null,
            nextAction: "run the read-only check",
          },
        },
        writeCapabilityNote: "a read check never proves write access",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const detail = await fetchStorageDetail("t", "local-source");
    expect(detail.storage.id).toBe("local-source");
    expect(detail.actions.check.available).toBe(true);
    const [url] = vi.mocked(fetchMock).mock.calls[0] as unknown as [string];
    expect(url).toBe("/api/operations/storage-management/storage/local-source");
  });

  it("rejects unsafe detail IDs client-side", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchStorageDetail("t", "../evil")).rejects.toMatchObject({
      category: "rejected",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("runs the read check with only revision identity and optimistic version", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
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
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await fetchStorageCheckRun("t", {
      storageId: "local-source",
      expectedRevisionId: "rev-1",
      expectedVersion: 3,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.model.status).toBe("passed");
      expect(result.model.capabilityProbe).toBe("not_run");
    }
    const [url, init] = vi.mocked(fetchMock).mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(
      "/api/operations/storage-management/storage/local-source/check",
    );
    expect(init.method).toBe("POST");
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body).sort()).toEqual([
      "expectedRevisionId",
      "expectedVersion",
    ]);
    expect(body).not.toHaveProperty("expectedDigest");
  });

  it("refuses invalid check identities and versions client-side", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(
      (
        await fetchStorageCheckRun("t", {
          storageId: "bad/id",
          expectedRevisionId: "rev-1",
          expectedVersion: 3,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await fetchStorageCheckRun("t", {
          storageId: "local-source",
          expectedRevisionId: "rev-1",
          expectedVersion: -1,
        })
      ).ok,
    ).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Task 39.2 — the typed Storage Add/Edit command boundary. Payloads mirror the
// real Python contract proved by tests/test_storage_page_local_save.py.

const STORAGE_EDIT_PAYLOAD = {
  storage: {
    id: "nas-media",
    name: "NAS 媒体",
    type: "smb",
    rootPath: "media",
    readOnly: false,
    enabled: true,
    options: {
      host: "nas.example",
      share: "media",
      usernameEnv: "MF_NAS_USER",
      passwordEnv: "MF_NAS_PASSWORD",
      port: 445,
      pageSize: 1000,
    },
    secretReadiness: [
      { field: "passwordEnv", env: "MF_NAS_PASSWORD", state: "SET" },
    ],
  },
  active: {
    revisionId: "rev-7",
    version: 7,
    revisionSequence: 6,
    status: "active",
    digest: "f".repeat(64),
  },
  sideEffects: "none",
};

const STORAGE_SAVE_PAYLOAD = {
  storage: {
    id: "nas-media",
    name: "NAS 媒体",
    type: "smb",
    rootPath: "media",
    readOnly: false,
    enabled: true,
    options: { host: "nas.example", share: "media" },
    secretReadiness: [
      { field: "passwordEnv", env: "MF_NAS_PASSWORD", state: "SET" },
    ],
  },
  active: {
    revisionId: "rev-8",
    version: 8,
    revisionSequence: 7,
    status: "active",
    digest: "a".repeat(64),
  },
  configuration: {
    authority: "MANAGED",
    revisionId: "rev-8",
    version: 8,
    digest: "a".repeat(64),
  },
  sideEffects: "configuration_only",
  nextAction: "refresh the Active Storage inventory",
};

const storageAuthority = {
  expectedRevisionId: "rev-1",
  expectedVersion: 2,
  expectedDigest: "digest-1",
};

const smbCandidate = {
  storageId: "nas-media",
  name: "NAS 媒体",
  type: "smb" as const,
  rootPath: "media",
  readOnly: false,
  enabled: true,
  options: {
    host: "nas.example",
    share: "media",
    usernameEnv: "MF_NAS_USER",
    passwordEnv: "MF_NAS_PASSWORD",
  },
};

describe("Storage Add/Edit command API", () => {
  it("reads the typed edit projection with the browser session cookie", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(STORAGE_EDIT_PAYLOAD));
    vi.stubGlobal("fetch", fetchMock);
    const result = await fetchStorageEdit("edit-token", "nas-media");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.model.values.options.passwordEnv).toBe("MF_NAS_PASSWORD");
    // The projection carries reference names, never a credential value.
    expect(JSON.stringify(result.model)).not.toContain("unit-password");
    // A supported option the form does not expose is reported as preserved.
    expect(result.model.unexposedOptions).toEqual(["pageSize"]);
    expect(result.model.activeRevisionId).toBe("rev-7");
    expect(result.model.activeRevisionSequence).toBe(6);
    expect(result.model.activeDigest).toBe("f".repeat(64));
    const [url, init] = vi.mocked(fetchMock).mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("/api/storages/nas-media/edit");
    expect(init.method).toBe("GET");
    expect(
      (init.headers as Record<string, string>).Authorization,
    ).toBeUndefined();
  });

  it("surfaces the backend failure code and durable state from the projection", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        {
          error: {
            code: "storage_not_found",
            message: "not part of Active",
            details: { durableState: "active_preserved" },
          },
        },
        404,
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await fetchStorageEdit("t", "gone");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(404);
    expect(result.code).toBe("storage_not_found");
    expect(result.details?.durableState).toBe("active_preserved");
  });

  it("posts a typed Add candidate and refuses unsafe input client-side", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(STORAGE_SAVE_PAYLOAD));
    vi.stubGlobal("fetch", fetchMock);
    const result = await saveStorage("t", smbCandidate, storageAuthority);
    expect(result.ok).toBe(true);
    const [url, init] = vi.mocked(fetchMock).mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("/api/storages");
    expect(init.method).toBe("POST");
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body).sort()).toEqual(
      [
        "enabled",
        "name",
        "options",
        "readOnly",
        "rootPath",
        "storageId",
        "type",
        "expectedRevisionId",
        "expectedVersion",
        "expectedDigest",
      ].sort(),
    );
    // Add is fenced to the exact authority captured when its drawer opened.
    expect(body).toMatchObject(storageAuthority);
    expect(JSON.stringify(body)).not.toMatch(/token|claim/);

    const rejected = await saveStorage(
      "t",
      {
        ...smbCandidate,
        storageId: "Bad ID",
      },
      storageAuthority,
    );
    expect(rejected.ok).toBe(false);
    if (rejected.ok) return;
    expect(rejected.code).toBe("invalid_request");
    const missingName = await saveStorage(
      "t",
      {
        ...smbCandidate,
        name: "   ",
      },
      storageAuthority,
    );
    expect(missingName.ok).toBe(false);
    // The invalid candidates never reached the network.
    expect(vi.mocked(fetchMock).mock.calls).toHaveLength(1);
  });

  it("puts an Edit with the backend-managed optimistic Active identity", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(STORAGE_SAVE_PAYLOAD));
    vi.stubGlobal("fetch", fetchMock);
    const result = await editStorage("t", smbCandidate, {
      expectedRevisionId: "rev-7",
      expectedVersion: 6,
      expectedDigest: "f".repeat(64),
    });
    expect(result.ok).toBe(true);
    const [url, init] = vi.mocked(fetchMock).mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("/api/storages/nas-media");
    expect(init.method).toBe("PUT");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      storageId: "nas-media",
      expectedRevisionId: "rev-7",
      expectedVersion: 6,
      expectedDigest: "f".repeat(64),
    });
  });

  it("rejects a malformed Edit identity before sending", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(
      (
        await editStorage("t", smbCandidate, {
          expectedRevisionId: "rev/7",
          expectedVersion: 6,
          expectedDigest: "f".repeat(64),
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await editStorage("t", smbCandidate, {
          expectedRevisionId: "rev-7",
          expectedVersion: -1,
          expectedDigest: "f".repeat(64),
        })
      ).ok,
    ).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed on a malformed or split-identity Save document", async () => {
    const divergent = {
      ...STORAGE_SAVE_PAYLOAD,
      configuration: {
        ...STORAGE_SAVE_PAYLOAD.configuration,
        revisionId: "rev-9",
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(divergent)),
    );
    const result = await saveStorage("t", smbCandidate, storageAuthority);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("malformed_response");
  });

  it("maps a rejected Save to its stable code and durable details", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            error: {
              code: "storage_duplicate",
              message: "the Storage ID already exists",
              details: {
                durableState: "active_preserved",
                sideEffects: "none",
                retrySafe: true,
                nextAction: "choose a different Storage ID, then retry",
              },
            },
          },
          409,
        ),
      ),
    );
    const result = await saveStorage("t", smbCandidate, storageAuthority);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(409);
    expect(result.code).toBe("storage_duplicate");
    expect(result.details?.durableState).toBe("active_preserved");
    expect(result.details?.nextAction).toContain("different Storage ID");
  });

  it("reports an undelivered Save as an unknown transport outcome", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network down");
      }),
    );
    const result = await saveStorage("t", smbCandidate, storageAuthority);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("transport_unavailable");
  });
});

describe("Storage lifecycle command API", () => {
  it("sends copy, state change and removal with the exact Active fence", async () => {
    const fetchMock = vi.fn(async (...args: [string, RequestInit?]) =>
      String(args[0]).endsWith("/copy") || String(args[0]).endsWith("/disable")
        ? jsonResponse(STORAGE_SAVE_PAYLOAD)
        : jsonResponse({ removed: { id: "nas-media" } }),
    );

    expect(
      (
        await copyStorage(
          "t",
          {
            storageId: "nas-media",
            candidate: smbCandidate,
            authority: storageAuthority,
          },
          fetchMock,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await copyStorage(
          "t",
          {
            storageId: "nas-media",
            newStorageId: "nas-copy-legacy",
            name: "NAS Copy Legacy",
            authority: storageAuthority,
          },
          fetchMock,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await setStorageEnabled(
          "t",
          {
            storageId: "nas-media",
            enabled: false,
            authority: storageAuthority,
          },
          fetchMock,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await removeStorage(
          "t",
          { storageId: "nas-media", authority: storageAuthority },
          fetchMock,
        )
      ).ok,
    ).toBe(true);

    const requests = fetchMock.mock.calls.map(([url, init]) => ({
      url: String(url),
      method: init?.method,
      body: JSON.parse(String(init?.body)),
    }));
    expect(requests).toEqual([
      {
        url: "/api/storages/nas-media/copy",
        method: "POST",
        body: {
          candidate: smbCandidate,
          ...storageAuthority,
        },
      },
      {
        url: "/api/storages/nas-media/copy",
        method: "POST",
        body: {
          newStorageId: "nas-copy-legacy",
          name: "NAS Copy Legacy",
          ...storageAuthority,
        },
      },
      {
        url: "/api/storages/nas-media/disable",
        method: "POST",
        body: { enabled: false, ...storageAuthority },
      },
      {
        url: "/api/storages/nas-media",
        method: "DELETE",
        body: storageAuthority,
      },
    ]);
  });

  it("retains lifecycle rejection details for actionable recovery", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        {
          error: {
            code: "storage_remove_stale",
            message: "the displayed Storage changed",
            details: {
              durableState: "active_winner_preserved",
              nextAction: "refresh and review the changed Storage",
            },
          },
        },
        409,
      ),
    );
    const result = await removeStorage(
      "t",
      { storageId: "nas-media", authority: storageAuthority },
      fetchMock,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("storage_remove_stale");
    expect(result.details?.durableState).toBe("active_winner_preserved");
    expect(result.details?.nextAction).toContain("review the changed Storage");
  });
});

describe("[Task64.2] Storage form submission receipts", () => {
  it("pairs the checked Copy command and receipt with the same submission", async () => {
    const submissionId = newRequestId()!;
    const fetchImpl = vi.fn(async () =>
      Response.json({
        submissionId,
        state: "COMMITTED",
        revisionId: "rev-2",
        currentChanged: true,
      }),
    );
    await expect(
      submitStorageForm(
        "t",
        {
          submissionId,
          operation: "copy",
          sourceId: "nas-source",
          authority: storageAuthority,
          candidate: smbCandidate,
        },
        fetchImpl,
      ),
    ).resolves.toEqual({
      state: "COMMITTED",
      revisionId: "rev-2",
      revisionSequence: null,
      currentChanged: true,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/storages/nas-source/copy",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          candidate: smbCandidate,
          ...storageAuthority,
          submissionId,
        }),
      }),
    );
  });

  it.each(["enable", "disable", "remove"] as const)(
    "sends %s once with exact authority and accepts only its original refusal",
    async (operation) => {
      const submissionId = newRequestId()!;
      const fetchImpl = vi.fn(async () =>
        Response.json(
          {
            submissionId,
            state: "NOT_COMMITTED",
            failure: { code: "configuration_version_conflict", status: 409 },
          },
          { status: 409 },
        ),
      );
      await expect(
        submitStorageLifecycle(
          "t",
          {
            submissionId,
            operation,
            storageId: "nas-media",
            authority: storageAuthority,
          },
          fetchImpl,
        ),
      ).resolves.toEqual({
        state: "NOT_COMMITTED",
        code: "configuration_version_conflict",
      });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(fetchImpl).toHaveBeenCalledWith(
        `/api/storages/nas-media${operation === "remove" ? "" : "/" + operation}`,
        expect.objectContaining({
          method: operation === "remove" ? "DELETE" : "POST",
          body: JSON.stringify({
            ...storageAuthority,
            ...(operation === "remove"
              ? {}
              : { enabled: operation === "enable" }),
            submissionId,
          }),
        }),
      );
    },
  );

  it("does not turn a receipt read's 401, unrelated receipt or generic failure into a rejection", async () => {
    const submissionId = newRequestId()!;
    const signal = new AbortController().signal;
    for (const response of [
      Response.json({ error: { code: "unauthorized" } }, { status: 401 }),
      Response.json({
        submissionId: newRequestId(),
        state: "COMMITTED",
        revisionId: "rev-2",
      }),
      Response.json({ error: { code: "internal_error" } }, { status: 503 }),
    ]) {
      const fetchImpl = vi.fn(async () => response);
      await expect(
        readStorageFormSubmission("t", submissionId, signal, fetchImpl),
      ).resolves.toEqual({ state: "UNRESOLVED" });
      expect(fetchImpl).toHaveBeenCalledWith(
        `/api/operations/storage-management/submission?submissionId=${submissionId}`,
        expect.objectContaining({ signal, cache: "no-store" }),
      );
    }
  });
});
