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
import { renderApp, renderWithProviders } from "../../../tests/utils";
import { RulesObjectCard } from "./RulesObjectCard";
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

// The merged inventory no longer exposes these separate forms. Keep testing
// their existing diagnostics directly until the unified form replaces them.
function renderRecognitionCard(
  family: "recognitionRules" | "recognitionTypes" | "typeBindings",
  objectId: string,
) {
  return renderWithProviders(
    <RulesObjectCard
      session={{ mode: "edit", family, objectId }}
      canManage
      observedActive={rulesPayload.active}
      onClose={() => {}}
      onPublished={() => {}}
      onNotice={() => {}}
    />,
  );
}

function analysisPayload(
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    family: "recognitionRules",
    objectId: "C",
    outcome: "matched",
    conclusion: "规则在提交路径上匹配,输出类型 C",
    applicability: "applicable",
    runtimeEligibility: "separate",
    readiness: null,
    result: {
      ruleId: "rule-c",
      outputRecognitionType: "C",
      outputTypeEnabled: true,
      enabled: true,
      testedPath: "电影/Example.Movie.2024.mkv",
      parsed: { titleCandidate: "Example Movie", season: null, episode: null },
      condition: {
        kind: "logical",
        operator: "and",
        truth: true,
        children: [
          {
            kind: "atomic",
            field: "path",
            operator: "contains",
            expected: "/电影/",
            actual: "/电影/Example.Movie.2024.mkv",
            truth: true,
          },
        ],
      },
      evidence: [
        {
          field: "path",
          operator: "contains",
          expected: "/电影/",
          actual: "/电影/Example.Movie.2024.mkv",
        },
      ],
      competition: "single-rule local test",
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

function stubRulesRoutes(
  onAnalysis: (body: Record<string, unknown>, url: string) => Response,
) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/form-authority"))
      return new Response(JSON.stringify(formAuthorityPayload));
    if (url.includes("/objects/"))
      return new Response(JSON.stringify(editProjectionPayload));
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
  it("tests only the exact unsaved candidate and renders the condition trace", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes((body) => {
        bodies.push(body);
        return new Response(JSON.stringify(analysisPayload()));
      }),
    );
    authStore.setToken("rules-token");
    renderRecognitionCard("recognitionRules", "rule-c");
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    expect(
      await screen.findByRole("heading", { name: "试识别" }),
    ).toBeVisible();
    // Opening the page performs no analysis submission.
    expect(bodies).toHaveLength(0);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "测试该识别规则" }));
    expect(await screen.findByText(/规则在提交路径上匹配/)).toBeVisible();
    expect(screen.getAllByText("path").length).toBeGreaterThan(0);
    expect(screen.getByText(/→ 实际/)).toBeVisible();
    expect(screen.getByText(/运行时资格/)).toBeVisible();
    expect(screen.getByText(/与本次本地结论分开判定/)).toBeVisible();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      candidate: { family: "recognitionRules", objectId: "rule-c" },
      liveMetadata: false,
    });
    expect((bodies[0]?.sample as Record<string, unknown>)?.path).toBe(
      "电影/Example.Movie.2024.mkv",
    );
  });

  it("replaces the one current result on a repeated check and reruns a failure in place", async () => {
    let call = 0;
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes(() => {
        call += 1;
        if (call === 1) return new Response(JSON.stringify(analysisPayload()));
        return new Response(
          JSON.stringify({
            error: {
              code: "rules_reference_unavailable",
              message: "reference unavailable",
              details: {
                stage: "reference",
                nextAction: "修正引用后显式重跑",
                durableState: "active_unchanged",
              },
            },
          }),
          { status: 409 },
        );
      }),
    );
    authStore.setToken("rules-token");
    renderRecognitionCard("recognitionRules", "rule-c");
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    const runButton = await screen.findByRole("button", {
      name: "测试该识别规则",
    });
    await userEvent.click(runButton);
    await screen.findByText(/规则在提交路径上匹配/);
    expect(
      screen.getAllByRole("heading", { name: "本地测试结果" }),
    ).toHaveLength(1);

    // The main action is a replacement, not another result group.
    await userEvent.click(runButton);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "rules_reference_unavailable",
    );
    expect(
      screen.getAllByRole("heading", { name: "本地测试结果" }),
    ).toHaveLength(1);
    expect(screen.queryByText(/规则在提交路径上匹配/)).toBeNull();

    // A result-local rerun updates the same position again.
    await userEvent.click(
      screen.getByRole("button", { name: "用当前输入重新运行此项" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("修正引用后显式重跑"),
    );
    expect(
      screen.getAllByRole("heading", { name: "本地测试结果" }),
    ).toHaveLength(1);
    expect(screen.getByLabelText("测试合成路径")).toHaveValue(
      "电影/Example.Movie.2024.mkv",
    );
  });

  it("keeps one current result for a rejected local sample", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes((body) => {
        bodies.push(body);
        return new Response(JSON.stringify(analysisPayload()));
      }),
    );
    authStore.setToken("rules-token");
    renderRecognitionCard("recognitionRules", "rule-c");
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    await screen.findByRole("heading", { name: "试识别" });
    await userEvent.click(
      screen.getByRole("button", { name: "测试该识别规则" }),
    );
    await screen.findByText(/规则在提交路径上匹配/);
    fireEvent.change(screen.getByLabelText("测试合成路径"), {
      target: { value: "   " },
    });
    await userEvent.click(
      screen.getByRole("button", { name: "测试该识别规则" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("invalid_sample");
    expect(alert).toHaveTextContent("阶段:sample");
    expect(
      screen.getAllByRole("heading", { name: "本地测试结果" }),
    ).toHaveLength(1);
    expect(bodies).toHaveLength(1);
  });

  it("marks a late response stale instead of making it current again", async () => {
    const pending: { resolve?: (response: Response) => void } = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload));
        if (url.includes("/objects/"))
          return new Response(JSON.stringify(editProjectionPayload));
        if (url.includes("/analysis/"))
          return await new Promise<Response>((resolve) => {
            pending.resolve = resolve;
          });
        if (url.includes("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        if (url.includes("/objects/"))
          return new Response(JSON.stringify(editProjectionPayload));
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
        });
      }),
    );
    authStore.setToken("rules-token");
    renderRecognitionCard("recognitionRules", "rule-c");
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    await screen.findByRole("heading", { name: "试识别" });
    await userEvent.click(
      screen.getByRole("button", { name: "测试该识别规则" }),
    );
    await waitFor(() => expect(pending.resolve).toBeTypeOf("function"));
    fireEvent.change(screen.getByLabelText("测试合成路径"), {
      target: { value: "电影/Changed.Movie.2024.mkv" },
    });
    pending.resolve?.(new Response(JSON.stringify(analysisPayload())));
    expect(
      await screen.findByText(/该结果已过期;当前表单、样本或 Active 已变化/),
    ).toBeVisible();
    expect(
      screen.getAllByRole("heading", { name: "本地测试结果" }),
    ).toHaveLength(1);
  });

  it("never submits on edit, navigation or refresh and marks the result stale", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes((body) => {
        bodies.push(body);
        return new Response(JSON.stringify(analysisPayload()));
      }),
    );
    authStore.setToken("rules-token");
    renderRecognitionCard("recognitionRules", "rule-c");
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    await screen.findByRole("heading", { name: "试识别" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "测试该识别规则" }));
    await screen.findByText(/规则在提交路径上匹配/);
    expect(bodies).toHaveLength(1);
    // A relevant edit invalidates currency but submits nothing by itself.
    // The form lives in the settings area of the same card; both areas stay
    // mounted, so the test result survives the switch.
    await userEvent.click(screen.getByRole("tab", { name: "设置" }));
    fireEvent.change(screen.getByLabelText(/^名称/), {
      target: { value: "Edited" },
    });
    await userEvent.click(screen.getByRole("tab", { name: "单项测试" }));
    expect(
      await screen.findByText(/该结果已过期;当前表单、样本或 Active 已变化/),
    ).toBeVisible();
    expect(bodies).toHaveLength(1);
  });

  it("keeps a rejected analysis actionable and retains the input", async () => {
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes(
        () =>
          new Response(
            JSON.stringify({
              error: {
                code: "rules_reference_unavailable",
                message: "reference unavailable",
                details: {
                  stage: "reference",
                  nextAction: "修正引用后显式重跑",
                  durableState: "active_unchanged",
                },
              },
            }),
            { status: 409 },
          ),
      ),
    );
    authStore.setToken("rules-token");
    renderRecognitionCard("recognitionRules", "rule-c");
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    await screen.findByRole("heading", { name: "试识别" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "测试该识别规则" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("rules_reference_unavailable");
    expect(alert).toHaveTextContent("修正引用后显式重跑");
    expect(alert).toHaveTextContent("输入仍保留");
    // The submitted path survives the failure so recovery needs no retyping.
    expect(screen.getByLabelText("测试合成路径")).toHaveValue(
      "电影/Example.Movie.2024.mkv",
    );
  });

  it("offers no live Provider option for families that cannot use one", async () => {
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes(() => new Response(JSON.stringify(analysisPayload()))),
    );
    authStore.setToken("rules-token");
    renderRecognitionCard("recognitionRules", "rule-c");
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    await screen.findByRole("heading", { name: "试识别" });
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

  it("redirects the RecognitionType single-test position to the published complete check", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes((_body, url) => {
        urls.push(url);
        return new Response(
          JSON.stringify(
            analysisPayload({
              family: "recognitionRules",
              outcome: "valid",
              conclusion: "完整流程检查通过:已生成完整整理计划",
            }),
          ),
        );
      }),
    );
    authStore.setToken("rules-token");
    renderRecognitionCard("recognitionTypes", "C");
    await userEvent.click(
      await screen.findByRole("tab", { name: "完整流程检查" }),
    );
    expect(
      await screen.findByRole("heading", { name: "检查已发布配置" }),
    ).toBeVisible();
    // The former object-local type test is gone; the only entry here is the
    // complete published-Active check.
    expect(screen.queryByRole("button", { name: "测试该识别类型" })).toBeNull();
    expect(urls.filter((url) => url.includes("/analysis/"))).toHaveLength(0);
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
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload));
        if (url.includes("/objects/"))
          return new Response(JSON.stringify(editProjectionPayload));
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
    fireEvent.change(language, { target: { value: "zh-CN" } });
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
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(authority));
        if (url.includes("/inventory"))
          return new Response(JSON.stringify(inventory));
        if (url.includes("/objects/"))
          return new Response(JSON.stringify(editProjectionPayload));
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
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(authority));
        if (url.includes("/inventory"))
          return new Response(JSON.stringify(inventory));
        if (url.includes("/objects/"))
          return new Response(JSON.stringify(editProjectionPayload));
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
          return new Response(JSON.stringify(editProjectionPayload));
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

  it("keeps the type binding settings-only without a single-item test entry", async () => {
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes(() => new Response(JSON.stringify(analysisPayload()))),
    );
    authStore.setToken("rules-token");
    renderRecognitionCard("typeBindings", "type-c");
    const dialog = await screen.findByRole("dialog", {
      name: /编辑类型策略/,
    });
    expect(within(dialog).queryByRole("tab", { name: "单项测试" })).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "检查该类型策略" }),
    ).toBeNull();
    expect(within(dialog).getByLabelText("识别类型")).toBeVisible();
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

describe("Rules complete-flow check", () => {
  it("runs no complete-flow request until the operator explicitly opens the check", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        urls.push(url);
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload));
        if (url.includes("/objects/"))
          return new Response(JSON.stringify(editProjectionPayload));
        if (url.includes("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
        });
      }),
    );
    authStore.setToken("rules-token");
    renderRecognitionCard("recognitionTypes", "C");
    await userEvent.click(
      await screen.findByRole("tab", { name: "完整流程检查" }),
    );
    expect(
      await screen.findByRole("heading", { name: "检查已发布配置" }),
    ).toBeVisible();
    // Switching to the check area performs no complete-flow request and does
    // not rerun the inventory read.
    expect(urls.filter((url) => url.includes("complete-flow"))).toHaveLength(0);
    await waitFor(() =>
      expect(
        urls.filter((url) => url.includes("form-authority")).length,
      ).toBeGreaterThan(1),
    );
    expect(urls.filter((url) => url.includes("complete-flow"))).toHaveLength(0);
  });

  it("offers an in-card Active retry after the first read fails and binds the genre", async () => {
    let failNextAuthority = false;
    let failedReads = 0;
    let retryReads = 0;
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/form-authority")) {
          if (retryReads > 0) retryReads += 1;
          if (failNextAuthority) {
            failNextAuthority = false;
            failedReads += 1;
            return new Response(
              JSON.stringify({ error: { code: "service_unavailable" } }),
              { status: 503 },
            );
          }
          return new Response(JSON.stringify(formAuthorityPayload));
        }
        if (url.includes("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        if (url.includes("/objects/"))
          return new Response(JSON.stringify(editProjectionPayload));
        if (url.endsWith("/complete-flow")) {
          bodies.push(
            JSON.parse(String(init?.body)) as Record<string, unknown>,
          );
          return new Response(
            JSON.stringify(
              analysisPayload({
                family: "recognitionRules",
                objectId: null,
                outcome: "valid",
                conclusion: "完整流程检查通过:已生成完整整理计划",
                readiness: "complete_plan_ready",
                localOnly: false,
                identityStatus: "synthetic_offline",
                syntheticIdentity: true,
                blockers: [],
                executionAuthorityGranted: "none",
                result: {
                  recognition: {
                    status: "recognized",
                    recognitionType: "C",
                    ruleId: "rule-c",
                  },
                  naming: { directory: "Anime", filename: "Example.mkv" },
                  classification: {
                    mediaLibraryId: "movies",
                    relativePath: "Anime",
                  },
                  plan: {
                    target: "/Movies/Anime/Example.mkv",
                    operation: "move",
                    status: "ready",
                    conflicts: [],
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
    renderRecognitionCard("recognitionTypes", "C");
    const tab = await screen.findByRole("tab", { name: "完整流程检查" });
    // Intercept only the first read-after-entry, leaving the card's own
    // authority read intact.
    failNextAuthority = true;
    retryReads = 1;
    await userEvent.click(tab);
    await screen.findByRole("heading", { name: "检查已发布配置" });
    // The first read-only Active read fails: no run control is exposed, and
    // the card itself owns a retry instead of asking for a page refresh.
    expect(await screen.findByText(/当前 Active 读取失败/)).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "运行完整流程检查" }),
    ).toBeNull();
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "重新读取当前 Active" }),
    );
    expect(await screen.findByLabelText("完整流程合成路径")).toHaveValue(
      "电影/Example.Movie.2024.mkv",
    );
    expect(screen.getByLabelText("完整流程合成身份标题")).toHaveValue(
      "Example Movie",
    );
    expect(screen.getByLabelText("完整流程合成身份年份")).toHaveValue("2024");
    expect(failedReads).toBe(1);
    expect(retryReads).toBeGreaterThanOrEqual(2);
    expect(
      screen.queryByRole("button", { name: "重新读取当前 Active" }),
    ).toBeNull();

    // The reference genre select is part of the same submitted offline
    // identity and invalidates the displayed result when it changes.
    await user.selectOptions(
      screen.getByLabelText("完整流程合成身份题材"),
      "Animation",
    );
    await user.click(screen.getByRole("button", { name: "运行完整流程检查" }));
    expect(await screen.findByText(/完整流程检查通过/)).toBeVisible();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.liveMetadata).toBe(false);
    expect(bodies[0]?.syntheticIdentity).toMatchObject({
      title: "Example Movie",
      mediaType: "movie",
      year: 2024,
      genres: ["Animation"],
    });
    expect(bodies[0]?.expectedRevisionId).toBe(
      formAuthorityPayload.active.revisionId,
    );
    expect(bodies[0]?.syntheticPath).toBe("电影/Example.Movie.2024.mkv");

    await user.selectOptions(
      screen.getByLabelText("完整流程合成身份题材"),
      "Drama",
    );
    expect(await screen.findByText(/过期结果/)).toBeVisible();
  });

  it("recovers a server-rejected Active baseline in the card before one explicit rerun", async () => {
    const bodies: Record<string, unknown>[] = [];
    const latestAuthority = structuredClone(formAuthorityPayload);
    let rejectOldActive = true;
    let failNextAuthorityRead = false;
    const base = stubRulesRoutes((body, url) => {
      if (!url.endsWith("/complete-flow"))
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
        });
      bodies.push(body);
      if (rejectOldActive) {
        rejectOldActive = false;
        failNextAuthorityRead = true;
        return new Response(
          JSON.stringify({
            error: {
              code: "configuration_version_conflict",
              details: { nextAction: "refresh the Active authority" },
            },
          }),
          { status: 409 },
        );
      }
      return new Response(
        JSON.stringify(
          analysisPayload({
            objectId: null,
            outcome: "valid",
            conclusion: "完整流程检查通过:已生成完整整理计划",
            readiness: "complete_plan_ready",
            localOnly: false,
            result: {},
          }),
        ),
      );
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith("/form-authority")) {
          if (failNextAuthorityRead) {
            failNextAuthorityRead = false;
            return new Response(
              JSON.stringify({ error: { code: "service_unavailable" } }),
              { status: 503 },
            );
          }
          return new Response(JSON.stringify(latestAuthority));
        }
        return base(input, init);
      }),
    );
    authStore.setToken("rules-token");
    renderRecognitionCard("recognitionTypes", "C");
    const dialog = await screen.findByRole("dialog");
    const user = userEvent.setup();
    const name = within(dialog).getByLabelText(/^名称/);
    await user.clear(name);
    await user.type(name, "保留的未保存名称");
    await user.click(within(dialog).getByRole("tab", { name: "完整流程检查" }));
    const path = await within(dialog).findByLabelText("完整流程合成路径");
    await user.clear(path);
    await user.type(path, "电影/保留输入.2024.mkv");
    await user.click(
      within(dialog).getByRole("button", { name: "运行完整流程检查" }),
    );

    expect(
      await within(dialog).findByText(
        /当前 Active 已变化，原完整流程检查不可继续/,
      ),
    ).toBeVisible();
    expect(within(dialog).queryByText(/服务端已拒绝旧 Active 基线/)).toBeNull();
    expect(
      within(dialog).queryByText(/configuration_version_conflict/),
    ).toBeNull();
    expect(
      within(dialog).queryByText(/refresh the Active authority/),
    ).toBeNull();
    const reread = within(dialog).getByRole("button", {
      name: "重新读取当前 Active",
    });
    expect(reread).toBeVisible();
    expect(
      within(dialog).getByRole("button", { name: "运行完整流程检查" }),
    ).toBeDisabled();
    await user.click(reread);
    expect(
      await within(dialog).findByText(
        /重新读取当前 Active 失败，原完整流程检查仍不可继续/,
      ),
    ).toBeVisible();
    expect(
      within(dialog).getByText(
        /已输入内容和未保存草稿会保留，读取成功后再运行/,
      ),
    ).toBeVisible();
    expect(
      within(dialog).queryByText(/当前 Active 已变化，原完整流程检查不可继续/),
    ).toBeNull();
    expect(within(dialog).queryByText(/service_unavailable/)).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "运行完整流程检查" }),
    ).toBeDisabled();
    await user.click(within(dialog).getByRole("tab", { name: "设置" }));
    expect(within(dialog).getByLabelText(/^名称/)).toHaveValue(
      "保留的未保存名称",
    );
    await user.click(within(dialog).getByRole("tab", { name: "完整流程检查" }));
    expect(within(dialog).getByLabelText("完整流程合成路径")).toHaveValue(
      "电影/保留输入.2024.mkv",
    );

    latestAuthority.active = {
      ...latestAuthority.active,
      revisionId: "22222222-2222-4222-8222-222222222222",
      version: 2,
      revisionSequence: 2,
      digest: "c".repeat(64),
    };
    await user.click(reread);
    await waitFor(() => expect(reread).not.toBeInTheDocument());
    expect(within(dialog).getByLabelText("完整流程合成路径")).toHaveValue(
      "电影/保留输入.2024.mkv",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "运行完整流程检查" }),
    );
    expect(await within(dialog).findByText(/完整流程检查通过/)).toBeVisible();
    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.expectedRevisionId).toBe(
      formAuthorityPayload.active.revisionId,
    );
    expect(bodies[1]).toMatchObject({
      expectedRevisionId: latestAuthority.active.revisionId,
      expectedVersion: 2,
      expectedDigest: latestAuthority.active.digest,
      syntheticPath: "电影/保留输入.2024.mkv",
    });
  });

  it("renders a real complete plan with its plan target and no execution authority", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload));
        if (url.includes("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        if (url.includes("/objects/"))
          return new Response(JSON.stringify(editProjectionPayload));
        if (url.endsWith("/complete-flow")) {
          bodies.push(
            JSON.parse(String(init?.body)) as Record<string, unknown>,
          );
          return new Response(
            JSON.stringify(
              analysisPayload({
                family: "recognitionRules",
                objectId: null,
                outcome: "valid",
                conclusion: "完整流程检查通过:已生成完整整理计划",
                readiness: "complete_plan_ready",
                localOnly: false,
                identityStatus: "synthetic_offline",
                syntheticIdentity: true,
                blockers: [],
                executionAuthorityGranted: "none",
                result: {
                  recognition: {
                    status: "recognized",
                    recognitionType: "C",
                    ruleId: "rule-c",
                  },
                  policy: {
                    metadataPolicy: "C",
                    namingPolicy: "A",
                    classificationPolicy: "A",
                    organizePolicy: "A",
                  },
                  naming: { directory: "Anime", filename: "Example.mkv" },
                  classification: {
                    mediaLibraryId: "movies",
                    relativePath: "Anime",
                  },
                  plan: {
                    target: "/Movies/Anime/Example.mkv",
                    operation: "move",
                    status: "ready",
                    conflicts: [],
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
    renderRecognitionCard("recognitionTypes", "C");
    await userEvent.click(
      await screen.findByRole("tab", { name: "完整流程检查" }),
    );
    await screen.findByRole("heading", { name: "检查已发布配置" });
    const user = userEvent.setup();
    await screen.findByLabelText("完整流程来源资源库");
    await user.click(screen.getByRole("button", { name: "运行完整流程检查" }));
    expect(await screen.findByText(/完整流程检查通过/)).toBeVisible();
    expect(screen.getByText("/Movies/Anime/Example.mkv")).toBeVisible();
    expect(screen.getByText("离线合成身份(未验证)")).toBeVisible();
    expect(screen.getByText("完整计划就绪")).toBeVisible();
    expect(bodies[0]?.liveMetadata).toBe(false);
    expect(bodies[0]?.syntheticIdentity).toMatchObject({ mediaType: "movie" });
  });

  it("keeps the submitted evidence, marks input edits stale and reruns explicitly", async () => {
    const inventoryVersion = 1;
    const inventorySequence = 1;
    let flowCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/form-authority")) {
          return new Response(
            JSON.stringify({
              ...formAuthorityPayload,
              resourceLibraries: [
                ...formAuthorityPayload.resourceLibraries,
                {
                  id: "source-alt",
                  name: "Alternate source",
                  enabled: true,
                  storageId: "media-source",
                  rootPath: "/alternate",
                },
              ],
              active: {
                ...formAuthorityPayload.active,
                version: inventoryVersion,
                revisionSequence: inventorySequence,
              },
            }),
          );
        }
        if (url.includes("/inventory"))
          return new Response(
            JSON.stringify({
              ...rulesPayload,
              active: {
                status: "ACTIVE",
                version: inventoryVersion,
                sequence: inventorySequence,
              },
            }),
          );
        if (url.includes("/objects/"))
          return new Response(
            JSON.stringify({
              ...editProjectionPayload,
              active: {
                ...formAuthorityPayload.active,
                version: inventoryVersion,
                revisionSequence: inventorySequence,
              },
            }),
          );
        if (url.endsWith("/complete-flow")) {
          flowCalls += 1;
          return new Response(
            JSON.stringify(
              analysisPayload({
                outcome: "valid",
                conclusion: "完整流程检查通过:已生成完整整理计划",
                readiness: "complete_plan_ready",
                localOnly: false,
                identityStatus: "synthetic_offline",
                syntheticIdentity: true,
                result: {
                  recognition: { status: "recognized", recognitionType: "C" },
                  naming: {
                    status: "complete",
                    directory: "Anime",
                    filename: "Example.mkv",
                  },
                  classification: {
                    status: "classified",
                    mediaLibraryId: "movies",
                    relativePath: "Anime",
                  },
                  plan: {
                    target: "/Movies/Anime/Example.mkv",
                    operation: "move",
                    status: "ready",
                    conflicts: [],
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
    renderRecognitionCard("recognitionTypes", "C");
    await userEvent.click(
      await screen.findByRole("tab", { name: "完整流程检查" }),
    );
    await screen.findByRole("heading", { name: "检查已发布配置" });
    const user = userEvent.setup();
    await screen.findByLabelText("完整流程来源资源库");
    await user.selectOptions(
      screen.getByLabelText("完整流程来源资源库"),
      "source-alt",
    );
    await user.click(screen.getByRole("button", { name: "运行完整流程检查" }));
    await screen.findByText("/Movies/Anime/Example.mkv");
    expect(screen.getAllByText("Anime").length).toBeGreaterThan(0);
    expect(screen.getByText("movies")).toBeVisible();
    expect(flowCalls).toBe(1);

    fireEvent.change(screen.getByLabelText("完整流程合成路径"), {
      target: { value: "does-not-match-any-rule.mkv" },
    });
    expect(await screen.findByText(/过期结果/)).toBeVisible();
    expect(screen.getByText("提交时完整计划就绪(已过期)")).toBeVisible();
    expect(screen.getByText("/Movies/Anime/Example.mkv")).toBeVisible();
    expect(flowCalls).toBe(1);
    await user.click(screen.getByText("查看本次提交的输入与 Active 摘要"));
    expect(screen.getByLabelText("完整流程合成路径")).toHaveValue(
      "does-not-match-any-rule.mkv",
    );
    expect(screen.getByText("电影/Example.Movie.2024.mkv")).toBeVisible();

    expect(
      screen.queryByRole("button", { name: "刷新当前 Active" }),
    ).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "重新运行完整流程检查" }),
    );
    await waitFor(() => expect(flowCalls).toBe(2));
    expect(screen.getByLabelText("完整流程来源资源库")).toHaveValue(
      "source-alt",
    );
  });

  it("marks a late complete-flow response stale when its sample changed in flight", async () => {
    const pending: { resolve?: (response: Response) => void } = {};
    let flowCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload));
        if (url.includes("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        if (url.includes("/objects/"))
          return new Response(JSON.stringify(editProjectionPayload));
        if (url.endsWith("/complete-flow")) {
          flowCalls += 1;
          return new Promise<Response>((resolve) => {
            pending.resolve = resolve;
          });
        }
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
        });
      }),
    );
    authStore.setToken("rules-token");
    renderRecognitionCard("recognitionTypes", "C");
    await userEvent.click(
      await screen.findByRole("tab", { name: "完整流程检查" }),
    );
    await screen.findByRole("heading", { name: "检查已发布配置" });
    const user = userEvent.setup();
    await screen.findByLabelText("完整流程来源资源库");
    await user.click(screen.getByRole("button", { name: "运行完整流程检查" }));
    await waitFor(() => expect(pending.resolve).toBeTypeOf("function"));
    fireEvent.change(screen.getByLabelText("完整流程合成路径"), {
      target: { value: "changed-while-running.mkv" },
    });
    pending.resolve?.(
      new Response(
        JSON.stringify(
          analysisPayload({
            outcome: "valid",
            conclusion: "完整流程检查通过:已生成完整整理计划",
            readiness: "complete_plan_ready",
            localOnly: false,
            identityStatus: "synthetic_offline",
            syntheticIdentity: true,
            result: {
              recognition: { status: "recognized", recognitionType: "C" },
              naming: {
                status: "complete",
                directory: "Anime",
                filename: "Example.mkv",
              },
              classification: {
                status: "classified",
                mediaLibraryId: "movies",
                relativePath: "Anime",
              },
              plan: {
                target: "/Movies/Anime/Example.mkv",
                operation: "move",
                status: "ready",
                conflicts: [],
              },
            },
          }),
        ),
      ),
    );
    expect(await screen.findByText(/该结果已过期/)).toBeVisible();
    expect(screen.getByText("/Movies/Anime/Example.mkv")).toBeVisible();
    expect(flowCalls).toBe(1);
  });

  it("shows exact missing-stage blockers instead of a fabricated plan", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload));
        if (url.includes("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        if (url.includes("/objects/"))
          return new Response(JSON.stringify(editProjectionPayload));
        if (url.endsWith("/complete-flow"))
          return new Response(
            JSON.stringify(
              analysisPayload({
                outcome: "invalid_input",
                conclusion: "完整流程检查发现缺失阶段",
                readiness: "blocked",
                localOnly: false,
                identityStatus: "not_reached",
                syntheticIdentity: false,
                blockers: [
                  {
                    stage: "binding",
                    message: "RecognitionType C 尚未配置可解析的下游绑定",
                  },
                ],
                result: {
                  recognition: { status: "recognized", recognitionType: "C" },
                },
              }),
            ),
          );
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
        });
      }),
    );
    authStore.setToken("rules-token");
    renderRecognitionCard("recognitionTypes", "C");
    await userEvent.click(
      await screen.findByRole("tab", { name: "完整流程检查" }),
    );
    await screen.findByRole("heading", { name: "检查已发布配置" });
    const user = userEvent.setup();
    await screen.findByLabelText("完整流程来源资源库");
    await user.click(screen.getByRole("button", { name: "运行完整流程检查" }));
    expect(await screen.findByText("缺失阶段")).toBeVisible();
    expect(screen.getByText(/尚未配置可解析的下游绑定/)).toBeVisible();
    expect(screen.getByText("受阻")).toBeVisible();
  });
});

describe("Rules local-test result readability", () => {
  it("leads with 结论/实际输出/原因/下一步 and keeps technical facts in diagnostics", async () => {
    vi.stubGlobal(
      "fetch",
      stubRulesRoutes(() => new Response(JSON.stringify(analysisPayload()))),
    );
    authStore.setToken("rules-token");
    renderRecognitionCard("recognitionRules", "rule-c");
    await userEvent.click(await screen.findByRole("tab", { name: "单项测试" }));
    const runButton = await screen.findByRole("button", {
      name: "测试该识别规则",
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
    expect(article.textContent).toContain("规则在提交路径上匹配");
    // family, candidate state and the call counters live behind one closed
    // diagnostics disclosure — still complete, never first in the reading.
    const diagnostics = article.querySelector(
      ".mf-rules-object-test-diagnostics",
    ) as HTMLDetailsElement | null;
    expect(diagnostics).not.toBeNull();
    expect(diagnostics?.open).toBe(false);
    expect(diagnostics?.querySelector("summary")?.textContent).toBe("诊断信息");
    const diagnosticsText = diagnostics?.textContent ?? "";
    expect(diagnosticsText).toContain("recognitionRules");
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
