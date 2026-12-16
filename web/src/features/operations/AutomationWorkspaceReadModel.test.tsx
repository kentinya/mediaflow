/**
 * V2 Automation workspace read-model proof (Task 43.3 R1–R4).
 *
 * The component-level journeys the Web surfaces must deliver:
 *
 * - **R2**: the four cards read the backend's full-population aggregates, so a
 *   filtered or paged read cannot change them, and a definition's latest result
 *   comes from the merged scheduled/manual admitted-run evidence.
 * - **R3**: a record renders only its original result, real times and concise
 *   Chinese reason/next step, with no later handling, recovery or navigation.
 * - **R4**: execution records append on scroll from the server's next cursor
 *   (deduping by recordId) and the exact submitted tab/filters survive a
 *   reload because they live in the URL.
 *
 * Every document mirrors the exact operator projection the real Python API
 * returns (proved by tests/test_automation_workspace_read_model.py).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import prestartRecords from "../../../tests/fixtures/automation-records-prestart.json";
import { authStore } from "../../shared/api/auth-store";
import { renderApp } from "../../../tests/utils";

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
    latestAdmittedRuns: {
      "auto-task": {
        definitionId: "auto-task",
        runId: "run-1",
        taskId: "task-1",
        admittedAt: "2026-03-15T09:00:00+00:00",
        status: "completed",
        trigger: "manual",
        organized: true,
        noWork: false,
        successItems: 2,
        uncertainSuccessItems: 0,
        startedAt: "2026-03-15T09:00:05+00:00",
        finishedAt: "2026-03-15T09:01:00+00:00",
        definitionName: "Nightly automation",
      },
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
    ...overrides,
  };
}

function recordDocument(overrides: Json = {}): Json {
  return {
    recordId: "run-1",
    recordOutcome: {
      status: "failed",
      noWork: false,
      successItems: 1,
      statement: "本次失败，未全部完成；已确认整理 1 个文件，已完成的操作保留",
      failureReason: "文件存储操作未完成；有操作的效果尚未确认",
      nextStep: "先核对来源和目标文件，勿重复执行",
    },
    run_kind: "job",
    run_id: "run-1",
    command: "organize",
    command_label: "整理",
    recognized_command: true,
    status: "failed",
    trigger: "scheduled",
    created_at: "2026-03-15T09:00:00+00:00",
    updated_at: "2026-03-15T09:05:00+00:00",
    executionStartedAt: "2026-03-15T09:00:07+00:00",
    executionFinishedAt: "2026-03-15T09:04:00+00:00",
    job_id: "run-1",
    task_id: "task-1",
    schedule_id: "schedule-1",
    definition_id: "auto-task",
    source_scope: "Movies/Harness",
    target_scope: null,
    library_kind: "media",
    total_items: 4,
    completed_items: 1,
    failed_items: 2,
    processed_items: 4,
    current_stage: null,
    pause_requested: false,
    attention: true,
    problem_types: ["failure"],
    problem_file_counts: { failure: 2 },
    attention_reason: "task_problem",
    attention_failure_category: null,
    attention_failure_next_action: null,
    configuration_snapshot_id: ACTIVE_REVISION,
    worker_id: "worker-1",
    manualDefinitionOrigin: null,
    sideEffects: "none",
    recordId_alt: undefined,
    origin: null,
    historyContext: {
      definitionId: "auto-task",
      definitionName: "Nightly automation",
      sourceScope: "Movies/Harness",
      trigger: "scheduled",
      scheduleId: "schedule-1",
      recoveredFrom: null,
    },
    result: {
      status: "failed",
      organized: false,
      noWork: false,
      successItems: 1,
      uncertainSuccessItems: 1,
      admittedItemBound: 5,
      reachedItemBound: false,
      statement:
        "本次执行失败；已受理的运行和逐项结果仍然保留，请在任务中心查看原因",
    },
    failureStage: {
      stage: "organizing_stage",
      category: "storage_failure",
      nextAction: "inspect the Storage failure and retry the exact item",
      statement:
        "正式整理任务中 1 个条目失败或部分完成：Storage failure: the configured Storage operation did not complete",
      items: [
        {
          itemId: "item-2",
          status: "failed",
          stage: "organizing",
          destination: "Movies/Harness/second.mkv",
          category: "storage_failure",
          message:
            "Storage failure: the configured Storage operation did not complete",
          durableState: "TaskItem and Result are durable with a failed outcome",
          sideEffects: "none",
          retrySafe: true,
          nextAction:
            "inspect the Storage failure and source/destination state before explicitly retrying this item",
          effectCertainty: "none",
          statusSource: "result",
        },
      ],
      effects: { none: 1, known: 0, uncertain: 0, partial: 0 },
      itemsTruncated: false,
      unavailable: false,
    },
    nextAction: {
      kind: "task-center-run",
      runId: "task-1",
      statement:
        "在一次正式整理任务中选择安全动作，例如重新分析、继续或恢复条目",
    },
    handling: {
      state: "handling",
      attempts: 1,
      latestKind: "recovery",
      latestStatus: "running",
      affectedItems: 1,
      resolvedItems: 0,
      unresolvedItems: 1,
      nextAction:
        "wait for the linked follow-up to settle, then re-read this record",
    },
    handoff: {
      ownership: "task_center",
      formalExecution: true,
      durableState: "formal_execution_exists",
      explanation:
        "a durable organizing Task exists for this run; its plan, per-item " +
        "results and every recovery command belong to that exact Task Center run",
      taskCenter: {
        runId: "task-1",
        path: "/api/operations/runs/task-1",
      },
      job: { jobId: "run-1", path: "/api/operations/jobs/run-1" },
      definitionSettings: "/operations/automation/definition/auto-task",
      supportedCommand: null,
      supportedCommandPath: null,
      startAgainAllowed: false,
      retryExplanation:
        "Task Center owns recovery for this run; successful or uncertain " +
        "effects are never replayed from Automation",
    },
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
      "definition/name/scope/version from the durable admission, never " +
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
} from "../../entities/operations/automation";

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
    // The latest result is the merged admitted-run evidence (manual trigger).
    expect(await screen.findByText(/已整理 2 项/)).toBeVisible();
    expect(screen.getByText("手动运行一次")).toBeVisible();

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

  it("labels a successful no-work completion instead of success", async () => {
    recordingFetch((call) => {
      if (call.url === LIST_URL) {
        return jsonResponse(
          listDocument({
            latestAdmittedRuns: {
              "auto-task": {
                definitionId: "auto-task",
                runId: "run-1",
                taskId: "task-1",
                admittedAt: "2026-03-15T09:00:00+00:00",
                status: "completed",
                trigger: "scheduled",
                organized: false,
                noWork: true,
                successItems: 0,
                uncertainSuccessItems: 0,
                startedAt: "2026-03-15T09:00:05+00:00",
                finishedAt: "2026-03-15T09:01:00+00:00",
                definitionName: "Nightly automation",
              },
            },
          }),
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation");
    await screen.findByRole("heading", { name: "自动化" });
    expect(await screen.findByText("无工作完成")).toBeVisible();
    expect(screen.queryByText(/已整理 0 项/)).toBeNull();
  });

  it("labels an unavailable latest-result read instead of dropping the row", async () => {
    const page = listDocument({
      latestAdmittedRuns: {
        "auto-task": {
          definitionId: "auto-task",
          unavailable: true,
          nextAction:
            "the durable admitted-run history could not be read; refresh to " +
            "re-read this definition's latest result",
        },
      },
    });
    recordingFetch((call) =>
      call.url === LIST_URL ? jsonResponse(page) : undefined,
    );
    authStore.setToken(TOKEN);
    renderApp("/operations/automation");

    await screen.findByRole("heading", { name: "自动化" });
    expect(await screen.findByText("最近结果不可用")).toBeVisible();
    expect(
      screen.getByText(/the durable admitted-run history could not be read/),
    ).toBeVisible();
    // The definition row itself is still reachable.
    expect(screen.getByText("Nightly automation")).toBeVisible();
  });

  it("labels a healthy empty history as no execution, not unavailable", async () => {
    // A successful durable read with no admitted run is a legitimate empty
    // history: the row must say `尚无执行`, and the page must never claim the
    // latest-result read failed (that state is reserved for a real fault).
    recordingFetch((call) =>
      call.url === LIST_URL
        ? jsonResponse(listDocument({ latestAdmittedRuns: {} }))
        : undefined,
    );
    authStore.setToken(TOKEN);
    renderApp("/operations/automation");

    await screen.findByRole("heading", { name: "自动化" });
    expect(await screen.findByText("尚无执行")).toBeVisible();
    expect(screen.queryByText("最近结果不可用")).toBeNull();
    // The cards stay available: an empty population is a real zero, not an
    // unreadable read.
    expect(screen.getByText("27")).toBeVisible();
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

  it("renders three concise sections without later handling or recovery", async () => {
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
    const detail = within(region).getByRole("button", {
      name: /Nightly automation/,
    });
    const summaryRow = detail.closest("tr")!;
    expect(
      within(region)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["定义", "结果", "开始（本地时间）", "结束（本地时间）", "条目"]);
    expect(within(summaryRow).getAllByRole("button")).toHaveLength(1);
    expect(
      within(region).queryByRole("button", {
        name: /打开任务中心运行|打开定义设置/,
        hidden: true,
      }),
    ).toBeNull();
    expect(within(region).queryByRole("link", { hidden: true })).toBeNull();
    expect(detail).toHaveAttribute("aria-expanded", "false");
    expect(
      within(region).getByRole("heading", { name: "失败原因", hidden: true }),
    ).not.toBeVisible();
    const user = userEvent.setup();
    await user.click(summaryRow);
    expect(detail).toHaveAttribute("aria-expanded", "true");
    await user.click(detail);
    expect(detail).toHaveAttribute("aria-expanded", "false");
    detail.focus();
    await user.keyboard("{Enter}");
    expect(detail).toHaveAttribute("aria-expanded", "true");
    expect(within(summaryRow).getByText("失败")).toBeVisible();
    expect(
      within(region).getByText(/本次失败，未全部完成；已确认整理 1 个文件/),
    ).toBeVisible();
    expect(within(region).getByText("2026-03-15T09:00:07+00:00")).toBeVisible();
    expect(within(region).getByText("2026-03-15T09:04:00+00:00")).toBeVisible();
    expect(
      within(region)
        .getAllByRole("heading", { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(["执行结果和时间", "失败原因", "下一步"]);
    expect(
      within(region).getByText(/文件存储操作未完成；有操作的效果尚未确认/),
    ).toBeVisible();
    expect(
      within(region).getByText("先核对来源和目标文件，勿重复执行"),
    ).toBeVisible();
    expect(
      within(region).queryByText(
        /后续处理|最近关联|已确认恢复|storage_failure|organizing_stage|recovery/,
      ),
    ).toBeNull();
    // Records never embed a recovery/execution control.
    expect(
      within(region).queryByRole("button", {
        name: /重新分析|暂停|继续|取消|运行一次|重试/,
      }),
    ).toBeNull();
    // Even with both backend handoff links populated, records expose only
    // their detail toggle, including after expansion.
    expect(
      within(region).queryByRole("button", {
        name: /打开任务中心运行|打开定义设置/,
        hidden: true,
      }),
    ).toBeNull();
    expect(within(region).queryByRole("link", { hidden: true })).toBeNull();
    expect(within(summaryRow).getAllByRole("button")).toHaveLength(1);
  });

  it("renders a captured real pre-start failure beside a no-work completion", async () => {
    // The fixture is captured from the real records API by
    // tests/test_v2_automation_run_once.py: one Scheduler/Worker pre-start
    // source-scope failure and one completed no-work run.  Only generated
    // identities/timestamps are stabilized; the failure-stage shape is the
    // backend's own response, so the strict decoder is exercised end to end.
    const user = userEvent.setup();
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
    expect(await within(region).findByText(/共 2 条执行记录/)).toBeVisible();

    const failedRow = within(region)
      .getAllByRole("row")
      .filter((row) => row.textContent?.includes("失败"));
    expect(failedRow).toHaveLength(1);
    expect(within(failedRow[0]).getByText("失败")).toBeVisible();
    const detailToggle = within(failedRow[0]).getByRole("button");
    await user.click(detailToggle);
    const failedDetail = document.getElementById(
      detailToggle.getAttribute("aria-controls")!,
    )!;
    expect(failedDetail).toBeVisible();
    expect(within(failedDetail).getByText("来源目录不存在")).toBeVisible();
    expect(
      within(failedDetail).getByText("检查来源目录和自动化范围设置"),
    ).toBeVisible();
    expect(
      within(failedDetail).queryByText(
        /后续处理|scope_root_missing|before_formal_execution|retry/,
      ),
    ).toBeNull();
    expect(
      within(failedDetail).getAllByRole("heading", { level: 3 }),
    ).toHaveLength(3);

    // A real completed no-work run is rendered beside the failure instead of
    // being hidden by the strict-read failure.
    const healthyRow = within(region)
      .getAllByRole("row")
      .filter((row) => row.textContent?.includes("无工作完成"));
    expect(healthyRow).toHaveLength(1);
    // Slice 48 RO-4: the record badge reads the flow status — "已完成".
    expect(within(healthyRow[0]).getByText("已完成")).toBeVisible();
    expect(within(healthyRow[0]).getByText(/无工作完成/)).toBeVisible();

    // Records stay read-only: refresh repeats the same GET reads and never
    // creates an execution/mutation request.
    const recordsCalls = (): number =>
      calls.filter((call) =>
        call.url.startsWith("/api/operations/automation/records"),
      ).length;
    const beforeRefresh = recordsCalls();
    // The header refresh entry is gone; the records outcome filter is the
    // existing update path and still only issues GET requests.
    await user.selectOptions(
      within(region).getByLabelText("结果"),
      "completed",
    );
    await waitFor(() => expect(recordsCalls()).toBeGreaterThan(beforeRefresh));
    const filteredRegion = await screen.findByRole("region", {
      name: "自动化执行记录",
    });
    await waitFor(() =>
      expect(within(filteredRegion).getByText(/共 2 条执行记录/)).toBeVisible(),
    );
    for (const call of calls.filter((call) =>
      call.url.startsWith("/api/operations/automation/records"),
    )) {
      expect(call.method).toBe("GET");
    }
    expect(
      within(filteredRegion).queryByRole("button", {
        name: /运行一次|重新分析|暂停|继续|取消|重试/,
      }),
    ).toBeNull();
  });

  it("appends record batches on scroll, deduplicates by recordId and preserves expanded rows and the URL", async () => {
    const user = userEvent.setup();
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
    const firstToggle = within(region).getByRole("button", {
      name: /Nightly automation/,
    });
    await user.click(firstToggle);
    expect(firstToggle).toHaveAttribute("aria-expanded", "true");
    expect(router.state.location.searchStr).toContain("tab=records");
    expect(router.state.location.searchStr).not.toContain("cursor");
    await waitFor(() => expect(observer.current()).toBeDefined());
    observer.intersect();

    await waitFor(() =>
      expect(
        region.querySelectorAll("tbody tr.mf-automation-record-row"),
      ).toHaveLength(2),
    );
    // The duplicate recordId was ignored and the original expanded row stayed.
    expect(firstToggle).toHaveAttribute("aria-expanded", "true");
    expect(within(region).queryByRole("button", { name: "上一页" })).toBeNull();
    expect(within(region).queryByRole("button", { name: "下一页" })).toBeNull();
    expect(within(region).getByText(/共 3 条执行记录/)).toBeVisible();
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
        region.querySelectorAll("tbody tr.mf-automation-record-row"),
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
            items: [recordDocument()],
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
    await screen.findByRole("region", { name: "自动化执行记录" });
    await waitFor(() => expect(observer.current()).toBeDefined());
    observer.intersect();
    await waitFor(() => expect(firstPageReads).toBe(2));
    await waitFor(() =>
      expect(
        within(
          screen.getByRole("region", { name: "自动化执行记录" }),
        ).getByText(/共 2 条执行记录/),
      ).toBeVisible(),
    );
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

  it("keeps the submitted tab, filters and page in the URL across a reload", async () => {
    const user = userEvent.setup();
    recordingFetch((call) => {
      if (call.url.startsWith("/api/operations/automation/records")) {
        return jsonResponse(
          recordsDocument({
            definition: "auto-task",
            trigger: "scheduled",
            status: "failed",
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
    const searchOf = (): string =>
      JSON.stringify(router.state.location.search ?? {});

    const region = await screen.findByRole("region", {
      name: "自动化执行记录",
    });
    await user.type(within(region).getByLabelText("定义"), "auto-task{Enter}");
    // The route search is the single source of truth: the submitted filter is
    // in the URL, so a reload/reconnect reads the same population.
    await waitFor(() => expect(searchOf()).toContain("auto-task"));
    const triggerSelect = document.getElementById(
      "record-trigger",
    ) as HTMLSelectElement;
    await user.selectOptions(triggerSelect, "scheduled");
    await waitFor(() => expect(searchOf()).toContain("scheduled"));
    expect(searchOf()).toContain("records");

    // Re-enter the preserved URL: the same surface and filters are restored
    // rather than the workspace default.
    cleanup();
    renderApp(
      `/operations/automation?tab=records&rdefinition=auto-task` +
        "&rtrigger=scheduled",
    );
    const restored = await screen.findByRole("region", {
      name: "自动化执行记录",
    });
    expect(within(restored).getByLabelText("定义")).toHaveValue("auto-task");
    expect(
      document.getElementById("record-trigger") as HTMLSelectElement,
    ).toHaveValue("scheduled");
  });
  it.each([
    ["completed", "已完成", null, "本次无需修复；不代表来源文件已全部处理"],
    [
      "failed",
      "失败",
      "按策略跳过了 1 个文件",
      "检查目标文件和同名文件处理设置",
    ],
    ["failed", "失败", "本次运行已取消", "本次已取消；已完成的操作保留"],
    [
      "failed",
      "失败",
      "关联附件未全部完成",
      "检查关联附件的来源、目标和处理设置",
    ],
    [
      "failed",
      "失败",
      "本次未全部完成，具体原因当前不可读",
      "刷新核对失败原因，并检查对应文件",
    ],
    ["running", "进行中", null, "等待本次运行结束后刷新查看结果"],
    ["unknown", "状态未知", null, "刷新记录以核对结果；核对前勿重复执行"],
  ])(
    "shows the original %s result without raw or follow-up details",
    async (status, label, reason, nextStep) => {
      const { calls } = recordingFetch((call) => {
        if (call.url.startsWith("/api/operations/automation/records"))
          return jsonResponse(
            recordsDocument({
              items: [
                recordDocument({
                  status: status === "failed" ? "partial_success" : status,
                  executionStartedAt: null,
                  executionFinishedAt: null,
                  recordOutcome: {
                    status,
                    noWork: false,
                    successItems: 1,
                    statement:
                      status === "failed"
                        ? "本次失败，未全部完成；已确认整理 1 个文件，已完成的操作保留"
                        : `本次${label}`,
                    failureReason: reason,
                    nextStep,
                  },
                  handling: {
                    state: "resolved",
                    attempts: 9,
                    latestKind: "recovery",
                    latestStatus: "completed",
                    affectedItems: 2,
                    resolvedItems: 2,
                    unresolvedItems: 0,
                    nextAction: "later recovery finished",
                  },
                }),
              ],
            }),
          );
        if (call.url === LIST_URL) return jsonResponse(listDocument());
        return undefined;
      });
      authStore.setToken(TOKEN);
      renderApp("/operations/automation?tab=records");
      const region = await screen.findByRole("region", {
        name: "自动化执行记录",
      });
      const summaryRow = within(region)
        .getAllByRole("row")
        .find((row) => row.classList.contains("mf-automation-record-row"))!;
      const toggle = within(summaryRow).getByRole("button");
      expect(within(summaryRow).getByText(label)).toBeVisible();
      await userEvent.setup().click(toggle);
      const detail = document.getElementById(
        toggle.getAttribute("aria-controls")!,
      )!;
      expect(within(detail).getAllByRole("heading")).toHaveLength(
        reason === null ? 2 : 3,
      );
      if (reason !== null)
        expect(within(detail).getByText(reason)).toBeVisible();
      expect(within(detail).getByText(nextStep)).toBeVisible();
      expect(
        within(detail).queryByText(
          /后续处理|最近关联|恢复|organizing_stage|storage_failure|recovery|later/,
        ),
      ).toBeNull();
      expect(within(detail).getAllByText("—")).toHaveLength(2);
      expect(within(detail).queryByRole("button")).toBeNull();
      expect(within(detail).queryByRole("link")).toBeNull();
      expect(calls.every((c) => c.method === "GET")).toBe(true);
    },
  );

  it("uses the records outcome filter and ignores old cursor/dir page parameters", async () => {
    const user = userEvent.setup();
    const { calls } = recordingFetch((call) => {
      if (call.url.startsWith("/api/operations/automation/records"))
        return jsonResponse(recordsDocument({ outcome: "failed" }));
      if (call.url === LIST_URL) return jsonResponse(listDocument());
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp(
      "/operations/automation?tab=records&rstatus=failed&cursor=original&dir=previous",
    );
    const region = await screen.findByRole("region", {
      name: "自动化执行记录",
    });
    expect(within(region).getByLabelText("结果")).toHaveValue("failed");
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.url.includes("outcome=failed") &&
            c.url.includes("direction=next") &&
            !c.url.includes("cursor="),
        ),
      ).toBe(true),
    );
    expect(
      calls
        .filter((c) => c.url.includes("automation/records"))
        .every(
          (c) => !new URL(c.url, "http://test").searchParams.has("cursor"),
        ),
    ).toBe(true);
    expect(
      calls
        .filter((c) => c.url.includes("automation/records"))
        .every(
          (c) => !new URL(c.url, "http://test").searchParams.has("status"),
        ),
    ).toBe(true);
    expect(
      within(region).queryByRole("option", { name: "部分成功" }),
    ).toBeNull();
    // Slice 48 RO-4: an acknowledged cancellation is its own flow outcome in
    // the records, so the filter offers the closed "已取消" value.
    expect(
      within(region).getByRole("option", { name: "已取消" }),
    ).toBeVisible();
    await user.selectOptions(
      within(region).getByLabelText("结果"),
      "completed",
    );
    await waitFor(() =>
      expect(router.state.location.searchStr).toContain("completed"),
    );
    expect(router.state.location.searchStr).not.toContain("cursor");
    expect(router.state.location.searchStr).not.toContain("previous");
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.url.includes("outcome=completed") && !c.url.includes("cursor="),
        ),
      ).toBe(true),
    );
  });

  it("rejects an old unsupported result URL and lets the operator clear it", async () => {
    const { calls } = recordingFetch((call) => {
      if (call.url.startsWith("/api/operations/automation/records")) {
        return call.url.includes("outcome=partial_success")
          ? jsonResponse({ error: { code: "invalid_request" } }, 400)
          : jsonResponse(recordsDocument());
      }
      if (call.url === LIST_URL) return jsonResponse(listDocument());
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation?tab=records&rstatus=partial_success");
    const clear = await screen.findByRole("button", { name: "清除筛选" });
    expect(screen.queryByRole("table", { name: "自动化执行记录" })).toBeNull();
    await userEvent.setup().click(clear);
    await screen.findByRole("table", { name: "自动化执行记录" });
    expect(
      calls.filter((c) => c.url.includes("automation/records")).at(-1)?.url,
    ).not.toContain("outcome=");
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

  it("no longer offers the paused result filter and clears its retired link", async () => {
    const { calls } = recordingFetch((call) => {
      if (call.url === LIST_URL) return jsonResponse(listDocument());
      if (call.url.startsWith("/api/operations/automation/records")) {
        return call.url.includes("outcome=paused")
          ? jsonResponse({ error: { code: "invalid_request" } }, 400)
          : jsonResponse(recordsDocument());
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/automation?tab=records&rstatus=paused");

    expect(await screen.findByText("结果筛选已退役")).toBeVisible();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "清除筛选" }));
    const region = await screen.findByRole("region", {
      name: "自动化执行记录",
    });
    expect(within(region).queryByRole("option", { name: "已暂停" })).toBeNull();
    await screen.findByRole("table", { name: "自动化执行记录" });
    expect(
      calls
        .filter((call) =>
          call.url.startsWith("/api/operations/automation/records"),
        )
        .at(-1)?.url,
    ).not.toContain("outcome=");
  });

  it("shows a completed flow with failed files, a cancellation and unavailable evidence by their real meaning", async () => {
    const completed = recordDocument({
      recordId: "run-completed",
      status: "completed",
      completed_items: 0,
      failed_items: 1,
      recordOutcome: {
        status: "completed",
        noWork: false,
        successItems: 0,
        statement: "本次已结束。失败 1。",
        failureReason: null,
        nextStep: "本次无需修复；文件结果不代表来源文件已全部处理",
      },
      result: {
        status: "completed",
        organized: true,
        noWork: false,
        successItems: 0,
        uncertainSuccessItems: 0,
        admittedItemBound: 1,
        reachedItemBound: false,
        statement: "本次执行结束，文件结果保留",
      },
      failureStage: {
        stage: "organizing_stage",
        category: "storage_failure",
        nextAction: null,
        statement: "1 个文件未能整理",
        items: [],
        effects: { none: 0, known: 0, uncertain: 0, partial: 1 },
        itemsTruncated: false,
        unavailable: false,
      },
    });
    const cancelled = recordDocument({
      recordId: "run-cancelled",
      status: "cancelled",
      recordOutcome: {
        status: "cancelled",
        noWork: false,
        successItems: 1,
        statement: "本次已取消；已完成的操作保留（成功 1）",
        failureReason: null,
        nextStep: "本次已取消，不会自动继续；如需处理请重新发起",
      },
      failureStage: null,
    });
    const missing = recordDocument({
      recordId: "run-missing",
      status: "completed",
      recordOutcome: {
        status: "completed",
        noWork: false,
        successItems: 0,
        statement: "本次已结束。",
        failureReason: null,
        nextStep: "本次无需修复；文件结果不代表来源文件已全部处理",
      },
      failureStage: {
        stage: "organizing_stage",
        category: null,
        nextAction: null,
        statement: "失败文件证据不可用",
        items: [],
        effects: { none: 0, known: 0, uncertain: 0, partial: 0 },
        itemsTruncated: false,
        unavailable: true,
      },
    });
    recordingFetch((call) => {
      if (call.url === LIST_URL) return jsonResponse(listDocument());
      if (call.url.startsWith("/api/operations/automation/records")) {
        return jsonResponse(
          recordsDocument({
            items: [completed, cancelled, missing],
            total: 3,
            statusCounts: { completed: 2, cancelled: 1 },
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

    await userEvent
      .setup()
      .click(within(region).getAllByRole("button", { expanded: false })[0]!);
    expect(within(region).getByText("本次已结束。失败 1。")).toBeVisible();
    expect(within(region).getByText("1 个文件未能整理")).toBeVisible();

    await userEvent
      .setup()
      .click(within(region).getAllByRole("button", { expanded: false })[0]!);
    expect(
      within(region).getByText(/本次已取消；已完成的操作保留/),
    ).toBeVisible();
    expect(
      within(region).getByText("本次已取消，不会自动继续；如需处理请重新发起"),
    ).toBeVisible();

    await userEvent
      .setup()
      .click(within(region).getAllByRole("button", { expanded: false })[0]!);
    expect(
      within(region).getByText(
        "失败文件证据暂不可用；请刷新记录或到任务中心核对，勿重复执行。",
      ),
    ).toBeVisible();
  });

  it("restarts from the first cursor when a filter is cleared and isolates a late continuation answer", async () => {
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
        if (params.get("definition") === "auto-task") {
          return jsonResponse(
            recordsDocument({
              items: [recordDocument({ recordId: "run-filtered" })],
              total: 1,
            }),
          );
        }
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
    const region = await screen.findByRole("region", {
      name: "自动化执行记录",
    });
    await waitFor(() => expect(observer.current()).toBeDefined());
    // The continuation batch is still in flight when the condition changes.
    observer.intersect();
    await waitFor(() => expect(held).toBe(true));
    await user.type(screen.getByLabelText("定义"), "auto-task{Enter}");
    await waitFor(() =>
      expect(screen.getByText(/共 1 条执行记录/)).toBeVisible(),
    );
    expect(
      region.querySelectorAll("tbody tr.mf-automation-record-row"),
    ).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "清除筛选" }));
    await waitFor(() =>
      expect(screen.getByText(/共 3 条执行记录/)).toBeVisible(),
    );
    // A cursorless first read is required even inside the five second cache
    // window; the old filtered-to-unfiltered cached range is not reused.
    expect(
      region.querySelectorAll("tbody tr.mf-automation-record-row"),
    ).toHaveLength(1);
    const afterClear = calls
      .filter((call) =>
        call.url.startsWith("/api/operations/automation/records"),
      )
      .at(-1)!;
    expect(afterClear.url).not.toContain("cursor=");
    // The late answer for the previous unfiltered continuation must not mix in.
    releaseLate();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(
      region.querySelectorAll("tbody tr.mf-automation-record-row"),
    ).toHaveLength(1);
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  it("keeps valid rows, expanded details and the existing recovery on a same-condition failure", async () => {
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
        region.querySelectorAll("tbody tr.mf-automation-record-row"),
      ).toHaveLength(2),
    );
    const second = region.querySelectorAll<HTMLTableRowElement>(
      "tbody tr.mf-automation-record-row",
    )[1]!;
    await user.click(second.querySelector("button")!);
    expect(second.querySelector("button")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    // Leaving and returning to the same records tab starts a cursorless read.
    await user.click(screen.getByRole("button", { name: "任务列表" }));
    await screen.findByRole("region", { name: "自动化任务列表" });
    failFirst = true;
    await user.click(screen.getByRole("button", { name: "执行记录" }));
    expect(await screen.findByText("执行记录读回待核对")).toBeVisible();
    expect(
      region.querySelectorAll("tbody tr.mf-automation-record-row"),
    ).toHaveLength(2);
    expect(
      region
        .querySelectorAll("tbody tr.mf-automation-record-row")[1]
        ?.getAttribute("data-automation-record-row"),
    ).toBe("run-2");
    expect(
      region
        .querySelectorAll("tbody tr.mf-automation-record-row")[1]
        ?.querySelector("button"),
    ).toHaveAttribute("aria-expanded", "true");
    await user.click(
      await screen.findByRole("button", { name: "重新读取执行记录" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("执行记录读回待核对")).toBeNull(),
    );
    expect(
      region.querySelectorAll("tbody tr.mf-automation-record-row"),
    ).toHaveLength(2);
    expect(
      region
        .querySelectorAll("tbody tr.mf-automation-record-row")[1]
        ?.querySelector("button"),
    ).toHaveAttribute("aria-expanded", "true");
  });
});
