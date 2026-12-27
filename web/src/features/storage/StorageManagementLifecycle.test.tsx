import { describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";
import { renderApp } from "../../../tests/utils";
import {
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
  formWriteResponse,
  installStorageManagementTestHooks,
  inventoryPayload,
  jsonResponse,
  observeStorageListEnd,
  openAddDrawer,
  saveResponsePayload,
  stubWorkspace,
} from "./storage-management-test-fixtures";

installStorageManagementTestHooks();

describe("Storage lifecycle actions", () => {
  async function finishCopySteps(copy: HTMLElement, id: string, name: string) {
    await userEvent.clear(within(copy).getByLabelText("存储 ID *"));
    await userEvent.type(within(copy).getByLabelText("存储 ID *"), id);
    await userEvent.clear(within(copy).getByLabelText("名称 *"));
    await userEvent.type(within(copy).getByLabelText("名称 *"), name);
    await userEvent.click(within(copy).getByRole("button", { name: "下一步" }));
    await userEvent.click(within(copy).getByRole("button", { name: "下一步" }));
    await userEvent.click(within(copy).getByRole("button", { name: "下一步" }));
  }

  it("opens Copy as the full four-step form over the current list", async () => {
    const fetchMock = stubWorkspace({ items: [STORAGE_SMB] });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const invoker = await screen.findByLabelText("复制 NAS 媒体");
    const row = screen.getByRole("listitem", { name: "NAS 媒体 · nas-media" });
    expect(
      within(row)
        .getAllByRole("button")
        .map((item) => item.textContent),
    ).toEqual(["查看", "编辑", "复制", "停用", "移除配置"]);
    expect(
      within(row).queryByRole("button", { name: /运行只读检查/ }),
    ).toBeNull();
    await userEvent.click(invoker);
    const copy = await screen.findByRole("dialog", { name: "复制存储" });
    expect(await within(copy).findByLabelText("存储 ID *")).toHaveValue(
      "nas-media-copy",
    );
    expect(within(copy).getByLabelText("名称 *")).toHaveValue(
      "NAS 媒体（副本）",
    );
    await userEvent.click(within(copy).getByRole("button", { name: "下一步" }));
    expect(within(copy).getByLabelText("根路径 *")).toHaveValue("media");
    expect(within(copy).getByLabelText("主机地址")).toHaveValue("nas.example");
    await userEvent.click(within(copy).getByRole("button", { name: "下一步" }));
    expect(within(copy).getByRole("checkbox", { name: /状态/ })).toBeDisabled();
    expect(
      within(copy).getByRole("checkbox", { name: /状态/ }),
    ).not.toBeChecked();
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "复制存储" })).toBeNull(),
    );
    expect(document.activeElement).toBe(invoker);
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).startsWith("/api/storages") &&
          ["POST", "PUT", "DELETE"].includes(
            (init as RequestInit | undefined)?.method ?? "GET",
          ),
      ),
    ).toHaveLength(0);
  });

  it("uses an unoccupied copy ID found outside the visible inventory page", async () => {
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (
        url.startsWith(INVENTORY_PATH) &&
        url.includes("q=nas-media-copy-2")
      ) {
        return jsonResponse(commandInventoryPayload([]));
      }
      if (url.startsWith(INVENTORY_PATH) && url.includes("q=nas-media-copy")) {
        return jsonResponse(
          commandInventoryPayload([
            { ...STORAGE_SMB, id: "nas-media-copy", name: "Hidden Copy" },
          ]),
        );
      }
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(commandInventoryPayload([STORAGE_SMB]));
      }
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/nas-media/edit")) {
        return jsonResponse(SMB_EDIT_PROJECTION);
      }
      return jsonResponse(detailPayload(STORAGE_SMB));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("复制 NAS 媒体"));
    const copy = await screen.findByRole("dialog", { name: "复制存储" });

    expect(await within(copy).findByLabelText("存储 ID *")).toHaveValue(
      "nas-media-copy-2",
    );
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).includes("q=nas-media-copy-2"),
      ),
    ).toBe(true);
  });

  it("publishes one disabled typed copy and confirms with a short toast", async () => {
    let submitted: Record<string, unknown> | null = null;
    const fetchMock = stubWorkspace({
      items: [STORAGE_SMB],
      onSave: (_method, body) => {
        submitted = body;
        return [
          200,
          saveResponsePayload({
            id: "nas-copy",
            name: "NAS Copy",
            enabled: false,
          }),
        ];
      },
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await userEvent.click(await screen.findByLabelText("复制 NAS 媒体"));
    const copy = await screen.findByRole("dialog", { name: "复制存储" });
    await finishCopySteps(copy, "nas-copy", "NAS Copy");
    await userEvent.click(within(copy).getByRole("button", { name: "保存" }));

    await waitFor(() => expect(submitted).not.toBeNull());
    expect(submitted).toMatchObject({
      candidate: {
        storageId: "nas-copy",
        name: "NAS Copy",
        type: "smb",
        rootPath: "media",
        enabled: false,
        options: {
          host: "nas.example",
          share: "media",
          usernameEnv: "MF_NAS_USER",
          passwordEnv: "MF_NAS_PASSWORD",
        },
      },
      expectedRevisionId: "rev-1",
      expectedVersion: 2,
      expectedDigest: "digest-1",
    });
    expect(await screen.findByText("已复制存储「NAS Copy」。")).toBeVisible();
    await waitFor(
      () => expect(screen.queryByText("已复制存储「NAS Copy」。")).toBeNull(),
      { timeout: 5000 },
    );
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith("/api/storages/nas-media/copy") &&
          (init as RequestInit | undefined)?.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it("confirms a new Storage once with a short toast and no banner", async () => {
    const fetchMock = stubWorkspace({
      items: [STORAGE_LOCAL],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "toast-added");
    await userEvent.click(form.getByRole("button", { name: "保存" }));

    // The confirmed receipt belongs to the values of the original click.
    expect(
      await screen.findByText("已添加存储「新的本地存储」。"),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "知道了" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "已保存" })).toBeNull();
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
    await waitFor(
      () =>
        expect(screen.queryByText("已添加存储「新的本地存储」。")).toBeNull(),
      { timeout: 5_000 },
    );
    expect(screen.queryByRole("heading", { name: "已保存" })).toBeNull();
  });

  it("keeps the confirmation and the footer stable while a Save is in flight", async () => {
    const held = deferredSave();
    const fetchMock = stubWorkspace({ onSave: () => held.result });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "stable-in-flight");
    const saveButton = form.getByRole("button", { name: "保存" });
    const summary = document.querySelector(".mf-files-drawer-summary");
    const summaryTop = summary?.getBoundingClientRect().top ?? 0;

    await userEvent.click(saveButton);
    // The in-flight primary action keeps its own text and width, stays
    // readable and simply refuses a second submission.
    expect(saveButton).toHaveTextContent("保存");
    expect(saveButton).not.toHaveTextContent("保存中");
    expect(saveButton).toBeEnabled();
    expect(saveButton).toHaveAttribute("aria-disabled", "true");
    expect(saveButton).not.toHaveAttribute("aria-busy");
    expect(
      document
        .querySelector(".mf-files-drawer-summary")
        ?.getBoundingClientRect().top ?? 0,
    ).toBe(summaryTop);

    held.release([200, saveResponsePayload({ name: "新的本地存储" })]);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull(),
    );
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("floats a known failure above the form and keeps the confirmed summary in place", async () => {
    const fetchMock = stubWorkspace({
      onSave: () => [400, errorPayload("invalid_request")],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "stable-failure");
    const summary = document.querySelector(".mf-files-drawer-summary");
    const summaryTop = summary?.getBoundingClientRect().top ?? 0;
    await userEvent.click(form.getByRole("button", { name: "保存" }));

    const failure = await form.findByLabelText("保存结果");
    expect(failure).toHaveClass("mf-storage-save-layer");
    expect(
      within(failure).getByText(/请修正名称、存储 ID、类型、根路径或连接参数/),
    ).toBeVisible();
    // The notice did not enter the scrolling body, so the confirmation did not
    // move and the footer kept the same enabled action text.
    expect(
      document
        .querySelector(".mf-files-drawer-summary")
        ?.getBoundingClientRect().top ?? 0,
    ).toBe(summaryTop);
    expect(form.getByRole("button", { name: "保存" })).toHaveTextContent(
      "保存",
    );
    expect(form.getByRole("button", { name: "保存" })).toBeEnabled();
    // Closing the notice keeps the input and the corrected candidate.
    await userEvent.click(
      within(failure).getByRole("button", { name: "关闭提示" }),
    );
    expect(form.queryByLabelText("保存结果")).toBeNull();
    await userEvent.click(form.getByRole("button", { name: /1\s*基本信息/ }));
    expect(form.getByLabelText("存储 ID *")).toHaveValue("stable-failure");
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("[Task64.2] closes a Copy after eight seconds even while its HTTP response is still held", async () => {
    let releaseSave: () => void = () => {};
    const saveGate = new Promise<[number, unknown]>((resolve) => {
      releaseSave = () => resolve([500, errorPayload("internal_error")]);
    });
    const fetchMock = stubWorkspace({
      items: [STORAGE_SMB],
      onSave: () => saveGate,
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await userEvent.click(await screen.findByLabelText("复制 NAS 媒体"));
    const copy = await screen.findByRole("dialog", { name: "复制存储" });
    await finishCopySteps(copy, "nas-copy-unknown", "NAS Copy Unknown");
    vi.useFakeTimers();
    fireEvent.click(within(copy).getByRole("button", { name: "保存" }));

    expect(within(copy).getByRole("button", { name: "保存" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(within(copy).queryByLabelText("保存结果")).toBeNull();
    expect(screen.queryByText("结果暂未确认，请刷新页面核对。")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8100);
    });
    vi.useRealTimers();
    const warning = screen.getByText("操作超时，请以实际页面为准");
    expect(warning.closest(".mf-storage-success-toast")).toHaveClass(
      "is-warning",
    );
    await waitFor(() => expect(copy).not.toBeInTheDocument());
    releaseSave();
    expect(screen.queryByText("有待核对的复制操作")).toBeNull();
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("updates only the correct page entry from the successor and highlights it once", async () => {
    let revision = "rev-1";
    let items: unknown[] = [STORAGE_SMB];
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/nas-media/edit")) {
        return jsonResponse(SMB_EDIT_PROJECTION);
      }
      if (url === "/api/storages/nas-media" && method === "PUT") {
        revision = "rev-2";
        items = [{ ...STORAGE_SMB, name: "NAS 媒体已更名" }];
        return formWriteResponse(
          saveResponsePayload({ name: "NAS 媒体已更名" }),
          200,
          init,
        );
      }
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(commandInventoryPayload(items, true, revision));
      }
      return jsonResponse(detailPayload(STORAGE_SMB));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const editTrigger = await screen.findByRole("button", {
      name: "编辑 NAS 媒体",
    });
    await userEvent.click(editTrigger);
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    await userEvent.clear(within(drawer).getByLabelText("名称 *"));
    await userEvent.type(
      within(drawer).getByLabelText("名称 *"),
      "NAS 媒体已更名",
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(within(drawer).getByRole("button", { name: "保存" }));

    // Only after the reread returns the successor is the one changed row
    // marked; no optimistic row was inserted and no other row carries a mark.
    const updated = await screen.findByText("NAS 媒体已更名");
    const row = updated.closest("[data-storage-row]");
    expect(row).not.toBeNull();
    expect(row).toHaveAttribute("data-updated", "true");
    expect(document.querySelectorAll("[data-updated='true']")).toHaveLength(1);
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url) === "/api/storages/nas-media" &&
          (init as RequestInit | undefined)?.method === "PUT",
      ),
    ).toHaveLength(1);

    // The mark is one bounded beat, not a persistent decoration.
    await waitFor(
      () =>
        expect(document.querySelectorAll("[data-updated='true']")).toHaveLength(
          0,
        ),
      { timeout: 4_000 },
    );
  });

  it(
    "shows success at exit while the reread is pending and marks the row once it lands",
    { timeout: 20_000 },
    async () => {
      let revision = "rev-1";
      let items: unknown[] = [STORAGE_SMB];
      let releaseReadback: () => void = () => {};
      let holdReadback = false;
      const readbackGate = new Promise<void>((resolve) => {
        releaseReadback = resolve;
      });
      const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url === "/api/storages" && method === "GET") {
          return jsonResponse({
            active: SMB_EDIT_PROJECTION.active,
            sideEffects: "none",
          });
        }
        if (url.endsWith("/api/storages/nas-media/edit")) {
          return jsonResponse(SMB_EDIT_PROJECTION);
        }
        if (url === "/api/storages/nas-media" && method === "PUT") {
          revision = "rev-2";
          items = [{ ...STORAGE_SMB, name: "NAS 媒体慢读名称" }];
          holdReadback = true;
          return formWriteResponse(
            saveResponsePayload({ name: "NAS 媒体慢读名称" }),
            200,
            init,
          );
        }
        if (url.startsWith(INVENTORY_PATH)) {
          if (holdReadback) await readbackGate;
          return jsonResponse(commandInventoryPayload(items, true, revision));
        }
        return jsonResponse(detailPayload(STORAGE_SMB));
      });
      vi.stubGlobal("fetch", fetchMock);
      authStore.setToken(TOKEN);
      renderApp("/storage");

      await userEvent.click(
        await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
      );
      const drawer = await screen.findByRole("dialog", {
        name: "编辑存储 nas-media",
      });
      await userEvent.clear(within(drawer).getByLabelText("名称 *"));
      await userEvent.type(
        within(drawer).getByLabelText("名称 *"),
        "NAS 媒体慢读名称",
      );
      await userEvent.click(
        within(drawer).getByRole("button", { name: "下一步" }),
      );
      await userEvent.click(
        within(drawer).getByRole("button", { name: "下一步" }),
      );
      await userEvent.click(
        within(drawer).getByRole("button", { name: "下一步" }),
      );
      await userEvent.click(
        within(drawer).getByRole("button", { name: "保存" }),
      );

      // The exit announces the confirmed write; the old list stays until the
      // held reread returns, with no optimistic row or highlight.
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(
        await screen.findByText("已保存存储「NAS 媒体慢读名称」。"),
      ).toBeVisible();
      expect(screen.getByText("NAS 媒体")).toBeVisible();
      expect(document.querySelectorAll("[data-updated='true']")).toHaveLength(
        0,
      );

      releaseReadback();
      const updated = await screen.findByText("NAS 媒体慢读名称");
      expect(updated.closest("[data-storage-row]")).toHaveAttribute(
        "data-updated",
        "true",
      );
      expect(document.querySelectorAll("[data-updated='true']")).toHaveLength(
        1,
      );
      expect(
        fetchMock.mock.calls.filter(
          ([url, init]) =>
            String(url) === "/api/storages/nas-media" &&
            (init as RequestInit | undefined)?.method === "PUT",
        ),
      ).toHaveLength(1);

      await waitFor(
        () =>
          expect(
            document.querySelectorAll("[data-updated='true']"),
          ).toHaveLength(0),
        { timeout: 5_000 },
      );
    },
  );

  it("replaces the list with its own failure state when the readback fails", async () => {
    let saveApplied = false;
    let failInventory = true;
    let inventoryReads = 0;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/nas-media/edit")) {
        return jsonResponse(SMB_EDIT_PROJECTION);
      }
      if (url === "/api/storages/nas-media" && method === "PUT") {
        saveApplied = true;
        return formWriteResponse(
          saveResponsePayload({ name: "保存后读回失败" }),
          200,
          init,
        );
      }
      if (url.startsWith(INVENTORY_PATH)) {
        inventoryReads += 1;
        if (!saveApplied) {
          return jsonResponse(commandInventoryPayload([STORAGE_SMB]));
        }
        if (failInventory) {
          return jsonResponse(errorPayload("service_unavailable"), 503);
        }
        return jsonResponse(
          commandInventoryPayload(
            [{ ...STORAGE_SMB, name: "保存后读回失败" }],
            true,
            "rev-2",
          ),
        );
      }
      return jsonResponse(detailPayload(STORAGE_SMB));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const editTrigger = await screen.findByRole("button", {
      name: "编辑 NAS 媒体",
    });
    await userEvent.click(editTrigger);
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    await userEvent.clear(within(drawer).getByLabelText("名称 *"));
    await userEvent.type(
      within(drawer).getByLabelText("名称 *"),
      "保存后读回失败",
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(within(drawer).getByRole("button", { name: "保存" }));

    // The confirmed write is still announced once when the card finishes
    // leaving; the failed list read replaces only the table with the in-page
    // failure and its list-only retry.
    expect(
      await screen.findByText("已保存存储「保存后读回失败」。"),
    ).toBeVisible();
    expect(await screen.findByText("清单读取失败")).toBeVisible();
    expect(screen.getByRole("heading", { name: "存储管理" })).toBeVisible();
    expect(screen.queryByText("NAS 媒体")).toBeNull();
    expect(screen.queryByText(/读取清单失败/)).toBeNull();
    expect(screen.queryByText(/读取清单超时/)).toBeNull();
    expect(screen.queryByText(/清单未更新，显示上次结果/)).toBeNull();
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url) === "/api/storages/nas-media" &&
          (init as RequestInit | undefined)?.method === "PUT",
      ),
    ).toHaveLength(1);

    // The explicit retry reads only the list; the next successful read
    // restores the real rows.
    failInventory = false;
    const readsBefore = inventoryReads;
    await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
    expect(await screen.findByText("保存后读回失败")).toBeVisible();
    expect(screen.queryByText("清单读取失败")).toBeNull();
    expect(inventoryReads).toBe(readsBefore + 1);
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url) === "/api/storages/nas-media" &&
          (init as RequestInit | undefined)?.method === "PUT",
      ),
    ).toHaveLength(1);
  });

  it("keeps one list-only retry for an explicit first read failure", async () => {
    let releaseRetry: () => void = () => {};
    const retryGate = new Promise<void>((resolve) => {
      releaseRetry = resolve;
    });
    let inventoryReads = 0;
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (!url.startsWith(INVENTORY_PATH)) {
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }
      inventoryReads += 1;
      if (inventoryReads === 1) {
        return jsonResponse(errorPayload("service_unavailable"), 504);
      }
      await retryGate;
      return jsonResponse(inventoryPayload([STORAGE_LOCAL]));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    // The explicit read failure keeps the page header and replaces only the
    // list with the failure and its list-only retry.
    expect(await screen.findByText("暂时无法读取存储清单。")).toBeVisible();
    expect(screen.getByRole("heading", { name: "存储管理" })).toBeVisible();
    expect(screen.queryByText("正在加载存储管理")).toBeNull();
    const add = screen.getByRole("button", { name: "+ 添加存储" });
    expect(add).toBeDisabled();
    expect(add).toHaveAttribute(
      "title",
      "暂时无法读取存储清单，暂不能添加存储。",
    );
    await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await waitFor(() => expect(inventoryReads).toBe(2));
    // The retry holds the same failure state and its disabled button while
    // exactly that list read is in flight.
    expect(screen.getByText("暂时无法读取存储清单。")).toBeVisible();
    expect(screen.getByRole("button", { name: "重新读取" })).toBeDisabled();
    releaseRetry();
    expect(await screen.findByText("Local source")).toBeVisible();
    expect(screen.queryByText("暂时无法读取存储清单。")).toBeNull();
    expect(screen.getByRole("button", { name: "+ 添加存储" })).toBeEnabled();
    expect(inventoryReads).toBe(2);
  });

  it("rebuilds again when the Active changes during the previous rebuild", async () => {
    const triggerContinuation = observeStorageListEnd();
    let firstPageReads = 0;
    let continuationReads = 0;
    const active = (revisionId: string) => ({
      revisionId,
      version: 3,
      revisionSequence: 2,
      status: "active",
    });
    const page = (index: number, revision: string) => ({
      ...STORAGE_LOCAL,
      id: `local-${index}`,
      name: index === 0 ? `Active ${revision} row` : `Local ${index}`,
    });
    const batch = (revision: string, indexes: number[]) => ({
      ...(inventoryPayload(
        indexes.map((index) => page(index, revision)),
      ) as Record<string, unknown>),
      active: active(revision),
      total: 5,
      matched: indexes.length,
      returned: indexes.length,
      truncated: indexes.length < 5,
      hasMore: indexes.length < 5,
      nextAfter: indexes.length < 5 ? "local-3" : null,
    });
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (!url.startsWith(INVENTORY_PATH)) {
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }
      const after = new URL(url, "http://test").searchParams.get("after");
      if (after === null) {
        firstPageReads += 1;
        const revision =
          firstPageReads === 1
            ? "rev-1"
            : firstPageReads === 2
              ? "rev-2"
              : "rev-3";
        return jsonResponse(batch(revision, [0, 1, 2, 3]));
      }
      continuationReads += 1;
      // The first rebuild is overtaken by another publish; the second rebuild
      // must restart instead of stitching either older batch.
      const revision = continuationReads === 1 ? "rev-2" : "rev-3";
      return jsonResponse(batch(revision, [4]));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("list", { name: "存储清单" });
    await triggerContinuation();
    await waitFor(
      () => {
        expect(firstPageReads).toBeGreaterThanOrEqual(3);
        expect(continuationReads).toBeGreaterThanOrEqual(3);
      },
      { timeout: 5_000 },
    );
    // Only the last, internally consistent Active is shown.
    expect(
      (await screen.findAllByText(/Active rev-3 row/)).length,
    ).toBeGreaterThan(0);
    expect(screen.queryAllByText("Active rev-1 row")).toHaveLength(0);
    expect(screen.queryAllByText("Active rev-2 row")).toHaveLength(0);
    expect(screen.getByRole("list", { name: "存储清单" })).toBeVisible();
  });

  it("keeps the retained table and offers one rebuild retry after its first batch fails", async () => {
    const triggerContinuation = observeStorageListEnd();
    let firstPageReads = 0;
    let continuationReads = 0;
    let failRebuild = true;
    const active = (revisionId: string) => ({
      revisionId,
      version: 3,
      revisionSequence: 2,
      status: "active",
    });
    const page = (index: number, revision: string) => ({
      ...STORAGE_LOCAL,
      id: `retry-${index}`,
      name: index === 0 ? `Retained ${revision} row` : `Retained ${index}`,
    });
    const batch = (revision: string, indexes: number[]) => ({
      ...(inventoryPayload(
        indexes.map((index) => page(index, revision)),
      ) as Record<string, unknown>),
      active: active(revision),
      total: 5,
      matched: indexes.length,
      returned: indexes.length,
      truncated: indexes.length < 5,
      hasMore: indexes.length < 5,
      nextAfter: indexes.length < 5 ? "retry-3" : null,
    });
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (!url.startsWith(INVENTORY_PATH)) {
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }
      const after = new URL(url, "http://test").searchParams.get("after");
      if (after === null) {
        firstPageReads += 1;
        if (firstPageReads === 1) {
          return jsonResponse(batch("rev-1", [0, 1, 2, 3]));
        }
        if (failRebuild) {
          failRebuild = false;
          return jsonResponse(errorPayload("service_unavailable"), 503);
        }
        return jsonResponse(batch("rev-2", [0, 1, 2, 3]));
      }
      continuationReads += 1;
      return jsonResponse(batch("rev-2", [4]));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("list", { name: "存储清单" });
    await triggerContinuation();
    // The changed second batch starts a rebuild; its first page fails, so the
    // retained table stays and the failed stage offers one explicit reread.
    expect(await screen.findByText("Retained rev-1 row")).toBeVisible();
    expect(
      await screen.findByText("清单重建失败，已读取的存储仍可查看。"),
    ).toBeVisible();
    const retry = screen.getByRole("button", { name: "重新加载" });
    expect(retry).toBeEnabled();

    await userEvent.click(retry);
    expect(
      (await screen.findAllByText("Retained rev-2 row")).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("Retained rev-1 row")).toBeNull();
    expect(screen.getByRole("list", { name: "存储清单" })).toBeVisible();
    expect(firstPageReads).toBeGreaterThanOrEqual(3);
    expect(continuationReads).toBeGreaterThanOrEqual(2);
  });

  it("keeps the published row out until the slow reread returns", async () => {
    let releaseRead: () => void = () => {};
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let saveApplied = false;
    let held = false;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/nas-media/edit")) {
        return jsonResponse(SMB_EDIT_PROJECTION);
      }
      if (url === "/api/storages/nas-media" && method === "PUT") {
        saveApplied = true;
        return formWriteResponse(
          saveResponsePayload({ name: "慢读后已保存" }),
          200,
          init,
        );
      }
      if (url.startsWith(INVENTORY_PATH)) {
        if (saveApplied) {
          if (!held) {
            held = true;
            await readGate;
          }
          return jsonResponse(
            commandInventoryPayload(
              [{ ...STORAGE_SMB, name: "慢读后已保存" }],
              true,
              "rev-2",
            ),
          );
        }
        return jsonResponse(commandInventoryPayload([STORAGE_SMB]));
      }
      return jsonResponse(detailPayload(STORAGE_SMB));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    await userEvent.clear(within(drawer).getByLabelText("名称 *"));
    await userEvent.type(
      within(drawer).getByLabelText("名称 *"),
      "慢读后已保存",
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(within(drawer).getByRole("button", { name: "保存" }));

    // The exit announces the confirmed write; the real row still waits for
    // its readback, so no optimistic row or highlight appears.
    await waitFor(() => expect(held).toBe(true));
    expect(
      await screen.findByText("已保存存储「慢读后已保存」。"),
    ).toBeVisible();
    expect(screen.queryByText("慢读后已保存", { selector: "td *" })).toBeNull();
    expect(screen.getByText("NAS 媒体")).toBeVisible();
    expect(document.querySelectorAll("[data-updated='true']")).toHaveLength(0);

    releaseRead();
    const updated = await screen.findByText("慢读后已保存");
    expect(updated.closest("[data-storage-row]")).toHaveAttribute(
      "data-updated",
      "true",
    );
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url) === "/api/storages/nas-media" &&
          (init as RequestInit | undefined)?.method === "PUT",
      ),
    ).toHaveLength(1);
  });

  it("shows no waiting line when the reread is fast", async () => {
    const fetchMock = stubWorkspace({
      items: [STORAGE_SMB],
      onSave: () => [200, saveResponsePayload({ name: "快速读取后已保存" })],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    await userEvent.clear(within(drawer).getByLabelText("名称 *"));
    await userEvent.type(
      within(drawer).getByLabelText("名称 *"),
      "快速读取后已保存",
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(
      within(drawer).getByRole("button", { name: "下一步" }),
    );
    await userEvent.click(within(drawer).getByRole("button", { name: "保存" }));

    expect(
      await screen.findByText("已保存存储「快速读取后已保存」。"),
    ).toBeVisible();
    // A cached or fast reread never inserts the waiting line at all.
    expect(screen.queryByText("正在更新清单。")).toBeNull();
    expect(screen.queryByText("已保存，正在更新清单。")).toBeNull();
    expect(commandCalls(fetchMock, "PUT")).toHaveLength(1);
  });

  it("keeps the stale Active recovery available when its reason is dismissed", async () => {
    const fetchMock = stubWorkspace({
      onSave: () => [409, errorPayload("configuration_version_conflict")],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "notice-closed");
    await userEvent.click(form.getByRole("button", { name: "保存" }));

    // The reread stage follows the design's hierarchy: the independent icon,
    // one bold title, the reason as body text, and the reread action below.
    const notice = await form.findByLabelText("保存结果");
    expect(notice).toBeVisible();
    expect(notice).toHaveClass("mf-offline-feedback");
    expect(notice).toHaveClass("mf-storage-form-feedback");
    expect(within(notice).getByText("保存失败", { exact: true }).tagName).toBe(
      "STRONG",
    );
    expect(
      within(notice).getByText(/Active 配置在打开表单后已变化/),
    ).toBeVisible();
    expect(within(notice).getByText("!", { exact: true })).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    await userEvent.click(
      within(notice).getByRole("button", { name: "关闭保存提示" }),
    );
    // Closing the notice removes its reason but never unlocks a second
    // submission: the read-only verification entry stays reachable and the
    // retained input is untouched.
    expect(form.queryByText(/Active 配置在打开表单后已变化/)).toBeNull();
    expect(form.getByText("保存结果", { exact: true })).toBeVisible();
    expect(form.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(form.getByRole("button", { name: "重新读取" })).toBeVisible();
    await userEvent.click(form.getByRole("button", { name: /1\s*基本信息/ }));
    expect(form.getByLabelText("存储 ID *")).toHaveValue("notice-closed");
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("[Task64.2] verifies a copy from its original receipt without resubmitting", async () => {
    let applied = false;
    let copyPosts = 0;
    let submittedId: string | undefined;
    const activeIdentity = () =>
      applied
        ? {
            revisionId: "rev-2",
            version: 4,
            revisionSequence: 3,
            status: "active",
            digest: "digest-2",
          }
        : SMB_EDIT_PROJECTION.active;
    const sourceProjection = () => ({
      ...SMB_EDIT_PROJECTION,
      active: activeIdentity(),
    });
    const targetProjection = () => ({
      ...SMB_EDIT_PROJECTION,
      storage: {
        ...SMB_EDIT_PROJECTION.storage,
        id: "nas-copy-unknown",
        name: "NAS Copy Unknown",
        enabled: false,
      },
      active: activeIdentity(),
    });
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/operations/storage-management/submission?")) {
        const submissionId = new URL(url, "http://test").searchParams.get(
          "submissionId",
        );
        return jsonResponse(
          submissionId === submittedId
            ? { state: "COMMITTED", submissionId, revisionId: "rev-2" }
            : { state: "UNRESOLVED", submissionId },
        );
      }
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: activeIdentity(),
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/nas-media/edit")) {
        return applied
          ? jsonResponse(errorPayload("storage_not_found"), 404)
          : jsonResponse(sourceProjection());
      }
      if (url.endsWith("/api/storages/nas-copy-unknown/edit")) {
        return applied
          ? jsonResponse(targetProjection())
          : jsonResponse(errorPayload("storage_not_found"), 404);
      }
      if (url.endsWith("/api/storages/nas-media/copy") && method === "POST") {
        copyPosts += 1;
        applied = true;
        submittedId = JSON.parse(String(init?.body)).submissionId;
        return jsonResponse(errorPayload("internal_error"), 500);
      }
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(
          commandInventoryPayload(
            [STORAGE_SMB],
            true,
            applied ? "rev-2" : undefined,
          ),
        );
      }
      return jsonResponse(detailPayload(STORAGE_SMB));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("复制 NAS 媒体"));
    const copy = await screen.findByRole("dialog", { name: "复制存储" });
    await finishCopySteps(copy, "nas-copy-unknown", "NAS Copy Unknown");
    await userEvent.click(within(copy).getByRole("button", { name: "保存" }));
    expect(
      await screen.findByText(
        "已复制存储「NAS Copy Unknown」。",
        {},
        { timeout: 3500 },
      ),
    ).toBeVisible();
    expect(screen.queryByText("操作超时，请以实际页面为准")).toBeNull();
    await waitFor(() => expect(copy).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "核对复制结果" })).toBeNull();
    expect(copyPosts).toBe(1);
  });

  it("[Task64.2] reconciles a copy after its source is removed", async () => {
    const beforeActive = SMB_EDIT_PROJECTION.active;
    const afterActive = {
      revisionId: "rev-2",
      version: 4,
      revisionSequence: 3,
      status: "active",
      digest: "digest-2",
    };
    let applied = false;
    let copyPosts = 0;
    let submittedId: string | undefined;
    const sourceProjection = {
      ...SMB_EDIT_PROJECTION,
      storage: {
        ...STORAGE_OPENLIST_ROOT,
        options: {
          baseUrl: "https://openlist.example",
          tokenEnv: "OPENLIST_TOKEN",
          connectTimeout: 10,
          requestTimeout: 13,
          maxConcurrency: 4,
          maxRetries: 2,
          pageSize: 100,
        },
      },
    };
    const targetProjection = () => ({
      ...sourceProjection,
      storage: {
        ...sourceProjection.storage,
        id: "openlist-copy",
        name: "OpenList copy",
        enabled: false,
        options: {
          ...sourceProjection.storage.options,
          requestTimeout: 60,
        },
      },
      active: afterActive,
    });
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/operations/storage-management/submission?")) {
        const submissionId = new URL(url, "http://test").searchParams.get(
          "submissionId",
        );
        return jsonResponse(
          submissionId === submittedId
            ? { state: "COMMITTED", submissionId, revisionId: "rev-2" }
            : { state: "UNRESOLVED", submissionId },
        );
      }
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: applied ? afterActive : beforeActive,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/openlist-root/edit")) {
        return applied
          ? jsonResponse(errorPayload("storage_not_found"), 404)
          : jsonResponse(sourceProjection);
      }
      if (url.endsWith("/api/storages/openlist-copy/edit")) {
        return applied
          ? jsonResponse(targetProjection())
          : jsonResponse(errorPayload("storage_not_found"), 404);
      }
      if (
        url.endsWith("/api/storages/openlist-root/copy") &&
        method === "POST"
      ) {
        copyPosts += 1;
        applied = true;
        submittedId = JSON.parse(String(init?.body)).submissionId;
        return jsonResponse(errorPayload("internal_error"), 500);
      }
      if (url.startsWith(INVENTORY_PATH)) {
        const inventory = commandInventoryPayload(
          applied ? [] : [STORAGE_OPENLIST_ROOT],
        ) as Record<string, unknown>;
        return jsonResponse({
          ...inventory,
          active: applied ? afterActive : beforeActive,
        });
      }
      return jsonResponse(
        detailPayload(STORAGE_OPENLIST_ROOT, {
          activeConfiguration: applied ? afterActive : beforeActive,
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("复制 OpenList root"));
    const copy = await screen.findByRole("dialog", { name: "复制存储" });
    await finishCopySteps(copy, "openlist-copy", "OpenList copy");
    await userEvent.click(
      within(copy).getByRole("button", { name: /3\s*高级设置/ }),
    );
    const requestTimeout = within(copy).getByLabelText(/请求超时/);
    expect(requestTimeout).toHaveValue("13");
    await userEvent.clear(requestTimeout);
    await userEvent.click(
      within(copy).getByRole("button", { name: /4\s*确认/ }),
    );
    await userEvent.click(within(copy).getByRole("button", { name: "保存" }));
    expect(
      await screen.findByText(
        "已复制存储「OpenList copy」。",
        {},
        { timeout: 3500 },
      ),
    ).toBeVisible();
    expect(screen.queryByText("操作超时，请以实际页面为准")).toBeNull();
    await waitFor(() => expect(copy).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "核对复制结果" })).toBeNull();
    expect(copyPosts).toBe(1);
  });

  it("opens Stop on a centered card and sends one request only after confirmation", async () => {
    const fetchMock = stubWorkspace({
      items: [STORAGE_R2],
      editProjection: {
        ...SMB_EDIT_PROJECTION,
        storage: {
          ...SMB_EDIT_PROJECTION.storage,
          id: STORAGE_R2.id,
          name: STORAGE_R2.name,
          type: STORAGE_R2.type,
          rootPath: STORAGE_R2.location.rootPath,
          readOnly: STORAGE_R2.readOnly,
          options: {
            bucket: "media",
            endpoint: "https://r2.example",
            accessKeyEnv: "MF_R2_ACCESS",
            secretKeyEnv: "MF_R2_SECRET",
          },
          secretReadiness: STORAGE_R2.secretReadiness,
        },
      },
      detail: detailPayload(STORAGE_R2),
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("停用 R2 media"));
    const card = await screen.findByRole("dialog", {
      name: "停用存储 R2 media",
    });
    expect(card).toHaveClass("mf-storage-lifecycle-confirm-card");
    expect(
      within(card).getByRole("region", { name: "存储操作确认正文" }),
    ).toBeVisible();
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).endsWith("/api/storages/r2-media/disable") &&
          (init as RequestInit | undefined)?.method === "POST",
      ),
    ).toBe(false);
    await userEvent.click(
      within(card).getByRole("button", { name: "确认停用" }),
    );
    expect(await screen.findByText("已停用「R2 media」。")).toBeVisible();
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith("/api/storages/r2-media/disable") &&
          init?.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it("closes unresolved Enable without offering a manual verification button", async () => {
    const disabled = {
      ...STORAGE_R2,
      enabled: false,
      references: {
        ...STORAGE_R2.references,
        total: 0,
        resourceLibraries: 0,
        mediaLibraries: 0,
      },
    };
    const fetchMock = stubWorkspace({
      items: [disabled],
      detail: detailPayload(disabled),
      onSave: () => [500, errorPayload("internal_error")],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("启用 R2 media"));
    const card = await screen.findByRole("dialog", {
      name: "启用存储 R2 media",
    });
    vi.useFakeTimers();
    try {
      fireEvent.click(within(card).getByRole("button", { name: "确认启用" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_100);
      });
      expect(screen.getByText("操作超时，请以实际页面为准")).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(card).not.toBeInTheDocument());
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith("/api/storages/r2-media/enable") &&
          init?.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it("blocks disable and removal on current references without sending a command", async () => {
    const fetchMock = stubWorkspace({ items: [STORAGE_LOCAL] });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("停用 Local source"));
    const disable = await screen.findByRole("alertdialog", {
      name: "仍有启用的库引用 Local source",
    });
    expect(
      within(disable).queryByRole("button", { name: "确认停用" }),
    ).toBeNull();
    expect(within(disable).queryByRole("alert")).toBeNull();
    expect(within(disable).getByText(/Source.*已启用/)).toBeVisible();
    expect(within(disable).queryByText(/Movies/)).toBeNull();
    await userEvent.click(
      within(disable).getByRole("button", { name: /^关闭$/ }),
    );
    await waitFor(() => expect(disable).not.toBeInTheDocument());

    const row = await screen.findByLabelText("移除配置 Local source");
    await userEvent.click(row);
    const remove = await screen.findByRole("alertdialog", {
      name: "仍有启用的库引用 Local source",
    });
    expect(
      within(remove).queryByRole("button", { name: "确认移除" }),
    ).toBeNull();
    expect(within(remove).queryByRole("alert")).toBeNull();
    expect(within(remove).getByText(/Movies.*已停用/)).toBeVisible();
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

  it.each([
    {
      title: "仍有库引用",
      references: {
        total: 1,
        truncated: false,
        resourceLibraries: [],
        mediaLibraries: [
          { id: "movies", name: "Movies", enabled: false, path: "Archive" },
        ],
      },
      expected: /Movies.*已停用/,
    },
    {
      title: "库引用尚未核清",
      references: {
        total: 1,
        truncated: true,
        resourceLibraries: [],
        mediaLibraries: [],
      },
      expected: /引用清单不完整/,
    },
  ])(
    "blocks removal in one card and checks whether disable is allowed: $title",
    async ({ title, references, expected }) => {
      const fetchMock = stubWorkspace({
        items: [STORAGE_LOCAL],
        detail: detailPayload(STORAGE_LOCAL, { references }),
      });
      authStore.setToken(TOKEN);
      renderApp("/storage");
      await userEvent.click(
        await screen.findByLabelText("移除配置 Local source"),
      );
      const card = await screen.findByRole("alertdialog", {
        name: `${title} Local source`,
      });
      expect(within(card).getByText(expected)).toBeVisible();
      expect(
        within(card).queryByRole("button", { name: "确认移除" }),
      ).toBeNull();
      expect(
        within(card).getByRole("button", { name: /^关闭$/ }),
      ).toBeEnabled();
      expect(commandCalls(fetchMock, "DELETE")).toHaveLength(0);
      await userEvent.click(
        within(card).getByRole("button", { name: /^关闭$/ }),
      );
      await waitFor(() => expect(card).not.toBeInTheDocument());
      await userEvent.click(await screen.findByLabelText("停用 Local source"));
      if (references.truncated) {
        const blocked = await screen.findByRole("alertdialog", {
          name: "库引用尚未核清 Local source",
        });
        expect(
          within(blocked).queryByRole("button", { name: "确认停用" }),
        ).toBeNull();
      } else {
        const disable = await screen.findByRole("dialog", {
          name: "停用存储 Local source",
        });
        expect(
          within(disable).getByRole("button", { name: "确认停用" }),
        ).toBeEnabled();
      }
      expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
    },
  );

  it("closes a failed enable read and still enables with truncated references", async () => {
    const disabled = {
      ...STORAGE_R2,
      enabled: false,
    };
    const truncatedReferences = {
      total: 3,
      resourceLibraries: [
        { id: "archive", name: "Archive", enabled: false, path: "Archive" },
      ],
      mediaLibraries: [],
      truncated: true,
    };
    let authorityAttempts = 0;
    let enablePosts = 0;
    let enableApplied = false;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        authorityAttempts += 1;
        if (authorityAttempts === 1) {
          return jsonResponse(errorPayload("service_unavailable"), 503);
        }
        return jsonResponse({
          active: SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/r2-media/edit")) {
        return jsonResponse({
          ...SMB_EDIT_PROJECTION,
          storage: {
            ...SMB_EDIT_PROJECTION.storage,
            id: STORAGE_R2.id,
            name: STORAGE_R2.name,
            type: STORAGE_R2.type,
            rootPath: STORAGE_R2.location.rootPath,
            readOnly: STORAGE_R2.readOnly,
            enabled: false,
            options: {
              bucket: "media",
              endpoint: "https://r2.example",
              accessKeyEnv: "MF_R2_ACCESS",
              secretKeyEnv: "MF_R2_SECRET",
            },
            secretReadiness: STORAGE_R2.secretReadiness,
          },
        });
      }
      if (url.endsWith("/api/storages/r2-media/enable") && method === "POST") {
        enablePosts += 1;
        enableApplied = true;
        return formWriteResponse(
          saveResponsePayload({ enabled: true }),
          200,
          init,
        );
      }
      if (url.endsWith("/storage/r2-media") && method === "GET") {
        return jsonResponse(
          detailPayload(disabled, { references: truncatedReferences }),
        );
      }
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(
          commandInventoryPayload(
            [disabled],
            true,
            enableApplied ? "rev-2" : undefined,
          ),
        );
      }
      return jsonResponse(detailPayload(disabled));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const actionEntry = await screen.findByLabelText("启用 R2 media");
    await userEvent.click(actionEntry);
    const failed = await screen.findByRole("dialog", {
      name: "启用存储 R2 media",
    });
    const close = within(failed).getByRole("button", { name: "关闭" });
    expect(within(failed).getAllByRole("button")).toEqual([
      within(failed).getByRole("button", { name: "关闭启用存储" }),
      close,
    ]);
    expect(within(failed).getByRole("alert")).toHaveTextContent("加载失败");
    await userEvent.click(close);
    await waitFor(() => expect(failed).not.toBeInTheDocument());
    expect(actionEntry).toHaveFocus();
    expect(enablePosts).toBe(0);
    expect(authorityAttempts).toBe(1);

    await userEvent.click(actionEntry);
    const enabled = await screen.findByRole("dialog", {
      name: "启用存储 R2 media",
    });
    expect(within(enabled).getByText(/共 3 项库引用/)).toBeVisible();
    expect(within(enabled).queryByText("仍有启用的库引用")).toBeNull();
    const confirmEnable = within(enabled).getByRole("button", {
      name: "确认启用",
    });
    await waitFor(() => expect(confirmEnable).toBeEnabled());
    await userEvent.click(confirmEnable);
    await waitFor(() => expect(enablePosts).toBe(1));
    expect(await screen.findByText("已启用「R2 media」。")).toBeVisible();
  });

  it("closes a slow missing lifecycle opening and rereads the list once", async () => {
    const current = {
      ...SMB_EDIT_PROJECTION.active,
      revisionId: "rev-2",
      version: 4,
      revisionSequence: 3,
      digest: "digest-2",
    };
    let finishProjection!: (response: Response) => void;
    const projection = new Promise<Response>((resolve) => {
      finishProjection = resolve;
    });
    let inventoryReads = 0;
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        inventoryReads += 1;
        if (inventoryReads === 2) {
          return jsonResponse(errorPayload("service_unavailable"), 503);
        }
        return jsonResponse(
          inventoryReads === 1
            ? commandInventoryPayload([STORAGE_R2, STORAGE_SMB])
            : { ...commandInventoryPayload([STORAGE_SMB]), active: current },
        );
      }
      if (url === "/api/storages") {
        return jsonResponse({
          active: current,
          sideEffects: "none",
        });
      }
      if (url === "/api/storages/r2-media/edit") return projection;
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const actionEntry = await screen.findByLabelText("移除配置 R2 media");
    await userEvent.click(actionEntry);
    const loading = await screen.findByRole("dialog", {
      name: "移除存储配置 R2 media",
    });
    expect(within(loading).getByText("加载中")).toBeVisible();
    finishProjection(jsonResponse(errorPayload("storage_not_found"), 404));
    expect(loading).toBeVisible();
    expect(inventoryReads).toBe(1);
    expect(
      await screen.findByText("存储已不在当前配置中。", {}, { timeout: 4_000 }),
    ).toBeVisible();
    expect(loading).not.toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // The failed one-shot list refresh replaces the table with the list
    // failure and its one list-only retry; the page header keeps focus.
    expect(await screen.findByText("暂时无法读取存储清单。")).toBeVisible();
    expect(screen.queryByText("R2 media")).toBeNull();
    expect(screen.getByRole("button", { name: "重新读取" })).toBeVisible();
    expect(screen.queryByText(/清单未更新，显示上次结果/)).toBeNull();
    expect(screen.getByRole("button", { name: "+ 添加存储" })).toHaveFocus();
    await waitFor(() =>
      expect(
        fetchMock.mock.calls
          .map(([url]) => url)
          .filter((url) => String(url).startsWith(INVENTORY_PATH)),
      ).toHaveLength(2),
    );
  });

  it.each([
    "ready",
    "referenced",
    "already disabled",
    "projection drift",
    "detail drift",
    "detail unavailable",
  ] as const)(
    "opens Disable from an older inventory when the current reads are %s",
    async (scenario) => {
      const current = {
        ...SMB_EDIT_PROJECTION.active,
        revisionId: "rev-2",
        version: 4,
        revisionSequence: 3,
        digest: "digest-2",
      };
      const latest =
        scenario === "detail drift"
          ? {
              ...current,
              revisionId: "rev-3",
              version: 5,
              revisionSequence: 4,
              digest: "digest-3",
            }
          : current;
      const storage = {
        ...STORAGE_SMB,
        name: "当前媒体存储",
        enabled: scenario !== "already disabled",
      };
      const resourceLibraries =
        scenario === "referenced"
          ? [{ id: "archive", name: "归档库", enabled: true, path: "Archive" }]
          : [];
      const references = {
        resourceLibraries,
        mediaLibraries: [],
        total: resourceLibraries.length,
        truncated: false,
      };
      let inventoryReads = 0;
      const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        expect(init?.method ?? "GET").toBe("GET");
        if (url.startsWith(INVENTORY_PATH)) {
          return jsonResponse(
            ++inventoryReads === 1
              ? commandInventoryPayload([STORAGE_SMB])
              : { ...commandInventoryPayload([storage]), active: latest },
          );
        }
        if (url === "/api/storages") {
          return jsonResponse({ active: current, sideEffects: "none" });
        }
        if (url === "/api/storages/nas-media/edit") {
          return jsonResponse(
            scenario === "projection drift"
              ? SMB_EDIT_PROJECTION
              : {
                  ...SMB_EDIT_PROJECTION,
                  active: current,
                  storage: { ...SMB_EDIT_PROJECTION.storage, ...storage },
                },
          );
        }
        if (url === "/api/operations/storage-management/storage/nas-media") {
          if (scenario === "detail unavailable") {
            return jsonResponse(errorPayload("service_unavailable"), 503);
          }
          return jsonResponse(
            detailPayload(storage, { activeConfiguration: latest, references }),
          );
        }
        throw new Error(`Unexpected request: ${url}`);
      });
      vi.stubGlobal("fetch", fetchMock);
      authStore.setToken(TOKEN);
      renderApp("/storage");

      await userEvent.click(await screen.findByLabelText("停用 NAS 媒体"));
      if (scenario === "referenced") {
        const block = await screen.findByRole("alertdialog", {
          name: "仍有启用的库引用 当前媒体存储",
        });
        expect(within(block).getByText(/归档库/)).toBeVisible();
        expect(
          within(block).queryByRole("button", { name: "确认停用" }),
        ).toBeNull();
      } else if (scenario === "detail unavailable") {
        const failed = await screen.findByRole("dialog", {
          name: "停用存储 NAS 媒体",
        });
        expect(within(failed).getByRole("alert")).toHaveTextContent("加载失败");
        expect(
          within(failed).queryByRole("button", { name: "确认停用" }),
        ).toBeNull();
      } else {
        const drift =
          scenario === "projection drift" || scenario === "detail drift";
        const dialog = await screen.findByRole("dialog", {
          name: `停用存储 ${drift ? "NAS 媒体" : storage.name}`,
        });
        const confirm = within(dialog).getByRole("button", {
          name: "确认停用",
        });
        if (scenario === "ready") expect(confirm).toBeEnabled();
        else expect(confirm).toBeDisabled();
        if (drift)
          expect(
            within(dialog).getByText(/读取时当前配置已变化，本次没有提交/),
          ).toBeVisible();
        if (scenario === "already disabled") {
          expect(within(dialog).getByText(/无需再次提交/)).toBeVisible();
          expect(
            within(dialog).queryByRole("button", { name: "确认启用" }),
          ).toBeNull();
        }
      }
      await waitFor(() => expect(inventoryReads).toBe(2));
      expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
      expect(commandCalls(fetchMock, "DELETE")).toHaveLength(0);
    },
  );

  it("closes unresolved Disable with only the upper-right warning", async () => {
    const fetchMock = stubWorkspace({
      items: [STORAGE_R2],
      editProjection: {
        ...SMB_EDIT_PROJECTION,
        storage: {
          ...SMB_EDIT_PROJECTION.storage,
          id: STORAGE_R2.id,
          name: STORAGE_R2.name,
          type: STORAGE_R2.type,
          rootPath: STORAGE_R2.location.rootPath,
          readOnly: STORAGE_R2.readOnly,
          options: {
            bucket: "media",
            endpoint: "https://r2.example",
            accessKeyEnv: "MF_R2_ACCESS",
            secretKeyEnv: "MF_R2_SECRET",
          },
          secretReadiness: STORAGE_R2.secretReadiness,
        },
      },
      detail: detailPayload(STORAGE_R2),
      onSave: () => [500, errorPayload("internal_error")],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("停用 R2 media"));
    const card = await screen.findByRole("dialog", {
      name: "停用存储 R2 media",
    });
    vi.useFakeTimers();
    try {
      fireEvent.click(within(card).getByRole("button", { name: "确认停用" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_100);
      });
      expect(screen.getByText("操作超时，请以实际页面为准")).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(card).not.toBeInTheDocument());
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith("/api/storages/r2-media/disable") &&
          init?.method === "POST",
      ),
    ).toHaveLength(1);
  });

  it.each([
    { from: false, target: "enable" as const },
    { from: true, target: "disable" as const },
  ])(
    "does not republish a $target after concurrent state change",
    async ({ from, target }) => {
      const beforeActive = SMB_EDIT_PROJECTION.active;
      const afterActive = {
        revisionId: "rev-2",
        version: 4,
        revisionSequence: 3,
        status: "active",
        digest: "digest-2",
      };
      let changed = false;
      let posts = 0;
      const row = { ...STORAGE_R2, enabled: from };
      const currentRow = () => ({ ...row, enabled: changed ? !from : from });
      const projection = () => ({
        ...SMB_EDIT_PROJECTION,
        storage: {
          ...SMB_EDIT_PROJECTION.storage,
          id: STORAGE_R2.id,
          name: STORAGE_R2.name,
          type: STORAGE_R2.type,
          rootPath: STORAGE_R2.location.rootPath,
          readOnly: STORAGE_R2.readOnly,
          enabled: currentRow().enabled,
          options: {
            bucket: "media",
            endpoint: "https://r2.example",
            accessKeyEnv: "MF_R2_ACCESS",
            secretKeyEnv: "MF_R2_SECRET",
          },
          secretReadiness: STORAGE_R2.secretReadiness,
        },
        active: changed ? afterActive : beforeActive,
      });
      const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url === "/api/storages" && method === "GET") {
          return jsonResponse({
            active: changed ? afterActive : beforeActive,
            sideEffects: "none",
          });
        }
        if (url.endsWith("/api/storages/r2-media/edit")) {
          return jsonResponse(projection());
        }
        if (
          url.endsWith(`/api/storages/r2-media/${target}`) &&
          method === "POST"
        ) {
          posts += 1;
          changed = true;
          return formWriteResponse(
            errorPayload(`storage_${target}_stale`),
            409,
            init,
          );
        }
        if (url.endsWith("/storage/r2-media")) {
          return jsonResponse(
            detailPayload(currentRow(), {
              activeConfiguration: changed ? afterActive : beforeActive,
            }),
          );
        }
        if (url.startsWith(INVENTORY_PATH)) {
          const inventory = commandInventoryPayload([currentRow()]) as Record<
            string,
            unknown
          >;
          return jsonResponse({
            ...inventory,
            active: changed ? afterActive : beforeActive,
          });
        }
        return jsonResponse(detailPayload(currentRow()));
      });
      vi.stubGlobal("fetch", fetchMock);
      authStore.setToken(TOKEN);
      renderApp("/storage");

      await userEvent.click(
        await screen.findByLabelText(
          `${target === "enable" ? "启用" : "停用"} R2 media`,
        ),
      );
      const card = await screen.findByRole("dialog", {
        name: `${target === "enable" ? "启用" : "停用"}存储 R2 media`,
      });
      await userEvent.click(
        within(card).getByRole("button", {
          name: target === "enable" ? "确认启用" : "确认停用",
        }),
      );
      expect(
        await screen.findByText(
          `${target === "enable" ? "启用" : "停用"}未完成：生效配置已变化，本次未生效。请核对更新后的清单再操作。`,
        ),
      ).toBeVisible();
      expect(card).not.toBeInTheDocument();
      const rowAfter = screen.getByRole("listitem", { name: /R2 media/ });
      expect(rowAfter).toHaveTextContent(from ? "已停用" : "已启用");
      expect(screen.queryByText(/^已核对：/)).toBeNull();
      expect(posts).toBe(1);
    },
  );

  it("reconciles a lost removal receipt by its submission ID without resending", async () => {
    const beforeActive = SMB_EDIT_PROJECTION.active;
    const afterActive = {
      revisionId: "rev-2",
      version: 4,
      revisionSequence: 3,
      status: "active",
      digest: "digest-2",
    };
    let applied = false;
    let deletePosts = 0;
    let submissionId: string;
    const projection = () => ({
      ...SMB_EDIT_PROJECTION,
      storage: {
        ...SMB_EDIT_PROJECTION.storage,
        id: STORAGE_R2.id,
        name: STORAGE_R2.name,
        type: STORAGE_R2.type,
        rootPath: STORAGE_R2.location.rootPath,
        readOnly: STORAGE_R2.readOnly,
        options: {
          bucket: "media",
          endpoint: "https://r2.example",
          accessKeyEnv: "MF_R2_ACCESS",
          secretKeyEnv: "MF_R2_SECRET",
        },
        secretReadiness: STORAGE_R2.secretReadiness,
      },
      active: applied ? afterActive : beforeActive,
    });
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: applied ? afterActive : beforeActive,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/r2-media/edit")) {
        return applied
          ? jsonResponse(errorPayload("storage_not_found"), 404)
          : jsonResponse(projection());
      }
      if (url === "/api/storages/r2-media" && method === "DELETE") {
        applied = true;
        deletePosts += 1;
        submissionId = JSON.parse(String(init?.body)).submissionId;
        return jsonResponse(errorPayload("internal_error"), 500);
      }
      if (url.includes("/storage-management/submission?") && method === "GET") {
        expect(url).toContain(`submissionId=${submissionId}`);
        return jsonResponse({
          state: "COMMITTED",
          submissionId,
          revisionId: afterActive.revisionId,
        });
      }
      if (url.endsWith("/storage/r2-media") && method === "GET") {
        return jsonResponse(detailPayload(STORAGE_R2));
      }
      if (url.startsWith(INVENTORY_PATH)) {
        const base = commandInventoryPayload(
          applied ? [] : [STORAGE_R2],
        ) as Record<string, unknown>;
        return jsonResponse({
          ...base,
          active: applied ? afterActive : beforeActive,
        });
      }
      return jsonResponse(detailPayload(STORAGE_R2));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("移除配置 R2 media"));
    const remove = await screen.findByRole("alertdialog", {
      name: "移除存储配置 R2 media",
    });
    vi.useFakeTimers();
    try {
      fireEvent.click(within(remove).getByRole("button", { name: "确认移除" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_600);
      });
      expect(screen.getByText("已移除「R2 media」的配置。")).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => {
      expect(remove).not.toBeInTheDocument();
      expect(screen.queryByLabelText("移除配置 R2 media")).toBeNull();
    });
    expect(screen.queryByText("移除待确认")).toBeNull();
    expect(deletePosts).toBe(1);
  });

  it("does not turn a generic 404 into confirmed removal", async () => {
    let requestReturnedUnknown = false;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: requestReturnedUnknown
            ? {
                revisionId: "rev-2",
                version: 4,
                revisionSequence: 3,
                status: "active",
                digest: "digest-2",
              }
            : SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/r2-media/edit")) {
        if (requestReturnedUnknown) {
          return jsonResponse(errorPayload("not_found"), 404);
        }
        return jsonResponse({
          ...SMB_EDIT_PROJECTION,
          storage: {
            ...SMB_EDIT_PROJECTION.storage,
            id: STORAGE_R2.id,
            name: STORAGE_R2.name,
            enabled: STORAGE_R2.enabled,
          },
        });
      }
      if (url.endsWith("/api/storages/r2-media") && method === "DELETE") {
        requestReturnedUnknown = true;
        return jsonResponse(errorPayload("internal_error"), 500);
      }
      if (url.endsWith("/storage/r2-media") && method === "GET") {
        return requestReturnedUnknown
          ? jsonResponse(errorPayload("not_found"), 404)
          : jsonResponse(detailPayload(STORAGE_R2));
      }
      if (url.startsWith(INVENTORY_PATH)) {
        return jsonResponse(commandInventoryPayload([STORAGE_R2]));
      }
      return jsonResponse(detailPayload(STORAGE_R2));
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("移除配置 R2 media"));
    const remove = await screen.findByRole("alertdialog", {
      name: "移除存储配置 R2 media",
    });
    vi.useFakeTimers();
    try {
      fireEvent.click(within(remove).getByRole("button", { name: "确认移除" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_100);
      });
      expect(screen.getByText("操作超时，请以实际页面为准")).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(remove).not.toBeInTheDocument());
    expect(screen.queryByText(/^已核对：/)).toBeNull();
    expect(screen.queryByText("移除待确认")).toBeNull();
    expect(
      screen.getByRole("listitem", { name: /R2 media/ }),
    ).toHaveTextContent("已启用");
    expect(commandCalls(fetchMock, "DELETE")).toHaveLength(1);
  });

  it("submits a confirmed lifecycle command directly without an extra authority read", async () => {
    let authorityReads = 0;
    const projection = {
      ...SMB_EDIT_PROJECTION,
      storage: {
        ...SMB_EDIT_PROJECTION.storage,
        id: STORAGE_R2.id,
        name: STORAGE_R2.name,
      },
    };
    const fetchMock = stubWorkspace({
      items: [STORAGE_R2],
      detail: detailPayload(STORAGE_R2),
      editProjection: projection,
    });
    const fetchWorkspace = fetchMock.getMockImplementation() as (
      input: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      if (input === "/api/storages" && init?.method === "GET") {
        authorityReads += 1;
      }
      return fetchWorkspace(input, init);
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const actionEntry = await screen.findByLabelText("移除配置 R2 media");
    await userEvent.click(actionEntry);
    const remove = await screen.findByRole("alertdialog", {
      name: "移除存储配置 R2 media",
    });
    expect(authorityReads).toBe(1);
    const confirm = within(remove).getByRole("button", { name: "确认移除" });
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(commandCalls(fetchMock, "DELETE")).toHaveLength(1),
    );
    expect(commandCalls(fetchMock, "DELETE")[0]).toMatchObject({
      expectedRevisionId: projection.active.revisionId,
      expectedVersion: projection.active.revisionSequence,
      expectedDigest: projection.active.digest,
    });
    expect(authorityReads).toBe(1);
  });
});

describe("Storage row command boundary", () => {
  it("keeps the row visually unchanged during one explicit lifecycle command", async () => {
    const pending = deferredSave();
    let togglePosts = 0;
    const items = [{ ...STORAGE_R2 }];
    stubWorkspace({
      items,
      editProjection: {
        ...SMB_EDIT_PROJECTION,
        storage: {
          ...SMB_EDIT_PROJECTION.storage,
          id: STORAGE_R2.id,
          name: STORAGE_R2.name,
          type: STORAGE_R2.type,
          rootPath: STORAGE_R2.location.rootPath,
          readOnly: STORAGE_R2.readOnly,
          options: {
            bucket: "media",
            endpoint: "https://r2.example",
            accessKeyEnv: "MF_R2_ACCESS",
            secretKeyEnv: "MF_R2_SECRET",
          },
          secretReadiness: STORAGE_R2.secretReadiness,
        },
      },
      detail: detailPayload(STORAGE_R2),
      onSave: (method) => {
        if (method === "POST") {
          togglePosts += 1;
          return pending.result;
        }
        return [200, saveResponsePayload()];
      },
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(await screen.findByLabelText("停用 R2 media"));
    const card = await screen.findByRole("dialog", {
      name: "停用存储 R2 media",
    });
    const confirm = within(card).getByRole("button", { name: "确认停用" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await userEvent.click(confirm);
    await waitFor(() => expect(togglePosts).toBe(1));
    const toggle = await screen.findByLabelText("停用 R2 media");
    expect(toggle).toHaveTextContent("停用");
    expect(confirm).toHaveTextContent("确认停用");
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    expect(card).not.toHaveTextContent("提交中");
    expect(toggle).not.toHaveAttribute("aria-disabled");
    expect(toggle.closest("[inert]")).not.toBeNull();
    await userEvent.click(confirm);
    await userEvent.keyboard("{Escape}");
    expect(card).toBeVisible();
    expect(togglePosts).toBe(1);

    items[0].enabled = false;
    pending.release([
      200,
      saveResponsePayload({
        id: STORAGE_R2.id,
        name: STORAGE_R2.name,
        type: STORAGE_R2.type,
        enabled: false,
      }),
    ]);
    expect(await screen.findByText("已停用「R2 media」。")).toBeVisible();
    expect(await screen.findByLabelText("启用 R2 media")).toHaveTextContent(
      "启用",
    );
    expect(togglePosts).toBe(1);
  });

  it("closes a rejected lifecycle confirmation and focuses its original entry", async () => {
    const fetchMock = stubWorkspace({
      items: [STORAGE_R2],
      detail: detailPayload(STORAGE_R2),
      onSave: () => [409, errorPayload("storage_disable_referenced")],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    const actionEntry = await screen.findByLabelText("停用 R2 media");
    await userEvent.click(actionEntry);
    const card = await screen.findByRole("dialog", {
      name: "停用存储 R2 media",
    });
    await userEvent.click(
      within(card).getByRole("button", { name: "确认停用" }),
    );

    expect(
      await screen.findByText(/未停用：仍有启用的库引用此存储/),
    ).toBeVisible();
    expect(card).not.toBeInTheDocument();
    expect(actionEntry).toHaveFocus();
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith("/r2-media/disable") && init?.method === "POST",
      ),
    ).toHaveLength(1);
  });
});
