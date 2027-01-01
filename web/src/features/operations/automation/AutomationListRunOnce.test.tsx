/**
 * Browser-level proof for the Automation list Run-once command.
 *
 * These tests drive the real route/component/API-client path. They prove the
 * list submits the exact saved Active revision it rendered, stays on the list,
 * ends the busy state when the Task identity arrives, never infers a Task from
 * an unknown response, and can reconcile a retained request after reload. The
 * durable execution itself is proved by the Python API/Worker tests and the
 * real-Python browser journey.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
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
import {
  CARD_OPENING_MINIMUM_MS,
  CARD_OPENING_REVEAL_MS,
} from "../../../shared/ui/card-opening";
import { principalIdStorageSegment } from "../../../shared/auth/principal-identity";
import { renderApp } from "../../../../tests/utils";
import { RUN_PAGE_LIMIT, runInventoryRangeOptions } from "../tasks/run-query";

const TOKEN = "automation-list-run-once-token";
const PRINCIPAL = "list-operator";
const ACTIVE_REVISION = "revision-active-1";
const DEFINITION_ID = "auto-task";
const LEGACY_PREFIX = "mediaflow.operations.automation-run-once-intent:";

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
      const response = await respond(call);
      return response ?? jsonResponse({ error: { code: "not_found" } }, 404);
    }),
  );
  return calls;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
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

function definitionDocument(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  // Bounded action paths are verified against the definition identity, so a
  // second list row must own paths that match its own id.
  const id = typeof overrides.id === "string" ? overrides.id : DEFINITION_ID;
  return {
    id,
    name: "Nightly automation",
    enabled: false,
    resourceLibraryId: "source",
    mode: "automatic-organization",
    intervalSeconds: 3600,
    itemLimit: 12,
    sourceScope: null,
    definitionState: "active",
    occurrenceState: {
      enabled: false,
      nextRunAt: null,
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
      definitionId: id,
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
    ...overrides,
  };
}

function metricsDocument(): Record<string, unknown> {
  const inventory = {
    published: 1,
    enabled: 0,
    total: 1,
    basis: "exact_current_active",
    scope: "full_authorized_population",
  };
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
    inventory,
    noWorkStatement: "no work is not organizing success",
    nextAction: "publish an automation task",
    windows: null,
  };
}

function listDocument(
  items: Array<Record<string, unknown>> = [definitionDocument()],
): Record<string, unknown> {
  return {
    activeConfiguration: {
      revisionId: ACTIVE_REVISION,
      version: 3,
      revisionSequence: 2,
      status: "active",
    },
    items,
    total: items.length,
    truncated: false,
    metrics: metricsDocument(),
    inventoryCounts: {
      published: items.length,
      enabled: 0,
      total: items.length,
      basis: "exact_current_active",
      scope: "full_authorized_population",
    },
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

function runOnceDocument(taskId = "task-1"): Record<string, unknown> {
  return {
    journey: "automation-run-once",
    executionKind: "organizing",
    discoveryId: taskId,
    taskId,
    definitionId: DEFINITION_ID,
    definitionName: "Nightly automation",
    resourceLibraryId: "source",
    sourceScope: null,
    runMode: "automatic-organization",
    definitionItemLimit: 12,
    effectivePrimaryLimit: 12,
    phase: "discovering",
    status: "queued",
    version: 1,
    primarySourceCount: 0,
    progress: {
      counters: {
        visitedEntries: 1,
        excludedEntries: 0,
        unstableEntries: 0,
        errorEntries: 0,
      },
      incompleteReason: "none",
      message: "queued",
    },
    refusalReason: null,
    frozen: false,
    frozenAt: null,
    intentId: null,
    previewId: null,
    nextAction: "inspect the linked Task Center run",
    error: null,
    actions: {},
  };
}

function principalResponse(): Response {
  return jsonResponse({ principal_id: PRINCIPAL });
}

const formAuthority = {
  maximumFilesPerRun: 23,
  active: {
    revisionId: ACTIVE_REVISION,
    version: 3,
    revisionSequence: 2,
    status: "active",
    digest: "a".repeat(64),
  },
  fields: ["id", "name"],
  defaults: {},
  resourceLibraries: [{ id: "source", name: "Source", enabled: true }],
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
    intervalSeconds: { minimum: 0, exclusiveMinimum: true, maximum: 31536000 },
  },
  actions: { create: true, edit: true, copy: true, remove: true },
};

const writeCalls = (calls: readonly Call[]) =>
  calls.filter(
    (call) => call.method === "POST" && call.url.endsWith("/run-once"),
  );

function baseResponder(list = listDocument()) {
  return (call: Call): Response | Promise<Response> | undefined => {
    if (call.url === "/api/auth/principal") return principalResponse();
    if (call.url === "/api/operations/automation/definitions")
      return jsonResponse(formAuthority);
    if (call.url.startsWith("/api/operations/automation/task-definitions?"))
      return jsonResponse(list);
    return undefined;
  };
}

async function renderConnected() {
  authStore.setToken(TOKEN);
  const { router, queryClient } = renderApp("/operations/automation");
  const table = await screen.findByRole("table", { name: "自动化任务" });
  return { table: within(table), router, queryClient };
}

function cacheTaskCenterList(queryClient: QueryClient) {
  const { queryKey } = runInventoryRangeOptions(TOKEN, {
    view: null,
    limit: RUN_PAGE_LIMIT,
    cursor: null,
  });
  queryClient.setQueryData(queryKey, { pages: [], pageParams: [] });
  return () => queryClient.getQueryState(queryKey)?.isInvalidated;
}

function row(table: ReturnType<typeof within>) {
  return table.getByRole("row", { name: /Nightly automation/ });
}

async function confirmRunOnce(
  user: ReturnType<typeof userEvent.setup>,
  target: ReturnType<typeof within>,
) {
  await user.click(target.getByRole("button", { name: "运行一次" }));
  const dialog = await screen.findByRole("dialog", { name: "确认运行一次" });
  expect(within(dialog).getByRole("button", { name: "取消" })).toHaveFocus();
  await user.click(within(dialog).getByRole("button", { name: "确认运行" }));
  return dialog;
}

afterEach(() => {
  cleanup();
  authStore.clearToken();
  authStore.clearIntendedPath();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Automation list Run once", () => {
  it("confirms the saved scope and shows the shared file limit without submitting", async () => {
    const user = userEvent.setup();
    const calls = recordingFetch((call) =>
      baseResponder(
        listDocument([
          definitionDocument({ itemLimit: 500, sourceScope: "电影" }),
        ]),
      )(call),
    );
    const { table } = await renderConnected();
    const target = within(row(table));
    await user.click(target.getByRole("button", { name: "运行一次" }));
    const dialog = await screen.findByRole("dialog", { name: "确认运行一次" });
    expect(within(dialog).getByText("电影")).toBeVisible();
    expect(within(dialog).getByText("23 个主文件")).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "取消" })).toHaveFocus();
    expect(
      calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/run-once"),
      ),
    ).toHaveLength(0);
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "确认运行一次" })).toBeNull(),
    );
    expect(target.getByRole("button", { name: "运行一次" })).toHaveFocus();
  });

  it("submits the saved revision once, waits quietly and shows only admission", async () => {
    const user = userEvent.setup();
    const pending = deferred<Response>();
    const calls = recordingFetch((call) => {
      if (call.method === "POST" && call.url.endsWith("/run-once"))
        return pending.promise;
      return baseResponder()(call);
    });
    const { table, router } = await renderConnected();
    const dialog = await confirmRunOnce(user, within(row(table)));
    const confirm = within(dialog).getByRole("button", { name: "确认运行" });
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("button", { name: "正在提交" })).toBeNull();
    await user.click(confirm);
    expect(writeCalls(calls)).toHaveLength(1);
    expect(writeCalls(calls)[0]?.body).toMatchObject({
      expectedRevisionId: ACTIVE_REVISION,
      expectedRevisionVersion: 2,
      admissionRequestId: expect.any(String),
    });

    pending.resolve(jsonResponse(runOnceDocument(), 202));
    expect(await screen.findByText("已受理", { exact: true })).toBeVisible();
    expect(screen.queryByRole("button", { name: "查看本次任务" })).toBeNull();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(router.state.location.pathname).toBe("/operations/automation");
  });

  it("[Task66.5] replaces an admitted result with the closable error notice for a full queue", async () => {
    const user = userEvent.setup();
    let posts = 0;
    const calls = recordingFetch((call) => {
      if (call.method === "POST" && call.url.endsWith("/run-once")) {
        posts += 1;
        return posts === 1
          ? jsonResponse(runOnceDocument(), 202)
          : jsonResponse(
              { error: { code: "queue_full", message: "queue is full" } },
              409,
            );
      }
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    await confirmRunOnce(user, within(row(table)));
    await screen.findByText("已受理", { exact: true });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await confirmRunOnce(user, within(row(table)));
    const refusal =
      await screen.findByText("当前整理任务已满，本次提交未受理。");
    const toast = refusal.closest(".mf-automation-success-toast");
    expect(toast).not.toBeNull();
    // The full queue is an ordinary list refusal in the fixed draft: the wide
    // notice keeps its own mark and close control instead of the compact
    // configuration-changed row.
    expect(toast).not.toHaveClass("is-lifecycle");
    expect(toast).toHaveClass("is-card-exit-entry");
    expect(
      toast?.querySelector(".mf-automation-success-icon")?.textContent,
    ).toBe("!");
    expect(
      within(toast as HTMLElement).getByRole("button", { name: "关闭提示" }),
    ).toBeVisible();
    expect(within(toast as HTMLElement).getByRole("status")).toHaveTextContent(
      "当前整理任务已满，本次提交未受理。",
    );
    expect(screen.queryByText("已受理", { exact: true })).toBeNull();
    expect(screen.queryByRole("button", { name: "查看提交结果" })).toBeNull();
    expect(writeCalls(calls)).toHaveLength(2);
    expect(writeCalls(calls)[0]?.body?.admissionRequestId).not.toBe(
      writeCalls(calls)[1]?.body?.admissionRequestId,
    );
    // Closing the refusal changes only the notice; the same row stays usable
    // and no old request is replayed.
    await user.click(
      within(toast as HTMLElement).getByRole("button", { name: "关闭提示" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText("当前整理任务已满，本次提交未受理。"),
      ).toBeNull(),
    );
    expect(writeCalls(calls)).toHaveLength(2);
    expect(
      within(row(table)).getByRole("button", { name: "运行一次" }),
    ).toBeEnabled();
  });

  it("[Task66.5] shows the closable notice for a 404 refusal and hands focus back to the list", async () => {
    const user = userEvent.setup();
    let listReads = 0;
    const calls = recordingFetch((call) => {
      if (call.method === "POST" && call.url.endsWith("/run-once")) {
        return jsonResponse(
          {
            error: {
              code: "run_once_rejected",
              message: "published definition was not found",
              details: {
                durableState: "rejected_without_mutation",
                sideEffects: "none",
                retrySafe: true,
              },
            },
          },
          404,
        );
      }
      if (call.url.startsWith("/api/operations/automation/task-definitions?")) {
        listReads += 1;
        return jsonResponse(
          listReads === 1 ? listDocument() : listDocument([]),
        );
      }
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    const dialog = await confirmRunOnce(user, within(row(table)));
    const refusal =
      await screen.findByText("这项任务已不存在，本次提交未受理。");
    const toast = refusal.closest(".mf-automation-success-toast");
    expect(toast).not.toBeNull();
    expect(toast).not.toHaveClass("is-lifecycle");
    expect(toast).toHaveClass("is-card-exit-entry");
    expect(
      toast?.querySelector(".mf-automation-success-icon")?.textContent,
    ).toBe("!");
    const close = within(toast as HTMLElement).getByRole("button", {
      name: "关闭提示",
    });
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await waitFor(() => expect(row(table)).not.toBeInTheDocument());
    // The exact refusal reads the current list once and names no Task.
    expect(listReads).toBe(2);
    expect(writeCalls(calls)).toHaveLength(1);
    expect(calls.some((call) => call.url.includes("admissionRequestId="))).toBe(
      false,
    );
    expect(close).not.toHaveFocus();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "新建自动化任务" }),
      ).toHaveFocus(),
    );
    await user.click(close);
    await waitFor(() =>
      expect(
        screen.queryByText("这项任务已不存在，本次提交未受理。"),
      ).toBeNull(),
    );
    expect(writeCalls(calls)).toHaveLength(1);
  });

  it("shows a definite service refusal without waiting for unknown-receipt verification", async () => {
    const user = userEvent.setup();
    const calls = recordingFetch((call) => {
      if (call.method === "POST" && call.url.endsWith("/run-once")) {
        return jsonResponse(
          {
            error: {
              code: "service_unavailable",
              details: { durableState: "no_work_started" },
            },
          },
          503,
        );
      }
      return baseResponder()(call);
    });
    const { table, queryClient } = await renderConnected();
    const inventoryInvalidated = cacheTaskCenterList(queryClient);
    await confirmRunOnce(user, within(row(table)));
    expect(
      await screen.findByText("运行服务暂不可用，本次提交未受理。"),
    ).toBeVisible();
    expect(inventoryInvalidated()).toBe(false);
    expect(calls.some((call) => call.url.includes("/run-once?"))).toBe(false);
  });

  it("automatically verifies the lost reply by that request ID without reposting", async () => {
    const user = userEvent.setup();
    const calls = recordingFetch((call) => {
      if (call.method === "POST" && call.url.endsWith("/run-once"))
        return jsonResponse({ error: { code: "unavailable" } }, 503);
      if (
        call.method === "GET" &&
        call.url.includes("/run-once?admissionRequestId=")
      )
        return jsonResponse(runOnceDocument("task-verified"));
      return baseResponder()(call);
    });
    const { table, queryClient } = await renderConnected();
    const inventoryInvalidated = cacheTaskCenterList(queryClient);
    await confirmRunOnce(user, within(row(table)));
    expect(await screen.findByText("已受理", { exact: true })).toBeVisible();
    expect(inventoryInvalidated()).toBe(true);
    const request = writeCalls(calls)[0]?.body?.admissionRequestId;
    expect(request).toEqual(expect.any(String));
    const reads = calls.filter(
      (call) => call.method === "GET" && call.url.includes("/run-once?"),
    );
    expect(reads).toHaveLength(1);
    expect(reads[0]?.url).toContain(`admissionRequestId=${request}`);
    expect(writeCalls(calls)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "查看提交结果" })).toBeNull();
  });

  it("[Task66.4] ignores a retained identity on reload and lets the row start a new explicit run", async () => {
    const hiddenId = "hidden-definition";
    const hiddenRequest = "22222222-2222-4222-8222-222222222222";
    window.sessionStorage.setItem(
      `mediaflow.operations.automation-run-once-intents:${principalIdStorageSegment(PRINCIPAL)}:${hiddenId}`,
      JSON.stringify({
        version: 1,
        definitionId: hiddenId,
        requestId: hiddenRequest,
        createdAt: 1,
      }),
    );
    const calls = recordingFetch((call) => baseResponder()(call));
    const { table, router } = await renderConnected();
    expect(calls.some((call) => call.url.includes("admissionRequestId="))).toBe(
      false,
    );
    expect(
      within(row(table)).getByRole("button", { name: "运行一次" }),
    ).toBeVisible();
    expect(screen.queryByText("已受理", { exact: true })).toBeNull();
    const user = userEvent.setup();
    await user.click(
      within(row(table)).getByRole("button", { name: "运行一次" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "确认运行一次" });
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writeCalls(calls)).toHaveLength(0);
    expect(router.state.location.pathname).toBe("/operations/automation");
  });

  it("does not read the retired edit-page key as a pending run", async () => {
    // The retired edit card was the only writer of this whole-principal key.
    // No current button can produce it, so it is not a pending list submission:
    // the row keeps its normal Run-once action and never enters readback.
    window.sessionStorage.setItem(
      `${LEGACY_PREFIX}${principalIdStorageSegment(PRINCIPAL)}`,
      JSON.stringify({
        definitionId: DEFINITION_ID,
        requestId: "legacy-request",
      }),
    );
    const calls = recordingFetch((call) => baseResponder()(call));
    const { table } = await renderConnected();

    expect(
      within(row(table)).getByRole("button", { name: "运行一次" }),
    ).toBeVisible();
    expect(within(row(table)).queryByText("暂未收到回复")).toBeNull();
    expect(screen.queryByText("有提交结果待核对")).toBeNull();
    expect(
      calls.some(
        (call) =>
          call.method === "GET" &&
          call.url.includes("admissionRequestId=legacy-request"),
      ),
    ).toBe(false);
    expect(
      calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/run-once"),
      ),
    ).toHaveLength(0);
  });

  it("[Task66.4] closes a lost Run once at eight seconds without claiming an admission", async () => {
    const calls = recordingFetch((call) => {
      if (call.method === "POST" && call.url.endsWith("/run-once"))
        return jsonResponse({ error: { code: "unavailable" } }, 503);
      if (
        call.method === "GET" &&
        call.url.includes("/run-once?admissionRequestId=")
      )
        return jsonResponse(
          { error: { code: "run_once_request_not_found" } },
          404,
        );
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    const user = userEvent.setup();
    await user.click(
      within(row(table)).getByRole("button", { name: "运行一次" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "确认运行一次" });
    vi.useFakeTimers();
    try {
      fireEvent.click(within(dialog).getByRole("button", { name: "确认运行" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(501);
      });
      expect(
        within(dialog).getByRole("button", { name: "正在提交" }),
      ).toHaveAttribute("aria-busy", "true");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_800);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(await screen.findByText("操作超时，请以实际页面为准")).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writeCalls(calls)).toHaveLength(1);
    const reads = calls.filter((call) =>
      call.url.includes("admissionRequestId="),
    );
    expect(reads.length).toBeGreaterThan(0);
    expect(screen.queryByText("已受理", { exact: true })).toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(
      calls.filter((call) => call.url.includes("admissionRequestId=")),
    ).toHaveLength(reads.length);
  });

  it("[Task66.4] keeps a 403 on the list and sends a 401 to formal sign-in without re-posting", async () => {
    const user = userEvent.setup();
    let posts = 0;
    const calls = recordingFetch((call) => {
      if (call.method === "POST" && call.url.endsWith("/run-once")) {
        posts += 1;
        return posts === 1
          ? jsonResponse({ error: { code: "forbidden" } }, 403)
          : jsonResponse({ error: { code: "unauthorized" } }, 401);
      }
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    const first = await confirmRunOnce(user, within(row(table)));
    expect(
      await screen.findByText("当前身份没有运行一次的权限，本次提交未受理。"),
    ).toBeVisible();
    expect(screen.queryByRole("link", { name: "Sign in again" })).toBeNull();
    await waitFor(() => expect(first).not.toBeInTheDocument());
    await confirmRunOnce(user, within(row(table)));
    expect(await screen.findByRole("heading", { name: "登录" })).toBeVisible();
    expect(writeCalls(calls)).toHaveLength(2);
    expect(screen.queryByText(/已受理/)).toBeNull();
  });

  it("refuses to POST when the row has no saved Active version", async () => {
    const user = userEvent.setup();
    const list = listDocument([
      definitionDocument({
        activeConfiguration: {
          revisionId: ACTIVE_REVISION,
          version: 3,
          revisionSequence: 0,
          status: "active",
        },
      }),
    ]);
    const calls = recordingFetch((call) => baseResponder(list)(call));
    const { table } = await renderConnected();
    const target = within(row(table));
    const run = target.getByRole("button", { name: "运行一次" });
    await user.click(run);
    const failed = await screen.findByRole("dialog", { name: "读取失败" });
    const close = within(failed).getByRole("button", { name: "关闭" });
    expect(within(failed).getByText("加载失败")).toBeVisible();
    expect(close).toBeVisible();
    await user.click(close);
    await waitFor(() => expect(failed).not.toBeInTheDocument());
    expect(run).toHaveFocus();
    expect(
      calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/run-once"),
      ),
    ).toHaveLength(0);
  });
  it("keeps one compact card for a slow authority read and hands it to the confirmation", async () => {
    const pending = deferred<Response>();
    let authorityCalls = 0;
    const calls = recordingFetch((call) => {
      if (
        call.method === "GET" &&
        call.url === "/api/operations/automation/definitions"
      ) {
        authorityCalls += 1;
        // The list's copy-authority projection reads first; the Run-once card
        // owns the slow read this test controls.
        return authorityCalls === 1
          ? jsonResponse(formAuthority)
          : pending.promise;
      }
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    vi.useFakeTimers();
    fireEvent.click(
      within(row(table)).getByRole("button", { name: "运行一次" }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 1);
    });
    const compact = screen.getAllByRole("dialog")[0]!;
    expect(within(compact).getByText("加载中")).toBeVisible();

    await act(async () => {
      pending.resolve(jsonResponse(formAuthority));
      await vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS + 40);
    });
    const settled = screen.getAllByRole("dialog")[0]!;
    expect(within(settled).getByText("Source")).toBeVisible();
    expect(within(settled).getByRole("button", { name: "取消" })).toHaveFocus();
    expect(
      calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/run-once"),
      ),
    ).toHaveLength(0);
    vi.useRealTimers();
  });
});
