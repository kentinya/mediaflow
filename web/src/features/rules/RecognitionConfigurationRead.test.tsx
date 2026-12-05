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
  destination: { state: "ambiguous", library: null },
};

const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status });

afterEach(() => {
  cleanup();
  authStore.clearToken();
  vi.unstubAllGlobals();
});

describe("新版识别配置读取", () => {
  it("encodes exact IDs, refuses invalid IDs and never accepts a mismatched read", async () => {
    const fetchImpl = vi.fn(async () => json({ active, object }));
    const result = await fetchRecognitionConfiguration(
      "viewer",
      row.id,
      fetchImpl,
    );
    expect(fetchImpl).toHaveBeenCalledWith(
      `${endpoint}/show.A%2B1`,
      expect.objectContaining({ method: "GET" }),
    );
    expect(result).toMatchObject({ ok: true, model: { object } });
    await expect(
      fetchRecognitionConfiguration("viewer", "another", fetchImpl),
    ).resolves.toMatchObject({
      ok: false,
      code: "malformed_response",
    });
    // Only an identity no published section can hold fails before a request:
    // a path separator, a NUL or an oversized ID. A legal published identity
    // such as ".." is a real object and travels as its own read.
    for (const invalid of ["A/1", "A\\1", "A\u0000", "a".repeat(65)]) {
      await expect(
        fetchRecognitionConfiguration("viewer", invalid, fetchImpl),
      ).resolves.toMatchObject({
        ok: false,
        code: "invalid_request",
      });
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const duplicate = vi.fn(async () => json({ active, items: [row, row] }));
    await expect(
      fetchRecognitionConfigurations("viewer", duplicate),
    ).resolves.toMatchObject({
      ok: false,
      code: "malformed_response",
    });
  });

  it("preserves numeric route IDs and reports an ambiguous target without choosing a library", async () => {
    const numeric = { ...row, id: "123" };
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/inventory")) return json(rulesPayload);
      if (url === endpoint) return json({ active, items: [numeric] });
      if (url === `${endpoint}/123`)
        return json({ active, object: { ...object, id: numeric.id } });
      return json({ principal_id: "viewer" });
    });
    vi.stubGlobal("fetch", fetchImpl);
    authStore.setToken("viewer");
    renderApp("/rules");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "查看 剧集识别 · 123" }),
    );
    const card = await screen.findByRole("dialog", { name: "查看识别配置" });
    expect(within(card).getByLabelText("ID")).toHaveValue("123");
    expect(within(card).getByLabelText("目标媒体库")).toHaveValue(
      "当前配置没有唯一的目标媒体库",
    );
    expect(within(card).queryByLabelText("库根目录")).toBeNull();
    expect(within(card).queryByRole("button", { name: "保存" })).toBeNull();
  });

  it("reads a published non-ASCII ID and keeps every sibling row visible", async () => {
    const renamed = { id: "特别篇", name: "Special", enabled: true };
    const indexed = [row, renamed];
    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.method ?? "GET").toBe("GET");
        const url = String(input);
        if (url.endsWith("/inventory"))
          return json({ ...rulesPayload, active });
        if (url === endpoint) return json({ active, items: indexed });
        if (url === `${endpoint}/${encodeURIComponent(renamed.id)}`)
          return json({
            active,
            object: { ...object, id: renamed.id, name: renamed.name },
          });
        return json({ principal_id: "viewer" });
      },
    );
    vi.stubGlobal("fetch", fetchImpl);
    authStore.setToken("viewer");
    renderApp("/rules");
    // Both rows stay readable: one legal ID never fails the whole aggregate.
    await screen.findByRole("button", { name: "查看 Special · 特别篇" });
    expect(
      screen.getByRole("button", { name: "查看 剧集识别 · show.A+1" }),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "查看 Special · 特别篇" }),
    );
    const card = await screen.findByRole("dialog", { name: "查看识别配置" });
    expect(within(card).getByLabelText("ID")).toHaveValue("特别篇");
    expect(within(card).getByLabelText("名称")).toHaveValue("Special");
    const detailCalls = fetchImpl.mock.calls
      .map(([input]) => String(input))
      .filter((url) => url.startsWith(`${endpoint}/`));
    expect(detailCalls).toEqual([
      `${endpoint}/${encodeURIComponent("特别篇")}`,
    ]);
    expect(
      fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);
  });

  it("keeps reserved punctuation IDs exact instead of refusing a legal row", async () => {
    const reserved = { id: "..", name: "Reserved", enabled: true };
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/inventory")) return json({ ...rulesPayload, active });
      if (url === endpoint) return json({ active, items: [reserved] });
      if (url === `${endpoint}/..` || url === `${endpoint}/%2E%2E`)
        return json({
          active,
          object: { ...object, id: reserved.id, name: reserved.name },
        });
      return json({ principal_id: "viewer" });
    });
    vi.stubGlobal("fetch", fetchImpl);
    authStore.setToken("viewer");
    renderApp("/rules");
    await userEvent.click(
      await screen.findByRole("button", { name: "查看 Reserved · .." }),
    );
    const card = await screen.findByRole("dialog", { name: "查看识别配置" });
    expect(within(card).getByLabelText("ID")).toHaveValue("..");
    expect(within(card).getByLabelText("名称")).toHaveValue("Reserved");
  });

  it("a slow response from the previous principal cannot populate the new principal's card", async () => {
    let release!: (response: Response) => void;
    const earlier = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let details = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        expect(init?.method ?? "GET").toBe("GET");
        if (url.endsWith("/inventory")) return json(rulesPayload);
        if (url === endpoint) return json({ active, items: [row] });
        if (url === `${endpoint}/show.A%2B1`) {
          details += 1;
          if (details === 1) return earlier;
          return json({
            active,
            object: { ...object, name: "当前账号配置", description: "" },
          });
        }
        return json({ principal_id: authStore.getToken() });
      }),
    );
    authStore.setToken("viewer-a");
    renderApp("/rules?view=show.A%2B1");
    await waitFor(() => expect(details).toBe(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => authStore.setToken("viewer-b"));
    const card = await screen.findByRole("dialog", { name: "查看识别配置" });
    expect(within(card).getByLabelText("名称")).toHaveValue("当前账号配置");
    await act(async () => release(json({ active, object })));
    expect(within(card).getByLabelText("名称")).toHaveValue("当前账号配置");
    expect(within(card).getByLabelText("描述")).toHaveValue("");
  });

  it("rereads the same ID when the inventory observes a newer Active and keeps the old body labelled on failure", async () => {
    const nextActive = { status: "ACTIVE", version: 2, sequence: 2 };
    let details = 0;
    let failReread = true;
    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.method ?? "GET").toBe("GET");
        const url = String(input);
        if (url.endsWith("/inventory"))
          return json({
            ...rulesPayload,
            active: failReread ? nextActive : rulesPayload.active,
          });
        if (url === endpoint) return json({ active, items: [row] });
        if (url === `${endpoint}/show.A%2B1`) {
          details += 1;
          if (details === 1) return json({ active, object });
          if (failReread)
            return json({ error: { code: "service_unavailable" } }, 503);
          return json({
            active: nextActive,
            object: { ...object, name: "更新后的剧集识别" },
          });
        }
        if (url === "/api/auth/status")
          return json({ error: { code: "not_found" } }, 404);
        return json({ principal_id: "viewer" });
      },
    );
    vi.stubGlobal("fetch", fetchImpl);
    authStore.setToken("viewer");
    renderApp("/rules?view=show.A%2B1");
    const card = await screen.findByRole("dialog", { name: "查看识别配置" });
    expect(within(card).getByLabelText("名称")).toHaveValue("剧集识别");
    expect(within(card).getByLabelText("ID")).toHaveValue("show.A+1");
    // The inventory read reports a newer Active; the card keeps its exact ID
    // and body while the same detail GET runs again.
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(details).toBeGreaterThanOrEqual(2));
    // The card keeps its exact ID and last proven body; the failed same-ID
    // read is stated as no longer current instead of replacing it.
    const stale = await screen.findByRole("dialog", {
      name: "查看识别配置",
    });
    expect(within(stale).getByLabelText("名称")).toHaveValue("剧集识别");
    expect(within(stale).getByLabelText("ID")).toHaveValue("show.A+1");
    const notice = await within(stale).findByText(
      /当前卡片仍是 Active 版本 1（序号 1）/,
    );
    expect(notice.closest("[role='alert']")).toHaveTextContent(
      "重新读取这条识别配置失败。",
    );
    failReread = false;
    await userEvent.click(
      within(stale).getByRole("button", { name: "重新读取" }),
    );
    await waitFor(() =>
      expect(
        within(
          screen.getByRole("dialog", { name: "查看识别配置" }),
        ).getByLabelText("名称"),
      ).toHaveValue("更新后的剧集识别"),
    );
    const updated = screen.getByRole("dialog", { name: "查看识别配置" });
    await waitFor(() =>
      expect(
        within(updated).queryByText(/当前卡片仍是 Active 版本/),
      ).toBeNull(),
    );
    expect(within(updated).getByLabelText("ID")).toHaveValue("show.A+1");
    expect(details).toBeGreaterThanOrEqual(3);
    expect(
      fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);
  });

  it("follows the read failure entry when the same-ID reread finds the object removed", async () => {
    const nextActive = { status: "ACTIVE", version: 3, sequence: 3 };
    let details = 0;
    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.method ?? "GET").toBe("GET");
        const url = String(input);
        if (url.endsWith("/inventory"))
          return json({ ...rulesPayload, active: nextActive });
        if (url === endpoint) return json({ active, items: [row] });
        if (url === `${endpoint}/show.A%2B1`) {
          details += 1;
          if (details === 1) return json({ active, object });
          return json({ error: { code: "not_found" } }, 404);
        }
        if (url === "/api/auth/status")
          return json({ error: { code: "not_found" } }, 404);
        return json({ principal_id: "viewer" });
      },
    );
    vi.stubGlobal("fetch", fetchImpl);
    authStore.setToken("viewer");
    renderApp("/rules?view=show.A%2B1");
    const card = await screen.findByRole("dialog", { name: "查看识别配置" });
    expect(within(card).getByLabelText("名称")).toHaveValue("剧集识别");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(details).toBeGreaterThanOrEqual(2));
    const failure = await screen.findByRole("alert");
    expect(failure).toHaveTextContent("当前清单中没有这条识别配置。");
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(
      within(failure).getByRole("button", { name: "返回清单" }),
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(
      fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);
  });

  it("offers only a read after a transient failure and recovers the same ID", async () => {
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.method ?? "GET").toBe("GET");
        const url = String(input);
        if (url.endsWith("/inventory")) return json(rulesPayload);
        if (url === endpoint) return json({ active, items: [row] });
        if (url === `${endpoint}/show.A%2B1`) {
          attempts += 1;
          if (attempts === 1)
            return json(
              {
                error: {
                  code: "service_unavailable",
                  message: "secret server error",
                },
              },
              503,
            );
          return json({ active, object });
        }
        return json({ principal_id: "viewer" });
      }),
    );
    authStore.setToken("viewer");
    renderApp("/rules?view=show.A%2B1");
    const failure = await screen.findByRole("alert");
    expect(failure).toHaveTextContent("暂时无法读取识别配置。");
    expect(failure).not.toHaveTextContent("secret server error");
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(
      within(failure).getByRole("button", { name: "重新读取" }),
    );
    const card = await screen.findByRole("dialog", { name: "查看识别配置" });
    expect(within(card).getByLabelText("ID")).toHaveValue("show.A+1");
    expect(attempts).toBe(2);
  });
});
