import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../../shared/api/auth-store";
import { renderApp } from "../../../../tests/utils";

/**
 * Component/router proof for the native Automation definition lifecycle page.
 *
 * The documents mirror the exact projections the real Python API publishes
 * (proved by tests/test_v2_automation_lifecycle.py). The assertions prove the
 * operator journey and its safety properties: one checked 保存 publishes the
 * intended successor, a new definition is offered disabled, enable/copy/removal
 * are separate explicit commands with confirmation where it matters, the exact
 * request method/path/body is used, and no control appears for a state the
 * backend does not advertise.
 */

const TOKEN = "lifecycle-token";
const ACTIVE_REVISION = "revision-active-1";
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
        respond(call) ?? jsonResponse({ error: { code: "not_found" } }, 404)
      );
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  authStore.clearToken();
  authStore.clearIntendedPath();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

const ACTIVE = {
  revisionId: ACTIVE_REVISION,
  version: 3,
  revisionSequence: 2,
  status: "active",
  digest: DIGEST,
};

function formAuthority() {
  return {
    active: ACTIVE,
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
        storageId: "s",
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
      toggle: true,
      remove: true,
      enable: true,
      createEnabled: true,
    },
    actionReasons: {
      enable: null,
      createEnabled: null,
    },
  };
}

function definition(overrides: Record<string, unknown> = {}) {
  return {
    id: "nightly",
    name: "Nightly",
    enabled: false,
    resourceLibraryId: "source",
    mode: "automatic-organization",
    itemLimit: 10,
    sourceScope: null,
    intervalSeconds: 3600,
    cron: null,
    timezone: null,
    ...overrides,
  };
}

function editProjection() {
  return {
    definition: definition(),
    active: ACTIVE,
    definitionState: "active",
    sideEffects: "none",
  };
}

function removalImpact() {
  return {
    definition: {
      id: "nightly",
      name: "Nightly",
      enabled: false,
      mode: "automatic-organization",
    },
    definitionState: "active",
    references: { total: 0, items: [], truncated: false },
    authority: { status: "none" },
    active: ACTIVE,
    sideEffects: "none",
  };
}

function publication(action: string, value: Record<string, unknown> | null) {
  return {
    action,
    definition: value,
    removed: value === null ? { id: "nightly" } : null,
    active: {
      ...ACTIVE,
      revisionId: "revision-active-2",
      version: 4,
      revisionSequence: 3,
    },
    sideEffects: "configuration_only",
  };
}

async function connect(token = TOKEN) {
  authStore.setToken(token);
}

/** Stub the authenticated-principal read every lifecycle render now issues. */
function principalResponse(): Response {
  return jsonResponse({ principal_id: "lifecycle-operator" });
}

describe("AutomationLifecyclePage", () => {
  it("publishes each confirmed save, returns to the list and continues after re-opening", async () => {
    let active = ACTIVE;
    let saved = definition();
    const commands: Call[] = [];
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return principalResponse();
      if (
        call.url.endsWith("/automation/definitions") &&
        call.method === "GET"
      ) {
        return jsonResponse({ ...formAuthority(), active });
      }
      if (call.url.endsWith("/nightly/removal-impact"))
        return jsonResponse(removalImpact());
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "GET"
      ) {
        return jsonResponse({ ...editProjection(), definition: saved, active });
      }
      if (
        call.method === "PUT" ||
        call.url.endsWith("/nightly/enable") ||
        call.url.endsWith("/nightly/disable")
      ) {
        commands.push(call);
        if (call.body?.expectedRevisionId !== active.revisionId) {
          return jsonResponse({ error: { code: "active_changed" } }, 409);
        }
        saved =
          call.method === "PUT"
            ? definition(call.body?.object as Record<string, unknown>)
            : { ...saved, enabled: call.url.endsWith("/nightly/enable") };
        active = {
          ...active,
          revisionId: `own-${commands.length}`,
          revisionSequence: active.revisionSequence + 1,
        };
        return jsonResponse({ ...publication("save", saved), active });
      }
      return undefined;
    });
    await connect();
    const { router } = renderApp("/operations/automation/lifecycle/nightly");
    const name = await screen.findByLabelText(/任务名称/);
    await userEvent.clear(name);
    await userEvent.type(name, "Updated");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    // The confirmed Save returns to the original list: the card closes and
    // the saved row is what the list presents.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(saved.name).toBe("Updated"));
    // Re-opening the same definition continues editing against the confirmed
    // publication: the backfill is the saved value and the next command uses
    // its fence.
    await router.navigate({
      to: "/operations/automation/lifecycle/$definitionId",
      params: { definitionId: "nightly" },
    });
    const reopenedName = await screen.findByLabelText(/任务名称/);
    await waitFor(() => expect(reopenedName).toHaveValue("Updated"));
    // The shared enable switch only changes the form choice: the publication
    // is the same explicit Save, and no immediate enable command exists.
    await userEvent.click(screen.getByLabelText("启用定时计划"));
    expect(calls.some((call) => call.url.endsWith("/nightly/enable"))).toBe(
      false,
    );
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saved.enabled).toBe(true));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await router.navigate({
      to: "/operations/automation/lifecycle/$definitionId",
      params: { definitionId: "nightly" },
    });
    const secondOpenName = await screen.findByLabelText(/任务名称/);
    await waitFor(() => expect(secondOpenName).toHaveValue("Updated"));
    expect(screen.getByLabelText("启用定时计划")).toBeChecked();
    await userEvent.click(screen.getByLabelText("启用定时计划"));
    await userEvent.clear(secondOpenName);
    await userEvent.type(secondOpenName, "Updated again");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saved.name).toBe("Updated again"));
    await waitFor(() => expect(saved.enabled).toBe(false));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(commands.map((call) => call.body?.expectedRevisionId)).toEqual([
      ACTIVE_REVISION,
      "own-1",
      "own-2",
    ]);
    expect(
      calls.filter(
        (call) =>
          call.method !== "GET" && !call.url.endsWith("/schedule-preview"),
      ),
    ).toEqual(commands);
  });

  it("closes an edit without a prompt when its fields return to the loaded values", async () => {
    recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return principalResponse();
      if (
        call.url.endsWith("/automation/definitions") &&
        call.method === "GET"
      ) {
        return jsonResponse(formAuthority());
      }
      if (call.url.endsWith("/nightly/removal-impact"))
        return jsonResponse(removalImpact());
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "GET"
      ) {
        return jsonResponse(editProjection());
      }
      return undefined;
    });
    await connect();
    renderApp("/operations/automation/lifecycle/nightly");
    await screen.findByRole("heading", { name: "编辑自动化任务" });
    const name = screen.getByLabelText(/任务名称/) as HTMLInputElement;
    const baseline = name.value;
    await userEvent.type(name, "临时");
    await userEvent.clear(name);
    await userEvent.type(name, baseline);
    await userEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "编辑自动化任务" }),
      ).toBeNull(),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("keeps the submitted edit unchanged and blocks a duplicate Save", async () => {
    const sent: Call[] = [];
    let completeSave!: (response: Response) => void;
    recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return principalResponse();
      if (call.url.endsWith("/automation/definitions") && call.method === "GET")
        return jsonResponse(formAuthority());
      if (call.url.endsWith("/nightly/removal-impact"))
        return jsonResponse(removalImpact());
      if (call.url.endsWith("/definitions/nightly") && call.method === "GET")
        return jsonResponse(editProjection());
      if (call.url.endsWith("/definitions/nightly") && call.method === "PUT") {
        sent.push(call);
        return new Promise<Response>((resolve) => {
          completeSave = resolve;
        });
      }
      return undefined;
    });
    await connect();
    renderApp("/operations/automation/lifecycle/nightly");
    const dialog = await screen.findByRole("dialog", {
      name: "编辑自动化任务",
    });
    const form = within(dialog);
    const name = form.getByLabelText(/任务名称/);
    const save = form.getByRole("button", { name: "保存" });
    await userEvent.clear(name);
    await userEvent.type(name, "Submitted");
    await userEvent.click(save);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).toBeEnabled(); // Native disabled styling must not flash.
    expect(form.getByLabelText(/任务名称/)).toBe(name);
    expect(save).not.toHaveAttribute("data-pending");
    expect(form.queryByText(/发布结果待核对|保存暂不可用/)).toBeNull();
    await userEvent.type(name, "Later typing");
    await userEvent.click(save);
    expect(name).toHaveValue("Submitted");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({
      expectedRevisionId: ACTIVE_REVISION,
      object: { id: "nightly", name: "Submitted" },
    });
    completeSave(
      jsonResponse(publication("save", definition({ name: "Submitted" }))),
    );
    expect(
      await screen.findByText("已保存「Submitted」，当前停用。"),
    ).toBeVisible();
    expect(await screen.findByText("清单读取失败")).toBeVisible();
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  });

  it("paints only the edit save button after the silent half second", async () => {
    let completeSave!: (response: Response) => void;
    recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return principalResponse();
      if (call.url.endsWith("/automation/definitions") && call.method === "GET")
        return jsonResponse(formAuthority());
      if (call.url.endsWith("/nightly/removal-impact"))
        return jsonResponse(removalImpact());
      if (call.url.endsWith("/definitions/nightly") && call.method === "GET")
        return jsonResponse(editProjection());
      if (call.url.endsWith("/definitions/nightly") && call.method === "PUT") {
        return new Promise<Response>((resolve) => {
          completeSave = resolve;
        });
      }
      return undefined;
    });
    await connect();
    renderApp("/operations/automation/lifecycle/nightly");
    const dialog = await screen.findByRole("dialog", {
      name: "编辑自动化任务",
    });
    const form = within(dialog);
    const save = form.getByRole("button", { name: "保存" });
    await userEvent.clear(form.getByLabelText(/任务名称/));
    await userEvent.type(form.getByLabelText(/任务名称/), "Slow");
    const startedAt = Date.now();
    await userEvent.click(save);
    // The silent first half second keeps the ordinary presentation.
    expect(save).not.toHaveAttribute("data-pending");
    await waitFor(() => expect(save).toHaveAttribute("data-pending"), {
      timeout: 1_500,
    });
    const progressShownAt = Date.now();
    expect(progressShownAt - startedAt).toBeLessThan(1_500);
    expect(save).toHaveAttribute("aria-label", "正在保存");
    completeSave(
      jsonResponse(publication("save", definition({ name: "Slow" }))),
    );
    expect(
      await screen.findByText(
        "已保存「Slow」，当前停用。",
        {},
        { timeout: 3_000 },
      ),
    ).toBeVisible();
    expect(await screen.findByText("清单读取失败")).toBeVisible();
    expect(Date.now() - progressShownAt).toBeGreaterThanOrEqual(400);
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  });

  it("automatically verifies a lost Save against its frozen input and fence", async () => {
    let active = ACTIVE;
    let saved = definition();
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return principalResponse();
      if (call.url.endsWith("/automation/definitions") && call.method === "GET")
        return jsonResponse({ ...formAuthority(), active });
      if (call.url.endsWith("/nightly/removal-impact"))
        return jsonResponse(removalImpact());
      if (call.url.endsWith("/definitions/nightly") && call.method === "GET")
        return jsonResponse({ ...editProjection(), definition: saved, active });
      if (call.url.endsWith("/definitions/nightly") && call.method === "PUT") {
        saved = definition(call.body?.object as Record<string, unknown>);
        active = publication("edit", saved).active;
        // Publication committed; the successful write response was lost.
        return jsonResponse({ error: { code: "response_lost" } }, 503);
      }
      if (call.url.endsWith("/nightly/publication-intent"))
        return jsonResponse({
          state: "published",
          publication: { ...publication("edit", saved), active },
          currentDefinitionState: "current",
          currentDefinition: saved,
          currentActive: active,
        });
      return undefined;
    });
    await connect();
    const { router } = renderApp("/operations/automation/lifecycle/nightly");
    const dialog = await screen.findByRole("dialog", {
      name: "编辑自动化任务",
    });
    const form = within(dialog);
    const name = form.getByLabelText(/任务名称/);
    await userEvent.clear(name);
    await userEvent.type(name, "Submitted once");
    await userEvent.click(form.getByRole("button", { name: "保存" }));
    expect(
      await screen.findByText("已保存「Submitted once」，当前停用。"),
    ).toBeVisible();
    expect(await screen.findByText("清单读取失败")).toBeVisible();
    expect(form.queryByRole("button", { name: "核对本次发布" })).toBeNull();
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    const read = calls.find((call) =>
      call.url.endsWith("/nightly/publication-intent"),
    );
    const writes = calls.filter((call) => call.method === "PUT");
    expect(writes).toHaveLength(1);
    expect(read?.body).toMatchObject({
      action: "edit",
      ...writes[0]?.body,
    });

    await router.navigate({
      to: "/operations/automation/lifecycle/$definitionId",
      params: { definitionId: "nightly" },
    });
    const reopened = within(
      await screen.findByRole("dialog", { name: "编辑自动化任务" }),
    );
    expect(reopened.getByLabelText(/任务名称/)).toHaveValue("Submitted once");
    await userEvent.click(reopened.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(calls.filter((call) => call.method === "PUT")).toHaveLength(2),
    );
    expect(
      calls.filter((call) => call.method === "PUT")[1]?.body
        ?.expectedRevisionId,
    ).toBe("revision-active-2");
  });

  it("keeps enablement in the shared form and no longer offers lifecycle commands", async () => {
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return principalResponse();
      }
      if (
        call.url.endsWith("/automation/definitions") &&
        call.method === "GET"
      ) {
        return jsonResponse(formAuthority());
      }
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "GET"
      ) {
        return jsonResponse(editProjection());
      }
      if (call.url.endsWith("/nightly/removal-impact")) {
        return jsonResponse(removalImpact());
      }
      if (call.method === "PUT") {
        return jsonResponse(
          publication(
            "edit",
            definition({
              ...(call.body?.object as Record<string, unknown>),
              enabled: true,
            }),
          ),
        );
      }
      return undefined;
    });
    await connect();
    renderApp("/operations/automation/lifecycle/nightly");
    await screen.findByRole("heading", { name: "编辑自动化任务" });
    const dialog = within(screen.getByRole("dialog"));

    // The screenshot's lifecycle group is gone: no duplicate enable/copy
    // commands and no separate refresh button in its place. Copy lives on the
    // list next to 编辑 and removal has its own list card.
    expect(dialog.queryByRole("heading", { name: "生命周期操作" })).toBeNull();
    expect(dialog.queryByRole("button", { name: "启用定时计划" })).toBeNull();
    expect(dialog.queryByRole("button", { name: "停用定时计划" })).toBeNull();
    expect(dialog.queryByRole("button", { name: "复制为停用定义" })).toBeNull();
    expect(dialog.queryByRole("button", { name: "刷新" })).toBeNull();
    expect(dialog.queryByRole("button", { name: "移除定义" })).toBeNull();
    expect(dialog.queryByText("引用安全的移除定义")).toBeNull();

    // The shared switch changes only the form choice, then the explicit Save
    // publishes it through the same checked command.
    const toggle = dialog.getByLabelText("启用定时计划");
    expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(
      calls.some(
        (call) =>
          call.method !== "GET" && !call.url.endsWith("/schedule-preview"),
      ),
    ).toBe(false);
    await userEvent.click(dialog.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "PUT" &&
            call.url.endsWith("/automation/definitions/nightly"),
        ),
      ).toBe(true),
    );
    const save = calls.find((call) => call.method === "PUT");
    expect((save?.body?.object as Record<string, unknown>).enabled).toBe(true);
    expect(
      calls.some(
        (call) =>
          call.url.endsWith("/nightly/enable") ||
          call.url.endsWith("/nightly/disable") ||
          call.url.endsWith("/nightly/copy"),
      ),
    ).toBe(false);
  });

  it("does not retain the old destructive removal controls in the edit card", async () => {
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return principalResponse();
      }
      if (
        call.url.endsWith("/automation/definitions") &&
        call.method === "GET"
      ) {
        return jsonResponse(formAuthority());
      }
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "GET"
      ) {
        return jsonResponse(editProjection());
      }
      return undefined;
    });
    await connect();
    renderApp("/operations/automation/lifecycle/nightly");
    await screen.findByRole("heading", { name: "编辑自动化任务" });
    expect(screen.queryByRole("button", { name: "移除定义" })).toBeNull();
    expect(screen.queryByLabelText(/我确认移除此定义/)).toBeNull();
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("calculates upcoming times without publishing anything", async () => {
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return principalResponse();
      }
      if (
        call.url.endsWith("/automation/definitions") &&
        call.method === "GET"
      ) {
        return jsonResponse(formAuthority());
      }
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "GET"
      ) {
        return jsonResponse(editProjection());
      }
      if (call.url.endsWith("/nightly/removal-impact")) {
        return jsonResponse(removalImpact());
      }
      if (call.url.endsWith("/schedule-preview")) {
        return jsonResponse({
          scheduleType: "interval",
          timezone: null,
          intervalSeconds: 3600,
          cron: null,
          upcoming: [{ at: "2026-01-01T01:00:00+00:00" }],
          notes: ["interval schedules repeat from first evaluation"],
          enabled: false,
          zeroMutation: true,
          sideEffects: "none",
        });
      }
      return undefined;
    });
    await connect();
    renderApp("/operations/automation/lifecycle/nightly");
    await screen.findByRole("heading", { name: "编辑自动化任务" });
    // The shared card calculates the backend upcoming times automatically and
    // renders them in the chosen timezone; the read is zero-mutation and
    // publishes nothing.
    await screen.findByText(/2026/);
    expect(
      calls.some(
        (call) =>
          call.method !== "GET" && !call.url.endsWith("/schedule-preview"),
      ),
    ).toBe(false);
  });

  it("shows only a close action when the authority document is malformed", async () => {
    recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return principalResponse();
      }
      if (
        call.url.endsWith("/automation/definitions") &&
        call.method === "GET"
      ) {
        // A missing digest is malformed authority evidence: the page must fail
        // closed instead of offering a Save it cannot fence.
        return jsonResponse({
          ...formAuthority(),
          active: { ...ACTIVE, digest: "" },
        });
      }
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "GET"
      ) {
        return jsonResponse(editProjection());
      }
      return undefined;
    });
    await connect();
    renderApp("/operations/automation/lifecycle/nightly");
    const failed = await screen.findByRole("dialog", { name: "读取失败" });
    expect(within(failed).getByText("加载失败")).toBeVisible();
    expect(within(failed).getByRole("button", { name: "关闭" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
  });

  it("reports corrupt published evidence as unavailable, never a draft candidate", async () => {
    // P1 regression: the backend now answers the affected lifecycle read with
    // configuration_unavailable when the published evidence is corrupt. The
    // edit entry must not present a draft candidate or an editable definition.
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return principalResponse();
      }
      if (
        call.url.endsWith("/automation/definitions") &&
        call.method === "GET"
      ) {
        return jsonResponse(formAuthority());
      }
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "GET"
      ) {
        return jsonResponse(
          {
            error: {
              code: "configuration_unavailable",
              message:
                "the durable publication evidence for Automation Task Definition 'nightly' could not be read completely",
              details: {
                reason: "historical_evidence_unavailable",
                durableState: "managed_active_unavailable",
                sideEffects: "none",
                retrySafe: true,
                nextAction:
                  "inspect configuration status and stage a replacement Draft",
              },
            },
          },
          503,
        );
      }
      return undefined;
    });
    await connect();
    renderApp("/operations/automation/lifecycle/nightly");
    const failed = await screen.findByRole("dialog", { name: "读取失败" });
    expect(within(failed).getByText("加载失败")).toBeVisible();
    expect(within(failed).getByRole("button", { name: "关闭" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
    expect(screen.queryByLabelText(/任务名称/)).toBeNull();
    expect(screen.queryByText("draft-only")).toBeNull();
    // No command was published behind the operator's back.
    expect(
      calls.some((call) => call.method === "PUT" || call.method === "POST"),
    ).toBe(false);
  });

  it("targets a saved copy's edit route after discarding unsaved origin input", async () => {
    // A saved copy's edit URL is an existing entry. Navigating to it from
    // another edit must never carry the origin's unsaved values or identity.
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return principalResponse();
      }
      if (
        call.url.endsWith("/automation/definitions") &&
        call.method === "GET"
      ) {
        return jsonResponse(formAuthority());
      }
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "GET"
      ) {
        return jsonResponse(editProjection());
      }
      if (call.url.endsWith("/nightly/removal-impact")) {
        return jsonResponse(removalImpact());
      }
      if (
        call.url.endsWith("/automation/definitions/nightly-copy") &&
        call.method === "GET"
      ) {
        return jsonResponse({
          definition: definition({
            id: "nightly-copy",
            name: "Nightly copy",
          }),
          active: { ...ACTIVE, revisionId: "revision-active-2" },
          definitionState: "active",
          sideEffects: "none",
        });
      }
      if (
        call.url.endsWith("/automation/definitions/nightly-copy") &&
        call.method === "PUT"
      ) {
        return jsonResponse(
          publication("edit", definition({ id: "nightly-copy" })),
        );
      }
      if (call.url.endsWith("/nightly-copy/removal-impact")) {
        return jsonResponse(removalImpact());
      }
      return undefined;
    });
    await connect();
    const { router } = renderApp("/operations/automation/lifecycle/nightly");
    await screen.findByRole("heading", { name: "编辑自动化任务" });
    // Change the origin's name without saving.
    await userEvent.type(screen.getByLabelText(/任务名称/), " retained");
    // Follow the saved copy's edit address; an idle route change discards the
    // previous local input and opens the copy's own read.
    void router.navigate({
      to: "/operations/automation/lifecycle/$definitionId",
      params: { definitionId: "nightly-copy" },
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url.endsWith("/automation/definitions/nightly-copy") &&
            call.method === "GET",
        ),
      ).toBe(true),
    );
    // The retained origin input is not applied to the copy route; the Save
    // publishes the copy's own loaded values under the copy identity.
    const opened = within(
      await screen.findByRole("dialog", { name: "编辑自动化任务" }),
    );
    expect(opened.getByLabelText(/任务名称/)).toHaveValue("Nightly copy");
    await userEvent.click(opened.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "PUT" &&
            call.url.endsWith("/automation/definitions/nightly-copy"),
        ),
      ).toBe(true),
    );
    const save = calls.find(
      (call) =>
        call.method === "PUT" &&
        call.url.endsWith("/automation/definitions/nightly-copy"),
    );
    expect(save?.body).toMatchObject({
      object: { id: "nightly-copy", name: "Nightly copy" },
    });
    expect(
      calls.some(
        (call) =>
          call.method === "PUT" &&
          call.url.endsWith("/automation/definitions/nightly"),
      ),
    ).toBe(false);
  });

  it("publishes a cleared source scope instead of keeping the stored value", async () => {
    // P1-4 regression: the scope field is always submitted, so clearing it
    // and saving publishes the cleared scope.
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return principalResponse();
      }
      if (
        call.url.endsWith("/automation/definitions") &&
        call.method === "GET"
      ) {
        return jsonResponse(formAuthority());
      }
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "GET"
      ) {
        return jsonResponse({
          definition: definition({ sourceScope: "incoming" }),
          active: ACTIVE,
          definitionState: "active",
          sideEffects: "none",
        });
      }
      if (call.url.endsWith("/nightly/removal-impact")) {
        return jsonResponse(removalImpact());
      }
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "PUT"
      ) {
        return jsonResponse(publication("edit", definition()));
      }
      return undefined;
    });
    await connect();
    renderApp("/operations/automation/lifecycle/nightly");
    await screen.findByRole("heading", { name: "编辑自动化任务" });
    await screen.findByDisplayValue("incoming");
    // The card's clear interaction switches the scope to the whole library;
    // the cleared value is exactly what the save publishes.
    await userEvent.selectOptions(screen.getByLabelText("来源范围"), "root");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "PUT" &&
            call.url.endsWith("/automation/definitions/nightly"),
        ),
      ).toBe(true),
    );
    const save = calls.find(
      (call) =>
        call.method === "PUT" &&
        call.url.endsWith("/automation/definitions/nightly"),
    );
    expect(save?.body).toMatchObject({ object: { sourceScope: "" } });
  });

  it("accepts a fractional interval value", async () => {
    // P1-4 regression: interval seconds are finite positive numbers.
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return principalResponse();
      }
      if (
        call.url.endsWith("/automation/definitions") &&
        call.method === "GET"
      ) {
        return jsonResponse(formAuthority());
      }
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "GET"
      ) {
        return jsonResponse({
          definition: definition({ intervalSeconds: 1.5 }),
          active: ACTIVE,
          definitionState: "active",
          sideEffects: "none",
        });
      }
      if (call.url.endsWith("/nightly/removal-impact")) {
        return jsonResponse(removalImpact());
      }
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "PUT"
      ) {
        return jsonResponse(publication("edit", definition()));
      }
      return undefined;
    });
    await connect();
    renderApp("/operations/automation/lifecycle/nightly");
    await screen.findByRole("heading", { name: "编辑自动化任务" });
    await screen.findByDisplayValue("1.5");
    // The form accepts and saves the supported fractional value.
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "PUT" &&
            call.url.endsWith("/automation/definitions/nightly"),
        ),
      ).toBe(true),
    );
    const save = calls.find(
      (call) =>
        call.method === "PUT" &&
        call.url.endsWith("/automation/definitions/nightly"),
    );
    expect(save?.body).toMatchObject({ object: { intervalSeconds: 1.5 } });
  });

  it("offers daily and weekly schedule conveniences compiled to Cron", async () => {
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return principalResponse();
      }
      if (
        call.url.endsWith("/automation/definitions") &&
        call.method === "GET"
      ) {
        return jsonResponse(formAuthority());
      }
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "GET"
      ) {
        return jsonResponse(editProjection());
      }
      if (call.url.endsWith("/nightly/removal-impact")) {
        return jsonResponse(removalImpact());
      }
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "PUT"
      ) {
        return jsonResponse(publication("edit", definition()));
      }
      return undefined;
    });
    await connect();
    renderApp("/operations/automation/lifecycle/nightly");
    await screen.findByRole("heading", { name: "编辑自动化任务" });
    await userEvent.selectOptions(screen.getByLabelText("执行频率"), "daily");
    // The daily convenience keeps its exact time control and compiles to the
    // same canonical Cron the backend already consumes.
    await screen.findByLabelText("每天运行时间");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "PUT" &&
            call.url.endsWith("/automation/definitions/nightly"),
        ),
      ).toBe(true),
    );
    const save = calls.find(
      (call) =>
        call.method === "PUT" &&
        call.url.endsWith("/automation/definitions/nightly"),
    );
    expect(save?.body).toMatchObject({
      object: { cron: "0 8 * * *", intervalSeconds: null },
    });
  });

  it("does not silently repin a retained candidate after the Active changes", async () => {
    // P1 regression: open a definition, change only its Name without saving.
    // Another legitimate writer publishes item limit 9. Refresh. The retained
    // form still shows the operator's input, but the Save command must use
    // the authority snapshot belonging to that retained input — never the
    // refreshed Active identity. The page surfaces the stale candidate and
    // blocks Save until the operator deliberately re-adopts the current
    // values, so a concurrent edit can never be silently overwritten.
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return principalResponse();
      }
      if (
        call.url.endsWith("/automation/definitions") &&
        call.method === "GET"
      ) {
        return jsonResponse(formAuthority());
      }
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "GET"
      ) {
        return jsonResponse(editProjection());
      }
      if (call.url.endsWith("/nightly/removal-impact")) {
        return jsonResponse(removalImpact());
      }
      return undefined;
    });
    await connect();
    renderApp("/operations/automation/lifecycle/nightly");
    await screen.findByRole("heading", { name: "编辑自动化任务" });
    // Change only the Name; the retained candidate is composed against the
    // observed Active revision.
    await userEvent.type(screen.getByLabelText(/任务名称/), " retained");
    // Another writer publishes; every authority read after the original render
    // observes the newer revision.
    let authorityReads = 0;
    const refused: Call[] = [];
    const peerPublished = true;
    const secondAuthority = jsonResponse({
      ...formAuthority(),
      active: {
        ...ACTIVE,
        revisionId: "revision-active-2",
        version: 4,
        revisionSequence: 3,
        digest: "b".repeat(64),
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url === "/api/auth/principal") {
          return principalResponse();
        }
        if (url.endsWith("/automation/definitions") && method === "GET") {
          authorityReads += 1;
          return secondAuthority.clone();
        }
        if (
          url.endsWith("/automation/definitions/nightly") &&
          method === "GET"
        ) {
          // The real edit projection always resolves the definition and its
          // own exact Active identity together, so after the peer published
          // the re-read carries the newer fence with the current values.
          return peerPublished
            ? jsonResponse({
                definition: definition(),
                active: {
                  ...ACTIVE,
                  revisionId: "revision-active-2",
                  version: 4,
                  revisionSequence: 3,
                  digest: "b".repeat(64),
                },
                definitionState: "active",
                sideEffects: "none",
              })
            : jsonResponse(editProjection());
        }
        if (url.endsWith("/nightly/removal-impact")) {
          return jsonResponse(removalImpact());
        }
        if (
          url.endsWith("/automation/definitions/nightly") &&
          method === "PUT"
        ) {
          // The backend's authoritative fence refuses the retained candidate.
          refused.push({
            url,
            method,
            body: JSON.parse(String(init?.body)) as Record<string, unknown>,
          });
          return jsonResponse(
            { error: { code: "configuration_version_conflict" } },
            409,
          );
        }
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }),
    );
    // The explicit Save is refused by the newer Active. The page then re-reads
    // the current state (not a resubmission) and reports the stale candidate.
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(refused).toHaveLength(1));
    await waitFor(() => expect(authorityReads).toBeGreaterThanOrEqual(1));
    // The retained input is still visible (no silent value replacement), but
    // the page truthfully reports the stale candidate and blocks Save.
    expect(screen.getByLabelText(/任务名称/)).toHaveValue("Nightly retained");
    await screen.findByText(/配置已更新，未保存/);
    const save = screen.getByRole("button", { name: "保存" });
    expect(save).toBeDisabled();
    // Closing the conflict message keeps the draft and the blocked Save, and
    // leaves a keyboard-reachable reopen entry: the reviewed values can still
    // be re-read and adopted without closing the card and losing the draft.
    await userEvent.click(screen.getByRole("button", { name: "关闭提交提示" }));
    expect(screen.queryByRole("group", { name: "提交反馈" })).toBeNull();
    expect(screen.getByLabelText(/任务名称/)).toHaveValue("Nightly retained");
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    await userEvent.click(
      screen.getByRole("button", { name: "查看待处理提示" }),
    );
    await screen.findByRole("group", { name: "提交反馈" });
    const dialog = screen.getByRole("dialog", { name: "编辑自动化任务" });
    expect(
      within(dialog).getByRole("button", { name: "重新读取" }),
    ).toBeVisible();
    expect(refused).toHaveLength(1);
    expect(refused[0]?.body).toMatchObject({
      expectedRevisionId: ACTIVE_REVISION,
      expectedDigest: DIGEST,
      object: { name: "Nightly retained" },
    });
    expect(calls.filter((call) => call.method === "PUT")).toHaveLength(0);
    // The deliberate re-adoption replaces the candidate with the current
    // durable values and the current authority, then Save targets the route's
    // definition with the fresh fence.
    await userEvent.click(
      within(dialog).getByRole("button", {
        name: "重新读取",
      }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText(/任务名称/)).toHaveValue("Nightly retained"),
    );
    const freshSave = screen.getByRole("button", { name: "保存" });
    await waitFor(() => expect(freshSave).toBeEnabled());
  });

  it("re-adoption re-reads the definition with its own fence and preserves the peer's fields", async () => {
    // P1 regression: open a definition (item limit 5), change only its Name
    // without saving. Another legitimate writer publishes item limit 9.
    // Refresh blocks Save; pressing re-adoption must load the *current*
    // durable values (limit 9) together with the fence they were read with —
    // never the cached limit 5 paired with the newer fence — so the operator's
    // Save preserves the peer's durable field.
    let peerPublished = false;
    const savedBodies: Record<string, unknown>[] = [];
    const dynamicFetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url === "/api/auth/principal") {
          return principalResponse();
        }
        if (url.endsWith("/automation/definitions") && method === "GET") {
          // The authority read observes the peer's publication once it lands.
          return peerPublished
            ? jsonResponse({
                ...formAuthority(),
                active: {
                  ...ACTIVE,
                  revisionId: "revision-active-2",
                  version: 4,
                  revisionSequence: 3,
                  digest: "b".repeat(64),
                },
              })
            : jsonResponse(formAuthority());
        }
        if (
          url.endsWith("/automation/definitions/nightly") &&
          method === "GET"
        ) {
          // The edit projection resolves the definition and its own exact
          // Active identity together: the peer's limit 9 travels with the
          // peer's fence, so the reviewed values and the offered authority
          // always belong to the same publication.
          return peerPublished
            ? jsonResponse({
                definition: definition({ intervalSeconds: 32400 }),
                active: {
                  ...ACTIVE,
                  revisionId: "revision-active-2",
                  version: 4,
                  revisionSequence: 3,
                  digest: "b".repeat(64),
                },
                definitionState: "active",
                sideEffects: "none",
              })
            : jsonResponse(editProjection());
        }
        if (url.endsWith("/nightly/removal-impact")) {
          return jsonResponse(removalImpact());
        }
        if (
          url.endsWith("/automation/definitions/nightly") &&
          method === "PUT"
        ) {
          const body = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          >;
          if (body.expectedRevisionId !== "revision-active-2") {
            return jsonResponse(
              { error: { code: "configuration_version_conflict" } },
              409,
            );
          }
          savedBodies.push(body);
          return jsonResponse(
            publication(
              "edit",
              definition({ intervalSeconds: 32400, name: "Nightly" }),
            ),
          );
        }
        return jsonResponse({ error: { code: "not_found" } }, 404);
      },
    );
    vi.stubGlobal("fetch", dynamicFetch);
    await connect();
    renderApp("/operations/automation/lifecycle/nightly");
    await screen.findByRole("heading", { name: "编辑自动化任务" });
    expect(screen.getByLabelText("执行间隔")).toHaveValue("3600");
    // The operator changes only the Name; the candidate is composed against
    // the observed Active revision.
    await userEvent.type(screen.getByLabelText(/任务名称/), " retained");
    // Another legitimate writer publishes item limit 9.
    peerPublished = true;
    // The explicit Save is refused by the peer's newer Active; the page then
    // re-reads the current state instead of silently repinning the candidate.
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await screen.findByText(/配置已更新，未保存/);
    await expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    // The task itself changed while this card was open: the explicit review
    // keeps the operator's Name, reports the changed target and never writes
    // the older item limit back. A fresh open is the only next step.
    await userEvent.click(
      within(screen.getByRole("dialog", { name: "编辑自动化任务" })).getByRole(
        "button",
        { name: "重新读取" },
      ),
    );
    expect(await screen.findByText("当前配置已被修改")).toBeVisible();
    expect(screen.getByRole("group", { name: "提交反馈" })).toHaveTextContent(
      "本次输入不会覆盖新配置。请关闭后从清单重新打开。",
    );
    expect(screen.getByLabelText("执行间隔")).toHaveValue("3600");
    await expect(screen.getByLabelText(/任务名称/)).toHaveValue(
      "Nightly retained",
    );
    await expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(savedBodies).toHaveLength(0);
  });

  it("re-opens only the confirmed save's own values and fence while the definition read is slow", async () => {
    // Immediate re-edit waits for one fresh projection that pairs the saved
    // fields with their own Active fence.
    let saved = definition();
    let active = ACTIVE;
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return principalResponse();
      if (call.url.endsWith("/automation/definitions") && call.method === "GET")
        return jsonResponse({ ...formAuthority(), active });
      if (call.url.endsWith("/nightly/removal-impact"))
        return jsonResponse(removalImpact());
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "GET"
      )
        return jsonResponse({ ...editProjection(), definition: saved, active });
      if (call.method === "PUT") {
        // The real authority refuses a candidate whose fence is not its own
        // observed Active; the fake enforces the same rule.
        if (call.body?.expectedRevisionId !== active.revisionId) {
          return jsonResponse({ error: { code: "active_changed" } }, 409);
        }
        saved = definition(call.body?.object as Record<string, unknown>);
        active = {
          ...active,
          revisionId: `confirmed-${calls.filter((item) => item.method === "PUT").length}`,
          revisionSequence: active.revisionSequence + 1,
          digest: "d".repeat(64),
        };
        return jsonResponse({ ...publication("save", saved), active });
      }
      return undefined;
    });
    await connect();
    const { router } = renderApp("/operations/automation/lifecycle/nightly");
    await screen.findByRole("heading", { name: "编辑自动化任务" });
    await userEvent.clear(screen.getByLabelText(/任务名称/));
    await userEvent.type(screen.getByLabelText(/任务名称/), "启用并保存");
    await userEvent.clear(screen.getByLabelText("执行间隔"));
    await userEvent.type(screen.getByLabelText("执行间隔"), "12");
    await userEvent.click(screen.getByLabelText("启用定时计划"));
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(saved.enabled).toBe(true));
    expect(saved.name).toBe("启用并保存");
    const confirmedRevision = active.revisionId;

    const readFetch = globalThis.fetch;
    let releaseRead: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let waitingForEdit = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (
          init?.method === "GET" &&
          String(input).endsWith("/automation/definitions/nightly")
        ) {
          waitingForEdit = true;
          await gate;
        }
        return readFetch(input, init);
      }),
    );
    await router.navigate({
      to: "/operations/automation/lifecycle/$definitionId",
      params: { definitionId: "nightly" },
    });
    await waitFor(() => expect(waitingForEdit).toBe(true));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.filter((call) => call.method === "PUT")).toHaveLength(1);
    releaseRead?.();
    const reopened = within(
      await screen.findByRole("dialog", { name: "编辑自动化任务" }),
    ).getByLabelText(/任务名称/);
    await waitFor(() => expect(reopened).toHaveValue("启用并保存"));
    expect(screen.getByLabelText("执行间隔")).toHaveValue("12");
    expect(screen.getByLabelText("启用定时计划")).toBeChecked();

    await userEvent.clear(reopened);
    await userEvent.type(reopened, "只改名称");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saved.name).toBe("只改名称"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const writes = calls.filter((call) => call.method === "PUT");
    expect(writes).toHaveLength(2);
    expect(writes[1]?.body?.expectedRevisionId).toBe(confirmedRevision);
    // Only the Name changed, so the enablement chosen in the previous confirmed
    // save survives the second Save.
    expect((writes[1]?.body?.object as Record<string, unknown>).enabled).toBe(
      true,
    );
    expect(
      (writes[1]?.body?.object as Record<string, unknown>).intervalSeconds,
    ).toBe(12);
    expect(saved.enabled).toBe(true);
  });

  it("never publishes an older definition read on a newer Active's fence", async () => {
    // P1 regression (B49.2-03): the authority read can legitimately observe a
    // newer Active than the definition projection the card backfilled from.
    // The exact values and their fence are one read, so the card can never
    // submit the older fields against the newer revision: it reports the stale
    // candidate, publishes nothing, and only a deliberate re-read of the
    // current values is published.
    const peerActive = {
      ...ACTIVE,
      revisionId: "revision-peer",
      version: 7,
      revisionSequence: 6,
      digest: "c".repeat(64),
    };
    let peerRead = false;
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return principalResponse();
      if (call.url.endsWith("/automation/definitions") && call.method === "GET")
        return jsonResponse({ ...formAuthority(), active: peerActive });
      if (call.url.endsWith("/nightly/removal-impact"))
        return jsonResponse(removalImpact());
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "GET"
      )
        return peerRead
          ? jsonResponse({
              ...editProjection(),
              definition: definition({ intervalSeconds: 32400 }),
              active: peerActive,
            })
          : jsonResponse(editProjection());
      if (call.method === "PUT") {
        if (call.body?.expectedRevisionId !== peerActive.revisionId) {
          return jsonResponse({ error: { code: "active_changed" } }, 409);
        }
        return jsonResponse({
          ...publication(
            "save",
            definition(call.body?.object as Record<string, unknown>),
          ),
          active: peerActive,
        });
      }
      return undefined;
    });
    await connect();
    renderApp("/operations/automation/lifecycle/nightly");
    const name = await screen.findByLabelText(/\u4efb\u52a1\u540d\u79f0/);
    await waitFor(() => expect(name).toHaveValue("Nightly"));
    // The values shown are the ones the projection read together with its own
    // Active; the newer authority Active is never joined to them.
    expect(screen.getByLabelText("执行间隔")).toHaveValue("3600");
    await userEvent.clear(name);
    await userEvent.type(name, "\u4e0d\u5e94\u53d1\u5e03");
    await screen.findByText(/配置已更新，未保存/);
    expect(screen.getByRole("button", { name: "\u4fdd\u5b58" })).toBeDisabled();
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
    // The deliberate re-read adopts the peer's current values with the Active
    // they were read with, so the next Save is fenced exactly.
    peerRead = true;
    await userEvent.click(
      within(screen.getByRole("dialog", { name: "编辑自动化任务" })).getByRole(
        "button",
        { name: "\u91cd\u65b0\u8bfb\u53d6" },
      ),
    );
    await screen.findByText("当前配置已被修改");
    expect(screen.getByRole("group", { name: "提交反馈" })).toHaveTextContent(
      "本次输入不会覆盖新配置。请关闭后从清单重新打开。",
    );
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
  });

  it("keeps a candidate composed from a newer projection savable", async () => {
    // The definition projection can legitimately be re-read after a peer
    // publication while this dialog's authority query still reports the older
    // Active. Input composed against those newer values is current, so the page
    // must not report it as stale or block it: the Save carries the projection's
    // own fence and the peer's field survives.
    const newerActive = {
      ...ACTIVE,
      revisionId: "revision-newer",
      version: 5,
      revisionSequence: 4,
      digest: "e".repeat(64),
    };
    const calls = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") return principalResponse();
      if (call.url.endsWith("/automation/definitions") && call.method === "GET")
        return jsonResponse({ ...formAuthority(), active: ACTIVE });
      if (call.url.endsWith("/nightly/removal-impact"))
        return jsonResponse(removalImpact());
      if (
        call.url.endsWith("/automation/definitions/nightly") &&
        call.method === "GET"
      )
        return jsonResponse({
          ...editProjection(),
          definition: definition({ intervalSeconds: 32400 }),
          active: newerActive,
        });
      if (call.method === "PUT") {
        return jsonResponse({
          ...publication(
            "save",
            definition(call.body?.object as Record<string, unknown>),
          ),
          active: newerActive,
        });
      }
      return undefined;
    });
    await connect();
    renderApp("/operations/automation/lifecycle/nightly");
    const name = await screen.findByLabelText(/\u4efb\u52a1\u540d\u79f0/);
    await waitFor(() => expect(name).toHaveValue("Nightly"));
    await userEvent.type(name, " retained");
    expect(screen.queryByText(/配置已更新，未保存/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "\u4fdd\u5b58" }));
    await waitFor(() =>
      expect(calls.some((call) => call.method === "PUT")).toBe(true),
    );
    const write = calls.find((call) => call.method === "PUT");
    expect(write?.body?.expectedRevisionId).toBe("revision-newer");
    expect(
      (write?.body?.object as Record<string, unknown>).intervalSeconds,
    ).toBe(32400);
  });
});
