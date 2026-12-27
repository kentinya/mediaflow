import { afterEach, beforeEach, expect, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";

/**
 * Component/router proof for the V2 Storage management journey (Slice 39,
 * Task 39.1). Payloads mirror the real Python contract proved by
 * `tests/test_v2_storage_operations.py`. No production service is involved.
 */
export const TOKEN = "storage-page-token";

export function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export const STORAGE_LOCAL = {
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
export const STORAGE_OPENLIST_ROOT = {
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
export const STORAGE_OPENLIST_SLASH = {
  ...STORAGE_OPENLIST_ROOT,
  id: "openlist-slash",
  name: "OpenList slash",
  location: { ...STORAGE_OPENLIST_ROOT.location, rootPath: "/" },
};

export const STORAGE_R2 = {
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
export const STORAGE_BEYOND_PAGE = {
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

export function inventoryPayload(items: unknown[]): unknown {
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

export const INVENTORY_PATH = "/api/operations/storage-management/inventory";

/**
 * The read a management-only instance with no managed runtime returns: setup
 * is genuinely outstanding, no Draft exists yet, and the fixed V1 route is the
 * recovery path. `canStartSetup` is the backend-authoritative permission.
 */
export function setupRequiredInventory(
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
export function overLimitInventoryPayload(): unknown {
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

export function detailPayload(
  storage: unknown,
  extra: Record<string, unknown> = {},
) {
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

export const CHECK_PASSED = {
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

export function storageCheckPosts(
  fetchMock: ReturnType<typeof vi.fn>,
  storageId = "local-source",
): unknown[][] {
  return fetchMock.mock.calls.filter(
    ([url, init]) =>
      String(url).endsWith(`/storage/${storageId}/check`) &&
      (init as RequestInit | undefined)?.method === "POST",
  ) as unknown[][];
}

export function detailEvidence(checkedAt: string, status = "passed") {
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

export function installStorageManagementTestHooks() {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
  });
  afterEach(() => {
    cleanup();
    authStore.clearToken();
    authStore.clearIntendedPath();
    vi.unstubAllGlobals();
  });
}

export function stubInventory(items: unknown[]): ReturnType<typeof vi.fn> {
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

export function lastInventoryUrl(fetchMock: ReturnType<typeof vi.fn>): string {
  const calls = fetchMock.mock.calls as unknown as [string][];
  const match = [...calls]
    .reverse()
    .find(([url]) => String(url).startsWith(INVENTORY_PATH));
  return String(match?.[0] ?? "");
}

// A browser brings the list's continuation edge into view when the operator
// scrolls near the bottom.
export function observeStorageListEnd() {
  let intersect: IntersectionObserverCallback | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        intersect = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  return async () => {
    await waitFor(() => expect(intersect).toBeDefined());
    intersect?.(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
  };
}

// ---------------------------------------------------------------------------
// Task 39.2 — typed Add/Edit drawer through the checked Active Save command.

/** A third bounded Active Storage whose provider form has real fields. */
export const STORAGE_SMB = {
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

export function commandInventoryPayload(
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
export const SMB_EDIT_PROJECTION = {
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

export function saveResponsePayload(storage: Record<string, unknown> = {}) {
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

export function errorPayload(
  code: string,
  details: Record<string, unknown> = {},
) {
  return {
    error: { code, message: "bounded secret-free message", details },
  };
}

export function formWriteResponse(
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
export function stubWorkspace(options: {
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
  let publishedRevisionId: string | null = null;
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
      if (status >= 200 && status < 300 && body.submissionId) {
        const published = payload as {
          active?: { revisionId?: unknown } | null;
        };
        if (typeof published?.active?.revisionId === "string") {
          publishedRevisionId = published.active.revisionId;
        }
      }
      return formWriteResponse(payload, status, init);
    }
    if (url.startsWith(INVENTORY_PATH)) {
      return jsonResponse(
        options.inventory ??
          commandInventoryPayload(
            options.items ?? [STORAGE_LOCAL, STORAGE_SMB],
            options.canManage ?? true,
            publishedRevisionId ?? undefined,
          ),
      );
    }
    return jsonResponse(options.detail ?? detailPayload(STORAGE_LOCAL));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

export function commandCalls(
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

export async function openAddDrawer() {
  await userEvent.click(
    await screen.findByRole("button", { name: "+ 添加存储" }),
  );
  return screen.findByRole("dialog", { name: "添加存储" });
}

/** Step 1..3 walker for a Local Add: name/ID, root, then advanced defaults. */
export async function fillLocalAdd(
  form: ReturnType<typeof within>,
  id = "new-local",
) {
  await userEvent.type(form.getByLabelText("名称 *"), "新的本地存储");
  await userEvent.type(form.getByLabelText("存储 ID *"), id);
  await userEvent.click(form.getByRole("button", { name: "下一步" }));
  await userEvent.type(form.getByLabelText("根路径 *"), "/media/new-local");
  await userEvent.click(form.getByRole("button", { name: "下一步" }));
  await userEvent.click(form.getByRole("button", { name: "下一步" }));
}

/** Hold the next command response until the test has observed the in-flight UI. */
export function deferredSave(): {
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
export function dismissThroughBackdrop(card: HTMLElement) {
  const layer = card.closest(".mf-modal-layer");
  if (!(layer instanceof HTMLElement)) throw new Error("modal layer missing");
  const backdrop = layer.querySelector(".mf-modal-backdrop");
  if (!(backdrop instanceof HTMLElement)) throw new Error("backdrop missing");
  fireEvent.mouseDown(backdrop);
  fireEvent.mouseDown(layer);
}
