import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";
import { renderApp } from "../../../tests/utils";

/**
 * Component/router proof for the V2 Automation journey.
 *
 * Every document mirrors the exact operator projection the real Python API
 * returns (proved by tests/test_v2_automation_operations.py). The assertions
 * prove the operator journey and its safety properties: published Active
 * identity, backend-authoritative availability, exact request methods and
 * bodies, no authority material in any request, and no executable control for
 * a state the backend does not advertise.
 */

type Json = Record<string, unknown>;

const TOKEN = "automation-token";
const ACTIVE_REVISION = "revision-active-1";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface Call {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
}

function recordingFetch(
  respond: (call: Call) => Response | Promise<Response> | undefined,
): {
  calls: Call[];
} {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: Call = {
        url: String(input),
        method: init?.method ?? "GET",
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as unknown)
            : null,
      };
      calls.push(call);
      const response = respond(call);
      if (response !== undefined) {
        return response;
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    }),
  );
  return { calls };
}

afterEach(() => {
  cleanup();
  authStore.clearToken();
  authStore.clearIntendedPath();
  vi.unstubAllGlobals();
});

function action(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    available: true,
    reason: null,
    method: "POST",
    path: "/api/automation/task-definitions/auto-task/grant",
    requiresConfirmation: false,
    sideEffects: "none",
    durableOutcome: "a persistent scoped unattended execution grant is stored",
    nextAction: "review the grant eligibility and explicitly confirm",
    ...overrides,
  };
}

function definitionDocument(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const id = typeof overrides.id === "string" ? overrides.id : "auto-task";
  return {
    id,
    name: "Nightly automation",
    definitionState: "active",
    enabled: true,
    resourceLibraryId: "source",
    mode: "automatic-organization",
    itemLimit: 12,
    sourceScope: null,
    intervalSeconds: 3600,
    occurrenceState: {
      enabled: true,
      nextRunAt: "2026-01-01T08:00:00+00:00",
      lastOccurrenceAt: null,
      lastJobId: null,
      lastTaskId: null,
      lastOutcome: null,
      lastReason: null,
      nextAction: "wait for the next due occurrence",
      lastFailureCategory: null,
      outcomeSummary: null,
    },
    unattendedExecutionGrant: {
      status: "none",
      active: false,
      grantId: null,
      definitionId: "auto-task",
      definitionChangedSinceGrant: false,
      nextAction: "review the exact definition bounds and explicitly grant",
    },
    activeConfiguration: {
      revisionId: ACTIVE_REVISION,
      version: 3,
      revisionSequence: 2,
      status: "active",
    },
    executionReadiness: {
      state: "enabled",
      explanation:
        "The saved schedule is enabled; runtime checks remain required.",
      nextAction: "Review the saved scope and limits.",
    },
    grantEligibility: {
      eligible: true,
      status: "eligible",
      previewId: "preview-1",
      previewStatus: "previewed",
      current: true,
      zeroMutation: true,
      effectiveItemLimit: 12,
      maxItemsPerRun: 12,
      currentPermission: {
        principalId: "admin",
        status: "valid",
        allowed: true,
      },
      explanation:
        "the exact current Preview and permission satisfy the bounds",
      durableState: "no grant or media mutation has been created",
      retrySafe: true,
      nextAction: "review the exact bounds and explicitly confirm the grant",
      error: null,
    },
    actions: {
      detail: action({
        available: true,
        method: "GET",
        path: `/api/operations/automation/task-definitions/${id}`,
        requiresConfirmation: false,
        durableOutcome: null,
        nextAction: "inspect the durable definition state",
      }),
      occurrences: action({
        available: true,
        method: "GET",
        path: `/api/operations/automation/task-definitions/${id}/occurrences`,
        requiresConfirmation: false,
        durableOutcome: null,
        nextAction: "inspect the bounded occurrence history",
      }),
      runOnce: action({
        path: `/api/operations/automation/task-definitions/${id}/run-once`,
        requiresConfirmation: false,
        durableOutcome:
          "a durable bounded discovery of the definition scope is admitted",
        nextAction: "start Run once and review the exact plan summary",
      }),
      grantState: action({
        available: true,
        method: "GET",
        path: `/api/automation/task-definitions/${id}/grant-state`,
        durableOutcome: null,
        nextAction: "read the current grant state",
      }),
      grant: action({ requiresConfirmation: true }),
      revoke: action({
        path: `/api/automation/task-definitions/${id}/revoke`,
        durableOutcome: "the grant is revoked",
        nextAction: "revoke the grant when its bounds are no longer wanted",
      }),
      copy: action({
        available: true,
        method: "POST",
        path: `/api/automation/task-definitions/${id}/copy`,
        requiresConfirmation: false,
        durableOutcome:
          "the copied definition is validated and published as the new Active",
        nextAction: "open the copied definition, then apply any wanted change",
      }),
    },
    ...overrides,
  };
}

/**
 * The full-population metric cards exactly as the backend publishes them.
 *
 * The backend counts the whole authorized admitted-run population, so the
 * values are independent of the page the table happens to show.
 */
function metricsDocument(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    available: true,
    scope: "full_authorized_population",
    basis:
      "each original admitted run counted once by its durable admission " +
      "timestamp in the configured system timezone",
    timezone: "Asia/Shanghai",
    cronTimezoneNote:
      "Cron definition timezones stay separate from this system calendar",
    evaluatedAt: "2026-03-01T04:00:00+08:00",
    monthToDateAdmitted: 4,
    previousPeriodAdmitted: 0,
    comparisonAvailable: false,
    comparisonUnavailableReason: "no_comparable_previous_period",
    monthToDateTerminal: 3,
    monthToDateActive: 1,
    monthToDateUnavailable: 0,
    monthToDateNoWork: 1,
    monthToDateFailed: 1,
    monthToDateCancelled: 0,
    monthToDateUncertain: 0,
    inventory: inventoryCountsDocument(),
    denominatorStatement:
      "completed plus failed Task flow results in the current local month (3)",
    successRate: 2 / 3,
    completedCount: 2,
    evaluatedCount: 3,
    noWorkStatement:
      "skipped files are not organized files and a reached item bound does " +
      "not prove scope exhaustion",
    nextAction: null,
    windows: {
      current: {
        start: "2026-02-28T16:00:00+00:00",
        end: "2026-03-01T04:00:00+00:00",
        startLocal: "2026-03-01T00:00:00+08:00",
        endLocal: "2026-03-01T12:00:00+08:00",
        nextPeriodStartLocal: "2026-04-01T00:00:00+08:00",
      },
      previous: {
        start: "2026-01-31T16:00:00+00:00",
        end: "2026-02-28T16:00:00+00:00",
        startLocal: "2026-02-01T00:00:00+08:00",
        endLocal: "2026-03-01T00:00:00+08:00",
      },
    },
    ...overrides,
  };
}

/** The exact submitted inventory read basis the backend echoes back. */
function inventoryQueryDocument(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    q: null,
    enabled: null,
    library: null,
    sort: "name",
    direction: "asc",
    limit: 20,
    scope: "full_authorized_population",
    ...overrides,
  };
}

function inventoryCountsDocument(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    published: 1,
    enabled: 1,
    total: 1,
    basis: "exact_current_active",
    scope: "full_authorized_population",
    ...overrides,
  };
}

function listDocument(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    activeConfiguration: {
      revisionId: ACTIVE_REVISION,
      version: 3,
      revisionSequence: 2,
      status: "active",
    },
    items: [definitionDocument()],
    total: 1,
    truncated: false,
    metrics: metricsDocument(),
    inventoryCounts: inventoryCountsDocument(),
    latestAdmittedRuns: {},
    query: inventoryQueryDocument(),
    itemsTruncatedByCap: false,
    next_cursor: null,
    previous_cursor: null,
    resourceLibraryOptions: [{ id: "source", name: "Source", enabled: true }],
    actions: {
      create: action({
        method: "POST",
        path: "/api/automation/task-definitions",
        requiresConfirmation: false,
        durableOutcome:
          "the bounded definition is validated and published as the new Active",
        nextAction: "apply the definition; it becomes effective immediately",
      }),
    },
    ...overrides,
  };
}

/** One bounded definition occurrence history read. */
function occurrencesDocument(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    definitionId: "auto-task",
    activeConfiguration: {
      revisionId: ACTIVE_REVISION,
      version: 3,
      revisionSequence: 2,
      status: "active",
    },
    items: [],
    limit: 20,
    truncated: false,
    next_cursor: null,
    previous_cursor: null,
    ...overrides,
  };
}

/** One empty but valid execution records page. */
function recordsDocument(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    items: [],
    limit: 20,
    definition: "auto-task",
    trigger: null,
    status: null,
    outcome: null,
    from: null,
    to: null,
    total: 0,
    truncated: false,
    population:
      "admitted Automation runs deduplicated by explicit task linkage",
    historyBasis:
      "definition/name/scope/version from the durable admission, never backfilled from the current Active configuration",
    next_cursor: null,
    previous_cursor: null,
    ...overrides,
  };
}

describe("V2 Automation journey", () => {
  it("renders the Active identity, definition state and gated create entry", async () => {
    recordingFetch((call) => {
      if (
        call.url ===
        "/api/operations/automation/task-definitions?sort=published&limit=20"
      ) {
        return jsonResponse(listDocument());
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation");

    await screen.findByRole("heading", { name: "自动化" });
    const main = screen.getByRole("main");
    expect(within(main).getAllByText("自动化", { exact: true })).toHaveLength(
      1,
    );
    expect(main.querySelector(".mf-page-context")).toBeNull();
    expect(
      within(main).queryByText(/统计范围：|统计时区：|skipped files/),
    ).toBeNull();
    // The reference-style table publishes the definition's real schedule and
    // its truthful "no result yet" state.
    expect(await screen.findByText(/Nightly automation/)).toBeVisible();
    expect(screen.getByText(/每隔 3600 秒/)).toBeVisible();
    expect(screen.getByText(/尚无执行/)).toBeVisible();
    // The full-population cards come from the backend metrics document, not
    // from the rendered page rows.
    expect(await screen.findByText("自动化任务数")).toBeVisible();
    expect(screen.getByText("本月执行次数")).toBeVisible();
    expect(screen.getByText("成功率")).toBeVisible();
    expect(screen.getByText(/评估 3 次 · 已结束 3 次/)).toBeVisible();
    expect(screen.getByText("较上月")).toBeVisible();
    // No comparable previous period is published as the documented marker,
    // never as a fabricated zero.
    expect(screen.getAllByText("暂无可比数据").length).toBeGreaterThan(0);
    // The backend advertises creation for this principal.
    expect(screen.getByRole("link", { name: "新建自动化任务" })).toBeVisible();
    // The two sibling tabs are real navigation; runtime settings live in the
    // existing System Settings page instead of a third Automation tab.
    expect(screen.getByRole("button", { name: "任务列表" })).toBeVisible();
    expect(screen.getByRole("button", { name: "执行记录" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "全局设置" }),
    ).not.toBeInTheDocument();
  });

  it("guides an uninitialized deployment to System Settings", async () => {
    recordingFetch((call) => {
      if (
        call.url ===
        "/api/operations/automation/task-definitions?sort=published&limit=20"
      ) {
        return jsonResponse(
          listDocument({
            activeConfiguration: null,
            items: [],
            total: 0,
            truncated: false,
            actions: {
              create: action({
                available: false,
                reason:
                  "no Active configuration exists; initialize configuration in System Settings first",
                method: "POST",
                path: "/api/automation/task-definitions",
              }),
            },
          }),
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation");

    await screen.findByRole("heading", { name: "自动化" });
    expect(await screen.findByText(/尚未初始化配置/)).toBeVisible();
    expect(screen.getByRole("link", { name: "系统设置" })).toHaveAttribute(
      "href",
      "/configuration",
    );
    expect(
      screen.queryByRole("link", { name: "新建自动化任务" }),
    ).not.toBeInTheDocument();
  });

  it("renders an explicit unavailable card value instead of a fabricated zero", async () => {
    recordingFetch((call) => {
      if (
        call.url ===
        "/api/operations/automation/task-definitions?sort=published&limit=20"
      ) {
        return jsonResponse(
          listDocument({
            metrics: metricsDocument({
              available: false,
              monthToDateAdmitted: null,
              monthToDateTerminal: null,
              successRate: null,
              nextAction: "inspect the runtime database, then refresh",
            }),
          }),
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation");

    await screen.findByRole("heading", { name: "自动化" });
    await waitFor(() =>
      expect(screen.getAllByText("暂无统计").length).toBeGreaterThan(0),
    );
    expect(
      screen.getByText(/指标暂不可用：inspect the runtime database/),
    ).toBeVisible();
  });

  it("appends the server batch when the list end enters view", async () => {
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
    recordingFetch((call) => {
      // The page read carries the submitted limit, so the next request is the
      // one the backend minted its cursor for.
      if (
        call.url ===
        "/api/operations/automation/task-definitions?sort=published&limit=20"
      ) {
        return jsonResponse(
          listDocument({
            items: [
              definitionDocument(),
              definitionDocument({
                id: "second-task",
                name: "Second automation",
              }),
            ],
            total: 3,
            truncated: true,
            next_cursor: "page-2",
          }),
        );
      }
      if (
        call.url ===
        "/api/operations/automation/task-definitions?sort=published&limit=20&cursor=page-2"
      ) {
        return jsonResponse(
          listDocument({
            items: [
              definitionDocument({
                id: "third-task",
                name: "Third automation",
              }),
            ],
            total: 3,
            truncated: false,
            previous_cursor: "page-1",
          }),
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation");

    await screen.findByRole("heading", { name: "自动化" });
    await screen.findByText("Second automation");
    expect(screen.queryByText(/共 3 个自动化任务/)).toBeNull();
    expect(screen.queryByRole("button", { name: "下一页" })).toBeNull();
    expect(screen.getByText("Nightly automation")).toBeVisible();
    expect(screen.queryByText("Third automation")).toBeNull();
    await waitFor(() => expect(intersect).toBeDefined());
    intersect?.(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
    await screen.findByText("Third automation");
    expect(screen.getByText("Nightly automation")).toBeVisible();
  });

  it("renders no create entry when the backend withholds the action", async () => {
    const page = listDocument();
    (page["actions"] as Json)["create"] = action({
      available: false,
      method: "POST",
      path: "/api/automation/task-definitions",
      requiresConfirmation: false,
      reason:
        "the connected API principal cannot create Automation Task Definitions",
      durableOutcome:
        "the bounded definition is validated and published as the new Active",
      nextAction: "apply the definition; it becomes effective immediately",
    });
    recordingFetch((call) => {
      if (
        call.url ===
        "/api/operations/automation/task-definitions?sort=published&limit=20"
      ) {
        return jsonResponse(page);
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation");

    await screen.findByRole("heading", { name: "自动化" });
    await screen.findByText("自动化任务数");
    expect(screen.queryByRole("link", { name: "新建自动化任务" })).toBeNull();
  });

  it("renders the definition name as plain text and keeps the supported row actions", async () => {
    recordingFetch((call) => {
      if (
        call.url ===
        "/api/operations/automation/task-definitions?sort=published&limit=20"
      ) {
        return jsonResponse(listDocument());
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation");

    const row = await screen.findByRole("row", {
      name: /Nightly automation/,
    });
    expect(within(row).getByText("Nightly automation")).toBeVisible();
    expect(
      within(row).queryByRole("button", { name: "Nightly automation" }),
    ).toBeNull();
    expect(within(row).queryByRole("button", { name: "打开" })).toBeNull();
    expect(within(row).getByRole("button", { name: "编辑" })).toBeVisible();
    expect(within(row).getByRole("button", { name: "运行一次" })).toBeVisible();
  });

  it.each([
    "/operations/automation/definition/auto-task?returnTab=definitions",
    "/operations/automation/editor/auto-task?returnTab=definitions",
  ])(
    "answers the retired Automation address %s with the ordinary not-found page",
    async (path) => {
      const { calls } = recordingFetch(() => undefined);
      authStore.setToken(TOKEN);
      renderApp(path);

      expect(
        await screen.findByRole("heading", { name: "Route not found" }),
      ).toBeVisible();
      expect(
        screen.queryByRole("heading", { name: /Automation definition/ }),
      ).toBeNull();
      expect(screen.queryByText("Back to the definition")).toBeNull();
      expect(calls).toEqual([]);
    },
  );

  it("returns from occurrence history to the definition-filtered execution records", async () => {
    const user = userEvent.setup();
    const { calls } = recordingFetch((call) => {
      if (
        call.url ===
        "/api/operations/automation/task-definitions/auto-task/occurrences?limit=20"
      ) {
        return jsonResponse(occurrencesDocument());
      }
      if (call.url.startsWith("/api/operations/automation/records?")) {
        return jsonResponse(recordsDocument());
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp(
      "/operations/automation/occurrences/auto-task",
    );

    await screen.findByRole("heading", { name: "Automation occurrences" });
    await user.click(
      screen.getByRole("link", { name: "Back to execution records" }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/operations/automation"),
    );
    expect(router.state.location.search).toMatchObject({
      tab: "records",
      rdefinition: "auto-task",
    });
    await screen.findByRole("region", { name: "自动化执行记录" });
    expect(
      calls.some(
        (call) =>
          call.method === "GET" &&
          call.url.startsWith("/api/operations/automation/records?") &&
          call.url.includes("definition=auto-task"),
      ),
    ).toBe(true);
  });

  it("returns from a failed occurrence read to the same legal records route", async () => {
    const user = userEvent.setup();
    recordingFetch((call) => {
      if (
        call.url ===
        "/api/operations/automation/task-definitions/auto-task/occurrences?limit=20"
      ) {
        return jsonResponse({ error: { code: "unavailable" } }, 503);
      }
      if (call.url.startsWith("/api/operations/automation/records?")) {
        return jsonResponse(recordsDocument());
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp(
      "/operations/automation/occurrences/auto-task",
    );

    await screen.findByRole("heading", { name: "Operations unavailable" });
    await user.click(
      screen.getByRole("link", { name: "Back to execution records" }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/operations/automation"),
    );
    expect(router.state.location.search).toMatchObject({
      tab: "records",
      rdefinition: "auto-task",
    });
  });

  it("answers the retired Automation create address with the ordinary not-found page", async () => {
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "automation-operator" });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation/new");

    expect(
      await screen.findByRole("heading", { name: "Route not found" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "新建自动化任务" }),
    ).toBeNull();
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });

  it("PATCH-20261107-1 removes the standing refresh entry without skipping the create reads", async () => {
    const user = userEvent.setup();
    const formAuthority = {
      active: {
        revisionId: ACTIVE_REVISION,
        version: 3,
        revisionSequence: 2,
        status: "active",
        digest: "a".repeat(64),
      },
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
        intervalSeconds: {
          minimum: 0,
          exclusiveMinimum: true,
          maximum: 31536000,
        },
      },
      actions: {
        create: true,
        edit: true,
        copy: true,
        toggle: true,
        remove: true,
      },
    };
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "automation-operator" });
      }
      if (
        call.url ===
          "/api/operations/automation/task-definitions?sort=published&limit=20" &&
        call.method === "GET"
      ) {
        return jsonResponse(listDocument());
      }
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(formAuthority);
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation");

    await screen.findByRole("heading", { name: "自动化" });
    await screen.findByText(/Nightly automation/);
    const main = screen.getByRole("main");
    // The standing header refresh entry is gone from the workspace.
    expect(
      within(main).queryByRole("button", { name: /^(刷新|刷新中…)$/ }),
    ).toBeNull();

    await user.click(screen.getByRole("link", { name: "新建自动化任务" }));
    await screen.findByRole("heading", { name: "新建自动化任务" });
    // Opening the create card cannot add, disable or relabel a refresh entry
    // that no longer exists.
    expect(
      screen.queryByRole("button", { name: /^(刷新|刷新中…)$/ }),
    ).toBeNull();
    // The necessary list and authority reads still happened.
    expect(
      calls.some(
        (call) =>
          call.method === "GET" &&
          call.url ===
            "/api/operations/automation/task-definitions?sort=published&limit=20",
      ),
    ).toBe(true);
    expect(
      calls.some(
        (call) =>
          call.method === "GET" &&
          call.url === "/api/operations/automation/definitions",
      ),
    ).toBe(true);
    // Opening and rendering the card submits no business command.
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });

  it("creates from an old filtered link and reads back the unfiltered list once", async () => {
    const user = userEvent.setup();
    const createdId = "automation-created-unfiltered";
    const created = definitionDocument({
      id: createdId,
      name: "Unfiltered create",
      enabled: false,
    });
    const formAuthority = {
      active: {
        revisionId: ACTIVE_REVISION,
        version: 3,
        revisionSequence: 2,
        status: "active",
        digest: "a".repeat(64),
      },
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
        intervalSeconds: {
          minimum: 0,
          exclusiveMinimum: true,
          maximum: 31536000,
        },
      },
      actions: {
        create: true,
        edit: true,
        copy: true,
        toggle: true,
        remove: true,
      },
    };
    let createdPublished = false;
    let listReads = 0;
    let creates = 0;
    recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "automation-operator" });
      }
      if (call.url.startsWith("/api/operations/automation/task-definitions?")) {
        listReads += 1;
        expect(call.url).toBe(
          "/api/operations/automation/task-definitions?sort=published&limit=20",
        );
        return jsonResponse(
          createdPublished
            ? listDocument({ items: [definitionDocument(), created], total: 2 })
            : listDocument(),
        );
      }
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(formAuthority);
      }
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "POST"
      ) {
        creates += 1;
        createdPublished = true;
        return jsonResponse({
          action: "create",
          definition: created,
          removed: null,
          active: {
            revisionId: "revision-active-2",
            version: 4,
            revisionSequence: 3,
            status: "active",
            digest: "b".repeat(64),
          },
          sideEffects: "configuration_only",
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp(
      "/operations/automation?q=no-match&sort=latest&cursor=old-page",
    );

    await screen.findByRole("heading", { name: "自动化" });
    await screen.findByText(/Nightly automation/);
    const table = screen.getByRole("table", { name: "自动化任务" });
    await user.click(screen.getByRole("link", { name: "新建自动化任务" }));
    await screen.findByRole("heading", { name: "新建自动化任务" });
    await user.type(screen.getByLabelText(/任务名称/), "Unfiltered create");
    await user.selectOptions(screen.getByLabelText(/资源库/), "source");
    const readsBefore = listReads;
    await user.click(screen.getByRole("button", { name: "创建任务" }));

    // The real read-back, not the retired query or a fabricated row, supplies the new row.
    await waitFor(() => expect(createdPublished).toBe(true));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/operations/automation"),
    );
    await waitFor(() => {
      const toast = document.querySelector<HTMLElement>(
        ".mf-automation-success-toast",
      );
      expect(toast?.textContent).toContain("已创建「Unfiltered create」");
      expect(toast?.textContent).not.toContain("本页未显示");
    });
    expect(
      await screen.findByText("Unfiltered create", { exact: true }),
    ).toBeVisible();
    expect(screen.getByRole("table", { name: "自动化任务" })).toBe(table);
    expect(creates).toBe(1);
    expect(listReads - readsBefore).toBe(1);
    // Retired conditions and their incompatible cursor are not carried to the card or back.
    expect(router.state.location.search).toEqual({});
  });
});
