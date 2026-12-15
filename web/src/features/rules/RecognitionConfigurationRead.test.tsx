import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";
import {
  fetchRecognitionConfiguration,
  fetchRecognitionConfigurations,
} from "../../shared/api/api-client";
import { rulesPayload } from "../../entities/rules/rules-workspace.test";
import { renderApp } from "../../../tests/utils";

const endpoint = "/api/operations/rules/recognition-configurations";
const active = rulesPayload.active;
const row = { id: "show.A+1", name: "剧集识别", enabled: true };
const object = {
  ...row,
  description: "旧条件说明",
  matches: [],
  bindingState: "unbound",
  policies: {
    metadataPolicy: null,
    namingPolicy: null,
    classificationPolicy: null,
    organizePolicy: null,
  },
  destination: { state: "unconfigured", library: null },
};

const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status });

const listPayload = (items: unknown, canManage = true) => ({
  active,
  canManage,
  hasMore: false,
  nextAfter: null,
  items,
});

function stubFetch(
  options: {
    readonly items?: readonly unknown[];
    readonly detail?: (id: string) => Response | Promise<Response>;
    readonly list?: (url: string) => Response | undefined;
  } = {},
) {
  const items = options.items ?? [row];
  const fetchImpl = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(`${endpoint}?limit=`)) {
        return options.list?.(url) ?? json(listPayload(items));
      }
      if (url.startsWith(`${endpoint}?id=`)) {
        const requested = decodeURIComponent(
          url.slice(`${endpoint}?id=`.length),
        );
        const match = items.find(
          (item) =>
            typeof item === "object" &&
            item !== null &&
            (item as { id?: string }).id === requested,
        );
        if (options.detail !== undefined) return options.detail(requested);
        if (match === undefined)
          return json({ error: { code: "not_found" } }, 404);
        return json({
          active,
          object: {
            ...object,
            id: (match as { id: string }).id,
            name: (match as { name: string }).name,
          },
        });
      }
      if (url === "/api/auth/status") {
        return json({
          authenticated: true,
          account: { username: "viewer", principalId: "viewer" },
        });
      }
      if (url.includes("/form-authority") || url.includes("/objects/")) {
        return json({ principal_id: "viewer" });
      }
      void init;
      return json({ principal_id: "viewer" });
    },
  );
  vi.stubGlobal("fetch", fetchImpl);
  return fetchImpl;
}

afterEach(() => {
  cleanup();
  authStore.clearToken();
  authStore.clearEntryNotice();
  vi.unstubAllGlobals();
});

describe("识别配置读取与查看", () => {
  it("encodes exact IDs and rejects malformed list rows", async () => {
    const fetchImpl = vi.fn(async () => json({ active, object }));
    const result = await fetchRecognitionConfiguration(
      "viewer",
      row.id,
      fetchImpl,
    );
    expect(fetchImpl).toHaveBeenCalledWith(
      `${endpoint}?id=show.A%2B1`,
      expect.objectContaining({ method: "GET" }),
    );
    expect(result).toMatchObject({ ok: true, model: { object } });
    for (const invalid of ["A/1", "A\\1", "A\u0000", "a".repeat(65)]) {
      await expect(
        fetchRecognitionConfiguration("viewer", invalid, fetchImpl),
      ).resolves.toMatchObject({ ok: false, code: "invalid_request" });
    }
    const duplicate = vi.fn(async () => json({ active, items: [row, row] }));
    await expect(
      fetchRecognitionConfigurations("viewer", { limit: 100 }, duplicate),
    ).resolves.toMatchObject({ ok: false, code: "malformed_response" });
  });

  it("opens a view over the list address and keeps every legal identity", async () => {
    const identities = [
      { id: "123", name: "Numeric" },
      { id: "..", name: "Reserved" },
      { id: '"2026"', name: "Quoted" },
      { id: "特别篇", name: "Special" },
      { id: "show.A+1", name: "Punctuated" },
    ];
    const items = identities.map((item) => ({ ...item, enabled: true }));
    const fetchImpl = stubFetch({ items });
    authStore.setToken("viewer");
    const { router } = renderApp("/rules");
    const user = userEvent.setup();
    for (const identity of identities) {
      await user.click(
        await screen.findByRole("button", {
          name: `查看 ${identity.name} · ${identity.id}`,
        }),
      );
      const card = await screen.findByRole("dialog", { name: "查看识别配置" });
      expect(within(card).getByLabelText("ID")).toHaveValue(identity.id);
      expect(within(card).getByLabelText("名称")).toHaveValue(identity.name);
      expect(router.state.location.pathname).toBe("/rules");
      expect(router.state.location.searchStr).toBe("");
      await user.click(within(card).getByRole("button", { name: "关闭查看" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(router.state.location.pathname).toBe("/rules");
    }
    const detailUrls = fetchImpl.mock.calls
      .map(([input]) => String(input))
      .filter((url) => url.startsWith(`${endpoint}?id=`));
    expect(detailUrls).toHaveLength(identities.length);
    expect(
      fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);
  });

  it("ignores the retired view query parameter and shows the list", async () => {
    stubFetch({ items: [row] });
    authStore.setToken("viewer");
    const { router } = renderApp("/rules?view=show.A%2B1");
    await screen.findByRole("button", { name: "查看 剧集识别 · show.A+1" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(router.state.location.searchStr).not.toContain("view="),
    );
  });

  it("shows the compact failure card, closes to the list and rereads on reopen", async () => {
    let attempts = 0;
    let fail = true;
    const fetchImpl = stubFetch({
      items: [row],
      detail: () => {
        attempts += 1;
        return fail
          ? json(
              {
                error: {
                  code: "service_unavailable",
                  message: "secret server error",
                },
              },
              503,
            )
          : json({ active, object });
      },
    });
    authStore.setToken("viewer");
    renderApp("/rules");
    await userEvent.click(
      await screen.findByRole("button", { name: "查看 剧集识别 · show.A+1" }),
    );
    const card = await screen.findByRole("dialog", { name: "查看识别配置" });
    const failure = await within(card).findByRole("alert");
    expect(failure).toHaveTextContent("加载失败");
    expect(failure).not.toHaveTextContent("secret server error");
    await userEvent.click(
      within(card).getByRole("button", { name: "关闭查看" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(attempts).toBe(1);
    fail = false;
    await userEvent.click(
      screen.getByRole("button", { name: "查看 剧集识别 · show.A+1" }),
    );
    const recovered = await screen.findByRole("dialog", {
      name: "查看识别配置",
    });
    expect(within(recovered).getByLabelText("ID")).toHaveValue("show.A+1");
    expect(attempts).toBe(2);
    expect(
      fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);
  });

  it("explains a missing object on the failed card and rereads the list after close", async () => {
    let listReads = 0;
    stubFetch({
      items: [row],
      list: () => {
        listReads += 1;
        return json(listPayload([row]));
      },
      detail: () => json({ error: { code: "not_found" } }, 404),
    });
    authStore.setToken("viewer");
    renderApp("/rules");
    await userEvent.click(
      await screen.findByRole("button", { name: "查看 剧集识别 · show.A+1" }),
    );
    const card = await screen.findByRole("dialog", { name: "查看识别配置" });
    expect(await within(card).findByRole("alert")).toHaveTextContent(
      "当前清单中没有这条识别配置",
    );
    expect(
      screen.getByRole("button", { name: "查看 剧集识别 · show.A+1" }),
    ).toBeVisible();
    await waitFor(() => expect(listReads).toBe(2));
    await userEvent.click(
      within(card).getByRole("button", { name: "关闭查看" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("hands a slow read through one compact loading card", async () => {
    let release!: (response: Response) => void;
    stubFetch({
      items: [row],
      detail: () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });
    authStore.setToken("viewer");
    renderApp("/rules");
    await userEvent.click(
      await screen.findByRole("button", { name: "查看 剧集识别 · show.A+1" }),
    );
    const compact = await screen.findByRole("dialog", {
      name: "查看识别配置",
    });
    expect(compact).toHaveClass("mf-recognition-opening-short");
    expect(within(compact).getByRole("status")).toHaveTextContent("加载中");
    const answeredAt = Date.now();
    await act(async () => release(json({ active, object })));
    await waitFor(
      () => expect(screen.getByLabelText("ID")).toHaveValue("show.A+1"),
      { timeout: 3_000 },
    );
    expect(Date.now() - answeredAt).toBeGreaterThanOrEqual(400);
    const readyShell = await screen.findByRole("dialog", {
      name: "查看识别配置",
    });
    expect(readyShell).toHaveClass("mf-recognition-opening-transition");
    await userEvent.click(
      within(readyShell).getByRole("button", { name: "关闭查看" }),
    );
  });

  it("sends an opening 401 to formal sign-in with the expired notice", async () => {
    stubFetch({
      items: [row],
      detail: () => json({ error: { code: "unauthorized" } }, 401),
    });
    authStore.setToken("viewer");
    renderApp("/rules");
    await userEvent.click(
      await screen.findByRole("button", { name: "查看 剧集识别 · show.A+1" }),
    );
    await waitFor(() => expect(authStore.getToken()).toBeNull());
    expect(authStore.getEntryNotice()).toMatchObject({
      title: "登录已过期",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the recognition inventory address stable after closing a view", async () => {
    stubFetch({ items: [row] });
    authStore.setToken("viewer");
    const { router } = renderApp("/rules");
    await userEvent.click(
      await screen.findByRole("button", { name: "查看 剧集识别 · show.A+1" }),
    );
    const card = await screen.findByRole("dialog", { name: "查看识别配置" });
    await userEvent.click(
      within(card).getByRole("button", { name: "关闭查看" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(router.state.location.pathname).toBe("/rules");
    expect(router.state.location.searchStr).toBe("");
  });
});
