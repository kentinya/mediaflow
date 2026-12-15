import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";
import { renderApp } from "../../../tests/utils";
import { rulesPayload } from "../../entities/rules/rules-workspace.test";
import {
  namingEditProjectionPayload,
  formAuthorityPayload,
} from "./rules-form-fixtures";

afterEach(() => {
  cleanup();
  authStore.clearToken();
  vi.unstubAllGlobals();
});

function localAnalysisPayload(
  overrides: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return {
    family: "recognitionTypes",
    objectId: "C",
    outcome: "valid",
    conclusion: "本地检查通过",
    applicability: "applicable",
    runtimeEligibility: "separate",
    readiness: null,
    result: {
      definition: { id: "C", name: "Movie naming" },
      associatedRules: [],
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

describe("RulesEditPage edit card", () => {
  it("opens the policy edit card with settings and its local test", async () => {
    const requests: { method: string; url: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        requests.push({ method, url });
        if (url.endsWith("/auth/principal"))
          return new Response(
            JSON.stringify({ principal_id: "rules-principal-a" }),
          );
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload));
        if (url.split("?")[0].endsWith("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        if (url.includes("/objects/namingPolicies/A"))
          return new Response(JSON.stringify(namingEditProjectionPayload));
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
        });
      }),
    );
    authStore.setToken("rules-token");
    renderApp("/rules/edit/namingPolicies/A");
    const dialog = await screen.findByRole("dialog", {
      name: "编辑命名规则 · Movie naming",
    });
    // The exact identity stays immutable and readable in the ID field.
    const idField = within(dialog).getByLabelText(/^ID/) as HTMLInputElement;
    expect(idField.value).toBe("A");
    expect(idField.readOnly).toBe(true);
    await userEvent.click(
      within(dialog).getByRole("tab", { name: "单项测试" }),
    );
    expect(
      await within(dialog).findByRole("button", { name: "测试该命名规则" }),
    ).toBeVisible();
    // Switching back preserves the form and does not submit anything.
    await userEvent.click(within(dialog).getByRole("tab", { name: "设置" }));
    expect(within(dialog).getByLabelText(/^名称/)).toHaveValue("Movie naming");
    expect(requests.every((request) => request.method === "GET")).toBe(true);
  });

  it("renders classification decisions as readable local-test explanations", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/auth/principal"))
          return new Response(
            JSON.stringify({ principal_id: "rules-principal-a" }),
          );
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload));
        if (url.split("?")[0].endsWith("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        if (url.includes("/objects/classificationPolicies/")) {
          const objectUrl = decodeURIComponent(
            url.split("/objects/classificationPolicies/")[1],
          );
          return new Response(
            JSON.stringify({
              family: "classificationPolicies",
              object: {
                id: objectUrl,
                name: "Movie classification",
                description: "",
                enabled: true,
                priority: 0,
                rules: [],
              },
              references: {
                total: 0,
                items: [],
                truncated: false,
                removalBlocked: false,
              },
              active: formAuthorityPayload.active,
              sideEffects: "none",
            }),
          );
        }
        if (url.includes("/analysis/")) {
          bodies.push(
            JSON.parse(String(init?.body)) as Record<string, unknown>,
          );
          return new Response(
            JSON.stringify(
              localAnalysisPayload({
                family: "classificationPolicies",
                objectId: "policy-a",
                outcome: "matched",
                conclusion: "分类规则命中:action-movie",
                result: {
                  status: "classified",
                  matchedRuleId: "action-movie",
                  mediaLibraryResolved: true,
                  relativePath: "电影/华语",
                  destinationContract: "media_library_path",
                  matchEvidence: ["genre matched"],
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
    renderApp("/rules/edit/classificationPolicies/policy-a");
    const dialog = await screen.findByRole("dialog", {
      name: "编辑分类规则 · Movie classification",
    });
    await userEvent.click(
      within(dialog).getByRole("tab", { name: "单项测试" }),
    );
    await within(dialog).findByRole("heading", { name: "分类预览" });
    // The typed identity sample belongs to the card and travels with the
    // exact candidate; the evidence leads with the actual matched rule and
    // the real destination while full JSON stays in diagnostics.
    await userEvent.click(within(dialog).getByLabelText("测试样本识别类型"));
    await userEvent.type(
      within(dialog).getByLabelText("测试样本识别类型"),
      "C",
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "测试该分类规则" }),
    );
    expect(await within(dialog).findByText(/分类规则命中/)).toBeVisible();
    expect(within(dialog).getByText("action-movie")).toBeVisible();
    expect(within(dialog).getByText("电影/华语")).toBeVisible();
    expect(within(dialog).getByText(/完整证据 JSON/)).toBeVisible();
    expect(bodies[0]).toMatchObject({
      candidate: {
        family: "classificationPolicies",
        objectId: "policy-a",
      },
      sample: {
        title: "The Matrix",
        mediaType: "movie",
        recognitionType: "C",
        year: 1999,
      },
    });
    // The classification sample never smuggles in naming-only fields.
    expect((bodies[0]?.sample as Record<string, unknown>).extension).toBe(
      undefined,
    );
    expect(
      bodies.some(
        (body) =>
          typeof body.liveMetadata === "boolean" && body.liveMetadata === false,
      ),
    ).toBe(true);
  });
});

describe("RulesEditPage classification save recovery", () => {
  const classificationAuthority = {
    ...formAuthorityPayload,
    mediaLibraries: [
      {
        id: "movies",
        name: "Movies",
        enabled: true,
        storageId: "media-target",
        rootPath: "/Media",
      },
    ],
    families: formAuthorityPayload.families.map((entry) =>
      entry.family === "classificationPolicies"
        ? {
            ...entry,
            fields: [
              "id",
              "name",
              "description",
              "enabled",
              "priority",
              "rules",
            ],
          }
        : entry,
    ),
  };

  it("states a refused Save and keeps the affected rule reachable on the full page", async () => {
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
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(classificationAuthority));
        if (url.split("?")[0].endsWith("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        if (url.includes("/objects/classificationPolicies/"))
          return new Response(
            JSON.stringify({
              family: "classificationPolicies",
              object: {
                id: "policy-a",
                name: "Policy A",
                description: "",
                enabled: true,
                priority: 0,
                rules: [
                  {
                    id: "rule-1",
                    name: "规则 1",
                    priority: 10,
                    enabled: true,
                    conditions: { mediaType: ["movie"] },
                    result: { path: ["电影"] },
                  },
                ],
              },
              references: {
                total: 0,
                items: [],
                truncated: false,
                removalBlocked: false,
              },
              active: formAuthorityPayload.active,
              sideEffects: "none",
            }),
          );
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
        });
      }),
    );
    authStore.setToken("rules-token");
    renderApp("/rules/edit/classificationPolicies/policy-a");
    await screen.findByRole("dialog", {
      name: "编辑分类规则 · Policy A",
    });
    const user = userEvent.setup();

    // The compact internal-rule list is the default state on the full page too.
    expect(screen.queryByLabelText("相对路径")).toBeNull();
    await user.click(screen.getByRole("button", { name: "编辑规则 1" }));
    const path = await screen.findByLabelText("相对路径");
    await user.clear(path);
    await user.type(path, "..");
    await user.click(screen.getByRole("button", { name: "应用" }));
    expect(screen.queryByLabelText("相对路径")).toBeNull();

    const mutatingBefore = calls.filter((call) => call.method !== "GET").length;
    await user.click(screen.getByRole("button", { name: "保存" }));

    // The page-level refusal names the closed rule, its retained error and the
    // correction route; nothing was sent to the server.
    expect(await screen.findByText(/有 1 条内部规则未通过校验/)).toBeVisible();
    expect(screen.getAllByText(/相对路径只能/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "修正规则 1" })).toBeVisible();
    expect(calls.filter((call) => call.method !== "GET").length).toBe(
      mutatingBefore,
    );

    // The correction route reopens the exact retained input.
    await user.click(screen.getByRole("button", { name: "修正规则 1" }));
    const reopened = await screen.findByLabelText("相对路径");
    expect(reopened).toHaveValue("..");
  });
});

describe("RulesEditPage object identity", () => {
  it("opens backend-legal IDs — plus, at, space and dot — on the same route", async () => {
    const requested: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requested.push(url);
        if (url.endsWith("/auth/principal"))
          return new Response(
            JSON.stringify({ principal_id: "rules-principal-a" }),
          );
        if (url.endsWith("/form-authority"))
          return new Response(JSON.stringify(formAuthorityPayload));
        if (url.split("?")[0].endsWith("/inventory"))
          return new Response(JSON.stringify(rulesPayload));
        if (url.includes("/objects/namingPolicies/"))
          return new Response(
            JSON.stringify({
              ...namingEditProjectionPayload,
              object: {
                ...namingEditProjectionPayload.object,
                id: decodeURIComponent(
                  url.split("/objects/namingPolicies/")[1],
                ),
              },
            }),
          );
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
        });
      }),
    );
    authStore.setToken("rules-token");
    // Each route is the exact production deep-link shape: the ID arrives
    // percent-encoded exactly as a refresh/reconnect would deliver it.
    const cases: readonly [string, string][] = [
      ["/rules/edit/namingPolicies/proof%2Btype", "proof+type"],
      ["/rules/edit/namingPolicies/proof%40type", "proof@type"],
      ["/rules/edit/namingPolicies/proof%20type", "proof type"],
      ["/rules/edit/namingPolicies/proof.type", "proof.type"],
    ];
    for (const [route, expectedId] of cases) {
      cleanup();
      renderApp(route);
      const dialog = await screen.findByRole("dialog", {
        name: "编辑命名规则 · Movie naming",
      });
      // The decoded backend identity is what the immutable ID field holds.
      expect(
        (within(dialog).getByLabelText(/^ID/) as HTMLInputElement).value,
      ).toBe(expectedId);
      // The editor for this exact identity was requested; the object was
      // never swapped for a different one and no write happened.
      expect(
        requested.some((url) =>
          url.includes(
            `/objects/namingPolicies/${encodeURIComponent(expectedId)}`,
          ),
        ),
      ).toBe(true);
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
    }
    // Opening the editor never runs analysis, previews or writes.
    expect(
      requested.every(
        (url) => !url.includes("/analysis/") && !url.includes("/previews/"),
      ),
    ).toBe(true);
  });

  it("keeps the safe-rejection state for identities outside the backend contract", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 })),
    );
    authStore.setToken("rules-token");
    for (const route of [
      "/rules/edit/namingPolicies/proof%2Ftype",
      `/rules/edit/namingPolicies/${"a".repeat(65)}`,
      "/rules/edit/notAFamily/proof.type",
      "/rules/edit/recognitionTypes/C",
    ]) {
      cleanup();
      renderApp(route);
      expect(await screen.findByText("无法打开该对象")).toBeVisible();
      // The rejection is read-only for the rejected identity: no object
      // projection read travels for an ID the backend could never publish.
      const objectReads = vi
        .mocked(fetch)
        .mock.calls.map((call) => String(call[0]))
        .filter((url) => url.includes("/operations/rules/objects/"));
      expect(objectReads).toHaveLength(0);
      vi.mocked(fetch).mockClear();
    }
  });
});

describe("RulesEditPage single-item test after a second administrator publishes (B54-06)", () => {
  const v2Active = {
    ...formAuthorityPayload.active,
    revisionId: "33333333-3333-4333-8333-333333333333",
    revisionSequence: 2,
    version: 2,
    digest: "3".repeat(64),
  };
  const v2Authority = { ...formAuthorityPayload, active: v2Active };
  const v2Projection = {
    ...namingEditProjectionPayload,
    subjectDigest: "2".repeat(64),
    object: {
      ...namingEditProjectionPayload.object,
      description: "乙的新说明",
    },
    active: v2Active,
    formAuthority: v2Authority,
  };

  interface ConflictHarness {
    readonly puts: Record<string, unknown>[];
    readonly analyses: {
      expectedVersion: number;
      expectedRevisionId: string;
      values: Record<string, unknown>;
    }[];
    state: { projection: unknown; authority: unknown };
    /**
     * Serves the form-authority read from v2 while the object read still
     * reports v1 — one deliberately racing verification pass.
     */
    divergingReads: boolean;
  }

  function stubConflictJourney(): ConflictHarness {
    const harness: ConflictHarness = {
      puts: [],
      analyses: [],
      state: {
        projection: namingEditProjectionPayload,
        authority: formAuthorityPayload,
      },
      divergingReads: false,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const json = (payload: unknown, status = 200) =>
          new Response(JSON.stringify(payload), {
            status,
            headers: { "Content-Type": "application/json" },
          });
        const currentVersion = () => {
          const active = (
            harness.state.authority as { active: Record<string, unknown> }
          ).active;
          return (active.revisionSequence ?? active.version) as number;
        };
        if (url.endsWith("/auth/principal"))
          return json({ principal_id: "rules-principal-a" });
        if (method === "PUT") {
          const body = JSON.parse(String(init?.body)) as {
            expectedVersion?: unknown;
            submissionId: string;
          };
          harness.puts.push(
            JSON.parse(String(init?.body)) as Record<string, unknown>,
          );
          // The real persistence fence: a stale baseline is refused while
          // the current Active stays intact.
          if (body.expectedVersion !== currentVersion())
            return json(
              {
                state: "NOT_COMMITTED",
                submissionId: body.submissionId,
                failure: { code: "configuration_version_conflict" },
              },
              409,
            );
          return json({
            state: "COMMITTED",
            submissionId: body.submissionId,
            revisionId: "new-revision",
          });
        }
        if (url.includes("/analysis/")) {
          const body = JSON.parse(String(init?.body)) as {
            expectedVersion: number;
            expectedRevisionId: string;
            candidate: { values: Record<string, unknown> };
          };
          harness.analyses.push({
            expectedVersion: body.expectedVersion,
            expectedRevisionId: body.expectedRevisionId,
            values: body.candidate.values,
          });
          // The staged-candidate fence behaves like Save: a stale identity
          // produces the same 409 the reproduction reported.
          if (body.expectedVersion !== currentVersion())
            return json(
              { error: { code: "configuration_version_conflict" } },
              409,
            );
          return json(localAnalysisPayload({}));
        }
        if (url.endsWith("/form-authority")) {
          if (harness.divergingReads) return json(v2Authority);
          return json(harness.state.authority);
        }
        if (url.split("?")[0].endsWith("/inventory")) return json(rulesPayload);
        if (url.includes("/objects/namingPolicies/A")) {
          if (harness.divergingReads) return json(namingEditProjectionPayload);
          return json(harness.state.projection);
        }
        return json({ error: { code: "not_found" } }, 404);
      }),
    );
    return harness;
  }

  /** 甲 opens C at v1; the stub switches to乙's v2 Active before 甲 saves. */
  async function openAtV1(harness: ConflictHarness) {
    authStore.setToken("rules-token");
    renderApp("/rules/edit/namingPolicies/A");
    const dialog = await screen.findByRole("dialog", {
      name: "编辑命名规则 · Movie naming",
    });
    // Both reads have landed on v1; 乙 now publishes v2 through the API.
    harness.state.projection = v2Projection;
    harness.state.authority = v2Authority;
    return { dialog, user: userEvent.setup() };
  }

  it("shows the other publication before adoption without writing or testing", async () => {
    const harness = stubConflictJourney();
    const { dialog, user } = await openAtV1(harness);
    const form = within(dialog);
    await user.click(form.getByRole("button", { name: "保存" }));
    await user.click(await form.findByRole("button", { name: "重新读取" }));
    await user.click(await form.findByRole("button", { name: "查看当前值" }));
    expect(form.getByLabelText(/^说明/)).toHaveValue("乙的新说明");
    expect(form.getByRole("button", { name: "保存" })).toBeDisabled();
    await user.click(form.getByRole("button", { name: "采用当前值" }));
    expect(form.getByLabelText(/^说明/)).toHaveValue("乙的新说明");
    expect(harness.puts).toHaveLength(1);
    expect(harness.analyses).toHaveLength(0);
  });

  it("retains input and sends again only when an unchanged object is rechecked", async () => {
    const harness = stubConflictJourney();
    const { dialog, user } = await openAtV1(harness);
    harness.state.projection = {
      ...namingEditProjectionPayload,
      active: v2Active,
      formAuthority: v2Authority,
    };
    const form = within(dialog);
    await user.clear(form.getByLabelText(/^名称/));
    await user.type(form.getByLabelText(/^名称/), "retained");
    await user.click(form.getByRole("button", { name: "保存" }));
    await user.click(await form.findByRole("button", { name: "重新读取" }));
    expect(await form.findByText(/已核对当前配置/)).toBeVisible();
    expect(form.getByLabelText(/^名称/)).toHaveValue("retained");
    expect(harness.puts).toHaveLength(1);
    await user.click(form.getByRole("tab", { name: "单项测试" }));
    await user.click(form.getByRole("button", { name: "测试该命名规则" }));
    await waitFor(() =>
      expect(harness.analyses[0]).toMatchObject({
        expectedVersion: 2,
        expectedRevisionId: v2Active.revisionId,
        values: { name: "retained" },
      }),
    );
    await user.click(form.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(harness.puts).toHaveLength(2));
    expect(harness.puts[1]).toMatchObject({
      expectedVersion: 2,
      expectedDigest: v2Active.digest,
    });
  });

  it("does not pair an object and form authority from different publications", async () => {
    const harness = stubConflictJourney();
    const { dialog, user } = await openAtV1(harness);
    const form = within(dialog);
    await user.click(form.getByRole("button", { name: "保存" }));
    harness.state.projection = {
      ...namingEditProjectionPayload,
      active: v2Active,
    };
    await user.click(await form.findByRole("button", { name: "重新读取" }));
    expect(await form.findByText(/未能核对当前配置/)).toBeVisible();
    expect(form.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(harness.puts).toHaveLength(1);
    harness.state.projection = v2Projection;
    await user.click(form.getByRole("button", { name: "重新读取" }));
    await user.click(await form.findByRole("button", { name: "查看当前值" }));
    await user.click(form.getByRole("button", { name: "采用当前值" }));
    expect(form.getByLabelText(/^说明/)).toHaveValue("乙的新说明");
    expect(harness.puts).toHaveLength(1);
    expect(harness.analyses).toHaveLength(0);
  });
});
