import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";
import { principalIdStorageSegment } from "../../shared/auth/principal-identity";
import { renderApp } from "../../../tests/utils";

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

function definition(): Record<string, unknown> {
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

async function dismissResidualToast(user: ReturnType<typeof userEvent.setup>) {
  const toast = document.querySelector<HTMLElement>(
    ".mf-automation-success-toast",
  );
  if (toast !== null) {
    await user.click(
      within(toast).getByRole("button", { name: "关闭成功提示" }),
    );
  }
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

afterEach(() => {
  cleanup();
  authStore.clearToken();
  authStore.clearIntendedPath();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Automation list removal", () => {
  it("opens a separate confirmation, focuses Cancel, and writes nothing before confirmation", async () => {
    const user = userEvent.setup();
    const calls = recordingFetch((call) => responder()(call));
    const table = await renderConnected();
    const dialog = await openRemoval(user, table);
    expect(within(dialog).getByRole("button", { name: "取消" })).toHaveFocus();
    expect(
      within(dialog).getByRole("button", { name: "确认移除" }),
    ).toBeEnabled();
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("deletes once with the exact fence and returns a transient success", async () => {
    const user = userEvent.setup();
    let removed = false;
    const calls = recordingFetch((call) => {
      if (
        call.method === "DELETE" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}`)
      ) {
        removed = true;
        return jsonResponse(removalPublication());
      }
      return responder({
        items: () => (removed ? [] : [definition()]),
      })(call);
    });
    const table = await renderConnected();
    const dialog = await openRemoval(user, table);
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    expect(
      await screen.findByText(
        "已移除「Nightly automation」；后续定时运行已停止，历史和审计保留。",
      ),
    ).toBeVisible();
    const deletes = calls.filter((call) => call.method === "DELETE");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.body).toMatchObject({
      expectedRevisionId: REVISION,
      expectedVersion: 2,
      expectedDigest: DIGEST,
    });
    expect(deletes[0]?.body?.requestId).toMatch(
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,
    );
    await waitFor(() =>
      expect(screen.queryByText("Nightly automation")).toBeNull(),
    );
    expect(screen.getByLabelText("搜索")).toHaveFocus();
  });

  it("blocks confirmation for references, permission loss, or unreadable impact", async () => {
    const cases = [
      { options: { references: 2 }, message: "任务仍被其他配置引用" },
      { options: { remove: false }, message: "当前身份不能移除任务" },
      { options: { impactFailure: true }, message: "暂不能核对移除影响" },
    ] as const;
    for (const testCase of cases) {
      const user = userEvent.setup();
      recordingFetch((call) => responder(testCase.options)(call));
      const table = await renderConnected();
      const dialog = await openRemoval(user, table);
      expect(await within(dialog).findByText(testCase.message)).toBeVisible();
      expect(
        within(dialog).getByRole("button", { name: "确认移除" }),
      ).toBeDisabled();
      cleanup();
    }
  });

  it("reopens to reconcile a lost removal and never repeats DELETE", async () => {
    const user = userEvent.setup();
    let deleteCalls = 0;
    const calls = recordingFetch((call) => {
      if (
        call.method === "DELETE" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}`)
      ) {
        deleteCalls += 1;
        return jsonResponse({ error: { code: "unavailable" } }, 503);
      }
      if (
        call.method === "GET" &&
        call.url.includes(`/definitions/${DEFINITION_ID}/removal-intent?`)
      ) {
        return jsonResponse(
          removalIntent({
            committed: true,
            observedCommands: 1,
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
      return responder()(call);
    });
    const table = await renderConnected();
    const dialog = await openRemoval(user, table);
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    expect(await within(dialog).findByText("移除结果待核对")).toBeVisible();
    expect(deleteCalls).toBe(1);
    await user.click(within(dialog).getByRole("button", { name: "关闭" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("alertdialog", { name: "移除自动化任务" }),
      ).toBeNull(),
    );
    expect(screen.getByText("有移除结果待核对")).toBeVisible();

    cleanup();
    authStore.setToken(TOKEN);
    renderApp("/operations/automation");
    expect(await screen.findByText("有移除结果待核对")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "核对移除结果" }));
    const reopened = await screen.findByRole("alertdialog", {
      name: "移除自动化任务",
    });
    await user.click(
      within(reopened).getByRole("button", { name: "核对这次移除" }),
    );
    expect(
      await screen.findByText(/已移除「Nightly automation」/),
    ).toBeVisible();
    const reconcile = calls.find(
      (call) =>
        call.method === "GET" &&
        call.url.includes(`/definitions/${DEFINITION_ID}/removal-intent?`),
    );
    expect(reconcile?.url).toContain(`expectedRevisionId=${REVISION}`);
    expect(deleteCalls).toBe(1);
    expect(
      window.sessionStorage.getItem(
        `${REMOVAL_PREFIX}${principalIdStorageSegment(PRINCIPAL)}:${DEFINITION_ID}`,
      ),
    ).toBeNull();
  });

  it("does not credit a rejected tab with another request's removal", async () => {
    const user = userEvent.setup();
    let deleteCalls = 0;
    const calls = recordingFetch((call) => {
      if (
        call.method === "DELETE" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}`)
      ) {
        deleteCalls += 1;
        return jsonResponse({ error: { code: "unavailable" } }, 503);
      }
      if (
        call.method === "GET" &&
        call.url.includes(`/definitions/${DEFINITION_ID}/removal-intent?`)
      ) {
        // Another tab's removal with the same object and Active fence
        // committed first; this tab predicts the same absent current state.
        return jsonResponse(
          removalIntent({
            sourcePresent: false,
            currentDefinitionState: "absent",
          }),
        );
      }
      return responder()(call);
    });
    const table = await renderConnected();
    await dismissResidualToast(user);
    const dialog = await openRemoval(user, table);
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    expect(await within(dialog).findByText("移除结果待核对")).toBeVisible();
    const stored = JSON.parse(
      String(
        window.sessionStorage.getItem(
          `${REMOVAL_PREFIX}${principalIdStorageSegment(PRINCIPAL)}:${DEFINITION_ID}`,
        ),
      ),
    ) as { requestId: string };
    expect(stored.requestId).toMatch(
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,
    );

    await user.click(
      within(dialog).getByRole("button", { name: "核对这次移除" }),
    );
    expect(
      await within(dialog).findByText(/本次核对还没有看到原移除记录/),
    ).toBeVisible();
    expect(deleteCalls).toBe(1);
    expect(document.querySelector(".mf-automation-success-toast")).toBeNull();
    const reconcile = calls.find(
      (call) =>
        call.method === "GET" &&
        call.url.includes(`/definitions/${DEFINITION_ID}/removal-intent?`),
    );
    expect(reconcile?.url).toContain(`requestId=${stored.requestId}`);
  });

  it("keeps a proved removal with a recreated current definition on the page", async () => {
    const user = userEvent.setup();
    let deleteCalls = 0;
    recordingFetch((call) => {
      if (
        call.method === "DELETE" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}`)
      ) {
        deleteCalls += 1;
        return jsonResponse({ error: { code: "unavailable" } }, 503);
      }
      if (
        call.method === "GET" &&
        call.url.includes(`/definitions/${DEFINITION_ID}/removal-intent?`)
      ) {
        return jsonResponse(
          removalIntent({
            committed: true,
            observedCommands: 1,
            currentDefinitionState: "present",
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
      return responder()(call);
    });
    const table = await renderConnected();
    await dismissResidualToast(user);
    const dialog = await openRemoval(user, table);
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    expect(await within(dialog).findByText("移除结果待核对")).toBeVisible();
    await user.click(
      within(dialog).getByRole("button", { name: "核对这次移除" }),
    );
    expect(
      await screen.findByText("本次移除已发布，当前配置又存在同一内部 ID"),
    ).toBeVisible();
    expect(screen.getByText(/当前配置中又存在同一内部 ID/)).toBeVisible();
    expect(document.querySelector(".mf-automation-success-toast")).toBeNull();
    expect(deleteCalls).toBe(1);
    await user.click(screen.getByRole("button", { name: "关闭提示" }));
    expect(
      screen.queryByText("本次移除已发布，当前配置又存在同一内部 ID"),
    ).toBeNull();
  });

  it("keeps an unreadable current state as a closable page notice", async () => {
    const user = userEvent.setup();
    let deleteCalls = 0;
    recordingFetch((call) => {
      if (
        call.method === "DELETE" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}`)
      ) {
        deleteCalls += 1;
        return jsonResponse({ error: { code: "unavailable" } }, 503);
      }
      if (
        call.method === "GET" &&
        call.url.includes(`/definitions/${DEFINITION_ID}/removal-intent?`)
      ) {
        return jsonResponse(
          removalIntent({
            committed: true,
            observedCommands: 1,
            currentDefinitionState: "unreadable",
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
      return responder()(call);
    });
    const table = await renderConnected();
    await dismissResidualToast(user);
    const dialog = await openRemoval(user, table);
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    expect(await within(dialog).findByText("移除结果待核对")).toBeVisible();
    await user.click(
      within(dialog).getByRole("button", { name: "核对这次移除" }),
    );
    expect(
      await screen.findByText("本次移除已发布，当前状态不可读"),
    ).toBeVisible();
    expect(screen.getByText(/当前保存状态暂时无法读取/)).toBeVisible();
    expect(document.querySelector(".mf-automation-success-toast")).toBeNull();
    expect(deleteCalls).toBe(1);
  });

  it("keeps an empty first reconciliation pending until the original removal commits", async () => {
    const user = userEvent.setup();
    let deleteCalls = 0;
    let removalIntentReads = 0;
    recordingFetch((call) => {
      if (
        call.method === "DELETE" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}`)
      ) {
        deleteCalls += 1;
        return jsonResponse({ error: { code: "unavailable" } }, 503);
      }
      if (
        call.method === "GET" &&
        call.url.includes(`/definitions/${DEFINITION_ID}/removal-intent?`)
      ) {
        removalIntentReads += 1;
        return removalIntentReads === 1
          ? jsonResponse(
              removalIntent({
                sourcePresent: true,
                currentDefinitionState: "present",
                active: authority(true).active,
              }),
            )
          : jsonResponse(
              removalIntent({
                committed: true,
                observedCommands: 1,
                currentDefinitionState: "absent",
                lastObserved: {
                  auditId: "audit-remove-late",
                  action: "remove",
                  occurredAt: "2026-03-15T20:00:00+00:00",
                  baseRevisionId: REVISION,
                  published: true,
                  publishedRevisionId: "revision-removed",
                },
              }),
            );
      }
      return responder()(call);
    });
    const table = await renderConnected();
    const dialog = await openRemoval(user, table);
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    expect(await within(dialog).findByText("移除结果待核对")).toBeVisible();
    await user.click(
      within(dialog).getByRole("button", { name: "核对这次移除" }),
    );
    expect(
      await within(dialog).findByText(/本次核对还没有看到原移除记录/),
    ).toBeVisible();
    expect(
      within(dialog).queryByRole("button", { name: "确认移除" }),
    ).toBeNull();
    expect(deleteCalls).toBe(1);

    await user.click(
      within(dialog).getByRole("button", { name: "核对这次移除" }),
    );
    expect(
      await screen.findByText(/已移除「Nightly automation」/),
    ).toBeVisible();
    expect(deleteCalls).toBe(1);
  });
});
