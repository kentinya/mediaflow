import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";
import {
  fetchRecognitionConfiguration,
  fetchRecognitionConfigurations,
} from "../../shared/api/api-client";
import { rulesPayload } from "../../entities/rules/rules-workspace.test";
import { readRecognitionViewId } from "../../entities/rules/recognition-configuration";
import { renderApp } from "../../../tests/utils";

/** The exact ID a real address carries, read by the same workspace reader. */
function readViewIdFromAddress(address: string): string | null {
  const search = address.slice(address.indexOf("?") + 1);
  return readRecognitionViewId(new URLSearchParams(search));
}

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
      `${endpoint}?id=show.A%2B1`,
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

  it("preserves numeric route IDs and shows its unconfigured destination", async () => {
    const numeric = { ...row, id: "123" };
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/inventory")) return json(rulesPayload);
      if (url === endpoint) return json({ active, items: [numeric] });
      if (url === `${endpoint}?id=123`)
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
      "未选择媒体库",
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
        if (url === `${endpoint}?id=${encodeURIComponent(renamed.id)}`)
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
      .filter((url) => url.startsWith(`${endpoint}?`));
    expect(detailCalls).toEqual([
      `${endpoint}?id=${encodeURIComponent("特别篇")}`,
    ]);
    expect(
      fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);
  });

  it("round-trips every published identity from its row through the view address", async () => {
    // The list row, the `view` address and the detail GET carry one identity
    // each. `..` is data (never a path segment the browser can rewrite), a
    // literal-quote ID survives the router's own JSON quoting, and the +/.
    // punctuation stays part of the ID.
    const identities = [
      { id: "..", name: "Reserved" },
      { id: '"2026"', name: "Quoted" },
      { id: "特别篇", name: "Special" },
      { id: "show.A+1", name: "Punctuated" },
    ];
    const items = identities.map((item) => ({ ...item, enabled: true }));
    const committed = new Map<string, number>();
    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.method ?? "GET").toBe("GET");
        const url = String(input);
        if (url.endsWith("/inventory")) return json(rulesPayload);
        if (url === endpoint) return json({ active, items });
        if (url.startsWith(`${endpoint}?id=`)) {
          const requested = decodeURIComponent(
            url.slice(`${endpoint}?id=`.length),
          );
          const match = items.find((item) => item.id === requested);
          if (match === undefined)
            return json({ error: { code: "not_found" } }, 404);
          committed.set(requested, (committed.get(requested) ?? 0) + 1);
          return json({
            active,
            object: { ...object, id: match.id, name: match.name },
          });
        }
        if (url === "/api/auth/status")
          return json({
            authenticated: true,
            account: { username: "viewer", principalId: "viewer" },
          });
        return json({ principal_id: "viewer" });
      },
    );
    vi.stubGlobal("fetch", fetchImpl);
    authStore.setToken("viewer");
    const { router } = renderApp("/rules");
    const user = userEvent.setup();

    for (const identity of identities) {
      const rowEntry = await screen.findByRole("button", {
        name: `查看 ${identity.name} · ${identity.id}`,
      });
      await user.click(rowEntry);
      const card = await screen.findByRole("dialog", { name: "查看识别配置" });
      expect(within(card).getByLabelText("ID")).toHaveValue(identity.id);
      expect(within(card).getByLabelText("名称")).toHaveValue(identity.name);
      // The address carries exactly the identity the reader takes back, and
      // the browser never sees a `..` path segment.
      const address =
        router.history.location.pathname + router.history.location.search;
      expect(address.startsWith("/rules?")).toBe(true);
      expect(address).not.toContain("/..");
      expect(readViewIdFromAddress(address)).toBe(identity.id);

      // A real refresh restores the same object from its own address.
      router.history.back();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      void router.navigate({
        to: "/rules",
        search: { view: identity.id },
        replace: false,
      });
      const reopened = await screen.findByRole("dialog", {
        name: "查看识别配置",
      });
      expect(within(reopened).getByLabelText("ID")).toHaveValue(identity.id);
      await user.click(
        within(reopened).getByRole("button", { name: "关闭查看" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    // Every identity was read from exactly its own detail address, and no
    // card action wrote anything.
    expect([...committed.keys()].sort()).toEqual(
      identities.map((item) => item.id).sort(),
    );
    for (const count of committed.values())
      expect(count).toBeGreaterThanOrEqual(2);
    expect(
      fetchImpl.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method !== "GET",
      ),
    ).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps reserved punctuation IDs exact instead of refusing a legal row", async () => {
    const reserved = { id: "..", name: "Reserved", enabled: true };
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/inventory")) return json({ ...rulesPayload, active });
      if (url === endpoint) return json({ active, items: [reserved] });
      if (url === `${endpoint}?id=..`)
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
        if (url === `${endpoint}?id=show.A%2B1`) {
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

  it("does not show an older list on tab return after observing a publication, and allows a failed read to be retried", async () => {
    const nextActive = {
      ...active,
      version: active.version + 1,
      sequence: active.sequence + 1,
    };
    let workspaceActive = active;
    let reads = 0;
    let release!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/inventory"))
          return json({ ...rulesPayload, active: workspaceActive });
        if (url === endpoint) {
          reads += 1;
          if (reads === 1) return json({ active, items: [row] });
          if (reads === 2) return held;
          return json({ active: nextActive, items: [] });
        }
        if (url === "/api/auth/status")
          return json({ error: { code: "not_found" } }, 404);
        return json({ principal_id: "viewer" });
      }),
    );

    authStore.setToken("viewer");
    const { queryClient } = renderApp("/rules");
    await screen.findByRole("button", { name: "查看 剧集识别 · show.A+1" });
    const user = userEvent.setup();
    const tabs = within(screen.getByRole("navigation", { name: "规则分类" }));
    await user.click(tabs.getByRole("button", { name: "命名规则" }));
    workspaceActive = nextActive;
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => {
      expect(
        queryClient.getQueryData(["rules-workspace", "viewer"]),
      ).toMatchObject({ active: nextActive });
    });
    expect(reads).toBe(1);
    await user.click(tabs.getByRole("button", { name: "识别配置" }));
    const inventory = within(
      await screen.findByRole("region", { name: "识别配置" }),
    );
    expect(inventory.queryByText(row.name)).toBeNull();
    expect(inventory.queryByText("暂无识别配置。")).toBeNull();
    expect(await inventory.findByText("正在读取识别配置…")).toBeVisible();
    await act(async () => release(json({}, 503)));
    expect(await inventory.findByRole("alert")).toHaveTextContent(
      "暂时无法读取识别配置。",
    );
    expect(inventory.queryByRole("list")).toBeNull();
    await user.click(inventory.getByRole("button", { name: "重新读取" }));
    expect(await inventory.findByText("暂无识别配置。")).toBeVisible();
    expect(inventory.queryByRole("alert")).toBeNull();
  });

  it("does not carry the list into a new login for the same account", async () => {
    let reads = 0;
    let release!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/inventory")) return json(rulesPayload);
        if (url === endpoint) {
          reads += 1;
          return reads === 1 ? json({ active, items: [row] }) : held;
        }
        return json({ principal_id: "viewer" });
      }),
    );
    authStore.setToken("viewer");
    renderApp("/rules");
    await screen.findByRole("button", { name: "查看 剧集识别 · show.A+1" });
    act(() => authStore.setToken("viewer"));
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.queryByText(row.name)).toBeNull();
    await act(async () => release(json({ active, items: [] })));
    expect(await screen.findByText("暂无识别配置。")).toBeVisible();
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
        if (url === endpoint)
          return json({
            active: failReread ? nextActive : active,
            items: [row],
          });
        if (url === `${endpoint}?id=show.A%2B1`) {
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
    let removed = false;
    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.method ?? "GET").toBe("GET");
        const url = String(input);
        if (url.endsWith("/inventory"))
          return json({
            ...rulesPayload,
            active: removed ? nextActive : active,
          });
        if (url === endpoint)
          return json({
            active: removed ? nextActive : active,
            items: removed ? [] : [row],
          });
        if (url === `${endpoint}?id=show.A%2B1`) {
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
    removed = true;
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(details).toBeGreaterThanOrEqual(2));
    const failure = await screen.findByRole("alert");
    expect(failure).toHaveTextContent("当前清单中没有这条识别配置。");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).not.toBe("hidden");
    expect(document.querySelectorAll("[inert]")).toHaveLength(0);
    const back = within(failure).getByRole("button", { name: "返回清单" });
    await waitFor(() => expect(back).toHaveFocus());
    await userEvent.tab({ shift: true });
    expect(document.activeElement).not.toBe(back);
    await userEvent.tab();
    expect(back).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(
      fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);
  });

  it("shows 加载失败 in the same compact card, closes back to the list and rereads on reopen", async () => {
    let attempts = 0;
    let fail = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.method ?? "GET").toBe("GET");
        const url = String(input);
        if (url.endsWith("/inventory")) return json(rulesPayload);
        if (url === endpoint) return json({ active, items: [row] });
        if (url === `${endpoint}?id=show.A%2B1`) {
          attempts += 1;
          if (fail)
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
    // The ordinary read failure is the design's short state inside the card.
    const card = await screen.findByRole("dialog", { name: "查看识别配置" });
    const failure = await within(card).findByRole("alert");
    expect(failure).toHaveTextContent("加载失败");
    expect(failure).not.toHaveTextContent("secret server error");
    // The card keeps the compact stage class the design uses for a short read.
    const shell = card.closest(".mf-modal-card");
    expect(shell).toHaveClass("mf-recognition-opening-short");
    expect(shell).not.toHaveClass("mf-recognition-opening-transition");
    await userEvent.click(
      within(card).getByRole("button", { name: "关闭查看" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(attempts).toBe(1);
    // Only reopening from the list starts one new read.
    fail = false;
    await userEvent.click(
      screen.getByRole("button", { name: "查看 剧集识别 · show.A+1" }),
    );
    const recovered = await screen.findByRole("dialog", {
      name: "查看识别配置",
    });
    expect(within(recovered).getByLabelText("ID")).toHaveValue("show.A+1");
    expect(attempts).toBe(2);
  });

  it("opens a slow read as one compact loading card and hands the same card to the details", async () => {
    let resolveRead!: (response: Response) => void;
    const fetchImpl = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.method ?? "GET").toBe("GET");
        const url = String(input);
        if (url.endsWith("/inventory")) return json(rulesPayload);
        if (url === endpoint) return json({ active, items: [row] });
        if (url === `${endpoint}?id=show.A%2B1`)
          return new Promise<Response>((resolveDone) => {
            resolveRead = resolveDone;
          });
        return json({ principal_id: "viewer" });
      },
    );
    vi.stubGlobal("fetch", fetchImpl);
    authStore.setToken("viewer");
    renderApp("/rules?view=show.A%2B1");

    // The card is not painted before the reveal window elapses.
    await act(async () => {
      await new Promise((resolveDone) => setTimeout(resolveDone, 300));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    const compact = await screen.findByRole("dialog", {
      name: "查看识别配置",
    });
    expect(compact).toHaveClass("mf-recognition-opening-short");
    expect(compact).not.toHaveClass("mf-recognition-opening-transition");
    const status = await within(compact).findByRole("status");
    expect(status).toHaveTextContent("加载中");
    // The answer arrives; the loading state keeps its own two seconds and the
    // same shell then grows into the details.
    const answeredAt = Date.now();
    resolveRead(json({ active, object }));
    const ready = await screen.findByRole(
      "dialog",
      { name: "查看识别配置" },
      { timeout: 5_000 },
    );
    await waitFor(
      () => expect(within(ready).queryByLabelText("ID")).not.toBeNull(),
      { timeout: 5_000 },
    );
    expect(Date.now() - answeredAt).toBeGreaterThanOrEqual(1_500);
    const readyShell = screen.getByRole("dialog", { name: "查看识别配置" });
    expect(readyShell).toHaveClass("mf-recognition-opening-transition");
    expect(readyShell).not.toHaveClass("mf-recognition-opening-short");
    expect(document.querySelectorAll("[data-modal-card]")).toHaveLength(1);
    expect(within(ready).getByLabelText("名称")).toHaveValue("剧集识别");
    expect(
      fetchImpl.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method !== "GET",
      ),
    ).toHaveLength(0);
    await userEvent.click(
      within(ready).getByRole("button", { name: "关闭查看" }),
    );
  });

  it("reports 加载超时 at eight seconds and drops the answer that arrives later", async () => {
    let attempts = 0;
    const late: { resolve: ((response: Response) => void) | null } = {
      resolve: null,
    };
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/inventory")) return json(rulesPayload);
      if (url === endpoint) return json({ active, items: [row] });
      if (url === `${endpoint}?id=show.A%2B1`) {
        attempts += 1;
        return new Promise<Response>((resolveDone) => {
          late.resolve = resolveDone;
        });
      }
      return json({ principal_id: "viewer" });
    });
    vi.stubGlobal("fetch", fetchImpl);
    authStore.setToken("viewer");
    // An eight second deadline is exercised with a controlled clock; the real
    // read resolves only after the timeout so the late answer is observable.
    const start = Date.now();
    renderApp("/rules?view=show.A%2B1");
    const card = await screen.findByRole("dialog", {
      name: "查看识别配置",
    });
    // The reveal opens the compact loading card first.
    expect(within(card).getByRole("status")).toHaveTextContent("加载中");
    const timeout = await within(
      screen.getByRole("dialog", { name: "查看识别配置" }),
    ).findByRole("alert", undefined, { timeout: 10_000 });
    expect(timeout).toHaveTextContent("加载超时");
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(7_000);
    expect(elapsed).toBeLessThan(12_000);
    // The late answer cannot replace the timed-out card.
    late.resolve?.(json({ active, object }));
    await act(async () => {
      await new Promise((resolveDone) => setTimeout(resolveDone, 300));
    });
    const stillTimeout = screen.getByRole("dialog", {
      name: "查看识别配置",
    });
    expect(within(stillTimeout).queryByLabelText("ID")).toBeNull();
    expect(within(stillTimeout).getByRole("alert")).toHaveTextContent(
      "加载超时",
    );
    await userEvent.click(
      within(stillTimeout).getByRole("button", { name: "关闭查看" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(attempts).toBe(1);
  }, 20_000);

  it("names a missing object and a denied read exactly, with the list preserved", async () => {
    for (const outcome of ["missing", "forbidden"] as const) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.endsWith("/inventory")) return json(rulesPayload);
          if (url === endpoint) return json({ active, items: [row] });
          if (url === `${endpoint}?id=show.A%2B1`)
            return outcome === "missing"
              ? json({ error: { code: "not_found" } }, 404)
              : json({ error: { code: "forbidden" } }, 403);
          return json({ principal_id: "viewer" });
        }),
      );
      authStore.setToken("viewer");
      const view = renderApp("/rules?view=show.A%2B1");
      const failure = await screen.findByRole("alert");
      expect(failure).toHaveTextContent(
        outcome === "missing"
          ? "当前清单中没有这条识别配置。"
          : "当前账号无权查看识别配置。",
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      await userEvent.click(
        within(failure).getByRole("button", { name: "返回清单" }),
      );
      await waitFor(() =>
        expect(view.router.history.location.search).not.toContain("view="),
      );
      cleanup();
      authStore.clearToken();
      vi.unstubAllGlobals();
    }
  });

  it("clears a rejected principal when the card read answers 401", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/inventory")) return json(rulesPayload);
        if (url === endpoint) return json({ active, items: [row] });
        if (url === `${endpoint}?id=show.A%2B1`)
          return json({ error: { code: "unauthorized" } }, 401);
        return json({ principal_id: "viewer" });
      }),
    );
    authStore.setToken("viewer");
    renderApp("/rules?view=show.A%2B1");
    // The rejected principal is cleared, which sends the operator back to the
    // sign-in boundary with this exact `view` address preserved.
    await waitFor(() => expect(authStore.getToken()).toBeNull());
  });

  it("opens a fast failure directly, without ever painting a loading mark", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/inventory")) return json(rulesPayload);
        if (url === endpoint) return json({ active, items: [row] });
        if (url === `${endpoint}?id=show.A%2B1`)
          return json({ error: { code: "service_unavailable" } }, 503);
        return json({ principal_id: "viewer" });
      }),
    );
    authStore.setToken("viewer");
    renderApp("/rules");
    await userEvent.click(
      await screen.findByRole("button", {
        name: "查看 剧集识别 · show.A+1",
      }),
    );
    const card = await screen.findByRole("dialog", { name: "查看识别配置" });
    expect(await within(card).findByRole("alert")).toHaveTextContent(
      "加载失败",
    );
    // The compact stage carries no leaving mark and no handoff transition: the
    // failure was settled before the reveal window, so nothing flashed.
    expect(card).toHaveClass("mf-recognition-opening-short");
    expect(card).not.toHaveClass("mf-recognition-opening-transition");
    expect(
      card.querySelector(".mf-recognition-opening-status.is-leaving"),
    ).toBe(null);
  });

  it("keeps the picture the operator closed on when the answer arrives during the exit", async () => {
    let resolveHeld!: (response: Response) => void;
    const held = new Promise<Response>((resolveDone) => {
      resolveHeld = resolveDone;
    });
    let detailReads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/inventory")) return json(rulesPayload);
        if (url === endpoint) return json({ active, items: [row] });
        if (url === `${endpoint}?id=show.A%2B1`) {
          detailReads += 1;
          return detailReads === 1 ? held : json({ active, object });
        }
        return json({ principal_id: "viewer" });
      }),
    );
    authStore.setToken("viewer");
    renderApp("/rules");
    await userEvent.click(
      await screen.findByRole("button", {
        name: "查看 剧集识别 · show.A+1",
      }),
    );
    const loading = await screen.findByRole("dialog", {
      name: "查看识别配置",
    });
    expect(within(loading).getByRole("status")).toHaveTextContent("加载中");
    expect(loading).toHaveClass("mf-recognition-opening-short");
    await userEvent.click(
      within(loading).getByRole("button", { name: "关闭查看" }),
    );
    await act(async () => resolveHeld(json({ active, object })));
    expect(loading.closest(".mf-modal-layer-exiting")).not.toBeNull();
    expect(within(loading).queryByLabelText("ID")).toBeNull();
    expect(within(loading).getByRole("status")).toHaveTextContent("加载中");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByRole("button", { name: "查看 剧集识别 · show.A+1" }),
    ).toBeInTheDocument();
    expect(detailReads).toBe(1);
  });

  it("keeps the loading mark when a slow read settles before its minimum", async () => {
    let release!: (response: Response) => void;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/inventory")) return json(rulesPayload);
      if (url === endpoint) return json({ active, items: [row] });
      if (url === `${endpoint}?id=show.A%2B1`)
        return new Promise<Response>((resolveDone) => {
          release = resolveDone;
        });
      return json({ principal_id: "viewer" });
    });
    vi.stubGlobal("fetch", fetchImpl);
    authStore.setToken("viewer");
    renderApp("/rules?view=show.A%2B1");
    const card = await screen.findByRole("dialog", { name: "查看识别配置" });
    expect(await within(card).findByRole("status")).toHaveTextContent("加载中");
    release(json({ error: { code: "service_unavailable" } }, 503));
    const failure = await within(
      screen.getByRole("dialog", { name: "查看识别配置" }),
    ).findByRole("alert", undefined, { timeout: 5_000 });
    expect(failure).toHaveTextContent("加载失败");
    // The already painted mark leaves on the same card before the settled
    // state is the only thing on screen.
    await waitFor(() =>
      expect(
        document.querySelector(".mf-recognition-opening-status.is-leaving"),
      ).toBeNull(),
    );
    const shell = screen.getByRole("dialog", { name: "查看识别配置" });
    expect(shell).toHaveClass("mf-recognition-opening-short");
    expect(shell).not.toHaveClass("mf-recognition-opening-transition");
  });
});
