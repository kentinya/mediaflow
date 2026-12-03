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

/**
 * Two server pages under one filter and sort, where page two's only row is the
 * definition being removed.
 *
 * It answers like the real backend: a page cursor names the exact definition it
 * was minted from, so any cursor whose boundary left the population is refused
 * with `stale_page` — not only the one page-two URL this case started on. The
 * same filters without a cursor always answer.
 */
function pagedResponder(options: {
  readonly pageBoundaryPresent: () => boolean;
  readonly pageOneItems: () => Array<Record<string, unknown>>;
  readonly pageTwoItems: () => Array<Record<string, unknown>>;
}): (call: Call) => Response | undefined {
  const base = responder();
  return (call) => {
    if (!call.url.startsWith("/api/operations/automation/task-definitions?")) {
      return base(call);
    }
    const hasCursor = new URL(call.url, "http://localhost").searchParams.has(
      "cursor",
    );
    if (!hasCursor) {
      const items = options.pageOneItems();
      return jsonResponse({
        ...list(items),
        total: items.length + 1,
        truncated: true,
        next_cursor: "page-2",
        previous_cursor: null,
      });
    }
    if (!options.pageBoundaryPresent()) {
      return jsonResponse(
        {
          error: {
            code: "stale_page",
            message:
              "the definition this page cursor was minted from is no longer in the submitted population",
          },
        },
        409,
      );
    }
    const items = options.pageTwoItems();
    return jsonResponse({
      ...list(items),
      total: items.length + 1,
      truncated: false,
      next_cursor: null,
      previous_cursor: "page-1",
    });
  };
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
    expect(screen.getByRole("link", { name: "新建自动化任务" })).toHaveFocus();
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

  it("returns to a readable page under the same filters when the removal took the page boundary", async () => {
    // P1 regression: the operator removes page two's only row, so the previous
    // cursor the page was showing is anchored on the object just removed. The
    // list must not submit that dead cursor; it reads the same filters again
    // and lands on a page the backend actually serves.
    const user = userEvent.setup();
    let removed = false;
    let deleteCalls = 0;
    const calls = recordingFetch((call) => {
      if (
        call.method === "DELETE" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}`)
      ) {
        deleteCalls += 1;
        removed = true;
        return jsonResponse(removalPublication());
      }
      return pagedResponder({
        // The page boundary is the removed row, exactly as the backend sees it.
        pageBoundaryPresent: () => !removed,
        pageOneItems: () => [fixture("fixture-0", "A Fixture 0")],
        pageTwoItems: () => (removed ? [] : [definition()]),
      })(call);
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp(
      "/operations/automation?tab=definitions&sort=name&cursor=page-2",
    );
    const table = await screen.findByRole("table", { name: "自动化任务" });
    const dialog = await openRemoval(user, within(table));
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    expect(
      await screen.findByText(
        "已移除「Nightly automation」；后续定时运行已停止，历史和审计保留。",
      ),
    ).toBeVisible();

    // The dead cursor is gone and the remaining row is really shown.
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ sort: "name" }),
    );
    expect(JSON.stringify(router.state.location.search)).not.toContain(
      "page-2",
    );
    expect(await screen.findByText("A Fixture 0")).toBeVisible();
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
    expect(deleteCalls).toBe(1);
  });

  it("moves to a readable page when the removal leaves the submitted page empty", async () => {
    // The backend can also answer the submitted cursor with an empty page (the
    // boundary row is gone and nothing follows it). An empty page under a
    // non-empty population is not "no tasks": it is a position that no longer
    // exists, so the operator is returned to a page that really has rows.
    const user = userEvent.setup();
    let removed = false;
    let deleteCalls = 0;
    const calls = recordingFetch((call) => {
      if (
        call.method === "DELETE" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}`)
      ) {
        deleteCalls += 1;
        removed = true;
        return jsonResponse(removalPublication());
      }
      return pagedResponder({
        // The cursor still decodes, but its page now holds nothing while 20
        // other definitions remain in the population.
        pageBoundaryPresent: () => true,
        pageOneItems: () => [fixture("fixture-0", "A Fixture 0")],
        pageTwoItems: () => (removed ? [] : [definition()]),
      })(call);
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp(
      "/operations/automation?tab=definitions&sort=name&cursor=page-2",
    );
    const table = await screen.findByRole("table", { name: "自动化任务" });
    const dialog = await openRemoval(user, within(table));
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    expect(
      await screen.findByText(
        "已移除「Nightly automation」；后续定时运行已停止，历史和审计保留。",
      ),
    ).toBeVisible();
    expect(
      await screen.findByRole("region", { name: "自动化任务列表" }),
    ).toBeVisible();
    expect(await screen.findByText("A Fixture 0")).toBeVisible();
    expect(JSON.stringify(router.state.location.search)).not.toContain(
      "page-2",
    );
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
    expect(deleteCalls).toBe(1);
  });

  it("offers the same filters as the recovery for a page cursor that outlived its row", async () => {
    // A stale cursor is also reachable without this tab's own removal: a reload
    // of an old URL, or another session removing the boundary row. Retrying the
    // same cursor can never succeed, so the offered recovery is the read the
    // backend named — the same filters at a page it can serve.
    const user = userEvent.setup();
    const calls = recordingFetch((call) => {
      if (
        call.url.startsWith("/api/operations/automation/task-definitions?") &&
        new URL(call.url, "http://localhost").searchParams.has("cursor")
      ) {
        return jsonResponse({ error: { code: "stale_page" } }, 409);
      }
      return pagedResponder({
        pageBoundaryPresent: () => true,
        pageOneItems: () => [fixture("fixture-0", "A Fixture 0")],
        pageTwoItems: () => [],
      })(call);
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp(
      "/operations/automation?tab=definitions&sort=name&cursor=page-2",
    );
    await user.click(
      await screen.findByRole("button", { name: "读取当前可读页" }),
    );
    expect(await screen.findByText("A Fixture 0")).toBeVisible();
    expect(JSON.stringify(router.state.location.search)).not.toContain(
      "page-2",
    );
    expect(router.state.location.search).toMatchObject({ sort: "name" });
    // The dead cursor was never retried as a refresh.
    expect(
      calls.filter(
        (call) =>
          call.url.startsWith("/api/operations/automation/task-definitions?") &&
          new URL(call.url, "http://localhost").searchParams.get("cursor") ===
            "page-2",
      ),
    ).toHaveLength(1);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("keeps the submitted page when the removed identity is re-created there", async () => {
    // P1 regression: removal succeeded but its response was lost, and another
    // session re-created the same internal ID. The proved removal belongs on a
    // page notice, and page two is still a legal page — the operator must not
    // be moved off it just because a removal happened.
    const user = userEvent.setup();
    let removed = false;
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
        removed = true;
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
      return pagedResponder({
        // The same internal ID was re-created, so page two's boundary exists
        // again and its cursor is still served.
        pageBoundaryPresent: () => true,
        pageOneItems: () => [fixture("fixture-0", "A Fixture 0")],
        pageTwoItems: () =>
          removed
            ? [fixture(DEFINITION_ID, "Nightly recreated")]
            : [definition()],
      })(call);
    });
    authStore.setToken(TOKEN);
    const submittedUrl =
      "/operations/automation?tab=definitions&sort=name&cursor=page-2";
    const { router } = renderApp(submittedUrl);
    const table = await screen.findByRole("table", { name: "自动化任务" });
    // The previous case's success toast is still in this browser's bounded
    // memory; it is not this case's outcome.
    await dismissResidualToast(user);
    const dialog = await openRemoval(user, within(table));
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    expect(await within(dialog).findByText("移除结果待核对")).toBeVisible();
    await user.click(
      within(dialog).getByRole("button", { name: "核对这次移除" }),
    );
    expect(
      await screen.findByText("本次移除已发布，当前配置又存在同一内部 ID"),
    ).toBeVisible();
    expect(document.querySelector(".mf-automation-success-toast")).toBeNull();
    // The submitted page's cursor still resolves: the page is kept, and the
    // re-created object is what this same page really shows.
    expect(router.state.location.search).toMatchObject({
      tab: "definitions",
      sort: "name",
      cursor: "page-2",
    });
    const region = await screen.findByRole("region", {
      name: "自动化任务列表",
    });
    await waitFor(() =>
      expect(within(region).getByText("Nightly recreated")).toBeVisible(),
    );
    expect(deleteCalls).toBe(1);
  });

  it("does not pull the operator back from the records tab when the removal read returns late", async () => {
    // P1 regression: the post-removal read is a bound to the page it was
    // submitted from. If the operator switches tab while it is still in
    // flight, its answer belongs to a list the operator already left; applying
    // it would throw them back to the definitions tab.
    const user = userEvent.setup();
    let removed = false;
    let deleteCalls = 0;
    let releasePageRead = (): void => {};
    const pageReadGate = new Promise<void>((resolve) => {
      releasePageRead = resolve;
    });
    const calls = recordingFetch(async (call): Promise<Response> => {
      if (
        call.method === "DELETE" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}`)
      ) {
        deleteCalls += 1;
        removed = true;
        return jsonResponse(removalPublication());
      }
      if (
        removed &&
        call.url.startsWith("/api/operations/automation/task-definitions?") &&
        new URL(call.url, "http://localhost").searchParams.has("cursor")
      ) {
        // The delayed real read of the submitted page answers only after the
        // operator has already moved on.
        await pageReadGate;
        return jsonResponse(
          {
            error: {
              code: "stale_page",
              message:
                "the definition this page cursor was minted from is no longer in the submitted population",
            },
          },
          409,
        );
      }
      if (call.url.startsWith("/api/operations/automation/records")) {
        return jsonResponse(recordsList());
      }
      return (
        pagedResponder({
          pageBoundaryPresent: () => !removed,
          pageOneItems: () => [fixture("fixture-0", "A Fixture 0")],
          pageTwoItems: () => (removed ? [] : [definition()]),
        })(call) ?? jsonResponse({ error: { code: "not_found" } }, 404)
      );
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp(
      "/operations/automation?tab=definitions&sort=name&cursor=page-2",
    );
    const table = await screen.findByRole("table", { name: "自动化任务" });
    const dialog = await openRemoval(user, within(table));
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    expect(
      await screen.findByText(
        "已移除「Nightly automation」；后续定时运行已停止，历史和审计保留。",
      ),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "执行记录" }));
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ tab: "records" }),
    );
    releasePageRead();
    // The late answer is not this view's: the operator stays on records.
    await waitFor(() => expect(deleteCalls).toBe(1));
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ tab: "records" }),
    );
    expect(
      await screen.findByRole("region", { name: "自动化执行记录" }),
    ).toBeVisible();
    expect(screen.queryByRole("table", { name: "自动化任务" })).toBeNull();
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
  });

  it("reports an expired session through the shared boundary instead of keeping the removed row", async () => {
    // P1 regression: the post-removal read can itself be rejected. A 401 is the
    // existing authority recovery, not an unhandled exception, and the stale
    // row the removal produced must not stand as the answer.
    const user = userEvent.setup();
    let removed = false;
    let deleteCalls = 0;
    recordingFetch((call) => {
      if (
        call.method === "DELETE" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}`)
      ) {
        deleteCalls += 1;
        removed = true;
        return jsonResponse(removalPublication());
      }
      if (
        removed &&
        call.url.startsWith("/api/operations/automation/task-definitions?")
      ) {
        return jsonResponse({ error: { code: "unauthorized" } }, 401);
      }
      return pagedResponder({
        pageBoundaryPresent: () => true,
        pageOneItems: () => [fixture("fixture-0", "A Fixture 0")],
        pageTwoItems: () => [definition()],
      })(call);
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation?tab=definitions&sort=name&cursor=page-2");
    const table = await screen.findByRole("table", { name: "自动化任务" });
    const dialog = await openRemoval(user, within(table));
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    // The rejected read is presented by the shared authorization boundary with
    // a real way to re-enter, and the removed row is not kept as its result.
    expect(
      await screen.findByRole("link", { name: "Sign in again" }),
    ).toBeVisible();
    expect(screen.queryByRole("table", { name: "自动化任务" })).toBeNull();
    expect(deleteCalls).toBe(1);
  });

  it("places the return focus on the rendered list control after the removal read settles", async () => {
    // P1 regression: the row button that opened the card is taken away by the
    // removal, so the card's exit returns focus to nothing. The continuing read
    // decides the page first; the operator then continues from a visible list
    // control.
    const user = userEvent.setup();
    let removed = false;
    let deleteCalls = 0;
    recordingFetch((call) => {
      if (
        call.method === "DELETE" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}`)
      ) {
        deleteCalls += 1;
        removed = true;
        return jsonResponse(removalPublication());
      }
      return pagedResponder({
        pageBoundaryPresent: () => true,
        pageOneItems: () => [fixture("fixture-0", "A Fixture 0")],
        pageTwoItems: () => (removed ? [] : [definition()]),
      })(call);
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp(
      "/operations/automation?tab=definitions&sort=name&cursor=page-2",
    );
    const table = await screen.findByRole("table", { name: "自动化任务" });
    const dialog = await openRemoval(user, within(table));
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    expect(
      await screen.findByText(
        "已移除「Nightly automation」；后续定时运行已停止，历史和审计保留。",
      ),
    ).toBeVisible();
    // The list moved to a page it can serve, and the visible control the
    // operator continues from now holds focus.
    await waitFor(() =>
      expect(JSON.stringify(router.state.location.search)).not.toContain(
        "page-2",
      ),
    );
    expect(await screen.findByText("A Fixture 0")).toBeVisible();
    // The page the operator continues on owns the return: focus lands on a
    // rendered row action, never on the filter field (whose blur would
    // rewrite the unchanged search and jump the page to the top).
    await waitFor(() =>
      expect(
        screen
          .getByRole("row", { name: /A Fixture 0/ })
          .querySelector("[data-automation-remove-entry]"),
      ).toHaveFocus(),
    );
    expect(deleteCalls).toBe(1);
  });
});
