import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../../shared/api/auth-store";
import { principalIdStorageSegment } from "../../../shared/auth/principal-identity";
import { renderApp } from "../../../../tests/utils";

const TOKEN = "automation-list-removal-token";
const PRINCIPAL = "list-operator";
const REVISION = "revision-active-1";
const DIGEST = "a".repeat(64);
const DEFINITION_ID = "nightly";
const REMOVAL_PREFIX = "mediaflow.operations.automation-removal-intents:";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface Call {
  readonly url: string;
  readonly method: string;
  readonly body: Record<string, unknown> | null;
}

function recordingFetch(
  respond: (call: Call) => Response | Promise<Response> | undefined,
) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: Call = {
        url: String(input),
        method: init?.method ?? "GET",
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : null,
      };
      calls.push(call);
      return (
        (await respond(call)) ??
        jsonResponse({ error: { code: "not_found" } }, 404)
      );
    }),
  );
  return calls;
}

function action(overrides: Record<string, unknown> = {}) {
  return {
    available: true,
    reason: null,
    method: "POST",
    path: null,
    requiresConfirmation: false,
    sideEffects: "none",
    durableOutcome: null,
    nextAction: null,
    ...overrides,
  };
}

function definition(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: DEFINITION_ID,
    name: "Nightly automation",
    enabled: true,
    resourceLibraryId: "source",
    mode: "automatic-organization",
    intervalSeconds: 3600,
    itemLimit: 100,
    sourceScope: null,
    definitionState: "active",
    occurrenceState: {
      enabled: true,
      nextRunAt: "2026-03-15T21:00:00+00:00",
      lastOccurrenceAt: null,
      lastJobId: null,
      lastOutcome: null,
      lastReason: null,
      nextAction: null,
      lastTaskId: null,
      lastFailureCategory: null,
    },
    unattendedExecutionGrant: {
      status: "active",
      active: true,
      grantId: "grant-1",
      definitionId: DEFINITION_ID,
      definitionChangedSinceGrant: false,
      nextAction: "none",
    },
    activeConfiguration: {
      revisionId: REVISION,
      version: 3,
      revisionSequence: 2,
      status: "active",
    },
    actions: {
      detail: action({
        method: "GET",
        path: `/api/operations/automation/task-definitions/${DEFINITION_ID}`,
      }),
      occurrences: action({
        method: "GET",
        path: `/api/operations/automation/task-definitions/${DEFINITION_ID}/occurrences`,
      }),
      runOnce: action({
        method: "POST",
        path: `/api/operations/automation/task-definitions/${DEFINITION_ID}/run-once`,
      }),
      grantState: action({
        method: "GET",
        path: `/api/automation/task-definitions/${DEFINITION_ID}/grant-state`,
      }),
      grant: action({
        path: `/api/automation/task-definitions/${DEFINITION_ID}/grant`,
        requiresConfirmation: true,
      }),
      revoke: action({
        path: `/api/automation/task-definitions/${DEFINITION_ID}/revoke`,
      }),
      copy: action({
        method: "POST",
        path: `/api/automation/task-definitions/${DEFINITION_ID}/copy`,
      }),
    },
    ...overrides,
  };
}

/**
 * A second inventory row under this list's own contract, for the pages that
 * only need "other rows exist". Its action paths name its own identity so the
 * response is a real projection rather than a rename of the removed row.
 */
function fixture(id: string, name: string): Record<string, unknown> {
  const base = definition();
  return {
    ...base,
    id,
    name,
    unattendedExecutionGrant: {
      ...(base["unattendedExecutionGrant"] as Record<string, unknown>),
      grantId: `grant-${id}`,
      definitionId: id,
    },
    actions: {
      detail: action({
        method: "GET",
        path: `/api/operations/automation/task-definitions/${id}`,
      }),
      occurrences: action({
        method: "GET",
        path: `/api/operations/automation/task-definitions/${id}/occurrences`,
      }),
      runOnce: action({
        method: "POST",
        path: `/api/operations/automation/task-definitions/${id}/run-once`,
      }),
      grantState: action({
        method: "GET",
        path: `/api/automation/task-definitions/${id}/grant-state`,
      }),
      grant: action({
        path: `/api/automation/task-definitions/${id}/grant`,
        requiresConfirmation: true,
      }),
      revoke: action({
        path: `/api/automation/task-definitions/${id}/revoke`,
      }),
      copy: action({
        method: "POST",
        path: `/api/automation/task-definitions/${id}/copy`,
      }),
    },
  };
}

function metrics(): Record<string, unknown> {
  return {
    available: false,
    scope: "full_authorized_population",
    basis: "each original admitted run counted once",
    timezone: "UTC",
    cronTimezoneNote: "Cron definition timezones stay separate",
    evaluatedAt: "2026-03-15T20:00:00+00:00",
    monthToDateAdmitted: null,
    previousPeriodAdmitted: null,
    comparisonAvailable: false,
    denominatorStatement: "no comparable data",
    successRate: null,
    completedCount: null,
    evaluatedCount: null,
    monthToDateTerminal: null,
    monthToDateActive: null,
    monthToDateUnavailable: null,
    monthToDateNoWork: null,
    monthToDateFailed: null,
    monthToDateCancelled: null,
    monthToDateUncertain: null,
    inventory: {
      published: 1,
      enabled: 1,
      total: 1,
      basis: "exact_current_active",
      scope: "full_authorized_population",
    },
    noWorkStatement: "no work is not organizing success",
    nextAction: "none",
    windows: null,
  };
}

function list(items: Array<Record<string, unknown>> = [definition()]) {
  return {
    activeConfiguration: {
      revisionId: REVISION,
      version: 3,
      revisionSequence: 2,
      status: "active",
    },
    items,
    total: items.length,
    truncated: false,
    metrics: metrics(),
    inventoryCounts: {
      published: items.length,
      enabled: items.length,
      total: items.length,
      basis: "exact_current_active",
      scope: "full_authorized_population",
    },
    latestAdmittedRuns: {},
    query: {
      q: null,
      enabled: null,
      library: null,
      sort: "name",
      direction: "asc",
      limit: 20,
      scope: "full_authorized_population",
    },
    itemsTruncatedByCap: false,
    next_cursor: null,
    previous_cursor: null,
    resourceLibraryOptions: [{ id: "source", name: "Source", enabled: true }],
    actions: {
      create: action({
        method: "POST",
        path: "/api/automation/task-definitions",
      }),
    },
  };
}

function authority(remove = true) {
  return {
    active: {
      revisionId: REVISION,
      version: 3,
      revisionSequence: 2,
      status: "active",
      digest: DIGEST,
    },
    sideEffects: "none",
    fields: [
      "id",
      "name",
      "enabled",
      "resourceLibraryId",
      "mode",
      "itemLimit",
      "intervalSeconds",
      "cron",
      "timezone",
    ],
    defaults: {},
    resourceLibraries: [
      {
        id: "source",
        name: "Source",
        enabled: true,
        storageId: "source-storage",
        storagePath: "Media",
      },
    ],
    enums: {
      modes: ["automatic-organization"],
      scheduleTypes: ["interval", "cron"],
    },
    limits: {
      id: 64,
      name: 120,
      sourceScope: 1024,
      timezone: 64,
      itemLimit: { minimum: 1, maximum: 10000 },
      intervalSeconds: { minimum: 1, maximum: 31536000 },
    },
    actions: {
      create: true,
      edit: true,
      copy: true,
      remove,
      enable: true,
      createEnabled: true,
    },
    actionReasons: { enable: null, createEnabled: null },
  };
}

function impact(references = 0) {
  return {
    definition: {
      id: DEFINITION_ID,
      name: "Nightly automation",
      enabled: true,
      resourceLibraryId: "source",
      mode: "automatic-organization",
    },
    definitionState: "active",
    references: { total: references, items: [], truncated: false },
    authority: { status: "active" },
    active: authority().active,
    sideEffects: "none",
    nextAction: "confirm removal",
  };
}

function removalPublication() {
  return {
    action: "remove",
    definition: null,
    removed: { id: DEFINITION_ID },
    active: {
      revisionId: "revision-active-2",
      version: 4,
      revisionSequence: 3,
      status: "active",
      digest: "b".repeat(64),
    },
    sideEffects: "configuration_only",
  };
}

function removalIntent(overrides: Record<string, unknown> = {}) {
  return {
    definitionId: DEFINITION_ID,
    sourcePresent: false,
    committed: false,
    observedCommands: 0,
    evidenceComplete: true,
    lastObserved: null,
    currentDefinitionState: "absent",
    active: null,
    sideEffects: "none",
    nextAction: "no removal command was observed",
    ...overrides,
  };
}

function recordsList() {
  return {
    items: [],
    limit: 20,
    definition: null,
    trigger: null,
    status: null,
    from: null,
    to: null,
    total: 0,
    statusCounts: {},
    truncated: false,
    population:
      "admitted Automation runs deduplicated by explicit task linkage",
    historyBasis:
      "definition/name/scope/version from the durable admission, never " +
      "backfilled from the current Active configuration",
    sideEffects: "none",
    previous_cursor: null,
    next_cursor: null,
  };
}

function responder(
  options: {
    readonly references?: number;
    readonly remove?: boolean;
    readonly impactFailure?: boolean;
    readonly items?: () => Array<Record<string, unknown>>;
  } = {},
) {
  return (call: Call): Response | undefined => {
    if (call.url === "/api/auth/principal") {
      return jsonResponse({ principal_id: PRINCIPAL });
    }
    if (call.url === "/api/operations/automation/definitions") {
      return jsonResponse(authority(options.remove ?? true));
    }
    if (call.url.endsWith(`/definitions/${DEFINITION_ID}/removal-impact`)) {
      return options.impactFailure === true
        ? jsonResponse({ error: { code: "service_unavailable" } }, 503)
        : jsonResponse(impact(options.references ?? 0));
    }
    if (call.url.startsWith("/api/operations/automation/task-definitions?")) {
      return jsonResponse(list((options.items ?? (() => [definition()]))()));
    }
    return undefined;
  };
}

async function renderConnected() {
  authStore.setToken(TOKEN);
  renderApp("/operations/automation");
  const table = await screen.findByRole("table", { name: "自动化任务" });
  return within(table);
}

async function openRemoval(
  user: ReturnType<typeof userEvent.setup>,
  table: ReturnType<typeof within>,
) {
  await user.click(
    within(table.getByRole("row", { name: /Nightly automation/ })).getByRole(
      "button",
      { name: "移除" },
    ),
  );
  return screen.findByRole("alertdialog", { name: "移除自动化任务" });
}

const removalTitle = "移除自动化任务";
const removedMessage = "已移除「Nightly automation」。";
const timeoutMessage = "操作超时，请以实际页面为准";
const changedMessage = "已核对：任务曾移除，当前状态已变化，请刷新查看。";
const removalStorageKey = `${REMOVAL_PREFIX}${principalIdStorageSegment(PRINCIPAL)}:${DEFINITION_ID}`;

function isRemoval(call: Call) {
  return (
    call.method === "DELETE" &&
    call.url.endsWith(`/definitions/${DEFINITION_ID}`)
  );
}

function isReceiptRead(call: Call) {
  return (
    call.method === "GET" &&
    call.url.includes(`/definitions/${DEFINITION_ID}/removal-intent?`)
  );
}

function listQuery(call: Call) {
  return call.url.startsWith("/api/operations/automation/task-definitions?")
    ? new URL(call.url, "http://localhost").searchParams
    : null;
}

function committedReceipt(
  currentDefinitionState: "present" | "absent" | "unreadable" = "absent",
) {
  return jsonResponse(
    removalIntent({
      committed: true,
      observedCommands: 1,
      sourcePresent: currentDefinitionState === "present",
      currentDefinitionState,
      lastObserved: {
        auditId: "audit-remove-1",
        action: "remove",
        occurredAt: "2026-03-15T20:00:00+00:00",
        baseRevisionId: REVISION,
        published: true,
        publishedRevisionId: "revision-removed",
      },
    }),
  );
}

function lostReply() {
  return jsonResponse({ error: { code: "unavailable" } }, 503);
}

async function confirm(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
) {
  await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
}

async function letReceiptExpire(dialog: HTMLElement) {
  vi.useFakeTimers();
  fireEvent.click(within(dialog).getByRole("button", { name: "确认移除" }));
  try {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_300);
    });
  } finally {
    vi.useRealTimers();
  }
  expect(await screen.findByText(timeoutMessage)).toBeVisible();
  expect(screen.queryByRole("alertdialog", { name: removalTitle })).toBeNull();
}

// A browser brings the list's end marker into view when the operator scrolls.
function observeListEnd() {
  let intersect: IntersectionObserverCallback | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        intersect = callback;
      }
      observe() {}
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

const firstBatch = Array.from({ length: 20 }, (_, index) =>
  fixture(`fixture-${index}`, `A Fixture ${index}`),
);
const sibling = firstBatch[0];

function batch(
  items: Array<Record<string, unknown>>,
  total: number,
  nextCursor: string | null = null,
) {
  const page = list(items);
  return jsonResponse({
    ...page,
    total,
    inventoryCounts: {
      ...page.inventoryCounts,
      published: total,
      enabled: total,
      total,
    },
    truncated: nextCursor !== null,
    next_cursor: nextCursor,
  });
}

afterEach(() => {
  cleanup();
  authStore.clearToken();
  authStore.clearIntendedPath();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Automation list removal", () => {
  it("opens a separate confirmation, focuses the header close, and writes nothing before confirmation", async () => {
    const user = userEvent.setup();
    const calls = recordingFetch(responder());
    const dialog = await openRemoval(user, await renderConnected());
    expect(
      within(dialog).getByText(
        "移除后停止后续定时运行；已完成文件操作、执行记录与审计保留。",
      ),
    ).toBeVisible();
    expect(
      within(dialog).getByText("Nightly automation", { exact: true }),
    ).toBeVisible();
    expect(
      within(dialog).getByRole("button", { name: "关闭移除确认" }),
    ).toHaveFocus();
    expect(
      within(dialog).getByRole("button", { name: "确认移除" }),
    ).toBeEnabled();
    expect(calls.filter(isRemoval)).toHaveLength(0);
  });

  it("deletes once with the exact fence and returns a transient success", async () => {
    const user = userEvent.setup();
    let removed = false;
    const read = responder({ items: () => (removed ? [] : [definition()]) });
    const calls = recordingFetch((call) => {
      if (!isRemoval(call)) return read(call);
      removed = true;
      return jsonResponse(removalPublication());
    });
    await confirm(user, await openRemoval(user, await renderConnected()));
    expect(await screen.findByText(removedMessage)).toBeVisible();
    const deletes = calls.filter(isRemoval);
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.body).toMatchObject({
      expectedRevisionId: REVISION,
      expectedVersion: 2,
      expectedDigest: DIGEST,
      requestId: expect.stringMatching(
        /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,
      ),
    });
    await waitFor(() => {
      expect(screen.queryByText("Nightly automation")).toBeNull();
      expect(
        screen.getByRole("button", { name: "新建自动化任务" }),
      ).toHaveFocus();
    });
  });

  it("[Task66.4] keeps a removal 403 in the card and sends a 401 to formal sign-in", async () => {
    const user = userEvent.setup();
    let deletes = 0;
    const read = responder();
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) {
        deletes += 1;
        return jsonResponse(
          { error: { code: deletes === 1 ? "forbidden" : "unauthorized" } },
          deletes === 1 ? 403 : 401,
        );
      }
      return read(call);
    });
    const dialog = await openRemoval(user, await renderConnected());
    await confirm(user, dialog);
    expect(
      await screen.findByText("当前身份没有移除权限，本次移除未提交。"),
    ).toBeVisible();
    expect(screen.queryByRole("link", { name: "Sign in again" })).toBeNull();
    expect(calls.filter(isRemoval)).toHaveLength(1);
    expect(dialog).toBeVisible();
    await confirm(user, dialog);
    expect(await screen.findByRole("heading", { name: "登录" })).toBeVisible();
    await waitFor(() =>
      expect(
        screen.queryByRole("alertdialog", { name: removalTitle }),
      ).toBeNull(),
    );
    expect(calls.filter(isRemoval)).toHaveLength(2);
  });

  it("[Task66.4] paints only the removal button for a slow reply and keeps the card steady", async () => {
    const user = userEvent.setup();
    let resolveDelete!: (reply: Response) => void;
    const deleteReply = new Promise<Response>((resolve) => {
      resolveDelete = resolve;
    });
    let removed = false;
    const read = responder({ items: () => (removed ? [] : [definition()]) });
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) {
        removed = true;
        return deleteReply;
      }
      return read(call);
    });
    const dialog = await openRemoval(user, await renderConnected());
    const confirm = within(dialog).getByRole("button", { name: "确认移除" });
    const cancel = within(dialog).getByRole("button", { name: "取消" });
    const box = dialog.getBoundingClientRect();
    await user.click(confirm);
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    expect(cancel).toHaveAttribute("aria-disabled", "true");
    expect(
      within(dialog).queryByRole("button", { name: "正在移除" }),
    ).toBeNull();
    await waitFor(
      () =>
        expect(
          within(dialog).getByRole("button", { name: "正在移除" }),
        ).toHaveAttribute("aria-busy", "true"),
      { timeout: 1_500 },
    );
    const steady = dialog.getBoundingClientRect();
    expect(steady.width).toBe(box.width);
    expect(steady.height).toBe(box.height);
    resolveDelete(jsonResponse(removalPublication()));
    expect(
      await screen.findByText(removedMessage, undefined, { timeout: 5_000 }),
    ).toBeVisible();
    expect(calls.filter(isRemoval)).toHaveLength(1);
  });

  it("blocks confirmation for references, permission loss, or unreadable impact", async () => {
    const cases = [
      { options: { references: 2 }, message: "任务仍被其他配置引用" },
      { options: { remove: false }, message: "当前身份不能移除任务" },
      { options: { impactFailure: true }, message: "读取失败" },
    ] as const;
    for (const testCase of cases) {
      const user = userEvent.setup();
      const calls = recordingFetch(responder(testCase.options));
      const table = await renderConnected();
      await user.click(
        within(
          table.getByRole("row", { name: /Nightly automation/ }),
        ).getByRole("button", { name: "移除" }),
      );
      if (testCase.message === "读取失败") {
        const card = await screen.findByRole("dialog", { name: "读取失败" });
        expect(within(card).getByText("加载失败")).toBeVisible();
        expect(
          within(card).getByRole("button", { name: "关闭" }),
        ).toBeVisible();
      } else {
        const dialog = await screen.findByRole("alertdialog", {
          name: removalTitle,
        });
        expect(within(dialog).getByText(testCase.message)).toBeVisible();
        expect(
          within(dialog).getByRole("button", { name: "确认移除" }),
        ).toBeDisabled();
      }
      expect(calls.filter(isRemoval)).toHaveLength(0);
      cleanup();
    }
  });

  it("[Task66.4] closes an unconfirmed removal at eight seconds and a refresh reads only the current list", async () => {
    const user = userEvent.setup();
    const read = responder();
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) return lostReply();
      if (isReceiptRead(call)) return lostReply();
      return read(call);
    });
    await letReceiptExpire(await openRemoval(user, await renderConnected()));
    const readsAtTimeout = calls.filter(isReceiptRead).length;
    expect(readsAtTimeout).toBeGreaterThan(0);
    expect(window.sessionStorage.getItem(removalStorageKey)).toBeNull();
    expect(calls.filter(isRemoval)).toHaveLength(1);

    cleanup();
    authStore.setToken(TOKEN);
    renderApp("/operations/automation");
    expect(
      await screen.findByRole("row", { name: /Nightly automation/ }),
    ).toBeVisible();
    expect(screen.queryByText(/已核对：已移除/)).toBeNull();
    expect(calls.filter(isReceiptRead)).toHaveLength(readsAtTimeout);
    expect(calls.filter(isRemoval)).toHaveLength(1);
  });

  it("[Task66.4] settles a dropped removal refusal from its exact request evidence", async () => {
    const user = userEvent.setup();
    const read = responder();
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) return lostReply();
      if (isReceiptRead(call))
        return jsonResponse(
          removalIntent({
            committed: false,
            observedCommands: 1,
            rejection: {
              status: 409,
              code: "configuration_version_conflict",
              details: { reason: "configuration_updated" },
            },
          }),
        );
      return read(call);
    });
    await confirm(user, await openRemoval(user, await renderConnected()));
    expect(
      await screen.findByText("未移除：配置已更新。请刷新清单后重新确认。"),
    ).toBeVisible();
    await waitFor(() =>
      expect(
        screen.queryByRole("alertdialog", { name: removalTitle }),
      ).toBeNull(),
    );
    expect(calls.filter(isRemoval)).toHaveLength(1);
    const reads = calls.filter(isReceiptRead).length;
    await waitFor(() =>
      expect(calls.filter(isReceiptRead)).toHaveLength(reads),
    );
  });

  it("[Task66.4] reads the current list when the exact refusal proves the object removed", async () => {
    const user = userEvent.setup();
    let peerRemoved = false;
    const read = responder({
      items: () => (peerRemoved ? [] : [definition()]),
    });
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) return lostReply();
      if (isReceiptRead(call)) {
        peerRemoved = true;
        return jsonResponse(
          removalIntent({
            committed: false,
            observedCommands: 1,
            rejection: {
              status: 404,
              code: "automation_definition_not_found",
              details: { reason: "definition_removed" },
            },
          }),
        );
      }
      return read(call);
    });
    await confirm(user, await openRemoval(user, await renderConnected()));
    expect(
      await screen.findByText(
        "未移除：对象已被其他操作移除。请刷新清单后重新选择。",
      ),
    ).toBeVisible();
    await waitFor(() =>
      expect(
        screen.queryByRole("alertdialog", { name: removalTitle }),
      ).toBeNull(),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("row", { name: /Nightly automation/ }),
      ).toBeNull(),
    );
    expect(
      screen.getByRole("button", { name: "新建自动化任务" }),
    ).toHaveFocus();
    expect(calls.filter(isRemoval)).toHaveLength(1);
  });

  it("[Task66.4] does not credit a timed-out tab with another request's removal", async () => {
    const user = userEvent.setup();
    let peerRemoved = false;
    const read = responder({
      items: () => (peerRemoved ? [] : [definition()]),
    });
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) return lostReply();
      if (isReceiptRead(call))
        return jsonResponse(
          removalIntent({
            sourcePresent: !peerRemoved,
            currentDefinitionState: peerRemoved ? "absent" : "present",
          }),
        );
      return read(call);
    });
    await letReceiptExpire(await openRemoval(user, await renderConnected()));
    const requestId = calls.filter(isRemoval)[0]?.body?.requestId;
    expect(requestId).toEqual(expect.any(String));
    const readsAtTimeout = calls.filter(isReceiptRead).length;
    expect(window.sessionStorage.getItem(removalStorageKey)).toBeNull();

    cleanup();
    peerRemoved = true;
    authStore.setToken(TOKEN);
    renderApp("/operations/automation");
    expect(await screen.findByText("还没有自动化任务")).toBeVisible();
    expect(calls.filter(isReceiptRead)).toHaveLength(readsAtTimeout);
    expect(
      screen.queryByText(/已(?:核对：)?移除「Nightly automation」/),
    ).toBeNull();
    expect(calls.filter(isRemoval)).toHaveLength(1);
  });

  it("distinguishes a proved removal from a recreated definition", async () => {
    const user = userEvent.setup();
    let recreated = false;
    const read = responder({
      items: () =>
        recreated
          ? [fixture(DEFINITION_ID, "Nightly recreated")]
          : [definition()],
    });
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) return lostReply();
      if (isReceiptRead(call)) {
        recreated = true;
        return committedReceipt("present");
      }
      return read(call);
    });
    await confirm(user, await openRemoval(user, await renderConnected()));
    expect(await screen.findByText(changedMessage)).toBeVisible();
    expect(
      await screen.findByRole("row", { name: /Nightly recreated/ }),
    ).toBeVisible();
    expect(screen.queryByText(removedMessage)).toBeNull();
    expect(calls.filter(isRemoval)).toHaveLength(1);
  });

  it("does not claim current absence when the removal is proved but current state is unreadable", async () => {
    const user = userEvent.setup();
    const read = responder();
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) return lostReply();
      if (isReceiptRead(call)) return committedReceipt("unreadable");
      return read(call);
    });
    await confirm(user, await openRemoval(user, await renderConnected()));
    expect(await screen.findByText(changedMessage)).toBeVisible();
    expect(screen.queryByText(removedMessage)).toBeNull();
    expect(calls.filter(isRemoval)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "关闭提示" })).toBeNull();
  });

  it("[Task66.4] releases the row after a timeout and a refresh reads no old request", async () => {
    const user = userEvent.setup();
    const read = responder();
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) return lostReply();
      if (isReceiptRead(call))
        return jsonResponse(
          removalIntent({
            sourcePresent: true,
            currentDefinitionState: "present",
          }),
        );
      return read(call);
    });
    const table = await renderConnected();
    await letReceiptExpire(await openRemoval(user, table));
    const dialog = await openRemoval(user, table);
    expect(
      within(dialog).getByRole("button", { name: "确认移除" }),
    ).toBeEnabled();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("alertdialog", { name: removalTitle }),
      ).toBeNull(),
    );
    expect(calls.filter(isRemoval)).toHaveLength(1);
    const readsAtTimeout = calls.filter(isReceiptRead).length;

    cleanup();
    authStore.setToken(TOKEN);
    renderApp("/operations/automation");
    expect(
      await screen.findByRole("row", { name: /Nightly automation/ }),
    ).toBeVisible();
    expect(screen.queryByText(/已核对：已移除/)).toBeNull();
    expect(calls.filter(isReceiptRead)).toHaveLength(readsAtTimeout);
    expect(calls.filter(isRemoval)).toHaveLength(1);
  });

  it("rereads from the start after removing the first batch's cursor row", async () => {
    const user = userEvent.setup();
    const scrollToEnd = observeListEnd();
    let removed = false;
    const read = responder();
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) {
        removed = true;
        return jsonResponse(removalPublication());
      }
      const query = listQuery(call);
      if (query === null) return read(call);
      const cursor = query.get("cursor");
      if (cursor === null) {
        return removed
          ? batch(firstBatch, 20)
          : batch(
              [...firstBatch.slice(0, 19), definition()],
              21,
              "nightly-edge",
            );
      }
      if (cursor === "nightly-edge" && !removed)
        return batch(firstBatch.slice(19), 21);
      return jsonResponse({ error: { code: "stale_page" } }, 409);
    });
    const table = await renderConnected();
    await scrollToEnd();
    expect(await screen.findByText("A Fixture 19")).toBeVisible();
    await confirm(user, await openRemoval(user, table));
    expect(await screen.findByText(removedMessage)).toBeVisible();
    await waitFor(() =>
      expect(
        screen.queryByRole("row", { name: /Nightly automation/ }),
      ).toBeNull(),
    );
    expect(screen.getByRole("row", { name: /A Fixture 0/ })).toBeVisible();
    expect(
      calls.flatMap((call) => {
        const query = listQuery(call);
        return query === null ? [] : [query.get("cursor")];
      }),
    ).toEqual([null, "nightly-edge", null]);
    expect(calls.filter(isRemoval)).toHaveLength(1);
  });

  it("keeps the first batch when removing the only row in the last batch", async () => {
    const user = userEvent.setup();
    const scrollToEnd = observeListEnd();
    let removed = false;
    const read = responder();
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) {
        removed = true;
        return jsonResponse(removalPublication());
      }
      const query = listQuery(call);
      if (query === null) return read(call);
      if (!query.has("cursor"))
        return removed
          ? batch(firstBatch, 20)
          : batch(firstBatch, 21, "sibling-edge");
      return batch([definition()], 21);
    });
    const table = await renderConnected();
    await scrollToEnd();
    expect(await screen.findByText("Nightly automation")).toBeVisible();
    await confirm(user, await openRemoval(user, table));
    expect(await screen.findByText(removedMessage)).toBeVisible();
    await waitFor(() =>
      expect(
        screen.queryByRole("row", { name: /Nightly automation/ }),
      ).toBeNull(),
    );
    expect(
      screen.getByRole("region", { name: "自动化任务列表" }),
    ).toBeVisible();
    expect(screen.getByRole("row", { name: /A Fixture 0/ })).toBeVisible();
    expect(screen.queryByText("还没有自动化任务")).toBeNull();
    expect(calls.filter(isRemoval)).toHaveLength(1);
  });

  it("opens the current list without replaying a cursor from an old saved task-list URL", async () => {
    const calls = recordingFetch(responder());
    authStore.setToken(TOKEN);
    renderApp("/operations/automation?tab=definitions&sort=name&cursor=page-2");
    expect(
      await screen.findByRole("row", { name: /Nightly automation/ }),
    ).toBeVisible();
    expect(
      calls
        .filter((call) => listQuery(call) !== null)
        .map((call) => Object.fromEntries(listQuery(call)!)),
    ).toEqual([{ sort: "id", limit: "20" }]);
    expect(calls.filter(isRemoval)).toHaveLength(0);
  });

  it("keeps the list and its earlier rows when a scrolled-to definition was recreated", async () => {
    const user = userEvent.setup();
    const scrollToEnd = observeListEnd();
    let recreated = false;
    const read = responder();
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) return lostReply();
      if (isReceiptRead(call)) {
        recreated = true;
        return committedReceipt("present");
      }
      const query = listQuery(call);
      if (query === null) return read(call);
      if (!query.has("cursor"))
        // A newly published recreation comes first on the refreshed list.
        return recreated
          ? batch(
              [
                fixture(DEFINITION_ID, "Nightly recreated"),
                ...firstBatch.slice(0, 19),
              ],
              21,
              "refreshed-edge",
            )
          : batch(firstBatch, 21, "sibling-edge");
      return batch(recreated ? firstBatch.slice(19) : [definition()], 21);
    });
    const table = await renderConnected();
    await scrollToEnd();
    await screen.findByRole("row", { name: /Nightly automation/ });
    await confirm(user, await openRemoval(user, table));
    expect(await screen.findByText(changedMessage)).toBeVisible();
    expect(
      await screen.findByRole("row", { name: /Nightly recreated/ }),
    ).toBeVisible();
    expect(screen.getByRole("row", { name: /A Fixture 0/ })).toBeVisible();
    expect(screen.getByRole("button", { name: "任务列表" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(calls.filter(isRemoval)).toHaveLength(1);
  });

  it("does not pull the operator back from records when the removal read returns late", async () => {
    const user = userEvent.setup();
    let removed = false;
    let releaseRead!: (reply: Response) => void;
    const reply = new Promise<Response>((resolve) => {
      releaseRead = resolve;
    });
    const read = responder({ items: () => [definition(), sibling] });
    let rereadStarted = false;
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) {
        removed = true;
        return jsonResponse(removalPublication());
      }
      if (removed && listQuery(call) !== null) {
        rereadStarted = true;
        return reply;
      }
      if (call.url.startsWith("/api/operations/automation/records"))
        return jsonResponse(recordsList());
      return read(call);
    });
    await confirm(user, await openRemoval(user, await renderConnected()));
    expect(await screen.findByText(removedMessage)).toBeVisible();
    await waitFor(() => expect(rereadStarted).toBe(true));
    const recordsTab = screen.getByRole("button", { name: "执行记录" });
    // The whole workspace retains its old rows during the pending list read:
    // a header/tab activation is discarded with no switch or extra request.
    await user.click(recordsTab);
    expect(screen.queryByRole("region", { name: "自动化执行记录" })).toBeNull();
    expect(screen.getByRole("table", { name: "自动化任务" })).toBeVisible();
    expect(calls.some((call) => call.url.includes("/automation/records"))).toBe(
      false,
    );
    await act(async () => releaseRead(jsonResponse(list([sibling]))));
    await waitFor(() =>
      expect(screen.getByRole("row", { name: /A Fixture 0/ })).toBeVisible(),
    );
    await user.click(recordsTab);
    expect(
      await screen.findByRole("region", { name: "自动化执行记录" }),
    ).toBeVisible();
    expect(recordsTab).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("table", { name: "自动化任务" })).toBeNull();
    expect(calls.filter(isRemoval)).toHaveLength(1);
  });

  it("reports an expired session instead of keeping the removed row", async () => {
    const user = userEvent.setup();
    let removed = false;
    const read = responder();
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) {
        removed = true;
        return jsonResponse(removalPublication());
      }
      if (removed && listQuery(call) !== null) {
        return jsonResponse({ error: { code: "unauthorized" } }, 401);
      }
      return read(call);
    });
    await confirm(user, await openRemoval(user, await renderConnected()));
    expect(
      await screen.findByRole("link", { name: "Sign in again" }),
    ).toBeVisible();
    expect(screen.queryByRole("table", { name: "自动化任务" })).toBeNull();
    expect(calls.filter(isRemoval)).toHaveLength(1);
  });

  it("[Task66.4] returns focus to the next row when the removal read finished before the card exit", async () => {
    const user = userEvent.setup();
    let removed = false;
    const read = responder({
      items: () => (removed ? [sibling] : [definition(), sibling]),
    });
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) {
        removed = true;
        return jsonResponse(removalPublication());
      }
      return read(call);
    });
    await confirm(user, await openRemoval(user, await renderConnected()));
    expect(await screen.findByText(removedMessage)).toBeVisible();
    await waitFor(() =>
      expect(
        within(screen.getByRole("row", { name: /A Fixture 0/ })).getByRole(
          "button",
          { name: "移除" },
        ),
      ).toHaveFocus(),
    );
    expect(calls.filter(isRemoval)).toHaveLength(1);
  });

  it("returns focus to the next rendered row action after removal", async () => {
    const user = userEvent.setup();
    const scrollToEnd = observeListEnd();
    let releaseRead!: (response: Response) => void;
    const pendingRead = new Promise<Response>((resolve) => {
      releaseRead = resolve;
    });
    let removed = false;
    const read = responder();
    const calls = recordingFetch((call) => {
      if (isRemoval(call)) {
        removed = true;
        return jsonResponse(removalPublication());
      }
      const query = listQuery(call);
      if (query === null) return read(call);
      if (!query.has("cursor"))
        return removed ? pendingRead : batch(firstBatch, 21, "sibling-edge");
      return batch([definition()], 21);
    });
    const table = await renderConnected();
    await scrollToEnd();
    await screen.findByRole("row", { name: /Nightly automation/ });
    const dialog = await openRemoval(user, table);
    await confirm(user, dialog);
    expect(await screen.findByText(removedMessage)).toBeVisible();
    await waitFor(() =>
      expect(
        screen.queryByRole("alertdialog", { name: removalTitle }),
      ).toBeNull(),
    );
    expect(
      within(screen.getByRole("row", { name: /Nightly automation/ })).getByRole(
        "button",
        { name: "移除" },
      ),
    ).toHaveFocus();
    releaseRead(batch(firstBatch, 20));
    await waitFor(() => {
      expect(
        screen.queryByRole("row", { name: /Nightly automation/ }),
      ).toBeNull();
      expect(
        document.getElementById("automation-remove-entry-fixture-9"),
      ).toHaveFocus();
    });
    expect(calls.filter(isRemoval)).toHaveLength(1);
  });
});
