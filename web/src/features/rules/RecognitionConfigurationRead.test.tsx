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
    for (const invalid of ["../A", "A\n", "A\r", "A/1"]) {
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
