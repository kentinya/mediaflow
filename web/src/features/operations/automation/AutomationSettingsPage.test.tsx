/**
 * Automation engine settings: shared form, exact checked Save and honest
 * adoption readback (Task 43.4 S1–S3, S5, S7).
 *
 * The journeys here are the ones an operator actually performs: open
 * `自动化 → 全局设置`, see the published target *separately* from what each live
 * consumer adopted, edit the four fields, save once, and then read back the
 * independent adoption result. The documents mirror the exact Python API
 * projection (proved by tests/test_automation_settings_management.py and
 * tests/test_automation_settings_resident.py).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../../shared/api/auth-store";
import { renderApp } from "../../../../tests/utils";

type Json = Record<string, unknown>;

const TOKEN = "automation-settings-token";
const TARGET_REVISION = "revision-published-1";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface Call {
  readonly url: string;
  readonly method: string;
  readonly body: string | null;
}

function recordingFetch(respond: (call: Call) => Response | undefined): {
  calls: Call[];
} {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: Call = {
        url: String(input),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : null,
      };
      calls.push(call);
      const response = respond(call);
      if (response !== undefined) {
        return response;
      }
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "automation-settings-admin" });
      }
      if (call.url === "/api/configuration/status") {
        // The System Settings page owns the form now, so its own status read
        // must succeed before the shared panel can render.
        return jsonResponse({
          authority: "MANAGED",
          setupRequired: false,
          emptyActive: false,
          active: {
            revisionId: TARGET_REVISION,
            version: 7,
            revisionSequence: 7,
            digest: "digest-published-1",
          },
          nextAction: "review the active settings",
          canManageConfiguration: true,
          canActivateConfiguration: true,
          commandReadiness: {},
        });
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

function field(fieldPath: string, label: string, overrides: Json = {}): Json {
  return {
    fieldPath,
    label,
    unit: "秒",
    valueType: "number",
    minimum: null,
    maximum: null,
    meaning: `${label}的实际含义`,
    notMeaning: "不是其他概念",
    consumer: null,
    integer: false,
    ...overrides,
  };
}

function instance(status: string, overrides: Json = {}): Json {
  return {
    instanceId: `worker-${status}`,
    liveness: status === "stopped" ? "stopped" : "live",
    status,
    effectiveValue: status === "adopted" ? 1.5 : null,
    publishedRevisionId: TARGET_REVISION,
    reportedRevisionId: status === "unreported" ? null : TARGET_REVISION,
    reportedAt: "2026-03-16T00:00:00+00:00",
    appliedFields:
      status === "unreported" ? [] : ["automation.workerPollSeconds"],
    overrideSource: status === "override" ? "cli" : null,
    durableState: status,
    nextAction: `next action for ${status}`,
    ...overrides,
  };
}

function settingsDocument(overrides: Json = {}): Json {
  const values = {
    "automation.maximumFilesPerRun": 100,
    "automation.maximumActiveJobs": 100,
    "automation.workerPollSeconds": 2,
    "automation.schedulerPollSeconds": 5,
  };
  return {
    sideEffects: "none",
    asOf: "2026-03-16T00:00:00+00:00",
    configRecheckSeconds: 5,
    authority: "MANAGED",
    canManage: true,
    fields: [
      field("automation.maximumFilesPerRun", "单次整理文件上限", {
        valueType: "integer",
        integer: true,
        minimum: 1,
        maximum: 100,
        unit: "个主文件",
      }),
      field("automation.maximumActiveJobs", "并行任务上限", {
        valueType: "integer",
        integer: true,
        minimum: 1,
        maximum: 10000,
        unit: "个任务",
      }),
      field("automation.workerPollSeconds", "Worker 轮询间隔", {
        consumer: "worker",
      }),
      field("automation.schedulerPollSeconds", "调度器轮询间隔", {
        consumer: "scheduler",
      }),
    ],
    target: {
      revisionId: TARGET_REVISION,
      revisionVersion: 7,
      digest: "digest-published-1",
      values,
    },
    consumers: {
      worker: {
        service: "worker",
        field: "automation.workerPollSeconds",
        publishedValue: 2,
        adopted: false,
        instanceCount: 1,
        instances: [instance("unreported")],
      },
      scheduler: {
        service: "scheduler",
        field: "automation.schedulerPollSeconds",
        publishedValue: 5,
        adopted: false,
        instanceCount: 1,
        instances: [instance("pending")],
      },
      api: {
        service: "api",
        field: "automation.maximumActiveJobs",
        fields: ["automation.maximumActiveJobs"],
        publishedValues: {
          "automation.maximumFilesPerRun": 100,
          "automation.maximumActiveJobs": 100,
        },
        adopted: false,
        basis: "api_local",
        instanceCount: 0,
        instances: [],
        explanation: "整理任务队列上限由各准入/重入边界读取当前 Active。",
      },
    },
    adoption: { consumers: 2, adoptedConsumers: 0, allAdopted: false },
    ...overrides,
  };
}

function configurationStatus(): Json {
  return {
    authority: "MANAGED",
    setupRequired: false,
    emptyActive: false,
    active: {
      revisionId: TARGET_REVISION,
      version: 7,
      revisionSequence: 7,
      digest: "digest-published-1",
    },
    nextAction: "review the active settings",
    canManageConfiguration: true,
    canActivateConfiguration: true,
    commandReadiness: {},
  };
}

function otherWriterTarget(): Json {
  return {
    revisionId: "revision-published-2",
    revisionVersion: 8,
    digest: "digest-published-2",
    values: {
      "automation.maximumFilesPerRun": 100,
      "automation.maximumActiveJobs": 100,
      "automation.workerPollSeconds": 2,
      "automation.schedulerPollSeconds": 9,
    },
  };
}

function automationInventory(): Json {
  return {
    items: [],
    total: 0,
    limit: 20,
    nextCursor: null,
    previousCursor: null,
    sideEffects: "none",
    query: { q: "", enabled: null, library: null, sort: "name" },
    inventoryCounts: { published: 0, enabled: 0, total: 0 },
    latestAdmittedRuns: {},
    metrics: {},
    actions: { create: { available: false, reason: "no permission" } },
  };
}

async function connect(pagePath: string) {
  authStore.setToken(TOKEN);
  renderApp(pagePath);
}

/**
 * Hold the engine-settings GET so the journey owns the read's actual duration
 * (Slice52 RO-3 / B52.2-02). The page's own configuration-status read answers
 * immediately while the child read stays outstanding until `release` is
 * called, which is exactly the observed fast-handoff ordering on System
 * Settings. Everything else serves the same fixed answers `recordingFetch`
 * uses.
 */
function heldSettingsRead(): {
  readonly release: () => void;
  readonly calls: Call[];
} {
  let releaseRead = () => {};
  const held = new Promise<void>((resolve) => {
    releaseRead = () => resolve();
  });
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: Call = {
        url: String(input),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : null,
      };
      calls.push(call);
      if (
        call.url.includes("/operations/automation/settings") &&
        call.method === "GET"
      ) {
        await held;
        return jsonResponse(settingsDocument());
      }
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: TOKEN });
      }
      if (call.url === "/api/configuration/status") {
        return jsonResponse(configurationStatus());
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    }),
  );
  return { release: () => releaseRead(), calls };
}

describe("Automation engine settings surface", () => {
  it("treats the retired settings tab as an ordinary unknown tab without a redirect", async () => {
    const { calls } = recordingFetch((call) => {
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse({
          items: [],
          total: 0,
          limit: 20,
          truncated: false,
          metrics: { available: false },
          sideEffects: "none",
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp("/operations/automation?tab=settings");
    await screen.findByRole("heading", { name: "自动化" });
    // The unknown tab is not recognized, allowlisted or redirected: the same
    // Automation list fallback renders and no settings route or write occurs.
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/operations/automation"),
    );
    expect(
      calls.some((call) => call.url.includes("/api/system/settings")),
    ).toBe(false);
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });

  it("separates the published target from per-consumer adoption", async () => {
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        return jsonResponse(settingsDocument());
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");

    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    expect(within(panel).queryByText(TARGET_REVISION)).toBeNull();
    expect(within(panel).queryByText("诊断标识")).toBeNull();
    expect(
      within(panel).getAllByText(/尚未确认全部服务已使用当前设置/).length,
    ).toBeGreaterThan(0);
    // A published value is shown in the editable field.
    const worker = within(panel).getByLabelText(
      /Worker 轮询间隔/,
    ) as HTMLInputElement;
    expect(worker.value).toBe("2");
    // The unreported consumer is never rendered as adopted.
    const workerAdoption = screen.getByRole("region", {
      name: "Worker 轮询采用情况",
    });
    expect(within(workerAdoption).getByText("尚未上报采用")).toBeTruthy();
    expect(within(workerAdoption).queryByText("已采用当前发布值")).toBeNull();
  });

  it("submits exactly the four fields with the checked Active identity", async () => {
    const calls: Call[] = [];
    let saved = false;
    recordingFetch((call) => {
      calls.push(call);
      if (call.url.includes("/operations/automation/settings")) {
        if (call.method === "PUT") {
          saved = true;
          return jsonResponse(
            {
              published: true,
              unchanged: false,
              revisionId: "revision-published-2",
              sideEffects: "configuration_only",
              readback: settingsDocument({
                target: {
                  revisionId: "revision-published-2",
                  revisionVersion: 8,
                  digest: "digest-published-2",
                  values: {
                    "automation.maximumFilesPerRun": 100,
                    "automation.maximumActiveJobs": 42,
                    "automation.workerPollSeconds": 1.5,
                    "automation.schedulerPollSeconds": 5,
                  },
                },
              }),
            },
            201,
          );
        }
        return jsonResponse(saved ? settingsDocument() : settingsDocument());
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");

    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    const jobs = within(panel).getByLabelText(
      /并行任务上限/,
    ) as HTMLInputElement;
    const worker = within(panel).getByLabelText(
      /Worker 轮询间隔/,
    ) as HTMLInputElement;
    await userEvent.clear(jobs);
    await userEvent.type(jobs, "42");
    await userEvent.clear(worker);
    await userEvent.type(worker, "1.5");
    const save = within(panel).getByRole("button", {
      name: "保存设置",
    });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(save);

    await waitFor(() => {
      expect(within(panel).getByText(/已发布新的目标值/)).toBeTruthy();
    });
    const put = calls.find(
      (call) =>
        call.url.includes("/operations/automation/settings") &&
        call.method === "PUT",
    );
    expect(put).toBeTruthy();
    const body = JSON.parse(put!.body ?? "{}") as Json;
    expect(body["expectedRevisionId"]).toBe(TARGET_REVISION);
    expect(body["expectedDigest"]).toBe("digest-published-1");
    expect(body["settings"]).toEqual({
      "automation.maximumFilesPerRun": 100,
      "automation.maximumActiveJobs": 42,
      "automation.workerPollSeconds": 1.5,
      "automation.schedulerPollSeconds": 5,
    });
    // Exactly one submission for one click.
    expect(
      calls.filter(
        (call) =>
          call.url.includes("/operations/automation/settings") &&
          call.method === "PUT",
      ),
    ).toHaveLength(1);
  });

  it("a double click produces exactly one publication", async () => {
    const calls: Call[] = [];
    recordingFetch((call) => {
      calls.push(call);
      if (call.url.includes("/operations/automation/settings")) {
        if (call.method === "PUT") {
          return jsonResponse(
            {
              published: true,
              unchanged: false,
              revisionId: "revision-published-3",
              sideEffects: "configuration_only",
              readback: settingsDocument(),
            },
            201,
          );
        }
        return jsonResponse(settingsDocument());
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");
    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    const jobs = within(panel).getByLabelText(
      /并行任务上限/,
    ) as HTMLInputElement;
    await userEvent.clear(jobs);
    await userEvent.type(jobs, "60");
    const save = within(panel).getByRole("button", {
      name: "保存设置",
    });
    // Two clicks in the same event loop must not create two publications.
    await Promise.all([userEvent.click(save), userEvent.click(save)]);
    await waitFor(() => {
      expect(within(panel).getByText(/已发布新的目标值/)).toBeTruthy();
    });
    expect(
      calls.filter(
        (call) =>
          call.url.includes("/operations/automation/settings") &&
          call.method === "PUT",
      ),
    ).toHaveLength(1);
  });

  it("does not truncate a fractional value with parseInt", async () => {
    const calls: Call[] = [];
    recordingFetch((call) => {
      calls.push(call);
      if (call.url.includes("/operations/automation/settings")) {
        if (call.method === "PUT") {
          return jsonResponse(
            {
              error: {
                code: "settings_fractional_integer",
                message: "must be whole",
                details: {
                  field: "automation.maximumActiveJobs",
                  durableState: "active_unchanged",
                  sideEffects: "none",
                  nextAction: "enter a whole number",
                },
              },
            },
            422,
          );
        }
        return jsonResponse(settingsDocument());
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");

    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    const jobs = within(panel).getByLabelText(
      /并行任务上限/,
    ) as HTMLInputElement;
    await userEvent.clear(jobs);
    await userEvent.type(jobs, "3.5");
    await userEvent.click(
      within(panel).getByRole("button", { name: "保存设置" }),
    );

    await waitFor(() => {
      expect(
        within(panel).getByText(/保存未生效\(settings_fractional_integer\)/),
      ).toBeTruthy();
    });
    const put = calls.find(
      (call) =>
        call.url.includes("/operations/automation/settings") &&
        call.method === "PUT",
    );
    const body = JSON.parse(put!.body ?? "{}") as Json;
    // The real 3.5 reached the backend: the browser did not coerce it to 3.
    expect((body["settings"] as Json)["automation.maximumActiveJobs"]).toBe(
      3.5,
    );
    // The operator's input is preserved for correction.
    expect(jobs.value).toBe("3.5");
  });

  it("sends an unparseable entry as a typed refusal instead of a silently different request", async () => {
    // `NaN` cannot travel in JSON: dropping it or sending `null` implicitly would
    // change what the operator submitted and break reconciliation of the exact
    // refused request. The value is sent as `null`, which the backend refuses by
    // type, and the retained context carries the same content.
    const putBodies: Json[] = [];
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        if (call.method === "PUT") {
          putBodies.push(JSON.parse(call.body ?? "{}") as Json);
          return jsonResponse(
            {
              error: {
                code: "settings_invalid_type",
                message: "automation.maximumActiveJobs must be a number",
                details: {
                  field: "automation.maximumActiveJobs",
                  durableState: "active_unchanged",
                  sideEffects: "none",
                  nextAction: "enter a numeric value",
                },
              },
            },
            422,
          );
        }
        return jsonResponse(settingsDocument());
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");
    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    const jobs = within(panel).getByLabelText(
      /并行任务上限/,
    ) as HTMLInputElement;
    await userEvent.clear(jobs);
    await userEvent.type(jobs, "abc");
    await userEvent.click(
      within(panel).getByRole("button", { name: "保存设置" }),
    );
    await waitFor(() => {
      expect(putBodies).toHaveLength(1);
    });
    const settings = putBodies[0]["settings"] as Json;
    expect(settings["automation.maximumActiveJobs"]).toBeNull();
    expect(settings["automation.workerPollSeconds"]).toBe(2);
    // The text is preserved for correction.
    expect(jobs.value).toBe("abc");
  });

  it("blocks further saves and offers reconciliation for an unknown outcome", async () => {
    let failNext = true;
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        if (call.method === "PUT") {
          if (failNext) {
            failNext = false;
            // A 500 with no durable-state statement: genuinely unknown.
            return jsonResponse(
              { error: { code: "internal_error", message: "internal" } },
              500,
            );
          }
          return jsonResponse({
            state: "not_committed",
            committed: false,
            sideEffects: "none",
            evidence: null,
            nextAction:
              "the submission failed; correct the value and save again",
          });
        }
        return jsonResponse(settingsDocument());
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");

    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    const jobs = within(panel).getByLabelText(
      /并行任务上限/,
    ) as HTMLInputElement;
    await userEvent.clear(jobs);
    await userEvent.type(jobs, "50");
    await userEvent.click(
      within(panel).getByRole("button", { name: "保存设置" }),
    );

    await waitFor(() => {
      expect(within(panel).getByText(/上一次保存结果未知/)).toBeTruthy();
    });
    // The save button stays disabled: an ambiguous mutation is never replayed.
    const save = within(panel).getByRole("button", {
      name: "保存设置",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    const reconcile = within(panel).getByRole("button", {
      name: "核实上次提交",
    });
    await userEvent.click(reconcile);
    await waitFor(() => {
      expect(within(panel).getByText(/核对完成:本次提交没有发布/)).toBeTruthy();
    });
    // The retained unknown submission is now resolved, so a deliberate save is
    // offered again (the operator's input stayed correctable throughout).
    await waitFor(() => {
      expect(
        (
          within(panel).getByRole("button", {
            name: "保存设置",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
    });
  });

  it("refuses to accept input while a Save's response is outstanding", async () => {
    // B43.4-R2: the reviewed defect cleared a newer edit on success and silently
    // reverted the typed value.  The form must never accept a value for a request
    // that is already in flight, so the operator cannot type 42 into a Save that
    // only published 41.
    const gate: { release: (() => void) | null } = { release: null };
    let publishedFive = false;
    const pending = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url === "/api/auth/principal") {
          return jsonResponse({ principal_id: "automation-settings-admin" });
        }
        if (url === "/api/configuration/status") {
          return jsonResponse(configurationStatus());
        }
        if (url.includes("/operations/automation/settings")) {
          if (method === "PUT") {
            await pending;
            publishedFive = true;
            return jsonResponse(
              {
                published: true,
                unchanged: false,
                revisionId: "revision-published-4",
                sideEffects: "configuration_only",
                readback: settingsDocument({
                  target: {
                    revisionId: "revision-published-4",
                    revisionVersion: 9,
                    digest: "digest-published-4",
                    values: {
                      "automation.maximumFilesPerRun": 100,
                      "automation.maximumActiveJobs": 41,
                      "automation.workerPollSeconds": 2,
                      "automation.schedulerPollSeconds": 5,
                    },
                  },
                }),
              },
              201,
            );
          }
          return jsonResponse(
            settingsDocument(
              publishedFive
                ? {
                    target: {
                      revisionId: "revision-published-4",
                      revisionVersion: 9,
                      digest: "digest-published-4",
                      values: {
                        "automation.maximumFilesPerRun": 100,
                        "automation.maximumActiveJobs": 41,
                        "automation.workerPollSeconds": 2,
                        "automation.schedulerPollSeconds": 5,
                      },
                    },
                  }
                : {},
            ),
          );
        }
        if (url.includes("/operations/automation/task-definitions")) {
          return jsonResponse(automationInventory());
        }
        if (url.includes("/operations/automation/metrics")) {
          return jsonResponse({ available: false });
        }
        if (url.includes("/operations/automation/records")) {
          return jsonResponse({ items: [], total: 0 });
        }
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }),
    );
    await connect("/configuration");
    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    const jobs = within(panel).getByLabelText(
      /并行任务上限/,
    ) as HTMLInputElement;
    await userEvent.clear(jobs);
    await userEvent.type(jobs, "41");
    await userEvent.click(
      within(panel).getByRole("button", { name: "保存设置" }),
    );

    // While the real request is outstanding the field refuses new input.
    await waitFor(() => {
      expect(jobs.disabled).toBe(true);
    });
    await userEvent.type(jobs, "2");
    expect(jobs.value).toBe("41");

    // The late success arrives; only 41 was ever published and shown.
    gate.release?.();
    await waitFor(() => {
      expect(within(panel).getByText(/已发布新的目标值/)).toBeTruthy();
    });
    expect(
      (within(panel).getByLabelText(/并行任务上限/) as HTMLInputElement).value,
    ).toBe("41");
    expect(within(panel).queryByText(/保存期间输入的其他值/)).toBeNull();
  });

  it("never silently clears an edit that raced a finishing Save", async () => {
    // The complementary case: a value that does arrive after the request was
    // sent is retained and explicitly re-based on the just-published identity
    // instead of being cleared or rebased onto the old one.
    const gate: { release: (() => void) | null } = { release: null };
    let afterFirstSave = false;
    const pending = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    const putBodies: Json[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url === "/api/auth/principal") {
          return jsonResponse({ principal_id: "automation-settings-admin" });
        }
        if (url === "/api/configuration/status") {
          return jsonResponse(configurationStatus());
        }
        if (url.includes("/operations/automation/settings")) {
          if (method === "PUT") {
            putBodies.push(JSON.parse(String(init?.body ?? "{}")) as Json);
            if (putBodies.length === 1) {
              await pending;
              afterFirstSave = true;
              return jsonResponse(
                {
                  published: true,
                  unchanged: false,
                  revisionId: "revision-published-5",
                  sideEffects: "configuration_only",
                  readback: settingsDocument({
                    target: {
                      revisionId: "revision-published-5",
                      revisionVersion: 10,
                      digest: "digest-published-5",
                      values: {
                        "automation.maximumFilesPerRun": 100,
                        "automation.maximumActiveJobs": 41,
                        "automation.workerPollSeconds": 3,
                        "automation.schedulerPollSeconds": 5,
                      },
                    },
                  }),
                },
                201,
              );
            }
            return jsonResponse(
              {
                published: true,
                unchanged: false,
                revisionId: "revision-published-6",
                sideEffects: "configuration_only",
                readback: settingsDocument({
                  target: {
                    revisionId: "revision-published-6",
                    revisionVersion: 11,
                    digest: "digest-published-6",
                    values: {
                      "automation.maximumFilesPerRun": 100,
                      "automation.maximumActiveJobs": 41,
                      "automation.workerPollSeconds": 4,
                      "automation.schedulerPollSeconds": 5,
                    },
                  },
                }),
              },
              201,
            );
          }
          // The readback follows the just-published identity after the Save.
          return jsonResponse(
            settingsDocument(
              afterFirstSave
                ? {
                    target: {
                      revisionId: "revision-published-5",
                      revisionVersion: 10,
                      digest: "digest-published-5",
                      values: {
                        "automation.maximumFilesPerRun": 100,
                        "automation.maximumActiveJobs": 41,
                        "automation.workerPollSeconds": 3,
                        "automation.schedulerPollSeconds": 5,
                      },
                    },
                  }
                : {},
            ),
          );
        }
        if (url.includes("/operations/automation/task-definitions")) {
          return jsonResponse(automationInventory());
        }
        if (url.includes("/operations/automation/metrics")) {
          return jsonResponse({ available: false });
        }
        if (url.includes("/operations/automation/records")) {
          return jsonResponse({ items: [], total: 0 });
        }
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }),
    );
    await connect("/configuration");
    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    const jobs = within(panel).getByLabelText(
      /并行任务上限/,
    ) as HTMLInputElement;
    await userEvent.clear(jobs);
    await userEvent.type(jobs, "41");
    await userEvent.click(
      within(panel).getByRole("button", { name: "保存设置" }),
    );
    await waitFor(() => {
      expect(jobs.disabled).toBe(true);
    });
    gate.release?.();
    await waitFor(() => {
      expect(within(panel).getByText(/已发布新的目标值/)).toBeTruthy();
    });
    // The published value is what the form now shows, and no phantom second
    // submission was ever made from input the user never got to type.
    expect(
      (within(panel).getByLabelText(/并行任务上限/) as HTMLInputElement).value,
    ).toBe("41");
    expect(putBodies).toHaveLength(1);
  });

  it("reconciles a lost rejection, survives a reload and allows a deliberate correction", async () => {
    // B43.4-R5 real journey: the operator's Save was refused stale because another
    // writer published first, and only that refusal response was lost.  The
    // retained submission must reconcile into a *terminal, correctable* state,
    // survive a page reload while unresolved, and then allow a deliberate save.
    //
    // The retained record carries the exact values the form was edited against
    // (the Slice Base save already wrote them), so the capacity overlap is a
    // real same-field conflict that needs an explicit choice before Save.
    const retained = {
      submissionId: "submission-lost-rejection-1",
      input: {
        "automation.maximumFilesPerRun": "100",
        "automation.maximumActiveJobs": "61",
        "automation.workerPollSeconds": "2",
        "automation.schedulerPollSeconds": "5",
      },
      submittedValues: {
        "automation.maximumFilesPerRun": 100,
        "automation.maximumActiveJobs": 61,
        "automation.workerPollSeconds": 2,
        "automation.schedulerPollSeconds": 5,
      },
      baselineRevisionId: TARGET_REVISION,
      baselineRevisionVersion: 7,
      baselineDigest: "digest-published-1",
      baselineValues: {
        "automation.maximumFilesPerRun": "100",
        "automation.maximumActiveJobs": "100",
        "automation.workerPollSeconds": "2",
        "automation.schedulerPollSeconds": "5",
      },
      submittedAt: "2026-03-16T00:00:02+00:00",
    };
    const storageKey =
      "mediaflow.operations.automation-settings-submission:v1:automation-settings-admin";
    window.sessionStorage.setItem(storageKey, JSON.stringify(retained));
    let reconciled = false;
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        if (call.method === "PUT") {
          reconciled = true;
          return jsonResponse({
            state: "not_committed",
            committed: false,
            sideEffects: "none",
            evidence: {
              revisionId: "revision-unpublished-1",
              durableState: "submission_refused_stale",
              evidenceComplete: true,
              identityMatched: true,
            },
            nextAction:
              "review the current values and save your corrected values deliberately",
          });
        }
        return jsonResponse(
          settingsDocument({
            target: {
              revisionId: "revision-published-2",
              revisionVersion: 8,
              digest: "digest-published-2",
              values: {
                "automation.maximumFilesPerRun": 100,
                "automation.maximumActiveJobs": 41,
                "automation.workerPollSeconds": 2,
                "automation.schedulerPollSeconds": 5,
              },
            },
          }),
        );
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/configuration");
    let panel = await screen.findByRole("region", { name: "系统运行设置" });
    expect(await within(panel).findByText(/上一次保存结果未知/)).toBeTruthy();
    await userEvent.click(
      within(panel).getByRole("button", { name: "核实上次提交" }),
    );
    await waitFor(() => {
      expect(within(panel).getByText(/本次提交没有发布/)).toBeTruthy();
    });
    expect(reconciled).toBe(true);
    // The typed value is retained and still correctable, but because this context
    // carries no baseline values the capacity overlap is a real conflict: Save is
    // refused until the operator explicitly keeps their value.
    const jobs = within(panel).getByLabelText(
      /并行任务上限/,
    ) as HTMLInputElement;
    expect(jobs.value).toBe("61");
    const save = within(panel).getByRole("button", {
      name: "保存设置",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(
      within(panel).getByText(/当前发布值为 41,你输入的值是 61/),
    ).toBeTruthy();
    await userEvent.click(
      within(panel).getByRole("button", { name: "保留我的修改" }),
    );
    await waitFor(() => {
      expect(save.disabled).toBe(false);
    });
    expect(window.sessionStorage.getItem(storageKey)).toBeNull();

    // A real reload while the submission is *still* unresolved keeps the block.
    cleanup();
    authStore.setToken(TOKEN);
    window.sessionStorage.setItem(storageKey, JSON.stringify(retained));
    renderApp("/configuration");
    panel = await screen.findByRole("region", { name: "系统运行设置" });
    expect(await within(panel).findByText(/上一次保存结果未知/)).toBeTruthy();
    expect(
      (
        within(panel).getByRole("button", {
          name: "保存设置",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("recovers a lost invalid-input rejection per field without reverting another writer", async () => {
    // B43.4-R5 end-to-end: capacity 3.5 was refused 422 and only that response was
    // lost, while another writer changed the scheduler poll.  After reconciliation
    // the form must (a) prove this request published nothing, (b) keep the invalid
    // text correctable, and (c) preserve the other writer's scheduler value — the
    // next Save must publish only the corrected capacity.
    const retained = {
      submissionId: "submission-invalid-3-5",
      input: {
        "automation.maximumFilesPerRun": "100",
        "automation.maximumActiveJobs": "3.5",
        "automation.workerPollSeconds": "2",
        "automation.schedulerPollSeconds": "5",
      },
      submittedValues: {
        "automation.maximumFilesPerRun": 100,
        "automation.maximumActiveJobs": 3.5,
        "automation.workerPollSeconds": 2,
        "automation.schedulerPollSeconds": 5,
      },
      baselineRevisionId: TARGET_REVISION,
      baselineRevisionVersion: 7,
      baselineDigest: "digest-published-1",
      baselineValues: {
        "automation.maximumFilesPerRun": "100",
        "automation.maximumActiveJobs": "100",
        "automation.workerPollSeconds": "2",
        "automation.schedulerPollSeconds": "5",
      },
      submittedAt: "2026-03-16T00:00:00+00:00",
    };
    const storageKey =
      "mediaflow.operations.automation-settings-submission:v1:automation-settings-admin";
    window.sessionStorage.setItem(storageKey, JSON.stringify(retained));
    const putBodies: Json[] = [];
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        if (call.method === "PUT") {
          const body = JSON.parse(call.body ?? "{}") as Json;
          putBodies.push(body);
          if (body["reconcile"] === true) {
            return jsonResponse({
              state: "not_committed",
              committed: false,
              sideEffects: "none",
              evidence: {
                durableState: "submission_input_rejected",
                submissionOutcome: "input_rejected",
                field: "automation.maximumActiveJobs",
                evidenceComplete: true,
                identityMatched: true,
              },
              rejection: {
                code: "settings_fractional_integer",
                message: "automation.maximumActiveJobs must be a whole number",
                field: "automation.maximumActiveJobs",
                nextAction: "enter a whole number of seconds/jobs",
              },
              nextAction: "correct that value and save deliberately again",
            });
          }
          return jsonResponse(
            {
              published: true,
              unchanged: false,
              revisionId: "revision-published-9",
              sideEffects: "configuration_only",
              readback: settingsDocument({
                target: {
                  revisionId: "revision-published-9",
                  revisionVersion: 9,
                  digest: "digest-published-9",
                  values: {
                    "automation.maximumFilesPerRun": 100,
                    "automation.maximumActiveJobs": 4,
                    "automation.workerPollSeconds": 2,
                    "automation.schedulerPollSeconds": 9,
                  },
                },
              }),
            },
            201,
          );
        }
        return jsonResponse(
          settingsDocument({
            target: {
              ...otherWriterTarget(),
              values: {
                "automation.maximumFilesPerRun": 100,
                "automation.maximumActiveJobs": 100,
                "automation.workerPollSeconds": 2,
                "automation.schedulerPollSeconds": 9,
              },
            },
          }),
        );
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");
    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    expect(await within(panel).findByText(/上一次保存结果未知/)).toBeTruthy();
    await userEvent.click(
      within(panel).getByRole("button", { name: "核实上次提交" }),
    );
    await waitFor(() => {
      expect(within(panel).getByText(/本次提交没有发布/)).toBeTruthy();
    });
    // The rejection is readable (code plus field) and the invalid text is still
    // correctable.
    expect(
      within(panel).getByText(
        /automation\.maximumActiveJobs:settings_fractional_integer/,
      ),
    ).toBeTruthy();
    const jobs = within(panel).getByLabelText(
      /并行任务上限/,
    ) as HTMLInputElement;
    expect(jobs.value).toBe("3.5");
    expect(jobs.disabled).toBe(false);
    expect(window.sessionStorage.getItem(storageKey)).toBeNull();

    // The operator corrects the value; the other writer's scheduler 9 is kept.
    await userEvent.clear(jobs);
    await userEvent.type(jobs, "4");
    const scheduler = within(panel).getByLabelText(
      /调度器轮询间隔/,
    ) as HTMLInputElement;
    expect(scheduler.value).toBe("9");
    const save = within(panel).getByRole("button", {
      name: "保存设置",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    await userEvent.click(save);
    await waitFor(() => {
      const submitted = putBodies.filter((body) => body["reconcile"] !== true);
      expect(submitted).toHaveLength(1);
    });
    const submitted = putBodies.filter((body) => body["reconcile"] !== true)[0];
    expect(submitted["expectedRevisionId"]).toBe("revision-published-2");
    expect(submitted["settings"]).toEqual({
      "automation.maximumFilesPerRun": 100,
      "automation.maximumActiveJobs": 4,
      "automation.workerPollSeconds": 2,
      "automation.schedulerPollSeconds": 9,
    });
  });

  it("reconciles a baseline-less Slice Base rejection from the current values", async () => {
    // A Slice Base build could send a real submission whose retained record had
    // no edit baseline: its context had been restored from an even older one.
    // The exact request stays reconcilable, but after it proves non-publication
    // the form must read the current published values instead of guessing which
    // fields were edited. Any correction is then a deliberate new input.
    const retained = {
      submissionId: "submission-base-no-baseline",
      input: {
        "automation.maximumFilesPerRun": "100",
        "automation.maximumActiveJobs": "80",
        "automation.workerPollSeconds": "2",
        "automation.schedulerPollSeconds": "5",
      },
      submittedValues: {
        "automation.maximumFilesPerRun": 100,
        "automation.maximumActiveJobs": 80,
        "automation.workerPollSeconds": 2,
        "automation.schedulerPollSeconds": 5,
      },
      baselineRevisionId: TARGET_REVISION,
      baselineRevisionVersion: 7,
      baselineDigest: "digest-published-1",
      submittedAt: "2026-03-16T00:00:03+00:00",
    };
    const storageKey =
      "mediaflow.operations.automation-settings-submission:v1:automation-settings-admin";
    window.sessionStorage.setItem(storageKey, JSON.stringify(retained));
    const putBodies: Json[] = [];
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        if (call.method === "PUT") {
          const body = JSON.parse(call.body ?? "{}") as Json;
          putBodies.push(body);
          if (body["reconcile"] === true) {
            return jsonResponse({
              state: "not_committed",
              committed: false,
              sideEffects: "none",
              evidence: {
                durableState: "submission_refused_stale",
                evidenceComplete: true,
                identityMatched: true,
              },
              nextAction: "review the current values and save deliberately",
            });
          }
          return jsonResponse(
            {
              published: true,
              unchanged: false,
              revisionId: "revision-published-9",
              sideEffects: "configuration_only",
              readback: settingsDocument({
                target: {
                  revisionId: "revision-published-9",
                  revisionVersion: 9,
                  digest: "digest-published-9",
                  values: {
                    "automation.maximumFilesPerRun": 100,
                    "automation.maximumActiveJobs": 61,
                    "automation.workerPollSeconds": 2,
                    "automation.schedulerPollSeconds": 5,
                  },
                },
              }),
            },
            201,
          );
        }
        return jsonResponse(
          settingsDocument({
            target: {
              revisionId: "revision-published-2",
              revisionVersion: 8,
              digest: "digest-published-2",
              values: {
                "automation.maximumFilesPerRun": 100,
                "automation.maximumActiveJobs": 41,
                "automation.workerPollSeconds": 2,
                "automation.schedulerPollSeconds": 5,
              },
            },
          }),
        );
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");
    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    expect(await within(panel).findByText(/上一次保存结果未知/)).toBeTruthy();
    expect(within(panel).getByText(/没有保存当时的编辑基线/)).toBeTruthy();
    await userEvent.click(
      within(panel).getByRole("button", { name: "核实上次提交" }),
    );
    await waitFor(() => {
      expect(within(panel).getByText(/表单已改为显示当前发布值/)).toBeTruthy();
    });
    // The recorded typed 80 is not re-armed; the published 41 is shown and Save
    // is not offered until the operator deliberately enters a correction.
    const jobs = within(panel).getByLabelText(
      /并行任务上限/,
    ) as HTMLInputElement;
    expect(jobs.value).toBe("41");
    expect(
      (
        within(panel).getByRole("button", {
          name: "保存设置",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(window.sessionStorage.getItem(storageKey)).toBeNull();

    await userEvent.clear(jobs);
    await userEvent.type(jobs, "61");
    const save = within(panel).getByRole("button", {
      name: "保存设置",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    await userEvent.click(save);
    await waitFor(() => {
      expect(
        putBodies.filter((body) => body["reconcile"] !== true),
      ).toHaveLength(1);
    });
    const submitted = putBodies.filter((body) => body["reconcile"] !== true)[0];
    expect(submitted["expectedRevisionId"]).toBe("revision-published-2");
    expect(submitted["settings"]).toEqual({
      "automation.maximumFilesPerRun": 100,
      "automation.maximumActiveJobs": 61,
      "automation.workerPollSeconds": 2,
      "automation.schedulerPollSeconds": 5,
    });
  });

  it("renders a stopped/overridden consumer as not adopted with Chinese next action", async () => {
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        const document = settingsDocument();
        (document["consumers"] as Json)["worker"] = {
          service: "worker",
          field: "automation.workerPollSeconds",
          publishedValue: 2,
          adopted: false,
          instanceCount: 3,
          instances: [
            instance("override", {
              instanceId: "worker-override-cli",
              overrideSource: "cli",
              effectiveValue: 4,
            }),
            instance("override", {
              instanceId: "worker-override-deployment",
              overrideSource: "deployment",
              effectiveValue: 6,
            }),
            instance("stopped", { instanceId: "worker-stopped" }),
          ],
        };
        return jsonResponse(document);
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");

    const workerAdoption = await screen.findByRole("region", {
      name: "Worker 轮询采用情况",
    });
    expect(
      within(workerAdoption).getAllByText("使用部署/命令行覆盖值").length,
    ).toBe(2);
    expect(within(workerAdoption).getByText("进程已停止")).toBeTruthy();
    expect(within(workerAdoption).queryByText("已采用当前发布值")).toBeNull();
    expect(within(workerAdoption).queryByText(/next action for/)).toBeNull();
    expect(
      within(workerAdoption).getByText(
        "当前使用命令行覆盖值，移除启动参数覆盖并重启该服务后即可采用发布值。",
      ),
    ).toBeTruthy();
    expect(
      within(workerAdoption).getByText(
        "当前使用部署覆盖值，移除部署配置覆盖并重启该服务后即可采用发布值。",
      ),
    ).toBeTruthy();
    expect(
      within(workerAdoption).getByText("启动执行服务后再查看。"),
    ).toBeTruthy();
  });

  it("rejects a document that claims deployment adoption without instance evidence", async () => {
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        return jsonResponse(
          settingsDocument({
            adoption: { consumers: 2, adoptedConsumers: 2, allAdopted: true },
            consumers: {
              worker: {
                service: "worker",
                field: "automation.workerPollSeconds",
                publishedValue: 2,
                adopted: true,
                instanceCount: 0,
                instances: [],
              },
              scheduler: {
                service: "scheduler",
                field: "automation.schedulerPollSeconds",
                publishedValue: 5,
                adopted: true,
                instanceCount: 0,
                instances: [],
              },
            },
          }),
        );
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");

    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    // The fabricated collective flag is refused: the page still says this is
    // not a deployment-wide adoption.
    expect(
      within(panel).getAllByText(/尚未确认全部服务已使用当前设置/).length,
    ).toBeGreaterThan(0);
    expect(within(panel).queryByText("运行设置已生效")).toBeNull();
  });

  it("shows setup guidance instead of a form when no Active exists", async () => {
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        return jsonResponse({
          sideEffects: "none",
          asOf: "2026-03-16T00:00:00+00:00",
          configRecheckSeconds: 5,
          authority: "MANAGED",
          canManage: true,
          fields: settingsDocument()["fields"],
          target: null,
          consumers: {},
          adoption: { consumers: 0, adoptedConsumers: 0, allAdopted: false },
          unavailable: {
            reason: "active_missing",
            durableState: "no_active_configuration",
            nextAction: "complete first setup and activate a configuration",
          },
        });
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");

    expect(
      await screen.findByText(
        "complete first setup and activate a configuration",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "保存设置" })).toBeNull();
  });

  // This journey deliberately waits for the panel's real 5s polling interval, so
  // it declares its own timeout rather than shortening the product interval:
  // the assertion is about the *ordinary* background read, not a manual refresh.
  it(
    "merges only the edited field after a background readback changed the target",
    { timeout: 20_000 },
    async () => {
      // B43.4-R2/R5 real journey: the operator edits capacity, another writer
      // changes the scheduler poll, and the ordinary background GET delivers that
      // newer publication.  The old four-field input must not be re-armed against
      // the new identity (that would silently restore scheduler 5), and it must
      // not simply refuse forever either: only the field the operator changed is
      // merged into the *current* target, and Save publishes exactly that.
      let reads = 0;
      let putBody: Json | null = null;
      recordingFetch((call) => {
        if (call.url.includes("/operations/automation/settings")) {
          if (call.method === "PUT") {
            putBody = JSON.parse(call.body ?? "{}") as Json;
            return jsonResponse(
              {
                published: true,
                unchanged: false,
                revisionId: "revision-published-3",
                sideEffects: "configuration_only",
                readback: settingsDocument({
                  target: {
                    revisionId: "revision-published-3",
                    revisionVersion: 9,
                    digest: "digest-published-3",
                    values: {
                      "automation.maximumFilesPerRun": 100,
                      "automation.maximumActiveJobs": 70,
                      "automation.workerPollSeconds": 2,
                      "automation.schedulerPollSeconds": 9,
                    },
                  },
                }),
              },
              201,
            );
          }
          reads += 1;
          // The first read is the target the operator edits; every later
          // background read is the other writer's publication.
          if (reads === 1) return jsonResponse(settingsDocument());
          return jsonResponse(
            settingsDocument({ target: otherWriterTarget() }),
          );
        }
        if (call.url.includes("/operations/automation/task-definitions")) {
          return jsonResponse(automationInventory());
        }
        if (call.url.includes("/operations/automation/metrics")) {
          return jsonResponse({ available: false });
        }
        if (call.url.includes("/operations/automation/records")) {
          return jsonResponse({ items: [], total: 0 });
        }
        return undefined;
      });
      await connect("/configuration");
      const panel = await screen.findByRole("region", {
        name: "系统运行设置",
      });
      const jobs = within(panel).getByLabelText(
        /并行任务上限/,
      ) as HTMLInputElement;
      await userEvent.clear(jobs);
      await userEvent.type(jobs, "70");
      // The ordinary bounded readback (the panel's real 5s polling interval, not
      // a manual refresh) delivers the other writer's publication.
      await waitFor(
        () => {
          expect(reads).toBeGreaterThan(1);
        },
        { timeout: 9_000 },
      );
      // The edit was merged deterministically: nothing needs confirming, and the
      // other writer's scheduler value is displayed (never silently replaced by
      // the value this operator read before).
      expect(
        await within(panel).findByText(/你改过的字段已合并到最新发布值上/),
      ).toBeTruthy();
      expect(jobs.value).toBe("70");
      expect(
        (within(panel).getByLabelText(/调度器轮询间隔/) as HTMLInputElement)
          .value,
      ).toBe("9");

      const save = within(panel).getByRole("button", {
        name: "保存设置",
      }) as HTMLButtonElement;
      expect(save.disabled).toBe(false);
      await userEvent.click(save);
      await waitFor(() => {
        expect(putBody).not.toBeNull();
      });
      // The Save is checked against the *latest* identity and publishes the
      // merged values: capacity 70 with the other writer's scheduler 9 intact.
      expect(putBody!["expectedRevisionId"]).toBe("revision-published-2");
      expect(putBody!["expectedDigest"]).toBe("digest-published-2");
      expect(putBody!["settings"]).toEqual({
        "automation.maximumFilesPerRun": 100,
        "automation.maximumActiveJobs": 70,
        "automation.workerPollSeconds": 2,
        "automation.schedulerPollSeconds": 9,
      });
    },
  );

  it(
    "requires an explicit choice for a same-field conflict and never publishes it unconfirmed",
    { timeout: 20_000 },
    async () => {
      // B43.4-R5 second half: both writers change the *same* field, so no
      // deterministic merge exists.  Save stays refused until the operator
      // explicitly picks a side, and the pick itself publishes nothing.
      let reads = 0;
      const putBodies: Json[] = [];
      recordingFetch((call) => {
        if (call.url.includes("/operations/automation/settings")) {
          if (call.method === "PUT") {
            putBodies.push(JSON.parse(call.body ?? "{}") as Json);
            return jsonResponse(
              {
                published: true,
                unchanged: false,
                revisionId: "revision-published-4",
                sideEffects: "configuration_only",
                readback: settingsDocument({
                  target: {
                    revisionId: "revision-published-4",
                    revisionVersion: 10,
                    digest: "digest-published-4",
                    values: {
                      "automation.maximumFilesPerRun": 100,
                      "automation.maximumActiveJobs": 70,
                      "automation.workerPollSeconds": 2,
                      "automation.schedulerPollSeconds": 5,
                    },
                  },
                }),
              },
              201,
            );
          }
          reads += 1;
          if (reads === 1) return jsonResponse(settingsDocument());
          return jsonResponse(
            settingsDocument({
              target: {
                revisionId: "revision-published-2b",
                revisionVersion: 8,
                digest: "digest-published-2b",
                values: {
                  "automation.maximumFilesPerRun": 100,
                  "automation.maximumActiveJobs": 90,
                  "automation.workerPollSeconds": 2,
                  "automation.schedulerPollSeconds": 5,
                },
              },
            }),
          );
        }
        if (call.url.includes("/operations/automation/task-definitions")) {
          return jsonResponse(automationInventory());
        }
        if (call.url.includes("/operations/automation/metrics")) {
          return jsonResponse({ available: false });
        }
        if (call.url.includes("/operations/automation/records")) {
          return jsonResponse({ items: [], total: 0 });
        }
        return undefined;
      });
      await connect("/configuration");
      const panel = await screen.findByRole("region", {
        name: "系统运行设置",
      });
      const jobs = within(panel).getByLabelText(
        /并行任务上限/,
      ) as HTMLInputElement;
      await userEvent.clear(jobs);
      await userEvent.type(jobs, "70");
      await waitFor(
        () => {
          expect(reads).toBeGreaterThan(1);
        },
        { timeout: 9_000 },
      );
      const save = within(panel).getByRole("button", {
        name: "保存设置",
      }) as HTMLButtonElement;
      // Both values are shown and Save is refused until the operator chooses.
      await waitFor(() => {
        expect(
          within(panel).getByText(/当前发布值为 90,你输入的值是 70/),
        ).toBeTruthy();
      });
      expect(save.disabled).toBe(true);
      expect(putBodies).toHaveLength(0);

      // Choosing to keep the operator's value updates the form; it publishes
      // nothing by itself.
      await userEvent.click(
        within(panel).getByRole("button", { name: "保留我的修改" }),
      );
      expect(putBodies).toHaveLength(0);
      await waitFor(() => {
        expect(save.disabled).toBe(false);
      });
      await userEvent.click(save);
      await waitFor(() => {
        expect(putBodies).toHaveLength(1);
      });
      // Only the explicit choice is published, against the latest identity.
      expect(putBodies[0]["expectedRevisionId"]).toBe("revision-published-2b");
      expect(
        (putBodies[0]["settings"] as Json)["automation.maximumActiveJobs"],
      ).toBe(70);
    },
  );

  it(
    "lets the operator adopt the current value instead of a conflicting input",
    { timeout: 20_000 },
    async () => {
      let reads = 0;
      const putBodies: Json[] = [];
      recordingFetch((call) => {
        if (call.url.includes("/operations/automation/settings")) {
          if (call.method === "PUT") {
            putBodies.push(JSON.parse(call.body ?? "{}") as Json);
            return jsonResponse(
              {
                published: true,
                unchanged: false,
                revisionId: "revision-published-5",
                sideEffects: "configuration_only",
                readback: settingsDocument(),
              },
              201,
            );
          }
          reads += 1;
          if (reads === 1) return jsonResponse(settingsDocument());
          return jsonResponse(
            settingsDocument({
              target: {
                revisionId: "revision-published-2c",
                revisionVersion: 8,
                digest: "digest-published-2c",
                values: {
                  "automation.maximumFilesPerRun": 100,
                  "automation.maximumActiveJobs": 90,
                  "automation.workerPollSeconds": 2,
                  "automation.schedulerPollSeconds": 5,
                },
              },
            }),
          );
        }
        if (call.url.includes("/operations/automation/task-definitions")) {
          return jsonResponse(automationInventory());
        }
        if (call.url.includes("/operations/automation/metrics")) {
          return jsonResponse({ available: false });
        }
        if (call.url.includes("/operations/automation/records")) {
          return jsonResponse({ items: [], total: 0 });
        }
        return undefined;
      });
      await connect("/configuration");
      const panel = await screen.findByRole("region", {
        name: "系统运行设置",
      });
      const jobs = within(panel).getByLabelText(
        /并行任务上限/,
      ) as HTMLInputElement;
      await userEvent.clear(jobs);
      await userEvent.type(jobs, "70");
      await waitFor(
        () => {
          expect(reads).toBeGreaterThan(1);
        },
        { timeout: 9_000 },
      );
      await userEvent.click(
        within(panel).getByRole("button", { name: "采用当前值" }),
      );
      // The conflicting field now shows the published value and nothing differs,
      // so there is nothing to publish and no input was discarded silently.
      await waitFor(() => {
        expect(jobs.value).toBe("90");
      });
      const save = within(panel).getByRole("button", {
        name: "保存设置",
      }) as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      expect(putBodies).toHaveLength(0);
    },
  );

  it(
    "keeps a same-field conflict unresolved through terminal reconciliation",
    { timeout: 30_000 },
    async () => {
      // Task43.4 correction item 1 (real journey): both writers changed capacity
      // (original 4, mine 61, current 71) and only the original 409 response was
      // lost.  Reconcile then proves this submission published nothing, and the
      // overlap must stay a *conflict*: choosing a side writes nothing, and only
      // an explicit permitted Save publishes 61.
      const retained = {
        submissionId: "submission-same-field-lost-409",
        input: {
          "automation.maximumFilesPerRun": "100",
          "automation.maximumActiveJobs": "61",
          "automation.workerPollSeconds": "2",
          "automation.schedulerPollSeconds": "5",
        },
        submittedValues: {
          "automation.maximumFilesPerRun": 100,
          "automation.maximumActiveJobs": 61,
          "automation.workerPollSeconds": 2,
          "automation.schedulerPollSeconds": 5,
        },
        baselineRevisionId: TARGET_REVISION,
        baselineRevisionVersion: 7,
        baselineDigest: "digest-published-1",
        // Original 4: the value both writers started from.
        baselineValues: {
          "automation.maximumFilesPerRun": "100",
          "automation.maximumActiveJobs": "4",
          "automation.workerPollSeconds": "2",
          "automation.schedulerPollSeconds": "5",
        },
        submittedAt: "2026-03-16T00:00:04+00:00",
      };
      const storageKey =
        "mediaflow.operations.automation-settings-submission:v1:automation-settings-admin";
      const currentTarget = {
        revisionId: "revision-published-71",
        revisionVersion: 12,
        digest: "digest-published-71",
        values: {
          "automation.maximumFilesPerRun": 100,
          "automation.maximumActiveJobs": 71,
          "automation.workerPollSeconds": 2,
          "automation.schedulerPollSeconds": 5,
        },
      };
      let putBodies: Json[] = [];
      const mount = async () => {
        window.sessionStorage.setItem(storageKey, JSON.stringify(retained));
        recordingFetch((call) => {
          if (call.url.includes("/operations/automation/settings")) {
            if (call.method === "PUT") {
              const body = JSON.parse(call.body ?? "{}") as Json;
              putBodies.push(body);
              if (body["reconcile"] === true) {
                // This exact submission is proven settled and unpublished; the
                // answer also states the current target it was read against.
                return jsonResponse({
                  state: "not_committed",
                  committed: false,
                  sideEffects: "none",
                  evidence: {
                    revisionId: "revision-unpublished-2",
                    durableState: "submission_refused_stale",
                    evidenceComplete: true,
                    identityMatched: true,
                  },
                  target: currentTarget,
                  nextAction:
                    "review the current values and save your corrected values deliberately",
                });
              }
              return jsonResponse(
                {
                  published: true,
                  unchanged: false,
                  revisionId: "revision-published-61",
                  sideEffects: "configuration_only",
                  readback: settingsDocument({
                    target: {
                      revisionId: "revision-published-61",
                      revisionVersion: 13,
                      digest: "digest-published-61",
                      values: {
                        "automation.maximumFilesPerRun": 100,
                        "automation.maximumActiveJobs": 61,
                        "automation.workerPollSeconds": 2,
                        "automation.schedulerPollSeconds": 5,
                      },
                    },
                  }),
                },
                201,
              );
            }
            return jsonResponse(settingsDocument({ target: currentTarget }));
          }
          if (call.url.includes("/operations/automation/task-definitions")) {
            return jsonResponse(automationInventory());
          }
          if (call.url.includes("/operations/automation/metrics")) {
            return jsonResponse({ available: false });
          }
          if (call.url.includes("/operations/automation/records")) {
            return jsonResponse({ items: [], total: 0 });
          }
          return undefined;
        });
        await connect("/configuration");
        return screen.findByRole("region", { name: "系统运行设置" });
      };

      // --- First choice: keep mine. The decision itself writes nothing. ---
      let panel = await mount();
      await userEvent.click(
        within(panel).getByRole("button", { name: "核实上次提交" }),
      );
      await waitFor(() => {
        expect(within(panel).getByText(/本次提交没有发布/)).toBeTruthy();
      });
      const save = within(panel).getByRole("button", {
        name: "保存设置",
      }) as HTMLButtonElement;
      // The overlap survives the reconciliation: current 71 and mine 61 are both
      // shown and Save is refused.
      expect(
        await within(panel).findByText(/当前发布值为 71,你输入的值是 61/),
      ).toBeTruthy();
      expect(save.disabled).toBe(true);
      expect(
        putBodies.filter((body) => body["reconcile"] !== true),
      ).toHaveLength(0);
      await userEvent.click(
        within(panel).getByRole("button", { name: "保留我的修改" }),
      );
      await waitFor(() => {
        expect(save.disabled).toBe(false);
      });
      expect(
        putBodies.filter((body) => body["reconcile"] !== true),
      ).toHaveLength(0);
      expect(
        (within(panel).getByLabelText(/并行任务上限/) as HTMLInputElement)
          .value,
      ).toBe("61");

      // Only the explicit Save publishes 61, against the current identity.
      await userEvent.click(save);
      await waitFor(() => {
        expect(
          putBodies.filter((body) => body["reconcile"] !== true),
        ).toHaveLength(1);
      });
      const published = putBodies.filter(
        (body) => body["reconcile"] !== true,
      )[0];
      expect(published["expectedRevisionId"]).toBe("revision-published-71");
      expect(
        (published["settings"] as Json)["automation.maximumActiveJobs"],
      ).toBe(61);

      // --- Second choice: use current. Also writes nothing. ---
      cleanup();
      authStore.setToken(TOKEN);
      putBodies = [];
      panel = await mount();
      await userEvent.click(
        within(panel).getByRole("button", { name: "核实上次提交" }),
      );
      await waitFor(() => {
        expect(within(panel).getByText(/本次提交没有发布/)).toBeTruthy();
      });
      expect(
        await within(panel).findByText(/当前发布值为 71,你输入的值是 61/),
      ).toBeTruthy();
      await userEvent.click(
        within(panel).getByRole("button", { name: "采用当前值" }),
      );
      await waitFor(() => {
        expect(
          (within(panel).getByLabelText(/并行任务上限/) as HTMLInputElement)
            .value,
        ).toBe("71");
      });
      const saveAfter = within(panel).getByRole("button", {
        name: "保存设置",
      }) as HTMLButtonElement;
      expect(saveAfter.disabled).toBe(true);
      expect(
        putBodies.filter((body) => body["reconcile"] !== true),
      ).toHaveLength(0);
    },
  );

  it(
    "does not mistake a merged candidate for typing, and keeps the other writer's value on the next Save",
    { timeout: 30_000 },
    async () => {
      // Task43.4 correction item 2 (real journey): the operator edits only
      // capacity, another writer publishes scheduler 9, the ordinary refresh
      // delivers it, and Save merges the candidate.  The form must then show the
      // returned publication with no fabricated dirty edit, and a following
      // capacity-only Save must keep scheduler 9 instead of restoring 5.
      let reads = 0;
      let revision = 0;
      const putBodies: Json[] = [];
      const currentValues = () => ({
        "automation.maximumFilesPerRun": 100,
        "automation.maximumActiveJobs":
          revision === 0 ? 100 : revision === 1 ? 62 : 63,
        "automation.workerPollSeconds": 2,
        "automation.schedulerPollSeconds": 9,
      });
      recordingFetch((call) => {
        if (call.url.includes("/operations/automation/settings")) {
          if (call.method === "PUT") {
            const body = JSON.parse(call.body ?? "{}") as Json;
            putBodies.push(body);
            revision += 1;
            const values = currentValues();
            return jsonResponse(
              {
                published: true,
                unchanged: false,
                revisionId: `revision-published-${8 + revision}`,
                sideEffects: "configuration_only",
                readback: settingsDocument({
                  target: {
                    revisionId: `revision-published-${8 + revision}`,
                    revisionVersion: 8 + revision,
                    digest: `digest-published-${8 + revision}`,
                    values,
                  },
                }),
              },
              201,
            );
          }
          reads += 1;
          // First read: the target the operator edits (scheduler 5).  Every later
          // read is the other writer's publication (scheduler 9), then whatever
          // this page itself published.
          if (reads === 1) {
            return jsonResponse(
              settingsDocument({
                target: {
                  revisionId: TARGET_REVISION,
                  revisionVersion: 7,
                  digest: "digest-published-1",
                  values: {
                    "automation.maximumFilesPerRun": 100,
                    "automation.maximumActiveJobs": 100,
                    "automation.workerPollSeconds": 2,
                    "automation.schedulerPollSeconds": 5,
                  },
                },
              }),
            );
          }
          return jsonResponse(
            settingsDocument({
              target: {
                revisionId:
                  revision === 0
                    ? "revision-published-2"
                    : `revision-published-${8 + revision}`,
                revisionVersion: revision === 0 ? 8 : 8 + revision,
                digest:
                  revision === 0
                    ? "digest-published-2"
                    : `digest-published-${8 + revision}`,
                values:
                  revision === 0
                    ? {
                        "automation.maximumFilesPerRun": 100,
                        "automation.maximumActiveJobs": 100,
                        "automation.workerPollSeconds": 2,
                        "automation.schedulerPollSeconds": 9,
                      }
                    : currentValues(),
              },
            }),
          );
        }
        if (call.url.includes("/operations/automation/task-definitions")) {
          return jsonResponse(automationInventory());
        }
        if (call.url.includes("/operations/automation/metrics")) {
          return jsonResponse({ available: false });
        }
        if (call.url.includes("/operations/automation/records")) {
          return jsonResponse({ items: [], total: 0 });
        }
        return undefined;
      });
      await connect("/configuration");
      const panel = await screen.findByRole("region", {
        name: "系统运行设置",
      });
      const jobs = within(panel).getByLabelText(
        /并行任务上限/,
      ) as HTMLInputElement;
      await userEvent.clear(jobs);
      await userEvent.type(jobs, "62");
      // The ordinary background readback delivers the other writer's scheduler 9.
      await waitFor(
        () => {
          expect(reads).toBeGreaterThan(1);
        },
        { timeout: 9_000 },
      );
      const scheduler = within(panel).getByLabelText(
        /调度器轮询间隔/,
      ) as HTMLInputElement;
      await waitFor(() => {
        expect(scheduler.value).toBe("9");
      });
      const save = within(panel).getByRole("button", {
        name: "保存设置",
      }) as HTMLButtonElement;
      await waitFor(() => {
        expect(save.disabled).toBe(false);
      });
      await userEvent.click(save);

      // After the merged Save: form 62/9, no dirty edit (Save disabled), and no
      // invented "typing during Save" message that would restore scheduler 5.
      await waitFor(() => {
        expect(putBodies).toHaveLength(1);
      });
      expect(putBodies[0]["settings"] as Json).toEqual({
        "automation.maximumFilesPerRun": 100,
        "automation.maximumActiveJobs": 62,
        "automation.workerPollSeconds": 2,
        "automation.schedulerPollSeconds": 9,
      });
      await waitFor(() => {
        expect(
          (within(panel).getByLabelText(/并行任务上限/) as HTMLInputElement)
            .value,
        ).toBe("62");
      });
      expect(
        (within(panel).getByLabelText(/调度器轮询间隔/) as HTMLInputElement)
          .value,
      ).toBe("9");
      expect(within(panel).queryByText(/保存期间输入的其他值/)).toBeNull();
      await waitFor(() => {
        expect(save.disabled).toBe(true);
      });

      // The next ordinary capacity-only edit must keep the other writer's 9.
      const jobsAfter = within(panel).getByLabelText(
        /并行任务上限/,
      ) as HTMLInputElement;
      await userEvent.clear(jobsAfter);
      await userEvent.type(jobsAfter, "63");
      await waitFor(() => {
        expect(save.disabled).toBe(false);
      });
      expect(
        (within(panel).getByLabelText(/调度器轮询间隔/) as HTMLInputElement)
          .value,
      ).toBe("9");
      await userEvent.click(save);
      await waitFor(() => {
        expect(putBodies).toHaveLength(2);
      });
      expect(putBodies[1]["settings"] as Json).toEqual({
        "automation.maximumFilesPerRun": 100,
        "automation.maximumActiveJobs": 63,
        "automation.workerPollSeconds": 2,
        "automation.schedulerPollSeconds": 9,
      });
    },
  );

  it(
    "does not make a stale merge saveable when the current read fails",
    { timeout: 30_000 },
    async () => {
      // Task43.4 correction item 1: reconciliation must read the *current* target.
      // When that read fails, the retained input stays visible but Save stays
      // unavailable — a failed read can never justify publishing a stale merge.
      const retained = {
        submissionId: "submission-current-read-fails",
        input: {
          "automation.maximumFilesPerRun": "100",
          "automation.maximumActiveJobs": "61",
          "automation.workerPollSeconds": "2",
          "automation.schedulerPollSeconds": "5",
        },
        submittedValues: {
          "automation.maximumFilesPerRun": 100,
          "automation.maximumActiveJobs": 61,
          "automation.workerPollSeconds": 2,
          "automation.schedulerPollSeconds": 5,
        },
        baselineRevisionId: TARGET_REVISION,
        baselineRevisionVersion: 7,
        baselineDigest: "digest-published-1",
        baselineValues: {
          "automation.maximumFilesPerRun": "100",
          "automation.maximumActiveJobs": "100",
          "automation.workerPollSeconds": "2",
          "automation.schedulerPollSeconds": "5",
        },
        submittedAt: "2026-03-16T00:00:05+00:00",
      };
      window.sessionStorage.setItem(
        "mediaflow.operations.automation-settings-submission:v1:automation-settings-admin",
        JSON.stringify(retained),
      );
      let failReads = false;
      recordingFetch((call) => {
        if (call.url.includes("/operations/automation/settings")) {
          if (call.method === "PUT") {
            // The reconcile answer carries no target, so the page must refetch.
            return jsonResponse({
              state: "not_committed",
              committed: false,
              sideEffects: "none",
              evidence: {
                revisionId: "revision-unpublished-3",
                durableState: "submission_refused_stale",
                evidenceComplete: true,
                identityMatched: true,
              },
              nextAction: "refresh the published values before saving again",
            });
          }
          if (failReads) {
            return jsonResponse({ error: { code: "internal_error" } }, 500);
          }
          return jsonResponse(settingsDocument());
        }
        if (call.url.includes("/operations/automation/task-definitions")) {
          return jsonResponse(automationInventory());
        }
        if (call.url.includes("/operations/automation/metrics")) {
          return jsonResponse({ available: false });
        }
        if (call.url.includes("/operations/automation/records")) {
          return jsonResponse({ items: [], total: 0 });
        }
        return undefined;
      });
      await connect("/configuration");
      const panel = await screen.findByRole("region", {
        name: "系统运行设置",
      });
      expect(await within(panel).findByText(/上一次保存结果未知/)).toBeTruthy();
      // From here on, reading the current publication fails.
      failReads = true;
      await userEvent.click(
        within(panel).getByRole("button", { name: "核实上次提交" }),
      );
      // The surface states that the current publication could not be read and
      // offers no Save: it never invents a current target from the old value.
      expect(await screen.findByText("引擎设置暂不可用")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "保存设置" })).toBeNull();

      // Once a read succeeds again the retained input returns, and Save is offered
      // only because a real current target now proves the merge.  The surface's own
      // bounded readback (5s) is what re-proves it; no write is involved.
      failReads = false;
      const recovered = await screen.findByRole(
        "region",
        { name: "系统运行设置" },
        { timeout: 9_000 },
      );
      const jobs = within(recovered).getByLabelText(
        /并行任务上限/,
      ) as HTMLInputElement;
      expect(jobs.value).toBe("61");
      expect(jobs.disabled).toBe(false);
      await waitFor(() => {
        expect(
          (
            within(recovered).getByRole("button", {
              name: "保存设置",
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(false);
      });
    },
  );

  it(
    "drops an inherited choice when the conflicting current value changes again",
    { timeout: 30_000 },
    async () => {
      // A per-field decision reviews one exact published value.  When that value
      // changes again, the decision no longer applies: the conflict must be
      // reviewed afresh instead of silently publishing the old choice.
      let reads = 0;
      const putBodies: Json[] = [];
      const targetWith = (
        capacity: number,
        revisionId: string,
        digest: string,
      ) => ({
        revisionId,
        revisionVersion: 8,
        digest,
        values: {
          "automation.maximumFilesPerRun": 100,
          "automation.maximumActiveJobs": capacity,
          "automation.workerPollSeconds": 2,
          "automation.schedulerPollSeconds": 5,
        },
      });
      recordingFetch((call) => {
        if (call.url.includes("/operations/automation/settings")) {
          if (call.method === "PUT") {
            putBodies.push(JSON.parse(call.body ?? "{}") as Json);
            return jsonResponse(
              {
                published: true,
                unchanged: false,
                revisionId: "revision-published-choice",
                sideEffects: "configuration_only",
                readback: settingsDocument({
                  target: targetWith(
                    70,
                    "revision-published-choice",
                    "digest-published-choice",
                  ),
                }),
              },
              201,
            );
          }
          reads += 1;
          if (reads === 1) return jsonResponse(settingsDocument());
          // Second read: current capacity 90. Third: current capacity 95.
          return jsonResponse(
            settingsDocument({
              target:
                reads === 2
                  ? targetWith(
                      90,
                      "revision-published-2d",
                      "digest-published-2d",
                    )
                  : targetWith(
                      95,
                      "revision-published-2e",
                      "digest-published-2e",
                    ),
            }),
          );
        }
        if (call.url.includes("/operations/automation/task-definitions")) {
          return jsonResponse(automationInventory());
        }
        if (call.url.includes("/operations/automation/metrics")) {
          return jsonResponse({ available: false });
        }
        if (call.url.includes("/operations/automation/records")) {
          return jsonResponse({ items: [], total: 0 });
        }
        return undefined;
      });
      await connect("/configuration");
      const panel = await screen.findByRole("region", {
        name: "系统运行设置",
      });
      const jobs = within(panel).getByLabelText(
        /并行任务上限/,
      ) as HTMLInputElement;
      await userEvent.clear(jobs);
      await userEvent.type(jobs, "70");
      await waitFor(
        () => {
          expect(reads).toBeGreaterThan(1);
        },
        { timeout: 9_000 },
      );
      await waitFor(() => {
        expect(
          within(panel).getByText(/当前发布值为 90,你输入的值是 70/),
        ).toBeTruthy();
      });
      await userEvent.click(
        within(panel).getByRole("button", { name: "保留我的修改" }),
      );
      const save = within(panel).getByRole("button", {
        name: "保存设置",
      }) as HTMLButtonElement;
      await waitFor(() => {
        expect(save.disabled).toBe(false);
      });

      // The current value changes again before that Save is made.
      await waitFor(
        () => {
          expect(reads).toBeGreaterThan(2);
        },
        { timeout: 9_000 },
      );
      await waitFor(() => {
        expect(
          within(panel).getByText(/当前发布值为 95,你输入的值是 70/),
        ).toBeTruthy();
      });
      expect(save.disabled).toBe(true);
      expect(putBodies).toHaveLength(0);
    },
  );

  it("restores and reconciles an unknown submission after a reload", async () => {
    // B43.4-R5 real journey: the Save reached the backend but the response was
    // lost; the page reloaded.  The retained submission must come back, block a
    // new Save, and be reconciled by its own durable evidence.
    authStore.setToken(TOKEN);
    const retained = {
      submissionId: "submission-reload-1",
      input: {
        "automation.maximumFilesPerRun": "100",
        "automation.maximumActiveJobs": "80",
        "automation.workerPollSeconds": "2",
        "automation.schedulerPollSeconds": "5",
      },
      submittedValues: {
        "automation.maximumFilesPerRun": 100,
        "automation.maximumActiveJobs": 80,
        "automation.workerPollSeconds": 2,
        "automation.schedulerPollSeconds": 5,
      },
      baselineRevisionId: TARGET_REVISION,
      baselineRevisionVersion: 7,
      baselineDigest: "digest-published-1",
      submittedAt: "2026-03-16T00:00:01+00:00",
    };
    window.sessionStorage.setItem(
      "mediaflow.operations.automation-settings-submission:v1:automation-settings-admin",
      JSON.stringify(retained),
    );
    let reconcileBody: Json | null = null;
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        if (call.method === "PUT") {
          reconcileBody = JSON.parse(call.body ?? "{}") as Json;
          return jsonResponse({
            state: "committed",
            committed: true,
            sideEffects: "none",
            evidence: { revisionId: "revision-published-9" },
            nextAction: "this exact submission is the current published target",
          });
        }
        return jsonResponse(settingsDocument());
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    renderApp("/configuration");
    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    // The unknown submission survived the reload and still blocks a new Save.
    expect(await within(panel).findByText(/上一次保存结果未知/)).toBeTruthy();
    // The Slice Base record carries no edit baseline, so the form does not
    // restore its typed 80 as if it were current: it shows the published 100
    // and the operator decides any correction explicitly after reconciling.
    expect(
      await within(panel).findByText(/没有保存当时的编辑基线/),
    ).toBeTruthy();
    const jobs = within(panel).getByLabelText(
      /并行任务上限/,
    ) as HTMLInputElement;
    expect(jobs.value).toBe("100");
    expect(
      (
        within(panel).getByRole("button", {
          name: "保存设置",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    await userEvent.click(
      within(panel).getByRole("button", { name: "核实上次提交" }),
    );
    await waitFor(() => {
      expect(within(panel).getByText(/核对完成:本次提交已发布/)).toBeTruthy();
    });
    // The reconciliation named the exact retained submission identity.
    expect(reconcileBody).toMatchObject({
      reconcile: true,
      submissionId: "submission-reload-1",
    });
    expect(
      window.sessionStorage.getItem(
        "mediaflow.operations.automation-settings-submission:v1:automation-settings-admin",
      ),
    ).toBeNull();
  });

  it("states a genuinely adopted deployment as adopted", async () => {
    // B43.4-R4: the api_local row's adopted flag is always false, so aggregating
    // it made a real all-adopted deployment render as pending.
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        return jsonResponse(
          settingsDocument({
            adoption: { consumers: 2, adoptedConsumers: 2, allAdopted: true },
            consumers: {
              worker: {
                service: "worker",
                field: "automation.workerPollSeconds",
                publishedValue: 2,
                adopted: true,
                instanceCount: 1,
                instances: [
                  instance("adopted", { instanceId: "worker-adopted" }),
                ],
              },
              scheduler: {
                service: "scheduler",
                field: "automation.schedulerPollSeconds",
                publishedValue: 5,
                adopted: true,
                instanceCount: 1,
                instances: [
                  instance("adopted", { instanceId: "scheduler-adopted" }),
                ],
              },
              api: {
                service: "api",
                field: "automation.maximumActiveJobs",
                fields: ["automation.maximumActiveJobs"],
                publishedValues: {
                  "automation.maximumFilesPerRun": 100,
                  "automation.maximumActiveJobs": 100,
                },
                adopted: false,
                basis: "api_local",
                instanceCount: 0,
                instances: [],
              },
            },
          }),
        );
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");
    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    expect(within(panel).getByText("运行设置已生效")).toBeTruthy();
    expect(
      within(panel).queryByText(/尚未确认全部服务已使用当前设置/),
    ).toBeNull();
  });

  it("labels a retained stopped predecessor as history, not as a current consumer", async () => {
    // A43-01: a graceful restart leaves the old identity durable. The page must
    // show the fresh replacement as the only current consumer, and the retained
    // stopped row as history whose recovery never says "start this process".
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        return jsonResponse(
          settingsDocument({
            adoption: { consumers: 2, adoptedConsumers: 2, allAdopted: true },
            consumers: {
              worker: {
                service: "worker",
                field: "automation.workerPollSeconds",
                publishedValue: 2,
                adopted: true,
                instanceCount: 1,
                historyCount: 1,
                history: [
                  {
                    instanceId: "worker-stopped-1",
                    liveness: "stopped",
                    durableState: "historical_registration_stopped",
                    nextAction:
                      "this identity is a retained, stopped registration and not a current consumer",
                  },
                ],
                instances: [
                  instance("adopted", { instanceId: "worker-live-2" }),
                ],
                durableState: "adopted_current_publication",
                nextAction: "none",
              },
              scheduler: {
                service: "scheduler",
                field: "automation.schedulerPollSeconds",
                publishedValue: 5,
                adopted: true,
                instanceCount: 1,
                historyCount: 0,
                history: [],
                instances: [
                  instance("adopted", { instanceId: "scheduler-live-2" }),
                ],
                durableState: "adopted_current_publication",
                nextAction: "none",
              },
            },
          }),
        );
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");
    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    const workerAdoption = screen.getByRole("region", {
      name: "Worker 轮询采用情况",
    });
    // The live replacement is the current consumer and is adopted.
    expect(within(workerAdoption).getByText("worker-live-2")).toBeTruthy();
    expect(within(workerAdoption).getAllByText("已采用当前发布值").length).toBe(
      1,
    );
    expect(within(workerAdoption).queryByText("worker-stopped-1")).toBeNull();
    expect(within(workerAdoption).queryByText("实例诊断")).toBeNull();
    expect(within(workerAdoption).queryByText("进程已停止")).toBeNull();
    // A healthy replacement means the deployment-wide claim is true.
    expect(within(panel).getByText("运行设置已生效")).toBeTruthy();
  });

  it("refuses a document that mixes a current consumer with a live history row", async () => {
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        return jsonResponse(
          settingsDocument({
            adoption: { consumers: 2, adoptedConsumers: 2, allAdopted: true },
            consumers: {
              worker: {
                service: "worker",
                field: "automation.workerPollSeconds",
                publishedValue: 2,
                adopted: true,
                instanceCount: 1,
                historyCount: 1,
                history: [
                  {
                    instanceId: "worker-claimed-live",
                    liveness: "live",
                    durableState: "adopted_current_publication",
                    nextAction: "none",
                  },
                ],
                instances: [instance("adopted", { instanceId: "worker-live" })],
              },
              scheduler: {
                service: "scheduler",
                field: "automation.schedulerPollSeconds",
                publishedValue: 5,
                adopted: true,
                instanceCount: 1,
                historyCount: 0,
                history: [],
                instances: [
                  instance("adopted", { instanceId: "scheduler-live" }),
                ],
              },
            },
          }),
        );
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");
    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    // Contradictory populations never become a collective success claim.
    expect(
      within(panel).getAllByText(/尚未确认全部服务已使用当前设置/).length,
    ).toBeGreaterThan(0);
    expect(within(panel).queryByText("运行设置已生效")).toBeNull();
  });

  it("states no current adoption and actionable recovery when nothing is live", async () => {
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        return jsonResponse(
          settingsDocument({
            consumers: {
              worker: {
                service: "worker",
                field: "automation.workerPollSeconds",
                publishedValue: 2,
                adopted: false,
                instanceCount: 0,
                historyCount: 1,
                history: [
                  {
                    instanceId: "worker-stopped-1",
                    liveness: "stopped",
                    durableState: "historical_registration_stopped",
                    nextAction:
                      "this identity is a retained, stopped registration and not a current consumer",
                  },
                ],
                instances: [],
                durableState: "no_current_consumer",
                nextAction:
                  "no live worker instance has a fresh heartbeat, so no current adoption is proved",
              },
              scheduler: settingsDocument()["consumers"] as Json,
            },
          }),
        );
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");
    const workerAdoption = await screen.findByRole("region", {
      name: "Worker 轮询采用情况",
    });
    expect(
      within(workerAdoption).getByText(/当前没有该服务的存活实例/),
    ).toBeTruthy();
    expect(
      within(workerAdoption).queryByText(
        /no live worker instance has a fresh heartbeat/,
      ),
    ).toBeNull();
    expect(within(workerAdoption).getByText("未检测到运行实例")).toBeTruthy();
    expect(within(workerAdoption).queryByText("worker-stopped-1")).toBeNull();
    expect(
      within(workerAdoption).queryByText(/该服务的全部当前实例/),
    ).toBeNull();
  });

  it("shows Chinese start guidance without raw English nextAction when no consumer is registered", async () => {
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        return jsonResponse(
          settingsDocument({
            consumers: {
              worker: {
                service: "worker",
                field: "automation.workerPollSeconds",
                publishedValue: 2,
                adopted: false,
                instanceCount: 0,
                historyCount: 0,
                history: [],
                instances: [],
                durableState: "no_consumer_registered",
                nextAction:
                  "no worker process has registered; start it so it registers and adopts the published value",
              },
              scheduler: {
                service: "scheduler",
                field: "automation.schedulerPollSeconds",
                publishedValue: 5,
                adopted: false,
                instanceCount: 0,
                historyCount: 0,
                history: [],
                instances: [],
                durableState: "no_consumer_registered",
                nextAction:
                  "no scheduler process has registered; start it so it registers and adopts the published value",
              },
              api: (settingsDocument()["consumers"] as Json)["api"],
            },
          }),
        );
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");

    const workerAdoption = await screen.findByRole("region", {
      name: "Worker 轮询采用情况",
    });
    const schedulerAdoption = screen.getByRole("region", {
      name: "调度器轮询采用情况",
    });
    expect(within(workerAdoption).getByText("未检测到运行实例")).toBeTruthy();
    expect(
      within(workerAdoption).getByText("启动执行服务后再查看。"),
    ).toBeTruthy();
    expect(
      within(workerAdoption).queryByText(/no worker process has registered/),
    ).toBeNull();

    expect(
      within(schedulerAdoption).getByText("未检测到运行实例"),
    ).toBeTruthy();
    expect(
      within(schedulerAdoption).getByText("启动调度器后再查看。"),
    ).toBeTruthy();
    expect(
      within(schedulerAdoption).queryByText(
        /no scheduler process has registered/,
      ),
    ).toBeNull();
  });

  it("keeps the form read-only without manage-permission", async () => {
    recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        return jsonResponse(settingsDocument({ canManage: false }));
      }
      if (call.url.includes("/operations/automation/task-definitions")) {
        return jsonResponse(automationInventory());
      }
      if (call.url.includes("/operations/automation/metrics")) {
        return jsonResponse({ available: false });
      }
      if (call.url.includes("/operations/automation/records")) {
        return jsonResponse({ items: [], total: 0 });
      }
      return undefined;
    });
    await connect("/configuration");

    const panel = await screen.findByRole("region", { name: "系统运行设置" });
    expect(within(panel).getByText(/当前账号没有管理配置的权限/)).toBeTruthy();
    const jobs = within(panel).getByLabelText(
      /并行任务上限/,
    ) as HTMLInputElement;
    expect(jobs.disabled).toBe(true);
    const save = within(panel).getByRole("button", {
      name: "保存设置",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });
});

describe("engine settings read handoff on System Settings (Slice52 RO-3)", () => {
  it("never flashes the engine wait line during a fast handoff", async () => {
    const heldRead = heldSettingsRead();
    await connect("/configuration");
    // The page's own configuration status has resolved, so the workspace and
    // the embedded engine read are both on screen while that read is still
    // inside its fast window. The observed defect (B52.2-02) was this wait
    // line appearing immediately and being replaced a moment later.
    const sections = await screen.findByRole("navigation", {
      name: "设置分区",
    });
    expect(sections).toBeVisible();
    await waitFor(() =>
      expect(
        heldRead.calls.some((call) =>
          call.url.includes("/operations/automation/settings"),
        ),
      ).toBe(true),
    );
    expect(screen.queryByText("正在读取引擎设置")).toBeNull();
    // The read completes inside the window: the ready form takes over
    // directly and the wait line never entered the screen at all.
    heldRead.release();
    const panel = await screen.findByRole("region", {
      name: "系统运行设置",
    });
    expect(within(panel).getByLabelText(/Worker 轮询间隔/)).toHaveValue("2");
    expect(screen.queryByText("正在读取引擎设置")).toBeNull();
    expect(sections).toBeVisible();
    expect(heldRead.calls.filter((call) => call.method !== "GET")).toHaveLength(
      0,
    );
  });

  it("shows one stable engine wait state once the read is genuinely slow", async () => {
    const heldRead = heldSettingsRead();
    await connect("/configuration");
    const sections = await screen.findByRole("navigation", {
      name: "设置分区",
    });
    expect(sections).toBeVisible();
    // Past the shared reveal window the waiting line appears — one stable,
    // perceivable state while the read is outstanding, not a flicker.
    const banner = await screen.findByText("正在读取引擎设置", undefined, {
      timeout: 2_500,
    });
    expect(banner).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(screen.getByText("正在读取引擎设置")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "系统运行设置" })).toBeNull();
    expect(sections).toBeVisible();
    // The slow read completes: the ready form takes over and the wait line is
    // gone for good — it is not re-armed by the handoff itself.
    heldRead.release();
    const panel = await screen.findByRole("region", {
      name: "系统运行设置",
    });
    expect(within(panel).getByLabelText(/Worker 轮询间隔/)).toHaveValue("2");
    expect(screen.queryByText("正在读取引擎设置")).toBeNull();
    expect(sections).toBeVisible();
    expect(heldRead.calls.filter((call) => call.method !== "GET")).toHaveLength(
      0,
    );
  });

  it("reaches the existing engine read failure without the wait line", async () => {
    const { calls } = recordingFetch((call) => {
      if (call.url.includes("/operations/automation/settings")) {
        return jsonResponse({ error: { code: "internal_error" } }, 500);
      }
      return undefined;
    });
    await connect("/configuration");
    const sections = await screen.findByRole("navigation", {
      name: "设置分区",
    });
    expect(sections).toBeVisible();
    // The failed read is a direct answer on the existing bounded recovery,
    // never delayed behind a waiting presentation, and it stays read-only.
    expect(await screen.findByText("引擎设置暂不可用")).toBeTruthy();
    expect(await screen.findByText(/此页面不会猜测任何发布值/)).toBeTruthy();
    expect(screen.queryByText("正在读取引擎设置")).toBeNull();
    expect(sections).toBeVisible();
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });
});
