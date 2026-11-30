/**
 * Classification destination authoring and explicit legacy conversion.
 *
 * These tests bind the Web form to the revised contract: the destination is the
 * selected MediaLibrary plus one safe relative `path`, the library display name
 * is never copied into a path segment, and a stored legacy prefix is only ever
 * removed by a deliberate operator action.  All destination strings are backend
 * values rendered verbatim; the browser never calculates an authoritative path.
 */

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
import { rulesPayload } from "../../entities/rules/rules-workspace.test";
import { formAuthorityPayload } from "./rules-form-fixtures";
import { __resetRuleDraftsForTests } from "./rules-workspace-labels";

afterEach(() => {
  cleanup();
  authStore.clearToken();
  vi.unstubAllGlobals();
  // Correctable drafts are per (family, object) and survive a remount by design,
  // so each case starts from a clean draft state.
  __resetRuleDraftsForTests();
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
        mediaLibraryId: "movies",
        path: ["电影", "华语"],
        destinationContract: "media_library_path",
      },
    },
  ],
};

const LEGACY_POLICY = {
  ...REVISED_POLICY,
  rules: [
    {
      ...REVISED_POLICY.rules[0],
      result: {
        mediaLibraryId: "movies",
        library: "Movies",
        path: ["电影", "华语"],
        destinationContract: "legacy_library_prefix",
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
      if (url.endsWith("/inventory"))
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

function directoryEntry(name: string, path: string): Record<string, unknown> {
  return {
    name,
    path,
    type: "directory",
    size: 0,
    modifiedAt: "2026-01-01T00:00:00+00:00",
    isDirectory: true,
    isSymlink: false,
    traversable: true,
    selectable: true,
  };
}

function filesPayload(
  path: string,
  entries: readonly Record<string, unknown>[],
): Record<string, unknown> {
  const segments = path === "" ? [] : path.split("/");
  return {
    revisionId: "rev-1",
    configuration: {
      authority: "MANAGED",
      revisionId: "rev-1",
      version: 1,
      digest: "d".repeat(64),
    },
    mediaLibrary: {
      id: "movies",
      name: "Movies",
      enabled: true,
      rootPath: "Media",
      storage: {
        id: "local-1",
        name: "Local media",
        type: "local",
        readOnly: false,
      },
    },
    storageId: "local-1",
    storageName: "Local media",
    storageType: "local",
    path,
    breadcrumbs: [
      { name: "库根", path: "", isRoot: true },
      ...segments.map((segment, index) => ({
        name: segment,
        path: segments.slice(0, index + 1).join("/"),
        isRoot: false,
      })),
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

describe("classification destination authoring", () => {
  it("authors the revised contract without a library name or category output", async () => {
    const saves: Record<string, unknown>[] = [];
    stubFetch(REVISED_POLICY, saves);
    authStore.setToken("rules-token");
    renderApp("/rules/edit/classificationPolicies/class-a");
    await screen.findByRole("dialog", {
      name: "编辑分类规则 · Movie classification",
    });

    // The default state is the compact internal-rule inventory: the rule's own
    // priority, ID/name, condition summary and selected destination, with no
    // editor open until the explicit inner action. The outer settings card no
    // longer repeats the list title above the table.
    expect(screen.queryByText("分类规则列表")).toBeNull();
    expect(
      screen.getByRole("columnheader", { name: "目标位置" }),
    ).toBeVisible();
    expect(screen.queryByLabelText("目标媒体库")).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "编辑规则 1" }));

    // The explicit inner edit exposes the destination selector and one safe path only.
    expect(screen.getByLabelText("目标媒体库")).toBeVisible();
    expect(screen.getByLabelText("相对路径")).toBeVisible();
    expect(screen.queryByLabelText("分类")).toBeNull();
    expect(screen.queryByLabelText("子分类")).toBeNull();

    // The selected root and the composed target are stated from backend values.
    expect(screen.getByTestId("destination-contract")).toHaveTextContent(
      "/Media",
    );
    expect(screen.getByTestId("destination-contract")).toHaveTextContent(
      "电影/华语",
    );

    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saves.length).toBe(1));
    const submitted = saves[0]?.object as Record<string, unknown>;
    const rules = submitted.rules as Record<string, unknown>[];
    const result = rules[0]?.result as Record<string, unknown>;
    expect(result.mediaLibraryId).toBe("movies");
    expect(result.path).toEqual(["电影", "华语"]);
    // No library display name is submitted for revised authoring.
    expect(result.library).toBeUndefined();
  });

  it("keeps the complete historical destination path without a migration action", async () => {
    const saves: Record<string, unknown>[] = [];
    stubFetch(LEGACY_POLICY, saves);
    authStore.setToken("rules-token");
    renderApp("/rules/edit/classificationPolicies/class-a");
    await screen.findByRole("dialog", {
      name: "编辑分类规则 · Movie classification",
    });

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "编辑规则 1" }));
    // The retired prefix notice and its dedicated conversion button no longer
    // exist; the ordinary destination editor is the only path.
    expect(screen.queryByRole("status")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /移除.*旧版目标前缀/ }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saves.length).toBe(1));
    const submitted = saves[0]?.object as Record<string, unknown>;
    const rules = submitted.rules as Record<string, unknown>[];
    const result = rules[0]?.result as Record<string, unknown>;
    // The historical prefix is folded into the complete current path, so the
    // published target is unchanged and the retired key is gone.
    expect(result.library).toBeUndefined();
    expect(result.path).toEqual(["Movies", "电影", "华语"]);
  });

  it("browses existing directories read-only, isolates library switches and rejects unsafe paths", async () => {
    const calls: { method: string; url: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        calls.push({ method, url });
        if (url.endsWith("/auth/principal"))
          return new Response(
            JSON.stringify({ principal_id: "rules-principal-a" }),
          );
        if (url.endsWith("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload));
        if (url.includes("/api/media-libraries/movies/files")) {
          const path =
            new URL(url, "http://localhost").searchParams.get("path") ?? "";
          return new Response(
            JSON.stringify(
              filesPayload(
                path,
                path === ""
                  ? [directoryEntry("电影", "电影")]
                  : path === "电影"
                    ? [directoryEntry("华语", "电影/华语")]
                    : [],
              ),
            ),
          );
        }
        if (url.includes("/api/media-libraries/tv/files")) {
          return new Response(
            JSON.stringify({
              error: {
                code: "storage_browser_not_found",
                message: "directory not found",
                details: { category: "not_found" },
              },
            }),
            { status: 404 },
          );
        }
        if (
          url.includes("/objects/classificationPolicies/") &&
          method !== "PUT"
        )
          return new Response(JSON.stringify(editPayload(REVISED_POLICY)));
        if (url.includes("/objects/") && method === "PUT") {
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
    authStore.setToken("rules-token");
    renderApp("/rules/edit/classificationPolicies/class-a");
    await screen.findByRole("dialog", {
      name: "编辑分类规则 · Movie classification",
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "编辑规则 1" }));

    await user.click(screen.getByRole("button", { name: "浏览目录" }));
    // Root listing only offers real directories.
    const picker = await screen.findByRole("dialog", {
      name: "选择相对目录",
    });
    expect(within(picker).getByRole("button", { name: "电影" })).toBeVisible();
    await user.click(within(picker).getByRole("button", { name: "电影" }));
    await screen.findByRole("button", { name: "华语" });
    await user.click(screen.getByRole("button", { name: "华语" }));
    await screen.findByRole("button", { name: "选择当前目录" });
    await user.click(screen.getByRole("button", { name: "选择当前目录" }));
    expect(screen.getByLabelText("相对路径")).toHaveValue("电影/华语");
    // Choosing a directory is a read-only draft change: no media operation or
    // configuration save traveled.
    expect(calls.every((call) => call.method === "GET")).toBe(true);

    // The library root is a browse starting point, never a final target: it
    // offers no confirm control, and cancel keeps the previous target.
    await user.click(screen.getByRole("button", { name: "浏览目录" }));
    const rooted = await screen.findByRole("dialog", { name: "选择相对目录" });
    await user.click(
      within(rooted).getAllByRole("button", { name: "库根" })[0]!,
    );
    expect(await within(rooted).findByText(/库根只是浏览起点/)).toBeVisible();
    expect(
      within(rooted).queryByRole("button", { name: "选择库根" }),
    ).toBeNull();
    await user.click(within(rooted).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog", { name: "选择相对目录" })).toBeNull();
    expect(screen.getByLabelText("相对路径")).toHaveValue("电影/华语");

    // A library switch closes the old listing and revalidates the kept path in
    // the new library; the failure is stated without silently changing input.
    await user.selectOptions(screen.getByLabelText("目标媒体库"), "tv");
    expect(
      await screen.findByText(/当前相对路径在新选择的媒体库中不可用/),
    ).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "选择相对目录" })).toBeNull();

    // An out-of-root manual path is refused by the ordinary field validation
    // and never reaches a mutating request.
    const path = screen.getByLabelText("相对路径");
    fireEvent.change(path, { target: { value: "../escape" } });
    await user.click(screen.getByRole("button", { name: "应用" }));
    const mutatingBefore = calls.filter((call) => call.method !== "GET").length;
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(
      (
        await screen.findAllByText(
          /相对路径只能由 1 到 32 个安全的非空名称段组成/,
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(calls.filter((call) => call.method !== "GET").length).toBe(
      mutatingBefore,
    );
  });

  it("keeps the directory card topmost and confirms a manual safe path", async () => {
    const calls: { method: string; url: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        calls.push({ method, url });
        if (url.endsWith("/auth/principal"))
          return new Response(
            JSON.stringify({ principal_id: "rules-principal-a" }),
          );
        if (url.endsWith("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload));
        if (url.includes("/api/media-libraries/movies/files")) {
          const path =
            new URL(url, "http://localhost").searchParams.get("path") ?? "";
          return new Response(JSON.stringify(filesPayload(path, [])));
        }
        if (
          url.includes("/objects/classificationPolicies/") &&
          method !== "PUT"
        )
          return new Response(JSON.stringify(editPayload(REVISED_POLICY)));
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
        });
      }),
    );
    authStore.setToken("rules-token");
    renderApp("/rules/edit/classificationPolicies/class-a");
    await screen.findByRole("dialog", {
      name: "编辑分类规则 · Movie classification",
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "添加规则" }));
    const child = await screen.findByRole("dialog", { name: "添加规则" });
    const browse = within(child).getByRole("button", { name: "浏览目录" });

    await user.click(browse);
    let picker = await screen.findByRole("dialog", {
      name: "选择相对目录",
    });
    // Escape from the topmost directory card closes only that card. The
    // narrower add card keeps its draft and no discard decision is requested.
    const root = within(picker).getByRole("button", { name: "库根" });
    root.focus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "选择相对目录" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "添加规则" })).toBeVisible();
    expect(screen.queryByText(/放弃会丢失这些输入/)).toBeNull();
    expect(browse).toHaveFocus();
    expect(within(child).getByLabelText("相对路径")).toHaveValue("未分类");

    // A typed, not-yet-created relative directory replaces the draft only
    // after the explicit confirmation inside this card.
    await user.click(browse);
    picker = await screen.findByRole("dialog", { name: "选择相对目录" });
    const manual = within(picker).getByLabelText("要使用的相对目录");
    expect(manual).toHaveValue("未分类");
    await user.clear(manual);
    await user.type(manual, "电影/新发布");
    await user.click(within(picker).getByRole("button", { name: "确定目录" }));
    expect(screen.queryByRole("dialog", { name: "选择相对目录" })).toBeNull();
    expect(within(child).getByLabelText("相对路径")).toHaveValue("电影/新发布");
    expect(browse).toHaveFocus();

    // An unsafe manual value stays in the card with a corrective message and
    // never reaches the outer draft.
    await user.click(browse);
    picker = await screen.findByRole("dialog", { name: "选择相对目录" });
    const unsafe = within(picker).getByLabelText("要使用的相对目录");
    await user.clear(unsafe);
    await user.type(unsafe, "../escape");
    await user.click(within(picker).getByRole("button", { name: "确定目录" }));
    expect(
      await within(picker).findByText(/请填写安全的库内相对目录/),
    ).toBeVisible();
    expect(screen.getByRole("dialog", { name: "选择相对目录" })).toBeVisible();
    expect(within(child).getByLabelText("相对路径")).toHaveValue("电影/新发布");

    // Cancel returns to the add card with the prior target, and browsing,
    // confirming and cancelling issue only read requests.
    await user.click(within(picker).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog", { name: "选择相对目录" })).toBeNull();
    expect(within(child).getByLabelText("相对路径")).toHaveValue("电影/新发布");
    expect(browse).toHaveFocus();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("recovers a missing template path by browsing from the library root without changing the draft", async () => {
    const missingTemplate = {
      ...REVISED_POLICY,
      rules: [
        {
          ...REVISED_POLICY.rules[0],
          result: { mediaLibraryId: "movies", path: ["动画电影"] },
        },
      ],
    };
    const calls: { method: string; url: string }[] = [];
    const saves: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        calls.push({ method, url });
        if (url.endsWith("/auth/principal"))
          return new Response(
            JSON.stringify({ principal_id: "rules-principal-a" }),
          );
        if (url.endsWith("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload));
        if (url.includes("/api/media-libraries/movies/files")) {
          const path =
            new URL(url, "http://localhost").searchParams.get("path") ?? "";
          if (path === "动画电影")
            return new Response(
              JSON.stringify({
                error: {
                  code: "storage_browser_not_found",
                  details: { category: "not_found" },
                },
              }),
              { status: 404 },
            );
          return new Response(
            JSON.stringify(
              filesPayload(
                path,
                path === ""
                  ? [directoryEntry("Live", "Live")]
                  : path === "Live"
                    ? [
                        directoryEntry(
                          "Gamma-Directory",
                          "Live/Gamma-Directory",
                        ),
                      ]
                    : [],
              ),
            ),
          );
        }
        if (
          url.includes("/objects/classificationPolicies/") &&
          method !== "PUT"
        )
          return new Response(JSON.stringify(editPayload(missingTemplate)));
        if (url.includes("/objects/") && method === "PUT") {
          saves.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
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
    authStore.setToken("rules-token");
    renderApp("/rules/edit/classificationPolicies/class-a");
    await screen.findByRole("dialog", {
      name: "编辑分类规则 · Movie classification",
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "编辑规则 1" }));
    const path = screen.getByLabelText("相对路径");
    expect(path).toHaveValue("动画电影");

    await user.click(screen.getByRole("button", { name: "浏览目录" }));
    const picker = await screen.findByRole("dialog", {
      name: "选择相对目录",
    });
    expect(await within(picker).findByText(/目录不存在/)).toBeVisible();
    expect(path).toHaveValue("动画电影");
    // A missing prefilled template path can continue from the real root; the
    // unconfirmed draft is kept until an actual subdirectory is chosen.
    await user.click(
      within(picker).getByRole("button", { name: "从库根开始浏览" }),
    );
    expect(
      await within(picker).findByRole("button", { name: "Live" }),
    ).toBeVisible();
    await user.click(within(picker).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog", { name: "选择相对目录" })).toBeNull();
    expect(path).toHaveValue("动画电影");
    expect(calls.every((call) => call.method === "GET")).toBe(true);

    await user.click(screen.getByRole("button", { name: "浏览目录" }));
    const reopened = await screen.findByRole("dialog", {
      name: "选择相对目录",
    });
    await user.click(
      within(reopened).getByRole("button", { name: "从库根开始浏览" }),
    );
    await user.click(
      await within(reopened).findByRole("button", { name: "Live" }),
    );
    await user.click(
      within(reopened).getByRole("button", { name: "选择当前目录" }),
    );
    expect(screen.getByLabelText("相对路径")).toHaveValue("Live");
    expect(screen.getByTestId("destination-contract")).toHaveTextContent(
      "Live",
    );

    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    const submitted = saves[0]?.object as Record<string, unknown>;
    const rules = submitted.rules as Record<string, unknown>[];
    const result = rules[0]?.result as Record<string, unknown>;
    expect(result.path).toEqual(["Live"]);
  });

  it("confirms the exact API directory path when boundary-whitespace siblings coexist", async () => {
    const paddedPolicy = {
      ...REVISED_POLICY,
      rules: [
        {
          ...REVISED_POLICY.rules[0],
          result: { mediaLibraryId: "movies", path: [] },
        },
      ],
    };
    const saves: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.endsWith("/auth/principal"))
          return new Response(
            JSON.stringify({ principal_id: "rules-principal-a" }),
          );
        if (url.endsWith("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload));
        if (url.includes("/api/media-libraries/movies/files")) {
          const path =
            new URL(url, "http://localhost").searchParams.get("path") ?? "";
          return new Response(
            JSON.stringify(
              filesPayload(
                path,
                path === ""
                  ? [
                      directoryEntry("B padded folder", "B padded folder"),
                      directoryEntry("B padded folder ", "B padded folder "),
                    ]
                  : [],
              ),
            ),
          );
        }
        if (
          url.includes("/objects/classificationPolicies/") &&
          method !== "PUT"
        )
          return new Response(JSON.stringify(editPayload(paddedPolicy)));
        if (url.includes("/objects/") && method === "PUT") {
          saves.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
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
    authStore.setToken("rules-token");
    renderApp("/rules/edit/classificationPolicies/class-a");
    await screen.findByRole("dialog", {
      name: "编辑分类规则 · Movie classification",
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "编辑规则 1" }));
    await user.click(screen.getByRole("button", { name: "浏览目录" }));
    const picker = await screen.findByRole("dialog", {
      name: "选择相对目录",
    });
    const plain = picker.querySelector<HTMLButtonElement>(
      '[data-directory-path="B padded folder"]',
    );
    const padded = picker.querySelector<HTMLButtonElement>(
      '[data-directory-path="B padded folder "]',
    );
    expect(plain).not.toBeNull();
    expect(padded).not.toBeNull();
    expect(plain?.textContent).toBe("B padded folder");
    // The trailing space is visible in the row itself, not only in a tooltip.
    expect(padded?.textContent).toContain("B padded folder␣");
    expect(padded?.textContent).toContain("首尾空格，按原值选择");
    await user.click(padded as HTMLButtonElement);
    await user.click(
      within(picker).getByRole("button", { name: "选择当前目录" }),
    );
    // Confirming preserves the exact API path, including its trailing space.
    expect(screen.getByLabelText("相对路径")).toHaveValue("B padded folder ");
    expect(screen.getByTestId("destination-contract")).toHaveTextContent(
      "B padded folder ",
    );
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    const submitted = saves[0]?.object as Record<string, unknown>;
    const rules = submitted.rules as Record<string, unknown>[];
    const result = rules[0]?.result as Record<string, unknown>;
    expect(result.path).toEqual(["B padded folder "]);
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
    await user.click(within(subdialog).getByRole("button", { name: "国漫" }));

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
    await user.click(within(subdialog).getByRole("button", { name: "国漫" }));
    const name = within(subdialog).getByLabelText("名称");
    await user.clear(name);
    await user.type(name, "尚未添加的国漫");
    await user.click(within(subdialog).getByRole("button", { name: "取消" }));
    expect(
      within(subdialog).getByText(/有尚未添加到外层草稿的规则修改/),
    ).toBeVisible();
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

  it("preserves the historical destination on an unrelated edit", async () => {
    const saves: Record<string, unknown>[] = [];
    stubFetch(LEGACY_POLICY, saves);
    authStore.setToken("rules-token");
    renderApp("/rules/edit/classificationPolicies/class-a");
    await screen.findByRole("dialog", {
      name: "编辑分类规则 · Movie classification",
    });

    const user = userEvent.setup();
    const description = screen.getByLabelText("说明");
    await user.clear(description);
    await user.type(description, "cosmetic only");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saves.length).toBe(1));
    const submitted = saves[0]?.object as Record<string, unknown>;
    const rules = submitted.rules as Record<string, unknown>[];
    const result = rules[0]?.result as Record<string, unknown>;
    expect(result.library).toBeUndefined();
    expect(result.path).toEqual(["Movies", "电影", "华语"]);
  });
});
