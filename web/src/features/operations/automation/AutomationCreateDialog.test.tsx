import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../../shared/api/auth-store";
import { renderWithProviders } from "../../../../tests/utils";
import { AutomationCreateDialog } from "./AutomationCreateDialog";

const TOKEN = "create-dialog-token";
const ACTIVE_REVISION = "active-create-1";
const DIGEST = "a".repeat(64);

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
  respond: (
    call: Call,
  ) => Response | Promise<Response> | undefined | Promise<undefined>,
): Call[] {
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

afterEach(() => {
  cleanup();
  authStore.clearToken();
  authStore.clearIntendedPath();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

function authority(overrides: Record<string, unknown> = {}) {
  return {
    active: {
      revisionId: ACTIVE_REVISION,
      version: 3,
      revisionSequence: 2,
      status: "active",
      digest: DIGEST,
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
      {
        id: "other",
        name: "Other",
        enabled: true,
        storageId: "other-storage",
        storagePath: "Other",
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
      enable: true,
      createEnabled: true,
    },
    actionReasons: {
      enable: null,
      createEnabled: null,
    },
    ...overrides,
  };
}

function definition(overrides: Record<string, unknown> = {}) {
  return {
    id: "automation-0123456789abcdef",
    name: "夜间整理",
    enabled: false,
    resourceLibraryId: "source",
    mode: "automatic-organization",
    itemLimit: 100,
    sourceScope: null,
    intervalSeconds: 3600,
    cron: null,
    timezone: null,
    ...overrides,
  };
}

function publication(action = "create") {
  return {
    action,
    definition: definition(),
    removed: null,
    active: {
      revisionId: "active-create-2",
      version: 4,
      revisionSequence: 3,
      status: "active",
      digest: "b".repeat(64),
    },
    sideEffects: "configuration_only",
  };
}

function principal() {
  return { principal_id: "create-operator" };
}

function filesDocument(path = "", entries: unknown[] = []) {
  return {
    configuration: { authority: "MANAGED", revisionId: ACTIVE_REVISION },
    resourceLibrary: {
      id: "source",
      name: "Source",
      enabled: true,
      rootPath: "Media",
      storage: {
        id: "source-storage",
        name: "Source storage",
        type: "local",
        readOnly: false,
      },
    },
    path,
    breadcrumbs:
      path === ""
        ? [{ name: "Source", path: "", isRoot: true }]
        : [
            { name: "Source", path: "", isRoot: true },
            { name: path, path, isRoot: false },
          ],
    entries,
    limit: 50,
    nextCursor: null,
    hasNext: false,
    exhausted: true,
    sideEffects: "none",
    retrySafe: true,
  };
}

function directoryEntry(name: string, path: string, traversable = true) {
  return {
    name,
    path,
    type: "directory",
    entryType: "directory",
    size: 0,
    modifiedAt: "2026-11-04T12:00:00+00:00",
    isDirectory: true,
    isSymlink: false,
    traversable,
    selectable: false,
  };
}

function renderDialog() {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  const onReceiptPending = vi.fn();
  authStore.setToken(TOKEN);
  renderWithProviders(
    <AutomationCreateDialog
      onClose={onClose}
      onCreated={onCreated}
      onReceiptPending={onReceiptPending}
    />,
  );
  return { onClose, onCreated, onReceiptPending };
}

async function expectReady() {
  await screen.findByRole("heading", { name: "新建自动化任务" });
  await screen.findByLabelText(/任务名称/);
}

describe("AutomationCreateDialog", () => {
  it("presents the grouped form with an off-by-default enable choice and no exposed internal ID", async () => {
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      return undefined;
    });
    const { onClose } = renderDialog();
    await expectReady();

    expect(
      screen.getByRole("region", { name: "基本信息与来源" }),
    ).toBeVisible();
    expect(screen.getByRole("region", { name: "运行时间" })).toBeVisible();
    expect(
      screen.getByRole("region", { name: "处理限制与启用状态" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "基本信息与来源" }),
    ).toBeNull();
    expect(screen.queryByRole("heading", { name: "运行时间" })).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "处理限制与启用状态" }),
    ).toBeNull();
    expect(screen.getByLabelText(/处理上限/)).toHaveValue("100");
    expect(screen.getByLabelText("执行频率")).toHaveValue("interval");
    expect(screen.getByLabelText("间隔单位")).toHaveValue("hours");
    expect(screen.queryByLabelText("Definition ID")).toBeNull();
    // The explicit enablement choice exists, defaults off, and says what it
    // will do; an unchanged session still submits nothing.
    const enableChoice = screen.getByLabelText(
      "启用定时计划",
    ) as HTMLInputElement;
    expect(enableChoice.checked).toBe(false);
    expect(enableChoice).toBeEnabled();
    // The shared compact switch exposes its state as a real switch control.
    expect(enableChoice).toHaveAttribute("role", "switch");
    expect(screen.getByRole("switch", { name: "启用定时计划" })).toBe(
      enableChoice,
    );
    expect(
      screen.getByText("默认停用。创建后可在任务列表或编辑中随时启用。"),
    ).toBeVisible();
    expect(screen.getByText(/^automation-[0-9a-f]{24}$/)).not.toBeVisible();
    expect(
      screen.getByText("创建后未启用，可在列表中启用或运行一次。"),
    ).toBeVisible();
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);

    // The internal identity is available only when the diagnostics are opened.
    await userEvent.click(screen.getByText(/诊断信息/));
    expect(screen.getByText(/^automation-[0-9a-f]{24}$/)).toBeVisible();
    expect(screen.getByText(ACTIVE_REVISION)).toBeVisible();

    // An unchanged session closes without a discard prompt or a publication.
    await userEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });

  it("submits one disabled create command with the exact Active fence and stable ID", async () => {
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "POST"
      ) {
        return jsonResponse(publication());
      }
      return undefined;
    });
    const { onClose, onCreated } = renderDialog();
    await expectReady();

    await userEvent.type(screen.getByLabelText(/任务名称/), "夜间整理");
    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "source");
    await userEvent.clear(screen.getByLabelText(/处理上限/));
    await userEvent.type(screen.getByLabelText(/处理上限/), "7");
    const interval = screen.getByLabelText("执行间隔");
    await userEvent.clear(interval);
    await userEvent.type(interval, "1.5");
    await userEvent.selectOptions(screen.getByLabelText("间隔单位"), "hours");
    await userEvent.dblClick(screen.getByRole("button", { name: "创建任务" }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    const creates = calls.filter(
      (call) =>
        call.method === "POST" &&
        call.url === "/api/operations/automation/definitions",
    );
    expect(creates).toHaveLength(1);
    expect(creates[0].body).toMatchObject({
      expectedRevisionId: ACTIVE_REVISION,
      expectedVersion: 2,
      expectedDigest: DIGEST,
      object: {
        id: expect.stringMatching(/^automation-[0-9a-f]{24}$/),
        name: "夜间整理",
        enabled: false,
        resourceLibraryId: "source",
        itemLimit: 7,
        sourceScope: "",
        intervalSeconds: 5400,
        cron: null,
        timezone: null,
      },
    });
    // An omitted enablement choice is never sent as a truthy value.
    expect(creates[0].body).not.toHaveProperty("enabled");
    expect(onCreated.mock.calls[0][0]).toMatchObject({
      id: "automation-0123456789abcdef",
      enabled: false,
    });
  });

  it("keeps a 409 conflict and rechecks the Active fence only on explicit request", async () => {
    let activeRevision = ACTIVE_REVISION;
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse({
          ...authority(),
          active: {
            ...(authority().active as Record<string, unknown>),
            revisionId: activeRevision,
            revisionSequence: activeRevision === ACTIVE_REVISION ? 2 : 5,
          },
        });
      }
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "POST"
      ) {
        if (call.body?.expectedRevisionId !== activeRevision) {
          return jsonResponse({ error: { code: "active_changed" } }, 409);
        }
        return jsonResponse(publication());
      }
      return undefined;
    });
    const { onCreated } = renderDialog();
    await expectReady();
    await userEvent.type(screen.getByLabelText(/任务名称/), "冲突后的任务");
    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "source");
    // A peer publication lands after this form observed its fence.
    activeRevision = "active-create-peer";
    await userEvent.click(screen.getByRole("button", { name: "创建任务" }));
    await screen.findByText(/配置已更新，未保存/);
    expect(screen.getByLabelText(/任务名称/)).toHaveValue("冲突后的任务");

    await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "创建任务" })).toBeEnabled(),
    );
    await userEvent.click(screen.getByRole("button", { name: "创建任务" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    const creates = calls.filter(
      (call) =>
        call.method === "POST" &&
        call.url === "/api/operations/automation/definitions",
    );
    expect(creates).toHaveLength(2);
    expect(creates[1].body?.expectedRevisionId).toBe("active-create-peer");
  });

  it("checks the original publication automatically after a lost create reply", async () => {
    const submitted = definition();
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (call.url === "/api/operations/automation/definitions") {
        return call.method === "GET"
          ? jsonResponse(authority())
          : jsonResponse({ error: { code: "unavailable" } }, 503);
      }
      if (call.url.endsWith("/publication-intent")) {
        return jsonResponse({
          state: "published",
          currentDefinitionState: "current",
          currentDefinition: { ...submitted, id: call.url.split("/").at(-2) },
          publication: publication(),
        });
      }
      return undefined;
    });
    const { onCreated, onReceiptPending } = renderDialog();
    await expectReady();
    await userEvent.type(screen.getByLabelText(/任务名称/), "夜间整理");
    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "source");
    await userEvent.click(screen.getByRole("button", { name: "创建任务" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onReceiptPending).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "核对本次创建" })).toBeNull();
    const submittedCall = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/definitions"),
    );
    const evidence = calls.filter((call) =>
      call.url.endsWith("/publication-intent"),
    );
    expect(evidence).toHaveLength(1);
    expect(evidence[0]?.body).toMatchObject({
      action: "create",
      object: (submittedCall?.body as { object?: unknown } | null)?.object,
    });
  });

  it("uses a bounded directory card and clears the old scope without a banner", async () => {
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      if (call.url.startsWith("/api/resource-libraries/source/files")) {
        return jsonResponse(
          filesDocument("", [
            directoryEntry("电影", "电影"),
            directoryEntry("blocked", "blocked", false),
          ]),
        );
      }
      return undefined;
    });
    renderDialog();
    await expectReady();
    await userEvent.selectOptions(
      screen.getByLabelText("来源范围"),
      "subdirectory",
    );
    expect(screen.getByRole("button", { name: "浏览目录" })).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "source");
    await userEvent.selectOptions(
      screen.getByLabelText("来源范围"),
      "subdirectory",
    );
    const browse = screen.getByRole("button", { name: "浏览目录" });
    await userEvent.click(browse);
    const picker = await screen.findByRole("dialog", {
      name: "选择来源子目录",
    });
    const blocked = within(picker).getByText("blocked").closest("li")!;
    expect(within(blocked).getByText("不可遍历")).toBeVisible();
    expect(within(blocked).queryByRole("button")).toBeNull();
    const movieRow = within(picker).getByText("电影").closest("li");
    expect(movieRow).not.toBeNull();
    await userEvent.click(
      within(movieRow as HTMLElement).getByRole("button", {
        name: "选择此目录",
      }),
    );
    await waitFor(() => expect(picker).not.toBeInTheDocument());
    expect(screen.getByLabelText("来源子目录")).toHaveValue("电影");
    expect(
      calls.some((call) =>
        call.url.includes("/resource-libraries/source/files"),
      ),
    ).toBe(true);

    await userEvent.click(browse);
    await screen.findByRole("dialog", { name: "选择来源子目录" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "选择来源子目录" }),
      ).toBeNull(),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(browse).toHaveFocus();
    expect(screen.getByLabelText("来源子目录")).toHaveValue("电影");

    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "other");
    expect(screen.getByLabelText("来源范围")).toHaveValue("root");
    expect(screen.queryByRole("textbox", { name: "来源子目录" })).toBeNull();
    expect(screen.queryByText(/原资源子目录已清空/)).toBeNull();
    await userEvent.selectOptions(
      screen.getByLabelText("来源范围"),
      "subdirectory",
    );
    expect(screen.getByLabelText("来源子目录")).toHaveValue("");
  });

  it("shows only the next run and keeps it while enabling and disabling", async () => {
    let resolvePreview!: (response: Response) => void;
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      if (call.url.endsWith("/schedule-preview")) {
        return new Promise<Response>((resolve) => {
          resolvePreview = resolve;
        });
      }
      return undefined;
    });
    renderDialog();
    await expectReady();
    await userEvent.type(screen.getByLabelText(/任务名称/), "预览任务");
    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "source");
    await waitFor(() => expect(resolvePreview).toBeDefined());

    const toggle = screen.getByRole("switch", { name: "启用定时计划" });
    await userEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(screen.getByRole("button", { name: "创建并启用" })).toBeVisible();
    resolvePreview(
      jsonResponse({
        scheduleType: "interval",
        timezone: null,
        intervalSeconds: 3600,
        cron: null,
        upcoming: [
          { at: "2027-01-02T10:00:00+00:00" },
          { at: "2027-01-02T11:00:00+00:00" },
        ],
        notes: [],
        zeroMutation: true,
      }),
    );
    const upcomingTime = await screen.findByText(/2027/);
    expect(upcomingTime).toHaveAttribute(
      "datetime",
      "2027-01-02T10:00:00+00:00",
    );

    await userEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(screen.getByRole("button", { name: "创建任务" })).toBeVisible();
    expect(upcomingTime).toBeVisible();
    await userEvent.click(toggle);
    expect(upcomingTime).toBeVisible();
    expect(
      calls.filter((call) => call.url.endsWith("/schedule-preview")),
    ).toHaveLength(1);
  });

  it("invalidates an old preview immediately and ignores its late response", async () => {
    const previewResolvers: Array<(response: Response) => void> = [];
    recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      if (call.url.endsWith("/schedule-preview")) {
        return new Promise<Response>((resolve) => {
          previewResolvers.push(resolve);
        });
      }
      return undefined;
    });
    renderDialog();
    await expectReady();
    await userEvent.type(screen.getByLabelText(/任务名称/), "预览任务");
    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "source");
    await waitFor(() => expect(previewResolvers).toHaveLength(1));

    const interval = screen.getByLabelText("执行间隔");
    await userEvent.clear(interval);
    await userEvent.type(interval, "2");
    await waitFor(() => expect(previewResolvers).toHaveLength(2));
    previewResolvers[1](
      jsonResponse({
        scheduleType: "interval",
        timezone: null,
        intervalSeconds: 7200,
        cron: null,
        upcoming: [{ at: "2027-01-02T10:00:00+00:00" }],
        notes: [],
        zeroMutation: true,
      }),
    );
    await screen.findByText(/2027/);

    previewResolvers[0](
      jsonResponse({
        scheduleType: "interval",
        timezone: null,
        intervalSeconds: 3600,
        cron: null,
        upcoming: [{ at: "2026-01-01T10:00:00+00:00" }],
        notes: [],
        zeroMutation: true,
      }),
    );
    await waitFor(() => expect(screen.queryByText(/2026/)).toBeNull());
    expect(screen.getByText(/2027/)).toBeVisible();
  });

  it("keeps the close choice and command outcome above the scrolling fields", async () => {
    recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      return undefined;
    });
    const { onClose } = renderDialog();
    await expectReady();
    const name = screen.getByLabelText(/任务名称/);
    await userEvent.type(name, "未保存任务");
    expect(name).toHaveFocus();

    // Escape from the top of the form hands the draft to an independent card.
    await userEvent.keyboard("{Escape}");
    const confirmation = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    expect(confirmation.querySelector("p, .mf-modal-body")).toBeNull();
    // The original form is no longer visible or interactive.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByDisplayValue("未保存任务")).not.toBeVisible();
    const keepEditing = within(confirmation).getByRole("button", {
      name: "继续编辑",
    });
    await waitFor(() => expect(keepEditing).toHaveFocus());
    expect(onClose).not.toHaveBeenCalled();

    // Continuing returns to the exact field and keeps the input.
    await userEvent.click(keepEditing);
    await waitFor(() =>
      expect(screen.getByDisplayValue("未保存任务")).toBeVisible(),
    );
    await waitFor(() =>
      expect(screen.getByLabelText(/任务名称/)).toHaveFocus(),
    );

    // A second close gesture after re-arming discards only on the explicit choice.
    await userEvent.click(screen.getByRole("button", { name: "取消" }));
    const secondConfirmation = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    await userEvent.click(
      within(secondConfirmation).getByRole("button", { name: "放弃并关闭" }),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("locks one create command and refuses a duplicate submit while it is in flight", async () => {
    let releaseCreate: ((response: Response) => void) | null = null;
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "POST"
      ) {
        return new Promise<Response>((resolve) => {
          releaseCreate = resolve;
        });
      }
      return undefined;
    });
    const { onCreated, onClose, onReceiptPending } = renderDialog();
    await expectReady();
    await userEvent.type(screen.getByLabelText(/任务名称/), "进行中的任务");
    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "source");

    await userEvent.click(screen.getByRole("button", { name: "创建任务" }));
    // The in-flight card keeps the submitted presentation: the primary button
    // keeps its own words and the retained command is not yet an unknown result.
    await waitFor(() => expect(releaseCreate).not.toBeNull());
    const primary = screen.getByRole("button", { name: "创建任务" });
    expect(primary).toHaveAttribute("aria-disabled", "true");
    expect(primary).not.toHaveAttribute("data-pending");
    expect(screen.queryByText("创建中…")).toBeNull();
    expect(screen.queryByRole("button", { name: "核对本次创建" })).toBeNull();
    expect(screen.queryByText("上次创建结果待核对")).toBeNull();
    expect(screen.queryByText("创建结果待核对")).toBeNull();

    // Enter, a second click and a duplicate submit event cannot issue another
    // create command while the first one is still in flight.
    await userEvent.keyboard("{Enter}");
    const formElement = document.querySelector("form");
    expect(formElement).not.toBeNull();
    fireEvent.submit(formElement as HTMLFormElement);
    fireEvent.submit(formElement as HTMLFormElement);
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" &&
          call.url === "/api/operations/automation/definitions",
      ),
    ).toHaveLength(1);

    // A definitive conflict did not publish and releases the locked command:
    // the submitted input stays for correction instead of a replay.
    const resolve = releaseCreate as ((response: Response) => void) | null;
    expect(resolve).not.toBeNull();
    (resolve as (response: Response) => void)(
      new Response(
        JSON.stringify({ error: { code: "configuration_version_conflict" } }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
    );
    await screen.findByText(/配置已更新，未保存/);
    expect(onReceiptPending).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/任务名称/)).toHaveValue("进行中的任务");
  });

  it("locates a rejected time plan at its field and keeps the submitted input", async () => {
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "POST"
      ) {
        return jsonResponse(
          {
            error: {
              code: "automation_definition_invalid_field",
              message: "Automation Task Definition field is invalid",
              details: {
                stage: "compose",
                durableState: "active_unchanged",
                sideEffects: "none",
                retrySafe: true,
                nextAction:
                  "correct the reported Automation Task Definition field, then save again",
              },
            },
          },
          400,
        );
      }
      return undefined;
    });
    renderDialog();
    await expectReady();
    await userEvent.type(screen.getByLabelText(/任务名称/), "非法计划任务");
    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "source");
    await userEvent.selectOptions(screen.getByLabelText("执行频率"), "cron");
    const cron = screen.getByLabelText("Cron 表达式");
    await userEvent.clear(cron);
    await userEvent.type(cron, "0 8 * * *");

    await userEvent.click(screen.getByRole("button", { name: "创建任务" }));
    await screen.findByText("创建未生效");
    const attention = screen.getByText(/请先检查“运行时间”中的 Cron/);
    expect(
      attention.closest("[data-automation-create-attention]"),
    ).not.toBeNull();
    expect(screen.queryByText(/后端返回码/)).toBeNull();
    // The correction is located at the exact schedule control, not at a raw code.
    await waitFor(() => expect(cron).toHaveFocus());
    expect(screen.getByLabelText("Cron 表达式")).toHaveValue("0 8 * * *");
    expect(screen.getByDisplayValue("非法计划任务")).toBeVisible();
    expect(screen.queryByRole("button", { name: "核对本次创建" })).toBeNull();
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" &&
          call.url === "/api/operations/automation/definitions",
      ),
    ).toHaveLength(1);
  });

  it("freezes the submitted create form in flight and after a refusal re-enables correction", async () => {
    let releaseCreate: ((response: Response) => void) | null = null;
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "POST"
      ) {
        return new Promise<Response>((resolve) => {
          releaseCreate = resolve;
        });
      }
      return undefined;
    });
    renderDialog();
    await expectReady();
    const name = screen.getByLabelText(/任务名称/) as HTMLInputElement;
    const enable = screen.getByLabelText("启用定时计划") as HTMLInputElement;
    await userEvent.type(name, "在途快照");
    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "source");

    await userEvent.click(screen.getByRole("button", { name: "创建任务" }));
    await waitFor(() => expect(releaseCreate).not.toBeNull());
    // The submitted command owns these exact values: the controls are really
    // disabled, so a later keystroke or toggle cannot be accepted and then
    // discarded by the command that already left.
    expect(name).toBeDisabled();
    expect(enable).toBeDisabled();
    expect(screen.getByLabelText(/资源库/)).toBeDisabled();
    await userEvent.type(name, "被丢弃的输入");
    expect(name).toHaveValue("在途快照");
    await userEvent.click(enable);
    expect(enable).not.toBeChecked();
    expect(screen.getByRole("button", { name: "创建任务" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.queryByText("创建中…")).toBeNull();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);

    const resolve = releaseCreate as unknown as (response: Response) => void;
    resolve(
      new Response(
        JSON.stringify({ error: { code: "automation_definition_invalid" } }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      ),
    );
    // A proved refusal releases the command: the same submitted input stays and
    // the operator can correct it for a deliberate next attempt.
    await screen.findByText("创建未生效");
    const corrected = screen.getByLabelText(/任务名称/) as HTMLInputElement;
    expect(corrected).toBeEnabled();
    await userEvent.clear(corrected);
    expect(corrected).toHaveValue("");
    await userEvent.type(corrected, "修正后的名称", { delay: null });
    expect(corrected).toHaveValue("修正后的名称");
    expect(screen.getByRole("button", { name: "创建任务" })).toBeEnabled();
  });

  it("floats a refused outcome above the footer instead of inserting it into the body", async () => {
    recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "POST"
      ) {
        return jsonResponse(
          { error: { code: "automation_definition_duplicate" } },
          409,
        );
      }
      return undefined;
    });
    renderDialog();
    await expectReady();
    const name = screen.getByLabelText(/任务名称/);
    await userEvent.type(name, "重复身份任务");
    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "source");
    const scroll = document.querySelector(".mf-automation-create-scroll");
    const footer = document.querySelector(".mf-automation-create-footer");
    await userEvent.click(screen.getByRole("button", { name: "创建任务" }));

    const message = await screen.findByRole("group", { name: "提交反馈" });
    expect(within(message).getByText("创建未生效")).toBeVisible();
    // The message is its own layer between the reading column and the footer:
    // it is not a body child, so it cannot push a field, resize the body or
    // shift the footer.
    expect(scroll?.contains(message)).toBe(false);
    expect(message.parentElement?.nextElementSibling).toBe(footer);
    expect(screen.getByLabelText(/任务名称/)).toHaveValue("重复身份任务");
    // The message closes and keeps the exact form, input and scroll identity.
    expect(
      within(message).getByRole("button", { name: "重新生成内部 ID" }),
    ).toBeVisible();
    await userEvent.click(
      within(message).getByRole("button", { name: "关闭提交提示" }),
    );
    expect(screen.queryByRole("group", { name: "提交反馈" })).toBeNull();
    expect(document.querySelector(".mf-automation-create-scroll")).toBe(scroll);
    expect(document.querySelector(".mf-automation-create-footer")).toBe(footer);
    expect(screen.getByLabelText(/任务名称/)).toHaveValue("重复身份任务");
    // Field-level validation hints are separate from the message layer.
    expect(screen.queryByText("有 1 处输入需要修正")).toBeNull();
  });

  it("asks before discarding edited input and keeps editing when asked", async () => {
    recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      return undefined;
    });
    const { onClose } = renderDialog();
    await expectReady();
    await userEvent.type(screen.getByLabelText(/任务名称/), "未保存任务");
    await userEvent.click(screen.getByRole("button", { name: "取消" }));
    const confirmation = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.click(
      within(confirmation).getByRole("button", { name: "继续编辑" }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByDisplayValue("未保存任务")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "取消" }));
    const discard = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    await userEvent.click(
      within(discard).getByRole("button", { name: "放弃并关闭" }),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
  it("closes without a discard decision when the name returns to its loaded value", async () => {
    recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      return undefined;
    });
    const { onClose } = renderDialog();
    await expectReady();
    const name = screen.getByLabelText(/任务名称/);
    await userEvent.type(name, "临时名称");
    await userEvent.clear(name);
    await userEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("creates and enables through one submission when the choice is explicit", async () => {
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "POST"
      ) {
        return jsonResponse(publication("create"));
      }
      return undefined;
    });
    const { onClose, onCreated } = renderDialog();
    await expectReady();

    await userEvent.type(screen.getByLabelText(/任务名称/), "启用任务");
    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "source");
    // The single explicit selection changes the primary action and its note
    // before anything is submitted.
    await userEvent.click(screen.getByLabelText("启用定时计划"));
    expect(
      screen.getByText(
        "保存时将同时启用：创建成功后立即按保存的计划定时运行。",
      ),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "创建并启用" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "创建并启用" }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    const creates = calls.filter(
      (call) =>
        call.method === "POST" &&
        call.url === "/api/operations/automation/definitions",
    );
    expect(creates).toHaveLength(1);
    // The explicit choice rides beside the candidate; the candidate itself
    // can never enable a publication on its own.
    expect(creates[0].body).toMatchObject({ enabled: true });
    expect((creates[0].body as Record<string, unknown>).object).toMatchObject({
      enabled: true,
    });
  });

  it("keeps enablement unavailable with its reason when the principal lacks scheduled permission", async () => {
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(
          authority({
            actions: {
              create: true,
              edit: true,
              copy: true,
              toggle: true,
              remove: true,
              enable: false,
              createEnabled: false,
            },
            actionReasons: {
              enable: "当前身份缺少定时执行权限，不能启用定时计划。",
              createEnabled: "当前身份缺少定时执行权限，不能启用定时计划。",
            },
          }),
        );
      }
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "POST"
      ) {
        return jsonResponse(publication());
      }
      return undefined;
    });
    const { onCreated } = renderDialog();
    await expectReady();

    const enableChoice = screen.getByLabelText("启用定时计划");
    expect(enableChoice).toBeDisabled();
    expect(
      screen.getByText("当前身份缺少定时执行权限，不能启用定时计划。"),
    ).toBeVisible();
    // The disabled create remains available and never carries an enablement.
    await userEvent.type(screen.getByLabelText(/任务名称/), "停用任务");
    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "source");
    await userEvent.click(screen.getByRole("button", { name: "创建任务" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    const creates = calls.filter(
      (call) =>
        call.method === "POST" &&
        call.url === "/api/operations/automation/definitions",
    );
    expect(creates).toHaveLength(1);
    expect(creates[0].body).not.toHaveProperty("enabled");
  });

  it("hands the durable enablement truth to the list instead of an in-card success block", async () => {
    recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "POST"
      ) {
        // The backend published the definition disabled despite the toggle:
        // the list feedback reads the durable truth, never the local choice.
        return jsonResponse(publication("create"));
      }
      return undefined;
    });
    const { onCreated, onClose } = renderDialog();
    await expectReady();
    await userEvent.type(screen.getByLabelText(/任务名称/), "真实状态任务");
    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "source");
    await userEvent.click(screen.getByLabelText("启用定时计划"));
    await userEvent.click(screen.getByRole("button", { name: "创建并启用" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    expect(onCreated.mock.calls[0][0]).toMatchObject({ enabled: false });
  });

  it("reconciles its own dropped 409 refusal without resubmitting", async () => {
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "POST"
      ) {
        return jsonResponse({ error: { code: "service_unavailable" } }, 503);
      }
      if (call.url.endsWith("/publication-intent")) {
        return jsonResponse({
          state: "rejected",
          publication: null,
          rejection: {
            status: 409,
            code: "configuration_version_conflict",
            details: {
              stage: "activate",
              durableState: "active_preserved",
              sideEffects: "none",
              retrySafe: true,
            },
          },
        });
      }
      return undefined;
    });
    const { onCreated } = renderDialog();
    await expectReady();
    await userEvent.type(screen.getByLabelText(/任务名称/), "拒绝核对任务");
    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "source");
    await userEvent.click(screen.getByRole("button", { name: "创建任务" }));
    await screen.findByText(/配置已更新，未保存/);
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/任务名称/)).toHaveValue("拒绝核对任务");
    expect(screen.getByRole("button", { name: "重新读取" })).toBeVisible();
    const posts = calls.filter(
      (call) =>
        call.method === "POST" &&
        call.url === "/api/operations/automation/definitions",
    );
    expect(posts).toHaveLength(1);
  });

  it("sends nothing when this save's own request context cannot be retained", async () => {
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(authority());
      }
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "POST"
      ) {
        return jsonResponse(publication());
      }
      return undefined;
    });
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (
        String(key).includes("automation-") &&
        String(key).includes("publication")
      ) {
        throw new DOMException("QuotaExceededError", "QuotaExceededError");
      }
      return original.call(this, key, value);
    });
    const { onCreated } = renderDialog();
    await expectReady();
    await userEvent.type(screen.getByLabelText(/任务名称/), "存储已满任务");
    await userEvent.selectOptions(screen.getByLabelText(/资源库/), "source");
    await userEvent.click(screen.getByRole("button", { name: "创建任务" }));
    await screen.findByText(/浏览器无法保存这次创建的核对信息/);
    expect(onCreated).not.toHaveBeenCalled();
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" &&
          call.url === "/api/operations/automation/definitions",
      ),
    ).toHaveLength(0);
  });

  it("uses the reviewed configuration for current resource library choices", async () => {
    let reviewed = false;
    let posts = 0;
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return jsonResponse(principal());
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(
          reviewed
            ? authority({
                active: {
                  ...(authority().active as Record<string, unknown>),
                  revisionId: "active-reviewed",
                  revisionSequence: 6,
                },
                resourceLibraries: [
                  {
                    id: "source",
                    name: "Source",
                    enabled: true,
                    storageId: "source-storage",
                    storagePath: "Media",
                  },
                  {
                    id: "other",
                    name: "Other",
                    enabled: false,
                    storageId: "other-storage",
                    storagePath: "Other",
                  },
                  {
                    id: "replacement",
                    name: "Replacement",
                    enabled: true,
                    storageId: "other-storage",
                    storagePath: "Other",
                  },
                ],
              })
            : authority(),
        );
      }
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "POST"
      ) {
        posts += 1;
        return posts === 1
          ? jsonResponse({ error: { code: "active_changed" } }, 409)
          : jsonResponse(publication());
      }
      return undefined;
    });
    const { onCreated } = renderDialog();
    await expectReady();
    await userEvent.type(screen.getByLabelText(/任务名称/), "换库任务");
    const library = screen.getByLabelText(/资源库/);
    await userEvent.selectOptions(library, "other");
    await userEvent.click(screen.getByRole("button", { name: "创建任务" }));
    await screen.findByText(/配置已更新，未保存/);

    reviewed = true;
    await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await waitFor(() =>
      expect(screen.getByRole("option", { name: "Replacement" })).toBeVisible(),
    );
    expect(
      screen.getByRole("option", { name: "Other（已停用）" }),
    ).toBeVisible();
    expect(library).toHaveValue("other");
    expect(screen.getByLabelText(/任务名称/)).toHaveValue("换库任务");
    await userEvent.click(screen.getByRole("button", { name: "创建任务" }));
    expect(posts).toBe(1);
    await userEvent.selectOptions(library, "replacement");
    await userEvent.click(screen.getByRole("button", { name: "创建任务" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(posts).toBe(2);
    const submitted = calls.filter(
      (call) =>
        call.method === "POST" &&
        call.url === "/api/operations/automation/definitions",
    );
    expect(submitted[1]?.body).toMatchObject({
      expectedRevisionId: "active-reviewed",
      object: { resourceLibraryId: "replacement" },
    });
  });
});
