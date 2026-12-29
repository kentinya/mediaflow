import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";
import { renderApp } from "../../../tests/utils";
import { rulesPayload } from "../../entities/rules/rules-workspace.test";
import { formAuthorityPayload } from "./rules-form-fixtures";

afterEach(() => {
  cleanup();
  authStore.clearToken();
  vi.unstubAllGlobals();
  // Correctable drafts are per (family, object) and survive a remount by design,
  // so each case starts from a clean draft state.
});

const REVISED_POLICY = {
  id: "class-a",
  name: "Movie classification",
  description: "revised destination",
  enabled: true,
  priority: 0,
  rules: [
    {
      id: "action-movie",
      name: "Action movie",
      priority: 100,
      enabled: true,
      confidence: 100,
      description: "",
      conditions: { mediaType: ["movie"], genres: ["Action"] },
      result: {
        path: ["电影", "华语"],
      },
    },
  ],
};

function editPayload(object: unknown) {
  return {
    family: "classificationPolicies",
    object,
    references: {
      total: 0,
      items: [],
      truncated: false,
      removalBlocked: false,
    },
    active: {
      revisionId: "11111111-1111-4111-8111-111111111111",
      version: 1,
      digest: "0".repeat(64),
    },
    sideEffects: "none",
  };
}

function stubFetch(object: unknown, saves: Record<string, unknown>[]): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/auth/principal"))
        return new Response(
          JSON.stringify({ principal_id: "rules-principal-a" }),
        );
      if (url.split("?")[0].endsWith("/inventory"))
        return new Response(JSON.stringify(rulesPayload));
      if (url.endsWith("/form-authority"))
        return new Response(JSON.stringify(formAuthorityPayload));
      if (
        url.includes("/objects/classificationPolicies/") &&
        init?.method !== "PUT"
      )
        return new Response(JSON.stringify(editPayload(object)));
      if (url.includes("/objects/") && init?.method === "PUT") {
        saves.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            status: "active",
            revisionId: "22222222-2222-4222-8222-222222222222",
            version: 2,
            digest: "c".repeat(64),
            active: {
              revisionId: "22222222-2222-4222-8222-222222222222",
              version: 2,
              digest: "c".repeat(64),
            },
            message: "published",
            nextAction: "none",
          }),
        );
      }
      return new Response(JSON.stringify({ error: { code: "not_found" } }), {
        status: 404,
      });
    }),
  );
}

describe("classification destination authoring", () => {
  it("publishes a safe relative path including boundary whitespace", async () => {
    const saves: Record<string, unknown>[] = [];
    stubFetch(REVISED_POLICY, saves);
    authStore.setToken("rules-token");
    renderApp("/rules/edit/classificationPolicies/class-a");
    await screen.findByRole("dialog", {
      name: "编辑分类规则 · Movie classification",
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "编辑规则 1" }));
    expect(screen.queryByLabelText("目标媒体库")).toBeNull();
    const path = screen.getByLabelText("相对路径");
    expect(path).toHaveValue("电影/华语");
    await user.clear(path);
    await user.type(path, "电影/华语 ");
    await user.click(screen.getByRole("button", { name: "应用" }));
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saves.length).toBe(1));
    const submitted = saves[0]?.object as { rules: { result: unknown }[] };
    expect(submitted.rules[0]?.result).toEqual({ path: "电影/华语 " });
  });

  it("edits a template candidate inside the smaller card and applies or cancels inline changes", async () => {
    const saves: Record<string, unknown>[] = [];
    stubFetch(REVISED_POLICY, saves);
    authStore.setToken("rules-token");
    renderApp("/rules/edit/classificationPolicies/class-a");
    await screen.findByRole("dialog", {
      name: "编辑分类规则 · Movie classification",
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加规则" }));
    const subdialog = await screen.findByRole("dialog", { name: "添加规则" });
    await user.click(within(subdialog).getByText("使用现有模板"));
    const template = within(subdialog).getByRole("button", { name: "国漫" });
    expect(template).toHaveTextContent("相对目录：国漫");
    await user.click(template);
    expect(
      within(subdialog).getByRole("checkbox", { name: "启用此规则" }),
    ).toBeChecked();

    // The candidate card is a real editable rule, not only a template picker.
    expect(within(subdialog).getByLabelText("名称")).toHaveValue("国漫");
    expect(within(subdialog).getByLabelText("优先级")).toHaveValue(120);
    expect(
      Array.from(
        subdialog.querySelectorAll(
          ".mf-rules-chip-grid > .mf-rules-chip-field",
        ),
      ).map((field) => field.getAttribute("data-tone")),
    ).toEqual(["media", "genre", "country", "language", "keyword"]);
    expect(
      subdialog.querySelectorAll("input, select, textarea").length,
    ).toBeGreaterThanOrEqual(15);
    // Documentary prefills both media options; each selected option keeps its
    // own value identity so the two cannot collapse into one colour.
    await user.click(within(subdialog).getByRole("button", { name: "纪录片" }));
    await user.click(within(subdialog).getByText("附加条件"));
    const movie = within(subdialog)
      .getByRole("checkbox", { name: /电影/ })
      .closest("label") as HTMLElement;
    const tv = within(subdialog)
      .getByRole("checkbox", { name: /剧集/ })
      .closest("label") as HTMLElement;
    expect(movie).toHaveAttribute("data-value", "movie");
    expect(tv).toHaveAttribute("data-value", "tv");
    expect(movie).toHaveAttribute("data-selected", "true");
    expect(tv).toHaveAttribute("data-selected", "true");
    await user.click(
      within(subdialog).getByRole("button", { name: /动画电影/ }),
    );
    const name = within(subdialog).getByLabelText("名称");
    await user.clear(name);
    await user.type(name, "自定义动画电影");
    await user.click(within(subdialog).getByRole("button", { name: "添加" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加规则" })).toBeNull(),
    );
    expect(screen.getByRole("row", { name: /自定义动画电影/ })).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(
      "已添加「自定义动画电影」到草稿",
    );
    expect(saves).toHaveLength(0);

    // Inline cancel restores the outer draft value; apply keeps the edit.
    await user.click(screen.getByRole("button", { name: "编辑规则 2" }));
    const inlineName = within(
      screen.getByRole("group", { name: /规则编辑/ }),
    ).getByLabelText("名称");
    await user.clear(inlineName);
    await user.type(inlineName, "不应保留");
    await user.click(
      within(screen.getByRole("group", { name: "规则编辑 2" })).getByRole(
        "button",
        { name: "取消" },
      ),
    );
    expect(screen.queryByText("不应保留")).toBeNull();
    expect(screen.getByText("自定义动画电影")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "编辑规则 2" }));
    const appliedName = within(
      screen.getByRole("group", { name: /规则编辑/ }),
    ).getByLabelText("名称");
    await user.clear(appliedName);
    await user.type(appliedName, "已应用动画电影");
    await user.click(screen.getByRole("button", { name: "应用" }));
    expect(screen.getByText("已应用动画电影")).toBeVisible();
    expect(saves).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]?.object).toMatchObject({
      rules: [
        { id: "action-movie" },
        { name: "已应用动画电影", result: { path: ["动画电影"] } },
      ],
    });
  });

  it("asks before discarding an edited add-rule candidate and keeps it on continue editing", async () => {
    const saves: Record<string, unknown>[] = [];
    stubFetch(REVISED_POLICY, saves);
    authStore.setToken("rules-token");
    renderApp("/rules/edit/classificationPolicies/class-a");
    await screen.findByRole("dialog", {
      name: "编辑分类规则 · Movie classification",
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加规则" }));
    const subdialog = await screen.findByRole("dialog", { name: "添加规则" });
    await user.click(within(subdialog).getByText("使用现有模板"));
    await user.click(within(subdialog).getByRole("button", { name: "国漫" }));
    const name = within(subdialog).getByLabelText("名称");
    await user.clear(name);
    await user.type(name, "尚未添加的国漫");
    await user.click(within(subdialog).getByRole("button", { name: "取消" }));
    expect(within(subdialog).getByText("这条规则尚未添加。")).toBeVisible();
    await user.click(
      within(subdialog).getByRole("button", { name: "继续编辑" }),
    );
    expect(within(subdialog).getByLabelText("名称")).toHaveValue(
      "尚未添加的国漫",
    );
    await user.click(within(subdialog).getByRole("button", { name: "取消" }));
    await user.click(
      within(subdialog).getByRole("button", { name: "放弃并关闭" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加规则" })).toBeNull(),
    );
    // Nothing was added to the outer draft and no save traveled.
    expect(screen.queryByText("尚未添加的国漫")).toBeNull();
    expect(saves).toHaveLength(0);
  });
});
