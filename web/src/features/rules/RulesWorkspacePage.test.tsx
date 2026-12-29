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
import { rulesPayload } from "../../entities/rules/rules-workspace.test";
import { renderApp } from "../../../tests/utils";
import {
  copyProjectionPayload,
  editProjectionPayload,
  formAuthorityPayload,
  namingEditProjectionPayload,
  namingCopyProjectionPayload,
} from "./rules-form-fixtures";

afterEach(() => {
  cleanup();
  authStore.clearToken();
  vi.unstubAllGlobals();
});

/** Route-aware fetch stub: reads stay reads, commands record their envelopes. */
function stubRules(
  options: {
    readonly inventory?: unknown;
    readonly inventoryStatus?: number;
    readonly authority?: unknown;
    readonly editProjection?: unknown;
    readonly copyProjection?: unknown;
  } = {},
) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const url = String(input);
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    const json = (payload: unknown, status = 200) =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    if (url.endsWith("/api/auth/principal"))
      return json({ principal_id: "rules-principal-a" });
    if (url.split("?")[0].endsWith("/operations/rules/inventory"))
      return json(
        options.inventory ?? rulesPayload,
        options.inventoryStatus ?? 200,
      );
    if (
      url.split("?")[0].endsWith("/operations/rules/recognition-configurations")
    ) {
      const inventory = (options.inventory ??
        rulesPayload) as typeof rulesPayload;
      if (
        options.inventoryStatus !== undefined &&
        options.inventoryStatus !== 200
      ) {
        return json(inventory, options.inventoryStatus);
      }
      if (!inventory.available) {
        return json({ error: { code: "configuration_unavailable" } }, 503);
      }
      if (
        !inventory.sections ||
        !Array.isArray(inventory.sections.recognitionConfigurations)
      ) {
        return json({ error: { code: "invalid_request" } }, 400);
      }
      return json({
        active: inventory.active,
        canManage: inventory.canManage,
        hasMore: false,
        nextAfter: null,
        items: inventory.sections.recognitionConfigurations.map(
          ({ id, name, enabled }) => ({ id, name, enabled }),
        ),
      });
    }
    if (url.endsWith("/operations/rules/form-authority"))
      return json(options.authority ?? formAuthorityPayload);
    if (url.includes("/operations/rules/previews/"))
      return json({
        revisionId: "candidate-revision",
        revisionVersion: 2,
        revisionDigest: "b".repeat(64),
        status: "completed",
        stale: false,
        result: { recognitionType: "movie" },
        message: "candidate preview completed",
        nextAction: "review the result",
        failureCategory: null,
      });
    if (url.includes("/operations/rules/objects/")) {
      if (method !== "GET")
        return json({
          state: "COMMITTED",
          submissionId: body.submissionId,
          revisionId: "22222222-2222-4222-8222-222222222222",
        });
      const naming = url.includes("/objects/namingPolicies");
      if (url.endsWith("/copy"))
        return json(
          options.copyProjection ??
            (naming ? namingCopyProjectionPayload : copyProjectionPayload),
        );
      return json(
        options.editProjection ??
          (naming ? namingEditProjectionPayload : editProjectionPayload),
      );
    }
    return json({ error: { code: "not_found", message: "x" } }, 404);
  });
  vi.stubGlobal("fetch", mock);
  return { mock, calls };
}

const inventoryPath = "/api/operations/rules/inventory";

describe("RulesWorkspacePage", () => {
  it.each([401, 403, 500])(
    "uses the shared read boundary for HTTP %s without exposing the inventory",
    async (status) => {
      const { calls } = stubRules({
        inventoryStatus: status,
        inventory: {
          error: {
            code:
              status === 401
                ? "unauthorized"
                : status === 403
                  ? "forbidden"
                  : "unavailable",
            message: "read failed",
          },
        },
      });
      authStore.setToken("rules-token");
      renderApp("/rules");
      if (status === 401 || status === 403) {
        await screen.findByRole("heading", {
          name: status === 401 ? "Not authorized" : "Forbidden",
        });
      } else {
        await screen.findByRole("heading", { name: "整理规则" });
        expect(
          await screen.findByText("暂时无法读取识别配置清单。"),
        ).toBeVisible();
        expect(
          screen.getByRole("button", { name: "重新读取" }),
        ).toBeInTheDocument();
      }
      expect(screen.queryByRole("table")).toBeNull();
      if (status === 401 || status === 403) {
        expect(
          screen.queryByRole("button", { name: "添加识别配置" }),
        ).toBeNull();
      } else {
        expect(
          screen.getByRole("button", { name: "添加识别配置" }),
        ).toBeDisabled();
      }
      expect(calls.every((call) => call.method === "GET")).toBe(true);
    },
  );

  it("reads on entry without automatic focus or visibility rereads", async () => {
    const { mock, calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    await screen.findByRole("listitem", { name: /Movie naming/ });
    const before = mock.mock.calls.filter(([input]) =>
      String(input).split("?")[0].endsWith("/operations/rules/inventory"),
    ).length;
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    const after = mock.mock.calls.filter(([input]) =>
      String(input).split("?")[0].endsWith("/operations/rules/inventory"),
    ).length;
    expect(after).toBe(before);
    expect(
      screen.getByRole("listitem", { name: /Movie naming/ }),
    ).toBeVisible();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("deep-links to a full-width inventory with no drawer or editor open", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules");
    expect(
      await screen.findByRole("navigation", { name: "规则分类" }),
    ).toBeVisible();
    // The content header carries the Rules title; the navigation appears
    // once the Active inventory has actually resolved.
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Organizing rules" }),
    ).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { name: "识别配置" })).toBeVisible();
    // Page entry is a pure read (inventory + principal identity): no card,
    // no form, no command.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    expect(
      calls.filter((call) =>
        call.url.includes("/operations/rules/recognition-configurations"),
      ),
    ).toHaveLength(1);
  });

  it("shows list failure on a whole-read failure and retries exactly once per click", async () => {
    let fail = true;
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/auth/principal"))
          return new Response(
            JSON.stringify({ principal_id: "rules-principal-a" }),
          );
        if (url.split("?")[0].endsWith("/operations/rules/inventory")) {
          reads += 1;
          if (fail)
            return new Response(
              JSON.stringify({
                error: { code: "unavailable", message: "temporarily down" },
              }),
              { status: 503 },
            );
          return new Response(JSON.stringify(rulesPayload));
        }
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
        });
      }),
    );
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    expect(await screen.findByText("暂时无法读取命名规则清单。")).toBeVisible();
    expect(screen.queryByRole("listitem", { name: /Movie naming/ })).toBeNull();
    fail = false;
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "重新读取" }));
    await screen.findByRole("listitem", { name: /Movie naming/ });
    expect(reads).toBe(2);
    // A successful manual read restores the current list, not a stale label.
    expect(
      screen.getByRole("listitem", { name: /Movie naming/ }),
    ).toBeVisible();
  });

  it("row selection and an automatic reread never open an editor or write", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("heading", { name: "Special" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "筛选状态" })).toBeNull();
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise((resolve) => window.setTimeout(resolve, 20));
    // Nothing but one GET read happened through the whole read journey.
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("only the explicit Add action opens the create drawer", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "命名规则" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "添加命名规则" }));
    const dialog = await screen.findByRole("dialog", { name: "添加命名规则" });
    expect(dialog).toBeVisible();
    // The drawer renders the backend field authority, not an invented form.
    expect(within(dialog).getByLabelText(/名称/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "保存" })).toBeEnabled();
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    // Opening the drawer read the typed form authority; it wrote nothing.
    expect(calls.filter((call) => call.method !== "GET").length).toBe(0);
  });

  it("one explicit save publishes the successor with the captured Active identity", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "命名规则" }));
    await user.click(screen.getByRole("button", { name: "添加命名规则" }));
    const dialog = await screen.findByRole("dialog", { name: "添加命名规则" });
    await user.type(within(dialog).getByLabelText(/^ID/), "movie");
    const name = within(dialog).getByLabelText(/^名称/);
    await user.clear(name);
    await user.type(name, "Movie");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "POST" &&
            call.url.endsWith("/operations/rules/objects/namingPolicies"),
        ),
      ).toBe(true),
    );
    const command = calls.find((call) => call.method === "POST")!;
    expect(command.body).toMatchObject({
      object: expect.objectContaining({ id: "movie", name: "Movie" }),
      expectedRevisionId: expect.any(String),
      expectedVersion: expect.any(Number),
      expectedDigest: expect.any(String),
    });
    // A known-success closes the drawer and refetches the Active inventory.
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(
      calls.filter(
        (call) => call.url.includes(inventoryPath) && call.method === "GET",
      ).length,
    ).toBeGreaterThanOrEqual(2);
    expect(await screen.findByText("「Movie」添加成功")).toBeVisible();
  });

  it("a rejected save keeps the prior Active message and the correctable input", async () => {
    const failing = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = (init?.method ?? "GET").toUpperCase();
        const url = String(input);
        if (url.endsWith("/api/auth/principal"))
          return new Response(
            JSON.stringify({ principal_id: "rules-principal-a" }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          );
        if (method === "POST")
          return new Response(
            JSON.stringify({
              state: "NOT_COMMITTED",
              submissionId: JSON.parse(String(init?.body)).submissionId,
              failure: { code: "rules_duplicate" },
            }),
            {
              status: 409,
              headers: { "Content-Type": "application/json" },
            },
          );
        if (url.split("?")[0].endsWith("/operations/rules/inventory"))
          return new Response(JSON.stringify(rulesPayload), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        if (url.endsWith("/operations/rules/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        return new Response(JSON.stringify(namingEditProjectionPayload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    );
    vi.stubGlobal("fetch", failing);
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "命名规则" }));
    await user.click(screen.getByRole("button", { name: "添加命名规则" }));
    const dialog = await screen.findByRole("dialog", { name: "添加命名规则" });
    await user.type(within(dialog).getByLabelText(/^ID/), "A");
    const name = within(dialog).getByLabelText(/^名称/);
    await user.clear(name);
    await user.type(name, "Duplicate");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("本次未保存：ID 已存在，请更换 ID");
    // The typed input survives the failure inside the still-open drawer.
    expect(within(dialog).getByLabelText(/^ID/)).toHaveValue("A");
    expect(within(dialog).getByLabelText(/^名称/)).toHaveValue("Duplicate");
  });

  it("a missing write response reads only that submission receipt", async () => {
    const { mock, calls } = stubRules();
    const fallback = mock.getMockImplementation()!;
    let submissionId: string | undefined;
    mock.mockImplementation(async (input, init) => {
      if (init?.method === "POST") {
        submissionId = JSON.parse(String(init.body)).submissionId;
        throw new TypeError("network response lost");
      }
      if (String(input).includes("/objects/submission?")) {
        expect(String(input)).toContain(`submissionId=${submissionId}`);
        return new Response(
          JSON.stringify({
            state: "COMMITTED",
            submissionId,
            revisionId: "policy-revision",
          }),
        );
      }
      return fallback(input, init);
    });
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "添加命名规则" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "添加命名规则" });
    await user.type(within(dialog).getByLabelText(/^ID/), "receipt");
    await user.type(within(dialog).getByLabelText(/^名称/), "Receipt");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(
      () => expect(screen.getByText("「Receipt」添加成功")).toBeVisible(),
      { timeout: 3500 },
    );
    expect(submissionId).toBeTruthy();
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
    expect(
      mock.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
    expect(
      mock.mock.calls.filter(([url]) =>
        String(url).includes("/objects/submission?"),
      ),
    ).toHaveLength(1);
  });

  it("warns before discarding unsaved input; a repeated close never discards", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "命名规则" }));
    await user.click(screen.getByRole("button", { name: "添加命名规则" }));
    const dialog = await screen.findByRole("dialog", { name: "添加命名规则" });
    await user.type(within(dialog).getByLabelText(/^ID/), "keep-me");
    await user.click(
      within(dialog).getByRole("button", { name: "关闭规则表单" }),
    );
    // The original form is removed from sight and accessibility; only the
    // independent confirmation can receive the next decision.
    const confirmation = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(dialog).getByLabelText(/^ID/)).toHaveValue("keep-me");
    // Its close control is the safe side: returning keeps everything intact.
    await user.click(
      within(confirmation).getByRole("button", {
        name: "关闭提示并继续编辑",
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("dialog", { name: "添加命名规则" }),
      ).toBeVisible(),
    );
    expect(within(dialog).getByLabelText(/^ID/)).toHaveValue("keep-me");

    // Explicit continue returns to the fields, input intact.
    await user.click(
      within(dialog).getByRole("button", { name: "关闭规则表单" }),
    );
    const continuePrompt = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    await user.click(
      within(continuePrompt).getByRole("button", { name: "继续编辑" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("dialog", { name: "添加命名规则" }),
      ).toBeVisible(),
    );
    expect(within(dialog).getByLabelText(/^ID/)).toHaveValue("keep-me");

    // Only an explicit discard forgets the candidate.
    await user.click(
      within(dialog).getByRole("button", { name: "关闭规则表单" }),
    );
    const discardPrompt = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    await user.click(
      within(discardPrompt).getByRole("button", { name: "放弃并关闭" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    await user.click(screen.getByRole("button", { name: "添加命名规则" }));
    const empty = await screen.findByRole("dialog", { name: "添加命名规则" });
    expect(within(empty).getByLabelText(/^ID/)).toHaveValue("");
  });

  it("treats Add, Edit and Copy fields returned to their loaded values as unchanged", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    await screen.findByRole("navigation", { name: "规则分类" });
    const user = userEvent.setup();

    const revertAndClose = async (dialog: HTMLElement) => {
      const name = within(dialog).getByLabelText(/^名称/) as HTMLInputElement;
      const baseline = name.value;
      await user.type(name, "临时");
      await user.clear(name);
      if (baseline !== "") await user.type(name, baseline);
      await user.click(within(dialog).getByRole("button", { name: "取消" }));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.queryByRole("alertdialog")).toBeNull();
      });
    };

    await user.click(screen.getByRole("button", { name: "添加命名规则" }));
    await revertAndClose(
      await screen.findByRole("dialog", { name: "添加命名规则" }),
    );

    const editRow = await screen.findByRole("listitem", {
      name: /Movie naming/,
    });
    await user.click(within(editRow).getByRole("button", { name: "编辑" }));
    await revertAndClose(
      await screen.findByRole("dialog", {
        name: "编辑命名规则 · Movie naming",
      }),
    );

    const copyRow = await screen.findByRole("listitem", {
      name: /Movie naming/,
    });
    await user.click(within(copyRow).getByRole("button", { name: "复制" }));
    await revertAndClose(
      await screen.findByRole("dialog", {
        name: /^复制命名规则 · Movie naming$/,
      }),
    );
  });

  it("edit opens the same card over its family inventory with an immutable ID", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    const { router } = renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "命名规则" }));
    const row = await screen.findByRole("listitem", { name: /Movie naming/ });
    await user.click(within(row).getByRole("button", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog", {
      name: "编辑命名规则 · Movie naming",
    });
    // The family inventory stays as the card background; there is no second
    // full-page editor surface. The Edit address is the same Rules list
    // surface inside the shell: no placeholder search or location line is
    // added above the inventory, so opening the card cannot move it.
    expect(screen.getByRole("heading", { name: "命名规则" })).toBeVisible();
    expect(document.querySelector(".mf-shell-topbar input")).toBeNull();
    expect(document.querySelector(".mf-page-context")).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(router.state.location.pathname).toBe("/rules");
    const idField = within(dialog).getByLabelText(/^ID/) as HTMLInputElement;
    expect(idField.value).toBe("A");
    expect(idField).toBeDisabled();
    expect(calls.some((call) => call.method === "GET")).toBe(true);
    expect(
      calls.some((call) => call.url.includes("/objects/namingPolicies/A")),
    ).toBe(true);
    // Cancel returns to the same family list without moving its controls.
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(router.state.location.pathname).toBe("/rules");
    expect(router.state.location.search).toEqual({
      section: "namingPolicies",
    });
    expect(document.querySelector(".mf-page-context")).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("submits a confirmed lifecycle command directly and reads the list back", async () => {
    const { mock, calls } = stubRules({
      editProjection: {
        ...namingEditProjectionPayload,
        object: { ...namingEditProjectionPayload.object, enabled: true },
        references: {
          total: 0,
          items: [],
          truncated: false,
          removalBlocked: false,
        },
      },
    });
    const fallback = mock.getMockImplementation()!;
    let failReadback = true;
    let postSeen = false;
    mock.mockImplementation((input, init) => {
      const url = String(input);
      if ((init?.method ?? "GET").toUpperCase() === "POST") postSeen = true;
      if (
        failReadback &&
        postSeen &&
        url.includes("/operations/rules/inventory?") &&
        new URL(url, "http://test").searchParams.get("family") ===
          "namingPolicies"
      ) {
        return Promise.resolve(new Response("{}", { status: 503 }));
      }
      if (url.endsWith("/objects/namingPolicies/A/disable-impact")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ...namingEditProjectionPayload,
              object: { ...namingEditProjectionPayload.object, enabled: true },
              references: {
                total: 0,
                items: [],
                truncated: false,
                removalBlocked: false,
              },
            }),
          ),
        );
      }
      return fallback(input, init);
    });
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    const user = userEvent.setup();
    const row = await screen.findByRole("listitem", { name: /Movie naming/ });
    await user.click(within(row).getByRole("button", { name: /^停用$/ }));
    const dialog = await screen.findByRole("dialog", { name: "停用命名规则" });
    await user.click(
      await within(dialog).findByRole("button", { name: "确认停用" }),
    );
    await waitFor(() =>
      expect(calls.filter((call) => call.method === "POST")).toHaveLength(1),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    failReadback = false;
    expect(await screen.findByText("清单读取失败")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "重新读取" }),
    ).toBeInTheDocument();
  });

  it("renders read failure on the original action and allows a fresh impact read", async () => {
    const { mock, calls } = stubRules({
      editProjection: {
        ...namingEditProjectionPayload,
        references: {
          total: 0,
          items: [],
          truncated: false,
          removalBlocked: false,
        },
      },
    });
    const fallback = mock.getMockImplementation()!;
    let fail = true;
    mock.mockImplementation((input, init) =>
      fail && String(input).endsWith("/objects/namingPolicies/A/impact")
        ? Promise.resolve(new Response("{}", { status: 503 }))
        : fallback(input, init),
    );
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    const user = userEvent.setup();
    const row = await screen.findByRole("listitem", { name: /Movie naming/ });
    const remove = within(row).getByRole("button", {
      name: /^移除$/,
    });
    await user.click(remove);
    const dialog = await screen.findByRole("dialog", { name: "移除命名规则" });
    expect(within(dialog).getByText("加载失败")).toBeVisible();
    expect(
      within(dialog).queryByRole("button", { name: "确认移除" }),
    ).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: /^关闭$/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fail = false;
    await user.click(remove);
    expect(
      await screen.findByRole("button", { name: "确认移除" }),
    ).toBeVisible();
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });

  it("a read-only principal sees no write controls but keeps the full inventory", async () => {
    const { calls } = stubRules({
      inventory: { ...rulesPayload, canManage: false },
    });
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "命名规则" }));
    expect(
      await screen.findByRole("listitem", { name: /Movie naming/ }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "添加命名规则" })).toBeNull();
    const row = screen.getByRole("listitem", { name: /Movie naming/ });
    expect(within(row).queryByRole("button", { name: "编辑" })).toBeNull();
    expect(within(row).getByText("只读")).toBeVisible();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("uses the recognition empty state for each policy with no automatic writes", async () => {
    const empty = Object.fromEntries(
      Object.keys(rulesPayload.sections).map((key) => [key, []]),
    );
    const emptyCounts = Object.fromEntries(
      Object.keys(rulesPayload.sections).map((key) => [key, 0]),
    );
    const { calls } = stubRules({
      inventory: {
        ...rulesPayload,
        active: { status: "ACTIVE", version: 1, sequence: 1 },
        readiness: { state: "EMPTY", gaps: [] },
        overview: {
          relationship: [],
          counts: emptyCounts,
          enabledCounts: emptyCounts,
        },
        sections: empty,
      },
    });
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    const user = userEvent.setup();
    expect(await screen.findByText("暂无识别配置。")).toBeVisible();
    for (const tab of ["元数据策略", "命名规则", "分类规则", "整理策略"]) {
      await user.click(screen.getByRole("button", { name: tab }));
      const inventory = within(screen.getByRole("region", { name: tab }));
      expect(inventory.getByText(`暂无${tab}。`)).toBeVisible();
      expect(
        inventory.getByRole("button", { name: `添加${tab}` }),
      ).toBeVisible();
      expect(
        inventory.getByRole("button", { name: `添加第一条${tab}` }),
      ).toBeVisible();
      expect(inventory.queryByText(/Active|Draft|供识别配置选择/)).toBeNull();
      expect(inventory.queryByRole("table")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("stays operable by keyboard and narrow layout on the drawer path", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "命名规则" }));
    const add = screen.getByRole("button", { name: "添加命名规则" });
    for (
      let index = 0;
      index < 40 && document.activeElement !== add;
      index += 1
    ) {
      await user.tab();
    }
    expect(add).toHaveFocus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "添加命名规则" });
    expect(
      within(dialog).getByRole("button", { name: "关闭规则表单" }),
    ).toHaveFocus();
    // Cancel plays the shared coordinated exit before the card unmounts.
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    await user.click(screen.getByRole("button", { name: "识别配置" }));
    await user.click(screen.getByRole("button", { name: "命名规则" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renders no-Active recovery without inventing rows or actions", async () => {
    const emptyCounts = Object.fromEntries(
      Object.keys(rulesPayload.sections).map((key) => [key, 0]),
    );
    stubRules({
      inventory: {
        ...rulesPayload,
        available: false,
        reason: "no_active",
        active: null,
        canManage: false,
        actions: Object.fromEntries(
          Object.keys(rulesPayload.actions).map((key) => [
            key,
            {
              create: false,
              edit: false,
              copy: false,
              toggle: false,
              remove: false,
              blocker: "unavailable",
            },
          ]),
        ),
        readiness: { state: "NO_ACTIVE", gaps: [] },
        overview: {
          relationship: [],
          counts: emptyCounts,
          enabledCounts: emptyCounts,
        },
        sections: Object.fromEntries(
          Object.keys(rulesPayload.sections).map((key) => [key, []]),
        ),
      },
    });
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    expect(
      await screen.findByRole("heading", { name: "尚无 Active 配置" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "刷新" })).toBeVisible();
    // The handoff is the ordinary Settings path without a rules return param.
    const settingsLink = screen.getByRole("link", {
      name: "打开配置页面排查",
    });
    expect(settingsLink).toHaveAttribute("href", "/configuration");
    expect(settingsLink.getAttribute("href")).not.toContain("returnTo=rules");
    expect(screen.queryByRole("button", { name: /^添加/ })).toBeNull();
  });

  it("keeps the exact family address through the ordinary Settings handoff", async () => {
    // A family deep link that reaches Settings during first setup keeps its own
    // address in the browser history; Settings is entered through the ordinary
    // path with no rules-specific return parameter.
    const emptyCounts = Object.fromEntries(
      Object.keys(rulesPayload.sections).map((key) => [key, 0]),
    );
    stubRules({
      inventory: {
        ...rulesPayload,
        available: false,
        reason: "no_active",
        active: null,
        canManage: false,
        actions: Object.fromEntries(
          Object.keys(rulesPayload.actions).map((key) => [
            key,
            {
              create: false,
              edit: false,
              copy: false,
              toggle: false,
              remove: false,
              blocker: "unavailable",
            },
          ]),
        ),
        readiness: { state: "NO_ACTIVE", gaps: [] },
        overview: {
          relationship: [],
          counts: emptyCounts,
          enabledCounts: emptyCounts,
        },
        sections: Object.fromEntries(
          Object.keys(rulesPayload.sections).map((key) => [key, []]),
        ),
      },
    });
    authStore.setToken("rules-token");
    const { router } = renderApp("/rules?section=metadataPolicies");
    expect(
      await screen.findByRole("heading", { name: "尚无 Active 配置" }),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "打开配置页面排查" }),
    ).toHaveAttribute("href", "/configuration");
    // The family route never opens the editor even without an Active.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /^添加/ })).toBeNull();

    // The handoff is the ordinary Settings path; the browser's own history is
    // what returns to the exact family address, unchanged.
    const familyAddress = router.history.location.href;
    await userEvent
      .setup()
      .click(screen.getByRole("link", { name: "打开配置页面排查" }));
    await waitFor(() =>
      expect(router.history.location.pathname).toBe("/configuration"),
    );
    expect(router.history.location.search).toBe("");
    router.history.back();
    await waitFor(() =>
      expect(router.history.location.href).toBe(familyAddress),
    );
    expect(
      await screen.findByRole("heading", { name: "尚无 Active 配置" }),
    ).toBeVisible();
    expect(
      within(screen.getByRole("navigation", { name: "规则分类" })).getByRole(
        "button",
        { name: "元数据策略" },
      ),
    ).toHaveAttribute("aria-current", "page");
  });

  it("never manufactures a Rules return parameter from a family deep link", async () => {
    // The same deep link under a different no-Active response: the Settings
    // handoff never carries a family section or rules target.
    const emptyCounts = Object.fromEntries(
      Object.keys(rulesPayload.sections).map((key) => [key, 0]),
    );
    stubRules({
      inventory: {
        ...rulesPayload,
        available: false,
        reason: "no_active",
        active: null,
        canManage: false,
        actions: Object.fromEntries(
          Object.keys(rulesPayload.actions).map((key) => [
            key,
            {
              create: false,
              edit: false,
              copy: false,
              toggle: false,
              remove: false,
              blocker: "unavailable",
            },
          ]),
        ),
        readiness: { state: "NO_ACTIVE", gaps: [] },
        overview: {
          relationship: [],
          counts: emptyCounts,
          enabledCounts: emptyCounts,
        },
        sections: Object.fromEntries(
          Object.keys(rulesPayload.sections).map((key) => [key, []]),
        ),
      },
    });
    authStore.setToken("rules-token");
    renderApp("/rules?section=metadataPolicies");
    expect(
      await screen.findByRole("heading", { name: "尚无 Active 配置" }),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "打开配置页面排查" }),
    ).toHaveAttribute("href", "/configuration");
    // The family route never opens the editor even without an Active.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /^添加/ })).toBeNull();
  });

  it("keeps malformed recovery bounded and keyboard reachable", async () => {
    const { calls } = stubRules({
      inventory: { ...rulesPayload, sections: {} },
    });
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    expect(await screen.findByText("暂时无法读取命名规则清单。")).toBeVisible();
    const retry = screen.getByRole("button", { name: "重新读取" });
    const user = userEvent.setup();
    for (
      let index = 0;
      index < 20 && document.activeElement !== retry;
      index += 1
    ) {
      await user.tab();
    }
    expect(retry).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(
        calls.filter((call) => call.url.includes(inventoryPath)),
      ).toHaveLength(2),
    );
  });
});

describe("RulesWorkspacePage section state", () => {
  it("deep-links to the named family with no selected object or editor", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    expect(
      await screen.findByRole("heading", { name: "命名规则" }),
    ).toBeVisible();
    // The family route is the complete full-width inventory: no drawer, no
    // editor and no command beyond the one inventory read.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("listitem", { name: /Movie naming/ }),
    ).toBeVisible();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    expect(screen.getByRole("button", { name: "命名规则" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("keeps the section in the URL, and survives Back, Forward and refresh", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    const { router } = renderApp("/rules");
    await screen.findByRole("heading", { name: "识别配置" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "命名规则" }));
    await screen.findByRole("heading", { name: "命名规则" });
    // The open section is real route state, not component-local state.
    expect(router.state.location.pathname).toBe("/rules");
    expect(router.state.location.search).toEqual({ section: "namingPolicies" });

    // Back returns to recognition configurations; Forward returns to the same family.
    await router.navigate({ to: "/rules" });
    await screen.findByRole("heading", { name: "识别配置" });
    await router.history.back();
    expect(
      await screen.findByRole("heading", { name: "命名规则" }),
    ).toBeVisible();
    await router.history.forward();
    expect(
      await screen.findByRole("heading", { name: "识别配置" }),
    ).toBeVisible();

    // A refresh re-reads the same inventory; it never falls back to a different section.
    const reads = calls.length;
    await router.invalidate();
    await screen.findByRole("heading", { name: "识别配置" });
    expect(router.state.location.search).toEqual({});
    expect(calls.length).toBeGreaterThanOrEqual(reads);
  });

  it("falls back to the read-only recognition inventory for malformed section input without writing", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    for (const search of [
      "?section=not-a-family",
      "?section=",
      "?section=../../storage",
      "?section=Bearer%20abc",
      "?section=sha256%3Aabcdef",
      "?section=typeBindings&section=storage",
    ]) {
      cleanup();
      renderApp(`/rules${search}`);
      expect(
        await screen.findByRole("heading", { name: "识别配置" }),
      ).toBeVisible();
      // The invalid value never becomes authority, is never echoed and never
      // triggers a write.
      expect(document.body.textContent).not.toContain("Bearer");
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    expect(calls.every((call) => call.method === "GET")).toBe(true);

    // A valid section still opens its inventory when unrelated, credential-like
    // keys ride along; those keys are never read, echoed or turned into
    // authority by the workspace.
    cleanup();
    renderApp("/rules?section=namingPolicies&token=secret");
    expect(
      await screen.findByRole("heading", { name: "命名规则" }),
    ).toBeVisible();
    expect(document.body.textContent).not.toContain("secret");
  });

  it("keeps empty inventories readable without offering a write action to a viewer", async () => {
    const empty = Object.fromEntries(
      Object.keys(rulesPayload.sections).map((key) => [key, []]),
    );
    stubRules({
      inventory: {
        ...rulesPayload,
        canManage: false,
        readiness: { state: "EMPTY", gaps: [] },
        overview: {
          relationship: [],
          counts: Object.fromEntries(
            Object.keys(rulesPayload.sections).map((key) => [key, 0]),
          ),
          enabledCounts: Object.fromEntries(
            Object.keys(rulesPayload.sections).map((key) => [key, 0]),
          ),
        },
        sections: empty,
      },
    });
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    expect(await screen.findByText("暂无命名规则。")).toBeVisible();
    expect(screen.queryByRole("button", { name: /^添加/ })).toBeNull();
    expect(screen.queryByRole("list", { name: "命名规则清单" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps family navigation keyboard reachable without a gap guide", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("heading", { name: "识别配置" });
    const user = userEvent.setup();
    const nav = screen.getByRole("navigation", { name: "规则分类" });
    const typeEntry = within(nav).getByRole("button", { name: "元数据策略" });
    typeEntry.focus();
    expect(typeEntry).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("heading", { name: "元数据策略" }),
    ).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("keeps normal Settings in the sidebar without a permanent workspace handoff", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=classificationPolicies");
    await screen.findByRole("heading", { name: "分类规则" });
    expect(screen.queryByRole("link", { name: "前往系统设置" })).toBeNull();
    expect(screen.getByRole("link", { name: "Configuration" })).toHaveAttribute(
      "href",
      "/configuration",
    );
    expect(screen.queryByText(/Active · 序号/)).toBeNull();
  });
});

describe("RulesWorkspacePage inventory identities", () => {
  it("renders the name and ID together in the card identity", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=classificationPolicies");
    const row = await screen.findByRole("listitem", {
      name: /Movie classification/,
    });
    const identity = row.querySelector(
      ".mf-workspace-card-identity",
    ) as HTMLElement;
    expect(within(identity).getByRole("heading")).toHaveTextContent(
      "Movie classification",
    );
    expect(identity.querySelector("code")?.textContent).toBe("A");
  });
});

describe("RulesWorkspacePage reference-aligned workspace", () => {
  it("renders the five navigation cards in reference order with the active card marked", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=classificationPolicies");
    await screen.findByRole("heading", { name: "分类规则" });

    const nav = screen.getByRole("navigation", { name: "规则分类" });
    const cards = within(nav)
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(cards).toEqual([
      "识别配置匹配与目标",
      "元数据策略获取元数据",
      "命名规则生成标准名称",
      "分类规则确定目标目录",
      "整理策略执行操作方式",
    ]);
    expect(within(nav).queryByRole("button", { name: "类型策略" })).toBeNull();
    // Only the current family is marked current; the others are plain navigation.
    expect(
      within(nav).getByRole("button", { name: "分类规则" }),
    ).toHaveAttribute("aria-current", "page");
    expect(
      within(nav).getByRole("button", { name: "识别配置" }),
    ).not.toHaveAttribute("aria-current");
  });

  it("places Add in the inventory heading and shows only the naming card fields", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    const list = await screen.findByRole("list", { name: "命名规则清单" });
    const row = within(list).getByRole("listitem", { name: /Movie naming/ });
    expect(within(row).getByText("已启用")).toBeVisible();
    expect(within(row).getByRole("button", { name: "编辑" })).toBeVisible();
    const heading = screen
      .getByRole("heading", { name: "命名规则" })
      .closest(".mf-rules-family-head");
    expect(
      screen.getByRole("button", { name: "添加命名规则" }).parentElement,
    ).toBe(heading);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("does not fabricate a state for organize policy cards", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=organizePolicies");
    const list = await screen.findByRole("list", { name: "整理策略清单" });
    expect(within(list).getAllByRole("listitem").length).toBeGreaterThan(0);
    expect(
      within(list).queryByText(/已启用|已停用|MOVE · conflict manual/),
    ).toBeNull();
  });

  it("gives every family a purpose-built form with a multiline description and an applicable enable switch", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    await screen.findByRole("heading", { name: "命名规则" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加命名规则" }));
    const dialog = await screen.findByRole("dialog", { name: "添加命名规则" });

    // The simple family is a labelled ID/name/description/enable stack.
    expect(within(dialog).getByLabelText(/^ID/).tagName).toBe("INPUT");
    expect(within(dialog).getByLabelText(/^说明/).tagName).toBe("TEXTAREA");
    const enable = within(dialog).getByRole("checkbox", { name: "启用" });
    expect(enable).toBeChecked();
    expect(
      within(dialog).getByRole("heading", { name: "基本信息" }),
    ).toBeVisible();
    expect(within(dialog).queryByText("状态")).toBeNull();
    expect(dialog.querySelector("legend")).toBeNull();
    expect(within(dialog).getByText("启用", { exact: true })).toBeVisible();
    expect(within(dialog).queryByText("已启用")).toBeNull();
    expect(dialog.querySelectorAll(".mf-rules-switch-text")).toHaveLength(1);
    enable.focus();
    await user.keyboard(" ");
    expect(enable).not.toBeChecked();
    expect(within(dialog).getByText("停用", { exact: true })).toBeVisible();
    expect(within(dialog).queryByText("已停用")).toBeNull();
    await user.keyboard(" ");
    expect(enable).toBeChecked();
    expect(within(dialog).getByText("启用", { exact: true })).toBeVisible();
    // The card uses the shared modal geometry under its own style name; the
    // eight-navigation-card class and Files drawer classes both stay out.
    const card = dialog.closest(".mf-modal-card") as HTMLElement;
    expect(card.className).toContain("mf-rules-form-card");
    expect(card.className.split(" ")).not.toContain("mf-rules-card");
    expect(card.className).not.toContain("mf-files-drawer");
    expect(card.querySelector(".mf-modal-header")).not.toBeNull();
    expect(card.querySelector(".mf-rules-card-scroll")).not.toBeNull();
    expect(card.querySelector(".mf-modal-footer")).not.toBeNull();
    // Cancel then Save, aligned at the right of the pinned footer.
    const footerButtons = within(
      card.querySelector(".mf-modal-footer") as HTMLElement,
    ).getAllByRole("button");
    expect(footerButtons).toHaveLength(2);
    expect(footerButtons[0]).toHaveAccessibleName("取消");
    expect(footerButtons[1]).toHaveAccessibleName("保存");
  });

  it("never invents an enable switch for the family whose domain has no enable state", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=organizePolicies");
    await screen.findByRole("heading", { name: "整理策略" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加整理策略" }));
    const dialog = await screen.findByRole("dialog", { name: "添加整理策略" });

    expect(within(dialog).queryByRole("switch")).toBeNull();
    // The retired independent overwrite switch is gone; conflictStrategy is
    // the one explicit authority control.
    expect(
      within(dialog).queryByRole("checkbox", { name: /允许覆盖目标文件/ }),
    ).toBeNull();
    expect(
      within(dialog)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(["基本信息", "操作与冲突", "附件处理", "重复检测与清理"]);
  });

  it.each([
    ["metadataPolicies", "添加元数据策略"],
    ["namingPolicies", "添加命名规则"],
    ["classificationPolicies", "添加分类规则"],
  ])("%s shares the compact single-state enable row", async (family, add) => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp(`/rules?section=${family}`);
    await screen.findByRole("navigation", { name: "规则分类" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: add }));
    const dialog = await screen.findByRole("dialog", { name: add });
    expect(
      within(dialog).getByRole("checkbox", { name: "启用" }),
    ).toBeChecked();
    expect(dialog.querySelector(".mf-rules-switch-text")?.textContent).toBe(
      "启用",
    );
    expect(dialog.querySelectorAll(".mf-rules-switch-text")).toHaveLength(1);
    expect(within(dialog).queryByText("已启用")).toBeNull();
    expect(within(dialog).queryByText("已停用")).toBeNull();
  });

  it("keeps Classification's internal rules compact with an inner Add distinct from the outer Add", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=classificationPolicies");
    await screen.findByRole("heading", { name: "分类规则" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加分类规则" }));
    const dialog = await screen.findByRole("dialog", { name: "添加分类规则" });

    // The outer policy Add and the inner rule Add are two distinct controls.
    const innerAdd = within(dialog).getByRole("button", { name: "添加规则" });
    expect(innerAdd).toBeVisible();
    // With no internal rule yet, the compact list is a truthful empty state and
    // no expanded editor is present.
    expect(within(dialog).queryByLabelText("目标媒体库")).toBeNull();
    // The explicit inner create opens a smaller sub-dialog, not a rule editor
    // directly; the compact list stays visible behind it.
    await user.click(innerAdd);
    const subdialog = await within(dialog).findByRole("dialog", {
      name: "添加规则",
    });
    expect(
      within(subdialog).getByRole("radio", { name: "固定目录" }),
    ).toBeChecked();
    await user.click(within(subdialog).getByText("使用现有模板"));
    expect(
      within(subdialog).getByRole("button", { name: "空白规则" }),
    ).toBeVisible();
    await user.click(within(subdialog).getByRole("button", { name: "添加" }));
    await waitFor(() =>
      expect(
        within(dialog).queryByRole("dialog", { name: "添加规则" }),
      ).toBeNull(),
    );
    // The compact list stays the default surface. The row's explicit edit
    // opens the same complete destination editor that the sub-dialog exposed.
    expect(within(dialog).getByRole("row", { name: /规则 1/ })).toBeVisible();
    await user.click(
      within(dialog).getByRole("button", { name: "编辑规则 1" }),
    );
    expect(within(dialog).queryByLabelText("目标媒体库")).toBeNull();
    expect(within(dialog).getByLabelText("相对路径")).toBeVisible();
    // The compact list stays a compact inventory beside the editor.
    expect(
      within(dialog).getByRole("columnheader", { name: "优先级" }),
    ).toBeVisible();
    expect(
      within(dialog).getByRole("columnheader", { name: "匹配条件" }),
    ).toBeVisible();
    expect(
      within(dialog).getByRole("columnheader", { name: "归档目录" }),
    ).toBeVisible();
  });

  it("names the closed Classification rule and its retained error when Save is refused", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=classificationPolicies");
    await screen.findByRole("heading", { name: "分类规则" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加分类规则" }));
    const dialog = await screen.findByRole("dialog", { name: "添加分类规则" });

    await user.click(within(dialog).getByRole("button", { name: "添加规则" }));
    const subdialog = await within(dialog).findByRole("dialog", {
      name: "添加规则",
    });
    await user.click(within(subdialog).getByRole("button", { name: "添加" }));
    await waitFor(() =>
      expect(
        within(dialog).queryByRole("dialog", { name: "添加规则" }),
      ).toBeNull(),
    );
    await user.type(within(dialog).getByLabelText(/^ID/), "proof-policy");
    await user.type(within(dialog).getByLabelText(/^名称/), "证明分类策略");
    await user.click(
      within(dialog).getByRole("button", { name: "编辑规则 1" }),
    );
    const path = await within(dialog).findByLabelText("相对路径");
    // An unsafe relative path is a real field error the backend authority
    // rejects; `..` is not a safe relative name segment.
    await user.clear(path);
    await user.type(path, "..");
    // Applying keeps the compact list as the default surface.
    await user.click(within(dialog).getByRole("button", { name: "应用" }));
    expect(within(dialog).queryByLabelText("相对路径")).toBeNull();

    const mutatingBefore = calls.filter((call) => call.method !== "GET").length;
    await user.click(within(dialog).getByRole("button", { name: "保存" }));

    // The refusal is stated on the compact surface: nothing was published and
    // the affected rule is named with its retained message and correction route.
    const refusal =
      await within(dialog).findByText(/有 1 条内部规则未通过校验,保存未生效/);
    expect(refusal).toBeVisible();
    const issueSummary = dialog.querySelector(".mf-rules-nested-issues");
    expect(issueSummary).not.toBeNull();
    expect(issueSummary?.textContent).toContain(
      "相对路径只能由 1 到 32 个安全的非空名称段组成",
    );
    expect(
      within(dialog).getByRole("button", { name: "修正规则 1" }),
    ).toBeVisible();
    // Save sent no mutating request: the refusal never reached the server.
    expect(calls.filter((call) => call.method !== "GET").length).toBe(
      mutatingBefore,
    );

    // The correction route reopens the exact retained input for correction.
    await user.click(
      within(dialog).getByRole("button", { name: "修正规则 1" }),
    );
    const reopened = await within(dialog).findByLabelText("相对路径");
    expect(reopened).toHaveValue("..");
    expect(reopened).toHaveFocus();
    const revalidatedPath = await within(dialog).findByLabelText("相对路径");
    await user.clear(revalidatedPath);
    await user.type(revalidatedPath, "电影/华语");
    // The refusal summary retires once the input it described was corrected.
    expect(within(dialog).queryByText(/有 1 条内部规则未通过校验/)).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(
        calls.filter((call) => call.method === "POST").length,
      ).toBeGreaterThan(0),
    );
    // The corrected candidate reached the server and published.
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
  });

  it("adds all eight templates through the smaller dialog and publishes canonical conditions", async () => {
    const { calls } = stubRules({
      authority: {
        ...formAuthorityPayload,
        mediaLibraries: [
          ...formAuthorityPayload.mediaLibraries,
          {
            id: "archive",
            name: "归档库",
            enabled: true,
            storageId: "media-target",
            rootPath: "/Media/Archive",
          },
        ],
      },
    });
    authStore.setToken("rules-token");
    renderApp("/rules?section=classificationPolicies");
    await screen.findByRole("heading", { name: "分类规则" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加分类规则" }));
    const dialog = await screen.findByRole("dialog", { name: "添加分类规则" });
    await user.type(within(dialog).getByLabelText(/^ID/), "templates-policy");
    await user.type(within(dialog).getByLabelText(/^名称/), "模板策略");
    await user.click(within(dialog).getByRole("button", { name: "添加规则" }));
    const subdialog = await within(dialog).findByRole("dialog", {
      name: "添加规则",
    });
    await user.click(within(subdialog).getByText("使用现有模板"));
    const presets = subdialog.querySelectorAll("[data-preset]");
    expect(presets).toHaveLength(9);
    const names = [
      "动画电影",
      "国产剧",
      "国漫",
      "华语电影",
      "纪录片",
      "欧美剧",
      "日韩剧",
      "外语电影",
    ];
    for (const name of names) {
      await user.click(within(subdialog).getByRole("button", { name }));
      await user.click(
        within(subdialog).getByRole("button", { name: "添加并继续" }),
      );
      expect(
        screen.getByText(`已添加「${name}」到草稿`, { exact: true }),
      ).toBeVisible();
      expect(subdialog).toBeVisible();
    }
    await user.click(within(subdialog).getByRole("button", { name: "取消" }));
    // Repeating one template later must still produce a different stable ID.
    await user.click(within(dialog).getByRole("button", { name: "添加规则" }));
    const again = await within(dialog).findByRole("dialog", {
      name: "添加规则",
    });
    await user.click(within(again).getByText("使用现有模板"));
    await user.click(within(again).getByRole("button", { name: "国漫" }));
    await user.click(within(again).getByRole("button", { name: "添加" }));

    const table = within(dialog).getByRole("table");
    // Header + nine saved rows; adding closes the candidate card and leaves
    // the compact list as the default surface.
    expect(within(table).getAllByRole("row")).toHaveLength(10);
    expect(
      table.querySelectorAll("tbody tr:not(.mf-rules-inline-editor-row)"),
    ).toHaveLength(9);
    for (const name of names) {
      expect(within(table).getAllByText(name).length).toBeGreaterThan(0);
    }
    await waitFor(() =>
      expect(
        within(dialog).queryByRole("dialog", { name: "添加规则" }),
      ).toBeNull(),
    );
    // Canonical media types are a single multi-select (no legacy mediaTypes
    // key is introduced by the editor).
    expect(
      within(table).getByRole("columnheader", { name: "匹配条件" }),
    ).toBeVisible();

    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(calls.some((call) => call.method === "POST")).toBe(true),
    );
    const save = calls.find((call) => call.method === "POST");
    const submitted = save?.body as {
      object?: { rules?: readonly Record<string, unknown>[] };
    };
    const rules = submitted.object?.rules ?? [];
    expect(rules).toHaveLength(9);
    expect(new Set(rules.map((rule) => rule.id)).size).toBe(9);
    for (const rule of rules) {
      const conditions = rule.conditions as Record<string, unknown>;
      expect(Array.isArray(conditions.mediaType)).toBe(true);
      expect(conditions.mediaTypes).toBeUndefined();
      const result = rule.result as Record<string, unknown>;
      expect(result.mediaLibraryId).toBeUndefined();
      expect(result.path).toEqual(expect.any(Array));
    }
  });

  it("states the same refusal on the copy surface of a Classification policy", async () => {
    const { calls } = stubRules({
      copyProjection: {
        ...copyProjectionPayload,
        family: "classificationPolicies",
        source: { id: "A", name: "Movie classification" },
        object: {
          id: "A-copy",
          name: "Movie classification copy",
          enabled: false,
          rules: [],
        },
      },
    });
    authStore.setToken("rules-token");
    renderApp("/rules?section=classificationPolicies");
    await screen.findByRole("heading", { name: "分类规则" });
    const user = userEvent.setup();
    // Copy is an explicit row action, never an automatic editor open.
    await user.click(screen.getAllByRole("button", { name: "复制" })[0]!);
    const dialog = await screen.findByRole("dialog", { name: /复制分类规则/ });
    await user.click(within(dialog).getByRole("button", { name: "添加规则" }));
    const subdialog = await within(dialog).findByRole("dialog", {
      name: "添加规则",
    });
    await user.click(within(subdialog).getByRole("button", { name: "添加" }));
    await waitFor(() =>
      expect(
        within(dialog).queryByRole("dialog", { name: "添加规则" }),
      ).toBeNull(),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "编辑规则 1" }),
    );
    const path = await within(dialog).findByLabelText("相对路径");
    await user.clear(path);
    await user.type(path, "..");
    await user.click(within(dialog).getByRole("button", { name: "应用" }));

    const mutatingBefore = calls.filter((call) => call.method !== "GET").length;
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(
      await within(dialog).findByText(/有 1 条内部规则未通过校验,保存未生效/),
    ).toBeVisible();
    expect(
      within(dialog).getByRole("button", { name: "修正规则 1" }),
    ).toBeVisible();
    expect(calls.filter((call) => call.method !== "GET").length).toBe(
      mutatingBefore,
    );
  });
});

describe("RulesWorkspacePage purpose-built family forms", () => {
  const cases = [
    { family: "metadataPolicies", label: "元数据策略", add: "添加元数据策略" },
    { family: "namingPolicies", label: "命名规则", add: "添加命名规则" },
    { family: "organizePolicies", label: "整理策略", add: "添加整理策略" },
  ] as const;

  for (const item of cases) {
    it(`${item.label} keeps its real fields available through purposeful sections`, async () => {
      stubRules();
      authStore.setToken("rules-token");
      renderApp(`/rules?section=${item.family}`);
      await screen.findByRole("heading", { name: item.label });
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: item.add }));
      const dialog = await screen.findByRole("dialog", { name: item.add });

      // One consistent form language: at least one titled section, labels above
      // controls and a description area where the family owns one.
      const sections = within(dialog).getAllByRole("heading", { level: 3 });
      expect(sections.length).toBeGreaterThan(0);
      expect(dialog.querySelector(".mf-rules-form")).not.toBeNull();
      // The backend-derived required marker is presented, not invented, and
      // the requirement is also exposed to assistive technology.
      expect(
        dialog.querySelectorAll('label[data-required="true"]').length,
      ).toBeGreaterThan(0);
      expect(dialog.querySelectorAll("[aria-required]").length).toBeGreaterThan(
        0,
      );
      // The card keeps its own scrolling body and pinned footer.
      expect(dialog.querySelector(".mf-rules-card-scroll")).not.toBeNull();
      expect(dialog.querySelector(".mf-modal-footer")).not.toBeNull();
    });
  }

  it("shows character limits only at the limit or after validation", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    await screen.findByRole("heading", { name: "命名规则" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加命名规则" }));
    const dialog = await screen.findByRole("dialog", { name: "添加命名规则" });
    const id = within(dialog).getByLabelText(/^ID/);
    expect(within(dialog).queryByText(/已达 .* 个字符上限/)).toBeNull();
    fireEvent.change(id, { target: { value: "x".repeat(64) } });
    expect(within(dialog).getByText("已达 64 个字符上限")).toBeVisible();
    fireEvent.change(id, { target: { value: "" } });
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await within(dialog).findByText("最多 64 个字符")).toBeVisible();
  });

  it("highlights naming placeholders inside the real editable template", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    await screen.findByRole("heading", { name: "命名规则" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加命名规则" }));
    const dialog = await screen.findByRole("dialog", { name: "添加命名规则" });
    const field = within(dialog).getByLabelText(
      "单集文件名模板",
    ) as HTMLTextAreaElement;
    expect(field.value).toBe(
      "{title} - S{season:02}E{episode:02} - {episode_title}.{ext}",
    );
    const editor = field.closest(".mf-template-editor") as HTMLElement;
    const mirror = editor.querySelector(".mf-template-mirror") as HTMLElement;
    expect(mirror.textContent).toBe(field.value);
    const tokens = Array.from(
      mirror.querySelectorAll<HTMLElement>("mark.mf-template-token"),
    );
    // Formatted placeholders are highlighted as one complete token.
    expect(tokens.map((token) => token.textContent)).toEqual([
      "{title}",
      "{season:02}",
      "{episode:02}",
      "{episode_title}",
      "{ext}",
    ]);
    expect(tokens[0]?.dataset.tone).toBe("identity");
    expect(tokens[1]?.dataset.tone).toBe("number");
    expect(tokens[3]?.dataset.tone).toBe("number");
    expect(tokens[4]?.dataset.tone).toBe("tech");
    // Literal text keeps the ordinary input style; raw template text is what
    // the textarea edits and what the form submits.
    const edited = "{title} [{season:02}] 字面 text.{ext}";
    fireEvent.change(field, { target: { value: edited } });
    expect(field).toHaveValue(edited);
    expect(mirror.textContent).toBe(edited);
    // IME composition shows the native textarea text and hides the mirror.
    fireEvent.compositionStart(field);
    expect(mirror.dataset.hidden).toBe("true");
    fireEvent.compositionEnd(field);
    expect(mirror.dataset.hidden).toBeUndefined();

    fireEvent.change(field, {
      target: {
        value:
          "{title} {original_title} {year} {season} {episode} {episodes} {episode_range} {episode_title} {provider} {provider_id} {resolution} {source} {video_codec} {audio} {audio_codec} {audio_channels} {hdr} {version} {release_group} {ext}",
      },
    });
    expect(
      Array.from(
        mirror.querySelectorAll<HTMLElement>("mark.mf-template-token"),
      ).map((token) => [token.textContent, token.dataset.tone]),
    ).toEqual([
      ["{title}", "identity"],
      ["{original_title}", "identity"],
      ["{year}", "identity"],
      ["{season}", "number"],
      ["{episode}", "number"],
      ["{episodes}", "number"],
      ["{episode_range}", "number"],
      ["{episode_title}", "number"],
      ["{provider}", "tech"],
      ["{provider_id}", "tech"],
      ["{resolution}", "tech"],
      ["{source}", "tech"],
      ["{video_codec}", "tech"],
      ["{audio}", "tech"],
      ["{audio_codec}", "tech"],
      ["{audio_channels}", "tech"],
      ["{hdr}", "tech"],
      ["{version}", "tech"],
      ["{release_group}", "tech"],
      ["{ext}", "tech"],
    ]);
    fireEvent.change(field, { target: { value: edited } });

    await user.type(within(dialog).getByLabelText(/^ID/), "naming-highlight");
    await user.type(within(dialog).getByLabelText(/^名称/), "高亮命名");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(calls.some((call) => call.method === "POST")).toBe(true),
    );
    const save = calls.find((call) => call.method === "POST");
    expect(
      (save?.body as { object?: Record<string, unknown> }).object
        ?.episodeFilenameTemplate,
    ).toBe(edited);
  });

  it("Naming shows templates by mode and keeps hidden values and validation recoverable", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    await screen.findByRole("heading", { name: "命名规则" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加命名规则" }));
    const dialog = await screen.findByRole("dialog", { name: "添加命名规则" });
    const form = within(dialog);

    // Real template families are not collapsed into reference examples.
    for (const field of [
      "电影目录模板",
      "电影文件名模板",
      "剧集目录模板",
      "季度目录模板",
      "单集文件名模板",
      "多集文件名模板",
    ])
      expect(form.getByLabelText(field)).toBeVisible();
    expect(form.getByText("缺失字段")).toBeVisible();
    expect(form.getByText(/可用变量/)).toBeVisible();

    const mode = form.getByLabelText("应用方式");
    const directoryLabel = /^电影目录模板/;
    const toggle = () => form.getByLabelText("为每部电影创建子目录");
    const directory = () => form.getByLabelText(directoryLabel);
    await user.selectOptions(mode, "movie");
    expect(form.queryByLabelText("单集文件名模板")).toBeNull();
    fireEvent.change(directory(), { target: { value: "番号 {provider_id}" } });
    await user.click(toggle());
    expect(form.queryByLabelText(directoryLabel)).toBeNull();
    expect(form.getByLabelText("电影文件名模板")).toBeVisible();
    await user.selectOptions(mode, "tv");
    expect(form.queryByLabelText("电影文件名模板")).toBeNull();
    expect(form.getByLabelText("单集文件名模板")).toBeVisible();
    await user.selectOptions(mode, "auto");
    expect(form.getByLabelText("单集文件名模板")).toBeVisible();
    expect(toggle()).not.toBeChecked();
    await user.click(toggle());
    expect(directory()).toHaveValue("番号 {provider_id}");

    await user.click(directory());
    fireEvent.change(directory(), { target: { value: "../unsafe" } });
    await user.click(toggle());
    expect(directory()).toHaveAttribute("aria-invalid", "true");
    await user.selectOptions(mode, "tv");
    expect(directory()).toBeVisible();
    await user.click(directory());
    fireEvent.change(directory(), { target: { value: "{provider_id}" } });
    expect(directory()).toHaveValue("{provider_id}");
    await user.click(mode);
    expect(form.queryByLabelText(directoryLabel)).toBeNull();
    await user.selectOptions(mode, "movie");
    await user.click(toggle());
    expect(directory()).toHaveValue("{provider_id}");
  });

  it("Metadata only shows applicable LibreDMM locale fields and retains values when switching providers", async () => {
    stubRules({
      authority: {
        ...formAuthorityPayload,
        metadataProviders: [
          ...formAuthorityPayload.metadataProviders,
          { providerId: "libredmm", secretReadiness: [] },
          { providerId: "libredmm-javinfo", secretReadiness: [] },
        ],
      },
    });
    authStore.setToken("rules-token");
    renderApp("/rules?section=metadataPolicies");
    await screen.findByRole("heading", { name: "元数据策略" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加元数据策略" }));
    const dialog = await screen.findByRole("dialog", {
      name: "添加元数据策略",
    });

    const form = within(dialog);
    const service = form.getByLabelText("元数据服务");
    expect(service).toBeVisible();
    // The backend field for the query scope is 查询类型; the legacy free-text
    // media type control is never offered (see rules-form.test.ts), and the
    // local-test sample is not visible while the settings area is the default.
    expect(form.getByLabelText("查询类型")).toBeVisible();
    expect(form.queryByLabelText("媒体类型")).toBeNull();
    expect(form.getByLabelText("语言")).toBeVisible();
    expect(form.getByLabelText("地区")).toBeVisible();
    await user.selectOptions(service, "libredmm");
    expect(form.queryByLabelText("语言")).toBeNull();
    expect(form.queryByLabelText("地区")).toBeNull();
    await user.selectOptions(service, "libredmm-javinfo");
    const language = form.getByLabelText("语言");
    expect(language).toBeVisible();
    expect(form.getByText(/仅用于 javinfo 补查/)).toBeVisible();
    expect(form.queryByLabelText("地区")).toBeNull();
    await user.clear(language);
    await user.type(language, "ja");
    await user.selectOptions(service, "libredmm");
    expect(form.queryByLabelText("语言")).toBeNull();
    await user.selectOptions(service, "tmdb");
    expect(form.getByLabelText("语言")).toHaveValue("ja");
    expect(form.getByLabelText("地区")).toHaveValue("CN");
    for (const field of [
      "自动接受分数",
      "人工确认分数",
      "最小候选分差",
      "最多候选数",
      "超时（秒）",
      "重试次数",
      "最多搜索页数",
      "最多服务请求数",
      "最多候选补全数",
    ])
      expect(within(dialog).getByLabelText(field)).toBeVisible();
  });
});

describe("RulesWorkspacePage form navigation", () => {
  it("keeps the list address when opening a card and discards idle navigation", async () => {
    stubRules();
    authStore.setToken("rules-token");
    const { router } = renderApp("/rules?section=namingPolicies");
    await screen.findByRole("navigation", { name: "规则分类" });
    const user = userEvent.setup();
    const row = await screen.findByRole("listitem", { name: /Movie naming/ });
    await user.click(within(row).getByRole("button", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog", {
      name: "编辑命名规则 · Movie naming",
    });
    const name = within(dialog).getByLabelText(/^名称/) as HTMLInputElement;
    await user.type(name, " + Back");
    expect(name.value).toBe("Movie naming + Back");
    expect(router.state.location.pathname).toBe("/rules");
    expect(router.state.location.search).toEqual({
      section: "namingPolicies",
    });
    // An idle browser navigation discards the local draft without a prompt.
    await router.navigate({ to: "/storage" });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/storage"),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
