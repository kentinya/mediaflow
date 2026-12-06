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
import {
  editProjectionPayload,
  formAuthorityPayload,
} from "./rules-form-fixtures";

afterEach(() => {
  cleanup();
  authStore.clearToken();
  vi.unstubAllGlobals();
});

function analysisPayload(
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    family: "classificationPolicies",
    objectId: "A",
    outcome: "matched",
    conclusion: "匹配分类规则",
    applicability: "applicable",
    runtimeEligibility: "separate",
    readiness: null,
    result: {
      matchedRuleId: "movie",
      relativePath: "Movies/Chinese",
      status: "classified",
    },
    message: null,
    nextAction: null,
    failureCategory: null,
    revisionId: "candidate-revision-1234",
    revisionVersion: 2,
    revisionDigest: "b".repeat(64),
    testedAt: "2026-01-01T00:00:00+00:00",
    stale: false,
    localOnly: true,
    candidateState: "check_only",
    providerCalls: 0,
    storageReads: 0,
    identityStatus: null,
    syntheticIdentity: false,
    blockers: [],
    executionAuthorityGranted: null,
    ...overrides,
  };
}

function policyProjection(url: string) {
  const [family, id] = url.split("/objects/")[1]?.split("/") ?? [];
  const policy = formAuthorityPayload.families.find(
    (item) => item.family === family,
  );
  return {
    ...editProjectionPayload,
    family,
    object: { ...policy?.defaults, id, name: "Test policy" },
  };
}

function stubRulesRoutes(
  onAnalysis: (body: Record<string, unknown>, url: string) => Response,
) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/auth/principal"))
      return new Response(JSON.stringify({ principal_id: "rules-test" }));
    if (url.endsWith("/form-authority"))
      return new Response(JSON.stringify(formAuthorityPayload));
    if (url.includes("/objects/"))
      return new Response(JSON.stringify(policyProjection(url)));
    if (url.includes("/analysis/"))
      return onAnalysis(
        JSON.parse(String(init?.body)) as Record<string, unknown>,
        url,
      );
    if (url.endsWith("/complete-flow"))
      return onAnalysis(
        JSON.parse(String(init?.body)) as Record<string, unknown>,
        url,
      );
    if (url.includes("/inventory"))
      return new Response(JSON.stringify(rulesPayload));
    return new Response(JSON.stringify({ error: { code: "not_found" } }), {
      status: 404,
    });
  });
}

describe("Rules object-scoped local test", () => {
  it("previews the relative path from the current classification card", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes((body) => {
        bodies.push(body);
        return new Response(JSON.stringify(analysisPayload()));
      }),
    );
    authStore.setToken("rules-token");
    renderApp("/rules?section=classificationPolicies");
    await userEvent.click(
      await screen.findByRole("button", { name: "添加分类规则" }),
    );
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    expect(bodies).toHaveLength(0);
    await userEvent.click(
      screen.getByRole("button", { name: "测试该分类规则" }),
    );
    const result = await screen.findByRole("heading", { name: "本地测试结果" });
    const article = result.closest("article")!;
    expect(within(article).getByText(/相对路径 Movies\/Chinese/)).toBeVisible();
    expect(within(article).queryByText("MediaLibrary")).toBeNull();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      candidate: { family: "classificationPolicies", objectId: null },
      liveMetadata: false,
    });
  });

  it("offers no live Provider option for families that cannot use one", async () => {
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes(() => new Response(JSON.stringify(analysisPayload()))),
    );
    authStore.setToken("rules-token");
    renderApp("/rules?section=classificationPolicies");
    await userEvent.click(
      await screen.findByRole("button", { name: "添加分类规则" }),
    );
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    await screen.findByRole("heading", { name: "分类预览" });
    expect(screen.queryByLabelText("允许实时元数据测试")).toBeNull();
  });

  it("offers two independent Metadata diagnostics without an automatic Provider call", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes((body) => {
        bodies.push(body);
        return new Response(
          JSON.stringify(
            analysisPayload({
              family: "metadataPolicies",
              objectId: "C",
              outcome: "valid",
              conclusion:
                body.diagnostic === "connectivity"
                  ? "连通性测试通过"
                  : "查询找到并确认了媒体身份",
              result: {
                mode: body.diagnostic,
                diagnostic: body.diagnostic,
                verified: true,
                status: "matched",
                identity: {
                  title: "The Matrix",
                  year: 1999,
                  mediaType: "movie",
                },
                candidates: [
                  {
                    title: "The Matrix",
                    year: 1999,
                    score: 100,
                  },
                ],
              },
            }),
          ),
        );
      }),
    );
    authStore.setToken("rules-token");
    renderApp("/rules/edit/metadataPolicies/C");
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    await screen.findByRole("heading", { name: "元数据诊断" });
    // Opening the card and switching to this area performs no Provider call.
    expect(bodies).toHaveLength(0);
    expect(screen.queryByLabelText("允许实时元数据测试")).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "测试连通性" }));
    await screen.findByText(/连通性测试通过/);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      diagnostic: "connectivity",
      sample: null,
      liveMetadata: false,
    });
    // The query diagnostic is a separate explicit action with its own inputs
    // and its own result; it never reuses the connectivity result.
    fireEvent.change(screen.getByLabelText("媒体名称"), {
      target: { value: "The Matrix" },
    });
    fireEvent.change(screen.getByLabelText("年份（可选）"), {
      target: { value: "1999" },
    });
    await user.click(screen.getByRole("button", { name: "查询指定媒体" }));
    await screen.findByText(/已找到并确认/);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({
      diagnostic: "query",
      sample: { title: "The Matrix", year: 1999 },
      liveMetadata: false,
    });
  });

  it("binds a metadata query result to the submitted title/year and marks an edited sample stale", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes((body) => {
        bodies.push(body);
        return new Response(
          JSON.stringify(
            analysisPayload({
              family: "metadataPolicies",
              objectId: "C",
              outcome: "valid",
              conclusion: "查询找到并确认了媒体身份",
              result: {
                mode: "query",
                diagnostic: "query",
                status: "matched",
                submittedQuery: { title: "The Matrix", year: 1999 },
                identity: {
                  title: "The Matrix",
                  year: 1999,
                  mediaType: "movie",
                },
              },
            }),
          ),
        );
      }),
    );
    authStore.setToken("rules-token");
    renderApp("/rules/edit/metadataPolicies/C");
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    await screen.findByRole("heading", { name: "元数据诊断" });
    const user = userEvent.setup();
    fireEvent.change(screen.getByLabelText("媒体名称"), {
      target: { value: "The Matrix" },
    });
    fireEvent.change(screen.getByLabelText("年份（可选）"), {
      target: { value: "1999" },
    });
    await user.click(screen.getByRole("button", { name: "查询指定媒体" }));
    await screen.findByText(/已找到并确认/);
    expect(bodies.at(-1)).toMatchObject({
      diagnostic: "query",
      sample: { title: "The Matrix", year: 1999 },
    });
    expect(screen.getByText(/查询条件：The Matrix（1999）/)).toBeVisible();
    // The displayed result belongs to the submitted sample, not to a later
    // edit that has not been queried.
    fireEvent.change(screen.getByLabelText("年份（可选）"), {
      target: { value: "2024" },
    });
    expect(
      screen.getByText(
        /设置或查询条件已变化：下面的结果是按变化前的候选产生的/,
      ),
    ).toBeVisible();
    expect(screen.getByText(/查询条件：The Matrix（1999）/)).toBeVisible();
    expect(bodies).toHaveLength(1);
  });

  it("marks changed metadata settings stale and keeps both diagnostic results independent", async () => {
    const pending: {
      connectivity?: (response: Response) => void;
      query?: (response: Response) => void;
    } = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/auth/principal"))
          return new Response(JSON.stringify({ principal_id: "rules-test" }));
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload));
        if (url.includes("/objects/"))
          return new Response(JSON.stringify(policyProjection(url)));
        if (url.includes("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        if (url.includes("/analysis/")) {
          const body = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          >;
          return new Promise<Response>((resolve) => {
            if (body.diagnostic === "connectivity")
              pending.connectivity = resolve;
            else pending.query = resolve;
          });
        }
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
        });
      }),
    );
    authStore.setToken("rules-token");
    renderApp("/rules/edit/metadataPolicies/C");
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    await screen.findByRole("heading", { name: "元数据诊断" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "测试连通性" }));
    await waitFor(() => expect(pending.connectivity).toBeTypeOf("function"));
    await user.type(screen.getByLabelText("媒体名称"), "The Matrix");
    await user.click(screen.getByRole("button", { name: "查询指定媒体" }));
    await waitFor(() => expect(pending.query).toBeTypeOf("function"));
    // The query answer arrives first; the still-pending connectivity answer
    // may not replace or clear it.
    pending.query?.(
      new Response(
        JSON.stringify(
          analysisPayload({
            family: "metadataPolicies",
            outcome: "valid",
            conclusion: "查询找到并确认了媒体身份",
            result: {
              diagnostic: "query",
              status: "matched",
              identity: {
                title: "The Matrix",
                year: 1999,
                mediaType: "movie",
              },
              candidates: [{ title: "The Matrix", year: 1999, score: 100 }],
            },
          }),
        ),
      ),
    );
    expect(await screen.findByText(/已找到并确认/)).toBeVisible();
    pending.connectivity?.(
      new Response(
        JSON.stringify(
          analysisPayload({
            family: "metadataPolicies",
            outcome: "valid",
            conclusion: "连通性测试通过:Provider 已返回有界响应",
            result: {
              diagnostic: "connectivity",
              verified: true,
            },
          }),
        ),
      ),
    );
    expect(await screen.findByText(/连通性测试通过/)).toBeVisible();
    expect(screen.getByText(/已找到并确认/)).toBeVisible();

    // Changing a relevant request setting marks both results stale while the
    // evidence stays visible for comparison.
    await user.click(screen.getByRole("tab", { name: "设置" }));
    const language = screen.getByLabelText("语言");
    fireEvent.change(language, { target: { value: "en-US" } });
    await user.click(screen.getByRole("tab", { name: "单项测试" }));
    expect(
      screen.getAllByText(
        /设置(?:或查询条件)?已变化：下面的结果是按变化前的候选产生的/,
      ),
    ).toHaveLength(2);
    expect(screen.getByText(/连通性测试通过/)).toBeVisible();
    expect(screen.getByText(/已找到并确认/)).toBeVisible();
  });

  it("marks both metadata results stale when the inventory observes a newer Active and recovers without replaying a diagnostic", async () => {
    const inventory = structuredClone(rulesPayload);
    const authority = structuredClone(formAuthorityPayload);
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/auth/principal"))
          return new Response(JSON.stringify({ principal_id: "rules-test" }));
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(authority));
        if (url.includes("/inventory"))
          return new Response(JSON.stringify(inventory));
        if (url.includes("/objects/"))
          return new Response(JSON.stringify(policyProjection(url)));
        if (url.includes("/analysis/")) {
          const body = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          >;
          bodies.push(body);
          return new Response(
            JSON.stringify(
              analysisPayload({
                family: "metadataPolicies",
                objectId: "C",
                outcome: "valid",
                conclusion:
                  body.diagnostic === "connectivity"
                    ? "连通性测试通过:Provider 已返回有界响应"
                    : "查询找到并确认了媒体身份",
                result:
                  body.diagnostic === "connectivity"
                    ? { diagnostic: "connectivity", verified: true }
                    : {
                        diagnostic: "query",
                        status: "matched",
                        identity: {
                          title: "One",
                          year: 2001,
                          mediaType: "movie",
                        },
                        candidates: [{ title: "One", year: 2001, score: 100 }],
                      },
              }),
            ),
          );
        }
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
        });
      }),
    );
    authStore.setToken("rules-token");
    const { queryClient } = renderApp("/rules/edit/metadataPolicies/C");
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    await screen.findByRole("heading", { name: "元数据诊断" });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("媒体名称"), "One");
    await user.type(screen.getByLabelText("年份（可选）"), "2001");
    await user.click(screen.getByRole("button", { name: "查询指定媒体" }));
    await screen.findByText(/已找到并确认/);
    await user.click(screen.getByRole("button", { name: "测试连通性" }));
    await screen.findByText(/连通性测试通过/);
    expect(bodies).toHaveLength(2);
    expect(bodies.map((body) => body.expectedVersion)).toEqual([1, 1]);

    inventory.active.version = 2;
    inventory.active.sequence = 2;
    await queryClient.invalidateQueries({ queryKey: ["rules-workspace"] });
    expect(
      await screen.findByText(
        /已发布配置变化：清单已观察到更新的 Active.*Active 版本 1/,
      ),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "测试连通性" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "查询指定媒体" })).toBeDisabled();
    expect(screen.getAllByText(/按提交时的 Active 版本 1/)).toHaveLength(2);
    expect(screen.getByText(/查询条件：One（2001）/)).toBeVisible();
    expect(screen.getByText(/连通性测试通过/)).toBeVisible();

    authority.active = {
      ...authority.active,
      revisionId: "22222222-2222-4222-8222-222222222222",
      version: 2,
      revisionSequence: 2,
      digest: "c".repeat(64),
    };
    const submittedBeforeReread = bodies.length;
    await user.click(
      screen.getByRole("button", { name: "重新读取当前 Active" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "重新读取当前 Active" }),
      ).toBeNull(),
    );
    expect(bodies).toHaveLength(submittedBeforeReread);
    expect(screen.getByLabelText("媒体名称")).toHaveValue("One");
    expect(screen.getByLabelText("年份（可选）")).toHaveValue(2001);
    expect(screen.getAllByText(/按提交时的 Active 版本 1/)).toHaveLength(2);
    // The one reread moved the card to Active 2. The old results remain
    // explicitly stale and now point each diagnostic's own button, not a
    // reread control that is already gone.
    expect(
      screen.getAllByText(
        /当前已读取 Active 版本 2；请点击本项诊断按钮重新运行/,
      ),
    ).toHaveLength(2);
    expect(screen.queryByText(/请重新读取当前 Active 后重新测试/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "测试连通性" }));
    await waitFor(() => expect(bodies).toHaveLength(submittedBeforeReread + 1));
    expect(bodies.at(-1)).toMatchObject({
      expectedRevisionId: authority.active.revisionId,
      expectedVersion: 2,
      expectedDigest: authority.active.digest,
      diagnostic: "connectivity",
      sample: null,
    });
    await user.click(screen.getByRole("button", { name: "查询指定媒体" }));
    await waitFor(() => expect(bodies).toHaveLength(submittedBeforeReread + 2));
    expect(bodies.at(-1)).toMatchObject({
      expectedRevisionId: authority.active.revisionId,
      expectedVersion: 2,
      expectedDigest: authority.active.digest,
      diagnostic: "query",
      sample: { title: "One", year: 2001 },
    });
    expect(screen.queryByText(/按提交时的 Active 版本 1/)).toBeNull();
  });

  it("shows a late old-version metadata result only as stale evidence after the inventory observes a newer Active", async () => {
    const inventory = structuredClone(rulesPayload);
    const authority = structuredClone(formAuthorityPayload);
    let resolveAnalysis: ((response: Response) => void) | undefined;
    let analysisCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/auth/principal"))
          return new Response(JSON.stringify({ principal_id: "rules-test" }));
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(authority));
        if (url.includes("/inventory"))
          return new Response(JSON.stringify(inventory));
        if (url.includes("/objects/"))
          return new Response(JSON.stringify(policyProjection(url)));
        if (url.includes("/analysis/")) {
          analysisCalls += 1;
          const body = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          >;
          return new Promise<Response>((resolve) => {
            resolveAnalysis = () =>
              resolve(
                new Response(
                  JSON.stringify(
                    analysisPayload({
                      family: "metadataPolicies",
                      objectId: "C",
                      outcome: "valid",
                      conclusion:
                        body.diagnostic === "connectivity"
                          ? "连通性测试通过:Provider 已返回有界响应"
                          : "查询找到并确认了媒体身份",
                      result: { diagnostic: body.diagnostic, verified: true },
                    }),
                  ),
                ),
              );
          });
        }
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
        });
      }),
    );
    authStore.setToken("rules-token");
    const { queryClient } = renderApp("/rules/edit/metadataPolicies/C");
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    await screen.findByRole("heading", { name: "元数据诊断" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "测试连通性" }));
    await waitFor(() => expect(resolveAnalysis).toBeTypeOf("function"));
    expect(analysisCalls).toBe(1);

    inventory.active.version = 2;
    inventory.active.sequence = 2;
    await queryClient.invalidateQueries({ queryKey: ["rules-workspace"] });
    expect(
      await screen.findByText(
        /已发布配置变化：清单已观察到更新的 Active.*Active 版本 1/,
      ),
    ).toBeVisible();
    resolveAnalysis?.(
      new Response(
        JSON.stringify(
          analysisPayload({
            family: "metadataPolicies",
            objectId: "C",
            outcome: "valid",
            conclusion: "连通性测试通过:Provider 已返回有界响应",
            result: { diagnostic: "connectivity", verified: true },
          }),
        ),
      ),
    );
    expect(await screen.findByText(/连通性测试通过/)).toBeVisible();
    expect(screen.getByText(/按提交时的 Active 版本 1/)).toBeVisible();
    expect(screen.getByRole("button", { name: "测试连通性" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "重新读取当前 Active" }),
    ).toBeVisible();
    expect(analysisCalls).toBe(1);
  });

  it("recovers a server-rejected metadata baseline after a failed reread and one explicit submission per diagnostic", async () => {
    const authority = structuredClone(formAuthorityPayload);
    const bodies: Record<string, unknown>[] = [];
    let rejectNext = false;
    let failNextAuthorityRead = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/auth/principal"))
          return new Response(JSON.stringify({ principal_id: "rules-test" }));
        if (url.endsWith("/form-authority")) {
          if (failNextAuthorityRead) {
            failNextAuthorityRead = false;
            return new Response(
              JSON.stringify({ error: { code: "service_unavailable" } }),
              { status: 503 },
            );
          }
          return new Response(JSON.stringify(authority));
        }
        if (url.includes("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        if (url.includes("/objects/"))
          return new Response(JSON.stringify(policyProjection(url)));
        if (url.includes("/analysis/")) {
          const body = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          >;
          bodies.push(body);
          if (rejectNext) {
            rejectNext = false;
            return new Response(
              JSON.stringify({
                error: {
                  code: "configuration_version_conflict",
                  message: "Active moved",
                  details: { nextAction: "reread the Active" },
                },
              }),
              { status: 409 },
            );
          }
          return new Response(
            JSON.stringify(
              analysisPayload({
                family: "metadataPolicies",
                objectId: "C",
                outcome: "valid",
                conclusion:
                  body.diagnostic === "connectivity"
                    ? "连通性测试通过:Provider 已返回有界响应"
                    : "查询找到并确认了媒体身份",
                result:
                  body.diagnostic === "connectivity"
                    ? { diagnostic: "connectivity", verified: true }
                    : {
                        diagnostic: "query",
                        status: "matched",
                        identity: {
                          title: "One",
                          year: 2001,
                          mediaType: "movie",
                        },
                      },
              }),
            ),
          );
        }
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
        });
      }),
    );
    authStore.setToken("rules-token");
    renderApp("/rules/edit/metadataPolicies/C");
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    await screen.findByRole("heading", { name: "元数据诊断" });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("媒体名称"), "One");
    await user.type(screen.getByLabelText("年份（可选）"), "2001");
    await user.click(screen.getByRole("button", { name: "测试连通性" }));
    await screen.findByText(/连通性测试通过/);
    await user.click(screen.getByRole("button", { name: "查询指定媒体" }));
    await screen.findByText(/已找到并确认/);

    rejectNext = true;
    await user.click(screen.getByRole("button", { name: "测试连通性" }));
    expect(
      await screen.findByText(
        /已发布配置变化：服务端拒绝了旧 Active 基线.*Active 版本 1/,
      ),
    ).toBeVisible();
    expect(screen.queryByText(/configuration_version_conflict/)).toBeNull();
    expect(screen.queryByText(/reread the Active/)).toBeNull();
    expect(screen.getByRole("button", { name: "测试连通性" })).toBeDisabled();
    expect(screen.getByText(/连通性测试通过/)).toBeVisible();
    expect(screen.getByText(/查询条件：One（2001）/)).toBeVisible();

    failNextAuthorityRead = true;
    const submittedBeforeReread = bodies.length;
    await user.click(
      screen.getByRole("button", { name: "重新读取当前 Active" }),
    );
    expect(
      await screen.findByText(/重新读取当前 Active 失败：暂时无法连接配置服务/),
    ).toBeVisible();
    expect(screen.queryByText(/service_unavailable/)).toBeNull();
    expect(bodies).toHaveLength(submittedBeforeReread);
    expect(
      screen.getByRole("button", { name: "重新读取当前 Active" }),
    ).toBeEnabled();
    expect(screen.getByLabelText("媒体名称")).toHaveValue("One");
    expect(screen.getByLabelText("年份（可选）")).toHaveValue(2001);

    authority.active = {
      ...authority.active,
      revisionId: "33333333-3333-4333-8333-333333333333",
      version: 2,
      revisionSequence: 2,
      digest: "d".repeat(64),
    };
    await user.click(
      screen.getByRole("button", { name: "重新读取当前 Active" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "重新读取当前 Active" }),
      ).toBeNull(),
    );
    expect(screen.getAllByText(/按提交时的 Active 版本 1/)).toHaveLength(2);
    expect(
      screen.getAllByText(
        /当前已读取 Active 版本 2；请点击本项诊断按钮重新运行/,
      ),
    ).toHaveLength(2);
    expect(screen.queryByText(/请重新读取当前 Active 后重新测试/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "测试连通性" }));
    await waitFor(() => expect(bodies).toHaveLength(submittedBeforeReread + 1));
    expect(bodies.at(-1)).toMatchObject({
      expectedRevisionId: authority.active.revisionId,
      expectedVersion: 2,
      expectedDigest: authority.active.digest,
      diagnostic: "connectivity",
    });
    expect(screen.getAllByText(/按提交时的 Active 版本 1/)).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "查询指定媒体" }));
    await waitFor(() => expect(bodies).toHaveLength(submittedBeforeReread + 2));
    expect(bodies.at(-1)).toMatchObject({
      expectedRevisionId: authority.active.revisionId,
      expectedVersion: 2,
      expectedDigest: authority.active.digest,
      diagnostic: "query",
      sample: { title: "One", year: 2001 },
    });
    expect(screen.queryByText(/按提交时的 Active 版本 1/)).toBeNull();
  });

  it("submits typed TV episode and filename-tag fields for NamingPolicy", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes((body) => {
        bodies.push(body);
        return new Response(
          JSON.stringify(analysisPayload({ family: "namingPolicies" })),
        );
      }),
    );
    authStore.setToken("rules-token");
    renderApp("/rules/edit/namingPolicies/B");
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    await screen.findByRole("heading", { name: "命名预览" });
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText("测试样本媒体类型"), "tv");
    fireEvent.change(screen.getByLabelText("测试样本季号"), {
      target: { value: "1" },
    });
    fireEvent.change(screen.getByLabelText("测试样本集号"), {
      target: { value: "2" },
    });
    fireEvent.change(screen.getByLabelText("测试样本多集编号"), {
      target: { value: "2,3" },
    });
    fireEvent.change(screen.getByLabelText("测试样本剧集标题"), {
      target: { value: "The Beginning" },
    });
    fireEvent.change(screen.getByLabelText("测试样本分辨率标签"), {
      target: { value: "1080p" },
    });
    fireEvent.change(screen.getByLabelText("测试样本来源标签"), {
      target: { value: "WEB-DL" },
    });
    await user.click(screen.getByRole("button", { name: "测试该命名规则" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]?.sample).toMatchObject({
      title: "The Matrix",
      mediaType: "tv",
      season: 1,
      episode: 2,
      episodes: [2, 3],
      episodeTitle: "The Beginning",
      resolution: "1080p",
      source: "WEB-DL",
    });
  });

  it("keeps OrganizePolicy settings-only with no single-item test entry", async () => {
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes(() => new Response(JSON.stringify(analysisPayload()))),
    );
    authStore.setToken("rules-token");
    renderApp("/rules/edit/organizePolicies/C");
    const dialog = await screen.findByRole("dialog", {
      name: /编辑整理策略/,
    });
    expect(within(dialog).queryByRole("tab", { name: "单项测试" })).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "解释该整理策略" }),
    ).toBeNull();
    expect(within(dialog).getByLabelText("整理操作")).toBeVisible();
  });
});

describe("Rules local-test result readability", () => {
  it("leads with 结论/实际输出/原因/下一步 and keeps technical facts in diagnostics", async () => {
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes(() => new Response(JSON.stringify(analysisPayload()))),
    );
    authStore.setToken("rules-token");
    renderApp("/rules?section=classificationPolicies");
    await userEvent.click(
      await screen.findByRole("button", { name: "添加分类规则" }),
    );
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    const runButton = await screen.findByRole("button", {
      name: "测试该分类规则",
    });
    // The explicit actions share the same button styling as the rest of the UI.
    expect(runButton.className).toContain("mf-button");
    expect(runButton.className).toContain("mf-button-primary");
    await userEvent.click(runButton);

    const heading = await screen.findByRole("heading", {
      name: "本地测试结果",
    });
    const article = heading.closest("article");
    expect(article).not.toBeNull();
    if (article === null) return;
    // The operator reads the business outcome first: the four summary fields
    // lead the result, in that order.
    const labels = Array.from(article.querySelectorAll("dl dt"))
      .slice(0, 4)
      .map((node) => node.textContent);
    expect(labels).toEqual(["结论", "实际输出", "原因", "下一步"]);
    expect(article.textContent).toContain("匹配分类规则");
    // family, candidate state and the call counters live behind one closed
    // diagnostics disclosure — still complete, never first in the reading.
    const diagnostics = article.querySelector(
      ".mf-rules-object-test-diagnostics",
    ) as HTMLDetailsElement | null;
    expect(diagnostics).not.toBeNull();
    expect(diagnostics?.open).toBe(false);
    expect(diagnostics?.querySelector("summary")?.textContent).toBe("诊断信息");
    const diagnosticsText = diagnostics?.textContent ?? "";
    expect(diagnosticsText).toContain("classificationPolicies");
    expect(diagnosticsText).toContain("check_only");
    expect(diagnosticsText).toContain("candidate-revision-1234".slice(0, 8));
    expect(diagnosticsText).toContain("Provider 调用 / Storage 读取");
    // The rerun control shares the same button styling too.
    const rerun = within(article).getByRole("button", {
      name: "用当前输入重新运行此项",
    });
    expect(rerun.className).toContain("mf-button");
  });
});
