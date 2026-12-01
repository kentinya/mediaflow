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
import { __resetRuleDraftsForTests } from "./rules-workspace-labels";
import {
  copyProjectionPayload,
  editProjectionPayload,
  formAuthorityPayload,
  saveSuccessPayload,
} from "./rules-form-fixtures";

afterEach(() => {
  cleanup();
  authStore.clearToken();
  __resetRuleDraftsForTests();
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
    if (url.endsWith("/operations/rules/inventory"))
      return json(
        options.inventory ?? rulesPayload,
        options.inventoryStatus ?? 200,
      );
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
      if (url.endsWith("/copy"))
        return json(options.copyProjection ?? copyProjectionPayload);
      if (url.endsWith("/impact"))
        return json(options.editProjection ?? editProjectionPayload);
      if (method === "GET")
        return json(options.editProjection ?? editProjectionPayload);
      return json(saveSuccessPayload);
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
      renderApp("/rules?section=recognitionTypes");
      await screen.findByRole("heading", {
        name:
          status === 401
            ? "Not authorized"
            : status === 403
              ? "Forbidden"
              : "整理规则暂不可用",
      });
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.queryByRole("button", { name: "添加识别类型" })).toBeNull();
      expect(calls.every((call) => call.method === "GET")).toBe(true);
    },
  );

  it("keeps filters and content while an automatic reread is delayed", async () => {
    const { mock, calls } = stubRules();
    let release: ((response: Response) => void) | undefined;
    const base = mock.getMockImplementation()!;
    const holdInventory = () => {
      mock.mockImplementation(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input).endsWith("/operations/rules/inventory")) {
            return new Promise<Response>((resolve) => {
              release = resolve;
            });
          }
          return base(input, init);
        },
      );
    };
    holdInventory();
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    await screen.findByText("正在读取 Active 规则...");
    expect(screen.getAllByRole("heading", { name: "整理规则" })).toHaveLength(
      1,
    );
    // There is no routine manual refresh control: entry, publication and
    // becoming visible reread the same inventory.
    expect(screen.queryByRole("button", { name: /刷新/ })).toBeNull();
    release?.(new Response(JSON.stringify(rulesPayload)));
    mock.mockImplementation(base);
    await screen.findByRole("heading", { name: "识别类型" });
    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox"), "Special");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "筛选状态" }),
      "enabled",
    );
    // A background reread starts when the page becomes visible again.
    holdInventory();
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(release).toBeDefined());
    release?.(new Response(JSON.stringify(rulesPayload)));
    mock.mockImplementation(base);
    await waitFor(() =>
      expect(
        mock.mock.calls.filter(([input]) =>
          String(input).includes(inventoryPath),
        ),
      ).toHaveLength(2),
    );
    expect(screen.getByRole("searchbox")).toHaveValue("Special");
    expect(screen.getByRole("combobox", { name: "筛选状态" })).toHaveValue(
      "enabled",
    );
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
    expect(screen.getByRole("heading", { name: "数量概况" })).toBeVisible();
    // Page entry is a pure read (inventory + principal identity): no card,
    // no form, no command.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    expect(
      calls.filter((call) => call.url.includes(inventoryPath)),
    ).toHaveLength(1);
  });

  it("labels a failed background read as an old snapshot and recovers without presenting it as current", async () => {
    let fail = false;
    let inventoryReads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/auth/principal"))
          return new Response(
            JSON.stringify({ principal_id: "rules-principal-a" }),
          );
        if (url.includes(inventoryPath)) {
          inventoryReads += 1;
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
    renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("row", { name: /Special/ });
    const user = userEvent.setup();
    await user.type(
      screen.getByRole("searchbox", { name: "搜索名称、ID 或摘要" }),
      "Special",
    );
    fail = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await screen.findByText(/当前显示的是上次成功读取的规则快照/);
    expect(screen.getByText(/它不是当前/)).toBeVisible();
    // The old rows remain available for reading but carry the stale label.
    expect(screen.getByRole("row", { name: /Special/ })).toBeVisible();
    expect(screen.getByRole("searchbox")).toHaveValue("Special");
    expect(inventoryReads).toBeGreaterThanOrEqual(2);

    fail = false;
    await user.click(
      screen.getByRole("button", { name: "重新读取当前 Active" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText(/当前显示的是上次成功读取的规则快照/),
      ).toBeNull(),
    );
    expect(screen.getByRole("row", { name: /Special/ })).toBeVisible();
  });

  it("row selection, search, filter and an automatic reread never open an editor or write", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "识别类型" }));
    expect(screen.getByText("Special")).toBeVisible();
    // Selecting a row is a read: no dialog appears.
    await user.click(screen.getByRole("row", { name: /Special/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.type(
      screen.getByRole("searchbox", { name: "搜索名称、ID 或摘要" }),
      "no-match",
    );
    expect(screen.getByRole("heading", { name: "没有匹配结果" })).toBeVisible();
    await user.clear(
      screen.getByRole("searchbox", { name: "搜索名称、ID 或摘要" }),
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "筛选状态" }),
      "disabled",
    );
    expect(screen.getByRole("heading", { name: "没有匹配结果" })).toBeVisible();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "筛选状态" }),
      "all",
    );
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() =>
      expect(
        calls.filter((call) => call.url.includes(inventoryPath)),
      ).toHaveLength(2),
    );
    // Nothing but GET reads happened through the whole read journey.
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
    await user.click(screen.getByRole("button", { name: "识别类型" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "添加识别类型" }));
    const dialog = await screen.findByRole("dialog", { name: "添加识别类型" });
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
    await user.click(screen.getByRole("button", { name: "识别类型" }));
    await user.click(screen.getByRole("button", { name: "添加识别类型" }));
    const dialog = await screen.findByRole("dialog", { name: "添加识别类型" });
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
            call.url.endsWith("/operations/rules/objects/recognitionTypes"),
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
    expect(
      await screen.findByText(/已发布为新的 Active,清单与就绪状态已刷新/),
    ).toBeVisible();
  });

  it("shows the complete-flow refresh only after the inventory observes a newer Active", async () => {
    const inventory = structuredClone(rulesPayload);
    const authority = structuredClone(formAuthorityPayload);
    const { calls } = stubRules({ inventory, authority });
    authStore.setToken("rules-token");
    const { queryClient } = renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("navigation", { name: "规则分类" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加识别类型" }));
    const dialog = await screen.findByRole("dialog", { name: "添加识别类型" });
    await user.click(within(dialog).getByRole("tab", { name: "完整流程检查" }));
    const source = await within(dialog).findByLabelText("完整流程来源资源库");
    expect(
      within(dialog).queryByRole("button", { name: "刷新当前 Active" }),
    ).toBeNull();

    inventory.active.version = 2;
    inventory.active.sequence = 2;
    await queryClient.invalidateQueries({ queryKey: ["rules-workspace"] });
    const refresh = await within(dialog).findByRole("button", {
      name: "刷新当前 Active",
    });
    expect(
      within(dialog).getByRole("button", { name: "运行完整流程检查" }),
    ).toBeDisabled();
    authority.active.version = 2;
    authority.active.revisionSequence = 2;
    await user.click(refresh);
    await waitFor(() => expect(refresh).not.toBeInTheDocument());
    expect(source).toHaveValue("source");
    expect(
      within(dialog).getByRole("button", { name: "运行完整流程检查" }),
    ).toBeEnabled();
    expect(
      calls.filter((call) => call.url.endsWith("/complete-flow")),
    ).toHaveLength(0);
  });

  it("recognition type offers the complete published-Active check, not a local candidate test", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "识别类型" }));
    await user.click(screen.getByRole("button", { name: "添加识别类型" }));
    const dialog = await screen.findByRole("dialog", { name: "添加识别类型" });
    await user.type(within(dialog).getByLabelText(/^ID/), "movie");
    const name = within(dialog).getByLabelText(/^名称/);
    await user.clear(name);
    await user.type(name, "Movie Candidate");
    await user.click(within(dialog).getByRole("tab", { name: "完整流程检查" }));
    expect(
      within(dialog).getByRole("heading", { name: "检查已发布配置" }),
    ).toBeVisible();
    expect(
      within(dialog).queryByRole("button", { name: "测试该识别类型" }),
    ).toBeNull();
    // Entering the complete check reads the form authority; the unsaved form
    // candidate is never submitted as a policy input.
    await waitFor(() =>
      expect(
        calls.filter((call) => call.url.includes("/form-authority")),
      ).toHaveLength(2),
    );
    expect(
      calls.some((call) => call.url.includes("/analysis/recognitionTypes")),
    ).toBe(false);
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });

  it("a rejected save keeps the prior Active message and the correctable input", async () => {
    const rejection = {
      error: {
        code: "rules_duplicate",
        message: "exists",
        details: {
          objectKind: "recognitionTypes",
          objectId: "A",
          stage: "compose",
          durableState: "active_preserved",
          candidateState: "not_published",
          retrySafe: true,
          nextAction: "use a new stable id",
        },
      },
    };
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
          return new Response(JSON.stringify(rejection), {
            status: 409,
            headers: { "Content-Type": "application/json" },
          });
        if (url.endsWith("/operations/rules/inventory"))
          return new Response(JSON.stringify(rulesPayload), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        if (url.endsWith("/operations/rules/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        return new Response(JSON.stringify(editProjectionPayload), {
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
    await user.click(screen.getByRole("button", { name: "识别类型" }));
    await user.click(screen.getByRole("button", { name: "添加识别类型" }));
    const dialog = await screen.findByRole("dialog", { name: "添加识别类型" });
    await user.type(within(dialog).getByLabelText(/^ID/), "A");
    const name = within(dialog).getByLabelText(/^名称/);
    await user.clear(name);
    await user.type(name, "Duplicate");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("该 ID 已存在于当前 Active");
    expect(alert.textContent).toContain("下一步:use a new stable id");
    // The typed input survives the failure inside the still-open drawer.
    expect(within(dialog).getByLabelText(/^ID/)).toHaveValue("A");
    expect(within(dialog).getByLabelText(/^名称/)).toHaveValue("Duplicate");
  });

  it("an unknown save freezes the submitted command, blocks re-submit and never resends", async () => {
    let posts = 0;
    const flaky = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = (init?.method ?? "GET").toUpperCase();
        const url = String(input);
        if (method === "POST") {
          posts += 1;
          throw new TypeError("connection reset");
        }
        if (url.endsWith("/api/auth/principal"))
          return new Response(
            JSON.stringify({ principal_id: "rules-principal-a" }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          );
        if (url.endsWith("/operations/rules/inventory"))
          return new Response(JSON.stringify(rulesPayload), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        if (url.endsWith("/operations/rules/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        return new Response(JSON.stringify(editProjectionPayload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    );
    vi.stubGlobal("fetch", flaky);
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "识别类型" }));
    await user.click(screen.getByRole("button", { name: "添加识别类型" }));
    const dialog = await screen.findByRole("dialog", { name: "添加识别类型" });
    await user.type(within(dialog).getByLabelText(/^ID/), "quiet");
    const name = within(dialog).getByLabelText(/^名称/);
    await user.clear(name);
    await user.type(name, "Quiet");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await screen.findByText(/无法确认上次保存是否生效/)).toBeVisible();
    expect(posts).toBe(1);
    // The retained record blocks any unprotected re-submit until it is
    // reconciled; nothing is replayed automatically.
    expect(within(dialog).getByRole("button", { name: "保存" })).toBeDisabled();
    await user.click(
      within(dialog).getByRole("button", { name: "读取当前 Active 核对" }),
    );
    await waitFor(() =>
      expect(
        flaky.mock.calls.some((call) =>
          String(call[0]).endsWith("/operations/rules/form-authority"),
        ),
      ).toBe(true),
    );
    expect(posts).toBe(1);
    // The verdict states the current value against the original request: it
    // never pretends a same/different value proves the original outcome.
    expect(
      await screen.findByText(/与原提交内容不同|与原提交内容一致/),
    ).toBeVisible();
    // Close and reopen: the frozen record of the original submit survives with
    // its own facts (mode/ID/baseline), and Save stays blocked.
    await user.click(
      within(dialog).getByRole("button", { name: "关闭规则表单" }),
    );
    const frozenDiscard = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    await user.click(
      within(frozenDiscard).getByRole("button", { name: "放弃并关闭" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    await user.click(screen.getByRole("button", { name: "添加识别类型" }));
    const reopened = await screen.findByRole("dialog", {
      name: "添加识别类型",
    });
    expect(within(reopened).getByText(/提交时 Active 序号/)).toBeVisible();
    expect(
      within(reopened).getByRole("button", { name: "保存" }),
    ).toBeDisabled();
    expect(posts).toBe(1);
  });

  it("warns before discarding unsaved input; a repeated close never discards", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "识别类型" }));
    await user.click(screen.getByRole("button", { name: "添加识别类型" }));
    const dialog = await screen.findByRole("dialog", { name: "添加识别类型" });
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
        screen.getByRole("dialog", { name: "添加识别类型" }),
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
        screen.getByRole("dialog", { name: "添加识别类型" }),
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
    await user.click(screen.getByRole("button", { name: "添加识别类型" }));
    const empty = await screen.findByRole("dialog", { name: "添加识别类型" });
    expect(within(empty).getByLabelText(/^ID/)).toHaveValue("");
  });

  it("treats Add, Edit and Copy fields returned to their loaded values as unchanged", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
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

    await user.click(screen.getByRole("button", { name: "添加识别类型" }));
    await revertAndClose(
      await screen.findByRole("dialog", { name: "添加识别类型" }),
    );

    const editRow = await screen.findByRole("row", { name: /Special/ });
    await user.click(within(editRow).getByRole("button", { name: "编辑" }));
    await revertAndClose(
      await screen.findByRole("dialog", {
        name: "编辑识别类型 · Special",
      }),
    );

    const copyRow = await screen.findByRole("row", { name: /Special/ });
    await user.click(within(copyRow).getByRole("button", { name: "复制" }));
    await revertAndClose(
      await screen.findByRole("dialog", { name: /^复制识别类型 · Special$/ }),
    );
  });

  it("edit opens the same card over its family inventory with an immutable ID", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    const { router } = renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "识别类型" }));
    const localSearch = screen.getByRole("searchbox", {
      name: "搜索名称、ID 或摘要",
    });
    await user.type(localSearch, "Spec");
    const row = await screen.findByRole("row", { name: /Special/ });
    await user.click(within(row).getByRole("button", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog", {
      name: "编辑识别类型 · Special",
    });
    // The family inventory stays as the card background; there is no second
    // full-page editor surface. The Edit address is the same Rules list
    // surface inside the shell: no placeholder search or location line is
    // added above the inventory, so opening the card cannot move it.
    expect(screen.getByRole("heading", { name: "识别类型" })).toBeVisible();
    expect(document.querySelector(".mf-shell-topbar input")).toBeNull();
    expect(document.querySelector(".mf-page-context")).toBeNull();
    expect(
      screen.getByRole("searchbox", { name: "搜索名称、ID 或摘要" }),
    ).toHaveValue("Spec");
    expect(router.state.location.pathname).toBe(
      "/rules/edit/recognitionTypes/C",
    );
    const idField = within(dialog).getByLabelText(/^ID/) as HTMLInputElement;
    expect(idField.value).toBe("C");
    expect(idField.readOnly).toBe(true);
    expect(calls.some((call) => call.method === "GET")).toBe(true);
    expect(
      calls.some((call) => call.url.includes("/objects/recognitionTypes/C")),
    ).toBe(true);
    // Cancel returns to the exact family list behind the card with the same
    // filter, and the shell still contributes no extra row above it.
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(router.state.location.pathname).toBe("/rules");
    expect(router.state.location.search).toEqual({
      section: "recognitionTypes",
    });
    expect(document.querySelector(".mf-page-context")).toBeNull();
    expect(
      screen.getByRole("searchbox", { name: "搜索名称、ID 或摘要" }),
    ).toHaveValue("Spec");
  });

  it("disable uses a centered card, publishes once and preserves removal recovery", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("heading", { name: "识别类型" });
    const user = userEvent.setup();
    const search = screen.getByRole("searchbox", {
      name: "搜索名称、ID 或摘要",
    });
    await user.type(search, "Spec");
    const stateFilter = screen.getByRole("combobox", { name: "筛选状态" });
    await user.selectOptions(stateFilter, "enabled");
    const row = await screen.findByRole("row", { name: /Special/ });
    const disableEntry = within(row).getByRole("button", { name: "停用" });
    calls.length = 0;

    await user.click(disableEntry);
    let card = await screen.findByRole("dialog", { name: "停用识别类型" });
    expect(within(card).getByText("Special · C")).toBeVisible();
    expect(within(card).getByText(/确认后会发布.*新 Active/)).toBeVisible();
    expect(calls).toHaveLength(0);
    await user.click(within(card).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(disableEntry).toHaveFocus();

    await user.click(disableEntry);
    card = await screen.findByRole("dialog", { name: "停用识别类型" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(disableEntry).toHaveFocus();
    await user.click(disableEntry);
    card = await screen.findByRole("dialog", { name: "停用识别类型" });
    await user.click(
      within(card).getByRole("button", { name: "关闭停用确认" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(disableEntry).toHaveFocus();
    expect(calls.some((call) => call.method === "POST")).toBe(false);

    const fetchMock = vi.mocked(fetch);
    const base = fetchMock.getMockImplementation()!;
    let inventory = rulesPayload;
    let disableRequests = 0;
    let releaseDisable: (() => void) | undefined;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith(inventoryPath)) {
        calls.push({ method, url });
        return new Response(JSON.stringify(inventory), {
          headers: { "Content-Type": "application/json" },
        });
      }
      if (
        method === "POST" &&
        url.endsWith("/objects/recognitionTypes/C/state/disable")
      ) {
        disableRequests += 1;
        await new Promise<void>((resolve) => {
          releaseDisable = () => {
            inventory = {
              ...rulesPayload,
              sections: {
                ...rulesPayload.sections,
                recognitionTypes: rulesPayload.sections.recognitionTypes.map(
                  (item) =>
                    item.id === "C" ? { ...item, enabled: false } : item,
                ),
              },
            };
            resolve();
          };
        });
      }
      return base(input, init);
    });

    await user.click(disableEntry);
    card = await screen.findByRole("dialog", { name: "停用识别类型" });
    await user.click(within(card).getByRole("button", { name: "确认停用" }));
    const publishing = await within(card).findByRole("button", {
      name: "发布中...",
    });
    expect(publishing).toBeDisabled();
    expect(within(card).getByRole("status")).toHaveTextContent(
      "正在发布停用配置...",
    );
    await waitFor(() => expect(releaseDisable).toBeDefined());
    releaseDisable?.();
    expect(
      await screen.findByText(/识别类型 C 已停用,新的 Active 已发布。/),
    ).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(screen.queryByRole("row", { name: /Special/ })).toBeNull(),
    );
    expect(disableRequests).toBe(1);
    expect(search).toHaveValue("Spec");
    expect(stateFilter).toHaveValue("enabled");
    await waitFor(() => expect(search).toHaveFocus());
    const disableCall = calls.findIndex(
      (call) => call.method === "POST" && call.url.endsWith("/state/disable"),
    );
    expect(disableCall).toBeGreaterThanOrEqual(0);
    expect(
      calls
        .slice(disableCall + 1)
        .some(
          (call) => call.method === "GET" && call.url.endsWith(inventoryPath),
        ),
    ).toBe(true);

    await user.selectOptions(stateFilter, "disabled");
    const disabledRow = await screen.findByRole("row", { name: /Special/ });
    expect(within(disabledRow).getByText("已停用")).toBeVisible();
    expect(search).toHaveValue("Spec");
    const removeEntry = within(disabledRow).getByRole("button", {
      name: "移除",
    });
    await user.click(removeEntry);
    const removalCard = await screen.findByRole("dialog", {
      name: "移除识别类型",
    });
    expect(
      await within(removalCard).findByText(/该对象仍被 2 处引用[，,]不能移除/),
    ).toBeVisible();
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    await user.click(within(removalCard).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(removeEntry).toHaveFocus();
  });

  it.each([
    ["overview", "类型策略", "type-C"],
    ["recognitionTypes", "识别类型", "C"],
    ["recognitionRules", "识别规则", "special"],
    ["metadataPolicies", "元数据策略", "C"],
    ["namingPolicies", "命名规则", "A"],
    ["classificationPolicies", "分类规则", "A"],
  ])(
    "opens the disable card from the %s inventory",
    async (section, label, id) => {
      const { calls } = stubRules();
      authStore.setToken("rules-token");
      renderApp(
        section === "overview" ? "/rules" : `/rules?section=${section}`,
      );
      await screen.findByRole("heading", { name: label });
      const row = screen.getByRole("row", { name: new RegExp(id) });
      const entry = within(row).getByRole("button", { name: "停用" });
      calls.length = 0;
      const user = userEvent.setup();
      await user.click(entry);
      const card = await screen.findByRole("dialog", {
        name: `停用${label}`,
      });
      expect(within(card).getByText(new RegExp(`· ${id}$`))).toBeVisible();
      expect(calls).toHaveLength(0);
      await user.click(
        within(card).getByRole("button", { name: "关闭停用确认" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(entry).toHaveFocus();
      expect(calls.some((call) => call.method === "POST")).toBe(false);
    },
  );

  it("keeps enable on its existing inline confirmation and publishes once", async () => {
    const initialInventory = {
      ...rulesPayload,
      sections: {
        ...rulesPayload.sections,
        recognitionTypes: rulesPayload.sections.recognitionTypes.map(
          (item) => ({
            ...item,
            enabled: false,
          }),
        ),
      },
    };
    const { calls } = stubRules({ inventory: initialInventory });
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    const row = await screen.findByRole("row", { name: /Special/ });
    const user = userEvent.setup();
    await user.click(within(row).getByRole("button", { name: "启用" }));
    expect(screen.getByRole("group", { name: "确认启用对象" })).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    const fetchMock = vi.mocked(fetch);
    const base = fetchMock.getMockImplementation()!;
    let inventory = initialInventory;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith(inventoryPath)) {
        return new Response(JSON.stringify(inventory), {
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/objects/recognitionTypes/C/state/enable")) {
        inventory = {
          ...initialInventory,
          sections: {
            ...initialInventory.sections,
            recognitionTypes: initialInventory.sections.recognitionTypes.map(
              (item) => ({ ...item, enabled: true }),
            ),
          },
        };
      }
      return base(input, init);
    });
    await user.click(screen.getByRole("button", { name: "确认" }));
    expect(
      await screen.findByText(/识别类型 C 已启用,新的 Active 已发布。/),
    ).toBeVisible();
    expect(await within(row).findByText("已启用")).toBeVisible();
    expect(
      calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/state/enable"),
      ),
    ).toHaveLength(1);
  });

  it.each(["rules_object_referenced", "configuration_version_conflict"])(
    "keeps a %s refusal in the disable card with a read-only next step",
    async (code) => {
      const { calls } = stubRules();
      authStore.setToken("rules-token");
      renderApp("/rules?section=recognitionTypes");
      const row = await screen.findByRole("row", { name: /Special/ });
      const user = userEvent.setup();
      await user.click(within(row).getByRole("button", { name: "停用" }));
      const card = await screen.findByRole("dialog", {
        name: "停用识别类型",
      });
      const fetchMock = vi.mocked(fetch);
      const base = fetchMock.getMockImplementation()!;
      let disableRequests = 0;
      fetchMock.mockImplementation(async (input, init) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (
          method === "POST" &&
          url.endsWith("/objects/recognitionTypes/C/state/disable")
        ) {
          disableRequests += 1;
          calls.push({
            method,
            url,
            body:
              typeof init?.body === "string"
                ? JSON.parse(init.body)
                : undefined,
          });
          return new Response(
            JSON.stringify({
              error: {
                code,
                details: {
                  durableState: "active_unchanged",
                  sideEffects: "none",
                  nextAction: "read the current Active before another decision",
                },
              },
            }),
            {
              status: 409,
              headers: { "Content-Type": "application/json" },
            },
          );
        }
        return base(input, init);
      });
      await user.click(within(card).getByRole("button", { name: "确认停用" }));
      expect(
        await within(card).findByText(
          code === "rules_object_referenced"
            ? /仍被引用，服务端拒绝停用/
            : /Active 已变化,本次保存未生效/,
        ),
      ).toBeVisible();
      expect(
        within(card).getByText(/读取当前清单核对已发布状态/),
      ).toBeVisible();
      expect(within(row).getByText("已启用")).toBeVisible();
      expect(disableRequests).toBe(1);

      await user.click(
        within(card).getByRole("button", { name: "读取当前清单核对结果" }),
      );
      expect(
        await within(card).findByText(/当前仍为已启用，未观察到停用结果/),
      ).toBeVisible();
      expect(within(card).getByText(/本次只读取清单，没有重放/)).toBeVisible();
      expect(disableRequests).toBe(1);
      expect(
        calls.filter(
          (call) =>
            call.method === "POST" && call.url.endsWith("/state/disable"),
        ),
      ).toHaveLength(1);
    },
  );

  it("keeps named dependency recovery after a real validation refusal and inventory readback", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    const row = await screen.findByRole("row", { name: /Special/ });
    const user = userEvent.setup();
    await user.click(within(row).getByRole("button", { name: "停用" }));
    const card = await screen.findByRole("dialog", {
      name: "停用识别类型",
    });
    const fetchMock = vi.mocked(fetch);
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (
        method === "POST" &&
        url.endsWith("/objects/recognitionTypes/C/state/disable")
      ) {
        calls.push({ method, url, body: undefined });
        return new Response(
          JSON.stringify({
            error: {
              code: "rules_validation_failed",
              details: {
                durableState: "active_preserved",
                sideEffects: "none",
                nextAction:
                  "correct the reported configuration error (ValueError: rule 'special-library' references a disabled recognition type), then save again",
              },
            },
          }),
          {
            status: 422,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      return base(input, init);
    });

    await user.click(within(card).getByRole("button", { name: "确认停用" }));
    expect(
      await within(card).findByText(/完整配置校验未通过，服务端拒绝停用/),
    ).toBeVisible();
    const dependency = await within(card).findByRole("link", {
      name: /整理规则 → 识别规则：编辑 Special rule（ID special）/,
    });
    expect(dependency).toHaveAttribute(
      "href",
      "/rules/edit/recognitionRules/special",
    );
    expect(
      within(card).getByText(
        /编辑该识别规则，将输出类型改为另一个已启用的识别类型/,
      ),
    ).toBeVisible();
    expect(within(card).queryByText(/停用该依赖/)).toBeNull();

    await user.click(
      within(card).getByRole("button", { name: "读取当前清单核对结果" }),
    );
    expect(
      await within(card).findByText(/完整配置校验未通过.*当前仍为已启用/),
    ).toBeVisible();
    expect(
      within(card).getByRole("link", {
        name: /整理规则 → 识别规则：编辑 Special rule（ID special）/,
      }),
    ).toBeVisible();
    expect(
      calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/state/disable"),
      ),
    ).toHaveLength(1);
  });

  it("keeps an unknown disable above an empty filtered list and verifies without replay", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("heading", { name: "识别类型" });
    const user = userEvent.setup();
    const search = screen.getByRole("searchbox", {
      name: "搜索名称、ID 或摘要",
    });
    await user.type(search, "C");
    const stateFilter = screen.getByRole("combobox", { name: "筛选状态" });
    await user.selectOptions(stateFilter, "enabled");
    const row = await screen.findByRole("row", { name: /Special/ });
    const fetchMock = vi.mocked(fetch);
    const base = fetchMock.getMockImplementation()!;
    let inventory = rulesPayload;
    let disableRequests = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith(inventoryPath)) {
        return new Response(JSON.stringify(inventory), {
          headers: { "Content-Type": "application/json" },
        });
      }
      if (
        method === "POST" &&
        url.endsWith("/objects/recognitionTypes/C/state/disable")
      ) {
        disableRequests += 1;
        inventory = {
          ...rulesPayload,
          sections: {
            ...rulesPayload.sections,
            recognitionTypes: rulesPayload.sections.recognitionTypes.map(
              (item) => (item.id === "C" ? { ...item, enabled: false } : item),
            ),
          },
        };
        throw new TypeError("response lost");
      }
      return base(input, init);
    });

    const disableEntry = within(row).getByRole("button", { name: "停用" });
    await user.click(disableEntry);
    let card = await screen.findByRole("dialog", { name: "停用识别类型" });
    await user.click(within(card).getByRole("button", { name: "确认停用" }));
    expect(await within(card).findByText(/停用结果未确认/)).toBeVisible();
    expect(disableRequests).toBe(1);
    expect(within(card).queryByRole("button", { name: "确认停用" })).toBeNull();

    await user.click(within(card).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(disableEntry).toHaveFocus();
    await user.click(disableEntry);
    card = await screen.findByRole("dialog", { name: "停用识别类型" });
    expect(await within(card).findByText(/停用结果未确认/)).toBeVisible();
    expect(
      within(card).getByRole("button", { name: "读取当前清单核对结果" }),
    ).toBeVisible();
    expect(within(card).queryByRole("button", { name: "确认停用" })).toBeNull();
    expect(disableRequests).toBe(1);

    document.dispatchEvent(new Event("visibilitychange"));
    expect(await screen.findByText("没有匹配结果")).toBeVisible();
    expect(screen.getByRole("dialog", { name: "停用识别类型" })).toBeVisible();
    expect(search).toHaveValue("C");
    const authorityReads = calls.filter((call) =>
      call.url.endsWith("/operations/rules/form-authority"),
    ).length;
    await user.click(
      screen.getByRole("button", { name: "读取当前清单核对结果" }),
    );
    expect(
      await screen.findByText(
        /核对当前清单：识别类型 C 当前为已停用，无需再次提交停用。/,
      ),
    ).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(disableRequests).toBe(1);
    expect(
      calls.filter((call) =>
        call.url.endsWith("/operations/rules/form-authority"),
      ),
    ).toHaveLength(authorityReads);
    expect(search).toHaveValue("C");
    expect(stateFilter).toHaveValue("enabled");
    await waitFor(() => expect(search).toHaveFocus());
    await user.selectOptions(stateFilter, "disabled");
    const disabledRow = await screen.findByRole("row", { name: /Special/ });
    expect(within(disabledRow).getByText("已停用")).toBeVisible();
  });

  it("offers removal only after zero-reference evidence and verifies an unknown outcome without replay", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("heading", { name: "识别类型" });
    const user = userEvent.setup();
    const row = await screen.findByRole("row", { name: /Special/ });
    const fetchMock = vi.mocked(fetch);
    const base = fetchMock.getMockImplementation()!;
    let deleteCalls = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/objects/recognitionTypes/C/impact")) {
        return new Response(
          JSON.stringify({
            ...editProjectionPayload,
            references: {
              total: 0,
              items: [],
              truncated: false,
              removalBlocked: false,
            },
          }),
          { headers: { "Content-Type": "application/json" } },
        );
      }
      if (method === "DELETE") {
        deleteCalls += 1;
        throw new TypeError("network down");
      }
      return base(input, init);
    });

    await user.click(within(row).getByRole("button", { name: "移除" }));
    const card = await screen.findByRole("dialog", {
      name: "移除识别类型",
    });
    expect(within(card).getByText(/当前没有任何引用/)).toBeVisible();
    expect(
      Array.from(card.querySelectorAll(".mf-modal-footer button")).map(
        (button) => button.textContent,
      ),
    ).toEqual(["取消", "确认移除"]);

    await user.click(within(card).getByRole("button", { name: "确认移除" }));
    expect(await within(card).findByText(/移除结果未确认/)).toBeVisible();
    expect(deleteCalls).toBe(1);
    expect(within(card).queryByRole("button", { name: "确认移除" })).toBeNull();
    await user.click(
      within(card).getByRole("button", { name: "读取当前清单核对结果" }),
    );
    expect(
      await within(card).findByText(/该对象仍在当前 Active，移除未生效/),
    ).toBeVisible();
    // The durable inventory check is the only follow-up read; the unknown
    // mutation itself was never resent.
    expect(deleteCalls).toBe(1);
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
    expect(
      calls.some(
        (call) =>
          call.method === "GET" &&
          call.url.endsWith("/operations/rules/inventory"),
      ),
    ).toBe(true);
  });

  it("keeps an unknown removal card when the automatic inventory clears the search result", async () => {
    const secondType = {
      id: "D",
      name: "Other",
      description: "Other type",
      enabled: true,
      summary: "Other type",
      references: { incoming: 0, impact: "unreferenced" },
    };
    const initialInventory = {
      ...rulesPayload,
      sections: {
        ...rulesPayload.sections,
        recognitionTypes: [
          ...rulesPayload.sections.recognitionTypes,
          secondType,
        ],
      },
    };
    stubRules({ inventory: initialInventory });
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("heading", { name: "识别类型" });
    const user = userEvent.setup();
    const search = screen.getByRole("searchbox", {
      name: "搜索名称、ID 或摘要",
    });
    await user.type(search, "C");
    const row = await screen.findByRole("row", { name: /Special/ });
    const fetchMock = vi.mocked(fetch);
    const base = fetchMock.getMockImplementation()!;
    let inventory: unknown = initialInventory;
    let deleteCalls = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith(inventoryPath)) {
        return new Response(JSON.stringify(inventory), {
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/objects/recognitionTypes/C/impact")) {
        return new Response(
          JSON.stringify({
            ...editProjectionPayload,
            references: {
              total: 0,
              items: [],
              truncated: false,
              removalBlocked: false,
            },
          }),
          { headers: { "Content-Type": "application/json" } },
        );
      }
      if (method === "DELETE") {
        deleteCalls += 1;
        throw new TypeError("network down");
      }
      return base(input, init);
    });

    await user.click(within(row).getByRole("button", { name: "移除" }));
    const card = await screen.findByRole("dialog", {
      name: "移除识别类型",
    });
    expect(within(card).getByText(/当前没有任何引用/)).toBeVisible();
    await user.click(within(card).getByRole("button", { name: "确认移除" }));
    expect(await within(card).findByText(/移除结果未确认/)).toBeVisible();
    expect(deleteCalls).toBe(1);

    // The server published the removal; a later background read now reports
    // the new Active while the search still names the removed object.
    inventory = {
      ...initialInventory,
      sections: {
        ...initialInventory.sections,
        recognitionTypes: initialInventory.sections.recognitionTypes.filter(
          (item) => item.id !== "C",
        ),
      },
    };
    document.dispatchEvent(new Event("visibilitychange"));
    expect(await screen.findByText("没有匹配结果")).toBeVisible();
    expect(screen.getByRole("dialog", { name: "移除识别类型" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "读取当前清单核对结果" }),
    ).toBeVisible();
    expect(search).toHaveValue("C");
    expect(screen.queryByText(/当前 Active 配置没有发生变化/)).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "读取当前清单核对结果" }),
    );
    expect(
      await screen.findByText(
        /核对当前清单：识别类型 C 已不在当前 Active，移除已生效。/,
      ),
    ).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "移除识别类型" })).toBeNull();
    expect(search).toHaveValue("C");
    expect(document.activeElement).toBe(
      document.querySelector('[data-rules-list-entry="add"]'),
    );
    expect(deleteCalls).toBe(1);
  });

  it("keeps an unknown removal card when the automatic inventory becomes empty", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("heading", { name: "识别类型" });
    const user = userEvent.setup();
    const search = screen.getByRole("searchbox", {
      name: "搜索名称、ID 或摘要",
    });
    await user.type(search, "C");
    const row = await screen.findByRole("row", { name: /Special/ });
    const fetchMock = vi.mocked(fetch);
    const base = fetchMock.getMockImplementation()!;
    let inventory: unknown = rulesPayload;
    let deleteCalls = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith(inventoryPath)) {
        return new Response(JSON.stringify(inventory), {
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/objects/recognitionTypes/C/impact")) {
        return new Response(
          JSON.stringify({
            ...editProjectionPayload,
            references: {
              total: 0,
              items: [],
              truncated: false,
              removalBlocked: false,
            },
          }),
          { headers: { "Content-Type": "application/json" } },
        );
      }
      if (method === "DELETE") {
        deleteCalls += 1;
        throw new TypeError("network down");
      }
      return base(input, init);
    });

    await user.click(within(row).getByRole("button", { name: "移除" }));
    const card = await screen.findByRole("dialog", {
      name: "移除识别类型",
    });
    await user.click(within(card).getByRole("button", { name: "确认移除" }));
    expect(await within(card).findByText(/移除结果未确认/)).toBeVisible();
    expect(deleteCalls).toBe(1);

    inventory = {
      ...rulesPayload,
      sections: { ...rulesPayload.sections, recognitionTypes: [] },
    };
    document.dispatchEvent(new Event("visibilitychange"));
    expect(await screen.findByText(/尚无识别类型配置/)).toBeVisible();
    expect(screen.getByRole("dialog", { name: "移除识别类型" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "读取当前清单核对结果" }),
    ).toBeVisible();
    expect(search).toHaveValue("C");

    await user.click(
      screen.getByRole("button", { name: "读取当前清单核对结果" }),
    );
    expect(
      await screen.findByText(
        /核对当前清单：识别类型 C 已不在当前 Active，移除已生效。/,
      ),
    ).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "移除识别类型" })).toBeNull();
    expect(search).toHaveValue("C");
    expect(document.activeElement).toBe(
      document.querySelector('[data-rules-list-entry="add"]'),
    );
    expect(deleteCalls).toBe(1);
  });

  it("a failed impact read never becomes reference evidence and offers a reread", async () => {
    // B's repro: the row is stale — another administrator removed the object
    // while this inventory was open. The production impact read answers 404
    // with code `not_found`; the confirmation group must present a failed
    // read (never "0 references, cannot remove"), keep deletion unavailable,
    // and offer the explicit reread recovery.
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "识别类型" }));
    const row = await screen.findByRole("row", { name: /Special/ });
    calls.length = 0;
    // The object is gone from the current Active: the production impact read
    // answers 404 with code `not_found` exactly like the real API.
    const fetchMock = vi.mocked(fetch);
    const previous = fetchMock.getMockImplementation();
    fetchMock.mockImplementationOnce(async (input, init) => {
      const url = String(input);
      calls.push({
        method: (init?.method ?? "GET").toUpperCase(),
        url,
        body:
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (url.endsWith("/objects/recognitionTypes/C/impact")) {
        return new Response(
          JSON.stringify({
            error: {
              code: "not_found",
              details: {
                durableState: "active_unchanged",
                sideEffects: "none",
                nextAction:
                  "refresh the Active rules inventory and choose an existing object",
              },
            },
          }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        );
      }
      return previous?.(input, init) as Promise<Response>;
    });
    await user.click(within(row).getByRole("button", { name: "移除" }));
    expect(await screen.findByText(/无法读取该对象的引用影响/)).toBeVisible();
    expect(
      calls.some(
        (call) =>
          call.method === "GET" &&
          call.url.endsWith("/objects/recognitionTypes/C/impact"),
      ),
    ).toBe(true);
    // The failed read is its own bounded state: no invented references, no
    // fabricated blocker count, and no delete command travels.
    expect(screen.queryByText(/该对象仍被 .* 处引用/)).toBeNull();
    expect(screen.queryByText(/确认移除识别类型 C/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "重新读取引用影响" }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "确认移除" })).toBeNull();
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);

    // The explicit reread asks the backend again and renders whatever
    // evidence actually comes back — here the stub's referenced projection —
    // so the operator always acts on current evidence, never the failed read.
    calls.length = 0;
    await user.click(screen.getByRole("button", { name: "重新读取引用影响" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "GET" &&
            call.url.endsWith("/objects/recognitionTypes/C/impact"),
        ),
      ).toBe(true),
    );
    expect(
      await screen.findByText(/该对象仍被 2 处引用[，,]不能移除/),
    ).toBeVisible();
    expect(screen.queryByText(/无法读取该对象的引用影响/)).toBeNull();
  });

  it("permission and transport impact-read failures also stay failed reads", async () => {
    // A permission denial (403 forbidden) and a transport failure are the
    // same class of unavailable evidence: deletion stays unavailable and the
    // recovery is a reread, never a fabricated reference claim.
    for (const outcome of ["forbidden", "transport"] as const) {
      const { calls } = stubRules();
      authStore.setToken("rules-token");
      renderApp("/rules");
      await screen.findByRole("navigation", { name: "规则分类" });
      expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "识别类型" }));
      const row = await screen.findByRole("row", { name: /Special/ });
      const fetchMock = vi.mocked(fetch);
      const previous = fetchMock.getMockImplementation();
      fetchMock.mockImplementationOnce(async (input, init) => {
        const url = String(input);
        calls.push({
          method: (init?.method ?? "GET").toUpperCase(),
          url,
          body:
            typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });
        if (url.endsWith("/impact")) {
          if (outcome === "forbidden") {
            return new Response(
              JSON.stringify({ error: { code: "forbidden" } }),
              { status: 403, headers: { "Content-Type": "application/json" } },
            );
          }
          throw new TypeError("network down");
        }
        return previous?.(input, init) as Promise<Response>;
      });
      await user.click(within(row).getByRole("button", { name: "移除" }));
      expect(await screen.findByText(/无法读取该对象的引用影响/)).toBeVisible();
      expect(screen.queryByText(/该对象仍被 .* 处引用/)).toBeNull();
      expect(
        screen.getByRole("button", { name: "重新读取引用影响" }),
      ).toBeVisible();
      expect(screen.queryByRole("button", { name: "确认移除" })).toBeNull();
      expect(calls.some((call) => call.method === "DELETE")).toBe(false);
      if (outcome === "transport") {
        expect(screen.getAllByText(/引用影响尚未确认/).length).toBeGreaterThan(
          0,
        );
        expect(screen.queryByText(/保存结果未确认/)).toBeNull();
      }
      cleanup();
      authStore.clearToken();
      vi.unstubAllGlobals();
    }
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
    await user.click(screen.getByRole("button", { name: "识别类型" }));
    expect(await screen.findByRole("row", { name: /Special/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: "添加识别类型" })).toBeNull();
    const row = screen.getByRole("row", { name: /Special/ });
    expect(within(row).queryByRole("button", { name: "编辑" })).toBeNull();
    expect(within(row).getByText("只读")).toBeVisible();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("graph families expose their typed create journey and dependency guidance", async () => {
    const empty = Object.fromEntries(
      Object.keys(rulesPayload.sections).map((key) => [key, []]),
    );
    const emptyCounts = Object.fromEntries(
      Object.keys(rulesPayload.sections).map((key) => [key, 0]),
    );
    stubRules({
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
    // The five authored families now offer the native typed create action.
    for (const tab of [
      "识别类型",
      "元数据策略",
      "命名规则",
      "分类规则",
      "整理策略",
    ]) {
      await user.click(screen.getByRole("button", { name: tab }));
      expect(
        screen.getByRole("heading", { name: `尚无${tab}配置` }),
      ).toBeVisible();
      // The toolbar and the empty state offer the same native create action.
      const addButtons = screen.getAllByRole("button", { name: `添加${tab}` });
      expect(addButtons.length).toBeGreaterThan(0);
      expect(screen.queryByText(`去配置工作流添加${tab}`)).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    // Graph families now expose native typed create controls.
    await user.click(screen.getByRole("button", { name: "识别规则" }));
    expect(screen.getByText(/必须引用已存在的识别类型/)).toBeVisible();
    expect(
      screen.getAllByRole("button", { name: "添加识别规则" })[0],
    ).toBeVisible();
    // Type bindings live on the merged overview; the pre-existing family
    // address is an alias rather than a second narrower page.
    await user.click(screen.getByRole("button", { name: "概览" }));
    expect(screen.getByText(/类型策略需要已有的识别类型/)).toBeVisible();
    expect(
      screen.getAllByRole("button", { name: "添加类型策略" })[0],
    ).toBeVisible();
  });

  it("stays operable by keyboard and narrow layout on the drawer path", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("navigation", { name: "规则分类" });
    expect(screen.getByRole("heading", { name: "整理规则" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "识别类型" }));
    const add = screen.getByRole("button", { name: "添加识别类型" });
    for (
      let index = 0;
      index < 40 && document.activeElement !== add;
      index += 1
    ) {
      await user.tab();
    }
    expect(add).toHaveFocus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "添加识别类型" });
    // Focus lands inside the card (the close control is the stable first
    // target while the subject read is still in flight).
    expect(dialog.querySelector(".mf-modal-close")).toHaveFocus();
    // Cancel plays the shared coordinated exit before the card unmounts.
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    await user.click(screen.getByRole("button", { name: "概览" }));
    await user.click(screen.getByRole("button", { name: "识别类型" }));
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
    renderApp("/rules");
    expect(
      await screen.findByRole("heading", { name: "尚无 Active 配置" }),
    ).toBeVisible();
    // The handoff carries only the allowlisted Rules return target: no path,
    // no identity, no revision and no token.
    expect(
      screen.getByRole("link", { name: "前往系统设置查看配置状态" }),
    ).toHaveAttribute("href", "/configuration?returnTo=rules");
    expect(screen.queryByRole("button", { name: /^添加/ })).toBeNull();
  });

  it("keeps the originating family in the no-Active handoff and its return", async () => {
    // The no-Active recovery branch uses the allowlisted return contract:
    // a family deep link that reaches Settings
    // during first setup must survive the handoff, and the Settings return —
    // after a first activation or as an explicit action — lands back on that
    // exact family instead of dropping to the Overview.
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
      screen.getByRole("link", { name: "前往系统设置查看配置状态" }),
    ).toHaveAttribute(
      "href",
      "/configuration?returnTo=rules&returnSection=metadataPolicies",
    );
    // The family route never opens the editor even without an Active.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /^添加/ })).toBeNull();
  });

  it("keeps the originating family in the no-Active handoff and its return", async () => {
    // The no-Active recovery branch uses the allowlisted return contract:
    // a family deep link that reaches Settings
    // during first setup must survive the handoff, and the Settings return —
    // after a first activation or as an explicit action — lands back on that
    // exact family instead of dropping to the Overview.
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
      screen.getByRole("link", { name: "前往系统设置查看配置状态" }),
    ).toHaveAttribute(
      "href",
      "/configuration?returnTo=rules&returnSection=metadataPolicies",
    );
    // The family route never opens the editor even without an Active.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /^添加/ })).toBeNull();
  });

  it("keeps malformed recovery bounded and keyboard reachable", async () => {
    const { calls } = stubRules({
      inventory: { ...rulesPayload, sections: {} },
    });
    authStore.setToken("rules-token");
    renderApp("/rules");
    expect(
      await screen.findByRole("heading", { name: "整理规则暂不可用" }),
    ).toBeVisible();
    const retry = screen.getByRole("button", { name: "Refresh" });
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
    renderApp("/rules?section=recognitionTypes");
    expect(
      await screen.findByRole("heading", { name: "识别类型" }),
    ).toBeVisible();
    // The family route is the complete full-width inventory: no drawer, no
    // editor and no command beyond the one inventory read.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("row", { name: /Special/ })).toBeVisible();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    expect(screen.getByRole("button", { name: "识别类型" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("keeps the section in the URL, and survives Back, Forward and refresh", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    const { router } = renderApp("/rules");
    await screen.findByRole("heading", { name: "数量概况" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "命名规则" }));
    await screen.findByRole("heading", { name: "命名规则" });
    // The open section is real route state, not component-local state.
    expect(router.state.location.pathname).toBe("/rules");
    expect(router.state.location.search).toEqual({ section: "namingPolicies" });

    // Back returns to the Overview; Forward returns to the same family.
    await router.navigate({ to: "/rules" });
    await screen.findByRole("heading", { name: "数量概况" });
    await router.history.back();
    expect(
      await screen.findByRole("heading", { name: "命名规则" }),
    ).toBeVisible();
    await router.history.forward();
    expect(
      await screen.findByRole("heading", { name: "数量概况" }),
    ).toBeVisible();

    // A refresh re-reads the same inventory; it never falls back to Overview.
    const reads = calls.length;
    await router.invalidate();
    await screen.findByRole("heading", { name: "数量概况" });
    expect(router.state.location.search).toEqual({});
    expect(calls.length).toBeGreaterThanOrEqual(reads);
  });

  it("falls back to the read-only Overview for malformed section input without writing", async () => {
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
        await screen.findByRole("heading", { name: "数量概况" }),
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
    renderApp("/rules?section=recognitionTypes&token=secret");
    expect(
      await screen.findByRole("heading", { name: "识别类型" }),
    ).toBeVisible();
    expect(document.body.textContent).not.toContain("secret");
  });

  it("summarizes real Active counts and keeps the type-binding list on the overview", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("heading", { name: "数量概况" });
    // Counts come from the same real Active projection as the typed list.
    expect(screen.getByText("数量概况")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "查看类型策略清单" }),
    ).toHaveAttribute("href", "/rules");
    expect(screen.getByRole("row", { name: /type-C/ })).toBeVisible();
    // The former relationship/gap/complete-flow blocks are not a second
    // overview on this page.
    expect(screen.queryByRole("heading", { name: "配置缺口" })).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "按依赖顺序补齐" }),
    ).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "检查已发布配置" }),
    ).toBeNull();
    // The overview's filter/add controls operate on the type-binding family.
    const user = userEvent.setup();
    await user.type(
      screen.getByRole("searchbox", { name: "搜索名称、ID 或摘要" }),
      "C",
    );
    expect(screen.getByRole("row", { name: /type-C/ })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "添加类型策略" }));
    const dialog = await screen.findByRole("dialog", { name: "添加类型策略" });
    expect(within(dialog).getByLabelText("识别类型")).toBeVisible();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("keeps dependency guidance inside an empty family without invented objects", async () => {
    const empty = Object.fromEntries(
      Object.keys(rulesPayload.sections).map((key) => [key, []]),
    );
    stubRules({
      inventory: {
        ...rulesPayload,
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
    renderApp("/rules?section=recognitionRules");
    await screen.findByRole("heading", { name: "尚无识别规则配置" });
    // The actionable dependency explanation stays at the empty family it
    // belongs to; no default object or example is generated.
    expect(screen.getByText(/识别规则必须引用已存在的识别类型/)).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps family navigation keyboard reachable without a gap guide", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("heading", { name: "数量概况" });
    const user = userEvent.setup();
    const nav = screen.getByRole("navigation", { name: "规则分类" });
    const typeEntry = within(nav).getByRole("button", { name: "识别类型" });
    typeEntry.focus();
    expect(typeEntry).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("heading", { name: "识别类型" }),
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

  it("keeps correctable input when a tab would leave the editing context", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("heading", { name: "识别类型" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加识别类型" }));
    const dialog = await screen.findByRole("dialog", { name: "添加识别类型" });
    await user.type(within(dialog).getByLabelText(/^ID/), "movie");
    // The tab leaves the editing context; the input is not silently lost.
    await user.click(screen.getByRole("button", { name: "元数据策略" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(screen.getByText(/仍有未保存的输入保存在本次会话中/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "识别类型" }));
    await user.click(screen.getByRole("button", { name: "添加识别类型" }));
    const reopened = await screen.findByRole("dialog", {
      name: "添加识别类型",
    });
    expect(within(reopened).getByLabelText(/^ID/)).toHaveValue("movie");
  });
});

describe("RulesWorkspacePage merged type-binding overview", () => {
  it("keeps the real overview behind Add and returns to the same filtered list", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("heading", { name: "数量概况" });
    const user = userEvent.setup();
    const search = screen.getByRole("searchbox", {
      name: "搜索名称、ID 或摘要",
    });
    await user.type(search, "type-C");
    expect(screen.getByRole("row", { name: /type-C/ })).toBeVisible();
    const add = screen.getByRole("button", { name: "添加类型策略" });
    await user.click(add);
    const dialog = await screen.findByRole("dialog", {
      name: "添加类型策略",
    });
    // The same merged overview remains the card background: counts and the
    // current filter are not replaced by a narrower family page.
    expect(screen.getByRole("heading", { name: "数量概况" })).toBeVisible();
    expect(screen.getByText("数量概况")).toBeVisible();
    expect(
      screen.getByRole("searchbox", { name: "搜索名称、ID 或摘要" }),
    ).toHaveValue("type-C");
    await user.click(
      within(dialog).getByRole("button", { name: "关闭规则表单" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("heading", { name: "数量概况" })).toBeVisible();
    expect(
      screen.getByRole("searchbox", { name: "搜索名称、ID 或摘要" }),
    ).toHaveValue("type-C");
    expect(add).toHaveFocus();
  });

  it("treats the old type-binding address and edit entry as the merged overview", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=typeBindings");
    await screen.findByRole("heading", { name: "数量概况" });
    expect(screen.getByRole("heading", { name: "类型策略" })).toBeVisible();
    expect(screen.getByRole("row", { name: /type-C/ })).toBeVisible();
    cleanup();
    renderApp("/rules/edit/typeBindings/type-C");
    await screen.findByRole("heading", { name: "数量概况" });
    expect(
      await screen.findByRole("dialog", { name: /类型策略/ }),
    ).toBeVisible();
  });

  it("renders the name, slash and ID in the real row content", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=classificationPolicies");
    await screen.findByRole("heading", { name: "分类规则" });
    const row = screen.getByRole("row", { name: /Movie classification/ });
    const identity = row.querySelector(".mf-rules-identity") as HTMLElement;
    expect(identity.textContent?.replace(/\s+/g, " ").trim()).toBe(
      "Movie classification / A",
    );
    expect(
      identity
        .querySelector(".mf-rules-identity-separator")
        ?.textContent?.trim(),
    ).toBe("/");
    expect(identity.querySelector("code")?.textContent).toBe("A");
  });
});

describe("RulesWorkspacePage reference-aligned workspace", () => {
  it("renders the seven navigation cards in reference order with the active card marked", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=classificationPolicies");
    await screen.findByRole("heading", { name: "分类规则" });

    const nav = screen.getByRole("navigation", { name: "规则分类" });
    const cards = within(nav)
      .getAllByRole("button")
      .map((button) => button.textContent);
    // The merged overview owns type bindings; no eighth top-level card exists.
    expect(cards).toEqual([
      "概览数量与类型策略",
      "识别类型定义媒体类型",
      "识别规则匹配识别条件",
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
      within(nav).getByRole("button", { name: "识别类型" }),
    ).not.toHaveAttribute("aria-current");
  });

  it("uses one local keyword input and clears it without changing the inventory scope", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("heading", { name: "识别类型" });

    expect(screen.getAllByRole("searchbox")).toHaveLength(1);
    const local = screen.getByRole("searchbox", {
      name: "搜索名称、ID 或摘要",
    });
    const user = userEvent.setup();
    // The local input filters only the current inventory.
    await user.type(local, "Special");
    expect(local).toHaveValue("Special");
    expect(screen.getByRole("row", { name: /Special/ })).toBeVisible();
    // A non-matching keyword is a truthful filtered-empty state, not a
    // fabricated global result set.
    await user.clear(local);
    await user.type(local, "no-such-family-object");
    expect(local).toHaveValue("no-such-family-object");
    expect(screen.getByRole("heading", { name: "没有匹配结果" })).toBeVisible();
    await user.clear(local);
    expect(local).toHaveValue("");
    // Clearing the input restores the complete Active inventory.
    expect(screen.getByRole("row", { name: /Special/ })).toBeVisible();
  });

  it("keeps the inventory title/description and the left-Add/right-filter row distinct", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("heading", { name: "识别类型" });

    // The title/description row is separate from the action row.
    const title = screen.getByRole("heading", { name: "识别类型" });
    expect(title.closest(".mf-rules-family-head")).not.toBeNull();
    const actionRow = screen
      .getByRole("button", { name: "添加识别类型" })
      .closest(".mf-rules-family-actions");
    expect(actionRow).not.toBeNull();
    const filters = (actionRow as HTMLElement).querySelector(
      ".mf-rules-family-filters",
    );
    expect(filters).not.toBeNull();
    // Add sits at the left of its row and the search/filter controls at the right.
    expect(
      (actionRow as HTMLElement).firstElementChild?.classList.contains(
        "mf-rules-add",
      ),
    ).toBe(true);
    expect(filters?.contains(document.activeElement)).toBe(false);
    // A full-width table follows, with the real per-family columns.
    const table = screen.getByRole("table");
    expect(table.className).toContain("mf-rules-table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["名称 / ID", "摘要", "状态", "引用影响", "操作"]);
  });

  it("filters OrganizePolicy by keyword only and keeps four aligned columns", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionRules");
    await screen.findByRole("heading", { name: "识别规则" });
    const user = userEvent.setup();
    // A state filter remembered from an enabled family must not hide the
    // enable-less OrganizePolicy inventory when the operator switches to it.
    await user.selectOptions(
      screen.getByRole("combobox", { name: "筛选状态" }),
      "disabled",
    );
    await user.click(
      within(screen.getByRole("navigation", { name: "规则分类" })).getByRole(
        "button",
        { name: "整理策略" },
      ),
    );
    await screen.findByRole("heading", { name: "整理策略" });
    expect(screen.queryByRole("combobox", { name: "筛选状态" })).toBeNull();
    expect(
      screen.getByRole("row", { name: /MOVE · conflict manual/ }),
    ).toBeVisible();
    const table = screen.getByRole("table");
    expect(table.className).toContain("mf-rules-table-organize");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["名称 / ID", "摘要", "引用影响", "操作"]);
    const search = screen.getByRole("searchbox", {
      name: "搜索名称、ID 或摘要",
    });
    await user.type(search, "no-such-organize-policy");
    expect(screen.getByRole("heading", { name: "没有匹配结果" })).toBeVisible();
    expect(screen.getByText("调整搜索词。")).toBeVisible();
    await user.clear(search);
    expect(
      screen.getByRole("row", { name: /MOVE · conflict manual/ }),
    ).toBeVisible();
    // Returning to an enableable family restores its own status controls.
    await user.click(
      within(screen.getByRole("navigation", { name: "规则分类" })).getByRole(
        "button",
        { name: "识别规则" },
      ),
    );
    await screen.findByRole("heading", { name: "识别规则" });
    const restoredFilter = screen.getByRole("combobox", {
      name: "筛选状态",
    });
    await user.selectOptions(restoredFilter, "all");
    expect(screen.getByRole("columnheader", { name: "状态" })).toBeVisible();
  });

  it("gives every family a purpose-built form with a multiline description and an applicable enable switch", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("heading", { name: "识别类型" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加识别类型" }));
    const dialog = await screen.findByRole("dialog", { name: "添加识别类型" });

    // The simple family is a labelled ID/name/description/enable stack.
    expect(within(dialog).getByLabelText(/^ID/).tagName).toBe("INPUT");
    expect(within(dialog).getByLabelText(/^说明/).tagName).toBe("TEXTAREA");
    const enable = within(dialog).getByRole("checkbox", { name: "启用" });
    expect(enable).toBeChecked();
    // The outer settings card has no visible small title; the switch shows its
    // draft state in text as well as through the track.
    expect(within(dialog).queryByText("基本信息")).toBeNull();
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
    const footerButtons = Array.from(
      card.querySelectorAll(".mf-modal-footer button"),
    ).map((button) => button.textContent);
    expect(footerButtons).toEqual(["取消", "保存"]);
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
    // Purpose-built groups remain available; the outer card shows no small
    // section titles. Attachment handling remains the one named group at this
    // family's design boundary.
    expect(within(dialog).getByText("附件处理")).toBeVisible();
    expect(within(dialog).queryByText("重复检测与清理")).toBeNull();
    expect(
      Array.from(dialog.querySelectorAll("legend")).map(
        (legend) => legend.textContent,
      ),
    ).toEqual(["附件处理"]);
  });

  it.each([
    ["recognitionRules", "添加识别规则"],
    ["typeBindings", "添加类型策略"],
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
    expect(await within(dialog).findByLabelText("目标媒体库")).toBeVisible();
    expect(within(dialog).getByLabelText("相对路径")).toBeVisible();
    // The compact list stays a compact inventory beside the editor.
    expect(
      within(dialog).getByRole("columnheader", { name: "优先级" }),
    ).toBeVisible();
    expect(
      within(dialog).getByRole("columnheader", { name: "匹配条件" }),
    ).toBeVisible();
    expect(
      within(dialog).getByRole("columnheader", { name: "目标位置" }),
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
    // The correction route opens the same rule and moves focus onto its first
    // retained field error (the still-empty target library); the retained path
    // is visible for correction as well.
    const reopened = await within(dialog).findByLabelText("相对路径");
    expect(reopened).toHaveValue("..");
    const library = within(dialog).getByLabelText("目标媒体库");
    expect(library).toHaveFocus();
    await user.selectOptions(library, "movies");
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
      expect(within(subdialog).getByText(/可继续添加/)).toBeVisible();
    }
    await user.click(within(subdialog).getByRole("button", { name: "取消" }));
    // Repeating one template later must still produce a different stable ID.
    await user.click(within(dialog).getByRole("button", { name: "添加规则" }));
    const again = await within(dialog).findByRole("dialog", {
      name: "添加规则",
    });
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
    // Canonical media types are a single multi-select (no legacy mediaTypes
    // key is introduced by the editor).
    expect(within(dialog).getAllByLabelText("媒体类型").length).toBeGreaterThan(
      0,
    );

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
      expect(typeof result.mediaLibraryId).toBe("string");
      expect(result.mediaLibraryId).not.toBe("");
    }
  });

  it("states the same refusal on the copy surface of a Classification policy", async () => {
    const { calls } = stubRules();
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
    { family: "recognitionRules", label: "识别规则", add: "添加识别规则" },
    { family: "typeBindings", label: "类型策略", add: "添加类型策略" },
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
      const sections = dialog.querySelectorAll(".mf-rules-section");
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

  it("Recognition Rules starts with AND, corrects an empty group and saves its condition", async () => {
    const { calls } = stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionRules");
    await screen.findByRole("heading", { name: "识别规则" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加识别规则" }));
    const dialog = await screen.findByRole("dialog", { name: "添加识别规则" });

    expect(within(dialog).getByLabelText("条件类型")).toHaveValue("logical");
    const logical = within(dialog).getByLabelText(
      "组合方式",
    ) as HTMLSelectElement;
    expect(logical).toHaveValue("and");
    expect(Array.from(logical.options).map((option) => option.value)).toEqual([
      "and",
      "or",
      "not",
      "always",
    ]);
    expect(
      within(dialog).getByRole("button", { name: "+ 添加条件" }),
    ).toBeVisible();
    expect(within(dialog).getByLabelText("优先级")).toBeVisible();
    expect(within(dialog).getByLabelText("得分")).toBeVisible();
    expect(
      within(dialog).getByRole("checkbox", { name: /匹配后停止评估后续规则/ }),
    ).toBeVisible();
    await user.type(within(dialog).getByLabelText(/^ID/), "draft-rule");
    await user.type(within(dialog).getByLabelText(/^名称/), "Draft rule");
    await user.selectOptions(within(dialog).getByLabelText("识别类型"), "C");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(
      await within(dialog).findByText(
        "请至少添加一个条件，或将组合方式改为「始终匹配」。",
        { selector: "p" },
      ),
    ).toBeVisible();
    expect(calls.some((call) => call.method === "POST")).toBe(false);
    expect(within(dialog).getByLabelText(/^ID/)).toHaveValue("draft-rule");
    expect(within(dialog).getByLabelText(/^名称/)).toHaveValue("Draft rule");
    expect(within(dialog).getByLabelText("识别类型")).toHaveValue("C");

    await user.click(
      within(dialog).getByRole("button", { name: "+ 添加条件" }),
    );
    expect(within(dialog).getByLabelText("字段")).toHaveValue("filename");
    expect(within(dialog).getByLabelText("运算符")).toHaveValue("equals");
    await user.type(within(dialog).getByLabelText("条件值"), "Movie");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const command = calls.find((call) => call.method === "POST");
    expect(command?.body).toMatchObject({
      object: {
        id: "draft-rule",
        name: "Draft rule",
        outputRecognitionType: "C",
        condition: {
          operator: "and",
          children: [{ field: "filename", operator: "equals", value: "Movie" }],
        },
      },
    });
  });

  it("Recognition Rule Edit and Copy preserve explicit ALWAYS and still offer atomic input", async () => {
    const source = {
      id: "special",
      name: "Special rule",
      description: "",
      condition: { operator: "always", children: [] },
      outputRecognitionType: "C",
      enabled: true,
      priority: 100,
      score: 100,
      stopOnMatch: false,
    };
    const projection = {
      family: "recognitionRules",
      references: {
        total: 0,
        items: [],
        truncated: false,
        removalBlocked: false,
      },
      active: formAuthorityPayload.active,
      sideEffects: "none",
    };
    stubRules({
      editProjection: { ...projection, object: source },
      copyProjection: {
        ...projection,
        object: { ...source, id: "special-copy", name: "Special rule copy" },
        source: { id: "special", name: "Special rule" },
      },
    });
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionRules");
    await screen.findByRole("heading", { name: "识别规则" });
    const user = userEvent.setup();

    const row = screen.getByRole("row", { name: /Special rule/ });
    await user.click(within(row).getByRole("button", { name: "编辑" }));
    const edit = await screen.findByRole("dialog", {
      name: "编辑识别规则 · Special rule",
    });
    expect(within(edit).getByLabelText("组合方式")).toHaveValue("always");
    expect(
      within(edit).queryByRole("button", { name: "+ 添加条件" }),
    ).toBeNull();
    await user.click(within(edit).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(edit).not.toBeInTheDocument());

    const copyRow = await screen.findByRole("row", { name: /Special rule/ });
    await user.click(within(copyRow).getByRole("button", { name: "复制" }));
    const copy = await screen.findByRole("dialog", {
      name: "复制识别规则 · Special rule",
    });
    expect(within(copy).getByLabelText("组合方式")).toHaveValue("always");
    expect(
      within(copy).queryByRole("button", { name: "+ 添加条件" }),
    ).toBeNull();
    await user.selectOptions(within(copy).getByLabelText("条件类型"), "atomic");
    expect(within(copy).getByLabelText("字段")).toBeVisible();
    expect(within(copy).getByLabelText("运算符")).toBeVisible();
    expect(within(copy).getByLabelText("条件值")).toBeVisible();
    await user.click(within(copy).getByRole("button", { name: "取消" }));
    const discard = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    await user.click(
      within(discard).getByRole("button", { name: "放弃并关闭" }),
    );
  });

  it("shows character limits only at the limit or after validation", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("heading", { name: "识别类型" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加识别类型" }));
    const dialog = await screen.findByRole("dialog", { name: "添加识别类型" });
    const id = within(dialog).getByLabelText(/^ID/);
    expect(within(dialog).queryByText(/个字符/)).toBeNull();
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

  it("Naming keeps the actual Movie/TV template families and variable hints", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=namingPolicies");
    await screen.findByRole("heading", { name: "命名规则" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加命名规则" }));
    const dialog = await screen.findByRole("dialog", { name: "添加命名规则" });

    // Real template families are not collapsed into reference examples.
    for (const field of [
      "电影目录模板",
      "电影文件名模板",
      "剧集目录模板",
      "季度目录模板",
      "单集文件名模板",
      "多集文件名模板",
    ])
      expect(within(dialog).getByLabelText(field)).toBeVisible();
    expect(within(dialog).getByText("缺失字段")).toBeVisible();
    expect(within(dialog).getByText(/可用变量/)).toBeVisible();
  });

  it("Metadata keeps Provider/media type, paired language/region and the bounded request controls", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=metadataPolicies");
    await screen.findByRole("heading", { name: "元数据策略" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加元数据策略" }));
    const dialog = await screen.findByRole("dialog", {
      name: "添加元数据策略",
    });

    expect(within(dialog).getByLabelText("元数据服务")).toBeVisible();
    // The backend field for the query scope is 查询类型; the legacy free-text
    // media type control is never offered (see rules-form.test.ts), and the
    // local-test sample is not visible while the settings area is the default.
    expect(within(dialog).getByLabelText("查询类型")).toBeVisible();
    expect(within(dialog).queryByLabelText("媒体类型")).toBeNull();
    expect(within(dialog).getByLabelText("语言")).toBeVisible();
    expect(within(dialog).getByLabelText("地区")).toBeVisible();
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

  it("switching a non-empty group to ALWAYS clears hidden children before Save", async () => {
    const { calls } = stubRules({
      editProjection: {
        family: "recognitionRules",
        object: {
          id: "special",
          name: "Special rule",
          description: "",
          condition: {
            operator: "and",
            children: [
              { field: "filename", operator: "equals", value: "Movie" },
            ],
          },
          outputRecognitionType: "C",
          enabled: true,
          priority: 100,
          score: 100,
          stopOnMatch: false,
        },
        references: {
          total: 0,
          items: [],
          truncated: false,
          removalBlocked: false,
        },
        active: formAuthorityPayload.active,
        sideEffects: "none",
      },
    });
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionRules");
    await screen.findByRole("heading", { name: "识别规则" });
    const user = userEvent.setup();
    const row = screen.getByRole("row", { name: /Special rule/ });
    await user.click(within(row).getByRole("button", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog", {
      name: "编辑识别规则 · Special rule",
    });
    await user.selectOptions(
      within(dialog).getByLabelText("组合方式"),
      "always",
    );
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    const command = calls.find((call) => call.method === "PUT");
    expect(command?.body).toMatchObject({
      object: { condition: { operator: "always", children: [] } },
    });
  });

  it("Type strategy removes small titles in Overview Add, Edit and Copy", async () => {
    const source = {
      id: "type-C",
      name: "type-C",
      recognitionType: "C",
      metadataPolicy: "meta-a",
      namingPolicy: "name-a",
      classificationPolicy: "class-a",
      organizePolicy: "org-a",
      enabled: true,
      priority: 100,
    };
    const projection = {
      family: "typeBindings",
      references: {
        total: 0,
        items: [],
        truncated: false,
        removalBlocked: false,
      },
      active: formAuthorityPayload.active,
      sideEffects: "none",
    };
    stubRules({
      editProjection: { ...projection, object: source },
      copyProjection: {
        ...projection,
        object: {
          ...source,
          id: "type-C-copy",
          name: "type-C copy",
          enabled: false,
        },
        source: { id: "type-C", name: "type-C" },
      },
    });
    authStore.setToken("rules-token");
    renderApp("/rules");
    await screen.findByRole("heading", { name: "数量概况" });
    const user = userEvent.setup();

    const expectCompleteCard = (dialog: HTMLElement) => {
      expect(within(dialog).getByLabelText(/^ID/)).toBeVisible();
      expect(within(dialog).getByLabelText(/^名称/)).toBeVisible();
      for (const field of [
        "识别类型",
        "元数据策略",
        "命名规则",
        "分类规则",
        "整理策略",
        "优先级",
      ]) {
        expect(within(dialog).getByLabelText(field)).toBeVisible();
      }
      expect(
        within(dialog).getByRole("checkbox", { name: "启用" }),
      ).toBeVisible();
      for (const title of ["基本信息", "识别类型与策略引用", "状态"]) {
        expect(within(dialog).queryByText(title, { exact: true })).toBeNull();
      }
      expect(dialog.querySelector("legend")).toBeNull();
      expect(
        within(dialog).getByText(/复用下游策略不会改变识别类型/),
      ).toBeVisible();
    };

    await user.click(screen.getByRole("button", { name: "添加类型策略" }));
    const add = await screen.findByRole("dialog", { name: "添加类型策略" });
    expectCompleteCard(add);
    await user.click(within(add).getByRole("button", { name: "取消" }));

    const row = screen.getByRole("row", { name: /type-C/ });
    await user.click(within(row).getByRole("button", { name: "编辑" }));
    const edit = await screen.findByRole("dialog", {
      name: "编辑类型策略 · type-C",
    });
    expectCompleteCard(edit);
    await user.click(within(edit).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(edit).not.toBeInTheDocument());

    const copyRow = await screen.findByRole("row", { name: /type-C/ });
    await user.click(within(copyRow).getByRole("button", { name: "复制" }));
    const copy = await screen.findByRole("dialog", {
      name: "复制类型策略 · type-C",
    });
    expectCompleteCard(copy);
    await user.click(within(copy).getByRole("button", { name: "取消" }));
  });
});

describe("RulesWorkspacePage mode-scoped correctable drafts", () => {
  it("keeps one object's Edit draft out of its Copy card, and Create out of both", async () => {
    stubRules();
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("navigation", { name: "规则分类" });
    const user = userEvent.setup();
    // 甲 edits object C, replaces the name and "refreshes" without an
    // explicit discard: the input stays in its Edit-scoped draft.
    const row = await screen.findByRole("row", { name: /Special/ });
    await user.click(within(row).getByRole("button", { name: "编辑" }));
    const editDialog = await screen.findByRole("dialog", {
      name: "编辑识别类型 · Special",
    });
    const draftName = within(editDialog).getByLabelText(
      /^名称/,
    ) as HTMLInputElement;
    await user.clear(draftName);
    await user.type(draftName, "编辑候选甲");
    expect(draftName.value).toBe("编辑候选甲");
    cleanup();

    // Copy of the same object holds the backend copy candidate — its new ID,
    // its own name and the default disabled state — never the Edit draft.
    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("navigation", { name: "规则分类" });
    const copyUser = userEvent.setup();
    const copyRow = await screen.findByRole("row", { name: /Special/ });
    await copyUser.click(within(copyRow).getByRole("button", { name: "复制" }));
    const copyDialog = await screen.findByRole("dialog", {
      name: /^复制识别类型 · Special$/,
    });
    expect(within(copyDialog).getByLabelText(/^ID/)).toHaveValue("C-copy");
    expect(within(copyDialog).getByLabelText(/^名称/)).toHaveValue(
      "Special copy",
    );
    expect(
      within(copyDialog).getByRole("checkbox", { name: "启用" }),
    ).not.toBeChecked();
    // A pristine Copy closes without any discard decision and writes nothing.
    await copyUser.click(
      within(copyDialog).getByRole("button", { name: "取消" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });

    // The same object's Edit draft survived the Copy journey untouched.
    const editRowAgain = await screen.findByRole("row", { name: /Special/ });
    await copyUser.click(
      within(editRowAgain).getByRole("button", { name: "编辑" }),
    );
    const editAgain = await screen.findByRole("dialog", {
      name: "编辑识别类型 · Special",
    });
    expect(within(editAgain).getByLabelText(/^名称/)).toHaveValue("编辑候选甲");
    // Explicit discard closes only this Edit draft.
    await copyUser.click(
      within(editAgain).getByRole("button", { name: "取消" }),
    );
    const editDiscard = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    await copyUser.click(
      within(editDiscard).getByRole("button", { name: "放弃并关闭" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });

    // Create is its own mode: its input survives its own refresh. While that
    // Create draft exists, the Edit card still reads the pristine object —
    // one card never restores another mode's input.
    await copyUser.click(screen.getByRole("button", { name: "添加识别类型" }));
    const createDialog = await screen.findByRole("dialog", {
      name: "添加识别类型",
    });
    await copyUser.type(
      within(createDialog).getByLabelText(/^ID/),
      "keep-create",
    );
    cleanup();

    authStore.setToken("rules-token");
    renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("navigation", { name: "规则分类" });
    const reopen = userEvent.setup();
    const editRowWhileCreateDrafted = await screen.findByRole("row", {
      name: /Special/,
    });
    await reopen.click(
      within(editRowWhileCreateDrafted).getByRole("button", { name: "编辑" }),
    );
    const reopenedEdit = await screen.findByRole("dialog", {
      name: "编辑识别类型 · Special",
    });
    expect(within(reopenedEdit).getByLabelText(/^名称/)).toHaveValue("Special");
    await reopen.click(
      within(reopenedEdit).getByRole("button", { name: "取消" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });

    await reopen.click(screen.getByRole("button", { name: "添加识别类型" }));
    const reopenedCreate = await screen.findByRole("dialog", {
      name: "添加识别类型",
    });
    expect(within(reopenedCreate).getByLabelText(/^ID/)).toHaveValue(
      "keep-create",
    );
    // The restored Create input demands the same explicit discard before it
    // is forgotten; cancelling alone never drops it.
    await reopen.click(
      within(reopenedCreate).getByRole("button", { name: "取消" }),
    );
    const restoredDiscard = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    await reopen.click(
      within(restoredDiscard).getByRole("button", { name: "放弃并关闭" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
  });

  it("Continuing a blocked browser Back cancels the leave and keeps the exact card address", async () => {
    stubRules();
    authStore.setToken("rules-token");
    const { router } = renderApp("/rules?section=recognitionTypes");
    await screen.findByRole("navigation", { name: "规则分类" });
    const user = userEvent.setup();
    const row = await screen.findByRole("row", { name: /Special/ });
    await user.click(within(row).getByRole("button", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog", {
      name: "编辑识别类型 · Special",
    });
    const name = within(dialog).getByLabelText(/^名称/) as HTMLInputElement;
    await user.type(name, " + Back");
    expect(name.value).toBe("Special + Back");

    // Leaving the open card is held by the same resolver a browser Back
    // drives in a real history (the native browser journey lives in
    // web/tests/e2e/rules-identity.spec.ts): the address is not
    // committed while the choice is open.
    void router.navigate({
      to: "/rules",
      search: { section: "recognitionTypes" },
    });
    const backPrompt = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    expect(router.state.location.pathname).toBe(
      "/rules/edit/recognitionTypes/C",
    );

    // 继续编辑 cancels the held navigation itself: the prompt withdraws, the
    // card, the address, the read pairing and the input all stay put.
    await user.click(
      within(backPrompt).getByRole("button", { name: "继续编辑" }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(
      screen.getByRole("dialog", { name: "编辑识别类型 · Special" }),
    ).toBeVisible();
    expect(
      (within(dialog).getByLabelText(/^名称/) as HTMLInputElement).value,
    ).toBe("Special + Back");
    expect(router.state.location.pathname).toBe(
      "/rules/edit/recognitionTypes/C",
    );

    // The blocker stays armed: the next leave reaches the same choice again…
    void router.navigate({
      to: "/rules",
      search: { section: "recognitionTypes" },
    });
    const leavePrompt = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    // A second attempted leave while this confirmation is already open is
    // dropped at the form address; it must not replace the first destination.
    void router.navigate({ to: "/storage" });
    await new Promise((resolve) => window.setTimeout(resolve, 20));
    expect(router.state.location.pathname).toBe(
      "/rules/edit/recognitionTypes/C",
    );
    expect(
      within(
        screen.getByRole("alertdialog", { name: "放弃未保存的修改？" }),
      ).getByRole("button", { name: "放弃并离开" }),
    ).toBeVisible();
    // …and only an explicit discard honours the first leave, returning to the
    // originating family list rather than the later attempt.
    await user.click(
      within(leavePrompt).getByRole("button", { name: "放弃并离开" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    await waitFor(() => expect(router.state.location.pathname).toBe("/rules"));
    expect(router.state.location.search).toEqual({
      section: "recognitionTypes",
    });
  });
});
