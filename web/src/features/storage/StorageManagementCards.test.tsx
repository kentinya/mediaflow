import { describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";
import { renderApp } from "../../../tests/utils";
import {
  CHECK_PASSED,
  INVENTORY_PATH,
  SMB_EDIT_PROJECTION,
  STORAGE_LOCAL,
  STORAGE_OPENLIST_ROOT,
  STORAGE_R2,
  STORAGE_SMB,
  TOKEN,
  commandCalls,
  commandInventoryPayload,
  deferredSave,
  detailPayload,
  errorPayload,
  fillLocalAdd,
  installStorageManagementTestHooks,
  inventoryPayload,
  jsonResponse,
  openAddDrawer,
  saveResponsePayload,
  storageCheckPosts,
  stubInventory,
  stubWorkspace,
} from "./storage-management-test-fixtures";

installStorageManagementTestHooks();

// ---------------------------------------------------------------------------
// Task 50.1 — centered cards, late-read fencing and row actions.
describe("Storage centered cards and row actions", () => {
  it("cancels a pending detail with Escape without opening a loading card or posting a check", async () => {
    let resolveDetail: (response: Response) => void = () => {};
    const detail = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
    const fetchMock = stubInventory([STORAGE_LOCAL]);
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source")) return detail;
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const invoker = await screen.findByRole("button", {
      name: "查看 Local source",
    });
    await userEvent.click(invoker);
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).endsWith("/storage/local-source"),
      ),
    ).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    await userEvent.keyboard("{Escape}");
    await act(async () =>
      resolveDetail(jsonResponse(detailPayload(STORAGE_LOCAL))),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(invoker).toHaveFocus();
    expect(storageCheckPosts(fetchMock)).toHaveLength(0);
  });

  it("withdraws the pending detail check when another storage is viewed", async () => {
    let resolveDetail: (response: Response) => void = () => {};
    const detail = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
    const fetchMock = stubInventory([STORAGE_LOCAL, STORAGE_OPENLIST_ROOT]);
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(
          inventoryPayload([STORAGE_LOCAL, STORAGE_OPENLIST_ROOT]),
        );
      }
      if (url.endsWith("/storage/local-source")) return detail;
      if (url.endsWith(`/storage/${STORAGE_OPENLIST_ROOT.id}`)) {
        return jsonResponse(
          detailPayload({ ...STORAGE_OPENLIST_ROOT, enabled: false }),
        );
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "查看 Local source" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "查看 OpenList root" }),
    );
    const current = await screen.findByRole("dialog", {
      name: "存储详情 OpenList root",
    });
    await act(async () =>
      resolveDetail(jsonResponse(detailPayload(STORAGE_LOCAL))),
    );
    expect(current).toBeVisible();
    expect(
      screen.queryByRole("dialog", { name: "存储详情 Local source" }),
    ).toBeNull();
    expect(storageCheckPosts(fetchMock)).toHaveLength(0);
  });

  it("reuses an in-flight check on reopen and fences its late result after close", async () => {
    let resolveCheck: (response: Response) => void = () => {};
    const checkResponse = new Promise<Response>((resolve) => {
      resolveCheck = resolve;
    });
    let detailReads = 0;
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source/check")) return checkResponse;
      if (url.endsWith("/storage/local-source")) {
        detailReads += 1;
        return jsonResponse(detailPayload(STORAGE_LOCAL));
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "查看 Local source" }),
    );
    await screen.findByRole("dialog", { name: "存储详情 Local source" });
    await waitFor(() => expect(storageCheckPosts(fetchMock)).toHaveLength(1));
    await userEvent.click(screen.getByRole("button", { name: "关闭存储详情" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await userEvent.click(
      screen.getByRole("button", { name: "查看 Local source" }),
    );
    const reopened = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });
    expect(within(reopened).getByText("基本信息")).toBeVisible();
    expect(within(reopened).queryByText("正在读取存储")).toBeNull();
    expect(detailReads).toBe(2);
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
    await userEvent.click(
      within(reopened).getByRole("button", { name: "关闭存储详情" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    resolveCheck(jsonResponse(CHECK_PASSED));
    await waitFor(() => expect(detailReads).toBe(3));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
  });

  it("does not let a late old-session response change the new account", async () => {
    let resolveCheck: (response: Response) => void = () => {};
    const checkResponse = new Promise<Response>((resolve) => {
      resolveCheck = resolve;
    });
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source/check")) return checkResponse;
      if (url.endsWith("/storage/local-source")) {
        return jsonResponse(detailPayload(STORAGE_LOCAL));
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "查看 Local source" }),
    );
    await screen.findByRole("dialog", { name: "存储详情 Local source" });
    await waitFor(() => expect(storageCheckPosts(fetchMock)).toHaveLength(1));
    await userEvent.click(screen.getByRole("button", { name: "关闭存储详情" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    authStore.setToken("another-storage-principal");
    resolveCheck(jsonResponse({ error: { code: "unauthorized" } }, 401));
    await waitFor(() =>
      expect(authStore.getToken()).toBe("another-storage-principal"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(storageCheckPosts(fetchMock)).toHaveLength(1);
    expect(JSON.stringify(window.sessionStorage)).not.toContain(
      "mediaflow.storage.detail-check",
    );
  });

  it("lets a definitive 401 end the old request so the same account checks again", async () => {
    let checked = 0;
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source/check")) {
        checked += 1;
        if (checked === 1) {
          return jsonResponse({ error: { code: "unauthorized" } }, 401);
        }
        return jsonResponse(CHECK_PASSED);
      }
      if (url.endsWith("/storage/local-source")) {
        return jsonResponse(detailPayload(STORAGE_LOCAL));
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "查看 Local source" }),
    );
    await waitFor(() => expect(checked).toBe(1));
    // The rejected principal ends the session; the card leaves with it.
    await waitFor(() => expect(authStore.isRejected()).toBe(true));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // The same account signs in again and returns to Storage through a fresh
    // route mount (the real re-entry journey): re-opening the same storage
    // runs a fresh check instead of inheriting the ended request's state.
    authStore.setToken(TOKEN);
    cleanup();
    renderApp("/storage");
    await userEvent.click(
      await screen.findByRole("button", { name: "查看 Local source" }),
    );
    const reopened = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });
    await waitFor(() => expect(storageCheckPosts(fetchMock)).toHaveLength(2));
    await within(reopened).findByText("基本信息");
    await waitFor(() =>
      expect(within(reopened).queryByText("正在读取存储")).toBeNull(),
    );
  });

  it("leaves the list interactive until the complete Add form is ready", async () => {
    let resolveAuthority: (response: Response) => void = () => {};
    const authority = new Promise<Response>((resolve) => {
      resolveAuthority = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url === "/api/storages" && method === "GET") return authority;
        if (url.startsWith(INVENTORY_PATH)) {
          return jsonResponse(commandInventoryPayload([STORAGE_LOCAL]));
        }
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }),
    );
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const entry = await screen.findByRole("button", { name: "+ 添加存储" });
    await userEvent.click(entry);
    // The first half second stays silent, with the list still interactive: no
    // layer, no scroll lock, no inert background and focus still on the entry.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(entry.closest("[inert]")).toBeNull();
    expect(entry).toBeEnabled();
    expect(document.body.style.overflow).toBe("");
    expect(entry).toHaveFocus();
    // A slower read then paints the same entry's compact loading card, and
    // only then does the card take the keyboard: its close control is focused
    // inside the card, with the list behind it no longer interactive.
    const loading = await screen.findByRole("dialog", { name: "添加存储" });
    expect(within(loading).getByRole("status")).toHaveTextContent("加载中");
    expect(
      within(loading).getByRole("button", { name: "关闭添加存储" }),
    ).toHaveFocus();
    expect(document.body.style.overflow).toBe("hidden");
    // The compact card owns the interaction now: the page behind it is the
    // same list, and no other dialog was created for this entry.
    expect(screen.getAllByRole("dialog")).toEqual([loading]);

    resolveAuthority(
      jsonResponse({
        active: SMB_EDIT_PROJECTION.active,
        sideEffects: "none",
      }),
    );
    const card = await screen.findByRole("dialog", { name: "添加存储" });
    // The compact mark keeps its own minimum before the same card hands over
    // to the complete form: one card, the same surface, the mark leaving and
    // the real form entering, and no second card.
    await within(card).findByLabelText("名称 *", undefined, {
      timeout: 4_000,
    });
    expect(screen.getAllByRole("dialog")).toEqual([card]);
    expect(card.querySelector(".mf-storage-card-grid")).not.toBeNull();
    await waitFor(() => expect(within(card).queryByText("加载中")).toBeNull(), {
      timeout: 1_500,
    });
  });

  it("discards a late edit projection after switching to another object", async () => {
    let resolveFirst: (response: Response) => void = () => {};
    const first = new Promise<Response>((resolve) => {
      resolveFirst = resolve;
    });
    const secondProjection = {
      ...SMB_EDIT_PROJECTION,
      storage: {
        ...STORAGE_OPENLIST_ROOT,
        options: {
          baseUrl: "https://openlist.example",
          tokenEnv: "OPENLIST_TOKEN",
        },
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.startsWith(INVENTORY_PATH)) {
          return jsonResponse(
            commandInventoryPayload([STORAGE_SMB, STORAGE_OPENLIST_ROOT]),
          );
        }
        if (url.endsWith("/storages/nas-media/edit")) return first;
        if (url.endsWith("/storages/openlist-root/edit")) {
          return jsonResponse(secondProjection);
        }
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }),
    );
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    await userEvent.click(
      screen.getByRole("button", { name: "编辑 OpenList root" }),
    );
    const secondCard = await screen.findByRole("dialog", {
      name: "编辑存储 openlist-root",
    });
    expect(within(secondCard).getByLabelText("名称 *")).toHaveValue(
      "OpenList root",
    );

    // The abandoned read resolves after the new object is ready: its values
    // and fence must never replace the current intent.
    resolveFirst(jsonResponse(SMB_EDIT_PROJECTION));
    await waitFor(() =>
      expect(within(secondCard).getByLabelText("名称 *")).toHaveValue(
        "OpenList root",
      ),
    );
    expect(
      screen.queryByRole("dialog", { name: "编辑存储 nas-media" }),
    ).toBeNull();
  });

  it("opens the row Copy action from the keyboard and restores its focus on Escape", async () => {
    stubWorkspace({ items: [STORAGE_LOCAL] });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const edit = await screen.findByRole("button", {
      name: "编辑 Local source",
    });
    const copy = screen.getByRole("button", { name: "复制 Local source" });
    edit.focus();
    await userEvent.tab();
    expect(copy).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const form = await screen.findByRole("dialog", { name: "复制存储" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(form).not.toBeInTheDocument());
    expect(copy).toHaveFocus();
  });

  it("closes the detail card through the shared exit and returns to the invoker", async () => {
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
      }
      if (url.endsWith("/storage/local-source")) {
        return jsonResponse(detailPayload(STORAGE_LOCAL));
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const invoker = await screen.findByRole("button", {
      name: "查看 Local source",
    });
    await userEvent.click(invoker);
    const card = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });
    const detailReads = () =>
      (fetchMock.mock.calls as unknown as [string][]).filter(([url]) =>
        String(url).endsWith("/storage/local-source"),
      ).length;

    await userEvent.click(
      within(card).getByRole("button", { name: "关闭存储详情" }),
    );
    // A legal close first plays the shared exit: the card stays mounted on
    // the same locked background, and closing issues no further read.
    await waitFor(() =>
      expect(card.closest(".mf-modal-layer")).toHaveClass(
        "mf-modal-layer-exiting",
      ),
    );
    expect(
      screen.getByRole("dialog", { name: "存储详情 Local source" }),
    ).toBeVisible();
    expect(document.body.style.overflow).toBe("hidden");
    const readsBeforeExit = detailReads();

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.style.overflow).toBe("");
    expect(invoker).toHaveFocus();
    expect(detailReads()).toBe(readsBeforeExit);
  });

  it("closes the Add card through the shared exit on cancel without any command", async () => {
    const fetchMock = stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());

    await userEvent.click(form.getByRole("button", { name: "取消" }));
    const card = screen.getByRole("dialog", { name: "添加存储" });
    await waitFor(() =>
      expect(card.closest(".mf-modal-layer")).toHaveClass(
        "mf-modal-layer-exiting",
      ),
    );
    // An untouched Add form closes directly through the shared exit; there is
    // no draft decision to answer.
    expect(form.getByRole("button", { name: "取消" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull(),
    );
    // The layer's unmount restores focus to the invoking entry, which lands in
    // the same commit that removes the card.
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("id")).toBe(
        "mf-add-storage-button",
      ),
    );
    expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
  });

  it("hands an edited Add card to the independent confirmation", async () => {
    const fetchMock = stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    const name = form.getByLabelText("名称 *");
    await userEvent.type(name, "保留的存储名");
    await userEvent.click(form.getByRole("button", { name: "取消" }));

    const confirmation = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    expect(
      within(confirmation).getByRole("heading", { name: "放弃未保存的修改？" }),
    ).toBeVisible();
    expect(confirmation.querySelector("p, .mf-modal-body")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull();

    await userEvent.click(
      within(confirmation).getByRole("button", { name: "继续编辑" }),
    );
    const reopenedForm = within(
      await screen.findByRole("dialog", { name: "添加存储" }),
    );
    expect(reopenedForm.getByLabelText("名称 *")).toHaveValue("保留的存储名");

    await userEvent.clear(reopenedForm.getByLabelText("名称 *"));
    await userEvent.click(reopenedForm.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
  });

  it("keeps one checked Save while the successful close plays the shared exit", async () => {
    const deferred = deferredSave();
    const fetchMock = stubWorkspace({
      items: [STORAGE_LOCAL],
      onSave: () => deferred.result,
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "exit-save");
    await userEvent.click(form.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "保存" })).toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );

    deferred.release([200, saveResponsePayload({ id: "exit-save" })]);
    expect(await screen.findByText(/已添加存储/)).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull(),
    );
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("closes the detail card immediately under reduced motion", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.startsWith(INVENTORY_PATH)) {
          return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
        }
        if (url.endsWith("/storage/local-source")) {
          return jsonResponse(detailPayload(STORAGE_LOCAL));
        }
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }),
    );
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockReturnValue({ matches: true } as MediaQueryList),
    );
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const invoker = await screen.findByRole("button", {
      name: "查看 Local source",
    });
    await userEvent.click(invoker);
    const card = await screen.findByRole("dialog", {
      name: "存储详情 Local source",
    });

    await userEvent.click(
      within(card).getByRole("button", { name: "关闭存储详情" }),
    );
    // The reduced-motion preference closes without waiting for the exit.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(invoker).toHaveFocus();
  });
});

// ---------------------------------------------------------------------------
// Task 64.1 — one compact opening card for every read-only entry.
describe("Storage opening feedback", () => {
  const UNREFERENCED = { ...STORAGE_R2, enabled: true };

  it("shows no process in the first half second and hands the lifecycle card over in place", async () => {
    let resolveAuthority: (response: Response) => void = () => {};
    const authority = new Promise<Response>((resolve) => {
      resolveAuthority = resolve;
    });
    const fetchMock = stubWorkspace({
      items: [UNREFERENCED],
      detail: detailPayload(UNREFERENCED),
    });
    const innerFetch = fetchMock.getMockImplementation() as unknown as (
      input: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/storages" && (init?.method ?? "GET") === "GET") {
        return authority;
      }
      return innerFetch(input, init);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const actionEntry = await screen.findByLabelText("停用 R2 media");
    await userEvent.click(actionEntry);
    // Nothing is painted during the silent first half second.
    expect(screen.queryByRole("dialog")).toBeNull();

    // The same card reports the slow read and then the real confirmation.
    const loading = await screen.findByRole(
      "dialog",
      { name: "停用存储 R2 media" },
      { timeout: 3_000 },
    );
    expect(within(loading).getByRole("status")).toHaveTextContent("加载中");
    resolveAuthority(
      jsonResponse({
        active: SMB_EDIT_PROJECTION.active,
        sideEffects: "none",
      }),
    );
    await within(loading).findByRole(
      "button",
      { name: "确认停用" },
      { timeout: 4_000 },
    );
    expect(screen.getAllByRole("dialog")).toEqual([loading]);
    expect(within(loading).getByText(/共 \d+ 项库引用/)).toBeVisible();
  });

  it("lets a later entry replace a lifecycle opening that painted nothing", async () => {
    const fetchMock = stubWorkspace({
      items: [UNREFERENCED],
      detail: detailPayload(UNREFERENCED),
    });
    const innerFetch = fetchMock.getMockImplementation() as unknown as (
      input: string,
      init?: RequestInit,
    ) => Promise<Response>;
    // The lifecycle projection never answers, so its own card never paints.
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/storages/r2-media/edit")) {
        return new Promise<Response>(() => {});
      }
      return innerFetch(input, init);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const actionEntry = await screen.findByLabelText("停用 R2 media");
    await userEvent.click(actionEntry);
    // The silent stage mounts nothing, so the next entry can still replace it.
    expect(screen.queryByRole("dialog")).toBeNull();
    const add = await screen.findByRole("button", { name: "+ 添加存储" });
    await userEvent.click(add);

    // The Add form appears and remains the only card: the replaced intent
    // never paints a compact card or a confirmation over it.
    const form = await screen.findByRole(
      "dialog",
      { name: "添加存储" },
      { timeout: 3_000 },
    );
    expect(within(form).getByLabelText("名称 *")).toBeVisible();
    expect(screen.getAllByRole("dialog")).toEqual([form]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("returns a closed keyboard View to the entry it was opened from", async () => {
    const fetchMock = stubWorkspace({
      items: [UNREFERENCED],
      detail: detailPayload(UNREFERENCED),
    });
    const innerFetch = fetchMock.getMockImplementation() as unknown as (
      input: string,
      init?: RequestInit,
    ) => Promise<Response>;
    // The detail read is slow enough to paint the compact card.
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/storage/r2-media")) {
        await new Promise((resolveDone) => setTimeout(resolveDone, 900));
      }
      return innerFetch(input, init);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const view = await screen.findByRole("button", {
      name: "查看 R2 media",
    });
    const edit = screen.getByRole("button", { name: "编辑 R2 media" });
    view.focus();
    await userEvent.keyboard("{Enter}");
    // Silent stage: the list keeps its Tab order, so the entry this View was
    // opened from is not the focused control any more.
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.tab();
    expect(edit).toHaveFocus();

    const compact = await screen.findByRole(
      "dialog",
      { name: "查看存储" },
      { timeout: 3_000 },
    );
    expect(within(compact).getByRole("status")).toHaveTextContent("加载中");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The card was opened from 查看, not from whatever the list focused while
    // it was silent.
    expect(view).toHaveFocus();
  });

  it("reports a timed-out lifecycle read on the same compact card", async () => {
    const user = userEvent.setup();
    {
      const fetchMock = stubWorkspace({
        items: [UNREFERENCED],
        detail: detailPayload(UNREFERENCED),
      });
      const innerFetch = fetchMock.getMockImplementation() as unknown as (
        input: string,
        init?: RequestInit,
      ) => Promise<Response>;
      fetchMock.mockImplementation(
        async (input: string, init?: RequestInit) => {
          const url = String(input);
          if (url === "/api/storages" && (init?.method ?? "GET") === "GET") {
            return new Promise<Response>(() => {});
          }
          return innerFetch(input, init);
        },
      );
      authStore.setToken(TOKEN);
      renderApp("/storage");
      const actionEntry = await screen.findByLabelText("停用 R2 media");
      await user.click(actionEntry);
      await waitFor(
        () =>
          expect(
            screen.getByRole("dialog", { name: "停用存储 R2 media" }),
          ).toBeInTheDocument(),
        { timeout: 3_000 },
      );
      // The shared opening deadline expires while everything else settles.
      await new Promise((resolveDone) => setTimeout(resolveDone, 8_200));
      const compact = screen.getByRole("dialog", {
        name: "停用存储 R2 media",
      });
      expect(within(compact).getByRole("alert")).toHaveTextContent("加载超时");
      await userEvent.click(
        within(compact).getByRole("button", { name: "关闭" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(actionEntry).toHaveFocus();
      expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
    }
  }, 15_000);

  it("returns the reference block of a removal to the removal button", async () => {
    const fetchMock = stubWorkspace({ items: [STORAGE_LOCAL] });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const actionEntry = await screen.findByLabelText("移除配置 Local source");
    await userEvent.click(actionEntry);
    const blocked = await screen.findByRole("alertdialog", {
      name: "仍有启用的库引用 Local source",
    });
    expect(within(blocked).getByText(/Source.*已启用/)).toBeVisible();
    await userEvent.click(
      within(blocked).getByRole("button", { name: /^关闭$/ }),
    );
    await waitFor(() => expect(blocked).not.toBeInTheDocument());
    // The card is the removal opening, so focus returns to the action that started
    // it even though this row's removal never confirms.
    expect(actionEntry).toHaveFocus();
    expect(
      screen.getByRole("button", { name: "查看 Local source" }),
    ).not.toHaveFocus();
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).startsWith("/api/storages/") &&
          ["POST", "DELETE"].includes(
            (init as RequestInit | undefined)?.method ?? "GET",
          ),
      ),
    ).toBe(false);
  });

  it("returns a cancelled and a failed lifecycle card to its row action", async () => {
    let authorityAttempts = 0;
    const fetchMock = stubWorkspace({
      items: [UNREFERENCED],
      detail: detailPayload(UNREFERENCED),
    });
    const innerFetch = fetchMock.getMockImplementation() as unknown as (
      input: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/storages" && (init?.method ?? "GET") === "GET") {
        authorityAttempts += 1;
        if (authorityAttempts === 2) {
          return jsonResponse(errorPayload("service_unavailable"), 503);
        }
      }
      return innerFetch(input, init);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const actionEntry = await screen.findByLabelText("停用 R2 media");
    await userEvent.click(actionEntry);
    const card = await screen.findByRole("dialog", {
      name: "停用存储 R2 media",
    });
    await userEvent.click(within(card).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(card).not.toBeInTheDocument());
    expect(actionEntry).toHaveFocus();

    await userEvent.click(actionEntry);
    const failed = await screen.findByRole("dialog", {
      name: "停用存储 R2 media",
    });
    await within(failed).findByRole("alert");
    expect(within(failed).getByRole("alert")).toHaveTextContent("加载失败");
    await userEvent.click(within(failed).getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(failed).not.toBeInTheDocument());
    expect(actionEntry).toHaveFocus();
  });

  it("keeps the closing Add card on its loading mark when the answer arrives", async () => {
    let resolveAuthority: (response: Response) => void = () => {};
    const authority = new Promise<Response>((resolve) => {
      resolveAuthority = resolve;
    });
    const fetchMock = stubWorkspace({
      items: [UNREFERENCED],
      detail: detailPayload(UNREFERENCED),
    });
    const innerFetch = fetchMock.getMockImplementation() as unknown as (
      input: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/storages" && (init?.method ?? "GET") === "GET") {
        return authority;
      }
      return innerFetch(input, init);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const entry = await screen.findByRole("button", { name: "+ 添加存储" });
    // A controlled clock separates the reveal point from the exit window: the
    // answer arrives while the compact card is still waiting for its minimum,
    // and the operator closes inside the last stretch of that wait.
    vi.useFakeTimers();
    try {
      fireEvent.click(entry);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      const compact = screen.getByRole("dialog", { name: "添加存储" });
      expect(within(compact).getByRole("status")).toHaveTextContent("加载中");
      await act(async () => {
        resolveAuthority(
          jsonResponse({
            active: SMB_EDIT_PROJECTION.active,
            sideEffects: "none",
          }),
        );
        await vi.advanceTimersByTimeAsync(300);
      });
      // The compact card is still inside its minimum when the answer waits.
      expect(screen.queryByLabelText("名称 *")).toBeNull();
      fireEvent.click(within(compact).getByRole("button", { name: "关闭" }));
      // The waiting answer reaches its handoff while the card is still fading
      // out. The withdrawn opening never turns it into the four-step form.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(140);
      });
      expect(screen.queryByLabelText("名称 *")).toBeNull();
      expect(screen.queryByRole("button", { name: "下一步" })).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    expect(screen.queryByLabelText("名称 *")).toBeNull();
    await waitFor(() => expect(entry).toHaveFocus());
    expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
  });

  it("keeps the closing View card on its loading mark when the detail arrives", async () => {
    let resolveDetail: (response: Response) => void = () => {};
    const detail = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
    const fetchMock = stubWorkspace({
      items: [UNREFERENCED],
      detail: detailPayload(UNREFERENCED),
    });
    const innerFetch = fetchMock.getMockImplementation() as unknown as (
      input: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/storage/r2-media")) return detail;
      return innerFetch(input, init);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const view = await screen.findByRole("button", { name: "查看 R2 media" });
    vi.useFakeTimers();
    try {
      fireEvent.click(view);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      const compact = screen.getByRole("dialog", { name: "查看存储" });
      expect(within(compact).getByRole("status")).toHaveTextContent("加载中");
      await act(async () => {
        resolveDetail(jsonResponse(detailPayload(UNREFERENCED)));
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(screen.queryByText("基本信息")).toBeNull();
      fireEvent.click(within(compact).getByRole("button", { name: "关闭" }));
      // The detail reaches its handoff while the card is still fading out:
      // the loading mark never hands over to the facts.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(140);
      });
      expect(screen.queryByText("基本信息")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    expect(screen.queryByText("基本信息")).toBeNull();
    await waitFor(() => expect(view).toHaveFocus());
    expect(storageCheckPosts(fetchMock, UNREFERENCED.id)).toHaveLength(0);
  }, 10_000);

  it("uses the unified card shell for View and puts Cancel before Confirm with a danger Remove button", async () => {
    let viewReadStarted = false;
    let resolveDetail: (response: Response) => void = () => {};
    const pendingDetail = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
    const fetchMock = stubWorkspace({
      items: [UNREFERENCED, STORAGE_LOCAL],
      detail: detailPayload(UNREFERENCED),
    });
    const innerFetch = fetchMock.getMockImplementation() as unknown as (
      input: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`/storage/${UNREFERENCED.id}`) && !viewReadStarted) {
        viewReadStarted = true;
        return pendingDetail;
      }
      if (url.endsWith(`/storage/${STORAGE_LOCAL.id}`)) {
        return jsonResponse(detailPayload(STORAGE_LOCAL));
      }
      return innerFetch(input, init);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const view = await screen.findByRole("button", { name: "查看 R2 media" });
    vi.useFakeTimers();
    try {
      fireEvent.click(view);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      const compactView = screen.getByRole("dialog", { name: "查看存储" });
      expect(compactView).toHaveClass(
        "mf-rules-form-card",
        "mf-unified-card",
        "mf-storage-detail-card",
        "mf-card-opening-compact",
      );
      await act(async () => {
        resolveDetail(jsonResponse(detailPayload(UNREFERENCED)));
        await vi.advanceTimersByTimeAsync(2_100);
      });
    } finally {
      vi.useRealTimers();
    }
    const settledView = await screen.findByRole("dialog", {
      name: "存储详情 R2 media",
    });
    expect(settledView).toHaveClass(
      "mf-rules-form-card",
      "mf-unified-card",
      "mf-storage-detail-card",
    );
    expect(settledView).not.toHaveClass("mf-card-opening-compact");
    await userEvent.click(
      within(settledView).getByRole("button", { name: /^关闭$/ }),
    );
    await waitFor(() => expect(settledView).not.toBeInTheDocument());

    await userEvent.click(await screen.findByLabelText("停用 R2 media"));
    const disableCard = await screen.findByRole("dialog", {
      name: "停用存储 R2 media",
    });
    const disableFooterButtons = Array.from(
      disableCard.querySelectorAll(".mf-modal-footer button"),
    );
    expect(disableFooterButtons).toHaveLength(2);
    expect(disableFooterButtons[0]).toHaveAccessibleName("取消");
    expect(disableFooterButtons[1]).toHaveAccessibleName("确认停用");
    expect(disableFooterButtons[0]).toHaveClass("mf-button-secondary");
    expect(disableFooterButtons[1]).toHaveClass("mf-button-primary");
    await userEvent.click(disableFooterButtons[0] as HTMLElement);
    await waitFor(() => expect(disableCard).not.toBeInTheDocument());

    await userEvent.click(await screen.findByLabelText("移除配置 R2 media"));
    const removeCard = await screen.findByRole("alertdialog", {
      name: "移除存储配置 R2 media",
    });
    const removeFooterButtons = Array.from(
      removeCard.querySelectorAll(".mf-modal-footer button"),
    );
    expect(removeFooterButtons).toHaveLength(2);
    expect(removeFooterButtons[0]).toHaveAccessibleName("取消");
    expect(removeFooterButtons[1]).toHaveAccessibleName("确认移除");
    expect(removeFooterButtons[0]).toHaveClass("mf-button-secondary");
    expect(removeFooterButtons[1]).toHaveClass("mf-button-danger");
    expect(removeFooterButtons[1]).not.toHaveClass("mf-button-secondary");
    await userEvent.click(removeFooterButtons[0] as HTMLElement);
    await waitFor(() => expect(removeCard).not.toBeInTheDocument());

    await userEvent.click(await screen.findByLabelText("停用 Local source"));
    const blocked = await screen.findByRole("alertdialog", {
      name: "仍有启用的库引用 Local source",
    });
    const blockedButton = within(blocked).getByRole("button", {
      name: /^关闭$/,
    });
    expect(blockedButton).toHaveClass("mf-button-primary");
    await userEvent.click(blockedButton);
    await waitFor(() => expect(blocked).not.toBeInTheDocument());
    expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
    expect(commandCalls(fetchMock, "DELETE")).toHaveLength(0);
  }, 15_000);
});
