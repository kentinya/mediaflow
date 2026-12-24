import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";
import { renderApp } from "../../../tests/utils";
import packageJson from "../../../tests/fixtures/configuration-download.json.txt?raw";

const response = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const uploadConfiguration = (
  input: HTMLElement,
  content: string,
  name = "configuration.json",
) =>
  userEvent.upload(
    input,
    new File([content], name, { type: "application/json" }),
  );

const automationUnavailable = () =>
  response(
    {
      error: {
        code: "automation_settings_unavailable",
        message: "no Active",
        details: { durableState: "no_active_configuration" },
      },
    },
    409,
  );

const principal = () => response({ principal_id: "configuration-admin" });

const SECTIONS = {
  Localization: {
    locale: {
      label: "System locale",
      value: "zh-CN",
      valueType: "string",
      boundary: "restart_required",
    },
    timezone: {
      label: "System timezone",
      value: "Asia/Shanghai",
      valueType: "string",
      boundary: "restart_required",
    },
  },
  Logging: {
    "operationalLogging.enabled": {
      label: "Operational logging enabled",
      value: false,
      valueType: "boolean",
      boundary: "hot_consumed",
    },
    "operationalLogging.minimumLevel": {
      label: "Operational logging level",
      value: "INFO",
      valueType: "enum",
      boundary: "hot_consumed",
    },
    "operationalLogging.retentionDays": {
      label: "Operational logging retention",
      value: 30,
      valueType: "integer",
      boundary: "hot_consumed",
    },
  },
  Automation: {
    "automation.maximumFilesPerRun": {
      label: "Files per run",
      value: 100,
      valueType: "integer",
      boundary: "hot_consumed",
    },
    "automation.maximumActiveJobs": {
      label: "Maximum active jobs",
      value: 100,
      valueType: "integer",
      boundary: "hot_consumed",
    },
  },
} as const;

const activeStatus = (overrides: Record<string, unknown> = {}) => ({
  authority: "MANAGED",
  setupRequired: false,
  emptyActive: false,
  active: {
    revisionId: "active-1",
    version: 4,
    revisionSequence: 4,
    digest: "digest-1",
  },
  revisions: [],
  canManageConfiguration: true,
  canActivateConfiguration: true,
  ...overrides,
});

const setupStatus = () => ({
  authority: "MANAGEMENT_BOOTSTRAP",
  setupRequired: true,
  revisions: [],
  canManageConfiguration: true,
  canActivateConfiguration: true,
});

const activeSettings = (overrides: Record<string, unknown> = {}) => ({
  isActive: true,
  revisionId: "active-1",
  revisionVersion: 4,
  draftVersion: 4,
  revisionDigest: "digest-1",
  sections: SECTIONS,
  consumption: {
    consumed: true,
    revisionId: "active-1",
    hotConsumedFields: ["operationalLogging.retentionDays"],
    restartRequiredFields: ["locale"],
  },
  ...overrides,
});

const revisionDetail = (overrides: Record<string, unknown> = {}) =>
  response({
    revisionId: "active-1",
    version: 4,
    revisionSequence: 4,
    status: "active",
    digest: "digest-1",
    document: { locale: "zh-CN", storages: [] },
    diff: { changedSections: [], baseline: "ACTIVE" },
    audit: [],
    ...overrides,
  });

const objectsProjection = () =>
  response({
    revisionId: "active-1",
    objects: {
      storages: [],
      resourceLibraries: [],
      mediaLibraries: [],
      recognitionConfigurations: [],
      metadataPolicies: [],
      namingPolicies: [],
      classificationPolicies: [],
      organizePolicies: [],
      webhooks: [],
      automationTaskDefinitions: [],
    },
    storageChecks: [],
    strategyTest: null,
    destinationPrecheck: null,
  });

const baseFetch = () =>
  vi.fn(async (input: string, init?: RequestInit) => {
    if (input.includes("/operations/automation/settings"))
      return automationUnavailable();
    if (input.endsWith("/auth/principal")) return principal();
    if (input.endsWith("/auth/tokens")) return response({ items: [] });
    if (input.includes("/objects")) return objectsProjection();
    if (input.includes("/revisions/active-1")) return revisionDetail();
    if (input.includes("/system/settings")) return response(activeSettings());
    if (init?.method === "POST" || init?.method === "PUT")
      return response({ error: { code: "unexpected_write" } }, 500);
    return response(activeStatus());
  });

async function expectActiveSequence(sequence: number) {
  await userEvent.click(screen.getByRole("button", { name: "配置工具" }));
  await userEvent.click(screen.getByRole("button", { name: /^配置 JSON$/ }));
  expect(
    await screen.findByText(
      `内容：系统配置字段 · 来源：生效配置（配置序号 ${sequence}）`,
      { exact: true },
    ),
  ).toBeVisible();
}

afterEach(() => {
  cleanup();
  authStore.clearToken();
  window.sessionStorage.clear();
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-appearance-scheme");
  document.documentElement.removeAttribute("data-appearance-scene");
  vi.unstubAllGlobals();
});

describe("V2 configuration direct publication", () => {
  it("shows no appearance section before a Web session is confirmed", async () => {
    const fetchMock = vi.fn(async (input: string) => {
      if (input.endsWith("/auth/status")) {
        return response({
          authenticated: false,
          firstAdministratorRequired: false,
          configurationRequired: false,
          account: null,
        });
      }
      return response({ error: { code: "unauthorized" } }, 401);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderApp("/configuration?panel=appearance");
    expect(screen.queryByRole("region", { name: "外观设置" })).toBeNull();
    expect(await screen.findByRole("heading", { name: "登录" })).toBeVisible();
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/configuration/status"),
      ),
    ).toBe(false);
  });

  it("keeps the appearance section usable when the configuration read fails", async () => {
    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.endsWith("/auth/tokens")) return response({ items: [] });
      return response({ error: { code: "internal_error" } }, 503);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=appearance");

    expect(
      await screen.findByRole("heading", { name: "系统设置" }),
    ).toBeVisible();
    const light = await screen.findByRole("radio", { name: /通透浅色/ });
    await userEvent.click(light);
    expect(light).toBeChecked();
    expect(document.documentElement.dataset["appearanceScheme"]).toBe("light");
    expect(
      screen.getByText("通透浅色 · 雪山星空", { exact: true }),
    ).toBeVisible();

    // The original configuration section keeps explaining its own failed read.
    await userEvent.click(screen.getByRole("button", { name: "常规设置" }));
    expect(await screen.findByText("配置状态不可用")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "外观设置" }));
    expect(screen.getByRole("radio", { name: /通透浅色/ })).toBeChecked();
  });

  it("keeps the appearance section usable while the Active is unavailable", async () => {
    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.endsWith("/auth/tokens")) return response({ items: [] });
      if (input.includes("/objects")) return objectsProjection();
      return response(
        activeStatus({ health: "UNAVAILABLE", unavailableReason: "corrupt" }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=appearance");

    await userEvent.click(
      await screen.findByRole("radio", { name: /暮色海岸/ }),
    );
    expect(screen.getByRole("radio", { name: /暮色海岸/ })).toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "配置工具" }));
    expect(await screen.findByText("生效配置需要恢复")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "外观设置" }));
    expect(screen.getByRole("radio", { name: /暮色海岸/ })).toBeChecked();
  });

  it("offers the appearance section on a fresh instance without an Active", async () => {
    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.endsWith("/auth/tokens")) return response({ items: [] });
      return response(setupStatus());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=appearance");

    expect(
      await screen.findByRole("region", { name: "外观设置" }),
    ).toBeVisible();
    await userEvent.click(
      await screen.findByRole("radio", { name: /极光蓝湾/ }),
    );
    expect(screen.getByRole("radio", { name: /极光蓝湾/ })).toBeChecked();
    // The one shared scene wall (not a per-page copy) follows the choice.
    const walls = document.querySelectorAll(".mf-scene-wall");
    expect(walls).toHaveLength(1);
    expect(walls[0].getAttribute("data-scene")).toBe("aurora");

    await userEvent.click(screen.getByRole("button", { name: "运行设置" }));
    expect(await screen.findByText("默认配置未发布")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "外观设置" }));
    expect(screen.getByRole("radio", { name: /极光蓝湾/ })).toBeChecked();
  });

  it("keeps a typed business input while visiting the appearance section", async () => {
    vi.stubGlobal("fetch", baseFetch());
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=general");

    await userEvent.click(await screen.findByRole("button", { name: "日志" }));
    const logging = screen.getByLabelText("启用操作日志");
    await userEvent.selectOptions(logging, "true");
    expect(logging).toHaveValue("true");

    await userEvent.click(screen.getByRole("button", { name: "外观设置" }));
    expect(screen.getByRole("region", { name: "外观设置" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "常规设置" }));
    expect(screen.getByLabelText("启用操作日志")).toHaveValue("true");
  });

  it("shows the unsaved-leave decision on the appearance section and keeps the input on cancel", async () => {
    vi.stubGlobal("fetch", baseFetch());
    authStore.setToken("admin-token");
    const { router } = renderApp("/configuration?panel=general");

    await userEvent.click(await screen.findByRole("button", { name: "日志" }));
    const retention = screen.getByLabelText("日志保留天数");
    await userEvent.clear(retention);
    await userEvent.type(retention, "52");
    expect(retention).toHaveValue("52");

    await userEvent.click(screen.getByRole("button", { name: "外观设置" }));
    expect(screen.getByRole("region", { name: "外观设置" })).toBeVisible();

    // Leaving the appearance section still reaches the same explicit decision
    // instead of a mounted-but-hidden prompt.
    void router.navigate({ to: "/explore" });
    const dialog = await screen.findByRole("dialog", { name: "有未保存修改" });
    expect(router.state.location.pathname).toBe("/configuration");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "继续编辑" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Continuing keeps both the address and the exact typed input.
    await userEvent.click(screen.getByRole("button", { name: "常规设置" }));
    expect(screen.getByLabelText("日志保留天数")).toHaveValue("52");

    // A second attempt from the appearance section discards the held leave.
    await userEvent.click(screen.getByRole("button", { name: "外观设置" }));
    void router.navigate({ to: "/explore" });
    const discard = await screen.findByRole("dialog", {
      name: "有未保存修改",
    });
    await userEvent.click(
      within(discard).getByRole("button", { name: "放弃修改并离开" }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/explore"),
    );
  });

  it("applies a group with the exact Active identity and no draft route", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const updatedSections = {
      ...SECTIONS,
      Logging: {
        ...SECTIONS.Logging,
        "operationalLogging.enabled": {
          ...SECTIONS.Logging["operationalLogging.enabled"],
          value: true,
        },
      },
    };
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      calls.push({ input, init });
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings") && init?.method === "PUT") {
        return response(
          activeSettings({
            revisionId: "active-2",
            revisionVersion: 5,
            draftVersion: 5,
            revisionDigest: "digest-2",
            sections: updatedSections,
          }),
        );
      }
      if (input.includes("/system/settings")) return response(activeSettings());
      return response(activeStatus());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=general");

    await userEvent.click(await screen.findByRole("button", { name: "日志" }));
    await userEvent.selectOptions(
      screen.getByLabelText("启用操作日志"),
      "true",
    );
    await userEvent.click(screen.getByRole("button", { name: "应用更改" }));

    expect(await screen.findByText("更改已应用")).toBeVisible();
    const write = calls.find(
      (call) =>
        call.input === "/api/system/settings" && call.init?.method === "PUT",
    );
    expect(write).toBeDefined();
    const body = JSON.parse(String(write?.init?.body));
    expect(body.expectedActiveRevisionId).toBe("active-1");
    expect(body.expectedActiveVersion).toBe(4);
    expect(body.expectedActiveDigest).toBe("digest-1");
    expect(body.edits).toEqual([
      { fieldPath: "operationalLogging.enabled", value: true },
    ]);
    expect(body.revisionId).toBeUndefined();
    expect(body.expectedVersion).toBeUndefined();
    expect(
      calls.some((call) =>
        /\/revisions\/.*\/(validate|activate)|drafts|successor/.test(
          call.input,
        ),
      ),
    ).toBe(false);
  });

  it("reads the empty startup Active without a banner or configuration write", async () => {
    const calls: RequestInit[] = [];
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.startsWith("/api/configuration") && init) calls.push(init);
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings")) return response(activeSettings());
      return response(
        activeStatus({
          emptyActive: true,
          nextAction: "配置已激活，媒体业务尚未配置；前往 Storage 或资源库配置",
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=tools");

    expect(
      await screen.findByRole("region", { name: "导入配置" }),
    ).toBeVisible();
    expect(screen.queryByText("诊断", { exact: true })).toBeNull();
    expect(screen.queryByText("空配置已生效")).toBeNull();
    expect(screen.queryByText(/配置已激活，媒体业务尚未配置/)).toBeNull();
    expect(screen.queryByRole("button", { name: "初始化为空配置" })).toBeNull();
    expect(
      calls.every((call) => call.method === undefined || call.method === "GET"),
    ).toBe(true);
  });

  it("keeps the old Active and input after a stale apply conflict", async () => {
    const fetchMock = baseFetch();
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings") && init?.method === "PUT") {
        return response(
          {
            error: {
              code: "configuration_version_conflict",
              message: "Active changed",
              details: {
                currentVersion: 5,
                durableState: "active_preserved",
                nextAction:
                  "reload the current Active settings, then apply again",
              },
            },
          },
          409,
        );
      }
      if (input.includes("/system/settings")) return response(activeSettings());
      return response(activeStatus());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=general");
    await userEvent.click(await screen.findByRole("button", { name: "日志" }));
    await userEvent.selectOptions(
      screen.getByLabelText("启用操作日志"),
      "true",
    );
    await userEvent.click(screen.getByRole("button", { name: "应用更改" }));

    expect(await screen.findByText("设置未保存")).toBeVisible();
    expect(
      screen.getByText(/另一会话已发布新的生效配置（序号 5）/),
    ).toBeVisible();
    expect(screen.getByLabelText("启用操作日志")).toHaveValue("true");
    await expectActiveSequence(4);
  });

  it("keeps the old Active and marks a backend validation refusal", async () => {
    const fetchMock = baseFetch();
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings") && init?.method === "PUT") {
        return response(
          {
            error: {
              code: "system_settings_invalid",
              message: "1 settings validation error(s): invalid_timezone",
              details: {
                durableState: "active_preserved",
                errors: [
                  {
                    code: "invalid_timezone",
                    field: "timezone",
                    message: "unknown timezone 'Not/AZone'",
                    nextAction:
                      "provide a recognized IANA timezone such as 'Asia/Shanghai'",
                  },
                ],
              },
            },
          },
          422,
        );
      }
      if (input.includes("/system/settings")) return response(activeSettings());
      return response(activeStatus());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=general");
    await userEvent.click(
      await screen.findByRole("button", { name: "语言与时区" }),
    );
    const timezone = screen.getByLabelText("系统时区");
    fireEvent.change(timezone, { target: { value: "Not/AZone" } });
    await userEvent.click(screen.getByRole("button", { name: "应用更改" }));

    expect(await screen.findByText("设置未保存")).toBeVisible();
    expect(
      screen.getByText("请填写可识别的 IANA 时区，例如 Asia/Shanghai。"),
    ).toBeVisible();
    expect(timezone).toHaveValue("Not/AZone");
    await expectActiveSequence(4);
  });

  it("automatically verifies the exact lost request without a second publish", async () => {
    let statusReads = 0;
    let reconcileReads = 0;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (
        input.startsWith("/api/system/settings/reconcile") &&
        init?.method === undefined
      ) {
        reconcileReads += 1;
        return response({
          state: "NOT_COMMITTED",
          committed: false,
          submissionId: "submission",
          current: null,
          nextAction: "review the current values and apply again deliberately",
        });
      }
      if (input.includes("/system/settings") && init?.method === "PUT") {
        throw new TypeError("network lost");
      }
      if (input.includes("/system/settings")) return response(activeSettings());
      if (input.includes("/configuration/status")) statusReads += 1;
      return response(activeStatus());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=general");
    await userEvent.click(await screen.findByRole("button", { name: "日志" }));
    await userEvent.selectOptions(
      screen.getByLabelText("启用操作日志"),
      "true",
    );
    await userEvent.click(screen.getByRole("button", { name: "应用更改" }));

    expect(await screen.findByText("本次应用未发布")).toBeVisible();
    expect(reconcileReads).toBe(1);
    expect(statusReads).toBeGreaterThanOrEqual(2);
    expect(
      fetchMock.mock.calls.filter(
        ([path, init]) =>
          String(path) === "/api/system/settings" &&
          (init as RequestInit | undefined)?.method === "PUT",
      ),
    ).toHaveLength(1);
    expect(screen.getByLabelText("启用操作日志")).toHaveValue("true");
    expect(screen.getByRole("button", { name: "应用更改" })).toBeEnabled();
  });

  it("follows a new Active from another session without discarding a clean form", async () => {
    let remotePublished = false;
    const remoteSections = {
      ...SECTIONS,
      Localization: {
        ...SECTIONS.Localization,
        locale: { ...SECTIONS.Localization.locale, value: "en-US" },
      },
      Logging: {
        ...SECTIONS.Logging,
        "operationalLogging.retentionDays": {
          ...SECTIONS.Logging["operationalLogging.retentionDays"],
          value: 52,
        },
      },
    };
    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-2")) {
        return revisionDetail({
          revisionId: "active-2",
          version: 5,
          revisionSequence: 5,
          digest: "digest-2",
        });
      }
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings")) {
        return response(
          remotePublished
            ? activeSettings({
                revisionId: "active-2",
                revisionVersion: 5,
                draftVersion: 5,
                revisionDigest: "digest-2",
                sections: remoteSections,
              })
            : activeSettings(),
        );
      }
      return response(
        remotePublished
          ? activeStatus({
              active: {
                revisionId: "active-2",
                version: 5,
                revisionSequence: 5,
                digest: "digest-2",
              },
            })
          : activeStatus(),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=general");
    await userEvent.click(await screen.findByRole("button", { name: "日志" }));
    expect(screen.getByLabelText("日志保留天数")).toHaveValue("30");

    remotePublished = true;
    window.dispatchEvent(new Event("online"));

    await waitFor(() =>
      expect(screen.getByLabelText("日志保留天数")).toHaveValue("52"),
    );
    await userEvent.click(screen.getByRole("button", { name: "语言与时区" }));
    expect(screen.getByLabelText("系统语言")).toHaveValue("en-US");
    expect(screen.queryByText(/其他会话已修改此字段/)).toBeNull();
    await expectActiveSequence(5);
  });

  it("keeps typed input and edit baseline when another session changes the same field", async () => {
    let remotePublished = false;
    const remoteSections = {
      ...SECTIONS,
      Localization: {
        ...SECTIONS.Localization,
        locale: { ...SECTIONS.Localization.locale, value: "en-US" },
      },
      Logging: {
        ...SECTIONS.Logging,
        "operationalLogging.retentionDays": {
          ...SECTIONS.Logging["operationalLogging.retentionDays"],
          value: 52,
        },
      },
    };
    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-2")) {
        return revisionDetail({
          revisionId: "active-2",
          version: 5,
          revisionSequence: 5,
          digest: "digest-2",
        });
      }
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings")) {
        return response(
          remotePublished
            ? activeSettings({
                revisionId: "active-2",
                revisionVersion: 5,
                draftVersion: 5,
                revisionDigest: "digest-2",
                sections: remoteSections,
              })
            : activeSettings(),
        );
      }
      return response(
        remotePublished
          ? activeStatus({
              active: {
                revisionId: "active-2",
                version: 5,
                revisionSequence: 5,
                digest: "digest-2",
              },
            })
          : activeStatus(),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=general");
    await userEvent.click(await screen.findByRole("button", { name: "日志" }));
    const input = screen.getByLabelText("日志保留天数");
    fireEvent.change(input, { target: { value: "51" } });
    input.focus();
    expect(input).toHaveValue("51");
    expect(input).toHaveFocus();

    remotePublished = true;
    window.dispatchEvent(new Event("online"));

    await waitFor(() =>
      expect(screen.getByLabelText("日志保留天数")).toHaveValue("51"),
    );
    expect(screen.getByLabelText("日志保留天数")).toHaveFocus();
    expect(screen.getAllByText(/其他会话已修改此字段/).length).toBeGreaterThan(
      0,
    );
    expect(screen.getByText(/编辑基线仍为 30/)).toBeVisible();
    expect(screen.getByText(/当前生效值为 52/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "语言与时区" }));
    expect(screen.getByLabelText("系统语言")).toHaveValue("en-US");
    await expectActiveSequence(5);
  });

  it("shows a corrupt Active without offering a resumable draft", async () => {
    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      return response(
        activeStatus({
          health: "UNAVAILABLE",
          recoveryRequired: true,
          unavailableReason: "managed Active configuration is missing",
          active: null,
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration");
    expect(
      await screen.findByText("生效配置需要恢复", { exact: false }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: /恢复草稿/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /创建.*草稿/ })).toBeNull();
    expect(screen.getByLabelText("完整配置 JSON")).toBeVisible();
    expect(screen.getByRole("button", { name: "应用完整替换" })).toBeDisabled();
    expect(
      fetchMock.mock.calls.some(([path]) => String(path).includes("/drafts")),
    ).toBe(false);
  });

  it("shows only system settings on the page and downloads the complete package", async () => {
    const { payload } = JSON.parse(packageJson) as {
      payload: { document: Record<string, unknown> };
    };
    const fetchMock = baseFetch();
    fetchMock.mockImplementation(async (input: string) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.endsWith("/auth/tokens")) return response({ items: [] });
      if (input.includes("packages/export"))
        return new Response(packageJson, {
          headers: { "Content-Type": "application/json" },
        });
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1"))
        return revisionDetail({ document: payload.document });
      if (input.includes("/system/settings")) return response(activeSettings());
      return response(activeStatus());
    });
    vi.stubGlobal("fetch", fetchMock);
    const downloads: string[] = [];
    const createObjectURL = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation(() => "blob:mediaflow-settings");
    const revokeObjectURL = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function mockDownload(this: HTMLAnchorElement) {
        downloads.push(this.download);
      });
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=tools");
    expect(
      await screen.findByRole("button", { name: "配置 JSON" }),
    ).toBeVisible();
    expect(screen.queryByLabelText("系统配置 JSON")).toBeNull();
    expect(screen.queryByRole("button", { name: "刷新" })).toBeNull();
    expect(screen.queryByRole("button", { name: "重新读取" })).toBeNull();
    expect(screen.queryByRole("button", { name: /草稿/ })).toBeNull();
    // The rule-family readiness panel and its objects are not a Settings
    // surface any more.
    expect(screen.queryByText("整理规则就绪状态")).toBeNull();
    expect(screen.queryByRole("link", { name: /整理规则/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "配置 JSON" }));
    const activeJson = await screen.findByLabelText("系统配置 JSON");
    expect((activeJson as HTMLTextAreaElement).value).toContain("zh-CN");
    // The on-page preview carries the system-settings projection only.
    expect((activeJson as HTMLTextAreaElement).value).not.toContain(
      "recognitionConfigurations",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "下载完整配置包" }),
    );
    expect(
      await screen.findByRole("region", { name: "配置内容" }),
    ).toBeVisible();
    expect(
      (await screen.findAllByText(/已下载完整配置包/, { exact: false })).length,
    ).toBeGreaterThan(0);
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]).toMatch(/^mediaflow-configuration-.*\.json$/);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    // The captured export includes a fractional spelling the importer checks.
    expect(packageJson).toMatch(/"intervalSeconds"\s*:\s*3600\.0/);
    const blob = createObjectURL.mock.calls[0]![0] as unknown as Blob;
    expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual(
      Array.from(new TextEncoder().encode(packageJson)),
    );
    // The complete package still leaves with every rule object inside it; it
    // is simply never expanded as page text.
    expect(screen.queryByLabelText("脱敏配置包")).toBeNull();
    expect(screen.queryByText(/recognitionConfigurations|Special/)).toBeNull();
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(
          "packages/export/configuration?revisionId=active-1",
        ),
        expect.anything(),
      ),
    );
    click.mockRestore();
  });

  it("imports a complete document with the exact Active baseline", async () => {
    const writes: Array<{ input: string; body: unknown }> = [];
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings")) return response(activeSettings());
      if (input === "/api/configuration/publish" && init?.method === "POST") {
        writes.push({ input, body: JSON.parse(String(init.body)) });
        return response({
          revisionId: "active-2",
          status: "active",
          published: true,
        });
      }
      if (init?.method === "POST" || init?.method === "PUT")
        return response({ error: { code: "unexpected_write" } }, 500);
      return response(activeStatus());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=tools");
    const importPanel = await screen.findByRole("region", {
      name: "导入配置",
    });
    await userEvent.click(
      within(importPanel).getByRole("button", { name: "完整配置 JSON" }),
    );
    const input = within(importPanel).getByLabelText("导入完整配置 JSON");
    const apply = within(importPanel).getByRole("button", {
      name: "核对并应用",
    });
    expect(apply).toBeDisabled();
    for (const [content, message] of [
      ["{", /文件不是有效的 JSON/],
      ["[]", /文件必须包含一个 JSON 对象/],
    ] as const) {
      await uploadConfiguration(input, content);
      await waitFor(() => expect(apply).toBeEnabled());
      await userEvent.click(apply);
      expect(await within(importPanel).findByRole("alert")).toHaveTextContent(
        message,
      );
      expect(writes).toHaveLength(0);
    }
    await uploadConfiguration(
      within(importPanel).getByLabelText("导入完整配置 JSON"),
      '{"locale":"zh-CN","storages":[]}',
    );
    await userEvent.click(
      within(importPanel).getByRole("button", { name: "核对并应用" }),
    );
    expect(
      await screen.findByText("完整配置已发布", { exact: false }),
    ).toBeVisible();
    expect(writes).toHaveLength(1);
    expect(writes[0]?.body).toMatchObject({
      document: { locale: "zh-CN", storages: [] },
      expectedActiveRevisionId: "active-1",
      expectedActiveVersion: 4,
      expectedActiveDigest: "digest-1",
    });
    expect(writes[0]?.body).not.toHaveProperty("replaceActive");
    expect(within(importPanel).queryByText("configuration.json")).toBeNull();
  });

  it("keeps failed import input and imports a redacted package on apply", async () => {
    const writes: Array<{ path: string; body: unknown }> = [];
    let rejectPublish = true;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings")) return response(activeSettings());
      if (input === "/api/configuration/publish" && init?.method === "POST") {
        writes.push({ path: input, body: JSON.parse(String(init.body)) });
        if (rejectPublish) {
          return response(
            {
              error: {
                code: "configuration_check_failed",
                message: "destination precheck failed",
                details: {
                  durableState: "active_preserved",
                  nextAction:
                    "create the missing MediaLibrary root, then retry",
                },
              },
            },
            422,
          );
        }
        return response({
          revisionId: "active-2",
          status: "active",
          published: true,
        });
      }
      if (input === "/api/configuration/packages" && init?.method === "POST") {
        writes.push({ path: input, body: JSON.parse(String(init.body)) });
        return response({
          imported: true,
          revision: { revisionId: "active-2" },
          publishedActive: { revisionId: "active-2" },
        });
      }
      if (init?.method === "POST" || init?.method === "PUT")
        return response({ error: { code: "unexpected_write" } }, 500);
      return response(activeStatus());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=tools");
    const importPanel = await screen.findByRole("region", {
      name: "导入配置",
    });
    const fullJson = within(importPanel).getByLabelText("导入完整配置 JSON");
    await uploadConfiguration(fullJson, '{"locale":"zh-CN"}');
    await userEvent.click(
      within(importPanel).getByRole("button", { name: "核对并应用" }),
    );
    expect(
      await screen.findAllByText("create the missing MediaLibrary root", {
        exact: false,
      }),
    ).not.toHaveLength(0);
    expect(within(importPanel).getByText("configuration.json")).toBeVisible();
    expect(writes).toHaveLength(1);

    rejectPublish = false;
    await userEvent.click(
      within(importPanel).getByRole("button", { name: "脱敏配置包" }),
    );
    const packageJson = within(importPanel).getByLabelText("导入脱敏配置包");
    await uploadConfiguration(
      packageJson,
      '{"packageKind":"mediaflow.configuration.v1","document":{"locale":"zh-CN"}}',
      "backup.json",
    );
    await userEvent.click(
      within(importPanel).getByRole("button", { name: "核对并应用" }),
    );
    expect(
      await screen.findByText("脱敏配置包已导入并发布", { exact: false }),
    ).toBeVisible();
    expect(writes).toHaveLength(2);
    expect(writes[1]?.path).toBe("/api/configuration/packages");
    expect(writes[1]?.body).toMatchObject({
      package: {
        packageKind: "mediaflow.configuration.v1",
        document: { locale: "zh-CN" },
      },
    });
  });

  it("imports a complete document against the Active it read", async () => {
    const writes: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input === "/api/configuration/publish" && init?.method === "POST") {
        writes.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return response({
          revisionId: "successor-active",
          status: "active",
          published: true,
        });
      }
      if (init?.method === "POST" || init?.method === "PUT")
        return response({ error: { code: "unexpected_write" } }, 500);
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings")) return response(activeSettings());
      return response(activeStatus({ emptyActive: true }));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=tools");
    const importPanel = await screen.findByRole("region", {
      name: "导入配置",
    });
    await uploadConfiguration(
      within(importPanel).getByLabelText("导入完整配置 JSON"),
      '{"locale":"zh-CN"}',
    );
    await userEvent.click(
      within(importPanel).getByRole("button", { name: "核对并应用" }),
    );
    expect(
      await screen.findByText("完整配置已发布", { exact: false }),
    ).toBeVisible();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toEqual({
      document: { locale: "zh-CN" },
      expectedActiveRevisionId: "active-1",
      expectedActiveVersion: 4,
      expectedActiveDigest: "digest-1",
      submissionId: expect.any(String),
    });
  });

  it.each(["conflict", "reconnect"])(
    "requires explicit whole-document overwrite after %s and a read of the winner",
    async (entry) => {
      const successor = {
        revisionId: "active-2",
        version: 5,
        revisionSequence: 5,
        digest: "digest-2",
      };
      let activeChanged = false;
      let statusUnavailable = false;
      let statusReads = 0;
      const writes: Array<Record<string, unknown>> = [];
      const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
        if (input.includes("/operations/automation/settings"))
          return automationUnavailable();
        if (input.endsWith("/auth/principal")) return principal();
        if (input.includes("/objects")) return objectsProjection();
        if (input.includes("/revisions/active-1")) return revisionDetail();
        if (input.includes("/revisions/active-2"))
          return revisionDetail({
            ...successor,
            document: { locale: "en-US" },
          });
        if (input.includes("/system/settings"))
          return response(activeSettings());
        if (input === "/api/configuration/publish" && init?.method === "POST") {
          writes.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          if (activeChanged) return response({ revisionId: "active-3" });
          activeChanged = true;
          statusUnavailable = true;
          return response({ error: { code: "configuration_conflict" } }, 409);
        }
        if (input === "/api/configuration/status") {
          statusReads += 1;
          if (statusUnavailable) return response({}, 503);
        }
        return response(
          activeStatus(activeChanged ? { active: successor } : {}),
        );
      });
      vi.stubGlobal("fetch", fetchMock);
      authStore.setToken("admin-token");
      renderApp("/configuration?panel=tools");
      const panel = () =>
        within(screen.getByRole("region", { name: "导入配置" }));
      const input = () => panel().getByLabelText("导入完整配置 JSON");
      const read = () => panel().getByRole("button", { name: "读取当前配置" });
      const confirm = () =>
        panel().getByRole("button", { name: "确认整份覆盖并发布" });
      const original =
        '{"locale":"zh-CN","operationalLogging":{"retentionDays":30}}';
      await screen.findByRole("region", { name: "导入配置" });
      await uploadConfiguration(input(), original);

      if (entry === "conflict") {
        await userEvent.click(
          panel().getByRole("button", { name: "核对并应用" }),
        );
        expect(
          await screen.findByText("生效配置已更新，本次未发布。"),
        ).toBeVisible();
        expect(writes).toHaveLength(1);
        expect(writes[0]).toMatchObject({
          document: JSON.parse(original),
          expectedActiveRevisionId: "active-1",
          expectedActiveVersion: 4,
          expectedActiveDigest: "digest-1",
        });
        expect(
          await screen.findByText("未能读取可用的生效配置，请重新读取。"),
        ).toBeVisible();
      } else {
        activeChanged = true;
        window.dispatchEvent(new Event("online"));
        expect(
          await screen.findByText("生效配置已更新，请先读取当前配置。"),
        ).toBeVisible();
        expect(writes).toHaveLength(0);
        statusUnavailable = true;
      }
      const priorWrites = writes.length;
      const priorReads = statusReads;
      await userEvent.click(read());
      expect(
        await screen.findByText("未能读取可用的生效配置，请重新读取。"),
      ).toBeVisible();
      expect(statusReads).toBeGreaterThan(priorReads);
      expect(writes).toHaveLength(priorWrites);
      expect(panel().getByText("configuration.json")).toBeVisible();
      expect(
        panel().queryByRole("button", { name: "确认整份覆盖并发布" }),
      ).toBeNull();

      statusUnavailable = false;
      await userEvent.click(read());
      expect(
        await screen.findByText(/整份覆盖配置序号 5，不会合并/),
      ).toBeVisible();
      expect(panel().getByText("configuration.json")).toBeVisible();
      expect(writes).toHaveLength(priorWrites);

      await userEvent.click(
        panel().getByRole("button", { name: "脱敏配置包" }),
      );
      await userEvent.click(
        panel().getByRole("button", { name: "完整配置 JSON" }),
      );
      expect(panel().getByText("configuration.json")).toBeVisible();
      await userEvent.click(panel().getByRole("button", { name: "移除文件" }));
      expect(confirm()).toBeDisabled();
      const edited = original.replace("30", "31");
      await uploadConfiguration(input(), edited);
      expect(writes).toHaveLength(priorWrites);

      await userEvent.click(confirm());
      expect(await screen.findByText("完整配置已发布")).toBeVisible();
      expect(writes).toHaveLength(priorWrites + 1);
      expect(writes[priorWrites]).toMatchObject({
        document: JSON.parse(edited),
        expectedActiveRevisionId: "active-2",
        expectedActiveVersion: 5,
        expectedActiveDigest: "digest-2",
      });
      expect(panel().queryByText("configuration.json")).toBeNull();
    },
  );

  it("reconciles a lost full-document import without a second publish", async () => {
    let published = false;
    let reconcileReads = 0;
    let publishWrites = 0;
    let submitted: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-2")) {
        return revisionDetail({
          revisionId: "active-2",
          version: 5,
          revisionSequence: 5,
          digest: "digest-2",
        });
      }
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings/reconcile")) {
        reconcileReads += 1;
        return response({
          state: "COMMITTED",
          committed: true,
          submissionId: submitted?.["submissionId"],
          committedRevisionId: "active-2",
          committedRevisionVersion: 5,
          current: null,
          nextAction:
            "this exact submission published and is the current Active settings",
        });
      }
      if (input === "/api/configuration/publish" && init?.method === "POST") {
        publishWrites += 1;
        submitted = JSON.parse(String(init.body)) as Record<string, unknown>;
        published = true;
        throw new TypeError("network lost");
      }
      if (input.includes("/system/settings")) {
        return response(
          published
            ? activeSettings({
                revisionId: "active-2",
                revisionVersion: 5,
                draftVersion: 5,
                revisionDigest: "digest-2",
              })
            : activeSettings(),
        );
      }
      return response(
        published
          ? activeStatus({
              active: {
                revisionId: "active-2",
                version: 5,
                revisionSequence: 5,
                digest: "digest-2",
              },
            })
          : activeStatus(),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=tools");
    const importPanel = await screen.findByRole("region", {
      name: "导入配置",
    });
    await uploadConfiguration(
      within(importPanel).getByLabelText("导入完整配置 JSON"),
      '{"locale":"en-US"}',
    );
    await userEvent.click(
      within(importPanel).getByRole("button", { name: "核对并应用" }),
    );

    expect(
      await screen.findByText("完整配置导入已发布", { exact: false }),
    ).toBeVisible();
    expect(
      screen.getAllByText(/当前生效配置为 active-2/).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText(/序号 5/).length).toBeGreaterThan(0);
    expect(within(importPanel).queryByText("configuration.json")).toBeNull();
    const apply = within(importPanel).getByRole("button", {
      name: "核对并应用",
    });
    expect(apply).toBeDisabled();
    await userEvent.click(apply);
    expect(reconcileReads).toBe(1);
    expect(publishWrites).toBe(1);
    expect(submitted).toMatchObject({
      document: { locale: "en-US" },
      submissionId: expect.any(String),
    });
    expect(
      fetchMock.mock.calls.filter(
        ([path, init]) =>
          String(path) === "/api/configuration/publish" &&
          (init as RequestInit | undefined)?.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it("continues a pending import verification after reconnect", async () => {
    let committed = false;
    let statusUnavailable = false;
    let reconcileReads = 0;
    let publishWrites = 0;
    let submitted: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-2")) {
        return revisionDetail({
          revisionId: "active-2",
          version: 5,
          revisionSequence: 5,
          digest: "digest-2",
        });
      }
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings/reconcile")) {
        reconcileReads += 1;
        return response(
          committed
            ? {
                state: "COMMITTED",
                committed: true,
                submissionId: submitted?.["submissionId"],
                committedRevisionId: "active-2",
                committedRevisionVersion: 5,
                current: null,
                nextAction:
                  "this exact submission published and is the current Active settings",
              }
            : {
                state: "UNRESOLVED",
                committed: false,
                submissionId: submitted?.["submissionId"],
                current: null,
                nextAction:
                  "no terminal durable outcome is provable for this submission",
              },
        );
      }
      if (input === "/api/configuration/publish" && init?.method === "POST") {
        publishWrites += 1;
        submitted = JSON.parse(String(init.body)) as Record<string, unknown>;
        throw new TypeError("network lost");
      }
      if (input.includes("/system/settings")) {
        return response(
          committed
            ? activeSettings({
                revisionId: "active-2",
                revisionVersion: 5,
                draftVersion: 5,
                revisionDigest: "digest-2",
              })
            : activeSettings(),
        );
      }
      if (statusUnavailable) throw new TypeError("status read failed");
      return response(
        committed
          ? activeStatus({
              active: {
                revisionId: "active-2",
                version: 5,
                revisionSequence: 5,
                digest: "digest-2",
              },
            })
          : activeStatus(),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=tools");
    const importPanel = await screen.findByRole("region", {
      name: "导入配置",
    });
    await uploadConfiguration(
      within(importPanel).getByLabelText("导入完整配置 JSON"),
      '{"locale":"ja-JP"}',
    );
    await userEvent.click(
      within(importPanel).getByRole("button", { name: "核对并应用" }),
    );

    expect(
      await screen.findByText(/尚不能证明本次请求的持久结果/),
    ).toBeVisible();
    expect(reconcileReads).toBe(1);
    expect(publishWrites).toBe(1);
    const apply = within(importPanel).getByRole("button", {
      name: "核对并应用",
    });
    expect(within(importPanel).getByText("configuration.json")).toBeVisible();
    expect(apply).toBeDisabled();

    committed = true;
    statusUnavailable = true;
    window.dispatchEvent(new Event("online"));
    expect(await screen.findByText("配置状态不可用")).toBeVisible();
    expect(screen.queryByRole("button", { name: "核对并应用" })).toBeNull();
    expect(publishWrites).toBe(1);
    statusUnavailable = false;
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("configuration.json")).toBeVisible();
    expect(screen.getByRole("button", { name: "核对并应用" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "核实当前状态" }));

    expect(
      await screen.findByText("完整配置导入已发布", { exact: false }),
    ).toBeVisible();
    expect(
      screen.getAllByText(/当前生效配置为 active-2/).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText(/序号 5/).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "核实当前状态" })).toBeNull();
    expect(screen.queryByText("configuration.json")).toBeNull();
    expect(screen.getByRole("button", { name: "核对并应用" })).toBeDisabled();
    expect(reconcileReads).toBe(3);
    expect(publishWrites).toBe(1);
    expect(submitted).toMatchObject({
      document: { locale: "ja-JP" },
      submissionId: expect.any(String),
    });
  });

  it("issues one scoped token with one-time plaintext and revocation", async () => {
    let issuedBody: Record<string, unknown> | null = null;
    let tokenItem: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.endsWith("/auth/tokens") && init?.method === "POST") {
        issuedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        tokenItem = {
          tokenId: "token-1",
          name: "monitor",
          scope: "admin",
          permissions: ["read", "submit_dry_run", "manage_configuration"],
          createdAt: "2026-01-01T00:00:00+00:00",
          expiresAt: "2026-01-31T00:00:00+00:00",
          lastUsedAt: null,
          revokedAt: null,
          status: "active",
        };
        return response(
          {
            ...tokenItem,
            token: "mf_test_only_secret_value",
            plaintextShownOnce: true,
          },
          201,
        );
      }
      if (input.endsWith("/auth/tokens/token-1/revoke")) {
        tokenItem = {
          ...(tokenItem ?? {}),
          status: "revoked",
          revokedAt: "2026-01-02T00:00:00+00:00",
        };
        return response(tokenItem);
      }
      if (input.endsWith("/auth/tokens")) {
        return response({ items: tokenItem === null ? [] : [tokenItem] });
      }
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings")) return response(activeSettings());
      return response(activeStatus());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=tokens");

    const panel = await screen.findByRole("region", { name: "API 令牌" });
    await userEvent.type(within(panel).getByLabelText("令牌名称"), "monitor");
    await userEvent.selectOptions(
      within(panel).getByLabelText("权限"),
      "admin",
    );
    expect(within(panel).getByLabelText("权限")).toHaveAccessibleDescription(
      "可修改业务配置、确认并执行文件操作、启用定时计划和运行一次。",
    );
    const days = within(panel).getByLabelText("有效期（天）");
    await userEvent.clear(days);
    await userEvent.type(days, "30");
    await userEvent.click(
      within(panel).getByRole("button", { name: "签发令牌" }),
    );

    expect(await screen.findByText("令牌已签发")).toBeVisible();
    expect(within(panel).getByLabelText("新令牌明文")).toHaveTextContent(
      "mf_test_only_secret_value",
    );
    expect(issuedBody).toEqual({
      name: "monitor",
      scope: "admin",
      expiresInDays: 30,
    });
    const row = await within(panel).findByRole("row", { name: /monitor/ });
    expect(within(row).getByRole("cell", { name: /^管理员$/ })).toBeVisible();
    expect(row).not.toHaveTextContent("manage_configuration");
    expect(
      `${JSON.stringify(window.localStorage)}${JSON.stringify(window.sessionStorage)}`,
    ).not.toContain("mf_test_only_secret_value");

    await userEvent.click(
      within(panel).getByRole("button", { name: "我已保存" }),
    );
    expect(within(panel).queryByLabelText("新令牌明文")).toBeNull();
    await userEvent.click(
      within(panel).getByRole("button", { name: "吊销令牌 monitor" }),
    );
    await userEvent.click(
      within(
        screen.getByRole("alertdialog", { name: "吊销 API 令牌" }),
      ).getByRole("button", { name: "确认吊销 monitor" }),
    );

    expect(await screen.findByText("已吊销 monitor")).toBeVisible();
    expect(within(panel).getByLabelText("令牌状态 已吊销")).toBeVisible();
    expect(
      `${JSON.stringify(window.localStorage)}${JSON.stringify(window.sessionStorage)}`,
    ).not.toContain("mf_test_only_secret_value");
  });

  it("keeps a lost issuance reconciliation pending when the list reread also fails", async () => {
    let tokenItem: Record<string, unknown> | null = null;
    let issueWrites = 0;
    let failNextList = false;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.endsWith("/auth/tokens") && init?.method === "POST") {
        issueWrites += 1;
        tokenItem = {
          tokenId: "token-lost",
          name: "lost-monitor",
          scope: "read_only",
          permissions: ["read"],
          createdAt: "2026-01-01T00:00:00+00:00",
          expiresAt: "2026-04-01T00:00:00+00:00",
          lastUsedAt: null,
          revokedAt: null,
          status: "active",
        };
        failNextList = true;
        throw new TypeError("issuance answer lost");
      }
      if (input.endsWith("/auth/tokens/token-lost/revoke")) {
        tokenItem = {
          ...(tokenItem ?? {}),
          status: "revoked",
          revokedAt: "2026-01-02T00:00:00+00:00",
        };
        return response(tokenItem);
      }
      if (input.endsWith("/auth/tokens")) {
        if (failNextList) {
          failNextList = false;
          throw new TypeError("token list unavailable");
        }
        return response({ items: tokenItem === null ? [] : [tokenItem] });
      }
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings")) return response(activeSettings());
      return response(activeStatus());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=tokens");

    const panel = await screen.findByRole("region", { name: "API 令牌" });
    await userEvent.type(
      within(panel).getByLabelText("令牌名称"),
      "lost-monitor",
    );
    await userEvent.click(
      within(panel).getByRole("button", { name: "签发令牌" }),
    );

    expect(await screen.findByText("签发结果待核实")).toBeVisible();
    expect(screen.getByText(/核对仍未完成/)).toBeVisible();
    expect(screen.queryByText(/列表已重新读取/)).toBeNull();
    expect(issueWrites).toBe(1);
    expect(
      await screen.findByText("API 令牌读取失败", { exact: true }),
    ).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
    expect(await screen.findByText("lost-monitor")).toBeVisible();
    expect(within(panel).getByLabelText("令牌状态 有效")).toBeVisible();
    await waitFor(() => expect(screen.queryByText(/核对仍未完成/)).toBeNull());
    expect(
      screen.getByText(/列表已重新读取。请按名称和签发时间找到对应记录/),
    ).toBeVisible();
    // The reconciliation only reread the durable list; the lost issue was
    // never replayed and no new issuance happened automatically.
    expect(issueWrites).toBe(1);

    await userEvent.click(
      within(panel).getByRole("button", { name: "吊销令牌 lost-monitor" }),
    );
    await userEvent.click(
      within(
        screen.getByRole("alertdialog", { name: "吊销 API 令牌" }),
      ).getByRole("button", { name: "确认吊销 lost-monitor" }),
    );
    expect(await screen.findByText("已吊销 lost-monitor")).toBeVisible();
    expect(issueWrites).toBe(1);
  });

  it("treats a proxy timeout on a committed issuance as pending and reconciles from the list", async () => {
    let tokenItem: Record<string, unknown> | null = null;
    let issueWrites = 0;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.endsWith("/auth/tokens") && init?.method === "POST") {
        issueWrites += 1;
        tokenItem = {
          tokenId: "token-timeout",
          name: "timeout-monitor",
          scope: "read_only",
          permissions: ["read"],
          createdAt: "2026-01-01T00:00:00+00:00",
          expiresAt: "2026-04-01T00:00:00+00:00",
          lastUsedAt: null,
          revokedAt: null,
          status: "active",
        };
        // The backend committed the token; the reverse proxy gave up first.
        return new Response("<html>Gateway Timeout</html>", {
          status: 504,
          headers: { "Content-Type": "text/html" },
        });
      }
      if (input.endsWith("/auth/tokens/token-timeout/revoke")) {
        tokenItem = {
          ...(tokenItem ?? {}),
          status: "revoked",
          revokedAt: "2026-01-02T00:00:00+00:00",
        };
        return response(tokenItem);
      }
      if (input.endsWith("/auth/tokens")) {
        return response({ items: tokenItem === null ? [] : [tokenItem] });
      }
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings")) return response(activeSettings());
      return response(activeStatus());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=tokens");

    const panel = await screen.findByRole("region", { name: "API 令牌" });
    await userEvent.type(
      within(panel).getByLabelText("令牌名称"),
      "timeout-monitor",
    );
    await userEvent.click(
      within(panel).getByRole("button", { name: "签发令牌" }),
    );

    expect(await screen.findByText("签发结果待核实")).toBeVisible();
    expect(
      await screen.findByText(/列表已按最新持久状态重新读取/),
    ).toBeVisible();
    expect(await screen.findByText("timeout-monitor")).toBeVisible();
    expect(within(panel).getByLabelText("令牌状态 有效")).toBeVisible();
    expect(within(panel).queryByLabelText("新令牌明文")).toBeNull();
    expect(issueWrites).toBe(1);

    await userEvent.click(
      within(panel).getByRole("button", { name: "吊销令牌 timeout-monitor" }),
    );
    await userEvent.click(
      within(
        screen.getByRole("alertdialog", { name: "吊销 API 令牌" }),
      ).getByRole("button", { name: "确认吊销 timeout-monitor" }),
    );
    expect(await screen.findByText("已吊销 timeout-monitor")).toBeVisible();
    expect(within(panel).getByLabelText("令牌状态 已吊销")).toBeVisible();
    expect(issueWrites).toBe(1);
  });

  it("treats a proxy timeout on a committed revocation as pending and rereads the list", async () => {
    let tokenItem: Record<string, unknown> = {
      tokenId: "token-revoke-timeout",
      name: "revoke-timeout-monitor",
      scope: "read_only",
      permissions: ["read"],
      createdAt: "2026-01-01T00:00:00+00:00",
      expiresAt: "2026-04-01T00:00:00+00:00",
      lastUsedAt: null,
      revokedAt: null,
      status: "active",
    };
    let revokeWrites = 0;
    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.endsWith("/auth/tokens/token-revoke-timeout/revoke")) {
        revokeWrites += 1;
        tokenItem = {
          ...tokenItem,
          status: "revoked",
          revokedAt: "2026-01-02T00:00:00+00:00",
        };
        // The backend committed the revocation; the reverse proxy timed out.
        return new Response("<html>Gateway Timeout</html>", {
          status: 504,
          headers: { "Content-Type": "text/html" },
        });
      }
      if (input.endsWith("/auth/tokens")) {
        return response({ items: [tokenItem] });
      }
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings")) return response(activeSettings());
      return response(activeStatus());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=tokens");

    const panel = await screen.findByRole("region", { name: "API 令牌" });
    expect(await screen.findByText("revoke-timeout-monitor")).toBeVisible();
    await userEvent.click(
      within(panel).getByRole("button", {
        name: "吊销令牌 revoke-timeout-monitor",
      }),
    );
    await userEvent.click(
      within(
        screen.getByRole("alertdialog", { name: "吊销 API 令牌" }),
      ).getByRole("button", {
        name: "确认吊销 revoke-timeout-monitor",
      }),
    );

    expect(await screen.findByText("吊销结果待核实")).toBeVisible();
    expect(
      await screen.findByText(/列表已按最新持久状态重新读取/),
    ).toBeVisible();
    expect(within(panel).getByLabelText("令牌状态 已吊销")).toBeVisible();
    expect(revokeWrites).toBe(1);
  });

  it("enters the shared session recovery when the token list is rejected", async () => {
    let listRejected = false;
    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.endsWith("/auth/tokens")) {
        return listRejected
          ? response({ error: { code: "unauthorized" } }, 401)
          : response({ items: [] });
      }
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings")) return response(activeSettings());
      return response(activeStatus());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=tokens");

    const panel = await screen.findByRole("region", { name: "API 令牌" });
    listRejected = true;
    await userEvent.click(
      within(panel).getByRole("button", { name: "刷新列表" }),
    );

    expect(
      await screen.findByRole("heading", { name: "Not authorized" }),
    ).toBeVisible();
    await waitFor(() => expect(authStore.getToken()).toBeNull());
    expect(authStore.isRejected()).toBe(true);
    expect(screen.queryByText(/已登录为/)).toBeNull();
    expect(screen.getByRole("link", { name: "登录" })).toBeVisible();
  });

  it("enters the same session recovery when issuance is rejected", async () => {
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.endsWith("/auth/tokens") && init?.method === "POST")
        return response({ error: { code: "unauthorized" } }, 401);
      if (input.endsWith("/auth/tokens")) return response({ items: [] });
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings")) return response(activeSettings());
      return response(activeStatus());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=tokens");

    const panel = await screen.findByRole("region", { name: "API 令牌" });
    await userEvent.type(
      within(panel).getByLabelText("令牌名称"),
      "rejected-issue",
    );
    await userEvent.click(
      within(panel).getByRole("button", { name: "签发令牌" }),
    );

    expect(
      await screen.findByRole("heading", { name: "Not authorized" }),
    ).toBeVisible();
    await waitFor(() => expect(authStore.getToken()).toBeNull());
    expect(authStore.isRejected()).toBe(true);
  });

  it("enters the same session recovery when revocation is rejected", async () => {
    const item = {
      tokenId: "token-revoke",
      name: "revoke-rejected",
      scope: "read_only",
      permissions: ["read"],
      createdAt: "2026-01-01T00:00:00+00:00",
      expiresAt: "2026-04-01T00:00:00+00:00",
      lastUsedAt: null,
      revokedAt: null,
      status: "active",
    };
    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes("/operations/automation/settings"))
        return automationUnavailable();
      if (input.endsWith("/auth/principal")) return principal();
      if (input.endsWith("/auth/tokens/token-revoke/revoke"))
        return response({ error: { code: "unauthorized" } }, 401);
      if (input.endsWith("/auth/tokens")) return response({ items: [item] });
      if (input.includes("/objects")) return objectsProjection();
      if (input.includes("/revisions/active-1")) return revisionDetail();
      if (input.includes("/system/settings")) return response(activeSettings());
      return response(activeStatus());
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("admin-token");
    renderApp("/configuration?panel=tokens");

    const panel = await screen.findByRole("region", { name: "API 令牌" });
    await userEvent.click(
      within(panel).getByRole("button", {
        name: "吊销令牌 revoke-rejected",
      }),
    );
    await userEvent.click(
      within(
        screen.getByRole("alertdialog", { name: "吊销 API 令牌" }),
      ).getByRole("button", {
        name: "确认吊销 revoke-rejected",
      }),
    );

    expect(
      await screen.findByRole("heading", { name: "Not authorized" }),
    ).toBeVisible();
    await waitFor(() => expect(authStore.getToken()).toBeNull());
    expect(authStore.isRejected()).toBe(true);
  });
});
