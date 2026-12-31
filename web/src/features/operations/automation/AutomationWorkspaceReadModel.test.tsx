/** Automation workspace metrics, compact rows and scroll/read recovery. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import prestartRecords from "../../../../tests/fixtures/automation-records-prestart.json";
import { authStore } from "../../../shared/api/auth-store";
import { renderApp } from "../../../../tests/utils";

type Json = Record<string, unknown>;

const TOKEN = "automation-workspace-token";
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
}

function recordingFetch(
  respond: (call: Call) => Response | Promise<Response | undefined> | undefined,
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
      };
      calls.push(call);
      const response = await respond(call);
      if (response !== undefined) {
        return response;
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    }),
  );
  return { calls };
}

function stubIntersectionObserver(): {
  readonly current: () => IntersectionObserverCallback | undefined;
  readonly intersect: () => void;
} {
  let callback: IntersectionObserverCallback | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(next: IntersectionObserverCallback) {
        callback = next;
      }
      observe() {}
      disconnect() {}
    },
  );
  return {
    current: () => callback,
    intersect: () => {
      callback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    },
  };
}

afterEach(() => {
  cleanup();
  authStore.clearToken();
  authStore.clearIntendedPath();
  vi.unstubAllGlobals();
});

function action(overrides: Json = {}): Json {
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

function definitionDocument(overrides: Json = {}): Json {
  return {
    id: "auto-task",
    name: "Nightly automation",
    enabled: true,
    resourceLibraryId: "source",
    mode: "automatic-organization",
    intervalSeconds: 3600,
    itemLimit: 12,
    sourceScope: "电影",
    definitionState: "active",
    occurrenceState: {
      enabled: true,
      nextRunAt: "2026-03-16T00:00:00+08:00",
      lastOccurrenceAt: null,
      lastJobId: null,
      lastOutcome: null,
      lastReason: null,
      nextAction: null,
      lastTaskId: null,
      lastFailureCategory: null,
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
    actions: {
      detail: action({
        method: "GET",
        path: "/api/operations/automation/task-definitions/auto-task",
      }),
      occurrences: action({
        method: "GET",
        path: "/api/operations/automation/task-definitions/auto-task/occurrences",
      }),
      runOnce: action({
        method: "POST",
        path: "/api/operations/automation/task-definitions/auto-task/run-once",
      }),
      grantState: action({
        method: "GET",
        path: "/api/automation/task-definitions/auto-task/grant-state",
      }),
      grant: action({
        path: "/api/automation/task-definitions/auto-task/grant",
        requiresConfirmation: true,
      }),
      revoke: action({
        path: "/api/automation/task-definitions/auto-task/revoke",
      }),
      copy: action({
        method: "POST",
        path: "/api/automation/task-definitions/auto-task/copy",
      }),
    },
    ...overrides,
  };
}

function metricsDocument(overrides: Json = {}): Json {
  return {
    available: true,
    scope: "full_authorized_population",
    basis:
      "each original admitted run counted once by its durable admission " +
      "timestamp in the configured system timezone",
    timezone: "Asia/Shanghai",
    cronTimezoneNote:
      "Cron definition timezones stay separate from this system calendar",
    evaluatedAt: "2026-03-15T20:00:00+08:00",
    monthToDateAdmitted: 9,
    previousPeriodAdmitted: 4,
    comparisonAvailable: true,
    comparisonUnavailableReason: null,
    monthToDateTerminal: 4,
    monthToDateActive: 3,
    monthToDateUnavailable: 0,
    monthToDateNoWork: 2,
    monthToDateFailed: 1,
    monthToDateCancelled: 0,
    monthToDateUncertain: 1,
    denominatorStatement:
      "completed plus failed Task flow results in the current local month (4)",
    successRate: 0.75,
    completedCount: 3,
    evaluatedCount: 4,
    noWorkStatement:
      "skipped files are not organized files, a completed queue or " +
      "preparation row is not organizing success",
    nextAction: null,
    windows: {
      current: {
        start: "2026-02-28T16:00:00+00:00",
        end: "2026-03-15T12:00:00+00:00",
        startLocal: "2026-03-01T00:00:00+08:00",
        endLocal: "2026-03-15T20:00:00+08:00",
        nextPeriodStartLocal: "2026-04-01T00:00:00+08:00",
      },
      previous: {
        start: "2026-01-31T16:00:00+00:00",
        end: "2026-02-15T12:00:00+00:00",
        startLocal: "2026-02-01T00:00:00+08:00",
        endLocal: "2026-02-15T20:00:00+08:00",
      },
    },
    inventory: inventoryCountsDocument(),
    ...overrides,
  };
}

function inventoryCountsDocument(overrides: Json = {}): Json {
  return {
    published: 27,
    enabled: 11,
    total: 27,
    basis: "exact_current_active",
    scope: "full_authorized_population",
    ...overrides,
  };
}

function listDocument(overrides: Json = {}): Json {
  return {
    activeConfiguration: {
      revisionId: ACTIVE_REVISION,
      version: 3,
      revisionSequence: 2,
      status: "active",
    },
    items: [definitionDocument()],
    total: 30,
    truncated: true,
    metrics: metricsDocument(),
    inventoryCounts: inventoryCountsDocument(),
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
    ...overrides,
  };
}

function recordDocument(overrides: Json = {}): Json {
  return {
    recordId: "run-1",
    definitionId: "auto-task",
    definitionName: "Nightly automation",
    trigger: "scheduled",
    executionStartedAt: "2026-03-15T09:00:07+00:00",
    executionFinishedAt: "2026-03-15T09:04:00+00:00",
    totalItems: 4,
    recordOutcome: { status: "failed", noWork: false, successItems: 1 },
    ...overrides,
  };
}

function recordsDocument(overrides: Json = {}): Json {
  return {
    items: [recordDocument()],
    limit: 20,
    definition: null,
    trigger: null,
    status: null,
    from: null,
    to: null,
    total: 1,
    statusCounts: { failed: 1 },
    truncated: false,
    population:
      "admitted Automation runs deduplicated by explicit task linkage",
    historyBasis:
      "definition identity from the durable admission, never " +
      "backfilled from the current Active configuration",
    sideEffects: "none",
    previous_cursor: null,
    next_cursor: null,
    ...overrides,
  };
}

const LIST_URL = "/api/operations/automation/task-definitions?sort=id&limit=20";

// Every fixture below is proven to satisfy the real normalizers: a malformed
// document must fail closed in the client, so the journeys assert behaviour and
// not a lenient parser.
const normalizable = () => ({
  definitions: () => normalizeAutomationDefinitionsPage(listDocument()),
  records: () => normalizeAutomationRecordsPage(recordsDocument()),
});

import {
  normalizeAutomationDefinitionsPage,
  normalizeAutomationRecordsPage,
} from "../../../entities/operations/automation";

describe("V2 Automation workspace read model", () => {
  it("normalizes the fixtures through the production normalizers", () => {
    expect(normalizable().definitions).not.toThrow();
    expect(normalizable().records).not.toThrow();
  });

  it("keeps the four cards on full-population aggregates with an old filtered link", async () => {
    const { calls } = recordingFetch((call) => {
      if (call.url === LIST_URL) {
        return jsonResponse(listDocument());
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(
      "/operations/automation?q=no-such-definition&enabled=false&library=old&sort=latest&cursor=old-page&dir=previous",
    );

    await screen.findByRole("heading", { name: "自动化" });
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    // The published count is the backend's published population (27), not the
    // one row on this page.
    expect(await screen.findByText("27")).toBeVisible();
    expect(screen.getByText(/已启用 11$/)).toBeVisible();
    // The rate explanation names its own completed-plus-failed denominator,
    // separately from the all-ended count that also includes cancellation.
    expect(screen.getByText(/评估 4 次 · 已结束 4 次/)).toBeVisible();
    expect(screen.getByText("75%")).toBeVisible();
    expect(screen.queryByRole("columnheader", { name: "最近结果" })).toBeNull();

    expect(screen.getByText("Nightly automation")).toBeVisible();
    expect(
      calls
        .filter((call) =>
          call.url.startsWith("/api/operations/automation/task-definitions?"),
        )
        .map((call) => call.url),
    ).toEqual([LIST_URL]);
  });

  it("does not send a cursor from an old enablement-only link", async () => {
    const { calls } = recordingFetch((call) =>
      call.url === LIST_URL ? jsonResponse(listDocument()) : undefined,
    );
    authStore.setToken(TOKEN);
    renderApp("/operations/automation?enabled=true&cursor=old-page");

    expect(await screen.findByText("Nightly automation")).toBeVisible();
    expect(
      calls
        .filter((call) =>
          call.url.startsWith("/api/operations/automation/task-definitions?"),
        )
        .map((call) => call.url),
    ).toEqual([LIST_URL]);
  });

  it("keeps the state column to one word and a disabled plan without a next run", async () => {
    const page = listDocument({
      items: [
        definitionDocument({
          enabled: false,
          occurrenceState: {
            enabled: false,
            nextRunAt: "2026-03-16T00:00:00+08:00",
            lastOccurrenceAt: null,
            lastJobId: null,
            lastOutcome: "disabled",
            lastReason: "Automation Task Definition is disabled",
            nextAction:
              "enable the definition in a new validated Active revision",
            lastTaskId: null,
            lastFailureCategory: null,
          },
        }),
      ],
    });
    recordingFetch((call) =>
      call.url === LIST_URL ? jsonResponse(page) : undefined,
    );
    authStore.setToken(TOKEN);
    renderApp("/operations/automation");

    await screen.findByRole("heading", { name: "自动化" });
    const row = (await screen.findByText("Nightly automation")).closest("tr")!;
    // The state cell carries only the word: the long explanation that used to
    // stack under it squeezed the name, library, schedule and action columns.
    const stateCell = within(row).getAllByRole("cell")[1];
    expect(stateCell.textContent).toBe("停用");
    expect(
      within(row).queryByText(
        "计划已停用，不会产生新的定时执行；重新启用后只受理新的执行",
      ),
    ).toBeNull();
    expect(within(row).getByText("—")).toBeVisible();
  });

  it("renders exactly five read-only execution-record columns", async () => {
    recordingFetch((call) => {
      if (call.url === LIST_URL) {
        return jsonResponse(listDocument());
      }
      if (call.url.startsWith("/api/operations/automation/records")) {
        return jsonResponse(recordsDocument());
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation?tab=records");

    const region = await screen.findByRole("region", {
      name: "自动化执行记录",
    });
    const summaryRow = within(region).getByRole("row", {
      name: /Nightly automation/,
    });
    expect(
      within(region)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["定义", "结果", "开始（本地时间）", "结束（本地时间）", "条目"]);
    expect(within(summaryRow).getByText("失败")).toBeVisible();
    expect(within(summaryRow).getByText("1/4")).toBeVisible();
    expect(
      Array.from(summaryRow.querySelectorAll("time"), (time) => time.dateTime),
    ).toEqual(["2026-03-15T09:00:07+00:00", "2026-03-15T09:04:00+00:00"]);
    await userEvent.setup().click(summaryRow);
    expect(within(region).getAllByRole("row", { hidden: true })).toHaveLength(
      2,
    );
    expect(within(region).queryByRole("button", { hidden: true })).toBeNull();
    expect(within(region).queryByRole("link", { hidden: true })).toBeNull();
    expect(
      within(region).queryByText(/失败原因|下一步|执行结果和时间/),
    ).toBeNull();
  });

  it("renders a captured real pre-start failure beside a no-work completion", async () => {
    // Captured from real Scheduler/Worker runs, with stable IDs and times.
    const { calls } = recordingFetch((call) => {
      if (call.url === LIST_URL) {
        return jsonResponse(listDocument());
      }
      if (call.url.startsWith("/api/operations/automation/records")) {
        return jsonResponse(prestartRecords);
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation?tab=records");

    const region = await screen.findByRole("region", {
      name: "自动化执行记录",
    });
    await within(region).findByRole("table", { name: "自动化执行记录" });
    expect(
      region.querySelectorAll("[data-automation-record-row]"),
    ).toHaveLength(2);

    const failedRow = within(region)
      .getAllByRole("row")
      .filter((row) => row.textContent?.includes("失败"));
    expect(failedRow).toHaveLength(1);
    expect(within(failedRow[0]).getByText("失败")).toBeVisible();
    expect(
      within(failedRow[0]).queryByRole("button", { hidden: true }),
    ).toBeNull();

    // A real completed no-work run is rendered beside the failure instead of
    // being hidden by the strict-read failure.
    const healthyRow = within(region)
      .getAllByRole("row")
      .filter((row) => row.textContent?.includes("无工作完成"));
    expect(healthyRow).toHaveLength(1);
    // Slice 48 RO-4: the record badge reads the flow status — "已完成".
    expect(within(healthyRow[0]).getByText("已完成")).toBeVisible();
    expect(within(healthyRow[0]).getByText(/无工作完成/)).toBeVisible();

    // Reading this list creates no execution or mutation requests.
    for (const call of calls.filter((call) =>
      call.url.startsWith("/api/operations/automation/records"),
    )) {
      expect(call.method).toBe("GET");
    }
    expect(
      within(region).queryByRole("button", {
        name: /运行一次|重新分析|暂停|继续|取消|重试/,
      }),
    ).toBeNull();
  });

  it("appends record batches on scroll, deduplicates by recordId and preserves the URL", async () => {
    const observer = stubIntersectionObserver();
    const { calls } = recordingFetch((call) => {
      if (call.url.startsWith("/api/operations/automation/records")) {
        if (call.url.includes("cursor=page-2")) {
          return jsonResponse(
            recordsDocument({
              items: [recordDocument({ recordId: "run-2" }), recordDocument()],
              total: 3,
              truncated: false,
              previous_cursor: "page-1",
              next_cursor: null,
            }),
          );
        }
        return jsonResponse(
          recordsDocument({
            items: [recordDocument()],
            total: 3,
            truncated: true,
            next_cursor: "page-2",
          }),
        );
      }
      if (call.url === LIST_URL) {
        return jsonResponse(listDocument());
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp("/operations/automation?tab=records");

    const region = await screen.findByRole("region", {
      name: "自动化执行记录",
    });
    expect(router.state.location.searchStr).toContain("tab=records");
    expect(router.state.location.searchStr).not.toContain("cursor");
    await waitFor(() => expect(observer.current()).toBeDefined());
    observer.intersect();

    await waitFor(() =>
      expect(
        region.querySelectorAll("tbody tr[data-automation-record-row]"),
      ).toHaveLength(2),
    );
    expect(within(region).queryByRole("button", { name: "上一页" })).toBeNull();
    expect(within(region).queryByRole("button", { name: "下一页" })).toBeNull();
    expect(
      region.querySelectorAll("[data-automation-record-row='run-1']"),
    ).toHaveLength(1);
    expect(
      region.querySelector("[data-automation-record-row='run-2']"),
    ).toBeVisible();
    expect(router.state.location.searchStr).not.toContain("cursor");
    const recordReads = calls.filter((call) =>
      call.url.startsWith("/api/operations/automation/records"),
    );
    expect(recordReads.map((call) => call.url)).toEqual([
      "/api/operations/automation/records?direction=next&limit=20",
      "/api/operations/automation/records?direction=next&limit=20&cursor=page-2",
    ]);
  });

  it("retries only the failed continuation batch from the tail entry", async () => {
    const observer = stubIntersectionObserver();
    let secondAttempts = 0;
    recordingFetch((call) => {
      if (call.url.startsWith("/api/operations/automation/records")) {
        if (call.url.includes("cursor=page-2")) {
          secondAttempts += 1;
          if (secondAttempts === 1) {
            return jsonResponse({ error: { code: "unavailable" } }, 503);
          }
          return jsonResponse(
            recordsDocument({
              items: [recordDocument({ recordId: "run-2" })],
              total: 2,
              truncated: false,
              next_cursor: null,
            }),
          );
        }
        return jsonResponse(
          recordsDocument({
            items: [recordDocument()],
            total: 2,
            truncated: true,
            next_cursor: "page-2",
          }),
        );
      }
      if (call.url === LIST_URL) return jsonResponse(listDocument());
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation?tab=records");
    const region = await screen.findByRole("region", {
      name: "自动化执行记录",
    });
    await waitFor(() => expect(observer.current()).toBeDefined());
    observer.intersect();
    const retry = await within(region).findByRole("button", {
      name: "重新加载",
    });
    expect(secondAttempts).toBe(1);
    await userEvent.setup().click(retry);
    await waitFor(() =>
      expect(
        region.querySelectorAll("tbody tr[data-automation-record-row]"),
      ).toHaveLength(2),
    );
    expect(secondAttempts).toBe(2);
    expect(
      within(region).queryByRole("button", { name: "重新加载" }),
    ).toBeNull();
  });

  it("rebuilds the loaded range from the first batch when a cursor is invalid", async () => {
    const observer = stubIntersectionObserver();
    let firstPageReads = 0;
    const { calls } = recordingFetch((call) => {
      if (call.url.startsWith("/api/operations/automation/records")) {
        if (call.url.includes("cursor=page-2")) {
          return jsonResponse({ error: { code: "invalid_request" } }, 400);
        }
        firstPageReads += 1;
        return jsonResponse(
          recordsDocument({
            items: [
              firstPageReads === 1
                ? recordDocument()
                : recordDocument({ recordId: "current-run" }),
            ],
            total: 2,
            truncated: firstPageReads === 1,
            next_cursor: firstPageReads === 1 ? "page-2" : null,
          }),
        );
      }
      if (call.url === LIST_URL) return jsonResponse(listDocument());
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation?tab=records");
    const region = await screen.findByRole("region", {
      name: "自动化执行记录",
    });
    await waitFor(() => expect(observer.current()).toBeDefined());
    observer.intersect();
    await waitFor(() => expect(firstPageReads).toBe(2));
    await waitFor(() =>
      expect(
        region.querySelector("[data-automation-record-row='current-run']"),
      ).toBeVisible(),
    );
    expect(
      region.querySelector("[data-automation-record-row='run-1']"),
    ).not.toBeInTheDocument();
    expect(
      calls
        .filter((call) =>
          call.url.startsWith("/api/operations/automation/records"),
        )
        .map((call) => call.url),
    ).toEqual([
      "/api/operations/automation/records?direction=next&limit=20",
      "/api/operations/automation/records?direction=next&limit=20&cursor=page-2",
      "/api/operations/automation/records?direction=next&limit=20",
    ]);
  });

  it.each([
    ["completed", "已完成"],
    ["failed", "失败"],
    ["pending", "等待中"],
    ["running", "进行中"],
    ["cancelled", "已取消"],
    ["unknown", "状态未知"],
  ])(
    "shows %s independently of missing times and file outcomes",
    async (status, label) => {
      recordingFetch((call) => {
        if (call.url === LIST_URL) return jsonResponse(listDocument());
        if (call.url.startsWith("/api/operations/automation/records")) {
          return jsonResponse(
            recordsDocument({
              items: [
                recordDocument({
                  executionStartedAt: null,
                  executionFinishedAt: null,
                  recordOutcome: { status, noWork: false, successItems: 0 },
                }),
              ],
            }),
          );
        }
        return undefined;
      });
      authStore.setToken(TOKEN);
      renderApp("/operations/automation?tab=records");
      const region = await screen.findByRole("region", {
        name: "自动化执行记录",
      });
      const row = within(region).getByRole("row", {
        name: /Nightly automation/,
      });
      expect(within(row).getByText(label)).toBeVisible();
      expect(within(row).getByText("0/4")).toBeVisible();
      expect(within(row).queryByText("无工作完成")).toBeNull();
      expect(within(row).getAllByText("—")).toHaveLength(2);
    },
  );

  it("reads the unfiltered first batch without rewriting an old records URL", async () => {
    const { calls } = recordingFetch((call) => {
      if (call.url.startsWith("/api/operations/automation/records")) {
        return jsonResponse(recordsDocument());
      }
      if (call.url === LIST_URL) return jsonResponse(listDocument());
      return undefined;
    });
    authStore.setToken(TOKEN);
    const url =
      "/operations/automation?tab=records&rdefinition=missing&rtrigger=manual&rstatus=paused&rfrom=2026-12-18&rto=2026-12-18&cursor=old&dir=previous";
    const { router } = renderApp(url);
    const table = await screen.findByRole("table", { name: "自动化执行记录" });
    expect(table).toBeVisible();
    expect(screen.queryByLabelText("定义")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: "清除筛选" })).toBeNull();
    expect(router.state.location.href).toBe(url);
    expect(router.history.length).toBe(1);
    expect(
      calls
        .filter((call) => call.url.includes("automation/records"))
        .map((call) => call.url),
    ).toEqual(["/api/operations/automation/records?direction=next&limit=20"]);
  });

  it("reads the header statistics and create entry beside a direct records link", async () => {
    const { calls } = recordingFetch((call) => {
      if (call.url === LIST_URL) return jsonResponse(listDocument());
      if (call.url.startsWith("/api/operations/automation/records")) {
        return jsonResponse(recordsDocument());
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation?tab=records");

    expect(await screen.findByText("27")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "新建自动化任务" }),
    ).toBeVisible();
    expect(
      await screen.findByRole("region", { name: "自动化执行记录" }),
    ).toBeVisible();
    expect(calls.filter((call) => call.url === LIST_URL)).toHaveLength(1);
    expect(
      calls.some((call) =>
        call.url.startsWith("/api/operations/automation/records"),
      ),
    ).toBe(true);
  });

  it("distinguishes a missing Active configuration from a failed records read", async () => {
    recordingFetch((call) => {
      if (call.url === LIST_URL) {
        return jsonResponse(
          listDocument({
            activeConfiguration: null,
            items: [],
            total: 0,
            actions: {
              create: action({
                available: false,
                reason: "no Active configuration exists",
              }),
            },
          }),
        );
      }
      if (call.url.startsWith("/api/operations/automation/records")) {
        return jsonResponse(recordsDocument());
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation?tab=records");

    expect(await screen.findByText("尚未初始化配置")).toBeVisible();
    expect(
      screen.getByRole("region", { name: "自动化执行记录" }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "新建自动化任务" })).toBeNull();
  });

  it("restarts from the first cursor when returning to the tab and isolates a late continuation answer", async () => {
    const user = userEvent.setup();
    const observer = stubIntersectionObserver();
    let releaseLate = (): void => {};
    const lateGate = new Promise<void>((resolve) => {
      releaseLate = resolve;
    });
    let held = false;
    const { calls } = recordingFetch((call) => {
      if (call.url.startsWith("/api/operations/automation/records")) {
        const params = new URL(call.url, "http://localhost").searchParams;
        if (params.get("cursor") === "page-2") {
          if (!held) {
            held = true;
            return lateGate.then(() =>
              jsonResponse(
                recordsDocument({
                  items: [recordDocument({ recordId: "run-2" })],
                  total: 3,
                  truncated: false,
                  next_cursor: null,
                }),
              ),
            );
          }
          return jsonResponse(
            recordsDocument({
              items: [recordDocument({ recordId: "run-2" })],
              total: 3,
              truncated: false,
              next_cursor: null,
            }),
          );
        }
        return jsonResponse(
          recordsDocument({
            items: [recordDocument()],
            total: 3,
            truncated: true,
            next_cursor: "page-2",
          }),
        );
      }
      if (call.url === LIST_URL) return jsonResponse(listDocument());
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation?tab=records");
    await screen.findByRole("table", { name: "自动化执行记录" });
    await waitFor(() => expect(observer.current()).toBeDefined());
    // The continuation batch is still in flight when the operator leaves the tab.
    observer.intersect();
    await waitFor(() => expect(held).toBe(true));
    await user.click(screen.getByRole("button", { name: "任务列表" }));
    expect(screen.queryByRole("region", { name: "自动化执行记录" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "执行记录" }));
    const region = await screen.findByRole("region", {
      name: "自动化执行记录",
    });
    await waitFor(() =>
      expect(
        calls.filter(
          (call) =>
            call.url ===
            "/api/operations/automation/records?direction=next&limit=20",
        ),
      ).toHaveLength(2),
    );
    expect(
      region.querySelectorAll("tbody tr[data-automation-record-row]"),
    ).toHaveLength(1);
    const afterReturn = calls
      .filter((call) =>
        call.url.startsWith("/api/operations/automation/records"),
      )
      .at(-1)!;
    expect(afterReturn.url).not.toContain("cursor=");
    // The late answer for the previous unfiltered continuation must not mix in.
    releaseLate();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(
      region.querySelectorAll("tbody tr[data-automation-record-row]"),
    ).toHaveLength(1);
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  it("keeps valid rows and retries the loaded range on a same-condition failure", async () => {
    const user = userEvent.setup();
    const observer = stubIntersectionObserver();
    let failFirst = false;
    recordingFetch((call) => {
      if (call.url.startsWith("/api/operations/automation/records")) {
        const params = new URL(call.url, "http://localhost").searchParams;
        if (failFirst && !params.get("cursor")) {
          failFirst = false;
          return jsonResponse({ error: { code: "service_unavailable" } }, 503);
        }
        if (params.get("cursor") === "page-2") {
          return jsonResponse(
            recordsDocument({
              items: [recordDocument({ recordId: "run-2" })],
              total: 2,
              truncated: false,
              next_cursor: null,
            }),
          );
        }
        return jsonResponse(
          recordsDocument({
            items: [recordDocument()],
            total: 2,
            truncated: true,
            next_cursor: "page-2",
          }),
        );
      }
      if (call.url === LIST_URL) return jsonResponse(listDocument());
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation?tab=records");
    const region = await screen.findByRole("region", {
      name: "自动化执行记录",
    });
    await waitFor(() => expect(observer.current()).toBeDefined());
    observer.intersect();
    await waitFor(() =>
      expect(
        region.querySelectorAll("tbody tr[data-automation-record-row]"),
      ).toHaveLength(2),
    );
    // Leaving and returning to the same records tab starts a cursorless read.
    await user.click(screen.getByRole("button", { name: "任务列表" }));
    await screen.findByRole("region", { name: "自动化任务列表" });
    failFirst = true;
    await user.click(screen.getByRole("button", { name: "执行记录" }));
    expect(await screen.findByText("执行记录读回待核对")).toBeVisible();
    expect(
      region.querySelectorAll("tbody tr[data-automation-record-row]"),
    ).toHaveLength(2);
    expect(
      region
        .querySelectorAll("tbody tr[data-automation-record-row]")[1]
        ?.getAttribute("data-automation-record-row"),
    ).toBe("run-2");
    await user.click(
      await screen.findByRole("button", { name: "重新读取执行记录" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("执行记录读回待核对")).toBeNull(),
    );
    expect(
      region.querySelectorAll("tbody tr[data-automation-record-row]"),
    ).toHaveLength(2);
    const restoredRegion = screen.getByRole("region", {
      name: "自动化执行记录",
    });
    await waitFor(() => expect(restoredRegion).toHaveFocus());
    expect(
      restoredRegion.querySelector("[data-automation-record-row='run-2']"),
    ).toBeVisible();
  });
});
